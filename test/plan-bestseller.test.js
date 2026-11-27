// Bestseller-Vorrat (0.8.3): Druckplan Stufe 4 aus den Verkäufen der Packstation (Stück je SKU in 7 und 30 Tagen) –
// nur, wo die Stufen 1–3 nichts zu tun haben; was zuerst ausgeht, zuerst. Verkaufszahlen lesen (alt, fehlen, aus),
// letzte bekannte behalten, Einstellung, Druckplan-Seite
const test = require('node:test');
const assert = require('node:assert');
const http = require('http');
const path = require('path');
const { berechnen } = require('../src/plan/druckplan');
const verkauf = require('../src/plan/verkauf');
const packstation = require('../src/packstation');
const { testDb, stillesLog } = require('./helfer/testDb');
const { einstellungSetzen } = require('../src/db');
const { starten } = require('./helfer/server');

const TAG = 86400000;
const JETZT = Date.UTC(2026, 10, 6, 11);
const ISO = (ms) => new Date(ms).toISOString();

const TEILE = [
  { id: 1, name: 'Schiene', lager_sku: 'BSP-SCHIENE-1', material: 'PETG', db_stueck: 5, mindestbestand: 0 },
  { id: 2, name: 'Dose', material: 'PETG', db_stueck: 2, mindestbestand: 0 },
  { id: 3, name: 'Klemme 40', material: 'PETG', db_stueck: 15, mindestbestand: 0 },
];
const DATEIEN = [
  { id: 10, name: 'Schiene', platten: 1, minuten_platte: 540, gramm_platte: 300, material: 'PETG', modelle: '', teile: [{ teil_id: 1, stueck_platte: 1 }] },
  { id: 11, name: 'Dose', platten: 1, minuten_platte: 360, gramm_platte: 250, material: 'PETG', modelle: '', teile: [{ teil_id: 2, stueck_platte: 2 }] },
  { id: 12, name: 'Klemme 40', platten: 1, minuten_platte: 210, gramm_platte: 140, material: 'PETG', modelle: '', teile: [{ teil_id: 3, stueck_platte: 1 }] },
];
const STUECKLISTE = [
  { sku: 'BSP-SATZ-1P', teil_id: 1, menge: 1 },
  { sku: 'BSP-SATZ-1P', teil_id: 2, menge: 1 },
  { sku: 'BSP-KLEMME-40', teil_id: 3, menge: 1 },
];
const welt = (mehr = {}) => ({
  teile: TEILE, druckdateien: DATEIEN, stueckliste: STUECKLISTE, bestand: {}, auftraege: [], laufend: [], drucker: [], ...mehr,
});

test('Stufe 4: Vorrat für 14 Tage Verkauf – höherer Schnitt aus 7 und 30 Tagen, über die Stückliste, was zuerst ausgeht, zuerst', () => {
  // Set (Schiene + Dose): 14 in 7 Tagen = 2/Tag, 30 in 30 Tagen = 1/Tag → 2/Tag; Klemme 3/Tag (90 in 30 Tagen)
  const erg = berechnen(welt({
    bestand: { 1: 4, 2: 20, 3: 30 },
    verkauf: [{ sku: 'BSP-SATZ-1P', t7: 14, t30: 30 }, { sku: 'bsp-klemme-40', t7: 7, t30: 90 }],
    vorratTage: 14,
  }));
  // Schiene: Ziel 28, Bestand 4 → 24 (reicht 2 Tage) · Dose: Ziel 28, Bestand 20 → 8 · Klemme: Ziel 42, Bestand 30 → 12 (10 Tage)
  assert.deepStrictEqual(erg.vorschlaege.map((v) => [v.teil, v.stufe, v.stufeText, v.offen, v.platten]), [
    ['Schiene', 4, 'Bestseller-Vorrat', 24, 24],
    ['Klemme 40', 4, 'Bestseller-Vorrat', 12, 12],
    ['Dose', 4, 'Bestseller-Vorrat', 8, 4],
  ]);
  const d = erg.vorschlaege[0];
  assert.deepStrictEqual([d.verkaufTag, d.vorrat, d.vorratTage, d.fehl], [2, 28, 14, 0], 'Stufe 4 ist kein Fehl aus Bedarf');
  // ohne Verkaufszahlen oder mit 0 Tagen: keine Stufe 4 – alles wie bisher
  assert.deepStrictEqual(berechnen(welt({ bestand: { 1: 4 } })).vorschlaege, []);
  assert.deepStrictEqual(berechnen(welt({ bestand: { 1: 4 }, verkauf: [{ sku: 'BSP-SATZ-1P', t7: 14, t30: 30 }], vorratTage: 0 })).vorschlaege, []);
});

