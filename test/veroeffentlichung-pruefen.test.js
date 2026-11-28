// tools/veroeffentlichung-pruefen.js: findet, was nicht nach außen darf, und nennt nur Datei:Zeile und Art.
// Die „echten" Werte hier werden zusammengesetzt, damit diese Datei selbst sauber bleibt.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const pruefung = require('../tools/veroeffentlichung-pruefen');

const j = (...t) => t.join('');
const LAN_IP = ['192', '168', '7', '23'].join('.');
const TS_IP = ['100', '101', '2', '3'].join('.');
const TAILNET = j('tail', '9f8e7d', '.ts', '.net');
const MAIL = j('jemand', '@', 'firma-intern', '.de');
const SERIE = j('01', 'P09', 'C4', '71900123');
const GEHEIM_WORT = j('Gold', 'fisch', 'hof');
const SCHLUESSEL = j('-----BEGIN ', 'PRIVATE KEY-----');

function baum(dateien) {
  const basis = fs.mkdtempSync(path.join(os.tmpdir(), 'hexfarm-pruef-'));
  for (const [rel, inhalt] of Object.entries(dateien)) {
    fs.mkdirSync(path.dirname(path.join(basis, rel)), { recursive: true });
    fs.writeFileSync(path.join(basis, rel), inhalt);
  }
  return basis;
}

test('findet jede Art an der richtigen Zeile und lässt Beispielwerte in Ruhe', () => {
  const sperrliste = pruefung.sperrlisteLesen(`# Kommentar\n\n${GEHEIM_WORT}\nhof-x\n`);
  const f = (text, rel = 'src/a.js') => pruefung.dateiPruefen(rel, text, sperrliste).map((x) => `${x.zeile} ${x.art}`);
  assert.deepStrictEqual(f(`ok\nhost = '${LAN_IP}'\nnoch ok`), ['2 private IP address']);
  assert.deepStrictEqual(f(`ts ${TS_IP}`), ['1 private IP address'], 'Tailscale (CGNAT 100.64/10)');
  assert.deepStrictEqual(f("'loopback, 172.16.0.0/12' · 127.0.0.1 · 192.0.2.10 · 100.64.0.x · 1.2.3.4"), [], 'Netze, Loopback, Doku-Adressen, Platzhalter');
  assert.deepStrictEqual(f("'172.17.0.1' (Docker-Bridge) · 100.64.0.10 (Beispiel-Tailnet)"), []);
  assert.deepStrictEqual(f(`Tailnet ${['100', '64', '1', '10'].join('.')}`), ['1 private IP address'], 'nur 100.64.0.x ist Beispiel');
  assert.deepStrictEqual(f(`https://p.${TAILNET}`), ['1 tailnet name (*.ts.net)']);
  assert.deepStrictEqual(f('https://quelle.tail1234.ts.net · hexfarm.test.ts.net · <tailnet>.ts.net'), []);
  assert.deepStrictEqual(f(`mailto:${MAIL}`), ['1 email address']);
  assert.deepStrictEqual(f('du@example.org · rtsps://bblp:code@127.0.0.1:322 · boxcolor=black@0.6'), []);
  assert.deepStrictEqual(f(j('https://nutzer:pw@', 'firma-intern.de/x · https://fcm.googleapis.com@', 'evil.com/x')), [], 'Zugangsdaten in URLs sind keine Adressen');
  assert.deepStrictEqual(f(`PUSH_KONTAKT=mailto:${MAIL}`), ['1 email address'], 'mailto: zählt');
  assert.deepStrictEqual(f(`"seriennummer": "${SERIE}"`), ['1 serial number?']);
  assert.deepStrictEqual(f("'0500060000020070', 'ABCDEF0123456789'"), [], 'HMS-Codes (hex) sind keine Seriennummern');
  assert.deepStrictEqual(f(SCHLUESSEL), ['1 private key']);
  assert.deepStrictEqual(f(SCHLUESSEL, 'test/fixtures/tls/schluessel.pem'), [], 'Test-Schlüssel dürfen');
  assert.deepStrictEqual(f(j('cd /Us', 'ers/jemand/x')), ['1 path from the Mac']);
  assert.deepStrictEqual(f(j('siehe ~/.cl', 'aude/plans/x.md')), ['1 path to plans/notes']);
  assert.deepStrictEqual(f(`Hof: ${GEHEIM_WORT.toUpperCase()} und hof-x`), ['1 block list line 3', '1 block list line 4']);
  assert.deepStrictEqual(f(`${GEHEIM_WORT}weg`), [], 'Wörter der Sperrliste nur als ganzes Wort');
  assert.deepStrictEqual(f('{}', 'src/drucker/hms_texte.json'), ['0 Bambu-Meldungstabelle (fremde Texte)']);
  assert.deepStrictEqual(f(`${LAN_IP} und ${LAN_IP}`), ['1 private IP address'], 'je Zeile und Art einmal');
});

