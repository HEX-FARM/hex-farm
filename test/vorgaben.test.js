// 0.10.0: Startwerte je Farm (src/vorgaben.js, Migration 013) – bestehende Datenbanken behalten das
// Verhalten bis 0.9, neue starten neutral; alles unter Einstellungen › Betrieb änderbar.
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const Database = require('better-sqlite3');
const db = require('../src/db');
const vorgaben = require('../src/vorgaben');
const spulen = require('../src/filament/spulen');
const bestellungen = require('../src/filament/bestellungen');
const druckplan = require('../src/plan/druckplan');
const { testDb } = require('./helfer/testDb');
const { starten } = require('./helfer/server');

const TAG = 86400000;
const werte = (d) => Object.fromEntries(d.prepare("SELECT schluessel, wert FROM einstellung WHERE schluessel LIKE 'filament_%' OR schluessel = 'lieferzeit_tage'").all()
  .map((z) => [z.schluessel, z.wert]));
const mindest = (d) => Object.fromEntries(d.prepare('SELECT code, mindest_kg FROM material').all().map((z) => [z.code, z.mindest_kg]));

test('Migration 013: neue Datenbank neutral, Datenbank von vor 0.10 übernimmt ihre häufigsten Rollen-Werte; gespeicherte Werte bleiben', () => {
  const neu = db.oeffnen(':memory:');
  assert.deepStrictEqual(werte(neu), { filament_material: 'PLA', filament_marke: '', filament_farbe: '', filament_netto_g: '1000', lieferzeit_tage: '14' });
  assert.deepStrictEqual(mindest(neu), { PETG: 0, PLA: 0, 'PETG-CF': 0 });
  assert.strictEqual(neu.pragma('user_version', { simple: true }), 16, 'alle Migrationen (013 Startwerte, 014 Push-Sitzung, 015 Drucker-Zertifikate, 016 Sprache)');
  // die Hilfstabelle verschwindet wieder
  assert.strictEqual(neu.prepare("SELECT COUNT(*) AS n FROM sqlite_temp_master WHERE name = 'migration_start'").get().n, 0);

  // Farm von vor 0.10 (Stand 12) – mit gespeicherter Lieferzeit aus den Einstellungen
  const alt = new Database(':memory:');
  db.migrieren(alt, { bis: 12 });
  assert.strictEqual(alt.pragma('user_version', { simple: true }), 12);
  alt.prepare("INSERT INTO einstellung (schluessel, wert) VALUES ('lieferzeit_tage', '70')").run();
  db.migrieren(alt);
  assert.deepStrictEqual(werte(alt), { filament_material: 'PETG', filament_marke: '', filament_farbe: '', filament_netto_g: '5000', lieferzeit_tage: '70' },
    'ohne Rollen: die Werte bis 0.9 ohne Marke und Farbe');
  assert.deepStrictEqual(mindest(alt), { PETG: 10, PLA: 0, 'PETG-CF': 0 }, 'Mindestmengen unverändert');
  // nochmal öffnen ändert nichts (keine Migration offen)
  db.migrieren(alt);
  assert.strictEqual(werte(alt).lieferzeit_tage, '70');
  // mit Rollen: was sie am häufigsten haben (Groß-/Kleinschreibung beim Material egal)
  const mitRollen = new Database(':memory:');
  db.migrieren(mitRollen, { bis: 12 });
  const rolle = mitRollen.prepare("INSERT INTO spule (material, marke, farbe, netto_g, status, eingang) VALUES (?, ?, ?, ?, 'aktiv', 1)");
  for (const r of [['petg', 'Muster', 'Schwarz', 5000], ['PETG', 'Muster', 'Schwarz', 5000], ['PETG', 'Muster', 'Weiß', 5000], ['PLA', 'Andere', 'Rot', 1000]]) rolle.run(...r);
  db.migrieren(mitRollen);
  assert.deepStrictEqual(werte(mitRollen), { filament_material: 'PETG', filament_marke: 'Muster', filament_farbe: 'Schwarz', filament_netto_g: '5000', lieferzeit_tage: '98' });
  // ohne gespeicherte Lieferzeit: 98 wie bis 0.9
  assert.strictEqual(werte(testDb()).lieferzeit_tage, '98');
  assert.strictEqual(werte(testDb({ neu: true })).lieferzeit_tage, '14');
});

