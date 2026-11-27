// Filament, Protokoll und Druckplan (0.6): Kennzahlen, Zahlen-Streifen, Filterleiste, Teil-Bilder aus
// derselben Abfrage, Ergebnis/Stufe/Status als getönte Kapseln, Karten für „Rollen in den Druckern" und
// „Freie Drucker", leere Zustände – alles escapt; Kapsel-Töne wirken (CSS-Reihenfolge).
process.env.TZ = 'Europe/Berlin';
const test = require('node:test');
const assert = require('node:assert');
const { testDb, stillesLog } = require('./helfer/testDb');
const spulen = require('../src/filament/spulen');
const { seiteFilament, kennzahlen } = require('../src/web/seiten/filament');
const { seiteProtokoll } = require('../src/web/seiten/protokoll');
const { seiteDruckplan } = require('../src/web/seiten/druckplan');
const { CSS } = require('../src/web/rahmen');

const TAG = 86400000;
const STUNDE = 3600000;
const BOESE = '<img src=x onerror=alert(1)>';

// ein Symbol (<svg>…</svg>), ohne über sein Ende hinaus zu greifen
const SVG = '<svg[^>]*>(?:(?!</svg>)[\\s\\S])*</svg>';
// Kennzahl → { ton, wert, unter } (Aufbau l/w/u wie die Statistik-Kacheln)
const kpi = (html, label) => {
  const m = new RegExp(`<span class="kpi-sym ton-(\\w+)">${SVG}</span><div class="kpi-text"><div class="l">${label}</div>`
    + '<div class="w">([^<]*)</div>(?:<div class="u">([^<]*)</div>)?').exec(html);
  return m ? { ton: m[1], wert: m[2], unter: m[3] } : null;
};
// Zahlen-Streifen → { Wort: { zahl, ton, href } }
const streifen = (html) => Object.fromEntries([...html.matchAll(new RegExp(
  `<(?:div|a) class="zf-teil(?: zf-(\\w+))?"(?: href="([^"]*)")?>(?:${SVG})?<b>([^<]*)</b> <span class="zf-text">([^<]*)</span>`, 'g',
))].map((m) => [m[4], { zahl: m[3], ton: m[1] || '', href: m[2] || '' }]));
// Kapseln einer Stelle → [[Ton, Wort], …]
const kapseln = (html) => [...html.matchAll(new RegExp(`<span class="pill ton-(\\w+)[^"]*"[^>]*>(?:${SVG})?<span>([^<]*)</span></span>`, 'g'))]
  .map((m) => [m[1], m[2]]);

// ---------------------------------------------------------------- Filament

const LISTE = [
  { drucker: { id: 'p2s-1', name: 'P2S-1', modell: 'P2S' }, zustand: { slots: [{ slot: 'ext', material: 'PETG', farbe: '#00FF00' }] } },
  { drucker: { id: 'a1-1', name: 'A1 PrintFlow', modell: 'A1', printflow: 1 }, zustand: { slots: [{ slot: 'ext', material: 'PLA' }] } },
  { drucker: { id: 'e5m-1', name: 'Ender-5 Max', modell: 'ENDER5MAX' }, zustand: { slots: [] } },
];

// 2 PETG-Rollen à 5 kg (eine in P2S-1, eine im Lager), 1 PLA-Rolle im A1 mit 80 g Rest;
// 14 Drucke à 700 g PETG in den letzten 14 Tagen → 700 g je Tag (ein älterer Druck macht das Fenster voll 14 Tage)
function filamentDb(jetzt) {
  const db = testDb();
  spulen.anlegen(db, { material: 'PETG', marke: 'Marke', farbe: 'Schwarz', farbe_hex: '#1c1c1c', drucker_id: 'p2s-1', slot: 'ext' }, jetzt - 20 * TAG);
  spulen.anlegen(db, { material: 'PETG', marke: 'Marke', farbe: 'Schwarz', farbe_hex: '#1c1c1c' }, jetzt - 20 * TAG);
  const pla = spulen.anlegen(db, { material: 'PLA', netto_g: 1000, drucker_id: 'a1-1', slot: 'ext' }, jetzt - 20 * TAG);
  db.prepare("INSERT INTO spulenbuchung (spule_id, zeit, gramm, grund) VALUES (?, 0, -920, 'korrektur')").run(pla);
  const ein = db.prepare("INSERT INTO job (drucker_id, fingerabdruck, start, ende, ergebnis, gramm_ist) VALUES ('p2s-1', ?, ?, ?, 'fertig', 700)");
  for (let i = 1; i <= 14; i += 1) ein.run(`v${i}`, jetzt - (i - 0.5) * TAG - STUNDE, jetzt - (i - 0.5) * TAG);
  ein.run('alt', jetzt - 30 * TAG - STUNDE, jetzt - 30 * TAG);
  return db;
}

