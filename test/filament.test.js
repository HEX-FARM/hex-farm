const test = require('node:test');
const assert = require('node:assert');
const { EventEmitter } = require('events');
const { testDb, stillesLog } = require('./helfer/testDb');
const spulen = require('../src/filament/spulen');
const filament = require('../src/filament');

const slotsJson = (aktiv, liste = ['A1', 'A2']) => JSON.stringify(liste.map((s) => ({ slot: s, material: 'PETG', aktiv: s === aktiv })));
let fp = 0;
function jobAnlegen(db, werte) {
  fp += 1;
  const w = { drucker_id: 'p2s-1', ergebnis: 'fertig', ende: 5000, gramm_ist: 50, slots_json: slotsJson('A2'), ...werte };
  const id = db.prepare(`INSERT INTO job (drucker_id, fingerabdruck, ergebnis, ende, gramm_ist, slots_json)
    VALUES (?, ?, ?, ?, ?, ?)`).run(w.drucker_id, `fp-${fp}`, w.ergebnis, w.ende, w.gramm_ist, w.slots_json).lastInsertRowid;
  return db.prepare('SELECT * FROM job WHERE id = ?').get(id);
}
const rest = (db, id) => spulen.spule(db, id).rest_g;

test('Verbrauch wird auf die Spule des aktiven Slots gebucht – idempotent', () => {
  const db = testDb();
  const s1 = spulen.anlegen(db, { material: 'petg', netto_g: 1000, drucker_id: 'p2s-1', slot: 'A1' }, 1000);
  const s2 = spulen.anlegen(db, { material: 'PETG', drucker_id: 'p2s-1', slot: 'A2' }, 1000);
  const jobs = new EventEmitter();
  const f = filament.erstellen({ db, manager: null, log: stillesLog, dienste: { jobs } });
  const job = jobAnlegen(db, {});
  jobs.emit('abgeschlossen', job);
  jobs.emit('abgeschlossen', job);
  assert.strictEqual(rest(db, s2), 4950, 'Standard: 5-kg-Rolle');
  assert.strictEqual(rest(db, s1), 1000);
  assert.strictEqual(db.prepare('SELECT COUNT(*) n FROM spulenbuchung WHERE job_id = ?').get(job.id).n, 1);
  // auch nach Umstecken keine zweite Buchung für denselben Job
  spulen.zuordnen(db, s1, 'p2s-1', 'A2');
  assert.deepStrictEqual(spulen.verbrauchBuchen(db, job), { gebucht: false, grund: 'schon gebucht' });
  // nur ein Slot, keiner aktiv → dieser Slot
  const j2 = jobAnlegen(db, { drucker_id: 'a1-1', slots_json: JSON.stringify([{ slot: 'ext', material: 'PETG', aktiv: false }]) });
  const s3 = spulen.anlegen(db, { material: 'PETG', drucker_id: 'a1-1', slot: 'ext' }, 1000);
  assert.strictEqual(spulen.verbrauchBuchen(db, j2).gebucht, true);
  assert.strictEqual(rest(db, s3), 4950);
  // ohne Slot-Stand (von Hand nachgetragen): die einzige Spule im Drucker
  const j3 = jobAnlegen(db, { drucker_id: 'a1-1', slots_json: null, gramm_ist: 10 });
  assert.strictEqual(spulen.verbrauchBuchen(db, j3).spule_id, s3);
  spulen.zuordnen(db, s2, 'p2s-1', 'A1'); // p2s-1 hat jetzt 2 Spulen → unklar
  assert.strictEqual(spulen.verbrauchBuchen(db, jobAnlegen(db, { slots_json: null })).gebucht, false);
  // ohne Zuordnung / ohne Verbrauch
  assert.strictEqual(spulen.verbrauchBuchen(db, jobAnlegen(db, { drucker_id: 'e5m-1' })).gebucht, false);
  assert.strictEqual(spulen.verbrauchBuchen(db, jobAnlegen(db, { gramm_ist: 0 })).grund, 'kein Verbrauch');
  f.stop();
  assert.strictEqual(jobs.listenerCount('abgeschlossen'), 0);
});

