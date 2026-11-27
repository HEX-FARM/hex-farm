const test = require('node:test');
const assert = require('node:assert');
const net = require('net');
const { QuelleBambu6000, authPaket, jpegEnde } = require('../src/kamera/quelleBambu6000');
const {
  QuelleFfmpeg, lavfiEingabe, rtspsEingabe, urlEingabe, urlErlaubt, maskieren, ffmpegVorhanden,
} = require('../src/kamera/quelleFfmpeg');
const { QuelleSim, PLATZHALTER, testbildGraph } = require('../src/kamera/quelleSim');
const { istJpeg } = require('../src/kamera/jpegTrenner');
const { fakeKamera6000, zertifikatHolen, authPruefen, kuenstlichesJpeg } = require('./helfer/fakeKamera6000');

const MIT_FFMPEG = ffmpegVorhanden('ffmpeg');
const MIT_TLS = !!zertifikatHolen();

// Quelle laufen lassen, bis n Bilder da sind (oder sie endet / Zeit abläuft)
function sammeln(quelle, n, maxMs = 5000) {
  return new Promise((fertig) => {
    const bilder = [];
    const fehler = [];
    let ende;
    const timer = setTimeout(() => fertig({ bilder, fehler, ende, zeit: true }), maxMs);
    quelle.on('bild', (b) => {
      bilder.push(b);
      if (bilder.length === n) { clearTimeout(timer); fertig({ bilder, fehler, ende }); }
    });
    quelle.on('fehler', (e) => fehler.push(e));
    quelle.on('ende', (e) => { ende = e; clearTimeout(timer); fertig({ bilder, fehler, ende }); });
    quelle.start();
  });
}

const endeAbwarten = (quelle) => new Promise((fertig) => {
  if (quelle.beendet) { fertig(); return; }
  quelle.once('ende', (e) => fertig(e));
});

async function freierPort() {
  const s = net.createServer();
  await new Promise((r) => s.listen(0, '127.0.0.1', r));
  const port = s.address().port;
  await new Promise((r) => s.close(r));
  return port; // danach geschlossen → „Connection refused"
}

// ---- Port 6000 (A1 / A2L) ----

test('Bambu 6000: Auth-Paket hat das dokumentierte Format', () => {
  const p = authPaket('12345678');
  assert.strictEqual(p.length, 80);
  assert.deepStrictEqual([0, 4, 8, 12].map((o) => p.readUInt32LE(o)), [0x40, 0x3000, 0, 0]);
  assert.strictEqual(p.subarray(16, 20).toString(), 'bblp');
  assert.ok(p.subarray(20, 48).every((x) => x === 0));
  assert.strictEqual(p.subarray(48, 56).toString(), '12345678');
  assert.ok(p.subarray(56, 80).every((x) => x === 0));
  assert.ok(authPruefen(p, '12345678'));
  assert.ok(!authPruefen(p, '1234567'));
  assert.throws(() => authPaket('x'.repeat(33)));
  assert.strictEqual(jpegEnde(Buffer.from([0xff, 0xd8, 1, 0xff, 0xd9])), 5);
  assert.strictEqual(jpegEnde(Buffer.from([0xff, 0xd8, 1, 0xff, 0xd9, 0, 0])), 5);
  assert.strictEqual(jpegEnde(Buffer.from([0xff, 0xd8, 1, 2])), -1);
});

test('Bambu 6000: Bilder vom Fake-Drucker (krumme TLS-Stücke)', { skip: !MIT_TLS && 'openssl fehlt' }, async () => {
  const originale = [PLATZHALTER, kuenstlichesJpeg(1, { groesse: 5000 }), kuenstlichesJpeg(2)];
  const fake = await fakeKamera6000({ code: 'AbC12345', bilder: originale, intervallMs: 20 });
  const q = new QuelleBambu6000({ host: '127.0.0.1', port: fake.port, code: 'AbC12345' });
  const { bilder, fehler } = await sammeln(q, 6);
  assert.deepStrictEqual(fehler, []);
  assert.strictEqual(bilder.length, 6);
  bilder.forEach((b, i) => assert.ok(b.equals(originale[i % 3]), `Bild ${i}`));
  assert.strictEqual(q.rueckfallGrund, undefined, 'Kopfformat wurde verstanden');
  assert.strictEqual(fake.zustand.authOk, 1);
  q.stop();
  const e = await endeAbwarten(q);
  assert.strictEqual(e || null, null, 'stop() → ende ohne Fehler');
  await new Promise((r) => setTimeout(r, 50));
  assert.strictEqual(fake.zustand.offen.size, 0, 'Verbindung beim Fake geschlossen');
  await fake.stop();
});

