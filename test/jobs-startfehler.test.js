// Startfehler P2S (Lager, 10/2026): Beim Start eines neuen Drucks meldet der P2S FINISH bzw. FAILED
// schon mit der Kennung des NEUEN Jobs (Delta mit task_id/subtask_name, ohne gcode_state).
// Früher wurde daraus ein „verpasster" Druck nachgetragen (Start = Ende − Katalogzeit, Lager +1):
// Dosen mit 12 h 52 statt 5 h 52, Überlappungen, und ohne Rücknahme gar kein Job für den echten Druck.
// Hier die ganze Kette mit dem echten Code: Rohmeldungen → tiefMerge → fuerGesamtstand →
// normalisieren (wie BambuAdapter) → Manager → JobsDienst → Erkennung → Protokoll.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { umgebung, MINUTE } = require('./helfer/jobsHelfer');
const { tiefMerge } = require('../src/drucker/tiefMerge');
const { normalisieren } = require('../src/drucker/normalisieren');
const { fuerGesamtstand } = require('../src/drucker/adapter/bambu');

const FIXTURE = path.join(__dirname, 'fixtures', 'bambu', 'synthetisch', 'p2s-vir-slot.jsonl');
const ID = 'p2s-1';
const berlin = (tag, std, min) => Date.UTC(2026, 9, tag, std - 2, min); // MESZ
const minuten = (a, b) => Math.round((b - a) / MINUTE);

// Katalog (Minuten je Platte); „Schiene 1x PETG" kommt aus dem Helfer
function katalogPi(u) {
  const teil = u.db.prepare('INSERT INTO teil (name, material) VALUES (?, ?)');
  const datei = u.db.prepare(`INSERT INTO druckdatei (name, muster, platten, minuten_platte, gramm_platte, material, modelle)
    VALUES (?, ?, 1, ?, ?, 'PETG', NULL)`);
  const dt = u.db.prepare('INSERT INTO druckdatei_teil (druckdatei_id, teil_id, stueck_platte) VALUES (?, ?, 1)');
  const dose = Number(datei.run('Dose 30x20', 'dose 30x20', 360, 250).lastInsertRowid);
  dt.run(dose, Number(teil.run('Dose 30x20', 'PETG').lastInsertRowid));
  const nieten = Number(datei.run('Nieten 12er-Satz', 'nieten', 270, 100).lastInsertRowid);
  dt.run(nieten, Number(teil.run('Nieten 12er-Satz', 'PETG').lastInsertRowid));
  return { dose, nieten };
}

// der P2S hängt an subtask_name ein Leerzeichen an
const DATEI = { schiene: 'Schiene_1x_PETG ', dose: 'Dose_30x20 ', nieten: 'Nieten_12er ', base: 'base.stl ', project: 'project_file ' };

// P2S aus Rohmeldungen, genau wie BambuAdapter.nachrichtVerarbeiten/zustandSenden
function p2s(u) {
  const vollstand = JSON.parse(fs.readFileSync(FIXTURE, 'utf8').split('\n')[0]).msg; // IDLE-Vollstand
  let roh = {};
  const senden = (nachricht, { online = true, sync = true } = {}) => {
    roh = tiefMerge(roh, fuerGesamtstand(nachricht));
    const z = normalisieren(roh, { id: ID, online, sync, zeit: u.uhr, modell: 'P2S' });
    u.senden(ID, z);
    return z;
  };
  const d = (felder, opt) => senden({ print: { command: 'push_status', msg: 1, ...felder } }, opt);
  return {
    voll: () => senden(vollstand),
    delta: d,
    prepare: (job) => d({
      gcode_state: 'PREPARE', task_id: job.task, subtask_id: job.task, subtask_name: job.datei,
      gcode_file: '/data/Metadata/plate_1.gcode', print_type: 'cloud', mc_percent: 0, mc_remaining_time: job.min, layer_num: 0,
    }),
    // der Startfehler: neue Kennung, aber KEIN gcode_state → Gesamtstand bleibt FINISH/FAILED
    kennungOhneStatus: (job, opt) => d({
      task_id: job.task, subtask_id: job.task, subtask_name: job.datei, gcode_file: '/data/Metadata/plate_1.gcode', print_type: 'cloud',
    }, opt),
    nurStatus: (gcodeState, extra = {}) => d({ gcode_state: gcodeState, ...extra }),
    laeuft: (prozent, rest) => d({ gcode_state: 'RUNNING', mc_percent: prozent, mc_remaining_time: rest, layer_num: prozent * 2 }),
    fertig: () => d({ gcode_state: 'FINISH', mc_percent: 100, mc_remaining_time: 0 }),
    lebenszeichen: () => d({ nozzle_temper: 40 }),
    // Verbindung weg und wieder da (wie BambuAdapter: offline, dann sync=false bis zum pushall)
    trennen: () => u.senden(ID, normalisieren(roh, { id: ID, online: false, sync: false, zeit: u.uhr, modell: 'P2S' })),
  };
}

