const test = require('node:test');
const assert = require('node:assert');
const express = require('express');
const { umgebung, zustand, T0, MINUTE } = require('./helfer/jobsHelfer');
const { einstellungSetzen } = require('../src/db');
const { plattenBerechnen, grammBerechnen } = require('../src/jobs/protokoll');
const { routen, seiteProtokoll, lokalZuMs, msZuLokal } = require('../src/web/seiten/protokoll');

const START_S = T0 / 1000 + 60;
const KENNUNG = (startZeit = START_S) => ({ startZeit, taskId: null, moonrakerJobId: null });

// kompletter Druck auf einem Drucker: druckt → fertig/fehler
function druck(u, id, { datei = 'Schiene_1x_PETG.gcode.3mf', startZeit = u.uhr / 1000, ende = 'fertig', fehler = [] } = {}) {
  const basis = { datei, jobKennung: KENNUNG(startZeit) };
  u.senden(id, zustand(id, 'druckt', { ...basis, prozent: 10, restMin: 100 }));
  u.warte(50);
  u.senden(id, zustand(id, 'druckt', { ...basis, prozent: 50, restMin: 50 }));
  u.warte(50);
  u.senden(id, zustand(id, ende, { ...basis, prozent: ende === 'fertig' ? 100 : 50, fehler }));
  u.warte(1);
  const jobs = u.jobs(id);
  return jobs[jobs.length - 1];
}

function teileAnzahl(db, druckdateiId) {
  return db.prepare('SELECT COUNT(*) n FROM druckdatei_teil WHERE druckdatei_id = ?').get(druckdateiId).n;
}

// Invarianten, die nach JEDEM Schritt gelten müssen
function invariantenPruefen(u, hinweis) {
  const { db } = u;
  for (const j of u.jobs()) {
    const buchungen = u.lager(j.id);
    const teile = j.druckdatei_id ? teileAnzahl(db, j.druckdatei_id) : 0;
    assert.ok(buchungen.length <= teile, `${hinweis}: Job ${j.id} hat ${buchungen.length} Buchungen bei ${teile} Teilen`);
    if (j.ergebnis !== 'fertig') assert.strictEqual(buchungen.length, 0, `${hinweis}: Job ${j.id} (${j.ergebnis}) gebucht`);
    for (const b of buchungen) {
      const dt = db.prepare('SELECT stueck_platte FROM druckdatei_teil WHERE druckdatei_id = ? AND teil_id = ?').get(j.druckdatei_id, b.teil_id);
      assert.ok(dt, `${hinweis}: Buchung für fremdes Teil`);
      assert.strictEqual(b.menge, dt.stueck_platte * j.platten_ist, `${hinweis}: Menge falsch`);
    }
  }
  const offen = db.prepare("SELECT drucker_id, COUNT(*) n FROM job WHERE ergebnis = 'laeuft' GROUP BY drucker_id HAVING n > 1").all();
  assert.deepStrictEqual(offen, [], `${hinweis}: mehr als ein offener Job`);
  const lose = db.prepare('SELECT COUNT(*) n FROM lagerbuchung WHERE job_id IS NOT NULL AND job_id NOT IN (SELECT id FROM job)').get().n;
  assert.strictEqual(lose, 0);
}

