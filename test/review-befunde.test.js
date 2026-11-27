// Regressionstests zu Befunden einer Code-Durchsicht
const test = require('node:test');
const assert = require('node:assert');
const { umgebung, zustand } = require('./helfer/jobsHelfer');
const lager = require('../src/plan/lager');
const filament = require('../src/filament');
const spulen = require('../src/filament/spulen');
const { fuerGesamtstand } = require('../src/drucker/adapter/bambu');
const { tiefMerge } = require('../src/drucker/tiefMerge');
const zuordnung = require('../src/katalog/zuordnung');
const { seiteProtokoll } = require('../src/web/seiten/protokoll');
const { starten } = require('./helfer/server');
const path = require('path');

const still = { log() {}, warn() {}, error() {} };

test('Befund 2: system/get_access_code landet nicht im gespeicherten Rohstand', () => {
  let roh = {};
  roh = tiefMerge(roh, fuerGesamtstand({ print: { command: 'push_status', gcode_state: 'IDLE' } }));
  roh = tiefMerge(roh, fuerGesamtstand({ system: { command: 'get_access_code', access_code: '12345678' } }));
  roh = tiefMerge(roh, fuerGesamtstand({ info: { command: 'get_version', module: [] } }));
  roh = tiefMerge(roh, fuerGesamtstand({ print: { command: 'gcode_line', param: 'M104 S0' } }));
  assert.ok(!JSON.stringify(roh).includes('12345678'));
  assert.deepStrictEqual(Object.keys(roh).sort(), ['info', 'print']);
  assert.strictEqual(roh.print.gcode_state, 'IDLE');
});

test('Befund 3: Zuordnen nach Inventur zählt bereits gezählte Teile nicht erneut', () => {
  const u = umgebung();
  let s = Math.floor(u.uhr / 1000);
  for (let i = 0; i < 2; i += 1) {
    const b = { datei: 'Schiene_v6_neu.gcode.3mf', jobKennung: { startZeit: s + 60, taskId: null, moonrakerJobId: null } };
    u.senden('p2s-1', zustand('p2s-1', 'druckt', { ...b, prozent: 5, restMin: 100 })); u.warte(100);
    u.senden('p2s-1', zustand('p2s-1', 'fertig', { ...b, prozent: 100 })); u.warte(60); s += 200 * 60;
  }
  const teil = u.katalog.teile.schiene;
  lager.korrektur(u.db, teil, 2, 'gezählt', { grund: 'inventur', jetzt: u.uhr });
  u.warte(5);
  u.dienst.zuordnen(u.jobs()[0].id, u.katalog.dateien.schiene, { lernen: true });
  assert.strictEqual(lager.bestandTeil(u.db, teil), 2, 'physisch 2 – nicht 4');
  // ein Druck NACH der Inventur wird normal gebucht
  const b = { datei: 'Schiene_v6_neu.gcode.3mf', jobKennung: { startZeit: s + 60, taskId: null, moonrakerJobId: null } };
  u.senden('p2s-1', zustand('p2s-1', 'druckt', { ...b, prozent: 5, restMin: 100 })); u.warte(100);
  u.senden('p2s-1', zustand('p2s-1', 'fertig', { ...b, prozent: 100 }));
  assert.strictEqual(lager.bestandTeil(u.db, teil), 3);
  // Korrektur eines alten (vor der Inventur beendeten) Jobs ändert den Bestand nicht
  u.dienst.korrigieren(u.jobs()[0].id, { ergebnis: 'fehlgeschlagen' });
  assert.strictEqual(lager.bestandTeil(u.db, teil), 3);
  u.stop();
});