test('Spule per RFID aus dem Slot-Stand gefunden', () => {
  const db = testDb();
  const s = spulen.anlegen(db, { material: 'PETG', rfid: 'R-9' }, 1000); // nirgends zugeordnet
  const job = jobAnlegen(db, { slots_json: JSON.stringify([{ slot: 'A3', material: 'PETG', rfid: 'R-9', aktiv: true }]) });
  assert.strictEqual(spulen.verbrauchBuchen(db, job).spule_id, s);
});

test('Nachholen beim Start: nur abgeschlossene Jobs ohne Buchung, die nach dem Spuleneingang endeten', () => {
  const db = testDb();
  const s = spulen.anlegen(db, { material: 'PETG', drucker_id: 'p2s-1', slot: 'A2' }, 3000);
  const vorher = jobAnlegen(db, { ende: 2000 }); // vor Eingang der Spule
  jobAnlegen(db, { ende: 4000, gramm_ist: 30 });
  jobAnlegen(db, { ende: 4500, gramm_ist: 20 });
  jobAnlegen(db, { ergebnis: 'laeuft', ende: null, gramm_ist: 99 });
  const f = filament.erstellen({ db, manager: null, log: stillesLog, dienste: {} });
  assert.strictEqual(rest(db, s), 4950);
  assert.strictEqual(f.nachholen(), 0, 'zweiter Lauf bucht nichts');
  assert.strictEqual(rest(db, s), 4950);
  assert.strictEqual(db.prepare('SELECT COUNT(*) n FROM spulenbuchung WHERE job_id = ?').get(vorher.id).n, 0);
});

test('RFID-Abgleich: Spule wandert in den Slot, bisheriger Inhaber wird frei', () => {
  const db = testDb();
  const manager = new EventEmitter();
  const x = spulen.anlegen(db, { material: 'PETG', rfid: 'R1', drucker_id: 'p2s-1', slot: 'A1' });
  const y = spulen.anlegen(db, { material: 'PETG', drucker_id: 'a1-1', slot: 'ext' });
  const f = filament.erstellen({ db, manager, log: stillesLog, dienste: {} });
  const drucker = { id: 'a1-1' };
  manager.emit('zustand', drucker, { online: true, slots: [{ slot: 'ext', material: 'PETG', rfid: 'R1' }] }, {});
  const sx = spulen.spule(db, x);
  assert.deepStrictEqual([sx.drucker_id, sx.slot], ['a1-1', 'ext']);
  const sy = spulen.spule(db, y);
  assert.deepStrictEqual([sy.drucker_id, sy.slot], [null, null]);

  // offline-Zustände werden ignoriert
  manager.emit('zustand', { id: 'p2s-1' }, { online: false, slots: [{ slot: 'A1', rfid: 'R1' }] }, {});
  assert.strictEqual(spulen.spule(db, x).drucker_id, 'a1-1');

  // fremde RFID im Slot → eingetragene Spule mit anderer RFID ist nicht mehr dort
  manager.emit('zustand', drucker, { online: true, slots: [{ slot: 'ext', material: 'PETG', rfid: 'UNBEKANNT' }] }, {});
  assert.strictEqual(spulen.spule(db, x).drucker_id, null);
  f.stop();
  assert.strictEqual(manager.listenerCount('zustand'), 0);
});

test('Nachwiegen: Korrekturbuchung, damit Rest = brutto − tara', () => {
  const db = testDb();
  const s = spulen.anlegen(db, { material: 'PETG', netto_g: 1000, tara_g: 250 });
  db.prepare("INSERT INTO spulenbuchung (spule_id, zeit, gramm, grund) VALUES (?, 1, -100, 'druck')").run(s);
  assert.deepStrictEqual(spulen.wiegen(db, s, 1100), { alt: 900, neu: 850, differenz: -50 });
  assert.strictEqual(rest(db, s), 850);
  assert.deepStrictEqual(spulen.wiegen(db, s, '1150'), { alt: 850, neu: 900, differenz: 50 });
  const ohneTara = spulen.anlegen(db, { material: 'PETG' });
  assert.throws(() => spulen.wiegen(db, ohneTara, 900), /Tara/);
  // leer markieren: Rest 0, Platz frei
  spulen.zuordnen(db, s, 'p2s-1', 'A1');
  spulen.leerMarkieren(db, s);
  const leer = spulen.spule(db, s);
  assert.strictEqual(leer.rest_g, 0);
  assert.strictEqual(leer.status, 'leer');
  assert.strictEqual(leer.drucker_id, null);
});

