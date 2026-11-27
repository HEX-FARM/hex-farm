const test = require('node:test');
const assert = require('node:assert');
const { umgebung, zustand, T0, MINUTE } = require('./helfer/jobsHelfer');
const {
  erkennen, istAbbruch, codeNormal, startBestimmen,
} = require('../src/jobs/erkennung');
const { fingerabdruck, startZeitMs } = require('../src/jobs/fingerabdruck');
const { leererZustand } = require('../src/drucker/normalform');

const START_S = T0 / 1000 + 60; // gcode_start_time: eine Minute nach T0
const P2S = { id: 'p2s-1', seriennummer: 'SN-P2S-1', modell: 'P2S', printflow: 0 };
const A1 = { id: 'a1-1', seriennummer: 'SN-A1-1', modell: 'A1', printflow: 1 };

// ---- kleine Ablauf-Sprache ----
const Z = (status, extra = {}) => ({ typ: 'z', status, extra });
const W = (minuten) => ({ typ: 'warte', minuten });
const NEU = { typ: 'neustart' };
const TAKT = { typ: 'takt' };
const OFF = { typ: 'offline' };
const PRUEF = (fn) => ({ typ: 'pruef', fn });

const KENNUNG = (startZeit = START_S) => ({ startZeit, taskId: null, moonrakerJobId: null });
const OHNE_KENNUNG = { startZeit: null, taskId: null, moonrakerJobId: null };

function ablauf(sz) {
  const u = umgebung();
  const id = sz.drucker || 'p2s-1';
  const basis = { datei: 'Schiene_1x_PETG.gcode.3mf', jobKennung: KENNUNG(), ...(sz.basis || {}) };
  for (const s of sz.schritte) {
    if (s.typ === 'z') u.senden(id, zustand(id, s.status, { ...basis, ...s.extra }));
    else if (s.typ === 'warte') u.warte(s.minuten);
    else if (s.typ === 'neustart') u.neustart();
    else if (s.typ === 'takt') u.takt();
    else if (s.typ === 'offline') u.senden(id, { ...zustand(id, 'offline', basis), online: false, sync: false });
    else if (s.typ === 'pruef') s.fn(u);
  }
  sz.pruefen(u);
  u.stop();
}

