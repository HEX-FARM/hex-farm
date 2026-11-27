// ============================================================
//  Teil zu einem Druck – für die Kachel (kachelDaten) und den Push, nur lesend.
//    laden(db, { datei, modell, druckerId } | { druckdateiId }) → Info | null
//      ohne druckdateiId: Druckdatei des jüngsten Jobs dieses Druckers mit diesem
//      Dateinamen (auch eine im Protokoll von Hand geänderte), sonst über den Namen
//      aus dem Katalog
//    Info = { druckdatei_id, name, stueck, stueckPlatte, platten, gramm, minuten, minutenPlatte, bildUrl }
//      name     ein Teil: dessen Name; zwei: „A + B"; mehr: „A + 2 weitere"; ohne Teile: Name der Druckdatei
//      stueck   Teile je Druck (Stück je Platte × Platten) | null
//      gramm / minuten  je Druck laut Katalog (× Platten) | null
// ============================================================
const zuordnung = require('./zuordnung');

function druckdateiFuer(db, { datei, modell = null, druckerId = null } = {}) {
  if (!datei) return null;
  const job = druckerId ? db.prepare('SELECT druckdatei_id FROM job WHERE drucker_id = ? AND datei = ? ORDER BY id DESC LIMIT 1')
    .get(druckerId, String(datei).trim()) : null;
  return (job && job.druckdatei_id != null && db.prepare('SELECT * FROM druckdatei WHERE id = ?').get(job.druckdatei_id))
    || zuordnung.finden(db, datei, { modell });
}

// Anzeigename aus den Teilen einer Druckdatei (nach Stück je Platte sortiert):
// ein Teil → sein Name, zwei → „A + B", mehr → „A + 2 weitere", keins → ersatz (Name der Druckdatei).
// Auch für „Zuletzt: …" auf der Drucker-Karte (kachelDaten).
function teilName(namen, ersatz = null) {
  const n = (namen || []).filter(Boolean);
  if (n.length === 1) return n[0];
  if (n.length === 2) return `${n[0]} + ${n[1]}`;
  if (n.length > 2) return `${n[0]} + ${n.length - 1} weitere`;
  return ersatz;
}

function ausDruckdatei(db, dd) {
  if (!dd) return null;
  const teile = db.prepare(`SELECT t.name, dt.stueck_platte FROM druckdatei_teil dt JOIN teil t ON t.id = dt.teil_id
    WHERE dt.druckdatei_id = ? ORDER BY dt.stueck_platte DESC, t.name`).all(dd.id);
  const platten = Math.max(1, Number(dd.platten) || 1);
  const name = teilName(teile.map((t) => t.name), dd.name);
  const stueckPlatte = teile.reduce((s, t) => s + (Number(t.stueck_platte) || 0), 0);
  const minutenPlatte = Number(dd.minuten_platte) > 0 ? Number(dd.minuten_platte) : null;
  // bild_stand kommt mit Migration 004 (Teil-Bild); ohne Spalte ist es undefined
  const bildUrl = dd.bild_stand
    ? `/bilder/druckdatei/${encodeURIComponent(dd.id)}.png?v=${encodeURIComponent(String(dd.bild_stand))}`
    : null;
  return {
    druckdatei_id: dd.id,
    name,
    stueck: stueckPlatte > 0 ? stueckPlatte * platten : null,
    stueckPlatte: stueckPlatte > 0 ? stueckPlatte : null,
    platten,
    gramm: Number(dd.gramm_platte) > 0 ? Number(dd.gramm_platte) * platten : null,
    minuten: minutenPlatte ? minutenPlatte * platten : null,
    minutenPlatte,
    bildUrl,
  };
}

function laden(db, { datei = null, modell = null, druckerId = null, druckdateiId = null } = {}) {
  const dd = druckdateiId != null
    ? db.prepare('SELECT * FROM druckdatei WHERE id = ?').get(druckdateiId)
    : druckdateiFuer(db, { datei, modell, druckerId });
  return ausDruckdatei(db, dd || null);
}

module.exports = { laden, druckdateiFuer, ausDruckdatei, teilName };