test('Warnungen: Material unter Mindestmenge, Spulen unter 100 g', () => {
  const db = testDb(); // PETG mindest_kg 10
  const a = spulen.anlegen(db, { material: 'PETG', netto_g: 1000 });
  const b = spulen.anlegen(db, { material: 'PETG', netto_g: 1000, farbe: 'Schwarz' });
  db.prepare("INSERT INTO spulenbuchung (spule_id, zeit, gramm, grund) VALUES (?, 1, -950, 'druck')").run(b);
  const w = spulen.warnungen(db);
  assert.ok(w.some((x) => x.art === 'material' && x.material === 'PETG'));
  assert.ok(w.some((x) => x.art === 'spule' && x.spule_id === b && /50 g/.test(x.text)));
  assert.ok(!w.some((x) => x.art === 'spule' && x.spule_id === a));
  const petg = spulen.materialSummen(db).find((m) => m.code === 'PETG');
  assert.deepStrictEqual([petg.rest_g, petg.spulen, petg.ampel], [1050, 2, 'rot']);
  assert.deepStrictEqual(spulen.materialRest(db), { PETG: 1050 });
  // genug Material → keine Materialwarnung
  db.prepare("UPDATE material SET mindest_kg = 1 WHERE code = 'PETG'").run();
  assert.ok(!spulen.warnungen(db).some((x) => x.art === 'material' && x.material === 'PETG'));
  assert.ok(!spulen.warnungen(db).some((x) => x.material === 'PLA'), 'PLA wird nicht benutzt – keine Warnung (Migration 002)');
  assert.strictEqual(spulen.materialSummen(db).find((m) => m.code === 'PETG').ampel, 'gelb');
});

