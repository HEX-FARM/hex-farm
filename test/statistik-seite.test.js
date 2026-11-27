// Statistik-Seite, /api/statistik.json und /api/kachel (Dashboard)
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const { testDb, stillesLog } = require('./helfer/testDb');
const { seiteStatistik, kachelDaten } = require('../src/web/seiten/statistik');
const { starten } = require('./helfer/server');

const H = 3600000;
const JETZT = Date.UTC(2026, 8, 29, 12);

// P2S-1 druckte 10 h (fertig), A1 druckt seit 2 h, dazu ein Fehldruck und ein Abbruch
function befuellen(d, { gramm = 300 } = {}) {
  d.prepare("INSERT INTO status_intervall (drucker_id, status, von, bis) VALUES ('p2s-1', 'druckt', ?, ?)").run(JETZT - 20 * H, JETZT - 10 * H);
  d.prepare("INSERT INTO status_intervall (drucker_id, status, von) VALUES ('a1-1', 'druckt', ?)").run(JETZT - 2 * H);
  d.prepare("INSERT INTO teil (id, name) VALUES (1, '<b>Schiene</b> 1x')").run();
  d.prepare("INSERT INTO druckdatei (id, name, muster, platten, minuten_platte, gramm_platte) VALUES (1, 'Schiene <i>', 'schiene', 1, 500, 300)").run();
  d.prepare('INSERT INTO druckdatei_teil (druckdatei_id, teil_id, stueck_platte) VALUES (1, 1, 1)').run();
  const job = d.prepare(`INSERT INTO job (drucker_id, fingerabdruck, start, start_quelle, ende, ergebnis, druckdatei_id, platten_ist, gramm_ist, geprueft)
    VALUES (?, ?, ?, 'drucker', ?, ?, ?, ?, ?, ?)`);
  job.run('p2s-1', 'a', JETZT - 20 * H, JETZT - 10 * H, 'fertig', 1, 1, gramm, 1);
  job.run('p2s-1', 'b', JETZT - 30 * H, JETZT - 29 * H, 'fehlgeschlagen', 1, 0, 30, 1);
  job.run('a1-1', 'c', JETZT - 40 * H, JETZT - 39 * H, 'abgebrochen', null, 0, 0, 0);
  return d;
}

// Zeitraum 7/30/90 als Segment aus Links im Seitenkopf: der gewählte trägt aria-current="page"
const zeitraumLink = (t, gewaehlt) => `<a href="/statistik?tage=${t}"${gewaehlt ? ' aria-current="page"' : ''}>${t} Tage</a>`;
const gewaehlterZeitraum = (html) => [...html.matchAll(/<a href="\/statistik\?tage=(\d+)" aria-current="page">/g)].map((m) => Number(m[1]));

const kpiWert = (html, label) => {
  const m = html.match(new RegExp(`<div class="l">${label}</div><div class="w">([^<]*)</div>(?:<div class="u">([^<]*)</div>)?`));
  assert.ok(m, `Kennzahl ${label} fehlt`);
  return { wert: m[1], unter: m[2] || '' };
};

test('Statistik-Seite ohne Drucke: jeder Abschnitt sagt, was fehlt – kein NaN, nichts zu prüfen', () => {
  const html = seiteStatistik({ db: testDb(), config: {} }, 30, { jetzt: JETZT });
  assert.ok(html.includes('Noch keine fertigen Drucke mit zugeordneter Druckdatei.'));
  assert.ok(html.includes('Noch kein Verbrauch erfasst.'));
  assert.ok(html.includes('Noch keine fertigen Drucke mit beobachtetem Start.'));
  assert.ok(!html.includes('class="warn"'));
  assert.ok(!/NaN|Infinity|undefined/.test(html));
  assert.deepStrictEqual(kpiWert(html, 'Erfolgsquote'), { wert: '–', unter: '0 fertig · 0 fehlgeschlagen' });
  assert.strictEqual(kpiWert(html, 'Filament verbraucht').wert, '0 g');
  assert.ok(html.includes(zeitraumLink(30, true)), 'gewählter Zeitraum hervorgehoben');
  assert.ok(html.includes(zeitraumLink(7, false)) && html.includes(zeitraumLink(90, false)));
  assert.deepStrictEqual(gewaehlterZeitraum(html), [30], 'genau einer gewählt');
  // der Zeitraum steht als Aktion im Seitenkopf (vor dem Inhalt), nicht mehr über den Kennzahlen
  assert.match(html, /<div class="sk-aktionen"><div class="segment zeitraum-wahl" role="group" aria-label="Zeitraum">/);
  const wahl = html.indexOf('<div class="segment zeitraum-wahl"');
  assert.ok(wahl > html.indexOf('<main') && wahl < html.indexOf('<div class="kpi-reihe"'), 'Kopf vor den Kennzahlen');
});