function drucken(u, p, dauerMin) {
  let vergangen = 0;
  p.laeuft(0, dauerMin);
  while (vergangen + 60 < dauerMin) {
    u.warte(60);
    vergangen += 60;
    p.laeuft(Math.min(99, Math.floor((vergangen / dauerMin) * 100)), dauerMin - vergangen);
    u.takt();
  }
  u.warte(dauerMin - vergangen);
  return p.fertig();
}

function neueUmgebung(beginn) {
  const u = umgebung();
  const k = katalogPi(u);
  u.uhr = beginn;
  const p = p2s(u);
  p.voll();
  return { u, k, p };
}

const ueberlappungen = (u) => {
  const liste = u.jobs(ID).filter((j) => j.start && j.ende).sort((a, b) => a.start - b.start);
  const erg = [];
  for (let i = 1; i < liste.length; i += 1) if (liste[i].start < liste[i - 1].ende - 60000) erg.push([liste[i - 1].id, liste[i].id]);
  return erg;
};

test('Rohdaten: Delta mit neuer task_id ohne gcode_state ergibt „fertig" mit der neuen Kennung (Auslöser)', () => {
  const { u, p } = neueUmgebung(berlin(20, 8, 0));
  p.prepare({ task: 'A-100', datei: DATEI.schiene, min: 714 });
  p.fertig();
  const z = p.kennungOhneStatus({ task: 'B-200', datei: DATEI.dose });
  assert.strictEqual(z.status, 'fertig');
  assert.strictEqual(z.jobKennung.taskId, 'B-200');
  assert.strictEqual(z.datei, 'Dose_30x20');
  u.stop();
});

test('Startfehler, RUNNING nach 30 s (früher 12 h 52 statt 5 h 52): kein Nachtrag, B mit beobachtetem Start', () => {
  const { u, k, p } = neueUmgebung(berlin(19, 19, 37));
  p.prepare({ task: 'A-100', datei: DATEI.schiene, min: 714 });
  u.warte(8);
  drucken(u, p, 781);
  u.warte(9); p.lebenszeichen();
  p.kennungOhneStatus({ task: 'B-200', datei: DATEI.dose });
  assert.strictEqual(u.jobs(ID).length, 1, 'kein Nachtrag');
  u.warte(0.5);
  const tLauf = u.uhr;
  drucken(u, p, 352);
  const [a, b] = u.jobs(ID);
  assert.strictEqual(u.jobs(ID).length, 2);
  assert.strictEqual(a.ergebnis, 'fertig');
  assert.strictEqual(b.ergebnis, 'fertig');
  assert.strictEqual(`${b.start_quelle}/${b.ende_quelle}`, 'beobachtet/beobachtet');
  assert.strictEqual(b.start, tLauf);
  assert.strictEqual(minuten(b.start, b.ende), 352, '5 h 52 wie gedruckt');
  assert.strictEqual(b.druckdatei_id, k.dose);
  assert.strictEqual(b.geprueft, 1);
  assert.strictEqual(u.anzahl('wiedergeoeffnet'), 0);
  assert.deepStrictEqual(ueberlappungen(u), []);
  assert.deepStrictEqual(u.lager(b.id).map((x) => [x.menge, x.zeit]), [[1, b.ende]], 'Lager +1 erst zum echten Ende');
  u.stop();
});

