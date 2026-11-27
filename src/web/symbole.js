// ============================================================
//  Kleine SVG-Symbole (24×24, Strichstärke 2, runde Enden, currentColor).
//  Alle selbst gezeichnet – keine Symbol-Bibliothek, keine externen Dateien,
//  keine Schriftarten (passt zur CSP). Neue Symbole im selben Stil anlegen:
//  einfache Linien und Rechtecke, nichts Gefülltes außer kleinen Details.
//
//  Als Sprite: Jede Seite (rahmen.js) trägt EINMAL ein verstecktes <svg> mit allen
//  <symbol id="sym-…"> (sprite()); symbol() gibt nur noch einen Verweis
//  <svg class="sym"><use href="#sym-…"/></svg> aus – auch in den SSE-Fragmenten der
//  Karten (sonst käme jedes Symbol mit jeder Live-Nachricht neu, ~2 KB je Karte).
//  Strich, Farbe (currentColor) und Rundung stehen am <symbol>; sie gelten im Verweis
//  wie vorher am Inline-SVG, Größe und Farbe kommen von außen (width/height, CSS color).
// ============================================================

// Zahnrad: 8 Zähne mit flachem Kopf (Fuß r 7,1, Kopf r 9,6) – einmal ausgerechnet
const ZAHNRAD = 'M10.2 5.1L10.3 2.6L13.7 2.6L13.8 5.1A7.1 7.1 0 0 1 15.6 5.9L17.5 4.1L19.9 6.5L18.2 8.5'
  + 'A7.1 7.1 0 0 1 18.9 10.2L21.5 10.3L21.5 13.7L18.9 13.8A7.1 7.1 0 0 1 18.2 15.6L19.9 17.5L17.5 19.9L15.6 18.2'
  + 'A7.1 7.1 0 0 1 13.8 18.9L13.7 21.5L10.3 21.5L10.2 18.9A7.1 7.1 0 0 1 8.5 18.2L6.5 19.9L4.1 17.5L5.9 15.6'
  + 'A7.1 7.1 0 0 1 5.1 13.8L2.6 13.7L2.6 10.3L5.1 10.2A7.1 7.1 0 0 1 5.9 8.5L4.1 6.5L6.5 4.1L8.5 5.9A7.1 7.1 0 0 1 10.2 5.1Z';

// Maulschlüssel schräg: Griff mit runden Enden, Kopf (r 4,6) mit Maul nach oben rechts
const SCHLUESSEL_WERKZEUG = 'M6.33 19.93L14.08 12.18A4.6 4.6 0 0 0 20.14 5.99L18.01 8.11L15.89 5.99L18.01 3.86'
  + 'A4.6 4.6 0 0 0 11.82 9.92L4.07 17.67A1.6 1.6 0 0 0 6.33 19.93Z';

// Stecker (Netzverbindung)
const STECKER = '<path d="M9 2.5v4M15 2.5v4"/><path d="M6.5 6.5h11v3.5a5.5 5.5 0 0 1-11 0z"/><path d="M12 15.5v6"/>';

