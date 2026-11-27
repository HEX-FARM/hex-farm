// Katalog: gleicher Slicer-Standardname an mehreren Modellen. Der P2S druckt 1 Tasse je Platte
// („Tasse 1er", Modelle alle), A2L und Ender 2 („Tasse 2er", nur A2L/ENDER5MAX). Zuordnung,
// Lernen und Umbuchen dürfen den P2S nie auf den 2er ziehen; was nicht zum Modell passt, bleibt
// nicht zugeordnet. Durchgehend mit dem echten Code (Erkennung, Protokoll, Seite) auf der Test-DB.
const test = require('node:test');
const assert = require('node:assert');
const { testDb } = require('./helfer/testDb');
const { umgebung, zustand, MINUTE } = require('./helfer/jobsHelfer');
const { miniApp, weiter } = require('./helfer/miniApp');
const zuordnung = require('../src/katalog/zuordnung');
const katalogSeite = require('../src/web/seiten/katalog');
const { routen, seiteProtokoll } = require('../src/web/seiten/protokoll');
const lager = require('../src/plan/lager');

const DRUCKER = [
  { id: 'p2s-1', name: 'P2S-1', modell: 'P2S', adapter: 'bambu', seriennummer: 'SN-P2S-1', kamera: 'keine', printflow: 0 },
  { id: 'p2s-2', name: 'P2S-2', modell: 'P2S', adapter: 'bambu', seriennummer: 'SN-P2S-2', kamera: 'keine', printflow: 0 },
  { id: 'a1-1', name: 'A1', modell: 'A1', adapter: 'bambu', seriennummer: 'SN-A1-1', kamera: 'keine', printflow: 0 },
  { id: 'a2l-1', name: 'A2L', modell: 'A2L', adapter: 'bambu', seriennummer: 'SN-A2L-1', kamera: 'keine', printflow: 0 },
  { id: 'e5m-1', name: 'Ender', modell: 'ENDER5MAX', adapter: 'manuell', seriennummer: null, kamera: 'keine', printflow: 0 },
];
// Standardname von Bambu Studio für eine nicht umbenannte Platte – mit den Varianten, die Drucker melden
const STANDARD = '0.2mm layer, 2 walls, 15% infill';
const VARIANTEN = [STANDARD, `${STANDARD} `, `${STANDARD}.3mf`, `${STANDARD}_plate_1.3mf`, `${STANDARD}.gcode.3mf`];
const ENDER_DATEI = 'Koerper.stl_PETG_10h00m00s.gcode';
const NUR_1ER = 'Tasse flach';
const norm = zuordnung.normalisieren;

// Katalog: „Tasse 1er" (alle, 1 je Platte) kennt den Standardnamen, den Ender-Namen und „tasse flach"
function katalog(db) {
  const teil = Number(db.prepare("INSERT INTO teil (name, material) VALUES ('Tasse', 'PETG')").run().lastInsertRowid);
  const einer = katalogSeite.druckdateiSpeichern(db, null, {
    name: 'Tasse 1er', muster: [norm(STANDARD), norm(ENDER_DATEI), norm(NUR_1ER)].join('\n'),
    platten: '1', minuten_platte: '400', gramm_platte: '200', material: 'PETG', modelle: '',
  });
  katalogSeite.druckdateiTeilSetzen(db, einer, teil, '1');
  return { teil, einer };
}
// „Tasse 2er" wie im Katalog-Formular angelegt; muster: kopierte Zeilen oder leer
function zweier(db, k, { muster = [norm(STANDARD), norm(ENDER_DATEI)].join('\n'), modelle = 'A2L, ENDER5MAX' } = {}) {
  const id = katalogSeite.druckdateiSpeichern(db, null, {
    name: 'Tasse 2er', muster, platten: '1', minuten_platte: '800', gramm_platte: '400', material: 'PETG', modelle,
  });
  katalogSeite.druckdateiTeilSetzen(db, id, k.teil, '2');
  return id;
}
const modelleSetzen = (db, id, modelle) => db.prepare('UPDATE druckdatei SET modelle = ? WHERE id = ?').run(modelle, id);
const muster = (db) => db.prepare('SELECT id, muster, modelle FROM druckdatei ORDER BY id').all();
const finde = (db, datei, modell) => { const d = zuordnung.finden(db, datei, { modell }); return d ? d.id : null; };

function betrieb() {
  const u = umgebung({ db: testDb({ drucker: DRUCKER }), katalog: false });
  const k = katalog(u.db);
  return {
    u, db: u.db, k,
    job: (id) => u.db.prepare('SELECT * FROM job WHERE id = ?').get(id),
    lagerMengen: (jobId) => u.lager(jobId).map((l) => l.menge),
    bestand: () => lager.bestandTeil(u.db, k.teil),
  };
}

