// Sicherheitsprüfung 18.11.2026 (0.10.1): Daten vom Drucker sind fremde Eingaben.
//  • Zertifikat beim ersten Verbinden merken, danach VOR dem Senden des LAN-Codes prüfen (MQTT, Port 6000, RTSPS-Proxy)
//  • MQTT-Pakete über 1 MB, Moonraker-Antworten über 2 MB → abgelehnt
//  • Moonraker state "constructor", tief verschachtelte Creality-Werte, kaputte Normalform → kein Absturz
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const http = require('http');
const net = require('net');
const path = require('path');
const tls = require('tls');
const db = require('../src/db');
const BambuAdapter = require('../src/drucker/adapter/bambu');
const MoonrakerAdapter = require('../src/drucker/adapter/moonraker');
const { moonrakerNormalisieren } = MoonrakerAdapter;
const { uebernehmen, wertHandlich } = require('../src/drucker/adapter/creality');
const { TlsPins, gepinnterTlsStrom, paketWaechter, fingerabdruck, CODE_ZERTIFIKAT, CODE_ZU_GROSS } = require('../src/drucker/tlsPin');
const { Manager, zustandBereinigen, jsonBegrenzt } = require('../src/drucker/manager');
const { TlsProxy } = require('../src/kamera/tlsProxy');
const { QuelleBambu6000 } = require('../src/kamera/quelleBambu6000');
const { moonrakerGet } = require('../src/drucker/nurLesen');
const { FakeBambu, szenarioLesen, warte } = require('./helfer/fakeBambu');

const FIX = path.join(__dirname, 'fixtures');
const TLS_A = { key: fs.readFileSync(path.join(FIX, 'tls', 'key.pem')), cert: fs.readFileSync(path.join(FIX, 'tls', 'cert.pem')) };
const TLS_B = { key: fs.readFileSync(path.join(FIX, 'tls-anders', 'key.pem')), cert: fs.readFileSync(path.join(FIX, 'tls-anders', 'cert.pem')) };
const still = { log() {}, warn() {}, error() {} };
const VOLL = szenarioLesen('voll-und-delta.jsonl')[0].msg;

function pinsNeu() {
  const d = db.oeffnen(':memory:');
  return { d, pins: new TlsPins(d, { log: still }) };
}

async function bisWahr(fn, ms = 4000) {
  const ende = Date.now() + ms;
  while (Date.now() < ende) {
    if (fn()) return true;
    await warte(20);
  }
  return false;
}

