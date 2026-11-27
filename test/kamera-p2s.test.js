// P2S-Kamera (A2) und TLS-Obergrenze (A1): TLS-1.2-Proxy vor ffmpeg,
// Bildrate nach Wanduhr, fester Modus mit langer Lease, Port 6000 mit TLS 1.2.
const test = require('node:test');
const assert = require('node:assert');
const net = require('net');
const tls = require('tls');
const { EventEmitter } = require('events');
const { TlsProxy } = require('../src/kamera/tlsProxy');
const {
  QuelleFfmpeg, lavfiEingabe, rtspsEingabe, filterKette, ffmpegVorhanden,
} = require('../src/kamera/quelleFfmpeg');
const { QuelleBambu6000, TLS_OPTIONEN } = require('../src/kamera/quelleBambu6000');
const { erstellen } = require('../src/kamera');
const { fakeKamera6000, zertifikatHolen, kuenstlichesJpeg } = require('./helfer/fakeKamera6000');
const { stillesLog } = require('./helfer/testDb');

const MIT_FFMPEG = ffmpegVorhanden('ffmpeg');
const MIT_TLS = !!zertifikatHolen();
const warte = (ms) => new Promise((r) => setTimeout(r, ms));

async function bis(fn, ms = 3000) {
  const ende = Date.now() + ms;
  while (Date.now() < ende) {
    if (fn()) return true;
    await warte(10);
  }
  return false;
}

// „Drucker": TLS-Server (kann auch TLS 1.3), merkt sich Protokoll und empfangene Daten
async function fakeDrucker({ echo = false, schliessenNachMs = null } = {}) {
  const z = zertifikatHolen();
  const zustand = { protokolle: [], daten: '', verbindungen: 0, offen: new Set() };
  const server = tls.createServer({ key: z.key, cert: z.cert }, (sock) => {
    zustand.verbindungen += 1;
    zustand.protokolle.push(sock.getProtocol());
    zustand.offen.add(sock);
    sock.on('error', () => {});
    sock.on('close', () => zustand.offen.delete(sock));
    sock.on('data', (d) => {
      zustand.daten += d.toString('latin1');
      if (echo) sock.write(d);
    });
    if (schliessenNachMs != null) setTimeout(() => sock.destroy(), schliessenNachMs);
  });
  server.on('tlsClientError', () => {});
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return {
    port: server.address().port,
    zustand,
    stop: () => new Promise((r) => { for (const s of zustand.offen) s.destroy(); server.close(() => r()); }),
  };
}

function verbinden(port) {
  return new Promise((fertig, fehler) => {
    const s = net.connect(port, '127.0.0.1', () => fertig(s));
    s.once('error', fehler);
  });
}

function lesen(sock, n, ms = 2000) {
  return new Promise((fertig) => {
    let puffer = '';
    const timer = setTimeout(() => fertig(puffer), ms);
    sock.on('data', (d) => {
      puffer += d.toString('latin1');
      if (puffer.length >= n) { clearTimeout(timer); fertig(puffer); }
    });
  });
}

// ---- TLS-Proxy ----

test('TLS-Proxy: reicht Bytes durch, spricht zum Drucker nur TLS 1.2, lauscht nur lokal', { skip: !MIT_TLS && 'openssl fehlt' }, async () => {
  const drucker = await fakeDrucker({ echo: true });
  const proxy = new TlsProxy({ host: '127.0.0.1', port: drucker.port });
  const port = await proxy.starten();
  assert.strictEqual(proxy.server.address().address, '127.0.0.1');
  const s = await verbinden(port);
  s.write('OPTIONS rtsp://127.0.0.1/streaming/live/1 RTSP/1.0\r\nCSeq: 1\r\n\r\n');
  const antwort = await lesen(s, 20);
  assert.match(antwort, /^OPTIONS rtsp:/, 'Echo kommt über den Proxy zurück');
  assert.deepStrictEqual(drucker.zustand.protokolle, ['TLSv1.2'], 'TLS 1.2, obwohl der Server 1.3 könnte');
  assert.deepStrictEqual(proxy.protokolle, ['TLSv1.2']);
  s.destroy();
  await bis(() => proxy.offen() === 0);
  await proxy.stoppen();
  await bis(() => drucker.zustand.offen.size === 0);
  assert.strictEqual(drucker.zustand.offen.size, 0, 'Verbindung zum Drucker geschlossen');
  await drucker.stop();
});

