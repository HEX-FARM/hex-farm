// Katalog-Seite: Teile, Bestand, Artikel mit Stückliste, Druckdateien mit Teilen je Platte, Produktmix-Import
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { testDb, stillesLog } = require('./helfer/testDb');
const { miniApp, weiter } = require('./helfer/miniApp');
const { routen, seiteKatalog } = require('../src/web/seiten/katalog');
const lager = require('../src/plan/lager');

async function mitKatalog(fn) {
  const db = testDb();
  const datenDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hexfarm-katalog-'));
  const app = await miniApp(routen, { db, config: { DATEN_DIR: datenDir }, log: stillesLog });
  try {
    await fn({
      db,
      datenDir,
      seite: () => app.get('/katalog'),
      // → { m, f, anker } der Weiterleitung zurück auf /katalog
      senden: async (pfad, felder) => {
        const r = await app.post(pfad, felder);
        const w = weiter(r);
        assert.strictEqual(w.pfad, '/katalog');
        return { m: w.m, f: w.f, anker: new URL(r.headers.get('location'), 'http://x').hash };
      },
    });
  } finally {
    await app.stop();
    fs.rmSync(datenDir, { recursive: true, force: true });
  }
}

test('Teile: anlegen, ändern, doppelte Namen und unbekannte IDs abgewiesen, Zahlen geprüft', async () => {
  await mitKatalog(async ({ db, senden }) => {
    assert.deepStrictEqual(await senden('/katalog/teil', { name: ' Schiene ', lager_sku: 'BSP-SCHIENE-1', material: 'petg', db_stueck: '6,5', mindestbestand: '4' }),
      { m: 'Teil angelegt.', f: null, anker: '#teile' });
    assert.deepStrictEqual(db.prepare('SELECT name, lager_sku, material, db_stueck, mindestbestand, aktiv FROM teil').get(),
      { name: 'Schiene', lager_sku: 'BSP-SCHIENE-1', material: 'PETG', db_stueck: 6.5, mindestbestand: 4, aktiv: 1 });
    // speichern ohne Haken „aktiv" = inaktiv
    assert.strictEqual((await senden('/katalog/teil/1', { name: 'Schiene', db_stueck: '7', mindestbestand: '' })).m, 'Teil gespeichert.');
    assert.deepStrictEqual(db.prepare('SELECT db_stueck, mindestbestand, aktiv, material FROM teil WHERE id = 1').get(), { db_stueck: 7, mindestbestand: 0, aktiv: 0, material: null });

    await senden('/katalog/teil', { name: 'Dose' });
    for (const [pfad, felder, fehler] of [
      ['/katalog/teil', { name: 'Schiene' }, 'Teil „Schiene" gibt es schon'],
      ['/katalog/teil/2', { name: 'Schiene' }, 'Teil „Schiene" gibt es schon'],
      ['/katalog/teil', { name: '  ' }, 'Name fehlt'],
      ['/katalog/teil', { name: 'X', db_stueck: '-1' }, 'DB je Stück muss eine Zahl ≥ 0 sein'],
      ['/katalog/teil', { name: 'X', mindestbestand: '1,5' }, 'Mindestbestand muss eine ganze Zahl ≥ 0 sein'],
      ['/katalog/teil/99', { name: 'Neu' }, 'Teil nicht gefunden'],
    ]) {
      const a = await senden(pfad, felder);
      assert.deepStrictEqual([a.f, a.anker], [fehler, '#teile'], `${pfad} ${JSON.stringify(felder)}`);
    }
    assert.strictEqual(db.prepare('SELECT COUNT(*) AS n FROM teil').get().n, 2);
  });
});

