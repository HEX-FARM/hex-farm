// 0.9.0/0.9.1: private und fremde Daten gehören nicht zum Code.
//  • Bambus Meldungstabelle kommt aus HMS_TEXTE oder dem Datenordner; ohne Tabelle bleiben Ampel und Art gleich
//  • Produktmix aus dem Datenordner, Beispiel-CSV mit erfundenen Produkten
//  • ab Werk keine Druckerliste – nur, wenn DRUCKER_DATEI gesetzt ist
process.env.TZ = 'Europe/Berlin';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const hms = require('../src/drucker/hms');
const OHNE_TEXT = require('../src/drucker/hms_ohne_text');
const { normalisieren } = require('../src/drucker/normalisieren');
const { ampelFuer } = require('../src/drucker/normalform');
const { gruppeFuer } = require('../src/web/dringlichkeit');
const { kachel } = require('../src/web/kachel');
const produktmix = require('../seed/import');
const db = require('../src/db');
const { testDb, stillesLog } = require('./helfer/testDb');
const { starten } = require('./helfer/server');
const { ohneTextModul } = require('../tools/hms-texte');

const WURZEL = path.join(__dirname, '..');
const TESTTABELLE = path.join(__dirname, 'fixtures', 'hms', 'texte.json'); // eigene Texte im Format der Bambu-Tabelle
const JETZT = Date.UTC(2026, 10, 15, 10, 0);
const ordner = () => fs.mkdtempSync(path.join(os.tmpdir(), 'hexfarm-a-'));
const MINI = { quelle: 'Test', stand: '2099-01-01', hms: { '0300400600010001': 'Eigener Testtext' }, fehler: { '03004006': 'Düse (Test)' } };
const schreiben = (datei, inhalt) => fs.writeFileSync(datei, typeof inhalt === 'string' ? inhalt : JSON.stringify(inhalt));

// HMS-Eintrag wie im MQTT-Bericht
const roh = (code) => {
  const [a, b, c, d] = code.split('_').map((x) => parseInt(x, 16));
  return { attr: (a * 0x10000 + b) >>> 0, code: (c * 0x10000 + d) >>> 0 };
};

test.afterEach(() => hms.tabelleLaden()); // nächster Test sieht wieder den Normalfall

test('Tabelle: HMS_TEXTE vor Datenordner, sonst keine; kaputte Dateien werden gemeldet und übersprungen', () => {
  const d = ordner();
  schreiben(path.join(d, 'hms_texte.json'), MINI);
  let q = hms.tabelleLaden({ datei: '', datenDir: d });
  assert.deepStrictEqual([q.art, q.stand, q.codes, q.fehler], ['Datenordner', '2099-01-01', 2, []]);
  assert.strictEqual(hms.hmsText('0300_4006'), 'Düse (Test)');
  assert.deepStrictEqual(hms.tabelleQuelle(), q);

  const eigen = path.join(d, 'eigen.json');
  schreiben(eigen, { ...MINI, stand: '2099-02-02', fehler: { '03004006': 'Aus HMS_TEXTE' } });
  q = hms.tabelleLaden({ datei: eigen, datenDir: d });
  assert.deepStrictEqual([q.art, q.stand], ['HMS_TEXTE', '2099-02-02']);
  assert.strictEqual(hms.hmsText('0300_4006'), 'Aus HMS_TEXTE');

  schreiben(eigen, '{ kaputt');
  q = hms.tabelleLaden({ datei: eigen, datenDir: d });
  assert.strictEqual(q.art, 'Datenordner', 'kaputtes HMS_TEXTE → weiter zum Datenordner');
  assert.strictEqual(q.fehler.length, 1);
  assert.match(q.fehler[0], /^HMS_TEXTS: /);
  schreiben(eigen, { hms: {} });
  assert.match(hms.tabelleLaden({ datei: eigen, datenDir: d }).fehler[0], /^HMS_TEXTS: keine Meldungstabelle/);
  assert.deepStrictEqual(hms.tabelleLaden({ datei: path.join(d, 'fehlt.json'), datenDir: d }).fehler, ['HMS_TEXTS: Datei nicht gefunden']);

  // Datenordner ohne Datei → keine (Bambus Tabelle liegt seit 0.9.1 nicht mehr im Code)
  q = hms.tabelleLaden({ datei: '', datenDir: ordner() });
  assert.deepStrictEqual([q.art, q.stand, q.codes, q.fehler], ['keine', null, 0, []]);
  assert.ok(!fs.existsSync(path.join(WURZEL, 'src', 'drucker', 'hms_texte.json')));
});