test('Spule anlegen prüft Eingaben', () => {
  const db = testDb();
  assert.throws(() => spulen.anlegen(db, {}), /Material/);
  assert.throws(() => spulen.anlegen(db, { material: 'PETG', farbe_hex: 'red;x' }), /#RRGGBB/);
  const id = spulen.anlegen(db, { material: 'PETG', farbe_hex: 'c9a227', rfid: 'R5' });
  assert.strictEqual(spulen.spule(db, id).farbe_hex, '#C9A227');
  assert.strictEqual(spulen.spule(db, id).netto_g, 5000, 'Standard: 5-kg-Rolle');
  assert.throws(() => spulen.anlegen(db, { material: 'PETG', rfid: 'R5' }), /RFID/);
  assert.throws(() => spulen.zuordnen(db, id, 'p2s-1', 'X; DROP'), /Slot/);
  assert.throws(() => spulen.zuordnen(db, id, 'gibts-nicht', 'A1'), /Drucker/);
});

test('Filament-Seite escapt Spulen- und Slotdaten', () => {
  const { seiteFilament } = require('../src/web/seiten/filament');
  const db = testDb();
  const boese = '<script>alert(1)</script>';
  spulen.anlegen(db, { material: 'PETG', marke: boese, farbe: boese, drucker_id: 'p2s-1', slot: 'A1' });
  const manager = { liste: () => [{ drucker: { id: 'p2s-1', name: boese, modell: 'P2S' },
    zustand: { status: 'bereit', online: true, slots: [{ slot: 'A1', material: boese, farbe: 'red;background:url(x)' }] } }] };
  const html = seiteFilament({ db, manager, log: stillesLog, dienste: {}, config: {} }, {});
  assert.ok(!html.includes('<script>alert'));
  assert.ok(!/url\(x\)/.test(html), 'ungültige Farbe nicht ins style');
  assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
});

test('Reichweite: Verbrauch der letzten 14 Tage gegen Lieferzeit → Nachbestell-Warnung', () => {
  const db = testDb();
  const jetzt = Date.UTC(2026, 8, 29, 12);
  const TAG = 86400000;
  // 2 Rollen à 5 kg: eine im Drucker, eine im Lager
  spulen.anlegen(db, { material: 'PETG', drucker_id: 'p2s-1', slot: 'ext' }, jetzt - 20 * TAG);
  spulen.anlegen(db, { material: 'PETG' }, jetzt - 20 * TAG);
  // 14 Tage lang je 1 kg/Tag verdruckt
  const ein = db.prepare("INSERT INTO job (drucker_id, fingerabdruck, start, ende, ergebnis, gramm_ist) VALUES ('p2s-1', ?, ?, ?, 'fertig', 1000)");
  for (let i = 1; i <= 14; i += 1) ein.run(`j${i}`, jetzt - i * TAG - 3600000, jetzt - i * TAG);
  const petg = spulen.materialSummen(db, jetzt).find((m) => m.code === 'PETG');
  assert.strictEqual(petg.im_drucker, 1);
  assert.strictEqual(petg.im_lager, 1);
  assert.ok(Math.abs(petg.verbrauch_tag_g - 1000) < 1e-6);
  assert.ok(Math.abs(petg.reichweite_tage - 10) < 1e-6, '10 kg / 1 kg pro Tag');
  assert.strictEqual(petg.ampel, 'rot', 'Reichweite 10 Tage < Lieferzeit 98 + Puffer 14');
  const w = spulen.warnungen(db, jetzt).find((x) => x.art === 'material' && x.material === 'PETG');
  assert.match(w.text, /noch ca\. 10 Tage – Lieferzeit 98 Tage/);
  // ohne Drucke keine Reichweite und keine Reichweiten-Warnung
  const leer = testDb();
  spulen.anlegen(leer, { material: 'PETG' }, jetzt);
  assert.strictEqual(spulen.materialSummen(leer, jetzt).find((m) => m.code === 'PETG').reichweite_tage, null);
});

test('Rollenwechsel: alte Rolle leer, älteste Lagerrolle rein; ohne Lagerrolle Fehler', () => {
  const db = testDb();
  const a = spulen.anlegen(db, { material: 'PETG', drucker_id: 'p2s-1', slot: 'ext' }, 1000);
  const b = spulen.anlegen(db, { material: 'PETG' }, 2000);
  const c = spulen.anlegen(db, { material: 'PETG' }, 3000);
  const erg = spulen.wechseln(db, 'p2s-1', 'ext', 5000);
  assert.deepStrictEqual(erg, { alt: a, neu: b, waehrendDruck: false });
  assert.strictEqual(spulen.spule(db, a).status, 'leer');
  assert.strictEqual(spulen.spule(db, a).rest_g, 0);
  assert.strictEqual(spulen.spule(db, b).drucker_id, 'p2s-1');
  assert.strictEqual(spulen.spule(db, c).drucker_id, null);
  spulen.wechseln(db, 'p2s-1', 'ext', 6000);
  assert.throws(() => spulen.wechseln(db, 'p2s-1', 'ext', 7000), /Keine PETG-Rolle mehr im Lager/);
  assert.strictEqual(spulen.spule(db, c).status, 'aktiv', 'fehlgeschlagener Wechsel ändert nichts');
});

// Abzeichen FILAMENT (0.6): eine schlanke Zählung statt warnungen() – muss auf allen Daten dieselbe Zahl ergeben
test('Abzeichen-Zählung: warnungenAnzahl() = warnungen().length auf wechselnden Beständen (Material, Mindestmenge, Reichweite, Schwellen)', () => {
  const TAG = 86400000;
  const jetzt = Date.UTC(2026, 9, 26, 12);
  // kleiner, fester Zufall: jede Runde andere, aber wiederholbare Daten
  let saat = 7;
  const zufall = () => { saat = (saat * 1103515245 + 12345) % 2147483648; return saat / 2147483648; };
  const eins = (liste) => liste[Math.floor(zufall() * liste.length)];
  const faelle = [];
  for (let runde = 0; runde < 40; runde += 1) {
    const db = testDb();
    db.prepare('UPDATE material SET mindest_kg = ? WHERE code = ?').run(eins([0, 0, 2, 10, 25]), 'PETG');
    db.prepare('UPDATE material SET mindest_kg = ? WHERE code = ?').run(eins([0, 0, 1, 3]), 'PLA');
    // lieferzeit_tage legt Migration 013 an (98 bei einer Farm von vor 0.10) – hier nur überschreiben
    if (zufall() < 0.3) db.prepare("UPDATE einstellung SET wert = ? WHERE schluessel = 'lieferzeit_tage'").run(String(eins([0, 7, 30, 98])));
    if (zufall() < 0.3) db.prepare("INSERT INTO einstellung (schluessel, wert) VALUES ('puffer_tage', ?)").run(String(eins([0, 3, 14])));
    // Druckdateien mit Material (Verbrauch je Material) und Drucke der letzten 3 Wochen
    const dateien = ['PETG', 'PLA', 'TPU', null].map((m) => Number(db.prepare("INSERT INTO druckdatei (name, muster, material) VALUES (?, '', ?)")
      .run(`D-${m}`, m).lastInsertRowid));
    const drucke = Math.floor(zufall() * 30);
    for (let i = 0; i < drucke; i += 1) {
      const ende = jetzt - Math.floor(zufall() * 21 * TAG);
      db.prepare("INSERT INTO job (drucker_id, fingerabdruck, start, ende, ergebnis, gramm_ist, druckdatei_id) VALUES ('p2s-1', ?, ?, ?, 'fertig', ?, ?)")
        .run(`r${runde}-${i}`, ende - 3600000, ende, eins([0, 12.5, 300, 1500, 4200]), eins([...dateien, null]));
    }
    // Rollen: aktiv, leer, archiv; im Drucker oder im Lager; Rest knapp über, auf und unter den Schwellen (100 g, 5 %)
    const rollen = 1 + Math.floor(zufall() * 9);
    const plaetze = ['p2s-1', 'a1-1', 'e5m-1'];
    for (let i = 0; i < rollen; i += 1) {
      const netto = eins([1000, 1000, 5000, 5000, 750, 2000]);
      const status = eins(['aktiv', 'aktiv', 'aktiv', 'leer', 'archiv']);
      const platz = status === 'aktiv' && plaetze.length && zufall() < 0.5 ? plaetze.pop() : null;
      const id = Number(db.prepare(`INSERT INTO spule (material, netto_g, status, drucker_id, slot, eingang) VALUES (?, ?, ?, ?, ?, ?)`)
        .run(eins(['PETG', 'PETG', 'petg', 'PLA', 'TPU', 'PETG-CF']), netto, status, platz, platz ? 'ext' : null, jetzt - 30 * TAG).lastInsertRowid);
      const ziel = eins([netto, netto * 0.5, 260, 250.5, 250, 249.9, 100.2, 100, 99.5, 40, 0, -15]);
      // in mehreren Buchungen (Druck, Korrektur) bis zum Zielrest
      let offen = ziel - netto;
      const teile = 1 + Math.floor(zufall() * 4);
      for (let t = 0; t < teile; t += 1) {
        const gramm = t === teile - 1 ? offen : Math.round(offen * zufall() * 10) / 10;
        db.prepare("INSERT INTO spulenbuchung (spule_id, zeit, gramm, grund) VALUES (?, ?, ?, ?)").run(id, jetzt - t * 1000, gramm, t ? 'korrektur' : 'druck');
        offen -= gramm;
      }
    }
    const erwartet = spulen.warnungen(db, jetzt).length;
    assert.strictEqual(spulen.warnungenAnzahl(db, jetzt), erwartet, `Runde ${runde}`);
    faelle.push(erwartet);
  }
  // die Daten decken wirklich verschiedene Fälle ab (wenige bis viele Warnungen)
  assert.ok(Math.min(...faelle) <= 1 && Math.max(...faelle) >= 5 && new Set(faelle).size >= 4, faelle.join(','));
  // und ohne jede Warnung: volle Rolle, keine Mindestmenge
  const ruhig = testDb();
  ruhig.prepare("UPDATE material SET mindest_kg = 0 WHERE code = 'PETG'").run();
  spulen.anlegen(ruhig, { material: 'PETG', drucker_id: 'p2s-1', slot: 'ext' }, jetzt);
  assert.deepStrictEqual([spulen.warnungenAnzahl(ruhig, jetzt), spulen.warnungen(ruhig, jetzt).length], [0, 0]);
});