test('TLS-Proxy: höchstens zwei Verbindungen, stoppen() schließt alles', { skip: !MIT_TLS && 'openssl fehlt' }, async () => {
  const drucker = await fakeDrucker({ echo: true });
  const proxy = new TlsProxy({ host: '127.0.0.1', port: drucker.port, maxVerbindungen: 2 });
  const port = await proxy.starten();
  const a = await verbinden(port);
  const b = await verbinden(port);
  await bis(() => proxy.offen() === 2);
  const c = await verbinden(port);
  const zu = await new Promise((r) => { c.on('close', () => r(true)); setTimeout(() => r(false), 1000); });
  assert.ok(zu, 'dritte Verbindung abgewiesen');
  assert.strictEqual(proxy.verbindungen, 2);
  const geschlossen = [a, b].map((s) => new Promise((r) => s.on('close', r)));
  await proxy.stoppen();
  await Promise.all(geschlossen);
  assert.strictEqual(proxy.server, null);
  await assert.rejects(verbinden(port), 'Port ist wieder frei');
  await drucker.stop();
});

test('TLS-Proxy: Drucker nicht erreichbar → Fehler ohne Geheimnisse, Client wird getrennt', async () => {
  const frei = net.createServer();
  await new Promise((r) => frei.listen(0, '127.0.0.1', r));
  const zielPort = frei.address().port;
  await new Promise((r) => frei.close(r));
  const proxy = new TlsProxy({ host: '127.0.0.1', port: zielPort });
  const fehler = [];
  proxy.on('fehler', (e) => fehler.push(e));
  const port = await proxy.starten();
  const s = await verbinden(port);
  await new Promise((r) => s.on('close', r));
  assert.strictEqual(fehler.length, 1);
  assert.match(fehler[0].message, /nicht erreichbar \(ECONNREFUSED\)/);
  await proxy.stoppen();
  await assert.rejects(new TlsProxy({ host: '' }).starten(), /Adresse/);
});

// ---- ffmpeg über den Proxy ----

test('P2S-Kette: ffmpeg → RTSP (lokal) → Proxy → TLS 1.2 → Drucker; Code nie in Fehlern, kein ffmpeg bleibt übrig',
  { skip: (!MIT_FFMPEG && 'ffmpeg nicht installiert') || (!MIT_TLS && 'openssl fehlt') }, async () => {
    const drucker = await fakeDrucker({ schliessenNachMs: 300 });
    const eingabe = rtspsEingabe({ host: '127.0.0.1', port: drucker.port, code: 'GEHEIM4711', modus: 'live' });
    const q = new QuelleFfmpeg({ eingabe, ersteBildMs: 8000 });
    const fehler = [];
    q.on('fehler', (e) => fehler.push(e));
    const ende = new Promise((r) => q.once('ende', r));
    q.start();
    const err = await ende;
    assert.ok(err instanceof Error, 'ohne echten RTSP-Server endet die Quelle mit Fehler');
    assert.deepStrictEqual(drucker.zustand.protokolle, ['TLSv1.2']);
    assert.match(drucker.zustand.daten, /^(OPTIONS|DESCRIBE) rtsp:\/\/127\.0\.0\.1:\d+\/streaming\/live\/1 RTSP\/1\.0/,
      'ffmpeg spricht reines RTSP zum Proxy, der Drucker bekommt es über TLS');
    assert.ok(!drucker.zustand.daten.includes('GEHEIM4711'), 'Code steht nicht im Klartext in der Anfragezeile');
    for (const f of [...fehler, err]) assert.ok(!f.message.includes('GEHEIM4711'), f.message);
    assert.ok(!q.laeuft(), 'ffmpeg beendet');
    await bis(() => q.proxy.server === null);
    assert.strictEqual(q.proxy.server, null, 'Proxy geschlossen');
    await drucker.stop();
  });