test('Bestand korrigieren: nur die Differenz wird gebucht, Inventur auch ohne Differenz', async () => {
  await mitKatalog(async ({ db, senden }) => {
    await senden('/katalog/teil', { name: 'Schiene' });
    assert.strictEqual((await senden('/katalog/bestand/1', { bestand: '12', grund: 'korrektur', notiz: 'gezählt' })).m, 'Bestand 0 → 12 (+12) gebucht.');
    assert.strictEqual((await senden('/katalog/bestand/1', { bestand: '10', grund: 'inventur' })).m, 'Bestand 12 → 10 (-2) gebucht.');
    assert.strictEqual((await senden('/katalog/bestand/1', { bestand: '10', grund: 'inventur' })).m, 'Bestand 10 → 10 (+0) gebucht.');
    assert.strictEqual((await senden('/katalog/bestand/1', { bestand: '10', grund: 'irgendwas' })).m, 'Bestand 10 → 10 (+0) gebucht.', 'unbekannter Grund = Korrektur');
    assert.deepStrictEqual(db.prepare('SELECT menge, grund, notiz FROM lagerbuchung ORDER BY id').all().map((b) => `${b.menge}:${b.grund}:${b.notiz}`),
      ['12:korrektur:gezählt', '-2:inventur:null', '0:inventur:null'], 'Korrektur ohne Differenz bucht nichts, Inventur schon');
    assert.strictEqual(lager.bestandTeil(db, 1), 10);
    for (const [felder, fehler] of [[{ bestand: '' }, 'Neuen Bestand eintragen'], [{ bestand: '-3' }, 'Bestand muss eine ganze Zahl ≥ 0 sein'], [{ bestand: '2,5' }, 'Bestand muss eine ganze Zahl ≥ 0 sein']]) {
      assert.strictEqual((await senden('/katalog/bestand/1', felder)).f, fehler);
    }
    assert.strictEqual((await senden('/katalog/bestand/99', { bestand: '1' })).f, 'Teil nicht gefunden');
  });
});

test('Artikel & Stückliste: anlegen, Titel ändern, Teile setzen und mit 0 entfernen – leeres Feld entfernt nichts', async () => {
  await mitKatalog(async ({ db, senden, seite }) => {
    await senden('/katalog/teil', { name: 'Schiene' });
    assert.deepStrictEqual(await senden('/katalog/artikel', { sku: 'BSP-SCHIENE-3', titel: 'Schiene 3er' }), { m: 'Artikel BSP-SCHIENE-3 angelegt.', f: null, anker: '#artikel' });
    assert.strictEqual((await senden('/katalog/artikel', { sku: 'BSP-SCHIENE-3' })).f, 'SKU BSP-SCHIENE-3 gibt es schon');
    assert.strictEqual((await senden('/katalog/artikel', { sku: ' ' })).f, 'SKU fehlt');
    assert.strictEqual((await senden('/katalog/artikel/BSP-SCHIENE-3', { titel: 'Schiene 3er Set', aktiv: '1' })).m, 'Artikel BSP-SCHIENE-3 gespeichert.');
    assert.strictEqual((await senden('/katalog/artikel/GIBTS-NICHT', { titel: 'x' })).f, 'Artikel nicht gefunden');

    const bom = () => db.prepare('SELECT sku, teil_id, menge FROM artikel_teil').all().map((z) => `${z.sku}:${z.teil_id}×${z.menge}`);
    assert.strictEqual((await senden('/katalog/artikel/BSP-SCHIENE-3/teil', { teil_id: '1', menge: '3' })).m, 'Stückliste BSP-SCHIENE-3 gespeichert.');
    assert.deepStrictEqual(bom(), ['BSP-SCHIENE-3:1×3']);
    for (const [felder, fehler] of [
      [{ teil_id: '1', menge: '' }, 'Menge fehlt – 0 entfernt das Teil aus der Stückliste'],
      [{ teil_id: '1', menge: '-1' }, 'Menge muss eine ganze Zahl ≥ 0 sein'],
      [{ teil_id: '99', menge: '1' }, 'Teil nicht gefunden'],
    ]) {
      assert.strictEqual((await senden('/katalog/artikel/BSP-SCHIENE-3/teil', felder)).f, fehler, JSON.stringify(felder));
    }
    assert.strictEqual((await senden('/katalog/artikel/GIBTS-NICHT/teil', { teil_id: '1', menge: '1' })).f, 'Artikel nicht gefunden');
    assert.deepStrictEqual(bom(), ['BSP-SCHIENE-3:1×3'], 'falsche Eingaben ändern die Stückliste nicht');
    // alle Mengenfelder sind Pflichtfelder
    const html = await seite();
    assert.strictEqual((html.match(/name="menge" min="[01]" step="1" value="\d+" required/g) || []).length, 2);
    await senden('/katalog/artikel/BSP-SCHIENE-3/teil', { teil_id: '1', menge: '0' });
    assert.deepStrictEqual(bom(), []);
  });
});