const PFADE = {
  // ---- Navigation ----
  // Drucker: Gehäuse, Querträger mit Druckkopf, Bett mit gedrucktem Teil
  drucker: '<rect x="3.5" y="3" width="17" height="18" rx="2.5"/><path d="M3.5 7.5h17"/>'
    + '<path d="M10 7.5v2.5l2 1.5 2-1.5V7.5"/><path d="M7 17.5h10"/><path d="M10 17.5v-2h4v2"/>',
  uebersicht: '<rect x="3" y="3" width="7.5" height="7.5" rx="1.5"/><rect x="13.5" y="3" width="7.5" height="7.5" rx="1.5"/>'
    + '<rect x="3" y="13.5" width="7.5" height="7.5" rx="1.5"/><rect x="13.5" y="13.5" width="7.5" height="7.5" rx="1.5"/>',
  druckplan: '<rect x="4" y="4" width="16" height="17" rx="2"/><path d="M8 2.5v3M16 2.5v3M4 9h16"/>'
    + '<path d="M8 13l2 2 4-4"/>',
  filament: '<circle cx="12" cy="12" r="8.5"/><circle cx="12" cy="12" r="2.5"/><path d="M12 3.5v6M20.5 12h-6"/>',
  protokoll: '<path d="M6 3h9l4 4v14H6z"/><path d="M15 3v4h4"/><path d="M9 11.5h7M9 15h7M9 18.5h4"/>',
  // Katalog: Buch mit Rücken und zwei Zeilen
  katalog: '<path d="M5 5.5A2.5 2.5 0 0 1 7.5 3h12v14h-12A2.5 2.5 0 0 0 5 19.5z"/><path d="M5 19.5A2.5 2.5 0 0 0 7.5 22h12v-5"/>'
    + '<path d="M9 7h6.5M9 10.5h6.5"/>',
  wartung: `<path d="${SCHLUESSEL_WERKZEUG}"/>`,
  statistik: '<path d="M4 20h16"/><rect x="5.5" y="11" width="3" height="7"/><rect x="10.5" y="6" width="3" height="12"/>'
    + '<rect x="15.5" y="13.5" width="3" height="4.5"/>',
  einstellungen: `<path d="${ZAHNRAD}"/><circle cx="12" cy="12" r="3"/>`,
  mehr: '<circle cx="5" cy="12" r="1.2"/><circle cx="12" cy="12" r="1.2"/><circle cx="19" cy="12" r="1.2"/>',

  // ---- Ansichten der Übersicht ----
  kacheln: '<rect x="3" y="3" width="7.5" height="7.5" rx="1.5"/><rect x="13.5" y="3" width="7.5" height="7.5" rx="1.5"/>'
    + '<rect x="3" y="13.5" width="7.5" height="7.5" rx="1.5"/><rect x="13.5" y="13.5" width="7.5" height="7.5" rx="1.5"/>',
  kompakt: '<rect x="3" y="4" width="18" height="6" rx="1.5"/><rect x="3" y="14" width="18" height="6" rx="1.5"/>',
  liste: '<path d="M9 6h12M9 12h12M9 18h12"/><circle cx="4.5" cy="6" r="1.2"/><circle cx="4.5" cy="12" r="1.2"/>'
    + '<circle cx="4.5" cy="18" r="1.2"/>',

  // ---- Bedienung ----
  suche: '<circle cx="10.5" cy="10.5" r="6.5"/><path d="M15.3 15.3l5.2 5.2"/>',
  // Sortieren: Pfeil nach oben und Pfeil nach unten nebeneinander
  sortieren: '<path d="M8 20V4"/><path d="M4.5 7.5L8 4l3.5 3.5"/><path d="M16 4v16"/><path d="M12.5 16.5L16 20l3.5-3.5"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  // Darstellung: Sonne = hell, Mond = dunkel, halb gefüllter Kreis = wie das System
  sonne: '<circle cx="12" cy="12" r="3.8"/><path d="M12 2.5v2M12 19.5v2M2.5 12h2M19.5 12h2'
    + 'M5.3 5.3l1.4 1.4M17.3 17.3l1.4 1.4M5.3 18.7l1.4-1.4M17.3 6.7l1.4-1.4"/>',
  mond: '<path d="M11.6 3.5A8.5 8.5 0 1 0 20.1 14.5A7 7 0 0 1 11.6 3.5Z"/>',
  thema: '<circle cx="12" cy="12" r="8.5"/><path d="M12 3.5a8.5 8.5 0 0 1 0 17z" fill="currentColor"/>',
  // Seitenleiste mit Pfeil nach links (eingeklappt: per CSS gespiegelt)
  einklappen: '<rect x="3" y="4" width="18" height="16" rx="2.5"/><path d="M9 4v16"/><path d="M15.5 9l-3 3 3 3"/>',
  zurueck: '<path d="M19 12H5"/><path d="M11 6l-6 6 6 6"/>',

  // ---- Zustände und Hinweise ----
  verbunden: STECKER,
  offline: `${STECKER}<path d="M3 3l18 18"/>`,
  warnung: '<path d="M12 3.5L2.8 19.5h18.4z"/><path d="M12 9.5v4.5"/><path d="M12 17v.1"/>',
  info: '<circle cx="12" cy="12" r="8.5"/><path d="M12 11v5.5"/><path d="M12 7.6v.1"/>',
  haken: '<path d="M5 12.5l4.5 4.5L19 7"/>',
  kreuz: '<path d="M6.5 6.5l11 11M17.5 6.5l-11 11"/>',
  schraubenschluessel: `<path d="${SCHLUESSEL_WERKZEUG}"/>`,
  kamera: '<path d="M3 8.5A1.5 1.5 0 0 1 4.5 7h2.8L9 4.5h6L16.7 7h2.8A1.5 1.5 0 0 1 21 8.5v9a1.5 1.5 0 0 1-1.5 1.5h-15'
    + 'A1.5 1.5 0 0 1 3 17.5z"/><circle cx="12" cy="12.8" r="3.3"/>',
  thermometer: '<path d="M9.5 13.4V4.8a2.5 2.5 0 0 1 5 0v8.6a4.5 4.5 0 1 1-5 0z"/><path d="M12 8v9"/>',
  uhr: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>',
  kalender: '<rect x="4" y="5" width="16" height="16" rx="2"/><path d="M8 3v4M16 3v4M4 10h16"/>',
  paket: '<path d="M12 2.8l8 4.4v9.6l-8 4.4-8-4.4V7.2z"/><path d="M4 7.2l8 4.4 8-4.4"/><path d="M12 11.6V21"/>',
  // Waage: Teller, Stiel, Gehäuse mit Anzeige
  waage: '<path d="M5 5.5h14"/><path d="M12 5.5V9"/><path d="M6.5 9h11l2 11.5h-15z"/><circle cx="12" cy="15" r="2.5"/>',
  // Schlüssel (Passkeys)
  schluessel: '<circle cx="8" cy="12" r="4.2"/><path d="M12.2 12H21M17.5 12v3M20.5 12v2.2"/>',
  // Verbrauch: Linie, die stufig nach unten fällt, mit Pfeilspitze unten rechts
  verbrauch: '<path d="M3 6.5l6 6 3.5-3.5 8.5 8.5"/><path d="M14.5 17.5H21V11"/>',
  // Frage: Kreis mit Fragezeichen (z. B. „nicht zugeordnet")
  frage: '<circle cx="12" cy="12" r="8.5"/><path d="M9.5 9.6a2.6 2.6 0 0 1 5 .9c0 1.7-2.5 2.1-2.5 3.8"/><path d="M12 17.3v.1"/>',

  // ---- Einstellungen (Unternavigation) ----
  // Glocke (Push-Meldungen): Haube mit breitem Rand, Klöppel darunter
  glocke: '<path d="M6.2 16.4V11a5.8 5.8 0 0 1 11.6 0v5.4l1.7 2.1h-15z"/><path d="M10.2 21.2a1.9 1.9 0 0 0 3.6 0"/>',
  // Auge (Nur-Lese-Nachweis: HEX-FARM schaut nur zu)
  auge: '<path d="M2.5 12c2.2-4 5.5-6.2 9.5-6.2s7.3 2.2 9.5 6.2c-2.2 4-5.5 6.2-9.5 6.2S4.7 16 2.5 12z"/><circle cx="12" cy="12" r="3"/>',
  // Regler (Betrieb): drei Schieber auf drei Linien
  regler: '<path d="M4 7h8M16 7h4M4 12h2M10 12h10M4 17h10M18 17h2"/><circle cx="14" cy="7" r="2"/><circle cx="8" cy="12" r="2"/>'
    + '<circle cx="16" cy="17" r="2"/>',
  // System: zwei Einschübe mit Lämpchen und Schlitz
  system: '<rect x="3.5" y="3.5" width="17" height="7.5" rx="1.8"/><rect x="3.5" y="13" width="17" height="7.5" rx="1.8"/>'
    + '<path d="M7.5 7.25h.1M7.5 16.75h.1M11.5 7.25h5M11.5 16.75h5"/>',

  // ---- Druckermodelle (auf der Karte 32 px) ----
  // geschlossenes Gehäuse mit Glastür (P2S, A2L und andere Bambu mit Haube)
  modellBox: '<rect x="3" y="2.5" width="18" height="19" rx="2.5"/><rect x="6" y="5.5" width="12" height="11" rx="1"/>'
    + '<path d="M10.5 5.5v2.2h3V5.5"/><path d="M12 7.7v1.6"/><path d="M8 14h8"/><path d="M7 19h3.5"/>',
  // Bettschlitten (A1): Säule links, Arm mit Druckkopf, Bett vorn
  modellBettschlitten: '<path d="M5.5 21V3.5"/><path d="M5.5 7.5H19"/><path d="M13.5 7.5v3l1.5 1.2 1.5-1.2v-3"/>'
    + '<path d="M9.5 15.5h11"/><path d="M15 15.5V21"/><path d="M3 21h18"/>',
  // Portal/Rahmen (Ender und andere): Stützen, Querträger, Kopf, Bett
  modellPortal: '<path d="M4 21V3h16v18"/><path d="M2.5 21h19"/><path d="M4 8h16"/>'
    + '<path d="M10.5 8v2.5l1.5 1.2 1.5-1.2V8"/><path d="M7 16h10"/>',
};