test('Stopp während der Proxy startet: kein ffmpeg, Proxy zu, genau ein „ende"', async () => {
  const eingabe = rtspsEingabe({ host: '192.0.2.1', code: 'x1234567' });
  const q = new QuelleFfmpeg({ eingabe });
  let enden = 0;
  q.on('ende', () => { enden += 1; });
  q.start();
  q.stop();
  await warte(100);
  assert.strictEqual(enden, 1);
  assert.strictEqual(q.kind, null);
  assert.strictEqual(q.proxy.server, null);
});

// ---- Bildrate nach Wanduhr ----

test('Filter begrenzt nach Wanduhr (RTCTIME), nicht nach Strom-Zeitstempeln', () => {
  const f = filterKette(960, 0.45);
  assert.match(f, /^setpts=\(RTCTIME-RTCSTART\)\/\(TB\*1000000\),select=/);
  const lokal = rtspsEingabe({ host: 'h', code: 'c' }).argsFuer(1).args;
  const vorI = lokal.slice(0, lokal.indexOf('-i'));
  for (const [k, v] of [['-use_wallclock_as_timestamps', '1'], ['-probesize', '1000000'], ['-analyzeduration', '500000']]) {
    assert.strictEqual(vorI[vorI.indexOf(k) + 1], v, k);
  }
});

test('Alle Bilder mit demselben Zeitstempel (wie beim P2S) → trotzdem laufend Bilder, höchstens ~2/s',
  { skip: !MIT_FFMPEG && 'ffmpeg nicht installiert' }, async () => {
    const q = new QuelleFfmpeg({ eingabe: lavfiEingabe('testsrc2=size=160x90:rate=10,setpts=0'), breite: 160 });
    const bilder = [];
    q.on('bild', (b) => bilder.push(Date.now()));
    q.start();
    await warte(2300);
    q.stop();
    await new Promise((r) => (q.beendet ? r() : q.once('ende', r)));
    assert.ok(bilder.length >= 3, `nur ${bilder.length} Bild(er) – alter Filter lieferte genau eins`);
    assert.ok(bilder.length <= 7, `zu viele Bilder: ${bilder.length}`);
    assert.ok(!q.laeuft());
  });

test('Node sichert die Bildrate zusätzlich ab (mindestAbstandMs)', { skip: !MIT_FFMPEG && 'ffmpeg nicht installiert' }, async () => {
  // abstand 0 → ffmpeg lässt alle 10 Bilder/s durch, Node verwirft zu schnelle
  const q = new QuelleFfmpeg({ eingabe: lavfiEingabe('testsrc2=size=160x90:rate=10'), breite: 160, abstand: 0, mindestAbstandMs: 300 });
  q.start();
  await bis(() => q.bilder >= 1, 8000);
  const vorher = q.bilder;
  await warte(1500);
  const n = q.bilder - vorher;
  q.stop();
  await new Promise((r) => (q.beendet ? r() : q.once('ende', r)));
  assert.ok(n <= 6, `höchstens ~3,3/s durchgelassen (${n} in 1,5 s)`);
  assert.ok(q.verworfen >= 1, `zu schnelle Bilder verworfen (${q.verworfen})`);
});

// ---- Port 6000 (A1/A2L) ----

