// Fortsetzung nach einem Stromausfall: Nach dem Einschalten meldet der Drucker den unterbrochenen Druck
// beim alten Stand (print_error 0300_8007) mit NEUER oder OHNE Kennung, den Namen dann auch aus gcode_file
// ('X.3mf'). Der offene Job bleibt (eine neue Kennung übernimmt er), ein schon „unbekannt" geschlossener
// wird wieder geöffnet – ein Job, Lager und Filament einmal.
// Ganze Kette mit dem echten Code: Rohmeldungen → tiefMerge → fuerGesamtstand → normalisieren → Manager
// → JobsDienst → Erkennung → Protokoll. Dazu die reine Erkennung und die Spur (ereignis mit job_id).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { umgebung: umgebungBasis, zustand, T0, MINUTE } = require('./helfer/jobsHelfer');
const { tiefMerge } = require('../src/drucker/tiefMerge');
const { normalisieren } = require('../src/drucker/normalisieren');
const { fuerGesamtstand } = require('../src/drucker/adapter/bambu');
const zuordnung = require('../src/katalog/zuordnung');
const spulen = require('../src/filament/spulen');
const { erkennen, FORTSETZUNG_MS } = require('../src/jobs/erkennung');
const { fingerabdruck } = require('../src/jobs/fingerabdruck');
const { SPUREN } = require('../src/jobs/protokoll');

const FIXTURE = path.join(__dirname, 'fixtures', 'bambu', 'synthetisch', 'a1-vt-tray.jsonl');
const ID = 'a1-1';
const DATEI = 'Teil_X_A1';
const STROM = 0x03008007;
const ABBRUCH = 0x0300400c;
const um = (std, min, sek = 0) => T0 + ((std - 10) * 60 + min) * MINUTE + sek * 1000; // Testtag, T0 = 10:00

// jede Umgebung dieser Datei merken – der letzte Test prüft ihre ganze Spur gegen SPUREN
const umgebungen = [];
function umgebung(optionen) {
  const u = umgebungBasis(optionen);
  umgebungen.push(u);
  return u;
}

// Katalog für die Datei (1 Platte, 120 min, 200 g) und eine Rolle im Drucker; Verbrauch bucht wie der
// Filament-Dienst, auch nach einem Neustart der App
function neueUmgebung(datei = DATEI) {
  const u = umgebung({ katalog: false });
  const teil = Number(u.db.prepare("INSERT INTO teil (name, material) VALUES ('Teil X', 'PETG')").run().lastInsertRowid);
  const dd = Number(u.db.prepare(`INSERT INTO druckdatei (name, muster, platten, minuten_platte, gramm_platte, material)
    VALUES ('Teil X', ?, 1, 120, 200, 'PETG')`).run(zuordnung.normalisieren(datei)).lastInsertRowid);
  u.db.prepare('INSERT INTO druckdatei_teil (druckdatei_id, teil_id, stueck_platte) VALUES (?, ?, 1)').run(dd, teil);
  u.db.prepare("INSERT INTO spule (material, netto_g, drucker_id, slot, status, eingang) VALUES ('PETG', 1000, ?, 'ext', 'aktiv', 0)").run(ID);
  const buchen = () => u.dienst.on('abgeschlossen', (job) => spulen.verbrauchBuchen(u.db, job, u.uhr));
  const neustart = u.neustart;
  u.neustart = () => { neustart(); buchen(); };
  buchen();
  return u;
}

// A1 aus Rohmeldungen, genau wie BambuAdapter (Trennung: offline, dann online ohne sync bis zum pushall)
function a1(u, { datei = DATEI, gcode = 'plate_1.gcode' } = {}) {
  const voll = JSON.parse(fs.readFileSync(FIXTURE, 'utf8').split('\n')[0]).msg;
  let roh = {};
  const senden = (n, { online = true, sync = true } = {}) => {
    if (n) roh = tiefMerge(roh, fuerGesamtstand(n));
    u.senden(ID, normalisieren(roh, { id: ID, online, sync, zeit: u.uhr, modell: 'A1' }));
  };
  const d = (felder) => senden({ print: { command: 'push_status', msg: 1, ...felder } });
  const kennung = (task) => ({ task_id: task, subtask_id: task, subtask_name: datei, gcode_file: gcode });
  return {
    voll: () => senden({ print: { ...voll.print, print_error: 0 } }),
    delta: d,
    prepare: (task, min = 120) => d({ gcode_state: 'PREPARE', ...kennung(task), mc_percent: 0, mc_remaining_time: min, print_error: 0 }),
    laeuft: (prozent, rest) => d({ gcode_state: 'RUNNING', mc_percent: prozent, mc_remaining_time: rest }),
    stromWeg: () => senden(null, { online: false, sync: false }),
    wiederDa: () => senden(null, { online: true, sync: false }),
    // erster Vollstand nach dem Einschalten (Antwort auf pushall)
    vollstand: (status, task, prozent, { code = STROM, rest = 112 } = {}) => senden({
      print: { ...voll.print, gcode_state: status, ...kennung(task), mc_percent: prozent, mc_remaining_time: rest, print_error: code },
    }),
    // … ohne Kennung: task_id '0' oder leer (task null: Feld fehlt), keine Startzeit, subtask_name leer → Datei aus gcode_file
    ohneKennung: (status, prozent, { code = STROM, rest = 112, task = '0', gcode: g = `${datei}.3mf` } = {}) => {
      const print = { ...voll.print, gcode_state: status, task_id: task, subtask_id: task, subtask_name: '', gcode_file: g,
        mc_percent: prozent, mc_remaining_time: rest, print_error: code };
      if (task == null) { delete print.task_id; delete print.subtask_id; }
      senden({ print });
    },
  };
}

// 10:00 Start, 10:15 zuletzt gesehen bei 7 % (noch 112 min), dann Strom weg bis 11:45
function bisZumStromausfall(u, p) {
  u.uhr = um(9, 58); p.voll();
  u.uhr = um(10, 0); p.prepare('111');
  u.uhr = um(10, 5); p.laeuft(2, 118);
  u.uhr = um(10, 15); p.laeuft(7, 112);
  u.uhr = um(10, 15, 30); p.stromWeg();
  u.uhr = um(11, 45); p.wiederDa();
}

const spulenSumme = (u, jobId) => u.db.prepare('SELECT COALESCE(SUM(gramm), 0) AS g FROM spulenbuchung WHERE job_id = ?').get(jobId).g;
const kennungEnde = (j) => j.fingerabdruck.slice(j.fingerabdruck.indexOf('|'));

test('Stromausfall: Dialog in PAUSE mit neuer Kennung und 0300_8007, Abbruch → ein Job „abgebrochen", Filament einmal', () => {
  const u = neueUmgebung();
  const p = a1(u);
  bisZumStromausfall(u, p);
  u.uhr = um(11, 45, 2); p.vollstand('PAUSE', '222', 7);
  assert.strictEqual(u.dienst.offeneJobs().length, 1, 'der alte Job bleibt offen');
  assert.strictEqual(u.jobs(ID).length, 1, 'kein zweiter Job');
  u.uhr = um(11, 50); p.delta({ print_error: ABBRUCH });
  u.uhr = um(11, 50, 2); p.delta({ gcode_state: 'FAILED', print_error: 0 });
  const jobs = u.jobs(ID);
  assert.strictEqual(jobs.length, 1);
  const [j] = jobs;
  assert.strictEqual(j.ergebnis, 'abgebrochen');
  assert.strictEqual(`${j.start_quelle}/${j.ende_quelle}`, 'beobachtet/beobachtet');
  assert.strictEqual(j.start, um(10, 0), 'Start wie beobachtet, nichts geschätzt');
  assert.strictEqual(j.ende, um(11, 50, 2));
  assert.strictEqual(j.fehlercode, '0300_8007', 'Grund: Stromausfall');
  assert.strictEqual(j.prozent_max, 7);
  assert.strictEqual(kennungEnde(j), '|task:222', 'Kennung übernommen');
  assert.strictEqual(j.geprueft, 1);
  assert.strictEqual(spulenSumme(u, j.id), -14, '200 g × 7 % – einmal');
  assert.strictEqual(u.anzahl('geoeffnet'), 1);
  assert.strictEqual(u.anzahl('fortgesetzt'), 1);
  assert.deepStrictEqual(u.spur(ID), [{ art: 'fortgesetzt', code: 'strom', job_id: j.id }]);
  u.stop();
});

