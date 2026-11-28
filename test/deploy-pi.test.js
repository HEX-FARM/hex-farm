// Pi-Paket (deploy/pi): Vorlage ohne Entwicklungs-Schalter und ohne echte Drucker, Druckerliste für den ersten Start,
// Dienst mit Grenzen und Härtung, Übertragung ohne Geheimnisse, Skripte syntaktisch in Ordnung,
// Installation als Trockenlauf
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const db = require('../src/db');
const BambuAdapter = require('../src/drucker/adapter/bambu');
const { envName } = require('../src/config');

const PI = path.join(__dirname, '..', 'deploy', 'pi');
const lesen = (datei) => fs.readFileSync(path.join(PI, datei), 'utf8');
const werte = (text) => Object.fromEntries(text.split('\n').filter((z) => /^[A-Z_0-9]+=/.test(z)).map((z) => [z.slice(0, z.indexOf('=')), z.slice(z.indexOf('=') + 1)]));

test('env.beispiel: nur lokal lauschen, Kameras schonend, Bedarfsquelle leer (von Hand setzen), kein LOGIN_OFF/SIM_ALL, englische Namen', () => {
  const w = werte(lesen('env.beispiel'));
  assert.strictEqual(w.HOST, '127.0.0.1');
  assert.strictEqual(w.DEMAND_SOURCE_URL, '', 'in der Vorlage leer – erst setzen, wenn die Bedarfsquelle läuft');
  assert.strictEqual(w.CAMERA_MAX_PARALLEL, '1');
  assert.strictEqual(w.CAMERA_RTSPS_MODE, 'still');
  assert.ok(!('LOGIN_OFF' in w) && !('SIM_ALL' in w) && !('LOGIN_AUS' in w) && !('SIM_ALLE' in w));
  // nur die englischen Namen (die früheren gelten weiter, stehen aber nicht in der Vorlage)
  const { FRUEHER } = require('../src/config');
  for (const alt of Object.values(FRUEHER)) assert.ok(!(alt in w), alt);
  for (const [k, v] of Object.entries(w)) {
    if (/CODE|HASH|SECRET|VAPID/.test(k)) assert.strictEqual(v, '', `${k} ohne Wert in der Vorlage`);
  }
});

test('env.beispiel: ab Werk keine Druckerliste, keine echten Drucker oder Adressen; eigene Druckerliste nicht im Repo', () => {
  const w = werte(lesen('env.beispiel'));
  assert.strictEqual(w.PRINTERS_FILE, '', 'Drucker legt man unter ⚙ Einstellungen an');
  assert.ok(!fs.existsSync(path.join(PI, 'drucker.json')), 'echte Druckerliste liegt privat, nicht im Repo');
  assert.ok('PRINTER_P2S_1_CODE' in w, 'ein Beispiel für den Namen der Code-Variablen');
  assert.strictEqual(envName('p2s-1', 'CODE'), 'PRINTER_P2S_1_CODE');
  assert.ok(!/https:\/\/[a-z0-9-]+\.[a-z0-9-]+\.ts\.net/i.test(lesen('env.beispiel')), 'nur der Platzhalter <computer>.<tailnet>.ts.net');
});