test('Port 6000: TLS 1.2, obwohl die Kamera 1.3 könnte', { skip: !MIT_TLS && 'openssl fehlt' }, async () => {
  assert.strictEqual(TLS_OPTIONEN.maxVersion, 'TLSv1.2');
  const fake = await fakeKamera6000({ code: 'AbC12345', bilder: [kuenstlichesJpeg(1)], intervallMs: 20 });
  const q = new QuelleBambu6000({ host: '127.0.0.1', port: fake.port, code: 'AbC12345' });
  const erstes = new Promise((r) => q.once('bild', r));
  q.start();
  await erstes;
  assert.strictEqual(q.protokoll, 'TLSv1.2');
  q.stop();
  await new Promise((r) => (q.beendet ? r() : q.once('ende', r)));
  await fake.stop();
});

// ---- Dienst: fester Modus und lange Lease für den P2S ----

class FakeQuelle extends EventEmitter {
  constructor(modus) { super(); this.modus = modus; this.timer = null; }
  start() { this.timer = setInterval(() => this.emit('bild', kuenstlichesJpeg(2)), 10); }
  stop() { clearInterval(this.timer); this.timer = null; setImmediate(() => this.emit('ende', null)); }
  laeuft() { return !!this.timer; }
}

class FakeRes extends EventEmitter {
  writeHead() {}
  write() { return true; }
  end() { this.emit('close'); }
}

function dienst(drucker, config = {}) {
  const quellen = [];
  const k = erstellen({
    manager: { drucker: new Map(drucker.map((d) => [d.id, d])) },
    config: { KAMERA_MAX_PARALLEL: 4, codeFuer: () => '12345678', FFMPEG: 'ffmpeg', ...config },
    log: stillesLog,
  }, {
    relayOptionen: { pruefMs: 20, abwaertsMs: 30, mindestLaufMs: 10 },
    quelleFabrik: (d, modus, art) => {
      const q = new FakeQuelle(modus);
      q.art = art;
      quellen.push(q);
      return q;
    },
  });
  return { k, quellen };
}

test('P2S-Kamera: ein fester Modus (live), kein Umschalten beim Zuschauen, Lease 120 s', async () => {
  const { k, quellen } = dienst([{ id: 'p2s-1', name: 'P2S-1', kamera: 'rtsps', host: '192.0.2.10' }]);
  assert.ok(await k.bild('p2s-1'));
  const relay = k.relayFuer('p2s-1');
  assert.strictEqual(relay.o.leaseMs, 120000);
  assert.strictEqual(relay.modusWechsel, false);
  assert.strictEqual(quellen[0].modus, 'live', 'auch das Standbild kommt aus dem Live-Strom');
  const res = new FakeRes();
  k.live('p2s-1', null, res);
  await warte(50);
  res.emit('close');
  await warte(100); // > abwaertsMs: bei anderen Kameras ginge es jetzt zurück auf „standbild"
  assert.strictEqual(quellen.length, 1, 'keine Neuverbindung durch Moduswechsel');
  assert.ok(relay.laeuft(), 'Lease hält die Verbindung');
  k.stop();
});

test('P2S-Kamera: KAMERA_RTSPS_MODUS=standbild wird übernommen; URL-RTSP wechselt weiter', async () => {
  const { k, quellen } = dienst([
    { id: 'p2s-1', name: 'P2S-1', kamera: 'rtsps', host: '192.0.2.10' },
    { id: 'u-1', name: 'Cam', kamera: 'url', kamera_url: 'rtsp://192.0.2.9/live' },
  ], { KAMERA_RTSPS_MODUS: 'standbild' });
  await k.bild('p2s-1');
  assert.strictEqual(quellen[0].modus, 'standbild');
  const res = new FakeRes();
  k.live('p2s-1', null, res);
  await warte(50);
  assert.strictEqual(quellen.length, 1, 'Live-Zuschauer schaltet beim P2S nicht um');
  assert.strictEqual(k.relayFuer('u-1').modusWechsel, true);
  assert.strictEqual(k.relayFuer('u-1').o.leaseMs, 45000);
  k.stop();
});
