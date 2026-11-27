// Protokoll „Druckdatei ändern": falsch zugeordnete Drucke umbuchen – auf Wunsch alle
// gleichnamigen der bisherigen Druckdatei. Beispiel: der P2S druckt 1 Dose
// je Platte, der A2L mit eigener Datei 2; die A2L-Drucke waren auf „Dose 30x20" gelernt.
// Laufende Drucke buchen beim Druckende nach der neuen Druckdatei; gleiche Druckdatei bucht nichts neu.
const test = require('node:test');
const assert = require('node:assert');
const { testDb, DRUCKER, stillesLog } = require('./helfer/testDb');
const { umgebung, zustand, MINUTE } = require('./helfer/jobsHelfer');
const { miniApp, weiter } = require('./helfer/miniApp');
const filament = require('../src/filament');
const spulen = require('../src/filament/spulen');
const lager = require('../src/plan/lager');
const plan = require('../src/plan');
const zuordnung = require('../src/katalog/zuordnung');
const kachelDaten = require('../src/web/kachelDaten');
const { routen, seiteProtokoll } = require('../src/web/seiten/protokoll');

const A2L_DATEI = 'A2L-Schiene_Korb30x20.3mf';
const P2S_DATEI = 'Schiene_Korb30x20.3mf';
const MIT_A2L = [...DRUCKER, { id: 'a2l-1', name: 'A2L', modell: 'A2L', adapter: 'bambu', seriennummer: 'SN-A2L-1', kamera: 'keine', printflow: 0 }];
const BESTAETIGEN = 'data-bestaetigen="Druckdatei ändern? Lager und Filament der betroffenen Drucke werden neu gebucht."';

// Katalog: „Dose 30x20" (1 Dose je Platte) kennt schon das A2L-Muster,
// „Dose A2L" (2 Dosen je Platte, nur A2L) ist neu und hat noch keins.
// Je Drucker eine Rolle; der Filament-Dienst bucht den Verbrauch wie sonst auch.
function dosen() {
  const u = umgebung({ db: testDb({ drucker: MIT_A2L }), katalog: false });
  const { db } = u;
  const teil = Number(db.prepare("INSERT INTO teil (name, material) VALUES ('Dose', 'PETG')").run().lastInsertRowid);
  const datei = db.prepare(`INSERT INTO druckdatei (name, muster, platten, minuten_platte, gramm_platte, material, modelle)
    VALUES (?, ?, 1, ?, ?, 'PETG', ?)`);
  const w24 = Number(datei.run('Dose 30x20', 'a2l schiene korb30x20\nschiene korb30x20', 360, 250, null).lastInsertRowid);
  const wA2L = Number(datei.run('Dose A2L', '', 360, 500, 'A2L').lastInsertRowid);
  const dt = db.prepare('INSERT INTO druckdatei_teil (druckdatei_id, teil_id, stueck_platte) VALUES (?, ?, ?)');
  dt.run(w24, teil, 1);
  dt.run(wA2L, teil, 2);
  const rolle = {};
  for (const id of ['a2l-1', 'p2s-1']) {
    rolle[id] = spulen.anlegen(db, { material: 'PETG', netto_g: 5000, drucker_id: id, slot: 'ext' }, u.uhr - MINUTE);
  }
  const f = filament.erstellen({ db, dienste: { jobs: u.dienst }, manager: u.manager, log: stillesLog });
  return {
    u, db, teil, w24, wA2L, rolle,
    job: (id) => db.prepare('SELECT * FROM job WHERE id = ?').get(id),
    lagerMengen: (jobId) => u.lager(jobId).map((l) => l.menge),
    spulenGramm: (jobId) => db.prepare('SELECT spule_id, gramm FROM spulenbuchung WHERE job_id = ? ORDER BY id').all(jobId),
    stop: () => { f.stop(); u.stop(); },
  };
}

// Druck über die Erkennung wie am echten Drucker: druckt → fertig (ohne fertig: läuft weiter)
function druck(u, id, datei, { fertig = true } = {}) {
  const basis = { datei, jobKennung: { startZeit: Math.floor(u.uhr / 1000) + 60, taskId: null, moonrakerJobId: null } };
  u.senden(id, zustand(id, 'druckt', { ...basis, prozent: 10, restMin: 400 }));
  if (fertig) {
    u.warte(420);
    u.senden(id, zustand(id, 'fertig', { ...basis, prozent: 100 }));
    u.warte(5);
  }
  const job = u.jobs(id).pop();
  return { ...job, basis };
}

// Derselbe Dateiname auch an anderen Modellen gedruckt (direkt in der DB): an: [[drucker_id, druckdatei_id], …].
// Nur Modelle mit solchen Drucken schützt lernen() davor, dass der Name für sie umgelenkt wird.
function auchGedruckt(w, datei, an) {
  const einf = w.db.prepare(`INSERT INTO job (drucker_id, fingerabdruck, datei, start, ende, ergebnis, druckdatei_id)
    VALUES (?, ?, ?, ?, ?, 'fertig', ?)`);
  for (const [drucker, druckdatei] of an) {
    einf.run(drucker, `auch-${drucker}`, datei, w.u.uhr - 3000 * MINUTE, w.u.uhr - 2900 * MINUTE, druckdatei);
  }
}

// Formular „Druckdatei ändern" über die Routen abschicken: fn(senden), senden(id, felder) → { status, pfad, m, f }
async function mitFormular(w, fn) {
  const app = await miniApp(routen, { db: w.db, dienste: { jobs: w.u.dienst }, config: { ZEITZONE: 'Europe/Berlin' } });
  try {
    await fn(async (id, felder) => weiter(await app.post(`/protokoll/${id}/zuordnen`, felder)));
  } finally {
    await app.stop();
  }
}

