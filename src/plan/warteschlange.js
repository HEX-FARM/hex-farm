// ============================================================
//  Warteschlange (W1): geplante Druckaufträge in fester Reihenfolge – ohne Steuerung.
//  HEX-FARM startet nichts. Es zeigt je Drucker den nächsten passenden Auftrag
//  („Als Nächstes" auf der Karte, „danach" in der Meldung „Platte abnehmen"), und
//  beginnt dort ein Druck mit dieser Druckdatei, wird der Auftrag beim Druckstart
//  automatisch als „gestartet" verknüpft (plan/index.js, Ereignis 'geoeffnet').
//  „Passend" wie im Druckplan (druckplan.kompatibel): Modell, PrintFlow, geladenes
//  Material – dazu ein fester Ziel-Drucker, wenn gesetzt.
//    REIHENFOLGE       ORDER BY für geplante Aufträge (Alias a)
//    SPITZE_SQL        reihenfolge vor dem ersten geplanten Auftrag (zurück an die Spitze)
//    reihenfolgeVergleich(a, b)  dieselbe Ordnung für Zeilen im Speicher (druckplan.js)
//    liste(db)         geplante Aufträge mit Druckdatei, Teil und Ziel-Drucker, in Reihenfolge
//    naechsteNummer(db) → reihenfolge für einen neuen Auftrag (hinten anstellen)
//    verschieben(db, id, richtung)   'hoch' | 'runter' | 'oben' – tauscht mit dem Nachbarn
//    zielSetzen(db, id, druckerId|null)  Ziel muss zur Druckdatei passen (Modell, PrintFlow)
//    zielPruefen(db, druckdatei, druckerId) → Drucker | null (wirft, wenn er nicht passt)
//    naechsterFuer(db, drucker, { zustand, spulenMaterial }) → nächster passender Auftrag | null
//    verteilen(db, eintraege, { jetzt, spulenMaterial }) → Map(drucker_id → nächster): wie im Druckplan
//                      bekommen freie Drucker der Reihe nach je den ersten passenden Auftrag mit Platten
//                      übrig, danach Drucker mit voller Platte aus dem Rest – zwei Karten zeigen so nie
//                      denselben letzten Lauf (Karten „Als Nächstes"/„Danach", Meldung „Platte abnehmen")
//    passenderAuftrag(db, drucker, druckdateiId, { vor }) → erster geplanter Auftrag dieser Datei für den
//                      Drucker, angelegt bis vor (ms) | null
//    spulenMaterialLaden(db) → { drucker_id: ['PETG', …] } (Material der eingesetzten Rollen)
// ============================================================
const druckplan = require('./druckplan');
const vorgaben = require('../vorgaben');
const { t } = require('../sprache');

const REIHENFOLGE = 'COALESCE(a.reihenfolge, 9007199254740991), a.erstellt, a.id';
const SPITZE_SQL = "(SELECT COALESCE(MIN(reihenfolge), 1) - 1 FROM druckauftrag WHERE status = 'geplant')";
const { reihenfolgeVergleich } = druckplan; // dieselbe Ordnung für Zeilen im Speicher

// Material der eingesetzten Rollen je Drucker → { drucker_id: ['PETG', …] }
// (externe Rolle zuerst; nur aktive, einem Drucker zugeordnete Rollen)
function spulenMaterialLaden(db) {
  const erg = {};
  const zeilen = db.prepare(`SELECT drucker_id, material FROM spule
    WHERE status = 'aktiv' AND drucker_id IS NOT NULL AND material IS NOT NULL AND TRIM(material) != ''
    ORDER BY drucker_id, (slot = 'ext') DESC, id`).all();
  for (const z of zeilen) {
    const m = String(z.material).trim().toUpperCase();
    if (!erg[z.drucker_id]) erg[z.drucker_id] = [];
    if (!erg[z.drucker_id].includes(m)) erg[z.drucker_id].push(m);
  }
  return erg;
}

