// WebAuthn/Passkey – Unit-Tests ohne HTTP: CBOR-Leser, Registrierung,
// Anmeldung, Ablehnungen, Notfall-Code.
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');
const cbor = require('../src/web/cbor');
const passkey = require('../src/web/passkey');
const { testDb } = require('./helfer/testDb');
const { Authenticator, cbor: kodieren, FLAGS } = require('./helfer/passkeyAuthenticator');

const ORIGIN = 'https://hexfarm.test.ts.net';
const RP_ID = 'hexfarm.test.ts.net';

function umgebung() {
  const db = testDb();
  const ch = new passkey.Herausforderungen();
  const auth = new Authenticator({ rpId: RP_ID, origin: ORIGIN });
  const reg = (antwort, zweck = 'registrieren') => passkey.registrierungPruefen(antwort, {
    origin: ORIGIN, rpId: RP_ID, challengeEinloesen: (c) => ch.einloesen(c, zweck),
  });
  const an = (antwort, zweck = 'anmelden') => passkey.anmeldungPruefen(antwort, {
    db, origin: ORIGIN, rpId: RP_ID, challengeEinloesen: (c) => ch.einloesen(c, zweck),
  });
  const registriert = () => {
    const optionen = passkey.registrierungsOptionen(db, { rpId: RP_ID, challenge: ch.neu('registrieren') });
    const erg = reg(auth.registrieren(optionen));
    const id = passkey.speichern(db, { ...erg, name: 'Mac' });
    return { erg, id };
  };
  return { db, ch, auth, reg, an, registriert };
}

// ---- CBOR ----

test('CBOR: Grundtypen, negative Zahlen, Maps mit Zahl-Schlüsseln', () => {
  const m = cbor.dekodieren(kodieren(new Map([[1, 2], [-1, 1], [-2, Buffer.from([1, 2, 3])], ['fmt', 'none'], ['a', [true, false, null]]])));
  assert.ok(m instanceof Map);
  assert.strictEqual(m.get(1), 2);
  assert.strictEqual(m.get(-1), 1);
  assert.deepStrictEqual(m.get(-2), Buffer.from([1, 2, 3]));
  assert.strictEqual(m.get('fmt'), 'none');
  assert.deepStrictEqual(m.get('a'), [true, false, null]);
  assert.strictEqual(cbor.dekodieren(Buffer.from([0x19, 0x01, 0x00])), 256);
  assert.strictEqual(cbor.dekodieren(Buffer.from([0x38, 0x63])), -100);
  assert.strictEqual(cbor.dekodieren(Buffer.from([0xf7])), undefined);
  // dekodierenErstes lässt den Rest übrig
  const { wert, laenge } = cbor.dekodierenErstes(Buffer.concat([kodieren(7), Buffer.from([0xff, 0xff])]));
  assert.deepStrictEqual([wert, laenge], [7, 1]);
});

test('CBOR: Grenzen und verbotene Formen', () => {
  const wirft = (buf, re, opt) => assert.throws(() => cbor.dekodieren(buf, opt), re);
  wirft(Buffer.from([0x5f, 0x41, 0x00, 0xff]), /unbestimmte Länge/); // indefinite byte string
  wirft(Buffer.from([0x9f, 0x01, 0xff]), /unbestimmte Länge/); // indefinite array
  wirft(Buffer.from([0xbf, 0x01, 0x02, 0xff]), /unbestimmte Länge/); // indefinite map
  wirft(Buffer.from([0xc2, 0x41, 0x00]), /Tags/); // Tag 2
  wirft(Buffer.from([0xfb, 0, 0, 0, 0, 0, 0, 0, 0]), /Gleitkomma/); // float64
  wirft(Buffer.from([0x1c]), /reserviert/); // info 28
  wirft(Buffer.from([0x1b, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff]), /zu groß/);
  wirft(Buffer.from([0x45, 1, 2]), /zu kurz/); // Byte-String länger als die Daten
  wirft(Buffer.from([0x5a, 0xff, 0xff, 0xff, 0xff]), /zu kurz/); // 4 GB angekündigt
  wirft(Buffer.from([0x62, 0xc3, 0x28]), /UTF-8/);
  wirft(kodieren(new Map([[1, 1]])).subarray(0, 2), /zu kurz/);
  wirft(Buffer.concat([kodieren(1), Buffer.from([0])]), /nach dem Ende/);
  wirft(Buffer.from([0xa2, 0x01, 0x01, 0x01, 0x02]), /doppelter/);
  wirft(Buffer.from([0xa1, 0x80, 0x01]), /Map-Schlüssel/); // Array als Schlüssel
  wirft(Buffer.alloc(0), /leer/);
  // Tiefe: 20 verschachtelte Arrays
  wirft(Buffer.concat([Buffer.alloc(20, 0x81), Buffer.from([0x01])]), /tief/);
  // Anzahl: Array mit 1000 Elementen
  wirft(Buffer.concat([Buffer.from([0x99, 0x03, 0xe8]), Buffer.alloc(1000, 0x01)]), /zu viele/);
  wirft(Buffer.alloc(70000, 0x01), /zu groß/);
});

