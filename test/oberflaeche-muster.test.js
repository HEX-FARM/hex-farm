// Seitenmuster (muster.js) und Symbole (symbole.js): Aufbau, Escaping, Töne, Barrierefreiheit;
// jedes Symbol im eigenen Stil (24 × 24, Strich 2, runde Enden, aria-hidden), Modell → Umriss.
const test = require('node:test');
const assert = require('node:assert');
const m = require('../src/web/muster');
const {
  symbol, sprite, modellSymbol, SYMBOLE, STRICH,
} = require('../src/web/symbole');
const { CSS } = require('../src/web/rahmen');

const BOESE = '<img src=x onerror=alert(1)>"\'&';
const sauber = (html) => !html.includes('<img src=x') && !html.includes('"\'&');

test('seitenKopf: Symbol + Titel als h1, Unterzeile, Aktionen rechts, Zurück-Link – alles escapt', () => {
  const html = m.seitenKopf({ symbol: 'filament', titel: 'Filament', unterzeile: 'Rollen, Verbrauch und Reichweite' });
  assert.match(html, /^<header class="seitenkopf"><div class="sk-text"><h1 class="sk-titel"><svg class="sym" width="28" height="28"[^>]*aria-hidden="true"[^>]*>[\s\S]*?<\/svg><span>Filament<\/span><\/h1><div class="sk-unter">Rollen, Verbrauch und Reichweite<\/div><\/div><\/header>$/);
  const voll = m.seitenKopf({
    symbol: 'drucker', titel: BOESE, unterzeile: BOESE, zurueck: { href: '/?x="1"', text: BOESE },
    aktionen: m.kopfLink({ href: '/einstellungen#drucker', text: '+ Drucker', symbol: 'plus' }),
  });
  assert.ok(sauber(voll), voll);
  assert.ok(voll.includes('<a class="sk-zurueck" href="/?x=&quot;1&quot;"><svg'));
  assert.match(voll, /<div class="sk-aktionen"><a class="knopf klein zweit" href="\/einstellungen#drucker"><svg[^>]*>[\s\S]*?<\/svg>\+ Drucker<\/a><\/div>/);
  // fertiges HTML (Live-Zusammenfassung) geht nur über unterzeileHtml
  assert.ok(m.seitenKopf({ titel: 'T', unterzeileHtml: '<b>1</b> druckt' }).includes('<div class="sk-unter"><b>1</b> druckt</div>'));
  assert.ok(!m.seitenKopf({ titel: 'T' }).includes('sk-unter'), 'ohne Unterzeile keine leere Zeile');
  assert.ok(m.kopfLink({ href: '#wareneingang', text: 'Wareneingang', gold: true }).startsWith('<a class="knopf klein gold" href="#wareneingang">'));
});

test('abschnitt: Karte mit GROSSER Überschrift, Zahl (getönt), Aktionen; ohne Titel kein Kopf', () => {
  const html = m.abschnitt({ titel: 'Braucht dich', anzahl: 2, anzahlTon: 'warn', aktionen: '<a href="/wartung">Alles zur Wartung →</a>', inhalt: '<p>x</p>', id: 'b-dich' });
  assert.strictEqual(html, '<section class="abschnitt" id="b-dich"><div class="ab-kopf"><h2>Braucht dich <span class="anzahl ton-warn">2</span></h2>'
    + '<div class="ab-aktionen"><a href="/wartung">Alles zur Wartung →</a></div></div><p>x</p></section>');
  assert.strictEqual(m.abschnitt({ inhalt: 'i' }), '<section class="abschnitt">i</section>');
  assert.ok(m.abschnitt({ titel: 'T', anzahl: 0 }).includes('<span class="anzahl">0</span>'), '0 ist eine Zahl');
  assert.ok(!m.abschnitt({ titel: 'T', anzahl: null }).includes('anzahl'));
  assert.ok(m.abschnitt({ titel: 'T', anzahl: 1, anzahlTon: 'quatsch' }).includes('class="anzahl ton-neutral"'));
  assert.ok(sauber(m.abschnitt({ titel: BOESE, anzahl: BOESE, id: BOESE, klasse: BOESE })));
  // weitere Attribute nur als data-* (für Skripte wie push.js/passkey.js), Werte escapt, anderes fällt weg
  const mit = m.abschnitt({ titel: 'Push', id: 'push', inhalt: 'i', attribute: { 'data-vapid': BOESE, onclick: 'x', 'data-a b': 'y', 'data-origin': 'http://h' } });
  assert.ok(mit.startsWith('<section class="abschnitt" id="push" data-vapid="&lt;img src=x onerror=alert(1)&gt;&quot;&#39;&amp;" data-origin="http://h"><div class="ab-kopf">'), mit);
  assert.ok(!mit.includes('onclick') && !mit.includes('data-a b'));
});

