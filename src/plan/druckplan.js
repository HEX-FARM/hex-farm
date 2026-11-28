// ============================================================
//  DRUCKPLAN – reine Berechnung (kein DB-Zugriff; die Uhrzeit kommt als daten.jetzt).
//  Bedarf je SKU → Stückliste → Bedarf je Teil → Fehlmengen → Vorschläge.
//
//  Je Teil:
//    bedarf      Σ (SKU-Bedarf × Stücklistenmenge)
//    bestand     Σ Lagerbuchungen
//    inArbeit    offene Aufträge (geplant/gestartet) Platten × Stück/Platte
//                (läuft ihr Druck mit anderer Druckdatei: die des Drucks)
//                + laufende Jobs ohne zugehörigen Auftrag
//    rueckstand  max(0, bedarf − bestand − inArbeit)
//    fehl        max(0, bedarf + mindestbestand − bestand − inArbeit)
//
//  Stufen (Reihenfolge):
//    1 Rückstand            – größerer Rückstand zuerst
//    2 unter Mindestbestand – (bestand + inArbeit) < mindestbestand, geringste Deckung zuerst
//    3 Auffüllen            – übrige Fehlmengen, höchster DB je Druckstunde zuerst
//    4 Bestseller-Vorrat    – nur Teile, bei denen 1–3 nichts zu tun haben: Vorrat für daten.vorratTage Tage
//                             Verkauf (daten.verkauf: Stück je SKU in 7 und 30 Tagen, Bedarfsquelle; je Tag der
//                             höhere Schnitt, über die Stückliste in Teile) – was zuerst ausgeht, zuerst.
//                             Ohne Verkaufszahlen oder mit vorratTage 0 gibt es Stufe 4 nicht.
//  Eine Platte mit mehreren Teilen zählt für alle Teile (keine Doppelplanung).
//  Dateien mit mehreren Platten (PrintFlow) laufen nur auf PrintFlow-Druckern
//  und werden je Auftrag auf druckdatei.platten gedeckelt.
//
//  Material je freiem Drucker (A8): zuerst die eingesetzte Rolle aus der DB
//  (daten.spulenMaterial[drucker_id]), dann was der Drucker meldet, sonst
//  das Standardmaterial der Farm (daten.materialVorgabe, Einstellungen › Betrieb; ohne Angabe MATERIAL_VORGABE).
//  Grund: Die A1 meldet ab Werk „PLA", der P2S gar nichts – ohne die Rolle aus der DB
//  gäbe es für eine PETG-Farm nie PETG-Vorschläge.
// ============================================================

const { t, T } = require('../sprache');

const STUFEN = { 1: T('Backlog'), 2: T('below minimum stock'), 3: T('Top-up'), 4: T('Best-seller stock') };
const MATERIAL_VORGABE = 'PETG';
const OFFEN = new Set(['geplant', 'gestartet']);
const EBEN_GESTARTET_MS = 20 * 60000; // so lange gilt ein „gestartet an"-Drucker noch als belegt

const norm = (s) => String(s ?? '').trim().toUpperCase();
const liste = (s) => String(s ?? '').split(',').map(norm).filter(Boolean);
const zahlOder = (v, vorgabe = 0) => (Number.isFinite(Number(v)) && v !== null && v !== '' ? Number(v) : vorgabe);

// Stück dieses Teils je Platte in einer Druckdatei (0 = nicht enthalten)
function stueckJePlatte(dd, teilId) {
  const e = (dd.teile || []).find((tl) => tl.teil_id === teilId);
  return e ? zahlOder(e.stueck_platte) : 0;
}

// Stück je Druckstunde (0 = Druckzeit unbekannt)
function stueckProStunde(dd, teilId) {
  const m = zahlOder(dd.minuten_platte);
  if (m <= 0) return 0;
  return stueckJePlatte(dd, teilId) / (m / 60);
}

