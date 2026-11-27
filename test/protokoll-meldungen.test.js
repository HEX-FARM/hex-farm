// Protokoll (0.9.2): Meldungen und Pausen während eines Drucks – aus „ereignis" und „status_intervall", die der
// Manager schon immer schreibt (wirkt also auch für alte Drucke). Nur was den Druck betrifft, je Code einmal mit Anzahl.
process.env.HMS_TEXTE = require('path').join(__dirname, 'fixtures', 'hms', 'texte.json');
const test = require('node:test');
const assert = require('node:assert');
const { testDb } = require('./helfer/testDb');
const { seiteProtokoll, meldungenFuer, filterLesen } = require('../src/web/seiten/protokoll');

const JETZT = Date.UTC(2026, 10, 16, 10, 0);
const MIN = 60000;
const H = 60 * MIN;

function umgebung() {
  const db = testDb();
  const job = db.prepare(`INSERT INTO job (drucker_id, fingerabdruck, fingerabdruck_art, datei, start, start_quelle, ende, ende_quelle, ergebnis, geprueft)
    VALUES (?, ?, 'stark', ?, ?, 'drucker', ?, 'beobachtet', ?, 1)`);
  const a = job.run('p2s-1', 'fp-a', 'Dose.3mf', JETZT - 10 * H, JETZT - 4 * H, 'fertig').lastInsertRowid;
  const b = job.run('p2s-1', 'fp-b', 'Tasse.3mf', JETZT - 3 * H, JETZT - 1 * H, 'fertig').lastInsertRowid;
  const c = job.run('a1-1', 'fp-c', 'Klemme.3mf', JETZT - 2 * H, null, 'laeuft').lastInsertRowid;
  const ev = db.prepare("INSERT INTO ereignis (drucker_id, zeit, art, code, text) VALUES (?, ?, 'fehler', ?, ?)");
  // Druck a: Rolle leer (eigener Text), zweimal derselbe Düsen-Code, dazu Wartung, ohne Text und Abbruch – die zählen nicht
  ev.run('p2s-1', JETZT - 9 * H, '07FF_8011', 'Externe Rolle: Filament ausgegangen');
  ev.run('p2s-1', JETZT - 8 * H, '0300_4006', null);
  ev.run('p2s-1', JETZT - 7 * H, '0300_4006', null);
  ev.run('p2s-1', JETZT - 7 * H, '0501_0400_0003_0002', 'Gewindestangen schmieren (Wartung fällig).');
  ev.run('p2s-1', JETZT - 6 * H, '0500_0600_0002_0070', null);
  ev.run('p2s-1', JETZT - 5 * H, '0300_400C', 'Druck abgebrochen');
  // zwischen den Drucken und an einem anderen Drucker: gehört nicht zu a oder b
  ev.run('p2s-1', JETZT - 3.5 * H, '0300_8018', null);
  ev.run('a1-1', JETZT - 8 * H, '0300_8014', null);
  // laufender Druck c: bis jetzt
  ev.run('a1-1', JETZT - 30 * MIN, '0300_8014', null);
  // Pausen: 14 min im Druck a (Rolle leer), eine zweite ragt über das Ende von b hinaus (zählt nur bis zum Ende)
  const pause = db.prepare("INSERT INTO status_intervall (drucker_id, status, von, bis) VALUES (?, 'pause', ?, ?)");
  pause.run('p2s-1', JETZT - 9 * H, JETZT - 9 * H + 14 * MIN);
  pause.run('p2s-1', JETZT - 1 * H - 10 * MIN, JETZT - 1 * H + 20 * MIN);
  pause.run('p2s-1', JETZT - 3.5 * H, JETZT - 3.4 * H); // zwischen den Drucken
  return { db, ids: { a, b, c }, ctx: { db, config: { ZEITZONE: 'Europe/Berlin' } } };
}

test('meldungenFuer: nur was den Druck betrifft, je Code einmal mit Anzahl, Pausen mit Dauer im Druckfenster', () => {
  const { db, ids } = umgebung();
  const jobs = db.prepare('SELECT j.id, j.drucker_id, j.start, j.ende, d.modell AS drucker_modell FROM job j JOIN drucker d ON d.id = j.drucker_id').all();
  const m = meldungenFuer(db, jobs, JETZT);
  assert.deepStrictEqual(m.get(ids.a), {
    liste: [
      { code: '07FF_8011', text: 'Externe Rolle: Filament ausgegangen', anzahl: 1 },
      { code: '0300_4006', text: 'Düse verstopft.', anzahl: 2 },
    ],
    pausen: 1, pauseMin: 14,
  });
  assert.deepStrictEqual(m.get(ids.b), { liste: [], pausen: 1, pauseMin: 10 }, 'Pause zählt nur bis zum Ende des Drucks');
  assert.deepStrictEqual(m.get(ids.c).liste.map((k) => k.code), ['0300_8014'], 'laufend: bis jetzt, nicht davor');
  assert.strictEqual(meldungenFuer(db, [{ id: 99, drucker_id: 'p2s-1', start: null, ende: null }], JETZT).size, 0, 'ohne Start keine');
});

test('Protokoll: Meldungen in der Zeile, Zahl im Streifen mit Link, Filter „nur mit Meldungen"', () => {
  const { ctx } = umgebung();
  const html = seiteProtokoll(ctx, {}, { jetzt: JETZT });
  assert.ok(html.includes('<ul class="pb-meldungen" aria-label="Während des Drucks"><li>Externe Rolle: Filament ausgegangen <span class="mono">07FF_8011</span></li>'
    + '<li>Düse verstopft. <span class="mono">0300_4006</span> ×2</li><li>Pause · 14 min</li></ul>'));
  assert.ok(!html.includes('Gewindestangen') && !html.includes('0500_0600_0002_0070'), 'keine Wartung, keine Codes ohne Text');
  assert.match(html, /<a class="zf-teil zf-fehler" href="\/protokoll\?meldungen=1"><svg[^>]*>[\s\S]*?<\/svg><b>3<\/b> <span class="zf-text">mit Meldungen<\/span><\/a>/);
  assert.ok(html.includes('<label class="wl-schalter"><input type="checkbox" name="meldungen" value="1"> nur mit Meldungen</label>'));
  assert.deepStrictEqual(filterLesen({ meldungen: '1' }).meldungen, true);

  // ohne Meldungen: ein weiterer Druck – erscheint im Filter nicht
  ctx.db.prepare(`INSERT INTO job (drucker_id, fingerabdruck, fingerabdruck_art, datei, start, start_quelle, ende, ende_quelle, ergebnis, geprueft)
    VALUES ('p2s-1', 'fp-ruhig', 'stark', 'Ruhig.3mf', ?, 'drucker', ?, 'beobachtet', 'fertig', 1)`).run(JETZT - 30 * H, JETZT - 28 * H);
  const alle = seiteProtokoll(ctx, {}, { jetzt: JETZT });
  assert.ok(alle.includes('>Ruhig.<wbr>3mf<'));
  const nur = seiteProtokoll(ctx, { meldungen: '1' }, { jetzt: JETZT });
  assert.ok(!nur.includes('>Ruhig.') && nur.includes('>Dose.') && nur.includes('>Tasse.') && nur.includes('>Klemme.'));
  assert.ok(nur.includes('<input type="checkbox" name="meldungen" value="1" checked> nur mit Meldungen'));
  assert.ok(nur.includes('<span class="klein">nur mit Meldungen</span>'));
  // Formulare in der Zeile führen zurück in denselben Filter
  assert.ok(nur.includes('<input type="hidden" name="zurueck" value="/protokoll?meldungen=1">'));
});
