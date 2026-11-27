// Zugang über HTTP: Passwort nur bis zum ersten Passkey, Einrichtungs-Sitzung,
// Passkey-Anmeldung, Step-up für Drucker/Passkeys, Notfall-Code (auch als
// Werkzeug), Cookies, Proxy-Vertrauen.
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { spawnSync } = require('child_process');
const { starten } = require('./helfer/server');
const auth = require('../src/web/auth');
const passkey = require('../src/web/passkey');
const config = require('../src/config');
const { Authenticator, FLAGS } = require('./helfer/passkeyAuthenticator');

const still = { log() {}, warn() {}, error() {} };
const PASSWORT = 'ein-langes-test-passwort';
const HASH = auth.hashErzeugen(PASSWORT, 1024);
const PUBLIC_URL = 'https://hexfarm.test.ts.net';
const RP_ID = 'hexfarm.test.ts.net';

function appStarten(extra = {}) {
  return starten({
    PORT: 0, DB_DATEI: ':memory:', SIM_ALLE: true, LOGIN_AUS: false, LOGIN_HASH: HASH, SESSION_SECRET: 'test-geheimnis-1234567890',
    PUBLIC_URL, DRUCKER_DATEI: path.join(__dirname, '..', 'seed', 'demo-drucker.json'), log: still, ...extra,
  });
}

// kleiner Browser: Cookie-Glas + Same-Origin-Kopf
function browser(basis) {
  const glas = new Map();
  const merken = (r) => {
    for (const c of r.headers.getSetCookie()) {
      const [paar, ...attr] = c.split(';');
      const i = paar.indexOf('=');
      const name = paar.slice(0, i).trim();
      const wert = paar.slice(i + 1).trim();
      const abgelaufen = attr.some((a) => /expires=Thu, 01 Jan 1970/i.test(a)) || !wert;
      if (abgelaufen) glas.delete(name); else glas.set(name, wert);
    }
  };
  const anfrage = async (pfad, { methode = 'GET', form = null, json = null, kopf = {} } = {}) => {
    const headers = { 'sec-fetch-site': 'same-origin', ...kopf };
    if (glas.size) headers.cookie = [...glas].map(([k, v]) => `${k}=${v}`).join('; ');
    let body;
    if (form) body = new URLSearchParams(form);
    if (json) { body = JSON.stringify(json); headers['content-type'] = 'application/json'; }
    const r = await fetch(`${basis}${pfad}`, { method: methode, body, headers, redirect: 'manual' });
    merken(r);
    return r;
  };
  return {
    glas,
    get: (p, o = {}) => anfrage(p, o),
    post: (p, form, o = {}) => anfrage(p, { methode: 'POST', form, ...o }),
    api: async (p, json = {}) => {
      const r = await anfrage(p, { methode: 'POST', json });
      let j = null;
      try { j = await r.json(); } catch (e) { j = null; }
      return { status: r.status, j, r };
    },
  };
}

async function passkeyAnlegen(b, a, name = 'Mac') {
  const s = await b.api('/api/passkey/registrieren/start');
  assert.strictEqual(s.status, 200, JSON.stringify(s.j));
  const e = await b.api('/api/passkey/registrieren/ende', { ...a.registrieren(s.j.optionen), name });
  assert.strictEqual(e.status, 200, JSON.stringify(e.j));
  return e.j;
}

async function passkeyAnmelden(b, a, opt = {}) {
  const s = await b.api('/api/passkey/anmelden/start');
  assert.strictEqual(s.status, 200, JSON.stringify(s.j));
  return b.api('/api/passkey/anmelden/ende', { ...a.anmelden(s.j.optionen, opt), weiter: '/filament' });
}

async function bestaetigen(b, a) {
  const s = await b.api('/api/passkey/bestaetigen/start');
  assert.strictEqual(s.status, 200, JSON.stringify(s.j));
  if (s.j.frisch) return s;
  assert.ok(s.j.optionen.allowCredentials.length >= 1, 'Step-up nur mit registrierten Passkeys');
  return b.api('/api/passkey/bestaetigen/ende', a.anmelden(s.j.optionen));
}