test('A2L: ein Druck mit „alle" umgebucht → alle A2L-Drucke zählen 2 Dosen, P2S bleibt bei 1', () => {
  const w = dosen();
  const { u, db } = w;
  const a2l = [druck(u, 'a2l-1', A2L_DATEI), druck(u, 'a2l-1', A2L_DATEI), druck(u, 'a2l-1', A2L_DATEI)];
  const p2s = druck(u, 'p2s-1', P2S_DATEI);
  // Ausgangslage: alles zählt als „Dose 30x20" – je 1 Dose, 250 g aus dem Katalog, Rolle −250 g
  for (const j of [...a2l, p2s]) {
    assert.deepStrictEqual([j.ergebnis, j.druckdatei_id, j.platten_ist, j.gramm_ist, j.gramm_quelle], ['fertig', w.w24, 1, 250, 'katalog']);
    assert.deepStrictEqual(w.lagerMengen(j.id), [1]);
    assert.deepStrictEqual(w.spulenGramm(j.id), [{ spule_id: w.rolle[j.drucker_id], gramm: -250 }]);
  }
  assert.strictEqual(lager.bestandTeil(db, w.teil), 4);
  const p2sVorher = w.job(p2s.id);
  u.ereignisse.length = 0;

  const erg = u.dienst.zuordnen(a2l[1].id, w.wA2L, { lernen: true, alleGleichen: true });
  assert.deepStrictEqual(erg.alt, { id: w.w24, name: 'Dose 30x20' });
  assert.deepStrictEqual(erg.neu, { id: w.wA2L, name: 'Dose A2L' });
  assert.deepStrictEqual([erg.unveraendert, erg.gelernt], [false, true]);
  assert.deepStrictEqual(erg.weitere.map((j) => j.id), [a2l[0].id, a2l[2].id]);
  for (const j of a2l) {
    const neu = w.job(j.id);
    assert.deepStrictEqual([neu.druckdatei_id, neu.platten_ist, neu.gramm_ist, neu.gramm_quelle], [w.wA2L, 1, 500, 'katalog']);
    assert.deepStrictEqual(w.lagerMengen(j.id), [2], 'Lager neu: 2 Dosen je Druck');
    assert.deepStrictEqual(w.spulenGramm(j.id), [{ spule_id: w.rolle['a2l-1'], gramm: -500 }], 'dieselbe Rolle, neuer Verbrauch, nichts doppelt');
  }
  // der P2S-Druck (anderer Dateiname) bleibt, wie er war
  assert.deepStrictEqual(w.job(p2s.id), p2sVorher);
  assert.deepStrictEqual(w.lagerMengen(p2s.id), [1]);
  assert.deepStrictEqual(w.spulenGramm(p2s.id), [{ spule_id: w.rolle['p2s-1'], gramm: -250 }]);
  assert.strictEqual(lager.bestandTeil(db, w.teil), 3 * 2 + 1);
  assert.strictEqual(spulen.spule(db, w.rolle['a2l-1']).rest_g, 5000 - 3 * 500);
  assert.strictEqual(spulen.spule(db, w.rolle['p2s-1']).rest_g, 5000 - 250);
  // Filament- und Plan-Dienst erfahren von jedem umgebuchten Druck genau einmal
  assert.deepStrictEqual(u.ereignisse.map((e) => [e.art, e.job.id, e.info.grund]),
    [a2l[1], a2l[0], a2l[2]].map((j) => ['abgeschlossen', j.id, 'zuordnung']));

  // Muster gelernt: A2L-Datei → „Dose A2L", P2S-Datei weiter → „Dose 30x20"
  assert.strictEqual(zuordnung.finden(db, A2L_DATEI, { modell: 'A2L' }).name, 'Dose A2L');
  assert.strictEqual(zuordnung.finden(db, P2S_DATEI, { modell: 'P2S' }).name, 'Dose 30x20');
  const naechster = druck(u, 'a2l-1', A2L_DATEI);
  assert.deepStrictEqual([naechster.druckdatei_id, naechster.gramm_ist], [w.wA2L, 500]);
  assert.deepStrictEqual(w.lagerMengen(naechster.id), [2]);
  w.stop();
});

test('„alle" nimmt nur Drucke der bisherigen Druckdatei mit; dritte Druckdatei bleibt, nicht zugeordnete kommen genau einmal mit', () => {
  const w = dosen();
  const { u, db } = w;
  const w3 = Number(db.prepare(`INSERT INTO druckdatei (name, muster, platten, minuten_platte, gramm_platte, material, modelle)
    VALUES ('Dose 3er Probe', '', 1, 540, 750, 'PETG', 'A2L')`).run().lastInsertRowid);
  db.prepare('INSERT INTO druckdatei_teil (druckdatei_id, teil_id, stueck_platte) VALUES (?, ?, 3)').run(w3, w.teil);
  const [a, b, c] = [druck(u, 'a2l-1', A2L_DATEI), druck(u, 'a2l-1', A2L_DATEI), druck(u, 'a2l-1', A2L_DATEI)];
  u.dienst.zuordnen(c.id, w3, { lernen: false }); // ein Probedruck von Hand auf die dritte Druckdatei
  // gedruckt, während „Dose 30x20" abgeschaltet war → nicht zugeordnet, nichts gebucht
  db.prepare('UPDATE druckdatei SET aktiv = 0 WHERE id = ?').run(w.w24);
  const d = druck(u, 'a2l-1', A2L_DATEI);
  db.prepare('UPDATE druckdatei SET aktiv = 1 WHERE id = ?').run(w.w24);
  assert.deepStrictEqual([d.druckdatei_id, w.lagerMengen(d.id), w.spulenGramm(d.id)], [null, [], []]);
  u.ereignisse.length = 0;

  const erg = u.dienst.zuordnen(a.id, w.wA2L, { lernen: true, alleGleichen: true });
  const ids = erg.weitere.map((j) => j.id);
  assert.deepStrictEqual([...ids].sort((x, y) => x - y), [b.id, d.id], 'b über „alle", d über Lernen');
  assert.strictEqual(new Set(ids).size, ids.length, 'kein Druck doppelt');
  assert.deepStrictEqual(u.ereignisse.map((e) => e.job.id).sort((x, y) => x - y), [a.id, b.id, d.id], 'je Druck ein Ereignis');
  for (const j of [a, b, d]) {
    assert.strictEqual(w.job(j.id).druckdatei_id, w.wA2L);
    assert.deepStrictEqual(w.lagerMengen(j.id), [2]);
    assert.deepStrictEqual(w.spulenGramm(j.id).map((s) => s.gramm), [-500], 'd bucht der Filament-Dienst erstmals, a/b werden angepasst');
  }
  // gleichnamiger Druck auf der dritten Druckdatei: unberührt
  assert.deepStrictEqual([w.job(c.id).druckdatei_id, w.job(c.id).gramm_ist], [w3, 750]);
  assert.deepStrictEqual(w.lagerMengen(c.id), [3]);
  assert.deepStrictEqual(w.spulenGramm(c.id).map((s) => s.gramm), [-750]);
  w.stop();
});

test('ohne „alle" wechselt nur der gewählte Druck; die anderen zählen weiter als „Dose 30x20"', () => {
  const w = dosen();
  const { u, db } = w;
  const a2l = [druck(u, 'a2l-1', A2L_DATEI), druck(u, 'a2l-1', A2L_DATEI), druck(u, 'a2l-1', A2L_DATEI)];
  const erg = u.dienst.zuordnen(a2l[0].id, w.wA2L, { lernen: true });
  assert.deepStrictEqual([erg.alt, erg.weitere, erg.gelernt], [{ id: w.w24, name: 'Dose 30x20' }, [], true]);
  assert.deepStrictEqual([w.job(a2l[0].id).druckdatei_id, w.job(a2l[0].id).gramm_ist], [w.wA2L, 500]);
  assert.deepStrictEqual(w.lagerMengen(a2l[0].id), [2]);
  assert.deepStrictEqual(w.spulenGramm(a2l[0].id).map((s) => s.gramm), [-500]);
  for (const j of a2l.slice(1)) {
    assert.deepStrictEqual([w.job(j.id).druckdatei_id, w.job(j.id).gramm_ist], [w.w24, 250]);
    assert.deepStrictEqual(w.lagerMengen(j.id), [1]);
    assert.deepStrictEqual(w.spulenGramm(j.id).map((s) => s.gramm), [-250]);
  }
  assert.strictEqual(lager.bestandTeil(db, w.teil), 2 + 1 + 1);
  // gelernt ist trotzdem: der nächste A2L-Druck zählt 2 Dosen
  assert.strictEqual(zuordnung.finden(db, A2L_DATEI, { modell: 'A2L' }).id, w.wA2L);
  w.stop();
});