// Deckungsbeitrag je Druckstunde einer Platte: Σ(Stück × DB/Stück) / Stunden
function dbJeStunde(dd, teileNachId) {
  const m = zahlOder(dd.minuten_platte);
  if (m <= 0) return null;
  let summe = 0;
  for (const tl of dd.teile || []) {
    const teil = teileNachId.get(tl.teil_id);
    summe += zahlOder(tl.stueck_platte) * zahlOder(teil && teil.db_stueck);
  }
  return summe / (m / 60);
}

// Passt die Druckdatei zum Drucker?
//   filter.modell     Druckermodell (druckdatei.modelle leer = alle)
//   filter.printflow  true/false – Dateien mit mehreren Platten nur auf PrintFlow
//   filter.materialien Set geladener Materialien (null = unbekannt → kein Filter)
function kompatibel(dd, filter = {}) {
  if (!dd || dd.aktiv === 0) return false;
  const modelle = liste(dd.modelle);
  if (filter.modell && modelle.length && !modelle.includes(norm(filter.modell))) return false;
  if (filter.printflow === false && zahlOder(dd.platten, 1) > 1) return false;
  if (filter.materialien && dd.material && !filter.materialien.has(norm(dd.material))) return false;
  return true;
}

// Beste Druckdatei für ein Teil: meiste Stück je Stunde (unbekannte Zeit zuletzt)
function besteDatei(druckdateien, teilId, filter = {}) {
  let beste = null;
  for (const dd of druckdateien) {
    const stueck = stueckJePlatte(dd, teilId);
    if (stueck <= 0 || !kompatibel(dd, filter)) continue;
    if (!beste) { beste = dd; continue; }
    const a = stueckProStunde(dd, teilId);
    const b = stueckProStunde(beste, teilId);
    if (a > b || (a === b && (stueck > stueckJePlatte(beste, teilId) || (stueck === stueckJePlatte(beste, teilId) && dd.id < beste.id)))) {
      beste = dd;
    }
  }
  return beste;
}

// Platten eines Durchlaufs: Mehrplatten-Datei (PrintFlow) = bis zu dd.platten, sonst 1
const plattenJeLauf = (dd) => Math.max(1, zahlOder(dd.platten, 1));

// Reihenfolge geplanter Aufträge (Warteschlange): reihenfolge, ohne Wert hinten, dann erstellt und id
const OHNE_REIHENFOLGE = Number.MAX_SAFE_INTEGER;
const reihenfolgeVergleich = (a, b) => ((a.reihenfolge ?? OHNE_REIHENFOLGE) - (b.reihenfolge ?? OHNE_REIHENFOLGE))
  || zahlOder(a.erstellt) - zahlOder(b.erstellt) || a.id - b.id;

// SKU-Bedarf über die Stückliste in Teile auflösen.
// SKU ohne Stückliste, aber = teil.lager_sku → 1 Stück dieses Teils.
// SKUs ohne Rücksicht auf Groß-/Kleinschreibung (Shops schreiben sie unterschiedlich).
function explodieren(bedarf, stueckliste, teile) {
  const jeSku = new Map();
  for (const z of stueckliste || []) {
    const k = norm(z.sku);
    if (!jeSku.has(k)) jeSku.set(k, []);
    jeSku.get(k).push(z);
  }
  const lagerSku = new Map();
  for (const tl of teile || []) if (tl.lager_sku) lagerSku.set(norm(tl.lager_sku), tl.id);

  const jeTeil = new Map();
  const unbekannt = [];
  const add = (teilId, n) => jeTeil.set(teilId, (jeTeil.get(teilId) || 0) + n);
  for (const b of bedarf || []) {
    const menge = zahlOder(b.menge);
    if (menge <= 0) continue;
    const bom = jeSku.get(norm(b.sku));
    if (bom && bom.length) {
      for (const z of bom) add(z.teil_id, menge * zahlOder(z.menge, 1));
    } else if (lagerSku.has(norm(b.sku))) {
      add(lagerSku.get(norm(b.sku)), menge);
    } else {
      unbekannt.push({ sku: b.sku, menge });
    }
  }
  return { jeTeil, unbekannt };
}

