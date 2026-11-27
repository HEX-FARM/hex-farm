// Abkühlen vor dem Abnehmen (0.7.1): Schätzung nach Newton, „kalt" ab der Grenze, ruhige Uhrzeit,
// gemessene Dauer je Drucker, Einstellungen, Karte und die Meldung „Platte abnehmen" erst, wenn das Bett kalt ist
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');
const { EventEmitter } = require('events');
const abkuehlen = require('../src/abkuehlen');
const pushDienst = require('../src/push');
const webpush = require('../src/push/webpush');
const { kachel } = require('../src/web/kachel');
const { leererZustand } = require('../src/drucker/normalform');
const { einstellung } = require('../src/db');
const { testDb, stillesLog } = require('./helfer/testDb');

const MIN = 60000;
const T = Date.UTC(2026, 9, 30, 10, 0); // 11:00 in Berlin

const Z = (status, bett, extra = {}) => ({
  ...leererZustand('p2s-1'), online: true, sync: true, status, datei: 'x.3mf',
  temp: { duese: 30, dueseZiel: 0, bett, bettZiel: status === 'druckt' ? 70 : 0, kammer: 26, ...(extra.temp || {}) },
  ...extra, ...(extra.temp ? { temp: { duese: 30, dueseZiel: 0, bett, bettZiel: status === 'druckt' ? 70 : 0, kammer: 26, ...extra.temp } } : {}),
});

// Umgebung: Manager-Attrappe (Rohzustand, Anzeige wie manager.anzeigeZustand), Dienst mit Testuhr
function umgebung({ db = testDb() } = {}) {
  const u = { db, jetzt: T, leer: new Set() };
  const roh = new Map();
  const zeile = (id) => db.prepare('SELECT * FROM drucker WHERE id = ?').get(id);
  u.manager = new EventEmitter();
  u.manager.anzeigeZustand = (id) => {
    const z = roh.get(id);
    if (!z) return z;
    if (z.status === 'fertig' && zeile(id).printflow) return { ...z, status: 'bereit' };
    return z.status === 'fertig' && u.leer.has(id) ? { ...z, status: 'bereit' } : z;
  };
  u.manager.eintrag = (id) => ({ drucker: zeile(id), zustand: u.manager.anzeigeZustand(id) });
  u.senden = (id, z) => {
    const alt = roh.get(id) || leererZustand(id);
    roh.set(id, z);
    u.manager.emit('zustand', zeile(id), z, alt);
  };
  u.platteLeer = (id) => { u.leer.add(id); u.manager.emit('zustand', zeile(id), roh.get(id), roh.get(id)); };
  u.dienst = abkuehlen.erstellen({ db, manager: u.manager, log: stillesLog, uhr: () => u.jetzt });
  // Abkühlen: alle 30 s ein Wert nach Newton (Umgebung 22 °C, τ 15 min) ab 70 °C
  u.abkuehlenBis = (id, bisMin, { kammer = 26, umgebung: um = 22, tau = 15, start = 70, ab = u.jetzt } = {}) => {
    while (u.jetzt - ab < bisMin * MIN) {
      u.jetzt += 30000;
      const t = (u.jetzt - ab) / MIN;
      u.senden(id, Z('fertig', um + (start - um) * Math.exp(-t / tau), { temp: { kammer } }));
    }
  };
  return u;
}

test('Newton: zwei Messpunkte → Zeitpunkt der Grenze', () => {
  const t0 = T;
  const p1 = { t: t0, bett: 70 };
  const p2 = { t: t0 + 5 * MIN, bett: 60 };
  // τ = 5 / ln(48/38) ≈ 21,4 min, von 60 auf 35 °C: τ · ln(38/13) ≈ 22,96 min
  const erwartet = t0 + 5 * MIN + (5 * MIN / Math.log(48 / 38)) * Math.log(38 / 13);
  assert.ok(Math.abs(abkuehlen.schaetzen(p1, p2, 22, 35) - erwartet) < 1000);
  assert.strictEqual(abkuehlen.schaetzen(p1, { t: t0 + 30000, bett: 69 }, 22, 35), null, 'zu kurz und zu wenig Abfall');
  assert.strictEqual(abkuehlen.schaetzen(p1, p2, 36, 35), null, 'Umgebung über der Grenze: nie kalt');
  assert.strictEqual(abkuehlen.median([18, 25, 20]), 20);
  assert.strictEqual(abkuehlen.median([]), null);
});