test('Befund 4: Korrektur bucht Filament nicht auf die heutige Spule um', () => {
  const u = umgebung();
  const f = filament.erstellen({ db: u.db, dienste: { jobs: u.dienst }, manager: u.manager, log: still });
  const T = u.uhr;
  const A = spulen.anlegen(u.db, { material: 'PETG', netto_g: 1000, rfid: 'RFID-A', drucker_id: 'p2s-1', slot: 'A1' }, T - 1000);
  const slots = [{ slot: 'A1', material: 'PETG', farbe: null, restProzent: 50, rfid: 'RFID-A', aktiv: true }];
  const b = { datei: 'Schiene_1x_PETG.gcode.3mf', jobKennung: { startZeit: Math.floor(T / 1000) + 60, taskId: null, moonrakerJobId: null }, slots };
  u.senden('p2s-1', zustand('p2s-1', 'druckt', { ...b, prozent: 5, restMin: 500 })); u.warte(600);
  u.senden('p2s-1', zustand('p2s-1', 'fertig', { ...b, prozent: 100 }));
  const job = u.jobs()[0];
  const vorher = u.db.prepare('SELECT spule_id, gramm FROM spulenbuchung').all();
  assert.strictEqual(vorher.length, 1);
  assert.strictEqual(vorher[0].spule_id, A);
  u.warte(3 * 24 * 60);
  spulen.leerMarkieren(u.db, A, u.uhr);
  const B = spulen.anlegen(u.db, { material: 'PETG', netto_g: 1000, drucker_id: 'p2s-1', slot: 'A1' }, T + 60000);
  const restA = spulen.spule(u.db, A).rest_g;
  u.dienst.korrigieren(job.id, { notiz: 'nur Notiz' });
  assert.deepStrictEqual(u.db.prepare('SELECT spule_id, gramm FROM spulenbuchung WHERE job_id = ?').all(job.id), vorher);
  assert.strictEqual(spulen.spule(u.db, A).rest_g, restA);
  assert.strictEqual(spulen.spule(u.db, B).rest_g, 1000);
  // Gramm korrigieren → gleiche Spule, neuer Wert
  u.dienst.korrigieren(job.id, { gramm: 100 });
  const nachher = u.db.prepare('SELECT spule_id, gramm FROM spulenbuchung WHERE job_id = ?').all(job.id);
  assert.deepStrictEqual(nachher, [{ spule_id: A, gramm: -100 }]);
  u.stop(); f.stop();
});

test('Befund 5: Korrekturformular füllt Platten nicht vor', () => {
  const u = umgebung();
  const b = { datei: 'Klemme_40_2er.gcode.3mf', jobKennung: { startZeit: Math.floor(u.uhr / 1000) + 60, taskId: null, moonrakerJobId: null } };
  u.senden('p2s-1', zustand('p2s-1', 'druckt', { ...b, prozent: 60, restMin: 100 })); u.warte(100);
  u.senden('p2s-1', zustand('p2s-1', 'bereit', { datei: null, jobKennung: { startZeit: null, taskId: null, moonrakerJobId: null } }));
  u.warte(3); u.takt();
  const html = seiteProtokoll({ db: u.db, config: { ZEITZONE: 'Europe/Berlin' } }, { tage: '7' }, { jetzt: u.uhr });
  assert.strictEqual(/name="platten"[^>]*value="(\d*)"/.exec(html)[1], '');
  u.dienst.korrigieren(u.jobs()[0].id, { ergebnis: 'fertig', platten: '', gramm: null, notiz: null });
  const j = u.jobs()[0];
  assert.ok(j.platten_ist > 0, 'Platten automatisch aus der Druckdatei');
  assert.ok(u.lager().length > 0, 'Lager gebucht');
  u.stop();
});

test('Befund 9: riskante Suchmuster werden abgelehnt, Abgleich bleibt schnell', () => {
  assert.strictEqual(zuordnung.regexSicher('(a+)+$'), false);
  assert.strictEqual(zuordnung.regexSicher('(\\w+\\s?)*x'), false);
  assert.strictEqual(zuordnung.regexSicher('(a|aa)+'), false);
  assert.strictEqual(zuordnung.regexSicher('klemme \\d{2}'), true);
  const liste = [{ id: 1, name: 'boese', muster: '/(a+)+$/', platten: 1, modelle: '', aktiv: 1 }];
  const t = Date.now();
  const treffer = zuordnung.findenIn(liste, `${'a'.repeat(40)}!`);
  assert.ok(Date.now() - t < 200);
  assert.ok(!treffer || !treffer.druckdatei || treffer.druckdatei.id !== 1);
});

