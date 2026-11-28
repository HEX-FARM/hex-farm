// ============================================================
//  Dringlichkeit der Drucker für die Übersicht (reine Funktionen).
//
//  Gruppen in dieser Reihenfolge:
//    stoerung → abnehmen → pause → offline → frei   = Bereich „Braucht dich" (frei: braucht den nächsten Auftrag)
//    druckt (früheste Fertigstellung zuerst) → ohne
//  Ampel (Filter oben, 0.9.2): Störung = stoerung + offline · Braucht dich = abnehmen + pause + frei · Druckt
//  „ohne" = keine Live-Daten (manuell), bekannt offline (bekannt_hinweis) oder
//  noch nicht eingerichtet (Code/IP/Seriennummer fehlt – der Adapter verbindet sich gar nicht).
//
//  eintrag = { drucker, zustand, ampel, gruppe?, seit? }  (seit = ms seit Statuswechsel)
// ============================================================
const { nichtEingerichtet, meldungRot } = require('../drucker/normalform');
const { T } = require('../sprache');

const GRUPPEN = ['stoerung', 'abnehmen', 'pause', 'offline', 'frei', 'druckt', 'ohne'];
const RANG = Object.fromEntries(GRUPPEN.map((g, i) => [g, i]));
const BRAUCHT_DICH = new Set(['stoerung', 'abnehmen', 'pause', 'offline', 'frei']);

// Ampel: Zähler-Chips oben auf der Übersicht (Reihenfolge = Anzeige) mit den Gruppen, die sie zeigen.
// Zugleich die Positivliste für ?filter= (alte Filter von Lesezeichen führen auf ihre Ampel). Namen mit t() anzeigen.
const CHIPS = [
  ['stoerung', T('Fault'), ['stoerung', 'offline']],
  ['dich', T('Needs you'), ['abnehmen', 'pause', 'frei']],
  ['druckt', T('Printing'), ['druckt']],
];
const AMPEL = Object.fromEntries(CHIPS.flatMap(([id, , gruppen]) => gruppen.map((g) => [g, id])));
const FILTER = CHIPS.map(([id]) => id);
const filterPruefen = (f) => {
  if (typeof f !== 'string') return '';
  if (FILTER.includes(f)) return f;
  return AMPEL[f] || '';
};

// schwere Meldung (fatal/ernst/ohne Stufe), während der Drucker steht (Fehler, Pause ohne Pausen-Code) – wie
// ampelFuer; druckt er weiter, ist er fertig oder frei, bleibt er in seiner Gruppe (Meldung gelb)
const schwererFehler = (z) => (z.fehler || []).some((f) => meldungRot(f, z));

function gruppeFuer(e) {
  const d = (e && e.drucker) || {};
  const z = (e && e.zustand) || {};
  const bekannt = Boolean(d.bekannt_hinweis);
  if (z.status === 'manuell' || nichtEingerichtet(z)) return 'ohne';
  if (!z.online || z.status === 'offline') return bekannt ? 'ohne' : 'offline';
  if (z.status === 'fehler') return 'stoerung';
  if (!bekannt && schwererFehler(z)) return 'stoerung';
  if (z.status === 'fertig') return 'abnehmen';
  if (z.status === 'pause') return 'pause';
  if (z.status === 'druckt' || z.status === 'vorbereiten') return 'druckt';
  return 'frei'; // bereit, unbekannt (online, aber noch kein Status)
}

const gruppeVon = (e) => (e && e.gruppe && RANG[e.gruppe] != null ? e.gruppe : gruppeFuer(e));

// Voraussichtliches Ende (ms): restMin gilt ab der letzten Nachricht (zustand.zeit)
function endeZeit(e, jetzt = Date.now()) {
  const z = (e && e.zustand) || {};
  const rest = z.restMin == null ? NaN : Number(z.restMin);
  if (!Number.isFinite(rest)) return null;
  const basis = Number.isFinite(z.zeit) && z.zeit > 0 && z.zeit <= jetzt ? z.zeit : jetzt;
  return basis + Math.max(0, rest) * 60000;
}

// Sortierschlüssel innerhalb einer Gruppe (kleiner = weiter oben)
function innerSchluessel(e, gruppe, jetzt) {
  if (gruppe === 'druckt') {
    const ende = endeZeit(e, jetzt);
    return ende == null ? Infinity : Math.floor(ende / 60000); // minutengenau → weniger Springen
  }
  if (gruppe === 'ohne') return 0;
  // wartet am längsten → zuerst (auch „frei": am längsten ungenutzt zuerst)
  return Number.isFinite(e.seit) ? Math.floor(e.seit / 60000) : Infinity;
}

// Neue, sortierte Liste (Eingabe bleibt unverändert). Gleichstand → bisherige Reihenfolge.
function sortieren(liste, jetzt = Date.now()) {
  return (liste || [])
    .map((e, i) => {
      const gruppe = gruppeVon(e);
      return { e, i, rang: RANG[gruppe], schluessel: innerSchluessel(e, gruppe, jetzt) };
    })
    .sort((a, b) => a.rang - b.rang
      || (a.schluessel === b.schluessel ? 0 : a.schluessel < b.schluessel ? -1 : 1)
      || a.i - b.i)
    .map((x) => x.e);
}

// Bereiche für die Anzeige – erwartet eine sortierte Liste
function bereiche(liste) {
  const dich = [];
  const rest = [];
  for (const e of liste || []) (BRAUCHT_DICH.has(gruppeVon(e)) ? dich : rest).push(e.drucker.id);
  return [{ id: 'dich', ids: dich }, { id: 'rest', ids: rest }];
}

// Anzahl je Gruppe plus gesamt, „braucht dich" (Bereich und Abzeichen) und je Ampel (ampel_stoerung …, Chips)
function zaehlen(liste) {
  const erg = Object.fromEntries(GRUPPEN.map((g) => [g, 0]));
  erg.gesamt = 0;
  erg.dich = 0;
  for (const [id] of CHIPS) erg[`ampel_${id}`] = 0;
  for (const e of liste || []) {
    const g = gruppeVon(e);
    erg[g] += 1;
    erg.gesamt += 1;
    if (BRAUCHT_DICH.has(g)) erg.dich += 1;
    if (AMPEL[g]) erg[`ampel_${AMPEL[g]}`] += 1;
  }
  return erg;
}

// Nächster Drucker, der fertig wird → { id, name, ende, restMin, prozent } | null
// prozent: Fortschritt 0–100 (ganze Zahl) für den kleinen Balken im Seitenkopf, sonst null
function naechsterFertig(liste, jetzt = Date.now()) {
  let best = null;
  for (const e of liste || []) {
    if (gruppeVon(e) !== 'druckt') continue;
    const ende = endeZeit(e, jetzt);
    if (ende == null) continue;
    if (!best || ende < best.ende) best = { id: e.drucker.id, name: e.drucker.name, ende, p: (e.zustand || {}).prozent };
  }
  if (!best) return null;
  const { p, ...rest } = best;
  return {
    ...rest,
    restMin: Math.max(0, Math.round((best.ende - jetzt) / 60000)),
    prozent: Number.isFinite(p) ? Math.round(Math.max(0, Math.min(100, p))) : null,
  };
}

module.exports = {
  GRUPPEN, BRAUCHT_DICH, CHIPS, AMPEL, FILTER, filterPruefen,
  gruppeFuer, endeZeit, sortieren, bereiche, zaehlen, naechsterFertig,
};