test('Druck fertig: kühlt ab mit ruhiger Uhrzeit, wird kalt, die Dauer wird gemessen; Platte ist leer → vorbei', () => {
  const u = umgebung();
  u.senden('p2s-1', Z('druckt', 70));
  u.jetzt += MIN;
  const ende = u.jetzt;
  u.senden('p2s-1', Z('fertig', 70));
  let s = u.dienst.stand('p2s-1');
  assert.deepStrictEqual([s.kalt, s.abUm, s.heizt, s.grenze, s.meistMin], [false, null, false, 35, null], 'noch keine Schätzung');
  assert.ok(!('tuerAuf' in s), 'kein Tür-Hinweis');
  u.abkuehlenBis('p2s-1', 4, { ab: ende });
  s = u.dienst.stand('p2s-1');
  // τ 15 min, Umgebung 22 °C (Kammer 26 °C als Umgebung → etwas später): 70 → 35 °C nach ≈ 20–24 min
  assert.ok(s.abUm % (5 * MIN) === 0, 'auf 5 min gerastert');
  assert.ok(s.abUm >= ende + 20 * MIN && s.abUm <= ende + 30 * MIN, `ab ca. ${(s.abUm - ende) / MIN} min`);
  // ruhig: weitere Messpunkte verschieben die gerasterte Uhrzeit nicht hin und her
  const uhrzeiten = new Set();
  for (let i = 0; i < 20; i += 1) {
    u.abkuehlenBis('p2s-1', 4 + (i + 1) * 0.5, { ab: ende });
    uhrzeiten.add(u.dienst.stand('p2s-1').abUm);
  }
  assert.ok(uhrzeiten.size <= 2, `höchstens ein Sprung (${uhrzeiten.size})`);
  u.abkuehlenBis('p2s-1', 40, { ab: ende });
  s = u.dienst.stand('p2s-1');
  assert.deepStrictEqual([s.kalt, s.abUm], [true, null]);
  assert.ok(s.bett <= 35);
  const [grenze, dauer] = String(einstellung(u.db, 'abkuehlzeiten:p2s-1')).split(':').map(Number);
  assert.strictEqual(grenze, 35, 'je Grenze gespeichert');
  assert.ok(dauer >= 19 && dauer <= 26, `gemessen ${dauer} min`);
  assert.strictEqual(u.dienst.stand('p2s-1').meistMin, dauer);
  u.platteLeer('p2s-1');
  assert.strictEqual(u.dienst.stand('p2s-1'), null, 'Platte ist leer → nichts mehr anzeigen');
  u.dienst.stop();
});

test('Kammer zu warm für eine Schätzung → übliche Dauer, sonst keine Uhrzeit; Bett heizt noch → keine Schätzung; PrintFlow nur nach Abbruch', () => {
  const u = umgebung();
  u.senden('p2s-1', Z('druckt', 70));
  u.jetzt += MIN;
  const ende = u.jetzt;
  // Kammer 34 °C: zu nah an der Grenze, ohne Verlauf keine Uhrzeit – auch nach Minuten mit fallendem Bett
  u.abkuehlenBis('p2s-1', 6, { ab: ende, kammer: 34, umgebung: 34 });
  assert.deepStrictEqual([u.dienst.stand('p2s-1').kalt, u.dienst.stand('p2s-1').abUm], [false, null]);
  // mit Verlauf (meist 40 min): Druckende + 40 min
  require('../src/db').einstellungSetzen(u.db, 'abkuehlzeiten:p2s-1', '35:40');
  const u2 = umgebung({ db: u.db });
  u2.senden('p2s-1', Z('druckt', 70));
  u2.jetzt += MIN;
  u2.senden('p2s-1', Z('fertig', 69, { temp: { kammer: 34 } }));
  assert.strictEqual(u2.dienst.stand('p2s-1').abUm, Math.ceil((u2.jetzt + 40 * MIN) / (5 * MIN)) * 5 * MIN, 'Druckende + übliche Dauer, gerastert');
  u2.dienst.stop();
  // Bett hält sein Ziel (manche Drucker heizen nach dem Druck weiter) → keine Messpunkte, Karte „noch beheizt"
  u.jetzt += MIN;
  u.senden('p2s-1', Z('fertig', 70, { temp: { bettZiel: 70 } }));
  u.jetzt += 5 * MIN;
  u.senden('p2s-1', Z('fertig', 70, { temp: { bettZiel: 70 } }));
  assert.deepStrictEqual([u.dienst.stand('p2s-1').abUm, u.dienst.stand('p2s-1').heizt], [null, true]);
  // PrintFlow wechselt die Platte selbst
  u.senden('a1-1', { ...Z('druckt', 65), id: 'a1-1' });
  u.senden('a1-1', { ...Z('fertig', 65), id: 'a1-1' });
  assert.strictEqual(u.dienst.stand('a1-1'), null);
  u.dienst.stop();
});