const SZENARIEN = [
  {
    name: 'normaler Lauf → genau ein Job „fertig" mit Lagerbuchung',
    schritte: [
      Z('bereit', { datei: null, jobKennung: OHNE_KENNUNG }), W(1),
      Z('vorbereiten', { prozent: 0 }), W(3),
      Z('druckt', { prozent: 5, restMin: 570, schicht: 3 }), W(300),
      Z('druckt', { prozent: 50, restMin: 300, schicht: 100 }), W(297),
      Z('druckt', { prozent: 99, restMin: 3, schicht: 199 }), W(3),
      Z('fertig', { prozent: 100, restMin: 0 }), W(1),
      Z('fertig', { prozent: 100, restMin: 0 }),
    ],
    pruefen(u) {
      const jobs = u.jobs();
      assert.strictEqual(jobs.length, 1);
      const j = jobs[0];
      assert.strictEqual(j.ergebnis, 'fertig');
      assert.strictEqual(j.start, START_S * 1000);
      assert.strictEqual(j.start_quelle, 'drucker');
      assert.strictEqual(j.ende, T0 + 604 * MINUTE);
      assert.strictEqual(j.ende_quelle, 'beobachtet');
      assert.strictEqual(j.fingerabdruck_art, 'stark');
      assert.strictEqual(j.geprueft, 1);
      assert.strictEqual(j.druckdatei_id, u.katalog.dateien.schiene);
      assert.strictEqual(j.platten_ist, 1);
      assert.strictEqual(j.gramm_ist, 150);
      assert.strictEqual(j.gramm_quelle, 'katalog');
      assert.strictEqual(j.prozent_max, 100);
      assert.ok(JSON.parse(j.slots_json).length >= 0);
      const lager = u.lager(j.id);
      assert.deepStrictEqual(lager.map((l) => [l.teil_id, l.menge, l.grund]), [[u.katalog.teile.schiene, 1, 'druck']]);
      assert.strictEqual(u.anzahl('geoeffnet'), 1);
      assert.strictEqual(u.anzahl('abgeschlossen'), 1);
    },
  },
  {
    name: 'Abbruch-Code 0300_400C → abgebrochen, keine Lagerbuchung',
    schritte: [
      Z('vorbereiten'), W(2),
      Z('druckt', { prozent: 30, restMin: 400 }), W(10),
      Z('druckt', { prozent: 31, restMin: 399 }), W(1),
      Z('fehler', { prozent: 31, fehler: [{ code: '0300_400C', text: 'Druck abgebrochen' }] }),
    ],
    pruefen(u) {
      const [j] = u.jobs();
      assert.strictEqual(u.jobs().length, 1);
      assert.strictEqual(j.ergebnis, 'abgebrochen');
      assert.strictEqual(j.fehlercode, '0300_400C');
      assert.strictEqual(j.platten_ist, 0);
      assert.strictEqual(j.gramm_ist, 46.5); // 150 g × 31 %
      assert.strictEqual(u.lager().length, 0);
    },
  },
  {
    name: 'FAILED mit anderem Code → fehlgeschlagen',
    schritte: [
      Z('druckt', { prozent: 60, restMin: 200 }), W(5),
      Z('fehler', { prozent: 61, fehler: [{ code: '0C00_0300_0003_0008', text: 'Spaghetti' }] }),
    ],
    pruefen(u) {
      const [j] = u.jobs();
      assert.strictEqual(j.ergebnis, 'fehlgeschlagen');
      assert.strictEqual(j.fehlercode, '0C00_0300_0003_0008');
      assert.strictEqual(j.prozent_max, 61);
      assert.strictEqual(u.lager().length, 0);
    },
  },
  {
    name: 'bereit ohne FINISH, ≥ 2 min gehalten → unbekannt, bitte prüfen',
    schritte: [
      Z('druckt', { prozent: 40, restMin: 100 }), W(1),
      Z('druckt', { prozent: 41, restMin: 99 }), W(0.5),
      Z('bereit'), W(1), TAKT,
      PRUEF((u) => assert.strictEqual(u.jobs()[0].ergebnis, 'laeuft', 'nach 1 min noch offen')),
      W(1.5), TAKT,
    ],
    pruefen(u) {
      const [j] = u.jobs();
      assert.strictEqual(j.ergebnis, 'unbekannt');
      assert.strictEqual(j.geprueft, 0);
      assert.strictEqual(j.ende, T0 + 1 * MINUTE, 'Ende = zuletzt laufend gesehen');
      assert.strictEqual(j.ende_quelle, 'zuletzt_gesehen');
      assert.strictEqual(j.prozent_max, 41);
      assert.strictEqual(u.lager().length, 0);
    },
  },
  {
    name: 'kurz bereit (< 2 min), dann weiter → kein Abschluss',
    schritte: [
      Z('druckt', { prozent: 40, restMin: 100 }), W(1),
      Z('bereit'), W(1), TAKT,
      Z('druckt', { prozent: 42, restMin: 98 }), W(5), TAKT,
      Z('fertig', { prozent: 100 }),
    ],
    pruefen(u) {
      assert.strictEqual(u.jobs().length, 1);
      assert.strictEqual(u.jobs()[0].ergebnis, 'fertig');
      assert.strictEqual(u.jobs()[0].geprueft, 1);
    },
  },
  {
    name: 'App-Neustart mitten im Druck → keine neue Zeile',
    schritte: [
      Z('vorbereiten'), W(2),
      Z('druckt', { prozent: 20, restMin: 400 }), W(10),
      NEU,
      PRUEF((u) => assert.strictEqual(u.dienst.offeneJobs().length, 1, 'offener Job aus der DB geladen')),
      Z('druckt', { prozent: 30, restMin: 300, sync: false }),
      Z('druckt', { prozent: 30, restMin: 300 }), W(300),
      Z('fertig', { prozent: 100 }),
    ],
    pruefen(u) {
      assert.strictEqual(u.jobs().length, 1);
      assert.strictEqual(u.jobs()[0].ergebnis, 'fertig');
      assert.strictEqual(u.anzahl('geoeffnet'), 1);
      assert.strictEqual(u.anzahl('abgeschlossen'), 1);
      assert.strictEqual(u.lager().length, 1);
    },
  },
  {
    name: 'Neustart nach FINISH → 0 neue Zeilen',
    schritte: [
      Z('druckt', { prozent: 90, restMin: 60 }), W(60),
      Z('fertig', { prozent: 100 }), W(30),
      NEU, OFF, W(1),
      Z('fertig', { prozent: 100, sync: false }),
      Z('fertig', { prozent: 100 }), W(1),
      Z('fertig', { prozent: 100 }),
      NEU,
      Z('fertig', { prozent: 100 }), W(3), TAKT,
      Z('bereit'), W(5), TAKT,
    ],
    pruefen(u) {
      assert.strictEqual(u.jobs().length, 1);
      assert.strictEqual(u.anzahl('abgeschlossen'), 1);
      assert.strictEqual(u.lager().length, 1);
    },
  },
  {
    name: 'FINISH doppelt → ein Abschluss, eine Buchung',
    schritte: [
      Z('druckt', { prozent: 98, restMin: 2 }), W(2),
      Z('fertig', { prozent: 100 }),
      Z('fertig', { prozent: 100 }), W(1),
      Z('fertig', { prozent: 100 }),
    ],
    pruefen(u) {
      assert.strictEqual(u.jobs().length, 1);
      assert.strictEqual(u.anzahl('abgeschlossen'), 1);
      assert.strictEqual(u.lager().length, 1);
    },
  },
  {
    name: 'Wiederverbinden während FINISH (erst sync=false, dann true)',
    schritte: [
      Z('druckt', { prozent: 90, restMin: 10 }), W(5),
      OFF, W(10),
      Z('fertig', { prozent: 100, sync: false }),
      PRUEF((u) => assert.strictEqual(u.jobs()[0].ergebnis, 'laeuft', 'ohne sync keine Entscheidung')),
      W(0.5),
      Z('fertig', { prozent: 100 }),
    ],
    pruefen(u) {
      const [j] = u.jobs();
      assert.strictEqual(u.jobs().length, 1);
      assert.strictEqual(j.ergebnis, 'fertig');
      assert.strictEqual(j.ende, T0 + 15.5 * MINUTE);
    },
  },
  {
    name: 'App während des ganzen Drucks aus → genau ein „nachgetragen"',
    schritte: [
      W(700),
      Z('fertig', { prozent: 100 }), W(1),
      Z('fertig', { prozent: 100 }),
      NEU,
      Z('fertig', { prozent: 100 }),
    ],
    pruefen(u) {
      const jobs = u.jobs();
      assert.strictEqual(jobs.length, 1);
      const j = jobs[0];
      assert.strictEqual(j.ende_quelle, 'nachgetragen');
      assert.strictEqual(j.geprueft, 0);
      assert.strictEqual(j.ergebnis, 'fertig');
      assert.strictEqual(j.start, START_S * 1000);
      assert.strictEqual(j.start_quelle, 'drucker');
      assert.strictEqual(j.ende, START_S * 1000 + 480 * MINUTE, 'Ende aus Katalog-Druckzeit geschätzt');
      assert.strictEqual(u.lager().length, 1);
      assert.strictEqual(u.anzahl('abgeschlossen'), 1);
    },
  },
  {
    name: 'Rücknahme: gleicher Job läuft innerhalb 60 s wieder → wiedergeöffnet, Buchungen gelöscht',
    schritte: [
      Z('druckt', { prozent: 95, restMin: 5 }), W(5),
      Z('fertig', { prozent: 100 }),
      PRUEF((u) => {
        const j = u.jobs()[0];
        assert.strictEqual(u.lager(j.id).length, 1);
        const spule = u.db.prepare("INSERT INTO spule (material, netto_g) VALUES ('PETG', 1000)").run().lastInsertRowid;
        u.db.prepare("INSERT INTO spulenbuchung (spule_id, zeit, gramm, grund, job_id) VALUES (?, ?, -150, 'druck', ?)").run(spule, u.uhr, j.id);
      }),
      W(0.5),
      Z('druckt', { prozent: 96, restMin: 4 }),
      PRUEF((u) => {
        const j = u.jobs()[0];
        assert.strictEqual(j.ergebnis, 'laeuft');
        assert.strictEqual(j.ende, null);
        assert.strictEqual(u.lager(j.id).length, 0);
        assert.strictEqual(u.db.prepare('SELECT COUNT(*) n FROM spulenbuchung WHERE job_id = ?').get(j.id).n, 0);
        assert.strictEqual(u.anzahl('wiedergeoeffnet'), 1);
      }),
      W(4),
      Z('fertig', { prozent: 100 }),
    ],
    pruefen(u) {
      assert.strictEqual(u.jobs().length, 1);
      const j = u.jobs()[0];
      assert.strictEqual(j.ergebnis, 'fertig');
      assert.deepStrictEqual(u.lager(j.id).map((l) => l.menge), [1]);
      assert.strictEqual(u.anzahl('abgeschlossen'), 2);
    },
  },
  {
    name: 'nach mehr als 60 s keine Rücknahme (bekannter Fingerabdruck bleibt abgeschlossen)',
    schritte: [
      Z('druckt', { prozent: 95, restMin: 5 }), W(5),
      Z('fertig', { prozent: 100 }), W(2),
      Z('druckt', { prozent: 96, restMin: 4 }),
    ],
    pruefen(u) {
      assert.strictEqual(u.jobs().length, 1);
      assert.strictEqual(u.jobs()[0].ergebnis, 'fertig');
      assert.strictEqual(u.anzahl('wiedergeoeffnet'), 0);
      assert.strictEqual(u.lager().length, 1);
    },
  },
  {
    name: 'PrintFlow: Plattenwechsel innerhalb RUNNING werden gezählt (Schicht- und Prozentsprung zählen einmal)',
    drucker: 'a1-1',
    basis: { datei: 'Klammer_16er_4x.gcode.flow.3mf' },
    schritte: [
      Z('vorbereiten', { prozent: 100, schicht: 150 }), W(5), // alte Werte während PREPARE
      Z('druckt', { prozent: 1, schicht: 1, restMin: 700 }), W(80),
      Z('druckt', { prozent: 50, schicht: 75 }), W(80),
      Z('druckt', { prozent: 95, schicht: 150 }), W(10),
      Z('druckt', { prozent: 96, schicht: 1 }), W(1),   // Grenze 1 (Schicht)
      Z('druckt', { prozent: 3, schicht: 2 }), W(80),   // gleiche Grenze (Prozent) – nicht doppelt
      Z('druckt', { prozent: 50, schicht: 70 }), W(80),
      Z('druckt', { prozent: 92, schicht: 148 }), W(10),
      Z('druckt', { prozent: 2, schicht: 1 }), W(60),   // Grenze 2
      Z('druckt', { prozent: 60, schicht: 90 }), W(60),
      Z('fertig', { prozent: 100 }),
    ],
    pruefen(u) {
      const [j] = u.jobs();
      assert.strictEqual(u.jobs().length, 1);
      assert.strictEqual(j.schleifen_erkannt, 2);
      assert.strictEqual(j.platten_ist, 4, 'FINISH zählt alle Platten der Datei');
      assert.strictEqual(j.platten_quelle, 'datei');
      assert.deepStrictEqual(u.lager(j.id).map((l) => l.menge), [80]);
    },
  },
  {
    name: 'PrintFlow abgebrochen → Platten anteilig geschätzt, bitte prüfen',
    drucker: 'a1-1',
    basis: { datei: 'Klammer_16er_4x.gcode.flow.3mf' },
    schritte: [
      Z('druckt', { prozent: 10, restMin: 600 }), W(100),
      Z('druckt', { prozent: 55, restMin: 300 }), W(1),
      Z('fehler', { prozent: 55, fehler: [{ code: '0300400C' }] }),
    ],
    pruefen(u) {
      const [j] = u.jobs();
      assert.strictEqual(j.ergebnis, 'abgebrochen');
      assert.strictEqual(j.platten_ist, 2); // floor(0,55 × 4)
      assert.strictEqual(j.platten_quelle, 'schaetzung');
      assert.strictEqual(j.geprueft, 0);
      assert.strictEqual(j.gramm_ist, 88); // 40 g × 4 × 55 %
      assert.strictEqual(u.lager().length, 0);
    },
  },
  {
    name: 'ohne PrintFlow keine Schleifenzählung',
    schritte: [
      Z('druckt', { prozent: 95, schicht: 150, restMin: 5 }), W(10),
      Z('druckt', { prozent: 2, schicht: 1, restMin: 300 }), W(10),
      Z('fertig', { prozent: 100 }),
    ],
    pruefen(u) {
      assert.strictEqual(u.jobs()[0].schleifen_erkannt, 0);
    },
  },
  {
    name: 'schwacher Fingerabdruck: Neustart mitten im Druck → gleicher Job (über Datei)',
    basis: { datei: 'Klemme_40_2er.gcode.3mf', jobKennung: OHNE_KENNUNG },
    schritte: [
      Z('vorbereiten'), W(2),
      Z('druckt', { prozent: 10, restMin: 400 }), W(30),
      NEU,
      Z('druckt', { prozent: 20, restMin: 350 }), W(350),
      Z('fertig', { prozent: 100 }), W(1),
      Z('fertig', { prozent: 100 }),
    ],
    pruefen(u) {
      const jobs = u.jobs();
      assert.strictEqual(jobs.length, 1);
      assert.strictEqual(jobs[0].fingerabdruck_art, 'schwach');
      assert.match(jobs[0].fingerabdruck, /^SN-P2S-1\|Klemme_40_2er\.gcode\.3mf\|m\d+$/);
      assert.strictEqual(jobs[0].ergebnis, 'fertig');
      assert.deepStrictEqual(u.lager(jobs[0].id).map((l) => l.menge), [2, 2]);
    },
  },
  {
    name: 'schwacher Fingerabdruck: stehendes FINISH wird auch nach > 6 h und Neustart nicht erneut gezählt',
    basis: { datei: 'Klemme_40_2er.gcode.3mf', jobKennung: OHNE_KENNUNG },
    schritte: [
      W(600),
      Z('fertig', { prozent: 100 }),
      PRUEF((u) => assert.strictEqual(u.jobs().length, 1)),
      W(1), Z('fertig', { prozent: 100 }),
      NEU, W(60), Z('fertig', { prozent: 100 }),
      PRUEF((u) => assert.strictEqual(u.jobs().length, 1, 'innerhalb 6 h nicht erneut')),
      W(7 * 60), Z('fertig', { prozent: 100 }),
      W(7 * 60), Z('fertig', { prozent: 100 }),
    ],
    pruefen(u) {
      const jobs = u.jobs();
      assert.strictEqual(jobs.length, 1, 'Ende war schon erfasst – Drucker stand die ganze Zeit in FINISH');
      assert.ok(jobs.every((j) => j.fingerabdruck_art === 'schwach' && j.geprueft === 0 && j.ende_quelle === 'nachgetragen'));
      assert.strictEqual(jobs[0].start_quelle, 'geschaetzt', 'Start aus Katalog-Druckzeit');
      assert.strictEqual(jobs[0].start, jobs[0].ende - 480 * MINUTE);
    },
  },
  {
    name: 'schwacher Fingerabdruck: beobachteter Druck, danach 13 h FINISH → einmal gezählt; neuer Lauf gleicher Datei → zweiter Job',
    basis: { datei: 'Klemme_40_2er.gcode.3mf', jobKennung: OHNE_KENNUNG },
    schritte: [
      Z('druckt', { prozent: 5, restMin: 400 }), W(480),
      Z('fertig', { prozent: 100 }),
      W(60), Z('fertig', { prozent: 100 }), W(60 * 6), Z('fertig', { prozent: 100 }),
      W(60 * 6), Z('fertig', { prozent: 100 }),
      PRUEF((u) => assert.strictEqual(u.jobs().length, 1, 'kein erneutes Nachtragen nach 13 h')),
      Z('vorbereiten'), W(3), Z('druckt', { prozent: 5, restMin: 400 }), W(480), Z('fertig', { prozent: 100 }),
    ],
    pruefen(u) {
      const jobs = u.jobs();
      assert.strictEqual(jobs.length, 2);
      assert.ok(jobs.every((j) => j.ergebnis === 'fertig'));
      assert.strictEqual(u.lager().reduce((a, l) => a + l.menge, 0), 8, '2 Läufe × 2 Teile × 2 Stück');
    },
  },
  {
    name: 'anderer Job erscheint → alter „unbekannt" (Ende = zuletzt gesehen), neuer offen',
    schritte: [
      Z('druckt', { prozent: 40, restMin: 100 }), W(10),
      Z('druckt', { prozent: 50, restMin: 90 }), W(200),
      Z('druckt', { datei: 'Klemme_40_2er.gcode.3mf', jobKennung: KENNUNG(START_S + 200 * 60), prozent: 5, restMin: 400 }),
    ],
    pruefen(u) {
      const [a, b] = u.jobs();
      assert.strictEqual(u.jobs().length, 2);
      assert.strictEqual(a.ergebnis, 'unbekannt');
      assert.strictEqual(a.ende, T0 + 10 * MINUTE);
      assert.strictEqual(a.geprueft, 0);
      assert.strictEqual(b.ergebnis, 'laeuft');
      assert.strictEqual(b.druckdatei_id, u.katalog.dateien.klemme);
    },
  },
  {
    name: 'letzter gespeicherter Zustand lief (ohne offenen Job) → nachgetragen mit geschätztem Ende',
    schritte: [
      Z('druckt', { prozent: 50, restMin: 60, sync: false }), W(1), // nie synchron → kein Job
      NEU, W(200),
      Z('fertig', { prozent: 100 }),
    ],
    pruefen(u) {
      const [j] = u.jobs();
      assert.strictEqual(u.jobs().length, 1);
      assert.strictEqual(j.ende_quelle, 'geschaetzt');
      assert.strictEqual(j.ende, T0 + 60 * MINUTE, 'letzte Meldung + Restzeit');
      assert.strictEqual(j.geprueft, 1);
      assert.strictEqual(j.start_quelle, 'drucker');
    },
  },
  {
    name: 'offline schließt nie – auch nicht nach Stunden',
    schritte: [
      Z('druckt', { prozent: 20, restMin: 300 }), W(5),
      OFF, W(180), TAKT, W(180), TAKT,
    ],
    pruefen(u) {
      assert.strictEqual(u.jobs()[0].ergebnis, 'laeuft');
    },
  },
  {
    name: 'Moonraker: Abbruch (standby/cancelled) → abgebrochen, Gramm vom Drucker',
    basis: { datei: 'Klammer.gcode', jobKennung: { startZeit: START_S, taskId: null, moonrakerJobId: '0002A1' } },
    schritte: [
      Z('druckt', { rohStatus: 'printing', prozent: 20, restMin: 100, filamentMm: 2000 }), W(20),
      Z('druckt', { rohStatus: 'printing', prozent: 30, restMin: 90, filamentMm: 3000 }), W(1),
      Z('bereit', { rohStatus: 'cancelled', filamentMm: 3000 }),
    ],
    pruefen(u) {
      const [j] = u.jobs();
      assert.strictEqual(j.fingerabdruck, 'moonraker:0002A1');
      assert.strictEqual(j.fingerabdruck_art, 'moonraker');
      assert.strictEqual(j.ergebnis, 'abgebrochen');
      assert.strictEqual(j.gramm_quelle, 'drucker');
      // 3000 mm × π × 0,875² × 1,27 / 1000 ≈ 9,2 g (Dichte PETG als Vorgabe)
      assert.strictEqual(j.gramm_ist, Math.round(3000 * Math.PI * 0.875 ** 2 * 1.27 / 100) / 10);
    },
  },
  // ---- v0.2 (A4/A5): Verhalten echter Bambu-Firmware ----
  {
    name: 'A4: Abbruch-Code nur 2 s sichtbar, FAILED ohne Code → abgebrochen',
    schritte: [
      Z('druckt', { prozent: 40, restMin: 100 }), W(1),
      Z('druckt', { prozent: 41, restMin: 99, fehler: [{ code: '0500_400E', text: 'Druck abgebrochen', stufe: 'info' }] }),
      PRUEF((u) => assert.strictEqual(u.jobs()[0].fehlercode, '0500_400E', 'sofort in der Job-Zeile')),
      W(0.03), Z('druckt', { prozent: 41, restMin: 99, fehler: [] }),
      W(0.07), Z('fehler', { prozent: 41, fehler: [] }),
    ],
    pruefen(u) {
      const [j] = u.jobs();
      assert.strictEqual(u.jobs().length, 1);
      assert.strictEqual(j.ergebnis, 'abgebrochen');
      assert.strictEqual(j.fehlercode, '0500_400E');
      assert.strictEqual(u.lager().length, 0);
    },
  },
  {
    name: 'A4: Abbruch-Code, App-Neustart, dann FAILED ohne Code → abgebrochen',
    schritte: [
      Z('druckt', { prozent: 60, restMin: 50 }), W(1),
      Z('pause', { prozent: 60, fehler: [{ code: '0300_400C' }] }),
      NEU,
      Z('fehler', { prozent: 60, fehler: [] }),
    ],
    pruefen(u) {
      const [j] = u.jobs();
      assert.strictEqual(j.ergebnis, 'abgebrochen');
      assert.strictEqual(j.fehlercode, '0300_400C');
    },
  },
  {
    name: 'A4: Abbruch-Code, danach direkt IDLE → sofort abgebrochen (nicht erst nach 2 min „unbekannt")',
    schritte: [
      Z('druckt', { prozent: 20, restMin: 300 }), W(1),
      Z('druckt', { prozent: 20, fehler: [{ code: '0300_400C' }] }), W(0.05),
      Z('bereit', { datei: null, jobKennung: OHNE_KENNUNG }),
    ],
    pruefen(u) {
      const [j] = u.jobs();
      assert.strictEqual(j.ergebnis, 'abgebrochen');
      assert.strictEqual(j.fehlercode, '0300_400C');
      assert.strictEqual(j.geprueft, 1);
    },
  },
  {
    name: 'A4: FAILED mit anderem Fehler ohne vorherigen Abbruch-Code bleibt fehlgeschlagen',
    schritte: [
      Z('druckt', { prozent: 20, restMin: 300 }), W(1),
      Z('fehler', { prozent: 20, fehler: [{ code: '0500_4008' }] }),
    ],
    pruefen(u) {
      assert.strictEqual(u.jobs()[0].ergebnis, 'fehlgeschlagen');
      assert.strictEqual(u.jobs()[0].fehlercode, '0500_4008');
    },
  },
  {
    name: 'A5: subtask_name kommt nach gcode_file (ohne Kennung) → ein Job, Name und Druckdatei nachgezogen',
    basis: { datei: '/data/Metadata/plate_1.gcode', jobKennung: OHNE_KENNUNG },
    schritte: [
      Z('vorbereiten'), W(0.05),
      Z('vorbereiten', { datei: 'Schiene_1x_PETG ' }), W(2),
      Z('druckt', { datei: 'Schiene_1x_PETG', prozent: 5, restMin: 570 }), W(600),
      Z('fertig', { datei: 'Schiene_1x_PETG', prozent: 100 }),
    ],
    pruefen(u) {
      const jobs = u.jobs();
      assert.strictEqual(jobs.length, 1);
      assert.strictEqual(jobs[0].datei, 'Schiene_1x_PETG');
      assert.strictEqual(jobs[0].druckdatei_id, u.katalog.dateien.schiene);
      assert.strictEqual(jobs[0].ergebnis, 'fertig');
      assert.strictEqual(u.lager().length, 1);
    },
  },
  {
    name: 'A5: gleicher task_id, Dateiname ändert sich im Lauf → ein Job',
    basis: { datei: '/data/Metadata/plate_1.gcode', jobKennung: { startZeit: null, taskId: '6456', moonrakerJobId: null } },
    schritte: [
      Z('vorbereiten'), W(1),
      Z('druckt', { datei: 'Klemme_40_2er', prozent: 3, restMin: 400 }), W(400),
      Z('fertig', { datei: 'Klemme_40_2er', prozent: 100 }),
    ],
    pruefen(u) {
      const jobs = u.jobs();
      assert.strictEqual(jobs.length, 1);
      assert.strictEqual(jobs[0].fingerabdruck, 'SN-P2S-1|task:6456');
      assert.strictEqual(jobs[0].datei, 'Klemme_40_2er');
      assert.strictEqual(jobs[0].druckdatei_id, u.katalog.dateien.klemme);
    },
  },
  {
    name: 'A5: neuer Dateiname nach einer Offline-Lücke (ohne Kennung) → weiterhin getrennt',
    basis: { datei: 'Schiene_1x_PETG.gcode.3mf', jobKennung: OHNE_KENNUNG },
    schritte: [
      Z('druckt', { prozent: 90, restMin: 10 }), W(5),
      OFF, W(60),
      Z('druckt', { datei: 'Klemme_40_2er.gcode.3mf', prozent: 5, restMin: 400 }),
    ],
    pruefen(u) {
      const [a, b] = u.jobs();
      assert.strictEqual(u.jobs().length, 2);
      assert.strictEqual(a.ergebnis, 'unbekannt');
      assert.strictEqual(b.ergebnis, 'laeuft');
    },
  },
  {
    name: 'A5: Nachdruck am Display (task_id 0, veraltete gcode_start_time) → zweiter Job',
    basis: { datei: 'Klemme_40_2er.gcode.3mf', jobKennung: KENNUNG() },
    schritte: [
      Z('vorbereiten'), W(2),
      Z('druckt', { prozent: 2, restMin: 470 }), W(478),
      Z('fertig', { prozent: 100 }), W(5),
      Z('bereit'), W(30),
      Z('vorbereiten', { prozent: 0 }),
      PRUEF((u) => assert.strictEqual(u.jobs().length, 1, 'in PREPARE wird auf RUNNING gewartet')),
      W(2),
      Z('druckt', { prozent: 1, restMin: 478 }),
      PRUEF((u) => assert.strictEqual(u.jobs().length, 2, 'bei RUNNING geöffnet')),
      W(480),
      Z('fertig', { prozent: 100 }), W(1),
      Z('fertig', { prozent: 100 }),
      NEU,
      Z('fertig', { prozent: 100 }),
    ],
    pruefen(u) {
      const jobs = u.jobs();
      assert.strictEqual(jobs.length, 2);
      assert.ok(jobs.every((j) => j.ergebnis === 'fertig'));
      assert.strictEqual(jobs[0].fingerabdruck_art, 'stark');
      assert.strictEqual(jobs[1].fingerabdruck_art, 'schwach');
      assert.strictEqual(jobs[1].start_quelle, 'beobachtet', 'veraltete Startzeit wird nicht übernommen');
      assert.strictEqual(jobs[1].start, T0 + 517 * MINUTE);
      assert.strictEqual(u.lager().reduce((a, l) => a + l.menge, 0), 8, '2 Läufe × 2 Teile × 2 Stück');
    },
  },
];

