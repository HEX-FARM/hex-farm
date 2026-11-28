const test = require('node:test');
const assert = require('node:assert');
const net = require('net');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const CrealityAdapter = require('../src/drucker/adapter/creality');
const { crealityVerbinden } = require('../src/drucker/nurLesen');
const { adapterKlasse } = require('../src/drucker/manager');
const { umgebung } = require('./helfer/jobsHelfer');
const { szenarioLesen } = require('./helfer/fakeBambu');

const { crealityNormalisieren, uebernehmen } = CrealityAdapter;
const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const SZENARIO = path.join(__dirname, 'fixtures', 'creality', 'ender5max-druck-abbruch.jsonl');
const warte = (ms) => new Promise((r) => setTimeout(r, ms));

// Vollstand und Druck-Deltas wie im (verfremdeten) Mitschnitt
const VOLLSTAND = szenarioLesen(SZENARIO)[0].msg;
const DRUCK = {
  state: 1, deviceState: 1, layer: 12, TotalLayer: 20, printProgress: 55, printLeftTime: 790,
  printFileName: '/usr/data/printer_data/gcodes/Teil1.stl_PETG_28m24s.gcode', printStartTime: 1772442292,
  nozzleTemp: '235.120000', targetNozzleTemp: 235, bedTemp0: '75.010000', targetBedTemp0: 75, usedMaterialLength: 1800,
};
const stand = (...teile) => teile.reduce((s, n) => uebernehmen(s, n), {});

// ---------------- reine Abbildung ----------------

test('Vollstand nach Abbruch (state 4) → bereit, Klipper-Name „cancelled", Temperaturen als Zahl', () => {
  const z = crealityNormalisieren(stand(VOLLSTAND), { id: 'e5m-1', zeit: 5 });
  assert.strictEqual(z.status, 'bereit');
  assert.strictEqual(z.rohStatus, 'cancelled');
  assert.strictEqual(z.online, true);
  assert.strictEqual(z.sync, true);
  assert.strictEqual(z.zeit, 5);
  assert.strictEqual(z.prozent, null);
  assert.strictEqual(z.restMin, null);
  assert.strictEqual(z.datei, null, 'leerer Dateiname');
  assert.deepStrictEqual(z.jobKennung, { startZeit: null, taskId: null, moonrakerJobId: null });
  assert.deepStrictEqual(z.temp, { duese: 36.59, dueseZiel: 0, bett: 80.31, bettZiel: 80, kammer: null });
  assert.deepStrictEqual(z.fehler, []);
  assert.strictEqual(z.slots[0].aktiv, false);
});

test('Druck: Datei ohne Pfad, Startzeit als Kennung, Fortschritt, Schicht, Restzeit, Filament', () => {
  const z = crealityNormalisieren(stand(VOLLSTAND, DRUCK), { id: 'e5m-1' });
  assert.strictEqual(z.status, 'druckt');
  assert.strictEqual(z.rohStatus, 'printing');
  assert.strictEqual(z.datei, 'Teil1.stl_PETG_28m24s.gcode');
  assert.deepStrictEqual(z.jobKennung, { startZeit: 1772442292, taskId: null, moonrakerJobId: null });
  assert.strictEqual(z.prozent, 55);
  assert.strictEqual(z.restMin, 13);
  assert.strictEqual(z.schicht, 12);
  assert.strictEqual(z.schichtenGesamt, 20);
  assert.strictEqual(z.filamentMm, 1800);
  assert.deepStrictEqual(z.temp, { duese: 235.12, dueseZiel: 235, bett: 75.01, bettZiel: 75, kammer: null });
  assert.strictEqual(z.slots[0].aktiv, true);
});

