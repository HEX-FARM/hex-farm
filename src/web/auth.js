// ============================================================
//  Login für einen Benutzer – ohne express-session.
//  Sitzungsschlüssel aus der .env (SESSION_SECRET) oder von HEX-FARM selbst erzeugt (src/geheim.js).
//  Anmeldung per Passkey (src/web/passkey.js). Den ersten Passkey legt man mit dem
//  Einrichtungscode an (hex-farm access bzw. tools/zugang-notfall.js, nie im Log) – oder, wenn LOGIN_HASH gesetzt ist, mit dem
//  Passwort. Einen weiteren ohne Passkey nur mit Notfall-Code (und ggf. Passwort).
//  Cookie: <art>.<passkey>.<ablauf>.<hmac>  (HttpOnly, SameSite=Strict,
//  Secure bei https-PUBLIC_URL)
//  Hash-Format: scrypt:<N>:<salt hex>:<hash hex>   (npm run passwort)
//  Doppelpunkt statt „$", weil docker compose „$" in env-Dateien ersetzt.
//  Alte Hashes mit „$" werden weiter akzeptiert.
// ============================================================
const crypto = require('crypto');

const { zugang } = require('../config');
const { t } = require('../sprache');

const COOKIE = 'hexfarm';
const COOKIE_STUFE = 'hexfarm_uv';
// Unter https mit Präfix „__Host-": nur über https, ohne Domain, Pfad / – andere Rechner im selben Tailnet können sie
// weder setzen noch überschreiben. (Ein https-Dienst auf einem anderen Port DESSELBEN Rechners könnte es, weil Cookies
// Ports nicht trennen – das führt höchstens zum Abmelden, nie zu fremdem Zugriff.)
const namen = (config) => (zugang(config).secure
  ? { sitzung: `__Host-${COOKIE}`, stufe: `__Host-${COOKIE_STUFE}` } : { sitzung: COOKIE, stufe: COOKIE_STUFE });
const SCRYPT_LEN = 32;

function hashErzeugen(passwort, N = 16384) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(String(passwort), salt, SCRYPT_LEN, { N });
  return `scrypt:${N}:${salt.toString('hex')}:${hash.toString('hex')}`;
}

