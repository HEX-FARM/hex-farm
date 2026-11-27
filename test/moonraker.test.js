const test = require('node:test');
const assert = require('node:assert');
const http = require('http');
const MoonrakerAdapter = require('../src/drucker/adapter/moonraker');
const { moonrakerGet, moonrakerAnfrage, ERLAUBTE_MOONRAKER_PFADE } = require('../src/drucker/nurLesen');
const { adapterKlasse } = require('../src/drucker/manager');

const { moonrakerNormalisieren } = MoonrakerAdapter;
const warte = (ms) => new Promise((r) => setTimeout(r, ms));

function druckStatus(ueber = {}) {
  return {
    print_stats: {
      state: 'printing', filename: 'Schiene_XL_Dose.gcode', print_duration: 3000, total_duration: 3100,
      filament_used: 1234.5, message: '', info: { current_layer: 40, total_layer: 160 }, ...(ueber.print_stats || {}),
    },
    virtual_sdcard: { progress: 0.25, is_active: true, file_position: 1000, ...(ueber.virtual_sdcard || {}) },
    display_status: { progress: 0.24, message: null, ...(ueber.display_status || {}) },
    extruder: { temperature: 239.8, target: 240, ...(ueber.extruder || {}) },
    heater_bed: { temperature: 79.5, target: 80, ...(ueber.heater_bed || {}) },
  };
}

// Kleiner falscher Moonraker-Server auf 127.0.0.1
async function fakeMoonraker(t) {
  const f = {
    anfragen: [],
    status: druckStatus(),
    jobs: [{ job_id: '0000A1', filename: 'Schiene_XL_Dose.gcode', status: 'in_progress', start_time: 1727600000.75 }],
    fehlerCode: null,
    server: null,
    port: 0,
  };
  const antworten = (res, code, daten) => {
    res.writeHead(code, { 'content-type': 'application/json' });
    res.end(JSON.stringify(daten));
  };
  f.starten = (port = 0) => new Promise((r) => {
    f.server = http.createServer((req, res) => {
      f.anfragen.push({ methode: req.method, url: req.url });
      const url = new URL(req.url, 'http://x');
      if (f.fehlerCode) return antworten(res, f.fehlerCode, { error: { code: f.fehlerCode, message: 'Klippy Host not connected' } });
      if (req.method !== 'GET') return antworten(res, 405, { error: { message: 'nein' } });
      if (url.pathname === '/printer/objects/query') return antworten(res, 200, { result: { eventtime: 1, status: f.status } });
      if (url.pathname === '/server/history/list') return antworten(res, 200, { result: { count: f.jobs.length, jobs: f.jobs.slice(0, 1) } });
      if (url.pathname === '/printer/info') return antworten(res, 200, { result: { state: 'ready' } });
      return antworten(res, 404, { error: { message: 'unbekannt' } });
    });
    f.server.listen(port, '127.0.0.1', () => { f.port = f.server.address().port; r(f); });
  });
  f.stoppen = () => new Promise((r) => {
    if (!f.server) { r(); return; }
    f.server.closeAllConnections();
    f.server.close(() => r());
    f.server = null;
  });
  await f.starten();
  t.after(() => f.stoppen());
  return f;
}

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

// ---------------- reine Abbildung ----------------

test('Klipper-Status → Normalform', () => {
  const erwartet = { printing: 'druckt', paused: 'pause', complete: 'fertig', error: 'fehler', standby: 'bereit', cancelled: 'bereit', startup: 'unbekannt' };
  for (const [state, status] of Object.entries(erwartet)) {
    const z = moonrakerNormalisieren({ status: druckStatus({ print_stats: { state } }) }, { id: 'e5m-1' });
    assert.strictEqual(z.status, status, state);
    assert.strictEqual(z.rohStatus, state);
  }
  const z = moonrakerNormalisieren({ status: druckStatus() }, { id: 'e5m-1', zeit: 7 });
  assert.strictEqual(z.id, 'e5m-1');
  assert.strictEqual(z.zeit, 7);
  assert.strictEqual(z.prozent, 25);
  assert.strictEqual(z.restMin, 150, '3000 s bei 25 % → gesamt 12000 s, Rest 9000 s = 150 min');
  assert.strictEqual(z.datei, 'Schiene_XL_Dose.gcode');
  assert.strictEqual(z.filamentMm, 1234.5);
  assert.strictEqual(z.schicht, 40);
  assert.strictEqual(z.schichtenGesamt, 160);
  assert.deepStrictEqual(z.temp, { duese: 239.8, dueseZiel: 240, bett: 79.5, bettZiel: 80, kammer: null });
  assert.deepStrictEqual(z.slots, [{ slot: 'ext', material: null, farbe: null, restProzent: null, rfid: null, aktiv: true }]);
  assert.deepStrictEqual(z.fehler, []);
  assert.deepStrictEqual(z.jobKennung, { startZeit: null, taskId: null, moonrakerJobId: null });
});

