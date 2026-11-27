const test = require('node:test');
const assert = require('node:assert');
const { testDb } = require('./helfer/testDb');
const {
  normalisieren, findenIn, finden, lernen, musterListe, regexAus, passtModell, modellListe, teilmenge,
} = require('../src/katalog/zuordnung');

test('Dateinamen normalisieren', () => {
  const faelle = [
    ['Schiene_1x_PETG.gcode.3mf', 'schiene 1x petg'],
    ['Klammer_16er_4x.gcode.flow.3mf', 'klammer 16er 4x'],
    ['Klemme  40 -- 2er.gcode', 'klemme 40 2er'],
    ['Größe_Übertopf_plate_2.gcode', 'groesse uebertopf'],
    ['Gro\u0308sse.3mf', 'groesse'], // macOS-NFD-Umlaut
    ['Café_Deckel.3mf', 'cafe deckel'],
    ['/sdcard/cache/Kappe_plate_12.gcode.3mf', 'kappe'],
    ['C:\\Drucke\\Gitter-Verbinder_18er.3MF', 'gitter verbinder 18er'],
    ['plate_1.gcode', ''],
    ['', ''],
    [null, ''],
  ];
  for (const [ein, aus] of faelle) assert.strictEqual(normalisieren(ein), aus, String(ein));
  assert.strictEqual(normalisieren(normalisieren('A_B-C.3mf')), normalisieren('A_B-C.3mf'), 'idempotent');
});

test('Muster: exakt vor Regex, nur passende Modelle, ungültige Regex', () => {
  const liste = [
    { id: 1, muster: '/klemme/', modelle: '', aktiv: 1 },
    { id: 2, muster: 'Klemme_40_2er', modelle: 'A1', aktiv: 1 },
    { id: 3, muster: 'klemme 40 2er', modelle: 'P2S, A2L', aktiv: 1 },
    { id: 4, muster: '/([/', modelle: '', aktiv: 1 },
    { id: 5, muster: 'alt\n/^schiene.*petg$/', modelle: '', aktiv: 1 },
    { id: 6, muster: 'inaktiv', modelle: '', aktiv: 0 },
  ];
  assert.strictEqual(findenIn(liste, 'Klemme_40_2er.gcode.3mf', { modell: 'P2S' }).id, 3);
  assert.strictEqual(findenIn(liste, 'Klemme_40_2er.gcode.3mf', { modell: 'A1' }).id, 2);
  assert.strictEqual(findenIn(liste, 'Klemme_40_2er.gcode.3mf', { modell: 'X1' }).id, 1, 'kein Rückfall auf fremde Modelle – die allgemeine Regex greift');
  assert.strictEqual(findenIn(liste.slice(1), 'Klemme_40_2er.gcode.3mf', { modell: 'X1' }), null, 'nichts Passendes → nicht zugeordnet');
  assert.strictEqual(findenIn(liste, 'Klemme_40_2er.gcode.3mf').id, 2, 'ohne Modell: kleinste id der exakten');
  assert.strictEqual(findenIn(liste, 'Klemme_60.gcode.3mf').id, 1, 'Regex greift, wenn nichts exakt passt');
  assert.strictEqual(findenIn(liste, 'Schiene_1x_PETG.gcode.3mf').id, 5, 'zweite Musterzeile, Regex auf normalisiertem Namen');
  assert.strictEqual(findenIn(liste, 'inaktiv.3mf'), null);
  assert.strictEqual(findenIn(liste, 'gibt es nicht.3mf'), null);
  assert.strictEqual(regexAus('/([/'), null, 'ungültige Regex wird ignoriert');
  assert.ok(regexAus('/ABC/g').test('xabcx'), 'immer ohne Groß-/Kleinschreibung, g entfernt');
  assert.deepStrictEqual(musterListe(' a \r\n\n b '), ['a', 'b']);
  // Regex auch gegen den Rohnamen
  assert.strictEqual(findenIn([{ id: 9, muster: '/\\.flow\\.3mf$/', aktiv: 1 }], 'X.gcode.flow.3mf').id, 9);
});

