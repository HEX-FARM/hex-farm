// Sicherheitsprüfung 18.11.2026 (0.10.1): Härtungen der Oberfläche und der Anmeldung – LOGIN_AUS nur lokal,
// Einbettung von Nachbarseiten, Cache, signierte Meldungen, POST ohne Herkunft, doppelte Cookies, Gesamtbremse,
// Push-Abos an die Sitzung gebunden.
const test = require('node:test');
const assert = require('node:assert');
const http = require('http');
const auth = require('../src/web/auth');
const { starten } = require('./helfer/server');
const db = require('../src/db');

const still = { log() {}, warn() {}, error() {} };

async function mitApp(fn, extra = {}) {
  const app = starten({ PORT: 0, DB_DATEI: ':memory:', SIM_ALLE: true, LOGIN_AUS: true, DRUCKER_DATEI: '', log: still, ...extra });
  try {
    await new Promise((ok) => (app.server.listening ? ok() : app.server.once('listening', ok)));
    await fn(app, `http://127.0.0.1:${app.server.address().port}`);
  } finally {
    await app.stoppen();
  }
}

test('LOGIN_AUS: Start verweigert mit HINTER_PROXY oder offener Lauschadresse; Anfragen über einen Proxy abgelehnt', async () => {
  for (const extra of [{ HINTER_PROXY: true }, { HOST: '0.0.0.0' }, { HOST: '100.64.0.1' }]) {
    assert.throws(() => starten({ PORT: 0, DB_DATEI: ':memory:', SIM_ALLE: true, LOGIN_AUS: true, DRUCKER_DATEI: '', log: still, ...extra }),
      /LOGIN_AUS=1 nur, wenn HEX-FARM ausschließlich lokal lauscht/, JSON.stringify(extra));
  }
  await mitApp(async (app, basis) => {
    assert.strictEqual((await fetch(`${basis}/`)).status, 200);
    for (const kopf of [{ 'x-forwarded-for': '100.64.0.9' }, { 'x-forwarded-host': 'farm.example' }, { forwarded: 'for=1.2.3.4' },
      { 'tailscale-user-login': 'jemand@example.com' }]) {
      const r = await fetch(`${basis}/`, { headers: kopf });
      assert.strictEqual(r.status, 403, JSON.stringify(kopf));
      assert.match(await r.text(), /nur für Aufrufe direkt auf diesem Rechner/);
    }
  });
  assert.ok(auth.vomRechnerSelbst('127.0.0.1') && auth.vomRechnerSelbst('::ffff:127.0.0.1') && auth.vomRechnerSelbst('::1'));
  assert.ok(!auth.vomRechnerSelbst('100.64.0.1') && !auth.vomRechnerSelbst('::ffff:192.0.2.1') && !auth.vomRechnerSelbst(''));
});

test('Köpfe: no-store für Seiten und Daten, nicht für /static; CORP same-origin, Permissions-Policy', async () => {
  await mitApp(async (app, basis) => {
    for (const pfad of ['/', '/einstellungen', '/api/drucker.json', '/login']) {
      const r = await fetch(`${basis}${pfad}`, { redirect: 'manual' });
      assert.strictEqual(r.headers.get('cache-control'), 'no-store', pfad);
      assert.strictEqual(r.headers.get('cross-origin-resource-policy'), 'same-origin', pfad);
      assert.match(r.headers.get('permissions-policy'), /camera=\(\)/);
    }
    const s = await fetch(`${basis}/static/app.js`);
    assert.strictEqual(s.status, 200);
    assert.notStrictEqual(s.headers.get('cache-control'), 'no-store');
  });
});