test('laufender Druck: neue Druckdatei sofort, gebucht wird beim Druckende nach der neuen', () => {
  const w = dosen();
  const { u } = w;
  const frueher = druck(u, 'a2l-1', A2L_DATEI);
  const laufend = druck(u, 'a2l-1', A2L_DATEI, { fertig: false });
  assert.deepStrictEqual([laufend.ergebnis, laufend.druckdatei_id], ['laeuft', w.w24]);
  u.ereignisse.length = 0;

  const erg = u.dienst.zuordnen(laufend.id, w.wA2L, { lernen: true, alleGleichen: true });
  assert.deepStrictEqual([erg.job.ergebnis, erg.job.druckdatei_id, erg.job.platten_ist], ['laeuft', w.wA2L, null]);
  assert.deepStrictEqual(erg.weitere.map((j) => j.id), [frueher.id], 'der frühere Druck kommt mit „alle" mit');
  assert.deepStrictEqual(w.lagerMengen(laufend.id), [], 'laufend: noch nichts gebucht');
  assert.deepStrictEqual(w.lagerMengen(frueher.id), [2], 'abgeschlossen: sofort neu gebucht');
  assert.deepStrictEqual(u.ereignisse.map((e) => e.job.id), [frueher.id], 'kein Abschluss-Ereignis für den laufenden Druck');
  assert.strictEqual(u.dienst.offeneJobs().length, 1, 'der Druck bleibt offen');

  u.warte(420);
  u.senden('a2l-1', zustand('a2l-1', 'fertig', { ...laufend.basis, prozent: 100 }));
  const ende = w.job(laufend.id);
  assert.deepStrictEqual([ende.ergebnis, ende.druckdatei_id, ende.platten_ist, ende.gramm_ist], ['fertig', w.wA2L, 1, 500]);
  assert.deepStrictEqual(w.lagerMengen(laufend.id), [2]);
  assert.deepStrictEqual(w.spulenGramm(laufend.id), [{ spule_id: w.rolle['a2l-1'], gramm: -500 }]);
  assert.strictEqual(lager.bestandTeil(w.db, w.teil), 4);
  w.stop();
});

test('gleiche Druckdatei gewählt: nichts neu gebucht, kein Ereignis; Lernen darf das Muster nachholen', () => {
  const w = dosen();
  const { u, db } = w;
  const [a] = [druck(u, 'a2l-1', A2L_DATEI), druck(u, 'a2l-1', A2L_DATEI)];
  const stand = () => ({
    jobs: u.jobs(), lager: u.lager(), spulen: db.prepare('SELECT * FROM spulenbuchung ORDER BY id').all(),
    muster: db.prepare('SELECT id, muster FROM druckdatei ORDER BY id').all(),
  });
  const vorher = stand();
  u.ereignisse.length = 0;
  const erg = u.dienst.zuordnen(a.id, w.w24, { lernen: true, alleGleichen: true });
  assert.deepStrictEqual([erg.unveraendert, erg.gelernt, erg.weitere], [true, false, []]);
  assert.deepStrictEqual(erg.alt, erg.neu);
  assert.deepStrictEqual(stand(), vorher, 'Jobs, Lager (gleiche Buchungen), Spulen und Muster unverändert');
  assert.deepStrictEqual(u.ereignisse, []);

  // von Hand (ohne Lernen) umgelegt, Muster noch bei „Dose 30x20" → gleiche Wahl mit Lernen holt es nach
  u.dienst.zuordnen(a.id, w.wA2L, { lernen: false });
  const lagerVorher = u.lager();
  const nochmal = u.dienst.zuordnen(a.id, w.wA2L, { lernen: true });
  assert.deepStrictEqual([nochmal.unveraendert, nochmal.gelernt], [true, true]);
  assert.deepStrictEqual(u.lager(), lagerVorher, 'nichts neu gebucht');
  assert.strictEqual(zuordnung.finden(db, A2L_DATEI, { modell: 'A2L' }).id, w.wA2L);
  w.stop();
});

test('Ender-5 Max: 9 Klemmen statt 4 – Gramm von Hand/vom Drucker bleiben, das Lager zählt neu', () => {
  const u = umgebung({ katalog: false });
  const { db } = u;
  const teil = Number(db.prepare("INSERT INTO teil (name, material) VALUES ('Klemme 40 mm', 'PETG')").run().lastInsertRowid);
  const datei = db.prepare(`INSERT INTO druckdatei (name, muster, platten, minuten_platte, gramm_platte, material, modelle)
    VALUES (?, ?, 1, ?, ?, 'PETG', ?)`);
  const vier = Number(datei.run('Klemme 40 mm 4er', 'base.stl petg 4h22m27s', 262, 120, null).lastInsertRowid);
  const neun = Number(datei.run('Klemme 40 mm 9er', '', 590, 270, 'ENDER5MAX').lastInsertRowid);
  db.prepare('INSERT INTO druckdatei_teil (druckdatei_id, teil_id, stueck_platte) VALUES (?, ?, ?), (?, ?, ?)').run(vier, teil, 4, neun, teil, 9);
  const start = u.uhr - 24 * 60 * MINUTE;
  const ender = (s, gramm) => u.dienst.nachtragen({
    druckerId: 'e5m-1', datei: 'base.stl_PETG_4h22m27s.gcode', start: s, ende: s + 263 * MINUTE, ergebnis: 'fertig', gramm,
  });
  const [a, b] = [ender(start, 265.4), ender(start + 300 * MINUTE, 266.1)];
  assert.deepStrictEqual([a.druckdatei_id, b.druckdatei_id, a.gramm_quelle], [vier, vier, 'manuell']);
  assert.strictEqual(lager.bestandTeil(db, teil), 8);

  const erg = u.dienst.zuordnen(b.id, neun, { lernen: true, alleGleichen: true });
  assert.deepStrictEqual(erg.weitere.map((j) => j.id), [a.id]);
  for (const [j, gramm] of [[a, 265.4], [b, 266.1]]) {
    const neu = db.prepare('SELECT druckdatei_id, gramm_ist, gramm_quelle FROM job WHERE id = ?').get(j.id);
    assert.deepStrictEqual(neu, { druckdatei_id: neun, gramm_ist: gramm, gramm_quelle: 'manuell' }, 'Gramm von Hand bleiben');
    assert.deepStrictEqual(u.lager(j.id).map((l) => l.menge), [9]);
  }
  assert.strictEqual(lager.bestandTeil(db, teil), 18);
  u.stop();
});

test('zuordnen: Konflikt beim Lernen nimmt keine nicht zugeordneten Gleichnamigen mit', () => {
  const w = dosen();
  const { u, db } = w;
  // gedruckt, während die allgemeine Druckdatei abgeschaltet war → nicht zugeordnet, nichts gebucht
  db.prepare('UPDATE druckdatei SET aktiv = 0 WHERE id = ?').run(w.w24);
  const offen = druck(u, 'p2s-1', P2S_DATEI);
  db.prepare('UPDATE druckdatei SET aktiv = 1 WHERE id = ?').run(w.w24);
  const [a, b] = [druck(u, 'p2s-1', P2S_DATEI), druck(u, 'p2s-1', P2S_DATEI)];
  const muster = () => db.prepare('SELECT id, muster FROM druckdatei ORDER BY id').all();
  const musterVorher = muster();
  // von Hand auf die Druckdatei nur für A2L: der Druck selbst wechselt; Lernen, Mitnehmen und „alle" nicht
  const erg = u.dienst.zuordnen(a.id, w.wA2L, { lernen: true, alleGleichen: true });
  assert.deepStrictEqual([erg.gelernt, erg.konflikt, erg.auch, erg.weitere, erg.uebrig], [false, { grund: 'modell', modell: 'P2S' }, [], [], 1]);
  assert.deepStrictEqual([w.job(a.id).druckdatei_id, w.lagerMengen(a.id)], [w.wA2L, [2]]);
  assert.deepStrictEqual([w.job(offen.id).druckdatei_id, w.lagerMengen(offen.id)], [null, []], 'nicht zugeordneter Druck bleibt');
  assert.deepStrictEqual([w.job(b.id).druckdatei_id, w.lagerMengen(b.id)], [w.w24, [1]], '„alle": P2S-Druck bleibt');
  assert.deepStrictEqual(muster(), musterVorher, 'nichts gelernt');
  w.stop();
});