test('Befunde 6, 7, 10, 11: Einstellungen, fremde Cookies, Herkunft, API-Felder', async () => {
  const app = starten({
    PORT: 0, DB_DATEI: ':memory:', SIM_ALLE: true, LOGIN_AUS: true,
    DRUCKER_DATEI: path.join(__dirname, '..', 'seed', 'demo-drucker.json'), log: still,
  });
  try {
    const basis = `http://127.0.0.1:${app.server.address().port}`;
    app.ctx.db.prepare("UPDATE drucker SET kamera = 'url', kamera_url = 'http://nutzer:geheim@192.0.2.9/cam' WHERE id = 'p2s-2'").run();
    // 6: Ender (keine Kamera) speichern → kein 500
    const form = new URLSearchParams({ id: 'e5m-1', name: 'Ender-5 Max', modell: 'ENDER5MAX', adapter: 'manuell', kamera: 'keine', aktiv: 'on' });
    let r = await fetch(`${basis}/einstellungen/drucker`, { method: 'POST', body: form, redirect: 'manual', headers: { 'sec-fetch-site': 'same-origin' } });
    assert.strictEqual(r.status, 302);
    // 7: kaputtes fremdes Cookie → Seite lädt trotzdem
    r = await fetch(`${basis}/`, { headers: { cookie: 'andere=%E0%A4%A; hexfarm=x' } });
    assert.strictEqual(r.status, 200);
    // 10: fremde Herkunft → 403, auch beim Login
    r = await fetch(`${basis}/einstellungen/betrieb`, { method: 'POST', body: new URLSearchParams({ betriebsstunden: '5' }), redirect: 'manual', headers: { 'sec-fetch-site': 'same-site' } });
    assert.strictEqual(r.status, 403);
    r = await fetch(`${basis}/einstellungen/betrieb`, { method: 'POST', body: new URLSearchParams({ betriebsstunden: '5' }), redirect: 'manual', headers: { origin: 'http://100.64.0.10:8443' } });
    assert.strictEqual(r.status, 403);
    // 11: keine kamera_url in der Drucker-API
    const api = await (await fetch(`${basis}/api/drucker/p2s-2.json`)).text();
    assert.ok(!api.includes('geheim') && !api.includes('kamera_url'));
  } finally {
    await app.stoppen();
  }
});

// ---- Zweite Prüfrunde (S1–S9) ----
const fs = require('fs');

test('S1: Referrer-Policy same-origin, POST über HTTP mit eigener Origin wird angenommen', async () => {
  const app = starten({
    PORT: 0, DB_DATEI: ':memory:', SIM_ALLE: true, LOGIN_AUS: true,
    DRUCKER_DATEI: path.join(__dirname, '..', 'seed', 'demo-drucker.json'), log: still,
  });
  try {
    const basis = `http://127.0.0.1:${app.server.address().port}`;
    const r0 = await fetch(`${basis}/einstellungen`);
    assert.strictEqual(r0.headers.get('referrer-policy'), 'same-origin');
    // wie ein Browser über http://100.x: kein Sec-Fetch-Site, Origin = eigene Adresse
    const r = await fetch(`${basis}/einstellungen/betrieb`, {
      method: 'POST', redirect: 'manual', body: new URLSearchParams({ betriebsstunden: '20' }),
      headers: { origin: basis },
    });
    assert.strictEqual(r.status, 302);
    const r2 = await fetch(`${basis}/einstellungen/betrieb`, {
      method: 'POST', redirect: 'manual', body: new URLSearchParams({ betriebsstunden: '20' }), headers: { origin: 'null' },
    });
    assert.strictEqual(r2.status, 403, 'Origin null bleibt verboten');
  } finally {
    await app.stoppen();
  }
});

test('Migrationen sind lückenlos nummeriert (sonst würde eine übersprungen)', () => {
  const dateien = fs.readdirSync(path.join(__dirname, '..', 'src', 'db', 'migrations')).filter((f) => /^\d{3}_.+\.sql$/.test(f)).sort();
  dateien.forEach((f, i) => assert.strictEqual(parseInt(f.slice(0, 3), 10), i + 1, `Lücke oder doppelte Nummer bei ${f}`));
});

