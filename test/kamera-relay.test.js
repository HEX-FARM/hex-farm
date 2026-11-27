const test = require('node:test');
const assert = require('node:assert');
const { EventEmitter } = require('events');
const { Relay, KameraFehler, GRENZE } = require('../src/kamera/relay');
const { erstellen } = require('../src/kamera');
const { kuenstlichesJpeg } = require('./helfer/fakeKamera6000');
const { stillesLog } = require('./helfer/testDb');

const warte = (ms) => new Promise((r) => setTimeout(r, ms));
async function bis(bedingung, maxMs = 2000, text = 'Bedingung') {
  const ende = Date.now() + maxMs;
  while (Date.now() < ende) {
    if (bedingung()) return;
    await warte(5);
  }
  assert.fail(`${text} nicht erreicht (${maxMs} ms)`);
}

const BILD = kuenstlichesJpeg(1);

// Test-Quelle: liefert alle intervallMs ein Bild; fehlerhaft = endet sofort mit Fehler
class FakeQuelle extends EventEmitter {
  constructor(modus, { intervallMs = 10, fehlerhaft = false } = {}) {
    super();
    this.modus = modus;
    this.intervallMs = intervallMs;
    this.fehlerhaft = fehlerhaft;
    this.gestartet = 0;
    this.gestoppt = false;
    this.timer = null;
  }

  start() {
    this.gestartet = Date.now();
    if (this.fehlerhaft) {
      setImmediate(() => {
        const e = new Error('Verbindung verweigert');
        this.emit('fehler', e);
        this.emit('ende', e);
      });
      return;
    }
    this.timer = setInterval(() => this.emit('bild', BILD), this.intervallMs);
  }

  stop() {
    this.gestoppt = true;
    clearInterval(this.timer);
    setImmediate(() => this.emit('ende', null));
  }

  laeuft() { return !!this.timer && !this.gestoppt; }
}

// Test-Response: write() liefert false, solange „langsam" gesetzt ist
class FakeRes extends EventEmitter {
  constructor({ langsam = false } = {}) {
    super();
    this.langsam = langsam;
    this.schreibvorgaenge = 0;
    this.daten = [];
    this.kopf = null;
    this.beendet = false;
    this.zerstoert = false;
  }

  writeHead(status, koepfe) { this.kopf = { status, koepfe }; }

  write(teil) {
    this.schreibvorgaenge += 1;
    this.daten.push(teil);
    return !this.langsam;
  }

  end() { this.beendet = true; this.emit('close'); }

  destroy() { this.zerstoert = true; this.emit('close'); }
}

const SCHNELL = {
  leaseMs: 150, pruefMs: 20, backoffMinMs: 30, backoffMaxMs: 120, sperreMs: 200, abwaertsMs: 60, mindestLaufMs: 50,
};

function testRelay(optionen = {}, quellOptionen = {}) {
  const quellen = [];
  const relay = new Relay({
    id: 'p2s-1',
    fabrik: (modus) => {
      const q = new FakeQuelle(modus, quellOptionen);
      quellen.push(q);
      return q;
    },
    modusWechsel: !!optionen.modusWechsel,
    log: stillesLog,
    optionen: { ...SCHNELL, ...optionen },
  });
  return { relay, quellen };
}

test('Relay: startet erst bei Bedarf, Lease-Ablauf stoppt die Quelle', async () => {
  const { relay, quellen } = testRelay();
  assert.strictEqual(quellen.length, 0, 'ohne Anfrage keine Verbindung');
  assert.ok(relay.anfordern());
  assert.strictEqual(quellen.length, 1);
  const bild = await relay.naechstesBild(1000);
  assert.ok(bild && bild.equals(BILD));
  assert.ok(relay.frischesBild());
  // weitere Anfragen: gleiche Quelle, Lease verlängert
  relay.anfordern();
  assert.strictEqual(quellen.length, 1);
  await bis(() => quellen[0].gestoppt, 1000, 'Quelle gestoppt');
  assert.ok(!relay.laeuft());
  assert.strictEqual(relay.pruefTimer, null, 'Prüf-Timer aufgeräumt');
  relay.stop();
});