test('TlsPins: beim ersten Mal merken, gleiches gilt, anderes nicht (Abweichung gespeichert), annehmen übernimmt genau dieses', () => {
  const { d, pins } = pinsNeu();
  try {
    const a = { raw: Buffer.from('zertifikat-a') };
    const b = { raw: Buffer.from('zertifikat-b') };
    const c = { raw: Buffer.from('zertifikat-c') };
    assert.deepStrictEqual(pins.pruefen('p2s-1', 'mqtt', a), { ok: true, neu: true });
    assert.deepStrictEqual(pins.pruefen('p2s-1', 'mqtt', a), { ok: true, neu: false });
    // anderer Dienst (mit demselben Zertifikat – ein anderes gilt nicht, test/endpruefung-befunde.test.js), anderer Drucker: eigene Einträge
    assert.strictEqual(pins.pruefen('p2s-1', 'rtsps', a).neu, true);
    assert.strictEqual(pins.pruefen('p2s-2', 'mqtt', b).neu, true);
    // abweichend → abgelehnt, mit Code; Abweichung sichtbar
    const r = pins.pruefen('p2s-1', 'mqtt', b);
    assert.strictEqual(r.ok, false);
    assert.strictEqual(r.fehler.code, CODE_ZERTIFIKAT);
    assert.match(r.fehler.message, /Zertifikat des Druckers hat sich geändert – Zugangscode nicht gesendet/);
    const stand = pins.stand('p2s-1').find((z) => z.dienst === 'mqtt');
    assert.ok(stand.abweichung && stand.abweichungKurz && stand.kurz !== stand.abweichungKurz);
    assert.match(stand.kurz, /^([0-9A-F]{2}:){7}[0-9A-F]{2}$/);
    // angenommen wird nur genau das angezeigte: kam inzwischen ein drittes, gilt das Häkchen nicht (Nachprüfung 24.11.)
    const gezeigt = pins.stand('p2s-1').find((z) => z.dienst === 'mqtt').abweichungVoll;
    assert.strictEqual(pins.pruefen('p2s-1', 'mqtt', c).ok, false);
    assert.strictEqual(pins.annehmen('p2s-1', 'mqtt', gezeigt), false, 'inzwischen anderes Zertifikat');
    const jetzt = pins.stand('p2s-1').find((z) => z.dienst === 'mqtt').abweichungVoll;
    assert.strictEqual(pins.annehmen('p2s-1', 'rtsps', jetzt), false, 'nur der eigene Dienst');
    assert.strictEqual(pins.annehmen('p2s-1', 'mqtt', 'x'), false);
    assert.strictEqual(pins.annehmen('p2s-1', 'mqtt', jetzt), true);
    assert.strictEqual(pins.pruefen('p2s-1', 'mqtt', c).ok, true);
    assert.strictEqual(pins.pruefen('p2s-1', 'mqtt', b).ok, false);
    // ohne Zertifikat oder unbekannter Dienst: nie ok
    assert.strictEqual(pins.pruefen('p2s-1', 'mqtt', {}).ok, false);
    assert.strictEqual(pins.pruefen('p2s-1', 'ftp', a).ok, false);
    assert.strictEqual(fingerabdruck({ raw: Buffer.alloc(0) }), null);
    assert.ok(pins.vergessen('p2s-1') >= 2);
    assert.deepStrictEqual(pins.stand('p2s-1'), []);
  } finally {
    d.close();
  }
});

test('Bambu: anderes Zertifikat unter der Drucker-Adresse bekommt KEINE Anmeldung (kein Code); nach Annehmen wieder online', { timeout: 20000 }, async (t) => {
  const { d, pins } = pinsNeu();
  let fake = await new FakeBambu({ seriennummer: 'SNTEST0001', code: 'LanCode8', vollstand: VOLL }).starten();
  const port = fake.port;
  const adapter = new BambuAdapter(
    { id: 'p2s-1', name: 'P2S-1', modell: 'P2S', adapter: 'bambu', host: '127.0.0.1', seriennummer: 'SNTEST0001' },
    { config: { PUSHALL_MIN: 5, tlsPruefen: pins.pruefer() }, code: 'LanCode8', log: still,
      optionen: { port, backoffStartMs: 50, backoffMaxMs: 200, pruefMs: 20, verbindenTimeoutMs: 2000 } },
  );
  adapter.on('fehler', () => {});
  t.after(async () => { adapter.stop(); await fake.stoppen(); d.close(); });
  adapter.start();
  assert.ok(await bisWahr(() => adapter.letzterZustand && adapter.letzterZustand.online && adapter.letzterZustand.sync), 'erst online');
  assert.strictEqual(pins.stand('p2s-1')[0].dienst, 'mqtt');
  // „falscher Drucker": anderes Zertifikat, gleicher Port
  await fake.stoppen();
  fake = await new FakeBambu({ seriennummer: 'SNTEST0001', code: 'LanCode8', vollstand: VOLL, tlsDir: path.join(FIX, 'tls-anders') }).starten(port);
  assert.ok(await bisWahr(() => adapter.letzterZustand && /Zertifikat des Druckers hat sich geändert/.test(adapter.letzterZustand.hinweis || '')),
    JSON.stringify(adapter.letzterZustand && adapter.letzterZustand.hinweis));
  await warte(400); // mehrere Neuversuche
  assert.ok(fake.protokolle.length >= 2, 'TLS-Aufbau fand statt');
  assert.strictEqual(fake.anmeldeversuche, 0, 'keine MQTT-Anmeldung – der Code ging nie raus');
  assert.strictEqual(adapter.letzterZustand.online, false);
  assert.ok(pins.stand('p2s-1')[0].abweichung);
  // Inhaber nimmt das neue Zertifikat an → nächster Versuch klappt
  assert.strictEqual(pins.annehmen('p2s-1', 'mqtt', pins.stand('p2s-1')[0].abweichungVoll), true);
  assert.ok(await bisWahr(() => adapter.letzterZustand && adapter.letzterZustand.online && adapter.letzterZustand.sync), 'wieder online');
  assert.ok(fake.anmeldeversuche >= 1);
});