test('mikroLabel, Einsatz-CSS, leer, themaWahl', () => {
  assert.strictEqual(m.mikroLabel('Temperaturen'), '<div class="mikro">Temperaturen</div>');
  assert.ok(sauber(m.mikroLabel(BOESE)));
  // als Unterüberschrift einer Karte (h3/h4), sonst immer ein div
  assert.strictEqual(m.mikroLabel('Geräte', { ebene: 3 }), '<h3 class="mikro">Geräte</h3>');
  assert.strictEqual(m.mikroLabel('x', { ebene: 1 }), '<div class="mikro">x</div>');
  assert.ok(sauber(m.mikroLabel(BOESE, { ebene: 3 })));
  assert.match(CSS, /\.mikro::after \{ content:''; flex:1; height:1px; background:var\(--linie\); \}/);
  assert.match(CSS, /\.einsatz \{ background:var\(--einsatz\); border-radius:var\(--r-einsatz\); padding:12px; \}/);
  const leer = m.leer({ symbol: 'paket', text: 'Noch keine Rollen.', aktion: { href: '/filament#wareneingang', text: 'Wareneingang' } });
  assert.match(leer, /^<div class="leerstand"><svg class="sym" width="48" height="48"[^>]*>[\s\S]*?<\/svg><p>Noch keine Rollen\.<\/p><a class="knopf klein gold" href="\/filament#wareneingang">Wareneingang<\/a><\/div>$/);
  assert.ok(!m.leer({ text: 'x' }).includes('<a '), 'ohne Aktion kein Knopf');
  assert.ok(sauber(m.leer({ text: BOESE, aktion: { href: BOESE, text: BOESE } })));
  const wahl = m.themaWahl();
  // sichtbar auch ohne JavaScript: welche Wahl gilt, zeigt CSS aus data-thema; ohne JavaScript gilt „System"
  assert.match(wahl, /^<div class="segment thema-wahl" role="group" aria-label="Darstellung"><button /, 'nicht mehr versteckt');
  assert.deepStrictEqual([...wahl.matchAll(/<button type="button" data-thema-wert="(\w+)" aria-pressed="(true|false)"><svg[^>]*>[\s\S]*?<\/svg>(\w+)<\/button>/g)]
    .map((x) => [x[1], x[2], x[3]]), [['system', 'true', 'System'], ['hell', 'false', 'Hell'], ['dunkel', 'false', 'Dunkel']]);
  assert.ok(wahl.endsWith('<noscript><p class="klein">Umschalten braucht JavaScript – ohne gilt die Einstellung des Geräts.</p></noscript>'));
  // Zustand aus data-thema (thema.js setzt es vor dem ersten Zeichnen), nicht aus aria-pressed – und nach der
  // allgemeinen Segment-Regel (gleiche Spezifität: die spätere gewinnt)
  assert.match(CSS, /\.thema-wahl button\[aria-pressed\] \{ background:transparent; color:var\(--leise\); \}/);
  assert.match(CSS, /:root:not\(\[data-thema\]\) \.thema-wahl \[data-thema-wert="system"\], :root\[data-thema="hell"\] \.thema-wahl \[data-thema-wert="hell"\],\s*:root\[data-thema="dunkel"\] \.thema-wahl \[data-thema-wert="dunkel"\] \{ background:var\(--gold\); color:var\(--dunkel\); \}/);
  assert.ok(CSS.indexOf('.thema-wahl button[aria-pressed]') > CSS.indexOf('.segment button[aria-pressed="true"]'));
});