for (const sz of SZENARIEN) {
  test(`Szenario: ${sz.name}`, () => ablauf(sz));
}

// ---- reine Einheiten ----

const kontext = (extra = {}) => ({
  jetzt: T0 + 10 * MINUTE,
  bekannterFingerabdruck: () => false,
  letzterZustandLief: () => false,
  dateiKuerzlich: () => false,
  letztesEnde: () => null,
  letzterAbschluss: null,
  ...extra,
});

test('Erkennung entscheidet nur bei online + sync', () => {
  const z = zustand('p2s-1', 'druckt', { datei: 'x.3mf', jobKennung: KENNUNG() });
  assert.deepStrictEqual(erkennen(null, P2S, { ...z, sync: false }, null, kontext()), []);
  assert.deepStrictEqual(erkennen(null, P2S, { ...z, online: false }, null, kontext()), []);
  const offen = { id: 1, fingerabdruck: 'x', fingerabdruck_art: 'stark', datei: 'x.3mf', start: T0 };
  assert.deepStrictEqual(erkennen(offen, P2S, { ...leererZustand('p2s-1') }, null, kontext()), []);
  const a = erkennen(null, P2S, z, null, kontext());
  assert.strictEqual(a.length, 1);
  assert.strictEqual(a[0].art, 'oeffnen');
  assert.strictEqual(a[0].job.fingerabdruck, `SN-P2S-1|x.3mf|${START_S}`);
});