test('Statistik-Seite mit Drucken: Kennzahlen, Warnung, Abweichung markiert, alles escaped', () => {
  const html = seiteStatistik({ db: befuellen(testDb()), config: {} }, 7, { jetzt: JETZT });
  assert.ok(html.includes(zeitraumLink(7, true)));
  assert.deepStrictEqual(gewaehlterZeitraum(html), [7]);
  assert.strictEqual(kpiWert(html, 'Druckstunden').wert, '12');
  assert.deepStrictEqual(kpiWert(html, 'Erfolgsquote'), { wert: '50 %', unter: '1 fertig · 1 fehlgeschlagen' });
  assert.deepStrictEqual(kpiWert(html, 'Teile gedruckt'), { wert: '1', unter: '3 Drucke' });
  assert.strictEqual(kpiWert(html, 'Filament verbraucht').wert, '330 g');
  // der Ender (manuell, ohne Druckzeit) zählt nicht in den Durchschnitt – Diagramm und Tabelle sagen es
  assert.strictEqual(kpiWert(html, 'Auslastung vom Soll').unter, 'Ø über 2 Drucker mit Live-Daten');
  assert.strictEqual(kpiWert(html, 'Druckstunden').unter, '2 Drucker');
  assert.ok(html.includes('title="Ender-5 Max: keine Live-Daten – zählt nicht in den Durchschnitt"'));
  assert.ok(html.includes('<td>Ender-5 Max</td><td>–</td><td>ohne Live-Daten</td><td>–</td>'));
  // ungeprüfter (geschätzter) Druck → Hinweis mit Link ins Protokoll
  assert.ok(html.includes('1 Druck im Protokoll ist geschätzt und wartet auf Bestätigung → <a href="/protokoll?pruefen=1">Protokoll</a>'));
  // 600 statt 500 min je Platte = +20 % → markiert
  // (am Handy als Karten: jede Zahl mit Beschriftung)
  assert.match(html, /<tr class="pruefen"><td>Schiene &lt;i&gt;<\/td>\s*<td data-label="Katalog min\/Platte">500<\/td><td data-label="echt Ø">600<\/td><td data-label="Abweichung">\+20 %<\/td><td data-label="Drucke">1<\/td><\/tr>/);
  assert.match(html, /<table class="tabelle karten-handy"><thead><tr><th>Druckdatei<\/th>/);
  // Teilnamen und Dateinamen nie roh
  assert.ok(!html.includes('<b>Schiene</b>') && !html.includes('Schiene <i>'));
  assert.ok(html.includes('&lt;b&gt;Schiene&lt;/b&gt; 1x'));
  assert.ok(!/NaN|Infinity|undefined/.test(html));
});

test('Statistik-Seite: erst seit 10 Tagen live → „Daten seit", Anteile ab dann, nur offline = ohne Live-Daten', () => {
  const d = testDb();
  const jetzt = Date.UTC(2026, 9, 26, 10);
  const beginn = jetzt - 10 * 24 * H; // 16.10.
  const iv = d.prepare('INSERT INTO status_intervall (drucker_id, status, von, bis) VALUES (?, ?, ?, ?)');
  for (let t = 0; t < 10; t += 1) {
    iv.run('p2s-1', 'druckt', beginn + t * 24 * H, beginn + t * 24 * H + 15.6 * H);
    iv.run('p2s-1', 'bereit', beginn + t * 24 * H + 15.6 * H, beginn + (t + 1) * 24 * H);
  }
  iv.run('a1-1', 'offline', beginn, null);
  const html = seiteStatistik({ db: d, config: {} }, 30, { jetzt });
  // „Daten seit …" steht jetzt als Unterzeile im Seitenkopf
  assert.ok(html.includes('<div class="sk-unter">Daten seit 16.10. · Soll 20 Druckstunden je Drucker und Tag</div>'));
  assert.deepStrictEqual(kpiWert(html, 'Auslastung vom Soll'), { wert: '78 %', unter: 'Ø über 1 Drucker mit Live-Daten' }, '15,6 h je Tag von 20 h Soll (früher ≈ 13 %: durch volle 30 Tage, A1 offline mitgezählt)');
  assert.ok(html.includes('title="P2S-1: 156,0 Druckstunden = 65 % von 24 h (seit 16.10.), 78 % vom Soll"'));
  assert.ok(html.includes('title="A1 PrintFlow: keine Live-Daten – zählt nicht in den Durchschnitt"'));
  // 7 Tage: Daten gibt es schon länger → wie bisher „seit <Beginn>"
  assert.match(seiteStatistik({ db: d, config: {} }, 7, { jetzt }), /<div class="sk-unter">seit 20\.10\. · Soll/);
});

