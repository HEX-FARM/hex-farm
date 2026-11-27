const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const auth = require('../src/web/auth');
const { stillesLog } = require('./helfer/testDb');
const { zipBauen } = require('./helfer/zipBauen');
const { pngKodieren } = require('../tools/icons-erzeugen');

// Weiterleitung ohne die Signatur der Meldung (&ms=…, routen.js)
const ohneMs = (l) => String(l).replace(/&ms=[^&#]*/, '');

const DRUCKER_DATEI = path.join(__dirname, '..', 'seed', 'demo-drucker.json');
const GRENZE = 64 * 1024; // statt 50 MB, damit der 413-Test klein bleibt

function png(breite, hoehe, farbe) {
  const pixel = Buffer.alloc(breite * hoehe * 4);
  for (let i = 0; i < breite * hoehe; i += 1) pixel.set(farbe, i * 4);
  return pngKodieren(breite, hoehe, pixel);
}

async function appStarten(extra = {}) {
  const datenDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hexfarm-katalogbild-'));
  const laufend = require('./helfer/server').starten({
    PORT: 0, DB_DATEI: ':memory:', DATEN_DIR: datenDir, SIM_ALLE: true, LOGIN_AUS: true, DRUCKER_DATEI,
    BILD_UPLOAD_MAX: GRENZE, log: stillesLog, ...extra,
  });
  if (!laufend.server.listening) await new Promise((r) => laufend.server.once('listening', r));
  const basis = `http://127.0.0.1:${laufend.server.address().port}`;
  const druckdatei = (name) => Number(laufend.ctx.db.prepare('INSERT INTO druckdatei (name, muster) VALUES (?, ?)').run(name, name.toLowerCase()).lastInsertRowid);
  const ende = async () => {
    await laufend.stoppen();
    fs.rmSync(datenDir, { recursive: true, force: true });
  };
  return { ...laufend, basis, datenDir, druckdatei, ende };
}

const hochladen = (app, id, body, typ = 'application/octet-stream', kopf = {}) => fetch(`${app.basis}/katalog/druckdatei/${id}/bild`, {
  method: 'POST', headers: { 'Content-Type': typ, ...kopf }, body, redirect: 'manual',
});

test('Teil-Bild: PNG und .3mf hochladen, ausliefern, auf der Katalogseite zeigen, entfernen', { timeout: 30000 }, async () => {
  const app = await appStarten();
  try {
    const id = app.druckdatei('Schiene');
    const rot = png(8, 6, [200, 0, 0, 255]);

    let r = await hochladen(app, id, rot);
    assert.strictEqual(r.status, 200);
    assert.deepStrictEqual(await r.json(), { ok: true, meldung: 'Bild gespeichert (8×6 px).' });
    const stand1 = app.ctx.db.prepare('SELECT bild_stand FROM druckdatei WHERE id = ?').get(id).bild_stand;
    assert.ok(stand1 > 0);
    assert.ok(fs.readFileSync(path.join(app.datenDir, 'bilder', `druckdatei-${id}.png`)).equals(rot));

    r = await fetch(`${app.basis}/bilder/druckdatei/${id}.png?v=${stand1}`);
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.headers.get('content-type'), 'image/png');
    assert.strictEqual(r.headers.get('cache-control'), 'private, max-age=31536000, immutable');
    assert.strictEqual(r.headers.get('x-content-type-options'), 'nosniff');
    assert.ok(Buffer.from(await r.arrayBuffer()).equals(rot));

    // geslicte .3mf (ZIP64 wie miniz) → Vorschau der Platte 1
    const blau = png(12, 12, [0, 0, 200, 255]);
    const dreimf = zipBauen([
      { name: '[Content_Types].xml', daten: '<Types/>' },
      { name: '3D/3dmodel.model', daten: Buffer.alloc(20000, 0x41) },
      { name: 'Metadata/plate_1.png', daten: blau },
      { name: 'Metadata/plate_1_small.png', daten: rot },
      { name: 'Metadata/thumbnail.png', daten: rot },
    ], { zip64: true });
    await new Promise((x) => setTimeout(x, 5));
    r = await hochladen(app, id, dreimf);
    assert.strictEqual(r.status, 200);
    assert.strictEqual((await r.json()).meldung, 'Bild gespeichert (12×12 px).');
    const stand2 = app.ctx.db.prepare('SELECT bild_stand FROM druckdatei WHERE id = ?').get(id).bild_stand;
    assert.ok(stand2 > stand1, 'neuer Stand = neue URL');
    assert.ok(Buffer.from(await (await fetch(`${app.basis}/bilder/druckdatei/${id}.png`)).arrayBuffer()).equals(blau));

    // Katalogseite: Vorschau, Upload-Feld, Skript, Entfernen-Formular
    const seite = await (await fetch(`${app.basis}/katalog`)).text();
    assert.ok(seite.includes(`src="/bilder/druckdatei/${id}.png?v=${stand2}"`), 'Vorschaubild');
    assert.ok(seite.includes(`data-bild-upload="/katalog/druckdatei/${id}/bild"`), 'Upload-Feld');
    assert.ok(seite.includes(`data-max="${GRENZE}"`), 'Grenze an den Browser');
    assert.ok(seite.includes(`action="/katalog/druckdatei/${id}/bild-loeschen"`), 'Entfernen');
    assert.match(seite, /<script src="\/static\/katalog\.js\?v=[^"]+" defer><\/script>/);
    assert.doesNotMatch(seite, /<script>(?!\s*<\/script>)/, 'kein Inline-JS');
    // Name landet escapt in alt/aria-label/data-bestaetigen
    const boese = app.druckdatei('"><img src=x onerror=alert(1)>„');
    assert.strictEqual((await hochladen(app, boese, rot)).status, 200);
    const seite2 = await (await fetch(`${app.basis}/katalog`)).text();
    assert.ok(!seite2.includes('<img src=x'), 'kein rohes HTML aus dem Namen');
    assert.ok(seite2.includes('alt="Bild &quot;&gt;&lt;img src=x onerror=alert(1)&gt;„"'));
    assert.ok(seite2.includes('data-bestaetigen="Bild von „&quot;&gt;&lt;img src=x onerror=alert(1)&gt;„“ entfernen?"'));
    const js = await fetch(`${app.basis}/static/katalog.js`);
    assert.strictEqual(js.status, 200);
    // app.js ruft window.hexfarm[data-seite] auf – die Katalogseite hat jetzt ihren eigenen Bereich
    assert.match(await js.text(), /window\.hexfarm\.katalog = function/);
    assert.ok(seite.includes('<body class="app" data-seite="katalog">'), 'Seite und Skript passen zusammen');

    // Entfernen (Formular, PRG)
    r = await fetch(`${app.basis}/katalog/druckdatei/${id}/bild-loeschen`, { method: 'POST', redirect: 'manual' });
    assert.ok([302, 303].includes(r.status), String(r.status));
    assert.strictEqual(ohneMs(r.headers.get('location')), '/katalog?m=Bild%20entfernt.#druckdateien');
    assert.strictEqual(app.ctx.db.prepare('SELECT bild_stand FROM druckdatei WHERE id = ?').get(id).bild_stand, null);
    assert.ok(!fs.existsSync(path.join(app.datenDir, 'bilder', `druckdatei-${id}.png`)));
    assert.strictEqual((await fetch(`${app.basis}/bilder/druckdatei/${id}.png`)).status, 404);
    const ohne = await (await fetch(`${app.basis}/katalog`)).text();
    assert.ok(!ohne.includes(`/bilder/druckdatei/${id}.png`));
    assert.ok(ohne.includes('kein Bild'));
  } finally {
    await app.ende();
  }
});

test('Teil-Bild: falsche Inhalte, Typen, Größen, IDs und fremde Herkunft', { timeout: 30000 }, async () => {
  const app = await appStarten();
  try {
    const id = app.druckdatei('Klammer');
    const ohneBild = app.druckdatei('Ohne Bild');
    const bildDir = path.join(app.datenDir, 'bilder');
    const antwort = async (r) => ({ status: r.status, ...(await r.json()) });

    let a = await antwort(await hochladen(app, id, Buffer.from('<svg onload="alert(1)"/>')));
    assert.deepStrictEqual([a.status, a.ok], [422, false]);
    assert.match(a.meldung, /Weder PNG noch \.3mf/);
    a = await antwort(await hochladen(app, id, zipBauen([{ name: '3D/3dmodel.model', daten: 'x' }])));
    assert.strictEqual(a.status, 422);
    assert.match(a.meldung, /Keine Vorschau/);
    a = await antwort(await hochladen(app, id, zipBauen([{ name: 'Metadata/plate_1.png', daten: png(4, 4, [1, 1, 1, 255]), flags: 1 }])));
    assert.strictEqual(a.status, 422);
    assert.match(a.meldung, /verschlüsselt/);
    // zu große Kantenlänge
    const riesenKopf = png(1, 1, [0, 0, 0, 255]);
    riesenKopf.writeUInt32BE(4096, 16);
    a = await antwort(await hochladen(app, id, riesenKopf));
    assert.strictEqual(a.status, 422);
    a = await antwort(await hochladen(app, id, Buffer.alloc(0)));
    assert.strictEqual(a.status, 400);

    // falscher Content-Type
    a = await antwort(await hochladen(app, id, png(2, 2, [0, 0, 0, 255]), 'image/png'));
    assert.deepStrictEqual([a.status, a.ok], [415, false]);
    a = await antwort(await hochladen(app, id, 'a=b', 'application/x-www-form-urlencoded'));
    assert.strictEqual(a.status, 415);
    // gzip-komprimierter Upload wird nicht entpackt
    a = await antwort(await hochladen(app, id, Buffer.from([0x1f, 0x8b, 8, 0]), 'application/octet-stream', { 'Content-Encoding': 'gzip' }));
    assert.strictEqual(a.status, 415);

    // über der Grenze → 413 als JSON
    a = await antwort(await hochladen(app, id, Buffer.alloc(GRENZE + 1000, 1)));
    assert.deepStrictEqual([a.status, a.ok], [413, false]);
    assert.strictEqual(a.meldung, 'Datei zu groß (höchstens 64 KB)');

    // unbekannte/ungültige IDs
    for (const falsch of ['999', 'abc', '0', '-1', '1.5', '01', `${id}abc`, '%2E%2E']) {
      // (%2E%2E macht fetch zu „..“ → trifft gar keine Bild-Route, auch 404)
      assert.strictEqual((await hochladen(app, falsch, png(2, 2, [0, 0, 0, 255]))).status, 404, falsch);
      assert.strictEqual((await fetch(`${app.basis}/bilder/druckdatei/${falsch}.png`)).status, 404, falsch);
    }
    assert.strictEqual((await fetch(`${app.basis}/bilder/druckdatei/..%2F..%2Fetc%2Fpasswd.png`)).status, 404);
    assert.strictEqual((await fetch(`${app.basis}/bilder/druckdatei/${id}.png.png`)).status, 404);
    assert.strictEqual((await fetch(`${app.basis}/bilder/druckdatei/${ohneBild}.png`)).status, 404, 'noch kein Bild');
    const r = await fetch(`${app.basis}/katalog/druckdatei/abc/bild-loeschen`, { method: 'POST', redirect: 'manual' });
    assert.match(ohneMs(r.headers.get('location')), /^\/katalog\?f=Druckdatei%20nicht%20gefunden#druckdateien$/);

    // fremde Seite darf nicht hochladen (Herkunftsprüfung)
    const fremd = await hochladen(app, id, png(2, 2, [0, 0, 0, 255]), 'application/octet-stream', { Origin: 'http://boese.example' });
    assert.strictEqual(fremd.status, 403);
    const fremd2 = await hochladen(app, id, png(2, 2, [0, 0, 0, 255]), 'application/octet-stream', { 'Sec-Fetch-Site': 'cross-site' });
    assert.strictEqual(fremd2.status, 403);

    // nichts davon hat ein Bild abgelegt
    assert.ok(!fs.existsSync(bildDir) || fs.readdirSync(bildDir).length === 0, 'keine Datei geschrieben');
    assert.strictEqual(app.ctx.db.prepare('SELECT COUNT(*) AS n FROM druckdatei WHERE bild_stand IS NOT NULL').get().n, 0);
  } finally {
    await app.ende();
  }
});

test('Teil-Bild: Routen verlangen Login, Manifest und Symbole bleiben offen', { timeout: 30000 }, async () => {
  const app = await appStarten({ LOGIN_AUS: false, LOGIN_HASH: auth.hashErzeugen('ein-langes-passwort', 1024), SESSION_SECRET: 'test-geheimnis-123' });
  try {
    const id = app.druckdatei('Geheim');
    // Bild direkt ablegen, damit „ausliefern“ ohne Login wirklich etwas zu verweigern hätte
    require('../src/katalog/bild').speichern(app.datenDir, id, png(2, 2, [5, 5, 5, 255]));
    app.ctx.db.prepare('UPDATE druckdatei SET bild_stand = 1 WHERE id = ?').run(id);

    const holen = await fetch(`${app.basis}/bilder/druckdatei/${id}.png`, { redirect: 'manual' });
    assert.ok([302, 303, 401].includes(holen.status), `Bild ohne Login: ${holen.status}`);
    assert.notStrictEqual(holen.headers.get('content-type'), 'image/png');

    const hoch = await hochladen(app, id, png(3, 3, [9, 9, 9, 255]));
    assert.ok([302, 303, 401].includes(hoch.status), `Upload ohne Login: ${hoch.status}`);
    const weg = await fetch(`${app.basis}/katalog/druckdatei/${id}/bild-loeschen`, { method: 'POST', redirect: 'manual' });
    assert.ok([302, 303, 401].includes(weg.status));
    assert.doesNotMatch(String(ohneMs(weg.headers.get('location'))), /Bild%20entfernt/);
    assert.strictEqual(app.ctx.db.prepare('SELECT bild_stand FROM druckdatei WHERE id = ?').get(id).bild_stand, 1, 'unverändert');
    assert.ok(fs.readFileSync(path.join(app.datenDir, 'bilder', `druckdatei-${id}.png`)).equals(png(2, 2, [5, 5, 5, 255])));

    // Chrome lädt Manifest und Symbole ohne Anmeldung
    const manifest = await fetch(`${app.basis}/static/manifest.webmanifest`, { redirect: 'manual' });
    assert.strictEqual(manifest.status, 200);
    assert.match(manifest.headers.get('content-type'), /^application\/manifest\+json/);
    assert.strictEqual((await manifest.json()).short_name, 'HEX-FARM');
    for (const [datei, typ] of [['icon-192.png', 'image/png'], ['icon-512.png', 'image/png'], ['icon-maskable-512.png', 'image/png'],
      ['apple-touch-icon.png', 'image/png'], ['icon.svg', 'image/svg+xml']]) {
      const r = await fetch(`${app.basis}/static/${datei}`, { redirect: 'manual' });
      assert.strictEqual(r.status, 200, datei);
      assert.strictEqual(r.headers.get('content-type').split(';')[0], typ, datei);
    }
  } finally {
    await app.ende();
  }
});
