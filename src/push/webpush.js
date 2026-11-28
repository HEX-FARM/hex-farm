// ============================================================
//  WEB PUSH – eigene Umsetzung mit node:crypto (kein web-push-Paket).
//   • VAPID (RFC 8292): JWT ES256, aud = Origin des Endpunkts, exp ≤ 12 h,
//     sub = PUSH_KONTAKT
//   • Verschlüsselung (RFC 8291 / RFC 8188 aes128gcm): ephemerer ECDH-P-256,
//     HKDF-SHA-256, ein Datensatz, rs 4096, Trenner 0x02
//   • Nur erlaubte Push-Dienste (endpunktPruefen – beim Abonnieren UND Senden)
//   • EINZIGE Datei in src/, die 'https' benutzt (statischer Test). 10 s
//     Timeout, keine Weiterleitungen, höchstens 1 KB Antwort wird gelesen.
//  Antwort-Auswertung: 201 ok · 404/410 abgelaufen · 429 warten (Retry-After)
//  · 5xx einmal wiederholen · sonst fehler (Aufrufer zählt, 3× → aus)
// ============================================================
const crypto = require('crypto');
const https = require('https');
const { t } = require('../sprache');

class PushFehler extends Error {}

const b64u = (buf) => Buffer.from(buf).toString('base64url');
function ausB64u(wert, name) {
  if (typeof wert !== 'string' || !wert || wert.length > 400 || !/^[A-Za-z0-9_-]+={0,2}$/.test(wert)) {
    throw new PushFehler(t('{name} is not base64url', { name }));
  }
  return Buffer.from(wert.replace(/=+$/, ''), 'base64url');
}

// ---- Erlaubte Push-Dienste ----
// Apple (Safari/iPhone-Home-Bildschirm), Google (Chrome), Mozilla (Firefox), Microsoft (Edge)
const ERLAUBTE_HOSTS = [
  /^(?:[a-z0-9-]+\.)*push\.apple\.com$/,
  /^fcm\.googleapis\.com$/,
  /^updates\.push\.services\.mozilla\.com$/,
  /^[a-z0-9-]+\.notify\.windows\.com$/,
];

