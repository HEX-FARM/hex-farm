// Filament-Bestellungen (0.8.2): offene Bestellungen zählen zur Reichweite – „Jetzt nachbestellen" nicht mehr
// jeden Tag, obwohl bestellt ist; Lücke bis zur Lieferung als gelbe Warnung ohne Meldung; Wareneingang bucht ab;
// Seite und Routen
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const { testDb, stillesLog } = require('./helfer/testDb');
const spulen = require('../src/filament/spulen');
const bestellungen = require('../src/filament/bestellungen');
const melder = require('../src/push/melder');
const { seiteFilament } = require('../src/web/seiten/filament');
const { starten } = require('./helfer/server');

const TAG = 86400000;
const JETZT = Date.UTC(2026, 10, 6, 11); // 06.11.2026 12:00 in Berlin

// Bestand: n Rollen à 5 kg, Verbrauch: 14 Tage lang je g Gramm am Tag
// jetzt: Bezugszeit der Daten – Seiten-Tests rechnen mit der echten Uhr und brauchen Daten von „heute"
function lager({ rollen = 20, gJeTag = 1000, jetzt = JETZT } = {}) {
  const db = testDb();
  for (let i = 0; i < rollen; i += 1) spulen.anlegen(db, { material: 'PETG' }, jetzt - 30 * TAG);
  const ein = db.prepare("INSERT INTO job (drucker_id, fingerabdruck, start, ende, ergebnis, gramm_ist) VALUES ('p2s-1', ?, ?, ?, 'fertig', ?)");
  for (let i = 1; i <= 14; i += 1) ein.run(`j${i}`, jetzt - i * TAG - 3600000, jetzt - i * TAG, gJeTag);
  return db;
}
const petg = (db) => spulen.materialSummen(db, JETZT).find((m) => m.code === 'PETG');

test('Bestellung eintragen: Menge wie getippt, Lieferung ohne Angabe = bestellt + Lieferzeit, Fehler mit Satz', () => {
  const db = testDb();
  const b = bestellungen.anlegen(db, { material: ' petg ', kg: '1.250,5', notiz: '  Muster   50 Rollen ' }, JETZT);
  assert.deepStrictEqual([b.material, b.menge_g, b.offen_g, b.bestellt, b.erwartet, b.geliefert, b.notiz],
    ['PETG', 1250500, 1250500, JETZT, JETZT + 98 * TAG, null, 'Muster 50 Rollen']);
  db.prepare("UPDATE einstellung SET wert = '70' WHERE schluessel = 'lieferzeit_tage'").run();
  db.prepare("INSERT OR IGNORE INTO einstellung (schluessel, wert) VALUES ('lieferzeit_tage', '70')").run();
  assert.strictEqual(bestellungen.anlegen(db, { material: 'PETG', kg: '5', bestellt: JETZT - 10 * TAG }, JETZT).erwartet, JETZT + 60 * TAG);
  assert.strictEqual(bestellungen.anlegen(db, { material: 'PLA', kg: '5', erwartet: JETZT + 5 * TAG }, JETZT).erwartet, JETZT + 5 * TAG);
  assert.throws(() => bestellungen.anlegen(db, { material: '', kg: '5' }, JETZT), /Material/);
  assert.throws(() => bestellungen.anlegen(db, { material: 'PETG', kg: '0' }, JETZT), /Menge/);
  assert.throws(() => bestellungen.anlegen(db, { material: 'PETG', kg: 'viel' }, JETZT), /Menge/);
  assert.throws(() => bestellungen.anlegen(db, { material: 'PETG', kg: '20.000' }, JETZT), /Menge/);
  assert.throws(() => bestellungen.anlegen(db, { material: 'PETG', kg: '5', bestellt: JETZT + TAG }, JETZT), /Zukunft/);
  assert.throws(() => bestellungen.anlegen(db, { material: 'PETG', kg: '5', erwartet: JETZT - TAG }, JETZT), /nicht vor der Bestellung/);
  assert.deepStrictEqual(Object.keys(bestellungen.jeMaterial(db)).sort(), ['PETG', 'PLA']);
});