// ---- Seite ----

// Tabellenzeile eines Jobs (seine Formulare tragen die Job-Nummer im Ziel)
const zeileVon = (html, id) => (html.match(/<tr class="[^"]*">[\s\S]*?<\/tr>/g) || []).find((z) => z.includes(`action="/protokoll/${id}/`)) || '';
const auswahl = (zeile) => (/<select name="druckdatei_id" required>([\s\S]*?)<\/select>/.exec(zeile) || [])[1] || '';

test('Seite: „Druckdatei ändern" in jeder Zeile (auch laufend), aktuelle vorausgewählt, „alle" nur mit Druckdatei, alles escapt', () => {
  const w = dosen();
  const { u, db } = w;
  db.prepare('UPDATE druckdatei SET name = ? WHERE id = ?').run('Dose <b>"30x20"</b> & Co', w.w24);
  const fertig = druck(u, 'a2l-1', A2L_DATEI);
  const ohne = druck(u, 'p2s-1', 'Unbekannt.3mf');
  const inaktiv = druck(u, 'p2s-1', P2S_DATEI);
  u.dienst.zuordnen(inaktiv.id, w.wA2L, { lernen: false });
  const laufend = druck(u, 'a2l-1', A2L_DATEI, { fertig: false });
  const ohneName = Number(db.prepare(`INSERT INTO job (drucker_id, fingerabdruck, datei, start, ende, ergebnis, druckdatei_id)
    VALUES ('e5m-1', 'ohne-name', NULL, ?, ?, 'fertig', ?)`).run(u.uhr - 60 * MINUTE, u.uhr - 30 * MINUTE, w.w24).lastInsertRowid);
  db.prepare('UPDATE druckdatei SET aktiv = 0 WHERE id = ?').run(w.wA2L);
  const ctx = { db, config: { ZEITZONE: 'Europe/Berlin' } };
  const html = seiteProtokoll(ctx, {}, { jetzt: u.uhr });
  const NAME = 'Dose &lt;b&gt;&quot;30x20&quot;&lt;/b&gt; &amp; Co';
  assert.ok(!html.includes('<b>"30x20"</b>'), 'Name der Druckdatei escapt');

  // abgeschlossen und zugeordnet: Formular mit Rückfrage, aktuelle Druckdatei gewählt, „alle" mit ihrem Namen
  let z = zeileVon(html, fertig.id);
  assert.ok(z.includes('<summary class="klein">Druckdatei ändern</summary>') && z.includes('Korrigieren'));
  assert.ok(z.includes(`<form method="post" action="/protokoll/${fertig.id}/zuordnen"`) && z.includes(BESTAETIGEN));
  assert.ok(z.includes('<input type="hidden" name="zurueck" value="/protokoll">'));
  assert.ok(auswahl(z).startsWith('<option value="">– Druckdatei wählen –</option>'));
  assert.ok(auswahl(z).includes(`<option value="${w.w24}" selected>${NAME}</option>`));
  assert.strictEqual(auswahl(z).split(' selected').length, 2, 'genau eine Vorauswahl');
  assert.ok(!auswahl(z).includes('Dose A2L'), 'inaktive Druckdatei nicht in der Auswahl');
  assert.ok(z.includes('<input type="checkbox" name="lernen" value="1"> künftige Drucke mit diesem Dateinamen ebenso'), 'zugeordnet: nicht vorausgewählt');
  assert.ok(z.includes(`<span class="klein">Dieser Dateiname führt bei A2L heute zu „${NAME}".</span>`), 'wohin der Name heute führt');
  assert.ok(z.includes(`<input type="checkbox" name="alle" value="1"> auch frühere Drucke dieser Datei umbuchen, die bisher als „${NAME}" zählen (nur A2L)</label>`));
  assert.ok(z.includes('<button class="klein haupt" type="submit">Ändern</button>'));

  // laufend: bisher ohne Aktionen – jetzt mit „Druckdatei ändern", aber ohne Korrigieren
  z = zeileVon(html, laufend.id);
  assert.ok(z.includes('<td class="l aktionen-zelle">'), 'Aktionszelle nicht leer');
  assert.ok(z.includes('<summary class="klein">Druckdatei ändern</summary>') && !z.includes('Korrigieren'));
  assert.ok(auswahl(z).includes(`<option value="${w.w24}" selected>`) && z.includes('name="alle"') && z.includes(BESTAETIGEN));

  // nicht zugeordnet: „zuordnen", nichts vorausgewählt, kein „alle"
  z = zeileVon(html, ohne.id);
  assert.ok(z.includes('<summary class="klein">Druckdatei zuordnen</summary>'));
  assert.ok(!auswahl(z).includes(' selected') && z.includes('name="lernen"') && !z.includes('name="alle"'));
  assert.ok(z.includes('<input type="checkbox" name="lernen" value="1" checked> künftige Drucke'), 'nicht zugeordnet: vorausgewählt');
  assert.ok(z.includes('<span class="klein">Dieser Dateiname führt bei P2S heute zu keiner Druckdatei.</span>'));

  // Druckdatei inzwischen inaktiv: keine Vorauswahl, „alle" nennt sie trotzdem (und das Modell dieses Druckers)
  z = zeileVon(html, inaktiv.id);
  assert.ok(!auswahl(z).includes(' selected'));
  assert.ok(z.includes('die bisher als „Dose A2L" zählen (nur P2S)</label>'));

  // ohne Dateinamen: Lernen/„alle" wirken über den Namen → keine Häkchen
  z = zeileVon(html, ohneName);
  assert.ok(z.includes('<summary class="klein">Druckdatei ändern</summary>') && !z.includes('name="lernen"') && !z.includes('name="alle"'));
  w.stop();
});