test('MQTT-Paketwächter: Restlänge über der Grenze, ungültige Länge → abgelehnt; normale Pakete über mehrere Teile → ok', () => {
  const w = paketWaechter(1000);
  // PUBLISH mit 3 Bytes Rest, in zwei Teilen
  assert.ok(w(Buffer.from([0x30, 0x03, 0x41])));
  assert.ok(w(Buffer.from([0x42, 0x43, 0xd0, 0x00]))); // Rest, dann PINGRESP (Länge 0)
  // Restlänge 2000 (0xD0 0x0F) > 1000
  assert.strictEqual(paketWaechter(1000)(Buffer.from([0x30, 0xd0, 0x0f])), false);
  // fünf Längenbytes: ungültig
  assert.strictEqual(paketWaechter(1e9)(Buffer.from([0x30, 0x80, 0x80, 0x80, 0x80, 0x01])), false);
  // 1 MB + 1 → abgelehnt, genau 1 MB → ok
  const laenge = (n) => { const b = []; do { let x = n % 128; n = Math.floor(n / 128); if (n > 0) x |= 0x80; b.push(x); } while (n > 0); return b; };
  assert.strictEqual(paketWaechter(1 << 20)(Buffer.from([0x30, ...laenge((1 << 20) + 1)])), false);
  assert.ok(paketWaechter(1 << 20)(Buffer.from([0x30, ...laenge(1 << 20)])));
});

test('gepinnterTlsStrom: schreibt erst nach der Prüfung; abgelehnt → nichts gesendet, Fehler mit Code; Riesen-Paket → getrennt', { timeout: 10000 }, async () => {
  const empfangen = [];
  const server = tls.createServer(TLS_A, (s) => {
    s.on('data', (b) => empfangen.push(b.toString()));
    s.on('error', () => {});
    if (server.riesig) s.write(Buffer.from([0x30, 0xff, 0xff, 0xff, 0x7f]));
  });
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  const port = server.address().port;
  const opt = { minVersion: 'TLSv1.2', maxVersion: 'TLSv1.2', rejectUnauthorized: false };
  try {
    // abgelehnt: der früh geschriebene Inhalt kommt nie an
    const nein = gepinnterTlsStrom({ host: '127.0.0.1', port, tlsOptionen: opt, pruefen: () => ({ ok: false, fehler: Object.assign(new Error('falsch'), { code: CODE_ZERTIFIKAT }) }) });
    nein.write('ANMELDUNG-MIT-CODE');
    const fehler = await new Promise((ok) => nein.on('error', ok));
    assert.strictEqual(fehler.code, CODE_ZERTIFIKAT);
    await warte(100);
    assert.deepStrictEqual(empfangen, []);
    // erlaubt: der gepufferte Inhalt kommt nach der Prüfung an
    const ja = gepinnterTlsStrom({ host: '127.0.0.1', port, tlsOptionen: opt, pruefen: (cert) => ({ ok: Boolean(cert && cert.raw) }) });
    ja.write('HALLO');
    assert.ok(await bisWahr(() => empfangen.join('') === 'HALLO'));
    ja.destroy();
    // Server schickt ein Paket mit Restlänge ~256 MB → sofort getrennt
    server.riesig = true;
    const gross = gepinnterTlsStrom({ host: '127.0.0.1', port, tlsOptionen: opt, pruefen: () => ({ ok: true }) });
    gross.on('data', () => {});
    const e2 = await new Promise((ok) => gross.on('error', ok));
    assert.strictEqual(e2.code, CODE_ZU_GROSS);
  } finally {
    await new Promise((ok) => server.close(ok));
  }
});

