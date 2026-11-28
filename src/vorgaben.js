// ============================================================
//  Startwerte, die jede Farm unter Einstellungen › Betrieb selbst festlegt (0.10.0)
//  Gespeichert in der Tabelle einstellung. Migration 013 legt sie an: Datenbanken von vor 0.10 behalten
//  ihr bisheriges Verhalten, neue Installationen starten neutral (Werte unten).
//    filament_material   Material im Wareneingang, für Rollen ohne Angabe und im Druckplan für Drucker ohne Rolle
//    filament_marke      Marke im Wareneingang (leer = keine)
//    filament_farbe      Farbe (Name) im Wareneingang (leer = keine)
//    filament_netto_g    Netto je Rolle im Wareneingang und für Rollen ohne Angabe
//    lieferzeit_tage     Filament-Lieferzeit fürs Nachbestellen
// ============================================================
const { einstellung } = require('./db');
const { t } = require('./sprache');

const NEUTRAL = Object.freeze({ material: 'PLA', marke: '', farbe: '', netto_g: 1000, lieferzeit_tage: 14 });
const GRENZEN = Object.freeze({ netto_min: 50, netto_max: 50000, liefer_max: 365 });
const MATERIAL_MUSTER = /^[A-Z0-9][A-Z0-9+\-./]{0,19}$/;

const ganz = (wert, vorgabe, min, max) => {
  const n = Number(String(wert ?? '').trim());
  return Number.isInteger(n) && n >= min && n <= max ? n : vorgabe;
};

// Material in Großbuchstaben (wie überall), sonst die neutrale Vorgabe
const material = (db) => {
  const m = String(einstellung(db, 'filament_material', NEUTRAL.material) || '').trim().toUpperCase();
  return MATERIAL_MUSTER.test(m) ? m : NEUTRAL.material;
};
const marke = (db) => String(einstellung(db, 'filament_marke', NEUTRAL.marke) ?? '').trim().slice(0, 40);
const farbe = (db) => String(einstellung(db, 'filament_farbe', NEUTRAL.farbe) ?? '').trim().slice(0, 40);
const nettoG = (db) => ganz(einstellung(db, 'filament_netto_g'), NEUTRAL.netto_g, GRENZEN.netto_min, GRENZEN.netto_max);
const lieferzeitTage = (db) => ganz(einstellung(db, 'lieferzeit_tage'), NEUTRAL.lieferzeit_tage, 0, GRENZEN.liefer_max);

// Rollen-Sorte im Wareneingang: { material, marke, netto_g } (wie spulen.sorten; die Farbe gehört nicht zur Sorte)
const sorte = (db) => ({ material: material(db), marke: marke(db), netto_g: nettoG(db) });

// Formularwerte prüfen → { werte: { filament_material, filament_marke, filament_farbe, filament_netto_g } | null, fehler }
// Fehlt ein Feld (älteres Formular), bleibt es unverändert (nicht in werte).
function ausFormular(body = {}) {
  const werte = {};
  if (body.filament_material !== undefined) {
    const m = String(body.filament_material).trim().toUpperCase();
    if (!MATERIAL_MUSTER.test(m)) return { werte: null, fehler: t('Material: 1 to 20 characters, e.g. PLA or PETG.') };
    werte.filament_material = m;
  }
  if (body.filament_marke !== undefined) {
    const k = String(body.filament_marke).replace(/\s+/g, ' ').trim();
    if (k.length > 40) return { werte: null, fehler: t('Brand: at most 40 characters.') };
    werte.filament_marke = k;
  }
  if (body.filament_farbe !== undefined) {
    const f = String(body.filament_farbe).replace(/\s+/g, ' ').trim();
    if (f.length > 40) return { werte: null, fehler: t('Colour: at most 40 characters.') };
    werte.filament_farbe = f;
  }
  if (body.filament_netto_g !== undefined) {
    const n = Number(String(body.filament_netto_g).trim());
    if (!(Number.isInteger(n) && n >= GRENZEN.netto_min && n <= GRENZEN.netto_max)) {
      return { werte: null, fehler: t('Net per spool: {min} to {max} g.', { min: GRENZEN.netto_min, max: GRENZEN.netto_max }) };
    }
    werte.filament_netto_g = n;
  }
  return { werte, fehler: null };
}

module.exports = { NEUTRAL, GRENZEN, material, marke, farbe, nettoG, lieferzeitTage, sorte, ausFormular };