test('Erster Zugang: Passwort → Einrichtungs-Sitzung (nur Passkey anlegen) → Passkey → volle Sitzung; danach Passwort aus', async () => {
  auth.bremseZuruecksetzen();
  const app = appStarten();
  try {
    const basis = `http://127.0.0.1:${app.server.address().port}`;
    const b = browser(basis);
    const mac = new Authenticator({ rpId: RP_ID, origin: PUBLIC_URL });

    // ohne Login → Login-Seite mit Passwortformular (noch kein Passkey)
    let r = await b.get('/');
    assert.strictEqual(r.status, 302);
    assert.match(r.headers.get('location'), /^\/login/);
    let html = await (await b.get('/login')).text();
    assert.match(html, /name="passwort"/);
    assert.ok(!html.includes('passkey-anmelden'), 'kein Passkey-Knopf ohne Passkey');
    assert.ok(!/<script>/.test(html) && html.includes('/static/passkey.js'), 'kein Inline-JS');
    // Passkey-Anmeldung ohne Passkey → 409
    assert.strictEqual((await b.api('/api/passkey/anmelden/start')).status, 409);

    // falsches Passwort
    r = await b.post('/login', { passwort: 'falsch', weiter: '/' });
    assert.strictEqual(r.status, 401);
    // richtiges Passwort → Einrichtungs-Sitzung
    r = await b.post('/login', { passwort: PASSWORT, weiter: '/' });
    assert.strictEqual(r.status, 302);
    assert.strictEqual(r.headers.get('location'), '/geraete?einrichten=1');
    const sitzung = auth.sitzungLesen('test-geheimnis-1234567890', b.glas.get('__Host-hexfarm'));
    assert.strictEqual(sitzung.art, 'einrichtung');
    assert.ok(sitzung.ablauf - Date.now() <= 15 * 60000 + 1000);

    // Einrichtungs-Sitzung: nur /geraete und Passkey anlegen
    assert.strictEqual((await b.get('/geraete')).status, 200);
    r = await b.get('/');
    assert.strictEqual(r.status, 302);
    assert.strictEqual(r.headers.get('location'), '/geraete');
    assert.strictEqual((await b.get('/api/drucker.json')).status, 403);
    assert.strictEqual((await b.post('/einstellungen/betrieb', { betriebsstunden: '5' })).status, 302);
    assert.strictEqual(app.ctx.db.prepare("SELECT wert FROM einstellung WHERE schluessel = 'betriebsstunden'").get()?.wert ?? '20', '20', 'nichts geändert');
    assert.strictEqual((await b.api('/api/passkey/bestaetigen/start')).status, 403);

    // Passkey anlegen (ohne Step-up, weil noch keiner existiert) → volle Sitzung
    const erg = await passkeyAnlegen(b, mac, 'Mac · Chrome');
    assert.match(erg.weiter, /^\/\?m=/);
    assert.strictEqual(auth.sitzungLesen('test-geheimnis-1234567890', b.glas.get('__Host-hexfarm')).art, 'voll');
    assert.strictEqual((await b.get('/')).status, 200);
    assert.strictEqual((await b.get('/api/drucker.json')).status, 200);
    assert.strictEqual(passkey.anzahl(app.ctx.db), 1);

    // Ab jetzt: Passwort allein reicht nicht
    const fremd = browser(basis);
    html = await (await fremd.get('/login')).text();
    assert.match(html, /passkey-anmelden/);
    assert.match(html, /name="code"/, 'Passwort nur noch im Notfall-Formular');
    r = await fremd.post('/login', { passwort: PASSWORT, weiter: '/' });
    assert.strictEqual(r.status, 403);
    assert.ok(!fremd.glas.has('__Host-hexfarm'), 'kein Cookie');
    r = await fremd.post('/login', { passwort: PASSWORT, code: 'AAAA-BBBB-CCCC', weiter: '/' });
    assert.strictEqual(r.status, 401);

    // Passkey-Anmeldung auf einem zweiten „Browser" desselben Macs
    const z = await passkeyAnmelden(fremd, mac);
    assert.strictEqual(z.status, 200, JSON.stringify(z.j));
    assert.strictEqual(z.j.weiter, '/filament');
    const s2 = auth.sitzungLesen('test-geheimnis-1234567890', fremd.glas.get('__Host-hexfarm'));
    assert.strictEqual(s2.art, 'voll');
    assert.strictEqual(s2.passkey, erg.id);
    assert.strictEqual((await fremd.get('/filament')).status, 200);
  } finally {
    await app.stoppen();
  }
});

test('Einrichtungs-Sitzung (nur Passwort): nur die zuletzt ausgegebene gilt, sie endet mit dem ersten Passkey und beim Abmelden', async () => {
  auth.bremseZuruecksetzen();
  const app = appStarten();
  try {
    const basis = `http://127.0.0.1:${app.server.address().port}`;
    const eindringling = browser(basis);
    const besitzer = browser(basis);
    await eindringling.post('/login', { passwort: PASSWORT });
    assert.strictEqual((await eindringling.get('/geraete')).status, 200);
    // eine neue Einrichtungs-Anmeldung macht die ältere sofort ungültig
    await besitzer.post('/login', { passwort: PASSWORT });
    let r = await eindringling.get('/geraete');
    assert.strictEqual(r.status, 302);
    assert.match(r.headers.get('location'), /^\/login/);
    assert.strictEqual((await eindringling.api('/api/passkey/registrieren/start')).status, 401);
    // Kopie der Einrichtungs-Sitzung des Besitzers gilt nach seinem ersten Passkey nicht mehr
    const kopie = besitzer.glas.get('__Host-hexfarm');
    await passkeyAnlegen(besitzer, new Authenticator({ rpId: RP_ID, origin: PUBLIC_URL }));
    assert.strictEqual(auth.sitzungLesen('test-geheimnis-1234567890', besitzer.glas.get('__Host-hexfarm')).art, 'voll');
    r = await fetch(`${basis}/geraete`, { redirect: 'manual', headers: { cookie: `__Host-hexfarm=${kopie}` } });
    assert.strictEqual(r.status, 302, 'Einrichtungs-Sitzung beendet');
    // Notfall-Sitzung (Notfall-Code + Passwort, wenn schon ein Passkey da ist) endet beim Abmelden – auch eine kopierte
    const notfall = browser(basis);
    await notfall.post('/login', { code: passkey.zugangsCodeErzeugen(app.ctx.db, 'notfall').code, passwort: PASSWORT });
    assert.strictEqual(auth.sitzungLesen('test-geheimnis-1234567890', notfall.glas.get('__Host-hexfarm')).art, 'notfall');
    const nKopie = notfall.glas.get('__Host-hexfarm');
    assert.strictEqual((await notfall.get('/geraete')).status, 200);
    await notfall.post('/logout', {});
    r = await fetch(`${basis}/geraete`, { redirect: 'manual', headers: { cookie: `__Host-hexfarm=${nKopie}` } });
    assert.strictEqual(r.status, 302, 'Notfall-Sitzung nach dem Abmelden ungültig');
  } finally {
    await app.stoppen();
  }
});