// Farm 28.11.2026: A1 und A2L blieben nach dem Update auf 0.11.0 offline – der gepinnte Strom gab das CONNECT in
// 13 TLS-Records weiter (mqtt-packet schreibt es in Teilen), A1/A2L trennen dann sofort; die P2S nehmen es hin.
// Dieser Broker nimmt wie A1/A2L nur ein CONNECT, das vollständig im ersten Stück steckt.
test('Bambu: die Anmeldung (CONNECT) kommt in einem Stück an – ein strenger Broker wie A1/A2L lässt den Drucker online', { timeout: 10000 }, async (t) => {
  const { d, pins } = pinsNeu();
  const erste = [];
  const server = tls.createServer({ ...TLS_A, minVersion: 'TLSv1.2', maxVersion: 'TLSv1.2' }, (s) => {
    s.on('error', () => {});
    s.once('data', (b) => {
      erste.push(b.length);
      let laenge = 0;
      let faktor = 1;
      let i = 1;
      while (i < b.length && i <= 4) {
        laenge += (b[i] & 0x7f) * faktor;
        faktor *= 128;
        if (!(b[i++] & 0x80)) break;
      }
      if (b[0] !== 0x10 || b.length < i + laenge) { s.destroy(); return; } // unvollständig → trennen wie A1/A2L
      s.write(Buffer.from([0x20, 0x02, 0x00, 0x00])); // CONNACK: angenommen
    });
  });
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  const adapter = new BambuAdapter(
    { id: 'a1-1', name: 'A1', modell: 'A1', adapter: 'bambu', host: '127.0.0.1', seriennummer: 'SNTEST0002' },
    { config: { PUSHALL_MIN: 5, tlsPruefen: pins.pruefer() }, code: 'LanCode8', log: still,
      optionen: { port: server.address().port, backoffStartMs: 50, backoffMaxMs: 200, pruefMs: 20, verbindenTimeoutMs: 2000 } },
  );
  adapter.on('fehler', () => {});
  t.after(async () => { adapter.stop(); await new Promise((ok) => server.close(ok)); d.close(); });
  adapter.start();
  assert.ok(await bisWahr(() => adapter.letzterZustand && adapter.letzterZustand.online),
    `online erwartet – erste Stücke beim Broker: ${erste.join(', ')} Bytes, Hinweis: ${adapter.letzterZustand && adapter.letzterZustand.hinweis}`);
  assert.ok(erste[0] > 20, 'CONNECT samt Kennung und Code im ersten Stück');
});

test('Kamera: TLS-Proxy (RTSPS) und Port 6000 senden bei falschem Zertifikat nichts', { timeout: 10000 }, async () => {
  const empfangen = [];
  const server = tls.createServer(TLS_B, (s) => { s.on('data', (b) => empfangen.push(b)); s.on('error', () => {}); });
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  const port = server.address().port;
  const { d, pins } = pinsNeu();
  // gemerkt ist Zertifikat A – B ist „fremd"
  pins.pruefen('p2s-1', 'rtsps', { raw: Buffer.from('a') });
  pins.pruefen('a1-1', 'kamera6000', { raw: Buffer.from('a') });
  try {
    const proxy = new TlsProxy({ host: '127.0.0.1', port, pruefen: (c) => pins.pruefen('p2s-1', 'rtsps', c) });
    const fehler = [];
    proxy.on('fehler', (e) => fehler.push(e.message));
    const lokal = await proxy.starten();
    const ffmpeg = net.connect(lokal, '127.0.0.1', () => ffmpeg.write('DESCRIBE rtsp://bblp:geheim@127.0.0.1/ RTSP/1.0\r\n\r\n'));
    ffmpeg.on('error', () => {});
    await new Promise((ok) => ffmpeg.on('close', ok));
    await proxy.stoppen();
    assert.ok(fehler.some((f) => /Zertifikat des Druckers hat sich geändert/.test(f)), fehler.join(' | '));

    const kamera = new QuelleBambu6000({ host: '127.0.0.1', port, code: 'LanCode8', pruefen: (c) => pins.pruefen('a1-1', 'kamera6000', c) });
    const kFehler = [];
    kamera.on('fehler', (e) => kFehler.push(e));
    kamera.start();
    assert.ok(await bisWahr(() => kFehler.length > 0));
    kamera.stop();
    assert.match(kFehler[0].message, /Zertifikat des Druckers hat sich geändert/);
    await warte(100);
    assert.strictEqual(Buffer.concat(empfangen).length, 0, 'weder RTSP-Anmeldung noch Kamera-Code beim fremden Gerät');
  } finally {
    await new Promise((ok) => server.close(ok));
    d.close();
  }
});

