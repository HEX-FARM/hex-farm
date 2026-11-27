// Installer und Release: tools/release-bauen.sh und install.sh – gegen einen nachgebauten Rechner (eigenes HOME, Attrappen für
// sudo, systemctl, journalctl, curl, npm und tailscale). Das Release kommt echt aus release-bauen.sh --arbeitsstand.
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const WURZEL = path.join(__dirname, '..');
const NODE_BIN = path.dirname(process.execPath);
const V = require('../package.json').version;
const sha = (datei) => crypto.createHash('sha256').update(fs.readFileSync(datei)).digest('hex');
const ausfuehrbar = (datei, inhalt) => { fs.writeFileSync(datei, inhalt); fs.chmodSync(datei, 0o755); };
const tmp = (name) => fs.mkdtempSync(path.join(os.tmpdir(), `hexfarm-${name}-`));
const sh = (args, opt = {}) => spawnSync('/bin/bash', args, { encoding: 'utf8', timeout: 120000, ...opt });

// ---- Releases: echtes aus dem Arbeitsstand, dazu Varianten mit anderer Version ----
let releases = null;
function releaseOrdner() {
  if (releases) return releases;
  const ordner = tmp('release');
  const r = sh([path.join(WURZEL, 'tools', 'release-bauen.sh'), '--arbeitsstand', '--repo', 'beispiel/hex-farm', '--ziel', ordner], { cwd: WURZEL });
  assert.strictEqual(r.status, 0, r.stdout + r.stderr);
  releases = { ordner, varianten: new Map() };
  return releases;
}
function summen(ordner) {
  const zeilen = fs.readdirSync(ordner).filter((f) => f.endsWith('.tar.gz') || f === 'install.sh').sort().map((f) => `${sha(path.join(ordner, f))}  ${f}`);
  fs.writeFileSync(path.join(ordner, 'SHA256SUMS'), `${zeilen.join('\n')}\n`);
}
// Release mit anderer Version (gleicher Inhalt); aendern(ordner) kann das Programm vorher anpassen
function variante(v, { aendern = null, name = v } = {}) {
  const { ordner, varianten } = releaseOrdner();
  const schluessel = `${v}|${name}|${aendern ? aendern.toString() : ''}`;
  if (varianten.has(schluessel)) return varianten.get(schluessel);
  const ziel = tmp(`variante-${v}`);
  const auspacken = tmp('auspacken');
  assert.strictEqual(spawnSync('tar', ['-xzf', path.join(ordner, `hex-farm-${V}.tar.gz`), '-C', auspacken]).status, 0);
  const prog = path.join(auspacken, `hex-farm-${name}`);
  fs.renameSync(path.join(auspacken, `hex-farm-${V}`), prog);
  const paket = JSON.parse(fs.readFileSync(path.join(prog, 'package.json'), 'utf8'));
  paket.version = v;
  fs.writeFileSync(path.join(prog, 'package.json'), JSON.stringify(paket, null, 2));
  if (aendern) aendern(prog, auspacken);
  assert.strictEqual(spawnSync('tar', ['-czf', path.join(ziel, `hex-farm-${name}.tar.gz`), '-C', auspacken, ...fs.readdirSync(auspacken)],
    { env: { ...process.env, COPYFILE_DISABLE: '1' } }).status, 0);
  summen(ziel);
  const datei = path.join(ziel, `hex-farm-${name}.tar.gz`);
  varianten.set(schluessel, datei);
  return datei;
}

// ---- nachgebauter Rechner ----
function rechner(name = 'rechner') {
  const w = tmp(name);
  const bin = path.join(w, 'bin');
  const home = path.join(w, 'home');
  for (const d of [bin, home, path.join(w, 'etc'), path.join(w, 'usrbin'), path.join(w, 'github')]) fs.mkdirSync(d, { recursive: true });
  const basis = path.join(home, 'hex-farm');
  const daten = path.join(home, 'hex-farm-daten');
  const dienst = path.join(w, 'etc', 'hex-farm.service');
  const befehl = path.join(w, 'usrbin', 'hex-farm');
  ausfuehrbar(path.join(bin, 'sudo'), `#!/bin/bash\n[ "$1" = -v ] && { [ -e "${w}/sudo-nein" ] && exit 1; exit 0; }\nexec "$@"\n`);
  ausfuehrbar(path.join(bin, 'systemctl'), `#!/bin/bash\necho "$*" >> "${w}/systemctl.txt"\n[ "$1" = stop ] && [ -e "${w}/stop-kaputt" ] && exit 1\nexit 0\n`);
  // install(1): scheitert auf Wunsch (Abbruch nach dem Anhalten nachstellen)
  ausfuehrbar(path.join(bin, 'install'), `#!/bin/bash\n[ -e "${w}/install-kaputt" ] && exit 1\nexec /usr/bin/install "$@"\n`);
  ausfuehrbar(path.join(bin, 'journalctl'), `#!/bin/bash
[ -e "${w}/kein-code" ] && exit 0
echo "HEX-FARM läuft auf Port 3100 (nur 127.0.0.1)"
echo "Einrichtung: Noch kein Passkey. Einrichtungscode ABCD-EFGH-JK23 (60 Minuten, einmal) – im Browser …"
`);
  // curl: /gesundheit antwortet mit der Version, auf die „aktuell" zeigt (außer kaputt-<version>);
  // GitHub-Adressen kommen aus <w>/github/<pfad>
  ausfuehrbar(path.join(bin, 'curl'), `#!/bin/bash
aus=""; url=""
while [ $# -gt 0 ]; do case "$1" in -o) aus="$2"; shift 2 ;; -*) shift ;; *) url="$1"; shift ;; esac; done
echo "$url" >> "${w}/curl.txt"
case "$url" in
  http://127.0.0.1:*/gesundheit)
    v="$(node -p "require('$HEXFARM_BASIS/aktuell/package.json').version" 2>/dev/null)" || exit 7
    [ -e "${w}/kaputt-$v" ] && exit 7
    echo "{\\"ok\\":true,\\"version\\":\\"$v\\",\\"drucker\\":0}" ;;
  https://github.com/*)
    quelle="${w}/github/\${url#https://github.com/}"
    [ -f "$quelle" ] || exit 22
    cp "$quelle" "$aus" ;;
  *) exit 6 ;;
esac
`);
  ausfuehrbar(path.join(bin, 'npm'), `#!/bin/bash
echo "npm $* in $(pwd)" >> "${w}/npm.txt"
[ -e "${w}/npm-kaputt" ] && { echo "gyp ERR! kein Compiler" >&2; exit 1; }
ln -s "${path.join(WURZEL, 'node_modules')}" node_modules
`);
  ausfuehrbar(path.join(bin, 'tailscale'), `#!/bin/bash
case "$1 \${2:-}" in
  "status --self") echo '{"Self":{"DNSName":"farm.tail1234.ts.net."}}' ;;
  "serve status") [ -f "${w}/serve.json" ] && cat "${w}/serve.json" || echo '{}' ;;
  serve*) echo "serve $*" >> "${w}/tailscale.txt" ;;
esac
`);
  ausfuehrbar(path.join(bin, 'sleep'), '#!/bin/bash\nexit 0\n');
  const env = {
    HOME: home, PATH: `${bin}:${NODE_BIN}:/usr/bin:/bin:/usr/sbin:/sbin`, LANG: 'de_DE.UTF-8',
    HEXFARM_BASIS: basis, HEXFARM_DIENST_DATEI: dienst, HEXFARM_BEFEHL: befehl, HEXFARM_WARTEN: '3',
  };
  const lauf = (args = [], { skript = path.join(WURZEL, 'install.sh'), extra = {} } = {}) => sh([skript, ...args], { env: { ...env, ...extra }, cwd: home });
  const datei = (n) => path.join(w, n);
  const lesen = (n) => (fs.existsSync(datei(n)) ? fs.readFileSync(datei(n), 'utf8') : '');
  return { w, home, basis, daten, dienst, befehl, env, lauf, lesen, datei, ziel: (rel) => fs.readlinkSync(path.join(basis, rel)) };
}
const rechte = (datei) => (fs.statSync(datei).mode & 0o777).toString(8);

