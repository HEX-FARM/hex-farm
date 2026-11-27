// Oberfläche 0.6, Schritt 5: Befunde der Prüfung – Symbole als Sprite (auch in Live-Nachrichten), Katalog-Listen
// am Handy, „Letzte Drucke" mit Kapsel, Modellnamen statt Schlüssel, Verweise auf Einstellungen › Betrieb,
// leere Zustände nach dem Muster, Drucker-ID-Muster, Kontraste auf Orange, Kennzahlen, Diagramme.
process.env.TZ = 'Europe/Berlin';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { starten } = require('./helfer/server');
const { testDb, stillesLog } = require('./helfer/testDb');
const { katalogSeeden, managerOhneAdapter, zustand } = require('./helfer/jobsHelfer');
const { CSS, LOGO } = require('../src/web/rahmen');
const { sprite, SYMBOLE } = require('../src/web/symbole');
const { seiteKatalog } = require('../src/web/seiten/katalog');
const { seiteEinstellungen } = require('../src/web/seiten/einstellungen');
const { seiteDruckplan } = require('../src/web/seiten/druckplan');
const { seiteGeraete } = require('../src/web/seiten/geraete');
const { seiteFilament } = require('../src/web/seiten/filament');
const druckerSeite = require('../src/web/seiten/drucker');
const { saeulen, VZ_CSS } = require('../src/statistik/diagramme');
const config = require('../src/config');

const DRUCKER_DATEI = path.join(__dirname, '..', 'seed', 'demo-drucker.json');
const MIN = 60000;
const JETZT = Date.UTC(2026, 9, 26, 10, 0);