test('Relay: MJPEG-Abonnent hält die Quelle über die Lease hinaus', async () => {
  const { relay, quellen } = testRelay();
  const res = new FakeRes();
  let kopf = false;
  relay.abonnieren(res, () => { kopf = true; });
  assert.ok(kopf);
  await warte(300); // > leaseMs
  assert.ok(relay.laeuft());
  assert.ok(!quellen[0].gestoppt);
  const text = Buffer.concat(res.daten).toString('latin1');
  assert.ok(text.includes(`--${GRENZE}\r\nContent-Type: image/jpeg\r\nContent-Length: ${BILD.length}\r\n\r\n`));
  res.emit('close'); // Browser schließt
  await bis(() => quellen[0].gestoppt, 1000, 'Quelle nach Abmeldung gestoppt');
  relay.stop();
});

test('Relay: freigeben beendet sofort und sperrt Neustarts', async () => {
  const { relay, quellen } = testRelay();
  const res = new FakeRes();
  relay.anfordern();
  relay.abonnieren(res);
  await relay.naechstesBild(1000);
  relay.freigeben();
  assert.ok(quellen[0].gestoppt, 'Quelle sofort gestoppt');
  assert.ok(res.beendet, 'Live-Zuschauer getrennt');
  assert.ok(relay.gesperrt);
  assert.strictEqual(relay.anfordern(), false);
  assert.throws(() => relay.abonnieren(new FakeRes()), (e) => e instanceof KameraFehler && e.status === 503 && /freigegeben/.test(e.message));
  await warte(60);
  assert.strictEqual(quellen.length, 1, 'kein Neustart während der Sperre');
  await bis(() => !relay.gesperrt, 1000, 'Sperre abgelaufen');
  assert.ok(relay.anfordern());
  assert.strictEqual(quellen.length, 2, 'nach der Sperre wieder möglich');
  relay.stop();
});

test('Relay: langsamer Client bremst schnellen nicht und puffert nicht unbegrenzt', async () => {
  const { relay } = testRelay({ leaseMs: 5000 });
  const schnell = new FakeRes();
  const langsam = new FakeRes({ langsam: true });
  relay.abonnieren(schnell);
  relay.abonnieren(langsam);
  await bis(() => schnell.schreibvorgaenge >= 10, 2000, '10 Bilder beim schnellen Client');
  assert.strictEqual(langsam.schreibvorgaenge, 1, 'langsamer Client bekommt bis schiene nichts');
  const [a] = [...relay.abonnenten].filter((x) => x.res === langsam);
  assert.ok(a.blockiert);
  assert.ok(a.verworfen > 0);
  // schiene → wieder beliefert
  langsam.langsam = false;
  langsam.emit('drain');
  await bis(() => langsam.schreibvorgaenge >= 3, 1000, 'langsamer Client nach schiene');
  relay.stop();
  assert.ok(schnell.beendet && langsam.beendet);
});

test('Relay: dauerhaft blockierter Client wird getrennt', async () => {
  const { relay } = testRelay({ leaseMs: 5000, blockiertMaxMs: 80 });
  const haengt = new FakeRes({ langsam: true });
  relay.abonnieren(haengt);
  await bis(() => haengt.zerstoert, 1000, 'blockierter Client getrennt');
  assert.strictEqual(relay.abonnenten.size, 0);
  relay.stop();
});

test('Relay: Quellfehler → Neuverbindung mit wachsendem Backoff', async () => {
  const { relay, quellen } = testRelay({ leaseMs: 5000 }, { fehlerhaft: true });
  // geplante Wartezeiten mitschreiben – echte Abstände schwanken unter Last (Timer feuern verspätet)
  const geplant = [];
  const planen = relay.neustartPlanen.bind(relay);
  relay.neustartPlanen = () => { if (!relay.neustartTimer && !relay.gestoppt) geplant.push(relay.backoff); planen(); };
  relay.anfordern();
  const erstes = await relay.naechstesBild(1000);
  assert.strictEqual(erstes, null, 'Fehler beendet das Warten sofort mit null');
  await bis(() => quellen.length >= 4, 5000, '4 Versuche');
  assert.deepStrictEqual(geplant.slice(0, 3), [30, 60, 120], 'Backoff verdoppelt sich bis zur Obergrenze');
  const abstaende = quellen.slice(1, 4).map((q, i) => q.gestartet - quellen[i].gestartet);
  // ein Timer feuert nie (nennenswert) zu früh – nur später
  abstaende.forEach((a, i) => assert.ok(a >= geplant[i] - 2, `Abstand ${i + 1}: ${a} ms < geplant ${geplant[i]} ms`));
  assert.ok(relay.letzterFehler.includes('verweigert'));
  relay.stop();
  const anzahl = quellen.length;
  await warte(300);
  assert.strictEqual(quellen.length, anzahl, 'nach stop() keine weiteren Versuche');
});