// Druck über die Erkennung wie am echten Drucker: druckt → fertig
function druck(u, id, datei) {
  const basis = { datei, jobKennung: { startZeit: Math.floor(u.uhr / 1000) + 60, taskId: null, moonrakerJobId: null } };
  u.senden(id, zustand(id, 'druckt', { ...basis, prozent: 10, restMin: 400 }));
  u.warte(420);
  u.senden(id, zustand(id, 'fertig', { ...basis, prozent: 100 }));
  u.warte(5);
  return u.jobs(id).pop();
}
const ender = (u, s) => u.dienst.nachtragen({ druckerId: 'e5m-1', datei: ENDER_DATEI, start: s, ende: s + 600 * MINUTE, ergebnis: 'fertig' });

// Ausgangslage: Drucke vor dem 2er – alle zählen als „Tasse 1er" (je 1)
function altdrucke(w) {
  const a2l = [druck(w.u, 'a2l-1', STANDARD), druck(w.u, 'a2l-1', `${STANDARD}.3mf`), druck(w.u, 'a2l-1', STANDARD)];
  const p2s = [druck(w.u, 'p2s-1', STANDARD), druck(w.u, 'p2s-2', `${STANDARD} `), druck(w.u, 'p2s-1', STANDARD)];
  for (const j of [...a2l, ...p2s]) assert.deepStrictEqual([j.druckdatei_id, w.lagerMengen(j.id)], [w.k.einer, [1]]);
  return { a2l, p2s };
}

async function mitFormular(w, fn) {
  const app = await miniApp(routen, { db: w.db, dienste: { jobs: w.u.dienst }, config: { ZEITZONE: 'Europe/Berlin' } });
  try {
    await fn(async (id, felder) => weiter(await app.post(`/protokoll/${id}/zuordnen`, felder)));
  } finally {
    await app.stop();
  }
}

// ---------------------------------------------------------------- Zuordnung (K1)

test('2er mit denselben Mustern, „Tasse 1er" bleibt „alle": A2L/Ender → 2er, P2S/A1 → 1er', () => {
  const db = testDb({ drucker: DRUCKER });
  const k = katalog(db);
  const zwei = zweier(db, k);
  for (const n of VARIANTEN) {
    assert.deepStrictEqual(['P2S', 'A1', 'A2L', 'ENDER5MAX'].map((m) => finde(db, n, m)), [k.einer, k.einer, zwei, zwei], n);
  }
  assert.strictEqual(finde(db, ENDER_DATEI, 'ENDER5MAX'), zwei);
  assert.strictEqual(finde(db, NUR_1ER, 'A2L'), k.einer, 'nicht in den 2er kopierter Name: der 1er passt (alle)');
  assert.strictEqual(finde(db, STANDARD, 'X1'), k.einer, 'unbekanntes Modell: nur „alle" passt');
  // gleich spezifisch: kleinste id
  const drei = zweier(db, k, { modelle: 'ENDER5MAX, A2L' });
  assert.ok(drei > zwei);
  assert.strictEqual(finde(db, STANDARD, 'A2L'), zwei);
});

test('kein Rückfall auf fremde Modelle: 1er auf „P2S, A1" begrenzt → nicht Passendes bleibt nicht zugeordnet', () => {
  const db = testDb({ drucker: DRUCKER });
  const k = katalog(db);
  const zwei = zweier(db, k);
  modelleSetzen(db, k.einer, 'P2S, A1');
  assert.deepStrictEqual(['P2S', 'A1', 'A2L', 'ENDER5MAX'].map((m) => finde(db, STANDARD, m)), [k.einer, k.einer, zwei, zwei]);
  assert.strictEqual(finde(db, NUR_1ER, 'A2L'), null, 'nur beim 1er (P2S, A1) bekannt');
  assert.strictEqual(finde(db, STANDARD, 'X1'), null, 'unbekanntes Modell');
  // „Ender-5 Max" ist nicht der Modell-Code ENDER5MAX → der Ender findet nichts (statt still den 1er)
  modelleSetzen(db, zwei, 'A2L, Ender-5 Max');
  assert.strictEqual(finde(db, ENDER_DATEI, 'ENDER5MAX'), null);
  // Groß/klein und Leerzeichen in „modelle" sind egal
  modelleSetzen(db, zwei, ' a2l , ender5max ');
  assert.strictEqual(finde(db, ENDER_DATEI, 'ENDER5MAX'), zwei);
});

test('passende Regex schlägt den exakten Namen einer fremden Druckdatei', () => {
  const db = testDb({ drucker: DRUCKER });
  const k = katalog(db);
  const zwei = zweier(db, k, { muster: `${norm(STANDARD)}\n/^koerper\\.stl/` });
  modelleSetzen(db, k.einer, 'P2S, A1');
  assert.strictEqual(finde(db, ENDER_DATEI, 'ENDER5MAX'), zwei);
  assert.strictEqual(finde(db, 'Koerper.stl_PETG_09h30m00s.gcode', 'ENDER5MAX'), zwei, 'auch neue Slices');
  assert.strictEqual(finde(db, ENDER_DATEI, 'P2S'), k.einer);
});

