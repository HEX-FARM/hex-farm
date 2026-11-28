const test = require('node:test');
const assert = require('node:assert');
const util = require('util');
const BambuAdapter = require('../src/drucker/adapter/bambu');
const { adapterKlasse } = require('../src/drucker/manager');
const { FakeBambu, szenarioLesen, warte } = require('./helfer/fakeBambu');

const { istVollstaendig, fuerGesamtstand, verbindungsHinweis, zuTief, TLS_OPTIONEN } = BambuAdapter;
const CODE = 'LanCode8';
const VOLL = szenarioLesen('voll-und-delta.jsonl')[0].msg;
const envName = (id, feld) => `DRUCKER_${String(id).toUpperCase().replace(/[^A-Z0-9]/g, '_')}_${feld}`;

// Log, das alles mitschreibt (für „Code nie im Log")
function merkLog() {
  const zeilen = [];
  const f = (...a) => zeilen.push(a.map(String).join(' '));
  return { zeilen, log: f, info: f, warn: f, error: f };
}

async function aufbau(t, { fake: fakeOpt = {}, config = {}, optionen = {}, code = CODE, drucker = {} } = {}) {
  const fake = await new FakeBambu({ seriennummer: 'SNTEST0001', code: CODE, vollstand: VOLL, ...fakeOpt }).starten();
  const log = merkLog();
  const adapter = new BambuAdapter(
    { id: 'p2s-1', name: 'P2S-1', modell: 'P2S', adapter: 'bambu', host: '127.0.0.1', seriennummer: fake.seriennummer, ...drucker },
    {
      config: { PUSHALL_MIN: 5, envName, ...config },
      code,
      log,
      optionen: { port: fake.port, backoffStartMs: 50, backoffMaxMs: 200, pruefMs: 20, verbindenTimeoutMs: 2000, ...optionen },
    },
  );
  const zustaende = [];
  const ausgehend = [];
  const roh = [];
  const fehler = [];
  adapter.on('zustand', (z) => zustaende.push(z));
  adapter.on('ausgehend', (e) => ausgehend.push(e));
  adapter.on('roh', (m) => roh.push(m));
  adapter.on('fehler', (e) => fehler.push(e));
  t.after(async () => {
    adapter.stop();
    await fake.stoppen();
  });
  return { fake, adapter, zustaende, ausgehend, roh, fehler, log };
}