test('Filament: Kennzahlen aus dem, was die Seite lädt – Bestand, Verbrauch, Reichweite (gelb ≤ Lieferzeit + Puffer), Rollen, fast leer', () => {
  const jetzt = Date.now();
  const db = filamentDb(jetzt);
  const html = seiteFilament({ db, manager: { liste: () => LISTE } });
  assert.match(html, /<div class="kpi-reihe" role="group" aria-label="Filament in Zahlen">/);
  assert.deepStrictEqual(kpi(html, 'Bestand gesamt'), { ton: 'gold', wert: '10,1 kg', unter: '3 Rollen · 1 im Lager' });
  assert.deepStrictEqual(kpi(html, 'Verbrauch je Tag'), { ton: 'info', wert: '700 g', unter: 'Schnitt der letzten 14 Tage' });
  // 10 kg PETG / 700 g je Tag = 14,3 Tage – weit unter Lieferzeit 98 + Puffer 14
  assert.deepStrictEqual(kpi(html, 'Reichweite'), { ton: 'warn', wert: '14 Tage', unter: 'nachbestellen – Lieferzeit + Puffer: 112 Tage' });
  assert.deepStrictEqual(kpi(html, 'Rollen in Druckern'), { ton: 'neutral', wert: '2', unter: '1 Drucker ohne Rolle' });
  assert.deepStrictEqual(kpi(html, 'Knapp / leer'), { ton: 'warn', wert: '1', unter: 'Rolle fast leer – neue bereitlegen' });
  // die Seite zählt fast leere Rollen genauso wie die Warnungen darunter
  assert.strictEqual(spulen.warnungen(db).filter((w) => w.art === 'spule').length, 1);
});

test('Filament: Kennzahlen ohne Daten, mit genug Vorrat und mit mehreren Materialien', () => {
  const leer = kennzahlen({});
  assert.deepStrictEqual(leer, {
    bestand_g: 0, rollen: 0, imLager: 0, verbrauch_g: null, materialien: 0, reichweite: null, imDrucker: 0, drucker: 0, ohneRolle: 0, fastLeer: 0,
  });
  const html = seiteFilament({ db: testDb(), manager: null });
  assert.deepStrictEqual(kpi(html, 'Verbrauch je Tag'), { ton: 'info', wert: '–', unter: 'noch keine Drucke mit Gramm' });
  assert.deepStrictEqual(kpi(html, 'Reichweite'), { ton: 'neutral', wert: '–', unter: 'ohne Verbrauch keine Schätzung' });
  assert.deepStrictEqual(kpi(html, 'Rollen in Druckern'), { ton: 'neutral', wert: '0', unter: 'keine Drucker angelegt' });
  assert.deepStrictEqual(kpi(html, 'Knapp / leer'), { ton: 'ok', wert: '0', unter: 'keine Rolle fast leer' });
  // ohne Rolle und ohne Mindestmenge: Karte „Material" im Muster „leer" statt einer Tabelle ohne Zeilen
  assert.ok(html.includes('<th>Material</th>'), 'PETG hat eine Mindestmenge – die Zeile bleibt');
  const ohneMindest = testDb();
  ohneMindest.prepare('UPDATE material SET mindest_kg = 0').run();
  const leerHtml = seiteFilament({ db: ohneMindest, manager: null });
  assert.match(leerHtml, new RegExp('<section class="abschnitt" id="material"><div class="ab-kopf"><h2>Material</h2></div>'
    + `<div class="leerstand">${SVG}<p>Keine Rolle im Bestand – neue Rollen kommen über den Wareneingang dazu\\.</p></div></section>`));
  assert.ok(!leerHtml.includes('<th>Material</th>'));
  // genug Vorrat: grün; das knappste von zwei Materialien zählt und wird genannt
  const summen = [
    { code: 'PETG', verbrauch_tag_g: 100, reichweite_tage: 300.7 },
    { code: 'PLA', verbrauch_tag_g: 50, reichweite_tage: 150.2 },
  ];
  const k = kennzahlen({ summen, grenze: 112, druckerListe: [{ drucker: { id: 'p2s-1' } }], aktive: [{ rest_g: 1, drucker_id: 'p2s-1' }] });
  assert.deepStrictEqual([k.verbrauch_g, k.materialien, k.reichweite, k.ohneRolle], [150, 2, { tage: 150, material: 'PLA', knapp: false, mit: null, luecke: 0 }, 0]);
  const genau = kennzahlen({ summen: [{ code: 'PETG', verbrauch_tag_g: 1, reichweite_tage: 112 }], grenze: 112 });
  assert.strictEqual(genau.reichweite.knapp, true, 'genau Lieferzeit + Puffer: schon gelb');
});

