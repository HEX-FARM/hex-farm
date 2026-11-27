// ============================================================
//  Wartungsprogramm – Rechnung ohne Datenbank (Dienst: index.js).
//  Eine Aufgabe hat ein Intervall nach Druckstunden und/oder Tagen; fällig ist, was zuerst erreicht ist.
//  Druckstunden = Zeit im Status „druckt" aus dem Statusverlauf (wie Statistik und Wartungs-Tab bisher).
//  Je Drucker und Aufgabe zählt HEX-FARM ab (art):
//    erledigt  dem letzten Eintrag „erledigt" (wartung_erledigt)
//    neu       ohne Eintrag bei Verschleißteilen (Riemen, Düse): alle Druckstunden des Druckers samt
//              stunden_vorher – das Teil ist so alt wie der Drucker
//    start     ohne Eintrag sonst: ab Programmstart (einstellung wartung_start). „Nie erledigt" heißt nicht
//              „sofort fällig" – wer das Datum weiß, trägt es nach.
//    live      wie start, aber HEX-FARM kennt den Drucker erst später: ab seinen ersten Daten (Live-Daten, sonst
//              die erste Zeile im Statusverlauf, ganz ohne Zeile ab jetzt) – ein neuer Drucker ist nicht sofort fällig
//  Tage zählen nur, wenn der Drucker seit dem Beginn gedruckt hat: steht er still, meldet er nichts (ruht). Druckt er
//  wieder, zählt die ganze Zeit seit dem Beginn – nach langer Pause also erst prüfen und schmieren. Ohne Live-Daten
//  zählt der Kalender allein. Stunden vor HEX-FARM öffnen den Kalender nicht (nur gedruckte Stunden zählen).
//  zustand: 'faellig' (Intervall erreicht), 'bald' (≥ 90 % oder laut Schätzung in ≤ 3 Tagen), 'ok',
//           'ohne' (nur ein Stunden-Intervall, aber der Drucker hat keine Live-Daten – nichts zu zählen).
//  faelligUm: geschätzter Termin (ms) – Stunden nach dem Schnitt der letzten 14 Tage (bzw. seit den ersten
//             Live-Daten), Tage nach dem Kalender; der frühere zählt. null ohne Schätzung (druckt nicht).
//  nach: 'stunden' | 'tage' – was die Seite zählt: fällig das Intervall, das weiter ist; sonst das, dessen Termin
//        zuerst kommt (Zähler und Datum gehören zusammen). ruht: es gibt Tage, sie zählen aber gerade nicht.
// ============================================================
const { passtModell } = require('../katalog/zuordnung');

const STUNDE = 3600000;
const TAG = 24 * STUNDE;
const BALD_TAGE = 3;
const BALD_ANTEIL = 0.9;
const SCHNITT_TAGE = 14;
const HORIZONT_TAGE = 3650; // weiter schätzt HEX-FARM nicht (druckt kaum: „druckt nicht")

// Intervalle eines Druckers ({ von, bis|null }) → Stunden im Status „druckt" zwischen ab und jetzt
function stundenZwischen(intervalle, ab, jetzt) {
  let ms = 0;
  for (const i of intervalle || []) {
    const von = Math.max(i.von, ab);
    const bis = Math.min(i.bis == null ? jetzt : i.bis, jetzt);
    if (bis > von) ms += bis - von;
  }
  return ms / STUNDE;
}

// Stunden-Quelle aus Intervallen (Tests, kleine Mengen) – der Dienst fragt stattdessen die Datenbank
function ausIntervallen(intervalle = new Map(), jetzt) {
  return {
    gesamt: (id) => stundenZwischen(intervalle.get(id), -Infinity, jetzt),
    seit: (id, ab) => stundenZwischen(intervalle.get(id), ab, jetzt),
  };
}

const positiv = (v) => (Number(v) > 0 ? Number(v) : null);