test('Tabelle: geänderte Datei wird neu gelesen, unveränderte nicht', () => {
  const d = ordner();
  const datei = path.join(d, 'hms_texte.json');
  schreiben(datei, MINI);
  hms.tabelleLaden({ datei: '', datenDir: d });
  schreiben(datei, { ...MINI, fehler: { '03004006': 'Neu und länger als vorher' } });
  hms.tabelleLaden({ datei: '', datenDir: d });
  assert.strictEqual(hms.hmsText('0300_4006'), 'Neu und länger als vorher');
});

test('Ohne Tabelle: jede Meldung bekommt dieselbe Art und Stufe wie mit Tabelle – nur der Text fehlt', () => {
  const tab = JSON.parse(fs.readFileSync(TESTTABELLE, 'utf8'));
  const mit = (code) => hms.eintragAusCode(code, 'P2S');
  const hms16 = (k) => k.match(/.{4}/g).join('_');
  const codes = [
    ...Object.keys(tab.hms).map(hms16), ...Object.keys(tab.fehler).map((k) => `${k.slice(0, 4)}_${k.slice(4)}`),
    ...[...OHNE_TEXT].map((k) => (k.length === 16 ? hms16(k) : `${k.slice(0, 4)}_${k.slice(4)}`)),
  ];
  // dazu je Modul, Bereich und Schwere ein Code, den keine Tabelle kennt
  for (const m of ['0300', '0500', '0501', '0503', '0700', '07FF', '0C00', '1200', '12FF', '1800']) {
    for (const b of ['0100', '0400', '2000', '7000']) for (const s of [1, 2, 3, 4]) codes.push(`${m}_${b}_000${s}_00F1`);
  }
  hms.tabelleLaden({ datei: TESTTABELLE, datenDir: null });
  const vorher = new Map(codes.map((c) => [c, mit(c)]));
  hms.tabelleLaden({ datei: '', datenDir: ordner() });
  for (const c of codes) {
    const a = vorher.get(c);
    const b = mit(c);
    assert.deepStrictEqual([b.art, b.stufe], [a.art, a.stufe], c);
    if (a.text && !Object.values(hms.TEXTE).includes(a.text)) assert.strictEqual(b.text, null, `${c}: Text kommt nur aus der Tabelle`);
  }
  // die eigenen Texte bleiben
  assert.strictEqual(hms.hmsText('07FF_8011'), 'Externe Rolle: Filament ausgegangen');
  assert.strictEqual(hms.hmsText('0702_2100_0002_0001'), 'AMS C Slot 2: Filament aufgebraucht');
  // beobachtet: bleibt „intern", ohne Ampel
  const z = normalisieren({ print: { gcode_state: 'RUNNING', hms: [roh('0500_0600_0002_0070')] } }, { id: 'p2s-1', zeit: JETZT, modell: 'P2S' });
  assert.deepStrictEqual(z.fehler, [{ code: '0500_0600_0002_0070', text: null, stufe: 'info', art: 'intern' }]);
});

test('Liste der Codes ohne Text: tools/hms-texte.js erzeugt sie aus der Tabelle; die eingebaute hat nur Nummern', () => {
  const tab = JSON.parse(fs.readFileSync(TESTTABELLE, 'utf8'));
  const datei = path.join(ordner(), 'ohne_text.js');
  fs.writeFileSync(datei, ohneTextModul(tab));
  const leer = [...Object.entries(tab.hms), ...Object.entries(tab.fehler)].filter(([, v]) => v === '').map(([k]) => k).sort();
  assert.deepStrictEqual([...require(datei)].sort(), leer);
  for (const k of leer) assert.ok(OHNE_TEXT.has(k), `${k} steht auch in der eingebauten Liste`);
  const quelle = fs.readFileSync(path.join(WURZEL, 'src', 'drucker', 'hms_ohne_text.js'), 'utf8');
  assert.match(quelle, /Erzeugt von tools\/hms-texte\.js aus der Tabelle \(Stand \d{4}-\d{2}-\d{2}\)/);
  assert.strictEqual(OHNE_TEXT.size, 98);
  for (const c of OHNE_TEXT) assert.match(c, /^([0-9A-F]{16}|[0-9A-F]{8})$/);
});