test('Statistik-Seite in der Simulation: alle Drucker zählen als live', () => {
  const html = seiteStatistik({ db: befuellen(testDb()), config: { SIM_ALLE: true } }, 7, { jetzt: JETZT });
  assert.strictEqual(kpiWert(html, 'Auslastung vom Soll').unter, 'Ø über alle Drucker');
  assert.ok(!html.includes('ohne Live-Daten'));
});

test('Filament-Kennzahl bleibt kurz: g, kg ab 100 kg, t ab 1 t', () => {
  const wert = (gramm) => kpiWert(seiteStatistik({ db: befuellen(testDb(), { gramm }), config: {} }, 7, { jetzt: JETZT }), 'Filament verbraucht').wert;
  assert.strictEqual(wert(5000), '5,03 kg', 'unter 100 kg wie überall mit zwei Stellen');
  assert.strictEqual(wert(150000), '150 kg');
  assert.strictEqual(wert(13934890), '13,9 t');
});

test('Kachel fürs Dashboard: Ampel, Zeilen, Hinweise aus Druckern und Filament', () => {
  const db = befuellen(testDb());
  const eintrag = (name, status, ampel, online = true) => ({ drucker: { name }, zustand: { status, online }, ampel });
  const ctx = (liste, warnungen) => ({ db, manager: { liste: () => liste }, dienste: warnungen ? { filament: { warnungen: () => warnungen } } : {} });

  let k = kachelDaten(ctx([eintrag('P2S-1', 'druckt', 'gruen'), eintrag('A1', 'bereit', 'grau')]), { jetzt: JETZT });
  assert.deepStrictEqual(k, {
    titel: 'Druckfarm', ampel: 'gruen', zeilen: ['1 von 2 Druckern druckt', 'Heute: 6,0 Druckstunden, 1 Teil'], hinweise: [],
  }, 'heute = ab 0 Uhr Berlin: 4 h vom Nachtdruck + 2 h A1, der fertige Druck endete heute');

  k = kachelDaten(ctx([
    eintrag('P2S-1', 'fehler', 'rot'), eintrag('P2S-2', 'offline', 'rot', false), eintrag('A2L', 'fertig', 'gelb'),
  ], ['PETG schwarz: noch 9 Tage', { text: 'PLA weiß: nachbestellen' }]), { jetzt: JETZT });
  assert.strictEqual(k.ampel, 'rot');
  assert.deepStrictEqual(k.hinweise, ['P2S-1: Fehler', 'P2S-2: offline', 'A2L: Platte abnehmen', 'PETG schwarz: noch 9 Tage', 'PLA weiß: nachbestellen']);

  // alles grün, aber Filament wird knapp → gelb
  k = kachelDaten(ctx([eintrag('P2S-1', 'druckt', 'gruen')], ['PETG schwarz: noch 9 Tage']), { jetzt: JETZT });
  assert.strictEqual(k.ampel, 'gelb');
  // ohne Drucker: grün, kein Absturz; Mehrzahl stimmt
  k = kachelDaten({ db: testDb(), manager: { liste: () => [] }, dienste: {} }, { jetzt: JETZT });
  assert.deepStrictEqual([k.ampel, k.zeilen], ['gruen', ['0 von 0 Druckern drucken', 'Heute: 0,0 Druckstunden, 0 Teile']]);
});