test('Druckerliste: nur beim ersten Start übernommen; ohne Code verbindet sich kein Drucker', () => {
  const os = require('os');
  const datei = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'hexfarm-liste-')), 'drucker.json');
  const liste = [
    { id: 'p2s-1', name: 'P2S-1', modell: 'P2S', adapter: 'bambu', kamera: 'rtsps', host: '192.0.2.21', seriennummer: 'BSP00A000000001' },
    { id: 'a1-1', name: 'A1', modell: 'A1', adapter: 'bambu', kamera: 'bambu6000', host: '', seriennummer: '' },
    { id: 'e5m-1', name: 'Ender', modell: 'ENDER5MAX', adapter: 'creality', kamera: 'keine', host: '192.0.2.31' },
  ];
  fs.writeFileSync(datei, JSON.stringify(liste));
  const datenbank = db.oeffnen(':memory:');
  try {
    assert.strictEqual(db.druckerSeeden(datenbank, datei), liste.length);
    assert.strictEqual(db.druckerSeeden(datenbank, datei), 0, 'zweiter Start übernimmt nichts');
    const zeilen = datenbank.prepare('SELECT * FROM drucker ORDER BY sortierung').all();
    assert.deepStrictEqual(zeilen.map((z) => [z.id, z.host, z.seriennummer]), liste.map((d) => [d.id, d.host || null, d.seriennummer || null]));
    for (const z of zeilen.filter((x) => x.adapter === 'bambu')) {
      const fehlt = new BambuAdapter(z, { config: { envName }, code: '' }).fehlendeAngaben();
      assert.ok(fehlt.includes(`Zugangscode fehlt (${envName(z.id, 'CODE')})`), `${z.id}: ${fehlt.join(', ')}`);
      if (z.host && z.seriennummer) assert.strictEqual(fehlt.length, 1, `${z.id}: nur der Code fehlt`);
    }
  } finally {
    datenbank.close();
  }
});

test('hex-farm.service: Speicher-/CPU-Grenzen, Härtung, schreiben nur in den Datenordner', () => {
  const d = lesen('hex-farm.service');
  for (const zeile of ['MemoryMax=512M', 'MemoryHigh=384M', 'CPUQuota=150%', 'Nice=10', 'NoNewPrivileges=true', 'ProtectSystem=strict',
    'ProtectHome=read-only', 'ReadWritePaths=@DATEN@', 'ExecStart=@NODE@ src/server.js', 'User=@NUTZER@', 'Restart=on-failure']) {
    assert.ok(d.split('\n').includes(zeile), zeile);
  }
  assert.ok(!/MemoryDenyWriteExecute/.test(d), 'würde den JIT von Node blockieren');
});

test('uebertragen.sh: nie .env, Daten, node_modules, .git oder .claude (Arbeitskopien) auf den Pi kopieren', () => {
  const s = lesen('uebertragen.sh');
  for (const muster of ['--exclude node_modules', "--exclude '/data*/'", '--exclude /.env', '--exclude .git', '--exclude /test/', '--exclude /.claude/', '--exclude /dist/']) assert.ok(s.includes(muster), muster);
});

test('uebertragen.sh: erst sichern (ohne Sicherung keine Übertragung), dann kopieren', () => {
  const s = lesen('uebertragen.sh');
  const sichern = s.indexOf("ssh \"$ZIEL\" 'bash -s' < deploy/pi/sichern.sh");
  assert.ok(sichern > 0, 'sichern.sh wird auf dem Pi ausgeführt');
  assert.ok(sichern < s.indexOf('rsync -av --delete'), 'vor dem rsync');
  assert.match(s, /Backup failed – nothing transferred\.[\s\S]*exit 1/);
});

