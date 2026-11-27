// ============================================================
//  Verkäufe für den Bestseller-Vorrat (Druckplan, Stufe 4): Stück je SKU in 7 und 30 Tagen aus dem letzten
//  Stand der Bedarfsquelle (Dienst packstation, Vertrag docs/de/bedarfsquelle.md). HEX-FARM fragt dafür
//  nichts zusätzlich ab – die Quelle rechnet die Zahlen selbst.
//    vorratTage(db) → Tage Vorrat (einstellung bestseller_vorrat_tage, Vorgabe 14, 0 = aus)
//    lesen(db, jetzt) → { tage, stand (ms) | null, je_sku: [{ sku, t7, t30 }], hinweis }
//      je_sku   leer, wenn aus, ohne Verkaufszahlen oder wenn sie älter als 30 Tage sind
//      hinweis  ein Satz für den Druckplan, wenn Zahlen fehlen, alt sind oder die Quelle einen Fehler meldet – sonst ''
// ============================================================
const { einstellung } = require('../db');
const { standLesen } = require('../packstation');
const { NAME } = require('../packstation/name');
const { datumJahr } = require('../web/format');

const VORGABE_TAGE = 14;
const MAX_TAGE = 90;
const ALT_TAGE = 7; // älter: Hinweis, aber noch rechnen (Bestseller ändern sich langsam)
const ZU_ALT_TAGE = 30; // älter: nicht mehr rechnen
const TAG = 86400000;
const AUFFRISCHEN = `bei der ${NAME} den Stand auffrischen, dann kommen neue Zahlen.`;

function vorratTage(db) {
  const n = Number(einstellung(db, 'bestseller_vorrat_tage', String(VORGABE_TAGE)));
  return Number.isInteger(n) && n >= 0 && n <= MAX_TAGE ? n : VORGABE_TAGE;
}

function lesen(db, jetzt = Date.now()) {
  const tage = vorratTage(db);
  const leer = (hinweis = '') => ({ tage, stand: null, je_sku: [], hinweis });
  if (!tage) return leer();
  const s = standLesen(db);
  if (!s) return leer(); // keine Bedarfsquelle angebunden – Stufe 4 still aus
  const v = (s.daten && s.daten.verkauf) || {};
  const stand = v.stand ? Date.parse(v.stand) : NaN;
  if (!Number.isFinite(stand)) return leer(`Bestseller-Vorrat: Die ${NAME} hat noch keine Verkaufszahlen – ${AUFFRISCHEN}`);
  const alter = (jetzt - stand) / TAG;
  if (alter > ZU_ALT_TAGE) {
    return leer(`Bestseller-Vorrat: Die Verkaufszahlen vom ${datumJahr(stand)} sind älter als ${ZU_ALT_TAGE} Tage – ${AUFFRISCHEN}`);
  }
  const jeSku = Array.isArray(v.je_sku) ? v.je_sku : [];
  let hinweis = alter > ALT_TAGE ? `Bestseller-Vorrat rechnet mit Verkaufszahlen vom ${datumJahr(stand)} – ${AUFFRISCHEN}` : '';
  // wie beim Bedarf: die Quelle hat bei ihrem Abruf einen Fehler gemeldet (Stand = Zeit des Versuchs)
  if (v.fehler) {
    hinweis = `Bestseller-Vorrat: Die ${NAME} meldet einen Fehler beim Abruf der Verkäufe („${v.fehler}“) – `
      + `${jeSku.length ? 'es gelten die zuletzt geladenen Zahlen' : 'noch keine Zahlen'}; dort später noch einmal auffrischen.`;
  }
  return { tage, stand, je_sku: jeSku, hinweis };
}

module.exports = { lesen, vorratTage, VORGABE_TAGE, MAX_TAGE, ALT_TAGE, ZU_ALT_TAGE };
