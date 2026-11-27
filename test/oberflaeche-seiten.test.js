// Oberfläche 0.6, Schritt 4: Katalog (Reiter als Sprungmarken, Karten, Druckdateien passend gestapelt),
// Einstellungen (Unternavigation, Karten), Geräte & Passkeys (Karten), Anmelden (Karte mit Marke) – alles escapt,
// Routen und Feldnamen unverändert. Die Wartung (Wartungsprogramm, 0.8.0) prüft test/wartung.test.js.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { testDb } = require('./helfer/testDb');
const { seiteKatalog } = require('../src/web/seiten/katalog');
const { seiteEinstellungen } = require('../src/web/seiten/einstellungen');
const { seiteGeraete } = require('../src/web/seiten/geraete');
const { seiteLogin } = require('../src/web/seiten/login');
const passkey = require('../src/web/passkey');
const config = require('../src/config');
const geheim = require('../src/geheim');

const BOESE = '"><img src=x onerror=alert(1)>';
// Reihenfolge der Abschnitte (section-ids) im HTML
const abschnitte = (html) => [...html.matchAll(/<section class="abschnitt(?: [^"]*)?" id="([^"]+)"/g)].map((m) => m[1]);

// ---- Katalog ----

function katalogDb() {
  const db = testDb();
  db.prepare("INSERT INTO teil (id, name, material) VALUES (1, 'Gehäuse', 'PETG'), (2, ?, 'PETG')").run(BOESE);
  db.prepare("INSERT INTO druckdatei (id, name, muster, platten, minuten_platte, gramm_platte, material, werte_quelle) VALUES (1, 'Gehäuse', 'gehaeuse', 1, 300, 120, 'PETG', 'manuell')").run();
  db.prepare("INSERT INTO druckdatei (id, name, muster, platten, werte_quelle) VALUES (2, ?, '', 1, 'produktmix')").run(BOESE);
  db.prepare('INSERT INTO druckdatei_teil (druckdatei_id, teil_id, stueck_platte) VALUES (1, 1, 2)').run();
  db.prepare("INSERT INTO artikel (sku, titel) VALUES ('SET-1', 'Satz')").run();
  db.prepare("INSERT INTO artikel_teil (sku, teil_id, menge) VALUES ('SET-1', 1, 3)").run();
  return db;
}