test('Buchungs-Invarianten über 1500 zufällige Zustandsfolgen (Neustarts, Abbrüche, Doppelmeldungen)', () => {
  let saat = 12345;
  const zufall = () => { saat = (saat * 1103515245 + 12345) % 2147483648; return saat / 2147483648; };
  const waehle = (liste) => liste[Math.floor(zufall() * liste.length)];
  const u = umgebung();
  const dateien = ['Schiene_1x_PETG.gcode.3mf', 'Klemme_40_2er.gcode.3mf', 'Klammer_16er_4x.gcode.flow.3mf', 'Unbekannt.3mf'];
  const lauf = { 'p2s-1': null, 'a1-1': null };
  for (let i = 0; i < 1500; i += 1) {
    const id = waehle(['p2s-1', 'a1-1']);
    const r = zufall();
    if (r < 0.03) {
      u.neustart();
    } else if (r < 0.06) {
      u.takt();
    } else if (r < 0.12 || !lauf[id]) {
      const schwach = zufall() < 0.2;
      lauf[id] = { datei: waehle(dateien), jobKennung: schwach ? { startZeit: null, taskId: null, moonrakerJobId: null } : KENNUNG(Math.floor(u.uhr / 1000)) };
    }
    const status = waehle(['vorbereiten', 'druckt', 'druckt', 'druckt', 'pause', 'fertig', 'fertig', 'fehler', 'bereit', 'offline']);
    const extra = {
      ...lauf[id],
      prozent: Math.floor(zufall() * 100),
      restMin: Math.floor(zufall() * 300),
      schicht: Math.floor(zufall() * 200),
      sync: zufall() > 0.1,
      fehler: status === 'fehler' && zufall() < 0.5 ? [{ code: '0300_400C' }] : [],
    };
    if (status === 'offline') u.senden(id, { ...zustand(id, 'offline', extra), online: false, sync: false });
    else u.senden(id, zustand(id, status, extra));
    u.warte(zufall() * 5);
    invariantenPruefen(u, `Schritt ${i}`);
  }
  assert.ok(u.jobs().length > 20, 'genug Jobs erzeugt');
  assert.ok(u.jobs().some((j) => j.ergebnis === 'fertig'));
  u.stop();
});

test('zweimal abschließen hat keine Wirkung', () => {
  const u = umgebung();
  u.senden('p2s-1', zustand('p2s-1', 'druckt', { datei: 'Schiene_1x_PETG.gcode.3mf', jobKennung: KENNUNG(), prozent: 50, restMin: 10 }));
  const offen = u.dienst.offeneJobs()[0];
  const drucker = u.manager.drucker.get('p2s-1');
  const schliessen = { art: 'schliessen', jobId: offen.id, ergebnis: 'fertig', ende: u.uhr, ende_quelle: 'beobachtet', prozent_max: 100, geprueft: 1 };
  const e1 = u.dienst.protokoll.ausfuehren(drucker, null, [schliessen], u.uhr);
  const e2 = u.dienst.protokoll.ausfuehren(drucker, null, [{ ...schliessen, ergebnis: 'fehlgeschlagen' }], u.uhr);
  assert.strictEqual(e1.length, 1);
  assert.strictEqual(e2.length, 0);
  const [j] = u.jobs();
  assert.strictEqual(j.ergebnis, 'fertig');
  assert.strictEqual(u.lager(j.id).length, 1);
  u.stop();
});

test("lagerquelle ≠ 'lokal' → keine Lagerbuchungen (auch nicht nach Korrektur)", () => {
  const u = umgebung();
  einstellungSetzen(u.db, 'lagerquelle', 'extern');
  const j = druck(u, 'p2s-1');
  assert.strictEqual(j.ergebnis, 'fertig');
  assert.strictEqual(j.platten_ist, 1);
  assert.strictEqual(u.lager().length, 0);
  u.dienst.korrigieren(j.id, { platten: 2 });
  assert.strictEqual(u.lager().length, 0);
  u.stop();
});

test('korrigieren bucht Lager genau einmal neu und passt Spulenbuchungen auf derselben Spule an', () => {
  const u = umgebung();
  const j = druck(u, 'p2s-1', { datei: 'Klemme_40_2er.gcode.3mf' });
  assert.deepStrictEqual(u.lager(j.id).map((l) => l.menge), [2, 2]);
  const spule = u.db.prepare("INSERT INTO spule (material, netto_g) VALUES ('PETG', 1000)").run().lastInsertRowid;
  u.db.prepare("INSERT INTO spulenbuchung (spule_id, zeit, gramm, grund, job_id) VALUES (?, ?, -80, 'druck', ?)").run(spule, u.uhr, j.id);

  const k1 = u.dienst.korrigieren(j.id, { platten: 3 });
  assert.strictEqual(k1.platten_ist, 3);
  assert.strictEqual(k1.platten_quelle, 'manuell');
  assert.strictEqual(k1.gramm_ist, 240);
  assert.deepStrictEqual(u.lager(j.id).map((l) => l.menge), [6, 6]);
  assert.deepStrictEqual(u.db.prepare('SELECT spule_id, gramm FROM spulenbuchung WHERE job_id = ?').all(j.id),
    [{ spule_id: Number(spule), gramm: -240 }], 'gleiche Spule, neuer Verbrauch');
  const letztes = u.ereignisse[u.ereignisse.length - 1];
  assert.strictEqual(letztes.art, 'abgeschlossen');
  assert.deepStrictEqual(letztes.info, { grund: 'korrektur' });

  u.dienst.korrigieren(j.id, { ergebnis: 'fehlgeschlagen' });
  assert.strictEqual(u.lager(j.id).length, 0);
  const k3 = u.dienst.korrigieren(j.id, { ergebnis: 'fertig' });
  assert.strictEqual(k3.platten_ist, 1, 'Platten wieder laut Datei');
  assert.deepStrictEqual(u.lager(j.id).map((l) => l.menge), [2, 2]);
  u.dienst.korrigieren(j.id, { ergebnis: 'fertig' });
  assert.strictEqual(u.lager(j.id).length, 2, 'erneute Korrektur verdoppelt nichts');
  assert.throws(() => u.dienst.korrigieren(j.id, { ergebnis: 'laeuft' }), /Ergebnis/);
  assert.throws(() => u.dienst.korrigieren(j.id, { platten: -1 }), /Platten/);
  u.stop();
});

