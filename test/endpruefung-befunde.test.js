// Endprüfung vor der Veröffentlichung (26.11.2026): Notfall-Werkzeug und Datenbank
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const Database = require('better-sqlite3');
const db = require('../src/db');

const WURZEL = path.join(__dirname, '..');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'hexfarm-endpruefung-'));
const werkzeug = (datei) => spawnSync(process.execPath, [path.join(WURZEL, 'tools', 'zugang-notfall.js'), '--db', datei],
  { encoding: 'utf8', env: { PATH: process.env.PATH, HOME: os.tmpdir(), LANG: 'C.UTF-8' }, cwd: os.tmpdir() });

test('Werkzeug zugang-notfall.js: eine Datenbank mit Trigger oder View (legt HEX-FARM nie an) wird nicht angefasst', () => {
  for (const sql of ['CREATE TRIGGER t AFTER INSERT ON passkey BEGIN SELECT 1; END', 'CREATE VIEW v AS SELECT 1 AS x']) {
    const datei = path.join(tmp(), 'hexfarm.db');
    db.oeffnen(datei).close();
    const roh = new Database(datei);
    roh.exec(sql);
    const vorher = roh.prepare('SELECT count(*) AS n FROM sqlite_master').get().n;
    roh.close();
    const r = werkzeug(datei);
    assert.strictEqual(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stderr, /triggers or views that HEX-FARM never creates\) – nothing changed/);
    assert.doesNotMatch(r.stdout, /code:/i);
    const nachher = new Database(datei, { readonly: true });
    assert.strictEqual(nachher.prepare('SELECT count(*) AS n FROM sqlite_master').get().n, vorher, 'Schema unverändert');
    nachher.close();
  }
  // die normale Datenbank geht weiter
  const datei = path.join(tmp(), 'hexfarm.db');
  db.oeffnen(datei).close();
  const r = werkzeug(datei);
  assert.strictEqual(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /Setup code:/);
});

test('Datenbank neuer als die Version (z. B. nach --zurueck): läuft weiter, Warnung im Log', () => {
  const datei = path.join(tmp(), 'hexfarm.db');
  db.oeffnen(datei).close();
  const roh = new Database(datei);
  roh.pragma('user_version = 999');
  roh.close();
  const warnungen = [];
  const alt = console.warn;
  console.warn = (...a) => warnungen.push(a.join(' '));
  try {
    db.oeffnen(datei).close();
  } finally {
    console.warn = alt;
  }
  assert.strictEqual(warnungen.length, 1);
  assert.match(warnungen[0], /The database is newer \(version 999\) than this release/);
});

test('Doku: kein Hinweis mehr, der Einrichtungscode stehe im Log', () => {
  const dateien = ['README.md', 'README.de.md', 'docs/installation.md', 'docs/de/installation.md', 'docs/getting-started.md', 'docs/de/erste-schritte.md', 'deploy/pi/env.beispiel', 'deploy/pi/installieren.sh', 'src/config.js',
    'src/web/auth.js', 'src/web/seiten/login.js', 'tools/zugang-notfall.js'];
  for (const d of dateien) {
    const text = fs.readFileSync(path.join(WURZEL, d), 'utf8');
    assert.doesNotMatch(text, /Einrichtungscode aus dem Log|Code ins Log|ins Log geschrieben|beim Start im Log|grep Einrichtungscode/, d);
  }
});

// ---- Anwendung: Funde der Endprüfung ----
const { tiefMerge } = require('../src/drucker/tiefMerge');
const { bitmaske } = require('../src/drucker/normalisieren');
const { TlsPins, fingerabdruck } = require('../src/drucker/tlsPin');
const { Protokoll } = require('../src/jobs/protokoll');
const { urlMaskiertFuerTest: urlMaskiert } = require('../src/web/seiten/einstellungen');
const stumm = { log() {}, warn() {}, error() {} };

test('Bambu-Merge: riesige Listen kosten keine Rechenzeit mehr und werden gekappt; ein fremdes Objekt als id blockiert nichts', () => {
  const liste = (n, ab = 0) => Array.from({ length: n }, (_, i) => ({ id: String(ab + i), tray: [] }));
  const t0 = Date.now();
  const a = tiefMerge({}, { print: { ams: { ams: liste(24000) } } });
  const b = tiefMerge(a, { print: { ams: { ams: liste(40000, 100000) } } });
  assert.ok(Date.now() - t0 < 1000, `${Date.now() - t0} ms`);
  assert.strictEqual(a.print.ams.ams.length, 16);
  assert.strictEqual(b.print.ams.ams.length, 16);
  // echte Zuordnung je id bleibt
  const echt = tiefMerge({ print: { ams: { ams: [{ id: '0', tray: [{ id: '0', remain: 50 }, { id: '1', remain: 20 }] }] } } },
    { print: { ams: { ams: [{ id: '0', tray: [{ id: '1', remain: 19 }] }] } } });
  assert.deepStrictEqual(echt.print.ams.ams, [{ id: '0', tray: [{ id: '0', remain: 50 }, { id: '1', remain: 19 }] }]);
  // id als Objekt: früher warf String() bei jeder weiteren Meldung – der Stand fror ein
  const gift = tiefMerge({}, { print: { ams: { ams: [{ id: { toString: 'x' }, tray: [] }] }, gcode_state: 'RUNNING' } });
  const danach = tiefMerge(gift, { print: { ams: { ams: [{ id: '0', tray: [] }] }, gcode_state: 'FAILED' } });
  assert.strictEqual(danach.print.gcode_state, 'FAILED');
  // sonstige Listen höchstens 1000 Einträge
  assert.strictEqual(tiefMerge({}, { print: { beliebig: Array.from({ length: 5000 }, (_, i) => i) } }).print.beliebig.length, 1000);
});