test('Relay: Live-Zuschauer schaltet auf „live", danach zurück auf „standbild"', async () => {
  const { relay, quellen } = testRelay({ modusWechsel: true, leaseMs: 2000 });
  relay.anfordern();
  assert.strictEqual(quellen[0].modus, 'standbild');
  const res = new FakeRes();
  relay.abonnieren(res);
  await bis(() => quellen.length === 2, 1000, 'Neustart im Live-Modus');
  assert.ok(quellen[0].gestoppt);
  assert.strictEqual(quellen[1].modus, 'live');
  await bis(() => res.schreibvorgaenge >= 2, 1000, 'Live-Bilder');
  res.emit('close');
  await bis(() => quellen.length === 3, 1000, 'zurück auf Standbild');
  assert.strictEqual(quellen[2].modus, 'standbild');
  assert.ok(quellen[1].gestoppt);
  relay.stop();
});

// ---- Dienst: Parallel-Limit und Quellenwahl ----

const GENUTZT = 60; // genutztMs in den Dienst-Tests

function testDienst({ max = 2, drucker, sim = false, config = {}, relay = {}, zustaende = null, quellOptionen = () => ({}) } = {}) {
  const liste = drucker || [
    { id: 'a', name: 'A', kamera: 'sim' }, { id: 'b', name: 'B', kamera: 'sim' },
    { id: 'c', name: 'C', kamera: 'sim' }, { id: 'd', name: 'D', kamera: 'sim' }, { id: 'k', name: 'Ohne', kamera: 'keine' },
  ];
  const quellen = [];
  const ctx = {
    manager: { drucker: new Map(liste.map((d) => [d.id, d])), zustaende: zustaende || new Map() },
    config: { KAMERA_MAX_PARALLEL: max, SIM_ALLE: sim, codeFuer: () => '', FFMPEG: 'ffmpeg', ...config },
    log: stillesLog,
  };
  const k = erstellen(ctx, {
    relayOptionen: { ...SCHNELL, leaseMs: 5000, genutztMs: GENUTZT, ...relay },
    quelleFabrik: (d, modus, art) => {
      const q = new FakeQuelle(modus, quellOptionen(d));
      q.drucker = d.id;
      q.art = art;
      quellen.push(q);
      return q;
    },
  });
  return { k, quellen, ctx };
}

const laufendIn = (k) => k.status().relays.filter((r) => r.laeuft).map((r) => r.id).sort();

test('Dienst: Standbild verdrängt keine Kamera, die gerade angesehen wird – erst nach genutztMs', async () => {
  const { k } = testDienst({ max: 1 });
  assert.ok(await k.bild('a'));
  // a wurde eben angefragt → b muss warten (kein Abschießen im 10-s-Takt der Übersicht)
  await assert.rejects(k.bild('b'), (e) => e instanceof KameraFehler && e.status === 503 && /^Kamera belegt/.test(e.message));
  assert.deepStrictEqual(laufendIn(k), ['a']);
  assert.match(k.grund('b'), /^Kamera belegt/, 'grund() nennt die Abweisung');
  const zeile = k.status().relays.find((r) => r.id === 'b');
  assert.match(zeile.abweisung, /^Kamera belegt/);
  // a fragt niemand mehr an → b bekommt den Platz
  await warte(GENUTZT + 15);
  assert.ok(await k.bild('b'));
  assert.deepStrictEqual(laufendIn(k), ['b']);
  k.stop();
});