test('Artikel: Spalte „ganze Sätze im Lager" – Zahl, Engpass bei mehreren Teilen, „–" ohne Stückliste, negativ = 0', async () => {
  await mitKatalog(async ({ db, senden, seite }) => {
    for (const name of ['Gehäuse', 'Deckel']) await senden('/katalog/teil', { name });
    await senden('/katalog/bestand/1', { bestand: '7' });
    await senden('/katalog/bestand/2', { bestand: '2' });
    for (const sku of ['SET-2T', 'SET-3G', 'OHNE']) await senden('/katalog/artikel', { sku });
    await senden('/katalog/artikel/SET-2T/teil', { teil_id: '1', menge: '1' });
    await senden('/katalog/artikel/SET-2T/teil', { teil_id: '2', menge: '1' });
    await senden('/katalog/artikel/SET-3G/teil', { teil_id: '1', menge: '3' });
    const zeile = (html, sku) => html.split('<tr>').find((z) => z.includes(`<td class="mono">${sku}</td>`));
    let html = await seite();
    assert.ok(html.includes('<th class="l">Stückliste</th><th>ganze Sätze im Lager</th><th></th>'));
    assert.match(zeile(html, 'SET-2T'), /<\/div><\/td><td><b>2<\/b><div class="klein">Engpass: Deckel<\/div><\/td>/);
    assert.match(zeile(html, 'SET-3G'), /<\/div><\/td><td><b>2<\/b><\/td>/, '7 ÷ 3 = 2; ein Teil → kein Engpass-Hinweis');
    assert.match(zeile(html, 'OHNE'), /<\/div><\/td><td>–<\/td>/);
    // Abgang über den Bestand hinaus (Packstation): negativer Bestand zählt als 0
    db.prepare("INSERT INTO lagerbuchung (teil_id, zeit, menge, grund) VALUES (2, 1, -5, 'abgang')").run();
    html = await seite();
    assert.match(zeile(html, 'SET-2T'), /<td><b>0<\/b><div class="klein">Engpass: Deckel<\/div><\/td>/);
    assert.ok(html.includes('<td><b>-3</b>'), 'die Teile-Tabelle zeigt den Bestand weiter roh (−3)');
  });
});

test('Katalog-Seite: ganze Sätze ohne Abfragen je Artikel – gleich viele bei 1 und 30 Artikeln', () => {
  const db = testDb();
  db.prepare("INSERT INTO teil (id, name) VALUES (1, 'Gehäuse'), (2, 'Deckel')").run();
  const artikel = (sku) => {
    db.prepare('INSERT INTO artikel (sku) VALUES (?)').run(sku);
    db.prepare('INSERT INTO artikel_teil (sku, teil_id, menge) VALUES (?, 1, 2), (?, 2, 1)').run(sku, sku);
  };
  // zählt die vorbereiteten Abfragen beim Aufbau der Seite
  const abfragen = () => {
    let n = 0;
    const prepare = db.prepare.bind(db);
    db.prepare = (...a) => { n += 1; return prepare(...a); };
    try {
      const html = seiteKatalog({ db, config: {} });
      return { n, engpaesse: html.split('Engpass: Deckel, Gehäuse').length - 1 };
    } finally {
      delete db.prepare;
    }
  };
  artikel('SET-0');
  const eine = abfragen();
  for (let i = 1; i < 30; i += 1) artikel(`SET-${i}`);
  const viele = abfragen();
  assert.deepStrictEqual([eine.engpaesse, viele.engpaesse], [1, 30], 'beide Teile bei 0 → beide sind Engpass');
  assert.strictEqual(viele.n, eine.n, 'gleich viele Abfragen bei 1 und 30 Artikeln');
});