test('Kachel: Code ohne Text verlinkt das Bambu-Wiki, Code mit Text und Druckfehler-Codes nicht', () => {
  hms.tabelleLaden({ datei: '', datenDir: ordner() });
  const d = { id: 'p2s-1', name: 'P2S-1', modell: 'P2S', bekannt_hinweis: null, printflow: 0 };
  const html = (bericht) => {
    const z = normalisieren(bericht, { id: 'p2s-1', zeit: JETZT, modell: 'P2S', online: true, sync: true });
    const e = { drucker: d, zustand: z, ampel: ampelFuer(d, z) };
    return kachel({ ...e, gruppe: gruppeFuer(e) });
  };
  const ohne = html({ print: { gcode_state: 'PAUSE', hms: [roh('0300_4006_0001_0001')] } });
  assert.ok(ohne.includes('<a class="hms-code" href="https://wiki.bambulab.com/en/x1/troubleshooting/hmscode/0300_4006_0001_0001" target="_blank" rel="noopener noreferrer"'), ohne);
  const druckfehler = html({ print: { gcode_state: 'FAILED', print_error: 0x03004006 } });
  assert.ok(druckfehler.includes('<span class="hms-code">0300_4006</span>') && !druckfehler.includes('wiki.bambulab'));
  const mitText = html({ print: { gcode_state: 'FAILED', print_error: 0x07ff8011 } });
  assert.ok(mitText.includes('Externe Rolle: Filament ausgegangen') && !mitText.includes('wiki.bambulab'));
  assert.strictEqual(hms.wikiLink('0300_4006'), null);
  assert.strictEqual(hms.wikiLink('creality_3'), null);
});

test('Server: lädt die Tabelle aus seinem Datenordner, meldet die Quelle im Log und unter ⚙ → System', async () => {
  const d = ordner();
  schreiben(path.join(d, 'hms_texte.json'), MINI);
  const zeilen = [];
  const log = { log: (t) => zeilen.push(t), warn: (t) => zeilen.push(`WARN ${t}`), error() {} };
  const app = starten({ PORT: 0, DB_DATEI: ':memory:', DATEN_DIR: d, HMS_TEXTE: '', SIM_ALLE: true, LOGIN_AUS: true, DRUCKER_DATEI: '', log });
  try {
    const html = await (await fetch(`http://127.0.0.1:${app.server.address().port}/einstellungen`)).text();
    assert.match(html, /<div class="zeile" id="meldungstexte"><span>Meldungstexte \(Bambu-Tabelle\)<\/span><span>Datenordner · Stand 2099-01-01 · 2 Codes<\/span><\/div>/);
    assert.ok(zeilen.includes('Message texts: data folder (as of 2099-01-01, 2 codes).'), `Log englisch, auch bei deutscher Oberfläche:\n${zeilen.join('\n')}`);
  } finally {
    await app.stoppen();
  }
  const kaputt = path.join(d, 'kaputt.json');
  schreiben(kaputt, '[]');
  zeilen.length = 0;
  const app2 = starten({ PORT: 0, DB_DATEI: ':memory:', DATEN_DIR: d, HMS_TEXTE: kaputt, SIM_ALLE: true, LOGIN_AUS: true, DRUCKER_DATEI: '', log });
  try {
    const html = await (await fetch(`http://127.0.0.1:${app2.server.address().port}/einstellungen`)).text();
    assert.ok(html.includes('<div class="warn">Meldungstexte: HMS_TEXTS: keine Meldungstabelle'), 'Fehler sichtbar');
    assert.ok(zeilen.some((z) => z.startsWith('WARN Message texts: HMS_TEXTS: keine Meldungstabelle')));
  } finally {
    await app2.stoppen();
  }
});

test('Produktmix: nur aus dem Datenordner; ohne Datei kein Knopf und kein Import, mit Datei genau diese', async () => {
  const d = ordner();
  assert.strictEqual(produktmix.dateiFinden(d), null);
  assert.strictEqual(produktmix.dateiFinden(null), null);
  assert.ok(!fs.existsSync(path.join(WURZEL, 'seed', 'produktmix.csv')), 'Geschäftszahlen nicht mehr im Code');

  const app = starten({ PORT: 0, DB_DATEI: ':memory:', DATEN_DIR: d, SIM_ALLE: true, LOGIN_AUS: true, DRUCKER_DATEI: '', log: stillesLog });
  try {
    const basis = `http://127.0.0.1:${app.server.address().port}`;
    let html = await (await fetch(`${basis}/katalog`)).text();
    assert.ok(html.includes('Keine <span class="mono">produktmix.csv</span> im Datenordner') && !html.includes('action="/katalog/import"'));
    const leer = await fetch(`${basis}/katalog/import`, { method: 'POST', redirect: 'manual', headers: { 'sec-fetch-site': 'same-origin' } });
    assert.match(decodeURIComponent(leer.headers.get('location')), /Keine produktmix\.csv im Datenordner/);

    const eigen = path.join(d, 'produktmix.csv');
    schreiben(eigen, 'produkt;sku;teil;menge;material;gramm_stueck\nTestprodukt;;Teil aus dem Datenordner;1;PETG;12\n');
    assert.deepStrictEqual(produktmix.dateiFinden(d), { datei: eigen, ort: 'Datenordner' });
    html = await (await fetch(`${basis}/katalog`)).text();
    assert.ok(html.includes('<p class="klein">Datei: Datenordner</p>'));
    assert.ok(html.includes('seed/produktmix.beispiel.csv'));
    const r = await fetch(`${basis}/katalog/import`, { method: 'POST', redirect: 'manual', headers: { 'sec-fetch-site': 'same-origin' } });
    assert.strictEqual(r.status, 302);
    assert.match(decodeURIComponent(r.headers.get('location')), /Produktmix importiert – Teile: 1 neu/);
    assert.deepStrictEqual(app.ctx.db.prepare('SELECT name FROM teil').all().map((t) => t.name), ['Teil aus dem Datenordner']);
  } finally {
    await app.stoppen();
  }
});