test('Stromausfall auch beim Pi (App startet neu): Dialog in PAUSE mit neuer Kennung → derselbe Job, Restzeit aus zustand_letzt', () => {
  const u = neueUmgebung();
  const p = a1(u);
  bisZumStromausfall(u, p);
  u.neustart(); // App-Start: offener Job aus der DB, „zuletzt gesehen" und Restzeit aus dem letzten Zustand
  const offen = u.dienst.offeneJobs()[0];
  assert.ok(offen.zuletztGesehen != null && offen.letzteRestMin != null, 'aus zustand_letzt');
  const p2 = a1(u);
  u.uhr = um(11, 45, 2); p2.vollstand('PAUSE', '222', 7);
  u.uhr = um(11, 46); p2.laeuft(8, 110);
  u.uhr = um(13, 30); p2.delta({ gcode_state: 'FINISH', mc_percent: 100, mc_remaining_time: 0, print_error: 0 });
  const jobs = u.jobs(ID);
  assert.strictEqual(jobs.length, 1);
  assert.strictEqual(jobs[0].ergebnis, 'fertig');
  assert.deepStrictEqual(u.spur(ID).map((s) => `${s.art}/${s.code}`), ['fortgesetzt/strom']);
  u.stop();
});

test('Stromausfall, RUNNING mit neuer Kennung ohne Code (gleicher Stand, Restzeit reicht nicht) → ein Job, bitte prüfen', () => {
  const u = neueUmgebung();
  const p = a1(u);
  bisZumStromausfall(u, p);
  u.uhr = um(11, 45, 2); p.vollstand('RUNNING', '222', 7, { code: 0 });
  u.uhr = um(11, 50); p.delta({ gcode_state: 'FAILED', print_error: STROM });
  u.uhr = um(11, 50, 10); p.delta({ print_error: ABBRUCH });
  const jobs = u.jobs(ID);
  assert.strictEqual(jobs.length, 1);
  assert.strictEqual(jobs[0].ergebnis, 'abgebrochen', 'Abbruch-Code nach FAILED → umgestuft');
  assert.strictEqual(jobs[0].geprueft, 0, 'ohne Stromausfall-Code: bitte prüfen');
  assert.deepStrictEqual(u.spur(ID).map((s) => `${s.art}/${s.code}`), ['fortgesetzt/fortschritt']);
  u.stop();
});

test('Job erst bei RUNNING gesehen, gleich danach Stromausfall: Restzeit vom Öffnen zählt → ein Job, bitte prüfen', () => {
  const u = neueUmgebung();
  const p = a1(u);
  u.uhr = um(9, 58); p.voll();
  u.uhr = um(10, 15); p.vollstand('RUNNING', '111', 7, { code: 0 });
  assert.strictEqual(u.dienst.offeneJobs()[0].letzteRestMin, 112, 'beim Öffnen gemerkt');
  u.uhr = um(10, 15, 30); p.stromWeg();
  u.uhr = um(11, 45); p.wiederDa();
  u.uhr = um(11, 45, 2); p.vollstand('RUNNING', '222', 7, { code: 0 });
  const jobs = u.jobs(ID);
  assert.strictEqual(jobs.length, 1, 'kein zweiter Job');
  assert.strictEqual(jobs[0].geprueft, 0);
  assert.deepStrictEqual(u.spur(ID).map((s) => `${s.art}/${s.code}`), ['fortgesetzt/fortschritt']);
  u.stop();
});

test('Kontrolle: gleiche Kennung nach dem Stromausfall → ein Job, keine Spur', () => {
  const u = neueUmgebung();
  const p = a1(u);
  bisZumStromausfall(u, p);
  u.uhr = um(11, 45, 2); p.vollstand('PAUSE', '111', 7);
  u.uhr = um(11, 50); p.delta({ print_error: ABBRUCH });
  u.uhr = um(11, 50, 2); p.delta({ gcode_state: 'FAILED', print_error: 0 });
  assert.strictEqual(u.jobs(ID).length, 1);
  assert.strictEqual(u.jobs(ID)[0].ergebnis, 'abgebrochen');
  assert.deepStrictEqual(u.spur(ID), []);
  u.stop();
});

test('Dialog in IDLE, nach 1 min RUNNING mit neuer Kennung → ein Job „fertig", Lager +1, Filament einmal', () => {
  const u = neueUmgebung();
  const p = a1(u);
  bisZumStromausfall(u, p);
  u.uhr = um(11, 45, 2); p.vollstand('IDLE', '111', 7);
  u.uhr = um(11, 46); p.vollstand('RUNNING', '222', 7);
  u.takt();
  u.uhr = um(12, 5); p.laeuft(20, 96);
  u.uhr = um(13, 40); p.delta({ gcode_state: 'FINISH', mc_percent: 100, mc_remaining_time: 0, print_error: 0 });
  const jobs = u.jobs(ID);
  assert.strictEqual(jobs.length, 1);
  assert.strictEqual(jobs[0].ergebnis, 'fertig');
  assert.deepStrictEqual(u.lager(jobs[0].id).map((l) => l.menge), [1]);
  assert.strictEqual(spulenSumme(u, jobs[0].id), -200);
  assert.deepStrictEqual(u.spur(ID).map((s) => `${s.art}/${s.code}`), ['fortgesetzt/strom']);
  u.stop();
});

test('Dialog in IDLE über 2 min („unbekannt"), dann RUNNING mit neuer Kennung → wieder geöffnet, Buchungen einmal', () => {
  const u = neueUmgebung();
  const p = a1(u);
  bisZumStromausfall(u, p);
  u.uhr = um(11, 45, 2); p.vollstand('IDLE', '111', 7);
  u.uhr = um(11, 48); u.takt();
  const [zu] = u.jobs(ID);
  assert.strictEqual(zu.ergebnis, 'unbekannt');
  assert.strictEqual(spulenSumme(u, zu.id), -14, 'Zwischenstand gebucht');
  u.uhr = um(11, 51); p.vollstand('RUNNING', '222', 7);
  assert.strictEqual(u.anzahl('wiedergeoeffnet'), 1);
  assert.strictEqual(spulenSumme(u, zu.id), 0, 'Buchung des „unbekannt" gelöscht');
  u.uhr = um(13, 40); p.delta({ gcode_state: 'FINISH', mc_percent: 100, mc_remaining_time: 0, print_error: 0 });
  const jobs = u.jobs(ID);
  assert.strictEqual(jobs.length, 1);
  assert.strictEqual(jobs[0].ergebnis, 'fertig');
  assert.strictEqual(kennungEnde(jobs[0]), '|task:222');
  assert.strictEqual(jobs[0].start, um(10, 0), 'Start bleibt');
  assert.strictEqual(spulenSumme(u, jobs[0].id), -200);
  assert.deepStrictEqual(u.lager(jobs[0].id).map((l) => l.menge), [1]);
  assert.deepStrictEqual(u.spur(ID).map((s) => `${s.art}/${s.code}`), ['wiedergeoeffnet/unbekannt']);
  u.stop();
});

test('gleiche Kennung 3 min nach „unbekannt" → wieder geöffnet (auch bestätigt), Druck bis FINISH erfasst', () => {
  const u = neueUmgebung();
  const p = a1(u);
  bisZumStromausfall(u, p);
  u.uhr = um(11, 45, 2); p.vollstand('IDLE', '111', 7, { code: 0 });
  u.uhr = um(11, 48); u.takt();
  assert.strictEqual(u.jobs(ID)[0].ergebnis, 'unbekannt');
  u.dienst.bestaetigen(u.jobs(ID)[0].id); // am Handy bestätigt, bevor am Drucker fortgesetzt wird
  u.uhr = um(11, 51); p.vollstand('RUNNING', '111', 8, { code: 0, rest: 104 });
  assert.strictEqual(u.dienst.offeneJobs().length, 1, 'läuft wieder');
  u.uhr = um(13, 30); p.delta({ gcode_state: 'FINISH', mc_percent: 100, mc_remaining_time: 0 });
  const jobs = u.jobs(ID);
  assert.strictEqual(jobs.length, 1);
  assert.strictEqual(jobs[0].ergebnis, 'fertig');
  assert.strictEqual(jobs[0].ende_quelle, 'beobachtet');
  assert.deepStrictEqual(u.lager(jobs[0].id).map((l) => l.menge), [1]);
  assert.deepStrictEqual(u.spur(ID).map((s) => `${s.art}/${s.code}`), ['wiedergeoeffnet/unbekannt'], 'Bestätigen schreibt keine Spur');
  u.stop();
});