test('Moonraker: state "constructor"/"__proto__" → unbekannt (kein Prototyp), lange Texte gekürzt; Antwort über 2 MB abgelehnt', async () => {
  for (const s of ['constructor', '__proto__', 'toString', 'hasOwnProperty']) {
    const z = moonrakerNormalisieren({ status: { print_stats: { state: s } } }, { id: 'e5m-1' });
    assert.strictEqual(z.status, 'unbekannt', s);
  }
  assert.strictEqual(moonrakerNormalisieren({ status: { print_stats: { state: 'printing' } } }).status, 'druckt');
  const z = moonrakerNormalisieren({ status: { print_stats: { state: 'error', filename: 'x'.repeat(10000), message: 'y'.repeat(10000) } } });
  assert.ok(z.datei.length <= 500 && z.fehler[0].text.length <= 500);
  // Antwort zu groß (mit und ohne Content-Length)
  const server = http.createServer((req, res) => {
    const gross = `{"result":{"x":"${'a'.repeat(3 * 1024 * 1024)}"}}`;
    if (req.url.startsWith('/server/info')) res.setHeader('content-length', Buffer.byteLength(gross));
    res.end(gross);
  });
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  const basis = `http://127.0.0.1:${server.address().port}`;
  try {
    await assert.rejects(moonrakerGet(basis, '/server/info'), /Moonraker response too large/);
    await assert.rejects(moonrakerGet(basis, '/printer/info'), /Moonraker response too large/);
  } finally {
    await new Promise((ok) => server.close(ok));
  }
});

test('Moonraker-Adapter: Fehler beim Verarbeiten im Takt → gemeldet, kein Absturz, Takt läuft weiter', { timeout: 10000 }, async () => {
  let n = 0;
  const server = http.createServer((req, res) => {
    n += 1;
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ result: { status: { print_stats: { state: 'constructor' } } } }));
  });
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  const adapter = new MoonrakerAdapter({ id: 'e5m-1', host: '127.0.0.1' }, { log: still, optionen: { port: server.address().port, intervallMs: 30 } });
  const fehler = [];
  adapter.on('fehler', (e) => fehler.push(e.message));
  let erste = true;
  adapter.on('zustand', () => { if (erste) { erste = false; throw new Error('Zuhörer kaputt'); } });
  try {
    adapter.start();
    assert.ok(await bisWahr(() => n >= 4), 'Takt läuft weiter');
    assert.ok(fehler.some((f) => /response not processed: Zuhörer kaputt/.test(f)), fehler.join(' | '));
  } finally {
    adapter.stop();
    await new Promise((ok) => server.close(ok));
  }
});

test('Creality: zu tiefe, zu große oder zu viele Werte kommen nicht in den Gesamtstand', () => {
  let tief = 1;
  for (let i = 0; i < 5000; i += 1) tief = [tief];
  assert.strictEqual(wertHandlich(tief), false);
  assert.strictEqual(wertHandlich('x'.repeat(70 * 1024)), false);
  assert.strictEqual(wertHandlich(Array.from({ length: 3000 }, () => 1)), false);
  assert.ok(wertHandlich({ nozzleTemp: '210.5', boxsInfo: { materialBoxs: [{ id: 0, list: [{ type: 'PLA' }] }] } }));
  const stand = uebernehmen({ state: 1 }, { state: 2, tief, gross: 'x'.repeat(70 * 1024), ok: 'ja' });
  assert.deepStrictEqual(stand, { state: 2, ok: 'ja' });
  // über viele Nachrichten: höchstens 1000 Felder
  let s = {};
  for (let i = 0; i < 5; i += 1) s = uebernehmen(s, Object.fromEntries(Array.from({ length: 400 }, (_, k) => [`f${i}_${k}`, 1])));
  assert.ok(Object.keys(s).length <= 1000);
});

