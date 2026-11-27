// Test-Helfer für Jobs/Protokoll: kleiner Katalog, Zustands-Bausteine und
// eine Umgebung aus echtem Manager (ohne Adapter) + Jobs-Dienst mit Testuhr.
const { testDb, stillesLog } = require('./testDb');
const { Manager } = require('../../src/drucker/manager');
const { leererZustand } = require('../../src/drucker/normalform');
const { JobsDienst } = require('../../src/jobs');

const MINUTE = 60000;
const T0 = Date.UTC(2026, 8, 29, 8, 0, 0); // 29.09.2026 10:00 MESZ

// Katalog: Teile, Druckdateien, Stücklisten → { teile, dateien }
function katalogSeeden(db) {
  const teil = db.prepare('INSERT INTO teil (name, material) VALUES (?, ?)');
  const teile = {
    schiene: Number(teil.run('Schiene', 'PETG').lastInsertRowid),
    deckel: Number(teil.run('Klemme-Deckel', 'PETG').lastInsertRowid),
    boden: Number(teil.run('Klemme-Boden', 'PETG').lastInsertRowid),
    klammer: Number(teil.run('Klammer', 'PETG').lastInsertRowid),
  };
  const datei = db.prepare(`INSERT INTO druckdatei (name, muster, platten, minuten_platte, gramm_platte, material, modelle)
    VALUES (?, ?, ?, ?, ?, ?, ?)`);
  const dateien = {
    schiene: Number(datei.run('Schiene 1x PETG', 'schiene 1x petg', 1, 480, 150, 'PETG', null).lastInsertRowid),
    klemme: Number(datei.run('Klemme 40 2er', 'klemme 40 2er', 1, 480, 80, 'PETG', null).lastInsertRowid),
    klammer: Number(datei.run('Klammer 20er PrintFlow', 'klammer 16er 4x', 4, 180, 40, 'PETG', 'A1').lastInsertRowid),
    neu: Number(datei.run('Neues Teil', '/^gibtesnicht$/', 1, 60, 10, 'PLA', null).lastInsertRowid),
  };
  const dt = db.prepare('INSERT INTO druckdatei_teil (druckdatei_id, teil_id, stueck_platte) VALUES (?, ?, ?)');
  dt.run(dateien.schiene, teile.schiene, 1);
  dt.run(dateien.klemme, teile.deckel, 2);
  dt.run(dateien.klemme, teile.boden, 2);
  dt.run(dateien.klammer, teile.klammer, 20);
  dt.run(dateien.neu, teile.klammer, 3);
  return { teile, dateien };
}

// Normalform-Zustand für Tests (online + sync, sonst per extra überschreiben)
function zustand(id, status, extra = {}) {
  return {
    ...leererZustand(id),
    online: true,
    sync: true,
    status,
    rohStatus: { bereit: 'IDLE', vorbereiten: 'PREPARE', druckt: 'RUNNING', pause: 'PAUSE', fertig: 'FINISH', fehler: 'FAILED' }[status] || null,
    ...extra,
  };
}

// Manager ohne Adapter: Drucker aus der DB, gespeicherte Zustände wie beim echten Start
function managerOhneAdapter(db) {
  const m = new Manager({ db, config: { SIM_ALLE: false, codeFuer: () => '' }, log: stillesLog });
  for (const d of m.druckerLaden()) {
    m.drucker.set(d.id, d);
    let z = leererZustand(d.id);
    const alt = m.st.zustandLaden.get(d.id);
    if (alt && alt.norm_json) z = { ...JSON.parse(alt.norm_json), online: false, sync: false, status: 'offline' };
    m.zustaende.set(d.id, z);
  }
  return m;
}

// Umgebung: echter Manager + Jobs-Dienst, gemeinsame Testuhr, Ereignisprotokoll
function umgebung({ db = null, katalog = true } = {}) {
  const u = {
    db: db || testDb(),
    uhr: T0,
    ereignisse: [],
  };
  u.katalog = katalog ? katalogSeeden(u.db) : null;
  u.starten = () => {
    u.manager = managerOhneAdapter(u.db);
    u.dienst = new JobsDienst({ db: u.db, manager: u.manager, log: stillesLog, uhr: () => u.uhr, taktMs: 0 });
    for (const art of ['geoeffnet', 'abgeschlossen', 'wiedergeoeffnet', 'fortgesetzt']) {
      u.dienst.on(art, (job, info) => u.ereignisse.push({ art, job, info }));
    }
  };
  u.neustart = () => {
    u.dienst.stop();
    u.starten();
  };
  u.warte = (minuten) => { u.uhr += Math.round(minuten * MINUTE); };
  u.senden = (id, z) => u.manager.zustandEmpfangen(id, { ...z, id, zeit: u.uhr });
  u.takt = () => u.dienst.takt(u.uhr);
  u.jobs = (id = null) => (id
    ? u.db.prepare('SELECT * FROM job WHERE drucker_id = ? ORDER BY id').all(id)
    : u.db.prepare('SELECT * FROM job ORDER BY id').all());
  u.lager = (jobId = null) => (jobId
    ? u.db.prepare('SELECT * FROM lagerbuchung WHERE job_id = ? ORDER BY teil_id').all(jobId)
    : u.db.prepare('SELECT * FROM lagerbuchung ORDER BY id').all());
  u.anzahl = (art) => u.ereignisse.filter((e) => e.art === art).length;
  // Spur der Erkennung (ereignis mit job_id): [{ art, code, job_id }]
  u.spur = (id = null) => u.db.prepare(`SELECT art, code, job_id FROM ereignis WHERE job_id IS NOT NULL
    AND (? IS NULL OR drucker_id = ?) ORDER BY id`).all(id, id);
  u.stop = () => u.dienst.stop();
  u.starten();
  return u;
}

module.exports = { MINUTE, T0, katalogSeeden, zustand, managerOhneAdapter, umgebung };