test('Passkey-Anmeldung über HTTP abgelehnt: falsche Origin, falscher rpId, ohne UV, Zähler rückwärts, doppelte Challenge; Bremse greift', async () => {
  auth.bremseZuruecksetzen();
  const app = appStarten();
  try {
    const basis = `http://127.0.0.1:${app.server.address().port}`;
    const mac = new Authenticator({ rpId: RP_ID, origin: PUBLIC_URL });
    const b = browser(basis);
    await b.post('/login', { passwort: PASSWORT });
    await passkeyAnlegen(b, mac);

    const c = browser(basis);
    const versuch = async (opt) => {
      const s = await c.api('/api/passkey/anmelden/start');
      return c.api('/api/passkey/anmelden/ende', mac.anmelden(s.j.optionen, opt));
    };
    assert.strictEqual((await versuch({ origin: 'https://hexfarm.andere.ts.net' })).status, 401);
    assert.strictEqual((await versuch({ rpId: 'andere.ts.net' })).status, 401);
    assert.strictEqual((await versuch({ flags: FLAGS.UP })).status, 401);
    assert.ok(!c.glas.has('__Host-hexfarm'));
    auth.bremseZuruecksetzen();
    assert.strictEqual((await versuch({ zaehler: 5 })).status, 200);
    const rueck = await versuch({ zaehler: 4 });
    assert.strictEqual(rueck.status, 401);
    assert.match(rueck.j.meldung, /Zähler/);
    // gleiche Challenge zweimal
    const s = await c.api('/api/passkey/anmelden/start');
    assert.strictEqual((await c.api('/api/passkey/anmelden/ende', mac.anmelden(s.j.optionen, { zaehler: 6 }))).status, 200);
    assert.strictEqual((await c.api('/api/passkey/anmelden/ende', mac.anmelden(s.j.optionen, { zaehler: 7 }))).status, 401);
    // Bremse: nach 5 Fehlversuchen 429
    auth.bremseZuruecksetzen();
    for (let i = 0; i < 5; i += 1) await versuch({ flags: FLAGS.UP });
    assert.strictEqual((await c.api('/api/passkey/anmelden/start')).status, 429);
    assert.strictEqual((await c.post('/login', { passwort: PASSWORT, code: 'x' })).status, 429);
  } finally {
    auth.bremseZuruecksetzen();
    await app.stoppen();
  }
});

test('Step-up: Drucker ändern und Passkeys verwalten nur mit frischer Bestätigung', async () => {
  auth.bremseZuruecksetzen();
  const app = appStarten();
  try {
    const basis = `http://127.0.0.1:${app.server.address().port}`;
    const mac = new Authenticator({ rpId: RP_ID, origin: PUBLIC_URL });
    const b = browser(basis);
    await b.post('/login', { passwort: PASSWORT });
    const { id: macId } = await passkeyAnlegen(b, mac, 'Mac');

    // Einstellungen: Druckerformulare verlangen Bestätigung, Skripte eingebunden
    const html = await (await b.get('/einstellungen')).text();
    assert.match(html, /action="\/einstellungen\/drucker" class="formular" data-stufe="1"/);
    assert.match(html, /\/static\/passkey\.js/);
    assert.match(html, /href="\/geraete"/);

    const form = { id: 'e5m-1', name: 'Ender geändert', modell: 'ENDER5MAX', adapter: 'manuell', kamera: 'keine', aktiv: 'on' };
    let r = await b.post('/einstellungen/drucker', form);
    assert.strictEqual(r.status, 302);
    assert.match(decodeURIComponent(r.headers.get('location')), /f=Drucker ändern braucht/);
    assert.notStrictEqual(app.ctx.db.prepare("SELECT name FROM drucker WHERE id = 'e5m-1'").get().name, 'Ender geändert');

    // zweiten Passkey anlegen: erst Step-up nötig
    const iphone = new Authenticator({ rpId: RP_ID, origin: PUBLIC_URL });
    const ohne = await b.api('/api/passkey/registrieren/start');
    assert.strictEqual(ohne.status, 403);
    assert.strictEqual(ohne.j.stufe, true);

    const bst = await bestaetigen(b, mac);
    assert.strictEqual(bst.status, 200, JSON.stringify(bst.j));
    assert.ok(b.glas.has('__Host-hexfarm_uv'));
    assert.strictEqual((await b.api('/api/passkey/bestaetigen/start')).j.frisch, true, 'noch frisch');

    r = await b.post('/einstellungen/drucker', form);
    assert.match(decodeURIComponent(r.headers.get('location')), /m=Ender geändert gespeichert/);
    assert.strictEqual(app.ctx.db.prepare("SELECT name FROM drucker WHERE id = 'e5m-1'").get().name, 'Ender geändert');

    const { id: iphoneId } = await passkeyAnlegen(b, iphone, 'iPhone');
    assert.strictEqual(passkey.anzahl(app.ctx.db), 2);

    // Step-up-Cookie gehört zur Sitzung: in einer anderen Sitzung wertlos
    const c = browser(basis);
    await passkeyAnmelden(c, iphone);
    c.glas.set('__Host-hexfarm_uv', b.glas.get('__Host-hexfarm_uv'));
    r = await c.post('/einstellungen/drucker', form);
    assert.match(decodeURIComponent(r.headers.get('location')), /f=Drucker ändern braucht/);

    // Entfernen ohne Bestätigung → abgelehnt
    r = await c.post(`/geraete/${macId}/entfernen`, {});
    assert.match(decodeURIComponent(r.headers.get('location')), /f=Entfernen braucht/);
    assert.strictEqual(passkey.anzahl(app.ctx.db), 2);
    // mit Bestätigung (iPhone) den Mac entfernen → Mac-Sitzung endet sofort
    await bestaetigen(c, iphone);
    r = await c.post(`/geraete/${macId}/entfernen`, {});
    assert.match(decodeURIComponent(r.headers.get('location')), /m=Passkey entfernt/);
    assert.strictEqual(passkey.anzahl(app.ctx.db), 1);
    r = await b.get('/');
    assert.strictEqual(r.status, 302, 'Sitzung des entfernten Passkeys ist ungültig');
    assert.match(r.headers.get('location'), /^\/login/);
    // Mac kann sich nicht mehr anmelden
    const m = browser(basis);
    const s = await m.api('/api/passkey/anmelden/start');
    assert.strictEqual((await m.api('/api/passkey/anmelden/ende', mac.anmelden(s.j.optionen))).status, 401);

    // letzten Passkey nur mit Häkchen
    r = await c.post(`/geraete/${iphoneId}/entfernen`, {});
    assert.match(decodeURIComponent(r.headers.get('location')), /letzte Passkey/);
    assert.strictEqual(passkey.anzahl(app.ctx.db), 1);
    r = await c.post(`/geraete/${iphoneId}/entfernen`, { letzten: 'ja' });
    assert.strictEqual(r.headers.get('location').split('?')[0], '/login');
    assert.strictEqual(passkey.anzahl(app.ctx.db), 0);
    // ohne Passkey geht das Passwort wieder (nur Einrichtung)
    r = await browser(basis).post('/login', { passwort: PASSWORT });
    assert.strictEqual(r.headers.get('location'), '/geraete?einrichten=1');
  } finally {
    await app.stoppen();
  }
});

