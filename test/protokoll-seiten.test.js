// Protokoll-Seite: Seiten zu je 100 Drucken, Zähler über den ganzen Filter
// (nicht nur über die angezeigte Seite), feste Uhr von außen, Handy-Beschriftungen
process.env.TZ = 'Europe/Berlin';
const test = require('node:test');
const assert = require('node:assert');
const { testDb } = require('./helfer/testDb');
const { seiteProtokoll, filterLesen } = require('../src/web/seiten/protokoll');

const JETZT = Date.UTC(2026, 9, 13, 10, 0);
const STUNDE = 3600000;

// n fertige Drucke auf p2s-1 in den letzten Tagen, dazu einige Fehlschläge und ein „bitte prüfen"
function umgebung(n) {
  const db = testDb();
  const einf = db.prepare(`INSERT INTO job (drucker_id, fingerabdruck, fingerabdruck_art, datei, start, start_quelle, ende, ende_quelle,
      ergebnis, geprueft) VALUES ('p2s-1', ?, 'stark', ?, ?, 'drucker', ?, 'beobachtet', ?, ?)`);
  db.transaction(() => {
    for (let i = 0; i < n; i += 1) {
      const ende = JETZT - (i + 1) * STUNDE;
      const ergebnis = i % 10 === 0 ? 'fehlgeschlagen' : 'fertig';
      einf.run(`fp-${i}`, `Teil_${i}.gcode.3mf`, ende - STUNDE, ende, ergebnis, i === 5 ? 0 : 1);
    }
  })();
  return { db, ctx: { db, config: { ZEITZONE: 'Europe/Berlin' } } };
}