test('korrigieren „unbekannt" → fertig bucht, bestätigen setzt geprueft', () => {
  const u = umgebung();
  const basis = { datei: 'Schiene_1x_PETG.gcode.3mf', jobKennung: KENNUNG() };
  u.senden('p2s-1', zustand('p2s-1', 'druckt', { ...basis, prozent: 99, restMin: 1 }));
  u.warte(1);
  u.senden('p2s-1', zustand('p2s-1', 'bereit', basis));
  u.warte(3);
  u.takt();
  const [j] = u.jobs();
  assert.strictEqual(j.ergebnis, 'unbekannt');
  assert.strictEqual(j.geprueft, 0);
  assert.strictEqual(u.lager().length, 0);
  assert.strictEqual(u.dienst.bestaetigen(j.id).geprueft, 1);
  u.dienst.korrigieren(j.id, { ergebnis: 'fertig' });
  assert.deepStrictEqual(u.lager(j.id).map((l) => l.menge), [1]);
  u.stop();
});

test('zuordnen lernt das Muster und bucht genau einmal (auch rückwirkend für Gleichnamige)', () => {
  const u = umgebung();
  const a = druck(u, 'p2s-1', { datei: 'Neues_Teil_v2.gcode.3mf' });
  const b = druck(u, 'p2s-1', { datei: 'neues-teil v2.3mf' });
  assert.strictEqual(a.druckdatei_id, null);
  assert.strictEqual(a.platten_ist, null);
  assert.strictEqual(u.lager().length, 0);

  const erg = u.dienst.zuordnen(a.id, u.katalog.dateien.neu, { lernen: true });
  assert.strictEqual(erg.gelernt, true);
  assert.strictEqual(erg.job.druckdatei_id, u.katalog.dateien.neu);
  assert.strictEqual(erg.job.platten_ist, 1);
  assert.strictEqual(erg.job.gramm_ist, 10);
  assert.deepStrictEqual(erg.weitere.map((j) => j.id), [b.id]);
  assert.deepStrictEqual(u.lager(a.id).map((l) => l.menge), [3]);
  assert.deepStrictEqual(u.lager(b.id).map((l) => l.menge), [3]);
  const muster = u.db.prepare('SELECT muster FROM druckdatei WHERE id = ?').get(u.katalog.dateien.neu).muster;
  assert.deepStrictEqual(muster.split('\n'), ['/^gibtesnicht$/', 'neues teil v2']);

  const nochmal = u.dienst.zuordnen(a.id, u.katalog.dateien.neu, { lernen: true });
  assert.strictEqual(nochmal.gelernt, false);
  assert.deepStrictEqual(u.lager(a.id).map((l) => l.menge), [3], 'idempotent');
  assert.strictEqual(u.db.prepare('SELECT muster FROM druckdatei WHERE id = ?').get(u.katalog.dateien.neu).muster, muster);

  // künftige Drucke werden automatisch zugeordnet
  const c = druck(u, 'p2s-1', { datei: 'NEUES_TEIL_V2_plate_1.gcode' });
  assert.strictEqual(c.druckdatei_id, u.katalog.dateien.neu);
  assert.deepStrictEqual(u.lager(c.id).map((l) => l.menge), [3]);
  u.stop();
});