test('Dienst: Grenze je Topf – Port-6000-Kameras zählen nicht gegen KAMERA_MAX_PARALLEL', async () => {
  const drucker = [
    { id: 'p1', name: 'P1', kamera: 'rtsps', host: '192.0.2.1' }, { id: 'p2', name: 'P2', kamera: 'rtsps', host: '192.0.2.2' },
    { id: 'x1', name: 'X1', kamera: 'bambu6000', host: '192.0.2.3' }, { id: 'x2', name: 'X2', kamera: 'bambu6000', host: '192.0.2.4' },
    { id: 'x3', name: 'X3', kamera: 'bambu6000', host: '192.0.2.5' },
  ];
  const { k, quellen } = testDienst({ max: 1, drucker, config: { KAMERA_MAX_6000: 2, codeFuer: () => '12345678' } });
  assert.ok(await k.bild('p1'));
  assert.ok(await k.bild('x1'), 'Port 6000 hat eigene Plätze');
  assert.ok(await k.bild('x2'));
  await assert.rejects(k.bild('p2'), (e) => e.status === 503, 'ffmpeg-Topf voll');
  await assert.rejects(k.bild('x3'), (e) => e.status === 503, 'Port-6000-Topf voll');
  const s = k.status();
  assert.deepStrictEqual([s.max, s.aktiv, s.max6000, s.aktiv6000], [1, 1, 2, 2]);
  assert.deepStrictEqual(Object.fromEntries(s.relays.map((r) => [r.id, r.topf])),
    { p1: 'ffmpeg', p2: 'ffmpeg', x1: 'port6000', x2: 'port6000', x3: 'port6000' });
  assert.deepStrictEqual(quellen.map((q) => q.art).sort(), ['bambu6000', 'bambu6000', 'rtsps']);
  k.stop();
});

test('Dienst: Live darf eine Standbild-Kamera verdrängen, aber keine mit Live-Zuschauer', async () => {
  const { k } = testDienst({ max: 2 });
  assert.ok(await k.bild('a'));
  await warte(5);
  assert.ok(await k.bild('b'));
  assert.deepStrictEqual(laufendIn(k), ['a', 'b']);
  // Live für c: a (am längsten unbenutzt, ohne Zuschauer) weicht, obwohl eben noch angefragt
  const rc = new FakeRes();
  k.live('c', null, rc);
  assert.strictEqual(rc.kopf.status, 200);
  assert.match(rc.kopf.koepfe['Content-Type'], /^multipart\/x-mixed-replace; boundary=/);
  assert.deepStrictEqual(laufendIn(k), ['b', 'c']);
  // zweites Live für d: b weicht; danach sind beide Plätze mit Live-Zuschauern belegt
  const rd = new FakeRes();
  k.live('d', null, rd);
  assert.deepStrictEqual(laufendIn(k), ['c', 'd']);
  assert.throws(() => k.live('a', null, new FakeRes()), (e) => e.status === 503 && /Zu viele Kameras/.test(e.message));
  // a hat noch ein frisches Bild → kommt aus dem Speicher; b ohne Bild im Speicher → abgelehnt
  assert.ok(await k.bild('a'), 'a aus dem Speicher');
  await assert.rejects(k.bild('k'), (e) => e.status === 404, 'ohne Kamera 404');
  // c-Zuschauer geht → nach genutztMs darf c für ein Standbild weichen
  rc.emit('close');
  await warte(GENUTZT + 15);
  assert.ok(await k.bild('b'));
  assert.deepStrictEqual(laufendIn(k), ['b', 'd']);
  k.stop();
  assert.ok(rd.beendet, 'stop() trennt Live-Zuschauer');
  assert.deepStrictEqual(laufendIn(k), []);
});

test('Dienst: am Limit wird ein frisches Standbild aus dem Speicher geliefert statt zu verdrängen', async () => {
  const { k, quellen } = testDienst({ max: 1 });
  const a1 = await k.bild('a');
  await warte(GENUTZT + 15);
  assert.ok(await k.bild('b'), 'b verdrängt das nicht mehr angesehene a');
  assert.deepStrictEqual(laufendIn(k), ['b']);
  const anzahl = quellen.length;
  const a2 = await k.bild('a');
  assert.ok(a2 && a2.equals(a1), 'a kommt aus dem Speicher');
  assert.deepStrictEqual(laufendIn(k), ['b'], 'b läuft weiter');
  assert.strictEqual(quellen.length, anzahl, 'keine neue Verbindung');
  k.stop();
});

test('Dienst: frisch gestartete Quelle ohne Bild wird nicht sofort verdrängt', async () => {
  const { k } = testDienst({ max: 1 });
  const ra = k.relayFuer('a');
  // Quelle von a liefert (noch) kein Bild
  ra.fabrik = () => new FakeQuelle('standbild', { intervallMs: 100000 });
  ra.anfordern();
  assert.throws(() => k.relayFuer('b').anfordern(), (e) => e.status === 503);
  await warte(Math.max(SCHNELL.mindestLaufMs, GENUTZT) + 15);
  assert.ok(k.relayFuer('b').anfordern(), 'nach Mindestlaufzeit und ohne Anfrage darf a weichen');
  assert.ok(!ra.laeuft());
  k.stop();
});