// Tabellenzeilen: vorn das Teil-Bild (oder ein leeres Feld), dann der Start
const zeilen = (html) => (html.match(/<tr class="[^"]*">\s*<td class="pb-zelle">(?:<img [^>]*>|<span [^>]*><\/span>)<\/td>\s*<td class="l" data-label="Start">/g) || []).length;
// Zahlen-Streifen über der Tabelle (nur dort steht .zf-text) → { Drucke: '230', fertig: '207', … }
const zahlen = (html) => Object.fromEntries([...html.matchAll(/<b>([^<]*)<\/b> <span class="zf-text">([^<]*)<\/span>/g)].map((m) => [m[2], m[1]]));

test('Seite 1: 100 Zeilen, Zähler über alle 230 Drucke, Link zur nächsten Seite', () => {
  const { ctx } = umgebung(230);
  const html = seiteProtokoll(ctx, { tage: '30' }, { jetzt: JETZT });
  assert.strictEqual(zeilen(html), 100);
  assert.deepStrictEqual(zahlen(html), {
    Drucke: '230', fertig: '207', 'fehlgeschlagen / abgebrochen': '23', 'bitte prüfen': '1', 'nicht zugeordnet': '230',
  }, 'Zähler über den ganzen Filter');
  assert.ok(html.includes('Anzeige 1–100 von 230'));
  assert.ok(html.includes('Seite 1 von 3'));
  assert.ok(html.includes('href="/protokoll?tage=30&amp;seite=2"'), 'Ältere-Link behält den Filter');
  assert.ok(!html.includes('« Neuere'), 'auf Seite 1 kein Neuere-Link');
  assert.ok(html.includes('name="zurueck" value="/protokoll?tage=30"'), 'Rücksprung nach Aktionen auf dieselbe Seite');
});

test('letzte Seite: Rest der Zeilen; zu große Seitenzahl springt auf die letzte', () => {
  const { ctx } = umgebung(230);
  const html = seiteProtokoll(ctx, { tage: '30', seite: '3' }, { jetzt: JETZT });
  assert.strictEqual(zeilen(html), 30);
  assert.ok(html.includes('Anzeige 201–230') && html.includes('Seite 3 von 3'));
  assert.ok(html.includes('href="/protokoll?tage=30&amp;seite=2"') && !html.includes('Ältere »'));
  assert.ok(html.includes('name="zurueck" value="/protokoll?tage=30&amp;seite=3"'));
  const zuWeit = seiteProtokoll(ctx, { tage: '30', seite: '99' }, { jetzt: JETZT });
  assert.strictEqual(zeilen(zuWeit), 30, 'Seite 99 → letzte Seite');
});

test('wenige Drucke: keine Seitenleiste; feste Uhr bestimmt das Zeitfenster', () => {
  const { ctx } = umgebung(12);
  const html = seiteProtokoll(ctx, {}, { jetzt: JETZT });
  assert.strictEqual(zeilen(html), 12);
  assert.ok(!html.includes('class="seiten"') && !html.includes('Anzeige'));
  // 30 Tage später liegen alle Drucke außerhalb der 7 Tage
  const spaeter = seiteProtokoll(ctx, {}, { jetzt: JETZT + 30 * 24 * STUNDE });
  assert.ok(spaeter.includes('<p>Keine Drucke im gewählten Zeitraum.</p>'));
  assert.strictEqual(zahlen(spaeter).Drucke, '0');
});

test('Handy-Karten: Beschriftungen an jeder Zelle, Dateiname escapt', () => {
  const { db, ctx } = umgebung(1);
  db.prepare("UPDATE job SET datei = '<img src=x onerror=alert(1)>.3mf'").run();
  const html = seiteProtokoll(ctx, {}, { jetzt: JETZT });
  for (const label of ['Start', 'Ende', 'Dauer', 'Drucker', 'Datei', 'Ergebnis', 'Platten', 'Teile', 'Gramm']) {
    assert.ok(html.includes(`data-label="${label}"`), label);
  }
  // escapt, dann Umbruch-Stellen (<wbr>) nach _ . - – nie im Inneren eines Zeichens wie &gt;
  assert.ok(!html.includes('<img src=x'));
  assert.ok(html.includes('<td class="l pb-datei" data-label="Datei"><span class="mono">&lt;img src=x onerror=alert(1)&gt;.<wbr>3mf</span></td>'));
});

test('Filter „bitte prüfen": eine Seite (bis 500) – Bestätigen lässt keine Zeilen unbemerkt nach vorn rutschen', () => {
  const { db, ctx } = umgebung(230);
  db.prepare('UPDATE job SET geprueft = 0').run();
  const html = seiteProtokoll(ctx, { tage: '30', pruefen: '1' }, { jetzt: JETZT });
  assert.strictEqual(zeilen(html), 230);
  assert.ok(!html.includes('class="seiten"'), 'keine Seitenleiste');
  assert.strictEqual(zahlen(html)['bitte prüfen'], '230');
});

// einzelne Drucke: Drucker, Kennung, Datei, Start, Ende, Quelle des Endes, Ergebnis
const druckEinfuegen = (db) => db.prepare(`INSERT INTO job (drucker_id, fingerabdruck, fingerabdruck_art, datei, start, start_quelle, ende, ende_quelle, ergebnis)
  VALUES (?, ?, 'stark', ?, ?, 'drucker', ?, ?, ?)`);
// Ergebnis = erste Kapsel der Spalte (Ton, Symbol, Wort)
const ergebnisse = (html) => [...html.matchAll(/data-label="Ergebnis"><div class="pb-kapseln"><span class="pill ton-\w+"><svg[^>]*>[\s\S]*?<\/svg><span>([^<]*)<\/span>/g)].map((m) => m[1]);

test('laufende Drucke stehen immer oben, auch wenn andere Drucker später begonnen haben', () => {
  const { db, ctx } = umgebung(0);
  const einf = druckEinfuegen(db);
  einf.run('a1-1', 'lang', 'Lang.3mf', JETZT - 10 * STUNDE, null, null, 'laeuft');
  for (let i = 1; i <= 3; i += 1) einf.run('p2s-1', `k${i}`, `Kurz_${i}.3mf`, JETZT - i * STUNDE, JETZT - i * STUNDE + STUNDE / 2, 'beobachtet', 'fertig');
  assert.deepStrictEqual(ergebnisse(seiteProtokoll(ctx, {}, { jetzt: JETZT })), ['läuft', 'fertig', 'fertig', 'fertig']);
});

test('Korrigieren füllt Start/Ende lokal vor (laufend ohne); Hinweis „Zeiten von Hand"; kein Intl-Aufbau je Zeile', () => {
  const { db, ctx } = umgebung(0);
  db.prepare("INSERT INTO druckdatei (name, muster) VALUES ('Teil', 'teil')").run(); // auch „Druckdatei ändern" je Zeile
  const einf = druckEinfuegen(db);
  einf.run('p2s-1', 'f1', 'Teil.3mf', Date.UTC(2026, 9, 13, 6, 0, 30), Date.UTC(2026, 9, 13, 7, 15, 59), 'manuell', 'fertig');
  einf.run('a1-1', 'l1', 'Teil.3mf', JETZT - STUNDE, null, null, 'laeuft');
  const html = seiteProtokoll(ctx, {}, { jetzt: JETZT });
  assert.ok(html.includes('name="start" type="datetime-local" value="2026-10-13T08:00"'), 'Sekunden abgeschnitten');
  assert.ok(html.includes('name="ende" type="datetime-local" value="2026-10-13T09:15"'));
  assert.strictEqual(html.split('name="start" type="datetime-local"').length - 1, 2, 'Korrigieren + Nachtragen, laufend ohne');
  assert.ok(html.includes('Zeiten von Hand'));
  // Intl.DateTimeFormat je Zeitzone einmal (bis 500 Zeilen × 2 Felder)
  for (let i = 2; i <= 40; i += 1) einf.run('p2s-1', `f${i}`, 'Teil.3mf', JETZT - (i + 2) * STUNDE, JETZT - (i + 1) * STUNDE, 'beobachtet', 'fertig');
  const Echt = Intl.DateTimeFormat;
  let n = 0;
  Intl.DateTimeFormat = new Proxy(Echt, { construct(z, a) { n += 1; return new z(...a); }, apply(z, t, a) { n += 1; return z(...a); } });
  try {
    seiteProtokoll(ctx, { tage: '30' }, { jetzt: JETZT });
  } finally {
    Intl.DateTimeFormat = Echt;
  }
  assert.strictEqual(n, 0, 'Formatierer wiederverwendet');
});

test('filterLesen: Seite nur als ganze Zahl ≥ 1', () => {
  assert.strictEqual(filterLesen({ seite: '2' }).seite, 2);
  assert.strictEqual(filterLesen({ seite: '0' }).seite, 1);
  assert.strictEqual(filterLesen({ seite: '-3' }).seite, 1);
  assert.strictEqual(filterLesen({ seite: 'x' }).seite, 1);
  assert.strictEqual(filterLesen({ seite: ['2', '3'] }).seite, 2);
});