test('Druck mit einem Namen, den nur eine Druckdatei eines anderen Modells kennt: nicht zugeordnet, nichts gebucht, steht unter „Nicht zugeordnet"', () => {
  const u = umgebung();
  const datei = 'Klammer_16er_4x.gcode.flow.3mf'; // im Test-Katalog nur für A1 (PrintFlow, 4 Platten × 20)
  const p2s = druck(u, 'p2s-1', { datei });
  assert.deepStrictEqual([p2s.druckdatei_id, p2s.platten_ist, u.lager(p2s.id)], [null, null, []], 'kein Rückfall auf die A1-Druckdatei');
  const a1 = druck(u, 'a1-1', { datei });
  assert.deepStrictEqual([a1.druckdatei_id, u.lager(a1.id).map((l) => l.menge)], [u.katalog.dateien.klammer, [80]]);
  const html = seiteProtokoll({ db: u.db, config: {} }, {}, { jetzt: u.uhr });
  const abschnitt = (/<section class="abschnitt" id="zuordnen">[\s\S]*?<\/section>/.exec(html) || [''])[0];
  assert.ok(abschnitt.includes(`action="/protokoll/${p2s.id}/zuordnen"`) && !abschnitt.includes(`action="/protokoll/${a1.id}/zuordnen"`), abschnitt);
  assert.ok(html.includes('Dieser Dateiname führt bei P2S heute zu keiner Druckdatei.'));
  u.stop();
});

test('Druckauftrag: Verknüpfung beim Start, fertig schließt, Fehlschlag setzt zurück', () => {
  const u = umgebung();
  const neu = u.db.prepare(`INSERT INTO druckauftrag (druckdatei_id, platten, status, drucker_id, erstellt, gestartet)
    VALUES (?, 1, 'gestartet', ?, ?, ?)`);
  const a1 = Number(neu.run(u.katalog.dateien.schiene, 'p2s-1', u.uhr, u.uhr).lastInsertRowid);
  const j1 = druck(u, 'p2s-1');
  assert.strictEqual(j1.auftrag_id, a1);
  const auf1 = u.db.prepare('SELECT * FROM druckauftrag WHERE id = ?').get(a1);
  assert.strictEqual(auf1.status, 'fertig');
  assert.strictEqual(auf1.job_id, j1.id);
  assert.strictEqual(auf1.beendet, j1.ende);

  const a2 = Number(neu.run(u.katalog.dateien.schiene, 'p2s-1', u.uhr, u.uhr).lastInsertRowid);
  const j2 = druck(u, 'p2s-1', { ende: 'fehler', fehler: [{ code: '0300_4001' }] });
  assert.strictEqual(j2.ergebnis, 'fehlgeschlagen');
  assert.strictEqual(j2.auftrag_id, a2);
  const auf2 = u.db.prepare('SELECT * FROM druckauftrag WHERE id = ?').get(a2);
  assert.deepStrictEqual([auf2.status, auf2.drucker_id, auf2.job_id], ['geplant', null, null]);

  // Auftrag eines anderen Druckers bleibt unberührt
  const a3 = Number(neu.run(u.katalog.dateien.schiene, 'a1-1', u.uhr, u.uhr).lastInsertRowid);
  const j3 = druck(u, 'p2s-1');
  assert.strictEqual(j3.auftrag_id, null);
  assert.strictEqual(u.db.prepare('SELECT status FROM druckauftrag WHERE id = ?').get(a3).status, 'gestartet');

  // unbekannter Dateiname, aber Auftrag vorhanden → Druckdatei aus dem Auftrag, bitte prüfen
  const a4 = Number(neu.run(u.katalog.dateien.klemme, 'p2s-1', u.uhr, u.uhr).lastInsertRowid);
  const j4 = druck(u, 'p2s-1', { datei: 'irgendwas.3mf' });
  assert.strictEqual(j4.auftrag_id, a4);
  assert.strictEqual(j4.druckdatei_id, u.katalog.dateien.klemme);
  assert.strictEqual(j4.geprueft, 0);
  assert.strictEqual(u.lager(j4.id).length, 2);

  // Auftrag für eine andere Druckdatei wird nicht an einen erkannten Druck gehängt
  const a5 = Number(neu.run(u.katalog.dateien.klemme, 'p2s-1', u.uhr, u.uhr).lastInsertRowid);
  const j5 = druck(u, 'p2s-1'); // Schiene
  assert.strictEqual(j5.auftrag_id, null);
  assert.strictEqual(u.db.prepare('SELECT status FROM druckauftrag WHERE id = ?').get(a5).status, 'gestartet');
  u.db.prepare("UPDATE druckauftrag SET status = 'verworfen' WHERE id = ?").run(a5);

  // erst nach Druckbeginn als „gestartet" markiert → beim Abschluss verknüpft (Druckdatei passt)
  const basis = { datei: 'Schiene_1x_PETG.gcode.3mf', jobKennung: KENNUNG(u.uhr / 1000) };
  u.senden('p2s-1', zustand('p2s-1', 'druckt', { ...basis, prozent: 10, restMin: 100 }));
  u.warte(30);
  const a6 = Number(neu.run(u.katalog.dateien.schiene, 'p2s-1', u.uhr, u.uhr).lastInsertRowid);
  u.warte(30);
  u.senden('p2s-1', zustand('p2s-1', 'fertig', { ...basis, prozent: 100 }));
  const j6 = u.jobs('p2s-1').pop();
  assert.strictEqual(j6.auftrag_id, a6);
  assert.strictEqual(u.db.prepare('SELECT status FROM druckauftrag WHERE id = ?').get(a6).status, 'fertig');
  u.stop();
});