test('Fortschritt: display_status als Rückfall, fertig = 100 %, bereit ohne Prozent', () => {
  const rueckfall = moonrakerNormalisieren({ status: { ...druckStatus(), virtual_sdcard: {} } });
  assert.strictEqual(rueckfall.prozent, 24);
  const fertig = moonrakerNormalisieren({ status: druckStatus({ print_stats: { state: 'complete' }, virtual_sdcard: { progress: 0 } }) });
  assert.strictEqual(fertig.prozent, 100);
  assert.strictEqual(fertig.restMin, 0);
  const bereit = moonrakerNormalisieren({ status: druckStatus({ print_stats: { state: 'standby' } }) });
  assert.strictEqual(bereit.prozent, null);
  assert.strictEqual(bereit.restMin, null);
  assert.strictEqual(bereit.slots[0].aktiv, false);
  const fehler = moonrakerNormalisieren({ status: druckStatus({ print_stats: { state: 'error', message: 'MCU shutdown' } }) });
  assert.deepStrictEqual(fehler.fehler, [{ code: 'KLIPPER', text: 'MCU shutdown' }]);
  const offline = moonrakerNormalisieren({ status: druckStatus() }, { online: false });
  assert.strictEqual(offline.status, 'offline');
});

test('Kaputte Antworten werfen nicht', () => {
  for (const a of [undefined, null, 5, 'x', [], {}, { status: null }, { status: { print_stats: 'x', virtual_sdcard: [], extruder: 5 } }]) {
    const z = moonrakerNormalisieren(a, { id: 'x' });
    assert.strictEqual(z.status, 'unbekannt');
    assert.strictEqual(z.prozent, null);
  }
});

test('Manager lädt den Moonraker-Adapter unter dem Namen „moonraker"', () => {
  assert.strictEqual(adapterKlasse('moonraker'), MoonrakerAdapter);
});

// ---------------- GET-Wrapper gegen den falschen Server ----------------

test('GET-Wrapper: erlaubte Pfade gehen, POST und fremde Pfade erreichen den Server nie', async (t) => {
  const f = await fakeMoonraker(t);
  const basis = `http://127.0.0.1:${f.port}`;
  const gemeldet = [];
  const r = await moonrakerGet(basis, '/printer/objects/query?print_stats', { melden: (e) => gemeldet.push(e) });
  assert.strictEqual(r.status.print_stats.state, 'printing', 'Hülle { result } wird entfernt');
  assert.strictEqual(gemeldet.length, 1);
  assert.match(gemeldet[0].ziel, /^GET \/printer\/objects\/query\?print_stats$/);
  assert.strictEqual(f.anfragen.length, 1);

  await assert.rejects(moonrakerAnfrage(basis, '/printer/info', { methode: 'POST' }), /nicht erlaubt/);
  await assert.rejects(moonrakerGet(basis, '/printer/gcode/script?script=FIRMWARE_RESTART'), /nicht erlaubt/);
  await assert.rejects(moonrakerGet(basis, '/printer/print/cancel'), /nicht erlaubt/);
  await assert.rejects(moonrakerGet(basis, '/machine/reboot'), /nicht erlaubt/);
  await assert.rejects(moonrakerGet(basis, '/printer/info/../print/cancel'), /nicht erlaubt/);
  assert.strictEqual(f.anfragen.length, 1, 'abgelehnte Anfragen wurden nicht gesendet');

  f.fehlerCode = 503;
  await assert.rejects(moonrakerGet(basis, '/printer/info'), (e) => e.status === 503);
  assert.ok(f.anfragen.every((a) => a.methode === 'GET'));
});

// ---------------- Adapter gegen den falschen Server ----------------

function neuerAdapter(f, optionen = {}) {
  return new MoonrakerAdapter(
    { id: 'e5m-1', name: 'Ender-5 Max', modell: 'ENDER5MAX', adapter: 'moonraker', host: '127.0.0.1' },
    { config: {}, log: { log() {}, warn() {}, error() {} }, optionen: { port: f.port, intervallMs: 30, backoffStartMs: 40, backoffMaxMs: 160, timeoutMs: 500, jobSucheMs: 0, ...optionen } },
  );
}