test('Produktmix-Beispiel: erfundene Produkte, liest sich ohne Fehler, mit Set, Mehrteil-Artikel und Produkt ohne SKU', () => {
  const datenbank = testDb();
  const erg = produktmix.importierenDatei(datenbank, produktmix.BEISPIEL_DATEI);
  assert.deepStrictEqual(erg.fehler, []);
  assert.deepStrictEqual(erg.ohneSku, ['Pflanzschild 5er-Satz']);
  const bom = datenbank.prepare('SELECT sku, menge FROM artikel_teil ORDER BY sku, teil_id').all();
  assert.deepStrictEqual(bom.map((b) => `${b.sku}×${b.menge}`), ['BSP-BOX-L×1', 'BSP-BOX-LD×1', 'BSP-BOX-LD×1', 'BSP-CLIP-10×1', 'BSP-HALTER-1×1', 'BSP-HALTER-3×3']);
  const text = fs.readFileSync(produktmix.BEISPIEL_DATEI, 'utf8');
  assert.match(text.split('\n')[0], /BEISPIEL mit erfundenen Produkten/);
  for (const z of text.split('\n').filter((l) => l && !l.startsWith('#') && !l.startsWith('produkt;'))) assert.match(z, /^[^;]+;(BSP-[A-Z0-9-]+)?;/, 'nur Beispiel-SKUs');
});

test('Ab Werk keine Druckerliste: DRUCKER_DATEI leer = kein Drucker; die Demo-Liste kennt keine Adressen', () => {
  const env = { ...process.env };
  delete env.DRUCKER_DATEI;
  const skript = `process.stdout.write(JSON.stringify(require(${JSON.stringify(path.join(WURZEL, 'src', 'config'))}).DRUCKER_DATEI))`;
  const wert = execFileSync(process.execPath, ['-e', skript], { cwd: ordner(), env }).toString();
  assert.strictEqual(wert, '""');
  const datenbank = db.oeffnen(':memory:');
  try {
    assert.strictEqual(db.druckerSeeden(datenbank, ''), 0);
    assert.strictEqual(datenbank.prepare('SELECT COUNT(*) n FROM drucker').get().n, 0);
    const demo = path.join(WURZEL, 'seed', 'demo-drucker.json');
    const liste = JSON.parse(fs.readFileSync(demo, 'utf8'));
    assert.ok(liste.length > 0 && liste.every((d) => !d.host && !d.seriennummer));
    assert.strictEqual(db.druckerSeeden(datenbank, demo), liste.length);
  } finally {
    datenbank.close();
  }
  assert.ok(!fs.existsSync(path.join(WURZEL, 'seed', 'drucker.json')), 'alte Liste umbenannt');
  const pkg = JSON.parse(fs.readFileSync(path.join(WURZEL, 'package.json'), 'utf8'));
  assert.match(pkg.scripts.dev, /PRINTERS_FILE=\.\/seed\/demo-drucker\.json/);
});

test('Bedarfsquelle: ab Werk „Bedarfsquelle", eigener Name per BEDARFSQUELLE_NAME (geprüft, sonst Vorgabe)', () => {
  const name = require('../src/packstation/name');
  assert.deepStrictEqual([name.name(), name.auswahl(), name.kurz()], ['Bedarfsquelle', 'Bedarfsquelle (HTTP)', 'HTTP']);
  assert.strictEqual(name.nameAus(' Packstation '), 'Packstation');
  assert.strictEqual(name.nameAus('Lager 2'), 'Lager 2');
  for (const boese of ['<b>x</b>', '„x“', 'x'.repeat(31), '', ' ', '-x']) assert.strictEqual(name.nameAus(boese), 'Bedarfsquelle', boese);
  const skript = `const n = require(${JSON.stringify(path.join(WURZEL, 'src', 'packstation', 'name'))}); process.stdout.write(JSON.stringify([n.name(), n.auswahl(), n.kurz()]))`;
  const aus = execFileSync(process.execPath, ['-e', skript], { cwd: ordner(), env: { ...process.env, BEDARFSQUELLE_NAME: 'Packstation' } }).toString();
  assert.deepStrictEqual(JSON.parse(aus), ['Packstation', 'Packstation', 'Packstation'], 'eigener Name steht für sich');
});