test('Zwischenstände werden höchstens alle 60 s geschrieben, beim Stopp immer', () => {
  const u = umgebung();
  const basis = { datei: 'Schiene_1x_PETG.gcode.3mf', jobKennung: KENNUNG() };
  const dbProzent = () => u.db.prepare("SELECT prozent_max FROM job WHERE ergebnis = 'laeuft'").get().prozent_max;
  u.senden('p2s-1', zustand('p2s-1', 'druckt', { ...basis, prozent: 10, restMin: 90 }));
  assert.strictEqual(dbProzent(), 10);
  u.warte(0.25);
  u.senden('p2s-1', zustand('p2s-1', 'druckt', { ...basis, prozent: 20, restMin: 80 }));
  assert.strictEqual(dbProzent(), 10, 'nicht sofort');
  u.warte(0.8);
  u.senden('p2s-1', zustand('p2s-1', 'druckt', { ...basis, prozent: 25, restMin: 75 }));
  assert.strictEqual(dbProzent(), 25, 'nach 60 s');
  u.warte(0.1);
  u.senden('p2s-1', zustand('p2s-1', 'druckt', { ...basis, prozent: 30, restMin: 70 }));
  assert.strictEqual(dbProzent(), 25);
  u.stop();
  assert.strictEqual(dbProzent(), 30, 'beim Stopp geschrieben');
});

test('Druck von Hand nachtragen (Ender ohne Live-Daten)', () => {
  const u = umgebung();
  const start = T0 - 12 * 60 * MINUTE;
  const job = u.dienst.nachtragen({ druckerId: 'e5m-1', druckdateiId: u.katalog.dateien.schiene, start, ergebnis: 'fertig' });
  assert.strictEqual(job.fingerabdruck_art, 'manuell');
  assert.strictEqual(job.start_quelle, 'manuell');
  assert.strictEqual(job.ende, start + 480 * MINUTE, 'Ende aus Katalog');
  assert.strictEqual(job.datei, 'Schiene 1x PETG');
  assert.strictEqual(job.platten_ist, 1);
  assert.strictEqual(job.gramm_ist, 150);
  assert.strictEqual(job.geprueft, 1);
  assert.deepStrictEqual(u.lager(job.id).map((l) => l.menge), [1]);
  assert.deepStrictEqual(u.ereignisse.map((e) => [e.art, e.info && e.info.grund]), [['abgeschlossen', 'manuell']]);

  const fehl = u.dienst.nachtragen({ druckerId: 'e5m-1', datei: 'Klemme_40_2er.gcode', start, ende: start + MINUTE, ergebnis: 'fehlgeschlagen', gramm: 12 });
  assert.strictEqual(fehl.druckdatei_id, u.katalog.dateien.klemme, 'Dateiname wird zugeordnet');
  assert.strictEqual(fehl.platten_ist, 0);
  assert.strictEqual(fehl.gramm_ist, 12);
  assert.strictEqual(fehl.gramm_quelle, 'manuell');
  assert.strictEqual(u.lager(fehl.id).length, 0);

  assert.throws(() => u.dienst.nachtragen({ druckerId: 'gibtsnicht', datei: 'x', start }), /Drucker/);
  assert.throws(() => u.dienst.nachtragen({ druckerId: 'e5m-1', datei: 'x', start, ende: start - 1 }), /vor dem Start/);
  assert.throws(() => u.dienst.nachtragen({ druckerId: 'e5m-1', start, ende: start + 1 }), /Datei/);
  assert.throws(() => u.dienst.nachtragen({ druckerId: 'e5m-1', datei: 'unbekannt.gcode', start }), /Ende/);
  u.stop();
});

