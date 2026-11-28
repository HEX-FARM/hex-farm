// Englische Oberfläche (0.11.0): alle Seiten mit Demo-Daten und die Push-Texte ohne deutsche Reste.
// Geprüft werden sichtbarer Text und title/aria-label/placeholder/alt/data-bestaetigen – Daten des Nutzers
// (Demo-Katalog, Demo-Rollen) und die Erklärung „ä→ae" zählen nicht.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const sprache = require('../src/sprache');
const db = require('../src/db');
const { demoDatenAnlegen } = require('../tools/demo-daten');
const { zustaende } = require('../tools/screenshots');
const { starten } = require('./helfer/server');
const texte = require('../src/push/texte');

const SEITEN = ['/', '/drucker/p2s-1', '/drucker/a2l-1', '/drucker/e5m-1', '/druckplan', '/filament', '/katalog', '/wartung',
  '/wartung/buch/p2s-1', '/protokoll', '/protokoll?pruefen=1', '/statistik', '/einstellungen', '/mehr', '/geraete', '/login'];
const DATEN = /ä→ae/g; // Demo-Daten sind englisch (tools/demo-daten.js) – nur die Erklärung der Muster bleibt
const WOERTER = /\b(und|oder|nicht|der|die|das|den|dem|des|ein|eine|einen|ist|sind|mit|für|von|vom|zum|zur|noch|kein|keine|nur|auch|bis|seit|heute|gestern|morgen|alle|nach|bei|wie|wird|werden|bitte|Drucker|Rolle|Rollen|Platte|Platten|Fehler|Druck|Drucke|Teil|Teile|Tage|Stunden|Speichern|Löschen|Datei|Wartung|Katalog|Protokoll|Statistik|Einstellungen|Bedarf|Bestand|Lager|Seite|leer|frei|fertig|druckt|Störung|Meldung|Meldungen|Gerät|Geräte|Zugang|Anmelden|Abmelden|Stück|Uhr|jetzt|zuletzt|Hinweis|Vorrat|Warteschlange|Druckplan|Auftrag|Bestellung|Wareneingang|Verbrauch|erledigt|fällig|Anleitung|Notiz)\b/;
const UMLAUT = /[äöüÄÖÜß„]/;

function sichtbareTexte(html) {
  const ohne = html.replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<style[\s\S]*?<\/style>/gi, ' ').replace(/<svg[\s\S]*?<\/svg>/gi, ' ');
  const attr = [...ohne.matchAll(/\s(?:title|aria-label|placeholder|alt|data-bestaetigen)="([^"]*)"/g)].map((m) => m[1]);
  const ent = (s) => s.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
  return [...ohne.replace(/<[^>]+>/g, '\n').split('\n'), ...attr].map((s) => ent(s).replace(/\s+/g, ' ').trim()).filter(Boolean);
}
const deutsch = (s) => { const r = s.replace(DATEN, ''); return UMLAUT.test(r) || WOERTER.test(r); };