// geplante Aufträge mit allem, was Liste, Karte und Meldung brauchen
function liste(db) {
  return db.prepare(`SELECT a.id, a.druckdatei_id, a.platten, a.erstellt, a.reihenfolge, a.drucker_ziel,
      d.name AS druckdatei, d.modelle, d.material, d.platten AS datei_platten, d.minuten_platte, d.gramm_platte, d.aktiv,
      r.name AS ziel_name,
      (SELECT t.name FROM druckdatei_teil dt JOIN teil t ON t.id = dt.teil_id
        WHERE dt.druckdatei_id = a.druckdatei_id ORDER BY dt.stueck_platte DESC, t.id LIMIT 1) AS teil
    FROM druckauftrag a JOIN druckdatei d ON d.id = a.druckdatei_id LEFT JOIN drucker r ON r.id = a.drucker_ziel
    WHERE a.status = 'geplant' ORDER BY ${REIHENFOLGE}`).all();
}

function naechsteNummer(db) {
  const r = db.prepare("SELECT MAX(reihenfolge) AS m FROM druckauftrag WHERE status = 'geplant'").get();
  return (Number(r && r.m) || 0) + 1;
}

// Platz in der Warteschlange tauschen: 'hoch' / 'runter' mit dem Nachbarn, 'oben' an die Spitze
function verschieben(db, id, richtung) {
  return db.transaction(() => {
    const reihe = liste(db);
    const i = reihe.findIndex((a) => a.id === Number(id));
    if (i < 0) throw new Error(t('Job not in the queue'));
    let neu = reihe.slice();
    if (richtung === 'oben') neu = [reihe[i], ...reihe.filter((_, j) => j !== i)];
    else {
      const j = richtung === 'hoch' ? i - 1 : richtung === 'runter' ? i + 1 : -1;
      if (j < 0 || j >= reihe.length) return false; // schon ganz oben/unten
      [neu[i], neu[j]] = [neu[j], neu[i]];
    }
    const setzen = db.prepare('UPDATE druckauftrag SET reihenfolge = ? WHERE id = ?');
    neu.forEach((a, n) => setzen.run(n + 1, a.id));
    return true;
  })();
}

// Ziel-Drucker für eine Druckdatei (Zeile mit name, aktiv, modelle, platten): muss sie drucken können
function zielPruefen(db, dd, druckerId) {
  if (!druckerId) return null;
  const d = db.prepare('SELECT id, name, modell, printflow FROM drucker WHERE id = ?').get(String(druckerId));
  if (!d) throw new Error(t('Printer not found'));
  if (!druckplan.kompatibel({ ...dd, aktiv: 1 }, { modell: d.modell, printflow: Boolean(d.printflow) })) {
    throw new Error(t('{datei} does not fit {name} (model or PrintFlow)', { datei: dd.name, name: d.name }));
  }
  return d;
}

function zielSetzen(db, id, druckerId) {
  const a = db.prepare(`SELECT d.name, d.aktiv, d.modelle, d.platten, d.material FROM druckauftrag a
    JOIN druckdatei d ON d.id = a.druckdatei_id WHERE a.id = ? AND a.status = 'geplant'`).get(Number(id));
  if (!a) throw new Error(t('Job not in the queue'));
  const ziel = zielPruefen(db, a, druckerId);
  db.prepare("UPDATE druckauftrag SET drucker_ziel = ? WHERE id = ? AND status = 'geplant'").run(ziel ? ziel.id : null, Number(id));
  return true;
}

// darf dieser Drucker den Auftrag drucken? (ohne Material: beim Druckstart zählt, was wirklich lief)
function passtZu(a, drucker, materialien = null) {
  const d = drucker || {};
  if (a.drucker_ziel && a.drucker_ziel !== d.id) return false;
  const dd = { aktiv: a.aktiv, modelle: a.modelle, platten: a.datei_platten, material: a.material };
  return druckplan.kompatibel(dd, { modell: d.modell, printflow: Boolean(d.printflow), materialien });
}

