// Drucker-Seite (0.6): Karte mit Kennung (Modell, Kapseln je Zustand), STATUS mit „Zuletzt" aus EINER
// Abfrage für alle Drucker, Seitenkopf mit Live-Zusammenfassung, Werkzeugleiste (Suche, Schalter,
// Sortierung, Ansicht, Größe), Größen/Liste per CSS, data-name/data-suche, Escaping, Detailseite,
// /static/thema.js (Ansicht vor dem Zeichnen, alte Wahl Kacheln/Kompakt/Liste).
process.env.TZ = 'Europe/Berlin';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { EventEmitter } = require('events');
const { testDb } = require('./helfer/testDb');
const { katalogSeeden, managerOhneAdapter, zustand } = require('./helfer/jobsHelfer');
const { leererZustand, ampelFuer } = require('../src/drucker/normalform');
const { gruppeFuer } = require('../src/web/dringlichkeit');
const {
  kachel, kachelKopf, kachelInfo, kapselnHtml, zusammenfassungHtml, modellText, suchText,
} = require('../src/web/kachel');
const kachelDaten = require('../src/web/kachelDaten');
const { seiteUebersicht } = require('../src/web/seiten/uebersicht');
const druckerSeite = require('../src/web/seiten/drucker');
const { symbol } = require('../src/web/symbole');
const { CSS } = require('../src/web/rahmen');

const MIN = 60000;
const JETZT = Date.UTC(2026, 8, 29, 8, 0); // 10:00 MESZ