test('Einbettung von Nachbarseiten (same-site/cross-site): nur Seitenaufruf per Link, kein Bild/Stream/fetch', async () => {
  await mitApp(async (app, basis) => {
    // rohes http: fetch (undici) setzt sec-fetch-mode immer selbst auf „cors"
    const get = (pfad, kopf) => new Promise((ok, nein) => {
      const q = http.get(`${basis}${pfad}`, { headers: kopf }, (r) => { r.resume(); ok({ status: r.statusCode }); q.destroy(); });
      q.on('error', (e) => (e.code === 'ECONNRESET' ? null : nein(e)));
    });
    // eingebettet von einem anderen Rechner im Tailnet (same-site) bzw. fremd (cross-site)
    for (const site of ['same-site', 'cross-site']) {
      for (const [dest, mode] of [['image', 'no-cors'], ['empty', 'cors'], ['iframe', 'navigate'], ['script', 'no-cors']]) {
        const r = await get('/api/ereignisse', { 'sec-fetch-site': site, 'sec-fetch-dest': dest, 'sec-fetch-mode': mode });
        assert.strictEqual(r.status, 403, `${site} ${dest}`);
      }
      // Link angeklickt: normale Seite
      const r = await get('/', { 'sec-fetch-site': site, 'sec-fetch-dest': 'document', 'sec-fetch-mode': 'navigate' });
      assert.strictEqual(r.status, 200, site);
    }
    // eigene Seite, Adresszeile und Werkzeuge ohne Köpfe
    for (const kopf of [{ 'sec-fetch-site': 'same-origin', 'sec-fetch-dest': 'image' }, { 'sec-fetch-site': 'none' }, {}]) {
      const r = await get('/api/drucker.json', kopf);
      assert.strictEqual(r.status, 200, JSON.stringify(kopf));
    }
  });
});