test('Manager: kaputte Normalform (Status als Objekt, Riesen-Fehlerliste, zu tiefer Rohstand) → bereinigt, gespeichert, kein Absturz', () => {
  const z = zustandBereinigen({ status: { toString: 1 }, fehler: Array.from({ length: 500 }, (_, i) => ({ code: i, text: 'x'.repeat(2000) })), datei: 'd'.repeat(9000) });
  assert.strictEqual(z.status, 'unbekannt');
  assert.strictEqual(z.fehler.length, 50);
  assert.ok(z.fehler.every((f) => typeof f.code === 'string' && f.text.length <= 500));
  assert.strictEqual(z.datei.length, 500);
  assert.strictEqual(zustandBereinigen({ status: 'druckt' }).status, 'druckt');
  let tief = 1;
  for (let i = 0; i < 100000; i += 1) tief = [tief];
  assert.strictEqual(jsonBegrenzt(tief, 1e9), null, 'Stapelüberlauf abgefangen');
  assert.strictEqual(jsonBegrenzt({ a: 'x'.repeat(100) }, 50), null);

  // echter Manager mit Sim-Adapter: Zuhörer, der wirft, beendet nichts
  const d = db.oeffnen(':memory:');
  const logs = [];
  const log = { log() {}, warn() {}, error: (t) => logs.push(String(t)) };
  const m = new Manager({ db: d, config: { SIM_ALLE: true, codeFuer: () => '' }, log });
  try {
    m.on('zustand', () => { throw new Error('Zuhörer kaputt'); });
    d.prepare("INSERT INTO drucker (id, name, modell, adapter, aktiv, sortierung) VALUES ('x-1', 'X', 'P2S', 'bambu', 1, 0)").run();
    m.start();
    const adapter = m.adapter.get('x-1');
    adapter.roh = { tief };
    // Status, den der Sim-Adapter nie meldet → wird sicher gespeichert
    adapter.emit('zustand', { id: 'x-1', online: true, status: 'abgenommen', fehler: [] });
    adapter.emit('zustand', { id: 'x-1', online: true, status: 'abgenommen', fehler: [] });
    assert.strictEqual(logs.filter((l) => /data from the printer not processed: Zuhörer kaputt/.test(l)).length, 1, 'je Minute einmal im Log');
    const gespeichert = d.prepare("SELECT roh_json, norm_json FROM zustand_letzt WHERE drucker_id = 'x-1'").get();
    assert.ok(gespeichert && gespeichert.roh_json === null && JSON.parse(gespeichert.norm_json).status === 'abgenommen', JSON.stringify(gespeichert && { roh: gespeichert.roh_json && gespeichert.roh_json.slice(0, 80), norm: gespeichert.norm_json.slice(0, 80) }));
  } finally {
    m.stop();
    d.close();
  }
});

