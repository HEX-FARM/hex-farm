// Werkzeuge für Screenshots und Demo-Daten (tools/screenshots.js, tools/demo-daten.js, tools/sim-verlauf.js):
// feste Zustände der Simulation, erfundene Daten, nichts startet beim Laden
const test = require('node:test');
const assert = require('node:assert');
const db = require('../src/db');
const SimAdapter = require('../src/drucker/adapter/sim');
const { demoDatenAnlegen } = require('../tools/demo-daten');
const { verlaufSchreiben, zufallsfolge } = require('../tools/sim-verlauf');

test('Simulation mit SIM_VORGABE: fester Zustand je Drucker, eingefroren (kein Takt); ohne Eintrag „bereit"', () => {
  const vorgabe = { p1: { phase: 'druckt', datei: 'Werkzeughalter.gcode.3mf', minuten: 300, anteil: 0.64 } };
  const zustaende = [];
  const a = new SimAdapter({ id: 'p1', modell: 'P2S', printflow: 0 }, { config: { SIM_VORGABE: vorgabe } });
  a.on('zustand', (z) => zustaende.push(z));
  a.start();
  assert.strictEqual(a.timer, null, 'kein Takt');
  assert.deepStrictEqual([zustaende[0].status, zustaende[0].datei, zustaende[0].prozent, zustaende[0].restMin], ['druckt', 'Werkzeughalter.gcode.3mf', 64, 108]);
  const b = new SimAdapter({ id: 'p2', modell: 'A1', printflow: 0 }, { config: { SIM_VORGABE: vorgabe } });
  b.on('zustand', (z) => zustaende.push(z));
  b.start();
  assert.strictEqual(zustaende[1].status, 'bereit');
  assert.strictEqual(b.timer, null);
  // ohne Vorgabe wie bisher: Zufall und Takt
  const c = new SimAdapter({ id: 'p3', modell: 'P2S', printflow: 0 }, { config: {}, zufall: () => 0.5 });
  c.start();
  assert.ok(c.timer);
  c.stop();
});

const bilder = require('../tools/screenshots');

test('Demo-Daten: erfundene Drucker und Produkte, Verlauf, Rollen, Bedarf, Warteschlange, Wartung – nur in eine frische Datenbank', () => {
  const d = db.oeffnen(':memory:');
  const jetzt = Date.UTC(2026, 10, 20, 12);
  const r = demoDatenAnlegen(d, { jetzt });
  assert.strictEqual(r.drucker, 5);
  assert.ok(r.jobs > 100);
  assert.strictEqual(r.rollen, 11);
  assert.deepStrictEqual(d.prepare('SELECT name FROM drucker ORDER BY sortierung').all().map((x) => x.name),
    ['P2S-1', 'P2S-2', 'A1 PrintFlow', 'A2L', 'Ender-5 Max']);
  assert.deepStrictEqual(d.prepare('SELECT name FROM teil ORDER BY name').all().map((x) => x.name),
    ['Deckel Regalbox', 'Kabelclip 10er-Satz', 'Pflanzschild 5er-Satz', 'Regalbox groß', 'Werkzeughalter']);
  assert.deepStrictEqual(d.prepare('SELECT host, seriennummer FROM drucker WHERE host IS NOT NULL OR seriennummer IS NOT NULL').all(), [],
    'keine Adressen, keine Seriennummern');
  assert.strictEqual(d.prepare("SELECT COUNT(*) AS n FROM druckauftrag WHERE status = 'geplant'").get().n, 2);
  assert.strictEqual(d.prepare('SELECT COUNT(*) AS n FROM bedarf_manuell').get().n, 3);
  assert.ok(d.prepare('SELECT COUNT(*) AS n FROM wartung_erledigt').get().n > 0);
  // Lager: kleiner Bestand je Teil, kein negativer
  const bestand = d.prepare('SELECT t.name, SUM(l.menge) AS n FROM teil t JOIN lagerbuchung l ON l.teil_id = t.id GROUP BY t.id').all();
  assert.ok(bestand.every((b) => b.n >= 0 && b.n < 20), JSON.stringify(bestand));
  assert.throws(() => demoDatenAnlegen(d, { jetzt }), /only into a fresh database/);
  d.close();
  // englische Demo-Daten (Screenshots für docs/bilder): gleicher Aufbau, englische Namen, passende Dateinamen
  const en = db.oeffnen(':memory:');
  const r2 = demoDatenAnlegen(en, { jetzt, sprache: 'en' });
  assert.deepStrictEqual([r2.drucker, r2.jobs, r2.rollen], [r.drucker, r.jobs, r.rollen]);
  assert.deepStrictEqual(en.prepare('SELECT name FROM teil ORDER BY name').all().map((x) => x.name),
    ['Cable clips 10-pack', 'Plant labels 5-pack', 'Shelf box large', 'Shelf box lid', 'Tool holder']);
  assert.strictEqual(en.prepare("SELECT COUNT(*) AS n FROM druckauftrag WHERE status = 'geplant'").get().n, 2);
  assert.strictEqual(en.prepare('SELECT COUNT(*) AS n FROM bedarf_manuell').get().n, 3);
  assert.ok(!en.prepare("SELECT 1 FROM spule WHERE marke = 'Beispiel' OR farbe IN ('Schwarz', 'Weiß')").get(), 'Rollen englisch');
  // die Dateinamen der Screenshot-Zustände finden ihre Druckdatei im Katalog der Sprache
  const zuordnung = require('../src/katalog/zuordnung');
  for (const [, z] of bilder.zustaende('en').filter(([, z]) => z.datei)) assert.ok(zuordnung.finden(en, z.datei), z.datei);
  en.close();
  const de = db.oeffnen(':memory:');
  demoDatenAnlegen(de, { jetzt, sprache: 'de' });
  for (const [, z] of bilder.zustaende('de').filter(([, z]) => z.datei)) assert.ok(zuordnung.finden(de, z.datei), z.datei);
  de.close();
});

test('sim-verlauf: gleicher Startwert → gleicher Verlauf; als Werkzeug geladen startet nichts', () => {
  const zaehlen = () => {
    const d = db.oeffnen(':memory:');
    d.prepare("INSERT INTO drucker (id, name, modell, adapter, sortierung) VALUES ('x', 'X', 'P2S', 'bambu', 0)").run();
    const n = verlaufSchreiben(d, { tage: 10, jetzt: Date.UTC(2026, 10, 20), zufall: zufallsfolge(3) });
    const summe = d.prepare('SELECT SUM(ende - start) AS s FROM job').get().s;
    d.close();
    return [n, summe];
  };
  assert.deepStrictEqual(zaehlen(), zaehlen());
  // Laden der Werkzeuge darf weder Chrome noch einen Server starten
  const ui = require('../tools/ui-pruefung');
  assert.strictEqual(typeof ui.Cdp, 'function');
  assert.strictEqual(typeof ui.chromeFinden, 'function');
  const bilder = require('../tools/screenshots');
  assert.strictEqual(bilder.ZUSTAENDE.length, 5);
  assert.ok(bilder.ZUSTAENDE.every(([id]) => /^(p2s-[12]|a1-1|a2l-1|e5m-1)$/.test(id)), 'nur Demo-Drucker');
});