function passwortPruefen(passwort, gespeichert) {
  const teile = String(gespeichert || '').trim().replace(/^['"]|['"]$/g, '').split(/[$:]/);
  if (teile.length !== 4 || teile[0] !== 'scrypt') return false;
  const N = parseInt(teile[1], 10);
  const salt = Buffer.from(teile[2], 'hex');
  const soll = Buffer.from(teile[3], 'hex');
  if (!N || N > 1048576 || !salt.length || soll.length !== SCRYPT_LEN) return false;
  const ist = crypto.scryptSync(String(passwort), salt, SCRYPT_LEN, { N });
  return crypto.timingSafeEqual(ist, soll);
}

const signieren = (geheim, wert) => crypto.createHmac('sha256', geheim).update(String(wert)).digest('hex');
const gleich = (a, b) => {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};

// ---- Sitzung ----
// Cookie v2: <art>.<passkey-id>.<ablauf>.<hmac>
//   art = voll         normale Sitzung, gebunden an den Passkey, mit dem sie
//                      entstand – wird der Passkey entfernt, endet sie sofort
//   art = einrichtung  nach Einrichtungscode bzw. Passwort, solange es KEINEN Passkey gibt: 15 min,
//                      nur um den ersten Passkey anzulegen (siehe EINRICHTUNG);
//                      wird ungültig, sobald irgendein Passkey existiert
//   art = notfall      nach Notfall-Code (+ Passwort, falls gesetzt): 15 min, nur um einen
//                      neuen Passkey anzulegen
// Alte v1-Cookies (<ablauf>.<hmac>) gelten nicht mehr → einmal neu anmelden.
const ARTEN = ['voll', 'einrichtung', 'notfall'];
const nurEinrichten = (art) => art === 'einrichtung' || art === 'notfall';
const EINRICHTUNG_MIN = 15;

// Zufallswert je Passkey (passkey.sitzung_nonce) steckt im Cookie und in der
// Signatur. Die Sitzung gilt nur, solange er in der DB noch derselbe ist
// (Passkey entfernt, ID neu vergeben oder abgemeldet → ungültig).
const NONCE = /^[0-9a-f]{1,64}$/;
function sitzungWert(geheim, { art = 'voll', passkey = 0, ablauf, nonce = '0' }) {
  if (!ARTEN.includes(art)) throw new Error('unbekannte Sitzungsart');
  const pk = Math.max(0, parseInt(passkey, 10) || 0);
  const a = Math.floor(Number(ablauf));
  const n = NONCE.test(String(nonce)) ? String(nonce) : '0';
  return `${art}.${pk}.${a}.${n}.${signieren(geheim, `hexfarm-sitzung-v3|${art}|${pk}|${a}|${n}`)}`;
}

// → { art, passkey, ablauf, nonce } oder null (prüft Signatur und Ablauf)
function sitzungLesen(geheim, wert, jetzt = Date.now()) {
  if (!geheim || !wert) return null;
  // Zahlen ohne führende Nullen: genau eine Schreibweise je signiertem Wert
  const m = /^(voll|einrichtung|notfall)\.(0|[1-9]\d{0,11})\.([1-9]\d{0,14})\.([0-9a-f]{1,64})\.([0-9a-f]{64})$/.exec(String(wert));
  if (!m) return null;
  const [, art, pk, ablauf, nonce, sig] = m;
  if (Number(ablauf) < jetzt) return null;
  if (!gleich(signieren(geheim, `hexfarm-sitzung-v3|${art}|${Number(pk)}|${Number(ablauf)}|${nonce}`), sig)) return null;
  return { art, passkey: Number(pk), ablauf: Number(ablauf), nonce };
}

// volle Sitzung für <tage> Tage (Kurzform, v. a. für Tests)
function cookieWert(geheim, tage, jetzt = Date.now(), { art = 'voll', passkey = 0, nonce = '0' } = {}) {
  return sitzungWert(geheim, { art, passkey, ablauf: jetzt + tage * 86400000, nonce });
}
const cookieGueltig = (geheim, wert, jetzt = Date.now()) => Boolean(sitzungLesen(geheim, wert, jetzt));

// Kommt ein Name doppelt vor (z. B. ein von einem Nachbar-Dienst untergeschobenes Cookie), gilt er als leer:
// lieber abgemeldet als mit einem fremden Wert weiter.
function cookiesLesen(req) {
  const aus = Object.create(null);
  const gesehen = new Set();
  for (const teil of String(req.headers.cookie || '').split(';')) {
    const i = teil.indexOf('=');
    if (i <= 0) continue;
    const name = teil.slice(0, i).trim();
    if (gesehen.has(name)) { aus[name] = ''; continue; }
    gesehen.add(name);
    // fremde, kaputte Cookies (andere Apps auf demselben Rechner) dürfen nichts blockieren
    try { aus[name] = decodeURIComponent(teil.slice(i + 1).trim()); } catch (e) { aus[name] = ''; }
  }
  return aus;
}
const sitzungsCookie = (req, config) => cookiesLesen(req)[namen(config).sitzung] || '';

// Einfache Bremse gegen Durchprobieren: 5 Fehlversuche je IP und 10 Minuten
// (Passwort, Notfall-Code und Passkey-Anmeldung zählen gemeinsam).
// Hinter tailscale serve (HINTER_PROXY=1) ist req.ip die Tailnet-Adresse des Geräts.
const versuche = new Map();
function gebremst(ip, jetzt = Date.now()) {
  const v = (versuche.get(ip) || []).filter((z) => jetzt - z < 600000);
  if (v.length) versuche.set(ip, v); else versuche.delete(ip);
  return v.length >= 5;
}
function fehlversuch(ip, jetzt = Date.now()) {
  const v = versuche.get(ip) || [];
  v.push(jetzt);
  versuche.set(ip, v.slice(-20));
  if (versuche.size > 1000) versuche.delete(versuche.keys().next().value);
}
// Zusätzlich für Code und Passwort eine Grenze über alle Adressen: wer die Absender-Adresse fälschen kann
// (z. B. ein Prozess auf dem Rechner selbst über X-Forwarded-For), kommt so trotzdem nicht weit.
// Passkey-Anmeldungen zählen hier nicht – sonst könnte jeder im Tailnet den Inhaber aussperren.
const GESAMT_MAX = 30;
let gesamt = [];
function gebremstGeheim(ip, jetzt = Date.now()) {
  gesamt = gesamt.filter((z) => jetzt - z < 600000);
  return gebremst(ip, jetzt) || gesamt.length >= GESAMT_MAX;
}
function fehlversuchGeheim(ip, jetzt = Date.now()) {
  fehlversuch(ip, jetzt);
  gesamt.push(jetzt);
  if (gesamt.length > 200) gesamt = gesamt.slice(-200);
}
const bremseZuruecksetzen = () => { versuche.clear(); gesamt = []; };

// Anfrage direkt vom Rechner selbst: Loopback-Adresse (127.0.0.0/8, ::1, ::ffff:127.x)
const vomRechnerSelbst = (ip) => /^(?:::ffff:)?127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(String(ip || '')) || ip === '::1';
// LOGIN_AUS nur für Aufrufe direkt auf diesem Rechner: über einen Proxy (tailscale serve setzt X-Forwarded-*)
// oder aus dem Netz nie
const ueberProxy = (req) => Boolean(req.get('x-forwarded-for') || req.get('x-forwarded-host') || req.get('forwarded')
  || req.get('tailscale-user-login'));

// Offen ohne Login: Gesundheit, Login-Seite, statische Dateien, Passkey-Anmeldung
// /sw.js: Service Worker muss ohne Login ladbar sein (Browser aktualisiert ihn selbst)
const OFFEN = [/^\/gesundheit$/, /^\/login$/, /^\/static\//, /^\/sw\.js$/, /^\/api\/passkey\/anmelden\/(?:start|ende)$/];
// Mit Einrichtungs-/Notfall-Sitzung nur: Passkey anlegen
const EINRICHTUNG = [/^\/geraete$/, /^\/api\/passkey\/registrieren\/(?:start|ende)$/, /^\/logout$/];

// Anmeldung möglich, sobald es einen Sitzungsschlüssel gibt (starten() ergänzt ihn, wenn er in der .env fehlt).
// Das Passwort (LOGIN_HASH) ist nur noch eine Möglichkeit, den ersten Passkey anzulegen.
function eingerichtet(config) {
  return Boolean(config.SESSION_SECRET);
}
const mitPasswort = (config) => Boolean(config.LOGIN_HASH);

// Sitzung aus dem Cookie – volle Sitzungen nur, solange ihr Passkey existiert;
// Einrichtung (nur Passwort) nur, solange es noch gar keinen Passkey gibt
function sitzungPruefen(config, db) {
  const passkeyNonce = db ? db.prepare('SELECT sitzung_nonce AS n FROM passkey WHERE id = ?') : null;
  const irgendeiner = db ? db.prepare('SELECT 1 FROM passkey LIMIT 1') : null;
  const zugangNonce = db ? db.prepare("SELECT wert FROM einstellung WHERE schluessel = 'zugang_sitzung'") : null;
  return (req, jetzt = Date.now()) => {
    if (!eingerichtet(config) || !db) return null;
    const s = sitzungLesen(config.SESSION_SECRET, sitzungsCookie(req, config), jetzt);
    if (!s) return null;
    if (s.art === 'voll') {
      const zeile = s.passkey > 0 ? passkeyNonce.get(s.passkey) : null;
      if (!zeile || !zeile.n || !gleich(zeile.n, s.nonce)) return null;
    } else {
      // Einrichtungs-/Notfall-Sitzung: nur die zuletzt ausgegebene und nur bis zum ersten Passkey damit
      const z = zugangNonce.get();
      if (!z || !z.wert || !gleich(z.wert, s.nonce)) return null;
    }
    if (s.art === 'einrichtung' && irgendeiner.get()) return null;
    return s;
  };
}

// Einrichtungs-/Notfall-Sitzung: neuer Zufallswert (macht jede ältere ungültig) bzw. beenden
function zugangSitzungNeu(db) {
  const nonce = crypto.randomBytes(16).toString('hex');
  db.prepare("INSERT INTO einstellung (schluessel, wert) VALUES ('zugang_sitzung', ?) ON CONFLICT(schluessel) DO UPDATE SET wert = excluded.wert").run(nonce);
  return nonce;
}
const zugangSitzungBeenden = (db) => db.prepare("DELETE FROM einstellung WHERE schluessel = 'zugang_sitzung'").run();

function middleware(config, db) {
  const pruefen = sitzungPruefen(config, db);
  return (req, res, next) => {
    if (config.LOGIN_AUS) {
      // auch der Host-Kopf muss lokal sein: sonst könnte eine besuchte Webseite ihren Namen auf 127.0.0.1 zeigen
      // lassen (DNS-Rebinding) und ohne Anmeldung zugreifen (Nachprüfung 24.11.)
      const host = String(req.get('host') || '').replace(/:\d{1,5}$/, '').toLowerCase();
      const lokalerHost = host === 'localhost' || host === '127.0.0.1' || host === '[::1]';
      if (!vomRechnerSelbst(req.socket && req.socket.remoteAddress) || ueberProxy(req) || !lokalerHost) {
        return res.status(403).send(t('LOGIN_OFF=1 only applies to requests directly on this computer (development).'));
      }
      req.sitzung = { art: 'voll', passkey: 0, loginAus: true };
      return next();
    }
    if (OFFEN.some((r) => r.test(req.path))) return next();
    const s = pruefen(req);
    const api = req.path.startsWith('/api/') || req.path.startsWith('/kamera/');
    if (s && s.art === 'voll') {
      req.sitzung = s;
      return next();
    }
    if (s && nurEinrichten(s.art)) {
      req.sitzung = s;
      if (EINRICHTUNG.some((r) => r.test(req.path))) return next();
      if (api) return res.status(403).json({ ok: false, meldung: t('Create a passkey first (Devices & passkeys).') });
      return res.redirect('/geraete');
    }
    if (api) return res.status(401).json({ ok: false, meldung: 'Nicht angemeldet' });
    return res.redirect(`/login?weiter=${encodeURIComponent(req.originalUrl)}`);
  };
}

function cookieOptionen(config, maxAge) {
  return { httpOnly: true, sameSite: 'strict', secure: zugang(config).secure, maxAge, path: '/' };
}

// art 'voll' (an Passkey gebunden) oder 'einrichtung'/'notfall' (15 min)
function sitzungSetzen(res, config, { art = 'voll', passkey = 0, nonce = '0', jetzt = Date.now() } = {}) {
  const dauer = nurEinrichten(art) ? EINRICHTUNG_MIN * 60000 : config.SESSION_TAGE * 86400000;
  const wert = sitzungWert(config.SESSION_SECRET, { art, passkey, ablauf: jetzt + dauer, nonce });
  const n = namen(config);
  res.cookie(n.sitzung, wert, cookieOptionen(config, dauer));
  res.clearCookie(n.stufe, cookieOptionen(config, 0));
  return wert;
}

function cookieLoeschen(res, config) {
  const n = namen(config);
  res.clearCookie(n.sitzung, cookieOptionen(config, 0));
  res.clearCookie(n.stufe, cookieOptionen(config, 0));
  // alte Namen von vor 0.10 (ohne Präfix) gleich mit
  if (n.sitzung !== COOKIE) { res.clearCookie(COOKIE, { path: '/' }); res.clearCookie(COOKIE_STUFE, { path: '/' }); }
}

// ---- Zweite Bestätigung (Step-up) ----
// Nach frischer Touch-ID-Bestätigung: Cookie hexfarm_uv, 5 min gültig, an die
// aktuelle Sitzung gebunden. Pflicht für Drucker ändern, Passkey anlegen/entfernen.
const STUFE_MS = 5 * 60000;
const stufeSig = (geheim, ablauf, sitzung) => signieren(geheim, `hexfarm-stufe|${ablauf}|${sitzung}`);

function stufeSetzen(req, res, config, jetzt = Date.now()) {
  const sitzung = sitzungsCookie(req, config);
  const ablauf = jetzt + STUFE_MS;
  res.cookie(namen(config).stufe, `${ablauf}.${stufeSig(config.SESSION_SECRET, ablauf, sitzung)}`, cookieOptionen(config, STUFE_MS));
  return ablauf;
}

function stufeGueltig(req, config, jetzt = Date.now()) {
  if (config.LOGIN_AUS) return true; // Entwicklung ohne Login: keine Bestätigung
  if (!config.SESSION_SECRET) return false;
  const c = cookiesLesen(req);
  const n = namen(config);
  const m = /^([1-9]\d{0,14})\.([0-9a-f]{64})$/.exec(c[n.stufe] || '');
  if (!m || Number(m[1]) < jetzt || Number(m[1]) > jetzt + STUFE_MS) return false;
  return gleich(stufeSig(config.SESSION_SECRET, Number(m[1]), c[n.sitzung] || ''), m[2]);
}

// Formulare nur von HEX-FARM selbst annehmen. SameSite=Strict reicht nicht
// ganz: andere Ports auf demselben Rechner gelten als „same-site". Moderne Browser senden
// Sec-Fetch-Site; ältere nur Origin (hinter tailscale serve zählt X-Forwarded-Host).
function herkunftPruefen(req, res, next) {
  if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') return next();
  const sfs = req.get('sec-fetch-site');
  if (sfs) {
    if (sfs === 'same-origin' || sfs === 'none') return next();
    return res.status(403).send(t('Refused: the request did not come from HEX-FARM.'));
  }
  const origin = req.get('origin');
  if (!origin) {
    // weder Sec-Fetch-Site noch Origin: Skripte (curl) dürfen – aber nicht mit einer Sitzung im Gepäck (sehr alter
    // Browser oder untergeschobene Anfrage); Formulare der eigenen Seite senden immer einen der beiden Köpfe
    const c = cookiesLesen(req);
    if (c[COOKIE] || c[`__Host-${COOKIE}`]) return res.status(403).send('Abgelehnt: Anfrage ohne Herkunft.');
    return next();
  }
  let host = null;
  try { host = new URL(origin).host; } catch (e) { host = null; }
  // X-Forwarded-Host nur vom eigenen Proxy (tailscale serve auf diesem Rechner, „trust proxy" in server.js)
  const vertraut = req.app && typeof req.app.get === 'function' ? req.app.get('trust proxy fn') : null;
  const vomProxy = typeof vertraut === 'function' && req.socket && vertraut(req.socket.remoteAddress, 0);
  const erlaubt = [req.get('host'), vomProxy ? req.get('x-forwarded-host') : null].filter(Boolean);
  if (host && erlaubt.includes(host)) return next();
  return res.status(403).send(t('Refused: the request did not come from HEX-FARM.'));
}

// nur relative Weiterleitungen innerhalb der App
const sichererPfad = (p) => (typeof p === 'string' && /^\/(?!\/)[^\s\\]*$/.test(p) ? p : '/');

// Befehl für einen Einrichtungs- oder Notfall-Code auf dem HEX-FARM-Rechner (install.sh legt ihn an)
const ZUGANG_BEFEHL = 'hex-farm access';

module.exports = {
  ZUGANG_BEFEHL, hashErzeugen, passwortPruefen, cookieWert, cookieGueltig, sitzungWert, sitzungLesen, sitzungPruefen,
  middleware, sitzungSetzen, cookieLoeschen, cookiesLesen, sitzungsCookie, namen, eingerichtet, mitPasswort,
  gebremstGeheim, fehlversuchGeheim, vomRechnerSelbst, ueberProxy, zugangSitzungNeu, zugangSitzungBeenden,
  stufeSetzen, stufeGueltig, gebremst, fehlversuch, bremseZuruecksetzen, nurEinrichten,
  sichererPfad, herkunftPruefen, COOKIE, COOKIE_STUFE, OFFEN, EINRICHTUNG, STUFE_MS, EINRICHTUNG_MIN,
};