test('Bambu 6000: falscher Zugangscode → Fehler ohne Code im Text', { skip: !MIT_TLS && 'openssl fehlt' }, async () => {
  const fake = await fakeKamera6000({ code: 'richtig1', bilder: [PLATZHALTER] });
  const q = new QuelleBambu6000({ host: '127.0.0.1', port: fake.port, code: 'falsch99' });
  const { bilder, fehler, ende } = await sammeln(q, 1);
  assert.strictEqual(bilder.length, 0);
  assert.ok(ende instanceof Error);
  assert.strictEqual(fehler.length, 1);
  assert.ok(!fehler[0].message.includes('falsch99'));
  assert.strictEqual(fake.zustand.authFehler, 1);
  await fake.stop();
});

test('Bambu 6000: abweichender Kopf → Rückfall auf JPEG-Suche im Rohstrom', { skip: !MIT_TLS && 'openssl fehlt' }, async () => {
  const originale = [kuenstlichesJpeg(3), PLATZHALTER];
  const fake = await fakeKamera6000({ code: '12345678', bilder: originale, intervallMs: 20, kaputterKopf: true });
  const q = new QuelleBambu6000({ host: '127.0.0.1', port: fake.port, code: '12345678' });
  const { bilder } = await sammeln(q, 4);
  assert.strictEqual(bilder.length, 4);
  assert.ok(bilder.every(istJpeg));
  assert.ok(bilder.some((b) => b.equals(PLATZHALTER)));
  assert.ok(q.rueckfallGrund, 'Rückfall wurde ausgelöst');
  q.stop();
  await endeAbwarten(q);
  await fake.stop();
});

test('Bambu 6000: ohne Host/Code kein Verbindungsversuch', async () => {
  const q = new QuelleBambu6000({ host: '', code: '' });
  const { bilder, ende } = await sammeln(q, 1, 1000);
  assert.strictEqual(bilder.length, 0);
  assert.match(ende.message, /fehlt/);
  assert.strictEqual(q.socket, null);
});

test('Bambu 6000: Kamera schweigt nach der Anmeldung → „Kein Kamerabild (Zeitüberschreitung)"', { skip: !MIT_TLS && 'openssl fehlt' }, async () => {
  const fake = await fakeKamera6000({ code: '12345678', bilder: [PLATZHALTER], hoechstens: 0 });
  const q = new QuelleBambu6000({ host: '127.0.0.1', port: fake.port, code: '12345678', ersteBildMs: 200 });
  const { bilder, fehler, ende } = await sammeln(q, 1, 5000);
  assert.strictEqual(bilder.length, 0);
  assert.deepStrictEqual(fehler.map((f) => [f.code, f.message]), [['ZEIT', 'Kein Kamerabild (Zeitüberschreitung)']]);
  assert.strictEqual(ende, fehler[0]);
  assert.strictEqual(q.laeuft(), false);
  await fake.stop();
});

test('Bambu 6000: Bilder bleiben aus → „Kamera liefert keine Bilder mehr"', { skip: !MIT_TLS && 'openssl fehlt' }, async () => {
  const fake = await fakeKamera6000({ code: '12345678', bilder: [PLATZHALTER], intervallMs: 20, hoechstens: 2 });
  const q = new QuelleBambu6000({ host: '127.0.0.1', port: fake.port, code: '12345678', stilleMs: 300 });
  const { bilder, fehler } = await sammeln(q, 99, 5000);
  assert.strictEqual(bilder.length, 2);
  assert.deepStrictEqual(fehler.map((f) => [f.code, f.message]), [['ZEIT', 'Kamera liefert keine Bilder mehr']]);
  await fake.stop();
});

