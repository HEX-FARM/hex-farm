// ============================================================
//  HEX-FARM – Konfiguration
//  Muster: env('NEUER_NAME', 'ALTER_NAME') || Vorgabe. Seit 0.11.0 heißen die Einträge der .env englisch; die früheren
//  deutschen Namen gelten weiter (steht beides da, gilt der englische). Die Schlüssel von config bleiben, wie sie waren.
//  Geheimnisse stehen nie im Code. Fehlen Sitzungsschlüssel, Push-Schlüssel oder Zugangscodes in der
//  .env, erzeugt bzw. verwahrt HEX-FARM sie selbst in <DATEN_DIR>/geheim (src/geheim.js) – die .env hat Vorrang.
// ============================================================
require('dotenv').config({ quiet: true });
const path = require('path');
const { t } = require('./sprache');

const WURZEL = path.join(__dirname, '..');

const zahl = (wert, vorgabe) => {
  const n = parseInt(wert, 10);
  return Number.isFinite(n) ? n : vorgabe;
};
const schalter = (wert) => ['1', 'true', 'yes', 'on', 'ja', 'an'].includes(String(wert || '').trim().toLowerCase());
// Wert aus der Umgebung: der englische Name, sonst der frühere (leer zählt als nicht gesetzt)
const env = (neu, alt) => {
  const w = process.env[neu];
  if (w !== undefined && w !== '') return w;
  return alt ? process.env[alt] : undefined;
};
// .env-Namen: englisch → früher (Doku: docs/configuration.md)
// (als Paare, nicht NAME: 'wert' – das hielte die Veröffentlichungs-Prüfung für ein Geheimnis mit Wert)
const FRUEHER = Object.freeze(Object.fromEntries([
  ['DATA_DIR', 'DATEN_DIR'], ['LOGIN_OFF', 'LOGIN_AUS'], ['SESSION_DAYS', 'SESSION_TAGE'], ['BEHIND_PROXY', 'HINTER_PROXY'],
  ['VAPID_PRIVATE', 'VAPID_PRIVAT'], ['PUSH_CONTACT', 'PUSH_KONTAKT'], ['DEMAND_SOURCE_URL', 'PACKSTATION_URL'], ['DEMAND_SOURCE_MIN', 'PACKSTATION_MIN'],
  ['DEMAND_SOURCE_NAME', 'BEDARFSQUELLE_NAME'], ['PRINTERS_FILE', 'DRUCKER_DATEI'], ['HMS_TEXTS', 'HMS_TEXTE'], ['CAMERA_MAX_PARALLEL', 'KAMERA_MAX_PARALLEL'],
  ['CAMERA_MAX_6000', 'KAMERA_MAX_6000'], ['CAMERA_RTSPS_MODE', 'KAMERA_RTSPS_MODUS'], ['SIM_ALL', 'SIM_ALLE'], ['SIM_SPEED', 'SIM_TEMPO'],
]));
const wert = (neu) => env(neu, FRUEHER[neu]);
// P2S-Kamera: live | still (früher „standbild“) – intern heißt der Modus weiter standbild
const rtspsModus = (w) => {
  const m = String(w || 'live').trim().toLowerCase();
  return m === 'still' ? 'standbild' : m;
};

