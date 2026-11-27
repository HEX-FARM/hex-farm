// Realistische Szenarien ohne AMS (P2S, A2L, A1) von der Rohnachricht bis ins
// Protokoll: tiefMerge → normalisieren (mit Modell) → Manager → Jobs → Protokoll.
// Die Zeit t aus der Szenario-Datei läuft als Testuhr mit (T0 + t).
const test = require('node:test');
const assert = require('node:assert');
const { umgebung, T0 } = require('./helfer/jobsHelfer');
const { testDb, DRUCKER } = require('./helfer/testDb');
const { szenarioLesen } = require('./helfer/fakeBambu');
const { tiefMerge } = require('../src/drucker/tiefMerge');
const { normalisieren } = require('../src/drucker/normalisieren');
const { fuerGesamtstand } = require('../src/drucker/adapter/bambu');
const { Protokoll } = require('../src/jobs/protokoll');

const A2L = { id: 'a2l-1', name: 'A2L', modell: 'A2L', adapter: 'bambu', seriennummer: 'SN-A2L-1', kamera: 'bambu6000', printflow: 0 };

// Szenario abspielen wie der Adapter nach pushall (online + sync)
function abspielen(u, druckerId, modell, datei) {
  let roh = {};
  const zustaende = [];
  for (const { t, msg } of szenarioLesen(datei)) {
    u.uhr = T0 + t;
    roh = tiefMerge(roh, fuerGesamtstand(msg));
    const z = normalisieren(roh, { id: druckerId, online: true, sync: true, zeit: u.uhr, modell });
    zustaende.push(z);
    u.senden(druckerId, z);
  }
  return zustaende;
}

function neueUmgebung() {
  return umgebung({ db: testDb({ drucker: [...DRUCKER, A2L] }) });
}

test('P2S (vir_slot, task_id, Name kommt später mit Leerzeichen) → ein Job „fertig", Druckdatei erkannt', () => {
  const u = neueUmgebung();
  const z = abspielen(u, 'p2s-1', 'P2S', 'p2s-vir-slot.jsonl');
  const jobs = u.jobs();
  assert.strictEqual(jobs.length, 1);
  const j = jobs[0];
  assert.strictEqual(j.fingerabdruck, 'SN-P2S-1|task:6456');
  assert.strictEqual(j.ergebnis, 'fertig');
  assert.strictEqual(j.datei, 'Schiene_1x_PETG');
  assert.strictEqual(j.druckdatei_id, u.katalog.dateien.schiene);
  assert.strictEqual(j.start_quelle, 'beobachtet', 'P2S sendet keine gcode_start_time');
  assert.strictEqual(j.start, T0 + 2000);
  assert.strictEqual(j.ende, T0 + 300000);
  assert.strictEqual(u.lager().length, 1);
  const slots = JSON.parse(j.slots_json);
  assert.deepStrictEqual(slots.map((s) => [s.slot, s.aktiv]), [['ext', true]], 'externe Rolle für die Filamentbuchung');
  assert.ok(z.every((x) => x.temp.kammer !== null), 'P2S hat einen Kammersensor');
  u.stop();
});

test('P2S: Abbruch-Code 0500_400E verschwindet vor FAILED → „abgebrochen"', () => {
  const u = neueUmgebung();
  abspielen(u, 'p2s-1', 'P2S', 'abbruch-spaet.jsonl');
  const [j] = u.jobs();
  assert.strictEqual(u.jobs().length, 1);
  assert.strictEqual(j.ergebnis, 'abgebrochen');
  assert.strictEqual(j.fehlercode, '0500_400E');
  assert.strictEqual(j.fingerabdruck, 'SN-P2S-1|task:7001');
  assert.strictEqual(u.lager().length, 0);
  u.stop();
});

