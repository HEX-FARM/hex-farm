// Packstation → HEX-FARM (docs/de/bedarfsquelle.md): Adresse, strenge Prüfung,
// Abruf gegen eine nachgebaute Packstation, Abgang aus dem Einlagerungs-Zähler,
// Bedarfsquelle „packstation", SKU-Übernahme, Einstellungen und statischer fetch-Test.
process.env.TZ = 'Europe/Berlin';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const http = require('http');
const path = require('path');
const { testDb, stillesLog } = require('./helfer/testDb');
const lesen = require('../src/packstation/lesen');
const packstation = require('../src/packstation');
const bedarf = require('../src/plan/bedarf');
const lager = require('../src/plan/lager');
const { explodieren } = require('../src/plan/druckplan');
const { artikelAusPackstation } = require('../src/web/seiten/katalog');
const { starten } = require('./helfer/server');

const JETZT = Date.UTC(2026, 9, 14, 8, 0);
const ISO = (ms) => new Date(ms).toISOString();

function stand({ offen = 3, gesamt = 10, seit = '2026-10-14T06:00:00.000Z', bestellStand = ISO(JETZT - 60000), extra = {} } = {}) {
  return {
    version: 1,
    packstation: 'v1',
    erzeugt: ISO(JETZT),
    bestellungen: {
      stand: bestellStand, fehler: '',
      je_sku: [{ sku: 'bsp-schiene-1', titel: 'Schiene 1x', offen, bestellungen: 2, seit: '2026-10-10' },
        { sku: 'BSP-SATZ-3P', titel: 'Schiene 3er Set', offen: 1, bestellungen: 1, seit: '2026-10-12' }],
    },
    verkauf: { stand: ISO(JETZT - 300000), fehler: '', je_sku: [{ sku: 'BSP-SCHIENE-1', t7: 2, t30: 9 }] },
    einlagerung: { seit, je_sku: [{ sku: 'BSP-SCHIENE-1', gesamt }, { sku: 'BSP-UNBEKANNT', gesamt: 4 }] },
    bestand: { aktiv: true, stand: ISO(JETZT), je_sku: [{ sku: 'BSP-SCHIENE-1', bestand: 5 }] },
    artikel: { stand: ISO(JETZT - 600000), je_sku: [{ sku: 'BSP-SCHIENE-1', titel: 'Schiene 1x' }, { sku: 'BSP-SATZ-3P', titel: 'Schiene 3er Set' }] },
    unbekanntesFeld: 'fällt weg',
    ...extra,
  };
}

// Nachgebaute Packstation: antwortet je Anfrage mit antwort(req, res)
function fakePackstation(antwort) {
  const anfragen = [];
  const server = http.createServer((req, res) => { anfragen.push({ methode: req.method, pfad: req.url }); antwort(req, res); });
  return new Promise((ok) => server.listen(0, '127.0.0.1', () => ok({
    url: `http://127.0.0.1:${server.address().port}`, anfragen, stop: () => new Promise((r) => server.close(r)),
  })));
}
const jsonAntwort = (daten) => (req, res) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(daten)); };

// Katalog: Schiene (lager_sku BSP-SCHIENE-1, klein geschrieben) und Set mit 3 Schienen
function katalog(db) {
  db.prepare("INSERT INTO teil (id, name, material, lager_sku) VALUES (1, 'Schiene', 'PETG', 'bsp-schiene-1')").run();
  db.prepare("INSERT INTO artikel (sku, titel) VALUES ('bsp-satz-3p', 'Set')").run();
  db.prepare("INSERT INTO artikel_teil (sku, teil_id, menge) VALUES ('bsp-satz-3p', 1, 3)").run();
}

test('Adresse: nur http(s) ohne Zugangsdaten und Pfad – abgefragt wird immer genau /api/druckliste.json', () => {
  assert.strictEqual(lesen.packstationUrl('http://127.0.0.1:3000').href, 'http://127.0.0.1:3000/api/druckliste.json');
  assert.strictEqual(lesen.packstationUrl('http://100.64.0.20:3000/').href, 'http://100.64.0.20:3000/api/druckliste.json');
  for (const [falsch, grund] of [
    ['ftp://127.0.0.1', /nur http/], ['http://a:b@127.0.0.1:3000', /Zugangsdaten/], ['http://127.0.0.1:3000/admin', /ohne Pfad/],
    ['http://127.0.0.1:3000/?x=1', /ohne Pfad/], ['kein url', /gültige Adresse/],
  ]) assert.throws(() => lesen.packstationUrl(falsch), grund, falsch);
});

