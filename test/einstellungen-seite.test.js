// Einstellungen: Nur-Lesen-Nachweis (was ging an die Drucker?), Drucker anlegen/ändern, Statuszeilen
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const { stillesLog } = require('./helfer/testDb');
const { starten } = require('./helfer/server');
const { seiteEinstellungen, kameraHtml } = require('../src/web/seiten/einstellungen');

async function mitApp(fn) {
  const app = starten({
    PORT: 0, DB_DATEI: ':memory:', SIM_ALLE: true, LOGIN_AUS: true,
    DRUCKER_DATEI: path.join(__dirname, '..', 'seed', 'demo-drucker.json'), log: stillesLog,
  });
  try {
    await fn(app, `http://127.0.0.1:${app.server.address().port}`);
  } finally {
    await app.stoppen();
  }
}

const formular = (basis, felder) => fetch(`${basis}/einstellungen/drucker`, {
  method: 'POST', redirect: 'manual', headers: { 'sec-fetch-site': 'same-origin' }, body: new URLSearchParams(felder),
});
const meldung = (r) => {
  const o = Object.fromEntries(new URL(r.headers.get('location'), 'http://x').searchParams);
  delete o.ms; // Signatur der Meldung (routen.js)
  return o;
};

test('Nur-Lesen-Nachweis: jede Nachricht an einen Drucker ist gezählt und einzeln sichtbar (escaped)', async () => {
  await mitApp(async (app, basis) => {
    let html = await (await fetch(`${basis}/einstellungen`)).text();
    // leerer Zustand nach dem Muster (Auge = HEX-FARM schaut nur zu), Text unverändert
    assert.match(html, /<div class="leerstand"><svg class="sym" width="48" height="48"[^>]*><use href="#sym-auge"\/><\/svg><p>Noch nichts gesendet\.<\/p><\/div>/,
      'Simulation sendet nichts an Drucker');

    const m = app.ctx.manager;
    m.ausgehendMerken('p2s-1', { ziel: 'device/SN1/request', inhalt: { pushing: { command: 'pushall', sequence_id: '1' } } });
    m.ausgehendMerken('p2s-1', { ziel: 'device/SN1/request', inhalt: { pushing: { command: 'pushall', sequence_id: '2' } } });
    m.ausgehendMerken('p2s-1', { ziel: 'device/SN1/request', inhalt: { info: { command: 'get_version', sequence_id: '3' } } });
    m.ausgehendMerken('e5m-1', { ziel: 'http://ender:7125/printer/objects/query', inhalt: { methode: 'GET', pfad: '/printer/objects/query' } });
    m.ausgehendMerken('e5m-1', { ziel: '<ziel>', inhalt: { '<seltsam>': 1 } });
    m.ausgehendMerken('e5m-1', { inhalt: {} });
    html = await (await fetch(`${basis}/einstellungen`)).text();
    const zeile = (art, n) => `<tr><td class="mono">${art}</td><td>${n}</td></tr>`;
    for (const [art, n] of [['pushing.pushall', 2], ['info.get_version', 1], ['GET /printer/objects/query', 1], ['&lt;seltsam&gt;', 1], ['?', 1]]) {
      assert.ok(html.includes(zeile(art, n)), `${art} × ${n}`);
    }
    assert.ok(html.includes('<summary>Letzte 6 Nachrichten</summary>'));
    assert.ok(html.includes('&lt;ziel&gt;') && !html.includes('<ziel>'));
  });
});

test('Drucker anlegen und ändern: neue ID, doppelte ID, unbekannter Drucker, Prüfregeln', async () => {
  await mitApp(async (app, basis) => {
    const neu = { neu: '1', id: ' P2S-7 ', name: 'P2S-7', modell: 'P2S', adapter: 'bambu', host: '192.0.2.57', seriennummer: 'abc12345', kamera: 'rtsps', aktiv: 'on' };
    assert.deepStrictEqual(meldung(await formular(basis, neu)), { m: 'P2S-7 gespeichert – Verbindung wird neu aufgebaut.' });
    assert.deepStrictEqual(app.ctx.db.prepare("SELECT id, name, host, seriennummer, kamera, aktiv FROM drucker WHERE id = 'p2s-7'").get(),
      { id: 'p2s-7', name: 'P2S-7', host: '192.0.2.57', seriennummer: 'ABC12345', kamera: 'rtsps', aktiv: 1 });
    assert.ok(app.ctx.manager.eintrag('p2s-7'), 'Manager kennt den neuen Drucker sofort');

    assert.deepStrictEqual(meldung(await formular(basis, neu)), { f: 'Die ID p2s-7 gibt es schon.' });
    assert.deepStrictEqual(meldung(await formular(basis, { ...neu, neu: '', id: 'gibts-nicht' })), { f: 'Unbekannter Drucker.' });
    assert.deepStrictEqual(meldung(await formular(basis, { ...neu, id: 'ä', name: '', host: 'a b', seriennummer: '!', kamera: 'url', kamera_url: 'ftp://x' })), {
      f: 'ID: nur a–z, 0–9 und Bindestrich (max. 30) · Name fehlt · Adresse: nur IP oder Hostname · Seriennummer: nur Buchstaben/Ziffern · Kamera-URL muss mit http(s):// oder rtsp(s):// beginnen',
    });
    // ändern: unbekanntes Modell/Adapter/Kamera fallen auf sichere Werte zurück, Kamera-URL nur bei „url"
    assert.deepStrictEqual(meldung(await formular(basis, { id: 'p2s-7', name: 'P2S-7b', modell: 'X', adapter: 'ssh', kamera: 'webcam', kamera_url: 'http://x' })),
      { m: 'P2S-7b gespeichert – Verbindung wird neu aufgebaut.' });
    assert.deepStrictEqual(app.ctx.db.prepare("SELECT modell, adapter, kamera, kamera_url, aktiv, host FROM drucker WHERE id = 'p2s-7'").get(),
      { modell: 'ANDERE', adapter: 'manuell', kamera: 'keine', kamera_url: null, aktiv: 0, host: null });
    // eingebaute Bambu-Kamera nur mit Anbindung bambu
    assert.deepStrictEqual(meldung(await formular(basis, { ...neu, id: 'e5m-9', name: 'E9', modell: 'ENDER5MAX', adapter: 'creality', kamera: 'rtsps' })),
      { f: 'Kamera „rtsps“ gibt es nur bei Bambu-Druckern – „keine“ oder „url“ wählen' });
    // neuer Drucker: Kamera „keine" vorgewählt (sonst bekäme ein Ender eine Kamera ohne Code)
    const html = await (await fetch(`${basis}/einstellungen`)).text();
    const neuesFormular = html.slice(html.indexOf('<summary><b>+ Drucker hinzufügen</b></summary>'));
    assert.match(neuesFormular, /<select name="kamera"><option>rtsps<\/option><option>bambu6000<\/option><option>url<\/option><option selected>keine<\/option><\/select>/);
  });
});

