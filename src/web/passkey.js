// ============================================================
//  PASSKEY (WebAuthn) – eigene, kleine Umsetzung ohne Abhängigkeiten.
//   • nur ES256 (alg -7, P-256), Attestation „none" (attStmt wird nicht
//     ausgewertet – wir vertrauen dem Gerät, nicht dem Hersteller)
//   • Benutzerprüfung Pflicht (UV = Touch ID / Face ID), UP Pflicht
//   • rpId und Origin fest aus PUBLIC_URL (config.zugang)
//   • Challenges: einmalig, 5 min, nur im Speicher, je Zweck
//     (anmelden | registrieren | bestaetigen), ggf. an die Sitzung gebunden
//   • Zähler (signCount) muss steigen, außer beide sind 0 (synchronisierte
//     Passkeys aus iCloud/Google melden immer 0)
//  Tabelle passkey (Migration 006), Notfall-Codes in notfall_code.
//  Routen: src/web/seiten/geraete.js, Browser-Seite: public/passkey.js
// ============================================================
const crypto = require('crypto');
const cbor = require('./cbor');
const { einstellung, einstellungSetzen } = require('../db');
const { t } = require('../sprache');

// code: 'challenge' = Challenge unbekannt/abgelaufen (zählt nicht als Fehlversuch)
class PasskeyFehler extends Error {
  constructor(text, code = '') {
    super(text);
    this.code = code;
  }
}
const fehler = (text, code) => new PasskeyFehler(text, code);

const sha256 = (daten) => crypto.createHash('sha256').update(daten).digest();
const b64u = (buf) => Buffer.from(buf).toString('base64url');

// base64url aus dem Browser → Buffer (mit Größengrenze in Bytes)
function ausB64u(wert, maxBytes, name) {
  if (typeof wert !== 'string' || !/^[A-Za-z0-9_-]*$/.test(wert) || !wert.length) throw fehler(t('{name} missing or invalid', { name }));
  if (wert.length > Math.ceil((maxBytes * 4) / 3) + 2) throw fehler(t('{name} is too large', { name }));
  return Buffer.from(wert, 'base64url');
}

const FLAG = { UP: 0x01, UV: 0x04, BE: 0x08, BS: 0x10, AT: 0x40, ED: 0x80 };
const CHALLENGE_MS = 5 * 60000;
const TIMEOUT_MS = 120000;

// ---- Challenges ----
class Herausforderungen {
  // Getrennte Speicher je Zweck (anmelden/registrieren/bestaetigen): wer
  // /anmelden/start in Schleife ruft, verdrängt nie die Bestätigung des Besitzers.
  constructor({ max = 200, dauerMs = CHALLENGE_MS, uhr = Date.now } = {}) {
    this.max = max;
    this.dauerMs = dauerMs;
    this.uhr = uhr;
    this.speicher = new Map(); // zweck → Map(challenge → { ablauf, sitzung })
  }

  get offen() { // Gesamtansicht (Diagnose/Tests)
    const alle = new Map();
    for (const [zweck, m] of this.speicher) for (const [c, e] of m) alle.set(c, { zweck, ...e });
    return alle;
  }

  fuer(zweck) {
    if (!this.speicher.has(zweck)) this.speicher.set(zweck, new Map());
    return this.speicher.get(zweck);
  }

  aufraeumen(m, jetzt) {
    for (const [c, e] of m) if (e.ablauf < jetzt) m.delete(c);
    while (m.size >= this.max) m.delete(m.keys().next().value);
  }

  neu(zweck, { sitzung = null } = {}) {
    const jetzt = this.uhr();
    const m = this.fuer(zweck);
    this.aufraeumen(m, jetzt);
    const c = b64u(crypto.randomBytes(32));
    m.set(c, { ablauf: jetzt + this.dauerMs, sitzung });
    return c;
  }

  // Einmalig: wird beim ersten Versuch entfernt, egal ob er gelingt
  einloesen(c, zweck, { sitzung = null } = {}) {
    if (typeof c !== 'string') return false;
    const m = this.speicher.get(zweck);
    const e = m && m.get(c);
    if (!e) return false;
    m.delete(c);
    if (e.ablauf < this.uhr()) return false;
    if (e.sitzung !== null && e.sitzung !== sitzung) return false;
    return true;
  }
}

