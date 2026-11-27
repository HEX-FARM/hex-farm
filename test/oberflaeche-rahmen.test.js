// App-Rahmen (0.6): Navigation in fester Reihenfolge, aktueller Bereich je Seite (am Handy MEHR
// für die Bereiche dahinter), Darstellung per /static/thema.js im <head> (blockierend, kein Inline-JS),
// dunkle Farben auch für data-thema="dunkel", Abzeichen (versteckt bei 0, Puffer, nach POST frisch),
// neue Seiten /wartung und /mehr (mit Login wie alle anderen), Seitenkopf auf jeder Seite.
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const { EventEmitter } = require('events');
const { starten } = require('./helfer/server');
const auth = require('../src/web/auth');
const { rahmen, CSS, BEREICHE, VERSION } = require('../src/web/rahmen');
const { VZ_CSS } = require('../src/statistik/diagramme');
const abzeichen = require('../src/web/abzeichen');
const spulen = require('../src/filament/spulen');
const { SseHub } = require('../src/web/sse');
const { seiteWartung } = require('../src/web/seiten/wartung');
const { testDb } = require('./helfer/testDb');
const { managerOhneAdapter, zustand } = require('./helfer/jobsHelfer');

const DRUCKER_DATEI = path.join(__dirname, '..', 'seed', 'demo-drucker.json');
const still = { log() {}, warn() {}, error() {} };

// SIM_TEMPO winzig: die Simulation steht still, nichts ändert sich während eines Tests
async function mitApp(fn, extra = {}) {
  const app = starten({ PORT: 0, DB_DATEI: ':memory:', SIM_ALLE: true, LOGIN_AUS: true, SIM_TEMPO: 1e-9, DRUCKER_DATEI, log: still, ...extra });
  try {
    await new Promise((ok) => (app.server.listening ? ok() : app.server.once('listening', ok)));
    await fn({ app, basis: `http://127.0.0.1:${app.server.address().port}` });
  } finally {
    await app.stoppen();
  }
}

const ohneTrennstrich = (s) => s.replace(/­/g, '');
// Einträge der Navigation in Reihenfolge: [href, Beschriftung, Klassen]
const navEintraege = (html) => [...html.matchAll(/<a href="([^"]+)" class="(nav[^"]*)"[^>]*>[\s\S]*?<span class="nav-text">([^<]*)<\/span>/g)]
  .map((m) => [m[1], ohneTrennstrich(m[3]), m[2]]);
const aktuell = (html) => [...html.matchAll(/<a href="([^"]+)" class="nav[^"]*" aria-current="page">/g)].map((m) => m[1]);
const kopf = (html) => html.slice(0, html.indexOf('</head>'));
const ohneJson = (html) => html.replace(/<script type="application\/json"[^>]*>[\s\S]*?<\/script>/g, '');

