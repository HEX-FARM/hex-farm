// Sprache (0.11.0): englischer Text im Code, deutsche Tabelle src/sprache/de.json – vollständig, ohne Reste,
// gleiche Platzhalter; Auswahl beim Start (UI_LANGUAGE vor Einstellung, neue Datenbank en, bestehende de)
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const sprache = require('../src/sprache');
const db = require('../src/db');
const { testDb } = require('./helfer/testDb');
const wartungVorgaben = require('../src/wartung/vorgaben');

const SRC = path.join(__dirname, '..', 'src');
const alleDateien = (ordner) => fs.readdirSync(ordner, { withFileTypes: true }).flatMap((e) => (e.isDirectory()
  ? alleDateien(path.join(ordner, e.name)) : e.name.endsWith('.js') ? [path.join(ordner, e.name)] : []));
// src/ und seed/ (Katalog-Import) – Werkzeuge in tools/ sprechen nur englisch
const QUELLEN = [...alleDateien(SRC), ...alleDateien(path.join(SRC, '..', 'seed'))]
  .map((f) => ({ datei: path.relative(SRC, f), text: fs.readFileSync(f, 'utf8') }));
const imCode = () => {
  const alle = new Map();
  for (const q of QUELLEN) for (const s of sprache.texteIn(q.text)) if (!alle.has(s)) alle.set(s, q.datei);
  return alle;
};
const platzhalter = (s) => [...String(s).matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join(',');

test('Sprache: jeder Text im Code hat einen deutschen Eintrag, keiner ist übrig, Platzhalter passen', () => {
  const code = imCode();
  const fehlt = [...code].filter(([s]) => !Object.prototype.hasOwnProperty.call(sprache.DE, s)).map(([s, d]) => `${d}: ${s}`);
  assert.deepStrictEqual(fehlt, [], 'ohne deutschen Eintrag');
  const uebrig = Object.keys(sprache.DE).filter((s) => !code.has(s));
  assert.deepStrictEqual(uebrig, [], 'in de.json, aber nicht im Code');
  const anders = Object.entries(sprache.DE).filter(([en, de]) => platzhalter(en) !== platzhalter(de)).map(([en]) => en);
  assert.deepStrictEqual(anders, [], 'Platzhalter unterschiedlich');
  const leer = Object.entries(sprache.DE).filter(([en, de]) => !String(de).trim() || !en.trim()).map(([en]) => en);
  assert.deepStrictEqual(leer, [], 'leere Einträge');
});

test('Sprache: Dateien mit t/th/tn/T verwenden diese Namen nicht für eigene Variablen', () => {
  const BINDUNG = /(?:\(\s*|,\s*)(?:t|th|tn|T)\s*(?:\)\s*=>|,[^()]*\)\s*=>)|\b(?:const|let|var)\s+(?:t|th|tn|T)\b|\bfunction\s*\w*\s*\([^)]*\b(?:t|th|tn|T)\b(?!\s*\()[^)]*\)/;
  const schlecht = QUELLEN.filter((q) => /require\([^)]*sprache['"]\)/.test(q.text) && q.datei !== path.join('sprache', 'index.js'))
    .filter((q) => BINDUNG.test(q.text.replace(/^\s*\/\/.*$/gm, ''))).map((q) => q.datei);
  assert.deepStrictEqual(schlecht, []);
});

test('Sprache: Texte stehen direkt im Aufruf – t(bedingung ? \'a\' : \'b\') fände die Prüfung nicht', () => {
  const TERNAER = /(?<![\w.$])(?:t|tx|th)\(\s*[^'"`\s)][^,)'"`]*\?\s*['"]/;
  const schlecht = QUELLEN.filter((q) => TERNAER.test(q.text.replace(/^\s*\/\/.*$/gm, ''))).map((q) => q.datei);
  assert.deepStrictEqual(schlecht, []);
});

test('Sprache: t, th, tn, Platzhalter und Umschalten', () => {
  const vorher = sprache.aktuell();
  try {
    assert.strictEqual(sprache.setzen('en'), 'en');
    assert.strictEqual(sprache.t('{a} and {b}', { a: 1, b: '<x>' }), '1 and <x>');
    assert.strictEqual(sprache.th('<{a}>', { a: '<b>x</b>' }), '&lt;<b>x</b>&gt;');
    assert.strictEqual(sprache.tx('a "b" & <c>'), 'a "b" &amp; &lt;c&gt;', 'Inhalt: Anführungszeichen bleiben');
    assert.strictEqual(sprache.tn(1, 'one plate', '{n} plates'), 'one plate');
    assert.strictEqual(sprache.tn(3, 'one plate', '{n} plates'), '3 plates');
    assert.strictEqual(sprache.t('{fehlt} bleibt'), '{fehlt} bleibt');
    assert.strictEqual(sprache.locale(), 'en-GB');
    assert.strictEqual(sprache.setzen('fr'), 'en', 'Unbekanntes ändert nichts');
    assert.strictEqual(sprache.setzen(' DE '), 'de');
    assert.strictEqual(sprache.locale(), 'de-DE');
    assert.strictEqual(sprache.t('Text ohne Eintrag'), 'Text ohne Eintrag');
    assert.strictEqual(sprache.lesen('xx'), null);
  } finally {
    sprache.setzen(vorher);
  }
});

test('Sprache: Literale im Quelltext werden gefunden (auch tn und Escapes)', () => {
  const s = sprache.texteIn(`t('A'); th("B {x}"); tn(z.length, 'one C', '{n} Cs'); T('D\\'s'); tx('E'); txn(n, 'one F', '{n} Fs'); x.t('nein'); set('nein'); t(\`nein\`)`);
  assert.deepStrictEqual([...s].sort(), ['A', 'B {x}', "D's", 'E', 'one C', '{n} Cs', 'one F', '{n} Fs'].sort());
});

test('Sprache: neue Datenbank englisch, bestehende deutsch; Wartungsaufgaben einmal übersetzt', () => {
  const neu = db.oeffnen(':memory:');
  assert.strictEqual(db.einstellung(neu, 'sprache'), 'en');
  assert.strictEqual(db.einstellung(neu, 'vorgaben_uebersetzen'), '1');
  assert.strictEqual(wartungVorgaben.uebersetzen(neu, 'en'), Object.keys(wartungVorgaben.ENGLISCH).length);
  assert.strictEqual(db.einstellung(neu, 'vorgaben_uebersetzen'), null);
  const namen = neu.prepare('SELECT name FROM wartung_aufgabe ORDER BY sortierung').all().map((a) => a.name);
  assert.deepStrictEqual(namen.slice(0, 2), ['Check belts', 'Check nozzle']);
  assert.ok(namen.includes('Other'));
  assert.strictEqual(wartungVorgaben.uebersetzen(neu, 'en'), 0, 'nur einmal');

  const deutsch = db.oeffnen(':memory:');
  assert.strictEqual(wartungVorgaben.uebersetzen(deutsch, 'de'), 0);
  assert.strictEqual(db.einstellung(deutsch, 'vorgaben_uebersetzen'), null);
  assert.strictEqual(deutsch.prepare('SELECT name FROM wartung_aufgabe ORDER BY sortierung LIMIT 1').get().name, 'Riemen prüfen');

  const alt = testDb(); // Farm von vor 0.10/0.11
  assert.strictEqual(db.einstellung(alt, 'sprache'), 'de');
  assert.strictEqual(db.einstellung(alt, 'vorgaben_uebersetzen'), null);
  assert.strictEqual(wartungVorgaben.uebersetzen(alt, 'en'), 0, 'bestehende Aufgaben bleiben');
});