test('pill: sechs Töne, Symbol 14 px, Link oder Text, Name für Kapseln nur mit Symbol', () => {
  for (const ton of m.TOENE) assert.ok(m.pill({ ton, text: 'x' }).startsWith(`<span class="pill ton-${ton}">`), ton);
  assert.deepStrictEqual(m.TOENE, ['ok', 'warn', 'fehler', 'info', 'neutral', 'gold']);
  assert.ok(m.pill({ ton: 'rot', text: 'x' }).startsWith('<span class="pill ton-neutral">'), 'unbekannter Ton → neutral');
  const p = m.pill({ ton: 'ok', symbol: 'verbunden', text: 'Verbunden', titel: 'seit 2 h' });
  assert.match(p, /^<span class="pill ton-ok" title="seit 2 h"><svg class="sym" width="14" height="14"[^>]*>[\s\S]*?<\/svg><span>Verbunden<\/span><\/span>$/);
  const kamera = m.pill({ symbol: 'kamera', href: '/drucker/p2s-1', label: 'Kamera von P2S-1' });
  assert.match(kamera, /^<a class="pill ton-neutral" href="\/drucker\/p2s-1"><svg[^>]*>[\s\S]*?<\/svg><span class="vh">Kamera von P2S-1<\/span><\/a>$/);
  assert.ok(sauber(m.pill({ text: BOESE, titel: BOESE, href: BOESE, label: BOESE })));
  for (const ton of m.TOENE) assert.match(CSS, new RegExp(`\\.ton-${ton} \\{ background:var\\(--ton-${ton}\\); color:var\\(--ton-${ton}-text\\); \\}`), ton);
});

test('kpiKachel: gleicher Aufbau wie die Statistik-Kacheln (l/w/u), getöntes Symbol; zusammenfassung und reiter', () => {
  const k = m.kpiKachel({ symbol: 'waage', ton: 'warn', label: 'Reichweite', wert: '12 Tage', unter: 'Lieferzeit 98 Tage' });
  assert.match(k, /^<div class="kpi-kachel"><span class="kpi-sym ton-warn"><svg[^>]*>[\s\S]*?<\/svg><\/span><div class="kpi-text"><div class="l">Reichweite<\/div><div class="w">12 Tage<\/div><div class="u">Lieferzeit 98 Tage<\/div><\/div><\/div>$/);
  // dieselbe Form, die test/statistik-seite.test.js für die Kennzahlen prüft
  assert.match(k, /<div class="l">Reichweite<\/div><div class="w">12 Tage<\/div>(<div class="u">Lieferzeit 98 Tage<\/div>)?/);
  assert.ok(!m.kpiKachel({ label: 'a', wert: 'b' }).includes('kpi-sym') && !m.kpiKachel({ label: 'a', wert: 'b' }).includes('class="u"'));
  assert.ok(sauber(m.kpiKachel({ label: BOESE, wert: BOESE, unter: BOESE })));

  const z = m.zusammenfassung([{ symbol: 'drucker', zahl: 7, text: 'drucken', ton: 'ok' }, null,
    { zahl: 3, text: 'bitte prüfen', ton: 'warn', href: '/protokoll?pruefen=1' }], { label: 'Protokoll in Zahlen' });
  assert.match(z, /^<div class="zusammenfassung" role="group" aria-label="Protokoll in Zahlen"><div class="zf-teil zf-ok"><svg[^>]*>[\s\S]*?<\/svg><b>7<\/b> <span class="zf-text">drucken<\/span><\/div><a class="zf-teil zf-warn" href="\/protokoll\?pruefen=1"><b>3<\/b> <span class="zf-text">bitte prüfen<\/span><\/a><\/div>$/);
  assert.ok(sauber(m.zusammenfassung([{ zahl: BOESE, text: BOESE, href: BOESE }], { label: BOESE })));

  const r = m.reiter([{ href: '#teile', text: 'Teile & Bestand', aktiv: true }, { href: '#artikel', text: 'Artikel & Sätze', anzahl: 4 }], { label: 'Katalog', aktuell: 'location' });
  assert.strictEqual(r, '<nav class="reiter" aria-label="Katalog"><a href="#teile" aria-current="location">Teile &amp; Bestand</a>'
    + '<a href="#artikel">Artikel &amp; Sätze <span class="anzahl">4</span></a></nav>');
  assert.ok(m.reiter([{ href: '?tab=a', text: 'A', aktiv: true }]).includes('aria-current="page"'), 'Standard: page');
  assert.ok(m.reiter([{ href: '?tab=a', text: 'A', aktiv: true }], { aktuell: '"><b>' }).includes('aria-current="page"'));
  // Sprungmarken (app.js markiert den Abschnitt, der oben steht) und eine eigene Klasse (nur a-z, 0-9, -)
  assert.ok(m.reiter([{ href: '#a', text: 'A' }], { label: 'K', klasse: 'katalog-reiter"><b', sprungmarken: true })
    .startsWith('<nav class="reiter katalog-reiterb" aria-label="K" data-sprungmarken><a href="#a">'));
  // Segmente als Links (Zeitraum der Statistik): der gewählte trägt aria-current
  assert.match(CSS, /\.segment a\[aria-current\] \{ background:var\(--gold\); color:var\(--dunkel\); \}/);
  assert.match(CSS, /\.reiter a\[aria-current\] \{ color:var\(--text\); border-bottom-color:var\(--gold\); \}/);
});