test('Nach einem App-Neustart mitten im Abkühlen: Beginn aus dem Protokoll, gemessen wird nicht; übliche Dauer als Schätzung', () => {
  const u = umgebung();
  u.db.prepare("INSERT INTO job (drucker_id, fingerabdruck, datei, start, ende, ergebnis) VALUES ('p2s-1', 'f', 'x', ?, ?, 'fertig')")
    .run(T - 70 * MIN, T - 10 * MIN);
  require('../src/db').einstellungSetzen(u.db, 'abkuehlzeiten:p2s-1', '35:20,35:24,35:22,40:9');
  u.senden('p2s-1', Z('fertig', 45)); // alt: leerer Zustand (offline) – kein beobachteter Übergang
  const s = u.dienst.stand('p2s-1');
  assert.deepStrictEqual([s.seit, s.meistMin], [T - 10 * MIN, 22], 'nur Messungen bei 35 °C zählen');
  assert.strictEqual(s.abUm, T + 15 * MIN, 'Ende + übliche 22 min, auf 5 min aufgerundet');
  u.abkuehlenBis('p2s-1', 30, { start: 45, tau: 8 });
  assert.strictEqual(u.dienst.stand('p2s-1').kalt, true);
  assert.strictEqual(einstellung(u.db, 'abkuehlzeiten:p2s-1'), '35:20,35:24,35:22,40:9', 'nicht beobachtet → nichts gemessen');
  u.dienst.stop();
});

// Kartenstände eines Abkühlens mit ganzzahligen, verrauschten Werten → [{ t, karte, kalt }]
function kartenstaende({ kammerVon, kammerBis, bettBis = null, tau = 12, minuten = 50, saat = 7 }) {
  const u = umgebung();
  u.senden('p2s-1', Z('druckt', 70, { temp: { kammer: kammerVon } }));
  u.jetzt += MIN;
  const ende = u.jetzt;
  let s0 = saat;
  const rauschen = () => { s0 = (s0 * 16807) % 2147483647; return (s0 / 2147483647 - 0.5) * 0.8; };
  const wechsel = [];
  for (let s = 0; s <= minuten * 60; s += 5) {
    u.jetzt = ende + s * 1000;
    const t = s / 60;
    const kammer = Math.round(kammerBis + (kammerVon - kammerBis) * Math.exp(-t / 20) + rauschen());
    const ziel = bettBis ?? kammer;
    const bett = Math.round(ziel + (70 - ziel) * Math.exp(-t / tau) + rauschen());
    u.senden('p2s-1', Z('fertig', bett, { temp: { kammer } }));
    const st = u.dienst.stand('p2s-1');
    const karte = JSON.stringify([st.kalt, st.heizt, st.abUm]);
    if (!wechsel.length || wechsel[wechsel.length - 1].karte !== karte) wechsel.push({ t: u.jetzt, karte, kalt: st.kalt });
  }
  u.dienst.stop();
  return wechsel;
}

function ruhig(wechsel) {
  assert.ok(wechsel.length <= 10, `${wechsel.length} Kartenstände`);
  for (let i = 1; i < wechsel.length; i += 1) {
    if (wechsel[i].kalt) continue; // „Kalt" darf jederzeit kommen – einmal
    assert.ok(wechsel[i].t - wechsel[i - 1].t >= 5 * MIN - 5000, `Wechsel ${i} nach ${(wechsel[i].t - wechsel[i - 1].t) / 1000} s`);
  }
}

test('Ruhig trotz Rauschen: ganzzahlige, verrauschte Werte – höchstens ein Wechsel je 5 min', () => {
  const normal = kartenstaende({ kammerVon: 36, kammerBis: 24 });
  assert.ok(normal[normal.length - 1].kalt, 'am Ende kalt');
  ruhig(normal);
  // Kammer pendelt um die Schwelle der Schätzung (Grenze − 3) und das Bett läuft knapp über der Grenze aus
  ruhig(kartenstaende({ kammerVon: 34, kammerBis: 32, bettBis: 36, tau: 15, minuten: 60, saat: 11 }));
  ruhig(kartenstaende({ kammerVon: 33, kammerBis: 31, minuten: 60, saat: 3 }));
});

