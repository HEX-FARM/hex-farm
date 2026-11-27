const test = require('node:test');
const assert = require('node:assert');
const { testDb } = require('./helfer/testDb');
const {
  importieren, importierenDatei, produktmixLesen, zahlLesen, BEISPIEL_DATEI,
} = require('../seed/import');

const TABELLEN = ['teil', 'artikel', 'artikel_teil', 'druckdatei', 'druckdatei_teil'];
const abbild = (db) => Object.fromEntries(TABELLEN.map((t) => [t, db.prepare(`SELECT * FROM ${t} ORDER BY 1, 2`).all()]));

test('Zahlen deutsch und englisch', () => {
  assert.strictEqual(zahlLesen('3,5'), 3.5);
  assert.strictEqual(zahlLesen('3.5'), 3.5);
  assert.strictEqual(zahlLesen('1.234,5'), 1234.5);
  assert.strictEqual(zahlLesen(''), null);
  assert.ok(Number.isNaN(zahlLesen('abc')));
});

test('Mitgelieferte Beispiel-CSV (erfundene Produkte) lässt sich lesen', () => {
  const db = testDb();
  const erg = importierenDatei(db, BEISPIEL_DATEI);
  assert.deepStrictEqual(erg.fehler, []);
  assert.strictEqual(erg.teile.neu, 5);
  const halter = db.prepare("SELECT * FROM teil WHERE name = 'Werkzeughalter'").get();
  assert.strictEqual(halter.material, 'PLA');
  assert.strictEqual(halter.db_stueck, 4.5);
  const dd = db.prepare("SELECT * FROM druckdatei WHERE name = 'Werkzeughalter'").get();
  assert.strictEqual(dd.gramm_platte, 170);
  assert.strictEqual(dd.minuten_platte, 300);
  assert.strictEqual(dd.werte_quelle, 'produktmix');
  assert.strictEqual(dd.muster, 'werkzeughalter');
  assert.strictEqual(db.prepare("SELECT muster FROM druckdatei WHERE name = 'Deckel Regalbox'").get().muster, '');
  // ohne SKU keine Stückliste
  assert.strictEqual(db.prepare('SELECT COUNT(*) n FROM artikel').get().n, 5);
  assert.deepStrictEqual(erg.ohneSku, ['Pflanzschild 5er-Satz']);
});

test('Import zweimal = gleiches Ergebnis (mit SKUs, Set und Mehrteil-Produkt)', () => {
  const csv = [
    '# Kommentar',
    'produkt;sku;teil;menge;material;gramm_stueck;stunden_stueck;db_stueck;mindestbestand;stueck_platte;platten;modelle;muster',
    'Tasse 1x;BSP-TASSE-1;Tasse;1;PETG;300;10;5,00;5;1;1;;',
    'Tasse 3er;BSP-TASSE-3;Tasse;3;;;;;;;;;',
    'Tasse + Dose;BSP-SET-1;Tasse;1;;;;;;;;;',
    'Tasse + Dose;BSP-SET-1;Dose;1;PETG;200;7;3,00;;1;1;;/Dose_V2/',
    'Kappe 6er;BSP-KAPPE-6;Kappe 6er-Satz;1;petg;70;2;3,50;;2;;P2S, A1;',
  ].join('\n');
  const db = testDb();
  const e1 = importieren(db, csv);
  assert.deepStrictEqual(e1.fehler, []);
  const nach1 = abbild(db);
  const e2 = importieren(db, csv);
  const nach2 = abbild(db);
  assert.deepStrictEqual(nach2, nach1);
  assert.deepStrictEqual(e2.teile, { neu: 0, geaendert: 0 });
  assert.deepStrictEqual(e2.druckdateien, { neu: 0, geaendert: 0, geschuetzt: 0 });
  assert.deepStrictEqual(e2.artikel, { neu: 0, geaendert: 0 });

  const teil = (n) => db.prepare('SELECT * FROM teil WHERE name = ?').get(n);
  const bom = db.prepare('SELECT sku, teil_id, menge FROM artikel_teil ORDER BY sku, teil_id').all();
  assert.deepStrictEqual(bom.filter((b) => b.sku === 'BSP-TASSE-3'), [{ sku: 'BSP-TASSE-3', teil_id: teil('Tasse').id, menge: 3 }]);
  assert.strictEqual(bom.filter((b) => b.sku === 'BSP-SET-1').length, 2);
  assert.strictEqual(teil('Tasse').lager_sku, 'BSP-TASSE-1');
  assert.strictEqual(teil('Tasse').mindestbestand, 5);
  assert.strictEqual(teil('Dose').lager_sku, null, 'Mehrteil-Produkt setzt keine Lager-SKU');
  // Puffer: 2 Sätze je Platte → Platte = 2 × Stückwerte
  const puffer = db.prepare("SELECT * FROM druckdatei WHERE name = 'Kappe 6er-Satz'").get();
  assert.strictEqual(puffer.gramm_platte, 140);
  assert.strictEqual(puffer.minuten_platte, 240);
  assert.strictEqual(puffer.material, 'PETG');
  assert.strictEqual(puffer.modelle, 'P2S, A1');
  assert.strictEqual(db.prepare('SELECT stueck_platte FROM druckdatei_teil WHERE druckdatei_id = ?').get(puffer.id).stueck_platte, 2);
  assert.strictEqual(db.prepare("SELECT muster FROM druckdatei WHERE name = 'Dose'").get().muster, '/Dose_V2/');
});

