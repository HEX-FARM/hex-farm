// public/passkey.js im nachgebauten Browser (vm + Fake-DOM + Test-Authenticator)
// gegen einen echten Testserver: Registrieren, Anmelden, Step-up vor dem Absenden.
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const fs = require('fs');
const vm = require('vm');
const sprache = require('../src/sprache');
const { starten } = require('./helfer/server');
const auth = require('../src/web/auth');
const passkey = require('../src/web/passkey');
const { Authenticator } = require('./helfer/passkeyAuthenticator');

const still = { log() {}, warn() {}, error() {} };
const PUB = 'https://hexfarm.test.ts.net';
const GEHEIM = 'client-test-geheimnis-123';
const PW = 'x'.repeat(12);
const QUELLE = fs.readFileSync(path.join(__dirname, '..', 'src', 'web', 'public', 'passkey.js'), 'utf8');

const zuAB = (s) => { const b = Buffer.from(s, 'base64url'); return b.buffer.slice(b.byteOffset, b.byteOffset + b.length); };
const zuB64 = (ab) => Buffer.from(ab).toString('base64url');
const warten = (ms = 250) => new Promise((r) => { setTimeout(r, ms); });

function element(attrs = {}, extra = {}) {
  return {
    disabled: false, hidden: true, textContent: '', style: {}, attrs, hoerer: [],
    getAttribute(n) { return this.attrs[n] ?? null; },
    setAttribute(n, v) { this.attrs[n] = String(v); },
    removeAttribute(n) { delete this.attrs[n]; },
    addEventListener(t, fn) { this.hoerer.push([t, fn]); },
    querySelector(sel) { return (this.kinder || {})[sel] || null; },
    querySelectorAll() { return this.knoepfe || []; },
    ...extra,
  };
}

// Browser-Nachbau: Cookie-Glas, relatives fetch, navigator.credentials über den Authenticator
function browser(basis, geraet, elemente, { origin = PUB, sicher = true } = {}) {
  const glas = new Map();
  const dokHoerer = [];
  const kontext = {
    abgesendet: null,
    window: { isSecureContext: sicher, PublicKeyCredential: sicher ? function () {} : undefined, location: { origin, href: '' }, alert() {}, confirm: () => true },
    atob, btoa, Promise, Error, Uint8Array, JSON, String, Array,
    HTMLFormElement: { prototype: { submit() { kontext.abgesendet = this; } } },
    document: {
      // Deutsch wie in der Seite (src/web/rahmen.js legt die Texte als <script id="texte"> bei)
      getElementById: (id) => elemente[id] || (id === 'texte' ? { textContent: JSON.stringify(sprache.clientTexte() || {}) } : null),
      querySelector: (sel) => (sel === '[data-origin]' ? Object.values(elemente).find((e) => e.attrs['data-origin']) || null : null),
      addEventListener: (t, fn, cap) => dokHoerer.push([t, fn, cap]),
    },
    navigator: {
      credentials: {
        get: async ({ publicKey }) => {
          const a = geraet.anmelden({ challenge: zuB64(publicKey.challenge) });
          return { id: a.id, type: a.type, response: { clientDataJSON: zuAB(a.response.clientDataJSON), authenticatorData: zuAB(a.response.authenticatorData), signature: zuAB(a.response.signature), userHandle: null } };
        },
        create: async ({ publicKey }) => {
          kontext.createOptionen = publicKey;
          const a = geraet.registrieren({ challenge: zuB64(publicKey.challenge) });
          return { id: a.id, type: a.type, response: { clientDataJSON: zuAB(a.response.clientDataJSON), attestationObject: zuAB(a.response.attestationObject), getTransports: () => ['internal'] } };
        },
      },
    },
    fetch: async (url, o = {}) => {
      const headers = { ...(o.headers || {}), 'sec-fetch-site': 'same-origin' };
      if (glas.size) headers.cookie = [...glas].map(([k, v]) => `${k}=${v}`).join('; ');
      const r = await fetch(basis + url, { ...o, headers, redirect: 'manual' });
      for (const c of r.headers.getSetCookie()) {
        const [p] = c.split(';');
        const i = p.indexOf('=');
        if (p.slice(i + 1)) glas.set(p.slice(0, i), p.slice(i + 1)); else glas.delete(p.slice(0, i));
      }
      return r;
    },
  };
  vm.createContext(kontext);
  vm.runInContext(QUELLE, kontext);
  const absenden = (ziel) => {
    for (const [t, fn, cap] of dokHoerer) if (t === 'submit' && cap) fn({ target: ziel, preventDefault() {}, stopImmediatePropagation() {} });
  };
  return { glas, kontext, absenden };
}