test('Offline-Lücke: Lauf ruht und wird nicht gemessen; neueres Druckende in der Lücke → neue Messung; alte Werte nicht in Meldungen', () => {
  const u = umgebung();
  u.senden('p2s-1', Z('druckt', 70));
  u.jetzt += MIN;
  u.senden('p2s-1', Z('fertig', 70));
  u.abkuehlenBis('p2s-1', 3);
  u.jetzt += MIN;
  u.senden('p2s-1', { ...leererZustand('p2s-1'), online: false, sync: false, status: 'offline' });
  assert.ok(u.dienst.stand('p2s-1'), 'offline: Lauf bleibt');
  u.jetzt += 3 * MIN;
  assert.strictEqual(u.dienst.stand('p2s-1').bett, null, 'Wert älter als 2 min steht in keiner Meldung');
  // in der Lücke lief ein ganzer neuer Druck
  u.db.prepare("INSERT INTO job (drucker_id, fingerabdruck, datei, start, ende, ergebnis) VALUES ('p2s-1', 'neu', 'x', ?, ?, 'fertig')")
    .run(u.jetzt - 2 * MIN, u.jetzt - MIN);
  u.senden('p2s-1', Z('fertig', 66));
  const s = u.dienst.stand('p2s-1');
  assert.deepStrictEqual([s.seit, s.kalt, s.bett], [u.jetzt - MIN, false, 66], 'neue Messung ab dem neuen Druckende');
  u.abkuehlenBis('p2s-1', 60, { start: 66 });
  assert.strictEqual(einstellung(u.db, 'abkuehlzeiten:p2s-1'), null, 'nach der Lücke wird nichts gemessen');
  u.dienst.stop();
});

test('Simulator: Bett kühlt nach dem Druck in echter Zeit ab; A1/A2 und Ender ohne Kammer', () => {
  const SimAdapter = require('../src/drucker/adapter/sim');
  const zustand = (drucker) => {
    const sim = new SimAdapter(drucker, { config: { SIM_TEMPO: 60 }, zufall: () => 0.5 });
    let z = null;
    sim.on('zustand', (n) => { z = n; });
    sim.phase = 'druckt'; sim.dauer = 10; sim.gelaufen = 10; sim.senden();
    sim.phase = 'fertig'; sim.restPhase = 9999;
    for (let i = 0; i < 60; i += 1) sim.tick(1); // 60 echte Sekunden
    return z;
  };
  const p2s = zustand({ id: 'p2s-1', modell: 'P2S', printflow: 0 });
  assert.ok(p2s.temp.bett > 55 && p2s.temp.bett < 66, `nach 1 min ${p2s.temp.bett} °C`);
  assert.strictEqual(p2s.temp.bettZiel, 0);
  assert.ok(p2s.temp.kammer > 24 && p2s.temp.kammer < 38);
  assert.strictEqual(zustand({ id: 'a1-1', modell: 'A1', printflow: 1 }).temp.kammer, null);
  assert.strictEqual(zustand({ id: 'a2l-1', modell: 'A2L', printflow: 0 }).temp.kammer, null);
  assert.strictEqual(zustand({ id: 'e5m-1', modell: 'ENDER5MAX', printflow: 0 }).temp.kammer, null);
});

test('Einstellungen: Grenze 20–60 °C und Höchstwartezeit 5–180 min, Vorgaben 35 °C und 45 min', () => {
  const u = umgebung();
  assert.deepStrictEqual(u.dienst.einstellungen(), { grenze: 35, maxMin: 45 });
  assert.throws(() => u.dienst.einstellungenSpeichern({ abnehmen_bett_c: '70', abnehmen_max_min: '45' }), /20 bis 60 °C/);
  assert.throws(() => u.dienst.einstellungenSpeichern({ abnehmen_bett_c: '35', abnehmen_max_min: '2' }), /5 bis 180/);
  assert.throws(() => u.dienst.einstellungenSpeichern({ abnehmen_bett_c: 'x', abnehmen_max_min: '45' }), /20 bis 60 °C/);
  assert.throws(() => u.dienst.einstellungenSpeichern({ abnehmen_bett_c: '0x23', abnehmen_max_min: '45' }), /20 bis 60 °C/);
  assert.throws(() => u.dienst.einstellungenSpeichern({ abnehmen_bett_c: '35.5', abnehmen_max_min: '45' }), /20 bis 60 °C/);
  assert.deepStrictEqual(u.dienst.einstellungenSpeichern({ abnehmen_bett_c: ' 30 ', abnehmen_max_min: '60' }), { grenze: 30, maxMin: 60 });
  assert.deepStrictEqual(abkuehlen.einstellungenLesen(u.db), { grenze: 30, maxMin: 60 });
  u.dienst.stop();
});

