// public/sw.js im Nachbau: jede Push-Nachricht zeigt eine Meldung (auch kaputte),
// zwei Zeilen bleiben zwei Zeilen, Verzug > 5 min → Uhrzeit vorn, ältere Meldung desselben
// Druckers wird geschlossen; Klick öffnet nur Pfade der eigenen Adresse.
process.env.TZ = 'Europe/Berlin'; // Uhrzeit im Präfix (der Service Worker nimmt die Gerätezeit)
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const QUELLE = fs.readFileSync(path.join(__dirname, '..', 'src', 'web', 'public', 'sw.js'), 'utf8');
const ORIGIN = 'https://hexfarm.test.ts.net';

// feste Uhr für den Service Worker: Date.now() und new Date() ohne Argument
function uhrBei(ms) {
  return class extends Date {
    constructor(...a) { super(...(a.length ? a : [ms])); }

    static now() { return ms; }
  };
}

function serviceWorker({ fenster = [], vorhanden = null, getNotifications = null, jetzt = null } = {}) {
  const hoerer = {};
  const gezeigt = [];
  const geoeffnet = [];
  const registration = { showNotification: async (titel, o) => { gezeigt.push({ titel, ...o }); } };
  // vorhanden: schon angezeigte Meldungen (getNotifications gibt es nicht überall)
  if (vorhanden) registration.getNotifications = async ({ tag } = {}) => vorhanden.filter((n) => !tag || n.tag === tag);
  if (getNotifications) registration.getNotifications = getNotifications;
  const self = {
    location: { origin: ORIGIN },
    navigator: { language: 'de-DE' }, // Meldungen ohne „sprache": wie ein deutscher Browser
    addEventListener: (t, fn) => { hoerer[t] = fn; },
    skipWaiting() {},
    registration,
    clients: {
      claim: async () => {},
      matchAll: async () => fenster,
      openWindow: async (url) => { geoeffnet.push(url); },
    },
  };
  const kontext = { self, URL, Promise, JSON, isFinite, fetch: async () => ({}), ...(jetzt != null ? { Date: uhrBei(jetzt) } : {}) };
  vm.createContext(kontext);
  vm.runInContext(QUELLE, kontext);
  const ausloesen = async (typ, ev) => {
    const warten = [];
    hoerer[typ]({ ...ev, waitUntil: (p) => warten.push(p) });
    await Promise.all(warten);
  };
  return { hoerer, gezeigt, geoeffnet, ausloesen };
}

const daten = (wert) => ({ json: () => (typeof wert === 'string' ? JSON.parse(wert) : wert) });

test('sw.js: Push zeigt immer eine Meldung – mit Inhalt, kaputt oder leer', async () => {
  const sw = serviceWorker();
  await sw.ausloesen('push', { data: daten({ titel: 'P2S-1: Platte abnehmen', text: 'Druck fertig', tag: 'p2s-1-fertig', url: '/drucker/p2s-1', dringend: true, zeit: 5 }) });
  assert.strictEqual(sw.gezeigt[0].titel, 'P2S-1: Platte abnehmen');
  assert.strictEqual(sw.gezeigt[0].body, 'Druck fertig');
  assert.strictEqual(sw.gezeigt[0].tag, 'p2s-1-fertig');
  assert.strictEqual(sw.gezeigt[0].renotify, true);
  assert.strictEqual(sw.gezeigt[0].requireInteraction, true);
  assert.strictEqual(sw.gezeigt[0].data.url, '/drucker/p2s-1');
  await sw.ausloesen('push', { data: daten('{kaputt') });
  await sw.ausloesen('push', { data: null });
  await sw.ausloesen('push', { data: daten({ titel: 42, url: 'https://evil.example/x' }) });
  assert.strictEqual(sw.gezeigt.length, 4);
  assert.strictEqual(sw.gezeigt[1].titel, 'HEX-FARM');
  assert.match(sw.gezeigt[1].body, /Neue Meldung/);
  assert.strictEqual(sw.gezeigt[3].data.url, '/', 'fremde URL → Startseite');
});

test('sw.js: Klick öffnet nur eigene Pfade, holt vorhandenes Fenster nach vorn', async () => {
  const sw = serviceWorker();
  const klick = (url) => sw.ausloesen('notificationclick', { notification: { data: { url }, close() {} } });
  await klick('https://evil.example/phish');
  await klick('//evil.example/x');
  await klick('/protokoll?x=1');
  assert.deepStrictEqual(sw.geoeffnet, ['/', '/', '/protokoll?x=1']);

  const navigiert = [];
  const fenster = [{ url: `${ORIGIN}/`, focus: async function () { return this; }, navigate: async (u) => { navigiert.push(u); } }];
  const sw2 = serviceWorker({ fenster });
  await sw2.ausloesen('notificationclick', { notification: { data: { url: '/drucker/a1-1' }, close() {} } });
  assert.deepStrictEqual(navigiert, ['/drucker/a1-1']);
  assert.deepStrictEqual(sw2.geoeffnet, []);
});