test('Notfall-Code: Werkzeug erzeugt Code, Code + Passwort → Einrichtung, nur einmal', async () => {
  auth.bremseZuruecksetzen();
  const ordner = fs.mkdtempSync(path.join(os.tmpdir(), 'hexfarm-notfall-'));
  const datei = path.join(ordner, 'hexfarm.db');
  const app = appStarten({ DB_DATEI: datei, DATEN_DIR: ordner });
  try {
    const basis = `http://127.0.0.1:${app.server.address().port}`;
    const mac = new Authenticator({ rpId: RP_ID, origin: PUBLIC_URL });
    const b = browser(basis);
    await b.post('/login', { passwort: PASSWORT });
    await passkeyAnlegen(b, mac);

    const aus = spawnSync(process.execPath, [path.join(__dirname, '..', 'tools', 'zugang-notfall.js'), '--db', datei], {
      encoding: 'utf8', env: { ...process.env, PUBLIC_URL },
    });
    assert.strictEqual(aus.status, 0, aus.stderr);
    const code = (/Notfall-Code:\s+([A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4})/.exec(aus.stdout) || [])[1];
    assert.ok(code, aus.stdout);
    assert.match(aus.stdout, /hexfarm\.test\.ts\.net\/login/);

    const neu = browser(basis);
    // Code allein ohne richtiges Passwort: abgelehnt und NICHT verbraucht
    let r = await neu.post('/login', { passwort: 'falsch', code });
    assert.strictEqual(r.status, 401);
    r = await neu.post('/login', { passwort: PASSWORT, code });
    assert.strictEqual(r.status, 302);
    assert.strictEqual(r.headers.get('location'), '/geraete?einrichten=1');
    assert.strictEqual(auth.sitzungLesen('test-geheimnis-1234567890', neu.glas.get('__Host-hexfarm')).art, 'notfall');
    assert.strictEqual((await neu.get('/')).headers.get('location'), '/geraete', 'Notfall-Sitzung: nur Passkey anlegen');
    // vorhandene Passkeys nur als Liste – in der Notfall-Sitzung nichts umbenennen oder entfernen
    const liste = await (await neu.get('/geraete')).text();
    // Name als reiner Text (kein Umbenennen-Formular), danach die beschrifteten Angaben (am Handy als Karte)
    assert.match(liste, /<tr><td>Mac<\/td><td class="l" data-label="angelegt">/);
    assert.ok(!liste.includes('/umbenennen') && !liste.includes('/entfernen'));
    // Einrichtung mit vorhandenen Passkeys: neuer Passkey ohne Step-up (kein Gerät zur Hand)
    const neuerMac = new Authenticator({ rpId: RP_ID, origin: PUBLIC_URL });
    await passkeyAnlegen(neu, neuerMac, 'neuer Mac');
    assert.strictEqual(passkey.anzahl(app.ctx.db), 2);
    // Code gilt nur einmal
    r = await browser(basis).post('/login', { passwort: PASSWORT, code });
    assert.strictEqual(r.status, 401);
    // abgelaufener Code
    const alt = passkey.notfallCodeErzeugen(app.ctx.db, Date.now() - 16 * 60000).code;
    r = await browser(basis).post('/login', { passwort: PASSWORT, code: alt });
    assert.strictEqual(r.status, 401);
  } finally {
    auth.bremseZuruecksetzen();
    await app.stoppen();
    fs.rmSync(ordner, { recursive: true, force: true });
  }
});