test('Statuszeilen: Kamera „aus (kein Bedarf)", Bedarfsquelle aktiv mit Fehler und fehlender Stückliste', () => {
  const html = kameraHtml([{ id: 'p2s-1', name: 'P2S-1', kamera: 'rtsps', aktiv: 1 }],
    { max: 8, aktiv: 0, relays: [{ id: 'p2s-1', laeuft: false, neustartGeplant: false, gesperrt: false }] }, Date.now());
  assert.ok(html.includes('aus (kein Bedarf)'));

  const { testDb } = require('./helfer/testDb');
  const jetzt = Date.now();
  const ctx = {
    db: testDb(), config: { ...require('../src/config'), DATEN_DIR: '/gibts/nicht' }, manager: { ausgehend: [], liste: () => [] },
    dienste: {
      packstation: {
        aktiv: true,
        status: () => ({ url: 'http://127.0.0.1:3000/api/druckliste.json', letzterErfolg: jetzt - 90000, minuten: 5, fehler: 'Bedarfsquelle antwortet mit HTTP 500', ohneTeile: ['BSP-NEU', '<X>'] }),
      },
    },
  };
  const seite = seiteEinstellungen(ctx);
  assert.ok(seite.includes('<span class="mono">http://127.0.0.1:3000/api/druckliste.json</span> · letzter Abruf vor 1 min · alle 5 min'));
  assert.ok(seite.includes('<div class="fehlerbox" style="margin:6px 0 0;">Bedarfsquelle antwortet mit HTTP 500</div>'));
  assert.ok(seite.includes('Eingelagert, aber ohne Stückliste – nicht abgebucht: BSP-NEU, &lt;X&gt;'));
  // Abgänge nur, wenn die Bedarfsquelle ihren Einlagerungs-Zähler mitschickt
  assert.ok(seite.includes('Teile-Lager = gedruckt, noch nicht versandfertig: fertige Drucke buchen dazu)'), 'ohne Zähler kein „buchen ab"');
  const { standSpeichern } = require('../src/packstation');
  standSpeichern(ctx.db, { version: 1, einlagerung: { seit: null, je_sku: [] } }, jetzt);
  assert.ok(!seiteEinstellungen(ctx).includes('Einlagerungen der Bedarfsquelle buchen ab'));
  standSpeichern(ctx.db, { version: 1, einlagerung: { seit: new Date(jetzt - 86400000).toISOString(), je_sku: [] } }, jetzt);
  assert.ok(seiteEinstellungen(ctx).includes('Teile-Lager = gedruckt, noch nicht versandfertig: fertige Drucke buchen dazu, Einlagerungen der Bedarfsquelle buchen ab'));
});

test('Bedarfsquelle ohne PACKSTATION_URL: weder Auswahl noch Statuszeile – außer die Quelle steht schon darauf', () => {
  const { testDb } = require('./helfer/testDb');
  const db = testDb();
  const config = { ...require('../src/config'), DATEN_DIR: '/gibts/nicht', PACKSTATION_URL: '' };
  const ctx = (extra = {}) => ({ db, config, manager: { ausgehend: [], liste: () => [] }, dienste: {}, ...extra });
  let html = seiteEinstellungen(ctx());
  assert.ok(!html.includes('<option value="packstation"'), 'keine Auswahl');
  assert.ok(!html.includes('<span>Bedarfsquelle</span>'), 'keine Statuszeile');
  assert.ok(html.includes('<option value="manuell" selected>von Hand / CSV</option>'));

  db.prepare("UPDATE einstellung SET wert = 'packstation' WHERE schluessel = 'bedarfsquelle'").run();
  html = seiteEinstellungen(ctx());
  assert.ok(html.includes('<option value="packstation" selected>Bedarfsquelle (HTTP)</option>'), 'gewählte Quelle bleibt sichtbar');
  assert.ok(html.includes('<span>Bedarfsquelle</span><span>aus – '));

  db.prepare("UPDATE einstellung SET wert = 'manuell' WHERE schluessel = 'bedarfsquelle'").run();
  html = seiteEinstellungen(ctx({ config: { ...config, PACKSTATION_URL: 'http://127.0.0.1:3000' } }));
  assert.ok(html.includes('<option value="packstation">Bedarfsquelle (HTTP)</option>'), 'eingetragen → angeboten');
  assert.ok(!/Packstation/.test(html), 'ohne eigenen Namen kein Packstation-Wort');
});