test('S2: Rollenwechsel mitten im Druck – Rest der alten Rolle zuerst, keine Doppelzählung', () => {
  const { testDb } = require('./helfer/testDb');
  const db = testDb();
  const T = 1_000_000;
  const alt = spulen.anlegen(db, { material: 'PETG', drucker_id: 'p2s-1', slot: 'ext' }, T);
  const neu = spulen.anlegen(db, { material: 'PETG' }, T);
  // alte Rolle hat nur noch 300 g
  db.prepare("INSERT INTO spulenbuchung (spule_id, zeit, gramm, grund) VALUES (?, ?, -4700, 'druck')").run(alt, T + 1);
  const job = db.prepare("INSERT INTO job (drucker_id, fingerabdruck, start, ergebnis, slots_json) VALUES ('p2s-1', 'x', ?, 'laeuft', ?)")
    .run(T + 10, JSON.stringify([{ slot: 'ext', material: 'PETG', aktiv: true }])).lastInsertRowid;
  const erg = spulen.wechseln(db, 'p2s-1', 'ext', T + 100, { altErwartet: alt });
  assert.strictEqual(erg.waehrendDruck, true);
  assert.strictEqual(spulen.spule(db, alt).rest_g, 300, 'Rest bleibt für den laufenden Druck stehen');
  // Doppeltippen: zweiter Wechsel mit alter Erwartung wird abgelehnt
  assert.throws(() => spulen.wechseln(db, 'p2s-1', 'ext', T + 101, { altErwartet: alt }), /schon gewechselt/);
  // Job endet mit 500 g Verbrauch → 300 g alte Rolle, 200 g neue
  db.prepare("UPDATE job SET ergebnis = 'fertig', ende = ?, gramm_ist = 500 WHERE id = ?").run(T + 200, job);
  const b = spulen.verbrauchBuchen(db, spulen.jobZeile ? spulen.jobZeile(db, job) : db.prepare('SELECT * FROM job WHERE id = ?').get(job));
  assert.strictEqual(b.gebucht, true);
  assert.strictEqual(spulen.spule(db, alt).rest_g, 0);
  assert.strictEqual(spulen.spule(db, neu).rest_g, 4800);
  assert.strictEqual(spulen.verbrauchBuchen(db, db.prepare('SELECT * FROM job WHERE id = ?').get(job)).grund, 'schon gebucht');
  // Wechsel OHNE laufenden Druck: alte Rolle sofort leer gebucht
  spulen.anlegen(db, { material: 'PETG' }, T);
  spulen.wechseln(db, 'p2s-1', 'ext', T + 300);
  assert.strictEqual(spulen.spule(db, neu).rest_g, 0);
});

test('S9: Lieferzeit 0 wird als 0 gelesen', () => {
  const { testDb } = require('./helfer/testDb');
  const { einstellungSetzen } = require('../src/db');
  const db = testDb();
  einstellungSetzen(db, 'lieferzeit_tage', 0);
  einstellungSetzen(db, 'puffer_tage', 0);
  assert.deepStrictEqual(spulen.nachbestellTage(db), { lieferzeit: 0, puffer: 0, grenze: 0 });
});