test('Abbruch-Erkennung: Codeformate', () => {
  const mit = (code) => ({ fehler: [{ code }] });
  assert.ok(istAbbruch(mit('0500_400E')), 'neuere Firmware');
  assert.ok(istAbbruch(mit(0x0500400e)));
  assert.ok(istAbbruch(mit('0500400e')));
  assert.ok(!istAbbruch(mit('0500_4008')));
  assert.ok(istAbbruch(mit('0300_400C')));
  assert.ok(istAbbruch(mit('0300400C')));
  assert.ok(istAbbruch(mit('0300_400c')));
  assert.ok(istAbbruch(mit(50348044)));
  assert.ok(istAbbruch(mit('50348044')));
  assert.ok(istAbbruch(mit('HMS_0300_400C_0001_0001')));
  assert.ok(istAbbruch({ rohStatus: 'cancelled', fehler: [] }));
  assert.ok(!istAbbruch(mit('0C00_0300_0003_0008')), 'enthält 0300400C nur mittendrin');
  assert.ok(!istAbbruch(mit('0300_4001')));
  assert.ok(!istAbbruch({ fehler: [] }));
  assert.strictEqual(codeNormal('0x0300400C'), '0300400C');
});

test('Startzeit: Drucker, geschätzt, beobachtet', () => {
  const jetzt = T0 + 100 * MINUTE;
  const k = (startZeit) => ({ jobKennung: { startZeit } });
  assert.deepStrictEqual(startBestimmen(k(T0 / 1000), jetzt), { start: T0, start_quelle: 'drucker' });
  // Zukunft (mehr als 5 min) → nicht plausibel
  assert.strictEqual(startBestimmen(k(jetzt / 1000 + 3600), jetzt).start_quelle, 'beobachtet');
  // älter als 7 Tage → nicht plausibel, aus Fortschritt schätzen: 50 % bei 60 min Rest → 60 min gelaufen
  const alt = { ...k(T0 / 1000 - 8 * 86400), prozent: 50, restMin: 60 };
  assert.deepStrictEqual(startBestimmen(alt, jetzt), { start: jetzt - 60 * MINUTE, start_quelle: 'geschaetzt' });
  assert.strictEqual(startBestimmen({ prozent: 2, restMin: 60 }, jetzt).start_quelle, 'beobachtet');
  assert.strictEqual(startBestimmen({ prozent: 50, restMin: null }, jetzt).start_quelle, 'beobachtet');
  // Startzeit vor dem Ende des letzten Jobs → veraltet
  assert.strictEqual(startBestimmen(k(T0 / 1000), jetzt, T0 + 50 * MINUTE).start_quelle, 'beobachtet');
});