test('„unbekannt" mit Ende von Hand korrigiert, dann gleiche Kennung → bleibt wie korrigiert, kein Wiederöffnen', () => {
  const u = neueUmgebung();
  const p = a1(u);
  bisZumStromausfall(u, p);
  u.uhr = um(11, 45, 2); p.vollstand('IDLE', '111', 7);
  u.uhr = um(11, 48); u.takt();
  const [zu] = u.jobs(ID);
  assert.strictEqual(zu.ergebnis, 'unbekannt');
  const ende = zu.ende + 2 * MINUTE;
  u.uhr = um(11, 50); u.dienst.korrigieren(zu.id, { ende });
  u.uhr = um(11, 55); p.vollstand('RUNNING', '111', 8, { rest: 104 });
  const jobs = u.jobs(ID);
  assert.strictEqual(jobs.length, 1);
  assert.deepStrictEqual([jobs[0].ergebnis, jobs[0].ende, jobs[0].ende_quelle], ['unbekannt', ende, 'manuell'], 'Korrektur bleibt');
  assert.strictEqual(u.dienst.offeneJobs().length, 0, 'läuft ohne Job weiter (wie ohne Fortsetzung)');
  assert.strictEqual(u.anzahl('wiedergeoeffnet'), 0);
  assert.deepStrictEqual(u.spur(ID), []);
  u.stop();
});

test('„unbekannt", dann RUNNING ohne task_id mit der alten Startzeit (gilt schon als veraltet) → derselbe Job bis zum Ende', () => {
  const u = neueUmgebung();
  const p = a1(u);
  bisZumStromausfall(u, p);
  u.uhr = um(11, 45, 2); p.vollstand('IDLE', '111', 7);
  u.uhr = um(11, 48); u.takt();
  const start = Math.floor(um(10, 0) / 1000);
  u.uhr = um(11, 51); p.delta({ gcode_state: 'RUNNING', task_id: '0', subtask_id: '0', gcode_start_time: String(start), mc_percent: 7 });
  u.uhr = um(11, 53); p.laeuft(9, 104);
  u.uhr = um(13, 40); p.delta({ gcode_state: 'FINISH', mc_percent: 100, mc_remaining_time: 0, print_error: 0 });
  const jobs = u.jobs(ID);
  assert.strictEqual(jobs.length, 1, 'kein zweiter Job, keine Überlappung');
  assert.strictEqual(jobs[0].ergebnis, 'fertig');
  assert.strictEqual(kennungEnde(jobs[0]), `|${DATEI}|${start}`, 'Kennung aus der Startzeit übernommen');
  u.stop();
});

test('Dialog abgelehnt, gleiche Datei neu gestartet (PREPARE 0 %) → zwei Jobs', () => {
  const u = neueUmgebung();
  const p = a1(u);
  bisZumStromausfall(u, p);
  u.uhr = um(11, 45, 2); p.vollstand('IDLE', '111', 7);
  u.uhr = um(11, 46); p.prepare('333');
  u.uhr = um(11, 51); p.laeuft(1, 119);
  u.uhr = um(13, 50); p.delta({ gcode_state: 'FINISH', mc_percent: 100, mc_remaining_time: 0 });
  const [a, b] = u.jobs(ID);
  assert.strictEqual(u.jobs(ID).length, 2);
  assert.strictEqual(a.ergebnis, 'unbekannt');
  assert.strictEqual(b.ergebnis, 'fertig');
  assert.strictEqual(b.start, um(11, 46));
  assert.deepStrictEqual(u.spur(ID), []);
  u.stop();
});

test('Lücke deckt den Neustart (erst RUNNING bei 0 %, ohne Code) → zwei Jobs', () => {
  const u = neueUmgebung();
  const p = a1(u);
  bisZumStromausfall(u, p);
  u.uhr = um(11, 51); p.vollstand('RUNNING', '333', 0, { code: 0, rest: 120 });
  assert.strictEqual(u.jobs(ID).length, 2);
  assert.strictEqual(u.jobs(ID)[0].ergebnis, 'unbekannt');
  u.stop();
});

test('Lange Lücke: alter Druck hätte fertig werden können, gleiche Datei beim gleichen Stand ohne Code → zwei Jobs', () => {
  const u = neueUmgebung();
  const p = a1(u);
  bisZumStromausfall(u, p);
  u.uhr = um(13, 30); p.vollstand('RUNNING', '444', 8, { code: 0, rest: 111 }); // 3 h 15 nach „zuletzt gesehen"
  const jobs = u.jobs(ID);
  assert.strictEqual(jobs.length, 2, 'nur gleicher Stand ist kein Beleg');
  assert.strictEqual(jobs[0].ergebnis, 'unbekannt');
  assert.strictEqual(jobs[0].geprueft, 0);
  u.stop();
});

// Nachdruck am Display nach einem früh beendeten Lauf: der A1 meldet weiter dessen gcode_start_time (task_id '0'). Endete
// der Lauf ≤ 5 min nach dieser Startzeit, gilt sie nicht als veraltet – bei 0–1 % beginnt trotzdem ein neuer Druck.
test('früh „unbekannt" bzw. „fehlgeschlagen" (Ende ≤ 5 min nach der Startzeit), Nachdruck mit derselben Startzeit → zwei Jobs, Lager einmal', () => {
  for (const [ende, ergebnis] of [['IDLE', 'unbekannt'], ['FAILED', 'fehlgeschlagen']]) {
    const u = neueUmgebung();
    const p = a1(u);
    const S = Math.floor(um(10, 0) / 1000);
    const display = (status, prozent, rest) => p.delta({ gcode_state: status, task_id: '0', subtask_id: '0', subtask_name: DATEI,
      gcode_start_time: String(S), mc_percent: prozent, mc_remaining_time: rest, print_error: 0 });
    u.uhr = um(9, 58); p.voll();
    u.uhr = um(10, 0); display('PREPARE', 0, 120);
    u.uhr = um(10, 2); display('RUNNING', 1, 119);
    u.uhr = um(10, 2, 30); display('RUNNING', 2, 118);
    u.uhr = um(10, 3); p.delta({ gcode_state: ende }); // abgebrochen, Abbruch-Code nicht erfasst
    u.uhr = um(10, 6); u.takt();
    const [alt] = u.jobs(ID);
    assert.deepStrictEqual([alt.ergebnis, alt.ende <= S * 1000 + 5 * MINUTE], [ergebnis, true], `${ende}: früh beendet`);
    // dieselbe Datei am Display nachgedruckt, immer mit der alten Startzeit
    u.uhr = um(10, 20); display('PREPARE', 0, 120);
    u.uhr = um(10, 22); display('RUNNING', 0, 120);
    u.uhr = um(10, 25); display('RUNNING', 1, 119);
    u.uhr = um(11, 0); display('RUNNING', 40, 72);
    u.uhr = um(12, 22); display('FINISH', 100, 0);
    const jobs = u.jobs(ID);
    assert.deepStrictEqual(jobs.map((j) => [j.ergebnis, j.fingerabdruck_art, j.start]),
      [[ergebnis, 'stark', um(10, 0)], ['fertig', 'schwach', um(10, 22)]], `${ende}: Nachdruck ab RUNNING beobachtet`);
    assert.deepStrictEqual(u.lager().map((l) => l.menge), [1], ende);
    assert.deepStrictEqual(u.spur(ID), [], ende);
    u.stop();
  }
});

// ---- ohne Kennung nach dem Stromausfall ----
// Nach dem Einschalten (Dialog „fortsetzen?") meldet der Drucker den Druck auch OHNE Kennung: task_id '0' bzw. leer,
// keine Startzeit, subtask_name leer – die Datei kommt dann aus gcode_file ('Teil_Z.3mf' statt 'Teil_Z').

const TEIL_Z = 'Teil_Z';
const MIT_Z = { datei: TEIL_Z, gcode: `${TEIL_Z}.3mf` };

// Normalform nach der Lücke wirklich ohne Kennung und mit dem Namen aus gcode_file (nicht dem alten aus dem Gesamtstand)
function ohneKennungGesehen(u, datei) {
  const z = u.manager.zustaende.get(ID);
  assert.deepStrictEqual([z.datei, z.jobKennung.taskId, z.jobKennung.startZeit], [datei, null, null], 'Normalform');
  assert.strictEqual(fingerabdruck(u.manager.drucker.get(ID), z), null, 'kein Fingerabdruck');
}