test('Bambu 6000: Kamera nicht erreichbar → Fehler mit Grund, ohne Zugangscode', async () => {
  const q = new QuelleBambu6000({ host: '127.0.0.1', port: await freierPort(), code: 'GEHEIM42' });
  const { fehler, ende } = await sammeln(q, 1, 5000);
  assert.deepStrictEqual(fehler.map((f) => [f.code, f.message]), [['ECONNREFUSED', 'Kamera-Verbindung: ECONNREFUSED']]);
  assert.ok(ende instanceof Error && !ende.message.includes('GEHEIM42'));
});

test('Bambu 6000: Gegenstelle antwortet nicht (kein TLS) → Zeitüberschreitung beim Verbinden', async () => {
  const offen = new Set();
  const stumm = net.createServer((sock) => {
    offen.add(sock);
    sock.on('error', () => {});
    sock.on('close', () => offen.delete(sock));
    sock.resume(); // liest (und verwirft) das TLS-Hallo, antwortet aber nie
  });
  await new Promise((r) => stumm.listen(0, '127.0.0.1', r));
  try {
    const q = new QuelleBambu6000({ host: '127.0.0.1', port: stumm.address().port, code: '12345678', verbindenMs: 200 });
    const { fehler } = await sammeln(q, 1, 5000);
    assert.deepStrictEqual(fehler.map((f) => [f.code, f.message]), [['ZEIT', 'Verbindung zur Kamera: Zeitüberschreitung']]);
  } finally {
    for (const sock of offen) sock.destroy();
    await new Promise((r) => stumm.close(r));
  }
});

test('Bambu 6000: zu langer Zugangscode → Konfigurationsfehler ohne Verbindung; stop() vor start()', async () => {
  const code = 'X'.repeat(33);
  const q = new QuelleBambu6000({ host: '127.0.0.1', code });
  const { fehler, ende } = await sammeln(q, 1, 1000);
  assert.deepStrictEqual(fehler.map((f) => [f.code, f.message]), [['KONFIG', 'Benutzer oder Zugangscode zu lang']]);
  assert.ok(ende === fehler[0] && q.socket === null);

  const nie = new QuelleBambu6000({ host: '127.0.0.1', code: '12345678' });
  const endeOhne = endeAbwarten(nie);
  nie.stop();
  assert.strictEqual(await endeOhne, null, 'gestoppt, nie gestartet → ende ohne Fehler');
  assert.strictEqual(nie.laeuft(), false);
  nie.start();
  assert.strictEqual(nie.socket, null, 'nach dem Ende startet sie nicht wieder');
});

test('Bambu 6000: Rest nach großen Stücken wird umkopiert (hält keinen großen Speicherblock fest)', () => {
  const q = new QuelleBambu6000({ host: '127.0.0.1', code: '12345678' });
  const bild = kuenstlichesJpeg(1, { groesse: 200000 });
  const kopf = Buffer.alloc(16);
  kopf.writeUInt32LE(bild.length, 0);
  const gemeldet = [];
  q.on('bild', (b) => gemeldet.push(b));
  q.daten(Buffer.concat([kopf, bild, Buffer.alloc(10)])); // ein Bild + Anfang des nächsten Kopfs
  assert.strictEqual(gemeldet.length, 1);
  assert.strictEqual(q.puffer.length, 10);
  // kleine Buffer legt Node in seinen Pool (Node 20: 8 KB, ab 22: 64 KB) – entscheidend: nicht mehr im großen Block des Bildes
  assert.ok(q.puffer.buffer.byteLength <= Math.max(Buffer.poolSize, 8192) && q.puffer.buffer.byteLength < bild.length,
    `Rest liegt in eigenem Speicher (${q.puffer.buffer.byteLength} Byte)`);
});

// ---- ffmpeg ----

