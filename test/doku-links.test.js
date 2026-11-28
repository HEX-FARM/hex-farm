// Doku: jeder relative Link und jedes Bild in README, Anleitungen und den Projekt-Dateien zeigt auf eine vorhandene Datei,
// Sprungmarken (#…) auf eine vorhandene Überschrift (wie GitHub sie bildet); jede englische Anleitung hat ihr deutsches
// Gegenstück und umgekehrt
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const WURZEL = path.join(__dirname, '..');
const DOKU = ['README.md', 'README.de.md', 'SECURITY.md', 'CONTRIBUTING.md', 'CHANGELOG.md',
  ...fs.readdirSync(path.join(WURZEL, 'docs')).filter((f) => f.endsWith('.md')).map((f) => `docs/${f}`),
  ...fs.readdirSync(path.join(WURZEL, 'docs', 'de')).filter((f) => f.endsWith('.md')).map((f) => `docs/de/${f}`)];

// Sprungmarke wie GitHub: klein, Satzzeichen weg (Buchstaben inkl. Umlaute, Ziffern, Leerzeichen, - und _ bleiben), Leerzeichen → -
const marke = (titel) => titel.trim().toLowerCase().replace(/[^\p{L}\p{N} _-]/gu, '').replace(/ /g, '-');
const marken = (text) => new Set(text.split('\n').filter((z) => /^#{1,6} /.test(z)).map((z) => marke(z.replace(/^#+ /, ''))));

test('Doku: relative Links und Bilder zeigen auf vorhandene Dateien und Überschriften', () => {
  const fehler = [];
  for (const datei of DOKU) {
    const text = fs.readFileSync(path.join(WURZEL, datei), 'utf8').replace(/```[\s\S]*?```/g, '');
    const ziele = [...text.matchAll(/\]\(([^)\s]+)\)/g), ...text.matchAll(/<img[^>]*\ssrc="([^"]+)"/g)].map((m) => m[1]);
    for (const ziel of ziele) {
      if (/^(https?:|mailto:)/.test(ziel)) continue;
      const [teil, sprung] = ziel.split('#');
      const pfad = teil ? path.join(path.dirname(path.join(WURZEL, datei)), teil) : path.join(WURZEL, datei);
      if (!fs.existsSync(pfad)) { fehler.push(`${datei}: ${ziel} – Datei fehlt`); continue; }
      if (sprung && pfad.endsWith('.md') && !marken(fs.readFileSync(pfad, 'utf8')).has(sprung)) fehler.push(`${datei}: ${ziel} – Überschrift fehlt`);
    }
  }
  assert.deepStrictEqual(fehler, []);
});

test('Doku: englische und deutsche Fassung verweisen aufeinander; alle Screenshots werden genutzt', () => {
  const paare = [['README.md', 'README.de.md'], ['docs/getting-started.md', 'docs/de/erste-schritte.md'],
    ['docs/installation.md', 'docs/de/installation.md'], ['docs/using.md', 'docs/de/bedienung.md'],
    ['docs/configuration.md', 'docs/de/konfiguration.md'], ['docs/demand-source.md', 'docs/de/bedarfsquelle.md'],
    ['docs/development.md', 'docs/de/entwicklung.md']];
  for (const [en, de] of paare) {
    const t = (f) => fs.readFileSync(path.join(WURZEL, f), 'utf8');
    assert.ok(t(en).includes(path.relative(path.dirname(en), de).split(path.sep).join('/')), `${en} → ${de}`);
    assert.ok(t(de).includes(path.relative(path.dirname(de), en).split(path.sep).join('/')), `${de} → ${en}`);
  }
  const alle = DOKU.map((f) => fs.readFileSync(path.join(WURZEL, f), 'utf8')).join('\n');
  // englische Bilder in docs/bilder/, deutsche in docs/bilder/de/ – je Sprache derselbe Satz, jedes Bild wird gezeigt
  const bilder = (ordner) => fs.readdirSync(path.join(WURZEL, 'docs', ...ordner)).filter((f) => f.endsWith('.webp')).sort();
  assert.deepStrictEqual(bilder(['bilder', 'de']), bilder(['bilder']), 'deutsche und englische Screenshots: dieselben Dateien');
  for (const bild of bilder(['bilder'])) {
    assert.ok(alle.includes(`bilder/${bild}`), `bilder/${bild} wird nirgends gezeigt`);
    assert.ok(alle.includes(`bilder/de/${bild}`), `bilder/de/${bild} wird nirgends gezeigt`);
  }
  // die deutsche Doku zeigt die deutschen Bilder, die englische die englischen
  for (const datei of DOKU) {
    const text = fs.readFileSync(path.join(WURZEL, datei), 'utf8');
    const deutsch = datei === 'README.de.md' || datei.startsWith('docs/de/');
    for (const m of text.matchAll(/bilder\/((?:de\/)?)[a-z-]+\.webp/g)) assert.strictEqual(Boolean(m[1]), deutsch, `${datei}: ${m[0]}`);
  }
});