test('Navigation: Reihenfolge und Beschriftung wie im Entwurf, groß geschrieben per CSS; unten am Handy vier Bereiche und MEHR', () => {
  const html = rahmen('uebersicht', '<p>x</p>');
  const eintraege = navEintraege(html);
  assert.deepStrictEqual(eintraege.map(([href, text]) => [href, text.toUpperCase()]), [
    ['/', 'DRUCKER'], ['/filament', 'FILAMENT'], ['/protokoll', 'PROTOKOLL'], ['/druckplan', 'DRUCKPLAN'],
    ['/katalog', 'KATALOG'], ['/wartung', 'WARTUNG'], ['/statistik', 'STATISTIK'], ['/einstellungen', 'EINSTELLUNGEN'],
    ['/mehr', 'MEHR'],
  ]);
  assert.deepStrictEqual(eintraege.filter(([, , k]) => /\bunten\b/.test(k)).map(([, t]) => t.toUpperCase()),
    ['DRUCKER', 'FILAMENT', 'PROTOKOLL', 'DRUCKPLAN', 'MEHR'], 'Leiste unten am Handy');
  assert.ok(/class="nav nav-mehr unten"/.test(html), 'MEHR nur am Handy (CSS .nav-mehr)');
  assert.match(CSS, /\.nav \{[^}]*text-transform:uppercase/, 'Beschriftung erscheint in Großbuchstaben');
  assert.match(CSS, /\.nav-mehr \{ display:none; \}/);
  assert.match(CSS, /@media \(max-width:760px\) \{[\s\S]*\.nav:not\(\.unten\) \{ display:none; \}[\s\S]*\.nav-mehr \{ display:flex; \}/);
  assert.strictEqual(BEREICHE.length, 8);
  // jedes Symbol als Inline-SVG (aria-hidden), Navigation mit Namen
  assert.match(html, /<nav class="bereiche" aria-label="Bereiche">/);
  assert.strictEqual((html.match(/<a href="[^"]+" class="nav[^"]*"[^>]*><svg class="sym"[^>]*aria-hidden="true"/g) || []).length, 9);
});

test('Aktueller Bereich: genau der Eintrag der Seite; Geräte zählt zu EINSTELLUNGEN; am Handy MEHR für Katalog, Wartung, Statistik, Einstellungen', () => {
  const erwartet = {
    uebersicht: ['/'], drucker: ['/'], filament: ['/filament'], protokoll: ['/protokoll'], druckplan: ['/druckplan'],
    katalog: ['/katalog', '/mehr'], wartung: ['/wartung', '/mehr'], statistik: ['/statistik', '/mehr'],
    einstellungen: ['/einstellungen', '/mehr'], geraete: ['/einstellungen', '/mehr'], mehr: ['/mehr'],
  };
  for (const [seite, pfade] of Object.entries(erwartet)) {
    const html = rahmen(seite, '');
    assert.deepStrictEqual(aktuell(html), pfade, seite);
    assert.ok(html.includes(`<body class="app" data-seite="${seite}">`), seite);
  }
  // Bereich der Navigation und Seitenschlüssel sind escapt/fest – nichts Fremdes landet in den Links
  assert.deepStrictEqual(aktuell(rahmen('"><script>', '')), []);
  assert.ok(!rahmen('"><script>', '').includes('<script>"'));
});

test('Echte Seiten: aktueller Bereich, Seitenkopf mit Titel und Symbol, thema.js blockierend im <head>, kein Inline-JS', async () => {
  await mitApp(async ({ basis }) => {
    const seiten = [
      ['/', ['/'], 'Drucker'], ['/drucker/p2s-1', ['/'], 'P2S-1'], ['/filament', ['/filament'], 'Filament'],
      ['/protokoll', ['/protokoll'], 'Protokoll'], ['/druckplan', ['/druckplan'], 'Druckplan'],
      ['/katalog', ['/katalog', '/mehr'], 'Katalog'], ['/wartung', ['/wartung', '/mehr'], 'Wartung'],
      ['/statistik', ['/statistik', '/mehr'], 'Statistik'], ['/einstellungen', ['/einstellungen', '/mehr'], 'Einstellungen'],
      ['/geraete', ['/einstellungen', '/mehr'], 'Geräte &amp; Passkeys'], ['/mehr', ['/mehr'], 'Mehr'],
    ];
    for (const [pfad, pfade, titel] of seiten) {
      const r = await fetch(`${basis}${pfad}`);
      assert.strictEqual(r.status, 200, pfad);
      const html = await r.text();
      assert.deepStrictEqual(aktuell(html), pfade, pfad);
      assert.match(html, new RegExp(`<h1 class="sk-titel"><svg class="sym"[^>]*>[\\s\\S]*?</svg><span>${titel}</span></h1>`), pfad);
      // Darstellung vor dem ersten Zeichnen: im <head>, vor dem CSS, ohne defer/async
      const k = kopf(html);
      assert.match(k, /<script src="\/static\/thema\.js\?v=[a-z0-9]+"><\/script>\s*<style>/, pfad);
      assert.doesNotMatch(k, /thema\.js[^>]*(defer|async)/, pfad);
      assert.doesNotMatch(ohneJson(html), /<script>(?!<\/script>)/, `${pfad}: kein Inline-JS`);
      assert.strictEqual((html.match(/<h1[\s>]/g) || []).length, 1, `${pfad}: eine Überschrift erster Ebene`);
      assert.ok(html.includes(`<span class="version">v${VERSION}</span>`), pfad);
      assert.ok(html.includes('<div class="gesamt" id="gesamt" aria-live="polite"'), `${pfad}: Farmstatus in der Seitenleiste`);
      assert.match(html, /<span class="gesamt-text">\d+ [^<]+<\/span>/, `${pfad}: Farmstatus gefüllt`);
    }
    // Login-Seite folgt der Darstellung auch
    const login = await (await fetch(`${basis}/login`)).text();
    assert.match(kopf(login), /<script src="\/static\/thema\.js\?v=[a-z0-9]+"><\/script>/);
    for (const s of ['<link rel="icon" href="/static/icon.svg" type="image/svg+xml">', '<link rel="apple-touch-icon" href="/static/apple-touch-icon.png">']) {
      assert.ok(kopf(login).includes(s), `Login: ${s} (sonst fragt der Browser /favicon.ico ab)`);
    }
    // das Skript selbst: liest localStorage geschützt, setzt nur die zwei Attribute
    const r = await fetch(`${basis}/static/thema.js`);
    assert.strictEqual(r.status, 200);
    assert.match(r.headers.get('content-type'), /javascript/);
    const js = await r.text();
    for (const s of ["getItem('hexfarm.thema')", "getItem('hexfarm.leiste')", "setAttribute('data-thema', thema)", "setAttribute('data-leiste', 'schmal')", 'try {']) {
      assert.ok(js.includes(s), s);
    }
    assert.doesNotMatch(js, /document\.write|innerHTML|eval\(/);
  });
});

test('Darstellung: dunkle Farben per Media-Query (außer „Hell" gewählt) und für data-thema="dunkel" – alte Farbnamen bleiben', () => {
  const block = (sel) => {
    const i = CSS.indexOf(sel);
    assert.ok(i >= 0, sel);
    return CSS.slice(CSS.indexOf('{', i) + 1, CSS.indexOf('}', i)).replace(/\s+/g, ' ').replace(/color-scheme:dark;/, '').trim();
  };
  assert.match(CSS, /@media \(prefers-color-scheme: dark\) \{\s*:root:not\(\[data-thema="hell"\]\) \{/);
  const perSystem = block(':root:not([data-thema="hell"]) {');
  assert.strictEqual(block(':root[data-thema="dunkel"] {'), perSystem, 'beide dunklen Blöcke gleich');
  for (const t of ['--grund:#141414', '--seite:#141414', '--flaeche:#1f1f1f', '--einsatz:#161616', '--linie:#2e2e2e', '--knopf-haupt:#e9e7e1',
    '--ton-ok:#262626', '--ton-ok-text:#d6d3cb', '--ton-gold:#3a3218', '--ton-gold-text:#e2c25a',
    // „Licht an" (0.9.2): ohne Rot und Grün, helle Karten für „braucht dich", Bernstein nur für Probleme
    '--gruen:#d9d6cf', '--rot:#f0b429', '--problem:#f0b429', '--licht:#efeadf', '--licht-text:#1c1c1c', '--fortschritt:#d9d6cf']) {
    assert.ok(perSystem.includes(t), t);
  }
  assert.match(CSS, /:root\[data-thema="hell"\] \{ color-scheme:light; \}/);
  const hell = CSS.slice(CSS.indexOf(':root {'), CSS.indexOf('@media (prefers-color-scheme: dark)'));
  for (const name of ['--gold', '--dunkel', '--grund', '--karte', '--text', '--leise', '--rand', '--gruen', '--rot', '--gelb', '--blau', '--grau',
    '--orange', '--offline', '--gelb-text', '--hell-gruen', '--hell-gelb', '--hell-rot', '--hell-blau', '--balken', '--knopf-haupt',
    '--knopf-haupt-text', '--knopf-aus', '--knopf-aus-text', '--leiste-unten',
    '--seite', '--flaeche', '--einsatz', '--leiste', '--leiste-text', '--leiste-aktiv', '--linie', '--duese', '--bett', '--kammer',
    '--ton-ok', '--ton-warn', '--ton-fehler', '--ton-info', '--ton-neutral', '--ton-gold', '--r-karte', '--r-einsatz', '--r-pill']) {
    assert.match(hell, new RegExp(`${name}:`), name);
  }
  assert.match(hell, /--seite:#f2f0ea;/);
  assert.match(hell, /--einsatz:#f7f5ef;/);
  assert.match(hell, /--leiste:#1c1c1c; --leiste-text:#bdbab2;/);
  // Diagramme folgen derselben Regel
  assert.match(VZ_CSS, /@media \(prefers-color-scheme: dark\) \{ :root:not\(\[data-thema="hell"\]\) \.vz \{ --vz-reihe:#3987e5;/);
  assert.match(VZ_CSS, /:root\[data-thema="dunkel"\] \.vz \{ --vz-reihe:#3987e5;/);
});

test('Rahmen: Darstellung und Einklappen erst mit JavaScript, Farmstatus mit Titel, schmale Leiste auch eingeklappt am Desktop', () => {
  const html = rahmen('filament', '', { gesamt: { ampel: 'rot', text: '1 Störung · <b>2</b> drucken' } });
  assert.match(html, /<button type="button" class="leiste-knopf thema-knopf" id="thema-knopf" aria-label="Darstellung wechseln"[^>]* hidden>/);
  assert.match(html, /<button type="button" class="leiste-knopf einklappen" id="leiste-knopf" aria-controls="leiste" aria-expanded="true"[^>]* hidden>/);
  assert.ok(html.includes('<header class="seitenleiste" id="leiste">'), 'Seitenleiste = Kopfbereich der Seite (Marke, Navigation, Status)');
  assert.ok(html.includes('title="1 Störung · &lt;b&gt;2&lt;/b&gt; drucken" data-stand="rot|1 Störung · &lt;b&gt;2&lt;/b&gt; drucken">'
    + '<span class="punkt rot"></span><span class="gesamt-text">1 Störung · &lt;b&gt;2&lt;/b&gt; drucken</span>'), 'escapt, mit Stand für app.js');
  assert.ok(html.includes('<a class="sprung" href="#inhalt">') && html.includes('<main id="inhalt">'), 'Sprung zum Inhalt');
  assert.match(CSS, /@media \(min-width:761px\) and \(max-width:1199px\) \{[\s\S]*body\.app \{ padding-left:76px; \}/);
  assert.match(CSS, /@media \(min-width:1200px\) \{\s*:root\[data-leiste="schmal"\] body\.app \{ padding-left:76px; \}/);
  // Seitenkopf vor den Meldungen
  const mit = rahmen('filament', '<p>inhalt</p>', { kopf: '<header class="seitenkopf">K</header>', meldung: 'Gespeichert.' });
  assert.ok(mit.indexOf('seitenkopf') < mit.indexOf('<div class="meldung">Gespeichert.</div>'));
});

test('Abzeichen: bei 0 versteckt, sonst Zahl mit Satz für Screenreader und Tooltip; MEHR zeigt die Wartung mit', () => {
  const null0 = rahmen('uebersicht', '', { abzeichen: { drucker: 0, filament: 0, protokoll: 0, druckplan: 0, wartung: 0 } });
  const alle = [...null0.matchAll(/<span class="abz [^"]*" data-abzeichen="(\w+)"[^>]*>/g)];
  assert.strictEqual(alle.length, 6, 'fünf Bereiche mit Abzeichen + MEHR');
  assert.ok(alle.every((m) => / hidden>$/.test(m[0])), 'alle versteckt');
  assert.deepStrictEqual(rahmen('uebersicht', '').match(/data-abzeichen="\w+"[^>]* hidden>/g).length, 6, 'ohne Zahlen: wie 0');

  const html = rahmen('uebersicht', '', { abzeichen: { drucker: 2, filament: 3, protokoll: 54, druckplan: 1, wartung: 4 } });
  const abz = (art) => [...html.matchAll(new RegExp(`<span class="abz abz-(\\w+)" data-abzeichen="${art}" title="([^"]*)"( hidden)?><span class="vh">([^<]*)</span><b>(\\d+)</b></span>`, 'g'))]
    .map((m) => ({ ton: m[1], titel: m[2], versteckt: Boolean(m[3]), satz: m[4], zahl: Number(m[5]) }));
  assert.deepStrictEqual(abz('drucker'), [{ ton: 'licht', titel: 'Braucht dich: 2', versteckt: false, satz: 'Braucht dich: ', zahl: 2 }]);
  assert.deepStrictEqual(abz('filament'), [{ ton: 'problem', titel: 'Warnungen: 3', versteckt: false, satz: 'Warnungen: ', zahl: 3 }]);
  assert.deepStrictEqual(abz('protokoll'), [{ ton: 'leise', titel: 'Bitte prüfen: 54', versteckt: false, satz: 'Bitte prüfen: ', zahl: 54 }]);
  assert.deepStrictEqual(abz('druckplan'), [{ ton: 'gold', titel: 'Freie Drucker mit Vorschlag: 1', versteckt: false, satz: 'Freie Drucker mit Vorschlag: ', zahl: 1 }]);
  assert.strictEqual(abz('wartung').length, 2, 'WARTUNG und MEHR');
  assert.ok(abz('wartung').every((a) => a.zahl === 4 && a.ton === 'leise' && !a.versteckt));
  // Unsinn wird 0
  assert.ok(/data-abzeichen="drucker"[^>]* hidden><span class="vh">Braucht dich: <\/span><b>0<\/b>/.test(rahmen('uebersicht', '', { abzeichen: { drucker: '<b>' } })));
});

const naechsterTakt = () => new Promise((ok) => setImmediate(ok));

test('Abzeichen zählen: Braucht dich und Wartung aus dem Speicher, Rest aus der Datenbank – nur im laufenden HEX-FARM, nie während der Seite (im Hintergrund), 60 s gepuffert', async () => {
  const db = testDb();
  const manager = managerOhneAdapter(db);
  const JETZT = Date.now();
  manager.zustandEmpfangen('p2s-1', zustand('p2s-1', 'fertig', { datei: 'x.3mf' }));
  manager.zustandEmpfangen('e5m-1', { ...zustand('e5m-1', 'manuell'), online: false }); // ohne Live-Daten: braucht niemanden
  manager.zustandEmpfangen('a1-1', { ...zustand('a1-1', 'druckt', { restMin: 30 }),
    fehler: [{ code: '0501_0400_0003_0002', text: 'Bitte schmieren', stufe: 'info', art: 'wartung' }] });
  const einf = db.prepare(`INSERT INTO job (drucker_id, fingerabdruck, datei, start, ende, ergebnis, geprueft) VALUES ('p2s-1', ?, 'a.3mf', ?, ?, ?, ?)`);
  einf.run('a', JETZT - 7200000, JETZT - 3600000, 'unbekannt', 0);
  einf.run('b', JETZT - 7200000, JETZT - 3600000, 'fertig', 1);
  einf.run('c', JETZT - 600000, null, 'laeuft', 0); // läuft noch: zählt nicht

  // Abfragen zählen, die während eines Aufrufs von leiste() laufen
  const abfragenWaehrend = (fn) => {
    let n = 0;
    const prepare = db.prepare.bind(db);
    db.prepare = (...a) => { n += 1; return prepare(...a); };
    try { return { erg: fn(), n }; } finally { delete db.prepare; }
  };
  // ohne Dienste (eine Seite allein, z. B. im Test): keine eigenen Abfragen, nur Mitgegebenes
  const liste = manager.liste(); // der Manager fragt selbst (Platte leer?) – das zählt hier nicht
  const allein = abfragenWaehrend(() => abzeichen.leiste({ db, manager }, { liste }));
  assert.strictEqual(allein.n, 0, 'keine Abfragen ohne laufendes HEX-FARM');
  assert.deepStrictEqual(allein.erg.abzeichen, { drucker: 1, filament: 0, protokoll: 0, druckplan: 0, wartung: 1 });
  assert.deepStrictEqual(abzeichen.leiste({ db }, { filament: 2, protokoll: 3, druckplan: 4 }).abzeichen,
    { drucker: 0, filament: 2, protokoll: 3, druckplan: 4, wartung: 0 }, 'Mitgegebenes gilt immer');
  assert.deepStrictEqual(abzeichen.leiste({ db }, {}).gesamt, { ampel: 'grau', text: 'Noch keine Drucker' });

  // im laufenden HEX-FARM (ctx.dienste): gezählt wird im Hintergrund, nach der Seite – der Plan kommt vom Dienst
  const plan = { aufrufe: 0, berechnen() { this.aufrufe += 1; return { freieDrucker: [{ vorschlag: {} }, { vorschlag: null }, { vorschlag: {} }] }; } };
  const ctx = { db, manager, dienste: { plan } };
  const erst = abfragenWaehrend(() => abzeichen.leiste(ctx, { liste }));
  assert.strictEqual(erst.n, 0, 'die Seite selbst fragt nichts ab');
  assert.strictEqual(plan.aufrufe, 0, 'und rechnet keinen Plan');
  assert.deepStrictEqual(erst.erg.abzeichen, { drucker: 1, filament: 0, protokoll: 0, druckplan: 0, wartung: 1 }, 'noch kein Stand: aus');
  assert.strictEqual(erst.erg.gesamt.text, '1 abnehmen · 1 drucken');
  await naechsterTakt();
  const warnungen = spulen.warnungen(db).length; // wie die Filament-Seite (hier: Mindestmenge PETG ohne Rolle)
  assert.ok(warnungen > 0);
  assert.deepStrictEqual(abzeichen.leiste(ctx).abzeichen, { drucker: 1, filament: warnungen, protokoll: 1, druckplan: 2, wartung: 1 });
  assert.strictEqual(plan.aufrufe, 1, 'Plan einmal gerechnet – im Hintergrund');
  // gepuffert: neue Daten zählen erst nach einem POST (auffrischen) oder nach 60 s
  einf.run('d', JETZT - 7200000, JETZT - 3600000, 'abgebrochen', 0);
  assert.strictEqual(abzeichen.leiste(ctx).abzeichen.protokoll, 1);
  await naechsterTakt();
  assert.strictEqual(abzeichen.leiste(ctx).abzeichen.protokoll, 1, 'innerhalb von 60 s wird nicht neu gezählt');
  assert.strictEqual(plan.aufrufe, 1);
  // nach 60 s: die Seite zeigt noch den alten Wert, gezählt wird danach im Hintergrund
  const spaeter = Date.now() + abzeichen.PUFFER_MS + 1000;
  const abgelaufen = abfragenWaehrend(() => abzeichen.leiste(ctx, { liste }, { jetzt: spaeter }));
  assert.deepStrictEqual([abgelaufen.erg.abzeichen.protokoll, abgelaufen.n], [1, 0], 'alter Wert, ohne Abfrage');
  await naechsterTakt();
  assert.strictEqual(abzeichen.leiste(ctx).abzeichen.protokoll, 2);
  assert.strictEqual(plan.aufrufe, 2, 'alle abgelaufenen neu gezählt');
  // nach einem POST: nur die betroffenen Abzeichen (Bestätigen → protokoll), bis dahin der alte Wert
  einf.run('e', JETZT - 7200000, JETZT - 3600000, 'unbekannt', 0);
  abzeichen.auffrischen(ctx, ['protokoll']);
  assert.strictEqual(abfragenWaehrend(() => abzeichen.leiste(ctx, { liste })).n, 0, 'auch jetzt rechnet die Seite nichts');
  assert.strictEqual(abzeichen.leiste(ctx).abzeichen.protokoll, 2, 'alter Wert, bis der Hintergrund gezählt hat');
  await naechsterTakt();
  assert.strictEqual(abzeichen.leiste(ctx).abzeichen.protokoll, 3);
  assert.strictEqual(plan.aufrufe, 2, 'den Plan ändert „Bestätigen" nicht – nicht neu gerechnet');
  // eine Seite, die die Zahl selbst rechnet, frischt den Puffer auf
  assert.strictEqual(abzeichen.leiste(ctx, { protokoll: 5 }).abzeichen.protokoll, 5);
  assert.strictEqual(abzeichen.leiste(ctx).abzeichen.protokoll, 5);
  // Fehler beim Zählen: 0 statt einer kaputten Seite
  const kaputt = { db, manager, dienste: { plan: { berechnen() { throw new Error('kaputt'); } } } };
  abzeichen.auffrischen(kaputt, ['druckplan']);
  await naechsterTakt();
  assert.strictEqual(abzeichen.leiste(kaputt).abzeichen.druckplan, 0);
  // Filament: wie die Warnungen der Filament-Seite (Rolle fast leer im Drucker)
  db.prepare("INSERT INTO spule (material, netto_g, status, drucker_id, slot, eingang) VALUES ('PETG', 5000, 'aktiv', 'p2s-1', 'ext', ?)").run(JETZT);
  db.prepare("INSERT INTO spulenbuchung (spule_id, zeit, gramm, grund) VALUES (1, ?, -4900, 'korrektur')").run(JETZT);
  abzeichen.auffrischen(ctx, ['filament']);
  await naechsterTakt();
  assert.strictEqual(abzeichen.leiste(ctx).abzeichen.filament, spulen.warnungen(db).length);
  assert.strictEqual(abzeichen.leiste(ctx).abzeichen.filament, warnungen + 1, 'dazu die fast leere Rolle');
});

test('Abzeichen nach einem POST: nur, was die Route ändern kann', () => {
  const b = abzeichen.betroffen;
  assert.deepStrictEqual(b('/protokoll/12/bestaetigen'), ['protokoll']);
  for (const p of ['/protokoll/12/korrigieren', '/protokoll/12/zuordnen', '/protokoll/nachtragen']) {
    assert.deepStrictEqual(b(p), ['protokoll', 'filament', 'druckplan'], `${p}: Lager und Filament werden neu gebucht`);
  }
  for (const p of ['/filament/spule', '/filament/drucker/p2s-1/wechseln', '/filament/tara']) assert.deepStrictEqual(b(p), ['filament', 'druckplan'], p);
  for (const p of ['/katalog/teil/1', '/katalog/druckdatei/2/teil', '/katalog/import']) assert.deepStrictEqual(b(p), ['druckplan', 'filament'], p);
  for (const p of ['/druckplan/bedarf', '/druckplan/auftrag/3/verwerfen', '/drucker/p2s-1/platte-leer']) assert.deepStrictEqual(b(p), ['druckplan'], p);
  for (const p of ['/einstellungen/drucker', '/einstellungen/betrieb']) assert.deepStrictEqual(b(p), ['filament', 'protokoll', 'druckplan'], p);
  for (const p of ['/einstellungen/push', '/einstellungen/push/abo/1/entfernen', '/api/push/abo', '/geraete/1/entfernen',
    '/api/passkey/anmelden/start', '/kamera/p2s-1/freigeben', '/login', '/logout']) assert.deepStrictEqual(b(p), [], p);
});

test('Abzeichen im Betrieb: nach einem POST im Hintergrund neu gezählt – die Seite danach rechnet weder Plan noch Filament-Warnungen', async () => {
  await mitApp(async ({ app, basis }) => {
    const zahl = async (pfad, art) => {
      const html = await (await fetch(`${basis}${pfad}`)).text();
      const m = new RegExp(`data-abzeichen="${art}"[^>]*><span class="vh">[^<]*</span><b>(\\d+)</b>`).exec(html);
      return m ? Number(m[1]) : null;
    };
    const post = (pfad, felder) => fetch(`${basis}${pfad}`, {
      method: 'POST', redirect: 'manual', headers: { 'sec-fetch-site': 'same-origin' }, body: new URLSearchParams(felder),
    });
    // jeder Aufruf von Plan und Filament-Warnungen: kam er während einer Anfrage (Express-Router im Stapel)
    // oder im Hintergrund (setImmediate)?
    const aufrufe = [];
    const woher = (was) => {
      const grenze = Error.stackTraceLimit;
      Error.stackTraceLimit = 200;
      const stapel = new Error().stack;
      Error.stackTraceLimit = grenze;
      aufrufe.push(`${was}:${/[\\/]express[\\/]lib[\\/]router[\\/]/.test(stapel) ? 'anfrage' : 'hintergrund'}`);
    };
    const { plan } = app.ctx.dienste;
    const berechnen = plan.berechnen;
    const [warnungen, warnungenAnzahl] = [spulen.warnungen, spulen.warnungenAnzahl];
    plan.berechnen = (...a) => { woher('plan'); return berechnen.apply(plan, a); };
    spulen.warnungen = (...a) => { woher('warnungen'); return warnungen(...a); };
    spulen.warnungenAnzahl = (...a) => { woher('warnungen'); return warnungenAnzahl(...a); };
    try {
      assert.strictEqual(await zahl('/wartung', 'protokoll'), 0, 'erste Seite: noch kein Stand');
      await naechsterTakt();
      const jetzt = Date.now();
      const neuerDruck = (fp) => Number(app.ctx.db.prepare(`INSERT INTO job (drucker_id, fingerabdruck, datei, start, ende, ergebnis, geprueft)
        VALUES ('e5m-1', ?, 'Teil.gcode', ?, ?, 'unbekannt', 0)`).run(fp, jetzt - 7200000, jetzt - 3600000).lastInsertRowid);
      neuerDruck('abz-test');
      assert.strictEqual(await zahl('/wartung', 'protokoll'), 0, 'gepuffert');
      assert.strictEqual(await zahl('/statistik', 'protokoll'), 1, 'die Statistik zählt selbst und gibt die Zahl weiter');
      const zweiter = neuerDruck('abz-test-2');
      assert.strictEqual(await zahl('/mehr', 'protokoll'), 1, 'noch gepuffert');

      // Einstellungen › Betrieb ändert alles: im Hintergrund neu gezählt, die Seite danach rechnet nichts davon
      aufrufe.length = 0;
      let r = await post('/einstellungen/betrieb', { betriebsstunden: '20', lieferzeit_tage: '98', puffer_tage: '14' });
      assert.strictEqual(r.status, 302);
      assert.strictEqual(await zahl(r.headers.get('location'), 'protokoll'), 2, 'die Weiterleitung zeigt schon den neuen Stand');
      assert.deepStrictEqual([...new Set(aufrufe)].sort(), ['plan:hintergrund', 'warnungen:hintergrund'], aufrufe.join());
      assert.strictEqual(await zahl('/mehr', 'protokoll'), 2);

      // „Bestätigen" ändert nur „bitte prüfen": Plan und Filament-Warnungen werden gar nicht gerechnet
      aufrufe.length = 0;
      r = await post(`/protokoll/${zweiter}/bestaetigen`, { zurueck: '/protokoll' });
      assert.strictEqual(r.status, 302);
      assert.match(r.headers.get('location'), /^\/protokoll\?m=Best/);
      assert.strictEqual(await zahl(r.headers.get('location'), 'protokoll'), 1, 'gleich nach dem Bestätigen eins weniger');
      assert.deepStrictEqual(aufrufe, [], 'weder Plan noch Filament-Warnungen');

      // Gegenprobe: die Druckplan-Seite rechnet ihren Plan selbst, während der Anfrage – das erkennt die Prüfung oben
      aufrufe.length = 0;
      await zahl('/druckplan', 'druckplan');
      assert.ok(aufrufe.includes('plan:anfrage'), aufrufe.join());
    } finally {
      plan.berechnen = berechnen;
      Object.assign(spulen, { warnungen, warnungenAnzahl });
    }
  });
});

test('Abzeichen: ein POST ohne Anmeldung (→ /login) zählt nichts neu – weder Plan noch Filament-Warnungen', async () => {
  await mitApp(async ({ app, basis }) => {
    const { plan } = app.ctx.dienste;
    const berechnen = plan.berechnen;
    const warnungenAnzahl = spulen.warnungenAnzahl;
    const aufrufe = [];
    plan.berechnen = (...a) => { aufrufe.push('plan'); return berechnen.apply(plan, a); };
    spulen.warnungenAnzahl = (...a) => { aufrufe.push('warnungen'); return warnungenAnzahl(...a); };
    try {
      for (const pfad of ['/einstellungen/betrieb', '/einstellungen/drucker', '/filament/1/leer', '/katalog/teil', '/protokoll/1/bestaetigen']) {
        const r = await fetch(`${basis}${pfad}`, {
          method: 'POST', redirect: 'manual', headers: { 'sec-fetch-site': 'same-origin' }, body: new URLSearchParams({ betriebsstunden: '20' }),
        });
        assert.strictEqual(r.status, 302, pfad);
        assert.match(r.headers.get('location'), /^\/login/, pfad);
      }
      await naechsterTakt();
      await naechsterTakt();
      assert.deepStrictEqual(aufrufe, []);
      // Gegenprobe: dieselbe Messung sieht ein Zählen im Hintergrund
      abzeichen.auffrischen(app.ctx, ['druckplan', 'filament']);
      await naechsterTakt();
      assert.deepStrictEqual(aufrufe.sort(), ['plan', 'warnungen']);
    } finally {
      plan.berechnen = berechnen;
      spulen.warnungenAnzahl = warnungenAnzahl;
    }
  }, { LOGIN_AUS: false, LOGIN_HASH: auth.hashErzeugen('ein-langes-test-passwort', 1024), SESSION_SECRET: 'test-geheimnis-1234567890', PUBLIC_URL: 'http://localhost:3000' });
});

test('Neue Seiten /wartung und /mehr: mit Login gesperrt wie alle anderen, ohne Login sichtbar', async () => {
  const PASSWORT = 'ein-langes-test-passwort';
  await mitApp(async ({ basis }) => {
    for (const pfad of ['/wartung', '/mehr', '/']) {
      const r = await fetch(`${basis}${pfad}`, { redirect: 'manual' });
      assert.strictEqual(r.status, 302, pfad);
      assert.match(r.headers.get('location'), /^\/login/, pfad);
    }
  }, { LOGIN_AUS: false, LOGIN_HASH: auth.hashErzeugen(PASSWORT, 1024), SESSION_SECRET: 'test-geheimnis-1234567890', PUBLIC_URL: 'http://localhost:3000' });

  await mitApp(async ({ basis }) => {
    const mehr = await (await fetch(`${basis}/mehr`)).text();
    const links = [...mehr.matchAll(/<a class="mehr-zeile" href="([^"]+)">/g)].map((m) => m[1]);
    assert.deepStrictEqual(links, ['/katalog', '/wartung', '/statistik', '/einstellungen', '/geraete']);
    assert.ok(mehr.includes('<title>HEX-FARM · Mehr</title>'));
    assert.ok(mehr.includes('<section id="darstellung">'));
    // die Wahl ist sichtbar (CSS zeigt den Stand aus data-thema); ohne JavaScript gilt „System"
    assert.match(mehr, /<div class="segment thema-wahl" role="group" aria-label="Darstellung"><button /);
    assert.deepStrictEqual([...mehr.matchAll(/data-thema-wert="(\w+)" aria-pressed="(\w+)"/g)].map((m) => `${m[1]}:${m[2]}`),
      ['system:true', 'hell:false', 'dunkel:false']);
    const wartung = await (await fetch(`${basis}/wartung`)).text();
    assert.ok(wartung.includes('<title>HEX-FARM · Wartung</title>'));
    assert.ok(wartung.includes('<div class="sk-unter">Wartungsprogramm nach Druckstunden – was fällig ist und was bald kommt</div>'));
    // Wartungsprogramm: fällig (und bald, wenn es etwas gibt), je Drucker eine Karte, das Programm selbst
    assert.match(wartung, /<section class="abschnitt" id="faellig"><div class="ab-kopf"><h2>Jetzt fällig( <span class="anzahl ton-warn">\d+<\/span>)?<\/h2>/);
    assert.match(wartung, /<section class="abschnitt" id="stand"><div class="ab-kopf"><h2>Drucker<\/h2>/);
    assert.match(wartung, /<section class="abschnitt" id="programm"><div class="ab-kopf"><h2>Wartungsprogramm <span class="anzahl">9<\/span><\/h2>/);
    assert.ok(!wartung.includes('Das Wartungsprogramm ist nicht aktiv'));
    // Einstellungen › Darstellung mit derselben Wahl
    const einst = await (await fetch(`${basis}/einstellungen`)).text();
    assert.match(einst, /<section class="abschnitt" id="darstellung"><div class="ab-kopf"><h2>Darstellung<\/h2><\/div>[\s\S]*?data-thema-wert="dunkel"/);
    assert.ok(einst.indexOf('id="darstellung"') > einst.indexOf('<h2>Betrieb</h2>') && einst.indexOf('id="darstellung"') < einst.indexOf('id="zugang"'));
  });
});

class FakeManager extends EventEmitter {
  constructor(liste) { super(); this.l = liste; }
  liste() { return this.l; }
  eintrag(id) { return this.l.find((e) => e.drucker.id === id) || null; }
  statusSeit() { return null; }
}

const meldung = (code, art, text = 'Text') => ({ code, art, text, stufe: 'info' });
const lager = () => [
  { drucker: { id: 'p2s-1', name: 'P2S-1' }, zustand: { online: true, status: 'druckt', fehler: [meldung('0501_0400_0003_0002', 'wartung', 'Führungsstangen schmieren')] } },
  { drucker: { id: 'p2s-2', name: 'P2S-2' }, zustand: { online: true, status: 'druckt', fehler: [meldung('0501_0400_0003_0002', 'wartung', 'Führungsstangen schmieren'), meldung('0500_0200_0002_0001', 'hinweis', 'WLAN schwach')] } },
  { drucker: { id: 'p2s-3', name: 'P2S-<3>' }, zustand: { online: true, status: 'bereit', fehler: [meldung('0500_0600_0002_0070', 'intern', '')] } },
];

test('Wartungsseite ohne Programm: Erinnerungen der Drucker je Drucker, nur Text – keine Codes, keine Systemhinweise; Live-Zahl für WARTUNG', () => {
  const html = seiteWartung({ manager: new FakeManager(lager()) });
  const f = html.slice(html.indexOf('<section class="abschnitt" id="faellig">'), html.indexOf('</section>', html.indexOf('id="faellig"')));
  // die Erinnerung einmal, beide Drucker darunter (je Drucker zu erledigen); Systemhinweise und Codes gar nicht
  assert.match(f, /<h2>Jetzt fällig <span class="anzahl ton-warn">2<\/span><\/h2>/);
  assert.strictEqual((f.match(/<b class="w-gruppe-name">Führungsstangen schmieren<\/b>/g) || []).length, 1);
  assert.ok(f.includes('<div class="w-chips"><a class="w-chip" href="#w-p2s-1">P2S-1</a><a class="w-chip" href="#w-p2s-2">P2S-2</a></div>'));
  for (const weg of ['WLAN schwach', '0501_0400_0003_0002', '0500_0200_0002_0001', '0500_0600_0002_0070', 'P2S-&lt;3&gt;']) {
    assert.ok(!html.includes(weg), weg);
  }
  assert.ok(!html.includes('P2S-<3>'));
  assert.match(html, /data-abzeichen="wartung"[^>]*><span class="vh">Wartung fällig: <\/span><b>2<\/b>/, 'je Drucker eine');
  assert.ok(!html.includes('id="hinweise"'), 'kein zweiter Live-Kasten');
  assert.ok(!html.includes('id="stand"') && !html.includes('id="programm"'), 'ohne Dienst keine Karten und kein Programm');
  const leer = seiteWartung({ manager: new FakeManager([]) });
  assert.match(leer, /<div class="leerstand"><svg class="sym"[^>]*>[\s\S]*?<\/svg><p>Nichts fällig – alle Drucker sind gewartet\.<\/p><\/div>/);
  assert.ok(seiteWartung({}).includes('Nichts fällig'), 'ohne Manager');
  // SSE „gesamt" bringt die Zahl für das Abzeichen mit
  const hub = new SseHub(new FakeManager(lager()), { taktMs: 0, herzMs: 0 });
  const g = hub.gesamtDaten(hub.liste(), Date.now());
  assert.deepStrictEqual([g.hinweise.anzahl, g.hinweise.wartung], [3, 2]);
  assert.strictEqual(g.zaehler.dich, 1, 'nur P2S-3 – frei, braucht den nächsten Auftrag; Wartung zählt nicht');
  hub.stop();
});
