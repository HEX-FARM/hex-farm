// ============================================================
//  Geheimnisse, die HEX-FARM selbst erzeugt und verwahrt (0.10.0)
//  Ort: <DATEN_DIR>/geheim (Ordner 0700, Dateien 0600) – nie im Code-Ordner, nie in git oder einem Sync-Ordner.
//    sitzung.schluessel   Schlüssel für die Anmelde-Cookies (64 Hex-Zeichen)
//    vapid.privat         privater Push-Schlüssel (P-256, base64url) – der öffentliche wird daraus berechnet
//    drucker-codes.json   LAN-Zugangscodes aus dem Drucker-Formular: { "<drucker-id>": "<code>" }
//  Die .env hat immer Vorrang (SESSION_SECRET, VAPID_PRIVAT, DRUCKER_<ID>_CODE) – wer sie dort pflegt,
//  merkt von diesem Ordner nichts. Mit DB_DATEI=:memory: (Tests) bleibt alles flüchtig im Speicher.
//  Werte werden nie geloggt und nie in eine Seite geschrieben.
// ============================================================
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { vapidErzeugen } = require('./push/webpush');
const { t, T } = require('./sprache');

const ORDNER = 'geheim';
const SITZUNG = 'sitzung.schluessel';
const VAPID = 'vapid.privat';
const CODES = 'drucker-codes.json';
// LAN-Code vom Drucker-Display (Bambu: 8 Zeichen); großzügig, aber ohne Leer- und Sonderzeichen
const CODE_MUSTER = /^[A-Za-z0-9]{4,32}$/;

function ordnerAnlegen(datenDir) {
  const ordner = path.join(datenDir, ORDNER);
  fs.mkdirSync(ordner, { recursive: true, mode: 0o700 });
  if (fs.lstatSync(ordner).isSymbolicLink()) throw new Error(t('{pfad} is a link – not allowed', { pfad: `${ORDNER}/` }));
  fs.chmodSync(ordner, 0o700); // auch wenn es ihn schon gab
  return ordner;
}

// atomar schreiben: erst <datei>.neu (0600, neu angelegt – einem untergeschobenen Verweis wird nicht gefolgt),
// dann umbenennen
function schreiben(datei, inhalt) {
  const neu = `${datei}.neu`;
  fs.rmSync(neu, { force: true });
  fs.writeFileSync(neu, inhalt, { mode: 0o600, flag: 'wx' });
  fs.chmodSync(neu, 0o600);
  fs.renameSync(neu, datei);
}

// Wert aus <ordner>/<name> – fehlt die Datei, einmal erzeugen und ablegen. Ungültiger Inhalt → Fehler (nie still ersetzen:
// ein neuer Sitzungsschlüssel meldet alle ab, ein neuer Push-Schlüssel macht alle Abos ungültig).
function holenOderErzeugen(ordner, name, { erzeugen, gueltig }) {
  const datei = path.join(ordner, name);
  if (fs.existsSync(datei)) {
    if (fs.lstatSync(datei).isSymbolicLink()) throw new Error(t('{pfad} is a link – not allowed', { pfad: path.join(ORDNER, name) }));
    fs.chmodSync(datei, 0o600); // vorhandene Datei mit zu offenen Rechten nachziehen
    const wert = fs.readFileSync(datei, 'utf8').trim();
    if (!gueltig(wert)) throw new Error(t('{pfad} is damaged – check or delete the file (it is then created again)', { pfad: path.join(ORDNER, name) }));
    return { wert, neu: false };
  }
  const wert = erzeugen();
  schreiben(datei, `${wert}\n`);
  return { wert, neu: true };
}

const SITZUNG_ART = { erzeugen: () => crypto.randomBytes(32).toString('hex'), gueltig: (w) => /^[0-9a-f]{64}$/.test(w) };
const VAPID_ART = { erzeugen: () => vapidErzeugen().privat, gueltig: (w) => /^[A-Za-z0-9_-]{43}$/.test(w) };