test('Prüfung: normalisiert (SKU groß, fremde Felder weg), lehnt Unsinn ab', () => {
  const d = lesen.pruefen(stand());
  assert.strictEqual(d.bestellungen.je_sku[0].sku, 'BSP-SCHIENE-1');
  assert.ok(!('unbekanntesFeld' in d));
  assert.ok(!('bestand' in d), 'Bestand wird nicht übernommen – auch wenn die Packstation ihn schickt');
  const kaputt = (aenderung) => { const s = stand(); aenderung(s); return () => lesen.pruefen(s); };
  assert.throws(kaputt((s) => { s.version = 2; }), /Version/);
  assert.throws(kaputt((s) => { s.bestellungen.je_sku[0].sku = 'X Y<script>'; }), /ungültige SKU/);
  assert.throws(kaputt((s) => { s.bestellungen.je_sku[1].sku = 'BSP-SCHIENE-1'; }), /doppelt/);
  assert.throws(kaputt((s) => { s.bestellungen.je_sku[0].offen = -1; }), /ungültige Werte/);
  assert.throws(kaputt((s) => { s.bestellungen.je_sku[0].offen = 1.5; }), /ungültige Werte/);
  assert.throws(kaputt((s) => { s.erzeugt = 'gestern'; }), /erzeugt/);
  assert.throws(kaputt((s) => { s.einlagerung.seit = 123; }), /einlagerung.seit/);
  // Titel mit Steuerzeichen wird bereinigt und gekürzt
  const t = stand();
  t.artikel.je_sku[0].titel = `A\u0000B${'x'.repeat(300)}`;
  assert.strictEqual(lesen.pruefen(t).artikel.je_sku[0].titel.length, 120);
});

test('Abruf gegen eine nachgebaute Packstation: GET auf genau einen Pfad; Fehler, Umleitung, Übergröße', async () => {
  const ok = await fakePackstation(jsonAntwort(stand()));
  try {
    const d = await lesen.druckliste(ok.url);
    assert.strictEqual(d.version, 1);
    assert.deepStrictEqual(ok.anfragen, [{ methode: 'GET', pfad: '/api/druckliste.json' }]);
  } finally { await ok.stop(); }

  const um = await fakePackstation((req, res) => { res.writeHead(302, { location: 'http://127.0.0.1:1/x' }); res.end(); });
  try { await assert.rejects(lesen.druckliste(um.url), /nicht erreichbar/); } finally { await um.stop(); }

  const fehl = await fakePackstation((req, res) => { res.writeHead(500); res.end('kaputt'); });
  try { await assert.rejects(lesen.druckliste(fehl.url), /HTTP 500/); } finally { await fehl.stop(); }

  const gross = await fakePackstation((req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(`{"x":"${'a'.repeat(lesen.MAX_BYTES + 10)}"}`);
  });
  try { await assert.rejects(lesen.druckliste(gross.url), /zu groß/); } finally { await gross.stop(); }

  const keinJson = await fakePackstation((req, res) => { res.writeHead(200); res.end('<html>'); });
  try { await assert.rejects(lesen.druckliste(keinJson.url), /kein JSON/); } finally { await keinJson.stop(); }

  await assert.rejects(lesen.druckliste('http://127.0.0.1:1'), /nicht erreichbar/);
});

test('Dienst: speichert den Stand; Einlagerungen buchen Abgang über Stückliste bzw. Lager-SKU (ohne Rücksicht auf Groß-/Kleinschreibung)', async () => {
  let aktuell = stand({ gesamt: 10 });
  const fake = await fakePackstation((req, res) => jsonAntwort(aktuell)(req, res));
  const db = testDb();
  katalog(db);
  db.prepare("INSERT INTO lagerbuchung (teil_id, zeit, menge, grund) VALUES (1, 0, 20, 'druck')").run();
  const dienst = packstation.erstellen({ db, config: { PACKSTATION_URL: fake.url }, log: stillesLog },
    { uhr: () => JETZT, taktMs: 0, ersterAbrufMs: 1e9 });
  try {
    // 1. Abruf: nur Ausgangswerte, nichts gebucht
    let erg = await dienst.abrufen();
    assert.strictEqual(erg.ok, true);
    assert.strictEqual(erg.abgang.neuBasis, true);
    assert.strictEqual(lager.bestandTeil(db, 1), 20);
    assert.strictEqual(packstation.standLesen(db).daten.bestellungen.je_sku[0].sku, 'BSP-SCHIENE-1');
    // 2. Abruf: 4 Schienen versandfertig, 2 SKU ohne Stückliste
    aktuell = stand({ gesamt: 14 });
    aktuell.einlagerung.je_sku[1].gesamt = 6;
    erg = await dienst.abrufen();
    assert.deepStrictEqual(erg.abgang.gebucht, [{ sku: 'BSP-SCHIENE-1', delta: 4 }]);
    assert.deepStrictEqual(erg.abgang.ohneTeile, ['BSP-UNBEKANNT']);
    assert.strictEqual(lager.bestandTeil(db, 1), 16, '20 gedruckt − 4 versandfertig');
    assert.match(db.prepare("SELECT notiz FROM lagerbuchung WHERE grund = 'abgang'").get().notiz, /4× BSP-SCHIENE-1/);
    // Korrektur an der Packstation (−1) bucht zurück
    aktuell = stand({ gesamt: 13 });
    await dienst.abrufen();
    assert.strictEqual(lager.bestandTeil(db, 1), 17);
    // neuer Zähler (seit geändert): neu anfangen, nichts nachbuchen
    aktuell = stand({ gesamt: 1, seit: '2026-10-20T06:00:00.000Z' });
    erg = await dienst.abrufen();
    assert.strictEqual(erg.abgang.neuBasis, true);
    assert.strictEqual(lager.bestandTeil(db, 1), 17);
    assert.strictEqual(dienst.status().fehler, null);
    assert.strictEqual(dienst.status().ohneTeile.length, 0);
  } finally {
    dienst.stop();
    await fake.stop();
  }
});