// ---- Bausteine ----

function clientDatenPruefen(cdj, typ, origin, challengeEinloesen) {
  if (cdj.length > 4096) throw fehler(t('clientDataJSON too large'));
  let cd;
  try { cd = JSON.parse(cdj.toString('utf8')); } catch (e) { throw fehler(t('clientDataJSON is not JSON')); }
  if (!cd || typeof cd !== 'object' || Array.isArray(cd)) throw fehler(t('clientDataJSON invalid'));
  if (cd.type !== typ) throw fehler(t('wrong operation (type)'));
  if (typeof cd.challenge !== 'string' || !challengeEinloesen(cd.challenge)) {
    throw fehler(t('Challenge unknown, expired or already used – please try again'), 'challenge');
  }
  if (cd.origin !== origin) throw fehler(t('wrong origin: passkeys only apply to {origin}', { origin }));
  if (cd.crossOrigin === true) throw fehler(t('request from a foreign frame (crossOrigin)'));
  if (cd.topOrigin !== undefined && cd.topOrigin !== origin) throw fehler(t('wrong origin (topOrigin)'));
  return cd;
}

// authenticatorData: rpIdHash(32) flags(1) signCount(4) [AT: aaguid(16) len(2) credId coseKey] [ED: extensions]
function authDatenLesen(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 37) throw fehler(t('authenticatorData too short'));
  if (buf.length > 16384) throw fehler(t('authenticatorData too large'));
  const flags = buf[32];
  const a = {
    rpIdHash: buf.subarray(0, 32),
    flags,
    up: Boolean(flags & FLAG.UP),
    uv: Boolean(flags & FLAG.UV),
    be: Boolean(flags & FLAG.BE),
    bs: Boolean(flags & FLAG.BS),
    at: Boolean(flags & FLAG.AT),
    ed: Boolean(flags & FLAG.ED),
    signCount: buf.readUInt32BE(33),
  };
  let pos = 37;
  try {
    if (a.at) {
      if (buf.length < pos + 18) throw fehler(t('attestedCredentialData too short'));
      a.aaguid = buf.subarray(pos, pos + 16);
      pos += 16;
      const len = buf.readUInt16BE(pos);
      pos += 2;
      if (len < 1 || len > 1023 || buf.length < pos + len) throw fehler(t('credential ID invalid'));
      a.credentialId = Buffer.from(buf.subarray(pos, pos + len));
      pos += len;
      const { wert, laenge } = cbor.dekodierenErstes(buf.subarray(pos));
      a.coseKey = wert;
      pos += laenge;
    }
    if (a.ed) {
      const { laenge } = cbor.dekodierenErstes(buf.subarray(pos));
      pos += laenge;
    }
  } catch (e) {
    if (e instanceof PasskeyFehler) throw e;
    throw fehler(`authenticatorData: ${e.message}`);
  }
  if (pos !== buf.length) throw fehler(t('authenticatorData: data after the end'));
  return a;
}

// COSE_Key (EC2, P-256, ES256) → JWK. Andere Algorithmen werden abgelehnt.
function coseZuJwk(m) {
  if (!(m instanceof Map)) throw fehler(t('key is not a COSE map'));
  if (m.get(3) !== -7) throw fehler(t('only ES256 (alg -7) allowed'));
  if (m.get(1) !== 2) throw fehler(t('only EC2 keys allowed'));
  if (m.get(-1) !== 1) throw fehler(t('only curve P-256 allowed'));
  const x = m.get(-2);
  const y = m.get(-3);
  if (!Buffer.isBuffer(x) || x.length !== 32 || !Buffer.isBuffer(y) || y.length !== 32) throw fehler(t('key coordinates invalid'));
  const jwk = { kty: 'EC', crv: 'P-256', x: b64u(x), y: b64u(y) };
  try {
    crypto.createPublicKey({ key: jwk, format: 'jwk' }); // prüft, ob der Punkt auf der Kurve liegt
  } catch (e) {
    throw fehler(t('key is not on P-256'));
  }
  return jwk;
}

function flagsPruefen(a, rpId) {
  if (!crypto.timingSafeEqual(a.rpIdHash, sha256(rpId))) throw fehler(t('rpId does not match (expected {rpId})', { rpId }));
  if (!a.up) throw fehler(t('user presence (UP) missing'));
  if (!a.uv) throw fehler(t('user verification (Touch ID/UV) missing'));
}