test('Bericht und Aufruf: nur Datei:Zeile und Art, nie der Wert; --streng gibt Ausgang 1', () => {
  const basis = baum({
    'README.md': `Kontakt ${MAIL}\n`,
    'src/x.js': `const ip = '${LAN_IP}';\nconst sn = '${SERIE}';\n`,
    'node_modules/paket/index.js': `'${LAN_IP}'`,
    'bild.png': Buffer.from([0x89, 0x50, 0, 0, 0x31, 0x39, 0x32]),
    'sauber.js': 'module.exports = 1;\n',
  });
  const sperr = path.join(basis, '..', `${path.basename(basis)}-sperr.txt`);
  fs.writeFileSync(sperr, `${GEHEIM_WORT}\n`);
  fs.appendFileSync(path.join(basis, 'sauber.js'), `// ${GEHEIM_WORT}\n`);

  const ausgabe = [];
  const alt = console.log;
  console.log = (t = '') => ausgabe.push(String(t));
  let code;
  let code2;
  try {
    code = pruefung.main(['--ordner', basis, '--sperrliste', sperr]);
    code2 = pruefung.main(['--ordner', basis, '--sperrliste', sperr, '--streng']);
  } finally {
    console.log = alt;
  }
  const text = ausgabe.join('\n');
  assert.strictEqual(code, 0, 'ohne --streng nur Bericht');
  assert.strictEqual(code2, 1);
  for (const zeile of ['README.md:1  email address', 'src/x.js:1  private IP address', 'src/x.js:2  serial number?', 'sauber.js:2  block list line 1']) {
    assert.ok(text.includes(zeile), `${zeile}\n${text}`);
  }
  assert.ok(text.includes('4 findings in 3 files:'), text);
  assert.ok(text.includes('4 files checked, block list with 1 entries.'), 'node_modules zählt nicht mit');
  for (const geheim of [LAN_IP, MAIL, SERIE, GEHEIM_WORT, GEHEIM_WORT.toLowerCase()]) assert.ok(!text.includes(geheim), 'kein Wert im Bericht');

  ausgabe.length = 0;
  console.log = (t = '') => ausgabe.push(String(t));
  try {
    assert.strictEqual(pruefung.main(['--ordner', baum({ 'a.js': 'x\n' }), '--sperrliste', path.join(basis, 'gibt-es-nicht.txt'), '--streng']), 0);
  } finally {
    console.log = alt;
  }
  assert.ok(ausgabe.join('\n').includes('Note: no block list'));
  assert.ok(ausgabe.join('\n').includes('Nothing found.'));
});

test('Im Repo: git liefert die Dateien samt neuer, ohne ignorierte; diese Datei und das Werkzeug sind selbst sauber', () => {
  const wurzel = path.join(__dirname, '..');
  const dateien = pruefung.gitDateien(wurzel);
  assert.ok(dateien.includes('tools/veroeffentlichung-pruefen.js') && dateien.includes('test/veroeffentlichung-pruefen.test.js'));
  assert.ok(!dateien.some((d) => d.startsWith('node_modules/') || d.startsWith('data-dev/') || d === '.env'));
  const funde = pruefung.pruefen({ basis: wurzel, dateien: ['tools/veroeffentlichung-pruefen.js', 'test/veroeffentlichung-pruefen.test.js'] });
  assert.deepStrictEqual(funde, []);
});