test('release-bauen.sh: Programm ohne Tests und GitHub-Ordner, ohne Mac-Beiwerk, Prüfsummen stimmen, Repo im Installer', () => {
  const { ordner } = releaseOrdner();
  const archiv = path.join(ordner, `hex-farm-${V}.tar.gz`);
  const liste = spawnSync('tar', ['-tzf', archiv], { encoding: 'utf8' }).stdout.split('\n').filter(Boolean);
  assert.ok(liste.every((f) => f.startsWith(`hex-farm-${V}/`)), 'alles in einem Ordner');
  for (const f of ['package.json', 'package-lock.json', 'src/server.js', 'install.sh', 'LICENSE', 'NOTICE', 'README.md', 'deploy/pi/hex-farm.service',
    'tools/zugang-notfall.js', 'src/db/migrations/013_vorgaben.sql']) assert.ok(liste.includes(`hex-farm-${V}/${f}`), f);
  for (const muster of [/\/test\//, /\/\.github\//, /node_modules/, /\/data(-dev)?\//, /\/\.env$/, /\/\._/, /\/dist\//, /\.claude/]) {
    assert.ok(!liste.some((f) => muster.test(f)), String(muster));
  }
  const roh = spawnSync('/bin/bash', ['-c', `gzip -dc "${archiv}" | strings | grep -c 'LIBARCHIVE\\|com.apple' || true`], { encoding: 'utf8' }).stdout.trim();
  assert.strictEqual(roh, '0', 'keine Mac-Attribute');
  const summe = fs.readFileSync(path.join(ordner, 'SHA256SUMS'), 'utf8');
  assert.strictEqual(summe, `${sha(archiv)}  hex-farm-${V}.tar.gz\n${sha(path.join(ordner, 'install.sh'))}  install.sh\n`);
  const installer = fs.readFileSync(path.join(ordner, 'install.sh'), 'utf8');
  assert.match(installer, /^REPO="\$\{HEXFARM_REPO:-beispiel\/hex-farm\}"/m);
  assert.strictEqual(rechte(path.join(ordner, 'install.sh')), '755');
  // der Installer im Archiv ist derselbe (Repo und ggf. Schlüssel eingesetzt) – auch ~/hex-farm/aktuell/install.sh prüft
  const imArchiv = spawnSync('tar', ['-xzOf', archiv, `hex-farm-${V}/install.sh`], { encoding: 'utf8' }).stdout;
  assert.strictEqual(imArchiv, installer);
});

test('release-bauen.sh: ohne --arbeitsstand nur aus sauberem git-Stand (git archive HEAD); findet die Prüfung etwas, gibt es kein Release', () => {
  const repo = tmp('repo');
  const kopieren = (rel) => { fs.mkdirSync(path.dirname(path.join(repo, rel)), { recursive: true }); fs.copyFileSync(path.join(WURZEL, rel), path.join(repo, rel)); };
  for (const f of ['package.json', 'package-lock.json', 'src/server.js', 'install.sh', 'LICENSE', 'NOTICE', 'deploy/pi/hex-farm.service', 'deploy/pi/env.beispiel',
    'tools/zugang-notfall.js', 'tools/release-bauen.sh', 'tools/veroeffentlichung-pruefen.js']) kopieren(f);
  fs.mkdirSync(path.join(repo, 'test'));
  fs.writeFileSync(path.join(repo, 'test', 'x.test.js'), '// Test\n');
  const git = (...a) => spawnSync('git', a, { cwd: repo, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 'test@example.org', GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 'test@example.org' } });
  git('init', '-q');
  git('add', '-A');
  assert.strictEqual(git('commit', '-qm', 'Probe').status, 0);
  const ziel = path.join(repo, 'dist');
  const env = { ...process.env, SPERRLISTE: '/gibt/es/nicht' };
  // ohne Sperrliste: abgelehnt (Nachprüfung 24.11.)
  let r = sh([path.join(repo, 'tools', 'release-bauen.sh'), '--unsigniert'], { cwd: repo, env });
  assert.strictEqual(r.status, 1);
  assert.match(r.stderr, /Sperrliste fehlt \(\/gibt\/es\/nicht\)/);
  // ohne Schlüssel und ohne --unsigniert: abgelehnt
  r = sh([path.join(repo, 'tools', 'release-bauen.sh'), '--ohne-sperrliste'], { cwd: repo, env });
  assert.strictEqual(r.status, 1);
  assert.match(r.stderr, /Release ohne Signatur\? --signieren/);
  r = sh([path.join(repo, 'tools', 'release-bauen.sh'), '--unsigniert', '--ohne-sperrliste'], { cwd: repo, env });
  assert.strictEqual(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /== Release \S+ aus [0-9a-f]{7}/);
  assert.match(r.stdout, /ohne --repo kennt install\.sh kein GitHub-Repo/);
  const liste = spawnSync('tar', ['-tzf', fs.readdirSync(ziel).filter((f) => f.endsWith('.tar.gz')).map((f) => path.join(ziel, f))[0]], { encoding: 'utf8' }).stdout;
  assert.ok(!liste.includes('/test/'), 'Tests nicht im Release');
  // uncommittete Änderung: abgelehnt
  fs.appendFileSync(path.join(repo, 'NOTICE'), 'neu\n');
  r = sh([path.join(repo, 'tools', 'release-bauen.sh'), '--unsigniert', '--ohne-sperrliste'], { cwd: repo, env });
  assert.strictEqual(r.status, 1);
  assert.match(r.stderr, /Uncommittete Änderungen – erst committen/);
  // Fund der Prüfung (private Adresse im Code): kein Release
  git('checkout', '--', 'NOTICE');
  fs.rmSync(ziel, { recursive: true, force: true });
  fs.appendFileSync(path.join(repo, 'src', 'server.js'), `// Drucker unter ${['192', '168', '178', '42'].join('.')}\n`); // zusammengesetzt: diese Datei bleibt sauber
  git('commit', '-qam', 'Adresse');
  r = sh([path.join(repo, 'tools', 'release-bauen.sh'), '--unsigniert', '--ohne-sperrliste'], { cwd: repo, env });
  assert.strictEqual(r.status, 1, r.stdout);
  assert.match(r.stderr, /Die Prüfung hat etwas gefunden – kein Release/);
  assert.ok(!fs.existsSync(ziel) || !fs.readdirSync(ziel).some((f) => f.endsWith('.tar.gz')));
  fs.rmSync(repo, { recursive: true, force: true });
});

test('install.sh --datei: neue Installation – Versionsordner, .env (0600), Datenordner (0700), Dienst, Befehl, Einrichtungscode', () => {
  const r = rechner('neu');
  const { ordner } = releaseOrdner();
  const aus = r.lauf(['--datei', path.join(ordner, `hex-farm-${V}.tar.gz`)]);
  assert.strictEqual(aus.status, 0, aus.stdout + aus.stderr);
  assert.match(aus.stdout, new RegExp(`hex-farm-${V.replace(/\./g, '\\.')}\\.tar\\.gz · Prüfsumme in Ordnung`));
  assert.match(aus.stdout, /Neu: HEX-FARM /);
  assert.strictEqual(r.ziel('aktuell'), `versionen/${V}`);
  assert.ok(!fs.existsSync(path.join(r.basis, 'vorher')));
  assert.ok(fs.existsSync(path.join(r.basis, 'versionen', V, '.hexfarm-fertig')));
  assert.match(r.lesen('npm.txt'), new RegExp(`^npm ci --omit=dev --no-audit --no-fund in .*versionen/${V}\\.neu$`, 'm'));
  // .env aus der Vorlage, nur für den Nutzer
  const env = fs.readFileSync(path.join(r.basis, '.env'), 'utf8');
  assert.strictEqual(rechte(path.join(r.basis, '.env')), '600');
  assert.match(env, new RegExp(`^DATEN_DIR=${r.daten}$`, 'm'));
  assert.match(env, /^HOST=127\.0\.0\.1$/m);
  assert.strictEqual(rechte(r.daten), '700');
  // Dienst: Arbeitsordner mit der .env, Programm über „aktuell", schreiben nur in den Datenordner
  const einheit = fs.readFileSync(r.dienst, 'utf8');
  const nutzer = require('os').userInfo().username;
  // Sicherheitsprüfung 18.11.: Dienst-Datei steht im Installer; vom Home-Ordner nur Programm (lesen) und Daten (schreiben)
  for (const zeile of [`User=${nutzer}`, `WorkingDirectory=${r.basis}`, `ExecStart=${process.execPath} ${r.basis}/aktuell/src/server.js`,
    `ReadWritePaths=${r.daten}`, 'ProtectHome=tmpfs', `BindReadOnlyPaths=${r.basis}`, `BindPaths=${r.daten}`, 'UMask=0077',
    'NoNewPrivileges=true', 'PrivateDevices=true', 'CapabilityBoundingSet=', 'SystemCallFilter=@system-service',
    'RestrictAddressFamilies=AF_INET AF_INET6 AF_UNIX AF_NETLINK', 'MemoryMax=512M', 'Description=HEX-FARM Druckfarm-Überwachung (nur lesend)']) {
    assert.ok(einheit.split('\n').includes(zeile), zeile);
  }
  assert.ok(!einheit.includes('MemoryDenyWriteExecute'), 'V8 braucht ausführbaren Speicher');
  assert.ok(!/@[A-Z]+@/.test(einheit), 'keine Platzhalter mehr');
  assert.match(r.lesen('systemctl.txt'), /^daemon-reload\nenable hex-farm\.service\nreset-failed hex-farm\.service\nrestart hex-farm\.service\n$/);
  // Befehl hex-farm
  assert.strictEqual(rechte(r.befehl), '755');
  const v = spawnSync(r.befehl, ['version'], { encoding: 'utf8', env: r.env });
  assert.strictEqual(v.stdout.trim(), V);
  // Code holen: ohne Datenbank klare Meldung statt einer leeren neuen
  const ohneDb = spawnSync(r.befehl, ['zugang'], { encoding: 'utf8', env: r.env });
  assert.strictEqual(ohneDb.status, 1);
  assert.match(ohneDb.stderr, /Keine Datenbank unter .*hex-farm-daten\/hexfarm\.db/);
  assert.ok(!fs.existsSync(path.join(r.daten, 'hexfarm.db')));
  require('../src/db').oeffnen(path.join(r.daten, 'hexfarm.db')).close();
  const mitDb = spawnSync(r.befehl, ['zugang'], { encoding: 'utf8', env: r.env });
  assert.strictEqual(mitDb.status, 0, mitDb.stderr);
  assert.match(mitDb.stdout, /Einrichtungscode:\s+[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}/);
  // Ausgabe: der Code kommt nie aus dem Journal (der Nachbau dort enthält einen), sondern vom Werkzeug
  assert.ok(!aus.stdout.includes('ABCD-EFGH-JK23'), 'nichts aus dem Journal');
  assert.match(aus.stdout, /Ohne Passkey zur Hand \(oder noch keiner angelegt\): {2}hex-farm zugang/);
  assert.match(aus.stdout, /Hinweis: PUBLIC_URL \(https-Adresse\) fehlt noch/);
  // Befehl reicht Angaben durch: mit Passkey gibt --nur-einrichtung nichts
  // Installer für Updates abgelegt (nur für den Nutzer)
  assert.strictEqual(rechte(path.join(r.basis, 'install.sh')), '700');
  assert.match(fs.readFileSync(path.join(r.basis, 'install.sh'), 'utf8'), /^REPO="\$\{HEXFARM_REPO:-@REPO@\}"/m, 'ohne --repo bleibt der Platzhalter');
  // nochmal (jetzt mit Datenbank): nichts neu installiert, Dienst neu gestartet, kein „vorher", Einrichtungscode vom Werkzeug
  fs.writeFileSync(r.datei('npm.txt'), '');
  const nochmal = r.lauf(['--datei', path.join(ordner, `hex-farm-${V}.tar.gz`)]);
  assert.strictEqual(nochmal.status, 0, nochmal.stderr);
  assert.match(nochmal.stdout, /ist schon installiert/);
  assert.match(nochmal.stdout, /Einrichtungscode: {2}[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4} {3}\(60 Minuten, einmal\)/);
  assert.ok(!nochmal.stdout.includes('ABCD-EFGH-JK23'));
  assert.strictEqual(r.lesen('npm.txt'), '');
  assert.ok(!fs.existsSync(path.join(r.basis, 'vorher')));
});

