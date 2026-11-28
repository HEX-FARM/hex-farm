// 0.10.0: Geheimnisse selbst erzeugen und verwahren (src/geheim.js), Zugangscodes im Drucker-Formular,
// /gesundheit nach außen nur „lebt", Lauschadresse 127.0.0.1 als Vorgabe.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const geheim = require('../src/geheim');
const { starten } = require('./helfer/server');
const server = require('../src/server');

const still = { log() {}, warn() {}, error() {} };
const DRUCKER_DATEI = path.join(__dirname, '..', 'seed', 'demo-drucker.json');
const ordnerNeu = (name) => fs.mkdtempSync(path.join(os.tmpdir(), `hexfarm-${name}-`));
const rechte = (datei) => (fs.statSync(datei).mode & 0o777).toString(8);

test('geheim.einrichten: erzeugt fehlende Schlüssel einmal (0700/0600), liest sie danach wieder; .env hat Vorrang', () => {
  const ordner = ordnerNeu('geheim');
  try {
    const a = geheim.einrichten({ datenDir: ordner });
    assert.match(a.SESSION_SECRET, /^[0-9a-f]{64}$/);
    assert.match(a.VAPID_PRIVAT, /^[A-Za-z0-9_-]{43}$/);
    assert.deepStrictEqual(a.quellen, { sitzung: 'datenordner', vapid: 'datenordner' });
    assert.deepStrictEqual(a.neu, ['Session key', 'Push key'], 'englisch – fürs Log');
    assert.deepStrictEqual(a.fehler, []);
    assert.strictEqual(rechte(path.join(ordner, 'geheim')), '700');
    assert.strictEqual(rechte(path.join(ordner, 'geheim', 'sitzung.schluessel')), '600');
    assert.strictEqual(rechte(path.join(ordner, 'geheim', 'vapid.privat')), '600');
    // zweiter Start: dieselben Werte, nichts neu
    const b = geheim.einrichten({ datenDir: ordner });
    assert.strictEqual(b.SESSION_SECRET, a.SESSION_SECRET);
    assert.strictEqual(b.VAPID_PRIVAT, a.VAPID_PRIVAT);
    assert.deepStrictEqual(b.neu, []);
    // .env gewinnt – die Dateien bleiben unberührt
    const c = geheim.einrichten({ datenDir: ordner, sessionSecret: 'aus-der-env', vapidPrivat: 'auch-env' });
    assert.strictEqual(c.SESSION_SECRET, 'aus-der-env');
    assert.strictEqual(c.VAPID_PRIVAT, 'auch-env');
    assert.deepStrictEqual(c.quellen, { sitzung: 'env', vapid: 'env' });
    assert.strictEqual(fs.readFileSync(path.join(ordner, 'geheim', 'sitzung.schluessel'), 'utf8').trim(), a.SESSION_SECRET);
    // LOGIN_AUS: kein Sitzungsschlüssel nötig, Push-Schlüssel trotzdem
    const d = ordnerNeu('geheim-aus');
    const e = geheim.einrichten({ datenDir: d, ohneSitzung: true });
    assert.strictEqual(e.SESSION_SECRET, '');
    assert.ok(!fs.existsSync(path.join(d, 'geheim', 'sitzung.schluessel')) && fs.existsSync(path.join(d, 'geheim', 'vapid.privat')));
    fs.rmSync(d, { recursive: true, force: true });
  } finally {
    fs.rmSync(ordner, { recursive: true, force: true });
  }
});