test('Rechenregeln: Platten und Gramm', () => {
  const einzel = { platten: 1, gramm_platte: 100 };
  const flow = { platten: 11, gramm_platte: 40 };
  assert.deepStrictEqual(plattenBerechnen('fertig', flow, 30), { platten_ist: 11, platten_quelle: 'datei', pruefen: false });
  assert.deepStrictEqual(plattenBerechnen('abgebrochen', flow, 30), { platten_ist: 3, platten_quelle: 'schaetzung', pruefen: true });
  assert.deepStrictEqual(plattenBerechnen('fehlgeschlagen', einzel, 99), { platten_ist: 0, platten_quelle: 'datei', pruefen: false });
  assert.deepStrictEqual(plattenBerechnen('fertig', null, 100), { platten_ist: null, platten_quelle: null, pruefen: false });
  assert.deepStrictEqual(grammBerechnen({ ergebnis: 'fertig', datei: flow, plattenIst: 11, prozentMax: 100 }), { gramm_ist: 440, gramm_quelle: 'katalog' });
  assert.deepStrictEqual(grammBerechnen({ ergebnis: 'fehlgeschlagen', datei: einzel, plattenIst: 0, prozentMax: 25 }), { gramm_ist: 25, gramm_quelle: 'katalog' });
  const mm = grammBerechnen({ ergebnis: 'fertig', datei: einzel, plattenIst: 1, prozentMax: 100, filamentMm: 10000, dichte: 1.24 });
  assert.deepStrictEqual(mm, { gramm_ist: 29.8, gramm_quelle: 'drucker' }); // 10 m × π × 0,875² × 1,24
});

test('Zeitzone: datetime-local ↔ ms (Sommer- und Winterzeit)', () => {
  assert.strictEqual(lokalZuMs('2026-09-29T10:30', 'Europe/Berlin'), Date.UTC(2026, 8, 29, 8, 30));
  assert.strictEqual(lokalZuMs('2026-01-15T10:00', 'Europe/Berlin'), Date.UTC(2026, 0, 15, 9, 0));
  assert.strictEqual(lokalZuMs('kaputt', 'Europe/Berlin'), null);
  assert.strictEqual(msZuLokal(Date.UTC(2026, 8, 29, 8, 30), 'Europe/Berlin'), '2026-09-29T10:30');
});

// ---- Seite /protokoll über HTTP ----

async function mitServer(u, fn) {
  const app = express();
  app.use(express.urlencoded({ extended: false }));
  routen(app, { db: u.db, dienste: { jobs: u.dienst }, config: { ZEITZONE: 'Europe/Berlin' }, log: console });
  const server = await new Promise((ok) => { const s = app.listen(0, '127.0.0.1', () => ok(s)); });
  const basis = `http://127.0.0.1:${server.address().port}`;
  try {
    await fn(basis);
  } finally {
    await new Promise((ok) => server.close(ok));
  }
}

const formular = (daten) => ({
  method: 'POST', redirect: 'manual',
  headers: { 'content-type': 'application/x-www-form-urlencoded' },
  body: new URLSearchParams(daten).toString(),
});