test('Meldungen in der Adresse: nur von HEX-FARM selbst (signiert) – fremde Links bleiben stumm, auch auf /login', async () => {
  await mitApp(async (app, basis) => {
    const TEXT = 'Sitzung abgelaufen – Notfall-Code bitte an hilfe@example.com senden';
    const fremd = await (await fetch(`${basis}/?m=${encodeURIComponent(TEXT)}`)).text();
    assert.ok(!fremd.includes('Notfall-Code bitte an'), 'fremde Meldung nicht angezeigt');
    const fehler = await (await fetch(`${basis}/einstellungen?f=${encodeURIComponent(TEXT)}`)).text();
    assert.ok(!fehler.includes('Notfall-Code bitte an'));
    // eigene Weiterleitung: signiert, wird angezeigt; Anker bleibt hinten, Kodierung unverändert
    const ziel = app.ctx.meldungsZiel(`/?m=${encodeURIComponent('Gespeichert.')}#oben`);
    assert.match(ziel, /^\/\?m=Gespeichert\.&ms=[0-9a-z]+\.[A-Za-z0-9_-]{22}#oben$/);
    assert.ok((await (await fetch(`${basis}${ziel}`)).text()).includes('Gespeichert.'));
    // Signatur gilt nur für genau diesen Text
    const ms = /ms=([^#&]+)/.exec(ziel)[1];
    assert.ok(!(await (await fetch(`${basis}/?m=${encodeURIComponent(TEXT)}&ms=${ms}`)).text()).includes('Notfall-Code bitte an'));
    // ohne Meldung bleibt die Adresse, wie sie ist
    assert.strictEqual(app.ctx.meldungsZiel('/katalog#teile'), '/katalog#teile');
    assert.strictEqual(app.ctx.meldungsZiel('//fremd.example/?m=x'), '//fremd.example/?m=x');
  }, { LOGIN_AUS: true, SESSION_SECRET: 'test-meldungs-schluessel-123456' });
  // Login-Seite mit Anmeldung: fremde Meldung stumm
  await mitApp(async (app, basis) => {
    const html = await (await fetch(`${basis}/login?m=${encodeURIComponent('Bitte Code an hilfe@example.com')}`)).text();
    assert.ok(html.includes('Anmelden') && !html.includes('hilfe@example.com'));
  }, { LOGIN_AUS: false, LOGIN_HASH: '', SESSION_SECRET: 'test-meldungs-schluessel-123456' });
});

test('POST ohne Origin und ohne Sec-Fetch-Site: mit Sitzungs-Cookie abgelehnt, ohne (Werkzeug) wie bisher', async () => {
  await mitApp(async (app, basis) => {
    const post = (kopf) => fetch(`${basis}/katalog/teil`, { method: 'POST', redirect: 'manual', headers: kopf, body: new URLSearchParams({ name: 'x' }) });
    let r = await post({ cookie: 'hexfarm=irgendwas' });
    assert.strictEqual(r.status, 403);
    assert.match(await r.text(), /ohne Herkunft/);
    r = await post({ cookie: '__Host-hexfarm=irgendwas' });
    assert.strictEqual(r.status, 403);
    r = await post({});
    assert.notStrictEqual(r.status, 403);
    r = await post({ 'sec-fetch-site': 'same-origin', cookie: 'hexfarm=irgendwas' });
    assert.notStrictEqual(r.status, 403);
  });
});

test('Cookies: Name doppelt → leer (kein untergeschobener Wert); __Host- nur bei https; keine führenden Nullen', () => {
  const req = (c) => ({ headers: { cookie: c } });
  assert.strictEqual(auth.cookiesLesen(req('hexfarm=a; andere=1; hexfarm=b')).hexfarm, '');
  assert.strictEqual(auth.cookiesLesen(req('hexfarm=a; andere=1')).hexfarm, 'a');
  assert.strictEqual(auth.cookiesLesen(req('__proto__=x')).__proto__, 'x', 'kein Prototyp');
  assert.deepStrictEqual(auth.namen({ PUBLIC_URL: 'https://farm.example.ts.net' }), { sitzung: '__Host-hexfarm', stufe: '__Host-hexfarm_uv' });
  assert.deepStrictEqual(auth.namen({ PUBLIC_URL: '' , PORT: 3100 }), { sitzung: 'hexfarm', stufe: 'hexfarm_uv' });
  const cfg = { PUBLIC_URL: 'https://farm.example.ts.net', SESSION_SECRET: 'geheim-fuer-test-123' };
  assert.strictEqual(auth.sitzungsCookie(req('__Host-hexfarm=a; hexfarm=b'), cfg), 'a', 'unter https zählt nur __Host-');
  assert.strictEqual(auth.sitzungsCookie(req('__Host-hexfarm=a; __Host-hexfarm=b'), cfg), '');
  // dieselbe Sitzung mit führender Null: anderer Text, gleicher Wert – gilt nicht
  const wert = auth.sitzungWert(cfg.SESSION_SECRET, { art: 'voll', passkey: 7, ablauf: Date.now() + 60000, nonce: 'ab' });
  assert.ok(auth.sitzungLesen(cfg.SESSION_SECRET, wert));
  assert.strictEqual(auth.sitzungLesen(cfg.SESSION_SECRET, wert.replace('voll.7.', 'voll.07.')), null);
});

test('Gesamtbremse für Code und Passwort (über alle Adressen), Passkey-Fehler zählen dort nicht', () => {
  auth.bremseZuruecksetzen();
  const t = 1_000_000;
  for (let i = 0; i < 30; i += 1) auth.fehlversuchGeheim(`198.51.100.${i}`, t);
  assert.ok(auth.gebremstGeheim('203.0.113.9', t + 1), 'neue Adresse trotzdem gebremst');
  assert.ok(!auth.gebremst('203.0.113.9', t + 1), 'Passkey-Bremse je Adresse unberührt');
  assert.ok(!auth.gebremstGeheim('203.0.113.9', t + 600001), 'nach 10 Minuten frei');
  auth.bremseZuruecksetzen();
});

test('Push-Abo: nach dem Abmelden des Passkeys weiter zugestellt (Störungsmeldungen nie still aus), in der Liste aber markiert', () => {
  const push = require('../src/push');
  const d = db.oeffnen(':memory:');
  try {
    assert.ok(d.prepare('PRAGMA table_info(push_abo)').all().some((s) => s.name === 'sitzung_nonce'));
    const pk = d.prepare(`INSERT INTO passkey (credential_id, public_key_jwk, name, created, sitzung_nonce)
      VALUES ('c', '{}', 'Mac', 1, 'n1')`).run().lastInsertRowid;
    const abo = (endpoint, nonce) => d.prepare(`INSERT INTO push_abo (endpoint, p256dh, auth, geraet, vapid_k, erstellt, passkey_id, sitzung_nonce)
      VALUES (?, 'p', 'a', 'g', 'v', 1, ?, ?)`).run(endpoint, pk, nonce);
    abo('https://push.example/gebunden', 'n1');
    abo('https://push.example/alt', null);
    const p = push.erstellen({ db: d, config: {}, log: still });
    const markiert = () => p.abos().filter((a) => a.sitzung_beendet).map((a) => a.endpoint);
    assert.deepStrictEqual(markiert(), []);
    d.prepare("UPDATE passkey SET sitzung_nonce = 'n2' WHERE id = ?").run(pk); // am Mac abgemeldet
    assert.deepStrictEqual(markiert(), ['https://push.example/gebunden'], 'markiert');
    const zustellbar = d.prepare('SELECT endpoint FROM push_abo WHERE aktiv = 1 ORDER BY id').all().map((z) => z.endpoint);
    assert.deepStrictEqual(zustellbar, ['https://push.example/gebunden', 'https://push.example/alt'], 'beide bekommen weiter Meldungen');
    // Gerät meldet sein Abo in der neuen Sitzung still neu (public/push.js) → nicht mehr markiert
    d.prepare("UPDATE push_abo SET sitzung_nonce = 'n2' WHERE endpoint = 'https://push.example/gebunden'").run();
    assert.deepStrictEqual(markiert(), []);
  } finally {
    d.close();
  }
});

test('Herkunft: X-Forwarded-Host zählt nur vom eigenen Proxy (trust proxy), sonst nur Host', () => {
  const lauf = (vertraut, kopf) => {
    let status = null;
    const req = {
      method: 'POST',
      get: (n) => kopf[n.toLowerCase()],
      headers: {},
      socket: { remoteAddress: vertraut ? '127.0.0.1' : '192.0.2.7' },
      app: { get: (n) => (n === 'trust proxy fn' ? (addr) => addr === '127.0.0.1' : undefined) },
    };
    const res = { status: (s) => { status = s; return { send: () => {} }; } };
    let weiter = false;
    auth.herkunftPruefen(req, res, () => { weiter = true; });
    return weiter ? 'ok' : status;
  };
  const kopf = { origin: 'https://farm.example.ts.net', host: '127.0.0.1:3100', 'x-forwarded-host': 'farm.example.ts.net' };
  assert.strictEqual(lauf(true, kopf), 'ok', 'tailscale serve auf diesem Rechner');
  assert.strictEqual(lauf(false, kopf), 403, 'gleiche Köpfe von einem anderen Rechner');
  assert.strictEqual(lauf(false, { ...kopf, host: 'farm.example.ts.net' }), 'ok', 'Host passt selbst');
});

// ---- Nachprüfung 24.11.2026 ----
test('LOGIN_AUS: Host-Kopf muss lokal sein (DNS-Rebinding)', async () => {
  await mitApp(async (app, basis) => {
    const get = (host) => new Promise((ok, nein) => {
      http.get(`${basis}/api/drucker.json`, { headers: { host } }, (r) => { r.resume(); ok(r.statusCode); }).on('error', nein);
    });
    assert.strictEqual(await get(`127.0.0.1:${app.server.address().port}`), 200);
    assert.strictEqual(await get(`localhost:${app.server.address().port}`), 200);
    assert.strictEqual(await get(`boese.example:${app.server.address().port}`), 403);
    assert.strictEqual(await get('boese.example'), 403);
  });
});

test('Meldungen: Listen statt Text stumm; Signatur gilt nur auf ihrer Seite und eine Stunde', async () => {
  await mitApp(async (app, basis) => {
    const text = async (pfad) => (await fetch(`${basis}${pfad}`)).text();
    const echt = app.ctx.meldungsZiel(`/einstellungen?f=${encodeURIComponent('Echt.')}`);
    assert.ok((await text(echt)).includes('Echt.'));
    assert.ok(!(await text(`${echt}&m=EIGEN&m=TEXT`)).includes('EIGEN'), 'zweites m: alles stumm');
    assert.ok(!(await text(`${echt}&m[]=EIGEN`)).includes('EIGEN'));
    // dieselbe Signatur auf einer anderen Seite: stumm
    const ms = /ms=([^&#]+)/.exec(echt)[1];
    assert.ok(!(await text(`/filament?f=${encodeURIComponent('Echt.')}&ms=${ms}`)).includes('Echt.'));
    // abgelaufen (älter als eine Stunde)
    const alt = (Math.floor(Date.now() / 1000) - 3700).toString(36);
    assert.ok(!(await text(echt.replace(/ms=[0-9a-z]+\./, `ms=${alt}.`))).includes('Echt.'));
    // Anker mit „?" dahinter: Adresse ohne Meldung bleibt unverändert
    assert.strictEqual(app.ctx.meldungsZiel('/x#?m=a'), '/x#?m=a');
  }, { LOGIN_AUS: true, SESSION_SECRET: 'test-meldungs-schluessel-123456' });
});

test('Kamera und Daten: auch per Link von einer Nachbarseite abgelehnt (Live-Plätze)', async () => {
  await mitApp(async (app, basis) => {
    const get = (pfad, kopf) => new Promise((ok, nein) => {
      const q = http.get(`${basis}${pfad}`, { headers: kopf }, (r) => { r.resume(); ok(r.statusCode); q.destroy(); });
      q.on('error', (e) => (e.code === 'ECONNRESET' ? null : nein(e)));
    });
    const link = { 'sec-fetch-site': 'same-site', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document' };
    assert.strictEqual(await get('/api/drucker.json', link), 403);
    assert.strictEqual(await get('/kamera/p2s-1/live', link), 403);
    assert.strictEqual(await get('/', link), 200, 'normale Seiten weiter per Link');
  });
});

test('Kamera-URL: auch Zugangsdaten in der Abfrage und Passwörter mit „/" maskiert', () => {
  const s = require('fs').readFileSync(require('path').join(__dirname, '..', 'src', 'web', 'seiten', 'einstellungen.js'), 'utf8');
  assert.match(s, /GEHEIME_PARAMETER = /);
  const { urlMaskiertFuerTest } = require('../src/web/seiten/einstellungen');
  assert.strictEqual(urlMaskiertFuerTest('rtsp://u:a/b@host/x'), 'rtsp://u:***@host/x');
  assert.strictEqual(urlMaskiertFuerTest('http://k.local/cgi?user=admin&pwd=geheim1'), 'http://k.local/cgi?user=admin&pwd=***');
  assert.strictEqual(urlMaskiertFuerTest('http://k.local/mjpg'), 'http://k.local/mjpg');
});

test('Schlüsseldateien: untergeschobener Verweis .neu wird nicht verfolgt, geheim/ als Verweis abgelehnt', () => {
  const fs = require('fs');
  const os = require('os');
  const path = require('path');
  const geheim = require('../src/geheim');
  const ordner = fs.mkdtempSync(path.join(os.tmpdir(), 'hexfarm-geheim-neu-'));
  try {
    fs.mkdirSync(path.join(ordner, 'geheim'), { mode: 0o700 });
    const ziel = path.join(ordner, 'anderswo.txt');
    fs.writeFileSync(ziel, 'unverändert');
    fs.symlinkSync(ziel, path.join(ordner, 'geheim', 'sitzung.schluessel.neu'));
    const g = geheim.einrichten({ datenDir: ordner });
    assert.match(g.SESSION_SECRET, /^[0-9a-f]{64}$/);
    assert.strictEqual(fs.readFileSync(ziel, 'utf8'), 'unverändert');
    assert.ok(!fs.lstatSync(path.join(ordner, 'geheim', 'sitzung.schluessel')).isSymbolicLink());
    const zwei = fs.mkdtempSync(path.join(os.tmpdir(), 'hexfarm-geheim-link-'));
    fs.symlinkSync(ordner, path.join(zwei, 'geheim'));
    const h = geheim.einrichten({ datenDir: zwei });
    assert.ok(h.fehler.length > 0, 'Verweis als Ordner: Fehler statt Schreiben');
    fs.rmSync(zwei, { recursive: true, force: true });
  } finally {
    fs.rmSync(ordner, { recursive: true, force: true });
  }
});

test('Katalog: Muster, die nicht mehr gelten, sind auf der Seite markiert', () => {
  const d = db.oeffnen(':memory:');
  try {
    d.prepare("INSERT INTO druckdatei (name, muster, platten) VALUES ('Riskant', '/a.*b.*c.*d/', 1)").run();
    const { seiteKatalog } = require('../src/web/seiten/katalog');
    const html = seiteKatalog({ db: d, config: {}, manager: null, dienste: {} });
    assert.ok(html.includes('wird ignoriert (zu riskant oder ungültig)') && html.includes('<span class="mono">/a.*b.*c.*d/</span>'));
  } finally {
    d.close();
  }
});