test('Karte: „Kühlt ab · kalt ab ca. 11:35", „Kalt – jetzt abnehmen", „Bett noch beheizt" – nur bei „abnehmen"', () => {
  const d = { id: 'p2s-1', name: 'P2S-1', modell: 'P2S', printflow: 0 };
  const e = (abk, gruppe = 'abnehmen') => ({
    drucker: d, zustand: { ...leererZustand('p2s-1'), online: true, sync: true, status: 'fertig', datei: 'x.3mf' }, gruppe, abkuehlen: abk,
  });
  const html = (abk, gruppe) => kachel(e(abk, gruppe), T, { kamera: false });
  assert.match(html({ kalt: false, abUm: T + 35 * MIN, grenze: 35 }),
    /<div class="abkuehlen"><svg class="sym"[^>]*><use href="#sym-thermometer"\/><\/svg><span><b>Kühlt ab<\/b> · kalt ab ca\. 11:35<\/span><\/div>/);
  assert.match(html({ kalt: false, abUm: null, grenze: 35 }), /<b>Kühlt ab<\/b> · bis 35 °C/);
  assert.match(html({ kalt: false, abUm: T - MIN, grenze: 35 }), /<b>Kühlt ab<\/b> · gleich kalt/);
  assert.match(html({ kalt: true, abUm: null, grenze: 35 }),
    /<div class="abkuehlen kalt"><svg class="sym"[^>]*><use href="#sym-haken"\/><\/svg><span><b>Kalt<\/b> – jetzt abnehmen<\/span><\/div>/);
  assert.match(html({ kalt: false, abUm: null, heizt: true, grenze: 35 }), /<b>Bett noch beheizt<\/b> · abnehmen ab 35 °C/);
  assert.ok(!html({ kalt: true, abUm: null, grenze: 35 }, 'frei').includes('abkuehlen'));
});

test('Kartendaten: nur ruhige Werte (ohne Bett-Temperatur), nur bei „abnehmen"', () => {
  const kachelDaten = require('../src/web/kachelDaten');
  const db = testDb();
  const d = db.prepare("SELECT * FROM drucker WHERE id = 'p2s-1'").get();
  const stand = { kalt: false, abUm: T + 35 * MIN, heizt: false, grenze: 35, bett: 52, meistMin: 20, seit: T };
  const ctx = { db, manager: { liste: () => [] }, dienste: { abkuehlen: { stand: () => stand } } };
  const k = kachelDaten.erstellen(ctx);
  const eintrag = (status) => ({ drucker: d, zustand: { ...leererZustand('p2s-1'), online: true, sync: true, status } });
  assert.deepStrictEqual(k.anreichern(eintrag('fertig'), T).abkuehlen, { kalt: false, abUm: T + 35 * MIN, heizt: false, grenze: 35 });
  assert.strictEqual(k.anreichern(eintrag('bereit'), T).abkuehlen, null);
  assert.strictEqual(kachelDaten.erstellen({ db, manager: { liste: () => [] }, dienste: {} }).anreichern(eintrag('fertig'), T).abkuehlen, null,
    'ohne Dienst nichts');
});

