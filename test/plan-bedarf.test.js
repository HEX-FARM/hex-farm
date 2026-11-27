const test = require('node:test');
const assert = require('node:assert');
const { testDb } = require('./helfer/testDb');
const bedarf = require('../src/plan/bedarf');
const lager = require('../src/plan/lager');

test('CSV: Semikolon mit Kopfzeile und UTF-8-BOM', () => {
  const erg = bedarf.csvParsen('﻿sku;menge\r\nBSP-SCHIENE-1;5\r\nBSP-KLEMME-60;2\r\n');
  assert.deepStrictEqual(erg.fehler, []);
  assert.deepStrictEqual(erg.eintraege, [{ sku: 'BSP-SCHIENE-1', menge: 5 }, { sku: 'BSP-KLEMME-60', menge: 2 }]);
});

test('CSV: Komma ohne Kopfzeile, Tab, Leerzeilen, Kommentare, Summen je SKU', () => {
  assert.deepStrictEqual(bedarf.csvParsen('BSP-SCHIENE-1,5\n\nBSP-SCHIENE-1,3\n# Notiz\n').eintraege, [{ sku: 'BSP-SCHIENE-1', menge: 8 }]);
  assert.deepStrictEqual(bedarf.csvParsen('BSP-SATZ-1P\t4\nBSP-KAPPE8-6ER\t1').eintraege,
    [{ sku: 'BSP-SATZ-1P', menge: 4 }, { sku: 'BSP-KAPPE8-6ER', menge: 1 }]);
});

test('CSV: Kopfzeile mit anderen Spaltennamen/-reihenfolge und Anführungszeichen', () => {
  const erg = bedarf.csvParsen('"Anzahl";"Artikelnummer";"Titel"\n"3";"BSP-SCHIENE-1";"Schiene; 1x"\n0;BSP-X;null');
  assert.deepStrictEqual(erg.fehler, []);
  assert.deepStrictEqual(erg.eintraege, [{ sku: 'BSP-SCHIENE-1', menge: 3 }], 'Menge 0 fällt weg');
});

test('CSV: ungültige Mengen werden gemeldet, dann wird nichts gespeichert', () => {
  const db = testDb();
  bedarf.bedarfSetzen(db, 'ALT', 1);
  const erg = bedarf.bedarfAusCsv(db, 'sku;menge\nA;2\nB;x\nC;-1\n;4\nD;1,5');
  assert.strictEqual(erg.gespeichert, false);
  assert.deepStrictEqual(erg.fehler.map((f) => f.zeile), [3, 4, 5, 6]);
  assert.deepStrictEqual(bedarf.bedarfLesen(db).eintraege.map((e) => e.sku), ['ALT']);
});

test('CSV-Übernahme ersetzt alle Bedarfe; Einzelwert setzen/löschen', () => {
  const db = testDb();
  bedarf.bedarfSetzen(db, 'ALT', 9);
  const erg = bedarf.bedarfAusCsv(db, 'A;2\nB;3', 1000);
  assert.strictEqual(erg.gespeichert, true);
  assert.deepStrictEqual(bedarf.bedarfLesen(db).eintraege, [{ sku: 'A', menge: 2, geaendert: 1000 }, { sku: 'B', menge: 3, geaendert: 1000 }]);
  bedarf.bedarfSetzen(db, 'A', 0);
  bedarf.bedarfSetzen(db, 'B', 7, 2000);
  assert.deepStrictEqual(bedarf.bedarfLesen(db).eintraege, [{ sku: 'B', menge: 7, geaendert: 2000 }]);
  assert.throws(() => bedarf.bedarfSetzen(db, 'B', 1.5), /ganze Zahl/);
});

test('Unbekannte Quelle (alter Wert): gilt wie von Hand, ruft nichts auf', () => {
  const db = testDb();
  bedarf.bedarfSetzen(db, 'A', 2);
  const erg = bedarf.bedarfLesen(db, 'alt');
  assert.deepStrictEqual(erg.eintraege.map((e) => [e.sku, e.menge]), [['A', 2]]);
  assert.ok(!bedarf.QUELLEN.includes('alt'));
  assert.strictEqual(bedarf.bedarfLesen(db).quelle, 'manuell');
});

test('Lager: Bestand = Summe, Korrektur bucht nur die Differenz', () => {
  const db = testDb();
  db.prepare("INSERT INTO teil (id, name) VALUES (1, 'A'), (2, 'B')").run();
  db.prepare("INSERT INTO lagerbuchung (teil_id, zeit, menge, grund) VALUES (1, 1, 5, 'druck'), (1, 2, -2, 'abgang')").run();
  assert.deepStrictEqual(lager.bestand(db), { 1: 3, 2: 0 });
  assert.deepStrictEqual(lager.korrektur(db, 1, 10, 'gezählt'), { alt: 3, neu: 10, differenz: 7 });
  assert.strictEqual(lager.bestandTeil(db, 1), 10);
  lager.korrektur(db, 1, 10); // keine Differenz → keine Buchung
  lager.korrektur(db, 1, 10, null, { grund: 'inventur' }); // Inventur wird immer gebucht
  const buchungen = db.prepare('SELECT menge, grund FROM lagerbuchung WHERE teil_id = 1 ORDER BY id').all();
  assert.deepStrictEqual(buchungen.slice(2), [{ menge: 7, grund: 'korrektur' }, { menge: 0, grund: 'inventur' }]);
  assert.throws(() => lager.korrektur(db, 1, -1), /ganze Zahl/);
  assert.throws(() => lager.korrektur(db, 99, 1), /nicht gefunden/);
  assert.strictEqual(lager.bestandListe(db).find((t) => t.id === 1).bestand, 10);
});