test('geheim.einrichten: flüchtig (DB im Speicher) schreibt nichts; Fehler halten den Start nicht auf und überschreiben nichts', () => {
  const ordner = ordnerNeu('geheim-fehler');
  try {
    const f = geheim.einrichten({ datenDir: ordner, fluechtig: true });
    assert.match(f.SESSION_SECRET, /^[0-9a-f]{64}$/);
    assert.deepStrictEqual(f.quellen, { sitzung: 'fluechtig', vapid: 'fluechtig' });
    assert.ok(!fs.existsSync(path.join(ordner, 'geheim')), 'nichts auf der Platte');
    // beschädigter Sitzungsschlüssel: leer + Fehler, Datei bleibt (ein neuer Schlüssel würde alle abmelden)
    fs.mkdirSync(path.join(ordner, 'geheim'));
    fs.writeFileSync(path.join(ordner, 'geheim', 'sitzung.schluessel'), 'kaputt');
    fs.writeFileSync(path.join(ordner, 'geheim', 'drucker-codes.json'), '{nicht json');
    const g = geheim.einrichten({ datenDir: ordner });
    assert.strictEqual(g.SESSION_SECRET, '');
    assert.strictEqual(g.quellen.sitzung, 'aus');
    assert.match(g.VAPID_PRIVAT, /^[A-Za-z0-9_-]{43}$/, 'Push-Schlüssel trotzdem');
    assert.strictEqual(fs.readFileSync(path.join(ordner, 'geheim', 'sitzung.schluessel'), 'utf8'), 'kaputt');
    assert.ok(g.fehler.some((t) => t.startsWith('Sitzungsschlüssel: geheim/sitzung.schluessel ist beschädigt')), g.fehler.join(' | '));
    assert.ok(g.fehler.some((t) => t.includes('drucker-codes.json ist beschädigt')));
    assert.match(g.codes.fehler, /beschädigt/);
    assert.throws(() => g.codes.setzen('p2s-1', 'abcd1234'), /beschädigt/);
    assert.strictEqual(fs.readFileSync(path.join(ordner, 'geheim', 'drucker-codes.json'), 'utf8'), '{nicht json', 'nicht überschrieben');
    assert.ok(g.fehler.every((t) => !t.includes('kaputt')), 'Inhalte nie im Fehlertext');
    // Ordner nicht anlegbar (Datei statt Ordner): alles leer, Codes nicht speicherbar
    const blockiert = ordnerNeu('geheim-blockiert');
    fs.writeFileSync(path.join(blockiert, 'geheim'), 'datei');
    const h = geheim.einrichten({ datenDir: blockiert });
    assert.strictEqual(h.SESSION_SECRET, '');
    assert.strictEqual(h.VAPID_PRIVAT, '');
    assert.match(h.fehler[0], /^Ordner .*geheim nicht anlegbar/);
    assert.throws(() => h.codes.setzen('p2s-1', 'abcd1234'), /nicht gespeichert werden/);
    fs.rmSync(blockiert, { recursive: true, force: true });
  } finally {
    fs.rmSync(ordner, { recursive: true, force: true });
  }
});

test('geheim.druckerCodes: setzen prüft (4–32 Buchstaben/Ziffern), Datei 0600, entfernen; ungültige Einträge werden beim Lesen übergangen', () => {
  const ordner = ordnerNeu('codes');
  try {
    const datei = path.join(ordner, 'drucker-codes.json');
    const c = geheim.druckerCodes(datei);
    assert.strictEqual(c.get('p2s-1'), '');
    for (const falsch of ['', 'abc', 'mit leer', 'ä1234567', 'x'.repeat(33), '12345678;rm']) {
      assert.throws(() => c.setzen('p2s-1', falsch), /4 bis 32 Buchstaben oder Ziffern/, falsch);
    }
    c.setzen('p2s-1', ' 12345678 ');
    c.setzen('a1-1', 'AbC123xy');
    assert.strictEqual(c.get('p2s-1'), '12345678');
    assert.strictEqual(rechte(datei), '600');
    assert.deepStrictEqual(JSON.parse(fs.readFileSync(datei, 'utf8')), { 'p2s-1': '12345678', 'a1-1': 'AbC123xy' });
    assert.ok(!fs.existsSync(`${datei}.neu`));
    assert.strictEqual(c.entfernen('a1-1'), true);
    assert.strictEqual(c.entfernen('a1-1'), false);
    assert.strictEqual(c.get('__proto__'), '');
    // neu eingelesen: dieselben Werte; fremde/ungültige Einträge zählen nicht
    fs.writeFileSync(datei, JSON.stringify({ 'p2s-1': '12345678', kaputt: 'mit leer', zahl: 12345678 }));
    const d = geheim.druckerCodes(datei);
    assert.strictEqual(d.get('p2s-1'), '12345678');
    assert.strictEqual(d.get('kaputt'), '');
    assert.strictEqual(d.get('zahl'), '');
  } finally {
    fs.rmSync(ordner, { recursive: true, force: true });
  }
});

async function mitServer(fn, extra = {}) {
  const ordner = ordnerNeu('server');
  const app = starten({
    PORT: 0, DB_DATEI: path.join(ordner, 'hexfarm.db'), DATEN_DIR: ordner, SIM_ALLE: true, LOGIN_AUS: true, DRUCKER_DATEI, log: still, ...extra,
  });
  try {
    await new Promise((ok) => (app.server.listening ? ok() : app.server.once('listening', ok)));
    await fn({ app, ordner, basis: `http://127.0.0.1:${app.server.address().port}` });
  } finally {
    await app.stoppen();
    fs.rmSync(ordner, { recursive: true, force: true });
  }
}

const formular = async (basis, pfad, felder) => {
  const r = await fetch(`${basis}${pfad}`, { method: 'POST', body: new URLSearchParams(felder), redirect: 'manual', headers: { 'sec-fetch-site': 'same-origin' } });
  const u = new URL(r.headers.get('location'), 'http://x');
  return { m: u.searchParams.get('m'), f: u.searchParams.get('f') };
};