test('Dienst: Set-SKU über die Stückliste (3 Teile je Stück); Fehler behalten den letzten Stand', async () => {
  const db = testDb();
  katalog(db);
  let aktuell = stand();
  aktuell.einlagerung.je_sku = [{ sku: 'BSP-SATZ-3P', gesamt: 1 }];
  let antwort = jsonAntwort(aktuell);
  const fake = await fakePackstation((req, res) => antwort(req, res));
  const dienst = packstation.erstellen({ db, config: { PACKSTATION_URL: fake.url }, log: stillesLog },
    { uhr: () => JETZT, taktMs: 0, ersterAbrufMs: 1e9 });
  try {
    await dienst.abrufen();
    aktuell = stand();
    aktuell.einlagerung.je_sku = [{ sku: 'BSP-SATZ-3P', gesamt: 3 }];
    antwort = jsonAntwort(aktuell);
    await dienst.abrufen();
    assert.strictEqual(lager.bestandTeil(db, 1), -6, '2 Sets = 6 Schienen abgebucht');
    antwort = (req, res) => { res.writeHead(503); res.end(); };
    const erg = await dienst.abrufen();
    assert.strictEqual(erg.ok, false);
    assert.match(dienst.status().fehler, /HTTP 503/);
    assert.ok(packstation.standLesen(db), 'letzter gültiger Stand bleibt');
  } finally {
    dienst.stop();
    await fake.stop();
  }
});

test('Dienst ohne oder mit falscher Adresse bleibt aus', () => {
  const db = testDb();
  assert.strictEqual(packstation.erstellen({ db, config: {}, log: stillesLog }).aktiv, false);
  const falsch = packstation.erstellen({ db, config: { PACKSTATION_URL: 'http://x:y@h' }, log: stillesLog });
  assert.strictEqual(falsch.aktiv, false);
  assert.match(falsch.grund, /Zugangsdaten/);
});

test('Bedarfsquelle „packstation": offene Mengen, Hinweise bei fehlendem oder altem Stand', () => {
  const db = testDb();
  let b = bedarf.bedarfLesen(db, 'packstation', { jetzt: JETZT });
  assert.strictEqual(b.deaktiviert, true);
  assert.match(b.hinweis, /Noch kein Stand/);
  packstation.standSpeichern(db, lesen.pruefen(stand({ bestellStand: null })), JETZT);
  b = bedarf.bedarfLesen(db, 'packstation', { jetzt: JETZT });
  assert.strictEqual(b.deaktiviert, true);
  assert.match(b.hinweis, /noch keine Bestellungen geladen/);
  packstation.standSpeichern(db, lesen.pruefen(stand()), JETZT);
  b = bedarf.bedarfLesen(db, 'packstation', { jetzt: JETZT });
  assert.ok(!b.deaktiviert && !b.hinweis);
  assert.deepStrictEqual(b.eintraege.map((e) => [e.sku, e.menge]), [['BSP-SCHIENE-1', 3], ['BSP-SATZ-3P', 1]]);
  b = bedarf.bedarfLesen(db, 'packstation', { jetzt: JETZT + 30 * 3600000 });
  assert.match(b.hinweis, /30 h alt/);
  // Fehler der Packstation: Stand wirkt frisch, ist es aber nicht → Warnung
  const mitFehler = stand();
  mitFehler.bestellungen.fehler = 'Shop: HTTP 500';
  packstation.standSpeichern(db, lesen.pruefen(mitFehler), JETZT);
  b = bedarf.bedarfLesen(db, 'packstation', { jetzt: JETZT });
  assert.match(b.hinweis, /können veraltet sein, auch wenn der Stand frisch aussieht/);
});