test('A1: Rolle leer mitten im Druck (Pause, neue Rolle) → ein Job, nicht geteilt', () => {
  const u = neueUmgebung();
  const z = abspielen(u, 'a1-1', 'A1', 'runout.jsonl');
  assert.ok(z.some((x) => x.status === 'pause' && x.hinweis === 'Pause: Rolle leer'));
  const jobs = u.jobs();
  assert.strictEqual(jobs.length, 1);
  assert.strictEqual(jobs[0].ergebnis, 'fertig');
  assert.strictEqual(jobs[0].fehlercode, null);
  assert.strictEqual(jobs[0].druckdatei_id, u.katalog.dateien.schiene);
  u.stop();
});

test('A1: Nachdruck am Display mit task_id 0 und veralteter Startzeit → zwei Jobs', () => {
  const u = neueUmgebung();
  abspielen(u, 'a1-1', 'A1', 'nachdruck-taskid-0.jsonl');
  const jobs = u.jobs();
  assert.strictEqual(jobs.length, 2);
  assert.ok(jobs.every((j) => j.ergebnis === 'fertig'));
  assert.strictEqual(jobs[0].start, T0 + 1000, 'erster Lauf: ab PREPARE beobachtet');
  assert.strictEqual(jobs[0].fingerabdruck, `SN-A1-1|Klemme_40_2er|${T0 / 1000 + 60}`, 'mit RUNNING aufgewertet');
  assert.strictEqual(jobs[1].fingerabdruck_art, 'schwach');
  assert.strictEqual(jobs[1].start, T0 + 3720000, 'zweiter Lauf: beobachtet (Startzeit war veraltet)');
  assert.strictEqual(u.lager().reduce((a, l) => a + l.menge, 0), 8);
  u.stop();
});

test('A2L: normaler Druck ohne AMS → ein Job, Kammer nie angezeigt', () => {
  const u = neueUmgebung();
  const z = abspielen(u, 'a2l-1', 'A2L', 'a2l-normal.jsonl');
  assert.ok(z.every((x) => x.temp.kammer === null));
  const [j] = u.jobs('a2l-1');
  assert.strictEqual(u.jobs().length, 1);
  assert.strictEqual(j.ergebnis, 'fertig');
  assert.strictEqual(j.fingerabdruck, 'SN-A2L-1|task:88001');
  u.stop();
});

test('A1 mit vt_tray: PrintFlow-Datei nur für A1 wird zugeordnet', () => {
  const u = neueUmgebung();
  abspielen(u, 'a1-1', 'A1', 'a1-vt-tray.jsonl');
  const [j] = u.jobs();
  assert.strictEqual(j.ergebnis, 'fertig');
  assert.strictEqual(j.druckdatei_id, u.katalog.dateien.klammer);
  assert.strictEqual(j.platten_ist, 4);
  u.stop();
});

test('A8: Dichte für mm → g nach dem Material der eingesetzten Rolle, nicht nach der Druckermeldung', () => {
  const db = testDb();
  db.prepare("INSERT OR IGNORE INTO material (code, dichte) VALUES ('PLA', 1.24)").run();
  db.prepare("INSERT OR IGNORE INTO material (code, dichte) VALUES ('PETG', 1.27)").run();
  db.prepare("UPDATE material SET dichte = 1.27 WHERE code = 'PETG'").run();
  const p = new Protokoll(db, { log: { log() {}, warn() {}, error() {} } });
  const plaGemeldet = [{ slot: 'ext', material: 'PLA', aktiv: true }];
  assert.strictEqual(p.dichteFuer(null, plaGemeldet, 'a1-1'), 1.24, 'ohne Rolle: Meldung des Druckers');
  db.prepare("INSERT INTO spule (material, netto_g, drucker_id, slot, status) VALUES ('PETG', 5000, 'a1-1', 'ext', 'aktiv')").run();
  assert.strictEqual(p.dichteFuer(null, plaGemeldet, 'a1-1'), 1.27, 'eingesetzte PETG-Rolle schlägt „PLA" vom Drucker');
  assert.strictEqual(p.dichteFuer({ material: 'PLA' }, plaGemeldet, 'a1-1'), 1.27, 'Rolle vor Druckdatei');
  assert.strictEqual(p.dichteFuer({ material: 'PLA' }, [], 'p2s-1'), 1.24, 'andere Drucker unberührt');
});