test('Adapter: Druck mit Job-Kennung, fertig, neuer Druck derselben Datei, Ausfall und Rückkehr', { timeout: 15000 }, async (t) => {
  const f = await fakeMoonraker(t);
  const a = neuerAdapter(f);
  const ausgehend = [];
  const fehler = [];
  a.on('ausgehend', (e) => ausgehend.push(e));
  a.on('fehler', (e) => fehler.push(e));
  t.after(() => a.stop());
  a.start();

  const druckt = await warteAuf(a, (z) => z.status === 'druckt');
  assert.strictEqual(druckt.online, true);
  assert.strictEqual(druckt.sync, true);
  assert.deepStrictEqual(druckt.jobKennung, { startZeit: 1727600000, taskId: null, moonrakerJobId: '0000A1' });
  assert.strictEqual(druckt.prozent, 25);

  // fertig: Kennung bleibt
  f.status = druckStatus({ print_stats: { state: 'complete' }, virtual_sdcard: { progress: 1 } });
  f.jobs[0] = { ...f.jobs[0], status: 'completed' };
  const fertig = await warteAuf(a, (z) => z.status === 'fertig');
  assert.strictEqual(fertig.jobKennung.moonrakerJobId, '0000A1');
  assert.strictEqual(fertig.prozent, 100);

  // gleiche Datei erneut gedruckt → neue Job-ID
  f.jobs.unshift({ job_id: '0000A2', filename: 'Schiene_XL_Dose.gcode', status: 'in_progress', start_time: 1727700000 });
  f.status = druckStatus({ virtual_sdcard: { progress: 0.01 } });
  const neu = await warteAuf(a, (z) => z.status === 'druckt');
  assert.strictEqual(neu.jobKennung.moonrakerJobId, '0000A2');
  assert.strictEqual(neu.jobKennung.startZeit, 1727700000);

  // Ausfall → offline mit Hinweis, letzter Stand bleibt
  const port = f.port;
  await f.stoppen();
  const offline = await warteAuf(a, (z) => !z.online);
  assert.strictEqual(offline.status, 'offline');
  assert.strictEqual(offline.sync, false);
  assert.strictEqual(offline.datei, 'Schiene_XL_Dose.gcode');
  assert.match(offline.hinweis, /nicht erreichbar/);
  await warte(400);
  assert.strictEqual(a.backoff, 160, 'Backoff wächst bis zum Maximum');
  const fehlerVorher = fehler.length;
  await warte(300);
  assert.strictEqual(fehler.length, fehlerVorher, 'gleicher Fehler wird nicht bei jedem Versuch gemeldet');

  // Klipper nicht bereit (HTTP 503): weiterhin offline, anderer Hinweis
  f.fehlerCode = 503;
  await f.starten(port);
  const klipper = await warteAuf(a, (z) => /HTTP 503/.test(z.hinweis || ''));
  assert.strictEqual(klipper.online, false);

  // Rückkehr
  f.fehlerCode = null;
  const wieder = await warteAuf(a, (z) => z.online && z.status === 'druckt');
  assert.strictEqual(wieder.hinweis, undefined);
  assert.strictEqual(a.backoff, 40);

  // Nur lesen: alle Anfragen GET auf erlaubte Pfade
  assert.ok(f.anfragen.length > 5);
  for (const anfrage of f.anfragen) {
    assert.strictEqual(anfrage.methode, 'GET');
    assert.ok(ERLAUBTE_MOONRAKER_PFADE.includes(new URL(anfrage.url, 'http://x').pathname), anfrage.url);
  }
  // 'ausgehend' je Pfad einmal pro Verbindung, nicht bei jedem 30-ms-Abruf
  const zahlQuery = ausgehend.filter((e) => e.ziel.startsWith('GET /printer/objects/query')).length;
  assert.ok(zahlQuery >= 2 && zahlQuery <= 4, `Status-Abfragen gemeldet: ${zahlQuery}`);
});

test('Adapter ohne IP: nicht eingerichtet, keine Anfragen', async (t) => {
  const f = await fakeMoonraker(t);
  const a = new MoonrakerAdapter({ id: 'e5m-1', host: '' }, { optionen: { port: f.port } });
  const z = await new Promise((r) => { a.once('zustand', r); a.start(); });
  a.stop();
  assert.strictEqual(z.online, false);
  assert.strictEqual(z.status, 'offline');
  assert.strictEqual(z.hinweis, 'Nicht eingerichtet: IP-Adresse fehlt');
  await warte(50);
  assert.strictEqual(f.anfragen.length, 0);
});