test('Abgebrochener Druck erscheint als „Platte abnehmen" (orange), nicht als Störung', () => {
  const { testDb, stillesLog } = require('./helfer/testDb');
  const { Manager } = require('../src/drucker/manager');
  const { leererZustand, ampelFuer } = require('../src/drucker/normalform');
  const { gruppeFuer } = require('../src/web/dringlichkeit');
  const db = testDb();
  const m = new Manager({ db, config: { SIM_ALLE: false, codeFuer: () => '' }, log: stillesLog });
  m.drucker.set('p2s-1', db.prepare("SELECT * FROM drucker WHERE id = 'p2s-1'").get());
  const z = { ...leererZustand('p2s-1'), online: true, sync: true, status: 'fehler', rohStatus: 'FAILED', datei: 'x.3mf',
    jobKennung: { startZeit: null, taskId: '42', moonrakerJobId: null } };
  m.zustaende.set('p2s-1', z);
  // ohne abgebrochenen Job: Störung
  let e = m.eintrag('p2s-1');
  assert.strictEqual(gruppeFuer(e), 'stoerung');
  db.prepare("INSERT INTO job (drucker_id, fingerabdruck, start, ende, ergebnis) VALUES ('p2s-1', 'SN|task:42', 1, 2, 'abgebrochen')").run();
  e = m.eintrag('p2s-1');
  assert.strictEqual(e.zustand.status, 'fertig');
  assert.strictEqual(gruppeFuer(e), 'abnehmen');
  assert.strictEqual(ampelFuer(e.drucker, e.zustand), 'gelb');
  m.platteLeer('p2s-1');
  assert.strictEqual(m.eintrag('p2s-1').zustand.status, 'bereit');
  // ernster Fehler bleibt Störung, auch nach Abbruch
  m.zustaende.set('p2s-1', { ...z, fehler: [{ code: '07FF_6000_0002_0001', stufe: 'ernst' }] });
  assert.strictEqual(gruppeFuer(m.eintrag('p2s-1')), 'stoerung');
});

// ---- Abschlussprüfung v0.2: Sicherheit ----
test('Sitzung hängt am Zufallswert des Passkeys: neu vergebene ID und Abmelden machen alte Cookies ungültig', () => {
  const { testDb } = require('./helfer/testDb');
  const auth = require('../src/web/auth');
  const passkey = require('../src/web/passkey');
  const db = testDb();
  const cfg = { LOGIN_HASH: 'x', SESSION_SECRET: 'geheim-fuer-test', SESSION_TAGE: 30 };
  const pruefen = auth.sitzungPruefen(cfg, db);
  const neu = (nonce) => db.prepare(`INSERT INTO passkey (credential_id, public_key_jwk, name, created, sitzung_nonce)
    VALUES (?, '{}', 'Mac', 1, ?)`).run(`cred-${nonce}`, nonce).lastInsertRowid;
  const id = neu('aaaa');
  const req = (c) => ({ headers: { cookie: `hexfarm=${c}` } });
  const alt = auth.cookieWert(cfg.SESSION_SECRET, 1, Date.now(), { passkey: id, nonce: 'aaaa' });
  assert.strictEqual(pruefen(req(alt)).art, 'voll');
  // gestohlenes Cookie: Passkey entfernt, neuer bekommt dieselbe ID
  db.prepare('DELETE FROM passkey WHERE id = ?').run(id);
  const id2 = neu('bbbb');
  assert.strictEqual(Number(id2), Number(id), 'SQLite vergibt die ID neu');
  assert.strictEqual(pruefen(req(alt)), null, 'altes Cookie bleibt ungültig');
  // Abmelden erneuert den Wert
  const aktuell = auth.cookieWert(cfg.SESSION_SECRET, 1, Date.now(), { passkey: id2, nonce: passkey.sitzungNonce(db, id2) });
  assert.strictEqual(pruefen(req(aktuell)).art, 'voll');
  passkey.nonceErneuern(db, id2);
  assert.strictEqual(pruefen(req(aktuell)), null, 'nach Abmelden ungültig');
  // Nonce ist Teil der Signatur
  assert.strictEqual(auth.sitzungLesen(cfg.SESSION_SECRET, aktuell.replace(/\.[0-9a-f]+\.([0-9a-f]{64})$/, '.cccc.$1')), null);
});

test('Challenges je Zweck getrennt: Fluten beim Anmelden verdrängt keine Bestätigung', () => {
  const { Herausforderungen } = require('../src/web/passkey');
  const h = new Herausforderungen({ max: 3 });
  const bestaetigen = h.neu('bestaetigen', { sitzung: 's1' });
  for (let i = 0; i < 50; i += 1) h.neu('anmelden');
  assert.strictEqual(h.einloesen(bestaetigen, 'bestaetigen', { sitzung: 's1' }), true);
  assert.ok(h.offen.size <= 3);
});