test('Reichweite mit Bestellung: ohne Bestellung „Jetzt nachbestellen", mit genug Bestellung keine Meldung mehr', () => {
  const db = lager(); // 100 kg, 1 kg/Tag → 100 Tage < 98 + 14
  assert.strictEqual(petg(db).ampel, 'rot');
  const ohne = spulen.warnungen(db, JETZT).find((w) => w.art === 'material');
  assert.match(ohne.text, /^PETG: 100,0 kg reichen beim aktuellen Verbrauch \(1,0 kg\/Tag\) noch ca\. 100 Tage – Lieferzeit 98 Tage\. Jetzt nachbestellen\.$/);
  assert.strictEqual(melder.filamentEreignisse(spulen.warnungen(db, JETZT)).filter((e) => e.kategorie === 'nachbestellen').length, 1);
  // 250 kg bestellt, kommt in 90 Tagen (vor dem Ende des Bestands): grün, keine Warnung, keine Meldung
  bestellungen.anlegen(db, { material: 'PETG', kg: '250', erwartet: JETZT + 90 * TAG }, JETZT);
  const m = petg(db);
  assert.deepStrictEqual([m.ampel, m.bestellt_g, Math.round(m.reichweite_tage), Math.round(m.reichweite_mit_tage), m.luecke_tage],
    ['gruen', 250000, 100, 350, 0]);
  assert.deepStrictEqual(spulen.warnungen(db, JETZT), []);
  assert.strictEqual(spulen.warnungenAnzahl(db, JETZT), 0);
  assert.deepStrictEqual(melder.filamentEreignisse(spulen.warnungen(db, JETZT)), []);
});

test('Lücke bis zur Lieferung: gelbe Warnung mit beiden Daten, ohne tägliche Meldung; zu wenig bestellt bleibt rot', () => {
  const db = lager({ rollen: 18, gJeTag: 1000 }); // 90 kg → 90 Tage
  bestellungen.anlegen(db, { material: 'PETG', kg: '250' }, JETZT); // kommt nach 98 Tagen
  const m = petg(db);
  assert.deepStrictEqual([m.ampel, Math.round(m.luecke_tage)], ['gelb', 8]);
  const w = spulen.warnungen(db, JETZT);
  assert.deepStrictEqual(w.map((x) => [x.art, x.stufe]), [['engpass', 'gelb']]);
  assert.strictEqual(w[0].text, 'PETG: Der Bestand reicht bis ca. 04.02.2027, die Bestellung kommt ca. 12.02.2027 – etwa 8 Tage ohne PETG.'
    + ' Lieferung beschleunigen oder etwas überbrücken.');
  assert.deepStrictEqual(melder.filamentEreignisse(w), [], 'keine tägliche Meldung für die Lücke');
  assert.strictEqual(spulen.warnungenAnzahl(db, JETZT), w.length, 'Abzeichen zählt dieselben Warnungen');
  // zu wenig bestellt: 90 + 10 kg = 100 Tage < 112 → rot, mit Bestellung im Text und der Lücke dazu
  bestellungen.loeschen(db, bestellungen.liste(db)[0].id);
  bestellungen.anlegen(db, { material: 'PETG', kg: '10' }, JETZT);
  const rot = spulen.warnungen(db, JETZT);
  assert.deepStrictEqual(rot.map((x) => x.art), ['material']);
  assert.match(rot[0].text, /^PETG: 90,0 kg und 10,0 kg bestellt reichen .* noch ca\. 100 Tage – Lieferzeit 98 Tage\. Mehr nachbestellen\. Der Bestand reicht bis ca\. 04\.02\.2027/);
  assert.strictEqual(spulen.warnungenAnzahl(db, JETZT), 1);
});

test('Unter der Mindestmenge, aber genug bestellt: rot auf der Seite, wann die Bestellung kommt – keine tägliche Meldung', () => {
  const db = lager({ rollen: 1, gJeTag: 100 }); // 5 kg < Mindestmenge 10 kg; 100 g/Tag → 50 Tage
  bestellungen.anlegen(db, { material: 'PETG', kg: '50', erwartet: JETZT + 20 * TAG }, JETZT);
  const w = spulen.warnungen(db, JETZT);
  assert.deepStrictEqual(w.map((x) => [x.art, x.stufe]), [['engpass', 'rot']]);
  assert.strictEqual(w[0].text, 'PETG: nur noch 5,0 kg auf Rollen – unter der Mindestmenge 10 kg. Die Bestellung (50,0 kg) kommt ca. 26.11.');
  assert.deepStrictEqual(melder.filamentEreignisse(w), []);
  assert.strictEqual(spulen.warnungenAnzahl(db, JETZT), 1);
});