test('ffmpeg: lavfi-Testbild liefert JPEGs, Bildrate begrenzt, stop() beendet den Prozess',
  { skip: !MIT_FFMPEG && 'ffmpeg nicht installiert' }, async () => {
    const q = new QuelleFfmpeg({ eingabe: lavfiEingabe('testsrc2=size=320x180:rate=10'), breite: 320 });
    const { bilder, fehler } = await sammeln(q, 2, 10000);
    assert.deepStrictEqual(fehler, []);
    assert.strictEqual(bilder.length, 2);
    assert.ok(bilder.every(istJpeg));
    // 10 Bilder/s Quelle → höchstens ~2/s durchgelassen
    const vorher = q.bilder;
    await new Promise((r) => setTimeout(r, 1000));
    assert.ok(q.bilder - vorher <= 4, `Bildrate begrenzt (${q.bilder - vorher} in 1 s)`);
    assert.ok(q.laeuft());
    const t = Date.now();
    q.stop();
    const e = await endeAbwarten(q);
    assert.strictEqual(e || null, null);
    assert.ok(!q.laeuft(), 'ffmpeg-Prozess beendet');
    assert.ok(Date.now() - t < 1500, `SIGTERM wirkt (${Date.now() - t} ms)`);
  });

test('ffmpeg: RTSPS-Fehler verrät den Zugangscode nicht', { skip: !MIT_FFMPEG && 'ffmpeg nicht installiert' }, async () => {
  const port = await freierPort();
  const q = new QuelleFfmpeg({ eingabe: rtspsEingabe({ host: '127.0.0.1', port, code: 'GEHEIM4711' }) });
  const { bilder, fehler, ende } = await sammeln(q, 1, 15000);
  assert.strictEqual(bilder.length, 0);
  assert.ok(ende instanceof Error);
  assert.ok(fehler.length >= 1);
  for (const f of [...fehler, ende]) assert.ok(!f.message.includes('GEHEIM4711'), f.message);
  assert.ok(!maskieren(q.stderr, q.geheimnisse).includes('GEHEIM4711'));
  assert.ok(!q.laeuft());
});

// Ersatz für ffmpeg: Shell-Skript, das alle Argumente ignoriert (nur macOS/Linux)
function ersatzFfmpeg(befehle) {
  const dir = require('fs').mkdtempSync(require('path').join(require('os').tmpdir(), 'hexfarm-ffmpeg-'));
  const datei = require('path').join(dir, 'ffmpeg');
  require('fs').writeFileSync(datei, `#!/bin/sh\n${befehle}\n`, { mode: 0o755 });
  return { datei, dir, weg: () => require('fs').rmSync(dir, { recursive: true, force: true }) };
}
const OHNE_SH = process.platform === 'win32' && 'braucht /bin/sh';

test('ffmpeg: Programm schweigt → „Kein Kamerabild (Zeitüberschreitung)", Prozess wird beendet', { skip: OHNE_SH }, async () => {
  const e = ersatzFfmpeg('exec sleep 30');
  try {
    const q = new QuelleFfmpeg({ ffmpeg: e.datei, eingabe: { args: [] }, ersteBildMs: 200 });
    const { bilder, fehler, ende } = await sammeln(q, 1, 8000);
    assert.strictEqual(bilder.length, 0);
    assert.deepStrictEqual(fehler.map((f) => [f.code, f.message]), [['ZEIT', 'Kein Kamerabild (Zeitüberschreitung)']]);
    assert.strictEqual(ende, fehler[0]);
    assert.strictEqual(q.kind.signalCode, 'SIGTERM');
  } finally {
    e.weg();
  }
});

test('ffmpeg: hängt und ignoriert SIGTERM → nach 2 s SIGKILL (kein Zombie auf dem Pi)', { skip: OHNE_SH }, async () => {
  const e = ersatzFfmpeg("trap '' TERM\nexec sleep 30");
  try {
    const q = new QuelleFfmpeg({ ffmpeg: e.datei, eingabe: { args: [] }, ersteBildMs: 200 });
    const { fehler } = await sammeln(q, 1, 10000);
    assert.strictEqual(fehler[0].code, 'ZEIT');
    assert.strictEqual(q.kind.signalCode, 'SIGKILL');
  } finally {
    e.weg();
  }
});