// ---- Meldung „Platte abnehmen" ----
function mitPush() {
  const u = umgebung();
  const anfragen = [];
  u.jobs = new EventEmitter();
  const vapid = webpush.vapidErzeugen().privat; // bleibt über Neustarts gleich (sonst passt das Abo nicht mehr)
  const ua = crypto.createECDH('prime256v1');
  ua.generateKeys();
  // (Neu-)Start des Push-Dienstes mit derselben DB – wie nach einem Neustart von HEX-FARM
  u.pushStarten = () => pushDienst.erstellen({
    db: u.db, manager: u.manager, log: stillesLog, dienste: { jobs: u.jobs, abkuehlen: u.dienst },
    config: { VAPID_PRIVAT: vapid, PUSH_KONTAKT: 'mailto:t@example.org', ZEITZONE: 'Europe/Berlin' },
  }, { anfrage: async (url, o) => { anfragen.push({ url, ...o }); return { status: 201, headers: {} }; }, uhr: () => u.jetzt, warte: async () => {}, taktMs: 0 });
  u.push = u.pushStarten();
  u.push.aboSpeichern({ endpoint: 'https://fcm.googleapis.com/fcm/send/mac', keys: { p256dh: ua.getPublicKey().toString('base64url'), auth: crypto.randomBytes(16).toString('base64url') } });
  u.anfragen = anfragen;
  u.warten = () => new Promise((r) => { setImmediate(() => setImmediate(r)); });
  // Druck läuft 1 h, ist fertig, Jobs-Dienst meldet das Ende
  u.druckEnde = (id = 'p2s-1', { bett = 70, laufMin = 60, druckdateiId = null, melden = true } = {}) => {
    u.senden(id, { ...Z('druckt', 70), id });
    u.jetzt += MIN;
    u.senden(id, { ...Z('fertig', bett), id });
    const jobId = Number(u.db.prepare(`INSERT INTO job (drucker_id, fingerabdruck, datei, start, start_quelle, ende, ende_quelle, ergebnis,
        prozent_max, druckdatei_id) VALUES (?, ?, 'x.3mf', ?, 'beobachtet', ?, 'beobachtet', 'fertig', 100, ?)`)
      .run(id, `fp-${u.jetzt}`, u.jetzt - laufMin * MIN, u.jetzt, druckdateiId).lastInsertRowid);
    if (melden) u.jobs.emit('abgeschlossen', u.db.prepare('SELECT * FROM job WHERE id = ?').get(jobId), { grund: 'erkennung' });
    return u.jetzt;
  };
  u.takt = async () => { u.push.takt(); await u.warten(); };
  u.letzte = () => u.push.meldungen(1)[0];
  u.ende = () => { u.push.stop(); u.dienst.stop(); };
  return u;
}

test('Meldung „Platte abnehmen" erst, wenn das Bett kalt ist – mit der Temperatur', async () => {
  const u = mitPush();
  const ende = u.druckEnde();
  u.abkuehlenBis('p2s-1', 2, { ab: ende });
  await u.takt();
  assert.strictEqual(u.anfragen.length, 0, 'nach der Gegenprobe noch heiß → warten');
  for (let m = 3; m <= 40 && !u.anfragen.length; m += 1) {
    u.abkuehlenBis('p2s-1', m, { ab: ende });
    await u.takt();
  }
  assert.strictEqual(u.anfragen.length, 1);
  const [z1, z2] = u.letzte().text.split('\n');
  assert.match(z1, /^x fertig nach 1 h, Bett (3[0-5]) °C\.$/);
  assert.strictEqual(z2, 'Danach „Platte ist leer“ tippen.');
  assert.strictEqual(u.letzte().titel, 'P2S-1: Platte abnehmen');
  u.ende();
});

test('Meldung nach der Höchstwartezeit trotzdem – „Bett noch 41 °C"; Platte leer → keine Meldung; ohne Temperatur wie bisher', async () => {
  let u = mitPush();
  u.druckEnde();
  for (let m = 1; m <= 46; m += 1) {
    u.jetzt += MIN;
    u.senden('p2s-1', Z('fertig', 41, { temp: { kammer: 38 } }));
    await u.takt();
    if (m < 45) assert.strictEqual(u.anfragen.length, 0, `nach ${m} min noch nicht`);
  }
  assert.strictEqual(u.anfragen.length, 1);
  assert.strictEqual(u.letzte().text.split('\n')[0], 'x fertig nach 1 h, Bett noch 41 °C.');
  u.ende();

  // „Platte ist leer" während des Wartens → die Meldung entfällt
  u = mitPush();
  u.druckEnde();
  u.jetzt += 2 * MIN;
  u.senden('p2s-1', Z('fertig', 60));
  await u.takt();
  u.platteLeer('p2s-1');
  u.jetzt += 50 * MIN;
  await u.takt();
  assert.strictEqual(u.anfragen.length, 0);
  assert.deepStrictEqual(u.push.ausstehend(), []);
  u.ende();

  // ohne Bett-Temperatur: nach der Gegenprobe wie bisher
  u = mitPush();
  u.druckEnde('p2s-1', { bett: null });
  u.jetzt += 76000;
  await u.takt();
  assert.strictEqual(u.anfragen.length, 1);
  assert.strictEqual(u.letzte().text.split('\n')[0], 'x fertig nach 1 h.');
  u.ende();
});