// ---- Registrierung ----

test('Registrierung: Optionen nur ES256, UV Pflicht, residentKey, excludeCredentials', () => {
  const u = umgebung();
  const o = passkey.registrierungsOptionen(u.db, { rpId: RP_ID, challenge: 'abc' });
  assert.deepStrictEqual(o.pubKeyCredParams, [{ type: 'public-key', alg: -7 }]);
  assert.deepStrictEqual(o.rp, { id: RP_ID, name: 'HEX-FARM' });
  assert.strictEqual(o.authenticatorSelection.userVerification, 'required');
  assert.strictEqual(o.authenticatorSelection.residentKey, 'required');
  assert.strictEqual(o.attestation, 'none');
  assert.strictEqual(Buffer.from(o.user.id, 'base64url').length, 16);
  assert.strictEqual(o.user.name, 'hexfarm');
  assert.deepStrictEqual(o.excludeCredentials, []);
  // gleicher Benutzer-Handle für alle Passkeys
  assert.strictEqual(passkey.registrierungsOptionen(u.db, { rpId: RP_ID, challenge: 'x' }).user.id, o.user.id);
  u.registriert();
  const o2 = passkey.registrierungsOptionen(u.db, { rpId: RP_ID, challenge: 'y' });
  assert.deepStrictEqual(o2.excludeCredentials.map((c) => c.id), [u.auth.id]);
});

test('Registrierung + Anmeldung mit im Test erzeugtem Schlüssel', () => {
  const u = umgebung();
  const { erg, id } = u.registriert();
  assert.strictEqual(erg.credentialId, u.auth.id);
  assert.deepStrictEqual(erg.transports, ['internal', 'hybrid']);
  const zeile = passkey.holen(u.db, id);
  assert.strictEqual(zeile.name, 'Mac');
  assert.strictEqual(JSON.parse(zeile.public_key_jwk).crv, 'P-256');
  assert.ok(!('d' in JSON.parse(zeile.public_key_jwk)), 'nur öffentlicher Schlüssel');

  const o = passkey.anmeldeOptionen({ rpId: RP_ID, challenge: u.ch.neu('anmelden') });
  assert.deepStrictEqual(o.allowCredentials, [], 'discoverable: keine Liste');
  assert.strictEqual(o.userVerification, 'required');
  const a = u.an(u.auth.anmelden(o, { userHandle: passkey.benutzerId(u.db) }));
  assert.strictEqual(a.passkey.id, id);
  assert.strictEqual(a.signCount, 1);
  passkey.benutzt(u.db, id, a.signCount);
  assert.strictEqual(passkey.holen(u.db, id).sign_count, 1);
  assert.ok(passkey.holen(u.db, id).last_used > 0);
});