test('findenIn: nur passende Modelle, wenigste Modelle zuerst, gleich spezifisch kleinste id, exakt vor Regex; ohne Modell wie bisher', () => {
  const liste = [
    { id: 1, muster: 'teil x', modelle: 'A2L, ENDER5MAX', aktiv: 1 },
    { id: 2, muster: 'teil x', modelle: '', aktiv: 1 },
    { id: 3, muster: 'teil x', modelle: ' a2l ', aktiv: 1 },
    { id: 4, muster: '/^teil x/', modelle: 'P2S', aktiv: 1 },
    { id: 5, muster: 'teil x a1', modelle: 'A1', aktiv: 1 },
    { id: 6, muster: 'teil x', modelle: 'ENDER5MAX, A2L', aktiv: 1 },
  ];
  const ids = (name) => ['P2S', 'A1', 'A2L', 'ENDER5MAX', 'X1'].map((modell) => (findenIn(liste, name, { modell }) || { id: null }).id);
  // P2S: der exakte Name („alle") schlägt die eigene Regex; A2L: nur A2L vor zwei Modellen vor „alle";
  // ENDER5MAX: zwei gleich spezifische → kleinste id; unbekanntes Modell: nur „alle"
  assert.deepStrictEqual(ids('Teil_X.3mf'), [2, 2, 3, 1, 2]);
  // nur bei A1 exakt bekannt: P2S über seine Regex, A2L/ENDER5MAX/X1 nichts (kein Rückfall auf A1)
  assert.deepStrictEqual(ids('Teil_X_A1.3mf'), [4, 5, null, null, null]);
  assert.deepStrictEqual(ids('Teil_Xyz.3mf'), [4, null, null, null, null], 'Regex nur für ihr Modell');
  // ohne Modell: alle passen, exakt vor Regex, dann kleinste id (wie bisher)
  assert.deepStrictEqual(['Teil_X.3mf', 'Teil_X_A1.3mf', 'Teil_Xyz.3mf'].map((n) => findenIn(liste, n).id), [1, 5, 4]);
  assert.deepStrictEqual(liste.map((d) => d.id), [1, 2, 3, 4, 5, 6], 'die Liste selbst bleibt unsortiert');
});

test('modellListe/teilmenge: „alle" umfasst jede Liste, eine Liste nie „alle"; Groß/klein und Leerzeichen egal', () => {
  assert.deepStrictEqual(modellListe({ modelle: ' p2s , A1,,a2l ' }), ['P2S', 'A1', 'A2L']);
  assert.deepStrictEqual([modellListe({ modelle: '' }), modellListe({ modelle: null }), modellListe(null)], [[], [], []], 'leer = alle');
  assert.strictEqual(teilmenge(['A2L'], []), true, '„alle" umfasst jede Liste');
  assert.strictEqual(teilmenge([], []), true);
  assert.strictEqual(teilmenge([], ['A2L', 'ENDER5MAX']), false, 'eine Liste umfasst nie „alle"');
  assert.strictEqual(teilmenge(['A2L'], ['A2L', 'ENDER5MAX']), true);
  assert.strictEqual(teilmenge(['A2L', 'ENDER5MAX'], ['A2L']), false);
  assert.strictEqual(teilmenge(modellListe({ modelle: 'ender5max, a2l' }), modellListe({ modelle: 'A2L,ENDER5MAX' })), true, 'Reihenfolge egal');
  assert.strictEqual(passtModell({ modelle: ' a2l , ender5max ' }, ' ender5max '), true);
  assert.strictEqual(passtModell({ modelle: 'A2L' }, 'P2S'), false);
  assert.strictEqual(passtModell({ modelle: '' }, 'P2S'), true, 'leer = alle');
  assert.strictEqual(passtModell({ modelle: 'A2L' }, null), true, 'ohne Modell passt jede');
});