test('Seite: keine Abfragen je Zeile; ohne aktive Druckdateien kein Formular', () => {
  const db = testDb({ drucker: MIT_A2L });
  const datei = Number(db.prepare("INSERT INTO druckdatei (name, muster) VALUES ('Teil', 'teil')").run().lastInsertRowid);
  const einf = db.prepare(`INSERT INTO job (drucker_id, fingerabdruck, datei, start, ende, ergebnis, druckdatei_id)
    VALUES (?, ?, 'Teil.3mf', ?, ?, 'fertig', ?)`);
  const jetzt = Date.UTC(2026, 9, 13, 10, 0);
  // zählt die vorbereiteten Abfragen beim Aufbau der Seite; hinweis(modell, ziel): Zeilen mit diesem Hinweis;
  // allgemein: Hinweise „führt bei P2S zu …" (Zeilen und Gruppen), vorausgewaehlt: vorausgewählte Lern-Häkchen
  const abfragen = () => {
    let n = 0;
    const prepare = db.prepare.bind(db);
    db.prepare = (...a) => { n += 1; return prepare(...a); };
    try {
      const html = seiteProtokoll({ db, config: {} }, {}, { jetzt });
      return {
        n, formulare: html.split('Druckdatei ändern</summary>').length - 1,
        hinweis: (modell, ziel) => html.split(`Dieser Dateiname führt bei ${modell} heute zu „${ziel}".`).length - 1,
        allgemein: html.split('Dieser Name führt bei P2S zu „Teil &lt;B&gt; &amp; Co" – allgemeiner Slicer-Name? Muster nur bewusst lernen.')
          .length - 1,
        vorausgewaehlt: html.split('name="lernen" value="1" checked>').length - 1,
      };
    } finally {
      delete db.prepare;
    }
  };
  einf.run('p2s-1', 'fp-1', jetzt - 2 * 3600000, jetzt - 3600000, datei);
  const eine = abfragen();
  for (let i = 2; i <= 40; i += 1) einf.run('p2s-1', `fp-${i}`, jetzt - (i + 1) * 3600000, jetzt - i * 3600000, datei);
  const viele = abfragen();
  assert.deepStrictEqual([eine.formulare, viele.formulare], [1, 40]);
  assert.deepStrictEqual([eine.hinweis('P2S', 'Teil'), viele.hinweis('P2S', 'Teil')], [1, 40], 'jede Zeile sagt, wohin der Name heute führt');
  assert.strictEqual(viele.n, eine.n, 'gleich viele Abfragen bei 1 und 40 Zeilen');
  // derselbe Dateiname am A2L: dort führt er zur eigenen A2L-Druckdatei – auch das ohne Abfrage je Zeile
  db.prepare("INSERT INTO druckdatei (name, muster, modelle) VALUES ('Teil A2L', 'teil', 'A2L')").run();
  for (let i = 41; i <= 45; i += 1) einf.run('a2l-1', `fp-${i}`, jetzt - (i + 1) * 3600000, jetzt - i * 3600000, datei);
  const gemischt = abfragen();
  assert.deepStrictEqual([gemischt.formulare, gemischt.hinweis('P2S', 'Teil'), gemischt.hinweis('A2L', 'Teil A2L')], [45, 40, 5]);
  assert.strictEqual(gemischt.n, eine.n, 'gleich viele Abfragen mit zwei Modellen');
  // nicht zugeordnet am A1, der Name führt nur bei P2S zu einer Druckdatei: kein Lern-Häkchen vorausgewählt, Hinweis
  // in jeder Zeile und in der Gruppe „Nicht zugeordnet" (escapt) – auch das ohne Abfrage je Zeile
  db.prepare("INSERT INTO druckdatei (name, muster, modelle) VALUES ('Teil <B> & Co', 'teil b', 'P2S')").run();
  const frei = db.prepare(`INSERT INTO job (drucker_id, fingerabdruck, datei, start, ende, ergebnis)
    VALUES ('a1-1', ?, 'Teil_B.3mf', ?, ?, 'fertig')`);
  for (let i = 46; i <= 50; i += 1) frei.run(`fp-${i}`, jetzt - (i + 1) * 3600000, jetzt - i * 3600000);
  const allgemein = abfragen();
  assert.deepStrictEqual([allgemein.allgemein, allgemein.vorausgewaehlt], [5 + 1, 0]);
  assert.strictEqual(allgemein.n, eine.n, 'gleich viele Abfragen mit nicht zugeordneten Zeilen');
  db.prepare('UPDATE druckdatei SET aktiv = 0').run();
  assert.strictEqual(abfragen().formulare, 0, 'nichts zur Auswahl → kein Formular');
});

// ---- Formular → Meldung ----

test('Formular: Meldungen für ändern (mit/ohne „alle", laufend), unverändert, erstmals zuordnen und Fehler', async () => {
  const w = dosen();
  const { u, db } = w;
  const a2l = [druck(u, 'a2l-1', A2L_DATEI), druck(u, 'a2l-1', A2L_DATEI), druck(u, 'a2l-1', A2L_DATEI)];
  const p2s = druck(u, 'p2s-1', P2S_DATEI);
  const neue = [druck(u, 'p2s-1', 'Neues_Teil.3mf'), druck(u, 'p2s-1', 'Neues_Teil.3mf')];
  const app = await miniApp(routen, { db, dienste: { jobs: u.dienst }, config: { ZEITZONE: 'Europe/Berlin' } });
  const senden = async (id, felder) => weiter(await app.post(`/protokoll/${id}/zuordnen`, felder));
  try {
    // nur dieser Druck, ohne Lernen; Rücksprung auf dieselbe Ansicht
    assert.deepStrictEqual(await senden(a2l[0].id, { druckdatei_id: String(w.wA2L), zurueck: '/protokoll?tage=30' }), {
      status: 302, pfad: '/protokoll', m: 'Druckdatei geändert: „Dose 30x20" → „Dose A2L". Lager und Filament neu gebucht.', f: null,
    });
    assert.deepStrictEqual(w.lagerMengen(a2l[0].id), [2]);
    // mit „alle" und Lernen: der dritte A2L-Druck kommt mit
    assert.strictEqual((await senden(a2l[1].id, { druckdatei_id: String(w.wA2L), lernen: '1', alle: '1' })).m,
      'Druckdatei geändert: „Dose 30x20" → „Dose A2L" (+1 weitere Drucke). Lager und Filament neu gebucht. Muster gelernt.');
    assert.deepStrictEqual(a2l.map((j) => w.lagerMengen(j.id)), [[2], [2], [2]]);
    assert.deepStrictEqual(w.lagerMengen(p2s.id), [1], 'P2S unberührt');
    // gleiche Druckdatei
    assert.strictEqual((await senden(a2l[2].id, { druckdatei_id: String(w.wA2L), lernen: '1', alle: '1' })).m, 'Druckdatei unverändert.');
    // P2S-Druck von Hand auf die A2L-Datei gelegt (geht), Lernen dafür nicht: sie gilt nur für A2L
    await senden(p2s.id, { druckdatei_id: String(w.wA2L) });
    const musterVorher = db.prepare('SELECT id, muster FROM druckdatei ORDER BY id').all();
    assert.strictEqual((await senden(p2s.id, { druckdatei_id: String(w.wA2L), lernen: '1' })).m,
      'Druckdatei unverändert. Muster nicht gelernt: „Dose A2L" gilt nicht für P2S.');
    assert.deepStrictEqual(db.prepare('SELECT id, muster FROM druckdatei ORDER BY id').all(), musterVorher);
    assert.strictEqual(zuordnung.finden(db, P2S_DATEI, { modell: 'P2S' }).id, w.w24);
    // laufender Druck: gebucht wird beim Druckende
    const laufend = druck(u, 'a2l-1', A2L_DATEI, { fertig: false });
    assert.strictEqual(laufend.druckdatei_id, w.wA2L);
    assert.strictEqual((await senden(laufend.id, { druckdatei_id: String(w.w24) })).m,
      'Druckdatei geändert: „Dose A2L" → „Dose 30x20". Gebucht wird beim Druckende.');
    // noch nicht zugeordnet (Abschnitt „Nicht zugeordnet"): Meldung wie bisher, „alle" wirkt nicht
    assert.strictEqual((await senden(neue[0].id, { druckdatei_id: String(w.w24), lernen: '1', alle: '1' })).m, 'Zugeordnet (+1 weitere). Muster gelernt.');
    // Fehler
    assert.strictEqual((await senden(a2l[0].id, {})).f, 'Bitte eine Druckdatei wählen.');
    assert.strictEqual((await senden(a2l[0].id, { druckdatei_id: '99999' })).f, 'Druckdatei nicht gefunden.');
    assert.strictEqual((await senden(99999, { druckdatei_id: String(w.w24) })).f, 'Job nicht gefunden.');
    assert.strictEqual((await senden('abc', { druckdatei_id: String(w.w24) })).f, 'Ungültige Job-Nummer.');
  } finally {
    await app.stop();
    w.stop();
  }
});