// ---------------------------------------------------------------- künftige Drucke

test('über die Erkennung: P2S 1 Tasse, A2L 2 – auch ohne den 1er zu begrenzen; Ender 2', () => {
  const w = betrieb();
  const zwei = zweier(w.db, w.k);
  const a2l = druck(w.u, 'a2l-1', `${STANDARD}.3mf`);
  const p2s = druck(w.u, 'p2s-1', `${STANDARD} `);
  const a1 = druck(w.u, 'a1-1', STANDARD);
  const e = ender(w.u, w.u.uhr - 900 * MINUTE);
  assert.deepStrictEqual([a2l.druckdatei_id, a2l.gramm_ist, w.lagerMengen(a2l.id)], [zwei, 400, [2]]);
  assert.deepStrictEqual([p2s.druckdatei_id, p2s.gramm_ist, w.lagerMengen(p2s.id)], [w.k.einer, 200, [1]]);
  assert.deepStrictEqual([a1.druckdatei_id, w.lagerMengen(a1.id)], [w.k.einer, [1]]);
  assert.deepStrictEqual([e.druckdatei_id, w.lagerMengen(e.id)], [zwei, [2]]);
  assert.strictEqual(w.bestand(), 2 + 1 + 1 + 2);
  w.u.stop();
});

// ---------------------------------------------------------------- Lernen und Umbuchen (K2, K3)

test('„künftige Drucke …" am A2L auf den 2er: Standardname bleibt beim 1er, der nächste P2S-Druck zählt 1', () => {
  for (const variante of ['2er ohne Muster', '2er mit kopierten Mustern']) {
    const w = betrieb();
    const { a2l, p2s } = altdrucke(w);
    const zwei = zweier(w.db, w.k, { muster: variante === '2er ohne Muster' ? '' : undefined });
    const erg = w.u.dienst.zuordnen(a2l[0].id, zwei, { lernen: true });
    assert.deepStrictEqual([erg.gelernt, erg.konflikt], [variante === '2er ohne Muster', null], variante);
    const einerMuster = w.db.prepare('SELECT muster FROM druckdatei WHERE id = ?').get(w.k.einer).muster.split('\n');
    assert.ok(einerMuster.includes(norm(STANDARD)), `${variante}: Standardname bleibt beim 1er`);
    assert.deepStrictEqual([finde(w.db, STANDARD, 'P2S'), finde(w.db, STANDARD, 'A2L')], [w.k.einer, zwei], variante);
    const neuP2S = druck(w.u, 'p2s-1', STANDARD);
    const neuA2L = druck(w.u, 'a2l-1', STANDARD);
    assert.deepStrictEqual([neuP2S.druckdatei_id, w.lagerMengen(neuP2S.id), neuP2S.gramm_ist], [w.k.einer, [1], 200], variante);
    assert.deepStrictEqual([neuA2L.druckdatei_id, w.lagerMengen(neuA2L.id)], [zwei, [2]], variante);
    for (const j of p2s) assert.deepStrictEqual(w.lagerMengen(j.id), [1]);
    w.u.stop();
  }
});

test('„künftige …" + „alle" am A2L: nur die A2L-Drucke wechseln, P2S-Drucke und ihr Lager bleiben', async () => {
  const w = betrieb();
  const { a2l, p2s } = altdrucke(w);
  const zwei = zweier(w.db, w.k, { muster: '' });
  const p2sVorher = p2s.map((j) => w.job(j.id));
  await mitFormular(w, async (senden) => {
    assert.strictEqual((await senden(a2l[1].id, { druckdatei_id: String(zwei), lernen: '1', alle: '1' })).m,
      'Druckdatei geändert: „Tasse 1er" → „Tasse 2er" (+2 weitere Drucke). Lager und Filament neu gebucht. Muster gelernt (gilt auch für ENDER5MAX).');
  });
  for (const j of a2l) assert.deepStrictEqual([w.job(j.id).druckdatei_id, w.lagerMengen(j.id)], [zwei, [2]]);
  assert.deepStrictEqual(p2s.map((j) => w.job(j.id)), p2sVorher, 'P2S-Drucke unverändert');
  assert.strictEqual(w.bestand(), 3 * 2 + 3 * 1);
  assert.strictEqual(druck(w.u, 'p2s-2', STANDARD).druckdatei_id, w.k.einer, 'nächster P2S-Druck: 1er');
  w.u.stop();
});