test('public/passkey.js: Passkey anlegen, mit Touch ID anmelden, Formular mit data-stufe erst nach Bestätigung absenden', async () => {
  auth.bremseZuruecksetzen();
  const app = starten({
    PORT: 0, DB_DATEI: ':memory:', SIM_ALLE: true, LOGIN_AUS: false, LOGIN_HASH: auth.hashErzeugen(PW, 1024),
    SESSION_SECRET: GEHEIM, PUBLIC_URL: PUB, DRUCKER_DATEI: path.join(__dirname, '..', 'seed', 'demo-drucker.json'), log: still,
  });
  try {
    const basis = `http://127.0.0.1:${app.server.address().port}`;
    const mac = new Authenticator({ rpId: 'hexfarm.test.ts.net', origin: PUB });

    // 1) Einrichtung: Passwort, dann Formular #passkey-neu
    const knopf = element();
    const seite1 = {
      geraete: element({ 'data-origin': PUB, 'data-stufe': '0' }),
      'passkey-neu': element({}, { kinder: { button: knopf, 'input[name="name"]': { value: 'Mac Test' } }, knoepfe: [knopf] }),
      'passkey-meldung': element(),
      'passkey-unsicher': element(),
    };
    const b1 = browser(basis, mac, seite1);
    await b1.kontext.fetch('/login', { method: 'POST', body: new URLSearchParams({ passwort: PW }) });
    assert.strictEqual(auth.sitzungLesen(GEHEIM, b1.glas.get('__Host-hexfarm')).art, 'einrichtung');
    assert.strictEqual(seite1['passkey-unsicher'].hidden, true, 'sicherer Kontext → kein Hinweis');
    b1.absenden(seite1['passkey-neu']);
    await warten();
    assert.strictEqual(seite1['passkey-meldung'].textContent, 'Passkey angelegt.');
    assert.match(b1.kontext.window.location.href, /^\/\?m=/);
    assert.ok(b1.kontext.createOptionen.user.id instanceof ArrayBuffer || Object.prototype.toString.call(b1.kontext.createOptionen.user.id) === '[object ArrayBuffer]');
    assert.strictEqual(passkey.liste(app.ctx.db)[0].name, 'Mac Test');
    assert.strictEqual(auth.sitzungLesen(GEHEIM, b1.glas.get('__Host-hexfarm')).art, 'voll');

    // 2) Login-Knopf in einem frischen Browser
    const seite2 = { main: element({ 'data-origin': PUB }), 'passkey-anmelden': element({ 'data-weiter': '/filament' }), 'passkey-meldung': element() };
    const b2 = browser(basis, mac, seite2);
    seite2['passkey-anmelden'].hoerer.find(([t]) => t === 'click')[1]();
    await warten();
    assert.strictEqual(b2.kontext.window.location.href, '/filament');
    assert.strictEqual(auth.sitzungLesen(GEHEIM, b2.glas.get('__Host-hexfarm')).art, 'voll');

    // 3) Drucker-Formular (data-stufe) → Bestätigung → Absenden
    const formKnopf = { disabled: false };
    const form = element({ 'data-stufe': '1' }, { knoepfe: [formKnopf] });
    const b3 = browser(basis, mac, { push: element({ 'data-origin': PUB }) });
    for (const [k, v] of b2.glas) b3.glas.set(k, v);
    b3.absenden(form);
    assert.strictEqual(formKnopf.disabled, true, 'gegen Doppeltippen gesperrt');
    await warten();
    assert.strictEqual(b3.kontext.abgesendet, form);
    assert.ok(b3.glas.has('__Host-hexfarm_uv'));

    // 4) Falsche Adresse (http://100.x): Hinweis sichtbar, Anmelde-Knopf aus
    const seite4 = { main: element({ 'data-origin': PUB }), 'passkey-anmelden': element({ 'data-weiter': '/' }), 'passkey-unsicher': element() };
    browser(basis, mac, seite4, { origin: 'http://100.64.0.10:3100', sicher: false });
    assert.strictEqual(seite4['passkey-unsicher'].hidden, false);
    assert.strictEqual(seite4['passkey-anmelden'].disabled, true);
  } finally {
    await app.stoppen();
  }
});