test('Symbole: alle für Navigation und die nächsten Schritte vorhanden, einheitlicher Stil, keine Doppel außer Absicht', () => {
  const noetig = ['drucker', 'filament', 'protokoll', 'druckplan', 'katalog', 'wartung', 'statistik', 'einstellungen', 'mehr',
    'suche', 'plus', 'sonne', 'mond', 'thema', 'einklappen', 'verbunden', 'offline', 'warnung', 'schraubenschluessel', 'kamera',
    'thermometer', 'uhr', 'kalender', 'haken', 'kreuz', 'info', 'paket', 'waage', 'modellBox', 'modellBettschlitten', 'modellPortal',
    'kacheln', 'kompakt', 'liste', 'schluessel', 'zurueck',
    // Unternavigation der Einstellungen (0.6, Schritt 4)
    'regler', 'glocke', 'auge', 'system'];
  for (const name of noetig) assert.ok(SYMBOLE.includes(name), name);
  // Verweis: nur Klasse, Größe, aria-hidden und <use> auf das Sprite der Seite (seit 0.6 Schritt 5 – vorher kam der
  // ganze Pfad in jedes Symbol, auch in jede Live-Nachricht der Karten)
  for (const name of SYMBOLE) {
    assert.strictEqual(symbol(name), `<svg class="sym" width="24" height="24" aria-hidden="true" focusable="false"><use href="#sym-${name}"/></svg>`, name);
  }
  assert.strictEqual(symbol('gibt-es-nicht'), '');
  assert.strictEqual(symbol('toString'), '', 'nur eigene Namen, nichts aus dem Prototyp');
  assert.match(symbol('plus', { klasse: 'sym t-x"><b', groesse: 18 }), /^<svg class="sym t-xb" width="18" height="18"/);
  // Sprite: versteckt (0 × 0 und aus dem Fluss – nicht display:none), je Symbol ein <symbol> im einheitlichen Stil
  const s = sprite();
  assert.match(s, /^<svg class="sprite" width="0" height="0" aria-hidden="true" focusable="false" style="position:absolute;width:0;height:0;overflow:hidden"><symbol /);
  assert.ok(s.endsWith('</symbol></svg>'));
  const symbole = [...s.matchAll(/<symbol id="sym-(\w+)" ([^>]*)>([\s\S]*?)<\/symbol>/g)];
  assert.deepStrictEqual(symbole.map((m) => m[1]), SYMBOLE, 'jedes Symbol genau einmal');
  const pfade = new Map();
  for (const [, name, attribute, inhalt] of symbole) {
    assert.strictEqual(attribute, `viewBox="0 0 24 24" ${STRICH}`, name);
    assert.strictEqual(STRICH, 'fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"');
    assert.ok(!/stroke-width="(?!2")/.test(inhalt), `${name}: nur Strich 2`);
    // nur einfache Formen in currentColor: keine Transformation, keine festen Farben, keine Verweise nach außen
    assert.doesNotMatch(inhalt, /transform|href|url\(|style=|#[0-9a-f]{3,6}/i, name);
    for (const f of inhalt.match(/fill="[^"]*"/g) || []) assert.strictEqual(f, 'fill="currentColor"', name);
    if (pfade.has(inhalt)) pfade.get(inhalt).push(name); else pfade.set(inhalt, [name]);
  }
  const doppelt = [...pfade.values()].filter((n) => n.length > 1).map((n) => n.sort().join('='));
  assert.deepStrictEqual(doppelt.sort(), ['kacheln=uebersicht', 'schraubenschluessel=wartung']);
});

test('Modell → Umriss: Gehäuse (P2S, A2L …), Bettschlitten (A1), Rahmen (Ender, unbekannt)', () => {
  assert.deepStrictEqual(['P2S', 'a2l', ' X1C ', 'P1S', 'H2D', 'A1', 'ENDER5MAX', 'ANDERE', '', null, '<b>']
    .map(modellSymbol), ['modellBox', 'modellBox', 'modellBox', 'modellBox', 'modellBox', 'modellBettschlitten', 'modellPortal',
    'modellPortal', 'modellPortal', 'modellPortal', 'modellPortal']);
});