// Blockierend: findet die Prüfung im Repo etwas, schlägt npm test fehl (auch in der CI, dort ohne Sperrliste).
// Die Sperrliste nimmt sie wie das Werkzeug: $SPERRLISTE oder ../hex-farm-intern/sperrliste.txt neben dem Repo.
test('Das ganze Repo ist sauber (wie tools/veroeffentlichung-pruefen.js --streng) – sonst schlägt npm test fehl', () => {
  const wurzel = path.join(__dirname, '..');
  const kandidaten = [process.env.SPERRLISTE, path.join(wurzel, '..', 'hex-farm-intern', 'sperrliste.txt'),
    path.join(wurzel, '..', '..', '..', '..', 'hex-farm-intern', 'sperrliste.txt')].filter(Boolean); // auch aus .claude/worktrees/<name>
  const datei = kandidaten.find((k) => fs.existsSync(k));
  const sperrliste = datei ? pruefung.sperrlisteLesen(fs.readFileSync(datei, 'utf8')) : [];
  // fremde Texte (Bambus Meldungstabelle) liegen, wenn überhaupt, neben der Sperrliste in daten/
  const fremdDatei = datei && path.join(path.dirname(datei), 'daten', 'hms_texte.json');
  const fremd = fremdDatei && fs.existsSync(fremdDatei) ? pruefung.fremdtexteLesen(JSON.parse(fs.readFileSync(fremdDatei, 'utf8'))) : null;
  const funde = pruefung.pruefen({ basis: wurzel, dateien: pruefung.gitDateien(wurzel), sperrliste, fremd });
  assert.deepStrictEqual(funde.map((f) => `${f.datei}:${f.zeile} ${f.art}`), [], 'Fundstellen (nur Datei:Zeile und Art)');
});

test('Endprüfung 26.11.: Sperrliste gilt auch für Dateinamen; Folgen ab 6 Wörtern aus fremden Texten werden gefunden, kürzere nicht', () => {
  const { dateiPruefen, sperrlisteLesen, fremdtexteLesen } = require('../tools/veroeffentlichung-pruefen');
  const liste = sperrlisteLesen('# Kommentar\ngeheimname\n');
  assert.deepStrictEqual(dateiPruefen('test/geheimname.test.js', 'nichts', liste).map((f) => [f.zeile, f.art]), [[0, 'block list line 2 (file name)']]);
  assert.deepStrictEqual(dateiPruefen('test/anders.test.js', 'nichts', liste), []);
  const fremd = fremdtexteLesen({ quelle: 'Herkunft der Tabelle mit sechs oder mehr Wörtern darin', hms: { A: 'Die Klappe des Geräts ist offen, bitte schließen Sie sie.', B: { '*': 'Zu kurz.' } } });
  const arten = (t) => dateiPruefen('src/x.js', t, [], fremd).map((f) => f.art);
  assert.deepStrictEqual(arten("text: 'die Klappe des Geräts ist offen – bitte'"), ['third-party text (message table)'], 'Groß/klein und Satzzeichen egal');
  assert.deepStrictEqual(arten("text: 'Klappe des Geräts ist offen'"), [], 'fünf Wörter sind zu allgemein');
  assert.deepStrictEqual(arten('Herkunft der Tabelle mit sechs oder mehr Wörtern'), [], 'Angaben zur Tabelle selbst zählen nicht');
});