test('„Ende prüfen" (zu früh fertig) wartet nie aufs Abkühlen; nach dem Abkühlen gilt die Meldung als jetzt, nicht als Druckende', async () => {
  let u = mitPush();
  u.db.prepare("INSERT INTO teil (id, name, material) VALUES (5, 'Teil A', 'PETG')").run();
  u.db.prepare("INSERT INTO druckdatei (id, name, muster, minuten_platte, material) VALUES (5, 'Datei A', 'datei a', 390, 'PETG')").run();
  u.db.prepare('INSERT INTO druckdatei_teil VALUES (5, 5, 1)').run();
  u.druckEnde('p2s-1', { laufMin: 26, druckdateiId: 5 });
  u.jetzt += 76000;
  u.senden('p2s-1', Z('druckt', 70, { datei: 'y.3mf' })); // ein anderer Druck läuft schon – der Alarm bleibt trotzdem
  await u.takt();
  assert.strictEqual(u.anfragen.length, 1);
  assert.strictEqual(u.letzte().titel, 'P2S-1: Ende prüfen');
  u.ende();

  u = mitPush();
  const ende = u.druckEnde();
  u.abkuehlenBis('p2s-1', 40, { ab: ende });
  await u.takt();
  assert.strictEqual(u.anfragen.length, 1);
  const zeile = u.db.prepare("SELECT zeit FROM push_meldung WHERE titel = 'P2S-1: Platte abnehmen'").get();
  assert.ok(zeile.zeit > ende + 30 * MIN, 'protokolliert beim Senden');
  u.ende();
});

test('Nächster Druck läuft schon oder ist schon gelaufen → keine veraltete „Platte abnehmen"', async () => {
  let u = mitPush();
  u.druckEnde();
  u.jetzt += 2 * MIN;
  u.senden('p2s-1', Z('fertig', 60));
  await u.takt();
  u.jetzt += MIN;
  u.senden('p2s-1', Z('druckt', 70)); // neuer Druck ohne „Platte ist leer"
  await u.takt();
  assert.strictEqual(u.anfragen.length, 0);
  assert.deepStrictEqual(u.push.ausstehend(), []);
  u.ende();

  u = mitPush();
  const ende = u.druckEnde();
  u.db.prepare("INSERT INTO job (drucker_id, fingerabdruck, datei, start, ende, ergebnis) VALUES ('p2s-1', 'danach', 'y', ?, ?, 'fehlgeschlagen')")
    .run(ende + 5 * MIN, ende + 9 * MIN); // lief in einer Lücke schon und schlug fehl
  u.jetzt += 10 * MIN;
  u.senden('p2s-1', Z('fehler', 50));
  await u.takt();
  assert.strictEqual(u.anfragen.length, 0);
  assert.deepStrictEqual(u.push.ausstehend(), []);
  u.ende();
});

test('Neustart während des Wartens: offene Druckenden werden wieder vorgemerkt – schon gemeldete und alte nicht', async () => {
  const u = mitPush();
  u.druckEnde('p2s-1', { melden: false }); // Ende vor dem Neustart, Meldung noch offen
  const alt = Number(u.db.prepare(`INSERT INTO job (drucker_id, fingerabdruck, datei, start, start_quelle, ende, ende_quelle, ergebnis)
    VALUES ('p2s-1', 'alt', 'x', ?, 'beobachtet', ?, 'beobachtet', 'fertig')`).run(u.jetzt - 200 * MIN, u.jetzt - 100 * MIN).lastInsertRowid);
  const gemeldet = Number(u.db.prepare(`INSERT INTO job (drucker_id, fingerabdruck, datei, start, start_quelle, ende, ende_quelle, ergebnis)
    VALUES ('e5m-1', 'g', 'x', ?, 'beobachtet', ?, 'beobachtet', 'fertig')`).run(u.jetzt - 70 * MIN, u.jetzt - 10 * MIN).lastInsertRowid);
  u.db.prepare('INSERT INTO push_gesendet (schluessel, zeit) VALUES (?, ?)').run(`e5m-1:job:${gemeldet}`, u.jetzt - 9 * MIN);
  u.push.stop();
  // neu gestartet (gleiche DB)
  u.push = u.pushStarten();
  const offen = u.push.ausstehend();
  assert.strictEqual(offen.length, 1, 'nur das frische, noch nicht gemeldete Druckende');
  assert.ok(!offen.includes(alt) && !offen.includes(gemeldet));
  // der Drucker meldet sich mit voller, abkühlender Platte → gemeldet, wenn kalt
  const ende = u.jetzt;
  for (let m = 1; m <= 40 && !u.anfragen.length; m += 1) {
    u.abkuehlenBis('p2s-1', m, { ab: ende });
    await u.takt();
  }
  assert.strictEqual(u.anfragen.length, 1);
  assert.match(u.letzte().text, /^x fertig nach 1 h, Bett 3[0-5] °C\./);
  u.ende();
});