test('SSE trennt Clients, deren Sitzung ungültig wurde', () => {
  const { EventEmitter } = require('events');
  const { SseHub } = require('../src/web/sse');
  const m = new EventEmitter();
  m.liste = () => [];
  m.eintrag = () => null;
  const hub = new SseHub(m, { anreichern: (e) => e, herzMs: 0, taktMs: 0 });
  const fakeRes = () => ({ writableLength: 0, destroyed: false, writableEnded: false, geschrieben: [],
    writeHead() {}, write(t) { this.geschrieben.push(t); return true; }, destroy() { this.destroyed = true; } });
  let gueltig = true;
  const a = fakeRes();
  const b = fakeRes();
  hub.verbinden({ query: {}, on() {} }, a, { pruefen: () => gueltig });
  hub.verbinden({ query: {}, on() {} }, b);
  assert.strictEqual(hub.clients.size, 2);
  gueltig = false;
  hub.sitzungenPruefen();
  assert.strictEqual(a.destroyed, true);
  assert.strictEqual(b.destroyed, false);
  assert.strictEqual(hub.clients.size, 1);
  hub.stop();
});

// ---- Abschlussprüfung v0.2: Anbindung ----
test('Abbruch-Code vom vorigen Druck hängt nicht am nächsten Job', () => {
  const u = umgebung();
  const code = [{ code: '0500_400E', stufe: 'info' }];
  const kA = { startZeit: null, taskId: '7000', moonrakerJobId: null };
  const kB = { startZeit: null, taskId: '7100', moonrakerJobId: null };
  const b = { datei: 'Klemme_40_2er.gcode.3mf' };
  // Job A wird abgebrochen, der Code bleibt am Drucker stehen
  u.senden('p2s-1', zustand('p2s-1', 'druckt', { ...b, jobKennung: kA, prozent: 20, restMin: 100 })); u.warte(30);
  u.senden('p2s-1', zustand('p2s-1', 'fehler', { ...b, jobKennung: kA, fehler: code })); u.warte(5);
  // Job B startet, Code steht noch an; B schlägt echt fehl (Code unverändert)
  u.senden('p2s-1', zustand('p2s-1', 'vorbereiten', { ...b, jobKennung: kB, fehler: code })); u.warte(3);
  u.senden('p2s-1', zustand('p2s-1', 'druckt', { ...b, jobKennung: kB, prozent: 10, restMin: 90, fehler: code })); u.warte(30);
  u.senden('p2s-1', zustand('p2s-1', 'fehler', { ...b, jobKennung: kB, fehler: code }));
  // weitere Meldungen in FAILED (z. B. Temperatur) mit demselben alten Code: kein „später Abbruch"
  u.warte(10 / 60);
  u.senden('p2s-1', zustand('p2s-1', 'fehler', { ...b, jobKennung: kB, fehler: code, temperaturen: { duese: 40 } }));
  const [a, jb] = u.jobs();
  assert.strictEqual(a.ergebnis, 'abgebrochen');
  assert.strictEqual(jb.ergebnis, 'fehlgeschlagen', 'alter Code darf B nicht zum Abbruch machen');
  // Job C: Code wird zurückgesetzt, dann echter Abbruch → abgebrochen
  const kC = { startZeit: null, taskId: '7200', moonrakerJobId: null };
  u.warte(5);
  u.senden('p2s-1', zustand('p2s-1', 'druckt', { ...b, jobKennung: kC, prozent: 5, restMin: 90, fehler: code })); u.warte(1);
  u.senden('p2s-1', zustand('p2s-1', 'druckt', { ...b, jobKennung: kC, prozent: 6, restMin: 89, fehler: [] })); u.warte(10);
  u.senden('p2s-1', zustand('p2s-1', 'pause', { ...b, jobKennung: kC, prozent: 8, restMin: 88, fehler: code })); u.warte(1);
  u.senden('p2s-1', zustand('p2s-1', 'fehler', { ...b, jobKennung: kC, fehler: [] }));
  assert.strictEqual(u.jobs()[2].ergebnis, 'abgebrochen');
  u.stop();
});