test('Cookies: Secure bei https, HttpOnly/SameSite; alte v1-Cookies ungültig; Einrichtung läuft ab', async () => {
  auth.bremseZuruecksetzen();
  const app = appStarten();
  const lokal = appStarten({ PUBLIC_URL: '' });
  try {
    const basis = `http://127.0.0.1:${app.server.address().port}`;
    let r = await fetch(`${basis}/login`, {
      method: 'POST', redirect: 'manual', headers: { 'sec-fetch-site': 'same-origin' }, body: new URLSearchParams({ passwort: PASSWORT }),
    });
    const c = r.headers.getSetCookie().find((x) => x.startsWith('__Host-hexfarm=')); // https: Präfix __Host-
    assert.match(c, /HttpOnly/);
    assert.match(c, /SameSite=Strict/);
    assert.match(c, /Secure/);
    const basisL = `http://127.0.0.1:${lokal.server.address().port}`;
    r = await fetch(`${basisL}/login`, {
      method: 'POST', redirect: 'manual', headers: { 'sec-fetch-site': 'same-origin' }, body: new URLSearchParams({ passwort: PASSWORT }),
    });
    assert.ok(!/Secure/.test(r.headers.getSetCookie().find((x) => x.startsWith('hexfarm='))), 'http://localhost: ohne Secure');
    assert.strictEqual(config.zugang({ PUBLIC_URL: '', PORT: 3100 }).origin, 'http://localhost:3100');
    // ungültige PUBLIC_URL: Hinweis und sichere Vorgabe statt Absturz
    for (const url of ['ftp://hexfarm', 'https://nutzer:pw@hexfarm.test.ts.net', 'kein url']) {
      const z = config.zugang({ PUBLIC_URL: url, PORT: 3100 });
      assert.deepStrictEqual([z.origin, z.secure], ['http://localhost:3100', false], url);
      assert.match(z.fehler, /^PUBLIC_URL ungültig \(.+\) – verwende http:\/\/localhost:3100$/);
    }

    // altes v1-Format <ablauf>.<hmac> gilt nicht mehr
    const crypto = require('crypto');
    const ablauf = Date.now() + 86400000;
    const v1 = `${ablauf}.${crypto.createHmac('sha256', 'test-geheimnis-1234567890').update(String(ablauf)).digest('hex')}`;
    r = await fetch(`${basis}/`, { redirect: 'manual', headers: { cookie: `__Host-hexfarm=${v1}` } });
    assert.strictEqual(r.status, 302);
    // volle Sitzung ohne (existierenden) Passkey gilt nicht
    const ohnePk = auth.cookieWert('test-geheimnis-1234567890', 1, Date.now(), { passkey: 999 });
    r = await fetch(`${basis}/`, { redirect: 'manual', headers: { cookie: `__Host-hexfarm=${ohnePk}` } });
    assert.strictEqual(r.status, 302);
    // abgelaufene Einrichtungs-Sitzung
    const altE = auth.sitzungWert('test-geheimnis-1234567890', { art: 'einrichtung', ablauf: Date.now() - 1 });
    r = await fetch(`${basis}/geraete`, { redirect: 'manual', headers: { cookie: `__Host-hexfarm=${altE}` } });
    assert.match(r.headers.get('location'), /^\/login/);
    // /sw.js und Passkey-Start sind ohne Login erreichbar
    assert.strictEqual((await fetch(`${basis}/sw.js`)).status, 200);
    // Abmelden löscht beide Cookies
    r = await fetch(`${basis}/logout`, { method: 'POST', redirect: 'manual', headers: { 'sec-fetch-site': 'same-origin' } });
    const weg = r.headers.getSetCookie().join('\n');
    assert.match(weg, /hexfarm=;/);
    assert.match(weg, /hexfarm_uv=;/);
  } finally {
    await app.stoppen();
    await lokal.stoppen();
  }
});

test('Proxy-Vertrauen: ohne HINTER_PROXY nur Loopback, mit HINTER_PROXY auch Docker-Bridge – nie „true"', async () => {
  assert.strictEqual(config.trustProxy({ HINTER_PROXY: false }), 'loopback');
  assert.strictEqual(config.trustProxy({ HINTER_PROXY: true }), 'loopback, 172.16.0.0/12');
  const app = appStarten({ HINTER_PROXY: true });
  const ohne = appStarten({ HINTER_PROXY: false });
  try {
    const fn = app.app.get('trust proxy fn');
    assert.ok(fn('127.0.0.1', 0));
    assert.ok(fn('172.17.0.1', 0), 'Docker-Bridge');
    assert.ok(!fn('100.64.0.10', 0), 'Tailnet-Adresse ist kein Proxy');
    assert.ok(!fn('8.8.8.8', 0));
    const fn2 = ohne.app.get('trust proxy fn');
    assert.ok(fn2('127.0.0.1', 0));
    assert.ok(!fn2('172.17.0.1', 0));
    // HSTS nur über https (X-Forwarded-Proto vom vertrauten Proxy)
    const basis = `http://127.0.0.1:${app.server.address().port}`;
    let r = await fetch(`${basis}/gesundheit`, { headers: { 'x-forwarded-proto': 'https' } });
    assert.match(r.headers.get('strict-transport-security') || '', /max-age=/);
    r = await fetch(`${basis}/gesundheit`);
    assert.strictEqual(r.headers.get('strict-transport-security'), null);
  } finally {
    await app.stoppen();
    await ohne.stoppen();
  }
});

