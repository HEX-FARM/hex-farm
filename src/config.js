// ============================================================
//  HEX-FARM – Konfiguration
//  Muster: process.env.X || Vorgabe.
//  Geheimnisse stehen nie im Code. Fehlen Sitzungsschlüssel, Push-Schlüssel oder Zugangscodes in der
//  .env, erzeugt bzw. verwahrt HEX-FARM sie selbst in <DATEN_DIR>/geheim (src/geheim.js) – die .env hat Vorrang.
// ============================================================
require('dotenv').config({ quiet: true });
const path = require('path');

const WURZEL = path.join(__dirname, '..');

const zahl = (wert, vorgabe) => {
  const n = parseInt(wert, 10);
  return Number.isFinite(n) ? n : vorgabe;
};
const schalter = (wert) => ['1', 'true', 'ja', 'an'].includes(String(wert || '').toLowerCase());

const config = {
  WURZEL,
  PORT: zahl(process.env.PORT, 3100),
  // Lauschadresse: Vorgabe 127.0.0.1 – HEX-FARM ist dann nur auf dem Rechner selbst erreichbar (tailscale serve
  // oder SSH-Tunnel davor). Im LAN sichtbar nur mit HOST=0.0.0.0 (z. B. im Container).
  HOST: (process.env.HOST || '').trim() || '127.0.0.1',
  DATEN_DIR: path.resolve(WURZEL, process.env.DATEN_DIR || './data'),
  ZEITZONE: process.env.TZ || 'Europe/Berlin',

  // Passwort (optional): ohne LOGIN_HASH legt man den ersten Passkey mit dem Einrichtungscode an (hex-farm zugang bzw. tools/zugang-notfall.js)
  LOGIN_HASH: (process.env.LOGIN_HASH || '').trim(),
  // leer = HEX-FARM erzeugt den Schlüssel selbst (<DATEN_DIR>/geheim/sitzung.schluessel)
  SESSION_SECRET: (process.env.SESSION_SECRET || '').trim(),
  LOGIN_AUS: schalter(process.env.LOGIN_AUS),
  SESSION_TAGE: zahl(process.env.SESSION_TAGE, 30),

  // Zugang: HEX-FARM wird nur unter dieser Adresse benutzt (Passkeys hängen daran).
  // Im Tailnet: https://<rechner>.<tailnet>.ts.net (tailscale serve). Entwicklung: http://localhost:3100
  PUBLIC_URL: (process.env.PUBLIC_URL || '').trim(),
  // 1 = hinter tailscale serve: X-Forwarded-For nur von Loopback/Docker-Bridge glauben
  HINTER_PROXY: schalter(process.env.HINTER_PROXY),

  // Web Push. VAPID_PRIVAT leer = HEX-FARM erzeugt den Schlüssel selbst (<DATEN_DIR>/geheim/vapid.privat).
  // PUSH_KONTAKT (mailto:… oder https://…) leer = die https-Adresse aus PUBLIC_URL; ohne beides bleibt Push aus.
  VAPID_PRIVAT: (process.env.VAPID_PRIVAT || '').trim(),
  PUSH_KONTAKT: (process.env.PUSH_KONTAKT || '').trim(),

  // Bedarfsquelle (HTTP, docs/de/bedarfsquelle.md): nur GET /api/druckliste.json, leer = aus.
  // Gleicher Rechner z. B. http://127.0.0.1:3000. Der Name PACKSTATION_URL bleibt (bestehende .env-Dateien).
  PACKSTATION_URL: (process.env.PACKSTATION_URL || '').trim(),
  PACKSTATION_MIN: zahl(process.env.PACKSTATION_MIN, 5),
  // Anzeigename der Bedarfsquelle (src/packstation/name.js), leer = „Bedarfsquelle“
  BEDARFSQUELLE_NAME: (process.env.BEDARFSQUELLE_NAME || '').trim(),

  // Druckerliste für den allerersten Start (leere Datenbank). Leer = keine – Drucker dann unter ⚙ anlegen.
  // Entwicklung und Tests: seed/demo-drucker.json (erfunden, ohne IP und Seriennummer).
  DRUCKER_DATEI: (process.env.DRUCKER_DATEI || '').trim() ? path.resolve(WURZEL, process.env.DRUCKER_DATEI.trim()) : '',
  // Bambus Meldungstexte (src/drucker/hms.js): Pfad zur hms_texte.json, leer = <DATEN_DIR>/hms_texte.json
  HMS_TEXTE: (process.env.HMS_TEXTE || '').trim(),
  PUSHALL_MIN: zahl(process.env.PUSHALL_MIN, 10),
  BAMBU_PORT: zahl(process.env.BAMBU_PORT, 8883), // nur für Tests ändern
  KAMERA_MAX_PARALLEL: zahl(process.env.KAMERA_MAX_PARALLEL, 8), // ffmpeg-Kameras (rtsps, url)
  KAMERA_MAX_6000: zahl(process.env.KAMERA_MAX_6000, 4), // Port-6000-Kameras (bambu6000, ohne ffmpeg)
  KAMERA_RTSPS_MODUS: (process.env.KAMERA_RTSPS_MODUS || 'live').trim(), // P2S: live | standbild (fester Modus)
  FFMPEG: process.env.FFMPEG || 'ffmpeg',

  SIM_ALLE: schalter(process.env.SIM_ALLE),
  SIM_TEMPO: zahl(process.env.SIM_TEMPO, 60),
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
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new Error('nur http(s) ohne Zugangsdaten');
  } catch (e) {
    fehler = `PUBLIC_URL ungültig (${e.message}) – verwende ${vorgabe}`;
    url = new URL(vorgabe);
  }
  return { origin: url.origin, rpId: url.hostname, secure: url.protocol === 'https:', fehler };
}
config.zugang = zugang;
// Express „trust proxy": ohne Proxy nur Loopback; hinter tailscale serve zusätzlich
// nur das Docker-Bridge-Netz (172.16.0.0/12) – nie „true" und nicht alle privaten
// Netze (Tailscale-IPv6 fd7a:… läge sonst mit drin).
config.trustProxy = (cfg = config) => (cfg.HINTER_PROXY ? 'loopback, 172.16.0.0/12' : 'loopback');

// Umgebungsvariablen-Name je Drucker-ID: p2s-1 → DRUCKER_P2S_1_CODE
function envName(id, feld) {
  return `DRUCKER_${String(id).toUpperCase().replace(/[^A-Z0-9]/g, '_')}_${feld}`;
}
// LAN-Zugangscode eines Druckers aus der .env (nie in DB oder Log schreiben). starten() ersetzt codeFuer durch
// „.env, sonst Drucker-Formular" (<DATEN_DIR>/geheim/drucker-codes.json, src/geheim.js).
config.envCodeFuer = (id) => (process.env[envName(id, 'CODE')] || '').trim();
config.codeFuer = config.envCodeFuer;
config.envName = envName;

module.exports = config;