test('Registrierung abgelehnt: falsche Origin, falscher rpId, UV fehlt, UP fehlt, Challenge doppelt/fremd, alg ≠ -7', () => {
  const u = umgebung();
  const neu = () => passkey.registrierungsOptionen(u.db, { rpId: RP_ID, challenge: u.ch.neu('registrieren') });
  assert.throws(() => u.reg(u.auth.registrieren(neu(), { origin: 'https://hexfarm.test.ts.net:8443' })), /Herkunft/);
  assert.throws(() => u.reg(u.auth.registrieren(neu(), { origin: 'http://hexfarm.test.ts.net' })), /Herkunft/);
  assert.throws(() => u.reg(u.auth.registrieren(neu(), { rpId: 'boese.ts.net' })), /rpId/);
  assert.throws(() => u.reg(u.auth.registrieren(neu(), { flags: FLAGS.UP | FLAGS.AT })), /Touch ID|UV/);
  assert.throws(() => u.reg(u.auth.registrieren(neu(), { flags: FLAGS.UV | FLAGS.AT })), /UP/);
  assert.throws(() => u.reg(u.auth.registrieren(neu(), { typ: 'webauthn.get' })), /type/);
  assert.throws(() => u.reg(u.auth.registrieren(neu(), { alg: -8 })), /ES256/);
  assert.throws(() => u.reg(u.auth.registrieren(neu(), { alg: -257 })), /ES256/);
  assert.throws(() => u.reg(u.auth.registrieren(neu(), { id: 'AAAAAAAAAAAAAAAAAAAAAA' })), /Credential-ID/);
  assert.throws(() => u.reg(u.auth.registrieren(neu(), { attStmt: new Map([['x', 1]]) })), /none/);
  assert.throws(() => u.reg(u.auth.registrieren({ challenge: 'erfunden' })), /Challenge/);
  // Challenge für „anmelden" taugt nicht zum Registrieren
  assert.throws(() => u.reg(u.auth.registrieren({ challenge: u.ch.neu('anmelden') })), /Challenge/);
  // wiederverwendete Challenge
  const o = neu();
  u.reg(u.auth.registrieren(o));
  assert.throws(() => u.reg(u.auth.registrieren(o)), /Challenge/);
  // Punkt nicht auf der Kurve
  const kaputt = new Map([[1, 2], [3, -7], [-1, 1], [-2, Buffer.alloc(32, 1)], [-3, Buffer.alloc(32, 2)]]);
  assert.throws(() => u.reg(u.auth.registrieren(neu(), { cose: kaputt })), /P-256/);
  // Müll statt attestationObject
  const a = u.auth.registrieren(neu());
  a.response.attestationObject = Buffer.from([0x9f, 0xff]).toString('base64url');
  assert.throws(() => u.reg(a), /attestationObject/);
});

test('Challenge läuft nach 5 Minuten ab', () => {
  let jetzt = 1_000_000;
  const ch = new passkey.Herausforderungen({ uhr: () => jetzt });
  const c = ch.neu('anmelden');
  jetzt += 5 * 60000 + 1;
  assert.strictEqual(ch.einloesen(c, 'anmelden'), false);
  const c2 = ch.neu('bestaetigen', { sitzung: 's1' });
  assert.strictEqual(ch.einloesen(c2, 'bestaetigen', { sitzung: 's2' }), false, 'andere Sitzung');
  const klein = new passkey.Herausforderungen({ max: 3 });
  const erste = klein.neu('anmelden');
  for (let i = 0; i < 5; i += 1) klein.neu('anmelden');
  assert.ok(klein.offen.size <= 3, 'Speicher begrenzt');
  assert.strictEqual(klein.einloesen(erste, 'anmelden'), false);
});

// ---- Anmeldung ----

test('Anmeldung abgelehnt: Zähler rückwärts, falsche Signatur, unbekannter Passkey, UV fehlt, falsche Origin/rpId, Challenge doppelt', () => {
  const u = umgebung();
  const { id } = u.registriert();
  const o = () => passkey.anmeldeOptionen({ rpId: RP_ID, challenge: u.ch.neu('anmelden') });
  const a = u.an(u.auth.anmelden(o(), { zaehler: 10 }));
  passkey.benutzt(u.db, id, a.signCount);
  assert.throws(() => u.an(u.auth.anmelden(o(), { zaehler: 10 })), /Zähler/);
  assert.throws(() => u.an(u.auth.anmelden(o(), { zaehler: 3 })), /Zähler/);
  assert.throws(() => u.an(u.auth.anmelden(o(), { zaehler: 0 })), /Zähler/, 'gespeicherter Zähler > 0, neuer 0');
  const fremd = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey;
  assert.throws(() => u.an(u.auth.anmelden(o(), { zaehler: 11, schluessel: fremd })), /Signatur/);
  assert.throws(() => u.an(u.auth.anmelden(o(), { zaehler: 11, id: 'AAAAAAAAAAAAAAAAAAAAAA' })), /nicht \(mehr\) registriert/);
  assert.throws(() => u.an(u.auth.anmelden(o(), { zaehler: 11, flags: FLAGS.UP })), /Touch ID|UV/);
  assert.throws(() => u.an(u.auth.anmelden(o(), { zaehler: 11, origin: 'https://evil.example' })), /Herkunft/);
  assert.throws(() => u.an(u.auth.anmelden(o(), { zaehler: 11, rpId: 'test.ts.net' })), /rpId/);
  assert.throws(() => u.an(u.auth.anmelden(o(), { zaehler: 11, typ: 'webauthn.create' })), /type/);
  assert.throws(() => u.an(u.auth.anmelden(o(), { zaehler: 11, userHandle: 'AAAAAAAAAAAAAAAAAAAAAA' })), /Benutzer-Handle/);
  const opt = o();
  u.an(u.auth.anmelden(opt, { zaehler: 11 }));
  assert.throws(() => u.an(u.auth.anmelden(opt, { zaehler: 12 })), /Challenge/, 'wiederverwendete Challenge');
  // Bestätigungs-Challenge taugt nicht zur Anmeldung und umgekehrt
  assert.throws(() => u.an(u.auth.anmelden({ challenge: u.ch.neu('bestaetigen') }, { zaehler: 13 })), /Challenge/);
  // Signatur über andere Daten (authData verändert)
  const b = u.auth.anmelden(o(), { zaehler: 14 });
  const ad = Buffer.from(b.response.authenticatorData, 'base64url');
  ad.writeUInt32BE(99, 33);
  b.response.authenticatorData = ad.toString('base64url');
  assert.throws(() => u.an(b), /Signatur/);
});