const config = {
  WURZEL,
  PORT: zahl(process.env.PORT, 3100),
  // Lauschadresse: Vorgabe 127.0.0.1 – HEX-FARM ist dann nur auf dem Rechner selbst erreichbar (tailscale serve
  // oder SSH-Tunnel davor). Im LAN sichtbar nur mit HOST=0.0.0.0 (z. B. im Container).
  HOST: (process.env.HOST || '').trim() || '127.0.0.1',
  DATEN_DIR: path.resolve(WURZEL, wert('DATA_DIR') || './data'),
  ZEITZONE: process.env.TZ || 'Europe/Berlin',
  // Sprache der Oberfläche (en | de): leer = Einstellung unter Settings → Appearance (neue Installationen: en)
  UI_LANGUAGE: (process.env.UI_LANGUAGE || '').trim(),

  // Passwort (optional): ohne LOGIN_HASH legt man den ersten Passkey mit dem Einrichtungscode an (hex-farm access bzw. tools/zugang-notfall.js)
  LOGIN_HASH: (process.env.LOGIN_HASH || '').trim(),
  // leer = HEX-FARM erzeugt den Schlüssel selbst (<DATEN_DIR>/geheim/sitzung.schluessel)
  SESSION_SECRET: (process.env.SESSION_SECRET || '').trim(),
  LOGIN_AUS: schalter(wert('LOGIN_OFF')),
  SESSION_TAGE: zahl(wert('SESSION_DAYS'), 30),

  // Zugang: HEX-FARM wird nur unter dieser Adresse benutzt (Passkeys hängen daran).
  // Im Tailnet: https://<rechner>.<tailnet>.ts.net (tailscale serve). Entwicklung: http://localhost:3100
  PUBLIC_URL: (process.env.PUBLIC_URL || '').trim(),
  // 1 = hinter tailscale serve: X-Forwarded-For nur von Loopback/Docker-Bridge glauben
  HINTER_PROXY: schalter(wert('BEHIND_PROXY')),

  // Web Push. VAPID_PRIVATE leer = HEX-FARM erzeugt den Schlüssel selbst (<DATEN_DIR>/geheim/vapid.privat).
  // PUSH_CONTACT (mailto:… oder https://…) leer = die https-Adresse aus PUBLIC_URL; ohne beides bleibt Push aus.
  VAPID_PRIVAT: (wert('VAPID_PRIVATE') || '').trim(),
  PUSH_KONTAKT: (wert('PUSH_CONTACT') || '').trim(),

  // Bedarfsquelle (HTTP, docs/de/bedarfsquelle.md): nur GET /api/druckliste.json, leer = aus.
  // Gleicher Rechner z. B. http://127.0.0.1:3000. In der .env DEMAND_SOURCE_URL (früher PACKSTATION_URL).
  PACKSTATION_URL: (wert('DEMAND_SOURCE_URL') || '').trim(),
  PACKSTATION_MIN: zahl(wert('DEMAND_SOURCE_MIN'), 5),
  // Anzeigename der Bedarfsquelle (src/packstation/name.js), leer = „Demand source“ bzw. „Bedarfsquelle“
  BEDARFSQUELLE_NAME: (wert('DEMAND_SOURCE_NAME') || '').trim(),

  // Druckerliste für den allerersten Start (leere Datenbank). Leer = keine – Drucker dann unter ⚙ anlegen.
  // Entwicklung und Tests: seed/demo-drucker.json (erfunden, ohne IP und Seriennummer).
  DRUCKER_DATEI: (wert('PRINTERS_FILE') || '').trim() ? path.resolve(WURZEL, wert('PRINTERS_FILE').trim()) : '',
  // Bambus Meldungstexte (src/drucker/hms.js): Pfad zur hms_texte.json, leer = <DATEN_DIR>/hms_texte.json
  HMS_TEXTE: (wert('HMS_TEXTS') || '').trim(),
  PUSHALL_MIN: zahl(process.env.PUSHALL_MIN, 10),
  BAMBU_PORT: zahl(process.env.BAMBU_PORT, 8883), // nur für Tests ändern
  KAMERA_MAX_PARALLEL: zahl(wert('CAMERA_MAX_PARALLEL'), 8), // ffmpeg-Kameras (rtsps, url)
  KAMERA_MAX_6000: zahl(wert('CAMERA_MAX_6000'), 4), // Port-6000-Kameras (bambu6000, ohne ffmpeg)
  KAMERA_RTSPS_MODUS: rtspsModus(wert('CAMERA_RTSPS_MODE')), // P2S: live | standbild (fester Modus; .env: live | still)
  FFMPEG: process.env.FFMPEG || 'ffmpeg',

  SIM_ALLE: schalter(wert('SIM_ALL')),
  SIM_TEMPO: zahl(wert('SIM_SPEED'), 60),
};

// Origin, RP-ID (Passkeys) und Secure-Cookie aus PUBLIC_URL. Funktion statt fester
// Werte, weil Tests PUBLIC_URL/PORT über starten({ … }) übersteuern.
// Ungültige PUBLIC_URL → Vorgabe http://localhost:<PORT> und fehler gesetzt.
function zugang(cfg = config) {
  const vorgabe = `http://localhost:${cfg.PORT || 3100}`;
  let url;
  let fehler = null;
  try {
    url = new URL(cfg.PUBLIC_URL || vorgabe);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new Error(t('only http(s) without credentials'));
  } catch (e) {
    fehler = t('PUBLIC_URL invalid ({fehler}) – using {vorgabe}', { fehler: e.message, vorgabe });
    url = new URL(vorgabe);
  }
  return { origin: url.origin, rpId: url.hostname, secure: url.protocol === 'https:', fehler };
}
config.zugang = zugang;
// Express „trust proxy": ohne Proxy nur Loopback; hinter tailscale serve zusätzlich
// nur das Docker-Bridge-Netz (172.16.0.0/12) – nie „true" und nicht alle privaten
// Netze (Tailscale-IPv6 fd7a:… läge sonst mit drin).
config.trustProxy = (cfg = config) => (cfg.HINTER_PROXY ? 'loopback, 172.16.0.0/12' : 'loopback');

// Umgebungsvariablen-Name je Drucker-ID: p2s-1 → PRINTER_P2S_1_CODE (früher DRUCKER_P2S_1_CODE, gilt weiter).
// Angezeigt wird der Name, unter dem der Wert wirklich steht – sonst der englische.
const idTeil = (id) => String(id).toUpperCase().replace(/[^A-Z0-9]/g, '_');
const envNameFrueher = (id, feld) => `DRUCKER_${idTeil(id)}_${feld}`;
function envName(id, feld) {
  const neu = `PRINTER_${idTeil(id)}_${feld}`;
  return !(process.env[neu] || '').trim() && (process.env[envNameFrueher(id, feld)] || '').trim() ? envNameFrueher(id, feld) : neu;
}
// LAN-Zugangscode eines Druckers aus der .env (nie in DB oder Log schreiben). starten() ersetzt codeFuer durch
// „.env, sonst Drucker-Formular" (<DATEN_DIR>/geheim/drucker-codes.json, src/geheim.js).
config.envCodeFuer = (id) => (process.env[`PRINTER_${idTeil(id)}_CODE`] || '').trim() || (process.env[envNameFrueher(id, 'CODE')] || '').trim();
config.codeFuer = config.envCodeFuer;
config.envName = envName;
config.FRUEHER = FRUEHER;
config.env = env;

module.exports = config;