test('vorgaben: liest die Werte, fällt bei Unsinn auf die neutralen zurück; ausFormular prüft und lässt fehlende Felder weg', () => {
  const d = testDb({ neu: true });
  assert.deepStrictEqual(vorgaben.sorte(d), { material: 'PLA', marke: '', netto_g: 1000 });
  assert.strictEqual(vorgaben.farbe(d), '');
  assert.strictEqual(vorgaben.lieferzeitTage(d), 14);
  const setzen = (k, w) => d.prepare('UPDATE einstellung SET wert = ? WHERE schluessel = ?').run(w, k);
  setzen('filament_material', ' petg ');
  setzen('filament_netto_g', '750');
  setzen('lieferzeit_tage', '0');
  assert.deepStrictEqual(vorgaben.sorte(d), { material: 'PETG', marke: '', netto_g: 750 });
  assert.strictEqual(vorgaben.lieferzeitTage(d), 0);
  for (const [k, w] of [['filament_material', 'mit leer'], ['filament_netto_g', '12.5'], ['lieferzeit_tage', '-1']]) setzen(k, w);
  assert.deepStrictEqual(vorgaben.sorte(d), { material: 'PLA', marke: '', netto_g: 1000 });
  assert.strictEqual(vorgaben.lieferzeitTage(d), 14);
  d.prepare("DELETE FROM einstellung WHERE schluessel LIKE 'filament_%'").run();
  assert.deepStrictEqual(vorgaben.sorte(d), { material: 'PLA', marke: '', netto_g: 1000 }, 'ohne Zeile: neutral');

  assert.deepStrictEqual(vorgaben.ausFormular({}), { werte: {}, fehler: null });
  assert.deepStrictEqual(vorgaben.ausFormular({ filament_material: ' petg-cf ', filament_marke: '  Beispiel   Marke ', filament_farbe: '', filament_netto_g: '2000' }),
    { werte: { filament_material: 'PETG-CF', filament_marke: 'Beispiel Marke', filament_farbe: '', filament_netto_g: 2000 }, fehler: null });
  for (const [feld, wert, text] of [['filament_material', '', /^Material/], ['filament_material', 'P L A', /^Material/], ['filament_marke', 'x'.repeat(41), /^Marke/],
    ['filament_farbe', 'x'.repeat(41), /^Farbe/], ['filament_netto_g', '49', /^Netto je Rolle: 50 bis 50000 g/], ['filament_netto_g', '1000,5', /^Netto/]]) {
    const e = vorgaben.ausFormular({ [feld]: wert });
    assert.strictEqual(e.werte, null, `${feld}=${wert}`);
    assert.match(e.fehler, text);
  }
});

test('Filament: Rolle ohne Netto, Lager-Rolle für leeren Platz, Verbrauch ohne Material, Bestellung ohne Termin – nach den Startwerten', () => {
  const jetzt = Date.UTC(2026, 10, 16, 12);
  const neu = testDb({ neu: true });
  assert.strictEqual(spulen.spule(neu, spulen.anlegen(neu, { material: 'pla' }, jetzt)).netto_g, 1000);
  assert.strictEqual(bestellungen.anlegen(neu, { material: 'PLA', kg: '5' }, jetzt).erwartet, jetzt + 14 * TAG);
  assert.strictEqual(spulen.naechsteLagerRolle(neu, {}).material, 'PLA');
  // Druckdatei ohne Material zählt zum Standardmaterial
  const dd = Number(neu.prepare("INSERT INTO druckdatei (name, muster) VALUES ('ohne', '')").run().lastInsertRowid);
  neu.prepare("INSERT INTO job (drucker_id, fingerabdruck, start, ende, ergebnis, gramm_ist, druckdatei_id) VALUES ('p2s-1', 'f1', ?, ?, 'fertig', 140, ?)")
    .run(jetzt - 2 * 3600000, jetzt - 3600000, dd);
  assert.deepStrictEqual(Object.keys(spulen.verbrauchJeTag(neu, jetzt)), ['PLA']);

  const alt = testDb();
  assert.strictEqual(spulen.spule(alt, spulen.anlegen(alt, { material: 'PETG' }, jetzt)).netto_g, 5000);
  assert.strictEqual(bestellungen.anlegen(alt, { material: 'PETG', kg: '5' }, jetzt).erwartet, jetzt + 98 * TAG);
  assert.strictEqual(spulen.naechsteLagerRolle(alt, {}).material, 'PETG');
});