test('Stufe 4 nur, wo 1–3 nichts zu tun haben; Mindestbestand deckt mit; in Arbeit zählt; kein Vorschlag ohne Druckdatei', () => {
  const teile = TEILE.map((t) => (t.id === 2 ? { ...t, mindestbestand: 40 } : t));
  const erg = berechnen(welt({
    teile,
    stueckliste: [...STUECKLISTE, { sku: 'BSP-SCHIENE-3', teil_id: 1, menge: 3 }],
    bedarf: [{ sku: 'BSP-SCHIENE-3', menge: 2 }], // 6 Schienen Rückstand
    bestand: { 1: 0, 2: 45, 3: 0 },
    verkauf: [{ sku: 'BSP-SATZ-1P', t7: 14, t30: 0 }, { sku: 'BSP-KLEMME-40', t7: 7, t30: 0 }],
    vorratTage: 14,
    auftraege: [{ id: 1, status: 'geplant', druckdatei_id: 12, platten: 5, reihenfolge: 1 }], // 5 Klemmen in Arbeit
  }));
  // Schiene: Rückstand 6 (Stufe 1) – der Vorrat kommt erst nach dem nächsten Druck · Dose: Mindestbestand 40 > Vorrat 28
  // → nichts · Klemme: Ziel 14, in Arbeit 5 → 9
  assert.deepStrictEqual(erg.vorschlaege.map((v) => [v.teil, v.stufe, v.offen]), [['Schiene', 1, 6], ['Klemme 40', 4, 9]]);
  const ohneDatei = berechnen(welt({
    druckdateien: DATEIEN.filter((d) => d.id !== 12), bestand: { 1: 100, 2: 100 }, verkauf: [{ sku: 'BSP-KLEMME-40', t7: 7, t30: 0 }], vorratTage: 14,
  }));
  assert.deepStrictEqual([ohneDatei.vorschlaege.length, ohneDatei.ohneDatei.length], [0, 0], 'Vorrat ohne Druckdatei ist kein Fehlteil');
});

// ---- Verkaufszahlen lesen ----

const packstationStand = (verkaufStand, jeSku = [{ sku: 'BSP-SATZ-1P', t7: 14, t30: 30 }]) => ({
  version: 1, packstation: 'v1', erzeugt: ISO(JETZT),
  bestellungen: { stand: ISO(JETZT), fehler: '', je_sku: [] },
  verkauf: { stand: verkaufStand == null ? null : ISO(verkaufStand), fehler: '', je_sku: jeSku },
  artikel: { stand: ISO(JETZT), je_sku: [] },
});
const speichern = (db, daten) => db.prepare(`INSERT INTO packstation_stand (id, zeit, json) VALUES (1, ?, ?)
  ON CONFLICT(id) DO UPDATE SET zeit = excluded.zeit, json = excluded.json`).run(JETZT, JSON.stringify(daten));