test('ffmpeg: ein Bild, dann Stille → „Kamera liefert keine Bilder mehr"', { skip: OHNE_SH }, async () => {
  const e = ersatzFfmpeg('cat "$(dirname "$0")/bild.jpg"\nexec sleep 30');
  require('fs').writeFileSync(require('path').join(e.dir, 'bild.jpg'), PLATZHALTER);
  try {
    const q = new QuelleFfmpeg({ ffmpeg: e.datei, eingabe: { args: [] }, stilleMs: 300 });
    const { bilder, fehler } = await sammeln(q, 99, 8000);
    assert.strictEqual(bilder.length, 1);
    assert.ok(bilder[0].equals(PLATZHALTER));
    assert.deepStrictEqual(fehler.map((f) => [f.code, f.message]), [['ZEIT', 'Kamera liefert keine Bilder mehr']]);
  } finally {
    e.weg();
  }
});

test('ffmpeg mit TLS-Proxy: Proxy nicht startbar → Fehler PROXY; Stopp während des Starts → kein ffmpeg', async () => {
  const eingabe = (host) => ({ tlsProxy: { host, port: 322 }, argsFuer: () => ({ args: [], geheimnisse: [] }) });
  const q = new QuelleFfmpeg({ ffmpeg: '/gibts/nicht/ffmpeg', eingabe: eingabe('') });
  const { fehler, ende } = await sammeln(q, 1, 3000);
  assert.deepStrictEqual(fehler.map((f) => [f.code, f.message]), [['PROXY', 'Kamera-Proxy nicht startbar: Adresse fehlt']]);
  assert.strictEqual(ende, fehler[0]);

  const s = new QuelleFfmpeg({ ffmpeg: '/gibts/nicht/ffmpeg', eingabe: eingabe('127.0.0.1') });
  const fertig = endeAbwarten(s);
  s.start();
  s.stop();
  assert.strictEqual(await fertig, null);
  assert.strictEqual(s.kind == null, true, 'ffmpeg wurde nie gestartet');
});

test('Kamera-URL über http(s): Lese-Zeitlimit statt RTSP-Optionen', () => {
  const { args } = urlEingabe({ url: 'http://kamera.local/mjpg' });
  assert.deepStrictEqual(args, ['-protocol_whitelist', 'http,https,tcp,tls', '-rw_timeout', '10000000', '-i', 'http://kamera.local/mjpg']);
  // Sicherheitsprüfung 18.11.: ffmpeg bekommt die normalisierte Adresse; Leer-/Steuerzeichen und „\" abgelehnt
  assert.strictEqual(urlEingabe({ url: 'http://kamera.local' }).args.at(-1), 'http://kamera.local/');
  for (const boese of ['http://kamera.local/a b', 'http://kamera.local/\\..\\x', 'http://kamera.local/\u0000', 'rtsp://k.local/x\ty']) {
    assert.throws(() => urlEingabe({ url: boese }), /ungültig/, JSON.stringify(boese));
  }
  assert.deepStrictEqual(urlEingabe({ url: 'rtsp://k.local/s' }).args.slice(0, 2), ['-protocol_whitelist', 'rtsp,rtsps,rtp,udp,tcp,tls']);
});

test('ffmpeg: fehlendes Programm → Fehler ENOENT', async () => {
  const q = new QuelleFfmpeg({ ffmpeg: 'hexfarm-gibt-es-nicht-ffmpeg', eingabe: lavfiEingabe('testsrc2') });
  const { bilder, fehler, ende } = await sammeln(q, 1, 3000);
  assert.strictEqual(bilder.length, 0);
  assert.strictEqual(fehler[0].code, 'ENOENT');
  assert.ok(ende instanceof Error);
});