test('Wareneingang bucht ab: älteste Bestellung zuerst, Teil-Lieferung bleibt offen, ganz eingegangen → geliefert', () => {
  const db = testDb();
  const a = bestellungen.anlegen(db, { material: 'PETG', kg: '10', erwartet: JETZT + 10 * TAG }, JETZT);
  const b = bestellungen.anlegen(db, { material: 'PETG', kg: '10', erwartet: JETZT + 20 * TAG }, JETZT);
  const pla = bestellungen.anlegen(db, { material: 'PLA', kg: '5' }, JETZT);
  assert.deepStrictEqual(bestellungen.eingangBuchen(db, 'petg', 15000, JETZT + TAG).map((x) => [x.id, x.abgebucht_g, x.offen_g]),
    [[a.id, 10000, 0], [b.id, 5000, 5000]]);
  const nach = new Map(bestellungen.liste(db).map((x) => [x.id, x]));
  assert.deepStrictEqual([nach.get(a.id).geliefert, nach.get(b.id).geliefert, nach.get(pla.id).offen_g], [JETZT + TAG, null, 5000]);
  assert.deepStrictEqual(bestellungen.eingangBuchen(db, 'ABS', 5000, JETZT), [], 'anderes Material: nichts');
  assert.strictEqual(bestellungen.jeMaterial(db).PETG.offen_g, 5000);
  assert.strictEqual(bestellungen.abschliessen(db, b.id, JETZT).id, b.id);
  assert.strictEqual(bestellungen.abschliessen(db, b.id, JETZT), null, 'schon abgeschlossen');
  assert.strictEqual(bestellungen.jeMaterial(db).PETG, undefined);
  assert.strictEqual(bestellungen.loeschen(db, pla.id).material, 'PLA');
  assert.strictEqual(bestellungen.loeschen(db, pla.id), null);
});