test('Leere Felder überschreiben nichts, gemessene Druckdateien bleiben', () => {
  const kopf = 'produkt;sku;teil;menge;material;gramm_stueck;stunden_stueck;db_stueck;mindestbestand;stueck_platte;platten;modelle;muster';
  const db = testDb();
  importieren(db, `${kopf}\nA;;Teil A;1;PETG;100;2;5;;1;1;;`);
  db.prepare("UPDATE teil SET mindestbestand = 7 WHERE name = 'Teil A'").run();
  db.prepare("UPDATE druckdatei SET muster = 'teil_a', gramm_platte = 95, werte_quelle = 'gemessen' WHERE name = 'Teil A'").run();
  // gelerntes Muster bleibt auch bei nicht geschützter Quelle erhalten
  importieren(db, `${kopf}\nB;;Teil B;1;PETG;10;1;1;;1;1;;`);
  db.prepare("UPDATE druckdatei SET muster = 'gelernt' WHERE name = 'Teil B'").run();
  importieren(db, `${kopf}\nB;;Teil B;1;PETG;10;1;1;;1;1;;csv muster`);
  assert.strictEqual(db.prepare("SELECT muster FROM druckdatei WHERE name = 'Teil B'").get().muster, 'gelernt');
  const e = importieren(db, `${kopf}\nA;;Teil A;1;PETG;120;2;6;;1;1;;`);
  assert.strictEqual(e.druckdateien.geschuetzt, 1);
  const t = db.prepare("SELECT * FROM teil WHERE name = 'Teil A'").get();
  assert.strictEqual(t.mindestbestand, 7, 'leeres mindestbestand überschreibt nicht');
  assert.strictEqual(t.db_stueck, 6, 'gefüllter Wert überschreibt');
  const dd = db.prepare("SELECT * FROM druckdatei WHERE name = 'Teil A'").get();
  assert.strictEqual(dd.gramm_platte, 95);
  assert.strictEqual(dd.muster, 'teil_a');
});

test('Fehlerhafte Zeilen werden gemeldet und übersprungen', () => {
  const { zeilen, fehler } = produktmixLesen('produkt;teil;menge;gramm_stueck\nA;X;1;abc\nB;;1;5\nC;Y;1,5;5\nD;Z;2;5');
  assert.strictEqual(zeilen.length, 1);
  assert.strictEqual(zeilen[0].teil, 'Z');
  assert.strictEqual(fehler.length, 3);
});

test('Katalog-Seite nach Import: escapt und zeigt fehlende Muster', () => {
  const { seiteKatalog, druckdateiSpeichern, teilSpeichern } = require('../src/web/seiten/katalog');
  const db = testDb();
  importierenDatei(db, BEISPIEL_DATEI);
  teilSpeichern(db, null, { name: '<script>alert(1)</script>', material: 'petg', mindestbestand: '2' });
  const html = seiteKatalog({ db, dienste: {}, config: {} }, { fehler: '<b>x</b>' });
  assert.ok(!html.includes('<script>alert'));
  assert.ok(html.includes('&lt;b&gt;x&lt;/b&gt;'));
  const ohneMuster = db.prepare("SELECT COUNT(*) n FROM druckdatei WHERE muster = ''").get().n;
  assert.strictEqual(ohneMuster, 2);
  assert.strictEqual((html.match(/<tr class="pruefen"/g) || []).length, ohneMuster, 'Druckdateien ohne Muster markiert');
  // Speichern mit geänderter Druckzeit → Quelle manuell; ungültige Regex wird abgelehnt
  const dd = db.prepare("SELECT * FROM druckdatei WHERE name = 'Werkzeughalter'").get();
  druckdateiSpeichern(db, dd.id, { ...dd, muster: '/Halter_V2/', minuten_platte: '290', aktiv: '1' });
  const neu = db.prepare('SELECT * FROM druckdatei WHERE id = ?').get(dd.id);
  assert.deepStrictEqual([neu.muster, neu.minuten_platte, neu.werte_quelle], ['/Halter_V2/', 290, 'manuell']);
  assert.throws(() => druckdateiSpeichern(db, dd.id, { ...dd, muster: '/([/' }), /regulärer Ausdruck/);
});