test('Druckdateien: anlegen, Werte ändern setzt Quelle „manuell", Teile je Platte, Muster geprüft', async () => {
  await mitKatalog(async ({ db, senden, seite }) => {
    await senden('/katalog/teil', { name: 'Schiene' });
    assert.deepStrictEqual(await senden('/katalog/druckdatei', { name: 'Schiene', muster: 'schiene v5', platten: '', minuten_platte: '540', gramm_platte: '300,5', material: 'petg', modelle: 'P2S, A1' }),
      { m: 'Druckdatei angelegt – jetzt Teile je Platte eintragen.', f: null, anker: '#druckdateien' });
    const dd = () => db.prepare('SELECT name, muster, platten, minuten_platte, gramm_platte, material, modelle, aktiv, werte_quelle FROM druckdatei WHERE id = 1').get();
    assert.deepStrictEqual(dd(), { name: 'Schiene', muster: 'schiene v5', platten: 1, minuten_platte: 540, gramm_platte: 300.5, material: 'PETG', modelle: 'P2S, A1', aktiv: 1, werte_quelle: 'manuell' });

    // aus dem Import (Quelle „produktmix"): nur Name/Muster ändern lässt die Quelle stehen, Zeit ändern nicht
    db.prepare("UPDATE druckdatei SET werte_quelle = 'produktmix' WHERE id = 1").run();
    const felder = { name: 'Schiene', muster: 'schiene v5\n/Schiene_V6/\n\n', platten: '1', minuten_platte: '540', gramm_platte: '300.5', material: 'PETG', modelle: 'P2S, A1', aktiv: '1' };
    assert.strictEqual((await senden('/katalog/druckdatei/1', felder)).m, 'Druckdatei gespeichert.');
    assert.deepStrictEqual([dd().muster, dd().werte_quelle], ['schiene v5\n/Schiene_V6/', 'produktmix']);
    await senden('/katalog/druckdatei/1', { ...felder, minuten_platte: '590' });
    assert.strictEqual(dd().werte_quelle, 'manuell');

    for (const [pfad, f, fehler] of [
      ['/katalog/druckdatei/1', { ...felder, muster: '/(a+)+$/' }, /kein gültiger oder ein zu riskanter regulärer Ausdruck/],
      ['/katalog/druckdatei/1', { ...felder, platten: '0' }, /^Platten muss eine ganze Zahl ≥ 1 sein$/],
      ['/katalog/druckdatei', { ...felder, name: '' }, /^Name fehlt$/],
      ['/katalog/druckdatei/99', felder, /^Druckdatei nicht gefunden$/],
    ]) {
      assert.match((await senden(pfad, f)).f, fehler, `${pfad} ${JSON.stringify(f)}`);
    }

    const platte = () => db.prepare('SELECT druckdatei_id, teil_id, stueck_platte FROM druckdatei_teil').all().map((z) => `${z.druckdatei_id}:${z.teil_id}×${z.stueck_platte}`);
    db.prepare("UPDATE druckdatei SET werte_quelle = 'produktmix' WHERE id = 1").run();
    assert.strictEqual((await senden('/katalog/druckdatei/1/teil', { teil_id: '1', stueck_platte: '2' })).m, 'Teile je Platte gespeichert.');
    assert.deepStrictEqual([platte(), dd().werte_quelle], [['1:1×2'], 'manuell']);
    assert.strictEqual((await senden('/katalog/druckdatei/1/teil', { teil_id: '1', stueck_platte: '' })).f, 'Stück je Platte fehlt – 0 entfernt das Teil von der Platte');
    assert.strictEqual((await senden('/katalog/druckdatei/99/teil', { teil_id: '1', stueck_platte: '1' })).f, 'Druckdatei nicht gefunden');
    assert.strictEqual((await senden('/katalog/druckdatei/1/teil', { teil_id: '99', stueck_platte: '1' })).f, 'Teil nicht gefunden');
    assert.deepStrictEqual(platte(), ['1:1×2']);
    const html = await seite();
    assert.strictEqual((html.match(/name="stueck_platte" min="[01]" step="1" value="\d+" required/g) || []).length, 2);
    await senden('/katalog/druckdatei/1/teil', { teil_id: '1', stueck_platte: '0' });
    assert.deepStrictEqual(platte(), []);
  });
});