test('Formular: Meldungen für nicht gelernte Muster (gilt nicht, abgeschaltet, Vorrang, andere Modelle)', async () => {
  const w = dosen();
  const { u, db } = w;
  const datei = (name, modelle, aktiv = 1) => Number(db.prepare(`INSERT INTO druckdatei (name, muster, platten, minuten_platte, gramm_platte, material, modelle, aktiv)
    VALUES (?, '', 1, 60, 30, 'PETG', ?, ?)`).run(name, modelle, aktiv).lastInsertRowid);
  // neutrale Namen; die A2L-Druckdatei gilt auch für den Ender und kennt den A2L-Dateinamen schon
  db.prepare('UPDATE druckdatei SET name = ? WHERE id = ?').run('Teil X', w.w24);
  db.prepare("UPDATE druckdatei SET name = 'Teil X A2L', modelle = 'A2L, ENDER5MAX', muster = ? WHERE id = ?").run(zuordnung.normalisieren(A2L_DATEI), w.wA2L);
  const aus = datei('Teil X alt', 'A2L', 0);
  const a1a2l = datei('Teil X A1/A2L', 'A1, A2L');
  const alle = datei('Teil X neu', null);
  const a2l = [druck(u, 'a2l-1', A2L_DATEI), druck(u, 'a2l-1', A2L_DATEI), druck(u, 'a2l-1', A2L_DATEI)];
  const p2s = druck(u, 'p2s-1', P2S_DATEI);
  assert.deepStrictEqual([...a2l, p2s].map((j) => j.druckdatei_id), [w.wA2L, w.wA2L, w.wA2L, w.w24]);
  auchGedruckt(w, A2L_DATEI, [['a1-1', w.w24], ['e5m-1', w.wA2L], ['p2s-1', w.w24]]);
  const muster = () => db.prepare('SELECT id, muster FROM druckdatei ORDER BY id').all();
  const musterVorher = muster();
  await mitFormular(w, async (senden) => {
    const meldung = async (job, ziel) => (await senden(job.id, { druckdatei_id: String(ziel), lernen: '1' })).m;
    assert.strictEqual(await meldung(p2s, w.wA2L),
      'Druckdatei geändert: „Teil X" → „Teil X A2L". Lager und Filament neu gebucht. Muster nicht gelernt: „Teil X A2L" gilt nicht für P2S.');
    assert.strictEqual(await meldung(a2l[0], aus),
      'Druckdatei geändert: „Teil X A2L" → „Teil X alt". Lager und Filament neu gebucht. Muster nicht gelernt: „Teil X alt" ist abgeschaltet.');
    // gleich viele Modelle, aber keine Teilmenge: die A2L-Druckdatei (kleinere id) bleibt am A2L vorn
    assert.strictEqual(await meldung(a2l[1], a1a2l),
      'Druckdatei geändert: „Teil X A2L" → „Teil X A1/A2L". Lager und Filament neu gebucht. Muster nicht gelernt: der Name führt bei A2L weiter zu „Teil X A2L".');
    // „alle": der Name führte danach auch an A1, ENDER5MAX und P2S hierher (alle drei haben ihn gedruckt)
    assert.strictEqual(await meldung(a2l[2], alle),
      'Druckdatei geändert: „Teil X A2L" → „Teil X neu". Lager und Filament neu gebucht. Muster nicht gelernt: würde A1, ENDER5MAX, P2S umlenken (bisher „Teil X") – für alle Modelle im Katalog ändern.');
  });
  assert.deepStrictEqual(muster(), musterVorher, 'nichts gelernt');
  assert.deepStrictEqual([p2s, ...a2l].map((j) => w.job(j.id).druckdatei_id), [w.wA2L, aus, a1a2l, alle], 'die Drucke selbst wechseln');
  w.stop();
});

// ---- Grenzfälle: Filament, Druckaufträge, laufende Drucke, Nachgetragenes ----

test('nachgewogene Rolle: ältere Drucke behalten ihre Spulenbuchung, der gewogene Rest bleibt (auch beim Korrigieren)', () => {
  const w = dosen();
  const { u, db } = w;
  const rolle = w.rolle['a2l-1'];
  db.prepare('UPDATE spule SET tara_g = 250 WHERE id = ?').run(rolle);
  const vorher = [druck(u, 'a2l-1', A2L_DATEI), druck(u, 'a2l-1', A2L_DATEI), druck(u, 'a2l-1', A2L_DATEI)];
  // die Rolle ist leichter als gebucht: wirklich 3 × 500 g verbraucht → 3500 g Rest (+ 250 g Tara)
  spulen.wiegen(db, rolle, 3500 + 250, u.uhr);
  u.warte(1);
  const danach = druck(u, 'a2l-1', A2L_DATEI); // erst nach dem Wiegen gedruckt
  assert.strictEqual(spulen.spule(db, rolle).rest_g, 3500 - 250);

  u.dienst.zuordnen(vorher[0].id, w.wA2L, { lernen: true, alleGleichen: true });
  for (const j of vorher) {
    assert.deepStrictEqual([w.job(j.id).gramm_ist, w.lagerMengen(j.id)], [500, [2]], 'Druck und Lager neu ausgewertet');
    assert.deepStrictEqual(w.spulenGramm(j.id).map((s) => s.gramm), [-250], 'steckt schon im gewogenen Rest → bleibt');
  }
  assert.deepStrictEqual(w.spulenGramm(danach.id).map((s) => s.gramm), [-500], 'nach dem Wiegen gedruckt → angepasst');
  assert.strictEqual(spulen.spule(db, rolle).rest_g, 3500 - 500);
  // Korrigieren nutzt dieselbe Anpassung
  u.dienst.korrigieren(vorher[0].id, { gramm: 500 });
  assert.strictEqual(w.job(vorher[0].id).gramm_ist, 500);
  assert.strictEqual(spulen.spule(db, rolle).rest_g, 3500 - 500);
  w.stop();
});

test('„alle" lässt Druckaufträge in Ruhe und bestätigte Drucke bestätigt, solange die Plattenzahl bleibt', () => {
  const w = dosen();
  const { u, db } = w;
  const p = plan.erstellen({ db, dienste: { jobs: u.dienst }, manager: null, log: stillesLog });
  const auftrag = (id) => db.prepare('SELECT status, job_id FROM druckauftrag WHERE id = ?').get(id);
  // Druckplan: „Dose 30x20" am A2L gestartet; der Druck endet ohne FINISH bei 60 % → „unbekannt", 0 Platten
  const erster = p.gestartetAn(p.auftragAnlegen(w.w24, 1), 'a2l-1').id;
  const basis = { datei: A2L_DATEI, jobKennung: { startZeit: Math.floor(u.uhr / 1000) + 60, taskId: null, moonrakerJobId: null } };
  u.senden('a2l-1', zustand('a2l-1', 'druckt', { ...basis, prozent: 60, restMin: 170 }));
  u.warte(250);
  u.senden('a2l-1', zustand('a2l-1', 'bereit', { ...basis, prozent: 0 }));
  u.warte(3);
  u.takt();
  const unbekannt = u.jobs('a2l-1').pop();
  assert.deepStrictEqual([unbekannt.ergebnis, unbekannt.platten_ist, unbekannt.geprueft, unbekannt.auftrag_id], ['unbekannt', 0, 0, erster]);
  u.dienst.bestaetigen(unbekannt.id);
  // nächster Auftrag am A2L „gestartet an" → der erste gilt als fertig
  p.gestartetAn(p.auftragAnlegen(w.wA2L, 1), 'a2l-1');
  assert.deepStrictEqual(auftrag(erster), { status: 'fertig', job_id: unbekannt.id });
  const k = druck(u, 'a2l-1', A2L_DATEI);

  const erg = u.dienst.zuordnen(k.id, w.wA2L, { lernen: true, alleGleichen: true });
  assert.deepStrictEqual(erg.weitere.map((j) => [j.id, j.ergebnis, j.geprueft]), [[unbekannt.id, 'unbekannt', 1]]);
  assert.deepStrictEqual(auftrag(erster), { status: 'fertig', job_id: unbekannt.id }, 'nicht wieder „gestartet" (zählte sonst „in Arbeit")');
  assert.deepStrictEqual([w.job(unbekannt.id).druckdatei_id, w.job(unbekannt.id).platten_ist, w.job(unbekannt.id).geprueft], [w.wA2L, 0, 1]);

  // andere geschätzte Plattenzahl (2 Platten × 60 % = 1) → wieder „bitte prüfen"
  const zwei = Number(db.prepare(`INSERT INTO druckdatei (name, muster, platten, minuten_platte, gramm_platte, material, modelle)
    VALUES ('Dose A2L 2 Platten', '', 2, 360, 500, 'PETG', 'A2L')`).run().lastInsertRowid);
  db.prepare('INSERT INTO druckdatei_teil (druckdatei_id, teil_id, stueck_platte) VALUES (?, ?, 2)').run(zwei, w.teil);
  const neu = u.dienst.zuordnen(unbekannt.id, zwei, { lernen: false });
  assert.deepStrictEqual([neu.job.platten_ist, neu.job.geprueft, w.job(unbekannt.id).geprueft], [1, 0, 0]);
  assert.deepStrictEqual(auftrag(erster), { status: 'fertig', job_id: unbekannt.id });
  p.stop();
  w.stop();
});