test('Neustart: Platte schon geleert, Drucker offline → keine Meldung; Entschiedenes wird nicht wieder vorgemerkt', async () => {
  const u = mitPush();
  u.druckEnde('p2s-1', { melden: false });
  u.push.stop();
  u.senden('p2s-1', { ...leererZustand('p2s-1'), online: false, sync: false, status: 'offline' }); // z. B. Stromausfall
  u.push = u.pushStarten();
  assert.strictEqual(u.push.ausstehend().length, 1);
  u.jetzt += 2 * MIN;
  await u.takt();
  assert.deepStrictEqual([u.anfragen.length, u.push.ausstehend().length], [0, 1], 'offline: warten, nicht blind melden');
  u.jetzt += 50 * MIN;
  await u.takt();
  assert.deepStrictEqual([u.anfragen.length, u.push.ausstehend()], [0, []], 'nach der Höchstwartezeit verworfen');
  u.push.stop();
  u.push = u.pushStarten();
  assert.deepStrictEqual(u.push.ausstehend(), [], 'als entschieden gemerkt – nach dem nächsten Neustart nicht wieder');
  u.ende();
});

test('Bambu nach einer Lücke: erst der alte Stand ohne sync, den neuen Job trägt der Jobs-Dienst danach nach → neue Messung', () => {
  const u = umgebung();
  u.senden('p2s-1', Z('druckt', 70));
  u.jetzt += MIN;
  const ende = u.jetzt;
  u.senden('p2s-1', Z('fertig', 70));
  u.abkuehlenBis('p2s-1', 40, { ab: ende });
  assert.strictEqual(u.dienst.stand('p2s-1').kalt, true);
  u.jetzt += MIN;
  u.senden('p2s-1', { ...leererZustand('p2s-1'), online: false, sync: false, status: 'offline' });
  u.jetzt += 60 * MIN; // in der Lücke lief ein ganzer neuer Druck
  u.senden('p2s-1', { ...Z('fertig', 68), sync: false }); // Wiederverbinden: alter Rohstand
  u.db.prepare("INSERT INTO job (drucker_id, fingerabdruck, datei, start, ende, ergebnis) VALUES ('p2s-1', 'neu', 'x', ?, ?, 'fertig')")
    .run(u.jetzt - 20 * MIN, u.jetzt - 2 * MIN); // Nachtrag beim ersten Zustand mit sync
  u.jetzt += 2000;
  u.senden('p2s-1', Z('fertig', 68));
  const s = u.dienst.stand('p2s-1');
  assert.deepStrictEqual([s.kalt, s.seit, s.bett], [false, u.jetzt - 2000 - 2 * MIN, 68], 'nicht „kalt" aus der alten Messung');
  u.dienst.stop();
});

test('POST /einstellungen/abnehmen speichert Grenze und Höchstwartezeit, Fehler als Meldung', async () => {
  const { miniApp, weiter } = require('./helfer/miniApp');
  const { routen } = require('../src/web/seiten/einstellungen');
  const db = testDb();
  const dienst = abkuehlen.erstellen({ db, log: stillesLog });
  const app = await miniApp(routen, { db, config: {}, manager: { liste: () => [] }, dienste: { abkuehlen: dienst }, log: stillesLog });
  try {
    let r = weiter(await app.post('/einstellungen/abnehmen', { abnehmen_bett_c: '32', abnehmen_max_min: '60' }));
    assert.strictEqual(r.m, 'Gespeichert: abnehmen ab 32 °C, höchstens 60 min warten.');
    assert.deepStrictEqual(dienst.einstellungen(), { grenze: 32, maxMin: 60 });
    r = weiter(await app.post('/einstellungen/abnehmen', { abnehmen_bett_c: '90', abnehmen_max_min: '60' }));
    assert.match(r.f, /20 bis 60 °C/);
    assert.deepStrictEqual(dienst.einstellungen(), { grenze: 32, maxMin: 60 });
  } finally {
    await app.stop();
    dienst.stop();
  }
});