// WCAG-Kontrast zweier Farben #rrggbb
const leuchte = (hex) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const kontrast = (a, b) => {
  const [x, y] = [leuchte(a), leuchte(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
};
const leer = (sym, text) => new RegExp(`<div class="leerstand"><svg class="sym" width="48" height="48" aria-hidden="true" focusable="false">`
  + `<use href="#sym-${sym}"/></svg><p>${text.replace(/[.?]/g, '\\$&')}</p>`);

test('Sprite: jede Seite trägt die Symbole genau einmal gleich nach <body>, jeder Verweis trifft; keine Pfade mehr je Symbol', async () => {
  const app = starten({ PORT: 0, DB_DATEI: ':memory:', SIM_ALLE: true, LOGIN_AUS: true, SIM_TEMPO: 1e-9, DRUCKER_DATEI, log: stillesLog });
  try {
    await new Promise((ok) => (app.server.listening ? ok() : app.server.once('listening', ok)));
    const basis = `http://127.0.0.1:${app.server.address().port}`;
    const ids = new Set(SYMBOLE.map((s) => `sym-${s}`));
    for (const pfad of ['/', '/drucker/p2s-1', '/drucker/e5m-1', '/filament', '/protokoll', '/protokoll?pruefen=1', '/druckplan', '/katalog',
      '/wartung', '/statistik', '/einstellungen', '/geraete', '/mehr']) {
      const html = await (await fetch(`${basis}${pfad}`)).text();
      assert.strictEqual(html.split('<svg class="sprite"').length - 1, 1, `${pfad}: ein Sprite`);
      assert.match(html, /<body class="app" data-seite="[a-z]+">\n<svg class="sprite" /, `${pfad}: gleich nach <body>`);
      const verweise = [...html.matchAll(/<use href="#([^"]+)"\/>/g)].map((m) => m[1]);
      assert.ok(verweise.length >= 9, `${pfad}: mindestens die Navigation`);
      for (const v of verweise) assert.ok(ids.has(v), `${pfad}: #${v}`);
      // außerhalb von Sprite und Logo kein gezeichnetes Symbol mehr (früher je Symbol der ganze Pfad)
      const rest = html.replace(sprite(), '').split(LOGO).join('');
      assert.doesNotMatch(rest, /viewBox="0 0 24 24"|<path d=/, pfad);
    }
    // Anmelden: nur das Logo, keine Symbole – also auch kein Sprite
    const login = await (await fetch(`${basis}/login`)).text();
    assert.ok(!login.includes('class="sprite"') && !login.includes('<use '));
  } finally {
    await app.stoppen();
  }
});

test('Katalog: Stückliste und Teile je Platte – Namen brechen um (nie unter den Knopf), „+ Teil" mindestens 120 px, sonst neue Zeile', () => {
  const db = testDb();
  db.prepare("INSERT INTO teil (id, name) VALUES (1, 'Sehr-langer-Teilname-ohne-Leerzeichen-zum-Umbrechen'), (2, 'Zweites Teil')").run();
  db.prepare("INSERT INTO druckdatei (id, name, muster) VALUES (1, 'Datei', 'datei')").run();
  db.prepare('INSERT INTO druckdatei_teil (druckdatei_id, teil_id, stueck_platte) VALUES (1, 1, 2)').run();
  db.prepare("INSERT INTO artikel (sku, titel) VALUES ('SET-1', 'Satz')").run();
  db.prepare("INSERT INTO artikel_teil (sku, teil_id, menge) VALUES ('SET-1', 1, 3)").run();
  const html = seiteKatalog({ db, config: {} });
  // Zeilen: Menge | × Name (bricht in sich um, auch lange Wörter) | Knopf
  assert.ok(html.includes('.liste-klein form.teil-zeile { display:grid; grid-template-columns:auto minmax(0, 1fr) auto; width:100%;\n'
    + '                                 overflow-wrap:anywhere; hyphens:auto; -webkit-hyphens:auto; }'));
  // „+ Teil": flex mit Umbruch (aus .liste-klein form), die Auswahl nie unter 120 px
  assert.ok(html.includes('.liste-klein form { display:flex; gap:6px; align-items:center; margin:0; flex-wrap:wrap; }'));
  assert.ok(html.includes('.liste-klein form.teil-neu select { flex:1 1 120px; min-width:120px; max-width:100%; }'));
  assert.ok(!/form\.teil-neu \{ display:grid/.test(html), 'kein Raster mehr, das die Auswahl auf 14 px drückt');
  // die Stückliste der Artikel ist so breit wie „Teile je Platte" – schmaler scrollt die Tabelle in ihrer Karte
  assert.ok(html.includes('.katalog .stueckliste { width:260px; }') && html.includes('.dd-tabelle .dd-teile { width:250px; }'));
  const artikel = html.slice(html.indexOf('<section class="abschnitt" id="artikel">'), html.indexOf('<section class="abschnitt" id="druckdateien">'));
  assert.ok(artikel.includes('<div class="liste-klein stueckliste">'));
  assert.match(artikel, /<form method="post" action="\/katalog\/artikel\/SET-1\/teil" class="teil-neu">[\s\S]*?<select name="teil_id" aria-label="Teil">/);
  // ohne Artikel: leerer Zustand nach dem Muster
  assert.match(seiteKatalog({ db: testDb(), config: {} }), leer('katalog', 'Noch keine Artikel – SKUs im Produktmix eintragen und importieren oder hier anlegen.'));
});

test('Detailseite: „Letzte Drucke" passt in die Spalte, Ergebnis als Kapsel wie im Protokoll, Stammdaten mit Modellnamen, ohne Kamera leerer Zustand', () => {
  const db = testDb();
  const katalog = katalogSeeden(db);
  const manager = managerOhneAdapter(db);
  manager.zustandEmpfangen('e5m-1', { ...zustand('e5m-1', 'manuell'), online: false });
  const job = db.prepare(`INSERT INTO job (drucker_id, fingerabdruck, datei, start, ende, ergebnis, druckdatei_id, geprueft)
    VALUES ('e5m-1', ?, ?, ?, ?, ?, ?, 1)`);
  job.run('a', 'Ein_sehr_langer_Dateiname_ohne_Katalogteil_24er.gcode.3mf', JETZT - 300 * MIN, JETZT - 200 * MIN, 'fertig', null);
  job.run('b', 'Schiene_1x_PETG.gcode.3mf', JETZT - 100 * MIN, JETZT - 50 * MIN, 'fehlgeschlagen', katalog.dateien.schiene);
  const html = druckerSeite.seiteDrucker({ db, manager, config: {} }, 'e5m-1', { jetzt: JETZT });
  assert.ok(html.includes('.ld-teil > div { min-width:0; overflow-wrap:anywhere; }'));
  // Zustand der Zeile als Streifen links wie im Protokoll – auf roter Fläche verschwände die rote Kapsel
  assert.ok(html.includes('<section class="abschnitt letzte-drucke">'));
  assert.ok(html.includes('.letzte-drucke tr.pruefen td, .letzte-drucke tr.fehler td { background:none; }'));
  assert.ok(html.includes('.letzte-drucke tr.fehler > td:first-child { box-shadow:inset 4px 0 0 var(--rot); }'));
  const ergebnis = [...html.matchAll(/<td class="l" data-label="Ergebnis"><span class="pill ton-(\w+)"><svg[^>]*><use href="#sym-(\w+)"\/><\/svg><span>([^<]+)<\/span><\/span><\/td>/g)]
    .map((m) => [m[1], m[2], m[3]]);
  assert.deepStrictEqual(ergebnis, [['fehler', 'kreuz', 'fehlgeschlagen'], ['ok', 'haken', 'fertig']]);
  assert.ok(html.includes('<tr><td>Modell</td><td>Ender-5 Max</td></tr>'), 'Name statt Schlüssel ENDER5MAX');
  assert.match(html, leer('kamera', 'Keine Kamera eingerichtet.'));
});

test('Einstellungen: Modellname in der Tabelle (das Formular behält den Schlüssel), Drucker-ID-Muster gültig auch mit v-Flag', () => {
  const db = testDb();
  const ctx = {
    db, config: { ...config, DATEN_DIR: '/gibts/nicht', SIM_ALLE: false, LOGIN_AUS: true, PACKSTATION_URL: '' },
    manager: { ausgehend: [], liste: () => [] }, dienste: {},
  };
  const html = seiteEinstellungen(ctx);
  assert.match(html, /<td><b>Ender-5 Max<\/b><\/td>\s*<td class="l" data-label="Modell">Ender-5 Max<\/td>/);
  assert.match(html, /<td><b>A1 PrintFlow<\/b><\/td>\s*<td class="l" data-label="Modell">A1 · PrintFlow<\/td>/);
  assert.ok(html.includes('<option selected>ENDER5MAX</option>'), 'Auswahl im Formular: Schlüssel');
  // aktuelle Browser übersetzen pattern= mit dem v-Flag: dort muss der Bindestrich in der Klasse maskiert sein
  assert.ok(html.includes('<input name="id" placeholder="p2s-7" required pattern="[a-z0-9\\-]{1,30}">'));
  const muster = /pattern="([^"]+)"/.exec(html.slice(html.indexOf('name="id" placeholder')))[1];
  const re = new RegExp(`^(?:${muster})$`, 'v');
  assert.deepStrictEqual(['p2s-7', 'ender-2', 'P2S 7', 'x'.repeat(31), ''].map((v) => re.test(v)), [true, true, false, false, false]);
  assert.throws(() => new RegExp('^(?:[a-z0-9-]{1,30})$', 'v'), SyntaxError, 'so war es: ungültig, der Browser ignorierte das Muster');
  // Nur-Lese-Nachweis ohne Nachrichten: leerer Zustand nach dem Muster
  assert.match(html, leer('auge', 'Noch nichts gesendet.'));
});

test('Leere Zustände nach dem Muster und Verweise auf „Einstellungen › Betrieb" als Link statt ⚙', () => {
  const db = testDb();
  const druckplan = seiteDruckplan({ db, manager: { liste: () => [] }, log: stillesLog, dienste: { packstation: { aktiv: true, status: () => ({}) } }, config: {} });
  assert.match(druckplan, leer('kalender', 'Noch kein Bedarf eingetragen.'));
  assert.ok(druckplan.includes('(<a href="/einstellungen#betrieb">Einstellungen › Betrieb</a>)'));
  const geraete = seiteGeraete({ db, config: { ...config, LOGIN_AUS: false, PUBLIC_URL: 'https://farm.example' } }, { sitzung: { art: 'voll', passkey: 1 } });
  assert.match(geraete, leer('schluessel', 'Noch kein Passkey angelegt.'));
  db.prepare("INSERT INTO spule (material, netto_g, status, eingang) VALUES ('PETG', 5000, 'aktiv', 1)").run();
  const filament = seiteFilament({ db, manager: { liste: () => [] }, log: stillesLog, dienste: {}, config: {} });
  assert.ok(filament.includes('(einstellbar unter <a href="/einstellungen#betrieb">Einstellungen › Betrieb</a>).'));
  // das Zahnrad-Zeichen kommt in keiner Seite mehr vor (den Knopf gibt es seit 0.6 nicht mehr)
  const dateien = (ordner) => fs.readdirSync(ordner, { withFileTypes: true })
    .flatMap((d) => (d.isDirectory() ? dateien(path.join(ordner, d.name)) : [path.join(ordner, d.name)])).filter((f) => f.endsWith('.js'));
  for (const f of [...dateien(path.join(__dirname, '..', 'src', 'web')), path.join(__dirname, '..', 'src', 'plan', 'bedarf.js')]) {
    assert.ok(!fs.readFileSync(f, 'utf8').includes('⚙'), path.basename(f));
  }
});

test('Farben und Raster: „Licht an" ohne Rot und Grün, alle Text-Paare ≥ 4,5:1, Häkchen gold, Kennzahlen auf einer Linie und zu fünft in einer Reihe', () => {
  const wert = (block, name) => (new RegExp(`${name}:(#[0-9a-f]{6})`, 'i').exec(block) || [])[1];
  const hell = CSS.slice(CSS.indexOf(':root {'), CSS.indexOf('@media (prefers-color-scheme: dark)'));
  const dunkel = CSS.slice(CSS.indexOf(':root[data-thema="dunkel"] {'));
  // Schrift / Grund in beiden Darstellungen – auf den hellen („braucht dich") und den ruhigen Karten
  const paare = [['--licht-text', '--licht'], ['--licht-leise', '--licht'], ['--licht-text', '--licht-kopf'], ['--licht-leise', '--licht-einsatz'],
    ['--licht-ton-text', '--licht-ton'], ['--licht-warn-text', '--licht-warn'], ['--licht-problem-text', '--licht-problem'],
    ['--licht-gold-text', '--licht-gold'], ['--licht-knopf-text', '--licht-knopf'], ['--ton-fehler-text', '--ton-fehler'],
    ['--ton-warn-text', '--ton-warn'], ['--ton-ok-text', '--ton-ok'], ['--ton-info-text', '--ton-info']];
  for (const [name, block] of [['hell', hell], ['dunkel', dunkel]]) {
    for (const [s, g] of paare) {
      const k = kontrast(wert(block, s), wert(block, g));
      assert.ok(k >= 4.5, `${name}: ${s} auf ${g} = ${k.toFixed(2)}:1`);
    }
    // Bernstein-Band (Störung) trägt dunkle Schrift
    assert.ok(kontrast('#1c1c1c', wert(block, '--problem')) >= 4.5, `${name}: Schrift auf --problem`);
  }
  assert.ok(kontrast(wert(hell, '--problem-text'), '#ffffff') >= 4.5, 'Bernstein als Schrift auf Weiß');
  assert.ok(kontrast(wert(dunkel, '--problem-text'), wert(dunkel, '--flaeche')) >= 4.5, 'Bernstein als Schrift auf dunkler Karte');
  // kein Statusband mehr in Rot oder Grün; Störung zusätzlich mit Rahmen und Symbol (kachel.js)
  for (const alt of ['.dk.g-stoerung .dk-kopf { background:var(--rot)', '.dk.g-druckt .dk-kopf { background:var(--gruen)', '.dk.g-abnehmen .dk-kopf { background:var(--orange)']) {
    assert.ok(!CSS.includes(alt), alt);
  }
  assert.ok(CSS.includes('.dk.g-stoerung .dk-kopf, .dk.g-offline .dk-kopf { background:var(--problem); color:#1c1c1c; }'));
  assert.ok(CSS.includes('.dk.g-stoerung, .dk.g-offline { box-shadow:0 0 0 3px var(--problem); }'));
  assert.ok(CSS.includes('.abz-licht { background:#efeadf; color:#1c1c1c; }'));
  // Häkchen und Auswahlpunkte überall gold
  assert.ok(CSS.includes('input[type="checkbox"], input[type="radio"] { flex:none; min-height:0; accent-color:var(--gold); }'));
  // Kennzahlen: Zeilen wachsen nicht mit der Höhe der Nachbarn; 160 px → fünf Kacheln neben der schmalen Leiste
  assert.match(CSS, /\.kpi-kachel \{ display:grid; grid-template-columns:auto minmax\(0, 1fr\); align-items:center; align-content:start;/);
  assert.ok(CSS.includes('.kpi-reihe { display:grid; grid-template-columns:repeat(auto-fit, minmax(min(160px, 100%), 1fr)); gap:12px; margin:16px 0; }'));
  // so schmal passt „DRUCKSTUNDEN" nicht in die Zeile: trennen (DRUCK-STUNDEN), aber nur lange Wörter – nie über den Rand
  assert.match(CSS, /\.kpi-kachel \.l \{[^}]*hyphens:auto; -webkit-hyphens:auto; hyphenate-limit-chars:10 5 5; \}/);
  const breite = 1000 - 76 - 2 * 24; // 1000 px: schmale Leiste, Rand von main
  assert.ok(5 * 160 + 4 * 12 <= breite, 'fünf Kacheln passen bei 1000 px in eine Reihe');
});

test('Diagramme: Säulen-Beschriftungen überlappen nicht (Abstand ≥ jede n-te), die letzte rechtsbündig; Soll-Linie hinter den Werten', () => {
  for (const n of [5, 7, 13, 14, 30, 31, 90]) {
    const daten = Array.from({ length: n }, (_, i) => ({ label: `L${i}`, wert: i + 1 }));
    const html = saeulen(daten);
    const saeulenHtml = html.split('<div class="vz-sl vz-mark"').slice(1);
    assert.strictEqual(saeulenHtml.length, n);
    const beschriftet = saeulenHtml.map((x, i) => (x.includes('<span class="vz-sl-label">') ? i : -1)).filter((i) => i >= 0);
    const jede = Math.ceil(n / 8);
    assert.strictEqual(beschriftet[beschriftet.length - 1], n - 1, `${n}: die letzte ist beschriftet`);
    assert.strictEqual(beschriftet[0], 0, `${n}: die erste auch`);
    for (let i = 1; i < beschriftet.length; i += 1) {
      assert.ok(beschriftet[i] - beschriftet[i - 1] >= jede, `${n}: ${beschriftet.join(',')}`);
    }
  }
  assert.ok(VZ_CSS.includes('.vz-sl:last-child .vz-sl-label { left:auto; right:0; transform:none; }'));
  assert.match(VZ_CSS, /\.vz-hb-wert \{ position:relative; z-index:1; margin-left:4px; padding:0 4px 0 2px; background:var\(--flaeche\);/);
});