test('Einstellungen › Drucker: abweichendes Zertifikat sichtbar, Annehmen über das Formular (mit Bestätigung), Kamera-Passwort maskiert', { timeout: 20000 }, async () => {
  const { starten } = require('./helfer/server');
  const app = starten({ PORT: 0, DB_DATEI: ':memory:', SIM_ALLE: true, LOGIN_AUS: true, DRUCKER_DATEI: '', log: still });
  await new Promise((ok) => (app.server.listening ? ok() : app.server.once('listening', ok)));
  const basis = `http://127.0.0.1:${app.server.address().port}`;
  try {
    const { db: d, tlsPins } = app.ctx;
    d.prepare(`INSERT INTO drucker (id, name, modell, adapter, host, seriennummer, kamera, kamera_url, aktiv, sortierung)
      VALUES ('p2s-9', 'P2S-9', 'P2S', 'bambu', '192.0.2.9', 'SN0000TEST', 'url', 'rtsp://nutzer:streng-geheim@192.0.2.9/live', 1, 0)`).run();
    tlsPins.pruefen('p2s-9', 'mqtt', { raw: Buffer.from('a') });
    assert.strictEqual(tlsPins.pruefen('p2s-9', 'mqtt', { raw: Buffer.from('b') }).ok, false);
    const html = await (await fetch(`${basis}/einstellungen`)).text();
    const fp = tlsPins.stand('p2s-9')[0].abweichungVoll;
    assert.ok(html.includes('<b>Status (MQTT): anderes Zertifikat</b>') && html.includes(`name="zertifikat_annehmen" value="mqtt:${fp}"`));
    assert.ok(!html.includes('streng-geheim') && html.includes('rtsp://nutzer:***@192.0.2.9/live'));
    const felder = { id: 'p2s-9', name: 'P2S-9', modell: 'P2S', adapter: 'bambu', host: '192.0.2.9', seriennummer: 'SN0000TEST',
      kamera: 'url', kamera_url: 'rtsp://nutzer:***@192.0.2.9/live', sortierung: '0', aktiv: 'on' };
    const post = (f) => fetch(`${basis}/einstellungen/drucker`, { method: 'POST', redirect: 'manual', headers: { 'sec-fetch-site': 'same-origin' }, body: new URLSearchParams(f) });
    // ohne Häkchen: Abweichung bleibt, maskiertes Passwort bleibt das gespeicherte
    let r = await post(felder);
    assert.match(decodeURIComponent(r.headers.get('location')), /P2S-9 gespeichert/);
    assert.strictEqual(d.prepare("SELECT kamera_url FROM drucker WHERE id = 'p2s-9'").get().kamera_url, 'rtsp://nutzer:streng-geheim@192.0.2.9/live');
    assert.ok(tlsPins.stand('p2s-9')[0].abweichung);
    // mit Häkchen: genau das neue Zertifikat gilt
    // Häkchen von früher, inzwischen meldet sich ein drittes Gerät: nichts angenommen
    tlsPins.pruefen('p2s-9', 'mqtt', { raw: Buffer.from('c') });
    r = await post({ ...felder, zertifikat_annehmen: `mqtt:${fp}` });
    assert.match(decodeURIComponent(r.headers.get('location').replace(/\+/g, ' ')), /NICHT angenommen, bitte neu prüfen/);
    assert.strictEqual(tlsPins.pruefen('p2s-9', 'mqtt', { raw: Buffer.from('c') }).ok, false);
    // mit dem aktuell gezeigten: genau dieses gilt
    const fp2 = tlsPins.stand('p2s-9')[0].abweichungVoll;
    r = await post({ ...felder, zertifikat_annehmen: `mqtt:${fp2}` });
    assert.match(decodeURIComponent(r.headers.get('location').replace(/\+/g, ' ')), /Neues Zertifikat angenommen \(1\)\./);
    assert.strictEqual(tlsPins.pruefen('p2s-9', 'mqtt', { raw: Buffer.from('c') }).ok, true);
    // maskierte URL mit anderem Rest: Passwort muss neu eingegeben werden
    r = await post({ ...felder, kamera_url: 'rtsp://nutzer:***@192.0.2.10/live' });
    assert.match(decodeURIComponent(r.headers.get('location').replace(/\+/g, ' ')), /Passwort bitte neu eingeben/);
  } finally {
    await app.stoppen();
  }
});