test('Startfehler bei Nieten und Schiene: Dauer ohne Katalog-Aufschlag', () => {
  for (const [datei, echt] of [[DATEI.nieten, 133], [DATEI.schiene, 714]]) {
    const { u, p } = neueUmgebung(berlin(22, 1, 0));
    p.prepare({ task: 'A-1', datei: DATEI.dose, min: 352 });
    u.warte(1);
    drucken(u, p, 352);
    u.warte(25); p.lebenszeichen();
    p.kennungOhneStatus({ task: 'B-2', datei });
    u.warte(0.5);
    drucken(u, p, echt);
    const b = u.jobs(ID)[1];
    assert.strictEqual(minuten(b.start, b.ende), echt, datei);
    assert.strictEqual(`${b.start_quelle}/${b.ende_quelle}`, 'beobachtet/beobachtet');
    u.stop();
  }
});

test('Startfehler mit 10 min PREPARE (früher #98: kein Job für den echten Druck, Ende nie erfasst)', () => {
  const { u, p } = neueUmgebung(berlin(22, 16, 0));
  p.prepare({ task: 'A-100', datei: DATEI.nieten, min: 133 });
  u.warte(1);
  drucken(u, p, 133);
  u.warte(60); p.lebenszeichen(); u.warte(41);
  p.kennungOhneStatus({ task: 'B-200', datei: DATEI.schiene });
  u.warte(0.5);
  const tPrepare = u.uhr;
  p.nurStatus('PREPARE', { mc_percent: 0, mc_remaining_time: 714 });
  assert.strictEqual(u.dienst.offeneJobs().length, 1, 'B ist ab PREPARE offen');
  u.warte(9.5);
  drucken(u, p, 714);
  const [, b] = u.jobs(ID);
  assert.strictEqual(u.jobs(ID).length, 2);
  assert.strictEqual(b.ergebnis, 'fertig');
  assert.strictEqual(`${b.start_quelle}/${b.ende_quelle}`, 'beobachtet/beobachtet');
  assert.strictEqual(b.start, tPrepare);
  assert.strictEqual(minuten(b.start, b.ende), 724, 'PREPARE 9,5 min + 714 min Druck');
  assert.strictEqual(b.geprueft, 1, 'nichts zu bestätigen');
  assert.strictEqual(b.druckdatei_id, u.katalog.dateien.schiene);
  assert.deepStrictEqual(ueberlappungen(u), []);
  assert.deepStrictEqual(u.lager(b.id).map((x) => [x.menge, x.zeit]), [[1, b.ende]]);
  u.stop();
});

test('Startfehler, B wird nach 2 h abgebrochen → „abgebrochen", nichts im Lager (früher: „fertig", Lager +1)', () => {
  const { u, p } = neueUmgebung(berlin(22, 16, 0));
  p.prepare({ task: 'A-100', datei: DATEI.nieten, min: 133 });
  u.warte(1);
  drucken(u, p, 133);
  u.warte(101);
  p.kennungOhneStatus({ task: 'B-200', datei: DATEI.schiene });
  u.warte(0.5); p.nurStatus('PREPARE', { mc_percent: 0 });
  u.warte(9.5); p.laeuft(0, 714);
  u.warte(120); p.laeuft(17, 594);
  p.delta({ print_error: 50348044 }); // 0x0300400C Abbruch, ~2 s sichtbar
  p.delta({ print_error: 0, gcode_state: 'FAILED' });
  u.warte(5); p.lebenszeichen();
  const b = u.jobs(ID)[1];
  assert.strictEqual(u.jobs(ID).length, 2);
  assert.strictEqual(b.ergebnis, 'abgebrochen');
  assert.strictEqual(u.lager(b.id).length, 0);
  u.stop();
});