test('Englisch: alle Seiten mit Demo-Daten ohne deutsche Reste, <html lang="en">, keine deutschen Client-Texte', { timeout: 60000 }, async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hexfarm-en-'));
  const dbDatei = path.join(tmp, 'hexfarm.db');
  const d = db.oeffnen(dbDatei);
  demoDatenAnlegen(d, { sprache: 'en' });
  d.close();
  const app = starten({
    PORT: 0, DATEN_DIR: tmp, DB_DATEI: dbDatei, DRUCKER_DATEI: '', UI_LANGUAGE: 'en', SIM_ALLE: true, SIM_VORGABE: Object.fromEntries(zustaende('en')),
    LOGIN_AUS: true, PUBLIC_URL: '', PACKSTATION_URL: '', HMS_TEXTE: '', codeFuer: () => 'demodemo', log: { log() {}, warn() {}, error() {} },
  });
  try {
    await new Promise((ok) => (app.server.listening ? ok() : app.server.once('listening', ok)));
    const basis = `http://127.0.0.1:${app.server.address().port}`;
    const funde = [];
    for (const p of SEITEN) {
      const r = await fetch(basis + p, { redirect: 'manual' });
      assert.strictEqual(r.status, 200, p);
      const html = await r.text();
      assert.match(html, /<html lang="en">/, p);
      assert.ok(!html.includes('id="texte"'), `${p}: auf Englisch keine Client-Texte`);
      for (const s of sichtbareTexte(html)) if (deutsch(s)) funde.push(`${p}: ${s.slice(0, 120)}`);
    }
    assert.deepStrictEqual(funde, []);
    // Wartungsaufgaben der neuen Datenbank englisch
    const w = await (await fetch(`${basis}/wartung`)).text();
    assert.ok(w.includes('Check belts') && !w.includes('Riemen prüfen'));
  } finally {
    await app.stoppen();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Englisch: Push-Texte für alle Anlässe ohne deutsche Reste', () => {
  sprache.setzen('en');
  try {
    const d = { id: 'p2s-1', name: 'P2S-1', modell: 'P2S' };
    const job = (ergebnis, extra = {}) => ({ id: 1, datei: 'Tool_holder.gcode.3mf', ergebnis, prozent_max: 40, ...extra });
    const k = { teil: 'Tool holder', laufzeitMin: 125, referenzMin: 200, bett: { grad: 31, kalt: true }, danach: { teil: 'Cable clip', rest: 3 } };
    const meldungen = [
      texte.jobText(job('fertig'), d, k), texte.jobText(job('fertig'), { ...d, printflow: 1 }, k),
      texte.jobText(job('fertig'), d, { ...k, laufzeitMin: 5 }), texte.jobText(job('abgebrochen'), d, k),
      texte.jobText(job('fehlgeschlagen', { prozent_max: 0 }), d, { ...k, laufzeitMin: 3 }),
      texte.jobText(job('fehlgeschlagen'), d, { ...k, grund: { code: '0300_8003' } }),
      texte.rolleText(d, { prozent: 40 }, k), texte.rolleText(d, { prozent: 40 }, k, { leer: false }),
      texte.stoerungText(d, { status: 'pause', prozent: 40 }, { code: '0300_8016' }, k),
      texte.pauseText(d, { prozent: 40, restMin: 50 }, k), texte.pauseText(d, { prozent: 40 }, k, { geplant: true }),
      texte.offlineText(d, Date.now() - 600000, k), texte.testText(),
    ];
    const funde = meldungen.flatMap((m) => [m.titel, ...m.text.split('\n')]).filter((s) => deutsch(s));
    assert.deepStrictEqual(funde, []);
    assert.strictEqual(meldungen[0].titel, 'P2S-1: Clear plate');
  } finally {
    sprache.setzen('de');
  }
});

test('Englisch: Formate – Zahlen mit Punkt, Datum „16 Oct", Tage englisch', () => {
  const format = require('../src/web/format');
  sprache.setzen('en');
  try {
    assert.strictEqual(format.zahl(1234.5, 1), '1,234.5');
    assert.strictEqual(format.gramm(1500), '1.50 kg');
    const ms = Date.UTC(2026, 9, 16, 15, 45);
    assert.strictEqual(format.datum(ms), '16 Oct');
    assert.strictEqual(format.endeText(ms, ms), `today ${format.uhrzeit(ms)}`);
    assert.strictEqual(format.seitText(ms - 3 * 60000, ms), 'for 3 min');
  } finally {
    sprache.setzen('de');
  }
  assert.strictEqual(format.zahl(1234.5, 1), '1.234,5');
  assert.strictEqual(format.datum(Date.UTC(2026, 9, 16, 15, 45)), '16.10.');
});