// eine Aufgabe für einen Drucker
function aufgabeStand(a, { d, stunden, kennt, ohneLive, liveH, vorherH, proTagH, letzte, start, jetzt }) {
  let art;
  let ab;
  let seitH;
  let gedruckt; // in HEX-FARM gezählte Stunden seit dem Beginn – öffnen den Kalender
  if (letzte) {
    art = 'erledigt';
    ab = letzte.zeit;
    seitH = stunden.seit(d.id, ab);
    gedruckt = seitH;
  } else if (a.verschleiss) {
    art = 'neu';
    ab = kennt;
    seitH = liveH + vorherH;
    gedruckt = liveH;
  } else {
    art = kennt > start ? 'live' : 'start';
    ab = Math.max(start, kennt);
    seitH = stunden.seit(d.id, ab);
    gedruckt = seitH;
  }
  const seitT = Math.max(0, (jetzt - ab) / TAG);
  const intervallH = positiv(a.intervall_h);
  const intervallT = positiv(a.intervall_t);
  // ohne Live-Daten gibt es keine Stunden – nur ein Eintrag „erledigt" mit 0 h wäre sonst ewig „ok"
  const mitStunden = intervallH != null && !ohneLive;
  const mitTagen = intervallT != null && (ohneLive || gedruckt > 0);
  const anteilH = mitStunden ? seitH / intervallH : null;
  const anteilT = mitTagen ? seitT / intervallT : null;
  const anteile = [anteilH, anteilT].filter((x) => x != null);
  const anteil = anteile.length ? Math.max(...anteile) : intervallT != null && !ohneLive ? 0 : null;
  const restH = mitStunden ? intervallH - seitH : null;
  let terminH = null;
  if (restH != null && restH <= 0) terminH = jetzt;
  else if (restH != null && proTagH > 0 && restH / proTagH <= HORIZONT_TAGE) terminH = jetzt + (restH / proTagH) * TAG;
  const terminT = mitTagen ? ab + intervallT * TAG : null;
  const bekannt = [terminH, terminT].filter((x) => x != null);
  const faelligUm = bekannt.length ? Math.min(...bekannt) : null;
  let zustand = 'ok';
  if (anteil == null) zustand = 'ohne';
  else if (anteil >= 1) zustand = 'faellig';
  else if (anteil >= BALD_ANTEIL || (faelligUm != null && faelligUm - jetzt <= BALD_TAGE * TAG)) zustand = 'bald';
  let nach;
  if (zustand === 'faellig') nach = anteilT != null && (anteilH == null || anteilT > anteilH) ? 'tage' : 'stunden';
  else if (terminT != null && (terminH == null || terminT < terminH)) nach = 'tage';
  else nach = intervallH != null ? 'stunden' : 'tage';
  return {
    aufgabe: a, drucker_id: d.id, art, ab, letzte: letzte || null, seitH, seitT, intervallH, intervallT,
    anteil, nach, ruht: intervallT != null && !mitTagen, restH, restT: mitTagen ? intervallT - seitT : null, faelligUm, zustand,
  };
}

// eingabe:
//   drucker     [{ id, name, modell, stunden_vorher }]
//   aufgaben    Zeilen von wartung_aufgabe (nur aktive zählen), nach Sortierung
//   letzte      Map('drucker_id|aufgabe_id' → { id, zeit }) – der jüngste Eintrag „erledigt"
//   stunden     { gesamt(id), seit(id, ab) } → Druckstunden bis jetzt (Dienst: Abfragen über den Index)
//               – oder intervalle: Map(drucker_id → [{ von, bis }]) (nur Status „druckt"), dann ausIntervallen
//   beginn      Map(drucker_id → { live, erster }) – erste Live-Daten bzw. erste Zeile im Statusverlauf (ms | null)
//               – oder liveSeit: Map(drucker_id → ms | null), dann gilt erster = live
//   start       Programmstart (ms) · jetzt (ms)
// → [{ drucker, gesamtH, liveH, vorherH, proTagH, live, ohneLive, aufgaben: [Stand], nurVerlauf: [Aufgabe ohne Intervall],
//      faellig, bald, naechste }]
function berechnen({
  drucker = [], aufgaben = [], letzte = new Map(), stunden = null, beginn = null, intervalle = new Map(),
  liveSeit = new Map(), start, jetzt,
} = {}) {
  const quelle = stunden || ausIntervallen(intervalle, jetzt);
  const anfang = beginn || new Map([...liveSeit].map(([id, live]) => [id, { live, erster: live }]));
  const programmStart = Number.isFinite(start) ? start : jetzt;
  return drucker.map((d) => {
    const { live = null, erster = null } = anfang.get(d.id) || {};
    const liveH = quelle.gesamt(d.id);
    const ohneLive = live == null && !(liveH > 0);
    const vorherH = Math.max(0, Number(d.stunden_vorher) || 0);
    // ab hier weiß HEX-FARM vom Drucker (ganz ohne Zeile: ab jetzt)
    const kennt = live ?? erster ?? jetzt;
    // Schnitt der letzten 14 Tage – bei jüngeren Druckern seit den ersten Live-Daten (mindestens ein Tag)
    const fensterAb = Math.max(jetzt - SCHNITT_TAGE * TAG, live ?? jetzt);
    const proTagH = ohneLive ? null : quelle.seit(d.id, fensterAb) / Math.max(1, (jetzt - fensterAb) / TAG);
    const basis = { d, stunden: quelle, kennt, ohneLive, liveH, vorherH, proTagH, start: programmStart, jetzt };
    // ohne Intervall (z. B. „Sonstiges"): nur Verlauf – kein Stand, nie fällig, aber zum Eintragen da
    const passend = aufgaben.filter((a) => a.aktiv && passtModell(a, d.modell));
    const mitIntervall = (a) => positiv(a.intervall_h) != null || positiv(a.intervall_t) != null;
    const liste = passend.filter(mitIntervall).map((a) => aufgabeStand(a, { ...basis, letzte: letzte.get(`${d.id}|${a.id}`) }));
    const naechste = liste.filter((s) => s.zustand !== 'faellig' && s.faelligUm != null)
      .sort((x, y) => x.faelligUm - y.faelligUm)[0] || null;
    return {
      drucker: d, gesamtH: liveH + vorherH, liveH, vorherH, proTagH, live, ohneLive, aufgaben: liste,
      nurVerlauf: passend.filter((a) => !mitIntervall(a)),
      faellig: liste.filter((s) => s.zustand === 'faellig').length, bald: liste.filter((s) => s.zustand === 'bald').length, naechste,
    };
  });
}

module.exports = { berechnen, stundenZwischen, ausIntervallen, STUNDE, TAG, BALD_TAGE, BALD_ANTEIL, SCHNITT_TAGE };
