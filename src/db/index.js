// ============================================================
//  SQLite: öffnen, Pragmas, Migrationen (PRAGMA user_version), Backup
//  Die DB liegt NIE in einem Sync-Ordner (Nextcloud, Dropbox …: WAL-Dateien + Sync = kaputt).
// ============================================================
const fs = require('fs');
const path = require('path');
const Database = require('better-sqlite3');

const MIGRATIONEN = path.join(__dirname, 'migrations');

// bis: nur bis zu dieser Nummer (Tests bauen so eine Datenbank „von vor“ einer Migration nach)
function migrieren(db, { bis = Infinity } = {}) {
  const stand = db.pragma('user_version', { simple: true });
  const dateien = fs.readdirSync(MIGRATIONEN)
    .filter((f) => /^\d{3}_.+\.sql$/.test(f))
    .sort();
  const hoechste = Math.max(0, ...dateien.map((f) => parseInt(f.slice(0, 3), 10)));
  if (stand > hoechste) {
    // z. B. nach „install.sh --rollback“ auf eine Version vor einer Migration: läuft weiter (neue Spalten und Tabellen
    // stören die alte Version nicht), aber sichtbar im Log
    console.warn(`The database is newer (version ${stand}) than this release (up to ${hoechste}) – go back to the newer release if there are problems.`);
  }
  if (!dateien.some((f) => parseInt(f.slice(0, 3), 10) > stand)) return;
  // Migrationen können fragen, ob die Datenbank eben erst entstanden ist (Stand vor diesem Lauf, 0 = neu), z. B. 013
  db.exec('CREATE TEMP TABLE IF NOT EXISTS migration_start (stand INTEGER NOT NULL)');
  db.exec('DELETE FROM temp.migration_start');
  db.prepare('INSERT INTO temp.migration_start (stand) VALUES (?)').run(stand);
  try {
    for (const datei of dateien) {
      const nr = parseInt(datei.slice(0, 3), 10);
      if (nr <= stand) continue;
      if (nr > bis) break;
      const sql = fs.readFileSync(path.join(MIGRATIONEN, datei), 'utf8');
      db.transaction(() => {
        db.exec(sql);
        db.pragma(`user_version = ${nr}`);
      })();
    }
  } finally {
    db.exec('DROP TABLE IF EXISTS temp.migration_start');
  }
}

// Datenbank (u. a. Kamera-Adressen samt Passwort) nur für den Dienst-Nutzer – auch wenn er ohne UMask=0077 läuft
// (npm start, eigene Dienst-Datei); -wal und -shm legt SQLite mit denselben Rechten an wie die Datenbank
function nurFuerMich(datei) {
  for (const f of [datei, `${datei}-wal`, `${datei}-shm`]) {
    try {
      const st = fs.lstatSync(f);
      if (st.isFile() && (st.mode & 0o077)) fs.chmodSync(f, st.mode & 0o700);
    } catch { /* gibt es (noch) nicht */ }
  }
}

// datei = ':memory:' für Tests; fremd: Datei, die ein anderer (der abgeschottete Dienst) beschreiben konnte –
// dann kein Schema-Code mit Nebenwirkungen und Prüfung der Seiten (tools/zugang-notfall.js)
function oeffnen(datei, { fremd = false } = {}) {
  if (datei !== ':memory:') fs.mkdirSync(path.dirname(datei), { recursive: true, mode: 0o700 });
  const db = new Database(datei);
  if (datei !== ':memory:') nurFuerMich(datei);
  if (fremd) {
    db.pragma('trusted_schema = OFF');
    db.pragma('cell_size_check = ON');
  }
  if (datei !== ':memory:') db.pragma('journal_mode = WAL');
  db.pragma('synchronous = NORMAL');
  db.pragma('busy_timeout = 5000');
  db.pragma('foreign_keys = ON');
  migrieren(db);
  return db;
}

// Druckerliste beim ersten Start aus DRUCKER_DATEI übernehmen (leer = keine, nur solange die DB keine Drucker kennt)
function druckerSeeden(db, datei) {
  if (!datei) return 0;
  const anzahl = db.prepare('SELECT COUNT(*) AS n FROM drucker').get().n;
  if (anzahl > 0 || !fs.existsSync(datei)) return 0;
  const liste = JSON.parse(fs.readFileSync(datei, 'utf8'));
  const einf = db.prepare(`INSERT INTO drucker
    (id, name, modell, adapter, host, seriennummer, kamera, kamera_url, printflow, bekannt_hinweis, aktiv, sortierung)
    VALUES (@id, @name, @modell, @adapter, @host, @seriennummer, @kamera, @kamera_url, @printflow, @bekannt_hinweis, @aktiv, @sortierung)`);
  db.transaction(() => {
    liste.forEach((d, i) => einf.run({
      id: d.id, name: d.name, modell: d.modell, adapter: d.adapter || 'manuell',
      host: d.host || null, seriennummer: d.seriennummer || null,
      kamera: d.kamera || 'keine', kamera_url: d.kamera_url || null,
      printflow: d.printflow ? 1 : 0, bekannt_hinweis: d.bekannt_hinweis || null,
      aktiv: d.aktiv === false ? 0 : 1, sortierung: d.sortierung ?? i,
    }));
  })();
  return liste.length;
}

// Tägliches Backup nach <daten>/backup, 14 Stände
function backupPlanen(db, datenDir, log = console) {
  const ordner = path.join(datenDir, 'backup');
  const pruefen = async () => {
    try {
      fs.mkdirSync(ordner, { recursive: true, mode: 0o700 });
      const tag = new Date().toISOString().slice(0, 10);
      const ziel = path.join(ordner, `hexfarm-${tag}.db`);
      if (!fs.existsSync(ziel)) {
        await db.backup(ziel);
        nurFuerMich(ziel);
        const alte = fs.readdirSync(ordner).filter((f) => /^hexfarm-.*\.db$/.test(f)).sort();
        alte.slice(0, Math.max(0, alte.length - 14)).forEach((f) => fs.unlinkSync(path.join(ordner, f)));
      }
    } catch (e) {
      log.error('Backup failed:', e.message);
    }
  };
  pruefen();
  return setInterval(pruefen, 60 * 60 * 1000).unref();
}

const einstellung = (db, schluessel, vorgabe = null) => {
  const z = db.prepare('SELECT wert FROM einstellung WHERE schluessel = ?').get(schluessel);
  return z ? z.wert : vorgabe;
};
const einstellungSetzen = (db, schluessel, wert) =>
  db.prepare('INSERT INTO einstellung (schluessel, wert) VALUES (?, ?) ON CONFLICT(schluessel) DO UPDATE SET wert = excluded.wert')
    .run(schluessel, String(wert));

module.exports = { oeffnen, migrieren, druckerSeeden, backupPlanen, einstellung, einstellungSetzen };