test('Bett abtasten / aufheizen (state 1, noch keine Schicht) → vorbereiten', () => {
  const z = crealityNormalisieren(stand(VOLLSTAND, DRUCK, { layer: 0, printProgress: 0, printLeftTime: 0, withSelfTest: 5 }));
  assert.strictEqual(z.status, 'vorbereiten');
  assert.strictEqual(z.prozent, 0);
  assert.strictEqual(z.restMin, null, 'keine Restzeit vor dem Druck');
  assert.strictEqual(z.schicht, null);
  // ohne Schichtangabe im G-Code: Fortschritt > 0 heißt druckt
  assert.strictEqual(crealityNormalisieren(stand(VOLLSTAND, DRUCK, { layer: 0, printProgress: 3 })).status, 'druckt');
});

test('Fertig (state 2) → 100 %, Rest 0; Abbruch läuft (state 0 bei deviceState 1) → unbekannt mit Hinweis', () => {
  const fertig = crealityNormalisieren(stand(VOLLSTAND, DRUCK, { printProgress: 100, state: 2, layer: 0, TotalLayer: 0, deviceState: 0 }));
  assert.strictEqual(fertig.status, 'fertig');
  assert.strictEqual(fertig.rohStatus, 'complete');
  assert.strictEqual(fertig.prozent, 100);
  assert.strictEqual(fertig.restMin, 0);
  assert.strictEqual(fertig.schicht, null);

  const stoppt = crealityNormalisieren(stand(VOLLSTAND, DRUCK, { state: 0 }));
  assert.strictEqual(stoppt.status, 'unbekannt');
  assert.strictEqual(stoppt.rohStatus, 'stopping');
  assert.match(stoppt.hinweis, /abgebrochen/);

  const leer = crealityNormalisieren(stand(VOLLSTAND, { state: 0, deviceState: 0 }));
  assert.strictEqual(leer.status, 'bereit');
  assert.strictEqual(leer.rohStatus, 'standby');
  assert.strictEqual(leer.hinweis, undefined);
});

test('Fehler, Pause, unbekannte Werte und offline', () => {
  const err = crealityNormalisieren(stand(VOLLSTAND, DRUCK, { err: { errcode: 2051, key: 3 } }));
  assert.deepStrictEqual(err.fehler, [{ code: 'CREALITY_2051', text: 'Creality meldet Fehler 2051 (key 3)' }]);
  assert.strictEqual(crealityNormalisieren(stand(VOLLSTAND, { state: 3 })).status, 'fehler');
  assert.strictEqual(crealityNormalisieren(stand(VOLLSTAND, { state: 3 })).fehler[0].code, 'CREALITY');
  assert.strictEqual(crealityNormalisieren(stand(VOLLSTAND, DRUCK, { state: 5 })).status, 'pause');
  const sieben = crealityNormalisieren(stand(VOLLSTAND, { state: 7 }));
  assert.strictEqual(sieben.status, 'unbekannt');
  assert.strictEqual(sieben.rohStatus, 'state 7');
  const aus = crealityNormalisieren(stand(VOLLSTAND, DRUCK), { online: false });
  assert.strictEqual(aus.status, 'offline');
});

test('Kaputte oder präparierte Eingaben werfen nicht und verändern nichts Fremdes', () => {
  for (const roh of [null, undefined, 'x', 42, [], { state: 'abc' }, { state: 1, printFileName: 7, err: 'kaputt', nozzleTemp: {} }]) {
    const z = crealityNormalisieren(roh);
    assert.ok(['unbekannt', 'vorbereiten'].includes(z.status), JSON.stringify(roh));
  }
  const alt = { state: 1 };
  const neu = uebernehmen(alt, JSON.parse('{"__proto__": {"boese": 1}, "constructor": 1, "historyList": [1], "layer": 3}'));
  assert.deepStrictEqual(alt, { state: 1 }, 'alter Stand bleibt unverändert');
  assert.deepStrictEqual(Object.keys(neu).sort(), ['layer', 'state']);
  assert.strictEqual({}.boese, undefined);
  assert.strictEqual(uebernehmen(alt, [1, 2]), alt);
  assert.strictEqual(uebernehmen(alt, 'text'), alt);
});