test('Katalog: Reiter TEILE & BESTAND · ARTIKEL & SÄTZE · DRUCKDATEIEN · IMPORT als Sprungmarken im Kopf, Abschnitte in dieser Reihenfolge, alte Anker bleiben', () => {
  const fs = require('fs');
  const datenDir = fs.mkdtempSync(require('path').join(require('os').tmpdir(), 'hexfarm-reiter-'));
  fs.copyFileSync(require('../seed/import').BEISPIEL_DATEI, require('path').join(datenDir, 'produktmix.csv'));
  const html = seiteKatalog({ db: katalogDb(), config: { DATEN_DIR: datenDir } }, { meldung: 'Teil gespeichert.' });
  const nav = html.slice(html.indexOf('<nav class="reiter katalog-reiter"'), html.indexOf('</nav>', html.indexOf('katalog-reiter')));
  assert.ok(nav.startsWith('<nav class="reiter katalog-reiter" aria-label="Katalog" data-sprungmarken>'));
  assert.deepStrictEqual([...nav.matchAll(/<a href="(#\w+)"( aria-current="location")?>([^<]+?)(?: <span class="anzahl">(\d+)<\/span>)?<\/a>/g)]
    .map((m) => [m[1], Boolean(m[2]), m[3], m[4] || '']), [
    ['#teile', true, 'Teile &amp; Bestand', '2'], ['#artikel', false, 'Artikel &amp; Sätze', '1'],
    ['#druckdateien', false, 'Druckdateien', '2'], ['#import', false, 'Import', ''],
  ]);
  // im Seitenkopf: vor der Meldung ?m= und vor dem Inhalt
  assert.ok(html.indexOf('katalog-reiter') < html.indexOf('<div class="meldung">Teil gespeichert.</div>'));
  assert.ok(html.indexOf('<div class="meldung">') < html.indexOf('<div class="katalog">'));
  // alle Karten in der Reihenfolge der Reiter; #bestand (aus Weiterleitungen) bleibt gültig
  assert.deepStrictEqual(abschnitte(html), ['teile', 'bestand', 'artikel', 'druckdateien', 'import']);
  assert.match(html, /<section class="abschnitt" id="teile"><div class="ab-kopf"><h2>Teile <span class="anzahl">2<\/span><\/h2><\/div>/);
  assert.match(html, /<section class="abschnitt" id="import"><div class="ab-kopf"><h2>Produktmix importieren<\/h2><\/div>[\s\S]*?<form method="post" action="\/katalog\/import" data-bestaetigen="Produktmix jetzt importieren\?">/);
  // Reiter bleiben ab Tablet oben stehen, Sprünge landen darunter
  assert.match(html, /@media \(min-width:761px\) \{\s*\.katalog-reiter \{ position:sticky; top:0;/);
  assert.match(html, /\.katalog section\[id\] \{ scroll-margin-top:68px; \}/);
});

test('Katalog › Druckdateien: gestapelte Zellen (passt am Desktop in die Karte), jedes Feld am Zeilen-Formular, gelb + Zahl ohne Muster', () => {
  const html = seiteKatalog({ db: katalogDb(), config: {} });
  const karte = html.slice(html.indexOf('<section class="abschnitt" id="druckdateien">'), html.indexOf('<section class="abschnitt" id="import">'));
  assert.deepStrictEqual([...karte.matchAll(/<th[^>]*>([^<]+)<\/th>/g)].map((m) => m[1]),
    ['Bild', 'Name · Muster', 'Platten', 'min/Platte', 'g/Platte', 'Material · Modelle', 'Teile je Platte', 'aktiv · Quelle']);
  assert.match(karte, /<table class="tabelle dd-tabelle">/);
  // eine Zeile je Druckdatei: alle Felder hängen am Formular d-<id>, das in derselben Zeile steht
  // (nach Name sortiert: die Datei mit dem bösen Namen steht vorn)
  const zeilen = new Map(karte.split(/<tr(?: class="pruefen")?>/).slice(2).map((z) => [Number(/<form id="d-(\d+)"/.exec(z)[1]), z]));
  assert.deepStrictEqual([...zeilen.keys()], [2, 1]);
  for (const [id, zeile] of zeilen) {
    for (const feld of ['name', 'muster', 'platten', 'minuten_platte', 'gramm_platte', 'material', 'modelle', 'aktiv']) {
      assert.match(zeile, new RegExp(`name="${feld}"[^>]*form="d-${id}"|form="d-${id}"[^>]*name="${feld}"`), `${feld} an d-${id}`);
    }
    assert.ok(zeile.includes(`<form id="d-${id}" method="post" action="/katalog/druckdatei/${id}"><button class="klein haupt" type="submit">speichern</button></form>`));
  }
  assert.ok(zeilen.get(1).includes('Quelle: manuell') && zeilen.get(2).includes('Quelle: produktmix'));
  // Teile je Platte: gleich aufgebaute Zeilen, „×" bleibt beim Namen
  assert.match(zeilen.get(1), /<form method="post" action="\/katalog\/druckdatei\/1\/teil" class="teil-zeile"><input type="hidden" name="teil_id" value="1">\s*<input class="n" type="number" name="stueck_platte" min="0" step="1" value="2" required aria-label="Stück je Platte">×&nbsp;Gehäuse/);
  assert.strictEqual((karte.match(/class="teil-neu"/g) || []).length, 2, 'je Druckdatei ein Formular „+ Teil"');
  // ohne Muster: Zeile gelb, im Kopf der Karte die Zahl
  assert.strictEqual((karte.match(/<tr class="pruefen">/g) || []).length, 1);
  assert.match(karte, /<div class="ab-aktionen"><span class="pill ton-warn" title="Drucke dieser Dateien werden nicht erkannt"><svg[^>]*>[\s\S]*?<\/svg><span>1 ohne Muster<\/span><\/span><\/div>/);
  // Felder ohne sichtbare Beschriftung haben einen Namen für Screenreader (Tabellen und „Neu"-Formulare)
  const ohneName = [...html.matchAll(/<input class="[bmn]"[^>]*>/g)].map((m) => m[0]).filter((t) => !t.includes('aria-label='));
  assert.deepStrictEqual(ohneName, []);
  // escapt
  assert.ok(!html.includes('<img src=x') && html.includes('&quot;&gt;&lt;img src=x onerror=alert(1)&gt;'));
  // Stückliste der Artikel im selben Aufbau
  assert.match(html, /<form method="post" action="\/katalog\/artikel\/SET-1\/teil" class="teil-zeile">[\s\S]*?×&nbsp;Gehäuse/);
  // alle Druckdateien mit Muster → kein Hinweis
  const db = katalogDb();
  db.prepare("UPDATE druckdatei SET muster = 'x' WHERE id = 2").run();
  assert.ok(!seiteKatalog({ db, config: {} }).includes('ohne Muster</span>'));
});

// ---- Einstellungen ----

function einstellungenCtx(extra = {}) {
  const db = testDb();
  db.prepare("UPDATE drucker SET name = ? WHERE id = 'e5m-1'").run(`Ender ${BOESE}`);
  return {
    db, config: { ...config, DATEN_DIR: '/gibts/nicht', SIM_ALLE: false, LOGIN_AUS: false, PACKSTATION_URL: '' },
    manager: { ausgehend: [], liste: () => [] }, dienste: {}, ...extra,
  };
}

test('Einstellungen: Unternavigation (9 Sprungmarken mit Symbol) in der Reihenfolge der Karten; jede Karte mit Anker', () => {
  const html = seiteEinstellungen(einstellungenCtx());
  const nav = html.slice(html.indexOf('<nav class="einst-nav"'), html.indexOf('</nav>', html.indexOf('einst-nav')));
  assert.ok(nav.startsWith('<nav class="einst-nav" aria-label="Einstellungen" data-sprungmarken>'));
  const eintraege = [...nav.matchAll(/<a href="#(\w+)"( aria-current="location")?><svg class="sym"[^>]*aria-hidden="true"[^>]*>[\s\S]*?<\/svg><span>([^<]+)<\/span><\/a>/g)]
    .map((m) => [m[1], m[3], Boolean(m[2])]);
  assert.deepStrictEqual(eintraege, [
    ['drucker', 'Drucker', true], ['betrieb', 'Betrieb', false], ['abnehmen', 'Platte abnehmen', false], ['darstellung', 'Darstellung', false],
    ['zugang', 'Zugang &amp; Geräte', false], ['push', 'Push-Meldungen', false], ['kameras', 'Kameras', false],
    ['nurlesen', 'Nur-Lese-Nachweis', false], ['system', 'System', false],
  ]);
  assert.deepStrictEqual(abschnitte(html), eintraege.map(([id]) => id), 'Karten in derselben Reihenfolge');
  for (const titel of ['Betrieb', 'Platte abnehmen', 'Darstellung', 'Zugang &amp; Geräte', 'Kameras', 'Nur-Lese-Nachweis', 'System']) {
    assert.ok(html.includes(`<h2>${titel}</h2>`), titel);
  }
  assert.ok(html.includes('<h2>Drucker <span class="anzahl">3</span></h2>'));
  // Navigation und Inhalt nebeneinander (ab 1100 px stehend), schmal eine Leiste oben
  assert.match(html, /<div class="einst">\s*<nav class="einst-nav"[\s\S]*?<\/nav>\s*<div class="einst-inhalt">/);
  assert.match(html, /@media \(min-width:1100px\) \{\s*\.einst \{ grid-template-columns:220px minmax\(0, 1fr\); align-items:start; \}\s*\.einst-nav \{ position:sticky; top:16px;/);
  // Darstellung: dieselbe Wahl wie in der Seitenleiste, sichtbar
  assert.match(html, /<section class="abschnitt" id="darstellung">[\s\S]*?<div class="segment thema-wahl" role="group" aria-label="Darstellung"><button /);
  // ohne Push-Dienst: Karte mit Satz statt Absturz
  assert.ok(html.includes('<section class="abschnitt" id="push"><div class="ab-kopf"><h2>Push-Meldungen</h2></div><p class="leer">Push-Dienst nicht geladen.</p></section>'));
});

test('Einstellungen: Drucker-Tabelle (am Handy kurze Zeilen), Code als Kapsel mit Wort, Formulare und Links unverändert, escapt', () => {
  const html = seiteEinstellungen(einstellungenCtx());
  const tabelle = html.slice(html.indexOf('<table class="tabelle zeilen-handy einst-drucker">'), html.indexOf('</table>', html.indexOf('einst-drucker')));
  assert.ok(tabelle.length > 0);
  const zeile = (name) => tabelle.split('<tr').find((z) => z.includes(name)) || '';
  assert.match(zeile('P2S-1'), /<td><b>P2S-1<\/b><\/td>\s*<td class="l" data-label="Modell">P2S<\/td><td class="l" data-label="Anbindung">bambu<\/td>/);
  // Bambu ohne Code: Kapsel „fehlt" mit Hinweis aufs Formular; Ender (manuell): –
  assert.match(zeile('P2S-1'), /<td class="l" data-label="Code"><span class="pill ton-fehler" title="Im Formular „bearbeiten“ eintragen"><svg[^>]*>[\s\S]*?<\/svg><span>fehlt<\/span><\/span><\/td>/);
  assert.match(zeile('Ender'), /data-label="Code"><span class="klein">–<\/span><\/td>/);
  assert.ok(zeile('Ender').includes('Ender &quot;&gt;&lt;img src=x onerror=alert(1)&gt;') && !html.includes('<img src=x'));
  // Formulare: gleiche Ziele und Feldnamen; Drucker ändern braucht die Bestätigung (data-stufe)
  assert.strictEqual((html.match(/<form method="post" action="\/einstellungen\/drucker" class="formular" data-stufe="1">/g) || []).length, 4, '3 bearbeiten + 1 neu');
  for (const feld of ['betriebsstunden', 'lieferzeit_tage', 'puffer_tage', 'bedarfsquelle']) {
    assert.match(html, new RegExp(`<form method="post" action="/einstellungen/betrieb" class="formular">[\\s\\S]*?name="${feld}"`), feld);
  }
  assert.ok(html.includes('<a class="knopf klein zweit" href="/katalog"><svg'), 'Katalog öffnen');
  assert.ok(html.includes('<a class="knopf klein zweit" href="/geraete"><svg'), 'Geräte & Passkeys');
  assert.ok(html.includes('<form method="post" action="/logout" style="margin-top:12px;"><button class="aus" type="submit">Abmelden</button></form>'));
  // am Handy: Zeilen „Beschriftung – Wert" untereinander
  assert.match(html, /@media \(max-width:760px\) \{[\s\S]*?\.einst \.zeile \{ flex-direction:column; align-items:flex-start; gap:4px; \}/);
  // ohne Ablage für Codes (nur ohne starten()): kein Feld, Hinweis auf die .env
  assert.ok(!html.includes('name="zugangscode"') && html.includes('speichern geht gerade nicht'));
});

test('Einstellungen: Zugangscode im Drucker-Formular – Feld nur für Bambu, gespeicherter Code nie in der Seite, .env hat Vorrang', () => {
  const codes = geheim.druckerCodes(null);
  codes.setzen('p2s-1', 'ab12CD34');
  const ctx = einstellungenCtx();
  ctx.config = { ...ctx.config, druckerCodes: codes, envCodeFuer: (id) => (id === 'a1-1' ? 'ausEnv99' : '') };
  const html = seiteEinstellungen(ctx);
  assert.ok(!html.includes('ab12CD34') && !html.includes('ausEnv99'), 'Codes nie in der Seite');
  const tabelle = html.slice(html.indexOf('<table class="tabelle zeilen-handy einst-drucker">'), html.indexOf('</table>', html.indexOf('einst-drucker')));
  const zeile = (name) => tabelle.split('<tr').find((z) => z.includes(name)) || '';
  assert.match(zeile('P2S-1'), /data-label="Code"><span class="pill ton-ok"[^>]*><svg[^>]*>[\s\S]*?<\/svg><span>gespeichert<\/span>/);
  assert.match(zeile('A1 PrintFlow'), /data-label="Code"><span class="pill ton-ok"[^>]*><svg[^>]*>[\s\S]*?<\/svg><span>in der \.env<\/span>/);
  const formular = (id) => {
    const i = html.indexOf(`<input type="hidden" name="id" value="${id}">`);
    return html.slice(i, html.indexOf('</form>', i));
  };
  // P2S-1: Feld (Passwort, leer), Platzhalter „gespeichert", Haken zum Entfernen
  assert.match(formular('p2s-1'), /<label>Zugangscode \(LAN-Code vom Drucker-Display, nur Bambu\)<input name="zugangscode" type="password" autocomplete="off"\s+spellcheck="false" maxlength="32" class="mono" placeholder="gespeichert – leer lassen = bleibt"><\/label>/);
  assert.ok(formular('p2s-1').includes('name="zugangscode_entfernen" value="1"'));
  // A1 (Code in der .env): kein Feld, nur der Hinweis mit dem Variablennamen
  assert.ok(!formular('a1-1').includes('name="zugangscode"') && formular('a1-1').includes('steht in der .env (<span class="mono">DRUCKER_A1_1_CODE</span>)'));
  // Ender (manuell): kein Feld; neuer Drucker: Feld ohne „entfernen"
  assert.ok(!formular('e5m-1').includes('zugangscode'));
  const neu = html.slice(html.indexOf('<input type="hidden" name="neu" value="1">'));
  assert.ok(neu.slice(0, neu.indexOf('</form>')).includes('placeholder="z. B. 8 Zeichen vom Display"'));
  assert.ok(!neu.slice(0, neu.indexOf('</form>')).includes('zugangscode_entfernen'));
});

// ---- Geräte & Passkeys ----

function geraeteDb(namen) {
  const db = testDb();
  namen.forEach((name, i) => passkey.speichern(db, { credentialId: `c${i}`, jwk: { kty: 'EC' }, transports: ['internal'], name }, Date.UTC(2026, 9, 1 + i)));
  return db;
}
const geraeteConfig = { ...config, LOGIN_AUS: false, PUBLIC_URL: 'https://farm.example' };

test('Geräte & Passkeys: zwei Karten, gleiche IDs und Daten für passkey.js, Tabelle am Handy als Karten, Knöpfe mit Farbe, escapt', () => {
  const db = geraeteDb(['Mac', `iPhone ${BOESE}`]);
  const html = seiteGeraete({ db, config: geraeteConfig }, { sitzung: { art: 'voll', passkey: 1 } });
  assert.match(html, /<section class="abschnitt" id="geraete" data-origin="https:\/\/farm\.example" data-stufe="1" data-einrichtung="0"><div class="ab-kopf"><h2>Passkeys <span class="anzahl">2<\/span><\/h2><\/div>/);
  assert.deepStrictEqual(abschnitte(html), ['geraete', 'notfall']);
  assert.match(html, /<table class="tabelle karten-handy geraete-tabelle">/);
  assert.match(html, /<button class="klein zweit" type="submit">Umbenennen<\/button><\/form>\s*<span class="klein">· diese Sitzung<\/span><\/td>\s*<td class="l" data-label="angelegt">/);
  assert.match(html, /<td class="l aktionen-zelle"><form method="post" action="\/geraete\/2\/entfernen" data-stufe="1"/);
  for (const id of ['passkey-unsicher', 'passkey-neu', 'passkey-meldung']) assert.ok(html.includes(`id="${id}"`), id);
  assert.match(html, /<form id="passkey-neu">\s*<label>Name des Geräts<input name="name" value="Mac · Chrome" maxlength="40" required><\/label>\s*<button class="gold" type="submit">Passkey hinzufügen \(Touch ID\)<\/button>/);
  assert.match(html, /<h3 class="mikro">Neuer Passkey<\/h3>/);
  assert.match(html, /<a class="knopf klein zweit" href="\/einstellungen"><svg[^>]*>[\s\S]*?<\/svg>Einstellungen<\/a>/);
  assert.ok(!html.includes('<img src=x') && html.includes('value="iPhone &quot;&gt;&lt;img src=x onerror=alert(1)&gt;"'));
  // Einrichtungs-Sitzung: nur die Liste (ohne Umbenennen/Entfernen), keine Notfall-Karte
  const einrichten = seiteGeraete({ db, config: geraeteConfig }, { sitzung: { art: 'einrichtung' } });
  assert.deepStrictEqual(abschnitte(einrichten), ['geraete']);
  assert.match(einrichten, /data-stufe="0" data-einrichtung="1"/);
  assert.match(einrichten, /<tr><td>Mac<\/td><td class="l" data-label="angelegt">[^<]+<\/td>[\s\S]*?<td class="leer-zelle"><\/td><\/tr>/);
  assert.ok(!einrichten.includes('/umbenennen') && !einrichten.includes('/entfernen'));
});

// ---- Anmelden ----

test('Anmelden: Karte in der Mitte mit Sechseck und Wortmarke, „Anmelden" als Überschrift, gleiche Felder, Symbole im Kopf, escapt', () => {
  const kopf = (html) => html.slice(0, html.indexOf('</head>'));
  let html = seiteLogin({ passkeys: 1, origin: 'https://farm.example', weiter: `/x${BOESE}`, fehler: BOESE, meldung: BOESE, mitPasswort: true });
  assert.match(html, /<main class="login" data-origin="https:\/\/farm\.example">\s*<section class="login-karte" aria-labelledby="login-titel">\s*<div class="login-kopf"><svg class="logo"[^>]*aria-hidden="true"[^>]*>[\s\S]*?<\/svg><span class="login-wort">HEX-FARM<\/span><\/div>\s*<div class="login-inhalt">\s*<h1 id="login-titel">Anmelden<\/h1>/);
  assert.strictEqual((html.match(/<h1[\s>]/g) || []).length, 1);
  assert.match(html, /<button id="passkey-anmelden" class="gold gross" type="button" data-weiter="\/x&quot;&gt;&lt;img src=x onerror=alert\(1\)&gt;">/);
  // Notfall-Anmeldung: Code + Passwort (mit LOGIN_HASH), Knopf mit Farbe (früher ein ungestalteter Browser-Knopf)
  assert.match(html, /<details class="notfall-box" open>[\s\S]*?name="code"[\s\S]*?name="passwort"[\s\S]*?<button class="haupt" type="submit">Mit Notfall-Code anmelden<\/button>/);
  // ohne Passwort (0.10): nur der Code
  const ohnePw = seiteLogin({ passkeys: 1, origin: 'https://farm.example' });
  assert.match(ohnePw, /<details class="notfall-box">[\s\S]*?name="code"[\s\S]*?<button class="haupt" type="submit">Mit Notfall-Code anmelden<\/button>/);
  assert.ok(!ohnePw.includes('name="passwort"') && ohnePw.includes('<span class="mono">node tools/zugang-notfall.js</span>') && !ohnePw.includes('docker'));
  assert.ok(ohnePw.includes('Auf dem HEX-FARM-Rechner ausführen: <span class="mono">hex-farm zugang</span> (bzw. im HEX-FARM-Ordner'));
  assert.ok(!html.includes('<img src=x'));
  for (const s of ['<link rel="manifest" href="/static/manifest.webmanifest">', '<link rel="icon" href="/static/icon.svg" type="image/svg+xml">',
    '<link rel="apple-touch-icon" href="/static/apple-touch-icon.png">']) assert.ok(kopf(html).includes(s), s);
  assert.match(kopf(html), /<script src="\/static\/thema\.js\?v=[a-z0-9]+"><\/script>/);
  assert.doesNotMatch(html, /<script>/);
  assert.ok(html.includes('<script src="/static/passkey.js" defer></script>'));
  // erster Start mit LOGIN_HASH: Passwort-Formular mit goldenem Knopf
  html = seiteLogin({ passkeys: 0, mitPasswort: true });
  assert.match(html, /<input id="pw" name="passwort" type="password" autocomplete="current-password" autofocus required>\s*<button class="gold" type="submit">Weiter – Passkey einrichten<\/button>/);
  // erster Start ohne Passwort (0.10): Einrichtungscode, kein Passwortfeld
  html = seiteLogin({ passkeys: 0 });
  assert.match(html, /<label for="code">Einrichtungscode<\/label>\s*<input id="code" name="code" autocomplete="one-time-code" autocapitalize="characters" spellcheck="false" placeholder="XXXX-XXXX-XXXX" required autofocus>\s*<button class="gold" type="submit">Weiter – Passkey einrichten<\/button>/);
  assert.ok(!html.includes('name="passwort"') && html.includes('Den Code erzeugst du auf dem HEX-FARM-Rechner mit <span class="mono">hex-farm zugang</span>'));
  assert.ok(!html.includes('journalctl'), 'der Code steht nicht im Log');
  // kein Sitzungsschlüssel: Hinweis aufs Log
  assert.match(seiteLogin({ nichtEingerichtet: true }), /<div class="warn">Die Anmeldung ist nicht bereit: HEX-FARM konnte keinen Sitzungsschlüssel anlegen/);
});

// ---- Browser: Sprungmarken ----

test('app.js: Sprungmarken markieren den Abschnitt, der oben steht (aria-current="location"), am Ende den angetippten', () => {
  const js = fs.readFileSync(path.join(__dirname, '..', 'src', 'web', 'public', 'app.js'), 'utf8');
  for (const s of ["querySelectorAll('nav[data-sprungmarken]')", "setAttribute('aria-current', 'location')", "removeAttribute('aria-current')",
    "'#' + e.ziel.id === window.location.hash", "addEventListener('hashchange', pruefen)", 'sprungmarkenEinrichten();']) {
    assert.ok(js.includes(s), s);
  }
  assert.ok(!js.includes("querySelectorAll('.thema-wahl'), function (w) { w.hidden = false; }"), 'die Wahl ist ohne JavaScript schon sichtbar');
});
