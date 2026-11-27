// Zugangscode für HEX-FARM – auf dem HEX-FARM-Rechner:  hex-farm zugang  (Installation mit install.sh)
//                                                    oder im HEX-FARM-Ordner:  node tools/zugang-notfall.js
//  • Es gibt schon Passkeys (neues Gerät, kein Passkey zur Hand): Notfall-Code, 15 min gültig.
//    Anmelden: Login-Seite → „Notfall-Anmeldung" → Code (+ Passwort, falls LOGIN_HASH gesetzt) → sofort
//    einen neuen Passkey anlegen.
//  • Noch kein Passkey und kein LOGIN_HASH (Ersteinrichtung): Einrichtungscode, 60 min gültig. Den ersten zeigt der
//    Installer, jeder weitere kommt von hier – im Log steht er nie.
//  Gespeichert wird nur der Hash; ein neuer Code macht den alten ungültig.
//  Optional: --db <datei> (sonst DATEN_DIR/hexfarm.db wie der Server).
// nie als root: die Datenbank-Dateien (-wal, -shm) gehörten danach root, und der Dienst könnte nicht mehr schreiben
if (typeof process.getuid === 'function' && process.getuid() === 0) {
  console.error('Bitte ohne sudo starten – als der Nutzer, unter dem HEX-FARM läuft.');
  process.exit(1);
}
const fs = require('fs');
const path = require('path');
const config = require('../src/config');
const db = require('../src/db');
const passkey = require('../src/web/passkey');

const i = process.argv.indexOf('--db');
const datei = i > 0 && process.argv[i + 1] ? path.resolve(process.argv[i + 1]) : (config.DB_DATEI || path.join(config.DATEN_DIR, 'hexfarm.db'));

// Nie eine leere Datenbank anlegen: falscher Ordner (keine .env gefunden) gäbe sonst einen Code, der nirgends gilt
if (datei !== ':memory:' && !fs.existsSync(datei)) {
  console.error(`Keine Datenbank unter ${datei} – im Ordner mit der .env von HEX-FARM ausführen (Installation mit install.sh: hex-farm zugang).`);
  process.exit(1);
}
// nur eine normale Datei, die schon eine HEX-FARM-Datenbank ist – das Werkzeug läuft ohne die Abschottung des
// Dienstes; ein untergeschobener Verweis oder eine fremde SQLite-Datei bekäme sonst HEX-FARM-Tabellen (Nachprüfung 24.11.)
if (datei !== ':memory:') {
  const st = fs.lstatSync(datei);
  if (!st.isFile()) {
    console.error(`${datei} ist keine normale Datei (Verweis?) – nichts geändert.`);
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
    if (fremd > 0) throw new Error('enthält Trigger oder Views, die HEX-FARM nie anlegt');
    if (!ok) throw new Error('keine HEX-FARM-Datenbank');
  } catch (e) {
    console.error(`${datei} ist keine HEX-FARM-Datenbank (${e.message}) – nichts geändert.`);
    process.exit(1);
  }
}
let d;
try {
  d = db.oeffnen(datei, { fremd: true });
} catch (e) {
  console.error(`Datenbank nicht lesbar (${datei}): ${e.message}`);
  process.exit(1);
}
try {
  const n = passkey.anzahl(d);
  const mitPasswort = Boolean(config.LOGIN_HASH);
  if (n === 0 && mitPasswort) {
    // ohne Passkey zählt bei LOGIN_HASH nur das Passwort – ein Code hätte keine Wirkung
    console.log(`\nNoch kein Passkey angelegt. Anmelden: ${config.zugang().origin}/login → Passwort → ersten Passkey anlegen.`);
    console.log('Ein Code ist dafür nicht nötig (LOGIN_HASH ist gesetzt).\n');
    process.exitCode = 0;
    return;
  }
  // --nur-einrichtung (install.sh): nur dann einen Code, wenn es noch keinen Passkey gibt – sonst still
  if (process.argv.includes('--nur-einrichtung') && n > 0) return;
  const art = n === 0 ? 'einrichtung' : 'notfall';
  const { code, gueltigBis } = passkey.zugangsCodeErzeugen(d, art);
  const bis = new Date(gueltigBis).toLocaleTimeString('de-DE', { timeZone: config.ZEITZONE, hour: '2-digit', minute: '2-digit' });
  const login = `${config.zugang().origin}/login`;
  if (art === 'einrichtung') {
    console.log(`\nEinrichtungscode:  ${code}\n`);
    console.log(`Gültig bis ${bis} Uhr, nur einmal. Noch kein Passkey angelegt.`);
    console.log(`Anmelden: ${login} → Einrichtungscode eingeben → ersten Passkey anlegen.\n`);
  } else {
    console.log(`\nNotfall-Code:  ${code}\n`);
    console.log(`Gültig bis ${bis} Uhr, nur einmal. Registrierte Passkeys: ${n}.`);
    console.log(`Anmelden: ${login} → „Notfall-Anmeldung" → Code${mitPasswort ? ' + Passwort' : ''} → neuen Passkey anlegen.`);
    console.log('Verlorene Geräte danach unter Einstellungen → Geräte & Passkeys entfernen.\n');
  }
} finally {
  d.close();
}