test('Verkaufszahlen: ohne Bedarfsquelle still aus, fehlen → Hinweis, alt → Hinweis mit Datum, zu alt → aus, 0 Tage → aus', () => {
  const db = testDb();
  assert.deepStrictEqual(verkauf.lesen(db, JETZT), { tage: 14, stand: null, je_sku: [], hinweis: '' });
  speichern(db, packstationStand(null));
  assert.match(verkauf.lesen(db, JETZT).hinweis, /^Bestseller-Vorrat: Die Bedarfsquelle hat noch keine Verkaufszahlen – bei der Bedarfsquelle den Stand auffrischen/);
  speichern(db, packstationStand(JETZT - 2 * TAG));
  assert.deepStrictEqual(verkauf.lesen(db, JETZT), { tage: 14, stand: JETZT - 2 * TAG, je_sku: [{ sku: 'BSP-SATZ-1P', t7: 14, t30: 30 }], hinweis: '' });
  speichern(db, packstationStand(JETZT - 10 * TAG));
  const alt = verkauf.lesen(db, JETZT);
  assert.strictEqual(alt.je_sku.length, 1, 'noch gerechnet');
  assert.strictEqual(alt.hinweis, 'Bestseller-Vorrat rechnet mit Verkaufszahlen vom 27.10.2026 – bei der Bedarfsquelle den Stand auffrischen, dann kommen neue Zahlen.');
  speichern(db, packstationStand(JETZT - 40 * TAG));
  const zuAlt = verkauf.lesen(db, JETZT);
  assert.deepStrictEqual([zuAlt.je_sku, zuAlt.stand], [[], null]);
  assert.match(zuAlt.hinweis, /vom 27\.09\.2026 sind älter als 30 Tage/);
  // Fehler beim Abruf der Bedarfsquelle: mit Zeilen gelten die zuletzt geladenen, ohne Zeilen keine
  const mitFehler = (jeSku) => ({ ...packstationStand(JETZT - TAG, jeSku), verkauf: { stand: ISO(JETZT - TAG), fehler: 'Shop 429', je_sku: jeSku } });
  speichern(db, mitFehler([{ sku: 'BSP-SATZ-1P', t7: 14, t30: 30 }]));
  const fehlerMit = verkauf.lesen(db, JETZT);
  assert.strictEqual(fehlerMit.je_sku.length, 1);
  assert.strictEqual(fehlerMit.hinweis, 'Bestseller-Vorrat: Die Bedarfsquelle meldet einen Fehler beim Abruf der Verkäufe („Shop 429“) – es gelten die zuletzt geladenen Zahlen; dort später noch einmal auffrischen.');
  speichern(db, mitFehler([]));
  assert.match(verkauf.lesen(db, JETZT).hinweis, /„Shop 429“\) – noch keine Zahlen; dort später noch einmal auffrischen\.$/);
  einstellungSetzen(db, 'bestseller_vorrat_tage', 0);
  assert.deepStrictEqual(verkauf.lesen(db, JETZT), { tage: 0, stand: null, je_sku: [], hinweis: '' });
  einstellungSetzen(db, 'bestseller_vorrat_tage', 'viel');
  assert.strictEqual(verkauf.vorratTage(db), 14, 'Unsinn → Vorgabe');
});

test('Dienst: Bedarfsquelle ohne Verkaufszahlen (nach ihrem Neustart oder einem Fehler bei ihrem Abruf) ersetzt die letzten bekannten nicht', async () => {
  const db = testDb();
  let antwort = packstationStand(JETZT - TAG);
  const server = http.createServer((req, res) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(antwort)); });
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  const dienst = packstation.erstellen({ db, config: { PACKSTATION_URL: `http://127.0.0.1:${server.address().port}` }, log: stillesLog },
    { uhr: () => JETZT, taktMs: 0, ersterAbrufMs: 1e9 });
  try {
    await dienst.abrufen();
    antwort = { ...packstationStand(null, []), bestellungen: { stand: ISO(JETZT), fehler: '', je_sku: [{ sku: 'BSP-SATZ-1P', offen: 2, bestellungen: 1, seit: '2026-11-05' }] } };
    assert.strictEqual((await dienst.abrufen()).ok, true);
    const s = packstation.standLesen(db);
    assert.deepStrictEqual([s.daten.verkauf.stand, s.daten.verkauf.je_sku.length], [ISO(JETZT - TAG), 1], 'Verkauf bleibt');
    assert.strictEqual(s.daten.bestellungen.je_sku[0].offen, 2, 'der Rest kommt neu');
    // Abruf in der Bedarfsquelle gescheitert, keine Zeilen (Stand = Zeit des Versuchs) → die letzten bleiben auch
    antwort = { ...packstationStand(JETZT, []), verkauf: { stand: ISO(JETZT), fehler: 'Shop 429', je_sku: [] } };
    assert.strictEqual((await dienst.abrufen()).ok, true);
    assert.deepStrictEqual(packstation.standLesen(db).daten.verkauf, { stand: ISO(JETZT - TAG), fehler: '', je_sku: [{ sku: 'BSP-SATZ-1P', t7: 14, t30: 30 }] });
    antwort = packstationStand(JETZT, [{ sku: 'BSP-KLEMME-40', t7: 1, t30: 3 }]);
    await dienst.abrufen();
    assert.deepStrictEqual(packstation.standLesen(db).daten.verkauf.je_sku.map((v) => v.sku), ['BSP-KLEMME-40'], 'neue Zahlen ersetzen');
  } finally {
    dienst.stop();
    await new Promise((r) => server.close(r));
  }
});