test('Rollenwechsel: Job ohne Gramm beim Wechsel wird später richtig verrechnet; Korrektur trifft nur die neue Rolle', () => {
  const { testDb } = require('./helfer/testDb');
  const { Protokoll } = require('../src/jobs/protokoll');
  const db = testDb();
  const T = 1_000_000;
  const alt = spulen.anlegen(db, { material: 'PETG', drucker_id: 'p2s-1', slot: 'ext' }, T);
  const neu = spulen.anlegen(db, { material: 'PETG' }, T);
  db.prepare("INSERT INTO spulenbuchung (spule_id, zeit, gramm, grund) VALUES (?, ?, -4900, 'druck')").run(alt, T + 1); // Rest 100 g
  const ein = db.prepare("INSERT INTO job (drucker_id, fingerabdruck, start, ende, ergebnis, gramm_ist, slots_json) VALUES ('p2s-1', ?, ?, ?, ?, ?, ?)");
  const slots = JSON.stringify([{ slot: 'ext', material: 'PETG', aktiv: true }]);
  const j1 = ein.run('j1', T + 10, null, 'laeuft', null, slots).lastInsertRowid;
  spulen.wechseln(db, 'p2s-1', 'ext', T + 100);
  // Job 1 endet ohne Gramm (Datei unbekannt)
  db.prepare("UPDATE job SET ergebnis = 'fertig', ende = ? WHERE id = ?").run(T + 200, j1);
  // Job 2 läuft komplett auf der neuen Rolle
  const j2 = ein.run('j2', T + 300, T + 400, 'fertig', 40, slots).lastInsertRowid;
  spulen.verbrauchBuchen(db, db.prepare('SELECT * FROM job WHERE id = ?').get(j2));
  assert.strictEqual(spulen.spule(db, neu).rest_g, 4960);
  assert.strictEqual(spulen.spule(db, alt).rest_g, 100, 'Vorgängerin bleibt offen, solange Job 1 ungebucht ist');
  // später bekommt Job 1 seine Gramm (Zuordnen) → 100 g alte, 50 g neue Rolle
  db.prepare('UPDATE job SET gramm_ist = 150 WHERE id = ?').run(j1);
  spulen.verbrauchBuchen(db, db.prepare('SELECT * FROM job WHERE id = ?').get(j1));
  assert.strictEqual(spulen.spule(db, alt).rest_g, 0);
  assert.strictEqual(spulen.spule(db, neu).rest_g, 4910);
  // Korrektur 150 → 300 g: alte (leere) Rolle bleibt bei 100, neue trägt die Differenz
  const p = new Protokoll(db, { log: still });
  p.spulenAnpassen(p.st.spulenDesJobs.all(j1), 150, 300);
  assert.strictEqual(spulen.spule(db, alt).rest_g, 0);
  assert.strictEqual(spulen.spule(db, neu).rest_g, 4760);
  // Korrektur 300 → 60 g: neue Rolle 0, auf der leeren Rolle entsteht kein Phantom-Rest
  p.spulenAnpassen(p.st.spulenDesJobs.all(j1), 300, 60);
  assert.strictEqual(spulen.spule(db, alt).rest_g, 0);
  assert.strictEqual(spulen.spule(db, neu).rest_g, 4960);
});

test('Kamera: Backoff wird erst nach stabilem Lauf zurückgesetzt', () => {
  const { Relay } = require('../src/kamera/relay');
  let jetzt = 1_000_000;
  const r = new Relay({ id: 'p2s-1', fabrik: () => null, uhr: () => jetzt, optionen: { stabilMs: 60000, backoffMinMs: 5000, backoffMaxMs: 60000 } });
  r.backoff = 40000;
  r.seit = jetzt;
  r.bildEmpfangen(Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
  assert.strictEqual(r.backoff, 40000, 'erstes Bild nach dem Start setzt nicht zurück');
  jetzt += 61000;
  r.bildEmpfangen(Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
  assert.strictEqual(r.backoff, 5000, 'nach 60 s stabilem Lauf zurückgesetzt');
  r.stop();
});