test('Filament: Rollen in den Druckern als Karten – Rolle wie auf der Drucker-Karte, Farbe geprüft, Wechsel-Formular unverändert', () => {
  const jetzt = Date.now();
  const db = filamentDb(jetzt);
  const ams = { drucker: { id: 'x1-1', name: BOESE, modell: 'X1C' }, zustand: { slots: [{ slot: 'A1', material: 'PLA', farbe: 'red;background:url(x)' }, { slot: 'A2', material: 'PETG' }] } };
  const html = seiteFilament({ db, manager: { liste: () => [...LISTE, ams] } });
  const karten = (/<div class="rollen-raster">([\s\S]*?)<\/div><\/section>/.exec(html) || [])[1] || '';
  assert.strictEqual((karten.match(/<article class="rollen-karte">/g) || []).length, 4, 'eine Karte je Drucker');
  const karte = (name) => (karten.split('<article class="rollen-karte">').find((k) => k.includes(`>${name}</a>`)) || '');
  // P2S-1: Name führt zur Detailseite, Modell daneben; Farbe aus der Datenbank (nicht die des Druckers), Rest mit Balken
  const p2s = karte('P2S-1');
  assert.ok(p2s.includes('<a class="rk-name" href="/drucker/p2s-1">P2S-1</a><span class="rk-modell">P2S</span>'));
  assert.ok(p2s.includes('<i class="rz-farbe" style="background:#1C1C1C"></i><span class="rz-name"><b>PETG</b> Marke · Schwarz <span class="rz-id">#1</span></span>'
    + '<span class="rz-rest"><b>5,0 kg</b> · 100 %</span><span class="rz-balken"><i style="width:100%"></i></span>'));
  assert.ok(p2s.includes('action="/filament/drucker/p2s-1/wechseln" class="wechsel"') && p2s.includes('<button class="klein aus" type="submit">Rolle leer → neue einsetzen</button>'));
  // A1: Modell mit PrintFlow; fast leer → Knopf gold; Ender ohne Rolle: gestrichelter Kreis, Modell lesbar
  assert.ok(karte('A1 PrintFlow').includes('<span class="rk-modell">A1 · PrintFlow</span>'));
  assert.ok(karte('A1 PrintFlow').includes('<b>8 %</b>') === false && karte('A1 PrintFlow').includes('<b>80 g</b> · 8 %'));
  assert.ok(karte('A1 PrintFlow').includes('<button class="klein gold" type="submit" disabled title="keine Rolle im Lager">Rolle leer → neue einsetzen</button>'),
    'fällig (gold), aber keine PLA-Rolle im Lager → gesperrt');
  const ender = karte('Ender-5 Max');
  assert.ok(ender.includes('<span class="rk-modell">Ender-5 Max</span>') && ender.includes('<i class="rz-farbe ohne"></i><span class="rz-name">keine Rolle zugeordnet</span>'));
  assert.ok(ender.includes('Rolle aus dem Lager einsetzen</button>'));
  // AMS (nur wenn gemeldet): Fach als kleines Schild, ungültige Druckerfarbe nie ins style-Attribut
  const x1 = karten.split('<article class="rollen-karte">').find((k) => k.includes('/drucker/x1-1')) || '';
  assert.ok(x1.includes('<span class="rz-slot">A1</span><b>PLA</b> · keine Rolle zugeordnet') && x1.includes('<span class="rz-slot">A2</span>'));
  assert.ok(!html.includes('url(x)') && !html.includes(BOESE) && x1.includes('&lt;img src=x onerror=alert(1)&gt;'));
  // Kopf: goldener Knopf „Wareneingang" springt zum Formular
  assert.ok(html.includes('<a class="knopf klein gold" href="#wareneingang">') && html.includes('<section class="abschnitt" id="wareneingang">'));
});

// ---------------------------------------------------------------- Protokoll

const JETZT = Date.UTC(2026, 9, 13, 10, 0); // 12:00 MESZ

function protokollDb() {
  const db = testDb();
  const mitBild = Number(db.prepare("INSERT INTO druckdatei (name, muster, bild_stand) VALUES ('Tasse', 'tasse', 1700000000123)").run().lastInsertRowid);
  const ohneBild = Number(db.prepare("INSERT INTO druckdatei (name, muster) VALUES ('Deckel', 'deckel')").run().lastInsertRowid);
  const einf = db.prepare(`INSERT INTO job (drucker_id, fingerabdruck, datei, start, ende, ergebnis, geprueft, druckdatei_id)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)`);
  einf.run('p2s-1', 'f1', 'Tasse.3mf', JETZT - 3 * STUNDE, JETZT - 2 * STUNDE, 'fertig', 1, mitBild);
  einf.run('p2s-1', 'f2', 'Unbekannt.3mf', JETZT - 5 * STUNDE, JETZT - 4 * STUNDE, 'fehlgeschlagen', 0, null);
  einf.run('a1-1', 'f3', 'Deckel.3mf', JETZT - 26 * STUNDE, JETZT - 25 * STUNDE, 'abgebrochen', 1, ohneBild);
  einf.run('a1-1', 'f4', 'Tasse.3mf', JETZT - STUNDE, null, 'laeuft', 1, mitBild);
  einf.run('e5m-1', 'f5', 'Deckel.3mf', JETZT - 6 * STUNDE, JETZT - 5.5 * STUNDE, 'unbekannt', 0, ohneBild);
  return { db, mitBild, ohneBild, ctx: { db, config: { ZEITZONE: 'Europe/Berlin' } } };
}

test('Protokoll: Zahlen-Streifen – Drucke über den ganzen Filter; „bitte prüfen" filtert, „nicht zugeordnet" springt zum Abschnitt', () => {
  const { ctx } = protokollDb();
  let html = seiteProtokoll(ctx, { tage: '30' }, { jetzt: JETZT });
  assert.match(html, /<div class="zusammenfassung" role="group" aria-label="Protokoll in Zahlen">/);
  assert.deepStrictEqual(streifen(html), {
    Drucke: { zahl: '5', ton: '', href: '' },
    fertig: { zahl: '1', ton: 'ok', href: '' },
    'fehlgeschlagen / abgebrochen': { zahl: '2', ton: 'fehler', href: '' },
    'bitte prüfen': { zahl: '2', ton: 'warn', href: '/protokoll?tage=30&amp;pruefen=1' },
    'nicht zugeordnet': { zahl: '1', ton: 'info', href: '#zuordnen' },
  });
  // im Filter „bitte prüfen" und für einen Drucker: Zahlen nur darüber, kein Link auf den Filter, in dem man schon ist
  html = seiteProtokoll(ctx, { tage: '30', pruefen: '1', drucker: 'p2s-1' }, { jetzt: JETZT });
  assert.deepStrictEqual(streifen(html), {
    Druck: { zahl: '1', ton: '', href: '' },
    fertig: { zahl: '0', ton: 'ok', href: '' },
    'fehlgeschlagen / abgebrochen': { zahl: '1', ton: 'fehler', href: '' },
    'bitte prüfen': { zahl: '1', ton: 'warn', href: '' },
    'nicht zugeordnet': { zahl: '1', ton: 'info', href: '#zuordnen' },
  });
  assert.ok(html.includes('<h2>Bitte prüfen</h2>'), 'Karte heißt wie der Filter');
  // 7 Tage: der abgebrochene Druck von gestern zählt mit, nichts zugeordnet fehlt → kein Link
  const { db, ctx: c2 } = protokollDb();
  db.prepare('UPDATE job SET druckdatei_id = 1 WHERE druckdatei_id IS NULL').run();
  assert.deepStrictEqual(streifen(seiteProtokoll(c2, {}, { jetzt: JETZT }))['nicht zugeordnet'], { zahl: '0', ton: 'info', href: '' });
});