test('Druckplan: Drucker ohne Rolle nimmt das Standardmaterial an (Hinweis nennt es); ohne Angabe wie bisher', () => {
  assert.deepStrictEqual([...druckplan.materialienFuer('x', {}, {}, 'pla').materialien], ['PLA']);
  assert.deepStrictEqual([...druckplan.materialienFuer('x', {}, {}).materialien], [druckplan.MATERIAL_VORGABE]);
  assert.strictEqual(druckplan.materialienFuer('x', {}, { x: ['petg'] }, 'PLA').quelle, 'rolle');
  const daten = {
    bedarf: [], stueckliste: [], teile: [], bestand: {}, druckdateien: [], auftraege: [], laufend: [], spulenMaterial: {}, filamentRest: {},
    drucker: [{ drucker: { id: 'p2s-1', name: 'P2S-1', modell: 'P2S' }, zustand: { status: 'bereit', online: true } }],
    materialVorgabe: 'PLA', jetzt: Date.now(),
  };
  const erg = druckplan.berechnen(daten);
  const frei = erg.freieDrucker.find((d) => d.drucker_id === 'p2s-1');
  assert.deepStrictEqual(frei.materialien, ['PLA']);
  assert.strictEqual(frei.hinweis, 'Keine Rolle zugeordnet – PLA angenommen.');
});

test('Einstellungen › Betrieb: Felder mit den Startwerten, speichern prüft und übernimmt, fehlende Felder bleiben; Wareneingang schlägt sie vor', async () => {
  const app = starten({
    PORT: 0, DB_DATEI: ':memory:', SIM_ALLE: true, LOGIN_AUS: true, DRUCKER_DATEI: path.join(__dirname, '..', 'seed', 'demo-drucker.json'),
    log: { log() {}, warn() {}, error() {} },
  });
  try {
    await new Promise((ok) => (app.server.listening ? ok() : app.server.once('listening', ok)));
    const basis = `http://127.0.0.1:${app.server.address().port}`;
    const post = async (felder) => {
      const r = await fetch(`${basis}/einstellungen/betrieb`, { method: 'POST', body: new URLSearchParams(felder), redirect: 'manual', headers: { 'sec-fetch-site': 'same-origin' } });
      const u = new URL(r.headers.get('location'), 'http://x');
      return { m: u.searchParams.get('m'), f: u.searchParams.get('f') };
    };
    let html = await (await fetch(`${basis}/einstellungen`)).text();
    for (const [name, wert] of [['lieferzeit_tage', '14'], ['filament_material', 'PLA'], ['filament_marke', ''], ['filament_farbe', ''], ['filament_netto_g', '1000']]) {
      assert.match(html, new RegExp(`<input name="${name}" value="${wert}"`), name);
    }
    assert.ok(!html.includes('Muster') && !html.includes('98 Tage'), 'keine Werte einer bestehenden Farm');
    let wareneingang = await (await fetch(`${basis}/filament`)).text();
    const eingang = (h) => h.slice(h.indexOf('action="/filament/spule"'), h.indexOf('</form>', h.indexOf('action="/filament/spule"')));
    assert.match(eingang(wareneingang), /name="material" list="materialien" required value="PLA"[\s\S]*name="marke" value=""[\s\S]*name="farbe" value=""[\s\S]*name="netto_g" type="number" min="1" step="1" value="1000"/);
    assert.ok(!wareneingang.includes('Muster'));

    // ungültig: nichts gespeichert
    let r = await post({ betriebsstunden: '20', lieferzeit_tage: '30', puffer_tage: '14', filament_material: 'P L A' });
    assert.strictEqual(r.f, 'Material: 1 bis 20 Zeichen, z. B. PLA oder PETG.');
    assert.strictEqual(vorgaben.lieferzeitTage(app.ctx.db), 14);
    r = await post({ betriebsstunden: '20', lieferzeit_tage: '30', puffer_tage: '14', filament_material: 'petg', filament_marke: 'Beispiel', filament_farbe: 'Natur', filament_netto_g: '2500' });
    assert.strictEqual(r.m, 'Gespeichert.');
    assert.deepStrictEqual(werte(app.ctx.db), { filament_material: 'PETG', filament_marke: 'Beispiel', filament_farbe: 'Natur', filament_netto_g: '2500', lieferzeit_tage: '30' });
    // älteres Formular ohne die neuen Felder: bleiben
    r = await post({ betriebsstunden: '20', lieferzeit_tage: '30', puffer_tage: '14' });
    assert.strictEqual(r.m, 'Gespeichert.');
    assert.strictEqual(werte(app.ctx.db).filament_marke, 'Beispiel');
    wareneingang = await (await fetch(`${basis}/filament`)).text();
    assert.match(eingang(wareneingang), /value="PETG"[\s\S]*name="marke" value="Beispiel"[\s\S]*name="farbe" value="Natur"[\s\S]*value="2500"/);
    html = await (await fetch(`${basis}/katalog`)).text();
    assert.ok(html.includes('name="material" value="PETG"'), 'neue Druckdatei: Standardmaterial');
  } finally {
    await app.stoppen();
  }
});