// ---- Plan-Dienst, Einstellung und Seite ----

async function mitApp(fn) {
  const app = starten({
    PORT: 0, DB_DATEI: ':memory:', SIM_ALLE: true, LOGIN_AUS: true,
    DRUCKER_DATEI: path.join(__dirname, '..', 'seed', 'demo-drucker.json'), log: stillesLog,
  });
  try {
    await new Promise((ok) => (app.server.listening ? ok() : app.server.once('listening', ok)));
    await fn(app, `http://127.0.0.1:${app.server.address().port}`);
  } finally {
    await app.stoppen();
  }
}
const post = (basis, pfad, felder) => fetch(`${basis}${pfad}`, {
  method: 'POST', redirect: 'manual', headers: { 'sec-fetch-site': 'same-origin' }, body: new URLSearchParams(felder),
});

test('Plan-Dienst und Seiten: Stufe 4 aus dem Packstation-Stand, Einstellung „Bestseller-Vorrat (Tage)", Hinweis bei alten Zahlen', async () => {
  await mitApp(async (app, basis) => {
    const { db } = app.ctx;
    db.prepare("INSERT INTO teil (id, name, material) VALUES (901, 'Klemme 40', 'PETG')").run();
    db.prepare("INSERT INTO druckdatei (id, name, muster, platten, minuten_platte, gramm_platte, material) VALUES (901, 'Klemme 40', '', 1, 210, 140, 'PETG')").run();
    db.prepare('INSERT INTO druckdatei_teil VALUES (901, 901, 1)').run();
    db.prepare("INSERT INTO artikel (sku) VALUES ('BSP-KLEMME-40')").run();
    db.prepare("INSERT INTO artikel_teil VALUES ('BSP-KLEMME-40', 901, 1)").run();
    speichern(db, packstationStand(Date.now() - 10 * TAG, [{ sku: 'BSP-KLEMME-40', t7: 7, t30: 30 }]));
    const erg = app.ctx.dienste.plan.berechnen();
    const v = erg.vorschlaege.find((x) => x.teil === 'Klemme 40');
    assert.deepStrictEqual([v.stufe, v.offen, v.vorratTage], [4, 14, 14]);
    assert.ok(erg.hinweise.some((h) => /^Bestseller-Vorrat rechnet mit Verkaufszahlen vom \d\d\.\d\d\.\d{4}/.test(h)));
    const seite = await (await fetch(`${basis}/druckplan`)).text();
    assert.ok(seite.includes('<span>Bestseller-Vorrat</span>'));
    assert.ok(seite.includes('<b>14</b><div class="klein">≈ 1,0/Tag verkauft · Vorrat 14 Tage</div>'));
    // Einstellung: speichern, prüfen, Unsinn ablehnen
    const einst = await (await fetch(`${basis}/einstellungen`)).text();
    assert.ok(einst.includes('<label>Bestseller-Vorrat (Tage)<input name="bestseller_vorrat_tage" value="14" inputmode="numeric"></label>'));
    const ok = await post(basis, '/einstellungen/betrieb', { betriebsstunden: '20', lieferzeit_tage: '98', puffer_tage: '14', bestseller_vorrat_tage: '21' });
    assert.strictEqual(new URL(ok.headers.get('location'), 'http://x').searchParams.get('m'), 'Gespeichert.');
    assert.strictEqual(verkauf.vorratTage(db), 21);
    const falsch = await post(basis, '/einstellungen/betrieb', { betriebsstunden: '20', lieferzeit_tage: '98', puffer_tage: '14', bestseller_vorrat_tage: '200' });
    assert.strictEqual(new URL(falsch.headers.get('location'), 'http://x').searchParams.get('f'), 'Bestseller-Vorrat: 0 bis 90 Tage (0 = aus).');
    assert.strictEqual(verkauf.vorratTage(db), 21, 'unverändert');
    await post(basis, '/einstellungen/betrieb', { betriebsstunden: '20', lieferzeit_tage: '98', puffer_tage: '14' });
    assert.strictEqual(verkauf.vorratTage(db), 21, 'ohne Feld bleibt der Wert');
    assert.strictEqual(app.ctx.dienste.plan.berechnen().vorschlaege.find((x) => x.teil === 'Klemme 40').offen, 21);
  });
});
