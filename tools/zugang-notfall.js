// Zugangscode für HEX-FARM – auf dem HEX-FARM-Rechner:  hex-farm access  (Installation mit install.sh)
//                                                    oder im HEX-FARM-Ordner:  node tools/zugang-notfall.js
//  • Es gibt schon Passkeys (neues Gerät, kein Passkey zur Hand): Notfall-Code, 15 min gültig.
//    Anmelden: Login-Seite → „Notfall-Anmeldung" → Code (+ Passwort, falls LOGIN_HASH gesetzt) → sofort
//    einen neuen Passkey anlegen.
//  • Noch kein Passkey und kein LOGIN_HASH (Ersteinrichtung): Einrichtungscode, 60 min gültig. Den ersten zeigt der
//    Installer, jeder weitere kommt von hier – im Log steht er nie.
//  Gespeichert wird nur der Hash; ein neuer Code macht den alten ungültig.
//  Optional: --db <datei> (sonst DATA_DIR/hexfarm.db wie der Server). Ausgabe englisch; die Namen von Knöpfen und
//  Seiten in der Sprache der Installation (Einstellung „sprache“), damit man sie auf der Seite wiederfindet.
// nie als root: die Datenbank-Dateien (-wal, -shm) gehörten danach root, und der Dienst könnte nicht mehr schreiben
if (typeof process.getuid === 'function' && process.getuid() === 0) {
  console.error('Please run without sudo – as the user HEX-FARM runs as.');
  process.exit(1);
}
const fs = require('fs');
const path = require('path');
const config = require('../src/config');
const db = require('../src/db');
const passkey = require('../src/web/passkey');
const sprache = require('../src/sprache');

const i = process.argv.indexOf('--db');
const datei = i > 0 && process.argv[i + 1] ? path.resolve(process.argv[i + 1]) : (config.DB_DATEI || path.join(config.DATEN_DIR, 'hexfarm.db'));

// Nie eine leere Datenbank anlegen: falscher Ordner (keine .env gefunden) gäbe sonst einen Code, der nirgends gilt
if (datei !== ':memory:' && !fs.existsSync(datei)) {
  console.error(`No database at ${datei} – run this in the folder with the .env of HEX-FARM (installation with install.sh: hex-farm access).`);
  process.exit(1);
}
// nur eine normale Datei, die schon eine HEX-FARM-Datenbank ist – das Werkzeug läuft ohne die Abschottung des
// Dienstes; ein untergeschobener Verweis oder eine fremde SQLite-Datei bekäme sonst HEX-FARM-Tabellen (Nachprüfung 24.11.)
if (datei !== ':memory:') {
  const st = fs.lstatSync(datei);
  if (!st.isFile()) {
    console.error(`${datei} is not a regular file (link?) – nothing changed.`);
    process.exit(1);
  }
  try {
    const pruef = new (require('better-sqlite3'))(datei, { readonly: true, fileMustExist: true });
    // Der Dienst darf die Datei beschreiben, das Werkzeug läuft ohne seine Abschottung: Schema-Code (Trigger,
    // Views, virtuelle Tabellen) legt HEX-FARM nie an – steht so etwas darin, fassen wir die Datei nicht an
    pruef.pragma('trusted_schema = OFF');
    const fremd = pruef.prepare("SELECT count(*) AS n FROM sqlite_master WHERE type IN ('trigger', 'view') "
      + "OR upper(sql) LIKE 'CREATE VIRTUAL TABLE%'").get().n;
    const ok = pruef.pragma('user_version', { simple: true }) > 0
      && pruef.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'passkey'").get();
    pruef.close();
    if (fremd > 0) throw new Error('contains triggers or views that HEX-FARM never creates');
    if (!ok) throw new Error('not a HEX-FARM database');
  } catch (e) {
    console.error(`${datei} is not a HEX-FARM database (${e.message}) – nothing changed.`);
    process.exit(1);
  }
}
let d;
try {
  d = db.oeffnen(datei, { fremd: true });
} catch (e) {
  console.error(`Database not readable (${datei}): ${e.message}`);
  process.exit(1);
}
try {
  // Namen auf der Seite in der Sprache der Installation (wie src/server.js: UI_LANGUAGE vor der Einstellung)
  sprache.setzen(sprache.lesen(config.UI_LANGUAGE) || sprache.lesen(db.einstellung(d, 'sprache')) || 'en');
  const { t } = sprache;
  const n = passkey.anzahl(d);
  const mitPasswort = Boolean(config.LOGIN_HASH);
  if (n === 0 && mitPasswort) {
    // ohne Passkey zählt bei LOGIN_HASH nur das Passwort – ein Code hätte keine Wirkung
    console.log(`\nNo passkey created yet. Sign in: ${config.zugang().origin}/login → password → create the first passkey.`);
    console.log('No code is needed for that (LOGIN_HASH is set).\n');
    process.exitCode = 0;
    return;
  }
  // --setup-only (install.sh; früher --nur-einrichtung): nur dann einen Code, wenn es noch keinen Passkey gibt – sonst still
  if ((process.argv.includes('--setup-only') || process.argv.includes('--nur-einrichtung')) && n > 0) return;
  const art = n === 0 ? 'einrichtung' : 'notfall';
  const { code, gueltigBis } = passkey.zugangsCodeErzeugen(d, art);
  const bis = new Date(gueltigBis).toLocaleTimeString('en-GB', { timeZone: config.ZEITZONE, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  const login = `${config.zugang().origin}/login`;
  if (art === 'einrichtung') {
    console.log(`\nSetup code:  ${code}\n`);
    console.log(`Valid until ${bis}, once only. No passkey created yet.`);
    console.log(`Sign in: ${login} → enter the setup code (“${t('Setup code')}”) → create the first passkey.\n`);
  } else {
    console.log(`\nEmergency code:  ${code}\n`);
    console.log(`Valid until ${bis}, once only. Registered passkeys: ${n}.`);
    console.log(`Sign in: ${login} → “${t('No passkey on this device? Emergency sign-in')}” → code${mitPasswort ? ' + password' : ''} → create a new passkey.`);
    console.log(`Then remove lost devices under ${t('Settings')} → ${t('Devices & passkeys')}.\n`);
  }
} finally {
  d.close();
}