test('sw.js: Zeile 1 und 2 bleiben getrennt; Verzug über 5 min → Ereigniszeit vorn, Zeitstempel = Ereignis', async () => {
  const sw = serviceWorker();
  const jetzt = Date.now();
  await sw.ausloesen('push', { data: daten({ titel: 'P2S-1: Fehlstart', text: 'Kein Grund gemeldet.\nDose 30x20? · nach 2 min', tag: 'drucker-p2s-1', zeit: jetzt, ereignis: jetzt - 60000 }) });
  assert.strictEqual(sw.gezeigt[0].body, 'Kein Grund gemeldet.\nDose 30x20? · nach 2 min', 'pünktlich: unverändert, \\n bleibt');
  assert.strictEqual(sw.gezeigt[0].timestamp, jetzt - 60000);
  const spaet = jetzt - 3 * 3600000;
  await sw.ausloesen('push', { data: daten({ titel: 'P2S-1: Fehlstart', text: 'Kein Grund gemeldet.\nDose 30x20? · nach 2 min', zeit: jetzt, ereignis: spaet }) });
  assert.match(sw.gezeigt[1].body, /^(gestern )?\d\d:\d\d – Kein Grund gemeldet\.\nDose 30x20\? · nach 2 min$/);
  // ohne „ereignis" (alte Meldungen) wie bisher, ohne Text kein Präfix
  await sw.ausloesen('push', { data: daten({ titel: 'x', text: 'Druck fertig', zeit: 5 }) });
  assert.strictEqual(sw.gezeigt[2].body, 'Druck fertig');
  assert.strictEqual(sw.gezeigt[2].timestamp, 5);
  await sw.ausloesen('push', { data: daten({ titel: 'x', ereignis: spaet }) });
  assert.match(sw.gezeigt[3].body, /^Neue Meldung/);
});

test('sw.js: ältere Meldung mit demselben Tag wird geschlossen, andere bleiben; Fehler dabei verhindern die Anzeige nie', async () => {
  const zu = [];
  const n = (tag) => ({ tag, close() { zu.push(tag); } });
  const sw = serviceWorker({ vorhanden: [n('drucker-p2s-1'), n('drucker-p2s-2'), n('rolle-3')] });
  await sw.ausloesen('push', { data: daten({ titel: 'P2S-1: Platte abnehmen', text: 'a\nb', tag: 'drucker-p2s-1' }) });
  assert.deepStrictEqual(zu, ['drucker-p2s-1']);
  assert.strictEqual(sw.gezeigt.length, 1);
  // getNotifications wirft sofort bzw. scheitert später → die Meldung kommt trotzdem
  for (const getNotifications of [() => { throw new Error('nicht erlaubt'); }, async () => { throw new Error('kaputt'); }]) {
    const sw2 = serviceWorker({ getNotifications });
    await sw2.ausloesen('push', { data: daten({ titel: 'P2S-2: Pause', text: 'x', tag: 'drucker-p2s-2' }) });
    assert.deepStrictEqual(sw2.gezeigt.map((g) => g.titel), ['P2S-2: Pause']);
  }
});

test('sw.js: Verzug mit fester Uhr – Grenze 5 min, Uhrzeit des Ereignisses, „gestern" über Mitternacht', async () => {
  const berlin = (tag, h, m, s = 0) => Date.UTC(2026, 9, tag, h - 2, m, s); // Oktober, Sommerzeit
  const body = async (jetzt, ereignis) => {
    const sw = serviceWorker({ jetzt });
    await sw.ausloesen('push', { data: daten({ titel: 't', text: 'Zeile 1\nZeile 2', zeit: jetzt, ereignis }) });
    return sw.gezeigt[0].body;
  };
  const jetzt = berlin(24, 8, 0);
  assert.strictEqual(await body(jetzt, jetzt - 5 * 60000), 'Zeile 1\nZeile 2', 'genau 5 min: noch pünktlich');
  assert.strictEqual(await body(jetzt, jetzt - 5 * 60000 - 1000), '07:54 – Zeile 1\nZeile 2');
  assert.strictEqual(await body(berlin(24, 0, 10), berlin(23, 23, 50)), 'gestern 23:50 – Zeile 1\nZeile 2');
  assert.strictEqual(await body(jetzt, berlin(24, 2, 13)), '02:13 – Zeile 1\nZeile 2');
});