function endpunktPruefen(endpoint) {
  if (typeof endpoint !== 'string' || !endpoint || endpoint.length > 2048) throw new PushFehler(t('Endpoint missing or too long'));
  if (/[\s\\]/.test(endpoint)) throw new PushFehler(t('Endpoint contains forbidden characters'));
  let u;
  try { u = new URL(endpoint); } catch (e) { throw new PushFehler(t('Endpoint is not a URL')); }
  if (u.protocol !== 'https:') throw new PushFehler(t('Endpoint must be https'));
  if (u.username || u.password || endpoint.slice(8).split(/[/?#]/)[0].includes('@')) throw new PushFehler(t('Endpoint must not contain credentials'));
  // auch ein ausdrückliches „:443" ablehnen (URL würde es still entfernen)
  if (u.port || /^https:\/\/[^/?#]*:/i.test(endpoint)) throw new PushFehler('Endpunkt darf keinen Port angeben');
  if (!ERLAUBTE_HOSTS.some((r) => r.test(u.hostname))) throw new PushFehler(t('Push service not allowed: {host}', { host: u.hostname.slice(0, 80) }));
  return u;
}

// Abo aus dem Browser prüfen → { endpoint, p256dh, auth } (base64url)
function aboPruefen(eingabe) {
  if (!eingabe || typeof eingabe !== 'object') throw new PushFehler(t('Subscription missing'));
  const keys = eingabe.keys && typeof eingabe.keys === 'object' ? eingabe.keys : {};
  const url = endpunktPruefen(eingabe.endpoint);
  const p256dh = ausB64u(keys.p256dh, 'p256dh');
  const auth = ausB64u(keys.auth, 'auth');
  if (p256dh.length !== 65 || p256dh[0] !== 0x04) throw new PushFehler(t('p256dh must be an uncompressed P-256 key (65 bytes, 0x04)'));
  try {
    crypto.createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: b64u(p256dh.subarray(1, 33)), y: b64u(p256dh.subarray(33)) }, format: 'jwk' });
  } catch (e) {
    throw new PushFehler(t('p256dh is not on P-256'));
  }
  if (auth.length !== 16) throw new PushFehler(t('auth must be 16 bytes long'));
  return { endpoint: url.href, p256dh: b64u(p256dh), auth: b64u(auth) };
}

// ---- VAPID ----

function vapidSchluessel(privatB64u) {
  const d = ausB64u(String(privatB64u || '').trim(), 'VAPID_PRIVATE');
  if (d.length !== 32) throw new PushFehler(t('VAPID_PRIVATE must be 32 bytes (P-256) long'));
  const ecdh = crypto.createECDH('prime256v1');
  try { ecdh.setPrivateKey(d); } catch (e) { throw new PushFehler(t('VAPID_PRIVATE is not a valid P-256 key')); }
  const pub = ecdh.getPublicKey(); // 65 Byte, 0x04 || x || y
  const privateKey = crypto.createPrivateKey({
    key: { kty: 'EC', crv: 'P-256', d: b64u(d), x: b64u(pub.subarray(1, 33)), y: b64u(pub.subarray(33)) },
    format: 'jwk',
  });
  return { privateKey, oeffentlich: pub, oeffentlichB64: b64u(pub) };
}

// Neues Schlüsselpaar (tools/vapid-schluessel.js)
function vapidErzeugen() {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const priv = privateKey.export({ format: 'jwk' });
  const pub = publicKey.export({ format: 'jwk' });
  const roh = Buffer.concat([Buffer.from([0x04]), Buffer.from(pub.x, 'base64url'), Buffer.from(pub.y, 'base64url')]);
  return { privat: priv.d, oeffentlich: b64u(roh) };
}

const kontaktPruefen = (k) => typeof k === 'string'
  && (/^mailto:[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/.test(k) || /^https:\/\/[^\s<>"]+$/.test(k));

const VAPID_GUELTIG_S = 12 * 3600;

function vapidJwt({ endpoint, kontakt, schluessel, jetzt = Date.now(), gueltigS = VAPID_GUELTIG_S }) {
  const aud = new URL(endpoint).origin;
  const kopf = b64u(JSON.stringify({ typ: 'JWT', alg: 'ES256' }));
  const inhalt = b64u(JSON.stringify({ aud, exp: Math.floor(jetzt / 1000) + Math.min(gueltigS, VAPID_GUELTIG_S), sub: kontakt }));
  const daten = `${kopf}.${inhalt}`;
  const sig = crypto.sign('sha256', Buffer.from(daten), { key: schluessel.privateKey, dsaEncoding: 'ieee-p1363' });
  return `${daten}.${b64u(sig)}`;
}

// ---- RFC 8291: Verschlüsselung ----

const hkdf = (salt, ikm, info, laenge) => Buffer.from(crypto.hkdfSync('sha256', ikm, salt, info, laenge));
const RS = 4096;
const MAX_KLARTEXT = 3000; // Push-Dienste nehmen höchstens 4096 Byte Rumpf an

// Schlüsselableitung (einzeln exportiert, damit der Test die RFC-Zwischenwerte prüfen kann)
function ableiten({ uaPublic, authSecret, salt, asPrivat = null }) {
  const ecdh = crypto.createECDH('prime256v1');
  if (asPrivat) ecdh.setPrivateKey(asPrivat); else ecdh.generateKeys();
  const asPublic = ecdh.getPublicKey();
  const ecdhSecret = ecdh.computeSecret(uaPublic);
  const keyInfo = Buffer.concat([Buffer.from('WebPush: info\0', 'latin1'), uaPublic, asPublic]);
  const ikm = hkdf(authSecret, ecdhSecret, keyInfo, 32);
  const cek = hkdf(salt, ikm, Buffer.from('Content-Encoding: aes128gcm\0', 'latin1'), 16);
  const nonce = hkdf(salt, ikm, Buffer.from('Content-Encoding: nonce\0', 'latin1'), 12);
  return { asPublic, ecdhSecret, ikm, cek, nonce };
}

// → Buffer: salt(16) · rs(4) · idlen(1) · keyid(as_public, 65) · Chiffrat+Tag
function verschluesseln({ p256dh, auth, klartext, salt = crypto.randomBytes(16), asPrivat = null }) {
  const uaPublic = Buffer.isBuffer(p256dh) ? p256dh : ausB64u(p256dh, 'p256dh');
  const authSecret = Buffer.isBuffer(auth) ? auth : ausB64u(auth, 'auth');
  if (uaPublic.length !== 65 || uaPublic[0] !== 0x04) throw new PushFehler(t('p256dh invalid'));
  if (authSecret.length !== 16) throw new PushFehler(t('auth invalid'));
  if (!Buffer.isBuffer(salt) || salt.length !== 16) throw new PushFehler(t('salt must be 16 bytes'));
  const text = Buffer.isBuffer(klartext) ? klartext : Buffer.from(String(klartext), 'utf8');
  if (text.length > MAX_KLARTEXT) throw new PushFehler(t('Message too long'));
  const { asPublic, cek, nonce } = ableiten({ uaPublic, authSecret, salt, asPrivat });
  const c = crypto.createCipheriv('aes-128-gcm', cek, nonce);
  const chiffrat = Buffer.concat([c.update(Buffer.concat([text, Buffer.from([0x02])])), c.final(), c.getAuthTag()]);
  const kopf = Buffer.alloc(21);
  salt.copy(kopf, 0);
  kopf.writeUInt32BE(RS, 16);
  kopf[20] = asPublic.length;
  return Buffer.concat([kopf, asPublic, chiffrat]);
}

// ---- Versand ----

// Standard-Anfrage: https, POST, 10 s, keine Weiterleitungen, ≤ 1 KB Antwort
// agent: nur für Tests (lokaler Server mit Test-Zertifikat) – sonst der Standard-Agent
function httpsAnfrage(url, { headers, body, timeoutMs = 10000, agent }) {
  return new Promise((fertig, abbruch) => {
    let erledigt = false;
    const ende = (fn, wert) => { if (!erledigt) { erledigt = true; fn(wert); } };
    const anfrage = https.request(url, { method: 'POST', headers, timeout: timeoutMs, agent }, (antwort) => {
      const teile = [];
      let gelesen = 0;
      const abschluss = () => ende(fertig, { status: antwort.statusCode, headers: antwort.headers, text: Buffer.concat(teile).toString('utf8') });
      antwort.on('data', (stueck) => {
        if (gelesen < 1024) teile.push(stueck.subarray(0, 1024 - gelesen));
        gelesen += stueck.length;
        if (gelesen >= 1024) { abschluss(); antwort.destroy(); }
      });
      antwort.on('end', abschluss);
      antwort.on('close', abschluss);
      antwort.on('error', (e) => ende(abbruch, e));
    });
    anfrage.on('timeout', () => anfrage.destroy(new Error(t('Timeout ({n} s)', { n: timeoutMs / 1000 }))));
    anfrage.on('error', (e) => ende(abbruch, e));
    anfrage.end(body);
  });
}

// Retry-After: Sekunden oder HTTP-Datum → ms (1 min … 1 h)
function wartezeit(wert, jetzt = Date.now()) {
  let ms = 60000;
  if (/^\d{1,7}$/.test(String(wert || '').trim())) ms = Number(wert) * 1000;
  else if (wert) {
    const tl = Date.parse(wert);
    if (Number.isFinite(tl)) ms = tl - jetzt;
  }
  return Math.min(3600000, Math.max(60000, ms));
}

function auswerten(antwort, jetzt = Date.now()) {
  const status = antwort && Number(antwort.status);
  if (status >= 200 && status <= 202) return { ergebnis: 'ok', status };
  if (status === 404 || status === 410) return { ergebnis: 'abgelaufen', status };
  if (status === 429) {
    const kopf = antwort.headers ? antwort.headers['retry-after'] : null;
    return { ergebnis: 'warten', status, bis: jetzt + wartezeit(kopf, jetzt) };
  }
  if (status >= 500) return { ergebnis: 'server', status };
  return { ergebnis: 'fehler', status };
}

const DRINGLICHKEIT = ['very-low', 'low', 'normal', 'high'];

// abo: { endpoint, p256dh, auth } · nutzlast: Objekt (wird JSON) oder Text
// → { ergebnis: ok|abgelaufen|warten|server|fehler|netz, status?, bis?, fehler? }
async function senden(abo, nutzlast, {
  schluessel, kontakt, ttl = 3600, dringlichkeit = 'normal', thema = null,
  anfrage = httpsAnfrage, warte = (ms) => new Promise((r) => { setTimeout(r, ms).unref(); }), jetzt = Date.now(),
} = {}) {
  if (!schluessel || !kontakt) throw new PushFehler(t('VAPID not set up'));
  const url = endpunktPruefen(abo && abo.endpoint);
  const klartext = typeof nutzlast === 'string' ? nutzlast : JSON.stringify(nutzlast);
  const body = verschluesseln({ p256dh: abo.p256dh, auth: abo.auth, klartext });
  const headers = {
    TTL: String(Math.max(0, Math.min(Math.floor(ttl), 28 * 86400))),
    Urgency: DRINGLICHKEIT.includes(dringlichkeit) ? dringlichkeit : 'normal',
    'Content-Encoding': 'aes128gcm',
    'Content-Type': 'application/octet-stream',
    'Content-Length': String(body.length),
    Authorization: `vapid t=${vapidJwt({ endpoint: url.href, kontakt, schluessel, jetzt })}, k=${schluessel.oeffentlichB64}`,
  };
  if (thema && /^[A-Za-z0-9_-]{1,32}$/.test(thema)) headers.Topic = thema;
  for (let versuch = 0; ; versuch += 1) {
    let antwort;
    try {
      antwort = await anfrage(url, { headers, body, timeoutMs: 10000 });
    } catch (e) {
      return { ergebnis: 'netz', fehler: String(e && e.message ? e.message : e).slice(0, 200) };
    }
    const erg = auswerten(antwort, jetzt);
    if (erg.ergebnis === 'server' && versuch === 0) {
      await warte(2000);
      continue; // 5xx: genau einmal wiederholen
    }
    return erg;
  }
}

module.exports = {
  PushFehler, ERLAUBTE_HOSTS, endpunktPruefen, aboPruefen,
  vapidSchluessel, vapidErzeugen, vapidJwt, kontaktPruefen, VAPID_GUELTIG_S,
  ableiten, verschluesseln, httpsAnfrage, auswerten, wartezeit, senden, b64u, MAX_KLARTEXT,
};
