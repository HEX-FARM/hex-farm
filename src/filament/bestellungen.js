// ============================================================
//  Filament-Bestellungen (Migration 011): was bestellt, aber noch nicht da ist, zählt zur Reichweite
//  (spulen.summenAus) – „Jetzt nachbestellen" meldet sich erst wieder, wenn Bestand + offene Bestellungen
//  nicht für Lieferzeit + Puffer reichen.
//    liste(db, { offen })      Bestellungen, offene nach erwartetem Eingang
//    jeMaterial(db)            { PETG: { offen_g, erwartet (früheste), anzahl } } – nur offene
//    anlegen(db, eingabe, jetzt)  { material, kg, bestellt, erwartet, notiz } – erwartet ohne Angabe:
//                              bestellt + Lieferzeit (Einstellungen → Betrieb); wirft Error mit Satz
//    eingangBuchen(db, material, gramm, jetzt)  Wareneingang bucht die offenen Bestellungen dieses Materials
//                              ab, die früheste zuerst; ganz eingegangen → geliefert → [{ id, abgebucht_g, offen_g }]
//    abschliessen(db, id, jetzt) Rest gilt als erledigt (weniger geliefert, anders bezogen) · loeschen(db, id)
// ============================================================
const vorgaben = require('../vorgaben');
const { zahlLesen } = require('../util/zahl');
const { t, locale } = require('../sprache');

const TAG = 86400000;
const KG_MAX = 10000;
const NOTIZ_MAX = 200;
const FRUEHESTENS = Date.UTC(2015, 0, 1);
const ZUKUNFT_MS = 5 * 60000;
const REST_G = 1; // darunter ist eine Bestellung ganz eingegangen (Rundung der Rollen-Gramm)

const material = (m) => String(m ?? '').trim().toUpperCase();

function liste(db, { offen = false } = {}) {
  return db.prepare(`SELECT * FROM filament_bestellung${offen ? ' WHERE geliefert IS NULL' : ''}
    ORDER BY geliefert IS NOT NULL, erwartet, id`).all();
}

function jeMaterial(db) {
  const erg = {};
  for (const b of db.prepare(`SELECT UPPER(material) AS material, offen_g, erwartet FROM filament_bestellung
      WHERE geliefert IS NULL AND offen_g > 0`).all()) {
    const e = erg[b.material] || { offen_g: 0, erwartet: null, anzahl: 0 };
    e.offen_g += b.offen_g;
    e.anzahl += 1;
    e.erwartet = e.erwartet == null ? b.erwartet : Math.min(e.erwartet, b.erwartet);
    erg[b.material] = e;
  }
  return erg;
}

function anlegen(db, { material: m, kg, bestellt = null, erwartet = null, notiz = null } = {}, jetzt = Date.now()) {
  const code = material(m);
  if (!/^[A-Z0-9][A-Z0-9 +-]{0,19}$/.test(code)) throw new Error(t('Material: e.g. PETG.'));
  const menge = zahlLesen(kg);
  if (!(menge > 0 && menge <= KG_MAX)) throw new Error(t('Amount: kilograms from {min} to {max}, e.g. 250.', { min: (0.1).toLocaleString(locale()), max: KG_MAX.toLocaleString(locale()) }));
  const am = bestellt == null ? jetzt : Number(bestellt);
  if (!Number.isFinite(am) || am < FRUEHESTENS) throw new Error(t('The order date is not valid.'));
  if (am > jetzt + ZUKUNFT_MS) throw new Error(t('The order date is in the future.'));
  const kommt = erwartet == null ? am + vorgaben.lieferzeitTage(db) * TAG : Number(erwartet);
  if (!Number.isFinite(kommt) || kommt < am) throw new Error(t('The delivery cannot come before the order.'));
  const g = Math.round(menge * 1000);
  const text = String(notiz ?? '').trim().replace(/\s+/g, ' ').slice(0, NOTIZ_MAX) || null;
  const id = Number(db.prepare(`INSERT INTO filament_bestellung (material, menge_g, offen_g, bestellt, erwartet, notiz)
    VALUES (?, ?, ?, ?, ?, ?)`).run(code, g, g, Math.round(am), Math.round(kommt), text).lastInsertRowid);
  return db.prepare('SELECT * FROM filament_bestellung WHERE id = ?').get(id);
}

function eingangBuchen(db, m, gramm, jetzt = Date.now()) {
  let rest = Number(gramm) || 0;
  const gebucht = [];
  if (rest <= 0) return gebucht;
  const offene = db.prepare(`SELECT * FROM filament_bestellung WHERE geliefert IS NULL AND UPPER(material) = ?
    ORDER BY erwartet, id`).all(material(m));
  const setzen = db.prepare('UPDATE filament_bestellung SET offen_g = ?, geliefert = ? WHERE id = ?');
  db.transaction(() => {
    for (const b of offene) {
      if (rest <= 0) break;
      const ab = Math.min(b.offen_g, rest);
      rest -= ab;
      const offen = b.offen_g - ab < REST_G ? 0 : b.offen_g - ab;
      setzen.run(offen, offen ? null : jetzt, b.id);
      gebucht.push({ id: b.id, abgebucht_g: ab, offen_g: offen, bestellt: b.bestellt });
    }
  })();
  return gebucht;
}

function abschliessen(db, id, jetzt = Date.now()) {
  const b = db.prepare('SELECT * FROM filament_bestellung WHERE id = ? AND geliefert IS NULL').get(Number(id));
  if (!b) return null;
  db.prepare('UPDATE filament_bestellung SET geliefert = ? WHERE id = ?').run(jetzt, b.id);
  return b;
}

function loeschen(db, id) {
  const b = db.prepare('SELECT * FROM filament_bestellung WHERE id = ?').get(Number(id));
  if (!b) return null;
  db.prepare('DELETE FROM filament_bestellung WHERE id = ?').run(b.id);
  return b;
}

module.exports = { liste, jeMaterial, anlegen, eingangBuchen, abschliessen, loeschen };