test('Drucker-Formular: Zugangscode speichern, nie anzeigen, Adapter bekommt ihn; ungültig → nichts geändert; entfernen; .env hat Vorrang', async () => {
  const ENV = 'DRUCKER_A1_1_CODE';
  const vorher = process.env[ENV];
  process.env[ENV] = 'ausEnv99';
  try {
    await mitServer(async ({ app, ordner, basis }) => {
      const datei = path.join(ordner, 'geheim', 'drucker-codes.json');
      const drucker = { id: 'p2s-1', name: 'P2S-1', modell: 'P2S', adapter: 'bambu', seriennummer: 'BSP0000001', kamera: 'keine', sortierung: '0', aktiv: 'on' };
      // ungültig: Fehler, Drucker und Codes unverändert
      let r = await formular(basis, '/einstellungen/drucker', { ...drucker, name: 'Umbenannt', zugangscode: 'zu kurz' });
      assert.strictEqual(r.f, 'Zugangscode: 4 bis 32 Buchstaben oder Ziffern (LAN-Code vom Drucker-Display).');
      assert.notStrictEqual(app.ctx.db.prepare("SELECT name FROM drucker WHERE id = 'p2s-1'").get().name, 'Umbenannt');
      assert.ok(!fs.existsSync(datei));
      // gültig: gespeichert (0600), Adapter neu mit Code, Seite zeigt ihn nie
      r = await formular(basis, '/einstellungen/drucker', { ...drucker, zugangscode: 'ab12CD34' });
      assert.strictEqual(r.m, 'P2S-1 gespeichert – Verbindung wird neu aufgebaut. Zugangscode gespeichert.');
      assert.deepStrictEqual(JSON.parse(fs.readFileSync(datei, 'utf8')), { 'p2s-1': 'ab12CD34' });
      assert.strictEqual(rechte(datei), '600');
      assert.strictEqual(app.ctx.config.codeFuer('p2s-1'), 'ab12CD34');
      const html = await (await fetch(`${basis}/einstellungen`)).text();
      assert.ok(!html.includes('ab12CD34') && !html.includes('ausEnv99'));
      assert.ok(html.includes('<span>gespeichert</span>') && html.includes('<span>in der .env</span>'));
      // leer lassen: bleibt
      r = await formular(basis, '/einstellungen/drucker', { ...drucker, zugangscode: '' });
      assert.strictEqual(r.m, 'P2S-1 gespeichert – Verbindung wird neu aufgebaut.');
      assert.strictEqual(app.ctx.config.codeFuer('p2s-1'), 'ab12CD34');
      // entfernen
      r = await formular(basis, '/einstellungen/drucker', { ...drucker, zugangscode_entfernen: '1' });
      assert.strictEqual(r.m, 'P2S-1 gespeichert – Verbindung wird neu aufgebaut. Zugangscode entfernt.');
      assert.strictEqual(app.ctx.config.codeFuer('p2s-1'), '');
      assert.deepStrictEqual(JSON.parse(fs.readFileSync(datei, 'utf8')), {});
      // A1 hat den Code in der .env: eingegebener Code wird nicht gespeichert, .env gilt
      r = await formular(basis, '/einstellungen/drucker', {
        id: 'a1-1', name: 'A1', modell: 'A1', adapter: 'bambu', seriennummer: 'BSP0000002', kamera: 'keine', sortierung: '1', aktiv: 'on', zugangscode: 'anders123',
      });
      assert.match(r.m, /Der Zugangscode aus der \.env hat Vorrang – der eingegebene wurde nicht gespeichert\.$/);
      assert.strictEqual(app.ctx.config.codeFuer('a1-1'), 'ausEnv99');
      assert.deepStrictEqual(JSON.parse(fs.readFileSync(datei, 'utf8')), {});
    });
  } finally {
    if (vorher === undefined) delete process.env[ENV]; else process.env[ENV] = vorher;
  }
});

test('Drucker-Formular: Zugangscode nur mit frischer Bestätigung (Step-up) – ohne bleibt alles, wie es ist', async () => {
  const auth = require('../src/web/auth');
  const { cookieWert } = auth;
  const passkey = require('../src/web/passkey');
  await mitServer(async ({ app, ordner, basis }) => {
    const id = passkey.speichern(app.ctx.db, { credentialId: 'c1', jwk: { kty: 'EC' }, name: 'Mac' });
    const s = app.ctx.config.SESSION_SECRET;
    const cookie = `hexfarm=${cookieWert(s, 1, Date.now(), { passkey: id, nonce: passkey.sitzungNonce(app.ctx.db, id) })}`;
    const r = await fetch(`${basis}/einstellungen/drucker`, {
      method: 'POST', redirect: 'manual', headers: { 'sec-fetch-site': 'same-origin', cookie },
      body: new URLSearchParams({ id: 'p2s-1', name: 'P2S-1', modell: 'P2S', adapter: 'bambu', kamera: 'keine', sortierung: '0', aktiv: 'on', zugangscode: 'ab12CD34' }),
    });
    assert.strictEqual(r.status, 302);
    assert.match(decodeURIComponent(r.headers.get('location')), /frische Bestätigung mit Touch ID/);
    assert.ok(!fs.existsSync(path.join(ordner, 'geheim', 'drucker-codes.json')));
  }, { LOGIN_AUS: false });
});

