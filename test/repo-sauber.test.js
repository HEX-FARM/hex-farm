// Was auf den Pi geht (src/, tools/, deploy/), enthält keinen Pfad vom Mac: ein fest eingetragener
// Repo- oder Scratch-Pfad (etwa WURZEL in tools/pruefung.js) liefe hier, auf dem Pi aber nicht.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const WURZEL = path.join(__dirname, '..');
const MAC_PFAD = /\/Users\/|\/private\/tmp/;

test('STATISCH: kein Pfad vom Mac (Benutzer- oder Temp-Ordner) in src/, tools/ und deploy/', () => {
  const treffer = [];
  for (const ordner of ['src', 'tools', 'deploy']) {
    let dateien = 0;
    (function durchsuchen(o) {
      for (const eintrag of fs.readdirSync(o, { withFileTypes: true })) {
        if (eintrag.name.startsWith('.')) continue; // .env & Co. liest kein Test
        const p = path.join(o, eintrag.name);
        if (eintrag.isDirectory()) { durchsuchen(p); continue; }
        if (!eintrag.isFile()) continue;
        dateien += 1;
        if (MAC_PFAD.test(fs.readFileSync(p, 'utf8'))) treffer.push(path.relative(WURZEL, p));
      }
    }(path.join(WURZEL, ordner)));
    assert.ok(dateien > 0, `${ordner}/ wurde durchsucht`);
  }
  assert.deepStrictEqual(treffer, [], `Pfad vom Mac in: ${treffer.join(', ')}`);
});