test('PREPARE mit veralteter Startzeit wartet auf frische Kennung', () => {
  const z = zustand('p2s-1', 'vorbereiten', { datei: 'neu.3mf', jobKennung: KENNUNG(T0 / 1000) });
  const k = kontext({ letztesEnde: () => T0 + 8 * MINUTE });
  assert.deepStrictEqual(erkennen(null, P2S, z, null, k), []);
  // sobald die Startzeit frisch ist, wird geöffnet
  const frisch = { ...z, jobKennung: KENNUNG(T0 / 1000 + 9 * 60) };
  assert.strictEqual(erkennen(null, P2S, frisch, null, k)[0].art, 'oeffnen');
});

test('bekannter Fingerabdruck in PREPARE → kein zweiter Job, keine Rücknahme', () => {
  const z = zustand('p2s-1', 'vorbereiten', { datei: 'x.3mf', jobKennung: KENNUNG() });
  const fp = `SN-P2S-1|x.3mf|${START_S}`;
  const k = kontext({
    bekannterFingerabdruck: (w) => w === fp,
    letzterAbschluss: { id: 7, fingerabdruck: fp, fingerabdruck_art: 'stark', datei: 'x.3mf', zeit: T0 + 10 * MINUTE - 1000 },
  });
  assert.deepStrictEqual(erkennen(null, P2S, z, null, k), []);
  // im echten RUNNING innerhalb 60 s → Rücknahme (der Start gilt nur, falls der Abschluss ein Nachtrag war)
  const a = erkennen(null, P2S, { ...z, status: 'druckt' }, null, k);
  assert.strictEqual(a.length, 1);
  assert.strictEqual(a[0].art, 'wiederoeffnen');
  assert.strictEqual(a[0].jobId, 7);
});