test('/gesundheit: vom Rechner selbst mit Version und Zahlen, über den Proxy (tailscale serve) und von außen nur { ok: true }', async () => {
  await mitServer(async ({ basis }) => {
    const lokal = await (await fetch(`${basis}/gesundheit`)).json();
    assert.deepStrictEqual(Object.keys(lokal).sort(), ['drucker', 'ok', 'online', 'sim', 'version', 'zeit']);
    assert.strictEqual(lokal.version, require('../package.json').version);
    // über tailscale serve: Anfrage kommt von 127.0.0.1 mit X-Forwarded-For des Geräts
    const aussen = await (await fetch(`${basis}/gesundheit`, { headers: { 'x-forwarded-for': '100.64.0.7' } })).json();
    assert.deepStrictEqual(aussen, { ok: true });
  });
  const { vomRechnerSelbst } = require('../src/web/routen');
  for (const ip of ['127.0.0.1', '127.8.9.10', '::1', '::ffff:127.0.0.1']) assert.ok(vomRechnerSelbst(ip), ip);
  for (const ip of ['100.64.0.7', '192.0.2.1', '::ffff:192.0.2.1', 'fd7a::1', '', undefined, '127.0.0.1.example']) assert.ok(!vomRechnerSelbst(ip), String(ip));
});

test('Lauschadresse: Vorgabe 127.0.0.1 (ohne HOST in der Umgebung), HOST=0.0.0.0 für alle; der Start meldet sie', async () => {
  const lesen = (env) => spawnSync(process.execPath, ['-e', "process.stdout.write(require('./src/config').HOST)"], {
    cwd: path.join(__dirname, '..'), encoding: 'utf8', env: { PATH: process.env.PATH, ...env },
  }).stdout;
  assert.strictEqual(lesen({}), '127.0.0.1');
  assert.strictEqual(lesen({ HOST: '' }), '127.0.0.1');
  assert.strictEqual(lesen({ HOST: ' 0.0.0.0 ' }), '0.0.0.0');
  // echter Start mit der Vorgabe: lauscht nur auf 127.0.0.1
  const zeilen = [];
  const app = server.starten({
    PORT: 0, DB_DATEI: ':memory:', SIM_ALLE: true, LOGIN_AUS: true, DRUCKER_DATEI, HOST: '127.0.0.1',
    log: { log: (t) => zeilen.push(t), warn() {}, error() {} },
  });
  try {
    await new Promise((ok) => (app.server.listening ? ok() : app.server.once('listening', ok)));
    await new Promise((ok) => setImmediate(ok));
    assert.strictEqual(app.server.address().address, '127.0.0.1');
    assert.ok(zeilen.some((z) => /HEX-FARM is running on port \d+ \(only 127\.0\.0\.1\)/.test(z)), zeilen.join(' | '));
  } finally {
    await app.stoppen();
  }
});

test('Start mit Passkey-Login und Schlüsseln in der .env (wie die bestehende Farm): nichts erzeugt, kein Einrichtungscode, kein Ordner geheim', async () => {
  const zeilen = [];
  const log = { log: (t) => zeilen.push(t), warn: (t) => zeilen.push(t), error: (t) => zeilen.push(t) };
  const auth = require('../src/web/auth');
  await mitServer(async ({ app, ordner }) => {
    await new Promise((ok) => setImmediate(ok));
    // den Ordner gibt es (Codes aus dem Formular hätten dort Platz), aber ohne Schlüsseldateien
    assert.deepStrictEqual(fs.readdirSync(path.join(ordner, 'geheim')), []);
    assert.deepStrictEqual(app.ctx.config.geheimQuellen, { sitzung: 'env', vapid: 'env' });
    assert.ok(!zeilen.some((z) => /Einrichtungscode|Neu erzeugt|Geheimnisse:/.test(z)), zeilen.join(' | '));
  }, {
    LOGIN_AUS: false, LOGIN_HASH: auth.hashErzeugen('ein-langes-passwort', 1024), SESSION_SECRET: 'env-geheimnis-1234567890',
    VAPID_PRIVAT: require('../src/push/webpush').vapidErzeugen().privat, PUSH_KONTAKT: 'mailto:farm@example.org', log,
  });
});