// ---- Nachprüfung 24.11.2026 ----
test('Creality: fremde Objekte als Zahl ({valueOf}) werfen nicht – auch nicht beim Trennen; Stand wird beim Verbinden geleert', async () => {
  const CrealityAdapter = require('../src/drucker/adapter/creality');
  const { crealityNormalisieren } = CrealityAdapter;
  const boese = { valueOf: 1, toString: 1 };
  const z = crealityNormalisieren({ state: boese, deviceState: boese, layer: boese, printProgress: boese, nozzleTemp: boese, err: { errcode: boese } });
  assert.strictEqual(z.status, 'unbekannt');
  // ganzer Weg: Nachricht, dann Trennung – im Socket-Ereignis
  const a = new CrealityAdapter({ id: 'e5m-9', host: '127.0.0.1' }, { log: still, optionen: { port: 1 } });
  a.on('fehler', () => {});
  a.on('zustand', () => {});
  a.online = true;
  a.roh = { state: boese };
  assert.doesNotThrow(() => a.verbindungVerloren());
  a.stop();
  // Gesamtstand: gebrauchte Felder kommen immer an, auch wenn schon viele fremde da sind (kein Einfrieren)
  let s = {};
  for (let i = 0; i < 4; i += 1) s = uebernehmen(s, Object.fromEntries(Array.from({ length: 400 }, (_, k) => [`f${i}_${k}`, 'x'.repeat(4000)])));
  assert.ok(Object.keys(s).length <= 300, 'höchstens 300 fremde Felder');
  s = uebernehmen(s, { state: 1, neuesFremdes: 1 });
  assert.strictEqual(s.state, 1);
  assert.ok(!('neuesFremdes' in s));
  assert.ok(!('gross' in uebernehmen({}, { gross: 'x'.repeat(5000) })), 'fremdes Feld über 4 KB nicht');
  assert.ok(JSON.stringify(s).length < 2 * 1024 * 1024, 'Stand bleibt klein');
});

test('Job-Kennung: nur kurze, einfache Werte (Moonraker job_id, Bambu task_id); Schreibgrenzen getrennt', () => {
  const z = zustandBereinigen({ status: 'druckt', jobKennung: { startZeit: 1700000000, taskId: 'x'.repeat(2e6), moonrakerJobId: '0001A2' } });
  assert.deepStrictEqual(z.jobKennung, { startZeit: 1700000000, taskId: null, moonrakerJobId: '0001A2' });
  assert.deepStrictEqual(zustandBereinigen({ status: 'x', jobKennung: { startZeit: '17', taskId: 123, moonrakerJobId: { a: 1 } } }).jobKennung,
    { startZeit: null, taskId: '123', moonrakerJobId: null });
  const d = db.oeffnen(':memory:');
  try {
    const m = new Manager({ db: d, config: { SIM_ALLE: true, codeFuer: () => '' }, log: still });
    const t = 3600000 * 100;
    for (let i = 0; i < 600; i += 1) assert.ok(m.schreibenErlaubt('x', t, 'ereignis'));
    assert.ok(!m.schreibenErlaubt('x', t, 'ereignis'));
    assert.ok(m.schreibenErlaubt('x', t, 'intervall'), 'Statusverlauf hat ein eigenes Budget');
  } finally {
    d.close();
  }
});

test('Moonraker: zu lange oder seltsame job_id wird nicht übernommen', async () => {
  const server = http.createServer((req, res) => {
    res.setHeader('content-type', 'application/json');
    if (req.url.startsWith('/server/history')) res.end(JSON.stringify({ result: { jobs: [{ job_id: 'A'.repeat(100000), status: 'in_progress', start_time: 5 }] } }));
    else res.end(JSON.stringify({ result: { status: { print_stats: { state: 'printing', filename: 'x.gcode' } } } }));
  });
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  const a = new MoonrakerAdapter({ id: 'e5m-1', host: '127.0.0.1' }, { log: still, optionen: { port: server.address().port, intervallMs: 30, jobSucheMs: 0 } });
  const zustaende = [];
  a.on('zustand', (z) => zustaende.push(z));
  a.on('fehler', () => {});
  try {
    a.start();
    assert.ok(await bisWahr(() => zustaende.length >= 3));
    assert.ok(zustaende.every((z) => !z.jobKennung || !z.jobKennung.moonrakerJobId));
  } finally {
    a.stop();
    await new Promise((ok) => server.close(ok));
  }
});

test('Bambu: mqtt.js bekommt einen stillen Logger (DEBUG=mqttjs* gäbe sonst das CONNECT samt Code aus)', () => {
  const quelle = fs.readFileSync(path.join(__dirname, '..', 'src', 'drucker', 'adapter', 'bambu.js'), 'utf8');
  assert.match(quelle, /new mqtt\.MqttClient\(strom, \{[\s\S]*?log: \(\) => \{\},[\s\S]*?\}\);/);
});