for (const [name, variante] of [
  ["task_id '0'", { task: '0' }],
  ['task_id leer', { task: '' }],
  ['ohne task_id, die App startet neu', { task: null, neustart: true }],
]) {
  test(`Stromausfall ohne Kennung (${name}), Name aus gcode_file: PAUSE mit 0300_8007, RUNNING, Abbruch → ein Job, Kennung bleibt`, () => {
    const u = neueUmgebung(TEIL_Z);
    let p = a1(u, MIT_Z);
    bisZumStromausfall(u, p);
    if (variante.neustart) { u.neustart(); p = a1(u, MIT_Z); } // neuer Adapter: Gesamtstand leer, kein alter Rest
    u.uhr = um(11, 45, 2); p.ohneKennung('PAUSE', 7, { task: variante.task });
    ohneKennungGesehen(u, 'Teil_Z.3mf');
    assert.strictEqual(u.jobs(ID).length, 1, 'kein zweiter Job');
    assert.strictEqual(kennungEnde(u.dienst.offeneJobs()[0]), '|task:111', 'Kennung bleibt im Speicher');
    assert.strictEqual(kennungEnde(u.jobs(ID)[0]), '|task:111', '… und in der DB');
    u.uhr = um(11, 47, 30); p.delta({ gcode_state: 'RUNNING', print_error: 0 });
    u.uhr = um(11, 48); p.delta({ gcode_state: 'FAILED', print_error: ABBRUCH });
    const jobs = u.jobs(ID);
    assert.strictEqual(jobs.length, 1);
    const [j] = jobs;
    assert.strictEqual(j.ergebnis, 'abgebrochen');
    assert.deepStrictEqual([kennungEnde(j), j.fingerabdruck_art], ['|task:111', 'stark'], 'Original-Kennung, nie NULL');
    assert.strictEqual(`${j.start_quelle}/${j.ende_quelle}`, 'beobachtet/beobachtet');
    assert.strictEqual(j.start, um(10, 0), 'Start unverändert, nichts geschätzt');
    assert.strictEqual(j.ende, um(11, 48));
    assert.strictEqual(j.prozent_max, 7);
    // Fehlercode nach den bestehenden Regeln: 0300_8007 stand in der PAUSE knapp 3 min vor FAILED an – ein roter Grund,
    // im Lauf gemerkt (≤ 10 min), der dem Abbruch-Code vorgeht. „abgebrochen" kommt vom Abbruch-Code 0300_400C.
    assert.strictEqual(j.fehlercode, '0300_8007');
    assert.strictEqual(j.geprueft, 1, 'mit Stromausfall-Code kein „bitte prüfen"');
    assert.strictEqual(spulenSumme(u, j.id), -14, '200 g × 7 % – einmal');
    assert.strictEqual(u.db.prepare('SELECT COUNT(*) AS n FROM spulenbuchung WHERE job_id IS NOT NULL').get().n, 1, 'eine Buchung');
    assert.deepStrictEqual([u.anzahl('geoeffnet'), u.anzahl('fortgesetzt'), u.anzahl('abgeschlossen')], [1, 1, 1]);
    assert.deepStrictEqual(u.spur(ID), [{ art: 'fortgesetzt', code: 'strom', job_id: j.id }]);
    assert.strictEqual(u.db.prepare("SELECT text FROM ereignis WHERE art = 'fortgesetzt'").get().text,
      `Job #${j.id} nach Lücke fortgesetzt (Stromausfall, 7 %)`, 'ohne „neue Kennung"');
    u.stop();
  });
}

test('Stromausfall ohne Kennung, Dialog in IDLE über 2 min („unbekannt"), dann RUNNING ohne Kennung, Name aus gcode_file → wieder geöffnet', () => {
  const u = neueUmgebung(TEIL_Z);
  const p = a1(u, MIT_Z);
  bisZumStromausfall(u, p);
  u.uhr = um(11, 45, 2); p.ohneKennung('IDLE', 7);
  u.uhr = um(11, 48); u.takt();
  const [zu] = u.jobs(ID);
  assert.strictEqual(zu.ergebnis, 'unbekannt');
  assert.strictEqual(spulenSumme(u, zu.id), -14, 'Zwischenstand gebucht');
  u.uhr = um(11, 51); p.ohneKennung('RUNNING', 7);
  ohneKennungGesehen(u, 'Teil_Z.3mf');
  assert.strictEqual(u.anzahl('wiedergeoeffnet'), 1);
  assert.strictEqual(u.jobs(ID).length, 1, 'kein zweiter Job');
  assert.strictEqual(spulenSumme(u, zu.id), 0, 'Buchung des „unbekannt" gelöscht');
  u.uhr = um(12, 5); p.laeuft(20, 96);
  u.uhr = um(13, 40); p.delta({ gcode_state: 'FINISH', mc_percent: 100, mc_remaining_time: 0, print_error: 0 });
  const jobs = u.jobs(ID);
  assert.strictEqual(jobs.length, 1);
  const [j] = jobs;
  assert.strictEqual(j.ergebnis, 'fertig');
  assert.deepStrictEqual([kennungEnde(j), j.fingerabdruck_art], ['|task:111', 'stark'], 'Kennung bleibt');
  assert.strictEqual(j.start, um(10, 0), 'Start bleibt');
  assert.strictEqual(spulenSumme(u, j.id), -200, 'einmal, voll');
  assert.deepStrictEqual(u.lager(j.id).map((l) => l.menge), [1]);
  assert.deepStrictEqual(u.spur(ID), [{ art: 'wiedergeoeffnet', code: 'unbekannt', job_id: j.id }]);
  assert.strictEqual(u.db.prepare("SELECT text FROM ereignis WHERE art = 'wiedergeoeffnet'").get().text,
    `Job #${j.id} wieder geöffnet („unbekannt" läuft weiter)`, 'ohne „neue Kennung"');
  u.stop();
});

test('Kontrollen ohne Kennung: Name einer ANDEREN Datei aus gcode_file oder nur ein Beleg → zwei Jobs wie bisher', () => {
  for (const [name, zurueck, prozent, code, gcode] of [
    ['andere Datei', um(11, 45, 2), 7, STROM, 'Teil_Q.3mf'],
    ['nur Code (Stand 5 % weiter, Restzeit abgelaufen)', um(12, 30), 12, STROM, 'Teil_Z.3mf'],
    ['nur Stand (kein Code, Restzeit abgelaufen)', um(12, 30), 7, 0, 'Teil_Z.3mf'],
    ['nur Restzeit (kein Code, Stand 5 % weiter)', um(11, 45, 2), 12, 0, 'Teil_Z.3mf'],
  ]) {
    const u = neueUmgebung(TEIL_Z);
    const p = a1(u, MIT_Z);
    bisZumStromausfall(u, p);
    u.uhr = zurueck; p.ohneKennung('PAUSE', prozent, { code, gcode });
    ohneKennungGesehen(u, gcode);
    const jobs = u.jobs(ID);
    assert.strictEqual(jobs.length, 2, name);
    assert.deepStrictEqual([jobs[0].ergebnis, kennungEnde(jobs[0])], ['unbekannt', '|task:111'], name);
    assert.deepStrictEqual([jobs[1].ergebnis, jobs[1].datei, jobs[1].fingerabdruck_art], ['laeuft', gcode, 'schwach'], name);
    assert.deepStrictEqual(u.spur(ID), [], name);
    u.stop();
  }
});

// ---- stehendes Ende nach einer Lücke: der Name wechselt zwischen subtask_name und gcode_file ----

// Zwei Schutzregeln gegen ein zweites Nachtragen: die Marke des erfassten Endes (bis ein neuer Druck beginnt) und ein
// Job mit dieser Datei in den letzten 6 h – beide vergleichen den Namen wie gleicheDatei (ohne Pfad, Endung, Groß/klein;
// eine andere Platte desselben Projekts ist ein eigener Druck).

test('Fortgesetzt ohne Kennung (Name aus gcode_file) bis FINISH; über Nacht meldet das stehende FINISH wieder subtask_name → kein zweiter Nachtrag', () => {
  const u = neueUmgebung(TEIL_Z);
  const p = a1(u, MIT_Z);
  bisZumStromausfall(u, p);
  u.uhr = um(11, 45, 2); p.ohneKennung('PAUSE', 7);
  u.uhr = um(11, 47); p.delta({ gcode_state: 'RUNNING', print_error: 0 });
  u.uhr = um(13, 40); p.delta({ gcode_state: 'FINISH', mc_percent: 100, mc_remaining_time: 0 });
  assert.deepStrictEqual(u.jobs(ID).map((j) => [j.ergebnis, j.datei]), [['fertig', 'Teil_Z.3mf']]);
  assert.deepStrictEqual(u.lager().map((l) => l.menge), [1]);
  // der Drucker steht in FINISH; WLAN-Lücke mehr als 6 h später – der Vollstand danach zeigt dasselbe Ende,
  // der Name kommt wieder aus subtask_name (ohne Kennung). Nur die Marke schützt noch.
  u.uhr = um(20, 0); p.stromWeg();
  u.uhr = um(20, 5); p.wiederDa();
  u.uhr = um(20, 5, 2); p.vollstand('FINISH', '0', 100, { code: 0, rest: 0 });
  const z = u.manager.zustaende.get(ID);
  assert.deepStrictEqual([z.status, z.datei, z.jobKennung.taskId, z.jobKennung.startZeit], ['fertig', TEIL_Z, null, null], 'Normalform');
  u.uhr = um(20, 6); p.delta({ gcode_state: 'FINISH' });
  assert.strictEqual(u.jobs(ID).length, 1, 'kein Nachtrag');
  assert.deepStrictEqual(u.lager().map((l) => l.menge), [1], 'Lager einmal');
  assert.deepStrictEqual(u.spur(ID).map((s) => `${s.art}/${s.code}`), ['fortgesetzt/strom']);
  u.stop();
});