test('Manager lädt den Adapter unter dem Namen „creality"', () => {
  assert.strictEqual(adapterKlasse('creality'), CrealityAdapter);
});

test('STATISCH: der Adapter öffnet selbst keine Verbindung und sendet nichts', () => {
  const text = fs.readFileSync(path.join(__dirname, '..', 'src', 'drucker', 'adapter', 'creality.js'), 'utf8');
  assert.doesNotMatch(text, /require\(\s*['"`](net|tls|http|https|ws|mqtt|dgram)['"`]\s*\)/);
  assert.doesNotMatch(text, /\.\s*(write|send|publish|end)\s*\(/);
  assert.match(text, /crealityVerbinden/);
});

// ---------------- echter Mitschnitt bis ins Protokoll ----------------

test('Ablauf nach Mitschnitt: ein Druck „fertig" und zwei Abbrüche – mit Startzeit vom Drucker', () => {
  const BASIS = Date.UTC(2026, 2, 2, 9, 0, 0); // erste Nachricht (Zeiten verfremdet)
  const u = umgebung();
  let roh = {};
  for (const { t, msg } of szenarioLesen(SZENARIO)) {
    u.uhr = BASIS + t;
    roh = uebernehmen(roh, msg);
    u.senden('e5m-1', crealityNormalisieren(roh, { id: 'e5m-1', zeit: u.uhr }));
  }
  const jobs = u.jobs('e5m-1');
  assert.deepStrictEqual(jobs.map((j) => [j.ergebnis, j.start, j.start_quelle, j.ende]), [
    ['fertig', 1772442292000, 'drucker', Date.UTC(2026, 2, 2, 9, 43, 19)],
    ['abgebrochen', 1772444666000, 'drucker', Date.UTC(2026, 2, 2, 9, 44, 35)],
    ['abgebrochen', 1772444680000, 'drucker', Date.UTC(2026, 2, 2, 9, 56, 30)],
  ]);
  assert.ok(jobs.every((j) => j.datei === 'Teil1.stl_PETG_28m24s.gcode'));
  assert.strictEqual(jobs[0].prozent_max, 100);
  assert.strictEqual(jobs[0].fingerabdruck, 'e5m-1|Teil1.stl_PETG_28m24s.gcode|1772442292');
  assert.ok(jobs.every((j) => j.geprueft === 1), 'alle Enden beobachtet');
  u.stop();
});

// ---------------- WebSocket gegen einen falschen Drucker ----------------

function wsRahmen(text, { op = 1, fin = true, maske = null } = {}) {
  const daten = Buffer.from(text);
  const n = daten.length;
  const m = maske ? 0x80 : 0;
  let laenge;
  if (n < 126) laenge = Buffer.from([m | n]);
  else if (n < 65536) { laenge = Buffer.alloc(3); laenge[0] = m | 126; laenge.writeUInt16BE(n, 1); }
  else { laenge = Buffer.alloc(9); laenge[0] = m | 127; laenge.writeUInt32BE(n, 5); }
  let nutz = daten;
  if (maske) { nutz = Buffer.from(daten); for (let i = 0; i < nutz.length; i += 1) nutz[i] ^= maske[i & 3]; }
  return Buffer.concat([Buffer.from([(fin ? 0x80 : 0) | op]), laenge, maske ? Buffer.from(maske) : Buffer.alloc(0), nutz]);
}

// Falscher Creality-Drucker: beantwortet den Aufbau, schickt den Vollstand, merkt sich jedes empfangene Byte
async function fakeCreality(t, { vollstand = VOLLSTAND, antwort = null } = {}) {
  const f = { empfangen: [], verbindungen: 0, sockets: new Set(), server: null, port: 0, vollstand };
  f.starten = (port = 0) => new Promise((r) => {
    f.server = net.createServer((s) => {
      f.verbindungen += 1;
      f.sockets.add(s);
      let kopf = Buffer.alloc(0);
      let auf = false;
      s.on('data', (d) => {
        f.empfangen.push(Buffer.from(d));
        if (auf) return;
        kopf = Buffer.concat([kopf, d]);
        if (kopf.indexOf('\r\n\r\n') < 0) return;
        auf = true;
        const key = /sec-websocket-key:\s*(\S+)/i.exec(kopf.toString())[1];
        const accept = crypto.createHash('sha1').update(key + GUID).digest('base64');
        s.write(antwort ? antwort(accept) : `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
        if (f.vollstand && !antwort) s.write(wsRahmen(JSON.stringify(f.vollstand)));
      });
      s.on('close', () => f.sockets.delete(s));
      s.on('error', () => {});
    });
    f.server.listen(port, '127.0.0.1', () => { f.port = f.server.address().port; r(f); });
  });
  f.roh = (buf) => { for (const s of f.sockets) s.write(buf); };
  f.senden = (obj) => f.roh(wsRahmen(JSON.stringify(obj)));
  f.stoppen = () => new Promise((r) => {
    if (!f.server) { r(); return; }
    for (const s of f.sockets) s.destroy();
    f.server.close(() => r());
    f.server = null;
  });
  f.alles = () => Buffer.concat(f.empfangen).toString('latin1');
  await f.starten();
  t.after(() => f.stoppen());
  return f;
}

function verbindenUndSammeln(port, optionen = {}) {
  const v = crealityVerbinden('127.0.0.1', { port, timeoutMs: 1000, ...optionen });
  const s = { v, nachrichten: [], fehler: [], zu: null, offen: false };
  v.on('offen', () => { s.offen = true; });
  v.on('nachricht', (n) => s.nachrichten.push(n));
  v.on('fehler', (e) => s.fehler.push(e.message));
  v.on('zu', (g) => { s.zu = g; });
  return s;
}

async function bis(bedingung, ms = 2000, text = 'Bedingung') {
  const ende = Date.now() + ms;
  while (!bedingung()) {
    if (Date.now() > ende) throw new Error(`Zeitüberschreitung: ${text}`);
    await warte(10);
  }
}

test('WebSocket: liest Text, lange, gestückelte und maskierte Rahmen – sendet nur den Aufbau, auch nicht auf Ping/Close', async (t) => {
  const f = await fakeCreality(t);
  const gemeldet = [];
  const s = verbindenUndSammeln(f.port, { melden: (e) => gemeldet.push(e) });
  await bis(() => s.nachrichten.length === 1, 2000, 'Vollstand');
  assert.deepStrictEqual(JSON.parse(s.nachrichten[0]), VOLLSTAND);
  assert.strictEqual(typeof s.v.send, 'undefined');
  assert.strictEqual(typeof s.v.write, 'undefined');

  const lang = JSON.stringify({ printFileName: 'x'.repeat(70000) });
  const r = wsRahmen('{"layer":1}');
  f.roh(Buffer.concat([
    wsRahmen('ping', { op: 0x9 }),
    r.subarray(0, 1), // Rahmen über zwei Pakete verteilt
  ]));
  await warte(20);
  f.roh(Buffer.concat([
    r.subarray(1),
    wsRahmen(lang),
    wsRahmen('{"state":', { fin: false }), wsRahmen('ping', { op: 0x9 }), wsRahmen('1}', { op: 0x0 }),
    wsRahmen('{"layer":2}', { maske: [1, 2, 3, 4] }),
    wsRahmen('', { op: 0x8 }),
  ]));
  await bis(() => s.zu, 2000, 'Close');
  assert.deepStrictEqual(s.nachrichten.slice(1), ['{"layer":1}', lang, '{"state":1}', '{"layer":2}']);
  assert.strictEqual(s.zu, 'closed by the printer');
  assert.deepStrictEqual(s.fehler, []);
  await warte(50);
  const alles = f.alles();
  assert.match(alles, /^GET \/ HTTP\/1\.1\r\nHost: 127\.0\.0\.1:\d+\r\nUpgrade: websocket\r\n/);
  assert.ok(alles.endsWith('\r\n\r\n'), 'nach dem Aufbau kein einziges Byte mehr');
  assert.strictEqual(alles.indexOf('\r\n\r\n'), alles.length - 4);
  assert.strictEqual(gemeldet.length, 1);
  assert.match(gemeldet[0].ziel, /^ws:\/\/127\.0\.0\.1:\d+\/$/);
});

test('WebSocket: falsche Antworten, zu große Nachricht und ungültige Adressen', async (t) => {
  const abgelehnt = await fakeCreality(t, { antwort: () => 'HTTP/1.1 404 Not Found\r\n\r\n' });
  const a = verbindenUndSammeln(abgelehnt.port);
  await bis(() => a.zu, 2000, 'abgelehnt');
  assert.match(a.fehler[0], /refused \(HTTP\/1\.1 404/); // Log englisch

  const falsch = await fakeCreality(t, { antwort: () => 'HTTP/1.1 101 Switching Protocols\r\nSec-WebSocket-Accept: falsch\r\n\r\n' });
  const b = verbindenUndSammeln(falsch.port);
  await bis(() => b.zu, 2000, 'Accept');
  assert.match(b.fehler[0], /Accept does not match/);
  assert.strictEqual(b.offen, false);

  const gross = await fakeCreality(t);
  const c = verbindenUndSammeln(gross.port, { maxNachricht: 100 });
  await bis(() => c.zu, 2000, 'zu groß');
  assert.match(c.fehler[0], /too large/);

  for (const host of ['', 'a b', 'x/y', 'http://x', null, '1.2.3.4:80']) {
    assert.throws(() => crealityVerbinden(host), /invalid Creality address/, String(host));
  }
  assert.throws(() => crealityVerbinden('127.0.0.1', { port: 70000 }), /invalid port/);
});

// ---------------- Adapter ----------------

function warteAuf(adapter, bedingung, ms = 3000, text = 'Zustand') {
  return new Promise((resolve, reject) => {
    if (adapter.letzterZustand && bedingung(adapter.letzterZustand)) { resolve(adapter.letzterZustand); return; }
    const timer = setTimeout(() => {
      adapter.off('zustand', pruefen);
      reject(new Error(`Zeitüberschreitung: ${text}; zuletzt ${JSON.stringify(adapter.letzterZustand)}`));
    }, ms);
    function pruefen(z) {
      if (!bedingung(z)) return;
      clearTimeout(timer);
      adapter.off('zustand', pruefen);
      resolve(z);
    }
    adapter.on('zustand', pruefen);
  });
}

const SCHNELL = { backoffStartMs: 50, backoffMaxMs: 100, sammelMs: 10, taktMs: 30, pruefMs: 20, veraltetMs: 60000, stilleMs: 60000 };

function adapterFuer(t, f, optionen = {}) {
  const adapter = new CrealityAdapter({ id: 'e5m-1', host: '127.0.0.1' }, { optionen: { ...SCHNELL, port: f.port, ...optionen } });
  const log = { zustaende: [], fehler: [], ausgehend: [], roh: 0 };
  adapter.on('zustand', (z) => log.zustaende.push(z));
  adapter.on('fehler', (e) => log.fehler.push(e.message));
  adapter.on('ausgehend', (e) => log.ausgehend.push(e));
  adapter.on('roh', () => { log.roh += 1; });
  t.after(() => adapter.stop());
  return { adapter, log };
}

test('Adapter: Vollstand → sync, Druck, fertig, Ausfall und Rückkehr', { timeout: 15000 }, async (t) => {
  const f = await fakeCreality(t);
  const { adapter, log } = adapterFuer(t, f);
  adapter.start();
  let z = await warteAuf(adapter, (x) => x.online && x.sync, 3000, 'Vollstand');
  assert.strictEqual(z.status, 'bereit');

  f.senden({ state: 0 });
  f.senden({ printStartTime: 1772442292, printFileName: DRUCK.printFileName });
  f.senden({ deviceState: 1 });
  f.senden({ deviceState: 1, state: 1, withSelfTest: 0 });
  z = await warteAuf(adapter, (x) => x.status === 'vorbereiten', 2000, 'vorbereiten');
  assert.strictEqual(z.jobKennung.startZeit, 1772442292);
  assert.ok(!log.zustaende.some((x) => x.status === 'unbekannt'), 'Zwischenstand beim Start wird zusammengefasst');

  f.senden({ layer: 1, TotalLayer: 20, printProgress: 1, printLeftTime: 1700 });
  z = await warteAuf(adapter, (x) => x.status === 'druckt', 2000, 'druckt');
  assert.strictEqual(z.restMin, 28);
  for (let i = 0; i < 30; i += 1) f.senden({ nozzleTemp: String(235 + i / 100), curPosition: `X:${i} Y:0 Z:1` });
  f.senden({ printProgress: 100, state: 2, layer: 0, TotalLayer: 0 });
  z = await warteAuf(adapter, (x) => x.status === 'fertig', 2000, 'fertig');
  assert.strictEqual(z.prozent, 100);
  assert.ok(log.zustaende.length < 30, `gedrosselt: ${log.zustaende.length} Zustände für ${log.roh} Nachrichten`);

  await f.stoppen();
  z = await warteAuf(adapter, (x) => x.status === 'offline', 2000, 'offline');
  assert.match(z.hinweis, /nicht erreichbar/);
  assert.strictEqual(z.online, false);

  f.vollstand = { ...VOLLSTAND, state: 0 };
  await f.starten(f.port);
  z = await warteAuf(adapter, (x) => x.online && x.sync && x.status === 'bereit', 3000, 'zurück');
  assert.strictEqual(z.hinweis, undefined);
  assert.ok(log.ausgehend.length >= 2 && log.ausgehend.every((e) => e.inhalt.methode === 'GET'), 'nur Verbindungsaufbau');
});

test('Adapter: Funkstille → still neu verbinden ohne offline; druckt ohne Daten → veraltet', { timeout: 10000 }, async (t) => {
  const f = await fakeCreality(t);
  const { adapter, log } = adapterFuer(t, f, { stilleMs: 200 });
  adapter.start();
  await warteAuf(adapter, (x) => x.online && x.sync, 3000, 'Vollstand');
  await bis(() => f.verbindungen >= 3, 3000, 'zweimal neu verbunden');
  assert.ok(!log.zustaende.some((x) => x.status === 'offline'), 'Neuverbindung wegen Stille ist kein Ausfall');

  const g = await fakeCreality(t, { vollstand: { ...VOLLSTAND, ...DRUCK } });
  const b = adapterFuer(t, g, { veraltetMs: 150 });
  b.adapter.start();
  await warteAuf(b.adapter, (x) => x.status === 'druckt', 3000, 'druckt');
  const z = await warteAuf(b.adapter, (x) => x.veraltet === true, 3000, 'veraltet');
  assert.match(z.hinweis, /keine Daten/);
  g.senden({ nozzleTemp: '235.5' });
  const frisch = await warteAuf(b.adapter, (x) => !x.veraltet, 2000, 'wieder frisch');
  assert.strictEqual(frisch.status, 'druckt');
});

test('Adapter ohne IP: nicht eingerichtet, keine Verbindung', async (t) => {
  const adapter = new CrealityAdapter({ id: 'e5m-2', host: '' }, { optionen: SCHNELL });
  const ausgehend = [];
  adapter.on('ausgehend', (e) => ausgehend.push(e));
  t.after(() => adapter.stop());
  adapter.start();
  const z = await warteAuf(adapter, () => true, 1000, 'Zustand');
  assert.strictEqual(z.status, 'offline');
  assert.match(z.hinweis, /^Nicht eingerichtet: IP-Adresse fehlt$/);
  assert.deepStrictEqual(ausgehend, []);
});