test('LOGIN_AUS=1: Step-up entfällt, Passkeys lassen sich trotzdem anlegen (Entwicklung)', async () => {
  const app = appStarten({ LOGIN_AUS: true, LOGIN_HASH: '', SESSION_SECRET: '', PUBLIC_URL: 'http://localhost:3100' });
  try {
    const basis = `http://127.0.0.1:${app.server.address().port}`;
    const b = browser(basis);
    const mac = new Authenticator({ rpId: 'localhost', origin: 'http://localhost:3100' });
    assert.strictEqual((await b.api('/api/passkey/bestaetigen/start')).j.frisch, true);
    await passkeyAnlegen(b, mac);
    await passkeyAnlegen(b, new Authenticator({ rpId: 'localhost', origin: 'http://localhost:3100' }));
    assert.strictEqual(passkey.anzahl(app.ctx.db), 2);
    const html = await (await b.get('/einstellungen')).text();
    assert.ok(!html.includes('data-stufe="1"'), 'keine Bestätigung ohne Login');
    const r = await b.get('/geraete');
    assert.strictEqual(r.status, 200);
    assert.match(await r.text(), /LOGIN_AUS=1/);
  } finally {
    await app.stoppen();
  }
});

test('Geräte: umbenennen; falsche Bestätigung zählt als Fehlversuch (Bremse); interner Fehler ohne Details', async () => {
  auth.bremseZuruecksetzen();
  const fehler = [];
  const app = appStarten({ log: { ...still, error: (...t) => fehler.push(t.join(' ')) } });
  try {
    const basis = `http://127.0.0.1:${app.server.address().port}`;
    const mac = new Authenticator({ rpId: RP_ID, origin: PUBLIC_URL });
    const b = browser(basis);
    await b.post('/login', { passwort: PASSWORT });
    const { id } = await passkeyAnlegen(b, mac, 'Mac');

    let r = await b.post(`/geraete/${id}/umbenennen`, { name: '  Mac <Büro>  ' });
    assert.match(decodeURIComponent(r.headers.get('location')), /m=Umbenannt\./);
    assert.strictEqual(passkey.liste(app.ctx.db)[0].name, 'Mac <Büro>', 'Leerraum gekürzt, Zeichen bleiben');
    assert.ok((await (await b.get('/geraete')).text()).includes('value="Mac &lt;Büro&gt;"'), 'Ausgabe escaped');
    r = await b.post('/geraete/999/umbenennen', { name: 'x' });
    assert.match(decodeURIComponent(r.headers.get('location')), /f=Passkey nicht gefunden\./);

    // Bestätigung mit einem fremden Schlüssel: 401 und Fehlversuch – nach 5 Versuchen gebremst
    const fremd = new Authenticator({ rpId: RP_ID, origin: PUBLIC_URL });
    for (let i = 0; i < 5; i += 1) {
      const s = await b.api('/api/passkey/bestaetigen/start');
      assert.strictEqual(s.status, 200);
      assert.strictEqual((await b.api('/api/passkey/bestaetigen/ende', fremd.anmelden(s.j.optionen))).status, 401);
    }
    const halt = await b.api('/api/passkey/bestaetigen/start');
    assert.deepStrictEqual([halt.status, halt.j.meldung], [429, 'Zu viele Fehlversuche. Bitte 10 Minuten warten.']);
    assert.ok(!b.glas.has('__Host-hexfarm_uv'), 'keine Bestätigung erteilt');
    auth.bremseZuruecksetzen();

    // kaputte Registrierung: 400 mit Grund; Datenbankfehler beim Speichern: 500 ohne Details, Ursache im Log
    await bestaetigen(b, mac);
    let s = await b.api('/api/passkey/registrieren/start');
    let e = await b.api('/api/passkey/registrieren/ende', {});
    assert.strictEqual(e.status, 400);
    assert.strictEqual(e.j.ok, false);
    assert.ok(e.j.meldung);
    const speichern = passkey.speichern;
    passkey.speichern = () => { throw new Error('database or disk is full'); };
    try {
      s = await b.api('/api/passkey/registrieren/start');
      e = await b.api('/api/passkey/registrieren/ende', { ...new Authenticator({ rpId: RP_ID, origin: PUBLIC_URL }).registrieren(s.j.optionen), name: 'iPhone' });
      assert.deepStrictEqual([e.status, e.j], [500, { ok: false, meldung: 'Interner Fehler – siehe Log.' }]);
      assert.ok(fehler.some((f) => f.includes('database or disk is full')));
    } finally {
      passkey.speichern = speichern;
    }
    assert.strictEqual(passkey.anzahl(app.ctx.db), 1);
  } finally {
    auth.bremseZuruecksetzen();
    await app.stoppen();
  }
});

test('Warnung beim Start: PUBLIC_URL über http (außer localhost) – Passkeys brauchen https', async () => {
  for (const [url, warnt] of [['http://hexfarm.test.ts.net', true], ['http://localhost:3000', false], [PUBLIC_URL, false]]) {
    const warnungen = [];
    const app = appStarten({ PUBLIC_URL: url, log: { ...still, warn: (t) => warnungen.push(t) } });
    try {
      assert.strictEqual(warnungen.some((w) => w.includes('Passkeys brauchen https')), warnt, `${url}: ${warnungen.join(' | ')}`);
    } finally {
      await app.stoppen();
    }
  }
});

test('Abmelden: serverseitig – kopierte Cookies dieses Passkeys sind danach wertlos, andere Geräte bleiben angemeldet', async () => {
  auth.bremseZuruecksetzen();
  const app = appStarten();
  try {
    const basis = `http://127.0.0.1:${app.server.address().port}`;
    const mac = new Authenticator({ rpId: RP_ID, origin: PUBLIC_URL });
    const iphone = new Authenticator({ rpId: RP_ID, origin: PUBLIC_URL });
    const b = browser(basis);
    await b.post('/login', { passwort: PASSWORT });
    await passkeyAnlegen(b, mac, 'Mac');
    await bestaetigen(b, mac);
    await passkeyAnlegen(b, iphone, 'iPhone');
    const handy = browser(basis);
    await passkeyAnmelden(handy, iphone);
    const kopie = b.glas.get('__Host-hexfarm'); // z. B. aus einem Backup oder gestohlen
    assert.strictEqual((await b.get('/')).status, 200);

    const r = await b.post('/logout', {});
    assert.strictEqual(r.headers.get('location'), '/login');
    const mitKopie = await fetch(`${basis}/`, { redirect: 'manual', headers: { cookie: `__Host-hexfarm=${kopie}` } });
    assert.strictEqual(mitKopie.status, 302, 'kopiertes Cookie nach dem Abmelden ungültig');
    assert.match(mitKopie.headers.get('location'), /^\/login/);
    assert.strictEqual((await handy.get('/')).status, 200, 'das iPhone (anderer Passkey) bleibt angemeldet');
  } finally {
    auth.bremseZuruecksetzen();
    await app.stoppen();
  }
});