// Teile in Arbeit: offene Aufträge + laufende Jobs, die zu keinem offenen Auftrag gehören
function inArbeitBerechnen(auftraege, laufend, ddNachId) {
  const jeTeil = new Map();
  const add = (dd, platten) => {
    for (const tl of dd.teile || []) {
      jeTeil.set(tl.teil_id, (jeTeil.get(tl.teil_id) || 0) + platten * zahlOder(tl.stueck_platte));
    }
  };
  const offene = (auftraege || []).filter((a) => OFFEN.has(a.status));
  for (const a of offene) {
    // laufender Druck des Auftrags, im Protokoll auf eine andere Druckdatei geändert → es zählt, was gedruckt wird
    const j = (laufend || []).find((x) => x.auftrag_id && x.auftrag_id === a.id && x.druckdatei_id !== a.druckdatei_id
      && ddNachId.get(x.druckdatei_id));
    if (j) {
      const ddJob = ddNachId.get(j.druckdatei_id);
      add(ddJob, zahlOder(j.platten, plattenJeLauf(ddJob)));
      continue;
    }
    const dd = ddNachId.get(a.druckdatei_id);
    if (dd) add(dd, zahlOder(a.platten, 1));
  }
  for (const j of laufend || []) {
    const dd = ddNachId.get(j.druckdatei_id);
    if (!dd) continue;
    const gehoertZuAuftrag = offene.some((a) => (j.auftrag_id && a.id === j.auftrag_id)
      || (a.status === 'gestartet' && a.drucker_id && a.drucker_id === j.drucker_id && a.druckdatei_id === j.druckdatei_id));
    if (!gehoertZuAuftrag) add(dd, zahlOder(j.platten, plattenJeLauf(dd)));
  }
  return jeTeil;
}

// Geladene Materialien eines Druckers → { materialien: Set, quelle: 'rolle'|'drucker'|'vorgabe' }
function materialienFuer(druckerId, zustand, spulenMaterial, vorgabe = MATERIAL_VORGABE) {
  const ausDb = spulenMaterial && druckerId != null ? spulenMaterial[druckerId] : null;
  const liste = (Array.isArray(ausDb) ? ausDb : ausDb ? [ausDb] : []).map(norm).filter(Boolean);
  if (liste.length) return { materialien: new Set(liste), quelle: 'rolle' };
  const slots = ((zustand && zustand.slots) || []).filter((sl) => sl && norm(sl.material));
  if (slots.length) return { materialien: new Set(slots.map((sl) => norm(sl.material))), quelle: 'drucker' };
  return { materialien: new Set([norm(vorgabe) || MATERIAL_VORGABE]), quelle: 'vorgabe' };
}

function filamentWarnung(material, gramm, filamentRest) {
  if (!material || !(gramm > 0)) return null;
  const m = norm(material);
  const rest = filamentRest ? filamentRest[m] : undefined;
  if (rest == null) return t('No {m} spools recorded – amount left unknown (needs {g} g).', { m, g: Math.round(gramm) });
  if (rest < gramm) return t('Only {rest} g {m} left on all spools – needs {g} g.', { rest: Math.round(rest), m, g: Math.round(gramm) });
  return null;
}