test('Abstand Startfehler → RUNNING spielt keine Rolle mehr (früher: über 60 s kein Job)', () => {
  for (const abstand of [0.5, 1.02, 9]) {
    const { u, p } = neueUmgebung(berlin(22, 16, 0));
    p.prepare({ task: 'A-100', datei: DATEI.nieten, min: 133 });
    u.warte(1);
    drucken(u, p, 133);
    u.warte(30);
    p.kennungOhneStatus({ task: 'B-200', datei: DATEI.dose });
    for (let i = 0; i < Math.floor(abstand); i += 1) { u.warte(1); p.lebenszeichen(); }
    u.warte(abstand - Math.floor(abstand));
    p.laeuft(0, 352);
    assert.strictEqual(u.dienst.offeneJobs().length, 1, `${abstand} min: B ist offen`);
    u.warte(352); p.fertig();
    const b = u.jobs(ID)[1];
    assert.strictEqual(`${b.start_quelle}/${b.ende_quelle}`, 'beobachtet/beobachtet', `${abstand} min`);
    assert.strictEqual(minuten(b.start, b.ende), 352);
    u.stop();
  }
});

test('Startfehler mit Datei außerhalb des Katalogs: B hat einen Start (früher: Start leer, ganz unten in der Liste)', () => {
  const { u, p } = neueUmgebung(berlin(21, 8, 10));
  p.prepare({ task: 'A-100', datei: DATEI.schiene, min: 714 });
  u.warte(1);
  drucken(u, p, 724);
  u.warte(9);
  p.kennungOhneStatus({ task: 'B-200', datei: DATEI.base });
  u.warte(0.5);
  drucken(u, p, 1200);
  const b = u.jobs(ID)[1];
  assert.ok(b.start != null);
  assert.strictEqual(`${b.start_quelle}/${b.ende_quelle}`, 'beobachtet/beobachtet');
  assert.strictEqual(minuten(b.start, b.ende), 1200);
  u.stop();
});

test('Startfehler nach einem Abbruch (FAILED steht, dann neue Kennung): kein „fehlgeschlagen"-Nachtrag', () => {
  const { u, p } = neueUmgebung(berlin(20, 8, 33));
  p.prepare({ task: 'A-100', datei: DATEI.project, min: 0 });
  u.warte(2);
  p.delta({ print_error: 50348044 });
  p.delta({ print_error: 0, gcode_state: 'FAILED' });
  u.warte(7);
  p.kennungOhneStatus({ task: 'B-200', datei: DATEI.dose });
  assert.strictEqual(u.jobs(ID).length, 1, 'kein Nachtrag „fehlgeschlagen" für B');
  u.warte(0.5);
  drucken(u, p, 392.5);
  const [a, b] = u.jobs(ID);
  assert.strictEqual(a.ergebnis, 'abgebrochen');
  assert.strictEqual(b.ergebnis, 'fertig');
  assert.strictEqual(minuten(b.start, b.ende), 393);
  assert.deepStrictEqual(ueberlappungen(u), []);
  u.stop();
});