test('Ersteinrichtung ohne .env (0.10): Schlüssel im Datenordner, Einrichtungscode im Log → nur Passkey anlegen; Code einmal, nie als Notfall-Code', async () => {
  auth.bremseZuruecksetzen();
  const ordner = fs.mkdtempSync(path.join(os.tmpdir(), 'hexfarm-einrichtung-'));
  const datei = path.join(ordner, 'hexfarm.db');
  const zeilen = [];
  const log = { log: (t) => zeilen.push(String(t)), warn: (t) => zeilen.push(String(t)), error: (t) => zeilen.push(`FEHLER ${t}`) };
  // Start-Meldungen (Einrichtungscode) kommen erst, wenn der Port gebunden ist
  const bereit = async (a) => {
    await new Promise((ok) => (a.server.listening ? ok() : a.server.once('listening', ok)));
    await new Promise((ok) => setImmediate(ok));
  };
  let app = appStarten({ DB_DATEI: datei, DATEN_DIR: ordner, LOGIN_HASH: '', SESSION_SECRET: '', VAPID_PRIVAT: '', log });
  try {
    await bereit(app);
    // Schlüssel selbst erzeugt: Ordner 0700, Dateien 0600; nie im Log
    const geheim = path.join(ordner, 'geheim');
    assert.strictEqual(fs.statSync(geheim).mode & 0o777, 0o700);
    for (const f of ['sitzung.schluessel', 'vapid.privat']) assert.strictEqual(fs.statSync(path.join(geheim, f)).mode & 0o777, 0o600, f);
    const schluessel = fs.readFileSync(path.join(geheim, 'sitzung.schluessel'), 'utf8').trim();
    assert.match(schluessel, /^[0-9a-f]{64}$/);
    assert.ok(zeilen.some((z) => z.includes('Neu erzeugt in') && z.includes('Sitzungsschlüssel, Push-Schlüssel')), zeilen.join(' | '));
    assert.ok(!zeilen.join('\n').includes(schluessel), 'Schlüssel nie im Log');
    assert.strictEqual(app.ctx.config.geheimQuellen.sitzung, 'datenordner');
    // im Log nur der Hinweis, nie ein Code (das Journal lesen auch andere) – den Code gibt das Werkzeug auf dem Rechner
    assert.ok(zeilen.some((z) => z.includes('hex-farm zugang') && z.includes(`${PUBLIC_URL}/login`)), zeilen.join(' | '));
    assert.ok(!/[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}/.test(zeilen.join('\n')), 'kein Code im Log');
    const werkzeug = (...arg) => spawnSync(process.execPath, [path.join(__dirname, '..', 'tools', 'zugang-notfall.js'), '--db', datei, ...arg], {
      encoding: 'utf8', env: { PATH: process.env.PATH, PUBLIC_URL },
    });
    const ein = werkzeug('--nur-einrichtung'); // so ruft install.sh es auf
    assert.strictEqual(ein.status, 0, ein.stderr);
    const code = (/Einrichtungscode:\s+([A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4})/.exec(ein.stdout) || [])[1];
    assert.ok(code, ein.stdout);

    const basis = `http://127.0.0.1:${app.server.address().port}`;
    const b = browser(basis);
    let html = await (await b.get('/login')).text();
    assert.match(html, /<label for="code">Einrichtungscode<\/label>/);
    assert.ok(!html.includes('name="passwort"'), 'ohne LOGIN_HASH kein Passwortfeld');
    assert.strictEqual((await b.api('/api/passkey/anmelden/start')).j.meldung, 'Noch kein Passkey angelegt – erst mit dem Einrichtungscode anmelden.');
    // falscher Code, ein mitgeschicktes Passwort zählt nicht
    let r = await b.post('/login', { code: 'AAAA-BBBB-CCCC' });
    assert.strictEqual(r.status, 401);
    assert.match(await r.text(), /Einrichtungscode falsch, abgelaufen oder schon benutzt/);
    assert.strictEqual((await b.post('/login', { passwort: PASSWORT })).status, 401);
    // richtiger Code (Kleinschreibung, ohne Striche) → Einrichtungs-Sitzung, signiert mit dem Schlüssel aus dem Datenordner
    r = await b.post('/login', { code: code.toLowerCase().replace(/-/g, '') });
    assert.strictEqual(r.status, 302);
    assert.strictEqual(r.headers.get('location'), '/geraete?einrichten=1');
    assert.strictEqual(auth.sitzungLesen(schluessel, b.glas.get('__Host-hexfarm')).art, 'einrichtung');
    assert.strictEqual((await b.get('/')).headers.get('location'), '/geraete', 'nur Passkey anlegen');
    // der Code gilt nur einmal
    assert.strictEqual((await browser(basis).post('/login', { code })).status, 401);
    await passkeyAnlegen(b, new Authenticator({ rpId: RP_ID, origin: PUBLIC_URL }), 'Mac');
    assert.strictEqual((await b.get('/')).status, 200);
    // mit Passkey gibt --nur-einrichtung nichts aus (install.sh beim Update)
    const still = werkzeug('--nur-einrichtung');
    assert.deepStrictEqual([still.status, still.stdout.trim()], [0, '']);

    // Neustart: derselbe Schlüssel (Sitzung bleibt gültig), kein neuer Einrichtungscode, nichts neu erzeugt
    await app.stoppen();
    zeilen.length = 0;
    app = appStarten({ DB_DATEI: datei, DATEN_DIR: ordner, LOGIN_HASH: '', SESSION_SECRET: '', VAPID_PRIVAT: '', log });
    await bereit(app);
    assert.ok(!zeilen.some((z) => z.includes('Einrichtungscode') || z.includes('Neu erzeugt')), zeilen.join(' | '));
    const basis2 = `http://127.0.0.1:${app.server.address().port}`;
    assert.strictEqual((await fetch(`${basis2}/`, { headers: { cookie: `__Host-hexfarm=${b.glas.get('__Host-hexfarm')}` }, redirect: 'manual' })).status, 200);
    // Notfall: Werkzeug gibt mit Passkey einen Notfall-Code; ohne LOGIN_HASH reicht der Code allein
    const aus = spawnSync(process.execPath, [path.join(__dirname, '..', 'tools', 'zugang-notfall.js'), '--db', datei], {
      encoding: 'utf8', env: { PATH: process.env.PATH, PUBLIC_URL },
    });
    assert.strictEqual(aus.status, 0, aus.stderr);
    const notfall = (/Notfall-Code:\s+([A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4})/.exec(aus.stdout) || [])[1];
    assert.ok(notfall && /Code → neuen Passkey anlegen/.test(aus.stdout), aus.stdout);
    html = await (await fetch(`${basis2}/login`)).text();
    assert.ok(html.includes('<summary>Kein Passkey auf diesem Gerät? Notfall-Anmeldung</summary>') && !html.includes('name="passwort"'));
    r = await browser(basis2).post('/login', { code: notfall });
    assert.strictEqual(r.status, 302);
    assert.strictEqual(r.headers.get('location'), '/geraete?einrichten=1');
    // ein Einrichtungscode gilt nie als Notfall-Code
    const einr = passkey.zugangsCodeErzeugen(app.ctx.db, 'einrichtung').code;
    assert.strictEqual((await browser(basis2).post('/login', { code: einr })).status, 401);
  } finally {
    auth.bremseZuruecksetzen();
    await app.stoppen();
    fs.rmSync(ordner, { recursive: true, force: true });
  }
});