// ---- Startfehler P2S (10/2026): FINISH/FAILED mit der Kennung des NEUEN Drucks ----

const TASK = (taskId) => ({ startZeit: null, taskId, moonrakerJobId: null });
const synchron = (status, kennung, extra = {}) => zustand('p2s-1', status, { datei: 'Dose_30x20', jobKennung: kennung, ...extra });

test('Startfehler: neue Kennung in FINISH ohne Lücke → nichts nachtragen; nach einer Lücke → nachtragen', () => {
  const alt = synchron('fertig', TASK('A-1'));
  const neu = synchron('fertig', TASK('B-2'));
  assert.deepStrictEqual(erkennen(null, P2S, neu, alt, kontext()), [], 'lückenlose Sitzung: das ist der Start von B');
  assert.deepStrictEqual(erkennen(null, P2S, neu, { ...alt, veraltet: true }, kontext()).map((a) => a.art), ['nachtragen'], 'Funkstille');
  assert.deepStrictEqual(erkennen(null, P2S, neu, { ...alt, sync: false }, kontext()).map((a) => a.art), ['nachtragen'], 'nach dem Wiederverbinden');
  assert.deepStrictEqual(erkennen(null, P2S, neu, null, kontext()).map((a) => a.art), ['nachtragen'], 'App-Start');
  // ebenso nach FAILED
  assert.deepStrictEqual(erkennen(null, P2S, synchron('fehler', TASK('B-2')), synchron('fehler', TASK('A-1')), kontext()), []);
});