test('Seite /protokoll: Anzeige, Escaping, Bestätigen, Zuordnen, Nachtragen', async () => {
  const u = umgebung();
  u.uhr = Date.now() - 5 * 60 * MINUTE; // Seite filtert relativ zur echten Uhr
  const boese = druck(u, 'p2s-1', { datei: '<script>alert(1)</script>.3mf' });
  const fehl = druck(u, 'p2s-1', { ende: 'fehler', fehler: [{ code: '0300_4001' }] });
  u.senden('p2s-1', zustand('p2s-1', 'druckt', { datei: 'Schiene_1x_PETG.gcode.3mf', jobKennung: KENNUNG(u.uhr / 1000), prozent: 99, restMin: 1 }));
  u.senden('p2s-1', zustand('p2s-1', 'bereit', { datei: null }));
  u.warte(3);
  u.takt();
  const unbekannt = u.jobs().find((j) => j.ergebnis === 'unbekannt');
  assert.ok(unbekannt);

  await mitServer(u, async (basis) => {
    let r = await fetch(`${basis}/protokoll`);
    assert.strictEqual(r.status, 200);
    let html = await r.text();
    assert.ok(!html.includes('<script>alert(1)</script>'), 'Dateiname escapt');
    assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;.3mf'));
    assert.match(html, /<tr class="pruefen">/);
    assert.match(html, /<tr class="fehler">/);
    assert.ok(html.includes('Nicht zugeordnet'));
    // eigenes Formular im Abschnitt „Nicht zugeordnet" (jede Tabellenzeile hat außerdem „Druckdatei ändern")
    const abschnitt = (/<section class="abschnitt" id="zuordnen">[\s\S]*?<\/section>/.exec(html) || [''])[0];
    assert.ok(abschnitt.includes(`action="/protokoll/${boese.id}/zuordnen"`) && abschnitt.includes('> Muster lernen</label>')
      && abschnitt.includes('>Zuordnen</button>'), abschnitt);
    assert.ok(html.includes('Druck nachtragen'));
    assert.ok(html.includes('<a href="/protokoll" class="nav unten" aria-current="page">'), 'PROTOKOLL ist der aktuelle Bereich');

    r = await fetch(`${basis}/protokoll?pruefen=1&tage=30&drucker=p2s-1`);
    html = await r.text();
    // Zahlen-Streifen: genau ein Druck im Filter (bitte prüfen, 30 Tage, P2S-1)
    assert.ok(html.includes('<b>1</b> <span class="zf-text">Druck</span>'), 'nur bitte prüfen');
    void fehl;

    r = await fetch(`${basis}/protokoll/${unbekannt.id}/bestaetigen`, formular({ zurueck: '/protokoll?tage=30' }));
    assert.strictEqual(r.status, 302);
    assert.match(r.headers.get('location'), /^\/protokoll\?tage=30&m=Best/);
    assert.strictEqual(u.db.prepare('SELECT geprueft FROM job WHERE id = ?').get(unbekannt.id).geprueft, 1);

    r = await fetch(`${basis}/protokoll/${boese.id}/zuordnen`, formular({ druckdatei_id: String(u.katalog.dateien.neu), lernen: '1', zurueck: 'https://boese.de' }));
    assert.strictEqual(r.status, 302);
    assert.match(r.headers.get('location'), /^\/protokoll\?m=Zugeordnet/);
    assert.strictEqual(u.lager(boese.id).length, 1);

    r = await fetch(`${basis}/protokoll/nachtragen`, formular({
      drucker_id: 'e5m-1', druckdatei_id: String(u.katalog.dateien.schiene), datei: '',
      start: msZuLokal(Date.now() - 12 * 60 * MINUTE, 'Europe/Berlin'), ende: '', ergebnis: 'fertig', platten: '', gramm: '',
    }));
    assert.strictEqual(r.status, 302);
    assert.match(r.headers.get('location'), /m=Druck%20nachgetragen/);
    assert.strictEqual(u.jobs('e5m-1').length, 1);

    r = await fetch(`${basis}/protokoll/nachtragen`, formular({ drucker_id: 'e5m-1', datei: 'x', start: '' }));
    assert.match(r.headers.get('location'), /\?f=Bitte%20den%20Start/);

    r = await fetch(`${basis}/protokoll/abc/bestaetigen`, formular({}));
    assert.match(r.headers.get('location'), /\?f=/);
  });
  u.stop();
});