function eintrag(status, z = {}, d = {}, anr = {}) {
  const drucker = { id: 'p2s-1', name: 'P2S-1', modell: 'P2S', kamera: 'rtsps', printflow: 0, bekannt_hinweis: null, ...d };
  const zustandNeu = { ...leererZustand(drucker.id), online: status !== 'offline', sync: true, status, zeit: JETZT,
    temp: { duese: 30, dueseZiel: 0, bett: 30, bettZiel: 0, kammer: null }, ...z };
  const e = { drucker, zustand: zustandNeu, ampel: ampelFuer(drucker, zustandNeu) };
  return { ...e, gruppe: gruppeFuer(e), seit: null, teil: null, rolle: null, restBedarf_g: null, knapp: false, zuletzt: null, ...anr };
}
// Kapseln als [Ton, Text]
const kapseln = (html) => [...html.matchAll(/<(?:span|a) class="pill ton-(\w+)[^"]*"[^>]*>(?:<svg[\s\S]*?<\/svg>)?(?:<span>([^<]*)<\/span>|<span class="vh">([^<]*)<\/span>)/g)]
  .map((m) => [m[1], m[2] || `(${m[3]})`]);

test('Kennung: Modell-Symbol je Bauart, Modell-Text („A1 · PrintFlow", „Ender-5 Max"), Kapseln je Zustand', () => {
  const html = kachelInfo(eintrag('druckt', { restMin: 30, prozent: 10 }), JETZT);
  assert.ok(html.startsWith(`<div class="dk-ident">${symbol('modellBox', { klasse: 'sym modell-sym', groesse: 32 })}<div class="ident-modell">P2S</div>`));
  assert.deepStrictEqual(kapseln(html), [['ok', 'Verbunden'], ['ok', 'Keine Fehler'], ['neutral', '(Kamera von P2S-1 ansehen)']]);
  assert.ok(html.includes('<a class="pill ton-neutral kamera-pill" href="/drucker/p2s-1" title="Kamera ansehen">'), 'Kamera-Kapsel führt zur Detailseite');
  assert.ok(kachelInfo(eintrag('bereit', {}, { modell: 'A1', printflow: 1, kamera: 'keine' }), JETZT)
    .includes(`${symbol('modellBettschlitten', { klasse: 'sym modell-sym', groesse: 32 })}<div class="ident-modell">A1 · PrintFlow</div>`));
  assert.strictEqual(modellText({ modell: 'ENDER5MAX' }), 'Ender-5 Max');
  assert.ok(kachelInfo(eintrag('manuell', { online: false }, { modell: 'ENDER5MAX', kamera: 'keine' }), JETZT)
    .includes(symbol('modellPortal', { klasse: 'sym modell-sym', groesse: 32 })));
  // Meldungen: rot bei ernsten, gelb, wenn alle leicht sind; Wartung nur, solange der Drucker erinnert
  const fehler = [{ code: '1', text: 'A', stufe: 'ernst' }, { code: '2', text: 'B', stufe: 'normal' }, { code: '3', text: 'C', stufe: 'info' }];
  assert.deepStrictEqual(kapseln(kapselnHtml(eintrag('fehler', { fehler }), JETZT, { kamera: false })), [['ok', 'Verbunden'], ['fehler', '2 Meldungen']]);
  assert.deepStrictEqual(kapseln(kapselnHtml(eintrag('druckt', { fehler: [fehler[1]] }), JETZT, { kamera: false })), [['ok', 'Verbunden'], ['warn', '1 Meldung']]);
  const wartung = kapselnHtml(eintrag('druckt', { fehler: [{ code: '0501_0400_0003_0002', text: 'Schmieren', stufe: 'info', art: 'wartung' }] }), JETZT, { kamera: false });
  assert.deepStrictEqual(kapseln(wartung), [['ok', 'Verbunden'], ['ok', 'Keine Fehler'], ['warn', 'Wartung fällig']]);
  assert.ok(wartung.includes('<a class="pill ton-warn" href="/wartung#w-p2s-1" title="Der Drucker erinnert an eine Wartung">'));
  // ohne Verbindung: nur die Verbindung, keine Aussage über Fehler oder die Erinnerung des Druckers –
  // das Wartungsprogramm zählt HEX-FARM selbst, das gilt auch offline
  const offline = eintrag('offline', { fehler: [{ code: 'x', art: 'wartung', stufe: 'info' }] }, {}, { seit: JETZT - 125 * MIN });
  assert.deepStrictEqual(kapseln(kapselnHtml(offline, JETZT, { kamera: false })), [['neutral', 'Offline seit 2 h 05']]);
  const programm = { ...offline, wartung: { faellig: ['Riemen prüfen', 'Düse prüfen'] } };
  assert.deepStrictEqual(kapseln(kapselnHtml(programm, JETZT, { kamera: false })), [['neutral', 'Offline seit 2 h 05'], ['warn', 'Wartung fällig']]);
  assert.ok(kapselnHtml(programm, JETZT, { kamera: false }).includes('href="/wartung#w-p2s-1" title="Riemen prüfen, Düse prüfen"'));
  assert.deepStrictEqual(kapseln(kapselnHtml(eintrag('manuell', { online: false }), JETZT, { kamera: false })), [['neutral', 'Ohne Live-Daten']]);
  const neu = eintrag('offline', { hinweis: 'Nicht eingerichtet: Zugangscode fehlt' });
  assert.deepStrictEqual(kapseln(kapselnHtml(neu, JETZT, { kamera: false })), [['neutral', 'Nicht verbunden']]);
  const alt = eintrag('druckt', { veraltet: true, zeit: JETZT - 3 * MIN });
  assert.deepStrictEqual(kapseln(kapselnHtml(alt, JETZT, { kamera: false })), [['warn', 'Daten veraltet'], ['ok', 'Keine Fehler']]);
  // Detailseite: ohne Kamera-Kapsel und ohne Kachel-Kamera
  assert.ok(!kachelInfo(eintrag('druckt'), JETZT, { kamera: false }).includes('kamera'));
});

test('STATUS: Kamera im Feld (bleibt beim Aktualisieren), „Fertig: Teil × n" beim Abnehmen, „Frei seit …" und „Zuletzt: …" ohne Druck', () => {
  const druckt = kachelInfo(eintrag('druckt', { restMin: 133, prozent: 42, datei: 'T.3mf' }, {}, { teil: { name: 'Teil', stueck: 4, bildUrl: '/b.png' } }), JETZT);
  assert.ok(druckt.includes('<div class="mikro">Status</div><div class="st"><a class="dk-bild" href="/drucker/p2s-1" tabindex="-1" aria-hidden="true">'
    + '<img class="kamera" data-kamera="p2s-1" data-kamera-topf="ffmpeg" alt="" hidden></a><img class="teil-bild" src="/b.png" alt="" width="72" height="72" loading="lazy">'
    + '<div class="st-teil"><div class="teil-name">Teil <span class="stueck">× 4</span></div>'));
  const fertig = kachelInfo(eintrag('fertig', { datei: 'T.3mf' }, {}, { teil: { name: 'Teil', stueck: 4, bildUrl: null } }), JETZT);
  assert.ok(fertig.includes('<div class="teil-name"><span class="st-vor">Fertig:</span> Teil <span class="stueck">× 4</span></div>'));
  assert.ok(fertig.indexOf('class="st"') < fertig.indexOf('class="platte-leer"'), '„Platte ist leer" gleich unter dem STATUS-Feld');
  // nach dem Druck (kein Ziel mehr): keine Temperaturen – die Karte bleibt beim Abkühlen ruhig
  assert.ok(!fertig.includes('Temperaturen'), 'abnehmen ohne Ziel: keine Temperaturen');
  // heizt er schon wieder (Ziel gesetzt), stehen sie unter dem Knopf
  const heizt = kachelInfo(eintrag('fertig', { datei: 'T.3mf', temp: { duese: 120, dueseZiel: 220, bett: 30, bettZiel: 0, kammer: null } }), JETZT);
  assert.ok(heizt.indexOf('class="platte-leer"') > 0 && heizt.indexOf('class="platte-leer"') < heizt.indexOf('Temperaturen'));
  // frei: groß „Frei seit …" im Feld, nicht doppelt im Band; „Zuletzt" mit Bild des letzten Teils
  const zuletzt = { teil: 'Gehäuse <150>', datei: 'L.3mf', ende: JETZT - 20 * MIN, ergebnis: 'abgebrochen', bildUrl: '/bilder/druckdatei/2.png?v=1' };
  const frei = eintrag('bereit', {}, { kamera: 'keine' }, { seit: JETZT - 80 * MIN, zuletzt });
  const info = kachelInfo(frei, JETZT);
  assert.ok(info.includes('<img class="teil-bild" src="/bilder/druckdatei/2.png?v=1"'));
  assert.ok(info.includes('<div class="st-teil"><div class="zuletzt">Zuletzt: <b>Gehäuse &lt;150&gt;</b> <span class="zl-ende">· abgebrochen 09:40</span></div></div>'));
  assert.ok(info.includes('<div class="zeit">Frei seit <b>1 h 20</b></div>'));
  assert.ok(!kachelKopf(frei, JETZT).includes('k-seit'), 'Band ohne zweite Zeile');
  const gestern = kachelInfo({ ...frei, zuletzt: { ...zuletzt, ergebnis: 'fertig', ende: JETZT - 12 * 60 * MIN, teil: null, datei: 'Kabel_20er.gcode.3mf' } }, JETZT);
  assert.ok(gestern.includes('Zuletzt: <b>Kabel_20er</b> <span class="zl-ende">· fertig gestern 22:00</span>'), 'ohne Teil: Dateiname ohne Endung');
  // offline: kein „Frei seit", aber „Zuletzt"; nicht eingerichtet: gar kein STATUS-Feld
  const weg = kachelInfo(eintrag('offline', {}, { kamera: 'keine' }, { seit: JETZT - 10 * MIN, zuletzt }), JETZT);
  assert.ok(weg.includes('Zuletzt:') && !weg.includes('Frei seit'));
  assert.ok(!kachelInfo(eintrag('offline', { hinweis: 'Nicht eingerichtet: Code fehlt' }), JETZT).includes('class="st"'));
  // Status unbekannt (online, noch kein Status): nichts erfinden
  assert.ok(!kachelInfo(eintrag('unbekannt', {}, { kamera: 'keine' }), JETZT).includes('class="st"'));
});

test('Filament: ohne Live-Daten nichts (außer ohne Live-Anbindung); Rolle ohne Netto ohne Prozent und Balken; HMS „+ n weitere" zur Detailseite', () => {
  const rolle = { id: 1, rest_g: 850, netto_g: null, material: 'PETG', marke: null, farbe: null, farbe_hex: null };
  const ohneNetto = kachelInfo(eintrag('druckt', {}, {}, { rolle }), JETZT);
  assert.ok(ohneNetto.includes('<span class="rz-rest"><b>850 g</b></span>') && !ohneNetto.includes('rz-balken'));
  assert.ok(!kachelInfo(eintrag('offline', {}, {}, { rolle }), JETZT).includes('Filament'), 'offline: alter Stand');
  assert.ok(kachelInfo(eintrag('manuell', { online: false }, {}, { rolle }), JETZT).includes('<div class="mikro">Filament</div>'), 'ohne Live-Anbindung: Rolle laut Buchung');
  const viele = [1, 2, 3, 4].map((i) => ({ code: `C${i}`, text: `Fehler ${i}`, stufe: 'ernst' }));
  const info = kachelInfo(eintrag('fehler', { fehler: viele }), JETZT);
  assert.strictEqual((info.match(/<div class="hms/g) || []).length, 2);
  assert.ok(info.includes('<a class="mehr-meldungen" href="/drucker/p2s-1#werte-p2s-1">+ 2 weitere Meldungen</a>'));
  // Reihenfolge der Karte (Entwurf §5, von oben nach unten): Kennung, STATUS, Temperaturen, Filament, Meldungen
  const mitRolle = kachelInfo(eintrag('fehler', { fehler: viele }, {}, { rolle: { ...rolle, netto_g: 5000 } }), JETZT);
  const ordnung = ['<div class="dk-ident">', '<div class="mikro">Status</div>', '<div class="mikro">Temperaturen</div>',
    '<div class="mikro">Filament</div>', '<div class="hms'].map((x) => mitRolle.indexOf(x));
  assert.ok(ordnung.every((i) => i >= 0), ordnung.join());
  assert.deepStrictEqual([...ordnung].sort((a, b) => a - b), ordnung);
});

test('Suchtext und Name an der Karte: Name, Teil, Datei des laufenden Drucks – klein, escapt, ohne alten Dateinamen', () => {
  const e = eintrag('druckt', { datei: 'Haken_<X>.3MF' }, { name: 'Halle "B" / P2S' }, { teil: { name: 'Großer Haken', stueck: 2 } });
  assert.strictEqual(suchText(e), 'halle "b" / p2s grosser haken haken_<x>.3mf', 'klein, ß → ss (app.js faltet die Eingabe genauso)');
  const html = kachel(e, JETZT);
  assert.ok(html.includes(' data-name="Halle &quot;B&quot; / P2S" data-suche="halle &quot;b&quot; / p2s grosser haken haken_&lt;x&gt;.3mf">'));
  const app = fs.readFileSync(path.join(__dirname, '..', 'src', 'web', 'public', 'app.js'), 'utf8');
  assert.ok(app.includes(".toLocaleLowerCase('de-DE').replace(/ß/g, 'ss')"), 'Browser faltet die Suche wie der Server');
  assert.strictEqual(suchText(eintrag('bereit', { datei: 'Alt.3mf' })), 'p2s-1', 'nach dem Druck zählt die alte Datei nicht');
});

test('Kopf-Zusammenfassung: je Ampel mit Druckern eine Kapsel (Störung · braucht dich · druckt), Einzahl und Mehrzahl', () => {
  const liste = [eintrag('druckt'), eintrag('druckt'), eintrag('fertig'), eintrag('fehler'), eintrag('bereit'), eintrag('pause'), eintrag('pause')];
  assert.strictEqual(zusammenfassungHtml(liste), [
    '<span class="pill zf-pill zf-stoerung"><i class="zf-punkt"></i><b>1</b> Störung</span>',
    '<span class="pill zf-pill zf-dich"><i class="zf-punkt"></i><b>4</b> brauchen dich</span>',
    '<span class="pill zf-pill zf-druckt"><i class="zf-punkt"></i><b>2</b> drucken</span>',
  ].join(''));
  assert.strictEqual(zusammenfassungHtml([eintrag('bereit')]), '<span class="pill zf-pill zf-dich"><i class="zf-punkt"></i><b>1</b> braucht dich</span>');
  assert.strictEqual(zusammenfassungHtml([eintrag('druckt')]), '<span class="pill zf-pill zf-druckt"><i class="zf-punkt"></i><b>1</b> druckt</span>');
  assert.strictEqual(zusammenfassungHtml([]), '');
});

// ---- „Zuletzt" aus der Datenbank: eine Abfrage für alle Drucker ----
function mitZaehler(db) {
  const echt = db.prepare.bind(db);
  const z = { abfragen: 0 };
  db.prepare = (sql) => {
    const st = echt(sql);
    if (/ORDER BY j\.ende DESC/.test(sql)) {
      const iterate = st.iterate.bind(st);
      st.iterate = (...a) => { z.abfragen += 1; return iterate(...a); };
    }
    return st;
  };
  return z;
}

test('„Zuletzt": EINE Abfrage für alle Drucker je 30 s bzw. nach einem Statuswechsel – Teil aus dem Katalog, laufende Drucke zählen nicht', () => {
  const db = testDb();
  const katalog = katalogSeeden(db);
  const job = db.prepare(`INSERT INTO job (drucker_id, fingerabdruck, datei, start, ende, ergebnis, druckdatei_id, geprueft)
    VALUES (?, ?, ?, ?, ?, ?, ?, 1)`);
  job.run('p2s-1', 'a', 'Schiene_1x_PETG.gcode.3mf', JETZT - 120 * MIN, JETZT - 60 * MIN, 'fertig', katalog.dateien.schiene);
  job.run('p2s-1', 'b', 'Klemme_40_2er.gcode.3mf', JETZT - 50 * MIN, JETZT - 20 * MIN, 'abgebrochen', katalog.dateien.klemme);
  job.run('a1-1', 'c', 'Unbekannt.gcode', JETZT - 300 * MIN, JETZT - 200 * MIN, 'fertig', null);
  job.run('a1-1', 'd', 'Laeuft.3mf', JETZT - 10 * MIN, null, 'laeuft', null);
  const zaehler = mitZaehler(db);
  const manager = managerOhneAdapter(db);
  for (const id of ['p2s-1', 'a1-1', 'e5m-1']) manager.zustandEmpfangen(id, zustand(id, 'bereit'));
  const daten = kachelDaten.erstellen({ db, manager });
  const alle = (jetzt) => Object.fromEntries(manager.liste().map((e) => [e.drucker.id, daten.anreichern(e, jetzt).zuletzt]));

  assert.deepStrictEqual(alle(JETZT), {
    'p2s-1': { teil: 'Klemme-Boden + Klemme-Deckel', datei: 'Klemme_40_2er.gcode.3mf', ende: JETZT - 20 * MIN, ergebnis: 'abgebrochen', bildUrl: null },
    'a1-1': { teil: null, datei: 'Unbekannt.gcode', ende: JETZT - 200 * MIN, ergebnis: 'fertig', bildUrl: null },
    'e5m-1': null,
  });
  assert.strictEqual(zaehler.abfragen, 1, 'drei Drucker, eine Abfrage');
  alle(JETZT + 1000);
  alle(JETZT + 20000);
  assert.strictEqual(zaehler.abfragen, 1, 'innerhalb von 30 s aus dem Puffer');
  // Statuswechsel (z. B. Platte geleert): sofort frisch – das Bild des Teils ist inzwischen da
  db.prepare('UPDATE druckdatei SET bild_stand = ? WHERE id = ?').run('7', katalog.dateien.klemme);
  manager.zustandEmpfangen('p2s-1', zustand('p2s-1', 'druckt', { datei: 'Schiene_1x_PETG.gcode.3mf' }));
  const neu = alle(JETZT + 21000);
  assert.strictEqual(zaehler.abfragen, 2, 'ein Statuswechsel → eine neue Abfrage für alle');
  assert.strictEqual(neu['p2s-1'].bildUrl, `/bilder/druckdatei/${katalog.dateien.klemme}.png?v=7`);
  alle(JETZT + 22000 + kachelDaten.ZULETZT_MS);
  assert.strictEqual(zaehler.abfragen, 3, 'nach 30 s wieder frisch');
  daten.leeren();
  alle(JETZT + 23000 + kachelDaten.ZULETZT_MS);
  assert.strictEqual(zaehler.abfragen, 4, 'leeren() verwirft auch diesen Puffer');
  assert.ok(kachelDaten.ZULETZT_MAX_ZEILEN >= 500, 'liest nie die ganze Tabelle für einen Drucker ohne Drucke');
});

test('„Zuletzt": Datenbankfehler → Warnung, Karte bleibt (ohne Zeile)', () => {
  const db = testDb();
  const manager = managerOhneAdapter(db);
  manager.zustandEmpfangen('p2s-1', zustand('p2s-1', 'bereit'));
  const warnungen = [];
  const daten = kachelDaten.erstellen({ db, manager, log: { warn: (t) => warnungen.push(t) } });
  db.exec('DROP TABLE druckdatei_teil');
  assert.strictEqual(daten.anreichern(manager.eintrag('p2s-1'), JETZT).zuletzt, null);
  assert.ok(warnungen.some((w) => w.startsWith('[übersicht] ')), warnungen.join(' | '));
});

// ---- Seite: Kopf, Werkzeugleiste, Bereiche, Größen ----
class FakeManager extends EventEmitter {
  constructor(liste) { super(); this.l = liste; }
  liste() { return this.l; }
  eintrag(id) { return this.l.find((e) => e.drucker.id === id) || null; }
  statusSeit() { return null; }
}

test('Drucker-Seite: „+ Drucker" nur ohne Drucker, Kamera-Grenzen am #uebersicht', () => {
  const leer = seiteUebersicht(new FakeManager([]), { jetzt: JETZT });
  assert.ok(leer.includes('<a class="knopf klein zweit" href="/einstellungen#drucker" aria-label="Drucker hinzufügen">'));
  const liste = [eintrag('druckt', { restMin: 30, prozent: 49.6 }, { id: 'a', name: 'A' })];
  const ctx = { manager: new FakeManager(liste), dienste: { kamera: { max: 1, max6000: 4 } } };
  const html = seiteUebersicht(ctx.manager, { jetzt: JETZT, ctx });
  assert.ok(!html.includes('aria-label="Drucker hinzufügen"'), 'mit Druckern kein „+ Drucker" im Kopf');
  assert.ok(html.includes('<div id="uebersicht" data-kamera-max="1" data-kamera-max6000="4">'));
});

test('Drucker-Seite: Kopf mit Live-Zusammenfassung, Werkzeugleiste (nur mit JavaScript sichtbar), Bereich für die Sortierung nach Name', () => {
  const liste = [
    eintrag('druckt', { restMin: 30, prozent: 49.6 }, { id: 'a', name: 'A' }),
    eintrag('fertig', {}, { id: 'b', name: 'B' }),
  ];
  const html = seiteUebersicht(new FakeManager(liste), { jetzt: JETZT });
  assert.ok(html.includes('<span class="zf-pills" id="ue-zf"><span class="pill zf-pill zf-dich">'));
  assert.ok(html.includes('<span class="naechster" id="naechster">Nächster fertig: <b>A</b> · heute 10:30 · in 30 min'
    + '<span class="mini-balken" aria-hidden="true"><i style="width:50%"></i></span><b class="mini-prozent">50 %</b></span>'));
  // Suche, Schalter, Sortierung und Ansicht brauchen JavaScript – ohne bleiben die Chips (Links)
  assert.match(html, /<div class="wl-suche" data-nur-js hidden><svg[^>]*>[\s\S]*?<\/svg><input type="search" id="ue-suche" placeholder="Drucker, Teil oder Datei suchen" aria-label="Drucker, Teil oder Datei suchen"/);
  assert.ok(html.includes('<div class="wl-gruppe ue-optionen" data-nur-js hidden>'));
  assert.match(html, /<button type="button" class="umschalter" id="ue-offline" aria-pressed="false"><svg[^>]*>[\s\S]*?<\/svg>Offline ausblenden<\/button>/);
  assert.ok(html.includes('<select id="ue-sortierung"><option value="dringlichkeit">Dringlichkeit</option><option value="name">Name</option></select>'));
  assert.match(html, /<div class="segment" role="group" aria-label="Ansicht"><button type="button" data-ansicht-wert="karten" aria-pressed="false">/);
  assert.ok(html.includes('<button type="button" data-groesse-wert="s" aria-pressed="false" class="g-knopf">S<span class="vh"> (klein)</span></button>'));
  assert.ok(html.includes('<div class="segment ue-groessen" role="group" aria-label="Kartengröße">'));
  assert.ok(html.includes('<div class="bereich" id="b-name" data-bereich="name" hidden>') && html.includes('<div class="farm" id="farm-name"></div>'));
  assert.ok(html.includes('<p class="leer such-leer" id="such-leer" hidden>'));
  assert.ok(html.includes('<a class="ab-aktionen" href="/wartung">Alles zur Wartung →</a>'));
  assert.ok(html.indexOf('id="chips"') > html.indexOf('id="ue-suche"') && html.indexOf('id="chips"') < html.indexOf('id="ue-offline"'), 'Suche, Chips, Schalter');
  // Größen nur per CSS: S (auch Handy ohne eigene Wahl), L, Liste; Suche/Offline über data-versteckt
  assert.ok(html.includes(':root[data-groesse="s"]:not([data-ansicht="liste"]) #uebersicht .dk .dk-ident'));
  assert.match(html, /@media \(max-width:760px\) \{\s*:root:not\(\[data-groesse\]\):not\(\[data-ansicht="liste"\]\) #uebersicht \.farm/);
  assert.ok(html.includes(':root[data-groesse="l"]:not([data-ansicht="liste"]) #uebersicht .farm { grid-template-columns:repeat(auto-fill, minmax(min(440px, 100%), 1fr)); }'));
  assert.ok(html.includes(':root[data-ansicht="liste"] #uebersicht .dk { display:grid; grid-template-columns:220px minmax(0, 1fr); }'));
  assert.ok(html.includes('#uebersicht .dk[data-versteckt] { display:none; }'));
  assert.ok(html.includes('#uebersicht[data-filter="druckt"] .bereich:not(:has(.dk[data-gruppe="druckt"]:not([data-versteckt]))) { display:none; }'));
  assert.ok(html.includes('#uebersicht[data-filter="dich"] .bereich:not(:has(.dk[data-gruppe="abnehmen"]:not([data-versteckt]), .dk[data-gruppe="pause"]:not([data-versteckt]), .dk[data-gruppe="frei"]:not([data-versteckt]))) { display:none; }'));
  // Grundform M (rahmen.js): Kamera klein im STATUS-Feld, ersetzt dort das Teil-Bild; Detailseite ohne Kennung
  assert.ok(CSS.includes('.dk .st:has(> .dk-bild > img:not([hidden])) > .teil-bild { display:none; }'));
  assert.ok(CSS.includes('.dk.detail .dk-ident, .dk.detail .dk-bild { display:none; }'));
  // leere Farm: leerer Zustand mit Weg zu den Einstellungen
  const leer = seiteUebersicht(new FakeManager([]), { jetzt: JETZT });
  assert.ok(leer.includes('<p>Noch keine Drucker angelegt.</p><a class="knopf klein gold" href="/einstellungen#drucker">Drucker anlegen</a>'));
  assert.ok(!leer.includes('id="uebersicht"'));
});

// CSS-Regeln einer Seite (alle <style>, ohne Kommentare) → [{ selektoren, dekl }] (innerste Blöcke, auch in @media)
const cssRegeln = (html) => [...[...html.matchAll(/<style>([\s\S]*?)<\/style>/g)].map((m) => m[1]).join('\n')
  .replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)]
  .map((m) => ({ selektoren: m[1].split(',').map((x) => x.trim()), dekl: m[2] }));
// trifft der letzte Teil eines Selektors ein Element mit diesen Klassen? (.a.b:not(.c) – genug für diese Regeln)
const trifft = (selektor, klassen) => {
  const teil = selektor.split(/\s+/).pop();
  const ja = [...teil.replace(/:not\([^)]*\)/g, '').matchAll(/\.([\w-]+)/g)].map((m) => m[1]);
  const nein = [...teil.matchAll(/:not\(\.([\w-]+)\)/g)].map((m) => m[1]);
  return ja.length > 0 && ja.every((k) => klassen.includes(k)) && !nein.some((k) => klassen.includes(k));
};

test('Größe S: „Rolle nicht erfasst" bleibt sichtbar (eigene Klasse), Balken immer in eigener Zeile; Liste: Teilname mit Platz; Chips mit 0 lesbar', () => {
  const html = seiteUebersicht(new FakeManager([eintrag('bereit', {}, { id: 'a', name: 'A' })]), { jetzt: JETZT });
  // die Karte trägt den Hinweis mit eigener Klasse (wie knapp und unklar)
  assert.ok(kachelInfo(eintrag('druckt', {}, {}, { rolle: null }), JETZT).includes('<div class="rolle fehlt"><a href="/filament">Rolle nicht erfasst</a></div>'));
  const regeln = cssRegeln(html);
  for (const p of [':root[data-groesse="s"]:not([data-ansicht="liste"]) #uebersicht', ':root:not([data-groesse]):not([data-ansicht="liste"]) #uebersicht']) {
    const s = regeln.map((r) => ({ ...r, selektoren: r.selektoren.filter((x) => x.startsWith(p)) })).filter((r) => r.selektoren.length);
    for (const klassen of [['rolle', 'fehlt'], ['rolle', 'knapp'], ['rolle', 'unklar']]) {
      const aus = s.filter((r) => /display:none/.test(r.dekl) && r.selektoren.some((x) => trifft(x, klassen)));
      assert.deepStrictEqual(aus.map((r) => r.selektoren.join()), [], `${p}: .${klassen.join('.')} wird nicht ausgeblendet`);
      assert.ok(s.some((r) => /display:block; white-space:nowrap/.test(r.dekl) && r.selektoren.some((x) => trifft(x, klassen))), `${p}: .${klassen.join('.')} einzeilig`);
    }
    assert.ok(s.some((r) => r.selektoren.includes(`${p} .dk .st > .fortschritt-zeile`) && /flex:1 1 100%;/.test(r.dekl)), `${p}: Balken in eigener Zeile`);
  }
  // Liste: Teilname mit dem meisten Platz, Restzeit ohne Uhrzeit (wie am Handy) in fester Breite – Balken
  // und Zeit stehen in allen Zeilen untereinander; „nicht erfasst" bleibt wie in 0.5 aus
  assert.ok(html.includes(':root[data-ansicht="liste"] #uebersicht .dk .st { flex:1 1 420px; background:none; padding:0; align-items:center;\n'
    + '    grid-template-columns:minmax(160px, 1.6fr) minmax(90px, 1fr) 10.5em; column-gap:18px; }'));
  assert.ok(html.includes(':root[data-ansicht="liste"] #uebersicht .dk .zeit .ende { display:none; }'));
  // Liste: Name vorn, Temperaturen nur bei Abweichung (eigene Zeile), Hinweis „nicht im Katalog" sichtbar
  assert.ok(html.includes(':root[data-ansicht="liste"] #uebersicht .dk-kopf .k-name { order:-1;'));
  assert.ok(html.includes(':root[data-ansicht="liste"] #uebersicht .dk .temp.im-soll, :root[data-ansicht="liste"] #uebersicht .dk .temp.t-kammer { display:none; }'));
  assert.ok(html.includes(':root[data-ansicht="liste"] #uebersicht .dk .datei.katalog-fehlt { display:block;'));
  // Chips mit 0: leise Schrift statt halber Deckkraft (Text 5,4:1), nur der Punkt blass, ohne Fläche
  assert.ok(html.includes('.chip.null { opacity:1; color:var(--leise); background:transparent; box-shadow:none; }') && html.includes('.chip.null i { opacity:.5; }'));
  assert.ok(!/\.chip\.null \{ opacity:\.5; \}/.test(html));
});

test('Drucker-Seite escapt Namen und Teile in Kopf, Karte und Suchtext', () => {
  const boese = eintrag('druckt', { restMin: 5, datei: '<img src=x>.3mf' }, { id: 'x', name: '<script>alert(1)</script>' },
    { teil: { name: '"><svg onload=1>', stueck: 1 } });
  const fake = new FakeManager([boese]);
  kachelDaten.erstellen({ manager: fake }).anreichern = (e) => e; // Teil wie angereichert durchreichen (ohne Datenbank)
  const html = seiteUebersicht(fake, { jetzt: JETZT });
  assert.ok(html.includes('&quot;&gt;&lt;svg onload=1&gt;'), 'Teil sichtbar, aber escapt');
  assert.ok(!/<script>alert|<svg onload|<img src=x/.test(html.replace(/<script type="application\/json"[^>]*>[\s\S]*?<\/script>/g, '')));
  assert.ok(html.includes('Nächster fertig: <b>&lt;script&gt;alert(1)&lt;/script&gt;</b>'));
  assert.ok(html.includes('data-name="&lt;script&gt;alert(1)&lt;/script&gt;"'));
});

test('Detailseite: Kopf mit Modell und denselben Kapseln (ohne Kamera), Kamera-Karte unverändert, Teil-Bilder in „Letzte Drucke"', () => {
  const db = testDb();
  const katalog = katalogSeeden(db);
  const manager = managerOhneAdapter(db);
  manager.zustandEmpfangen('p2s-1', zustand('p2s-1', 'druckt', { restMin: 30, prozent: 20, datei: 'Schiene_1x_PETG.gcode.3mf' }));
  db.prepare('UPDATE druckdatei SET bild_stand = ? WHERE id = ?').run('5', katalog.dateien.schiene);
  const job = db.prepare(`INSERT INTO job (drucker_id, fingerabdruck, datei, start, ende, ergebnis, druckdatei_id, geprueft)
    VALUES ('p2s-1', ?, ?, ?, ?, 'fertig', ?, 1)`);
  job.run('a', 'Schiene_1x_PETG.gcode.3mf', JETZT - 300 * MIN, JETZT - 200 * MIN, katalog.dateien.schiene);
  job.run('b', 'Ohne.3mf', JETZT - 100 * MIN, JETZT - 50 * MIN, null);
  const html = druckerSeite.seiteDrucker({ db, manager, config: {} }, 'p2s-1', { jetzt: JETZT });
  assert.ok(html.includes(`<h1 class="sk-titel">${symbol('modellBox', { groesse: 28 })}<span>P2S-1</span></h1>`));
  assert.match(html, /<a class="sk-zurueck" href="\/"><svg[^>]*>[\s\S]*?<\/svg>Drucker<\/a>/);
  const kopf = html.slice(html.indexOf('<span class="pills" id="kopf-pills-p2s-1">'));
  assert.deepStrictEqual(kapseln(kopf.slice(0, kopf.indexOf('</div>'))), [['ok', 'Verbunden'], ['ok', 'Keine Fehler']]);
  assert.ok(html.includes('<span class="dt-modell">P2S</span>'));
  assert.ok(html.includes('.dt-kopfzeile .kamera-pill { display:none; }'), 'Kamera-Kapsel aus den Live-Fragmenten bleibt im Kopf aus');
  // Kamera-Karte: Standbild, Live, Freigeben wie bisher
  assert.ok(html.includes('<img class="kamera kamera-gross" id="live" data-live="p2s-1" alt="Kamera P2S-1">'));
  assert.ok(html.includes('data-aktion="live-an"') && html.includes('action="/kamera/p2s-1/freigeben"'));
  assert.ok(html.includes('<div class="hinweis kamera-grund" id="kamera-grund" role="status" hidden></div>'), 'Platz für den Grund ohne Bild');
  // Teil-Bild aus dem Katalog, sonst ein leeres Feld (Zeilen fluchten); Start kurz („heute 05:00")
  assert.ok(html.includes(`<img class="ld-bild" src="/bilder/druckdatei/${katalog.dateien.schiene}.png?v=5" alt="" width="40" height="40" loading="lazy">`));
  assert.ok(html.includes('<span class="ld-bild" aria-hidden="true"></span>'));
  assert.ok(html.includes('<td class="l zeit-zelle" data-label="Start">heute 05:00</td>'));
  // zwei Spalten: links Kamera und Live-Werte, rechts Karte und Verlauf
  const links = html.indexOf('<div class="detail-spalte">');
  const rechts = html.indexOf('<div class="detail-spalte">', links + 1);
  assert.ok(links > 0 && rechts > links);
  assert.ok(html.indexOf('id="live"') < rechts && html.indexOf('data-werte="p2s-1"') < rechts, 'links');
  assert.ok(html.indexOf('id="k-p2s-1"') > rechts && html.indexOf('Letzte Drucke') > rechts && html.indexOf('Ereignisse') > rechts, 'rechts');
  const ender = druckerSeite.seiteDrucker({ db, manager, config: {} }, 'e5m-1', { jetzt: JETZT });
  assert.ok(ender.includes('Keine Kamera eingerichtet.') && ender.includes(symbol('modellPortal', { groesse: 28 })));
});

// ---- /static/thema.js: Ansicht und Größe vor dem ersten Zeichnen ----
const THEMA_JS = fs.readFileSync(path.join(__dirname, '..', 'src', 'web', 'public', 'thema.js'), 'utf8');
function themaLaufen(speicher, { wirft = false } = {}) {
  const attribute = {};
  const localStorage = { getItem: (k) => { if (wirft) throw new Error('gesperrt'); return k in speicher ? speicher[k] : null; } };
  vm.runInNewContext(THEMA_JS, { window: { localStorage }, document: { documentElement: { setAttribute: (k, v) => { attribute[k] = v; } } } });
  return attribute;
}

test('thema.js: Kartengröße und Liste vor dem Zeichnen; alte Wahl Kacheln → M, Kompakt/„Kameras aus" → S, Liste → Liste', () => {
  assert.deepStrictEqual(themaLaufen({}), {}, 'keine Wahl: Handy S, sonst M (per CSS)');
  assert.deepStrictEqual(themaLaufen({ 'hexfarm.ansicht': 'kacheln' }), { 'data-groesse': 'm' });
  assert.deepStrictEqual(themaLaufen({ 'hexfarm.ansicht': 'kompakt' }), { 'data-groesse': 's' });
  assert.deepStrictEqual(themaLaufen({ 'hexfarm.kameras': 'aus' }), { 'data-groesse': 's' });
  assert.deepStrictEqual(themaLaufen({ 'hexfarm.ansicht': 'liste' }), { 'data-ansicht': 'liste' });
  assert.deepStrictEqual(themaLaufen({ 'hexfarm.ansicht': 'karten', 'hexfarm.groesse': 'l' }), { 'data-groesse': 'l' });
  assert.deepStrictEqual(themaLaufen({ 'hexfarm.ansicht': 'liste', 'hexfarm.groesse': 'm' }), { 'data-ansicht': 'liste', 'data-groesse': 'm' });
  assert.deepStrictEqual(themaLaufen({ 'hexfarm.ansicht': 'kacheln', 'hexfarm.groesse': 's' }), { 'data-groesse': 's' }, 'neue Wahl vor der alten');
  assert.deepStrictEqual(themaLaufen({ 'hexfarm.groesse': '"><b', 'hexfarm.ansicht': 'x' }), {}, 'nur bekannte Werte');
  assert.deepStrictEqual(themaLaufen({ 'hexfarm.thema': 'dunkel', 'hexfarm.leiste': 'schmal' }), { 'data-thema': 'dunkel', 'data-leiste': 'schmal' });
  assert.deepStrictEqual(themaLaufen({ 'hexfarm.ansicht': 'kacheln' }, { wirft: true }), {}, 'Speicher gesperrt: kein Fehler');
});