test('Werkzeug zugang-notfall.js: ohne Passkey und ohne LOGIN_HASH ein Einrichtungscode (60 min), sonst Notfall-Code', () => {
  const ordner = fs.mkdtempSync(path.join(os.tmpdir(), 'hexfarm-werkzeug-'));
  const datei = path.join(ordner, 'hexfarm.db');
  try {
    const lauf = (env = {}) => spawnSync(process.execPath, [path.join(__dirname, '..', 'tools', 'zugang-notfall.js'), '--db', datei], {
      encoding: 'utf8', env: { PATH: process.env.PATH, PUBLIC_URL, ...env },
    });
    // ohne Datenbank (falscher Ordner, keine .env): keine leere neue anlegen, sondern sagen, was fehlt
    let aus = lauf();
    assert.strictEqual(aus.status, 1);
    assert.match(aus.stderr, /Keine Datenbank unter .*hexfarm\.db – im Ordner mit der \.env von HEX-FARM ausführen \(Installation mit install\.sh: hex-farm zugang\)/);
    assert.ok(!fs.existsSync(datei));
    require('../src/db').oeffnen(datei).close();
    aus = lauf();
    assert.strictEqual(aus.status, 0, aus.stderr);
    const code = (/Einrichtungscode:\s+([A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4})/.exec(aus.stdout) || [])[1];
    assert.ok(code && /Noch kein Passkey angelegt/.test(aus.stdout), aus.stdout);
    const db = require('../src/db').oeffnen(datei);
    try {
      assert.ok(passkey.zugangsCodeGueltig(db, code, 'einrichtung') && !passkey.notfallCodeGueltig(db, code));
      const z = db.prepare('SELECT erstellt, gueltig_bis FROM notfall_code').get();
      assert.strictEqual(z.gueltig_bis - z.erstellt, 60 * 60000);
    } finally { db.close(); }
    // mit LOGIN_HASH und ohne Passkey zählt nur das Passwort: kein Code (er hätte keine Wirkung)
    aus = lauf({ LOGIN_HASH: HASH });
    assert.strictEqual(aus.status, 0, aus.stderr);
    assert.match(aus.stdout, /Noch kein Passkey angelegt\. Anmelden: .*\/login → Passwort → ersten Passkey anlegen\./);
    assert.ok(!/Notfall-Code:|Einrichtungscode:/.test(aus.stdout));
    // mit Passkey: Notfall-Code, Hinweis „Code + Passwort"
    const db2 = require('../src/db').oeffnen(datei);
    try { passkey.speichern(db2, { credentialId: 'w1', jwk: { kty: 'EC' }, name: 'Mac' }); } finally { db2.close(); }
    aus = lauf({ LOGIN_HASH: HASH });
    assert.match(aus.stdout, /Notfall-Code:[\s\S]*Code \+ Passwort → neuen Passkey anlegen/);
  } finally {
    fs.rmSync(ordner, { recursive: true, force: true });
  }
});