test('Sicherheitsprüfung 18.11.: Geheimnisse mit Wert, Passwort-Hashes und GitHub-Tokens werden gefunden – Verweise, Platzhalter, Testwerte nicht', () => {
  const { dateiPruefen } = require('../tools/veroeffentlichung-pruefen');
  const arten = (t, rel = 'x.env') => dateiPruefen(rel, t).map((f) => f.art);
  assert.deepStrictEqual(arten(`SESSION_SECRET=${'a1b2'.repeat(8)}`), ['secret with value (SESSION_SECRET)']);
  assert.deepStrictEqual(arten(`PRINTER_P2S_1_CODE=${'ab12'.repeat(2)}`), ['secret with value (PRINTER_P2S_1_CODE)'], 'englischer Name (0.11.0)');
  assert.deepStrictEqual(arten(`VAPID_PRIVATE=${'Zz9_'.repeat(10)}`), ['secret with value (VAPID_PRIVATE)'], 'englischer Name (0.11.0)');
  assert.deepStrictEqual(arten(`  export DRUCKER_P2S_1_CODE="${'ab12'.repeat(2)}"`), ['secret with value (DRUCKER_P2S_1_CODE)']);
  assert.deepStrictEqual(arten(`const o = { VAPID_PRIVAT: '${'Zz9_'.repeat(10)}' };`, 'src/x.js'), ['secret with value (VAPID_PRIVAT)']);
  assert.ok(arten(`h = '${['scrypt', '16384', '0011223344556677', 'aabbccddeeff00112233445566778899'].join(':')}'`).includes('password hash (LOGIN_HASH)'));
  assert.deepStrictEqual(arten(`t = '${'gh' + 'p_'}${'A1'.repeat(18)}'`), ['GitHub token']);
  assert.deepStrictEqual(arten("DRUCKER_X_CODE: 'geheim12'", 'test/x.test.js'), [], 'Testwert nur unter test/');
  for (const ok of ['cfg.SESSION_SECRET = g.SESSION_SECRET;', 'SESSION_SECRET=<zufällig>', 'SESSION_SECRET=',
    "const STROM_CODE = '03008007';", 'HEXFARM_CODE=<LAN-Code> node tools/mitschnitt.js']) {
    assert.deepStrictEqual(arten(ok), [], ok);
  }
  // selbst erzeugte Test-Zertifikate (beide Ordner) dürfen private Schlüssel enthalten, sonst nirgends
  const pem = `${'-'.repeat(5)}BEGIN PRIVATE KEY${'-'.repeat(5)}`;
  assert.deepStrictEqual(arten(pem, 'test/fixtures/tls-anders/key.pem'), []);
  assert.deepStrictEqual(arten(pem, 'src/key.pem'), ['private key']);
});

test('Nachprüfung 24.11.: JSON/YAML-Geheimnisse, Testwerte nur unter test/, weitere Tokens, PGP, Geheimnis-Dateien', () => {
  const { dateiPruefen } = require('../tools/veroeffentlichung-pruefen');
  const arten = (t, rel = 'x.yml') => dateiPruefen(rel, t).map((f) => f.art);
  assert.deepStrictEqual(arten(`{ "SESSION_SECRET": "${'a1b2'.repeat(8)}" }`, 'x.json'), ['secret with value (SESSION_SECRET)']);
  assert.deepStrictEqual(arten(`SESSION_SECRET: ${'Zz9_'.repeat(4)}`), ['secret with value (SESSION_SECRET)']);
  assert.deepStrictEqual(arten(`DRUCKER_P2S_1_CODE=geheim${'12'.repeat(2)}`, 'deploy/x.env'), ['secret with value (DRUCKER_P2S_1_CODE)'], 'außerhalb test/ zählt auch „geheim…"');
  assert.deepStrictEqual(arten(`DRUCKER_P2S_1_CODE=geheim${'12'.repeat(2)}`, 'test/x.test.js'), []);
  assert.deepStrictEqual(arten('  LOGIN_HASH: hashErzeugen(pw),', 'src/x.js'), [], 'Ausdruck, kein Wert');
  assert.deepStrictEqual(arten(`k = '${'tskey'}-auth-${'k1A2b3C4d5E6'}'`), ['access token (Tailscale, npm, Slack, AWS …)']);
  assert.deepStrictEqual(arten(`${'npm'}_${'A1b2C3d4'.repeat(5)}`), ['access token (Tailscale, npm, Slack, AWS …)']);
  assert.deepStrictEqual(arten(`${'-'.repeat(5)}BEGIN PGP PRIVATE KEY BLOCK${'-'.repeat(5)}`), ['private key']);
  for (const rel of ['daten/geheim/x', 'drucker-codes.json', 'a/.npmrc', 'id_ed25519']) {
    assert.ok(dateiPruefen(rel, '').some((f) => f.art === 'Datei mit Geheimnissen (Zugangscodes, Schlüssel)'), rel);
  }
});