// Stil aller Symbole – steht einmal je Symbol im Sprite
const STRICH = 'fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"';

// symbol('filament') → '<svg class="sym" …><use href="#sym-filament"/></svg>' (aria-hidden; Text steht daneben).
// Braucht das Sprite auf der Seite (rahmen.js) – unbekannte Namen geben ''.
function symbol(name, { klasse = 'sym', groesse = 24 } = {}) {
  if (!Object.prototype.hasOwnProperty.call(PFADE, name)) return '';
  const k = String(klasse).replace(/[^a-z0-9 _-]/gi, '');
  const g = Number(groesse) > 0 ? Number(groesse) : 24;
  return `<svg class="${k}" width="${g}" height="${g}" aria-hidden="true" focusable="false"><use href="#sym-${name}"/></svg>`;
}

// Alle Symbole als <symbol> in einem versteckten <svg> – einmal je Seite, gleich nach <body>.
// Nicht display:none (dann zeichnen manche Browser Verweise nicht), sondern 0 × 0 und aus dem Fluss.
const SPRITE = '<svg class="sprite" width="0" height="0" aria-hidden="true" focusable="false" '
  + 'style="position:absolute;width:0;height:0;overflow:hidden">'
  + Object.entries(PFADE).map(([name, pfad]) => `<symbol id="sym-${name}" viewBox="0 0 24 24" ${STRICH}>${pfad}</symbol>`).join('')
  + '</svg>';
const sprite = () => SPRITE;

// Modell → Umriss-Symbol: Gehäuse (P2S, A2L und andere mit Haube), Bettschlitten (A1), sonst Rahmen
const MODELL_SYMBOL = {
  P2S: 'modellBox', A2L: 'modellBox', X1C: 'modellBox', P1S: 'modellBox', H2D: 'modellBox', A1: 'modellBettschlitten',
};
const modellSymbol = (modell) => MODELL_SYMBOL[String(modell || '').trim().toUpperCase()] || 'modellPortal';

module.exports = { symbol, sprite, modellSymbol, SYMBOLE: Object.keys(PFADE), STRICH };
