const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const http = require('http');
const { istJpeg } = require('../src/kamera/jpegTrenner');
const { stillesLog } = require('./helfer/testDb');

// Weiterleitung ohne die Signatur der Meldung (&ms=…, routen.js)
const ohneMs = (l) => String(l).replace(/&ms=[^&#]*/, '');

const DRUCKER_DATEI = path.join(__dirname, '..', 'seed', 'demo-drucker.json');

async function appStarten() {
  const laufend = require('./helfer/server').starten({
    PORT: 0, DB_DATEI: ':memory:', SIM_ALLE: true, LOGIN_AUS: true, DRUCKER_DATEI, log: stillesLog,
  });
  if (!laufend.server.listening) await new Promise((r) => laufend.server.once('listening', r));
  const basis = `http://127.0.0.1:${laufend.server.address().port}`;
  return { ...laufend, basis };
}

// die ersten n Bytes eines (endlosen) Stroms lesen, dann Verbindung schließen
function stromLesen(url, minBytes, maxMs = 10000) {
  return new Promise((fertig, fehler) => {
    const req = http.get(url, (res) => {
      const teile = [];
      let n = 0;
      const timer = setTimeout(() => { req.destroy(); fertig({ res, daten: Buffer.concat(teile) }); }, maxMs);
      res.on('data', (d) => {
        teile.push(d);
        n += d.length;
        if (n >= minBytes) { clearTimeout(timer); req.destroy(); fertig({ res, daten: Buffer.concat(teile) }); }
      });
      res.on('end', () => { clearTimeout(timer); fertig({ res, daten: Buffer.concat(teile) }); });
    });
    req.on('error', (e) => { if (e.code !== 'ECONNRESET') fehler(e); });
  });
}

test('Kamera-Routen: Standbild, Live-MJPEG, Freigeben, 404', { timeout: 60000 }, async () => {
  const app = await appStarten();
  try {
    // Standbild (Sim)
    const r = await fetch(`${app.basis}/kamera/p2s-1/bild.jpg?t=1`);
    assert.strictEqual(r.status, 200, await r.clone().text().catch(() => ''));
    assert.strictEqual(r.headers.get('content-type'), 'image/jpeg');
    assert.match(r.headers.get('cache-control'), /no-store/);
    const bild = Buffer.from(await r.arrayBuffer());
    assert.ok(istJpeg(bild), 'JPEG-Bytes');

    // unbekannte ID / Drucker ohne Kamera → 404
    assert.strictEqual((await fetch(`${app.basis}/kamera/gibtsnicht/bild.jpg`)).status, 404);
    assert.strictEqual((await fetch(`${app.basis}/kamera/e5m-1/bild.jpg`)).status, 404);
    assert.strictEqual((await fetch(`${app.basis}/kamera/..%2F..%2Fetc/bild.jpg`)).status, 404);
    assert.strictEqual((await fetch(`${app.basis}/kamera/gibtsnicht/live`)).status, 404);

    // Live-MJPEG
    const { res, daten } = await stromLesen(`${app.basis}/kamera/p2s-1/live`, 4000);
    assert.strictEqual(res.statusCode, 200);
    const typ = res.headers['content-type'];
    const m = /^multipart\/x-mixed-replace; boundary=(\S+)$/.exec(typ);
    assert.ok(m, typ);
    const text = daten.toString('latin1');
    assert.ok(text.startsWith(`--${m[1]}\r\nContent-Type: image/jpeg\r\nContent-Length: `), text.slice(0, 80));
    const k = app.ctx.dienste.kamera;
    // Abmeldung beim Schließen
    const relay = k.relays.get('p2s-1');
    const bisAbgemeldet = Date.now() + 2000;
    while (relay.abonnenten.size && Date.now() < bisAbgemeldet) await new Promise((x) => setTimeout(x, 10));
    assert.strictEqual(relay.abonnenten.size, 0, 'Live-Zuschauer abgemeldet');

    // Status
    const st = await (await fetch(`${app.basis}/kamera/status.json`)).json();
    assert.ok(st.ok);
    assert.ok(st.relays.some((x) => x.id === 'p2s-1' && x.laeuft));

    // Freigeben → Weiterleitung, danach 503 statt Bild
    const f = await fetch(`${app.basis}/kamera/p2s-1/freigeben`, { method: 'POST', redirect: 'manual' });
    assert.ok([302, 303].includes(f.status), String(f.status));
    assert.strictEqual(ohneMs(f.headers.get('location')), '/drucker/p2s-1?m=Kamera%20freigegeben');
    assert.ok(!relay.laeuft(), 'Verbindung beendet');
    const gesperrt = await fetch(`${app.basis}/kamera/p2s-1/bild.jpg`);
    assert.strictEqual(gesperrt.status, 503);
    assert.match(await gesperrt.text(), /freigegeben/);
    assert.strictEqual((await fetch(`${app.basis}/kamera/p2s-1/live`)).status, 503);
    assert.strictEqual((await fetch(`${app.basis}/kamera/gibtsnicht/freigeben`, { method: 'POST', redirect: 'manual' })).status, 404);
  } finally {
    await app.stoppen();
  }
  // alle Kamera-Quellen beendet
  for (const r of app.ctx.dienste.kamera.relays.values()) assert.ok(!r.laeuft());
});

test('Kamera-Routen: /grund nennt den Grund als Text und startet nichts', { timeout: 30000 }, async () => {
  const app = await appStarten();
  try {
    const ohne = await fetch(`${app.basis}/kamera/e5m-1/grund`);
    assert.strictEqual(ohne.status, 200);
    assert.match(ohne.headers.get('content-type'), /^text\/plain/);
    assert.strictEqual(await ohne.text(), 'Keine Kamera eingerichtet');
    assert.strictEqual((await fetch(`${app.basis}/kamera/gibtsnicht/grund`)).status, 404);
    const p2s = await fetch(`${app.basis}/kamera/p2s-1/grund`);
    assert.strictEqual(p2s.status, 200);
    assert.ok((await p2s.text()).length > 0);
    const status = await (await fetch(`${app.basis}/kamera/status.json`)).json();
    assert.ok(!status.relays.some((r) => r.id === 'p2s-1' && r.laeuft), 'grund startet keine Verbindung');
  } finally {
    await app.stoppen();
  }
});
