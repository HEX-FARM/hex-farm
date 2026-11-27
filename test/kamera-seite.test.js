// Kamera-Routen mit einem nachgebauten Kamera-Dienst: Fehlerwege, Sperre, unbekannte Drucker
// und – sicherheitsrelevant – Ende des Live-Streams, sobald die Sitzung ungültig wird
const test = require('node:test');
const assert = require('node:assert');
const http = require('http');
const { miniApp } = require('./helfer/miniApp');
const { routen } = require('../src/web/seiten/kamera');

const warte = (ms) => new Promise((r) => setTimeout(r, ms));
const fehlerMit = (status, text) => Object.assign(new Error(text), { status });

async function mitKamera(dienst, fn, { sitzungGueltig } = {}) {
  const ctx = { manager: { drucker: new Map([['p2s-1', {}]]) }, dienste: dienst ? { kamera: dienst } : {}, sitzungGueltig };
  const app = await miniApp((a, c) => routen(a, c, { sitzungPruefMs: 30 }), ctx);
  const holen = async (pfad, methode = 'GET') => {
    const r = await fetch(`${app.basis}${pfad}`, { method: methode, redirect: 'manual' });
    return { status: r.status, text: await r.text(), r };
  };
  try {
    await fn({ app, holen });
  } finally {
    await app.stop();
  }
}

test('Ohne Kamera-Dienst: 503 mit Grund; unbekannter Drucker: 404 – auf allen Kamera-Routen', async () => {
  await mitKamera(null, async ({ holen }) => {
    assert.deepStrictEqual(JSON.parse((await holen('/kamera/status.json')).text), { ok: false, meldung: 'Kamera-Dienst nicht geladen' });
    for (const [pfad, methode] of [['/kamera/p2s-1/bild.jpg', 'GET'], ['/kamera/p2s-1/live', 'GET'], ['/kamera/p2s-1/freigeben', 'POST']]) {
      assert.deepStrictEqual(await holen(pfad, methode).then((a) => [a.status, a.text]), [503, 'Kamera-Dienst nicht geladen'], pfad);
      assert.deepStrictEqual(await holen(pfad.replace('p2s-1', '..%2F..%2Fetc'), methode).then((a) => [a.status, a.text]), [404, 'Unbekannter Drucker']);
    }
  });
});

test('Kamera-Fehler: mit Status als Text (z. B. Sperre 429), ohne Status als Serverfehler, kein Bild → Hinweis', async () => {
  let bild = async () => { throw fehlerMit(429, 'Kamera gesperrt – noch 42 s'); };
  const k = {
    bild: (id) => bild(id),
    hinweis: () => 'Kamera liefert noch kein Bild – gleich noch mal versuchen.',
    live: () => { throw fehlerMit(503, 'Zu viele Kameras gleichzeitig'); },
    freigeben: () => { throw new Error('unerwartet'); },
  };
  await mitKamera(k, async ({ holen }) => {
    let a = await holen('/kamera/p2s-1/bild.jpg');
    assert.deepStrictEqual([a.status, a.text, a.r.headers.get('cache-control')], [429, 'Kamera gesperrt – noch 42 s', 'no-store']);
    bild = async () => null;
    a = await holen('/kamera/p2s-1/bild.jpg');
    assert.deepStrictEqual([a.status, a.text], [503, 'Kamera liefert noch kein Bild – gleich noch mal versuchen.']);
    bild = async () => { throw new Error('kaputt'); };
    assert.strictEqual((await holen('/kamera/p2s-1/bild.jpg')).status, 500);
    a = await holen('/kamera/p2s-1/live');
    assert.deepStrictEqual([a.status, a.text], [503, 'Zu viele Kameras gleichzeitig']);
    assert.strictEqual((await holen('/kamera/p2s-1/freigeben', 'POST')).status, 500);
  });
});

test('Live-Stream: Fehler nach dem Start beendet den Stream sauber', async () => {
  const k = { live: (id, req, res) => { res.writeHead(200, { 'Content-Type': 'multipart/x-mixed-replace; boundary=b' }); res.write('--b\r\n'); throw new Error('Quelle weg'); } };
  await mitKamera(k, async ({ holen }) => {
    const a = await holen('/kamera/p2s-1/live');
    assert.deepStrictEqual([a.status, a.text], [200, '--b\r\n']);
  });
});

test('Live-Stream endet, sobald die Sitzung ungültig wird (Passkey entfernt oder abgemeldet)', async () => {
  let gueltig = true;
  const k = { live: (id, req, res) => { res.writeHead(200, { 'Content-Type': 'multipart/x-mixed-replace; boundary=b' }); res.write('--b\r\n'); } };
  await mitKamera(k, async ({ app }) => {
    let zu = false;
    const ende = new Promise((ok) => {
      const req = http.get(`${app.basis}/kamera/p2s-1/live`, (res) => {
        res.resume();
        res.on('close', () => { zu = true; ok(); });
      });
      req.on('error', () => { zu = true; ok(); });
    });
    await warte(150);
    assert.strictEqual(zu, false, 'gültige Sitzung: Stream bleibt offen');
    gueltig = false;
    await Promise.race([ende, warte(3000)]);
    assert.strictEqual(zu, true, 'ungültige Sitzung: Stream beendet');
  }, { sitzungGueltig: () => gueltig });
});

test('Sicherheitsprüfung 18.11.: Abmelden beendet offene Live-Streams sofort (nicht erst beim nächsten 20-s-Takt)', { timeout: 10000 }, async () => {
  let gueltig = true;
  const k = { live: (id, req, res) => { res.writeHead(200, { 'Content-Type': 'multipart/x-mixed-replace; boundary=b' }); res.write('--b\r\n'); } };
  const ctx = { manager: { drucker: new Map([['p2s-1', {}]]) }, dienste: { kamera: k }, sitzungGueltig: () => gueltig };
  const app = await miniApp((a, c) => routen(a, c, { sitzungPruefMs: 60000 }), ctx); // Takt absichtlich lang
  try {
    const ende = new Promise((ok) => {
      http.get(`${app.basis}/kamera/p2s-1/live`, (res) => { res.on('data', () => {}); res.on('close', ok); res.on('error', ok); }).on('error', ok);
    });
    await warte(100);
    const t = Date.now();
    gueltig = false;
    ctx.kameraSitzungenPruefen(); // so rufen es Abmelden und Passkey-Entfernen auf
    await ende;
    assert.ok(Date.now() - t < 2000, 'sofort beendet');
  } finally {
    await app.stop();
  }
});