// Hauptfunktion
function berechnen(daten = {}, optionen = {}) {
  const teile = daten.teile || [];
  const teileNachId = new Map(teile.map((tl) => [tl.id, tl]));
  const druckdateien = (daten.druckdateien || []).filter((d) => d.aktiv !== 0);
  const ddNachId = new Map((daten.druckdateien || []).map((d) => [d.id, d]));
  const bestand = daten.bestand || {};
  const filamentRest = {};
  for (const [k, v] of Object.entries(daten.filamentRest || {})) filamentRest[norm(k)] = v;

  const { jeTeil: bedarfJeTeil, unbekannt } = explodieren(daten.bedarf, daten.stueckliste, teile);
  const inArbeit = inArbeitBerechnen(daten.auftraege, daten.laufend, ddNachId);
  // Bestseller: verkaufte Stück je Tag je Teil – der höhere Schnitt aus 7 und 30 Tagen (steigt der Verkauf, zählt das sofort)
  const vorratTage = Math.max(0, zahlOder(daten.vorratTage));
  const verkaufJeTag = vorratTage > 0
    ? explodieren((daten.verkauf || []).map((v) => ({ sku: v.sku, menge: Math.max(zahlOder(v.t7) / 7, zahlOder(v.t30) / 30) })),
      daten.stueckliste, teile).jeTeil
    : new Map();

  // ---- Zeilen je Teil ----
  const zeilen = teile.filter((tl) => tl.aktiv !== 0).map((tl) => {
    const bedarf = bedarfJeTeil.get(tl.id) || 0;
    const b = zahlOder(bestand[tl.id]);
    const ia = inArbeit.get(tl.id) || 0;
    const min = zahlOder(tl.mindestbestand);
    const fehl = Math.max(0, bedarf + min - b - ia);
    const proTag = verkaufJeTag.get(tl.id) || 0;
    const vorrat = Math.ceil(proTag * vorratTage);
    return {
      teil_id: tl.id, teil: tl.name, material: tl.material || null, mindestbestand: min,
      bedarf, bestand: b, inArbeit: ia,
      rueckstand: Math.max(0, bedarf - b - ia),
      fehl,
      // Stufe 4: was zum Bestseller-Vorrat über Bedarf und Mindestbestand hinaus fehlt
      verkaufTag: proTag, vorrat, fehlVorrat: Math.max(0, bedarf + Math.max(min, vorrat) - b - ia) - fehl,
    };
  });

  // ---- Kandidaten mit Stufe und bester Druckdatei ----
  const filterAllgemein = optionen.modell ? { modell: optionen.modell } : {};
  const ohneDatei = [];
  const kandidaten = [];
  for (const z of zeilen) {
    // Stufe 4 nur, wo 1–3 nichts zu tun haben (sonst deckt deren Vorschlag zuerst den Bedarf)
    const vorratStufe = z.fehl <= 0 && z.fehlVorrat > 0;
    if (z.fehl <= 0 && !vorratStufe) continue;
    const dd = besteDatei(druckdateien, z.teil_id, filterAllgemein);
    if (!dd) { if (!vorratStufe) ohneDatei.push(z); continue; }
    let stufe = 3;
    if (vorratStufe) stufe = 4;
    else if (z.rueckstand > 0) stufe = 1;
    else if (z.bestand + z.inArbeit < z.mindestbestand) stufe = 2;
    const deckung = stufe === 4 ? (z.bestand + z.inArbeit) / z.verkaufTag // Tage, bis der Vorrat aufgebraucht ist
      : z.mindestbestand > 0 ? (z.bestand + z.inArbeit) / z.mindestbestand : 1;
    kandidaten.push({ ...z, stufe, deckung, dd, dbStunde: dbJeStunde(dd, teileNachId) });
  }
  kandidaten.sort((a, b) => {
    if (a.stufe !== b.stufe) return a.stufe - b.stufe;
    if (a.stufe === 1 && a.rueckstand !== b.rueckstand) return b.rueckstand - a.rueckstand;
    if ((a.stufe === 2 || a.stufe === 4) && a.deckung !== b.deckung) return a.deckung - b.deckung;
    if (a.stufe === 3) {
      const da = a.dbStunde ?? -Infinity;
      const db = b.dbStunde ?? -Infinity;
      if (da !== db) return db - da;
    }
    if (a.stufe === 4 && a.verkaufTag !== b.verkaufTag) return b.verkaufTag - a.verkaufTag;
    if (a.fehl !== b.fehl) return b.fehl - a.fehl;
    return String(a.teil).localeCompare(String(b.teil), 'de');
  });

  // ---- Planen: Restmengen je Teil, Mitdruck zählt für alle Teile der Platte ----
  // (Teile der Stufe 4: was zum Vorrat fehlt)
  const rest = new Map(zeilen.map((z) => [z.teil_id, z.fehl > 0 ? z.fehl : z.fehlVorrat]));
  const vorschlaege = [];
  for (const k of kandidaten) {
    const offen = rest.get(k.teil_id) || 0;
    if (offen <= 0) continue; // schon durch eine andere Platte gedeckt
    const dd = k.dd;
    const stueck = stueckJePlatte(dd, k.teil_id);
    let platten = Math.ceil(offen / stueck);
    if (zahlOder(dd.platten, 1) > 1) platten = Math.min(platten, zahlOder(dd.platten, 1));
    const deckt = [];
    for (const tl of dd.teile || []) {
      const n = platten * zahlOder(tl.stueck_platte);
      rest.set(tl.teil_id, (rest.get(tl.teil_id) || 0) - n);
      const teil = teileNachId.get(tl.teil_id);
      deckt.push({ teil_id: tl.teil_id, teil: teil ? teil.name : `#${tl.teil_id}`, stueck: n });
    }
    const minuten = zahlOder(dd.minuten_platte) > 0 ? platten * zahlOder(dd.minuten_platte) : null;
    const gramm = zahlOder(dd.gramm_platte) > 0 ? platten * zahlOder(dd.gramm_platte) : null;
    vorschlaege.push({
      stufe: k.stufe, stufeText: t(STUFEN[k.stufe]),
      teil_id: k.teil_id, teil: k.teil,
      bedarf: k.bedarf, bestand: k.bestand, inArbeit: k.inArbeit, mindestbestand: k.mindestbestand,
      rueckstand: k.rueckstand, fehl: k.fehl, offen,
      // Stufe 4: verkaufte Stück je Tag (Teil) und Vorrat-Ziel – für „≈ 1,7/Tag verkauft · Vorrat 14 Tage"
      verkaufTag: k.verkaufTag, vorrat: k.vorrat, vorratTage: k.stufe === 4 ? vorratTage : null,
      druckdatei_id: dd.id, druckdatei: dd.name, dateiPlatten: zahlOder(dd.platten, 1),
      material: dd.material || k.material || null, modelle: dd.modelle || '',
      platten, stueckPlatte: stueck, stueck: platten * stueck,
      minuten, gramm, dbStunde: k.dbStunde, deckt,
      filamentWarnung: filamentWarnung(dd.material || k.material, gramm, filamentRest),
    });
  }

  // ---- Freie Drucker: je Drucker der beste passende Vorschlag ----
  // Zuerst bereits übernommene (geplante) Aufträge, dann neue Vorschläge.
  // Reihenfolge der Warteschlange (reihenfolge, sonst erstellt); ein Auftrag mit festem Ziel nur für diesen Drucker
  const geplant = (daten.auftraege || []).filter((a) => a.status === 'geplant')
    .sort(reihenfolgeVergleich)
    .map((a) => ({ a, rest: zahlOder(a.platten, 1) }));
  const vorschlagRest = vorschlaege.map((v) => ({ v, restStueck: v.stueck }));
  // Eben „gestartet an" gemeldet, Drucker meldet aber noch „bereit" → nichts Neues vorschlagen
  const ebenGestartet = new Map();
  if (daten.jetzt != null) {
    for (const a of daten.auftraege || []) {
      if (a.status === 'gestartet' && a.drucker_id && a.gestartet != null && daten.jetzt - a.gestartet < EBEN_GESTARTET_MS) {
        ebenGestartet.set(a.drucker_id, a);
      }
    }
  }
  const freieDrucker = [];
  for (const e of daten.drucker || []) {
    const d = e.drucker || {};
    const z = e.zustand || {};
    if (z.status !== 'bereit' || z.online === false) continue;
    const { materialien, quelle: materialQuelle } = materialienFuer(d.id, z, daten.spulenMaterial, daten.materialVorgabe);
    const filter = { modell: d.modell, printflow: Boolean(d.printflow), materialien };
    let vorschlag = null;
    const eben = ebenGestartet.get(d.id);
    if (eben) {
      const dd = ddNachId.get(eben.druckdatei_id);
      freieDrucker.push({
        drucker_id: d.id, name: d.name, modell: d.modell, printflow: Boolean(d.printflow),
        materialien: [...materialien], materialQuelle, vorschlag: null, warnung: null, belegt: true,
        hinweis: t('Job #{id} ({datei}) just started – waiting for the print to begin.', { id: eben.id, datei: dd ? dd.name : t('Print file') }),
      });
      continue;
    }

    for (const g of geplant) {
      if (g.rest <= 0) continue;
      if (g.a.drucker_ziel && g.a.drucker_ziel !== d.id) continue;
      const dd = ddNachId.get(g.a.druckdatei_id);
      if (!dd || !kompatibel(dd, filter)) continue;
      const platten = Math.min(g.rest, plattenJeLauf(dd));
      g.rest -= platten;
      const erster = (dd.teile || [])[0];
      const teil = erster ? teileNachId.get(erster.teil_id) : null;
      vorschlag = {
        art: 'auftrag', auftrag_id: g.a.id, stufeText: t('taken over'),
        teil_id: teil ? teil.id : null, teil: teil ? teil.name : '',
        druckdatei_id: dd.id, druckdatei: dd.name, platten,
        minuten: zahlOder(dd.minuten_platte) > 0 ? platten * dd.minuten_platte : null,
        gramm: zahlOder(dd.gramm_platte) > 0 ? platten * dd.gramm_platte : null,
        material: dd.material || null, dbStunde: dbJeStunde(dd, teileNachId),
      };
      break;
    }
    if (!vorschlag) {
      for (const r of vorschlagRest) {
        if (r.restStueck <= 0) continue;
        const dd = besteDatei(druckdateien, r.v.teil_id, filter);
        if (!dd) continue;
        const stueck = stueckJePlatte(dd, r.v.teil_id);
        const platten = Math.min(Math.ceil(r.restStueck / stueck), plattenJeLauf(dd));
        r.restStueck -= platten * stueck;
        vorschlag = {
          art: 'plan', stufe: r.v.stufe, stufeText: r.v.stufeText,
          teil_id: r.v.teil_id, teil: r.v.teil,
          druckdatei_id: dd.id, druckdatei: dd.name, platten,
          minuten: zahlOder(dd.minuten_platte) > 0 ? platten * dd.minuten_platte : null,
          gramm: zahlOder(dd.gramm_platte) > 0 ? platten * dd.gramm_platte : null,
          material: dd.material || null, dbStunde: dbJeStunde(dd, teileNachId),
        };
        break;
      }
    }
    freieDrucker.push({
      drucker_id: d.id, name: d.name, modell: d.modell, printflow: Boolean(d.printflow),
      materialien: [...materialien], materialQuelle,
      hinweis: materialQuelle === 'vorgabe' ? t('No spool assigned – {material} assumed.', { material: [...materialien][0] }) : null,
      vorschlag,
      warnung: vorschlag ? filamentWarnung(vorschlag.material, vorschlag.gramm, filamentRest) : null,
    });
  }

  return { teile: zeilen, vorschlaege, freieDrucker, ohneDatei, unbekannteSkus: unbekannt };
}

module.exports = {
  STUFEN, MATERIAL_VORGABE, EBEN_GESTARTET_MS, berechnen, explodieren, inArbeitBerechnen, besteDatei, kompatibel, materialienFuer,
  stueckJePlatte, stueckProStunde, dbJeStunde, plattenJeLauf, reihenfolgeVergleich,
};