test('Druckplan löst Packstation-SKUs ohne Rücksicht auf Groß-/Kleinschreibung auf', () => {
  const { jeTeil, unbekannt } = explodieren(
    [{ sku: 'BSP-SATZ-3P', menge: 2 }, { sku: 'BSP-SCHIENE-1', menge: 1 }, { sku: 'BSP-NEU', menge: 5 }],
    [{ sku: 'bsp-satz-3p', teil_id: 1, menge: 3 }],
    [{ id: 1, lager_sku: 'bsp-schiene-1' }],
  );
  assert.strictEqual(jeTeil.get(1), 7);
  assert.deepStrictEqual(unbekannt, [{ sku: 'BSP-NEU', menge: 5 }]);
});

test('Katalog: Artikel aus der Packstation übernehmen – vorhandene bleiben', () => {
  const db = testDb();
  assert.throws(() => artikelAusPackstation(db), /Noch kein Stand/);
  db.prepare("INSERT INTO artikel (sku, titel) VALUES ('bsp-schiene-1', 'Eigener Titel')").run();
  packstation.standSpeichern(db, lesen.pruefen(stand()), JETZT);
  const erg = artikelAusPackstation(db);
  assert.strictEqual(erg.neu, 1);
  assert.deepStrictEqual(db.prepare('SELECT sku, titel FROM artikel ORDER BY sku').all(),
    [{ sku: 'BSP-SATZ-3P', titel: 'Schiene 3er Set' }, { sku: 'bsp-schiene-1', titel: 'Eigener Titel' }]);
  assert.strictEqual(artikelAusPackstation(db).neu, 0, 'zweimal übernehmen legt nichts doppelt an');
});

test('Einstellungen: Bedarfsquelle wählbar (von Hand / HTTP), andere Werte abgelehnt; Status sichtbar', async () => {
  const app = starten({
    PORT: 0, DB_DATEI: ':memory:', SIM_ALLE: true, LOGIN_AUS: true,
    DRUCKER_DATEI: path.join(__dirname, '..', 'seed', 'demo-drucker.json'), log: stillesLog,
  });
  try {
    const basis = `http://127.0.0.1:${app.server.address().port}`;
    const senden = (quelle) => fetch(`${basis}/einstellungen/betrieb`, {
      method: 'POST', redirect: 'manual', headers: { 'sec-fetch-site': 'same-origin' },
      body: new URLSearchParams({ betriebsstunden: '20', lieferzeit_tage: '98', puffer_tage: '14', bedarfsquelle: quelle }),
    });
    assert.match((await senden('packstation')).headers.get('location'), /m=Gespeichert/);
    assert.strictEqual(app.ctx.db.prepare("SELECT wert FROM einstellung WHERE schluessel = 'bedarfsquelle'").get().wert, 'packstation');
    assert.match(decodeURIComponent((await senden('shop')).headers.get('location')), /Bedarfsquelle: nur „von Hand“ oder/);
    assert.strictEqual(app.ctx.db.prepare("SELECT wert FROM einstellung WHERE schluessel = 'bedarfsquelle'").get().wert, 'packstation');
    const html = await (await fetch(`${basis}/einstellungen`)).text();
    assert.ok(html.includes('<option value="packstation" selected>'));
    assert.ok(html.includes('Bedarfsquelle</span><span>aus – DEMAND_SOURCE_URL ist nicht gesetzt.'));
    const plan = await (await fetch(`${basis}/druckplan`)).text();
    assert.ok(plan.includes('Noch kein Stand von der Bedarfsquelle'));
  } finally {
    await app.stoppen();
  }
});

test('Statisch: fetch( kommt in src/ nur in nurLesen.js und packstation/lesen.js vor (Browser-Skripte ausgenommen)', () => {
  const src = path.join(__dirname, '..', 'src');
  const erlaubt = new Set([path.join(src, 'drucker', 'nurLesen.js'), path.join(src, 'packstation', 'lesen.js')]);
  const treffer = [];
  let dateien = 0;
  (function durchsuchen(ordner) {
    for (const e of fs.readdirSync(ordner, { withFileTypes: true })) {
      const p = path.join(ordner, e.name);
      if (e.isDirectory()) { if (p !== path.join(src, 'web', 'public')) durchsuchen(p); continue; }
      if (!e.isFile() || !/\.(c?m?js)$/.test(e.name)) continue;
      dateien += 1;
      if (/\bfetch\s*\(/.test(fs.readFileSync(p, 'utf8')) && !erlaubt.has(p)) treffer.push(path.relative(src, p));
    }
  }(src));
  assert.ok(dateien > 30, 'src/ wurde durchsucht');
  assert.deepStrictEqual(treffer, [], `fetch( außerhalb der erlaubten Dateien: ${treffer.join(', ')}`);
});