test('lernen: neues Muster anhängen, vorhandenes bestätigen, Konflikte entfernen', () => {
  const db = testDb();
  const neu = db.prepare('INSERT INTO druckdatei (name, muster, platten) VALUES (?, ?, 1)');
  const a = Number(neu.run('A', 'kappe 8').lastInsertRowid);
  const b = Number(neu.run('B', 'kappe 12er\n/^deckel/').lastInsertRowid);
  const muster = (id) => db.prepare('SELECT muster FROM druckdatei WHERE id = ?').get(id).muster;

  assert.strictEqual(finden(db, 'Kappe_12er_neu.3mf'), null);
  assert.deepStrictEqual(lernen(db, 'Kappe_12er_neu.3mf', a), { gelernt: true, bestaetigt: false, muster: 'kappe 12er neu', konflikt: null, auch: [] });
  assert.strictEqual(muster(a), 'kappe 8\nkappe 12er neu');
  assert.strictEqual(finden(db, 'KAPPE-12er-neu.gcode.3mf').id, a);

  assert.deepStrictEqual(lernen(db, 'kappe_12er_neu.gcode', a), { gelernt: false, bestaetigt: true, muster: 'kappe 12er neu', konflikt: null, auch: [] });
  assert.strictEqual(muster(a), 'kappe 8\nkappe 12er neu', 'unverändert');

  // gleicher Name war bei B exakt eingetragen → wandert zu A
  assert.strictEqual(finden(db, 'Kappe_12er.3mf').id, b);
  lernen(db, 'Kappe_12er.3mf', a);
  assert.strictEqual(finden(db, 'Kappe_12er.3mf').id, a);
  assert.strictEqual(muster(b), '/^deckel/', 'Regex bleibt');

  // Regex von B passt, soll aber zu A → exakter Eintrag bei A gewinnt
  assert.strictEqual(finden(db, 'Deckel_Rund.3mf').id, b);
  lernen(db, 'Deckel_Rund.3mf', a);
  assert.strictEqual(finden(db, 'Deckel_Rund.3mf').id, a);

  assert.throws(() => lernen(db, 'x.3mf', 999), /nicht gefunden/);
  assert.deepStrictEqual(lernen(db, '', a), { gelernt: false, bestaetigt: false, muster: '', konflikt: null, auch: [] });
});

test('lernen: Regex-Sammelmuster einer anderen „alle"-Druckdatei → konflikt andere; Farm mit nur einem Modell → Name wandert wie bisher', () => {
  const neu = (db, name, muster) => Number(db.prepare('INSERT INTO druckdatei (name, muster, platten) VALUES (?, ?, 1)').run(name, muster).lastInsertRowid);
  const muster = (db) => db.prepare('SELECT id, muster FROM druckdatei ORDER BY id').all();
  // Drucker P2S, A1, ENDER5MAX: A fängt „teil…" per Regex für alle Modelle; der exakte Name bei B würde
  // ihn auch für A1 und ENDER5MAX zu B umlenken – beide haben ihn schon gedruckt → nichts gelernt, nichts geschrieben
  let db = testDb();
  let a = neu(db, 'A', '/^teil/');
  let b = neu(db, 'B', '');
  db.prepare(`INSERT INTO job (drucker_id, fingerabdruck, datei, ergebnis)
    VALUES ('a1-1', 'j-a1', 'Teil_X.gcode.3mf', 'fertig'), ('e5m-1', 'j-e5m', 'teil x', 'fertig')`).run();
  const vorher = muster(db);
  assert.deepStrictEqual(lernen(db, 'Teil_X.3mf', b, { modell: 'P2S' }), {
    gelernt: false, bestaetigt: false, muster: 'teil x', auch: [],
    konflikt: { grund: 'andere', modelle: [{ modell: 'A1', id: a, name: 'A' }, { modell: 'ENDER5MAX', id: a, name: 'A' }] },
  });
  assert.deepStrictEqual(muster(db), vorher);
  assert.strictEqual(finden(db, 'Teil_X.3mf', { modell: 'P2S' }).id, a);
  // nur P2S-Drucker: keine anderen Modelle → der Name wandert von A zu B wie bisher
  const p2s = (i) => ({ id: `p2s-${i}`, name: `P2S-${i}`, modell: 'P2S', adapter: 'bambu', seriennummer: `SN-P2S-${i}`, kamera: 'keine', printflow: 0 });
  db = testDb({ drucker: [p2s(1), p2s(2)] });
  a = neu(db, 'A', 'teil x');
  b = neu(db, 'B', '');
  assert.deepStrictEqual(lernen(db, 'Teil_X.3mf', b, { modell: 'P2S' }), { gelernt: true, bestaetigt: false, muster: 'teil x', konflikt: null, auch: [] });
  assert.deepStrictEqual(muster(db), [{ id: a, muster: '' }, { id: b, muster: 'teil x' }]);
  assert.strictEqual(finden(db, 'Teil_X.3mf', { modell: 'P2S' }).id, b);
});