// wartet, bis ein (neuer oder schon letzter) Zustand die Bedingung erfüllt
function warteAuf(adapter, bedingung, ms = 4000, text = 'Zustand') {
  return new Promise((resolve, reject) => {
    if (adapter.letzterZustand && bedingung(adapter.letzterZustand)) { resolve(adapter.letzterZustand); return; }
    const timer = setTimeout(() => {
      adapter.off('zustand', pruefen);
      reject(new Error(`Zeitüberschreitung beim Warten auf ${text}; zuletzt: ${JSON.stringify(adapter.letzterZustand && {
        online: adapter.letzterZustand.online, sync: adapter.letzterZustand.sync, status: adapter.letzterZustand.status, hinweis: adapter.letzterZustand.hinweis })}`));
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

async function bisWahr(fn, ms = 3000) {
  const ende = Date.now() + ms;
  while (Date.now() < ende) {
    if (fn()) return true;
    await warte(20);
  }
  return false;
}

const pushalls = (fake) => fake.empfangen.filter((e) => e.topic === fake.requestTopic && e.msg && e.msg.pushing && e.msg.pushing.command === 'pushall');

// ---------------- reine Funktionen ----------------

test('Vollstand-Erkennung (istVollstaendig)', () => {
  assert.strictEqual(istVollstaendig(VOLL), true, 'P1/A1-Vollstand mit msg 0');
  const ohneMsg = { print: { ...VOLL.print } };
  delete ohneMsg.print.msg;
  assert.strictEqual(istVollstaendig(ohneMsg), true, 'ohne msg: Kernfelder + viele Felder');
  assert.strictEqual(istVollstaendig({ print: { ...VOLL.print, msg: 1 } }), true, 'viele Felder trotz msg 1');
  // Delta bei Statuswechsel: gcode_state + mc_percent, aber wenige Felder
  const wechsel = szenarioLesen('druck-normal.jsonl')[1].msg;
  assert.ok(wechsel.print.gcode_state && 'mc_percent' in wechsel.print);
  assert.strictEqual(istVollstaendig(wechsel), false);
  assert.strictEqual(istVollstaendig({ print: { command: 'push_status', msg: 1, bed_temper: 30 } }), false);
  assert.strictEqual(istVollstaendig({ print: { command: 'push_status', msg: 0 } }), true);
  assert.strictEqual(istVollstaendig({ print: { ...VOLL.print, command: 'project_file' } }), false);
  assert.strictEqual(istVollstaendig({ info: { command: 'get_version' } }), false);
  for (const x of [null, undefined, 5, 'x', [], {}, { print: null }, { print: [] }]) assert.strictEqual(istVollstaendig(x), false);
});

test('Nur Statusmeldungen gehen in den Gesamtstand', () => {
  assert.deepStrictEqual(fuerGesamtstand({ print: { command: 'gcode_line', param: 'G28' } }), {});
  assert.deepStrictEqual(fuerGesamtstand({ print: { command: 'push_status', a: 1 } }), { print: { command: 'push_status', a: 1 } });
  assert.deepStrictEqual(fuerGesamtstand({ info: { command: 'get_version' } }), { info: { command: 'get_version' } });
});

test('Manager lädt den Bambu-Adapter unter dem Namen „bambu"', () => {
  assert.strictEqual(adapterKlasse('bambu'), BambuAdapter);
});

// ---------------- gegen den falschen Drucker ----------------

test('Verbindet sich, meldet online, schickt pushall, sync nach Vollstand', { timeout: 10000 }, async (t) => {
  const { fake, adapter, zustaende, ausgehend, roh } = await aufbau(t);
  adapter.start();
  const z = await warteAuf(adapter, (x) => x.online && x.sync, 4000, 'online+sync');
  assert.strictEqual(z.status, 'bereit');
  assert.strictEqual(z.id, 'p2s-1');
  assert.deepStrictEqual(z.slots.map((s) => s.slot), ['A1', 'A2', 'A3', 'A4', 'ext']);
  assert.ok(zustaende.some((x) => x.online && !x.sync), 'erst online ohne sync');
  assert.strictEqual(fake.verbindungen, 1);
  assert.strictEqual(pushalls(fake).length, 1);
  assert.strictEqual(ausgehend.length, 1);
  assert.strictEqual(ausgehend[0].ziel, 'device/SNTEST0001/request');
  assert.strictEqual(ausgehend[0].inhalt.pushing.command, 'pushall');
  assert.ok(roh.length >= 1 && roh[0].print.command === 'push_status');
  assert.strictEqual(z.hinweis, undefined);
});

test('sync bleibt false, bis ein Vollstand kommt – Deltas allein reichen nicht', { timeout: 10000 }, async (t) => {
  const { fake, adapter } = await aufbau(t);
  fake.pushallAntworten = false;
  adapter.start();
  await warteAuf(adapter, (x) => x.online, 4000, 'online');
  await warte(50);
  await fake.abspielen(szenarioLesen('druck-normal.jsonl').slice(1, 4));
  const z = await warteAuf(adapter, (x) => x.status === 'druckt');
  assert.strictEqual(z.sync, false);
  await fake.senden(VOLL);
  const voll = await warteAuf(adapter, (x) => x.sync);
  assert.strictEqual(voll.online, true);
});

test('Delta-Merge Ende-zu-Ende: normaler Druck bis FINISH', { timeout: 10000 }, async (t) => {
  const { fake, adapter, roh } = await aufbau(t);
  adapter.start();
  await warteAuf(adapter, (x) => x.sync);
  const statusFolge = [];
  adapter.on('zustand', (z) => { if (statusFolge[statusFolge.length - 1] !== z.status) statusFolge.push(z.status); });
  const zeilen = szenarioLesen('druck-normal.jsonl');
  await fake.abspielen(zeilen.slice(1));
  const z = await warteAuf(adapter, (x) => x.status === 'fertig' && x.temp.duese === 60.2);
  assert.deepStrictEqual(statusFolge, ['bereit', 'vorbereiten', 'druckt', 'fertig'].slice(statusFolge[0] === 'bereit' ? 0 : 1));
  assert.strictEqual(z.datei, 'Schiene_1x_PETG');
  assert.strictEqual(z.prozent, 100);
  assert.strictEqual(z.schicht, 200);
  assert.strictEqual(z.jobKennung.startZeit, 1727600000);
  // Felder aus dem Vollstand bleiben erhalten, obwohl kein Delta sie enthält
  assert.strictEqual(z.slots.length, 5);
  assert.strictEqual(z.slots.find((s) => s.slot === 'A1').restProzent, 75);
  assert.strictEqual(z.slots.find((s) => s.slot === 'A2').rfid, '7B11C0DE00AA4F3E9C2D1E0F9A8B7C6D');
  assert.strictEqual(z.temp.bett, 45);
  assert.strictEqual(roh.length, zeilen.length, 'ein roh-Ereignis je Nachricht (Vollstand + Deltas)');
});

test('Fremde Befehls-Echos verändern den Stand nicht; info wird übernommen', { timeout: 10000 }, async (t) => {
  const { fake, adapter } = await aufbau(t);
  adapter.start();
  await warteAuf(adapter, (x) => x.sync);
  await fake.abspielen('voll-und-delta.jsonl');
  await warte(100);
  assert.strictEqual(adapter.roh.print.param, undefined);
  assert.strictEqual(adapter.roh.print.command, 'push_status');
  assert.strictEqual(adapter.roh.info.module[0].sw_ver, '01.08.02.00');
  assert.strictEqual(adapter.roh.info.module[0].sn, 'SNTEST0001', 'Platzhalter SERIAL wird beim Abspielen ersetzt');
  assert.deepStrictEqual(adapter.letzterZustand.fehler, []);
});

test('Neuverbindung nach Broker-Neustart: offline → online → erneut pushall und sync', { timeout: 10000 }, async (t) => {
  const { fake, adapter, zustaende } = await aufbau(t);
  adapter.start();
  await warteAuf(adapter, (x) => x.online && x.sync);
  await fake.abspielen(szenarioLesen('druck-normal.jsonl').slice(1, 5));
  await warteAuf(adapter, (x) => x.status === 'druckt');
  const neustart = fake.neustarten(150);
  const offline = await warteAuf(adapter, (x) => !x.online, 4000, 'offline');
  assert.strictEqual(offline.status, 'offline');
  assert.strictEqual(offline.sync, false);
  assert.strictEqual(offline.datei, 'Schiene_1x_PETG', 'letzter Stand bleibt sichtbar');
  assert.ok(offline.hinweis);
  await neustart;
  const wieder = await warteAuf(adapter, (x) => x.online && x.sync, 5000, 'wieder online+sync');
  assert.strictEqual(fake.verbindungen, 2, 'genau eine Neuverbindung');
  assert.strictEqual(pushalls(fake).length, 2, 'nach der Neuverbindung erneut pushall');
  assert.strictEqual(wieder.hinweis, undefined);
  const i = zustaende.indexOf(offline);
  assert.ok(zustaende.slice(i).some((z) => z.online && !z.sync), 'nach Neuverbindung zuerst sync=false');
});

test('Falscher Zugangscode: offline mit Hinweis, Code taucht nirgends auf', { timeout: 10000 }, async (t) => {
  const falsch = 'FalschX9';
  const { fake, adapter, zustaende, fehler, log } = await aufbau(t, { code: falsch });
  adapter.start();
  const z = await warteAuf(adapter, (x) => /Zugangscode/.test(x.hinweis || ''), 4000, 'Hinweis Zugangscode');
  assert.strictEqual(z.online, false);
  assert.strictEqual(z.status, 'offline');
  await warte(400); // einige Neuversuche mit Backoff
  assert.ok(fake.abgelehnt >= 2, 'versucht es erneut');
  assert.strictEqual(fake.verbindungen, 0);
  assert.ok(fehler.length >= 1 && fehler.length <= 3, `Fehler nicht bei jedem Versuch wiederholen (${fehler.length})`);
  const alles = JSON.stringify(zustaende) + fehler.map((e) => e.message).join('|') + log.zeilen.join('|');
  assert.ok(!alles.includes(falsch), 'Zugangscode darf nie in Zustand, Fehlern oder Log stehen');
  assert.ok(!alles.includes(CODE));
  // eigene Felder des Adapters (ohne den mqtt-Client, der ihn für die Anmeldung braucht)
  const eigene = Object.entries(adapter).filter(([k]) => k !== 'client' && !k.startsWith('_'));
  assert.ok(!util.inspect(eigene, { depth: 3 }).includes(falsch), 'Code nicht als sichtbares Feld');
});

test('Nicht eingerichtet: kein Verbindungsversuch, Hinweis auf der Kachel', { timeout: 10000 }, async (t) => {
  const { fake, adapter } = await aufbau(t, { code: '' });
  adapter.start();
  const z = await warteAuf(adapter, (x) => Boolean(x.hinweis));
  assert.strictEqual(z.online, false);
  assert.strictEqual(z.status, 'offline');
  assert.match(z.hinweis, /^Nicht eingerichtet: Zugangscode fehlt \(DRUCKER_P2S_1_CODE\)$/);
  await warte(100);
  assert.strictEqual(fake.verbindungen + fake.abgelehnt, 0);

  const ohneHost = new BambuAdapter({ id: 'a1-1', host: '', seriennummer: '' }, { config: {}, code: 'x' });
  const z2 = await new Promise((r) => { ohneHost.once('zustand', r); ohneHost.start(); });
  ohneHost.stop();
  assert.strictEqual(z2.hinweis, 'Nicht eingerichtet: IP-Adresse fehlt, Seriennummer fehlt');
});

test('Veraltet: druckt, aber keine Nachrichten mehr → veraltet:true, online bleibt', { timeout: 10000 }, async (t) => {
  const { fake, adapter } = await aufbau(t, { optionen: { veraltetMs: 150 } });
  adapter.start();
  await warteAuf(adapter, (x) => x.sync);
  await fake.abspielen(szenarioLesen('druck-normal.jsonl').slice(1, 4));
  await warteAuf(adapter, (x) => x.status === 'druckt');
  const alt = await warteAuf(adapter, (x) => x.veraltet === true, 2000, 'veraltet');
  assert.strictEqual(alt.online, true);
  assert.strictEqual(alt.status, 'druckt');
  assert.match(alt.hinweis, /keine Daten/);
  await fake.senden({ print: { command: 'push_status', msg: 1, mc_percent: 2 } });
  const frisch = await warteAuf(adapter, (x) => x.prozent === 2);
  assert.strictEqual(frisch.veraltet, undefined);
  assert.strictEqual(frisch.hinweis, undefined);
});

test('Periodisches pushall höchstens alle PUSHALL_MIN Minuten', { timeout: 10000 }, async (t) => {
  // Untergrenze 10 min nur für diesen Test abgeschaltet
  const { fake, adapter } = await aufbau(t, { config: { PUSHALL_MIN: 0.005 }, optionen: { pushallMinMs: 0 } }); // 300 ms
  adapter.start();
  await warteAuf(adapter, (x) => x.sync);
  await warte(1100);
  const zeiten = pushalls(fake).map((e) => e.zeit);
  assert.ok(zeiten.length >= 3 && zeiten.length <= 5, `Anzahl ${zeiten.length}`);
  for (let i = 1; i < zeiten.length; i += 1) assert.ok(zeiten[i] - zeiten[i - 1] >= 280, `Abstand ${zeiten[i] - zeiten[i - 1]} ms`);
});

test('PUSHALL_MIN wird auf mindestens 10 Minuten angehoben', () => {
  const abstand = (min) => new BambuAdapter({ id: 'x' }, { config: { PUSHALL_MIN: min } }).pushallAbstandMs();
  assert.strictEqual(abstand(1), 10 * 60000, '1 min → 10 min');
  assert.strictEqual(abstand(5), 10 * 60000);
  assert.strictEqual(abstand(10), 10 * 60000);
  assert.strictEqual(abstand(15), 15 * 60000);
  assert.strictEqual(abstand(0), 0, '0 = nur beim Verbinden');
  assert.strictEqual(abstand(undefined), 0);
  assert.strictEqual(abstand('abc'), 0);
});

test('PUSHALL_MIN 0: pushall nur beim Verbinden', { timeout: 10000 }, async (t) => {
  const { fake, adapter } = await aufbau(t, { config: { PUSHALL_MIN: 0 } });
  adapter.start();
  await warteAuf(adapter, (x) => x.sync);
  await warte(300);
  assert.strictEqual(pushalls(fake).length, 1);
});

test('NUR-LESEN-BEWEIS: ganzer Ablauf schickt nur pushall (ggf. get_version)', { timeout: 20000 }, async (t) => {
  const { fake, adapter, ausgehend } = await aufbau(t, {
    config: { PUSHALL_MIN: 0.004 }, optionen: { veraltetMs: 100, pushallMinMs: 0 },
  });
  adapter.start();
  await warteAuf(adapter, (x) => x.sync);
  for (const datei of [
    'voll-und-delta.jsonl', 'druck-normal.jsonl', 'abbruch.jsonl', 'p2s-vir-slot.jsonl', 'a2l-normal.jsonl',
    'a1-vt-tray.jsonl', 'abbruch-spaet.jsonl', 'runout.jsonl', 'nachdruck-taskid-0.jsonl', 'rolle-wechsel.jsonl',
    'rolle-entfernt.jsonl',
  ]) {
    await fake.abspielen(datei);
  }
  await warte(300); // periodische pushalls, veraltet-Prüfung
  await fake.neustarten(100);
  await warteAuf(adapter, (x) => x.online && x.sync, 5000, 'nach Neustart');
  await fake.abspielen('abbruch.jsonl');
  const z = await warteAuf(adapter, (x) => x.status === 'fehler');
  assert.deepStrictEqual(z.fehler.map((f) => f.code), ['0300_400C']);
  await warte(300);

  const arten = fake.anfrageArten();
  const erlaubt = [new Set(['pushing.pushall']), new Set(['pushing.pushall', 'info.get_version'])];
  assert.ok(erlaubt.some((e) => e.size === arten.size && [...e].every((a) => arten.has(a))), `gesendet: ${[...arten].join(', ')}`);
  assert.ok(fake.empfangen.every((e) => e.topic === fake.requestTopic), 'nie auf andere Topics veröffentlicht');
  assert.ok(pushalls(fake).length >= 1);
  // jede gesendete Nachricht wurde auch als 'ausgehend' gemeldet
  assert.ok(ausgehend.length >= fake.empfangen.length);
  assert.ok(ausgehend.every((e) => e.ziel === fake.requestTopic && Object.keys(e.inhalt).length === 1));
});

test('Drucker nicht erreichbar: offline mit Hinweis, Backoff-Neuversuche ohne Fehlerflut', { timeout: 10000 }, async (t) => {
  const { fake, adapter, fehler } = await aufbau(t);
  await fake.stoppen(); // Port ist frei, niemand hört zu
  adapter.start();
  const z = await warteAuf(adapter, (x) => /nicht erreichbar/.test(x.hinweis || ''), 4000, 'Hinweis nicht erreichbar');
  assert.strictEqual(z.online, false);
  assert.strictEqual(z.status, 'offline');
  await warte(500);
  assert.strictEqual(fehler.length, 1, 'gleicher Fehler wird nur einmal gemeldet');
  assert.ok(adapter.backoff > 50 && adapter.backoff <= 200, `Backoff wächst bis zum Maximum (${adapter.backoff})`);
  await fake.starten(fake.port); // kommt zurück
  await warteAuf(adapter, (x) => x.online && x.sync, 4000, 'online nach Rückkehr');
  assert.strictEqual(adapter.backoff, 50, 'Backoff nach Erfolg zurückgesetzt');
});

// ---------------- v0.2: P2S-Anbindung ----------------

test('TLS: Adapter verlangt TLS 1.2 (P2S beantwortet kein TLS 1.3), auch wenn der Server 1.3 kann', { timeout: 10000 }, async (t) => {
  assert.deepStrictEqual({ ...TLS_OPTIONEN }, { minVersion: 'TLSv1.2', maxVersion: 'TLSv1.2', rejectUnauthorized: false });
  const { fake, adapter } = await aufbau(t);
  adapter.start();
  await warteAuf(adapter, (x) => x.online && x.sync);
  // TLS baut seit 0.10.1 der eigene Strom (tlsPin.js) – geprüft wird, was wirklich ausgehandelt wurde
  assert.ok(fake.protokolle.length >= 1);
  assert.ok(fake.protokolle.every((p) => p === 'TLSv1.2'), `ausgehandelt: ${fake.protokolle.join(', ')}`);
});

test('Hinweis bei MQTT-Code 4/5 nennt beide Ursachen', () => {
  const text = 'Zugangscode abgelehnt – Code falsch oder Drucker aus/neu mit dem Konto verbunden';
  assert.strictEqual(verbindungsHinweis({ code: 5 }), text);
  assert.strictEqual(verbindungsHinweis({ code: 4 }), text);
  assert.match(verbindungsHinweis({ code: 'ECONNREFUSED' }), /nicht erreichbar/);
});

test('Funkstille: erst nachfragen (pushall), dann neu verbinden – mit wachsendem Abstand; veraltet bis zur ersten Nachricht',
  { timeout: 15000 }, async (t) => {
    const { fake, adapter, zustaende, fehler } = await aufbau(t, {
      optionen: { nachfrageMs: 150, stilleNeuMs: 600, stilleNeuMaxMs: 5000, backoffStartMs: 50 },
    });
    const pushalls = () => fake.empfangen.filter((e) => e.topic === fake.requestTopic && e.msg && e.msg.pushing).length;
    adapter.start();
    await warteAuf(adapter, (x) => x.online && x.sync);
    fake.pushallAntworten = false; // Drucker bleibt stumm
    const vorher = pushalls();
    const alt = await warteAuf(adapter, (x) => x.veraltet === true, 3000, 'veraltet');
    assert.match(alt.hinweis, /keine Daten/);
    await bisWahr(() => pushalls() > vorher, 2000);
    assert.strictEqual(fake.verbindungen, 1, 'nach der Nachfrage noch keine Neuverbindung');
    await bisWahr(() => fake.verbindungen >= 2, 5000);
    assert.ok(fehler.some((e) => /no data/.test(e.message)));
    assert.ok(adapter.stilleFaktor >= 2, 'nächste Funkstille wartet länger');
    const i = zustaende.indexOf(alt);
    assert.ok(zustaende.slice(i).filter((z) => z.online).every((z) => z.veraltet), 'wieder online, aber stumm → weiter veraltet');
    await bisWahr(() => adapter.abonniert === true, 3000); // erst nach dem Abonnieren kommt die Nachricht an
    await fake.senden(VOLL);
    const frisch = await warteAuf(adapter, (x) => x.online && x.sync && !x.veraltet, 3000, 'frisch');
    assert.strictEqual(frisch.hinweis, undefined);
    assert.strictEqual(adapter.stilleFaktor, 1, 'Nachricht setzt den Abstand zurück');
  });

test('Funkstille-Wächter greift nicht, solange Nachrichten kommen', { timeout: 10000 }, async (t) => {
  const { fake, adapter } = await aufbau(t, { optionen: { stilleNeuMs: 300 } });
  adapter.start();
  await warteAuf(adapter, (x) => x.online && x.sync);
  for (let i = 0; i < 8; i += 1) {
    await fake.senden({ print: { command: 'push_status', msg: 1, mc_percent: i } });
    await warte(100);
  }
  assert.strictEqual(fake.verbindungen, 1);
  assert.strictEqual(adapter.letzterZustand.veraltet, undefined);
});

test('S7: kaputtes, tief verschachteltes JSON und werfende Zuhörer bringen den Adapter nicht zum Absturz', { timeout: 10000 }, async (t) => {
  const { fake, adapter, fehler } = await aufbau(t);
  adapter.start();
  await warteAuf(adapter, (x) => x.online && x.sync);
  const n = 100000;
  await fake.sendenRoh(`{"print":${'{"a":'.repeat(n)}1${'}'.repeat(n)}}`);
  await fake.sendenRoh('{kein json');
  await fake.sendenRoh(`{"print":{"command":"push_status","msg":1,"x":${'['.repeat(5000)}${']'.repeat(5000)}}}`);
  let wurf = true;
  adapter.on('zustand', () => { if (wurf) { wurf = false; throw new Error('Zuhörer kaputt'); } });
  await fake.senden({ print: { command: 'push_status', msg: 1, mc_percent: 7 } });
  await fake.senden({ print: { command: 'push_status', msg: 1, mc_percent: 8 } });
  const z = await warteAuf(adapter, (x) => x.prozent === 8, 3000, 'weiter verarbeitet');
  assert.strictEqual(z.online, true);
  assert.ok(fehler.some((e) => /nested too deeply/.test(e.message)), fehler.map((e) => e.message).join(' | '));
  assert.ok(fehler.some((e) => /not JSON/.test(e.message)));
  assert.ok(fehler.some((e) => /Zuhörer kaputt/.test(e.message)));
  assert.ok(zuTief(JSON.parse(`${'['.repeat(70)}${']'.repeat(70)}`)));
  assert.ok(!zuTief(VOLL), 'echte Nachrichten sind flach genug');
  assert.strictEqual(fake.verbindungen, 1);
});

test('P2S ohne AMS Ende-zu-Ende: vir_slot als ext, snow aktiv, task_id, getrimmter Name, Kammer aus ctc', { timeout: 10000 }, async (t) => {
  const zeilen = szenarioLesen('p2s-vir-slot.jsonl');
  const { fake, adapter } = await aufbau(t, { fake: { vollstand: zeilen[0].msg } });
  adapter.start();
  const leer = await warteAuf(adapter, (x) => x.sync);
  assert.strictEqual(leer.status, 'bereit');
  assert.deepStrictEqual(leer.slots, [{ slot: 'ext', material: null, farbe: null, restProzent: null, rfid: null, aktiv: true }]);
  await fake.abspielen(zeilen.slice(1, 5));
  const z = await warteAuf(adapter, (x) => x.status === 'druckt' && x.prozent === 25);
  assert.strictEqual(z.datei, 'Schiene_1x_PETG', 'Leerzeichen am Ende entfernt');
  assert.deepStrictEqual(z.jobKennung, { startZeit: null, taskId: '6456', moonrakerJobId: null });
  assert.strictEqual(z.temp.kammer, 38);
  assert.strictEqual(z.temp.duese, 250);
  assert.strictEqual(z.slots.length, 1);
  assert.strictEqual(z.slots[0].aktiv, true);
  // Merge über id: snow bleibt nach Temperatur-Deltas erhalten
  assert.strictEqual(adapter.roh.print.device.extruder.info[0].snow, 0xff00);
  assert.strictEqual(adapter.roh.print.vir_slot[0].id, '255');
});