// ---- Registrierung ----

// Ein fester Benutzer-Handle für alle Passkeys (Ein-Benutzer-App): so ersetzt
// ein Gerät seinen alten HEX-FARM-Passkey statt einen zweiten anzulegen.
function benutzerId(db) {
  let id = einstellung(db, 'passkey_benutzer');
  if (!id || !/^[A-Za-z0-9_-]{22}$/.test(id)) {
    id = b64u(crypto.randomBytes(16));
    einstellungSetzen(db, 'passkey_benutzer', id);
  }
  return id;
}

const transportsLesen = (tl) => {
  try {
    const a = JSON.parse(tl || '[]');
    return Array.isArray(a) ? a : [];
  } catch (e) { return []; }
};
const credentialListe = (db) => liste(db).map((p) => ({ type: 'public-key', id: p.credential_id, transports: transportsLesen(p.transports) }));

function registrierungsOptionen(db, { rpId, challenge }) {
  return {
    challenge,
    rp: { id: rpId, name: 'HEX-FARM' },
    user: { id: benutzerId(db), name: 'hexfarm', displayName: 'HEX-FARM' },
    pubKeyCredParams: [{ type: 'public-key', alg: -7 }],
    authenticatorSelection: { residentKey: 'required', requireResidentKey: true, userVerification: 'required' },
    attestation: 'none',
    timeout: TIMEOUT_MS,
    excludeCredentials: credentialListe(db),
  };
}

// antwort = PublicKeyCredential als JSON (base64url) → { credentialId, jwk, signCount, transports, backup }
function registrierungPruefen(antwort, { origin, rpId, challengeEinloesen }) {
  if (!antwort || typeof antwort !== 'object') throw fehler(t('response missing'));
  const r = antwort.response && typeof antwort.response === 'object' ? antwort.response : {};
  if (antwort.type !== undefined && antwort.type !== 'public-key') throw fehler(t('wrong credential type'));
  const cdj = ausB64u(r.clientDataJSON, 4096, 'clientDataJSON');
  const att = ausB64u(r.attestationObject, 32768, 'attestationObject');
  clientDatenPruefen(cdj, 'webauthn.create', origin, challengeEinloesen);
  let ao;
  try { ao = cbor.dekodieren(att); } catch (e) { throw fehler(`attestationObject: ${e.message}`); }
  if (!(ao instanceof Map)) throw fehler(t('attestationObject invalid'));
  const fmt = ao.get('fmt');
  const authData = ao.get('authData');
  const attStmt = ao.get('attStmt');
  if (typeof fmt !== 'string' || !Buffer.isBuffer(authData) || !(attStmt instanceof Map)) throw fehler(t('attestationObject incomplete'));
  if (fmt === 'none' && attStmt.size) throw fehler(t('attestation “none” with content'));
  const a = authDatenLesen(authData);
  flagsPruefen(a, rpId);
  if (!a.at || !a.credentialId) throw fehler(t('key data (AT) missing'));
  const jwk = coseZuJwk(a.coseKey);
  const credentialId = b64u(a.credentialId);
  if (antwort.id !== credentialId) throw fehler(t('credential ID does not match the key data'));
  const transports = (Array.isArray(r.transports) ? r.transports : [])
    .filter((tl) => typeof tl === 'string' && /^[a-z-]{1,20}$/.test(tl)).slice(0, 8);
  return { credentialId, jwk, signCount: a.signCount, transports, backup: a.be };
}

// ---- Anmeldung / Bestätigung ----

// Anmeldung: leere allowCredentials → der Browser bietet die gespeicherten
// Passkeys für diese Domain an (discoverable)
function anmeldeOptionen({ rpId, challenge }) {
  return { challenge, rpId, userVerification: 'required', timeout: TIMEOUT_MS, allowCredentials: [] };
}

// Bestätigung (Step-up): nur registrierte Passkeys
function bestaetigungsOptionen(db, { rpId, challenge }) {
  return { challenge, rpId, userVerification: 'required', timeout: TIMEOUT_MS, allowCredentials: credentialListe(db) };
}