// Tabellenzeilen (eine je Druck) und die Abzeichen-Zahl „bitte prüfen" im laufenden HEX-FARM (zählt im Hintergrund)
const protokollZeilen = (html) => (html.match(/<tr class="[^"]*">\s*<td class="pb-zelle">/g) || []).length;
async function abzeichenPruefen(db) {
  const abzeichen = require('../src/web/abzeichen');
  const ctx = { db, manager: { liste: () => [] }, dienste: {} };
  abzeichen.leiste(ctx); // stößt das Zählen an
  await new Promise((ok) => setImmediate(ok));
  return abzeichen.leiste(ctx).abzeichen.protokoll;
}

test('Protokoll: „bitte prüfen" zählt überall gleich – Abzeichen, Streifen, Liste ?pruefen=1 und Statistik, auch ältere als der Zeitraum', async () => {
  const { db, ctx } = protokollDb();
  const einf = db.prepare(`INSERT INTO job (drucker_id, fingerabdruck, datei, start, ende, ergebnis, geprueft, druckdatei_id)
    VALUES (?, ?, ?, ?, ?, ?, 0, ?)`);
  einf.run('p2s-1', 'alt-40', 'Alt.3mf', JETZT - 40 * TAG, JETZT - 40 * TAG + STUNDE, 'unbekannt', null); // älter als 30 Tage
  einf.run('a1-1', 'alt-200', 'Uralt.3mf', JETZT - 200 * TAG, JETZT - 200 * TAG + STUNDE, 'fertig', 1); // älter als 90 Tage
  // laufend und ungeprüft (z. B. nach Stromausfall fortgesetzt): lässt sich noch nicht bestätigen – zählt nirgends mit
  db.prepare("UPDATE job SET geprueft = 0 WHERE fingerabdruck = 'f4'").run();
  const offen = 4; // f2, f5 (heute), alt-40, alt-200

  assert.strictEqual(await abzeichenPruefen(db), offen, 'Abzeichen PROTOKOLL');
  const { berechnen } = require('../src/statistik/kennzahlen');
  assert.strictEqual(berechnen(db, { tage: 7, jetzt: JETZT }).pruefen, offen, 'Statistik („… warten auf Bestätigung → Protokoll")');
  // Streifen: in jedem Zeitraum dieselbe Zahl, der Tipp führt in die Liste
  for (const tage of ['7', '30', '90']) {
    const z = streifen(seiteProtokoll(ctx, { tage }, { jetzt: JETZT }))['bitte prüfen'];
    assert.deepStrictEqual(z, { zahl: String(offen), ton: 'warn', href: `/protokoll?${tage === '7' ? '' : `tage=${tage}&amp;`}pruefen=1` }, tage);
  }
  // Liste ?pruefen=1 (auch aus 7 Tagen heraus): genau diese Drucke, ältere eingeschlossen, ohne den laufenden
  for (const q of [{ pruefen: '1' }, { pruefen: '1', tage: '30' }]) {
    const html = seiteProtokoll(ctx, q, { jetzt: JETZT });
    assert.strictEqual(protokollZeilen(html), offen, JSON.stringify(q));
    assert.ok(html.includes('Alt.<wbr>3mf') && html.includes('Uralt.<wbr>3mf'), 'ältere Drucke stehen in der Liste');
    const s = streifen(html);
    assert.deepStrictEqual([s.Drucke.zahl, s['bitte prüfen'].zahl], [String(offen), String(offen)]);
  }
  // mit Drucker-Filter: nur dessen offene – Streifen und Liste gleich
  const p2s = seiteProtokoll(ctx, { drucker: 'p2s-1', pruefen: '1' }, { jetzt: JETZT });
  assert.strictEqual(protokollZeilen(p2s), 2);
  assert.strictEqual(streifen(seiteProtokoll(ctx, { drucker: 'p2s-1' }, { jetzt: JETZT }))['bitte prüfen'].zahl, '2');
  // nichts mehr offen: leerer Zustand statt „Keine Drucke im gewählten Zeitraum"
  db.prepare("UPDATE job SET geprueft = 1 WHERE ergebnis != 'laeuft'").run();
  assert.ok(seiteProtokoll(ctx, { pruefen: '1' }, { jetzt: JETZT }).includes('<p>Nichts zu prüfen – alle Drucke sind bestätigt.</p>'));
});

test('Protokoll: „nicht zugeordnet" im Streifen = die Menge im Abschnitt #zuordnen (90 Tage, alle Drucker)', () => {
  const { db, ctx } = protokollDb();
  const einf = db.prepare(`INSERT INTO job (drucker_id, fingerabdruck, datei, start, ende, ergebnis, geprueft)
    VALUES (?, ?, ?, ?, ?, 'fertig', 1)`);
  einf.run('a1-1', 'z-20', 'Zwanzig.3mf', JETZT - 20 * TAG, JETZT - 20 * TAG + STUNDE); // im Abschnitt, nicht in 7 Tagen
  einf.run('a1-1', 'z-100', 'Hundert.3mf', JETZT - 100 * TAG, JETZT - 100 * TAG + STUNDE); // älter als 90 Tage: nirgends
  const abschnitt = (html) => (/<section class="abschnitt" id="zuordnen">[\s\S]*?<\/section>/.exec(html) || [''])[0];
  const imAbschnitt = (html) => [...abschnitt(html).matchAll(/<span class="klein">(\d+) Drucke?/g)].reduce((s, m) => s + Number(m[1]), 0);
  for (const q of [{}, { tage: '90' }, { drucker: 'p2s-1' }]) {
    const html = seiteProtokoll(ctx, q, { jetzt: JETZT });
    assert.strictEqual(imAbschnitt(html), 2, JSON.stringify(q)); // Unbekannt.3mf (heute) + Zwanzig.3mf
    assert.deepStrictEqual(streifen(html)['nicht zugeordnet'], { zahl: '2', ton: 'info', href: '#zuordnen' }, JSON.stringify(q));
  }
  assert.ok(seiteProtokoll(ctx, {}, { jetzt: JETZT }).includes('Drucke der letzten 90 Tage auf allen Druckern ohne Druckdatei'));
  assert.ok(!seiteProtokoll(ctx, {}, { jetzt: JETZT }).includes('Hier stehen die neuesten'), 'alle gezeigt: kein Hinweis');
  // mehr als die Karte zeigt (300 Drucke): der Streifen zählt alle, die Karte sagt, wie viele davon sie zeigt
  const viele = db.prepare(`INSERT INTO job (drucker_id, fingerabdruck, datei, start, ende, ergebnis, geprueft)
    VALUES ('p2s-1', ?, ?, ?, ?, 'fertig', 1)`);
  for (let i = 0; i < 320; i += 1) viele.run(`v-${i}`, `Viele_${i % 7}.3mf`, JETZT - (i + 10) * 60000, JETZT - (i + 5) * 60000);
  const html = seiteProtokoll(ctx, {}, { jetzt: JETZT });
  assert.strictEqual(streifen(html)['nicht zugeordnet'].zahl, '322');
  assert.strictEqual(imAbschnitt(html), 300);
  assert.ok(html.includes('Hier stehen die neuesten 300 von 322 – nach dem Zuordnen rücken ältere nach.'));
});

test('Protokoll: Filterleiste ohne JavaScript – Zeitraum als Absende-Knöpfe, die Drucker und „bitte prüfen" mitnehmen', () => {
  const { ctx } = protokollDb();
  const leisteVon = (html) => (/<form method="get" action="\/protokoll" class="werkzeugleiste protokoll-filter">[\s\S]*?<\/form>/.exec(html) || [''])[0];
  const knoepfe = (leiste) => [...leiste.matchAll(/<button type="submit" name="tage" value="(\d+)" aria-pressed="(true|false)"( disabled title="[^"]+")?>(\d+) Tage<\/button>/g)]
    .map((m) => [m[1], m[2], Boolean(m[3]), m[4]]);
  // Zeitraum wählbar, der gewählte gedrückt
  let leiste = leisteVon(seiteProtokoll(ctx, { tage: '30', drucker: 'a1-1' }, { jetzt: JETZT }));
  assert.deepStrictEqual(knoepfe(leiste), [['7', 'false', false, '7'], ['30', 'true', false, '30'], ['90', 'false', false, '90']]);
  assert.ok(leiste.includes('<label class="wl-schalter"><input type="checkbox" name="pruefen" value="1"> nur „bitte prüfen"</label>'));
  // im Filter „bitte prüfen" gilt kein Zeitraum (alle offenen): Knöpfe gesperrt, keiner gedrückt; Haken weg und
  // „Filtern" führen zurück in den gemerkten Zeitraum
  const html = seiteProtokoll(ctx, { tage: '30', drucker: 'a1-1', pruefen: '1' }, { jetzt: JETZT });
  leiste = leisteVon(html);
  assert.ok(leiste.includes('<select name="drucker" aria-label="Drucker"><option value="">Alle Drucker</option>'));
  assert.ok(leiste.includes('<option value="a1-1" selected>A1 PrintFlow</option>'));
  assert.deepStrictEqual(knoepfe(leiste), [['7', 'false', true, '7'], ['30', 'false', true, '30'], ['90', 'false', true, '90']]);
  assert.ok(leiste.includes('<div class="segment" role="group" aria-label="Zeitraum">'));
  assert.ok(leiste.includes('<label class="wl-schalter"><input type="checkbox" name="pruefen" value="1" checked> nur „bitte prüfen"</label>'));
  assert.ok(leiste.includes('<button class="klein haupt" type="submit" name="tage" value="30">Filtern</button>'), '„Filtern" behält den Zeitraum');
  assert.ok(!leiste.includes('type="hidden"'), 'kein zweites Feld „tage" neben den Knöpfen');
  assert.ok(html.includes('<div class="ab-aktionen"><span class="klein">alle Zeiträume</span></div>'), 'die Liste sagt es auch');
});

test('Protokoll: Teil-Bild je Zeile aus derselben Abfrage (gleich viele Abfragen bei 1 und 40 Bildern), Ergebnis als Kapsel, kurze Zeiten', () => {
  const { db, ctx, mitBild } = protokollDb();
  const html = seiteProtokoll(ctx, { tage: '30' }, { jetzt: JETZT });
  const zeilen = html.match(/<tr class="[^"]*">[\s\S]*?<\/tr>/g) || [];
  const zeile = (fp) => zeilen.find((z) => z.includes(`/protokoll/${db.prepare('SELECT id FROM job WHERE fingerabdruck = ?').get(fp).id}/`)) || '';
  const BILD = `<td class="pb-zelle"><img class="pb-bild" src="/bilder/druckdatei/${mitBild}.png?v=1700000000123" alt="" width="40" height="40" loading="lazy" decoding="async"></td>`;
  const OHNE = '<td class="pb-zelle"><span class="pb-bild pb-ohne" aria-hidden="true"></span></td>';
  assert.ok(zeile('f1').includes(BILD) && zeile('f4').includes(BILD), 'Druckdatei mit Bild (auch laufend)');
  assert.ok(zeile('f2').includes(OHNE) && zeile('f3').includes(OHNE), 'nicht zugeordnet bzw. Druckdatei ohne Bild: leeres Feld');
  // Ergebnis: Ton und Wort, dazu „bitte prüfen"
  const erg = (fp) => kapseln((/data-label="Ergebnis">([\s\S]*?)<\/td>/.exec(zeile(fp)) || ['', ''])[1]);
  assert.deepStrictEqual(erg('f1'), [['ok', 'fertig']]);
  assert.deepStrictEqual(erg('f2'), [['fehler', 'fehlgeschlagen'], ['warn', 'bitte prüfen']]);
  assert.deepStrictEqual(erg('f3'), [['fehler', 'abgebrochen']]);
  assert.deepStrictEqual(erg('f4'), [['info', 'läuft']]);
  assert.deepStrictEqual(erg('f5'), [['neutral', 'unbekannt'], ['warn', 'bitte prüfen']]);
  // Zeiten kurz („heute", „gestern"), voll im Tooltip; laufend ohne Ende
  // Tag und Uhrzeit je ein span: am Desktop untereinander (schmale Spalte), am Handy in einer Zeile
  assert.ok(zeile('f1').includes('<td class="l" data-label="Start"><time datetime="2026-10-13T07:00:00.000Z" title="13.10.2026, 09:00">'
    + '<span>heute</span> <span>09:00</span></time></td>'));
  assert.ok(zeile('f3').includes('title="12.10.2026, 10:00"><span>gestern</span> <span>10:00</span></time>'));
  assert.match(html, /@media \(min-width:761px\) \{[^}]*\}\s*\.protokoll-tabelle time > span \{ display:block; \}/);
  // aufgeklappte Formulare: Felder so breit wie das Formular (die längste Druckdatei macht die Spalte nicht breit)
  assert.ok(zeile('f2').includes(`action="/protokoll/${db.prepare('SELECT id FROM job WHERE fingerabdruck = ?').get('f2').id}/korrigieren" class="pb-form"`));
  assert.match(html, /\.pb-form select, \.pb-form input:not\(\[type="checkbox"\]\) \{ width:100%; min-width:0; \}/);
  assert.ok(!html.includes('min-width:180px"'), 'keine Breite mehr im style-Attribut');
  assert.ok(zeile('f4').includes('<td class="l leer-zelle" data-label="Ende">–</td>'));
  // Zeilen-Zustand bleibt als Klasse (Streifen links), die Kapseln tragen die Farbe
  assert.ok(zeile('f2').startsWith('<tr class="pruefen fehler">') && zeile('f1').startsWith('<tr class="">'));

  // Abfragen beim Aufbau: 1 Zeile mit Bild und 40 Zeilen mit Bild → gleich viele
  const abfragen = (d, c) => {
    let n = 0;
    const prepare = d.prepare.bind(d);
    d.prepare = (...a) => { n += 1; return prepare(...a); };
    try { seiteProtokoll(c, { tage: '30' }, { jetzt: JETZT }); } finally { delete d.prepare; }
    return n;
  };
  const eine = testDb();
  const dd = Number(eine.prepare("INSERT INTO druckdatei (name, muster, bild_stand) VALUES ('Tasse', 'tasse', 5)").run().lastInsertRowid);
  const ein = eine.prepare(`INSERT INTO job (drucker_id, fingerabdruck, datei, start, ende, ergebnis, druckdatei_id)
    VALUES ('p2s-1', ?, 'Tasse.3mf', ?, ?, 'fertig', ?)`);
  ein.run('b1', JETZT - 2 * STUNDE, JETZT - STUNDE, dd);
  const c1 = { db: eine, config: {} };
  const n1 = abfragen(eine, c1);
  for (let i = 2; i <= 40; i += 1) ein.run(`b${i}`, JETZT - (i + 1) * STUNDE, JETZT - i * STUNDE, dd);
  const html40 = seiteProtokoll(c1, { tage: '30' }, { jetzt: JETZT });
  assert.strictEqual((html40.match(/<img class="pb-bild" src="\/bilder\/druckdatei\/\d+\.png\?v=5"/g) || []).length, 40);
  assert.strictEqual(abfragen(eine, c1), n1, 'keine Abfrage je Bild');
});

test('Protokoll: Seitenkopf, Karten mit Sprungmarken, leere Zustände, alles escapt', () => {
  const { db, ctx } = protokollDb();
  db.prepare('UPDATE job SET datei = ? WHERE fingerabdruck = ?').run(`${BOESE}.3mf`, 'f2');
  let html = seiteProtokoll(ctx, { tage: '30' }, { jetzt: JETZT });
  assert.ok(html.includes('<a class="knopf klein zweit" href="#nachtragen">') && html.includes('Druck nachtragen</a>'));
  for (const id of ['drucke', 'zuordnen', 'nachtragen']) assert.ok(html.includes(`<section class="abschnitt" id="${id}">`), id);
  assert.ok(!html.includes(BOESE) && html.includes('&lt;img src=x onerror=alert(1)&gt;.<wbr>3mf'));
  // Druck nachtragen: dieselben Felder wie bisher, Beschriftung über dem Feld
  const nach = (/<section class="abschnitt" id="nachtragen">[\s\S]*?<\/section>/.exec(html) || [''])[0];
  for (const feld of ['drucker_id', 'druckdatei_id', 'datei', 'start', 'ende', 'ergebnis', 'platten', 'gramm', 'notiz', 'zurueck']) {
    assert.ok(nach.includes(`name="${feld}"`), feld);
  }
  assert.ok(nach.includes('<form method="post" action="/protokoll/nachtragen" class="nachtragen">') && nach.includes('<button class="gold" type="submit">Nachtragen</button>'));
  // leer: Muster „leer" statt nackter Sätze
  html = seiteProtokoll({ db: testDb(), config: {} }, {}, { jetzt: JETZT });
  assert.match(html, /<div class="leerstand"><svg[^>]*>[\s\S]*?<\/svg><p>Keine Drucke im gewählten Zeitraum\.<\/p><\/div>/);
  assert.match(html, /<div class="leerstand"><svg[^>]*>[\s\S]*?<\/svg><p>Alle Drucke sind einer Druckdatei zugeordnet\.<\/p><\/div>/);
});

// ---------------------------------------------------------------- Druckplan

function planCtx({ freie = true } = {}) {
  const db = testDb({ drucker: [
    { id: 'p2s-1', name: 'P2S-1', modell: 'P2S', adapter: 'bambu', seriennummer: 'S1', kamera: 'keine', printflow: 0 },
    { id: 'p2s-2', name: 'P2S-2', modell: 'P2S', adapter: 'bambu', seriennummer: 'S2', kamera: 'keine', printflow: 0 },
    { id: 'x1-1', name: BOESE, modell: 'X1C', adapter: 'bambu', seriennummer: 'S3', kamera: 'keine', printflow: 0 },
  ] });
  const teil = db.prepare('INSERT INTO teil (name, material, mindestbestand, db_stueck) VALUES (?, ?, ?, ?)');
  const datei = db.prepare('INSERT INTO druckdatei (name, muster, platten, minuten_platte, gramm_platte, material) VALUES (?, ?, 1, ?, ?, ?)');
  const dt = db.prepare('INSERT INTO druckdatei_teil (druckdatei_id, teil_id, stueck_platte) VALUES (?, ?, 1)');
  const halter = teil.run('Halter', 'PETG', 0, 7.8).lastInsertRowid;
  const ring = teil.run('Ring', 'PETG', 6, 4.1).lastInsertRowid; // 6 Mindestbestand − 3 in Arbeit → 3 fehlen
  dt.run(datei.run('Halter', 'halter', 210, 120, 'PETG').lastInsertRowid, halter);
  const ringDatei = datei.run('Ring', 'ring', 168, 90, 'PETG').lastInsertRowid;
  dt.run(ringDatei, ring);
  db.prepare("INSERT INTO artikel (sku, titel, aktiv) VALUES ('SET-1', 'Satz', 1)").run();
  db.prepare("INSERT INTO artikel_teil (sku, teil_id, menge) VALUES ('SET-1', ?, 2)").run(halter);
  db.prepare("INSERT INTO bedarf_manuell (sku, menge, geaendert) VALUES ('SET-1', 4, 0)").run();
  db.prepare("INSERT INTO bedarf_manuell (sku, menge, geaendert) VALUES ('NUR-SKU', 3, 0)").run();
  db.prepare("INSERT INTO druckauftrag (druckdatei_id, platten, status, erstellt) VALUES (?, 2, 'geplant', ?)").run(ringDatei, Date.now() - STUNDE);
  db.prepare("INSERT INTO druckauftrag (druckdatei_id, platten, status, drucker_id, erstellt, gestartet) VALUES (?, 1, 'gestartet', 'p2s-2', ?, ?)")
    .run(ringDatei, Date.now() - 60000, Date.now() - 60000);
  const bereit = (slots) => ({ online: true, status: freie ? 'bereit' : 'druckt', slots });
  const liste = [
    { drucker: { id: 'p2s-1', name: 'P2S-1', modell: 'P2S', printflow: 0 }, zustand: bereit([{ slot: 'ext', material: 'PETG' }]) },
    { drucker: { id: 'p2s-2', name: 'P2S-2', modell: 'P2S', printflow: 0 }, zustand: bereit([{ slot: 'ext', material: 'PETG' }]) },
    { drucker: { id: 'x1-1', name: BOESE, modell: 'X1C', printflow: 0 }, zustand: bereit([{ slot: 'ext', material: 'PLA' }]) },
  ];
  return { db, liste, ctx: { db, manager: { liste: () => liste }, log: stillesLog, dienste: {}, config: {} } };
}

test('Druckplan: Zahlen-Streifen mit Sprüngen, freie Drucker als Karten mit Vorschlag im Einsatz, Stufen und Status als Kapseln', () => {
  const { ctx } = planCtx();
  const html = seiteDruckplan(ctx, {});
  assert.deepStrictEqual(streifen(html), {
    'freie Drucker': { zahl: '3', ton: 'ok', href: '#frei' },
    Vorschläge: { zahl: '2', ton: 'gold', href: '#vorschlaege' },
    'in der Warteschlange': { zahl: '1', ton: 'info', href: '#warteschlange' },
    'Stück Bedarf offen': { zahl: '7', ton: '', href: '#bedarf' },
  });
  for (const id of ['frei', 'warteschlange', 'vorschlaege', 'bedarf']) assert.ok(html.includes(`<section class="abschnitt" id="${id}">`), id);
  assert.ok(html.indexOf('id="warteschlange"') < html.indexOf('id="vorschlaege"'), 'Warteschlange vor den Vorschlägen');
  // freie Drucker: eine Karte je Drucker; Vorschlag (Auftrag zuerst) im Einsatz, goldener Knopf mit unveränderten Feldern
  const frei = (/<section class="abschnitt" id="frei">[\s\S]*?<\/section>/.exec(html) || [''])[0];
  const karten = frei.split('<article class="frei-karte').slice(1);
  assert.strictEqual(karten.length, 3);
  const p2s1 = karten.find((k) => k.includes('>P2S-1</a>'));
  assert.ok(p2s1.startsWith('">') && p2s1.includes('<a class="fk-name" href="/drucker/p2s-1">P2S-1</a><span class="fk-modell">P2S · PETG</span>'));
  assert.ok(p2s1.includes('<div class="einsatz fk-vorschlag">'));
  assert.deepStrictEqual(kapseln(p2s1), [['gold', 'Auftrag #1']]);
  assert.ok(p2s1.includes('<div class="fk-was">Ring</div>'));
  assert.match(p2s1, /<form method="post" action="\/druckplan\/starten"><input type="hidden" name="auftrag_id" value="1">\s*<input type="hidden" name="drucker_id" value="p2s-1"><input type="hidden" name="zurueck" value="frei">\s*<button class="gold" type="submit">gestartet an P2S-1<\/button><\/form>/);
  // eben gestartet und ohne passenden Vorschlag: ruhige Karte ohne Knopf, Name escapt
  const p2s2 = karten.find((k) => k.includes('>P2S-2</a>'));
  assert.ok(p2s2.startsWith(' ohne">') && p2s2.includes('Gerade gestartet.') && !p2s2.includes('<form'));
  const x1 = karten.find((k) => k.includes('/drucker/x1-1'));
  assert.ok(x1.includes('Kein passender Vorschlag für Modell und geladenes Material.') && x1.includes('&lt;img src=x onerror=alert(1)&gt;'));
  assert.ok(!html.includes(BOESE));
  // Vorschläge: Stufen als Kapseln (1 Rückstand rot, 2 unter Mindestbestand gelb)
  const vorschlaege = (/<section class="abschnitt" id="vorschlaege">[\s\S]*?<\/section>/.exec(html) || [''])[0];
  assert.deepStrictEqual(kapseln(vorschlaege).sort(), [['fehler', 'Rückstand'], ['warn', 'unter Mindestbestand']]);
  assert.ok(vorschlaege.includes('<div class="breit vorschlag-liste"><table class="tabelle karten-handy">'));
  // Warteschlange: geplante Aufträge in Reihenfolge (ohne Kapsel), darunter „Läuft gerade" mit grüner Kapsel
  const reihe = (/<section class="abschnitt" id="warteschlange">[\s\S]*?<\/section>/.exec(html) || [''])[0];
  assert.deepStrictEqual(kapseln(reihe), [['ok', 'gestartet']]);
  assert.ok(reihe.includes('<td data-label="Platz"><b>1</b><div class="klein">#1</div></td>') && reihe.includes('<h3 class="ws-unter">Läuft gerade</h3>'));
});

test('Druckplan: leere Zustände im Muster „leer"', () => {
  const { ctx, db } = planCtx({ freie: false });
  db.prepare("UPDATE druckauftrag SET status = 'verworfen'").run();
  const html = seiteDruckplan(ctx, {});
  assert.match(html, /<div class="leerstand"><svg[^>]*>[\s\S]*?<\/svg><p>Gerade ist kein Drucker frei \(Status „bereit&quot;\)\.<\/p><\/div>/);
  assert.match(html, /<div class="leerstand"><svg[^>]*>[\s\S]*?<\/svg><p>Die Warteschlange ist leer – freie Drucker bekommen Vorschläge aus dem Plan\.<\/p><\/div>/);
  assert.deepStrictEqual(streifen(html)['freie Drucker'], { zahl: '0', ton: 'ok', href: '#frei' });
});

// ---------------------------------------------------------------- gemeinsam

test('Kapseln: der Ton färbt (Grundregel .pill steht vor den Tönen); Zahl „bitte prüfen" gelb; Schalter in Formular-Leisten', () => {
  const pill = CSS.indexOf('.pill {');
  assert.ok(pill > 0);
  for (const ton of ['ok', 'warn', 'fehler', 'info', 'neutral', 'gold']) assert.ok(CSS.indexOf(`.ton-${ton} {`) > pill, `.ton-${ton} nach .pill`);
  assert.match(CSS, /\.zf-teil\.zf-warn b \{ color:var\(--ton-warn-text\); \}/);
  assert.match(CSS, /\.wl-schalter:has\(input:checked\) \{/);
  // Rollen-Zeile gilt überall (Drucker-Karte und Filament-Seite), nicht nur in .dk
  assert.match(CSS, /\n {2}\.rolle-zeile \{ display:grid;/);
  // Scroll-Kasten hält Unsichtbares (.vh im Tabellenkopf) – sonst scrollt bei 1024 px die ganze Seite seitlich
  assert.match(CSS, /\.breit \{ overflow-x:auto; position:relative; \}/);
  // Handy: fünf Kennzahlen zu zweit – die letzte über die ganze Breite statt allein in einer halben Spalte
  assert.match(CSS, /\.kpi-reihe > \.kpi-kachel:last-child:nth-child\(odd\) \{ grid-column:1 \/ -1; \}/);
});