test('Dienst: offline Drucker – eingebaute Kamera startet nicht, externe URL-Kamera schon', async () => {
  const drucker = [
    { id: 'p1', name: 'P1', kamera: 'rtsps', host: '192.0.2.1' },
    { id: 'u1', name: 'U1', kamera: 'url', kamera_url: 'http://192.0.2.9/cam.mjpg' },
  ];
  const zustaende = new Map([['p1', { online: false, status: 'offline' }], ['u1', { online: false, status: 'manuell' }]]);
  const { k, quellen } = testDienst({ drucker, zustaende, config: { codeFuer: () => '12345678' } });
  await assert.rejects(k.bild('p1'), (e) => e.status === 503 && e.message === 'Drucker offline – Kamera nicht verfügbar');
  assert.throws(() => k.live('p1', null, new FakeRes()), (e) => e.status === 503 && /offline/.test(e.message));
  assert.strictEqual(k.grund('p1'), 'Drucker offline – Kamera nicht verfügbar');
  assert.strictEqual(quellen.length, 0, 'keine Verbindung zu einem offline Drucker');
  assert.ok(await k.bild('u1'), 'externe Kamera unabhängig vom Drucker');
  // wieder online → startet; geht der Drucker während des Laufs offline, läuft die Kamera weiter
  zustaende.set('p1', { online: true, status: 'bereit' });
  assert.ok(await k.bild('p1'));
  zustaende.set('p1', { online: false, status: 'offline' });
  assert.ok(await k.bild('p1'), 'laufende Verbindung bleibt');
  k.stop();
});

test('Dienst: grund() nennt Konfigurationsfehler und startet nichts', async () => {
  const drucker = [
    { id: 'p1', name: 'P1', kamera: 'rtsps', host: '' }, { id: 'e1', name: 'E1', kamera: 'keine' },
    { id: 's1', name: 'S1', kamera: 'sim' },
  ];
  const { k, quellen } = testDienst({ drucker });
  assert.strictEqual(k.grund('gibtsnicht'), 'Unbekannter Drucker');
  assert.strictEqual(k.grund('e1'), 'Keine Kamera eingerichtet');
  assert.match(k.grund('p1'), /Adresse \(host\) fehlt/);
  assert.strictEqual(k.grund('s1'), 'Kein Kamerabild');
  assert.strictEqual(quellen.length, 0);
  assert.strictEqual(k.status().relays.length, 0, 'kein Relay angelegt');
  k.stop();
});

test('Dienst: Quellenwahl, 404 ohne Kamera, 503 bei fehlender Konfiguration', async () => {
  const drucker = [
    { id: 'p2s-1', name: 'P2S-1', kamera: 'rtsps', host: '' },
    { id: 'p2s-2', name: 'P2S-2', kamera: 'rtsps', host: '192.0.2.10' },
    { id: 'a1-1', name: 'A1', kamera: 'bambu6000', host: '192.0.2.11' },
    { id: 'u-1', name: 'URL', kamera: 'url', kamera_url: 'file:///etc/passwd' },
    { id: 'e5m-1', name: 'Ender', kamera: 'keine' },
  ];
  const { k } = testDienst({ drucker });
  assert.throws(() => k.relayFuer('gibtsnicht'), (e) => e.status === 404);
  assert.throws(() => k.relayFuer('e5m-1'), (e) => e.status === 404);
  assert.throws(() => k.relayFuer('../../etc'), (e) => e.status === 404);
  assert.throws(() => k.relayFuer('p2s-1'), (e) => e.status === 503 && /Adresse/.test(e.message));
  assert.throws(() => k.relayFuer('p2s-2'), (e) => e.status === 503 && /Zugangscode fehlt \(DRUCKER_P2S_2_CODE\)|Zugangscode fehlt/.test(e.message));
  assert.throws(() => k.relayFuer('u-1'), (e) => e.status === 503 && /kamera_url/.test(e.message));
  assert.throws(() => k.freigeben('e5m-1'), (e) => e.status === 404);
  k.stop();

  // SIM_ALLE: alle Drucker mit Kamera → sim (ohne Host/Code), „keine" bleibt 404
  const sim = testDienst({ drucker, sim: true });
  assert.ok(await sim.k.bild('p2s-1'));
  assert.strictEqual(sim.quellen[0].art, 'sim');
  assert.throws(() => sim.k.relayFuer('e5m-1'), (e) => e.status === 404);
  sim.k.stop();
});