test('Bitmasken: höchstens 32 Hex-Zeichen (sonst kostete jede Meldung Rechenzeit)', () => {
  assert.strictEqual(bitmaske('f'), 15n);
  assert.strictEqual(bitmaske('0xffff'), 65535n);
  assert.strictEqual(bitmaske('f'.repeat(32)), (1n << 128n) - 1n);
  assert.strictEqual(bitmaske('f'.repeat(33)), null);
  assert.strictEqual(bitmaske('f'.repeat(400000)), null);
});

test('Zertifikat: ein weiterer Dienst (Kamera) gilt nur mit einem schon gemerkten Zertifikat desselben Druckers – sonst zum Annehmen', () => {
  const dbm = db.oeffnen(':memory:');
  const pins = new TlsPins(dbm, { log: stumm, uhr: () => 1000 });
  const A = { raw: Buffer.from('zertifikat-A') };
  const B = { raw: Buffer.from('zertifikat-B') };
  assert.deepStrictEqual(pins.pruefen('p1', 'mqtt', A), { ok: true, neu: true }, 'erstes Verbinden: gemerkt');
  assert.deepStrictEqual(pins.pruefen('p1', 'rtsps', A), { ok: true, neu: true }, 'Kamera mit demselben Zertifikat');
  const r = pins.pruefen('p1', 'kamera6000', B);
  assert.strictEqual(r.ok, false, 'Kamera mit anderem Zertifikat: kein Code');
  assert.match(r.fehler.message, /anderes Zertifikat als beim Status/);
  assert.strictEqual(pins.pruefen('p1', 'kamera6000', B).ok, false, 'auch beim nächsten Versuch nicht');
  const kamera = pins.stand('p1').find((z) => z.dienst === 'kamera6000');
  assert.strictEqual(kamera.abweichung, true);
  assert.strictEqual(kamera.kurz, '');
  assert.strictEqual(pins.annehmen('p1', 'kamera6000', fingerabdruck(A)), false, 'nur genau das angezeigte');
  assert.strictEqual(pins.annehmen('p1', 'kamera6000', fingerabdruck(B)), true);
  assert.deepStrictEqual(pins.pruefen('p1', 'kamera6000', B), { ok: true, neu: false });
  // anderer Drucker: erstes Verbinden wie bisher
  assert.deepStrictEqual(pins.pruefen('p2', 'kamera6000', B), { ok: true, neu: true });
  dbm.close();
});

test('Protokoll: höchstens 30 neue Drucke je Drucker und Stunde aus der Erkennung', () => {
  const dbm = db.oeffnen(':memory:');
  const warn = [];
  const p = new Protokoll(dbm, { log: { ...stumm, warn: (m) => warn.push(m) } });
  const T = 1_800_000_000_000;
  let ja = 0;
  for (let i = 0; i < 40; i += 1) if (p.neuErlaubt('p1', T + i * 1000)) ja += 1;
  assert.strictEqual(ja, 30);
  assert.strictEqual(warn.length, 1);
  assert.ok(p.neuErlaubt('p2', T), 'anderer Drucker unberührt');
  assert.ok(p.neuErlaubt('p1', T + 61 * 60 * 1000), 'eine Stunde später wieder');
  dbm.close();
});

test('Datenbank und Sicherungen nur für den Dienst-Nutzer, auch wenn sie vorher für alle lesbar waren', () => {
  const datei = path.join(tmp(), 'hexfarm.db');
  new Database(datei).close();
  fs.chmodSync(datei, 0o644);
  db.oeffnen(datei).close();
  assert.strictEqual((fs.statSync(datei).mode & 0o777).toString(8), '600');
});

test('Kamera-URL: Passwort bis zum letzten @ und weitere geheime Parameter maskiert', () => {
  assert.strictEqual(urlMaskiert('rtsp://admin:a@b@host/'), 'rtsp://admin:***@host/');
  assert.strictEqual(urlMaskiert('rtsp://u:a/b@host/x'), 'rtsp://u:***@host/x');
  assert.strictEqual(urlMaskiert('rtsp://host:554/live'), 'rtsp://host:554/live');
  assert.strictEqual(urlMaskiert('http://host/cam?access_token=abc&x=1'), 'http://host/cam?access_token=***&x=1');
  assert.strictEqual(urlMaskiert('rtsp://host/s;password=geheim;x=1'), 'rtsp://host/s;password=***;x=1');
  assert.strictEqual(urlMaskiert('http://host/?sig=1&signature=2'), 'http://host/?sig=***&signature=***');
});
