// Grundlagen für alle Seiten: Sicherheitsköpfe, HSTS nur über https, 404, Fehler des Absenders (400/413)
// ohne Log, echte Fehler als 500 mit Log, Gesundheit, Drucker-API ohne Zugangsdaten, Startwarnung,
// sauberes Beenden mit SIGTERM (so stoppt Docker den Container)
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { starten } = require('./helfer/server');

// Weiterleitung ohne die Signatur der Meldung (&ms=…, routen.js)
const ohneMs = (l) => String(l).replace(/&ms=[^&#]*/, '');

const DRUCKER_DATEI = path.join(__dirname, '..', 'seed', 'demo-drucker.json');

async function mitApp(fn, extra = {}) {
  const fehler = [];
  const warnungen = [];
  const log = { log() {}, warn: (...a) => warnungen.push(a.join(' ')), error: (...a) => fehler.push(a.map(String).join(' ')) };
  const app = starten({ PORT: 0, DB_DATEI: ':memory:', SIM_ALLE: true, LOGIN_AUS: true, DRUCKER_DATEI, log, ...extra });
  try {
    await new Promise((ok) => (app.server.listening ? ok() : app.server.once('listening', ok)));
    await new Promise((ok) => setImmediate(ok)); // der Start-Callback (Warnungen) läuft erst danach
    await fn({ app, basis: `http://127.0.0.1:${app.server.address().port}`, fehler, warnungen });
  } finally {
    await app.stoppen();
  }
}

test('Sicherheitsköpfe auf jeder Seite; HSTS nur, wenn die Anfrage über https kam', async () => {
  await mitApp(async ({ basis }) => {
    let r = await fetch(`${basis}/statistik`);
    assert.strictEqual(r.status, 200);
    assert.match(r.headers.get('content-security-policy'), /default-src 'self';.*script-src 'self';.*frame-ancestors 'self'; form-action 'self'; base-uri 'none'/);
    assert.deepStrictEqual(['x-content-type-options', 'x-frame-options', 'referrer-policy'].map((k) => r.headers.get(k)), ['nosniff', 'SAMEORIGIN', 'same-origin']);
    assert.strictEqual(r.headers.get('x-powered-by'), null);
    assert.strictEqual(r.headers.get('strict-transport-security'), null, 'über http kein HSTS');
    r = await fetch(`${basis}/statistik`, { headers: { 'x-forwarded-proto': 'https' } });
    assert.strictEqual(r.headers.get('strict-transport-security'), 'max-age=15552000', 'über https (vertrauter Proxy auf Loopback)');
  });
});

test('Unbekannte Adresse 404; kaputtes JSON 400 und zu große Anfrage 413 – ohne Fehler im Log', async () => {
  await mitApp(async ({ basis, fehler }) => {
    let r = await fetch(`${basis}/gibts-nicht`);
    assert.deepStrictEqual([r.status, await r.text()], [404, 'Nicht gefunden']);
    r = await fetch(`${basis}/api/push/abo`, { method: 'POST', headers: { 'content-type': 'application/json', 'sec-fetch-site': 'same-origin' }, body: '{kaputt' });
    assert.deepStrictEqual([r.status, await r.text()], [400, 'Ungültige Anfrage']);
    r = await fetch(`${basis}/druckplan/bedarf`, {
      method: 'POST', headers: { 'sec-fetch-site': 'same-origin' }, body: new URLSearchParams({ sku: 'X', menge: '1', csv: 'x'.repeat(300 * 1024) }),
    });
    assert.deepStrictEqual([r.status, await r.text()], [413, 'Anfrage zu groß']);
    assert.deepStrictEqual(fehler, [], 'Fehler des Absenders füllen das Log nicht');
  });
});

test('Echter Serverfehler: 500 ohne Details nach außen, Ursache im Log', async () => {
  await mitApp(async ({ app, basis, fehler }) => {
    app.ctx.db.exec('DROP TABLE spulenbuchung'); // z. B. beschädigte Datenbank
    const r = await fetch(`${basis}/filament`);
    assert.deepStrictEqual([r.status, await r.text()], [500, 'Interner Fehler – siehe Log.']);
    assert.strictEqual(fehler.length, 1);
    assert.match(fehler[0], /no such table: spulenbuchung/);
  });
});

test('Gesundheit und Drucker-API: nur ausgewählte Felder, unbekannter Drucker 404', async () => {
  await mitApp(async ({ basis }) => {
    const g = await (await fetch(`${basis}/gesundheit`)).json();
    assert.deepStrictEqual([g.ok, g.version, g.drucker, g.sim], [true, require('../package.json').version, 5, true]);
    assert.ok(Number.isFinite(Date.parse(g.zeit)));
    let r = await fetch(`${basis}/api/drucker/gibts-nicht.json`);
    assert.deepStrictEqual([r.status, await r.json()], [404, { ok: false }]);
    r = await fetch(`${basis}/api/drucker/p2s-1.json`);
    assert.deepStrictEqual(Object.keys(await r.json()).sort(), ['ampel', 'bekannt_hinweis', 'id', 'modell', 'name', 'printflow', 'zustand']);
    const liste = await (await fetch(`${basis}/api/drucker.json`)).json();
    assert.strictEqual(liste.length, 5);
    assert.ok(liste.every((d) => !('kamera_url' in d) && !('zugangscode' in d)));
  });
});

test('Start mit Login, aber ohne LOGIN_HASH/SESSION_SECRET (0.10): Hinweis auf hex-farm zugang im Log (nie der Code selbst), Oberfläche gesperrt', async () => {
  await mitApp(async ({ basis, warnungen }) => {
    assert.ok(warnungen.some((w) => /Noch kein Passkey\. Einrichtungscode auf diesem Rechner erzeugen: hex-farm zugang/.test(w)), warnungen.join(' | '));
    assert.ok(!warnungen.some((w) => /[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}/.test(w)), 'kein Code im Log');
    assert.ok(!warnungen.some((w) => w.includes('Kein Sitzungsschlüssel')));
    const r = await fetch(`${basis}/statistik`, { redirect: 'manual' });
    assert.strictEqual(r.status, 302);
    assert.match(ohneMs(r.headers.get('location')), /^\/login/);
  }, { LOGIN_AUS: false, LOGIN_HASH: '', SESSION_SECRET: '' });
});

test('SIGTERM: HEX-FARM beendet sich sauber mit Code 0 und schließt die Datenbank', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hexfarm-stop-'));
  const kind = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'server.js')], {
    env: { PATH: process.env.PATH, PORT: '0', DATEN_DIR: dir, SIM_ALLE: '1', LOGIN_AUS: '1' }, stdio: ['ignore', 'pipe', 'pipe'],
  });
  try {
    let ausgabe = '';
    await new Promise((ok, fehler) => {
      const zeit = setTimeout(() => fehler(new Error(`kein Start: ${ausgabe}`)), 15000);
      kind.stdout.on('data', (t) => { ausgabe += t; if (/HEX-FARM läuft auf Port \d+/.test(ausgabe)) { clearTimeout(zeit); ok(); } });
      kind.stderr.on('data', (t) => { ausgabe += t; });
    });
    const ende = new Promise((ok) => kind.on('exit', (code, signal) => ok({ code, signal })));
    kind.kill('SIGTERM');
    const erg = await Promise.race([ende, new Promise((ok) => setTimeout(() => ok('hängt'), 10000))]);
    assert.deepStrictEqual(erg, { code: 0, signal: null });
    const db = path.join(dir, 'hexfarm.db');
    assert.ok(fs.existsSync(db));
    assert.ok(!fs.existsSync(`${db}-wal`) || fs.statSync(`${db}-wal`).size === 0, 'WAL beim Schließen zurückgeschrieben');
  } finally {
    if (kind.exitCode === null) kind.kill('SIGKILL');
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Drucker-Detailseite und Protokoll-Korrektur über die Formulare; Rücksprung nur ins Protokoll', async () => {
  await mitApp(async ({ app, basis }) => {
    assert.strictEqual((await fetch(`${basis}/drucker/p2s-1`)).status, 200);
    const r404 = await fetch(`${basis}/drucker/gibts-nicht`);
    assert.deepStrictEqual([r404.status, await r404.text()], [404, 'Drucker nicht gefunden']);

    const { db } = app.ctx;
    const id = Number(db.prepare(`INSERT INTO job (drucker_id, fingerabdruck, datei, start, ende, ergebnis, geprueft)
      VALUES ('e5m-1', 'test-korrektur', 'Teil.gcode', ?, ?, 'fertig', 0)`).run(Date.now() - 7200000, Date.now() - 3600000).lastInsertRowid);
    const senden = (pfad, felder) => fetch(`${basis}${pfad}`, {
      method: 'POST', redirect: 'manual', headers: { 'sec-fetch-site': 'same-origin' }, body: new URLSearchParams(felder),
    }).then((r) => decodeURIComponent(ohneMs(r.headers.get('location'))));

    assert.strictEqual(await senden(`/protokoll/${id}/korrigieren`, { ergebnis: 'fehlgeschlagen', platten: '', gramm: '12,5', notiz: 'verzogen', zurueck: '/protokoll?tage=7' }),
      '/protokoll?tage=7&m=Korrektur gespeichert, Lager neu gebucht.');
    assert.deepStrictEqual(db.prepare('SELECT ergebnis, gramm_ist FROM job WHERE id = ?').get(id), { ergebnis: 'fehlgeschlagen', gramm_ist: 12.5 });
    assert.strictEqual(await senden(`/protokoll/${id}/bestaetigen`, { zurueck: 'https://boese.example/x' }), '/protokoll?m=Bestätigt.', 'fremdes Ziel → Protokoll');
    assert.strictEqual(await senden('/protokoll/abc/korrigieren', {}), '/protokoll?f=Ungültige Job-Nummer.');
    assert.strictEqual(await senden('/protokoll/99999/bestaetigen', {}), '/protokoll?f=Job nicht gefunden.');
  });
});