test('Startfehler während einer Verbindungslücke: Nachtrag, PREPARE, RUNNING → wieder geöffnet mit neuem Start', () => {
  const { u, p } = neueUmgebung(berlin(22, 16, 0));
  p.prepare({ task: 'A-100', datei: DATEI.nieten, min: 133 });
  u.warte(1);
  drucken(u, p, 133);
  u.warte(90);
  p.trennen(); // WLAN weg (Verbindung bricht immer wieder ab)
  u.warte(0.2);
  p.kennungOhneStatus({ task: 'B-200', datei: DATEI.schiene }, { sync: false }); // nach dem Verbinden, vor dem pushall
  p.lebenszeichen(); // pushall: erster vollständiger Stand nach der Lücke → FINISH mit Kennung B
  const n = u.jobs(ID)[1];
  assert.strictEqual(`${n.start_quelle}/${n.ende_quelle}`, 'geschaetzt/nachgetragen', 'nach einer Lücke wird nachgetragen');
  assert.strictEqual(u.lager(n.id).length, 1);
  u.warte(0.5); p.nurStatus('PREPARE', { mc_percent: 0 });
  assert.strictEqual(u.dienst.offeneJobs().length, 0, 'in PREPARE noch nicht');
  u.warte(9.5);
  const tLauf = u.uhr;
  p.laeuft(0, 714);
  assert.strictEqual(u.anzahl('wiedergeoeffnet'), 1);
  const offen = u.jobs(ID)[1];
  assert.strictEqual(offen.ergebnis, 'laeuft');
  assert.strictEqual(offen.start, tLauf, 'Start neu');
  assert.strictEqual(offen.start_quelle, 'beobachtet');
  assert.strictEqual(offen.prozent_max, null, 'nicht mehr „laeuft 100 %"');
  assert.strictEqual(u.lager(offen.id).length, 0, 'Lagerbuchung des Nachtrags gelöscht');
  u.warte(300); p.laeuft(42, 414); u.takt();
  u.warte(414); p.fertig();
  const b = u.jobs(ID)[1];
  assert.strictEqual(u.jobs(ID).length, 2);
  assert.strictEqual(b.ergebnis, 'fertig');
  assert.strictEqual(`${b.start_quelle}/${b.ende_quelle}`, 'beobachtet/beobachtet');
  assert.strictEqual(minuten(b.start, b.ende), 714);
  assert.strictEqual(b.geprueft, 1);
  assert.strictEqual(b.druckdatei_id, u.katalog.dateien.schiene);
  assert.deepStrictEqual(u.lager(b.id).map((x) => [x.menge, x.zeit]), [[1, b.ende]]);
  u.stop();
});

test('Nachtrag während einer Lücke, Start von Hand korrigiert, Ende gesperrt → läuft doch an: wieder geöffnet', () => {
  const { u, p } = neueUmgebung(berlin(12, 9, 0));
  p.prepare({ task: 'A-100', datei: DATEI.nieten, min: 120 });
  u.warte(1);
  drucken(u, p, 120);
  u.warte(90);
  p.trennen();
  u.warte(0.2);
  p.kennungOhneStatus({ task: 'B-200', datei: DATEI.schiene }, { sync: false });
  p.lebenszeichen();
  const n = u.jobs(ID)[1];
  assert.strictEqual(`${n.start_quelle}/${n.ende_quelle}`, 'geschaetzt/nachgetragen');
  // sofort korrigiert: das Ende ist in der ersten Stunde gesperrt, der Start nicht
  assert.throws(() => u.dienst.korrigieren(n.id, { ende: n.ende - 5 * MINUTE }), /noch keine Stunde alt/);
  const k = u.dienst.korrigieren(n.id, { start: n.start + 5 * MINUTE });
  assert.strictEqual(`${k.start_quelle}/${k.ende_quelle}`, 'manuell/nachgetragen');
  u.warte(0.5); p.nurStatus('PREPARE', { mc_percent: 0 });
  u.warte(9.5);
  const tLauf = u.uhr;
  p.laeuft(0, 300);
  assert.strictEqual(u.anzahl('wiedergeoeffnet'), 1, 'Wiederöffnen weiter möglich');
  const offen = u.jobs(ID)[1];
  assert.deepStrictEqual([offen.ergebnis, offen.start, offen.start_quelle], ['laeuft', tLauf, 'beobachtet'], 'beobachteter Start ersetzt den von Hand');
  u.warte(300); p.fertig();
  assert.strictEqual(u.jobs(ID).length, 2);
  assert.strictEqual(u.jobs(ID)[1].ergebnis, 'fertig');
  u.stop();
});

test('Startfehler während einer Lücke, RUNNING binnen 60 s (Rücknahme): Start ebenfalls neu', () => {
  const { u, p } = neueUmgebung(berlin(20, 8, 0));
  p.prepare({ task: 'A-100', datei: DATEI.schiene, min: 714 });
  u.warte(1);
  drucken(u, p, 714);
  u.warte(20);
  p.trennen();
  u.warte(0.2);
  p.kennungOhneStatus({ task: 'B-200', datei: DATEI.dose }, { sync: false });
  p.lebenszeichen();
  assert.strictEqual(u.jobs(ID)[1].start_quelle, 'geschaetzt');
  u.warte(0.5);
  const tLauf = u.uhr;
  drucken(u, p, 352);
  const b = u.jobs(ID)[1];
  assert.strictEqual(u.anzahl('wiedergeoeffnet'), 1);
  assert.strictEqual(b.start, tLauf);
  assert.strictEqual(minuten(b.start, b.ende), 352, '6 h 34 statt 13 h 34');
  assert.deepStrictEqual(ueberlappungen(u), []);
  u.stop();
});