// → { passkey (DB-Zeile), signCount }
function anmeldungPruefen(antwort, { db, origin, rpId, challengeEinloesen }) {
  if (!antwort || typeof antwort !== 'object') throw fehler(t('response missing'));
  const r = antwort.response && typeof antwort.response === 'object' ? antwort.response : {};
  if (antwort.type !== undefined && antwort.type !== 'public-key') throw fehler(t('wrong credential type'));
  const cdj = ausB64u(r.clientDataJSON, 4096, 'clientDataJSON');
  const authData = ausB64u(r.authenticatorData, 16384, 'authenticatorData');
  const sig = ausB64u(r.signature, 512, 'signature');
  clientDatenPruefen(cdj, 'webauthn.get', origin, challengeEinloesen);
  if (typeof antwort.id !== 'string' || !/^[A-Za-z0-9_-]{1,1400}$/.test(antwort.id)) throw fehler(t('credential ID missing'));
  const pk = finden(db, antwort.id);
  if (!pk) throw fehler(t('This passkey is not (or no longer) registered with HEX-FARM'));
  const a = authDatenLesen(authData);
  flagsPruefen(a, rpId);
  if (r.userHandle !== undefined && r.userHandle !== null && r.userHandle !== '') {
    if (r.userHandle !== benutzerId(db)) throw fehler(t('user handle does not match'));
  }
  let ok = false;
  try {
    const key = crypto.createPublicKey({ key: JSON.parse(pk.public_key_jwk), format: 'jwk' });
    ok = crypto.verify('sha256', Buffer.concat([authData, sha256(cdj)]), { key, dsaEncoding: 'der' }, sig);
  } catch (e) {
    ok = false;
  }
  if (!ok) throw fehler(t('signature invalid'));
  const alt = Number(pk.sign_count) || 0;
  const neu = a.signCount;
  if ((neu !== 0 || alt !== 0) && neu <= alt) throw fehler(t('counter runs backwards – the passkey may have been copied'));
  return { passkey: pk, signCount: neu };
}

// ---- Datenbank ----

function liste(db) {
  return db.prepare('SELECT * FROM passkey ORDER BY created, id').all();
}
const anzahl = (db) => db.prepare('SELECT COUNT(*) AS n FROM passkey').get().n;
const finden = (db, credentialId) => db.prepare('SELECT * FROM passkey WHERE credential_id = ?').get(credentialId);
const holen = (db, id) => db.prepare('SELECT * FROM passkey WHERE id = ?').get(id);

const nameSaeubern = (name, vorgabe = 'Passkey') => String(name ?? '')
  .replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 40) || vorgabe;

function speichern(db, { credentialId, jwk, signCount = 0, transports = [], name }, jetzt = Date.now()) {
  if (finden(db, credentialId)) throw fehler(t('This passkey is already registered'));
  return Number(db.prepare(`INSERT INTO passkey (credential_id, public_key_jwk, sign_count, name, created, last_used, transports, sitzung_nonce)
    VALUES (?, ?, ?, ?, ?, NULL, ?, ?)`).run(credentialId, JSON.stringify(jwk), signCount, nameSaeubern(name), jetzt,
    JSON.stringify(transports), crypto.randomBytes(16).toString('hex')).lastInsertRowid);
}

// Zufallswert, an den die Sitzungen dieses Passkeys gebunden sind
function sitzungNonce(db, id) {
  const z = db.prepare('SELECT sitzung_nonce AS n FROM passkey WHERE id = ?').get(id);
  return z && z.n ? z.n : '0';
}

// Abmelden: neuer Zufallswert → alle Sitzungen dieses Passkeys sind ungültig
function nonceErneuern(db, id) {
  return db.prepare('UPDATE passkey SET sitzung_nonce = ? WHERE id = ?').run(crypto.randomBytes(16).toString('hex'), id).changes === 1;
}

function benutzt(db, id, signCount, jetzt = Date.now()) {
  db.prepare('UPDATE passkey SET sign_count = ?, last_used = ? WHERE id = ?').run(signCount, jetzt, id);
}

function umbenennen(db, id, name) {
  return db.prepare('UPDATE passkey SET name = ? WHERE id = ?').run(nameSaeubern(name), id).changes === 1;
}

function entfernen(db, id) {
  return db.prepare('DELETE FROM passkey WHERE id = ?').run(id).changes === 1;
}