test('laufender Druck: von Hand gewählte Druckdatei bleibt, wenn der Drucker danach einen anderen Dateinamen meldet', () => {
  // gcode_file → subtask_name (Name vorher leer nach dem Normalisieren) / Rohname ändert sich, ohne Lernen
  for (const [erst, lernen] of [['plate_1.gcode', true], ['A2L-Schiene_Korb30x20.gcode.3mf', false]]) {
    const w = dosen();
    const { u } = w;
    const kennung = { startZeit: null, taskId: '987654', moonrakerJobId: null };
    u.senden('a2l-1', zustand('a2l-1', 'druckt', { datei: erst, jobKennung: kennung, prozent: 1, restMin: 400 }));
    const job = u.jobs('a2l-1').pop();
    u.dienst.zuordnen(job.id, w.wA2L, { lernen });
    u.warte(2);
    u.senden('a2l-1', zustand('a2l-1', 'druckt', { datei: A2L_DATEI, jobKennung: kennung, prozent: 5, restMin: 390 }));
    assert.deepStrictEqual([w.job(job.id).datei, w.job(job.id).druckdatei_id], [A2L_DATEI, w.wA2L], erst);
    u.warte(420);
    u.senden('a2l-1', zustand('a2l-1', 'fertig', { datei: A2L_DATEI, jobKennung: kennung, prozent: 100 }));
    const ende = w.job(job.id);
    assert.deepStrictEqual([ende.ergebnis, ende.druckdatei_id, ende.gramm_ist], ['fertig', w.wA2L, 500], erst);
    assert.deepStrictEqual(w.lagerMengen(job.id), [2], erst);
    w.stop();
  }
  // automatisch über den Namen zugeordnet → folgt einem neuen Namen wie bisher
  const w = dosen();
  const { u, db } = w;
  db.prepare("UPDATE druckdatei SET muster = 'a2l dose neu' WHERE id = ?").run(w.wA2L);
  const kennung = { startZeit: null, taskId: '4711', moonrakerJobId: null };
  u.senden('a2l-1', zustand('a2l-1', 'druckt', { datei: A2L_DATEI, jobKennung: kennung, prozent: 1, restMin: 400 }));
  const job = u.jobs('a2l-1').pop();
  assert.strictEqual(job.druckdatei_id, w.w24);
  u.senden('a2l-1', zustand('a2l-1', 'druckt', { datei: 'A2L-Dose_neu.3mf', jobKennung: kennung, prozent: 2, restMin: 399 }));
  assert.strictEqual(w.job(job.id).druckdatei_id, w.wA2L);
  w.stop();
});

test('laufender Druck eines Auftrags der alten Druckdatei: Druckplan zählt „in Arbeit", was wirklich gedruckt wird', () => {
  const w = dosen();
  const { u, db } = w;
  const p = plan.erstellen({ db, dienste: { jobs: u.dienst }, manager: null, log: stillesLog });
  const inArbeit = () => p.berechnen().teile.find((t) => t.teil_id === w.teil).inArbeit;
  const auftragId = p.gestartetAn(p.auftragAnlegen(w.w24, 1), 'a2l-1').id;
  const laufend = druck(u, 'a2l-1', A2L_DATEI, { fertig: false });
  assert.deepStrictEqual([laufend.druckdatei_id, laufend.auftrag_id, inArbeit()], [w.w24, auftragId, 1]);

  u.dienst.zuordnen(laufend.id, w.wA2L, { lernen: true });
  assert.strictEqual(inArbeit(), 2, '2 Dosen je Platte statt 1, nicht doppelt');
  u.warte(420);
  u.senden('a2l-1', zustand('a2l-1', 'fertig', { ...laufend.basis, prozent: 100 }));
  assert.deepStrictEqual(w.lagerMengen(laufend.id), [2]);
  assert.deepStrictEqual(db.prepare('SELECT status, job_id FROM druckauftrag WHERE id = ?').get(auftragId), { status: 'fertig', job_id: laufend.id },
    'der gestartete Auftrag ist mit seinem Druck erledigt');
  assert.strictEqual(inArbeit(), 0);
  p.stop();
  w.stop();
});

test('gleiche Druckdatei mit Lernen: noch nicht zugeordnete Gleichnamige kommen dazu, der Druck selbst bleibt', async () => {
  const w = dosen();
  const { u, db } = w;
  // gedruckt, während „Dose 30x20" abgeschaltet war → nicht zugeordnet, nichts gebucht
  db.prepare('UPDATE druckdatei SET aktiv = 0 WHERE id = ?').run(w.w24);
  const offen = druck(u, 'a2l-1', A2L_DATEI);
  db.prepare('UPDATE druckdatei SET aktiv = 1 WHERE id = ?').run(w.w24);
  const a = druck(u, 'a2l-1', A2L_DATEI);
  assert.deepStrictEqual([offen.druckdatei_id, a.druckdatei_id], [null, w.w24]);
  const lagerA = u.lager(a.id);
  const spuleA = w.spulenGramm(a.id);
  u.ereignisse.length = 0;
  await mitFormular(w, async (senden) => {
    assert.strictEqual((await senden(a.id, { druckdatei_id: String(w.w24), lernen: '1' })).m, 'Druckdatei unverändert. 1 weiterer Druck zugeordnet.');
  });
  assert.deepStrictEqual([w.job(offen.id).druckdatei_id, w.lagerMengen(offen.id)], [w.w24, [1]]);
  assert.deepStrictEqual(w.spulenGramm(offen.id).map((s) => s.gramm), [-250], 'Filament erstmals gebucht');
  assert.deepStrictEqual([u.lager(a.id), w.spulenGramm(a.id)], [lagerA, spuleA], 'der Druck selbst: nichts neu gebucht');
  assert.deepStrictEqual(u.ereignisse.map((e) => [e.art, e.job.id, e.info.grund]), [['abgeschlossen', offen.id, 'zuordnung']]);
  w.stop();
});