test('Druckdatei: Modelle, die es bei keinem Drucker gibt → Hinweis beim Speichern, gespeichert wird trotzdem', async () => {
  await mitKatalog(async ({ db, senden }) => {
    const modelle = () => db.prepare('SELECT modelle FROM druckdatei WHERE id = 1').get().modelle;
    // Drucker im Test: P2S, A1, ENDER5MAX
    assert.deepStrictEqual(await senden('/katalog/druckdatei', { name: 'Teil X', muster: 'teil x', modelle: 'X1' }), {
      m: 'Druckdatei angelegt – jetzt Teile je Platte eintragen. Achtung: Modell „X1" gibt es bei keinem Drucker – diese Druckdatei passt dann zu keinem Drucker.',
      f: null, anker: '#druckdateien',
    });
    assert.strictEqual(modelle(), 'X1', 'trotzdem gespeichert');
    const felder = { name: 'Teil X', muster: 'teil x', platten: '1', aktiv: '1' };
    assert.strictEqual((await senden('/katalog/druckdatei/1', { ...felder, modelle: 'P2S, Ender-5 Max' })).m,
      'Druckdatei gespeichert. Achtung: Modell „Ender-5 Max" gibt es bei keinem Drucker – Schreibweise prüfen.');
    assert.strictEqual(modelle(), 'P2S, Ender-5 Max');
    assert.strictEqual((await senden('/katalog/druckdatei/1', { ...felder, modelle: 'X1, Q9' })).m,
      'Druckdatei gespeichert. Achtung: Modelle „X1", „Q9" gibt es bei keinem Drucker – diese Druckdatei passt dann zu keinem Drucker.');
    // bekannte Modelle (Groß/klein und Leerzeichen egal) und leer = alle: kein Hinweis
    for (const m of [' p2s , a1 ', 'ENDER5MAX', '', '  ']) {
      assert.strictEqual((await senden('/katalog/druckdatei/1', { ...felder, modelle: m })).m, 'Druckdatei gespeichert.', JSON.stringify(m));
    }
    assert.strictEqual(modelle(), null, 'leer = alle');
  });
});

test('Produktmix-Import über die Seite: Zusammenfassung, wiederholbar', async () => {
  await mitKatalog(async ({ db, datenDir, senden }) => {
    fs.copyFileSync(require('../seed/import').BEISPIEL_DATEI, path.join(datenDir, 'produktmix.csv'));
    const a = await senden('/katalog/import', {});
    assert.match(a.m, /^Produktmix importiert – Teile: \d+ neu, 0 geändert/);
    assert.strictEqual(a.f, null);
    const teile = db.prepare('SELECT COUNT(*) AS n FROM teil').get().n;
    assert.ok(teile > 0);
    assert.match((await senden('/katalog/import', {})).m, /Teile: 0 neu, 0 geändert/, 'zweiter Import ändert nichts');
    assert.strictEqual(db.prepare('SELECT COUNT(*) AS n FROM teil').get().n, teile);
  });
});

test('Katalog-Seite: leer erklärt sie sich; Packstation-Knopf nur mit Stand; alles escaped', async () => {
  const db = testDb();
  let html = seiteKatalog({ db, config: {} });
  assert.ok(html.includes('<p class="leer">Noch keine Teile.</p>'));
  // Artikel: leerer Zustand nach dem Muster (großes blasses Symbol + Satz), Text unverändert
  assert.match(html, /<div class="leerstand"><svg class="sym" width="48" height="48"[^>]*><use href="#sym-katalog"\/><\/svg><p>Noch keine Artikel – SKUs im Produktmix eintragen und importieren oder hier anlegen\.<\/p><\/div>/);
  assert.ok(html.includes('<p class="leer">Noch keine Druckdateien.</p>'));
  assert.ok(!html.includes('/katalog/artikel-aus-packstation'), 'ohne Packstation-Stand kein Knopf');
  assert.ok(html.includes('<p class="klein nur-handy">Tipp: Den Katalog am besten am Mac bearbeiten'), 'Hinweis nur am Handy');

  const boese = '"><script>x</script>';
  db.prepare('INSERT INTO teil (name, lager_sku) VALUES (?, ?)').run(boese, boese);
  db.prepare('INSERT INTO artikel (sku, titel) VALUES (?, ?)').run('BSP-X', boese);
  db.prepare("INSERT INTO druckdatei (name, muster) VALUES (?, '')").run(boese);
  db.prepare("INSERT INTO teil (name) VALUES ('Zweites')").run();
  db.prepare("INSERT INTO artikel (sku) VALUES ('SET-X')").run();
  db.prepare("INSERT INTO artikel_teil (sku, teil_id, menge) VALUES ('SET-X', 1, 1), ('SET-X', 2, 1)").run();
  html = seiteKatalog({ db, config: {} }, { meldung: boese });
  assert.ok(html.includes('Engpass: &quot;&gt;&lt;script&gt;x&lt;/script&gt;, Zweites'), 'Engpass-Namen escaped');
  assert.ok(!html.includes('<script>x</script>'));
  assert.ok(html.includes('keine Teile – SKU wird nicht eingeplant'));
  assert.ok(html.includes('<tr class="pruefen">'), 'Druckdatei ohne Muster gelb markiert');
});