// ---- Zugangscodes (tools/zugang-notfall.js, Einrichtungscode beim Start) ----
// 12 Zeichen aus 32 (60 bit), einmalig, nur als Hash gespeichert, immer nur EIN gültiger Code (Tabelle notfall_code).
//   notfall      15 min, solange es Passkeys gibt – erlaubt nur, einen neuen Passkey anzulegen
//                (mit LOGIN_HASH zusammen mit dem Passwort)
//   einrichtung  60 min, solange es KEINEN Passkey gibt und kein LOGIN_HASH gesetzt ist – ersetzt das Passwort
//                für den ersten Passkey; steht beim Start im Log
// Die Art steckt im Hash: ein Einrichtungscode gilt nie als Notfall-Code und umgekehrt.
const NOTFALL_MS = 15 * 60000;
const EINRICHTUNG_CODE_MS = 60 * 60000;
const CODE_ARTEN = { notfall: NOTFALL_MS, einrichtung: EINRICHTUNG_CODE_MS };
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const codeNorm = (code) => String(code ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const codeHash = (norm, art = 'notfall') => crypto.createHash('sha256').update(`hexfarm-${art}|${norm}`).digest('hex');
const artPruefen = (art) => {
  if (!Object.prototype.hasOwnProperty.call(CODE_ARTEN, art)) throw new Error('unbekannte Code-Art');
  return art;
};

function zugangsCodeErzeugen(db, art = 'notfall', jetzt = Date.now()) {
  artPruefen(art);
  const bytes = crypto.randomBytes(12);
  const roh = [...bytes].map((b) => ALPHABET[b % 32]).join(''); // 256 % 32 = 0 → gleichverteilt
  const code = `${roh.slice(0, 4)}-${roh.slice(4, 8)}-${roh.slice(8)}`;
  const gueltigBis = jetzt + CODE_ARTEN[art];
  db.transaction(() => {
    db.prepare('DELETE FROM notfall_code').run(); // immer nur ein gültiger Code
    db.prepare('INSERT INTO notfall_code (hash, erstellt, gueltig_bis) VALUES (?, ?, ?)').run(codeHash(roh, art), jetzt, gueltigBis);
  })();
  return { code, gueltigBis };
}

function zugangsCodeGueltig(db, code, art = 'notfall', jetzt = Date.now()) {
  artPruefen(art);
  const norm = codeNorm(code);
  if (norm.length !== 12) return false;
  return Boolean(db.prepare('SELECT 1 FROM notfall_code WHERE hash = ? AND benutzt IS NULL AND gueltig_bis >= ?').get(codeHash(norm, art), jetzt));
}

// atomar: nur der erste Aufruf gewinnt
function zugangsCodeEinloesen(db, code, art = 'notfall', jetzt = Date.now()) {
  artPruefen(art);
  const norm = codeNorm(code);
  if (norm.length !== 12) return false;
  return db.prepare('UPDATE notfall_code SET benutzt = ? WHERE hash = ? AND benutzt IS NULL AND gueltig_bis >= ?')
    .run(jetzt, codeHash(norm, art), jetzt).changes === 1;
}

const notfallCodeErzeugen = (db, jetzt = Date.now()) => zugangsCodeErzeugen(db, 'notfall', jetzt);
const notfallCodeGueltig = (db, code, jetzt = Date.now()) => zugangsCodeGueltig(db, code, 'notfall', jetzt);
const notfallCodeEinloesen = (db, code, jetzt = Date.now()) => zugangsCodeEinloesen(db, code, 'notfall', jetzt);

module.exports = {
  sitzungNonce, nonceErneuern,
  PasskeyFehler, Herausforderungen, FLAG,
  clientDatenPruefen, authDatenLesen, coseZuJwk,
  benutzerId, registrierungsOptionen, registrierungPruefen, anmeldeOptionen, bestaetigungsOptionen, anmeldungPruefen,
  liste, anzahl, finden, holen, speichern, benutzt, umbenennen, entfernen, nameSaeubern,
  notfallCodeErzeugen, notfallCodeGueltig, notfallCodeEinloesen, NOTFALL_MS,
  zugangsCodeErzeugen, zugangsCodeGueltig, zugangsCodeEinloesen, EINRICHTUNG_CODE_MS,
  b64u, sha256,
};
