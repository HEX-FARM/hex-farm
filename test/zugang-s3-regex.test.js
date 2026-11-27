// S3: ReDoS-Schutz der Katalog-Muster lässt sich nicht mehr umgehen.
const test = require('node:test');
const assert = require('node:assert');
const zuordnung = require('../src/katalog/zuordnung');

test('S3: jede Wiederholung hinter einer Gruppe wird abgelehnt (auch verschachtelt)', () => {
  for (const boese of [
    '((a+))+$', '(((a+)))*x', '(a+)+$', '(a|aa)+', '(a|a)*', '(?:a+)+', '(?:ab)?c', '(a){2,}', '(x)?',
    '(\\w+\\s?)*x', '((ab)*)+',
  ]) {
    assert.strictEqual(zuordnung.regexSicher(boese), false, boese);
  }
});

test('S3: höchstens 3 Wiederholungszeichen je Muster', () => {
  assert.strictEqual(zuordnung.regexSicher('\\w*\\w*\\w*\\w*x'), false);
  assert.strictEqual(zuordnung.regexSicher('a+b+c+d+'), false);
  assert.strictEqual(zuordnung.regexSicher('x.*.*.*.*y'), false); // ('.*.*.*.*' allein wird zu .*.* vereinfacht)
  assert.strictEqual(zuordnung.regexSicher('a{1,9}b{1,9}c{1,9}d{1,9}'), false);
  assert.strictEqual(zuordnung.regexSicher('a+?b+?'), false, 'faule Wiederholung zählt doppelt');
  // drei offene Wiederholungen: seit der Sicherheitsprüfung 18.11. abgelehnt (n⁴ – bis 300 ms je Prüfung)
  assert.strictEqual(zuordnung.regexSicher('\\w*\\w*\\w*x'), false);
  assert.strictEqual(zuordnung.regexSicher('\\w*\\w*x'), true);
  assert.strictEqual(zuordnung.regexSicher('schiene.*v5.*griff'), true);
});

test('S3: maskierte Zeichen und Zeichenklassen zählen nicht, normale Muster bleiben erlaubt', () => {
  for (const gut of ['klemme \\d{2}', '^Korb30', 'schiene_v5', 'a(b)c', '(?:ab)c', '[(]+x', '\\)+x', 'a[)*+?{]b', 'x\\*\\*\\*\\*\\*']) {
    assert.strictEqual(zuordnung.regexSicher(gut), true, gut);
  }
  // weiterhin: Rückverweise, Lookarounds, Überlänge, offene Klasse
  for (const boese of ['(a)\\1', '(?=a)b', '(?<!a)b', '(?<n>a)', 'a'.repeat(201), 'x[a']) {
    assert.strictEqual(zuordnung.regexSicher(boese), false, boese);
  }
});

test('S3: Abgleich mit Umgehungsmustern bleibt schnell (kein Einfrieren)', () => {
  const liste = [
    { id: 1, name: 'b1', muster: '/((a+))+$/', platten: 1, modelle: '', aktiv: 1 },
    { id: 2, name: 'b2', muster: '/\\w*\\w*\\w*\\w*\\w*!/', platten: 1, modelle: '', aktiv: 1 },
    { id: 3, name: 'gut', muster: '/^schiene.*v5$/', platten: 1, modelle: '', aktiv: 1 },
  ];
  const t = Date.now();
  const treffer = zuordnung.findenIn(liste, `${'a'.repeat(150)}?`);
  assert.ok(Date.now() - t < 200, `${Date.now() - t} ms`);
  assert.strictEqual(treffer, null);
  assert.strictEqual(zuordnung.findenIn(liste, 'Schiene_V5.gcode.3mf').id, 3);
});

test('Sicherheitsprüfung 18.11.: höchstens zwei offene Wiederholungen, große Spannen zählen als offen; Prüfung bleibt schnell; Treffer gemerkt', () => {
  for (const [m, soll] of [
    ['a.*.*.*x', false], ['\\w*\\w*\\w*!', false], ['[a-z]*[a-z]*[a-z]*!', false], ['a{2,}b+c*', false],
    ['[a-z]+[a-z]{0,10}[a-z]*!', false], ['a*?b', false], ['x{', false],
    ['halter.*150.*os', true], ['^.*halter.*150.*os.*$', true], ['teil_v?2', true], ['x{3}', true], ['a{0,3}b+c*', true],
  ]) assert.strictEqual(zuordnung.regexSicher(m), soll, m);
  // überflüssiges .* am Anfang/Ende fällt weg (gleichwertig für test()), \.* bleibt ein Punkt
  assert.strictEqual(zuordnung.regexAus('/^.*deckel.*v3.*$/').source, 'deckel.*v3');
  assert.strictEqual(zuordnung.regexAus('/.*.*.*x/').source, '.*.*x');
  assert.strictEqual(zuordnung.regexAus('/teil\\.*/').source, 'teil\\.*');
  assert.ok(zuordnung.regexAus('/^.*deckel.*v3.*$/').test('mein deckel v3 gross'));
  // die langsamsten erlaubten Muster auf 160 Zeichen: deutlich unter 100 ms (vorher bis 300 ms je Prüfung)
  const name = 'a'.repeat(160);
  for (const m of ['/.*.*.*x/', '/\\w*\\w*!/', '/[a-z]+[a-z]{0,3}[a-z]*!/', '/a+a+b/']) {
    const re = zuordnung.regexAus(m);
    const t = process.hrtime.bigint();
    re.test(name);
    assert.ok(Number(process.hrtime.bigint() - t) / 1e6 < 100, m);
  }
  // gleiche Frage ein zweites Mal: aus dem Speicher
  const liste = [{ id: 1, name: 'r', muster: '/\\w*\\w*!/', platten: 1, modelle: '', aktiv: 1 }];
  const t = process.hrtime.bigint();
  for (let i = 0; i < 200; i += 1) zuordnung.findenIn(liste, name, { modell: 'P2S' });
  assert.ok(Number(process.hrtime.bigint() - t) / 1e6 < 200, '200 gleiche Abfragen');
});

test('Nachprüfung 24.11.: Alternativen ohne Wiederholungszeichen ((a|a)(a|a)…b) begrenzt, leere Alternativen abgelehnt', () => {
  for (const [m, soll] of [
    [`${'(a|a)'.repeat(20)}b`, false], [`${'(.|.)'.repeat(4)}#`, false], ['(|a)(|a)x', false], ['(a|)x', false], ['a||b', false],
    ['(?:|a)x', false], ['(a|b)(c|d)(e|f)(g|h)', false],
    ['(deckel|halter)_v3', true], ['(a|b)(c|d)(e|f)x', true], ['teil|halter', true], ['(x(a|b))y', true],
  ]) assert.strictEqual(zuordnung.regexSicher(m), soll, m);
  const name = 'a'.repeat(160);
  for (const m of ['/(.|.)(.|.)(.|.).*.*#/', '/(a|a)(a|a)(a|a)b/']) {
    const re = zuordnung.regexAus(m);
    const t = process.hrtime.bigint();
    re.test(name);
    assert.ok(Number(process.hrtime.bigint() - t) / 1e6 < 200, m);
  }
});