test('Umgekehrt: Job „Teil_Z" fertig, später steht FINISH ohne Kennung mit „Teil_Z.3mf" → kein zweiter Nachtrag (jede Schutzregel allein)', () => {
  for (const [name, luecke, ohneMarke] of [['nach 7 h, Marke', um(19, 0), false], ['nach 30 min, ohne Marke', um(12, 30), true]]) {
    const u = neueUmgebung(TEIL_Z);
    const p = a1(u, MIT_Z);
    u.uhr = um(9, 58); p.voll();
    u.uhr = um(10, 0); p.prepare('111');
    u.uhr = um(10, 5); p.laeuft(2, 118);
    u.uhr = um(12, 0); p.delta({ gcode_state: 'FINISH', mc_percent: 100, mc_remaining_time: 0 });
    assert.deepStrictEqual(u.jobs(ID).map((j) => [j.ergebnis, j.datei]), [['fertig', TEIL_Z]], name);
    if (ohneMarke) u.db.prepare('DELETE FROM einstellung WHERE schluessel = ?').run(`ende_behandelt:${ID}`);
    u.uhr = luecke; p.stromWeg();
    u.uhr = luecke + 5 * MINUTE; p.wiederDa();
    u.uhr = luecke + 5 * MINUTE + 2000; p.ohneKennung('FINISH', 100, { code: 0, rest: 0 });
    ohneKennungGesehen(u, 'Teil_Z.3mf');
    assert.strictEqual(u.jobs(ID).length, 1, `kein Nachtrag (${name})`);
    assert.deepStrictEqual(u.lager().map((l) => l.menge), [1], name);
    assert.deepStrictEqual(u.spur(ID), [], name);
    u.stop();
  }
});

// P2S aus Rohmeldungen wie BambuAdapter; Druck am Display: task_id '0', keine Startzeit → ohne Kennung
const P2S = 'p2s-1';
function p2sDisplay(u) {
  const voll = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'bambu', 'synthetisch', 'p2s-vir-slot.jsonl'), 'utf8')
    .split('\n')[0]).msg;
  let roh = {};
  const senden = (n, { online = true, sync = true } = {}) => {
    if (n) roh = tiefMerge(roh, fuerGesamtstand(n));
    u.senden(P2S, normalisieren(roh, { id: P2S, online, sync, zeit: u.uhr, modell: 'P2S' }));
  };
  return {
    voll: () => senden(voll),
    // der P2S hängt an subtask_name ein Leerzeichen an
    platte: (name, status, prozent, rest) => senden({ print: { command: 'push_status', msg: 1, gcode_state: status, task_id: '0',
      subtask_id: '0', subtask_name: `${name} `, gcode_file: `${name}.gcode.3mf`, mc_percent: prozent, mc_remaining_time: rest, print_error: 0 } }),
    trennen: () => senden(null, { online: false, sync: false }),
    wiederDa: () => senden(null, { online: true, sync: false }),
  };
}

test('P2S am Display ohne Kennung: Platte 2 desselben Projekts läuft ganz in einer Lücke → nachgetragen, bitte prüfen (jede Schutzregel)', () => {
  // Lücke 100 min: Marke und 6-h-Fenster kennen Platte 1; nach 20 h nur noch die Marke; beginnt die Lücke schon während
  // Platte 1, wird sie „unbekannt" (keine Marke) und nur das Fenster kennt sie
  for (const [name, lueckeMin, abPlatte1] of [['100 min', 100, false], ['20 h, Marke', 20 * 60, false], ['ab Platte 1, Fenster', 180, true]]) {
    const u = neueUmgebung(TEIL_Z);
    const p = p2sDisplay(u);
    u.uhr = um(9, 58); p.voll();
    u.uhr = um(10, 0); p.platte('Teil_Z_plate_1', 'PREPARE', 0, 60);
    u.uhr = um(10, 5); p.platte('Teil_Z_plate_1', 'RUNNING', 5, 55);
    if (!abPlatte1) {
      u.uhr = um(11, 0); p.platte('Teil_Z_plate_1', 'FINISH', 100, 0);
      assert.strictEqual(u.db.prepare('SELECT wert FROM einstellung WHERE schluessel = ?').get(`ende_behandelt:${P2S}`).wert, 'Teil_Z_plate_1', name);
    }
    // Lücke (WLAN, Pi-Neustart): Platte 2 wird am Display gestartet und wird fertig, ohne dass die App etwas sieht
    u.warte(5); p.trennen();
    u.warte(lueckeMin); p.wiederDa();
    u.warte(0.05); p.platte('Teil_Z_plate_2', 'FINISH', 100, 0);
    const jobs = u.jobs(P2S);
    assert.deepStrictEqual(jobs.map((j) => [j.ergebnis, j.datei, j.ende_quelle, j.geprueft]), [
      abPlatte1 ? ['unbekannt', 'Teil_Z_plate_1', 'zuletzt_gesehen', 0] : ['fertig', 'Teil_Z_plate_1', 'beobachtet', 1],
      ['fertig', 'Teil_Z_plate_2', 'nachgetragen', 0],
    ], name);
    assert.deepStrictEqual(u.lager().map((l) => l.menge), abPlatte1 ? [1] : [1, 1], name);
    assert.deepStrictEqual(u.spur(P2S), [{ art: 'nachtrag', code: 'ungesehen', job_id: jobs[1].id }], name);
    // dasselbe stehende Ende nach der nächsten Lücke: kein zweiter Nachtrag
    u.warte(30); p.trennen();
    u.warte(30); p.wiederDa();
    u.warte(0.05); p.platte('Teil_Z_plate_2', 'FINISH', 100, 0);
    assert.strictEqual(u.jobs(P2S).length, 2, name);
    u.stop();
  }
});

// ---- reine Erkennung ----

const A1 = { id: 'a1-1', seriennummer: 'SN-A1-1', modell: 'A1', printflow: 0 };
const TASK = (taskId) => ({ startZeit: null, taskId, moonrakerJobId: null });
const STROM_FEHLER = { code: '0300_8007', text: 'Stromausfall', stufe: null, art: 'fehler' };
const kontext = (extra = {}) => ({
  jetzt: T0 + 100 * MINUTE,
  bekannterFingerabdruck: () => false,
  letzterZustandLief: () => false,
  dateiKuerzlich: () => false,
  letztesEnde: () => null,
  letzterAbschluss: null,
  letzterJob: () => null,
  ...extra,
});
const OFFEN = {
  id: 5, fingerabdruck: 'SN-A1-1|task:A', fingerabdruck_art: 'stark', datei: DATEI, start: T0, prozent_max: 7,
  zuletztGesehen: T0 + 15 * MINUTE, letzteRestMin: 112, bereitSeit: null,
};
const Z = (status, extra = {}) => zustand('a1-1', status, { datei: DATEI, jobKennung: TASK('B'), prozent: 7, restMin: 112, ...extra });
const ALT_OFFLINE = { ...Z('offline'), online: false, sync: false };
const ALT_LAEUFT = Z('druckt', { jobKennung: TASK('A') });
const arten = (a) => a.map((x) => x.art);