test('Startfehler: nachgetragener Job läuft an → wieder öffnen mit neuem Start (nur RUNNING/PAUSE, höchstens 60 min)', () => {
  const ende = T0 + 10 * MINUTE;
  const k = (jetzt) => kontext({
    jetzt,
    bekannterFingerabdruck: () => true,
    nachgetragenerJob: (fp) => (fp === 'SN-P2S-1|task:B-2' ? { id: 9, ende } : null),
  });
  const laeuft = synchron('druckt', TASK('B-2'), { prozent: 0, restMin: 352 });
  assert.deepStrictEqual(erkennen(null, P2S, synchron('vorbereiten', TASK('B-2')), null, k(ende + 2 * MINUTE)), [], 'PREPARE: warten');
  assert.deepStrictEqual(erkennen(null, P2S, laeuft, null, k(ende + 10 * MINUTE)),
    [{ art: 'wiederoeffnen', jobId: 9, start: ende + 10 * MINUTE, start_quelle: 'beobachtet', abbruchAltCode: null }]);
  assert.strictEqual(erkennen(null, P2S, { ...laeuft, status: 'pause' }, null, k(ende + 10 * MINUTE))[0].art, 'wiederoeffnen');
  assert.deepStrictEqual(erkennen(null, P2S, laeuft, null, k(ende + 61 * MINUTE)), [], 'zu lange her');
  assert.deepStrictEqual(erkennen(null, P2S, synchron('druckt', TASK('C-3')), null, k(ende + 10 * MINUTE)), [], 'andere Kennung (bekannt)');
});

test('Abbruch-Code erst nach FAILED → umstufen (gleiche Kennung, höchstens 60 s)', () => {
  const la = { id: 4, fingerabdruck: 'SN-P2S-1|task:B-2', fingerabdruck_art: 'stark', datei: 'Dose_30x20', ergebnis: 'fehlgeschlagen', zeit: T0 };
  const failed = synchron('fehler', TASK('B-2'), { fehler: [{ code: '0300_400C', text: 'Druck abgebrochen', stufe: 'info', art: 'fehler' }] });
  const k = (sekunden, extra = {}) => kontext({ jetzt: T0 + sekunden * 1000, letzterAbschluss: { ...la, ...extra }, bekannterFingerabdruck: () => true });
  const alt = synchron('fehler', TASK('B-2'));
  assert.deepStrictEqual(erkennen(null, P2S, failed, alt, k(21)), [{ art: 'umstufen', jobId: 4, ergebnis: 'abgebrochen', fehlercode: '0300_400C' }]);
  assert.deepStrictEqual(erkennen(null, P2S, failed, alt, k(61)), [], 'zu spät');
  assert.deepStrictEqual(erkennen(null, P2S, failed, alt, k(3, { ergebnis: 'abgebrochen' })), [], 'schon abgebrochen');
  assert.deepStrictEqual(erkennen(null, P2S, failed, alt, k(3, { fingerabdruck: 'SN-P2S-1|task:A-1' })), [], 'anderer Druck');
  assert.deepStrictEqual(erkennen(null, P2S, synchron('fehler', TASK('B-2')), alt, k(3)), [], 'ohne Abbruch-Code');
  assert.deepStrictEqual(erkennen(null, P2S, failed, alt, k(21, { abbruchStehend: '0300_400C' })), [],
    'Code stand schon beim Abschluss an (vom vorigen Druck) → kein Abbruch');
  assert.strictEqual(erkennen(null, P2S, failed, alt, k(21, { abbruchStehend: '0500_400E' }))[0].art, 'umstufen', 'anderer Code ist neu');
});