test('Seite: Abschnitt Bestellungen mit Daten und Knöpfen, überfällig markiert, Spalte „Bestellt", Kennzahl mit Bestellung', () => {
  const db = lager({ rollen: 18, jetzt: Date.now() }); // die Seite rechnet mit der echten Uhr
  bestellungen.anlegen(db, { material: 'PETG', kg: '250', notiz: '<b>Muster</b>' }, Date.now());
  bestellungen.anlegen(db, { material: 'PETG', kg: '5', bestellt: Date.now() - 200 * TAG, erwartet: Date.now() - 5 * TAG }, Date.now());
  const html = seiteFilament({ db, manager: null });
  const ab = html.slice(html.indexOf('id="bestellungen"'), html.indexOf('</section>', html.indexOf('id="bestellungen"')));
  assert.match(ab, /<h2>Bestellungen <span class="anzahl">2<\/span><\/h2>/);
  assert.strictEqual((ab.match(/<li class="bestellung/g) || []).length, 2);
  assert.match(ab, /<li class="bestellung ueber">[\s\S]*?sollte am \d\d\.\d\d\.\d{4} da sein – überfällig/);
  assert.ok(ab.includes('&lt;b&gt;Muster&lt;/b&gt;') && !ab.includes('<b>Muster'), 'Notiz escapt');
  assert.ok(ab.includes('<form method="post" action="/filament/bestellung" class="anlegen">'));
  assert.ok(html.indexOf('id="material"') < html.indexOf('id="bestellungen"') && html.indexOf('id="bestellungen"') < html.indexOf('id="drucker-rollen"'));
  assert.match(html, /<td data-label="Bestellt">255,0 kg<br><span class="klein">kommt ca\. \d\d\.\d\d\.\d{4}<\/span><\/td>/);
  assert.match(html, /<td data-label="Reichweite"><b>\d+ Tage<\/b><br><span class="klein">mit Bestellung \d+ Tage<\/span><\/td>/);
  assert.ok(html.includes('<label class="haken"><input type="checkbox" name="aus_bestellung" value="1" checked>von der offenen Bestellung abbuchen</label>'));
  assert.match(html, /mit Bestellung \d+ Tage/);
  // ohne Bestellung: Formular offen, kein Häkchen im Wareneingang
  const ohne = seiteFilament({ db: lager(), manager: null });
  assert.ok(ohne.includes('<p class="klein">Keine offene Bestellung.</p><details class="einzeln" open>'));
  assert.ok(!ohne.includes('name="aus_bestellung"'));
});

// ---- Routen ----

async function mitApp(fn) {
  const app = starten({
    PORT: 0, DB_DATEI: ':memory:', SIM_ALLE: true, LOGIN_AUS: true,
    DRUCKER_DATEI: path.join(__dirname, '..', 'seed', 'demo-drucker.json'), log: stillesLog,
  });
  try {
    await new Promise((ok) => (app.server.listening ? ok() : app.server.once('listening', ok)));
    await fn(app, `http://127.0.0.1:${app.server.address().port}`);
  } finally {
    await app.stoppen();
  }
}
const post = (basis, pfad, felder) => fetch(`${basis}${pfad}`, {
  method: 'POST', redirect: 'manual', headers: { 'sec-fetch-site': 'same-origin' }, body: new URLSearchParams(felder),
});
async function antwort(r) {
  assert.strictEqual(r.status, 302);
  const u = new URL(r.headers.get('location'), 'http://x');
  assert.strictEqual(u.pathname, '/filament');
  return { m: u.searchParams.get('m'), f: u.searchParams.get('f') };
}

test('Routen: eintragen (heute = jetzt, Lieferung leer = Vorgabe), Wareneingang bucht ab, abschließen, löschen', async () => {
  await mitApp(async (app, basis) => {
    const { db } = app.ctx;
    const heute = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Berlin' }).format(new Date());
    const vor = Date.now();
    const r = await antwort(await post(basis, '/filament/bestellung', { material: 'PETG', kg: '10', bestellt: heute, erwartet: '' }));
    assert.match(r.m, /^Bestellung eingetragen: PETG 10,0 kg, kommt ca\. \d\d\.\d\d\.\d{4}\.$/);
    const b = bestellungen.liste(db)[0];
    // neue Datenbank (starten mit :memory:): neutrale Lieferzeit 14 Tage (Migration 013, src/vorgaben.js)
    assert.ok(b.bestellt >= vor && b.erwartet === b.bestellt + 14 * TAG, 'heute = jetzt, Lieferung = + Lieferzeit');
    assert.strictEqual((await antwort(await post(basis, '/filament/bestellung', { material: 'PETG', kg: '', bestellt: heute }))).f,
      'Menge: Kilogramm von 0,1 bis 10.000, z. B. 250.');
    assert.strictEqual((await antwort(await post(basis, '/filament/bestellung', { material: 'PETG', kg: '5', bestellt: '2026-02-30' }))).f,
      'Das Datum stimmt nicht.');
    // Wareneingang: 1 Rolle à 5 kg mit Häkchen → 5 kg offen
    const e = await antwort(await post(basis, '/filament/spule', { anzahl: '1', material: 'PETG', marke: 'Muster', netto_g: '5000', aus_bestellung: '1' }));
    assert.match(e.m, /^Rolle #\d+ eingelagert\. Von der Bestellung abgebucht – noch 5,0 kg offen\.$/);
    // ohne Häkchen bucht er nichts ab
    await antwort(await post(basis, '/filament/spule', { anzahl: '1', material: 'PETG', marke: 'Muster', netto_g: '5000' }));
    assert.strictEqual(bestellungen.liste(db)[0].offen_g, 5000);
    const voll = await antwort(await post(basis, '/filament/spule', { anzahl: '2', material: 'PETG', marke: 'Muster', netto_g: '5000', aus_bestellung: '1' }));
    assert.match(voll.m, /eingelagert \(#\d+–#\d+\)\. Die Bestellung ist damit vollständig eingegangen\.$/);
    assert.ok(bestellungen.liste(db)[0].geliefert);
    // abschließen und löschen
    await antwort(await post(basis, '/filament/bestellung', { material: 'PLA', kg: '2', bestellt: heute }));
    const pla = bestellungen.liste(db, { offen: true })[0];
    assert.match((await antwort(await post(basis, `/filament/bestellung/${pla.id}/abschliessen`, {}))).m, /^Bestellung PLA vom \d\d\.\d\d\.\d{4} abgeschlossen\.$/);
    assert.strictEqual((await antwort(await post(basis, `/filament/bestellung/${pla.id}/abschliessen`, {}))).f, 'Diese Bestellung ist nicht mehr offen.');
    assert.match((await antwort(await post(basis, `/filament/bestellung/${pla.id}/loeschen`, {}))).m, /^Bestellung PLA vom .* gelöscht\.$/);
    assert.strictEqual((await antwort(await post(basis, `/filament/bestellung/${pla.id}/loeschen`, {}))).f, 'Diese Bestellung gibt es nicht mehr.');
  });
});