test('Sprache umschalten unter Settings → Appearance: gilt sofort, bleibt gespeichert; UI_LANGUAGE in der .env hat Vorrang', async () => {
  const app = starten({ PORT: 0, DB_DATEI: ':memory:', UI_LANGUAGE: '', LOGIN_AUS: true, PUBLIC_URL: '', log: { log() {}, warn() {}, error() {} } });
  try {
    await new Promise((ok) => (app.server.listening ? ok() : app.server.once('listening', ok)));
    const basis = `http://127.0.0.1:${app.server.address().port}`;
    assert.match(await (await fetch(`${basis}/einstellungen`)).text(), /<html lang="en">[\s\S]*Language/, 'neue Datenbank: englisch');
    const senden = (s) => fetch(`${basis}/einstellungen/sprache`, {
      method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded', 'sec-fetch-site': 'same-origin' }, body: `sprache=${s}`,
    });
    const r = await senden('de');
    assert.strictEqual(r.status, 302);
    assert.match(decodeURIComponent(r.headers.get('location')), /Sprache gespeichert/);
    assert.match(await (await fetch(`${basis}/einstellungen`)).text(), /<html lang="de">[\s\S]*Einstellungen/);
    assert.strictEqual(db.einstellung(app.ctx.db, 'sprache'), 'de');
    assert.match(decodeURIComponent((await senden('fr')).headers.get('location')), /f=Sprache: nur Englisch oder Deutsch/);
    await senden('en');
    assert.strictEqual(sprache.aktuell(), 'en');
  } finally {
    await app.stoppen();
    sprache.setzen('de');
  }
  const fest = starten({ PORT: 0, DB_DATEI: ':memory:', UI_LANGUAGE: 'de', LOGIN_AUS: true, PUBLIC_URL: '', log: { log() {}, warn() {}, error() {} } });
  try {
    await new Promise((ok) => (fest.server.listening ? ok() : fest.server.once('listening', ok)));
    const html = await (await fetch(`http://127.0.0.1:${fest.server.address().port}/einstellungen`)).text();
    assert.match(html, /<select name="sprache" disabled>/);
    assert.ok(html.includes('Festgelegt durch UI_LANGUAGE in der .env'));
  } finally {
    await fest.stoppen();
  }
});

test('Log englisch auch bei deutscher Oberfläche: englisch() führt Hinweise zurück; Bambu meldet „Printer not reachable", die Karte zeigt Deutsch', { timeout: 10000 }, async (t) => {
  const net = require('net');
  const BambuAdapter = require('../src/drucker/adapter/bambu');
  const { TlsPins } = require('../src/drucker/tlsPin');
  assert.strictEqual(sprache.aktuell(), 'de');
  assert.strictEqual(sprache.englisch('Drucker nicht erreichbar – verbinde neu …'), 'Printer not reachable – reconnecting …');
  assert.strictEqual(sprache.englisch(sprache.t('Camera connection: {fehler}', { fehler: 'ECONNREFUSED' })), 'Camera connection: ECONNREFUSED');
  assert.strictEqual(sprache.englisch('connect EHOSTUNREACH 192.0.2.10:9999'), 'connect EHOSTUNREACH 192.0.2.10:9999', 'Unbekanntes bleibt');
  // Dienstnamen der Zertifikate: im Log englisch, auf der Seite in der Sprache der Oberfläche
  const d = db.oeffnen(':memory:');
  const pins = new TlsPins(d, { log: { log() {}, warn() {}, error() {} } });
  pins.pruefen('a1-1', 'kamera6000', { raw: Buffer.from('zertifikat') });
  assert.strictEqual(pins.stand('a1-1')[0].name, 'Kamera');
  sprache.setzen('en');
  try { assert.strictEqual(pins.stand('a1-1')[0].name, 'Camera'); } finally { sprache.setzen('de'); d.close(); }
  // Adapter gegen einen Port, der jede Verbindung sofort trennt (bleibt belegt – kein anderer Test bekommt ihn)
  const trenner = net.createServer((s) => s.destroy());
  await new Promise((ok) => trenner.listen(0, '127.0.0.1', ok));
  const port = trenner.address().port;
  const adapter = new BambuAdapter(
    { id: 'a1-1', name: 'A1', modell: 'A1', adapter: 'bambu', host: '127.0.0.1', seriennummer: 'SNTEST0003' },
    { config: { PUSHALL_MIN: 5 }, code: 'LanCode8', log: { log() {}, warn() {}, error() {} },
      optionen: { port, backoffStartMs: 50, backoffMaxMs: 200, pruefMs: 20, verbindenTimeoutMs: 1000 } },
  );
  const log = [];
  adapter.on('fehler', (e) => log.push(e.message));
  t.after(async () => { adapter.stop(); await new Promise((ok) => trenner.close(ok)); });
  adapter.start();
  const ende = Date.now() + 4000;
  while (!log.length && Date.now() < ende) await new Promise((ok) => setTimeout(ok, 20));
  assert.deepStrictEqual(log.slice(0, 1), ['Bambu a1-1: Printer not reachable – reconnecting …']);
  assert.strictEqual(adapter.letzterZustand.hinweis, 'Drucker nicht erreichbar – verbinde neu …');
});