test('Fortsetzung: zwei von drei Belegen; PREPARE, 0 %, andere Datei, bekannte Kennung, lückenloser Lauf → wie bisher', () => {
  const a = erkennen(OFFEN, A1, Z('pause', { fehler: [STROM_FEHLER] }), ALT_OFFLINE, kontext());
  assert.deepStrictEqual(a[0], {
    art: 'fortsetzen', jobId: 5, fingerabdruck: 'SN-A1-1|task:B', fingerabdruck_art: 'stark', grund: 'strom', prozent: 7, geprueft: 1,
  });
  assert.strictEqual(a[1].art, 'aktualisieren');
  // ohne Code: Stand + Restzeit → fortsetzen, bitte prüfen
  const b = erkennen(OFFEN, A1, Z('druckt'), ALT_OFFLINE, kontext());
  assert.deepStrictEqual([b[0].art, b[0].grund, b[0].geprueft], ['fortsetzen', 'fortschritt', 0]);
  // nur ein Beleg: Stand gleich, aber der alte Lauf hätte fertig sein können
  assert.deepStrictEqual(arten(erkennen(OFFEN, A1, Z('druckt'), ALT_OFFLINE, kontext({ jetzt: T0 + 130 * MINUTE }))), ['schliessen', 'oeffnen']);
  // Code + Restzeit reicht auch bei anderem Stand (Drucker setzt eine Schicht früher an)
  assert.strictEqual(erkennen(OFFEN, A1, Z('pause', { prozent: 2, fehler: [STROM_FEHLER] }), ALT_OFFLINE, kontext())[0].art, 'fortsetzen');
  // nie: PREPARE, 0 %, andere Datei, bekannte Kennung, schwacher Job, lückenloser Lauf
  assert.deepStrictEqual(arten(erkennen(OFFEN, A1, Z('vorbereiten', { fehler: [STROM_FEHLER] }), ALT_OFFLINE, kontext())), ['schliessen', 'oeffnen']);
  assert.deepStrictEqual(arten(erkennen(OFFEN, A1, Z('druckt', { prozent: 0, fehler: [STROM_FEHLER] }), ALT_OFFLINE, kontext())), ['schliessen', 'oeffnen']);
  assert.deepStrictEqual(arten(erkennen(OFFEN, A1, Z('druckt', { datei: 'Andere', fehler: [STROM_FEHLER] }), ALT_OFFLINE, kontext())), ['schliessen', 'oeffnen']);
  assert.deepStrictEqual(arten(erkennen(OFFEN, A1, Z('druckt', { fehler: [STROM_FEHLER] }), ALT_OFFLINE,
    kontext({ bekannterFingerabdruck: (fp) => fp === 'SN-A1-1|task:B' }))), ['schliessen']);
  assert.deepStrictEqual(arten(erkennen(OFFEN, A1, Z('druckt', { fehler: [STROM_FEHLER] }), ALT_LAEUFT, kontext())), ['schliessen', 'oeffnen']);
  // ohne PrintFlow zählt prozent_max (letzterProzent bleibt dort beim Öffnen stehen)
  assert.strictEqual(erkennen({ ...OFFEN, prozent_max: 50, letzterProzent: 1 }, A1, Z('druckt', { prozent: 50 }), ALT_OFFLINE, kontext())[0].art, 'fortsetzen');
  // PrintFlow: Stand der aktuellen Platte
  const flow = { ...A1, printflow: 1 };
  assert.strictEqual(erkennen({ ...OFFEN, prozent_max: 100, letzterProzent: 7 }, flow, Z('druckt'), ALT_OFFLINE, kontext())[0].art, 'fortsetzen');
  // Funkstille (veraltet) ist eine Lücke; ein HMS-Code, der mit 0300_8007 beginnt, ist kein Stromausfall-Code
  assert.strictEqual(erkennen(OFFEN, A1, Z('pause', { fehler: [STROM_FEHLER] }), { ...ALT_LAEUFT, veraltet: true }, kontext())[0].art, 'fortsetzen');
  assert.deepStrictEqual(arten(erkennen(OFFEN, A1, Z('pause', { prozent: 30, fehler: [{ code: '0300_8007_0002_0001' }] }), ALT_OFFLINE, kontext())),
    ['schliessen', 'oeffnen']);
  // nach „bereit" gilt der Lauf als unterbrochen, auch ohne Lücke
  assert.strictEqual(erkennen({ ...OFFEN, bereitSeit: T0 + 99 * MINUTE }, A1, Z('druckt', { fehler: [STROM_FEHLER] }), ALT_LAEUFT, kontext())[0].art, 'fortsetzen');
});

test('„unbekannt" läuft weiter: gleiche Kennung bis 12 h; Platten, Gramm oder Zeiten von Hand, zu alt, nicht der jüngste Job, PREPARE → nichts', () => {
  const j = {
    id: 8, fingerabdruck: 'SN-A1-1|task:A', fingerabdruck_art: 'stark', datei: DATEI, ergebnis: 'unbekannt', ende: T0, prozent_max: 7,
    platten_quelle: 'schaetzung', gramm_quelle: 'katalog', start_quelle: 'beobachtet', ende_quelle: 'zuletzt_gesehen',
  };
  const k = (extra = {}, jetzt = T0 + 60 * MINUTE) => kontext({ jetzt, bekannterFingerabdruck: () => true, letzterJob: () => ({ ...j, ...extra }) });
  const gleich = Z('druckt', { jobKennung: TASK('A') });
  const a = erkennen(null, A1, gleich, null, k());
  assert.deepStrictEqual([a.length, a[0].art, a[0].jobId, a[0].grund, a[0].fingerabdruck], [1, 'wiederoeffnen', 8, 'unbekannt', undefined]);
  assert.strictEqual(erkennen(null, A1, gleich, null, k({}, T0 + FORTSETZUNG_MS)).length, 1, 'genau 12 h');
  assert.deepStrictEqual(erkennen(null, A1, gleich, null, k({}, T0 + FORTSETZUNG_MS + 1)), [], 'älter als 12 h');
  assert.deepStrictEqual(erkennen(null, A1, gleich, null, k({ platten_quelle: 'manuell' })), [], 'Platten von Hand');
  assert.deepStrictEqual(erkennen(null, A1, gleich, null, k({ gramm_quelle: 'manuell' })), [], 'Gramm von Hand');
  assert.deepStrictEqual(erkennen(null, A1, gleich, null, k({ start_quelle: 'manuell' })), [], 'Start von Hand');
  assert.deepStrictEqual(erkennen(null, A1, gleich, null, k({ ende_quelle: 'manuell' })), [], 'Ende von Hand');
  assert.deepStrictEqual(erkennen(null, A1, gleich, null, k({ ergebnis: 'fertig' })), [], 'nur „unbekannt"');
  assert.deepStrictEqual(erkennen(null, A1, gleich, null, k({ id: 9, fingerabdruck: 'x' })), [], 'anderer jüngster Job');
  assert.deepStrictEqual(erkennen(null, A1, { ...gleich, status: 'vorbereiten' }, null, k()), [], 'PREPARE');
  // gleiche Kennung aus der Startzeit (Nachdruck am Display meldet sie auch): nur mit einem zweiten Beleg. Bekannt ist nur
  // der alte Job; er endete ≤ 5 min nach dieser Startzeit (früh), sie gilt also nicht als veraltet
  const S = { startZeit: T0 / 1000 - 3 * 60, taskId: null, moonrakerJobId: null };
  const js = { fingerabdruck: `SN-A1-1|${DATEI}|${S.startZeit}` };
  const ks = (extra = {}) => kontext({ jetzt: T0 + 60 * MINUTE, bekannterFingerabdruck: (fp) => fp === js.fingerabdruck,
    letztesEnde: () => T0, letzterJob: () => ({ ...j, ...js, ...extra }) });
  // neuer Druck ohne die alte Startzeit: schwach, Start wie beobachtet
  const neuerDruck = (z, extra) => erkennen(null, A1, z, null, ks(extra))
    .map((x) => [x.art, (x.job || {}).fingerabdruck_art, (x.job || {}).start_quelle]);
  const NEU = [['oeffnen', 'schwach', 'beobachtet']];
  assert.strictEqual(erkennen(null, A1, Z('druckt', { jobKennung: S }), null, ks())[0].art, 'wiederoeffnen', 'gleicher Stand');
  assert.deepStrictEqual(neuerDruck(Z('druckt', { jobKennung: S, prozent: 1 })), NEU, 'Nachdruck bei 1 %');
  // früh (≤ 4 %) „unbekannt" geschlossen: ohne Code zählt der Stand im Anfangsbereich nicht – der Nachdruck bei 0–1 %
  // ist ein neuer Druck; mit Code genügt die Kennung auch dort
  for (const prozentMax of [2, 4]) {
    for (const prozent of [0, 1]) {
      assert.deepStrictEqual(neuerDruck(Z('druckt', { jobKennung: S, prozent }), { prozent_max: prozentMax }), NEU,
        `Nachdruck bei ${prozent} % auf ${prozentMax} %`);
    }
  }
  assert.strictEqual(erkennen(null, A1, Z('druckt', { jobKennung: S, prozent: 2, fehler: [STROM_FEHLER] }), null,
    ks({ prozent_max: 2 }))[0].art, 'wiederoeffnen', 'mit Code bei 2 %');
});