test('HOST: lauscht nur auf der angegebenen Adresse (Pi: 127.0.0.1 hinter tailscale serve), sonst auf allen', async () => {
  await mitApp(async ({ app }) => {
    assert.strictEqual(app.server.address().address, '127.0.0.1');
  }, { HOST: '127.0.0.1' });
  await mitApp(async ({ app }) => {
    assert.ok(['::', '0.0.0.0'].includes(app.server.address().address), app.server.address().address);
  }, { HOST: '' });
});

test('LOGIN_AUS mit https-Adresse: Start verweigert, bevor Datenbank oder Port geöffnet werden', () => {
  const { spawnSync } = require('child_process');
  assert.throws(() => starten({ PORT: 0, DB_DATEI: '/gibts/nicht/hexfarm.db', LOGIN_AUS: true, PUBLIC_URL: 'https://farm.test.ts.net', DRUCKER_DATEI }),
    /^Error: LOGIN_AUS=1 ist mit PUBLIC_URL=https:\/\/farm\.test\.ts\.net nicht erlaubt – LOGIN_AUS aus der \.env nehmen\.$/);
  // so startet systemd den Dienst: klare Meldung, Rückgabe 1 (Neustart-Schleife bleibt sichtbar im Journal)
  const r = spawnSync(process.execPath, [path.join(__dirname, '..', 'src', 'server.js')], {
    env: { PATH: process.env.PATH, PORT: '0', DATEN_DIR: '/gibts/nicht', LOGIN_AUS: '1', PUBLIC_URL: 'https://farm.test.ts.net' },
    encoding: 'utf8', timeout: 15000,
  });
  assert.strictEqual(r.status, 1);
  assert.match(r.stderr, /^HEX-FARM startet nicht: LOGIN_AUS=1 ist mit PUBLIC_URL=https:\/\/farm\.test\.ts\.net nicht erlaubt/);
});