test('„alle" ohne Lernen: nimmt nur mit, was der Katalog für das Modell schon dem Ziel gibt', async () => {
  // a) 2er ohne Muster: der Name führt am A2L zum 1er → nur dieser Druck, die anderen bleiben (Meldung)
  let w = betrieb();
  let alt = altdrucke(w);
  let zwei = zweier(w.db, w.k, { muster: '' });
  const musterVorher = muster(w.db);
  await mitFormular(w, async (senden) => {
    assert.strictEqual((await senden(alt.a2l[0].id, { druckdatei_id: String(zwei), alle: '1' })).m,
      'Druckdatei geändert: „Tasse 1er" → „Tasse 2er". Lager und Filament neu gebucht. 2 frühere Drucke bleiben (Name führt nicht zur neuen Druckdatei).');
  });
  assert.deepStrictEqual(alt.a2l.map((j) => w.job(j.id).druckdatei_id), [zwei, w.k.einer, w.k.einer]);
  assert.deepStrictEqual(muster(w.db), musterVorher, 'kein Muster verändert');
  w.u.stop();
  // b) Katalog vorher richtig (2er mit kopiertem Namen, 1er auf P2S, A1): alle A2L-Drucke, kein P2S-Druck
  w = betrieb();
  alt = altdrucke(w);
  zwei = zweier(w.db, w.k);
  modelleSetzen(w.db, w.k.einer, 'P2S, A1');
  const erg = w.u.dienst.zuordnen(alt.a2l[0].id, zwei, { lernen: false, alleGleichen: true });
  assert.deepStrictEqual([erg.weitere.map((j) => j.id), erg.uebrig], [[alt.a2l[1].id, alt.a2l[2].id], 0]);
  for (const j of alt.p2s) assert.deepStrictEqual([w.job(j.id).druckdatei_id, w.lagerMengen(j.id)], [w.k.einer, [1]]);
  assert.strictEqual(w.bestand(), 3 * 2 + 3 * 1);
  w.u.stop();
});

test('Lernen nimmt nicht zugeordnete Drucke nur von Druckern mit, für die der Name jetzt zum Ziel führt', () => {
  const w = betrieb();
  const { a2l } = altdrucke(w);
  const zwei = zweier(w.db, w.k, { muster: '' });
  // ohne Druckdatei: ein P2S-Druck und ein A2L-Druck mit dem Standardnamen (z. B. aus der Zeit vor dem Muster)
  const frei = (drucker) => Number(w.db.prepare(`INSERT INTO job (drucker_id, fingerabdruck, fingerabdruck_art, datei, start, ende, ergebnis, druckdatei_id)
    VALUES (?, ?, 'stark', ?, ?, ?, 'fertig', NULL)`).run(drucker, `alt-${drucker}`, STANDARD, w.u.uhr - 900 * MINUTE, w.u.uhr - 500 * MINUTE).lastInsertRowid);
  const [freiP2S, freiA2L] = [frei('p2s-1'), frei('a2l-1')];
  const erg = w.u.dienst.zuordnen(a2l[0].id, zwei, { lernen: true });
  assert.deepStrictEqual(erg.weitere.map((j) => j.id), [freiA2L]);
  assert.deepStrictEqual([w.job(freiA2L).druckdatei_id, w.lagerMengen(freiA2L)], [zwei, [2]]);
  assert.deepStrictEqual([w.job(freiP2S).druckdatei_id, w.lagerMengen(freiP2S)], [null, []], 'P2S bleibt nicht zugeordnet');
  w.u.stop();
});

test('eindeutiger Name, versehentlich auf „Teil X" (alle) gelernt, nur P2S hat ihn gedruckt: „künftige …" + „alle" korrigiert ihn', async () => {
  const w = betrieb();
  const datei = (name, musterText) => {
    const teil = Number(w.db.prepare("INSERT INTO teil (name, material) VALUES (?, 'PETG')").run(name).lastInsertRowid);
    const id = katalogSeite.druckdateiSpeichern(w.db, null, {
      name, muster: musterText, platten: '1', minuten_platte: '60', gramm_platte: '30', material: 'PETG', modelle: '',
    });
    katalogSeite.druckdateiTeilSetzen(w.db, id, teil, '1');
    return { id, teil };
  };
  const x = datei('Teil X', 'teil x\nteil y v2'); // „teil y v2" gehört eigentlich zu Teil Y
  const y = datei('Teil Y', 'teil y');
  const p2s = [druck(w.u, 'p2s-1', 'Teil_Y_v2.3mf'), druck(w.u, 'p2s-2', 'Teil_Y_v2.3mf'), druck(w.u, 'p2s-1', 'Teil_Y_v2.3mf')];
  assert.deepStrictEqual(p2s.map((j) => j.druckdatei_id), [x.id, x.id, x.id]);
  await mitFormular(w, async (senden) => {
    assert.strictEqual((await senden(p2s[1].id, { druckdatei_id: String(y.id), lernen: '1', alle: '1' })).m,
      'Druckdatei geändert: „Teil X" → „Teil Y" (+2 weitere Drucke). Lager und Filament neu gebucht. Muster gelernt.');
  });
  assert.deepStrictEqual(p2s.map((j) => [w.job(j.id).druckdatei_id, w.lagerMengen(j.id)]), [[y.id, [1]], [y.id, [1]], [y.id, [1]]]);
  assert.deepStrictEqual([lager.bestandTeil(w.db, x.teil), lager.bestandTeil(w.db, y.teil)], [0, 3]);
  assert.strictEqual(druck(w.u, 'p2s-2', 'Teil_Y_v2.3mf').druckdatei_id, y.id, 'nächster P2S-Druck');
  // kein anderes Modell hat den Namen gedruckt – dort wandert er still mit
  assert.deepStrictEqual(['A1', 'A2L', 'ENDER5MAX'].map((m) => finde(w.db, 'Teil_Y_v2.3mf', m)), [y.id, y.id, y.id]);
  w.u.stop();
});