test('Routen: /statistik prüft den Zeitraum, /api/statistik.json begrenzt ihn, /api/kachel liefert JSON', async () => {
  const app = starten({
    PORT: 0, DB_DATEI: ':memory:', SIM_ALLE: true, LOGIN_AUS: true,
    DRUCKER_DATEI: path.join(__dirname, '..', 'seed', 'demo-drucker.json'), log: stillesLog,
  });
  try {
    const basis = `http://127.0.0.1:${app.server.address().port}`;
    for (const [frage, aktiv] of [['', 30], ['?tage=7', 7], ['?tage=90', 90], ['?tage=8', 30], ['?tage=<x>', 30]]) {
      const r = await fetch(`${basis}/statistik${frage}`);
      assert.strictEqual(r.status, 200);
      assert.deepStrictEqual(gewaehlterZeitraum(await r.text()), [aktiv], `${frage || 'ohne'} → ${aktiv} Tage`);
    }
    for (const [frage, tage] of [['', 30], ['?tage=9999', 365], ['?tage=0', 30], ['?tage=-5', 1], ['?tage=abc', 30], ['?tage=14', 14]]) {
      const j = await (await fetch(`${basis}/api/statistik.json${frage}`)).json();
      assert.strictEqual(j.zeitraum.tage, tage, `${frage || 'ohne'} → ${tage}`);
    }
    const k = await fetch(`${basis}/api/kachel`);
    assert.match(k.headers.get('content-type'), /application\/json/);
    const kachel = await k.json();
    assert.strictEqual(kachel.titel, 'Druckfarm');
    assert.ok(['gruen', 'gelb', 'rot'].includes(kachel.ampel));
    assert.strictEqual(kachel.zeilen.length, 2);
  } finally {
    await app.stoppen();
  }
});

test('Statistik-Seite 0.6: Kennzahl-Kacheln mit getöntem Symbol, je Diagramm eine Widget-Karte, „Als Tabelle" bleibt', () => {
  const html = seiteStatistik({ db: befuellen(testDb()), config: {} }, 7, { jetzt: JETZT });
  // fünf Kacheln im gemeinsamen Muster (muster.kpiKachel), als Gruppe benannt
  assert.match(html, /<div class="kpi-reihe" role="group" aria-label="Statistik in Zahlen">/);
  const kacheln = [...html.matchAll(/<div class="kpi-kachel"><span class="kpi-sym ton-(\w+)"><svg[^>]*>[\s\S]*?<\/svg><\/span><div class="kpi-text"><div class="l">([^<]+)<\/div>/g)]
    .map((m) => [m[2], m[1]]);
  assert.deepStrictEqual(kacheln, [['Druckstunden', 'info'], ['Auslastung vom Soll', 'gold'], ['Erfolgsquote', 'ok'],
    ['Teile gedruckt', 'neutral'], ['Filament verbraucht', 'neutral']]);
  // Widget-Karten: Titelleiste (h2 + Zusatz), Zeitreihen und die Tabelle über die ganze Breite
  const widgets = [...html.matchAll(/<section class="abschnitt widget( widget-breit)?"><div class="widget-kopf"><h2>([^<]+)<\/h2>(?:<span class="widget-zusatz">([^<]+)<\/span>)?<\/div><div class="widget-inhalt">/g)]
    .map((m) => [m[2], m[3] || '', Boolean(m[1])]);
  assert.deepStrictEqual(widgets, [
    ['Auslastung je Drucker', 'Anteil von 24 h', false], ['Gedruckte Teile', 'fertige Drucke', false],
    ['Druckstunden je Tag', 'alle Drucker', true], ['Filament je Kalenderwoche', 'kg', false],
    ['Ergebnisse', 'Drucke im Zeitraum', false], ['Druckzeit: echt gegen Katalog', 'Minuten je Platte', true],
  ]);
  assert.strictEqual((html.match(/<summary>Als Tabelle<\/summary>/g) || []).length, 3, 'Auslastung, Teile, Druckstunden je Tag');
  // Ergebnisse als Kapseln wie im Protokoll, Zahlen mit Tausenderpunkt
  assert.match(html, /<tr><td><span class="pill ton-ok"><svg[^>]*>[\s\S]*?<\/svg><span>fertig<\/span><\/span><\/td><td>1<\/td><\/tr>/);
  assert.match(html, /<span class="pill ton-fehler"><svg[^>]*>[\s\S]*?<\/svg><span>abgebrochen<\/span><\/span><\/td><td>1<\/td>/);
  assert.match(html, /<span class="pill ton-neutral"><svg[^>]*>[\s\S]*?<\/svg><span>unbekannt \(Ende nicht beobachtet\)<\/span><\/span><\/td><td>0<\/td>/);
  // kein Inline-Stil mehr für den alten Kopfbereich; alte .kpi-Klassen sind weg
  assert.ok(!html.includes('style="background:none') && !html.includes('class="kpis"') && !html.includes('class="kpi"'));
});