// LAN-Zugangscodes der Drucker. datei = null → nur im Speicher (Tests).
// Ist die Datei beschädigt: nichts lesen und nichts überschreiben (fehler gesetzt, setzen/entfernen werfen).
function druckerCodes(datei, fehlerVorgabe = null) {
  let codes = {};
  let fehler = fehlerVorgabe;
  if (datei && fs.existsSync(datei)) {
    try {
      if (fs.lstatSync(datei).isSymbolicLink()) throw new Error('Verweis');
      fs.chmodSync(datei, 0o600);
      const roh = JSON.parse(fs.readFileSync(datei, 'utf8'));
      if (!roh || typeof roh !== 'object' || Array.isArray(roh)) throw new Error('not an object');
      for (const [id, code] of Object.entries(roh)) if (typeof code === 'string' && CODE_MUSTER.test(code)) codes[id] = code;
    } catch (e) {
      fehler = t('{pfad} is damaged – check the file (it holds the access codes from the printer form)', { pfad: path.join(ORDNER, CODES) });
    }
  }
  const speichern = (neu) => {
    if (fehler) throw new Error(fehler);
    if (datei) schreiben(datei, `${JSON.stringify(neu, null, 1)}\n`);
    codes = neu;
  };
  return {
    gespeichert: Boolean(datei),
    fehler,
    get: (id) => (Object.prototype.hasOwnProperty.call(codes, id) ? codes[id] : ''),
    setzen(id, code) {
      const c = String(code ?? '').trim();
      if (!CODE_MUSTER.test(c)) throw new Error(t('Access code: 4 to 32 letters or digits (LAN code from the printer display).'));
      speichern({ ...codes, [id]: c });
    },
    entfernen(id) {
      if (!Object.prototype.hasOwnProperty.call(codes, id)) return false;
      const neu = { ...codes };
      delete neu[id];
      speichern(neu);
      return true;
    },
  };
}

// Für starten(): fehlende Geheimnisse ergänzen. → { SESSION_SECRET, VAPID_PRIVAT, codes, quellen, neu, fehler }
//   quellen.sitzung / quellen.vapid: 'env' | 'datenordner' | 'fluechtig' | 'aus'
//   fluechtig = true (DB im Speicher): nichts auf die Platte, Werte gelten bis zum Ende des Prozesses
//   ohneSitzung = true (LOGIN_AUS): kein Sitzungsschlüssel nötig
//   Fehler (Ordner nicht beschreibbar, Datei beschädigt) halten den Start nicht auf: der Wert bleibt leer
//   (Anmeldung bzw. Push aus, mit Grund) und der Text steht in fehler.
function einrichten({ datenDir, sessionSecret = '', vapidPrivat = '', fluechtig = false, ohneSitzung = false }) {
  const quellen = { sitzung: sessionSecret ? 'env' : 'aus', vapid: vapidPrivat ? 'env' : 'aus' };
  const neu = [];
  const fehler = [];
  let sitzung = sessionSecret;
  let vapid = vapidPrivat;
  if (fluechtig) {
    if (!sitzung && !ohneSitzung) { sitzung = SITZUNG_ART.erzeugen(); quellen.sitzung = 'fluechtig'; }
    if (!vapid) { vapid = VAPID_ART.erzeugen(); quellen.vapid = 'fluechtig'; }
    return { SESSION_SECRET: sitzung, VAPID_PRIVAT: vapid, codes: druckerCodes(null), quellen, neu, fehler };
  }
  let ordner = null;
  try {
    ordner = ordnerAnlegen(datenDir);
  } catch (e) {
    fehler.push(t('Folder {pfad} cannot be created: {fehler}', { pfad: path.join(datenDir, ORDNER), fehler: e.message }));
  }
  const holen = (name, art, text) => {
    try {
      const x = holenOderErzeugen(ordner, name, art);
      if (x.neu) neu.push(text); // englisch – fürs Log
      return x.wert;
    } catch (e) {
      fehler.push(`${t(text)}: ${e.message}`);
      return '';
    }
  };
  if (ordner && !sitzung && !ohneSitzung) {
    sitzung = holen(SITZUNG, SITZUNG_ART, T('Session key'));
    if (sitzung) quellen.sitzung = 'datenordner';
  }
  if (ordner && !vapid) {
    vapid = holen(VAPID, VAPID_ART, T('Push key'));
    if (vapid) quellen.vapid = 'datenordner';
  }
  const codes = ordner ? druckerCodes(path.join(ordner, CODES))
    : druckerCodes(null, t('Access codes cannot be saved (folder {ordner} missing) – enter them in the .env', { ordner: ORDNER }));
  if (ordner && codes.fehler) fehler.push(codes.fehler);
  return { SESSION_SECRET: sitzung, VAPID_PRIVAT: vapid, codes, quellen, neu, fehler };
}

module.exports = { einrichten, druckerCodes, ordnerAnlegen, CODE_MUSTER, ORDNER, SITZUNG, VAPID, CODES };