// Schmier-Erinnerung, die ein P2S tagelang zeigt (stand früher als „Grund" im Protokoll und im Push)
const SCHMIEREN = { attr: 0x05010400, code: 0x00030002 };

test('P2S-1, Fall A: Abbruch-Code 21 s nach FAILED → „abgebrochen" statt „fehlgeschlagen" mit Wartungscode', () => {
  const { u, p } = neueUmgebung(berlin(23, 7, 24));
  p.delta({ hms: [SCHMIEREN] });
  p.prepare({ task: 'W-1', datei: DATEI.dose, min: 352 });
  u.warte(0.15); p.laeuft(0, 352);
  u.warte(0.12); p.nurStatus('FAILED');
  const j = u.jobs(ID)[0];
  assert.strictEqual(j.ergebnis, 'fehlgeschlagen');
  assert.strictEqual(j.fehlercode, null, 'die Schmier-Erinnerung ist kein Grund');
  u.warte(0.35); p.delta({ print_error: 0x0300400c });
  const b = u.jobs(ID)[0];
  assert.strictEqual(b.ergebnis, 'abgebrochen');
  assert.strictEqual(b.fehlercode, '0300_400C');
  assert.strictEqual(u.anzahl('abgeschlossen'), 1, 'kein zweites „abgeschlossen"');
  u.warte(0.5); p.delta({ print_error: 0x0300400c }); // steht weiter an: keine weitere Wirkung
  assert.strictEqual(u.jobs(ID)[0].ergebnis, 'abgebrochen');
  u.stop();
});

test('P2S-1, Fall B: Fremdkörper in der Pause, FAILED ohne Code, Abbruch 3 s später → abgebrochen, Grund Fremdkörper', () => {
  const { u, p } = neueUmgebung(berlin(22, 15, 55));
  p.delta({ hms: [SCHMIEREN] });
  p.prepare({ task: 'L-1', datei: DATEI.nieten, min: 133 });
  u.warte(0.12); p.laeuft(0, 133);
  u.warte(0.63); p.delta({ gcode_state: 'PAUSE', print_error: 0x0500806e });
  u.warte(0.97); p.delta({ gcode_state: 'FAILED', print_error: 0 });
  assert.strictEqual(u.jobs(ID)[0].fehlercode, '0500_806E', 'Grund aus der Pause gemerkt');
  u.warte(0.05); p.delta({ print_error: 0x0300400c });
  const j = u.jobs(ID)[0];
  assert.strictEqual(j.ergebnis, 'abgebrochen');
  assert.strictEqual(j.fehlercode, '0500_806E', 'der echte Grund bleibt');
  u.stop();
});

test('Später Abbruch-Code bei stehender gelber Meldung: der Abbruch-Code ersetzt den gelben Grund', () => {
  const { u, p } = neueUmgebung(berlin(23, 7, 24));
  p.delta({ hms: [SCHMIEREN, { attr: 0x03009600, code: 0x00030001 }] }); // „Vordertür offen" (normal = gelb)
  p.prepare({ task: 'W-1', datei: DATEI.dose, min: 352 });
  u.warte(0.15); p.laeuft(0, 352);
  u.warte(0.12); p.nurStatus('FAILED');
  assert.strictEqual(u.jobs(ID)[0].fehlercode, '0300_9600_0003_0001', 'beim Schließen nur der gelbe Ersatz-Grund');
  u.warte(0.35); p.delta({ print_error: 0x0300400c });
  const j = u.jobs(ID)[0];
  assert.strictEqual(j.ergebnis, 'abgebrochen');
  assert.strictEqual(j.fehlercode, '0300_400C', 'wie wenn der Abbruch-Code mit FAILED gekommen wäre');
  u.stop();
});

