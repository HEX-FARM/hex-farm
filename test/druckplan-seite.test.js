// Druckplan-Seite: alle Formulare über die echte App (Bedarf, CSV, übernehmen, gestartet an, verwerfen)
// und die Anzeige der Packstation-Quelle
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const { testDb, stillesLog } = require('./helfer/testDb');
const { starten } = require('./helfer/server');
const { seiteDruckplan } = require('../src/web/seiten/druckplan');
const packstation = require('../src/packstation');
const lesen = require('../src/packstation/lesen');

// Weiterleitung ohne die Signatur der Meldung (&ms=…, routen.js)
const ohneMs = (l) => String(l).replace(/&ms=[^&#]*/, '');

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

const post = (basis, pfad, felder) => fetch(`${basis}${pfad}`, {
  method: 'POST', redirect: 'manual', headers: { 'sec-fetch-site': 'same-origin' }, body: new URLSearchParams(felder),
});

// Weiterleitung zurück auf /druckplan → { m, f }
async function antwort(r) {
  assert.strictEqual(r.status, 302);
  const u = new URL(ohneMs(r.headers.get('location')), 'http://x');
  assert.strictEqual(u.pathname, '/druckplan');
  return { m: u.searchParams.get('m'), f: u.searchParams.get('f') };
}

function katalog(db) {
  db.prepare("INSERT INTO teil (id, name, material, db_stueck) VALUES (1, 'Schiene', 'PETG', 6)").run();
  db.prepare("INSERT INTO druckdatei (id, name, muster, platten, minuten_platte, gramm_platte, material) VALUES (10, 'Schiene', '', 1, 540, 300, 'PETG')").run();
  db.prepare('INSERT INTO druckdatei_teil VALUES (10, 1, 1)').run();
  db.prepare("INSERT INTO artikel (sku) VALUES ('BSP-SCHIENE-3')").run();
  db.prepare("INSERT INTO artikel_teil VALUES ('BSP-SCHIENE-3', 1, 3)").run();
}

const bedarf = (db) => db.prepare('SELECT sku, menge FROM bedarf_manuell ORDER BY sku').all().map((z) => `${z.sku}=${z.menge}`);

test('Bedarf von Hand: setzen, ändern, mit 0 löschen – leeres Feld oder Unsinn ändert nichts', async () => {
  await mitApp(async (app, basis) => {
    const { db } = app.ctx;
    assert.deepStrictEqual(await antwort(await post(basis, '/druckplan/bedarf', { sku: ' BSP-SCHIENE-3 ', menge: '2' })), { m: 'Bedarf BSP-SCHIENE-3: 2.', f: null });
    assert.deepStrictEqual(bedarf(db), ['BSP-SCHIENE-3=2']);
    await post(basis, '/druckplan/bedarf', { sku: 'BSP-SCHIENE-3', menge: '5' });
    assert.deepStrictEqual(bedarf(db), ['BSP-SCHIENE-3=5']);

    // geleertes Feld ist kein „0 = löschen"
    for (const menge of ['', '  ', '-1', '1.5', 'abc']) {
      const { f } = await antwort(await post(basis, '/druckplan/bedarf', { sku: 'BSP-SCHIENE-3', menge }));
      assert.strictEqual(f, 'Menge muss eine ganze Zahl ≥ 0 sein', `Menge „${menge}"`);
    }
    assert.strictEqual((await antwort(await post(basis, '/druckplan/bedarf', { sku: '  ', menge: '3' }))).f, 'SKU fehlt');
    assert.deepStrictEqual(bedarf(db), ['BSP-SCHIENE-3=5'], 'nach falschen Eingaben unverändert');

    assert.strictEqual((await antwort(await post(basis, '/druckplan/bedarf', { sku: 'BSP-SCHIENE-3', menge: '0' }))).m, 'Bedarf für BSP-SCHIENE-3 gelöscht.');
    assert.deepStrictEqual(bedarf(db), []);

    // die Bearbeiten-Felder in der Tabelle sind Pflichtfelder
    await post(basis, '/druckplan/bedarf', { sku: 'BSP-SCHIENE-3', menge: '1' });
    const html = await (await fetch(`${basis}/druckplan`)).text();
    assert.match(html, /<input class="menge" form="b-BSP-SCHIENE-3" type="number" name="menge" min="0" step="1" value="1" required/);
  });
});

test('Bedarf als CSV: ersetzt alles; bei Fehlern wird nichts gespeichert und höchstens 5 Fehler genannt', async () => {
  await mitApp(async (app, basis) => {
    const { db } = app.ctx;
    await post(basis, '/druckplan/bedarf', { sku: 'ALT', menge: '9' });
    let a = await antwort(await post(basis, '/druckplan/bedarf/csv', { csv: 'sku;menge\nBSP-SCHIENE-3;4\nBSP-KLEMME-40;1\nBSP-SCHIENE-3;1' }));
    assert.strictEqual(a.m, '2 SKUs aus der CSV übernommen.');
    assert.deepStrictEqual(bedarf(db), ['BSP-KLEMME-40=1', 'BSP-SCHIENE-3=5'], 'ALT ersetzt, doppelte SKU summiert (nach SKU sortiert)');
    a = await antwort(await post(basis, '/druckplan/bedarf/csv', { csv: 'BSP-SCHIENE-3;2' }));
    assert.strictEqual(a.m, '1 SKU aus der CSV übernommen.');

    a = await antwort(await post(basis, '/druckplan/bedarf/csv', { csv: 'sku;menge\nA;x\n;3\nB;-1' }));
    assert.strictEqual(a.f, 'CSV nicht übernommen – Zeile 2: Menge „x" bei A ist keine ganze Zahl ≥ 0 · Zeile 3: SKU fehlt · Zeile 4: Menge „-1" bei B ist keine ganze Zahl ≥ 0');
    const sieben = Array.from({ length: 7 }, (_, i) => `S${i};x`).join('\n');
    a = await antwort(await post(basis, '/druckplan/bedarf/csv', { csv: sieben }));
    assert.strictEqual(a.f.split(' · ').length, 5);
    assert.ok(a.f.endsWith(' …'), 'mehr als 5 Fehler: Auslassung');
    assert.deepStrictEqual(bedarf(db), ['BSP-SCHIENE-3=2'], 'fehlerhafte CSV ändert nichts');
  });
});

test('Aufträge: übernehmen, gestartet an (Teilung), sofort starten, verwerfen – Fehler landen als Meldung', async () => {
  await mitApp(async (app, basis) => {
    const { db } = app.ctx;
    katalog(db);
    // die simulierten Drucker drucken zufällig – ohne laufende Jobs verknüpft „gestartet an" nichts (Ablauf: plan-warteschlange)
    app.ctx.dienste.jobs.stop();
    db.prepare("DELETE FROM job WHERE ergebnis = 'laeuft'").run();
    await post(basis, '/druckplan/bedarf', { sku: 'BSP-SCHIENE-3', menge: '2' });
    let html = await (await fetch(`${basis}/druckplan`)).text();
    // leerer Abschnitt: Muster „leer" (blasses Symbol, ein Satz) in der Karte „Warteschlange"
    assert.match(html, /<section class="abschnitt" id="warteschlange"><div class="ab-kopf"><h2>Warteschlange<\/h2><\/div><div class="leerstand"><svg[^>]*>[\s\S]*?<\/svg><p>Die Warteschlange ist leer – freie Drucker bekommen Vorschläge aus dem Plan\.<\/p><\/div>/);

    let a = await antwort(await post(basis, '/druckplan/uebernehmen', { druckdatei_id: '10', platten: '6' }));
    const [, plan] = a.m.match(/^Auftrag #(\d+) übernommen – hinten in der Warteschlange\.$/);
    html = await (await fetch(`${basis}/druckplan`)).text();
    // am Handy eine Karte: Platz und Nummer als Titel, übrige Zellen beschriftet, Knöpfe darunter
    assert.match(html, new RegExp(`<td data-label="Platz"><b>1</b><div class="klein">#${plan}</div></td>\\s*`
      + '<td class="l" data-label="Teil / Druckdatei"><b>Schiene</b><div class="klein">Schiene</div>'));
    assert.ok(html.includes('<td data-label="Platten">6</td>') && html.includes('<td data-label="Druckzeit">2 d 6 h</td>'));
    assert.ok(html.includes('<table class="tabelle karten-handy warteschlange"><thead><tr><th>Platz</th>'));
    assert.ok(html.includes('<td class="aktionen-zelle"><div class="aktionen">'));
    assert.ok(html.includes(`action="/druckplan/auftrag/${plan}/verwerfen" data-bestaetigen="Auftrag #${plan} verwerfen?"`));

    a = await antwort(await post(basis, '/druckplan/starten', { auftrag_id: plan, drucker_id: 'p2s-1' }));
    assert.match(a.m, /^Auftrag #\d+ läuft auf P2S-1\.$/);
    assert.deepStrictEqual(db.prepare("SELECT status, platten, drucker_id FROM druckauftrag ORDER BY id").all().map((z) => `${z.status}:${z.platten}:${z.drucker_id}`),
      ['geplant:5:null', 'gestartet:1:p2s-1'], '1 Platte gestartet, Rest bleibt geplant');

    // sofort starten (ohne übernommenen Auftrag); zweiter Start auf demselben Drucker schließt den ersten
    a = await antwort(await post(basis, '/druckplan/starten', { druckdatei_id: '10', platten: '1', drucker_id: 'a1-1' }));
    assert.match(a.m, /^Auftrag #\d+ läuft auf A1 PrintFlow\.$/);
    a = await antwort(await post(basis, '/druckplan/starten', { druckdatei_id: '10', drucker_id: 'a1-1' }));
    assert.match(a.m, /^Auftrag #\d+ läuft auf A1 PrintFlow\. Vorheriger Auftrag dort als fertig markiert\.$/, 'ohne Platten-Angabe: 1');

    a = await antwort(await post(basis, `/druckplan/auftrag/${plan}/verwerfen`, {}));
    assert.strictEqual(a.m, `Auftrag #${plan} verworfen.`);
    assert.strictEqual((await antwort(await post(basis, `/druckplan/auftrag/${plan}/verwerfen`, {}))).f, 'Auftrag nicht gefunden oder schon abgeschlossen');

    // falsche Eingaben: Meldung statt Absturz, nichts angelegt
    const vorher = db.prepare('SELECT COUNT(*) AS n FROM druckauftrag').get().n;
    assert.strictEqual((await antwort(await post(basis, '/druckplan/uebernehmen', { druckdatei_id: '999', platten: '1' }))).f, 'Druckdatei nicht gefunden');
    assert.strictEqual((await antwort(await post(basis, '/druckplan/uebernehmen', { druckdatei_id: '10', platten: '0' }))).f, 'Platten muss eine ganze Zahl zwischen 1 und 999 sein');
    assert.strictEqual((await antwort(await post(basis, '/druckplan/starten', { druckdatei_id: '10', platten: '1', drucker_id: 'gibts-nicht' }))).f, 'Drucker nicht gefunden');
    assert.strictEqual((await antwort(await post(basis, '/druckplan/starten', { auftrag_id: '999', drucker_id: 'p2s-1' }))).f, 'Auftrag nicht gefunden');
    assert.strictEqual(db.prepare('SELECT COUNT(*) AS n FROM druckauftrag').get().n, vorher, 'Sofort-Start auf unbekanntem Drucker legt keinen Auftrag an');

    // Meldungen und Modellfilter aus der Adresse werden escaped angezeigt
    html = await (await fetch(`${basis}/druckplan?m=${encodeURIComponent('<b>ok</b>')}&f=${encodeURIComponent('<i>x</i>')}&modell=${encodeURIComponent('"><svg>')}`)).text();
    assert.ok(!html.includes('<b>ok</b>') && !html.includes('<i>x</i>') && !html.includes('"><svg>'));
  });
});

test('Warteschlange: anstellen mit Ziel, verschieben, Ziel ändern – zurück zum Abschnitt, Fehler als Meldung', async () => {
  await mitApp(async (app, basis) => {
    const { db } = app.ctx;
    katalog(db);
    const reihe = () => db.prepare(`SELECT id, platten, drucker_ziel FROM druckauftrag WHERE status = 'geplant'
      ORDER BY COALESCE(reihenfolge, 9e15), erstellt, id`).all().map((z) => `${z.platten}:${z.drucker_ziel || '-'}`);
    let r = await post(basis, '/druckplan/warteschlange', { druckdatei_id: '10', platten: '2', drucker_id: '' });
    assert.match(ohneMs(r.headers.get('location')), /^\/druckplan\?m=Auftrag%20%23\d+%20in%20der%20Warteschlange\.#warteschlange$/);
    await post(basis, '/druckplan/warteschlange', { druckdatei_id: '10', platten: '5', drucker_id: 'a1-1' });
    assert.deepStrictEqual(reihe(), ['2:-', '5:a1-1']);
    const zweiter = db.prepare('SELECT MAX(id) AS id FROM druckauftrag').get().id;
    let a = await antwort(await post(basis, `/druckplan/auftrag/${zweiter}/verschieben`, { richtung: 'oben' }));
    assert.strictEqual(a.m, `Auftrag #${zweiter} verschoben.`);
    assert.deepStrictEqual(reihe(), ['5:a1-1', '2:-']);
    a = await antwort(await post(basis, `/druckplan/auftrag/${zweiter}/verschieben`, { richtung: 'hoch' }));
    assert.strictEqual(a.m, `Auftrag #${zweiter} steht schon dort.`);
    a = await antwort(await post(basis, `/druckplan/auftrag/${zweiter}/ziel`, { drucker_id: '' }));
    assert.strictEqual(a.m, `Auftrag #${zweiter} für jeden passenden Drucker.`);
    assert.deepStrictEqual(reihe(), ['5:-', '2:-']);
    // Seite: Pfeile nur, wo es weitergeht; Ziel-Auswahl mit „jeder passende" und „nur …"
    const html = await (await fetch(`${basis}/druckplan`)).text();
    assert.ok(html.includes(`aria-label="Auftrag #${zweiter} nach unten"`) && !html.includes(`aria-label="Auftrag #${zweiter} nach oben"`));
    assert.ok(html.includes('<option value="">jeder passende</option>') && html.includes('<option value="a1-1">nur A1 PrintFlow</option>'));
    assert.ok(html.includes('<button class="gold" type="submit">+ In die Warteschlange</button>'));
    // falsche Eingaben
    assert.strictEqual((await antwort(await post(basis, `/druckplan/auftrag/${zweiter}/verschieben`, { richtung: 'quer' }))).f, 'Unbekannte Richtung');
    assert.strictEqual((await antwort(await post(basis, '/druckplan/auftrag/999/ziel', { drucker_id: '' }))).f, 'Auftrag nicht in der Warteschlange');
    assert.strictEqual((await antwort(await post(basis, '/druckplan/warteschlange', { druckdatei_id: '10', platten: '1', drucker_id: 'x' }))).f, 'Drucker nicht gefunden');
    assert.deepStrictEqual(reihe(), ['5:-', '2:-'], 'nach falschen Eingaben unverändert');
  });
});

test('Bedarfsquelle (HTTP): Stand mit Alter, Tabelle, „alles versandfertig", Warnung bei Abruf-Fehler', () => {
  const db = testDb();
  db.prepare("UPDATE einstellung SET wert = 'packstation' WHERE schluessel = 'bedarfsquelle'").run();
  const ctx = { db, manager: { liste: () => [] }, log: stillesLog, dienste: {}, config: {} };
  const jetzt = Date.now();
  const iso = (ms) => new Date(ms).toISOString();
  const stand = (je_sku, fehler = '') => lesen.pruefen({
    version: 1, packstation: 'v1', erzeugt: iso(jetzt),
    bestellungen: { stand: iso(jetzt - 12 * 60000 - 5000), fehler, je_sku },
    einlagerung: { seit: iso(jetzt - 86400000), je_sku: [] },
  });

  let html = seiteDruckplan(ctx, {});
  assert.ok(html.includes('Noch kein Bestellstand.'));
  assert.ok(html.includes('<p class="leer">Noch keine Daten von der Bedarfsquelle.</p>'));
  assert.ok(html.includes('<b>Bedarfsquelle: HTTP.</b>'));

  packstation.standSpeichern(db, stand([
    { sku: 'bsp-schiene-1', titel: 'Schiene <1x>', offen: 3, bestellungen: 2, seit: '2026-10-09' },
    { sku: 'BSP-NULL', titel: 'schon versandfertig', offen: 0, bestellungen: 1, seit: null },
  ]), jetzt - 20000);
  html = seiteDruckplan(ctx, {});
  assert.match(html, /Bestellstand \d\d\.\d\d\.\d{4}, \d\d:\d\d \(vor 12 min\) · zuletzt abgerufen gerade eben\./);
  assert.match(html, /<td class="mono" style="white-space:nowrap">BSP-SCHIENE-1<\/td><td class="l">Schiene &lt;1x&gt;<\/td><td><b>3<\/b><\/td>\s*<td>2<\/td><td class="l klein">09\.10\.<\/td>/);
  assert.ok(!html.includes('BSP-NULL'), 'Zeilen mit 0 offen erscheinen nicht');
  assert.ok(html.includes('<details'), 'Bedarf von Hand eingeklappt, solange die Packstation die Quelle ist');

  packstation.standSpeichern(db, stand([]), jetzt - 3 * 3600000);
  html = seiteDruckplan(ctx, {});
  assert.ok(html.includes('<p class="leer">Keine offenen Bestellungen – alles versandfertig.</p>'));
  assert.ok(html.includes('zuletzt abgerufen vor 3 h'));

  packstation.standSpeichern(db, stand([{ sku: 'BSP-SCHIENE-1', offen: 1 }], 'Shop: HTTP 500'), jetzt);
  html = seiteDruckplan(ctx, {});
  assert.ok(html.includes('Achtung: Die Bedarfsquelle meldet einen Fehler beim Abruf der Bestellungen („Shop: HTTP 500“)'));
  assert.ok(!/Packstation|PRODUKTION/.test(html), 'ohne eigenen Namen kein Packstation-Wort');
});

test('Druckplan: SKUs brechen nicht um; die Bedarfsquelle wird nur erwähnt, wenn eine eingetragen ist', () => {
  const db = testDb();
  db.prepare("INSERT INTO bedarf_manuell VALUES ('BSP-SCHIENE-1', 6, 0)").run();
  const ctx = (dienste) => ({ db, manager: { liste: () => [] }, log: stillesLog, dienste, config: {} });
  let html = seiteDruckplan(ctx({}), {});
  assert.ok(html.includes('<td class="mono" style="white-space:nowrap">BSP-SCHIENE-1</td>'));
  assert.ok(html.includes('Der Bedarf je SKU wird hier von Hand gepflegt'));
  assert.ok(!html.includes('Mit der Quelle „Bedarfsquelle“'), 'ohne Adresse nicht erwähnt');
  html = seiteDruckplan(ctx({ packstation: { aktiv: true, status: () => ({}) } }), {});
  // Verweis als Link auf die Karte „Betrieb" (den Zahnrad-Knopf gibt es seit 0.6 nicht mehr)
  assert.ok(html.includes('Mit der Quelle „Bedarfsquelle“ (<a href="/einstellungen#betrieb">Einstellungen › Betrieb</a>)'));
  assert.ok(!html.includes('⚙'));
});