test('Dienst: Relay wird neu angelegt, wenn sich die Kamera-Einstellung ändert', async () => {
  const drucker = [{ id: 'x', name: 'X', kamera: 'sim' }];
  const { k, ctx, quellen } = testDienst({ drucker });
  const r1 = k.relayFuer('x');
  await k.bild('x');
  ctx.manager.drucker.set('x', { id: 'x', name: 'X', kamera: 'url', kamera_url: 'http://192.0.2.5/cam.mjpg' });
  const r2 = k.relayFuer('x');
  assert.notStrictEqual(r1, r2);
  assert.ok(quellen[0].gestoppt, 'alte Quelle beendet');
  k.stop();
});

test('Dienst: Backoff bleibt bei Standbild-Anfragen mit Live-Zuschauer, ein neuer Live-Zuschauer versucht sofort', async () => {
  const drucker = [{ id: 'a', name: 'A', kamera: 'sim' }];
  const { k, quellen } = testDienst({ drucker, relay: { backoffMinMs: 300, backoffMaxMs: 300 }, quellOptionen: () => ({ fehlerhaft: true }) });
  const r = k.relayFuer('a');
  k.live('a', null, new FakeRes()); // Quelle scheitert sofort → Neustart in 300 ms geplant
  await bis(() => r.neustartTimer, 1000, 'Neustart geplant');
  const vorher = quellen.length;
  for (let i = 0; i < 5; i += 1) {
    r.anfordern(); // so fragt die Übersicht an, während jemand live zusieht
    await warte(10);
  }
  assert.strictEqual(quellen.length, vorher, 'Standbild-Anfragen starten nicht vor Ablauf des Backoffs');
  assert.ok(r.neustartTimer, 'Neustart bleibt geplant');
  k.live('a', null, new FakeRes());
  assert.strictEqual(quellen.length, vorher + 1, 'ein neuer Zuschauer wartet nicht auf den Backoff');
  k.stop();
});

test('Dienst: eine Abweisung gilt nicht mehr, sobald die Kamera Platz bekommt', async () => {
  const { k } = testDienst({ max: 1 });
  assert.ok(await k.bild('a'));
  await assert.rejects(k.bild('b'), (e) => e.status === 503);
  assert.match(k.grund('b'), /^Kamera belegt/);
  await warte(GENUTZT + 15);
  assert.ok(await k.bild('b'));
  assert.ok(!/^Kamera belegt/.test(k.grund('b')));
  assert.strictEqual(k.status().relays.find((x) => x.id === 'b').abweisung, null);
  k.stop();
});

test('Dienst: Neustart nach einem Quellfehler verbindet nicht zu einem inzwischen offline Drucker', async () => {
  const drucker = [{ id: 'p1', name: 'P1', kamera: 'rtsps', host: '192.0.2.1' }];
  const zustaende = new Map([['p1', { online: true, status: 'druckt' }]]);
  const { k, quellen } = testDienst({ drucker, zustaende, config: { codeFuer: () => '12345678' }, quellOptionen: () => ({ fehlerhaft: true }) });
  const r = k.relayFuer('p1');
  r.anfordern(); // Quelle scheitert → Neustart geplant
  await bis(() => r.neustartTimer, 1000, 'Neustart geplant');
  zustaende.set('p1', { online: false, status: 'offline' });
  const vorher = quellen.length;
  await warte(SCHNELL.backoffMaxMs * 3);
  assert.strictEqual(quellen.length, vorher, 'kein neuer Verbindungsversuch');
  assert.strictEqual(r.letzterFehler, 'Drucker offline – Kamera nicht verfügbar');
  k.stop();
});

test('Dienst: eingebaute Bambu-Kamera an einem anderen Drucker ist ein Konfigurationsfehler', () => {
  const drucker = [{ id: 'e5m-2', name: 'Ender', adapter: 'creality', kamera: 'rtsps', host: '192.0.2.33' }];
  const { k, quellen } = testDienst({ drucker, config: { codeFuer: () => '12345678' } });
  assert.throws(() => k.relayFuer('e5m-2'), (e) => e.status === 503 && /nur bei Bambu-Druckern/.test(e.message));
  assert.match(k.grund('e5m-2'), /nur bei Bambu-Druckern/);
  assert.strictEqual(quellen.length, 0);
  k.stop();
});