// ---------------------------------------------------------------- allgemeiner Name am A1 (Befund vom Betrieb)

test('Standardname am A1 auf eine andere „alle"-Druckdatei: nicht gelernt, nichts mitgenommen, P2S bleibt beim 1er', async () => {
  const w = betrieb();
  const teil = Number(w.db.prepare("INSERT INTO teil (name, material) VALUES ('Teil X', 'PETG')").run().lastInsertRowid);
  const teilX = katalogSeite.druckdateiSpeichern(w.db, null, {
    name: 'Teil X 10er', muster: 'teil x 10er', platten: '1', minuten_platte: '60', gramm_platte: '30', material: 'PETG', modelle: '',
  });
  katalogSeite.druckdateiTeilSetzen(w.db, teilX, teil, '10');
  const a1 = [druck(w.u, 'a1-1', STANDARD), druck(w.u, 'a1-1', STANDARD)]; // eigentlich Teil X, als Tasse gebucht
  const p2s = druck(w.u, 'p2s-1', STANDARD);
  // auch A2L und Ender haben den Standardnamen schon gedruckt – geschützt sind nur Modelle mit solchen Drucken
  const a2l = druck(w.u, 'a2l-1', `${STANDARD}.3mf`);
  const e = w.u.dienst.nachtragen({ druckerId: 'e5m-1', datei: STANDARD, start: w.u.uhr - 900 * MINUTE, ende: w.u.uhr - 300 * MINUTE, ergebnis: 'fertig' });
  assert.deepStrictEqual([a2l.druckdatei_id, e.druckdatei_id], [w.k.einer, w.k.einer]);
  const musterVorher = muster(w.db);
  // Seite: zugeordneter Druck → „künftige …" nicht vorausgewählt, Hinweis nennt das heutige Ziel
  const html = seiteProtokoll({ db: w.db, config: { ZEITZONE: 'Europe/Berlin' } }, {}, { jetzt: w.u.uhr });
  const zeile = (html.match(/<tr class="[^"]*">[\s\S]*?<\/tr>/g) || []).find((z) => z.includes(`action="/protokoll/${a1[0].id}/`)) || '';
  assert.ok(zeile.includes('<input type="checkbox" name="lernen" value="1"> künftige Drucke mit diesem Dateinamen ebenso'));
  assert.ok(zeile.includes('<span class="klein">Dieser Dateiname führt bei A1 heute zu „Tasse 1er".</span>'));
  await mitFormular(w, async (senden) => {
    // Haken bewusst gesetzt: würde den Namen auch für P2S, A2L, ENDER5MAX umlenken → nicht gelernt, Ausweg Katalog
    assert.strictEqual((await senden(a1[0].id, { druckdatei_id: String(teilX), lernen: '1', alle: '1' })).m,
      'Druckdatei geändert: „Tasse 1er" → „Teil X 10er". Lager und Filament neu gebucht. Muster nicht gelernt: würde A2L, ENDER5MAX, P2S umlenken (bisher „Tasse 1er") – für alle Modelle im Katalog ändern. 1 früherer Druck bleibt (Name führt nicht zur neuen Druckdatei).');
  });
  assert.deepStrictEqual(muster(w.db), musterVorher);
  assert.deepStrictEqual([w.job(a1[0].id).druckdatei_id, w.job(a1[1].id).druckdatei_id, w.job(p2s.id).druckdatei_id], [teilX, w.k.einer, w.k.einer]);
  assert.deepStrictEqual([w.job(a2l.id).druckdatei_id, w.job(e.id).druckdatei_id], [w.k.einer, w.k.einer], 'A2L und Ender unberührt');
  assert.deepStrictEqual(w.lagerMengen(a1[0].id), [10]);
  // Ziel nur für A1: dann lernt der A1 für sich, der 1er behält den Namen für alle anderen
  modelleSetzen(w.db, teilX, 'A1');
  const erg = w.u.dienst.zuordnen(a1[1].id, teilX, { lernen: true });
  assert.deepStrictEqual([erg.gelernt, erg.konflikt], [true, null]);
  assert.deepStrictEqual(['A1', 'P2S', 'A2L'].map((m) => finde(w.db, STANDARD, m)), [teilX, w.k.einer, w.k.einer]);
  w.u.stop();
});

test('lernen schützt die Modelle, die den Namen gedruckt haben: Standardname vom A1 aus gesperrt, solange P2S ihn druckt', () => {
  const db = testDb({ drucker: DRUCKER });
  const k = katalog(db);
  const teilX = katalogSeite.druckdateiSpeichern(db, null, { name: 'Teil X 10er', muster: 'teil x 10er', platten: '1', modelle: '' });
  const gedruckt = db.prepare("INSERT INTO job (drucker_id, fingerabdruck, datei, ergebnis) VALUES (?, ?, ?, 'fertig')");
  gedruckt.run('a1-1', 'j-a1', STANDARD);
  gedruckt.run('p2s-2', 'j-p2s', `${STANDARD}_plate_1.3mf`); // Variante desselben Namens
  gedruckt.run('e5m-1', 'j-e5m', ENDER_DATEI); // anderer Name zählt nicht
  const vorher = muster(db);
  assert.deepStrictEqual(zuordnung.lernen(db, STANDARD, teilX, { modell: 'A1' }), {
    gelernt: false, bestaetigt: false, muster: norm(STANDARD), auch: [],
    konflikt: { grund: 'andere', modelle: [{ modell: 'P2S', id: k.einer, name: 'Tasse 1er' }] },
  }, 'nur P2S: A2L und Ender haben den Namen nie gedruckt');
  assert.deepStrictEqual(muster(db), vorher, 'nichts geschrieben');
  assert.deepStrictEqual(['A1', 'P2S', 'A2L', 'ENDER5MAX'].map((m) => finde(db, STANDARD, m)), [k.einer, k.einer, k.einer, k.einer]);
});

test('lernen: fängt eine /Regex/ den Standardnamen, bleibt er geschützt – auch wenn die anderen Modelle nur andere Namen der Familie druckten', () => {
  const db = testDb({ drucker: DRUCKER });
  const k = katalog(db);
  db.prepare('UPDATE druckdatei SET muster = ? WHERE id = ?').run('/layer.*infill/', k.einer); // jede nicht umbenannte Platte
  const teilX = katalogSeite.druckdateiSpeichern(db, null, { name: 'Teil X 10er', muster: 'teil x 10er', platten: '1', modelle: '' });
  const ANDERS = '0.2mm layer, 3 walls, 15% infill'; // anderes Mitglied derselben Familie
  const gedruckt = db.prepare("INSERT INTO job (drucker_id, fingerabdruck, datei, ergebnis) VALUES (?, ?, ?, 'fertig')");
  gedruckt.run('a1-1', 'j-a1', STANDARD);
  gedruckt.run('p2s-1', 'j-p2s', ANDERS);
  gedruckt.run('a2l-1', 'j-a2l', `${ANDERS}.3mf`);
  const vorher = muster(db);
  assert.deepStrictEqual(zuordnung.lernen(db, STANDARD, teilX, { modell: 'A1' }), {
    gelernt: false, bestaetigt: false, muster: norm(STANDARD), auch: [],
    konflikt: { grund: 'andere', modelle: ['A2L', 'ENDER5MAX', 'P2S'].map((modell) => ({ modell, id: k.einer, name: 'Tasse 1er' })) },
  }, 'kein anderes Modell hat genau diesen Namen gedruckt – die Regex fängt ihn für alle');
  assert.deepStrictEqual(muster(db), vorher, 'nichts geschrieben');
  assert.deepStrictEqual(['A1', 'P2S', 'A2L', 'ENDER5MAX'].map((m) => finde(db, STANDARD, m)), [k.einer, k.einer, k.einer, k.einer]);
});

test('Standardname führt bei P2S zu einer Druckdatei, A1-Drucke davon nicht zugeordnet: Lern-Häkchen ohne Vorauswahl, mit Hinweis', () => {
  const w = betrieb();
  modelleSetzen(w.db, w.k.einer, 'P2S'); // „Tasse 1er" nur für P2S → A1-Drucke mit dem Standardnamen bleiben nicht zugeordnet
  const a1 = [druck(w.u, 'a1-1', STANDARD), druck(w.u, 'a1-1', `${STANDARD}.3mf`)];
  const unbekannt = druck(w.u, 'a1-1', 'Teil_Q.3mf'); // keinem Modell bekannt
  assert.deepStrictEqual([...a1, unbekannt].map((j) => j.druckdatei_id), [null, null, null]);
  const html = seiteProtokoll({ db: w.db, config: { ZEITZONE: 'Europe/Berlin' } }, {}, { jetzt: w.u.uhr });
  const zeile = (id) => (html.match(/<tr class="[^"]*">[\s\S]*?<\/tr>/g) || []).find((z) => z.includes(`action="/protokoll/${id}/`)) || '';
  const gruppe = (id) => (/<section class="abschnitt" id="zuordnen">[\s\S]*?<\/section>/.exec(html) || [''])[0].split('<div class="zeile"')
    .find((g) => g.includes(`action="/protokoll/${id}/zuordnen"`)) || '';
  const HINWEIS = '<span class="klein">Dieser Name führt bei P2S zu „Tasse 1er" – allgemeiner Slicer-Name? Muster nur bewusst lernen.</span>';
  for (const j of a1) {
    assert.ok(zeile(j.id).includes('<input type="checkbox" name="lernen" value="1"> künftige Drucke mit diesem Dateinamen ebenso'), `#${j.id}`);
    assert.ok(zeile(j.id).includes(HINWEIS) && zeile(j.id).includes('Dieser Dateiname führt bei A1 heute zu keiner Druckdatei.'), `#${j.id}`);
  }
  // eine Gruppe für beide (gleicher Name nach normalisieren()); gelernt würde für das Modell des neuesten Drucks
  assert.ok(gruppe(a1[1].id).includes('2 Drucke · A1') && gruppe(a1[1].id).includes(HINWEIS));
  assert.ok(gruppe(a1[1].id).includes('<input type="checkbox" name="lernen" value="1"> Muster lernen</label>'));
  // keinem Modell bekannt: wie bisher vorausgewählt, ohne Hinweis
  assert.ok(zeile(unbekannt.id).includes('<input type="checkbox" name="lernen" value="1" checked> künftige Drucke'));
  assert.ok(gruppe(unbekannt.id).includes('<input type="checkbox" name="lernen" value="1" checked> Muster lernen</label>'));
  assert.ok(!zeile(unbekannt.id).includes('Slicer-Name') && !gruppe(unbekannt.id).includes('Slicer-Name'));
  w.u.stop();
});

test('Muster einer „alle"-Druckdatei erst nach den Drucken eingetragen: vorausgewählt, kein Slicer-Hinweis, ein Klick ordnet alle zu', async () => {
  const w = betrieb();
  const teil = Number(w.db.prepare("INSERT INTO teil (name, material) VALUES ('Teil B', 'PETG')").run().lastInsertRowid);
  const felder = (musterText) => ({
    name: 'Teil B', muster: musterText, platten: '1', minuten_platte: '60', gramm_platte: '30', material: 'PETG', modelle: '', aktiv: '1',
  });
  const tb = katalogSeite.druckdateiSpeichern(w.db, null, felder(''));
  katalogSeite.druckdateiTeilSetzen(w.db, tb, teil, '1');
  const jobs = [druck(w.u, 'p2s-1', 'Teil_B.3mf'), druck(w.u, 'a1-1', 'Teil_B.3mf'), druck(w.u, 'p2s-2', 'Teil_B.3mf')];
  assert.deepStrictEqual(jobs.map((j) => j.druckdatei_id), [null, null, null], 'Druckdatei noch ohne Muster');
  katalogSeite.druckdateiSpeichern(w.db, tb, felder('teil b')); // Muster im Katalog nachgetragen – führt jetzt bei jedem Modell zu „Teil B"
  // daneben die Falle aus katalog-1: Standardname führt nur bei P2S zu einer Druckdatei, am A1 nirgends hin
  modelleSetzen(w.db, w.k.einer, 'P2S');
  const falle = druck(w.u, 'a1-1', STANDARD);
  // … und ein Name, der beim eigenen Modell (A2L) zu einer anderen Druckdatei führt als beim A1 (Muster auch erst danach)
  const teilC = druck(w.u, 'a2l-1', 'Teil_C.3mf');
  for (const [name, modelle] of [['Teil C 1er', 'P2S, A1'], ['Teil C 2er', 'A2L, ENDER5MAX']]) {
    katalogSeite.druckdateiSpeichern(w.db, null, { name, muster: 'teil c', platten: '1', modelle });
  }
  const html = seiteProtokoll({ db: w.db, config: { ZEITZONE: 'Europe/Berlin' } }, {}, { jetzt: w.u.uhr });
  const zeile = (id) => (html.match(/<tr class="[^"]*">[\s\S]*?<\/tr>/g) || []).find((z) => z.includes(`action="/protokoll/${id}/`)) || '';
  const gruppe = (id) => (/<section class="abschnitt" id="zuordnen">[\s\S]*?<\/section>/.exec(html) || [''])[0].split('<div class="zeile"')
    .find((g) => g.includes(`action="/protokoll/${id}/zuordnen"`)) || '';
  const g = gruppe(jobs[2].id);
  assert.ok(g.includes('3 Drucke') && g.includes('<input type="checkbox" name="lernen" value="1" checked> Muster lernen</label>'));
  assert.ok(!g.includes('Slicer-Name'), 'kein Hinweis in der Gruppe');
  for (const j of jobs) {
    assert.ok(zeile(j.id).includes('<input type="checkbox" name="lernen" value="1" checked> künftige Drucke'), `#${j.id} vorausgewählt`);
    assert.ok(!zeile(j.id).includes('Slicer-Name') && zeile(j.id).includes('heute zu „Teil B".'), `#${j.id} ohne Slicer-Hinweis`);
  }
  assert.ok(gruppe(falle.id).includes('<input type="checkbox" name="lernen" value="1"> Muster lernen</label>'), 'Falle: ohne Vorauswahl');
  assert.ok(gruppe(falle.id).includes('Dieser Name führt bei P2S zu „Tasse 1er" – allgemeiner Slicer-Name?'), 'Falle: mit Hinweis');
  assert.ok(zeile(teilC.id).includes('<input type="checkbox" name="lernen" value="1"> künftige Drucke'), 'andere Druckdatei: ohne Vorauswahl');
  assert.ok(zeile(teilC.id).includes('heute zu „Teil C 2er".') && zeile(teilC.id).includes('Dieser Name führt bei A1 zu „Teil C 1er"'), 'mit Hinweis');
  // Gruppenformular so abschicken, wie gerendert
  const form = /<form method="post" action="\/protokoll\/(\d+)\/zuordnen"[\s\S]*?<\/form>/.exec(g);
  const eingabe = { druckdatei_id: String(tb), ...(/name="lernen" value="1" checked/.test(form[0]) ? { lernen: '1' } : {}) };
  await mitFormular(w, async (senden) => {
    assert.strictEqual((await senden(Number(form[1]), eingabe)).m, 'Zugeordnet (+2 weitere).');
  });
  assert.deepStrictEqual(jobs.map((j) => [w.job(j.id).druckdatei_id, w.lagerMengen(j.id)]), [[tb, [1]], [tb, [1]], [tb, [1]]]);
  assert.strictEqual(w.job(falle.id).druckdatei_id, null, 'Falle unberührt');
  w.u.stop();
});

test('lernen: Ziel passt nicht, hat keinen Vorrang oder ist abgeschaltet → nichts geschrieben; gleiche Modelle → Name wandert', () => {
  const db = testDb({ drucker: DRUCKER });
  const k = katalog(db);
  const zwei = zweier(db, k);
  const vorher = muster(db);
  assert.deepStrictEqual(zuordnung.lernen(db, STANDARD, zwei, { modell: 'P2S' }),
    { gelernt: false, bestaetigt: false, muster: norm(STANDARD), konflikt: { grund: 'modell', modell: 'P2S' }, auch: [] });
  // gleich spezifisch (2 Modelle), aber keine Teilmenge des 2er: der 2er (kleinere id) bleibt am A2L vorn
  const a1a2l = katalogSeite.druckdateiSpeichern(db, null, { name: 'Tasse A1/A2L', muster: '', platten: '1', modelle: 'A1, A2L' });
  assert.deepStrictEqual(zuordnung.lernen(db, STANDARD, a1a2l, { modell: 'A2L' }).konflikt,
    { grund: 'vorrang', modell: 'A2L', druckdatei: { id: zwei, name: 'Tasse 2er' } });
  db.prepare('UPDATE druckdatei SET aktiv = 0 WHERE id = ?').run(a1a2l);
  assert.deepStrictEqual(zuordnung.lernen(db, STANDARD, a1a2l, { modell: 'A1' }).konflikt, { grund: 'inaktiv' });
  assert.deepStrictEqual(muster(db).filter((d) => d.id !== a1a2l), vorher, 'nichts geschrieben');
  // dieselben Modelle wie der 2er: der Name wandert vom 2er zur neuen Datei, auch für den Ender
  const probe = katalogSeite.druckdateiSpeichern(db, null, { name: 'Tasse 2er Probe', muster: '', platten: '1', modelle: 'ENDER5MAX, A2L' });
  assert.deepStrictEqual(zuordnung.lernen(db, STANDARD, probe, { modell: 'A2L' }),
    { gelernt: true, bestaetigt: false, muster: norm(STANDARD), konflikt: null, auch: ['ENDER5MAX'] });
  assert.deepStrictEqual(['P2S', 'A2L', 'ENDER5MAX'].map((m) => finde(db, STANDARD, m)), [k.einer, probe, probe]);
  assert.ok(!db.prepare('SELECT muster FROM druckdatei WHERE id = ?').get(zwei).muster.split('\n').includes(norm(STANDARD)));
});