test('uebertragen.sh: Ziel aus ZIEL oder deploy/pi/lokal.env (nie im Repo), ohne Ziel nichts; PROBE=1 sichert nicht und kopiert nicht', () => {
  const os = require('os');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hexfarm-uebertragen-'));
  const bin = path.join(tmp, 'bin');
  const protokoll = path.join(tmp, 'aufrufe.log');
  try {
    fs.mkdirSync(path.join(tmp, 'code', 'deploy', 'pi'), { recursive: true });
    fs.mkdirSync(bin);
    for (const f of ['uebertragen.sh', 'sichern.sh']) fs.copyFileSync(path.join(PI, f), path.join(tmp, 'code', 'deploy', 'pi', f));
    for (const prog of ['ssh', 'rsync']) fs.writeFileSync(path.join(bin, prog), `#!/bin/bash\necho "${prog} $*" >> "${protokoll}"\n`, { mode: 0o755 });
    const lauf = (env = {}) => {
      fs.writeFileSync(protokoll, '');
      const r = spawnSync('bash', [path.join(tmp, 'code', 'deploy', 'pi', 'uebertragen.sh')], {
        encoding: 'utf8', env: { ...process.env, ZIEL: '', PROBE: '', PATH: `${bin}:${process.env.PATH}`, ...env },
      });
      return { ...r, aufrufe: fs.readFileSync(protokoll, 'utf8').trim().split('\n').filter(Boolean) };
    };
    let r = lauf();
    assert.strictEqual(r.status, 2);
    assert.match(r.stderr, /No target/);
    assert.deepStrictEqual(r.aufrufe, [], 'ohne Ziel kein ssh, kein rsync');

    fs.writeFileSync(path.join(tmp, 'code', 'deploy', 'pi', 'lokal.env'), '# mein Pi\nZIEL=meinpi\n');
    r = lauf({ PROBE: '1' });
    assert.strictEqual(r.status, 0, r.stderr);
    assert.deepStrictEqual(r.aufrufe.map((a) => a.split(' ').slice(0, 4).join(' ')), ['ssh meinpi bash -s', 'rsync -av --delete -n']);
    assert.ok(r.aufrufe[0].endsWith('bash -s -- --probe'), 'Sicherung nur als Probe');
    assert.ok(r.aufrufe[1].includes('--exclude /deploy/pi/lokal.env') && r.aufrufe[1].endsWith('./ meinpi:hex-farm/'));
    assert.match(r.stdout, /Dry run done – nothing transferred/);

    r = lauf({ ZIEL: 'anderer' });
    assert.strictEqual(r.status, 0, r.stderr);
    assert.deepStrictEqual(r.aufrufe.map((a) => a.split(' ').slice(0, 4).join(' ')), ['ssh anderer bash -s', 'rsync -av --delete --exclude'], 'ZIEL geht vor lokal.env');
    assert.match(r.stdout, /ssh -t anderer bash hex-farm\/deploy\/pi\/installieren\.sh/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  const ignoriert = spawnSync('git', ['check-ignore', '-q', 'deploy/pi/lokal.env'], { cwd: path.join(__dirname, '..') });
  assert.strictEqual(ignoriert.status, 0, 'lokal.env steht in .gitignore');
});

test('sichern.sh: Code ohne node_modules/.env und Datenbank, die letzten 3 Stände; zurueck.sh listet und probt', () => {
  const os = require('os');
  const Database = require('better-sqlite3');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hexfarm-sichern-'));
  const code = path.join(tmp, 'hex-farm');
  const daten = path.join(tmp, 'daten');
  const ablage = path.join(tmp, 'sicherung');
  try {
    fs.mkdirSync(path.join(code, 'src'), { recursive: true });
    fs.mkdirSync(daten);
    fs.writeFileSync(path.join(code, 'package.json'), JSON.stringify({ name: 'hex-farm', version: '9.9.9' }));
    fs.writeFileSync(path.join(code, 'package-lock.json'), '{}');
    fs.writeFileSync(path.join(code, 'src', 'x.js'), 'module.exports = 1;\n');
    fs.writeFileSync(path.join(code, '.env'), 'GEHEIM=1\n');
    // node_modules dort, wo Node better-sqlite3 tatsächlich findet (auch in Arbeitskopien ohne eigenes)
    fs.symlinkSync(path.dirname(path.dirname(require.resolve('better-sqlite3/package.json'))), path.join(code, 'node_modules'));
    const quelle = new Database(path.join(daten, 'hexfarm.db'));
    quelle.pragma('journal_mode = WAL');
    quelle.exec("CREATE TABLE t (x TEXT); INSERT INTO t VALUES ('drin');");
    const env = { ...process.env, HEXFARM_CODE: code, HEXFARM_DATEN: daten, HEXFARM_SICHERUNG: ablage };
    const lauf = (skript, args = []) => spawnSync('bash', [path.join(PI, skript), ...args], { encoding: 'utf8', env });

    let r = lauf('sichern.sh', ['--probe']);
    assert.strictEqual(r.status, 0, r.stderr);
    assert.ok(!fs.existsSync(ablage), 'Probe legt nichts an');

    for (let i = 0; i < 4; i += 1) {
      r = lauf('sichern.sh');
      assert.strictEqual(r.status, 0, r.stderr);
    }
    quelle.close();
    const staende = fs.readdirSync(ablage).sort();
    assert.strictEqual(staende.length, 3, 'nur die letzten 3');
    const neu = path.join(ablage, staende[2]);
    assert.ok(fs.existsSync(path.join(neu, 'code', 'src', 'x.js')));
    assert.ok(!fs.existsSync(path.join(neu, 'code', '.env')), 'keine .env in der Sicherung');
    assert.ok(!fs.existsSync(path.join(neu, 'code', 'node_modules')), 'kein node_modules');
    assert.match(fs.readFileSync(path.join(neu, 'info.txt'), 'utf8'), /^Version: 9\.9\.9$/m);
    const kopie = new Database(path.join(neu, 'hexfarm.db'), { readonly: true });
    assert.strictEqual(kopie.prepare('SELECT x FROM t').get().x, 'drin', 'Datenbank vollständig (auch aus dem WAL)');
    kopie.close();
    assert.match(r.stdout, new RegExp(`zurueck\\.sh ${staende[2]}`));

    r = lauf('zurueck.sh');
    assert.strictEqual(r.status, 2);
    for (const s of staende) assert.ok(r.stdout.includes(s), s);
    fs.writeFileSync(path.join(code, 'src', 'x.js'), 'module.exports = 2;\n');
    r = lauf('zurueck.sh', [staende[2], '--mit-db', '--probe']);
    assert.strictEqual(r.status, 0, r.stderr);
    assert.match(r.stdout, /== Dry run done – nothing changed\./);
    assert.strictEqual(fs.readFileSync(path.join(code, 'src', 'x.js'), 'utf8'), 'module.exports = 2;\n', 'Probe spielt nichts zurück');
    assert.strictEqual(lauf('zurueck.sh', ['20990101-000000']).status, 2, 'unbekannter Stempel');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('sichern.sh: Abbruch hinterlässt keinen halben Stand; zurueck.sh --mit-db: DB zurück, vorherige DB bleibt über alle Rotationen, Rückweg-Werkzeuge bleiben', () => {
  const os = require('os');
  const Database = require('better-sqlite3');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hexfarm-zurueck-'));
  const code = path.join(tmp, 'hex-farm');
  const daten = path.join(tmp, 'daten');
  const ablage = path.join(tmp, 'sicherung');
  const bin = path.join(tmp, 'bin');
  const protokoll = path.join(tmp, 'sudo.log');
  try {
    fs.mkdirSync(path.join(code, 'deploy', 'pi'), { recursive: true });
    fs.mkdirSync(daten);
    fs.mkdirSync(bin);
    fs.writeFileSync(path.join(code, 'package.json'), JSON.stringify({ name: 'hex-farm', version: '0.2.0' }));
    fs.writeFileSync(path.join(code, 'package-lock.json'), '{}');
    fs.writeFileSync(path.join(code, 'deploy', 'pi', 'installieren.sh'), 'echo "installiert (Stub)"\n');
    // sudo nur protokollieren (systemctl stop) – nichts am echten System
    fs.writeFileSync(path.join(bin, 'sudo'), `#!/bin/bash\necho "sudo $*" >> "${protokoll}"\n`, { mode: 0o755 });
    const env = { ...process.env, HEXFARM_CODE: code, HEXFARM_DATEN: daten, HEXFARM_SICHERUNG: ablage, PATH: `${bin}:${process.env.PATH}` };
    const lauf = (skript, args = []) => spawnSync('bash', [path.join(PI, skript), ...args], { encoding: 'utf8', env });
    const dbSchreiben = (wert) => {
      const d = new Database(path.join(daten, 'hexfarm.db'));
      d.exec(`CREATE TABLE IF NOT EXISTS t (x TEXT); DELETE FROM t; INSERT INTO t VALUES ('${wert}');`);
      d.close();
    };
    const dbLesen = (datei) => {
      const d = new Database(datei, { readonly: true });
      try { return d.prepare('SELECT x FROM t').get().x; } finally { d.close(); }
    };

    // ohne better-sqlite3 (kein node_modules) bricht die Sicherung ab – ohne Reste
    dbSchreiben('vorher');
    let r = lauf('sichern.sh');
    assert.notStrictEqual(r.status, 0);
    assert.deepStrictEqual(fs.existsSync(ablage) ? fs.readdirSync(ablage) : [], [], 'kein halber Stand, kein .neu-Ordner');

    fs.symlinkSync(path.dirname(path.dirname(require.resolve('better-sqlite3/package.json'))), path.join(code, 'node_modules'));
    r = lauf('sichern.sh');
    assert.strictEqual(r.status, 0, r.stderr);
    const [s1] = fs.readdirSync(ablage);
    // danach: neue Version mit Rückweg-Werkzeugen, neue Buchungen in der DB
    fs.writeFileSync(path.join(code, 'package.json'), JSON.stringify({ name: 'hex-farm', version: '0.3.0' }));
    for (const f of ['zurueck.sh', 'sichern.sh']) fs.copyFileSync(path.join(PI, f), path.join(code, 'deploy', 'pi', f));
    dbSchreiben('nachher');

    r = lauf('zurueck.sh', [s1, '--mit-db']);
    assert.strictEqual(r.status, 0, r.stderr);
    assert.match(r.stdout, /installiert \(Stub\)/);
    assert.match(fs.readFileSync(protokoll, 'utf8'), /sudo systemctl stop hex-farm\.service/);
    assert.strictEqual(JSON.parse(fs.readFileSync(path.join(code, 'package.json'), 'utf8')).version, '0.2.0', 'Code zurück');
    assert.strictEqual(dbLesen(path.join(daten, 'hexfarm.db')), 'vorher', 'DB zurück');
    for (const f of ['zurueck.sh', 'sichern.sh']) assert.ok(fs.existsSync(path.join(code, 'deploy', 'pi', f)), `${f} bleibt`);
    const beiseite = fs.readdirSync(ablage).filter((f) => f.startsWith('vor-zurueck-'));
    assert.strictEqual(beiseite.length, 1);
    assert.strictEqual(dbLesen(path.join(ablage, beiseite[0], 'hexfarm.db')), 'nachher', 'vorherige DB beiseitegelegt');

    for (let i = 0; i < 4; i += 1) assert.strictEqual(lauf('sichern.sh').status, 0);
    const danach = fs.readdirSync(ablage);
    assert.strictEqual(danach.filter((f) => /^20\d{6}-\d{6}/.test(f)).length, 3, 'drei Stände');
    assert.ok(!danach.includes(s1), 'ältester Stand rotiert');
    assert.ok(danach.includes(beiseite[0]), 'beiseitegelegte DB übersteht die Rotation');
    r = lauf('zurueck.sh');
    assert.ok(!r.stdout.includes('vor-zurueck-'), 'nicht als Stand gelistet');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Skripte: Syntax in Ordnung; Installation als Trockenlauf ändert nichts', () => {
  for (const datei of ['installieren.sh', 'uebertragen.sh', 'vorab-pruefen.sh', 'sichern.sh', 'zurueck.sh']) {
    const r = spawnSync('bash', ['-n', path.join(PI, datei)], { encoding: 'utf8' });
    assert.strictEqual(r.status, 0, `${datei}: ${r.stderr}`);
  }
  const daten = fs.mkdtempSync(path.join(require('os').tmpdir(), 'hexfarm-probe-'));
  try {
    const r = spawnSync('bash', [path.join(PI, 'installieren.sh'), '--probe'], { encoding: 'utf8', env: { ...process.env, HEXFARM_DATEN: path.join(daten, 'neu') } });
    assert.strictEqual(r.status, 0, r.stderr);
    assert.match(r.stdout, /== Dry run done – nothing changed\./);
    assert.ok(!fs.existsSync(path.join(daten, 'neu')), 'kein Datenordner angelegt');
  } finally {
    fs.rmSync(daten, { recursive: true, force: true });
  }
});