test('von Hand mit gewählter Druckdatei nachgetragen: kein Lernen, kein „alle" – deren Name wandert nicht als Muster', async () => {
  const w = dosen();
  const { u, db } = w;
  db.prepare('UPDATE druckdatei SET name = ? WHERE id = ?').run('Schiene_Korb30x20', w.w24); // heißt wie ihre Datei
  const muster = () => db.prepare('SELECT id, muster FROM druckdatei ORDER BY id').all();
  const musterVorher = muster();
  // vergessener A2L-Druck, beim Nachtragen nur die (falsche) Druckdatei gewählt → datei = deren Name
  const hand = u.dienst.nachtragen({ druckerId: 'a2l-1', druckdateiId: w.w24, datei: '', start: u.uhr - 600 * MINUTE, ergebnis: 'fertig' });
  const p2s = druck(u, 'p2s-1', P2S_DATEI);
  assert.deepStrictEqual([hand.datei, hand.druckdatei_id, p2s.druckdatei_id], ['Schiene_Korb30x20', w.w24, w.w24]);

  // Seite: das Formular ohne die Häkchen (es gibt keinen Dateinamen); der echte Druck hat sie
  const html = seiteProtokoll({ db, config: { ZEITZONE: 'Europe/Berlin' } }, {}, { jetzt: u.uhr });
  const z = zeileVon(html, hand.id);
  assert.ok(z.includes('<summary class="klein">Druckdatei ändern</summary>') && !z.includes('name="lernen"') && !z.includes('name="alle"'));
  assert.ok(zeileVon(html, p2s.id).includes('name="lernen"') && zeileVon(html, p2s.id).includes('name="alle"'));

  // auch mit gesetzten Häkchen (älteres Formular) wird nichts gelernt und nichts mitgenommen
  await mitFormular(w, async (senden) => {
    assert.strictEqual((await senden(hand.id, { druckdatei_id: String(w.wA2L), lernen: '1', alle: '1' })).m,
      'Druckdatei geändert: „Schiene_Korb30x20" → „Dose A2L". Lager und Filament neu gebucht.');
  });
  assert.deepStrictEqual(muster(), musterVorher);
  assert.deepStrictEqual([w.job(hand.id).druckdatei_id, w.lagerMengen(hand.id)], [w.wA2L, [2]]);
  assert.deepStrictEqual([w.job(p2s.id).druckdatei_id, w.lagerMengen(p2s.id)], [w.w24, [1]], 'P2S-Druck bleibt');
  const naechster = druck(u, 'p2s-1', P2S_DATEI);
  assert.deepStrictEqual([naechster.druckdatei_id, naechster.gramm_ist, w.lagerMengen(naechster.id)], [w.w24, 250, [1]]);
  w.stop();
});

test('Meldung mit langen Druckdatei-Namen bleibt auf der Seite vollständig', async () => {
  const w = dosen();
  const { u, db } = w;
  const lang = (name) => `${name} ${'x'.repeat(120)}`.slice(0, 120); // Katalog: Namen bis 120 Zeichen
  db.prepare('UPDATE druckdatei SET name = ? WHERE id = ?').run(lang('Dose 30x20'), w.w24);
  db.prepare('UPDATE druckdatei SET name = ? WHERE id = ?').run(lang('Dose A2L'), w.wA2L);
  const a2l = [druck(u, 'a2l-1', A2L_DATEI), druck(u, 'a2l-1', A2L_DATEI)];
  let m = '';
  await mitFormular(w, async (senden) => {
    ({ m } = await senden(a2l[0].id, { druckdatei_id: String(w.wA2L), lernen: '1', alle: '1' }));
  });
  assert.match(m, /^Druckdatei geändert: „Dose 30x20 x+…" → „Dose A2L x+…" \(\+1 weitere Drucke\)\. Lager und Filament neu gebucht\. Muster gelernt\.$/);
  const html = seiteProtokoll({ db, config: { ZEITZONE: 'Europe/Berlin' } }, { m }, { jetzt: u.uhr });
  assert.ok(html.includes('(+1 weitere Drucke). Lager und Filament neu gebucht. Muster gelernt.</div>'), 'nichts abgeschnitten');
  w.stop();
});

test('Meldung mit langen Namen, Konflikt und „bleiben" bleibt auf der Seite vollständig', async () => {
  const w = dosen();
  const { u, db } = w;
  const lang = (name) => `${name} ${'x'.repeat(120)}`.slice(0, 120); // Katalog: Namen bis 120 Zeichen
  db.prepare('UPDATE druckdatei SET name = ? WHERE id = ?').run(lang('Teil X'), w.w24);
  const neu = Number(db.prepare(`INSERT INTO druckdatei (name, muster, platten, minuten_platte, gramm_platte, material, modelle)
    VALUES (?, '', 1, 60, 30, 'PETG', NULL)`).run(lang('Teil X neu')).lastInsertRowid);
  const a2l = [druck(u, 'a2l-1', A2L_DATEI), druck(u, 'a2l-1', A2L_DATEI), druck(u, 'a2l-1', A2L_DATEI)];
  auchGedruckt(w, A2L_DATEI, [['a1-1', w.w24], ['e5m-1', w.w24], ['p2s-1', w.w24]]);
  let m = '';
  await mitFormular(w, async (senden) => {
    ({ m } = await senden(a2l[0].id, { druckdatei_id: String(neu), lernen: '1', alle: '1' }));
  });
  assert.match(m, /^Druckdatei geändert: „Teil X x+…" → „Teil X neu x+…"\. Lager und Filament neu gebucht\. Muster nicht gelernt: würde A1, ENDER5MAX, P2S umlenken \(bisher „Teil X x+…"\) – für alle Modelle im Katalog ändern\. 2 frühere Drucke bleiben \(Name führt nicht zur neuen Druckdatei\)\.$/);
  assert.ok(m.length > 300 && m.length <= 400, `${m.length} Zeichen`);
  const html = seiteProtokoll({ db, config: { ZEITZONE: 'Europe/Berlin' } }, { m }, { jetzt: u.uhr });
  assert.ok(html.includes('2 frühere Drucke bleiben (Name führt nicht zur neuen Druckdatei).</div>'), 'nichts abgeschnitten');
  w.stop();
});

test('Übersicht: laufender Druck von Hand geändert (ohne Lernen) → Kachel rechnet mit seiner Druckdatei', () => {
  const w = dosen();
  const { u, db } = w;
  db.prepare("INSERT INTO spulenbuchung (spule_id, zeit, gramm, grund) VALUES (?, ?, -4700, 'korrektur')").run(w.rolle['a2l-1'], u.uhr);
  const laufend = druck(u, 'a2l-1', A2L_DATEI, { fertig: false });
  u.dienst.zuordnen(laufend.id, w.wA2L, { lernen: false });
  assert.strictEqual(zuordnung.finden(db, A2L_DATEI, { modell: 'A2L' }).id, w.w24, 'der Name zeigt weiter auf „Dose 30x20"');
  const k = kachelDaten.erstellen({ db, manager: u.manager });
  const e = k.anreichern(u.manager.eintrag('a2l-1'), u.uhr);
  assert.deepStrictEqual(e.teil, { name: 'Dose', stueck: 2, bildUrl: null, druckdatei_id: w.wA2L });
  assert.deepStrictEqual([e.restBedarf_g, e.rolle.rest_g, e.knapp], [450, 300, true], '500 g × 90 % – die Rolle reicht nicht');
  // fertig: weiter die Druckdatei, mit der gebucht wurde
  u.warte(420);
  u.senden('a2l-1', zustand('a2l-1', 'fertig', { ...laufend.basis, prozent: 100 }));
  assert.deepStrictEqual(k.anreichern(u.manager.eintrag('a2l-1'), u.uhr).teil.stueck, 2);
  w.stop();
});