test('Startzeit des eben beendeten Laufs (Ende ≤ 5 min danach): bei 0–1 % neuer Druck; ab 2 %, PREPARE, Nachtrag, anderer Job wie bisher', () => {
  const S = { startZeit: T0 / 1000 - 3 * 60, taskId: null, moonrakerJobId: null };
  const fp = `SN-A1-1|${DATEI}|${S.startZeit}`;
  const alt = { id: 8, fingerabdruck: fp, fingerabdruck_art: 'stark', datei: DATEI, ergebnis: 'fehlgeschlagen', ende: T0, prozent_max: 2,
    platten_quelle: 'schaetzung', gramm_quelle: 'katalog', start_quelle: 'drucker', ende_quelle: 'beobachtet' };
  const k = (extra = {}, weitere = {}) => kontext({ jetzt: T0 + 20 * MINUTE, bekannterFingerabdruck: (x) => x === fp,
    letztesEnde: () => T0, letzterJob: () => ({ ...alt, ...extra }), ...weitere });
  const z = (status, prozent) => Z(status, { jobKennung: S, prozent, restMin: 120 });
  const neu = (a) => a.map((x) => [x.art, (x.job || {}).fingerabdruck_art]);
  for (const ergebnis of ['fehlgeschlagen', 'abgebrochen', 'unbekannt', 'fertig']) {
    for (const [status, prozent] of [['druckt', 0], ['druckt', 1], ['pause', 1]]) {
      assert.deepStrictEqual(neu(erkennen(null, A1, z(status, prozent), null, k({ ergebnis }))), [['oeffnen', 'schwach']], `${ergebnis} ${status} ${prozent} %`);
    }
  }
  // ab 2 % (z. B. ein stehender alter Lauf bei 96 %), in PREPARE und solange der Job läuft, bleibt die Startzeit – bekannt, nichts
  assert.deepStrictEqual(erkennen(null, A1, z('druckt', 2), null, k()), [], '2 %');
  assert.deepStrictEqual(erkennen(null, A1, z('druckt', 96), null, k({ ergebnis: 'fertig', prozent_max: 100 })), [], '96 %');
  assert.deepStrictEqual(erkennen(null, A1, z('vorbereiten', 0), null, k()), [], 'PREPARE wartet auf RUNNING');
  assert.deepStrictEqual(erkennen(null, A1, z('druckt', 0), null, k({ ergebnis: 'laeuft', ende: null })), [], 'noch nicht abgeschlossen');
  // ein Nachtrag (Ende nicht beobachtet) läuft an → derselbe Job wieder offen; Startzeit eines anderen Jobs → bekannt
  const nachtrag = k({ ergebnis: 'fertig', ende_quelle: 'nachgetragen' }, { nachgetragenerJob: (x) => (x === fp ? { id: 8, ende: T0 } : null) });
  assert.deepStrictEqual(arten(erkennen(null, A1, z('druckt', 1), null, nachtrag)), ['wiederoeffnen'], 'Nachtrag läuft an');
  assert.deepStrictEqual(erkennen(null, A1, z('druckt', 0), null, k({ id: 9, fingerabdruck: 'anders' })), [], 'anderer jüngster Job');
});

test('„unbekannt" mit neuer Kennung: nur mit Stromausfall-Code UND gleichem Stand, Kennung wird übernommen', () => {
  const j = { id: 8, fingerabdruck: 'SN-A1-1|task:A', fingerabdruck_art: 'stark', datei: DATEI, ergebnis: 'unbekannt', ende: T0, prozent_max: 7 };
  const k = kontext({ jetzt: T0 + 60 * MINUTE, letzterJob: () => j });
  const a = erkennen(null, A1, Z('druckt', { fehler: [STROM_FEHLER] }), null, k);
  assert.deepStrictEqual([a[0].art, a[0].jobId, a[0].fingerabdruck, a[0].fingerabdruck_art], ['wiederoeffnen', 8, 'SN-A1-1|task:B', 'stark']);
  assert.strictEqual(erkennen(null, A1, Z('druckt'), null, k)[0].art, 'oeffnen', 'ohne Code → neuer Job');
  assert.strictEqual(erkennen(null, A1, Z('druckt', { prozent: 40, fehler: [STROM_FEHLER] }), null, k)[0].art, 'oeffnen', 'anderer Stand');
  assert.strictEqual(erkennen(null, A1, Z('druckt', { datei: 'Andere', fehler: [STROM_FEHLER] }), null, k)[0].art, 'oeffnen');
});

// ohne Kennung (kein Fingerabdruck), Name aus gcode_file
const OHNE_KENNUNG = { startZeit: null, taskId: null, moonrakerJobId: null };
const ZO = (status, extra = {}) => Z(status, { jobKennung: OHNE_KENNUNG, datei: `${DATEI}.3mf`, ...extra });

test('Fortsetzung ohne Kennung: Datei gleich ohne Pfad, Endung, Groß/klein (Trenner, Platte zählen), zwei von drei Belegen; Aktion ohne Kennung', () => {
  // ohne neue Kennung gibt es nichts nachzuschlagen – bekannterFingerabdruck zählt nicht
  const a = erkennen(OFFEN, A1, ZO('pause', { fehler: [STROM_FEHLER] }), ALT_OFFLINE, kontext({ bekannterFingerabdruck: () => true }));
  assert.deepStrictEqual(a[0], { art: 'fortsetzen', jobId: 5, grund: 'strom', prozent: 7, geprueft: 1 });
  assert.deepStrictEqual([a[1].art, a[1].aenderungen.datei], ['aktualisieren', `${DATEI}.3mf`]);
  const b = erkennen(OFFEN, A1, ZO('druckt'), ALT_OFFLINE, kontext());
  assert.deepStrictEqual([b[0].art, b[0].grund, b[0].geprueft, 'fingerabdruck' in b[0]], ['fortsetzen', 'fortschritt', 0, false]);
  // Groß/klein, Pfad, Endungen (auch mehrfach wie bei PrintFlow), Leerzeichen außen
  for (const datei of [' /sdcard/TEIL_X_A1.gcode.3mf ', `${DATEI}.gcode.flow.3mf`]) {
    assert.strictEqual(erkennen(OFFEN, A1, ZO('pause', { datei, fehler: [STROM_FEHLER] }), ALT_OFFLINE, kontext())[0].art, 'fortsetzen', datei);
  }
  // Umlaut einmal zusammengesetzt (NFC), einmal zerlegt (NFD, wie oft vom Mac)
  const umlaut = erkennen({ ...OFFEN, datei: 'Gehäuse' }, A1, ZO('pause', { datei: 'Gehäuse.3mf', fehler: [STROM_FEHLER] }),
    ALT_OFFLINE, kontext());
  assert.strictEqual(umlaut[0].art, 'fortsetzen', 'NFC = NFD');
  // nie: andere Datei, andere Trenner, andere Platte ('plate_1' ≠ 'plate_2'), nur ein Beleg, schwacher Job
  const teilen = (offen, z, k = kontext()) => arten(erkennen(offen, A1, z, ALT_OFFLINE, k));
  assert.deepStrictEqual(teilen(OFFEN, ZO('pause', { datei: 'Andere.3mf', fehler: [STROM_FEHLER] })), ['schliessen', 'oeffnen']);
  for (const datei of [' teil x a1.gcode.3mf ', 'Teil-X-A1.3mf', `${DATEI}_plate_2.gcode.3mf`]) {
    assert.deepStrictEqual(teilen(OFFEN, ZO('pause', { datei, fehler: [STROM_FEHLER] })), ['schliessen', 'oeffnen'], datei);
  }
  assert.deepStrictEqual(teilen({ ...OFFEN, datei: 'plate_1.gcode' }, ZO('pause', { datei: 'plate_2.gcode', fehler: [STROM_FEHLER] })),
    ['schliessen', 'oeffnen']);
  assert.deepStrictEqual(teilen(OFFEN, ZO('druckt'), kontext({ jetzt: T0 + 130 * MINUTE })), ['schliessen', 'oeffnen'], 'nur Stand');
  assert.deepStrictEqual(teilen(OFFEN, ZO('druckt', { prozent: 12, fehler: [STROM_FEHLER] }), kontext({ jetzt: T0 + 130 * MINUTE })),
    ['schliessen', 'oeffnen'], 'nur Code');
  const schwach = { ...OFFEN, fingerabdruck: `SN-A1-1|${DATEI}|m1`, fingerabdruck_art: 'schwach' };
  assert.deepStrictEqual(teilen(schwach, ZO('pause', { fehler: [STROM_FEHLER] })), ['schliessen', 'oeffnen'], 'schwach');
  // lückenlos weiter: wie bisher derselbe Job (ein neuer Dateiname allein teilt nicht)
  assert.deepStrictEqual(arten(erkennen(OFFEN, A1, ZO('druckt'), ALT_LAEUFT, kontext())), ['aktualisieren']);
});