test('Lager: ganze Sätze je Artikel = kleinster abgerundeter Wert über die Stückliste, mit Engpass; ohne Stückliste nicht dabei', () => {
  const db = testDb();
  db.prepare("INSERT INTO teil (id, name) VALUES (1, 'Gehäuse'), (2, 'Deckel'), (3, 'Schraube'), (4, 'Einzeln')").run();
  db.prepare(`INSERT INTO lagerbuchung (teil_id, zeit, menge, grund) VALUES
    (1, 1, 7, 'druck'), (2, 1, 3, 'druck'), (3, 1, 12, 'druck'), (3, 2, -2, 'abgang')`).run();
  db.prepare("INSERT INTO artikel (sku) VALUES ('SET-A'), ('SET-B'), ('EINZEL'), ('OHNE')").run();
  db.prepare(`INSERT INTO artikel_teil (sku, teil_id, menge) VALUES
    ('SET-A', 1, 2), ('SET-A', 2, 1), ('SET-A', 3, 4), ('SET-B', 1, 3), ('EINZEL', 4, 1)`).run();
  const s = lager.saetze(db);
  assert.deepStrictEqual([...s.keys()], ['EINZEL', 'SET-A', 'SET-B'], 'Artikel ohne Stückliste fehlen');
  // Gehäuse 7 ÷ 2 = 3, Deckel 3 ÷ 1 = 3, Schraube (12 − 2) ÷ 4 = 2 → 2 ganze Sätze, Engpass Schraube
  assert.deepStrictEqual(s.get('SET-A'), { saetze: 2, teileAnzahl: 3, engpass: [{ teil_id: 3, name: 'Schraube', bestand: 10, menge: 4 }] });
  assert.deepStrictEqual(s.get('SET-B'), { saetze: 2, teileAnzahl: 1, engpass: [{ teil_id: 1, name: 'Gehäuse', bestand: 7, menge: 3 }] });
  assert.strictEqual(s.get('EINZEL').saetze, 0, 'Teil ohne Buchung = Bestand 0');
});

test('Lager: ganze Sätze – negativer Bestand zählt als 0, Gleichstand nach Name, Menge 0 zählt nicht, Aktiv-Haken egal', () => {
  const db = testDb();
  db.prepare("INSERT INTO teil (id, name) VALUES (1, 'B-Teil'), (2, 'A-Teil'), (3, 'Rest')").run();
  db.prepare(`INSERT INTO lagerbuchung (teil_id, zeit, menge, grund) VALUES
    (1, 1, 2, 'druck'), (2, 1, 2, 'druck'), (3, 1, 2, 'druck'), (3, 2, -6, 'abgang')`).run();
  db.prepare("INSERT INTO artikel (sku, aktiv) VALUES ('GLEICH', 0), ('MINUS', 1), ('NULL', 1)").run();
  db.prepare('UPDATE teil SET aktiv = 0 WHERE id = 2').run();
  db.prepare(`INSERT INTO artikel_teil (sku, teil_id, menge) VALUES
    ('GLEICH', 1, 1), ('GLEICH', 2, 1), ('MINUS', 1, 1), ('MINUS', 3, 3), ('NULL', 1, 0)`).run();
  const s = lager.saetze(db);
  assert.deepStrictEqual(s.get('GLEICH').engpass.map((t) => t.name), ['A-Teil', 'B-Teil'], 'Gleichstand: alle knappsten Teile, nach Name');
  assert.strictEqual(s.get('GLEICH').saetze, 2, 'inaktiver Artikel und inaktives Teil zählen mit');
  assert.deepStrictEqual(s.get('MINUS'), { saetze: 0, teileAnzahl: 2, engpass: [{ teil_id: 3, name: 'Rest', bestand: -4, menge: 3 }] });
  assert.strictEqual(s.has('NULL'), false, 'nur Zeilen mit Menge 0 = keine Stückliste');
});

test('Lager: ganze Sätze – derselbe Bestand wie bestand(), eine Abfrage für alle Artikel', () => {
  const db = testDb();
  const teil = db.prepare('INSERT INTO teil (id, name) VALUES (?, ?)');
  const buchung = db.prepare("INSERT INTO lagerbuchung (teil_id, zeit, menge, grund) VALUES (?, ?, ?, 'druck')");
  const artikel = db.prepare('INSERT INTO artikel (sku) VALUES (?)');
  const zeile = db.prepare('INSERT INTO artikel_teil (sku, teil_id, menge) VALUES (?, ?, ?)');
  for (let i = 1; i <= 12; i += 1) {
    teil.run(i, `Teil ${i}`);
    buchung.run(i, i, i * 3 - 10);
  }
  for (let a = 0; a < 30; a += 1) {
    artikel.run(`SKU-${a}`);
    for (let k = 0; k < 3; k += 1) zeile.run(`SKU-${a}`, 1 + ((a + k * 5) % 12), k + 1);
  }
  const prepare = db.prepare.bind(db);
  let abfragen = 0;
  db.prepare = (sql) => { abfragen += 1; return prepare(sql); };
  const s = lager.saetze(db);
  delete db.prepare;
  assert.strictEqual(abfragen, 1, 'keine Abfrage je Artikel oder Teil');
  assert.strictEqual(s.size, 30);
  const b = lager.bestand(db);
  for (const [sku, v] of s) {
    const erwartet = Math.min(...db.prepare('SELECT teil_id, menge FROM artikel_teil WHERE sku = ?').all(sku)
      .map((z) => Math.floor(Math.max(0, b[z.teil_id]) / z.menge)));
    assert.strictEqual(v.saetze, erwartet, sku);
    for (const t of v.engpass) assert.strictEqual(Math.floor(Math.max(0, b[t.teil_id]) / t.menge), v.saetze, sku);
  }
});