test('Alter Abbruch-Code steht weiter an: Nachtrag nach Lücke, wieder geöffnet, echter Fehlschlag → „fehlgeschlagen" (auch nach weiteren FAILED-Meldungen)', () => {
  const { u, p } = neueUmgebung(berlin(23, 6, 0));
  p.prepare({ task: 'A-1', datei: DATEI.nieten, min: 133 });
  u.warte(1); p.laeuft(10, 120);
  p.delta({ print_error: 0x0500400e }); // Abbruch A; der Code bleibt stehen (Rücksetz-Delta verloren)
  p.nurStatus('FAILED');
  assert.strictEqual(u.jobs(ID)[0].ergebnis, 'abgebrochen');
  u.warte(30);
  p.trennen(); u.warte(0.2);
  p.kennungOhneStatus({ task: 'B-2', datei: DATEI.dose }, { sync: false });
  p.lebenszeichen(); // erster vollständiger Stand nach der Lücke: FAILED mit Kennung B → Nachtrag
  u.warte(0.5); p.nurStatus('PREPARE', { mc_percent: 0 });
  u.warte(5); p.laeuft(0, 352);
  assert.strictEqual(u.anzahl('wiedergeoeffnet'), 1);
  u.warte(30); p.laeuft(8, 360);
  u.warte(1); p.nurStatus('FAILED'); // echter Fehlschlag, der alte Code steht immer noch
  u.warte(10 / 60); p.lebenszeichen();
  u.warte(20 / 60); p.lebenszeichen();
  const b = u.jobs(ID)[1];
  assert.strictEqual(b.ergebnis, 'fehlgeschlagen', 'der alte Code macht B nicht zum Abbruch');
  u.stop();
});

test('Alter Code stand im Lauf, FAILED setzt ihn zurück, 21 s später echter Abbruch-Code → „abgebrochen"', () => {
  const { u, p } = neueUmgebung(berlin(23, 6, 0));
  p.prepare({ task: 'A-1', datei: DATEI.nieten, min: 133 });
  u.warte(1); p.laeuft(10, 120);
  p.delta({ print_error: 0x0500400e });
  p.nurStatus('FAILED');
  u.warte(5);
  p.prepare({ task: 'B-2', datei: DATEI.dose, min: 352 }); // Code steht noch (vom Abbruch von A)
  u.warte(5); p.laeuft(3, 380);
  u.warte(20); p.delta({ gcode_state: 'FAILED', print_error: 0 });
  assert.strictEqual(u.jobs(ID)[1].ergebnis, 'fehlgeschlagen');
  u.warte(0.35); p.delta({ print_error: 0x0500400e });
  assert.strictEqual(u.jobs(ID)[1].ergebnis, 'abgebrochen');
  u.stop();
});

test('Abbruch-Code mehr als 60 s nach FAILED → bleibt „fehlgeschlagen"', () => {
  const { u, p } = neueUmgebung(berlin(23, 7, 24));
  p.prepare({ task: 'W-1', datei: DATEI.dose, min: 352 });
  u.warte(1); p.laeuft(5, 380);
  u.warte(20); p.nurStatus('FAILED');
  u.warte(1.1); p.delta({ print_error: 0x0300400c });
  assert.strictEqual(u.jobs(ID)[0].ergebnis, 'fehlgeschlagen');
  u.stop();
});

test('Kontrolle ohne Startfehler: PREPARE(B) mit neuer Kennung → ein Job ab PREPARE', () => {
  const { u, p } = neueUmgebung(berlin(22, 15, 57));
  p.prepare({ task: 'A-100', datei: DATEI.nieten, min: 133 });
  u.warte(1);
  drucken(u, p, 134);
  u.warte(60);
  const tStart = u.uhr;
  p.prepare({ task: 'B-200', datei: DATEI.schiene, min: 714 });
  u.warte(12);
  drucken(u, p, 714);
  const b = u.jobs(ID)[1];
  assert.strictEqual(`${b.start_quelle}/${b.ende_quelle}`, 'beobachtet/beobachtet');
  assert.strictEqual(b.start, tStart);
  assert.strictEqual(minuten(b.start, b.ende), 12 + 714);
  u.stop();
});