test('install.sh --probe: zeigt alles, ändert nichts', () => {
  const r = rechner('probe');
  const aus = r.lauf(['--probe', '--datei', path.join(releaseOrdner().ordner, `hex-farm-${V}.tar.gz`)]);
  assert.strictEqual(aus.status, 0, aus.stderr);
  assert.match(aus.stdout, /\(Probe – ändert nichts\)/);
  assert.match(aus.stdout, /\[probe\] {3}ExecStart=.* .*\/hex-farm\/aktuell\/src\/server\.js/);
  assert.match(aus.stdout, /== Probe fertig – nichts geändert\./);
  assert.ok(!fs.existsSync(r.basis) && !fs.existsSync(r.daten) && !fs.existsSync(r.dienst) && !fs.existsSync(r.befehl));
  assert.strictEqual(r.lesen('systemctl.txt') + r.lesen('npm.txt'), '');
});

test('install.sh lehnt ab, ohne etwas zu ändern: falsche Prüfsumme, fremde Pfade, falsche Version, alte Installation, fremder Dienst, LOGIN_AUS', () => {
  const { ordner } = releaseOrdner();
  const echt = path.join(ordner, `hex-farm-${V}.tar.gz`);
  const faelle = [];
  // Prüfsumme
  const falsch = tmp('falsch');
  fs.copyFileSync(echt, path.join(falsch, `hex-farm-${V}.tar.gz`));
  fs.writeFileSync(path.join(falsch, 'SHA256SUMS'), `${'0'.repeat(64)}  hex-farm-${V}.tar.gz\n`);
  faelle.push([['--datei', path.join(falsch, `hex-farm-${V}.tar.gz`)], /Prüfsumme von .* stimmt nicht/]);
  // Datei außerhalb des Programmordners
  faelle.push([['--datei', variante('0.10.7', { aendern: (prog, wurzel) => fs.writeFileSync(path.join(wurzel, 'boese.sh'), 'x') })], /enthält Dateien außerhalb von hex-farm-0\.10\.7\//]);
  // Version im Paket passt nicht zum Namen
  faelle.push([['--datei', variante('0.10.8', { name: '0.10.9' })], /enthält Version 0\.10\.8 statt 0\.10\.9/]);
  // Verweis (Link) im Archiv
  faelle.push([['--datei', variante('0.10.6', { aendern: (prog) => fs.symlinkSync('/etc/passwd', path.join(prog, 'verweis')) })], /enthält Verweise/]);
  faelle.push([['--datei', '/gibt/es/nicht.tar.gz'], /Datei nicht gefunden/]);
  faelle.push([['--version'], /--version braucht einen Wert/, 2]);
  faelle.push([['--datei', echt, '--version', V], /nicht zusammen/, 2]);
  faelle.push([[], /Kein GitHub-Repo bekannt – Release-Datei mit --datei angeben/]);
  for (const [args, text, code = 1] of faelle) {
    const r = rechner('ablehnen');
    const aus = r.lauf(args);
    assert.strictEqual(aus.status, code, `${args.join(' ')}: ${aus.stdout}${aus.stderr}`);
    assert.match(aus.stderr, text);
    assert.ok(!fs.existsSync(path.join(r.basis, 'aktuell')) && !fs.existsSync(r.dienst), args.join(' '));
  }
  // HEX-FARM aus deploy/pi im selben Ordner: nie anfassen
  const alt = rechner('alt');
  fs.mkdirSync(path.join(alt.basis, 'src'), { recursive: true });
  fs.writeFileSync(path.join(alt.basis, 'src', 'server.js'), '// alte Installation');
  let aus = alt.lauf(['--datei', echt]);
  assert.strictEqual(aus.status, 1);
  assert.match(aus.stderr, /eine HEX-FARM ohne Versionsordner .* fasst sie nicht an/);
  assert.deepStrictEqual(fs.readdirSync(alt.basis), ['src']);
  // fremder Dienst gleichen Namens
  const fremd = rechner('fremd');
  fs.writeFileSync(fremd.dienst, '[Service]\nWorkingDirectory=/home/jemand/hex-farm\nExecStart=/usr/bin/node src/server.js\n');
  aus = fremd.lauf(['--datei', echt]);
  assert.strictEqual(aus.status, 1);
  assert.match(aus.stderr, /gibt es schon und gehört nicht zu/);
  assert.match(fs.readFileSync(fremd.dienst, 'utf8'), /\/home\/jemand/);
  assert.strictEqual(fremd.lesen('systemctl.txt'), '');
  // LOGIN_AUS in der .env
  const aus2 = rechner('loginaus');
  fs.mkdirSync(aus2.basis, { recursive: true });
  fs.writeFileSync(path.join(aus2.basis, '.env'), 'LOGIN_AUS=1\n');
  aus = aus2.lauf(['--datei', echt]);
  assert.strictEqual(aus.status, 1);
  assert.match(aus.stderr, /LOGIN_AUS bzw\. SIM_ALLE/);
  assert.strictEqual(aus2.lesen('systemctl.txt'), '');
});

test('install.sh: Update sichert die Datenbank, behält .env und eine vorige Version; --zurueck tauscht; scheitert der Start, geht es von selbst zurück', () => {
  const r = rechner('update');
  assert.strictEqual(r.lauf(['--datei', variante('0.10.1')]).status, 0);
  fs.appendFileSync(path.join(r.basis, '.env'), 'EIGENE_ZEILE=bleibt\n');
  fs.writeFileSync(path.join(r.daten, 'hexfarm.db'), 'datenbank-inhalt');
  fs.writeFileSync(r.datei('systemctl.txt'), '');
  let aus = r.lauf(['--datei', variante('0.10.2')]);
  assert.strictEqual(aus.status, 0, aus.stdout + aus.stderr);
  assert.match(aus.stdout, /Update 0\.10\.1 → 0\.10\.2/);
  assert.match(aus.stdout, /Anmelden mit Passkey|Einrichtungscode/);
  assert.strictEqual(r.ziel('aktuell'), 'versionen/0.10.2');
  assert.strictEqual(r.ziel('vorher'), 'versionen/0.10.1');
  assert.match(fs.readFileSync(path.join(r.basis, '.env'), 'utf8'), /^EIGENE_ZEILE=bleibt$/m);
  // Sicherung außerhalb des Datenordners (dort kann der Dienst nichts unterschieben)
  const sicherungen = fs.readdirSync(path.join(r.basis, 'sicherungen'));
  assert.strictEqual(sicherungen.length, 1);
  assert.match(sicherungen[0], /^vor-0\.10\.2-\d{8}-\d{6}-\d+\.db$/);
  assert.strictEqual(fs.readFileSync(path.join(r.basis, 'sicherungen', sicherungen[0]), 'utf8'), 'datenbank-inhalt');
  assert.strictEqual(rechte(path.join(r.basis, 'sicherungen', sicherungen[0])), '600');
  assert.strictEqual(rechte(path.join(r.basis, 'sicherungen')), '700');
  assert.ok(!fs.existsSync(path.join(r.daten, 'backup')));
  assert.match(r.lesen('systemctl.txt'), /^stop hex-farm\.service\ndaemon-reload\nenable hex-farm\.service\nreset-failed hex-farm\.service\nrestart hex-farm\.service\n$/);
  // drittes Update: die älteste Version wird aufgeräumt
  assert.strictEqual(r.lauf(['--datei', variante('0.10.3')]).status, 0);
  assert.deepStrictEqual(fs.readdirSync(path.join(r.basis, 'versionen')).sort(), ['0.10.2', '0.10.3']);
  // zurück und wieder vor
  aus = r.lauf(['--zurueck']);
  assert.strictEqual(aus.status, 0, aus.stdout + aus.stderr);
  assert.match(aus.stdout, /zurück von 0\.10\.3 auf 0\.10\.2/);
  assert.strictEqual(r.ziel('aktuell'), 'versionen/0.10.2');
  assert.strictEqual(r.ziel('vorher'), 'versionen/0.10.3');
  assert.strictEqual(r.lauf(['--zurueck']).status, 0);
  assert.strictEqual(r.ziel('aktuell'), 'versionen/0.10.3');
  // neue Version startet nicht: zurück auf die laufende, Ausgang 1
  fs.writeFileSync(r.datei('kaputt-0.10.4'), 'x');
  aus = r.lauf(['--datei', variante('0.10.4')]);
  assert.strictEqual(aus.status, 1);
  assert.match(aus.stderr, /HEX-FARM 0\.10\.4 antwortet nicht/);
  assert.match(aus.stderr, /Zurück auf 0\.10\.3 – sie läuft wieder/);
  assert.strictEqual(r.ziel('aktuell'), 'versionen/0.10.3');
  assert.strictEqual(r.ziel('vorher'), 'versionen/0.10.2', 'die vorige Version bleibt die vorige');
  // npm scheitert: nichts umgestellt, kein halber Ordner
  fs.writeFileSync(r.datei('npm-kaputt'), 'x');
  aus = r.lauf(['--datei', variante('0.10.5')]);
  assert.strictEqual(aus.status, 1);
  assert.match(aus.stderr, /npm ci ist fehlgeschlagen – nichts umgestellt/);
  assert.strictEqual(r.ziel('aktuell'), 'versionen/0.10.3');
  assert.ok(!fs.readdirSync(path.join(r.basis, 'versionen')).some((n) => n.startsWith('0.10.5')));
  // ohne vorige Version: --zurueck lehnt ab
  const neu = rechner('ohne-vorher');
  assert.strictEqual(neu.lauf(['--datei', variante('0.10.1')]).status, 0);
  aus = neu.lauf(['--zurueck']);
  assert.strictEqual(aus.status, 1);
  assert.match(aus.stderr, /keine vorige Version/);
});

test('install.sh von GitHub: neueste über SHA256SUMS, bestimmte über v<version>; Installer aus dem Release kennt sein Repo', () => {
  const { ordner } = releaseOrdner();
  const r = rechner('github');
  const ablegen = (pfad, quelle) => {
    const ziel = path.join(r.w, 'github', 'beispiel', 'hex-farm', 'releases', pfad);
    fs.mkdirSync(ziel, { recursive: true });
    for (const f of fs.readdirSync(quelle)) fs.copyFileSync(path.join(quelle, f), path.join(ziel, f));
  };
  ablegen('latest/download', ordner);
  ablegen('download/v0.10.1', path.dirname(variante('0.10.1')));
  // Installer aus dem Release (Repo eingesetzt), ohne HEXFARM_REPO
  let aus = r.lauf([], { skript: path.join(ordner, 'install.sh') });
  assert.strictEqual(aus.status, 0, aus.stdout + aus.stderr);
  assert.deepStrictEqual(r.lesen('curl.txt').split('\n').filter((u) => u.startsWith('https://')), [
    'https://github.com/beispiel/hex-farm/releases/latest/download/SHA256SUMS',
    `https://github.com/beispiel/hex-farm/releases/latest/download/hex-farm-${V}.tar.gz`,
  ]);
  assert.strictEqual(r.ziel('aktuell'), `versionen/${V}`);
  aus = r.lauf(['--version', '0.10.1'], { extra: { HEXFARM_REPO: 'beispiel/hex-farm' } });
  assert.strictEqual(aus.status, 0, aus.stdout + aus.stderr);
  assert.ok(r.lesen('curl.txt').includes('https://github.com/beispiel/hex-farm/releases/download/v0.10.1/hex-farm-0.10.1.tar.gz'));
  assert.strictEqual(r.ziel('aktuell'), 'versionen/0.10.1');
  // Version, die es nicht gibt
  aus = r.lauf(['--version', '9.9.9'], { extra: { HEXFARM_REPO: 'beispiel/hex-farm' } });
  assert.strictEqual(aus.status, 1);
  assert.match(aus.stderr, /SHA256SUMS nicht abrufbar/);
  aus = r.lauf([], { extra: { HEXFARM_REPO: 'kein repo' } });
  assert.match(aus.stderr, /sieht nicht aus wie besitzer\/name/);
});

test('install.sh --tailscale: richtet tailscale serve ein und setzt PUBLIC_URL (eine vorhandene bleibt)', () => {
  const r = rechner('tailscale');
  const echt = path.join(releaseOrdner().ordner, `hex-farm-${V}.tar.gz`);
  let aus = r.lauf(['--tailscale', '--datei', echt]);
  assert.strictEqual(aus.status, 0, aus.stdout + aus.stderr);
  assert.strictEqual(r.lesen('tailscale.txt'), 'serve serve --bg --https=443 http://127.0.0.1:3100\n');
  // schon eingerichtet (gleiches Ziel): nicht noch einmal
  fs.writeFileSync(r.datei('serve.json'), JSON.stringify({ Web: { 'farm.tail1234.ts.net:443': { Handlers: { '/': { Proxy: 'http://127.0.0.1:3100' } } } } }));
  assert.strictEqual(r.lauf(['--tailscale', '--datei', echt]).status, 0);
  assert.strictEqual(r.lesen('tailscale.txt'), 'serve serve --bg --https=443 http://127.0.0.1:3100\n');
  assert.match(fs.readFileSync(path.join(r.basis, '.env'), 'utf8'), /^PUBLIC_URL=https:\/\/farm\.tail1234\.ts\.net$/m);
  assert.strictEqual(rechte(path.join(r.basis, '.env')), '600');
  assert.ok(!aus.stdout.includes('PUBLIC_URL (https-Adresse) fehlt'));
  // andere PUBLIC_URL schon gesetzt: bleibt (Passkeys hängen daran)
  const env = path.join(r.basis, '.env');
  fs.writeFileSync(env, fs.readFileSync(env, 'utf8').replace(/^PUBLIC_URL=.*$/m, 'PUBLIC_URL=https://alt.tail1234.ts.net'));
  aus = r.lauf(['--tailscale', '--datei', echt]);
  assert.match(aus.stdout, /PUBLIC_URL ist https:\/\/alt\.tail1234\.ts\.net – bleibt/);
  assert.match(fs.readFileSync(env, 'utf8'), /^PUBLIC_URL=https:\/\/alt\.tail1234\.ts\.net$/m);
});

test('install.sh --entfernen: Dienst und Befehl weg, Daten, .env und Versionen bleiben; einen fremden Dienst fasst es nicht an', () => {
  const r = rechner('entfernen');
  assert.strictEqual(r.lauf(['--datei', path.join(releaseOrdner().ordner, `hex-farm-${V}.tar.gz`)]).status, 0);
  fs.writeFileSync(r.datei('systemctl.txt'), '');
  const aus = r.lauf(['--entfernen']);
  assert.strictEqual(aus.status, 0, aus.stderr);
  assert.ok(!fs.existsSync(r.dienst) && !fs.existsSync(r.befehl));
  assert.ok(fs.existsSync(path.join(r.basis, '.env')) && fs.existsSync(r.daten) && fs.existsSync(path.join(r.basis, 'aktuell')));
  assert.strictEqual(r.lesen('systemctl.txt'), 'disable --now hex-farm.service\ndaemon-reload\n');
  const fremd = rechner('entfernen-fremd');
  fs.writeFileSync(fremd.dienst, '[Service]\nExecStart=/usr/bin/node /anderswo/src/server.js\n');
  const nein = fremd.lauf(['--entfernen']);
  assert.strictEqual(nein.status, 1);
  assert.ok(fs.existsSync(fremd.dienst));
});

test('install.sh nach der Durchsicht: .env wie dotenv gelesen, unsinnige Werte, Datenordner aus der .env, Leerzeichen, fremde tailscale-Weiterleitung', () => {
  const echt = path.join(releaseOrdner().ordner, `hex-farm-${V}.tar.gz`);
  const mitEnv = (name, inhalt) => {
    const r = rechner(name);
    fs.mkdirSync(r.basis, { recursive: true });
    fs.writeFileSync(path.join(r.basis, '.env'), inhalt.replace(/@DATEN@/g, r.daten));
    return r;
  };
  // Anführungszeichen, export, Leerzeichen und Kommentar – wie dotenv
  let r = mitEnv('dotenv', 'export PORT = "3155" # eigener Port\nHOST=\'127.0.0.1\'\nDATEN_DIR="@DATEN@"\n');
  let aus = r.lauf(['--datei', echt]);
  assert.strictEqual(aus.status, 0, aus.stdout + aus.stderr);
  assert.ok(r.lesen('curl.txt').includes('http://127.0.0.1:3155/gesundheit'));
  assert.match(aus.stdout, /läuft \(nur auf diesem Rechner: 127\.0\.0\.1:3155\)/);
  // HEX-FARM nur auf einer LAN-Adresse: dort fragen (mit Warnung)
  r = mitEnv('lan', `HOST=${['192', '0', '2', '7'].join('.')}\nDATEN_DIR=@DATEN@\n`);
  aus = r.lauf(['--datei', echt]);
  assert.strictEqual(aus.status, 1, 'der Nachbau lauscht nur auf 127.0.0.1 – die Prüfung fragt die richtige Adresse');
  assert.ok(r.lesen('curl.txt').includes(`http://${['192', '0', '2', '7'].join('.')}:3100/gesundheit`));
  assert.match(aus.stdout, /ACHTUNG: HOST=/);
  for (const [inhalt, text] of [['PORT=abc\n', /PORT in .* ist keine Zahl: abc/], ['PORT=70000\n', /außerhalb 1–65535/],
    ['LOGIN_AUS="1"\n', /LOGIN_AUS bzw\. SIM_ALLE/], ['export SIM_ALLE=ja\n', /LOGIN_AUS bzw\. SIM_ALLE/], ['DATEN_DIR=./data\n', /DATEN_DIR in .* muss ein absoluter Pfad sein/]]) {
    r = mitEnv('unsinn', `${inhalt}DATEN_DIR=@DATEN@\n`.replace(/DATEN_DIR=@DATEN@\n$/, inhalt.startsWith('DATEN_DIR') ? '' : 'DATEN_DIR=@DATEN@\n'));
    aus = r.lauf(['--datei', echt]);
    assert.strictEqual(aus.status, 1, inhalt);
    assert.match(aus.stderr, text, inhalt);
    assert.ok(!fs.existsSync(r.dienst), inhalt);
  }
  // Datenordner steht in der .env: der gilt (Dienst darf genau dort schreiben)
  r = rechner('daten-env');
  const anderswo = path.join(r.w, 'anderswo-daten');
  fs.mkdirSync(r.basis, { recursive: true });
  fs.writeFileSync(path.join(r.basis, '.env'), `DATEN_DIR=${anderswo}\n`);
  aus = r.lauf(['--datei', echt]);
  assert.strictEqual(aus.status, 0, aus.stderr);
  assert.ok(fs.readFileSync(r.dienst, 'utf8').split('\n').includes(`ReadWritePaths=${anderswo}`));
  assert.strictEqual(rechte(anderswo), '700');
  assert.ok(!fs.existsSync(r.daten));
  // .env ohne DATEN_DIR: wird eingetragen (sonst läge die Datenbank im Versionsordner)
  r = mitEnv('ohne-daten', 'PORT=3100\n');
  assert.strictEqual(r.lauf(['--datei', echt]).status, 0);
  assert.match(fs.readFileSync(path.join(r.basis, '.env'), 'utf8'), new RegExp(`^DATEN_DIR=${r.daten}$`, 'm'));
  // Leerzeichen im Pfad: systemd würde ExecStart zerlegen
  r = rechner('leer zeichen');
  aus = r.lauf(['--datei', echt], { extra: { HEXFARM_BASIS: path.join(r.home, 'hex farm') } });
  assert.strictEqual(aus.status, 1);
  assert.match(aus.stderr, /Pfade mit Leerzeichen gehen nicht/);
  // fremde Weiterleitung auf https:443: bleibt, PUBLIC_URL wird nicht gesetzt
  r = rechner('serve-fremd');
  fs.writeFileSync(r.datei('serve.json'), JSON.stringify({ Web: { 'farm.tail1234.ts.net:443': { Handlers: { '/': { Proxy: 'http://127.0.0.1:3000' } } } } }));
  aus = r.lauf(['--tailscale', '--datei', echt]);
  assert.strictEqual(aus.status, 0, aus.stderr);
  assert.match(aus.stdout, /leitet https:\/\/farm\.tail1234\.ts\.net\/ schon an http:\/\/127\.0\.0\.1:3000 weiter – nicht geändert/);
  assert.strictEqual(r.lesen('tailscale.txt'), '');
  assert.match(fs.readFileSync(path.join(r.basis, '.env'), 'utf8'), /^PUBLIC_URL=$/m);
});

test('install.sh nach der Durchsicht: Archiv-Prüfung auch bei langen Listen, gleiche Version aus anderem Archiv, Abbrüche nach dem Anhalten, Befehl mit festem Node', () => {
  // ein Eintrag mit „..“ weit hinten in einer langen Liste (früher verschluckte pipefail den Treffer)
  const lang = tmp('lang');
  const quelle = variante('0.10.11');
  const ziel = path.join(lang, 'hex-farm-0.10.11.tar.gz');
  const py = spawnSync('python3', ['-c', `
import tarfile, io, sys
q, z = sys.argv[1], sys.argv[2]
with tarfile.open(q) as a, tarfile.open(z, 'w:gz') as b:
    for m in a.getmembers():
        b.addfile(m, a.extractfile(m) if m.isfile() else None)
    for i in range(4000):
        d = io.BytesIO(b'x'); t = tarfile.TarInfo('hex-farm-0.10.11/fuell/f%05d.txt' % i); t.size = 1; b.addfile(t, d)
    d = io.BytesIO(b'boese'); t = tarfile.TarInfo('hex-farm-0.10.11/../ausbruch.txt'); t.size = 5; b.addfile(t, d)
`, quelle, ziel], { encoding: 'utf8' });
  assert.strictEqual(py.status, 0, py.stderr);
  summen(lang);
  let r = rechner('lang');
  let aus = r.lauf(['--datei', ziel]);
  assert.strictEqual(aus.status, 1, aus.stdout);
  assert.match(aus.stderr, /enthält Dateien außerhalb von hex-farm-0\.10\.11\//);
  assert.ok(!fs.existsSync(path.join(r.basis, 'versionen')));

  // gleiche Version, anderes Archiv (neu gebaut): wird ersetzt statt still übergangen
  r = rechner('ersetzen');
  assert.strictEqual(r.lauf(['--datei', variante('0.10.12')]).status, 0);
  const anders = variante('0.10.12', { aendern: (prog) => fs.writeFileSync(path.join(prog, 'NEU.txt'), 'neu gebaut') });
  aus = r.lauf(['--datei', anders]);
  assert.strictEqual(aus.status, 0, aus.stdout + aus.stderr);
  assert.match(aus.stdout, /versionen\/0\.10\.12 gibt es schon aus einem anderen Archiv – wird ersetzt/);
  assert.strictEqual(fs.readFileSync(path.join(r.basis, 'versionen', '0.10.12', 'NEU.txt'), 'utf8'), 'neu gebaut');
  assert.strictEqual(fs.readFileSync(path.join(r.basis, 'versionen', '0.10.12', '.hexfarm-fertig'), 'utf8').trim(), sha(anders));
  assert.deepStrictEqual(fs.readdirSync(path.join(r.basis, 'versionen')), ['0.10.12'], 'keine .alt/.neu-Reste');
  assert.ok(!fs.existsSync(path.join(r.basis, 'vorher')), 'gleiche Version: kein „vorher“');

  // Dienst lässt sich nicht anhalten: nichts umgestellt, keine Sicherung einer laufenden Datenbank
  r = rechner('stop');
  assert.strictEqual(r.lauf(['--datei', variante('0.10.13')]).status, 0);
  fs.writeFileSync(path.join(r.daten, 'hexfarm.db'), 'live');
  fs.writeFileSync(r.datei('stop-kaputt'), 'x');
  aus = r.lauf(['--datei', variante('0.10.14')]);
  assert.strictEqual(aus.status, 1);
  assert.match(aus.stderr, /Dienst ließ sich nicht anhalten – nichts geändert/);
  assert.strictEqual(r.ziel('aktuell'), 'versionen/0.10.13');
  assert.ok(!fs.existsSync(path.join(r.daten, 'backup')));
  fs.rmSync(r.datei('stop-kaputt'));
  // ohne sudo: nichts geändert
  fs.writeFileSync(r.datei('sudo-nein'), 'x');
  aus = r.lauf(['--datei', variante('0.10.14')]);
  assert.strictEqual(aus.status, 1);
  assert.match(aus.stderr, /Ohne sudo kein Dienst – nichts geändert/);
  assert.strictEqual(r.ziel('aktuell'), 'versionen/0.10.13');
  fs.rmSync(r.datei('sudo-nein'));
  // Abbruch nach dem Anhalten (Befehl lässt sich nicht installieren): alte Version wieder an, Dienst neu gestartet
  fs.writeFileSync(r.datei('install-kaputt'), 'x');
  fs.writeFileSync(r.datei('systemctl.txt'), '');
  aus = r.lauf(['--datei', variante('0.10.14')]);
  assert.notStrictEqual(aus.status, 0);
  assert.match(aus.stderr, /Abgebrochen – stelle HEX-FARM 0\.10\.13 wieder her/);
  assert.strictEqual(r.ziel('aktuell'), 'versionen/0.10.13');
  assert.ok(!fs.existsSync(path.join(r.basis, 'vorher')), 'vorher wie vor dem Lauf (gab es nicht)');
  assert.match(r.lesen('systemctl.txt'), /^stop hex-farm\.service\n[\s\S]*restart hex-farm\.service\n$/);
  fs.rmSync(r.datei('install-kaputt'));

  // Befehl hex-farm: Node mit festem Pfad (auch ohne node im PATH, z. B. mit nvm)
  r = rechner('befehl');
  assert.strictEqual(r.lauf(['--datei', variante('0.10.15')]).status, 0);
  assert.ok(fs.readFileSync(r.befehl, 'utf8').includes(`NODE="${process.execPath}"`));
  require('../src/db').oeffnen(path.join(r.daten, 'hexfarm.db')).close();
  const ohneNode = spawnSync(r.befehl, ['zugang'], { encoding: 'utf8', env: { ...r.env, PATH: '/usr/bin:/bin' } });
  assert.strictEqual(ohneNode.status, 0, ohneNode.stderr);
  assert.match(ohneNode.stdout, /Einrichtungscode:/);
  fs.writeFileSync(path.join(r.basis, '.env'), fs.readFileSync(path.join(r.basis, '.env'), 'utf8').replace(/^PORT=.*$/m, 'PORT="3177"'));
  const status = spawnSync(r.befehl, ['status'], { encoding: 'utf8', env: r.env });
  assert.ok(r.lesen('curl.txt').includes('http://127.0.0.1:3177/gesundheit'), status.stdout + status.stderr);

  // --zurueck, wenn „vorher“ dieselbe Version ist: abgelehnt
  r = rechner('gleich');
  assert.strictEqual(r.lauf(['--datei', variante('0.10.16')]).status, 0);
  fs.symlinkSync('versionen/0.10.16', path.join(r.basis, 'vorher'));
  aus = r.lauf(['--zurueck']);
  assert.strictEqual(aus.status, 1);
  assert.match(aus.stderr, /dieselbe wie die laufende/);
});


// ---- Sicherheitsprüfung 18.11.2026: Herkunft (Signatur), abgelegter Installer, Sicherungen, Archiv, entfernen ----
function schluesselPaar() {
  const ordner = tmp('schluessel');
  const datei = path.join(ordner, 'release');
  const r = spawnSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-C', 'jemand@privater-rechner', '-f', datei], { encoding: 'utf8' });
  assert.strictEqual(r.status, 0, r.stderr);
  return datei;
}
let signiert = null;
function signiertesRelease() {
  if (!signiert) signiert = signiertesReleaseMit(schluesselPaar());
  return signiert;
}
function signiertesReleaseMit(schluessel) {
  const ordner = tmp('signiert');
  const r = sh([path.join(WURZEL, 'tools', 'release-bauen.sh'), '--arbeitsstand', '--repo', 'beispiel/hex-farm', '--ziel', ordner, '--signieren', schluessel],
    { cwd: WURZEL });
  assert.strictEqual(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /-- signiert: SHA256:/);
  return { ordner, schluessel, archiv: path.join(ordner, `hex-farm-${V}.tar.gz`), installer: path.join(ordner, 'install.sh') };
}

test('Signatur: release-bauen setzt nur den öffentlichen Schlüssel (ohne Kommentar) ein; install.sh prüft SHA256SUMS.sig vor allem anderen', () => {
  const s = signiertesRelease();
  const installer = fs.readFileSync(s.installer, 'utf8');
  const pub = fs.readFileSync(`${s.schluessel}.pub`, 'utf8').split(' ').slice(0, 2).join(' ');
  assert.ok(installer.split('\n').some((z) => z.startsWith(`SCHLUESSEL="${pub}"`)));
  assert.ok(!installer.includes('jemand@privater-rechner'), 'kein Name/Rechner aus dem Schlüssel-Kommentar');
  assert.ok(fs.existsSync(path.join(s.ordner, 'SHA256SUMS.sig')));
  // richtig signiert
  const r = rechner('signiert');
  let aus = r.lauf(['--datei', s.archiv], { skript: s.installer });
  assert.strictEqual(aus.status, 0, aus.stdout + aus.stderr);
  assert.match(aus.stdout, /-- Signatur in Ordnung \(hex-farm-release\)/);
  // abgelegter Installer trägt Schlüssel und Repo dieses Installers
  const abgelegt = fs.readFileSync(path.join(r.basis, 'install.sh'), 'utf8');
  assert.ok(abgelegt.includes(`SCHLUESSEL="${pub}"`) && abgelegt.includes('REPO="${HEXFARM_REPO:-beispiel/hex-farm}"'));
  // fremdes Archiv mit passenden neuen Prüfsummen, aber alter Signatur: abgelehnt, nichts geändert
  const falsch = tmp('falsch-signiert');
  fs.copyFileSync(variante('0.10.9'), path.join(falsch, 'hex-farm-0.10.9.tar.gz'));
  summen(falsch);
  fs.copyFileSync(path.join(s.ordner, 'SHA256SUMS.sig'), path.join(falsch, 'SHA256SUMS.sig'));
  aus = r.lauf(['--datei', path.join(falsch, 'hex-farm-0.10.9.tar.gz')], { skript: s.installer });
  assert.strictEqual(aus.status, 1);
  assert.match(aus.stderr, /Signatur von SHA256SUMS ist ungültig – das Release stammt nicht von HEX-FARM/);
  assert.strictEqual(r.ziel('aktuell'), `versionen/${V}`);
  // gleiches über „hex-farm update" (abgelegter Installer)
  aus = spawnSync(r.befehl, ['update', '--datei', path.join(falsch, 'hex-farm-0.10.9.tar.gz')], { encoding: 'utf8', env: r.env, cwd: r.home });
  assert.strictEqual(aus.status, 1);
  assert.match(aus.stderr, /Signatur von SHA256SUMS ist ungültig/);
  // ohne .sig: abgelehnt; bewusst ohne Prüfung: mit Warnung
  fs.rmSync(path.join(falsch, 'SHA256SUMS.sig'));
  aus = r.lauf(['--datei', path.join(falsch, 'hex-farm-0.10.9.tar.gz')], { skript: s.installer });
  assert.strictEqual(aus.status, 1);
  assert.match(aus.stderr, /SHA256SUMS\.sig fehlt – Herkunft nicht prüfbar/);
  const vorher = fs.readFileSync(path.join(r.basis, 'install.sh'), 'utf8');
  aus = r.lauf(['--ohne-signatur', '--datei', path.join(falsch, 'hex-farm-0.10.9.tar.gz')], { skript: s.installer });
  assert.strictEqual(aus.status, 0, aus.stderr);
  assert.match(aus.stdout, /ACHTUNG: Signatur nicht geprüft \(--ohne-signatur\)/);
  // ungeprüftes Archiv ersetzt den abgelegten Installer nicht (Nachprüfung 24.11., N2)
  assert.match(aus.stdout, /Installer für Updates bleibt, wie er war/);
  assert.strictEqual(fs.readFileSync(path.join(r.basis, 'install.sh'), 'utf8'), vorher);
  // ein Installer ohne Schlüssel darf eine signiert installierte HEX-FARM nicht übernehmen (N1)
  aus = r.lauf(['--datei', variante('0.10.10')]);
  assert.strictEqual(aus.status, 1);
  assert.match(aus.stderr, /Dieser Installer prüft keine Signatur, die Installation in .* schon/);
  // ein anderer Schlüssel ebenso
  const fremd = signiertesReleaseMit(schluesselPaar());
  aus = r.lauf(['--datei', fremd.archiv], { skript: fremd.installer });
  assert.strictEqual(aus.status, 1);
  assert.match(aus.stderr, /gegen einen ANDEREN Schlüssel/);
  // ältere Version (echt signiert) nur mit --aelter (N3); installiert ist 0.10.9
  aus = r.lauf(['--datei', s.archiv], { skript: s.installer });
  assert.strictEqual(aus.status, 1);
  assert.match(aus.stderr, new RegExp(`${V.replace(/\./g, '\\.')} ist älter als die installierte Version 0\\.10\\.9`));
  assert.strictEqual(r.ziel('aktuell'), 'versionen/0.10.9');
  aus = r.lauf(['--aelter', '--datei', s.archiv], { skript: s.installer });
  assert.strictEqual(aus.status, 0, aus.stderr);
  assert.strictEqual(r.ziel('aktuell'), `versionen/${V}`);
  // --datei ohne SHA256SUMS: abgelehnt (auch beim Probe-Installer ohne Schlüssel); bewusst: --ohne-pruefung
  const n = rechner('nackt-rechner');
  const nackt = tmp('nackt');
  fs.copyFileSync(variante('0.10.8'), path.join(nackt, 'hex-farm-0.10.8.tar.gz'));
  aus = n.lauf(['--datei', path.join(nackt, 'hex-farm-0.10.8.tar.gz')]);
  assert.strictEqual(aus.status, 1);
  assert.match(aus.stderr, /SHA256SUMS fehlt neben hex-farm-0\.10\.8\.tar\.gz/);
  aus = n.lauf(['--ohne-pruefung', '--datei', path.join(nackt, 'hex-farm-0.10.8.tar.gz')]);
  assert.strictEqual(aus.status, 0, aus.stderr);
  assert.match(aus.stdout, /ACHTUNG: ohne SHA256SUMS/);
});

test('release-bauen: Probe aus dem Arbeitsstand nie nach dist/; nur ed25519-Schlüssel', () => {
  let r = sh([path.join(WURZEL, 'tools', 'release-bauen.sh'), '--arbeitsstand'], { cwd: WURZEL });
  assert.strictEqual(r.status, 1);
  assert.match(r.stderr, /--arbeitsstand nicht nach dist\//);
  assert.ok(!fs.existsSync(path.join(WURZEL, 'dist')) || fs.readdirSync(path.join(WURZEL, 'dist')).length > 0, 'kein leerer dist/-Ordner angelegt');
  const rsa = path.join(tmp('rsa'), 'k');
  assert.strictEqual(spawnSync('ssh-keygen', ['-q', '-t', 'rsa', '-b', '2048', '-N', '', '-f', rsa]).status, 0);
  r = sh([path.join(WURZEL, 'tools', 'release-bauen.sh'), '--arbeitsstand', '--ziel', tmp('rsa-ziel'), '--signieren', rsa], { cwd: WURZEL });
  assert.strictEqual(r.status, 1);
  assert.match(r.stderr, /erwartet ssh-ed25519/);
});

test('Sicherung vor dem Update: Verweis statt Datenbank → abgelehnt; höchstens fünf Sicherungen', () => {
  const r = rechner('sicherung');
  assert.strictEqual(r.lauf(['--datei', variante('0.10.1')]).status, 0);
  const ziel = path.join(r.home, 'wichtig.txt');
  fs.writeFileSync(ziel, 'nicht überschreiben');
  fs.symlinkSync(ziel, path.join(r.daten, 'hexfarm.db'));
  let aus = r.lauf(['--datei', variante('0.10.2')]);
  assert.strictEqual(aus.status, 1);
  assert.match(aus.stderr, /hexfarm\.db ist ein Verweis – keine Sicherung/);
  assert.match(aus.stderr, /Abgebrochen – stelle HEX-FARM 0\.10\.1 wieder her/);
  assert.strictEqual(r.ziel('aktuell'), 'versionen/0.10.1');
  assert.strictEqual(fs.readFileSync(ziel, 'utf8'), 'nicht überschreiben');
  fs.rmSync(path.join(r.daten, 'hexfarm.db'));
  fs.writeFileSync(path.join(r.daten, 'hexfarm.db'), 'db');
  for (const v of ['0.10.2', '0.10.3', '0.10.4', '0.10.5', '0.10.6', '0.10.7']) {
    aus = r.lauf(['--datei', variante(v)]);
    assert.strictEqual(aus.status, 0, aus.stderr);
  }
  assert.strictEqual(fs.readdirSync(path.join(r.basis, 'sicherungen')).filter((f) => f.endsWith('.db')).length, 5);
});

test('Archiv mit etwas anderem als Dateien und Ordnern (FIFO): abgelehnt', () => {
  const r = rechner('fifo');
  const datei = variante('0.10.11', { aendern: (prog) => { assert.strictEqual(spawnSync('mkfifo', [path.join(prog, 'rohr')]).status, 0); } });
  const aus = r.lauf(['--datei', datei]);
  assert.strictEqual(aus.status, 1);
  assert.match(aus.stderr, /enthält etwas anderes als Dateien und Ordner/);
  assert.ok(!fs.existsSync(path.join(r.basis, 'versionen')));
});

test('--entfernen: tailscale serve auf genau unseren Port wird mit abgeschaltet, eine fremde Weiterleitung bleibt', () => {
  const r = rechner('entfernen-ts');
  assert.strictEqual(r.lauf(['--datei', path.join(releaseOrdner().ordner, `hex-farm-${V}.tar.gz`)]).status, 0);
  fs.writeFileSync(r.datei('serve.json'), JSON.stringify({ Web: { 'farm.tail1234.ts.net:443': { Handlers: { '/': { Proxy: 'http://127.0.0.1:3100' } } } } }));
  let aus = r.lauf(['--entfernen']);
  assert.strictEqual(aus.status, 0, aus.stderr);
  assert.match(r.lesen('tailscale.txt'), /^serve serve --https=443 off$/m);
  assert.match(aus.stdout, /tailscale serve \(https → 127\.0\.0\.1:3100\) abgeschaltet/);
  const fremd = rechner('entfernen-ts-fremd');
  assert.strictEqual(fremd.lauf(['--datei', path.join(releaseOrdner().ordner, `hex-farm-${V}.tar.gz`)]).status, 0);
  fs.writeFileSync(fremd.datei('serve.json'), JSON.stringify({ Web: { 'farm.tail1234.ts.net:443': { Handlers: { '/': { Proxy: 'http://127.0.0.1:8080' } } } } }));
  aus = fremd.lauf(['--entfernen']);
  assert.strictEqual(aus.status, 0);
  assert.strictEqual(fremd.lesen('tailscale.txt'), '');
});

test('Pfade mit Zeichen, die in Dienst-Datei oder Befehl etwas bedeuten könnten: abgelehnt', () => {
  const r = rechner('pfade');
  for (const boese of ['$(id)', 'a"b', 'a`b', 'a;b', 'a\\b']) {
    const aus = r.lauf(['--probe', '--datei', path.join(releaseOrdner().ordner, `hex-farm-${V}.tar.gz`)],
      { extra: { HEXFARM_BASIS: path.join(r.home, `hex${boese}farm`) } });
    assert.strictEqual(aus.status, 1, boese);
    assert.match(aus.stderr, /ungewöhnlichen Zeichen/, boese);
  }
});

// ---- Nachprüfung 24.11.2026: Grenzen der Abschottung, Rückweg der Dienst-Datei, Werkzeug, Release-Ziel ----
test('Abschottung: Datenordner = Home-Ordner oder im Programmordner abgelehnt; node in ~/bin gäbe den Home-Ordner frei → abgelehnt', () => {
  const echt = path.join(releaseOrdner().ordner, `hex-farm-${V}.tar.gz`);
  for (const daten of ['HOME', 'HOME/hex-farm/daten', 'HOME/..']) {
    const r = rechner('daten-grenze');
    fs.mkdirSync(r.basis, { recursive: true });
    fs.writeFileSync(path.join(r.basis, '.env'), `DATEN_DIR=${daten.replace('HOME', r.home)}\n`);
    const aus = r.lauf(['--probe', '--datei', echt]);
    assert.strictEqual(aus.status, 1, daten);
    assert.match(aus.stderr, /Datenordner .* geht nicht|Pfad mit \. oder \.\. geht nicht/, daten);
  }
  const r = rechner('node-home');
  const eigenesBin = path.join(r.home, 'bin');
  fs.mkdirSync(eigenesBin);
  ausfuehrbar(path.join(eigenesBin, 'node'), `#!/bin/bash\nexec "${process.execPath}" "$@"\n`);
  const aus = r.lauf(['--probe', '--datei', echt], { extra: { PATH: `${eigenesBin}:${r.env.PATH}` } });
  assert.strictEqual(aus.status, 1);
  assert.match(aus.stderr, /der Dienst sähe dann den ganzen Ordner/);
});

test('Rückweg: scheitert der Start, kommt auch die vorige Dienst-Datei zurück; --zurueck tauscht sie mit', () => {
  const r = rechner('dienst-rueck');
  assert.strictEqual(r.lauf(['--datei', variante('0.10.2')]).status, 0);
  fs.writeFileSync(r.dienst, `# vorige Dienst-Datei\nExecStart=/x ${r.basis}/aktuell/src/server.js\n`);
  fs.writeFileSync(r.datei('kaputt-0.10.3'), 'x');
  let aus = r.lauf(['--datei', variante('0.10.3')]);
  assert.strictEqual(aus.status, 1);
  assert.match(fs.readFileSync(r.dienst, 'utf8'), /^# vorige Dienst-Datei/, 'vorige Dienst-Datei wieder da');
  fs.rmSync(r.datei('kaputt-0.10.3'));
  aus = r.lauf(['--datei', variante('0.10.3')]);
  assert.strictEqual(aus.status, 0, aus.stderr);
  assert.match(fs.readFileSync(path.join(r.basis, 'dienst-vorher.service'), 'utf8'), /^# vorige Dienst-Datei/);
  assert.strictEqual(rechte(path.join(r.basis, 'dienst-vorher.service')), '600');
  aus = r.lauf(['--zurueck']);
  assert.strictEqual(aus.status, 0, aus.stderr);
  assert.match(aus.stdout, /Dienst-Datei der vorigen Version wieder eingesetzt/);
  assert.match(fs.readFileSync(r.dienst, 'utf8'), /^# vorige Dienst-Datei/);
});

test('Sicherung: FIFO statt Datenbank → klare Ablehnung statt Hängen; Werkzeug fasst fremde SQLite-Dateien nicht an', () => {
  const r = rechner('fifo-db');
  assert.strictEqual(r.lauf(['--datei', variante('0.10.2')]).status, 0);
  assert.strictEqual(spawnSync('mkfifo', [path.join(r.daten, 'hexfarm.db')]).status, 0);
  const aus = r.lauf(['--datei', variante('0.10.3')], {});
  assert.strictEqual(aus.status, 1);
  assert.match(aus.stderr, /hexfarm\.db ist keine normale Datei/);
  assert.strictEqual(r.ziel('aktuell'), 'versionen/0.10.2');
  // fremde SQLite-Datei: das Werkzeug legt keine HEX-FARM-Tabellen an
  const fremd = path.join(r.home, 'fremd.db');
  const Database = require('better-sqlite3');
  const f = new Database(fremd);
  f.exec('CREATE TABLE notiz (t TEXT)');
  f.close();
  const w = spawnSync(process.execPath, [path.join(WURZEL, 'tools', 'zugang-notfall.js'), '--db', fremd], { encoding: 'utf8', env: { PATH: process.env.PATH } });
  assert.strictEqual(w.status, 1);
  assert.match(w.stderr, /keine HEX-FARM-Datenbank/);
  const g = new Database(fremd, { readonly: true });
  assert.deepStrictEqual(g.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((x) => x.name), ['notiz']);
  g.close();
  // Verweis als Datenbank: abgelehnt
  const link = path.join(r.home, 'link.db');
  fs.symlinkSync(fremd, link);
  const l = spawnSync(process.execPath, [path.join(WURZEL, 'tools', 'zugang-notfall.js'), '--db', link], { encoding: 'utf8', env: { PATH: process.env.PATH } });
  assert.strictEqual(l.status, 1);
  assert.match(l.stderr, /keine normale Datei/);
});

test('Repo aus der Umgebung wird immer geprüft (landet im abgelegten Installer); Release-Ziel . oder Verweis auf dist/ abgelehnt', () => {
  const r = rechner('repo-env');
  const aus = r.lauf(['--probe', '--datei', variante('0.10.2')], { extra: { HEXFARM_REPO: 'a/b"; echo boese; "' } });
  assert.strictEqual(aus.status, 1);
  assert.match(aus.stderr, /HEXFARM_REPO sieht nicht aus wie besitzer\/name/);
  let b = sh([path.join(WURZEL, 'tools', 'release-bauen.sh'), '--arbeitsstand', '--ziel', path.join(WURZEL, 'dist', '.')], { cwd: WURZEL });
  assert.strictEqual(b.status, 1);
  assert.match(b.stderr, /nicht \. oder \.\.|nicht nach dist\//);
  const verweis = path.join(tmp('verweis'), 'ziel');
  fs.mkdirSync(path.join(WURZEL, 'dist'), { recursive: true });
  const leerVorher = fs.readdirSync(path.join(WURZEL, 'dist')).length === 0;
  fs.symlinkSync(path.join(WURZEL, 'dist'), verweis);
  try {
    b = sh([path.join(WURZEL, 'tools', 'release-bauen.sh'), '--arbeitsstand', '--ziel', verweis], { cwd: WURZEL });
    assert.strictEqual(b.status, 1);
    assert.match(b.stderr, /--arbeitsstand nicht nach dist\//);
  } finally {
    if (leerVorher) fs.rmSync(path.join(WURZEL, 'dist'), { recursive: true, force: true });
  }
});

test('Endprüfung 26.11.: abgebrochener Download führt nichts aus; --zurueck nach zwei Updates nimmt die Dienst-Datei der vorigen Version; hex-farm update behält den Programmordner; Werte mit Zeilenumbruch abgelehnt', () => {
  // a) install.sh abgeschnitten (curl … | bash bricht ab): weder mitten in main() noch direkt vor dem Aufruf passiert etwas
  const voll = fs.readFileSync(path.join(WURZEL, 'install.sh'), 'utf8');
  const ende = voll.lastIndexOf('main "$@"');
  assert.ok(ende > 0 && voll.slice(ende).trim() === 'main "$@"', 'main "$@" ist die letzte Zeile');
  for (const [name, text] of [['mitte', voll.slice(0, voll.lastIndexOf('\n', Math.floor(voll.length * 0.8)) + 1)], ['vor-aufruf', voll.slice(0, ende)]]) {
    const r = rechner(`abbruch-${name}`);
    const halb = path.join(r.w, 'halb.sh');
    ausfuehrbar(halb, text);
    r.lauf(['--datei', variante('0.10.2')], { skript: halb });
    assert.ok(!fs.existsSync(r.basis), `${name}: kein Programmordner`);
    assert.strictEqual(r.lesen('systemctl.txt'), '', `${name}: systemctl nicht aufgerufen`);
    assert.ok(!fs.existsSync(r.dienst), `${name}: keine Dienst-Datei`);
  }

  // b) 0.10.1 → 0.10.2 → 0.10.3 mit unveränderter Dienst-Datei: --zurueck setzt die von 0.10.2 ein, nicht die von 0.10.1
  const z = rechner('zurueck-zwei');
  assert.strictEqual(z.lauf(['--datei', variante('0.10.1')]).status, 0);
  fs.writeFileSync(z.dienst, `# Dienst-Datei von 0.10.1\nExecStart=/x ${z.basis}/aktuell/src/server.js\n`);
  assert.strictEqual(z.lauf(['--datei', variante('0.10.2')]).status, 0);
  const von0102 = fs.readFileSync(z.dienst, 'utf8');
  let aus = z.lauf(['--datei', variante('0.10.3')]);
  assert.strictEqual(aus.status, 0, aus.stdout + aus.stderr);
  assert.strictEqual(fs.readFileSync(path.join(z.basis, 'dienst-vorher.service'), 'utf8'), von0102);
  aus = z.lauf(['--zurueck']);
  assert.strictEqual(aus.status, 0, aus.stdout + aus.stderr);
  assert.strictEqual(z.ziel('aktuell'), 'versionen/0.10.2');
  assert.strictEqual(fs.readFileSync(z.dienst, 'utf8'), von0102, 'nicht die Dienst-Datei von 0.10.1');

  // c) eigener Programmordner (HEXFARM_BASIS): hex-farm update bleibt dort, auch ohne die Variable
  const b = rechner('eigene-basis');
  const anders = path.join(b.home, 'anders');
  aus = sh([path.join(WURZEL, 'install.sh'), '--datei', variante('0.10.1')], { env: { ...b.env, HEXFARM_BASIS: anders }, cwd: b.home });
  assert.strictEqual(aus.status, 0, aus.stdout + aus.stderr);
  const ohneBasis = { ...b.env };
  delete ohneBasis.HEXFARM_BASIS;
  aus = spawnSync(b.befehl, ['update', '--datei', variante('0.10.2')], { encoding: 'utf8', env: ohneBasis, cwd: b.home });
  assert.strictEqual(aus.status, 0, aus.stdout + aus.stderr);
  assert.strictEqual(fs.readlinkSync(path.join(anders, 'aktuell')), 'versionen/0.10.2');
  assert.ok(!fs.existsSync(path.join(b.home, 'hex-farm')), 'kein zweiter Programmordner');

  // d) Repo und Version werden als GANZER Wert geprüft (grep <<< prüfte nur eine Zeile)
  const m = rechner('zeilen');
  aus = m.lauf(['--datei', variante('0.10.1')], { extra: { HEXFARM_REPO: 'beispiel/hex-farm\necho EINGESCHLEUST' } });
  assert.strictEqual(aus.status, 1);
  assert.match(aus.stderr, /HEXFARM_REPO sieht nicht aus wie besitzer\/name/);
  assert.ok(!fs.existsSync(m.basis));
  aus = m.lauf(['--version', '0.10.1\n../x'], { extra: { HEXFARM_REPO: 'beispiel/hex-farm' } });
  assert.notStrictEqual(aus.status, 0);
  assert.match(aus.stderr, /--version: z\. B\. 0\.10\.1/);
  assert.strictEqual(m.lesen('curl.txt'), '', 'nichts heruntergeladen');
});

test('Endprüfung 26.11.: release-bauen – Archiv ohne Bauzeit (gzip ohne Zeit, Ordner und install.sh mit der Zeit der Dateien)', () => {
  const { ordner } = releaseOrdner();
  const archiv = fs.readFileSync(path.join(ordner, `hex-farm-${V}.tar.gz`));
  assert.strictEqual(archiv.readUInt32LE(4), 0, 'gzip-Kopf ohne Zeit');
  assert.strictEqual(archiv[3] & 0x08, 0, 'gzip-Kopf ohne Dateinamen');
  const liste = spawnSync('tar', ['-tvzf', path.join(ordner, `hex-farm-${V}.tar.gz`)], { encoding: 'utf8', env: { ...process.env, TZ: 'UTC', LC_ALL: 'C' } }).stdout;
  const zeit = (name) => (liste.split('\n').find((z) => z.endsWith(` ${name}`)) || '').replace(/^\S+\s+\S+\s+\S+\s+\S+\s+\S+\s+(.+?)\s+\S+$/, '$1');
  assert.ok(zeit(`hex-farm-${V}/package.json`), liste.slice(0, 300));
  assert.strictEqual(zeit(`hex-farm-${V}/install.sh`), zeit(`hex-farm-${V}/package.json`));
  assert.strictEqual(zeit(`hex-farm-${V}/`), zeit(`hex-farm-${V}/package.json`));
});