test('Fehlercode: echter Grund statt Wartungserinnerung; roter Grund aus dem Lauf zählt ≤ 10 min', () => {
  const WARTUNG = { code: '0501_0400_0003_0002', text: 'Gewindestangen schmieren (Wartung fällig).', stufe: 'info', art: 'wartung' };
  const INTERN = { code: '0500_0600_0002_0070', text: null, stufe: 'info', art: 'intern' };
  const FREMD = { code: '0500_806E', text: 'Etwas liegt auf dem Heizbett.', stufe: null, art: 'fehler' };
  const offen = { id: 2, fingerabdruck: 'SN-P2S-1|task:B-2', fingerabdruck_art: 'stark', datei: 'Dose_30x20', start: T0, prozent_max: 0 };
  const schliessen = (fehler, o = offen) => erkennen(o, P2S, synchron('fehler', TASK('B-2'), { fehler }), null, kontext())[0];
  assert.strictEqual(schliessen([WARTUNG, INTERN, FREMD]).fehlercode, '0500_806E');
  assert.strictEqual(schliessen([WARTUNG, INTERN]).fehlercode, null, 'Wartung ist nie der Grund');
  assert.strictEqual(schliessen([WARTUNG]).ergebnis, 'fehlgeschlagen');
  const gemerkt = { ...offen, letzterGrund: { code: '0500_806E', zeit: T0 + 9 * MINUTE } };
  assert.strictEqual(schliessen([WARTUNG], gemerkt).fehlercode, '0500_806E', 'Fremdkörper in der Pause, FAILED danach ohne Code');
  assert.strictEqual(schliessen([WARTUNG], { ...gemerkt, letzterGrund: { code: '0500_806E', zeit: T0 - 1 * MINUTE } }).fehlercode, null, 'älter als 10 min');
  // der Lauf merkt sich den roten Grund (Pause), aber keine Wartung
  const pause = erkennen(offen, P2S, synchron('pause', TASK('B-2'), { fehler: [WARTUNG, FREMD] }), null, kontext())[0];
  assert.deepStrictEqual(pause.aenderungen.letzterGrund, { code: '0500_806E', zeit: T0 + 10 * MINUTE });
  const ruhig = erkennen(offen, P2S, synchron('druckt', TASK('B-2'), { fehler: [WARTUNG] }), null, kontext())[0];
  assert.ok(!('letzterGrund' in ruhig.aenderungen));
});

test('schwacher Job wird aufgewertet, sobald eine Kennung kommt', () => {
  const offen = {
    id: 3, fingerabdruck: 'SN-P2S-1|x.3mf|m100', fingerabdruck_art: 'schwach', datei: 'x.3mf', start: T0, prozent_max: 10,
  };
  const z = zustand('p2s-1', 'druckt', { datei: 'x.3mf', jobKennung: KENNUNG(), prozent: 20 });
  const [a] = erkennen(offen, P2S, z, null, kontext());
  assert.strictEqual(a.art, 'aktualisieren');
  assert.strictEqual(a.aenderungen.fingerabdruck, `SN-P2S-1|x.3mf|${START_S}`);
  assert.strictEqual(a.aenderungen.fingerabdruck_art, 'stark');
  assert.strictEqual(a.aenderungen.prozent_max, 20);
});

test('Schleifenzählung nur bei PrintFlow-Druckern', () => {
  const offen = {
    id: 4, fingerabdruck: `SN-A1-1|f.3mf|${START_S}`, fingerabdruck_art: 'stark', datei: 'f.3mf', start: T0,
    schleifen_erkannt: 0, letzteSchicht: 120, letzterProzent: 95, letzteGrenze: null,
  };
  const z = zustand('a1-1', 'druckt', { datei: 'f.3mf', jobKennung: KENNUNG(), prozent: 1, schicht: 1 });
  assert.strictEqual(erkennen(offen, A1, z, null, kontext())[0].aenderungen.schleifen_erkannt, 1);
  assert.strictEqual(erkennen(offen, { ...A1, printflow: 0 }, z, null, kontext())[0].aenderungen.schleifen_erkannt, undefined);
});

test('Fingerabdruck: Kennungen, „0" und Millisekunden', () => {
  const z = (jobKennung) => ({ datei: 'a.3mf', jobKennung });
  assert.deepStrictEqual(fingerabdruck(P2S, z({ startZeit: '1727599000' })), { wert: 'SN-P2S-1|a.3mf|1727599000', art: 'stark', quelle: 'start' });
  assert.deepStrictEqual(fingerabdruck(P2S, z({ startZeit: 1727599000123 })), { wert: 'SN-P2S-1|a.3mf|1727599000', art: 'stark', quelle: 'start' });
  assert.strictEqual(fingerabdruck(P2S, z({ startZeit: '0', taskId: '0' })), null);
  assert.deepStrictEqual(fingerabdruck(P2S, z({ startZeit: 0, taskId: 'abc' })), { wert: 'SN-P2S-1|task:abc', art: 'stark', quelle: 'task' });
  // task_id vor der Startzeit (Startzeit fehlt beim P2S bzw. ist bei Nachdrucken veraltet)
  assert.deepStrictEqual(fingerabdruck(P2S, z({ startZeit: 1727599000, taskId: ' 6456 ' })), { wert: 'SN-P2S-1|task:6456', art: 'stark', quelle: 'task' });
  assert.deepStrictEqual(fingerabdruck(P2S, z({ startZeit: 1727599000, taskId: '0' })).quelle, 'start');
  // Datei wird getrimmt (P2S hängt ein Leerzeichen an)
  assert.strictEqual(fingerabdruck(P2S, { datei: 'a.3mf ', jobKennung: {} }, 5).wert, 'SN-P2S-1|a.3mf|m5');
  assert.deepStrictEqual(fingerabdruck(P2S, z({}), 123), { wert: 'SN-P2S-1|a.3mf|m123', art: 'schwach' });
  assert.deepStrictEqual(fingerabdruck({ id: 'e5m-1' }, z({ moonrakerJobId: '0001' })), { wert: 'moonraker:0001', art: 'moonraker' });
  assert.strictEqual(startZeitMs(z({ startZeit: 1727599000 })), 1727599000000);
});