test('„unbekannt" ohne Kennung: Datei gleich ohne Pfad und Endung, nur mit Stromausfall-Code UND gleichem Stand, Kennung bleibt', () => {
  const j = { id: 8, fingerabdruck: 'SN-A1-1|task:A', fingerabdruck_art: 'stark', datei: DATEI, ergebnis: 'unbekannt', ende: T0, prozent_max: 7 };
  const k = kontext({ jetzt: T0 + 60 * MINUTE, letzterJob: () => j });
  const a = erkennen(null, A1, ZO('druckt', { fehler: [STROM_FEHLER] }), null, k);
  assert.deepStrictEqual([a.length, a[0].art, a[0].jobId, a[0].grund, 'fingerabdruck' in a[0]], [1, 'wiederoeffnen', 8, 'unbekannt', false]);
  assert.strictEqual(erkennen(null, A1, ZO('druckt'), null, k)[0].art, 'oeffnen', 'ohne Code');
  assert.strictEqual(erkennen(null, A1, ZO('druckt', { prozent: 40, fehler: [STROM_FEHLER] }), null, k)[0].art, 'oeffnen', 'anderer Stand');
  assert.strictEqual(erkennen(null, A1, ZO('druckt', { datei: 'Andere.3mf', fehler: [STROM_FEHLER] }), null, k)[0].art, 'oeffnen', 'andere Datei');
  for (const datei of ['Teil X A1.3mf', `${DATEI}_plate_2.3mf`]) {
    assert.strictEqual(erkennen(null, A1, ZO('druckt', { datei, fehler: [STROM_FEHLER] }), null, k)[0].art, 'oeffnen', `Trenner/Platte: ${datei}`);
  }
  // früh geschlossen (2 %): Code und Stand ab 1 % genügen weiter; 0 % ist der Anfang eines Neustarts
  const frueh = kontext({ jetzt: T0 + 60 * MINUTE, letzterJob: () => ({ ...j, prozent_max: 2 }) });
  assert.strictEqual(erkennen(null, A1, ZO('druckt', { prozent: 1, fehler: [STROM_FEHLER] }), null, frueh)[0].art, 'wiederoeffnen', '1 %');
  assert.strictEqual(erkennen(null, A1, ZO('druckt', { prozent: 0, fehler: [STROM_FEHLER] }), null, frueh)[0].art, 'oeffnen', '0 %');
});

// ---- Spur ----

test('Spur: Nachtrag (ungesehen/gesehen), Rücknahme und Nachtrag läuft an – je eine Zeile mit job_id, nur mit Wirkung', () => {
  const P = 'p2s-1';
  const basis = { datei: 'Tasse_1x.gcode.3mf', jobKennung: { startZeit: T0 / 1000 + 60, taskId: null, moonrakerJobId: null } };
  // App war während des ganzen Drucks aus
  let u = umgebung();
  u.warte(700); u.senden(P, zustand(P, 'fertig', { ...basis, prozent: 100 }));
  u.warte(1); u.senden(P, zustand(P, 'fertig', { ...basis, prozent: 100 }));
  assert.deepStrictEqual(u.spur(P), [{ art: 'nachtrag', code: 'ungesehen', job_id: u.jobs(P)[0].id }]);
  // von Hand (Druck nachtragen, Korrigieren, Zuordnen, Bestätigen) → keine Spur
  const hand = u.dienst.nachtragen({ druckerId: P, datei: 'Teil_Y', start: u.uhr - 60 * MINUTE, ende: u.uhr - 30 * MINUTE, ergebnis: 'fertig' });
  u.dienst.korrigieren(hand.id, { notiz: 'von Hand' });
  u.dienst.zuordnen(hand.id, u.katalog.dateien.neu, { lernen: false });
  u.dienst.bestaetigen(u.jobs(P)[0].id);
  assert.strictEqual(u.spur(P).length, 1);
  u.stop();
  // Rücknahme: gleicher Job läuft binnen 60 s wieder
  u = umgebung();
  u.senden(P, zustand(P, 'druckt', { ...basis, prozent: 95, restMin: 5 })); u.warte(5);
  u.senden(P, zustand(P, 'fertig', { ...basis, prozent: 100 })); u.warte(0.5);
  u.senden(P, zustand(P, 'druckt', { ...basis, prozent: 96, restMin: 4 }));
  u.senden(P, zustand(P, 'druckt', { ...basis, prozent: 96, restMin: 4 }));
  assert.deepStrictEqual(u.spur(P), [{ art: 'wiedergeoeffnet', code: 'ruecknahme', job_id: u.jobs(P)[0].id }]);
  assert.strictEqual(u.db.prepare("SELECT zeit FROM ereignis WHERE art = 'wiedergeoeffnet'").get().zeit, u.uhr, 'Zeit der Erkennung');
  // ohne Wirkung (Job läuft schon) keine Zeile
  const drucker = u.manager.drucker.get(P);
  u.dienst.protokoll.ausfuehren(drucker, null, [{ art: 'wiederoeffnen', jobId: u.jobs(P)[0].id, start: u.uhr, start_quelle: 'beobachtet' }], u.uhr);
  assert.strictEqual(u.spur(P).length, 1);
  u.stop();
  // vor dem App-Start lief der Druck (nie synchron gesehen) → Ende geschätzt
  u = umgebung();
  u.senden(P, zustand(P, 'druckt', { ...basis, prozent: 50, restMin: 60, sync: false })); u.warte(1);
  u.neustart(); u.warte(200);
  u.senden(P, zustand(P, 'fertig', { ...basis, prozent: 100 }));
  assert.deepStrictEqual(u.spur(P).map((x) => `${x.art}/${x.code}`), ['nachtrag/gesehen']);
  u.stop();
  // Startfehler während einer Lücke: Nachtrag, dann läuft er an
  u = umgebung();
  const t = (task) => ({ datei: 'Teil_Y', jobKennung: { startZeit: null, taskId: task, moonrakerJobId: null } });
  u.senden(P, zustand(P, 'druckt', { ...t('A'), prozent: 50, restMin: 60 })); u.warte(60);
  u.senden(P, zustand(P, 'fertig', { ...t('A'), prozent: 100 })); u.warte(30);
  u.senden(P, { ...zustand(P, 'offline', t('A')), online: false, sync: false }); u.warte(1);
  u.senden(P, zustand(P, 'fertig', { ...t('B'), prozent: 100 })); u.warte(1);
  u.senden(P, zustand(P, 'vorbereiten', t('B'))); u.warte(5);
  u.senden(P, zustand(P, 'druckt', { ...t('B'), prozent: 1, restMin: 100 }));
  const b = u.jobs(P)[1];
  assert.deepStrictEqual(u.spur(P), [{ art: 'nachtrag', code: 'ungesehen', job_id: b.id }, { art: 'wiedergeoeffnet', code: 'nachtrag', job_id: b.id }]);
  u.stop();
});

// läuft als letzter Test der Datei: Spur aller Umgebungen oben (Schreiber und tools/pruefung.js nutzen SPUREN)
test('Spur: jede Zeile dieser Tests mit Art und Grund aus SPUREN, job_id und „Job #<id> …" ohne Kennung; jeder Grund kommt vor', () => {
  assert.ok(Object.isFrozen(SPUREN) && Object.values(SPUREN).every((gruende) => Object.isFrozen(gruende)), 'unveränderlich');
  const spurArten = Object.keys(SPUREN);
  const zeilen = umgebungen.flatMap((u) => u.db.prepare(`SELECT e.art, e.code, e.text, e.zeit, e.job_id, j.id AS job, d.seriennummer
    FROM ereignis e LEFT JOIN job j ON j.id = e.job_id LEFT JOIN drucker d ON d.id = e.drucker_id
    WHERE e.job_id IS NOT NULL OR e.art IN (${spurArten.map(() => '?').join(', ')})`).all(...spurArten));
  for (const z of zeilen) {
    const name = `${z.art}/${z.code}`;
    assert.ok(Object.hasOwn(SPUREN, z.art) && SPUREN[z.art].includes(z.code), `${name} steht nicht in SPUREN`);
    assert.ok(z.job != null, `${name}: Job #${z.job_id} fehlt`);
    assert.ok(Number.isFinite(z.zeit), `${name}: Zeit fehlt`);
    assert.ok(z.text.startsWith(`Job #${z.job_id} `), z.text);
    assert.ok(!(z.seriennummer && z.text.includes(z.seriennummer)) && !z.text.includes('|'), `Kennung im Text: ${z.text}`);
  }
  const alle = Object.entries(SPUREN).flatMap(([art, gruende]) => gruende.map((g) => `${art}/${g}`)).sort();
  assert.deepStrictEqual([...new Set(zeilen.map((z) => `${z.art}/${z.code}`))].sort(), alle, 'jeder Grund aus SPUREN kommt vor');
});