// { auftrag_id, druckdatei_id, druckdatei, teil, platten (dieser Lauf), rest (Platten im Auftrag), material, ziel }
const naechsterAus = (a, platten) => ({
  auftrag_id: a.id, druckdatei_id: a.druckdatei_id, druckdatei: a.druckdatei, teil: a.teil || null,
  platten, rest: a.platten, material: a.material || null, ziel: a.drucker_ziel || null,
});
const lauf = (a) => druckplan.plattenJeLauf({ platten: a.datei_platten });

// nächster passender Auftrag für einen Drucker (ohne Rücksicht auf andere Drucker) | null
function naechsterFuer(db, drucker, { zustand = null, spulenMaterial = null } = {}) {
  if (!db || !drucker || !drucker.id) return null;
  const { materialien } = druckplan.materialienFuer(drucker.id, zustand, spulenMaterial || spulenMaterialLaden(db), vorgaben.material(db));
  const a = liste(db).find((x) => passtZu(x, drucker, materialien));
  return a ? naechsterAus(a, Math.min(a.platten, lauf(a))) : null;
}

// Verteilung wie druckplan.berechnen: freie Drucker (bereit, erreichbar, nicht eben „gestartet an" gemeldet)
// in Manager-Reihenfolge, dann Drucker mit voller Platte (fertig) – je der erste passende Auftrag mit Platten übrig
function verteilen(db, eintraege, { jetzt = Date.now(), spulenMaterial = null } = {}) {
  const erg = new Map();
  if (!db) return erg;
  const reihe = liste(db).map((a) => ({ a, rest: Number(a.platten) || 1 }));
  if (!reihe.length) return erg;
  const material = spulenMaterial || spulenMaterialLaden(db);
  const vorgabe = vorgaben.material(db);
  const eben = new Set(db.prepare(`SELECT DISTINCT drucker_id FROM druckauftrag WHERE status = 'gestartet'
    AND drucker_id IS NOT NULL AND gestartet IS NOT NULL AND gestartet > ?`).all(jetzt - druckplan.EBEN_GESTARTET_MS)
    .map((r) => r.drucker_id));
  const erreichbar = (eintraege || []).filter((e) => e && e.drucker && e.drucker.id && e.zustand && e.zustand.online !== false);
  const zuteilen = (e) => {
    const { materialien } = druckplan.materialienFuer(e.drucker.id, e.zustand, material, vorgabe);
    const g = reihe.find((x) => x.rest > 0 && passtZu(x.a, e.drucker, materialien));
    if (!g) return;
    const platten = Math.min(g.rest, lauf(g.a));
    g.rest -= platten;
    erg.set(e.drucker.id, naechsterAus(g.a, platten));
  };
  erreichbar.filter((e) => e.zustand.status === 'bereit' && !eben.has(e.drucker.id)).forEach(zuteilen);
  erreichbar.filter((e) => e.zustand.status === 'fertig').forEach(zuteilen);
  return erg;
}

// Druckstart erkannt (Job mit bekannter Druckdatei): der erste geplante Auftrag genau dieser Datei,
// den dieser Drucker drucken darf – Material egal, gedruckt wird ja schon. vor: nur Aufträge, die bis
// dahin angelegt waren (ein während des Drucks angestellter Auftrag meint den nächsten Druck)
function passenderAuftrag(db, drucker, druckdateiId, { vor = null } = {}) {
  if (!db || !drucker || druckdateiId == null) return null;
  return liste(db).find((a) => a.druckdatei_id === Number(druckdateiId) && (vor == null || a.erstellt <= vor)
    && passtZu(a, drucker, null)) || null;
}

module.exports = {
  REIHENFOLGE, SPITZE_SQL, reihenfolgeVergleich, liste, naechsteNummer, verschieben, zielSetzen, zielPruefen,
  naechsterFuer, verteilen, passenderAuftrag, spulenMaterialLaden, passtZu,
};