test('ffmpeg: Argumente, URL-Prüfung und Maskierung', () => {
  // Vorgabe: über den TLS-1.2-Proxy → ffmpeg liest rtsp:// von 127.0.0.1
  const r = rtspsEingabe({ host: '192.0.2.1', code: 'c0de1234' });
  assert.deepStrictEqual(r.tlsProxy, { host: '192.0.2.1', port: 322, pruefen: null }); // ohne Prüfer (Werkzeuge, Tests)
  const lokal = r.argsFuer(40123);
  assert.deepStrictEqual(lokal.args.slice(0, 2), ['-rtsp_transport', 'tcp']);
  assert.ok(lokal.args.includes('-skip_frame'), 'Standbild: nur Schlüsselbilder');
  assert.strictEqual(lokal.args[lokal.args.length - 1], 'rtsp://bblp:c0de1234@127.0.0.1:40123/streaming/live/1');
  assert.ok(!rtspsEingabe({ host: '192.0.2.1', code: 'c0de1234', modus: 'live' }).argsFuer(1).args.includes('-skip_frame'));
  // direkt (nur Vergleich vor Ort): ffmpeg spricht selbst RTSPS
  const d = rtspsEingabe({ host: '192.0.2.1', code: 'c0de1234', direkt: true });
  assert.strictEqual(d.args[d.args.length - 1], 'rtsps://bblp:c0de1234@192.0.2.1:322/streaming/live/1');
  const q = new QuelleFfmpeg({ eingabe: d });
  const args = q.argumente();
  assert.ok(!args.includes('-nostdin'), 'kein -nostdin (ffmpeg 7.1 ignoriert sonst SIGTERM)');
  assert.ok(args.includes('image2pipe') && args.includes('pipe:1'));

  assert.ok(urlErlaubt('http://192.0.2.5/stream.mjpg'));
  assert.ok(urlErlaubt('rtsp://cam.local:554/live'));
  for (const boese of ['file:///etc/passwd', 'concat:/a|/b', '/etc/passwd', 'subfile,,start,0,end,0,,:/x', 'javascript:1', '', null]) {
    assert.ok(!urlErlaubt(boese), String(boese));
  }
  assert.throws(() => urlEingabe({ url: 'file:///etc/passwd' }), /ungültig/);
  const u = urlEingabe({ url: 'rtsp://admin:pa55wort@192.0.2.9/live' });
  assert.ok(!maskieren('rtsp://admin:pa55wort@192.0.2.9/live: 401', u.geheimnisse).includes('pa55wort'));

  assert.strictEqual(maskieren('rtsps://bblp:12345678@192.0.2.2:322/x: refused', []), 'rtsps://bblp:***@192.0.2.2:322/x: refused');
  assert.strictEqual(maskieren('Code 12345678 abgelehnt', ['12345678']), 'Code *** abgelehnt');
});

// ---- Simulation ----

test('Sim: Testbild mit Druckername (oder Rückfall) liefert JPEGs', { skip: !MIT_FFMPEG && 'ffmpeg nicht installiert' }, async () => {
  const q = new QuelleSim({ name: 'P2S-1 <test>' });
  const { bilder } = await sammeln(q, 1, 12000);
  assert.strictEqual(bilder.length, 1);
  assert.ok(istJpeg(bilder[0]));
  assert.ok(['drawtext', 'testbild'].includes(q.stufe));
  q.stop();
  await endeAbwarten(q);
  assert.ok(!q.laeuft());
  // Sonderzeichen landen nie im Filtergraphen
  assert.ok(!testbildGraph("a':b,c;d", true).includes("a':"));
});

test('Sim: ohne ffmpeg → eingebautes Platzhalterbild', async () => {
  const q = new QuelleSim({ name: 'A1', ffmpeg: 'hexfarm-gibt-es-nicht-ffmpeg', platzhalterMs: 20 });
  const { bilder } = await sammeln(q, 3, 3000);
  assert.strictEqual(bilder.length, 3);
  assert.ok(bilder.every((b) => b.equals(PLATZHALTER)));
  assert.strictEqual(q.stufe, 'platzhalter');
  q.stop();
  const e = await endeAbwarten(q);
  assert.strictEqual(e || null, null);
});