test('Zähler 0/0 (synchronisierte Passkeys) bleibt erlaubt', () => {
  const u = umgebung();
  const { id } = u.registriert();
  for (let i = 0; i < 3; i += 1) {
    const a = u.an(u.auth.anmelden(passkey.anmeldeOptionen({ rpId: RP_ID, challenge: u.ch.neu('anmelden') }), { zaehler: 0 }));
    passkey.benutzt(u.db, id, a.signCount);
  }
  assert.strictEqual(passkey.holen(u.db, id).sign_count, 0);
});

test('Passkey-Verwaltung: Name wird gesäubert, doppelte Credential-ID abgelehnt, entfernen', () => {
  const u = umgebung();
  const { erg, id } = u.registriert();
  assert.throws(() => passkey.speichern(u.db, { ...erg, name: 'nochmal' }), /schon registriert/);
  passkey.umbenennen(u.db, id, '  Mac\u0000\n<b>Büro</b>  '.repeat(5));
  const n = passkey.holen(u.db, id).name;
  assert.ok(n.length <= 40 && !/[\u0000\n]/.test(n));
  assert.strictEqual(passkey.anzahl(u.db), 1);
  assert.ok(passkey.entfernen(u.db, id));
  assert.strictEqual(passkey.anzahl(u.db), 0);
});

// ---- Notfall-Code ----

test('Notfall-Code: 15 min, einmalig, nur Hash gespeichert, neuer Code ersetzt alten', () => {
  const db = testDb();
  const T = 1_700_000_000_000;
  const { code, gueltigBis } = passkey.notfallCodeErzeugen(db, T);
  assert.match(code, /^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/);
  assert.strictEqual(gueltigBis, T + 15 * 60000);
  const zeilen = db.prepare('SELECT * FROM notfall_code').all();
  assert.strictEqual(zeilen.length, 1);
  assert.ok(!JSON.stringify(zeilen).includes(code.replace(/-/g, '')), 'Code steht nicht im Klartext in der DB');
  assert.ok(passkey.notfallCodeGueltig(db, code.toLowerCase(), T + 1000), 'Groß/klein und Bindestriche egal');
  assert.ok(!passkey.notfallCodeGueltig(db, 'AAAA-AAAA-AAAA', T));
  assert.ok(passkey.notfallCodeEinloesen(db, code, T + 2000));
  assert.ok(!passkey.notfallCodeEinloesen(db, code, T + 3000), 'nur einmal');
  assert.ok(!passkey.notfallCodeGueltig(db, code, T + 3000));
  // Ablauf
  const b = passkey.notfallCodeErzeugen(db, T);
  assert.ok(!passkey.notfallCodeEinloesen(db, b.code, T + 15 * 60000 + 1), 'abgelaufen');
  // neuer Code macht den alten ungültig
  const c1 = passkey.notfallCodeErzeugen(db, T).code;
  const c2 = passkey.notfallCodeErzeugen(db, T).code;
  assert.ok(!passkey.notfallCodeGueltig(db, c1, T));
  assert.ok(passkey.notfallCodeGueltig(db, c2, T));
});

test('authData mit Extensions (ED) und Reste werden erkannt', () => {
  const u = umgebung();
  const a = u.auth.registrieren({ challenge: u.ch.neu('registrieren') });
  const ao = cbor.dekodieren(Buffer.from(a.response.attestationObject, 'base64url'));
  const ad = ao.get('authData');
  const mitExt = Buffer.concat([ad, kodieren(new Map([['credProtect', 2]]))]);
  mitExt[32] |= FLAGS.ED;
  const gelesen = passkey.authDatenLesen(mitExt);
  assert.ok(gelesen.ed && gelesen.at);
  assert.throws(() => passkey.authDatenLesen(Buffer.concat([ad, Buffer.from([1])])), /nach dem Ende/);
  assert.throws(() => passkey.authDatenLesen(ad.subarray(0, 30)), /zu kurz/);
});
