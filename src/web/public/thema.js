/* HEX-FARM – Darstellung vor dem ersten Zeichnen setzen. Läuft blockierend im <head>
   (ohne defer, kein Inline-JS wegen CSP), damit nichts hell aufblitzt oder springt:
     localStorage hexfarm.thema   = hell | dunkel → data-thema an <html> (sonst wie das System)
     localStorage hexfarm.leiste  = schmal        → data-leiste an <html> (eingeklappte Seitenleiste)
     localStorage hexfarm.ansicht = liste         → data-ansicht="liste" (Drucker-Seite; sonst Karten)
     localStorage hexfarm.groesse = s | m | l     → data-groesse (Kartengröße; fehlt: Handy S, sonst M per CSS)
   Ältere Wahl von vor 0.6 wird mitgelesen: Kacheln → M, Kompakt (oder „Kameras aus") → S, Liste → Liste.
   Umschalten, Merken und das Umschreiben alter Werte übernimmt app.js. */
(function () {
  'use strict';
  var html = document.documentElement;
  try {
    var speicher = window.localStorage;
    var thema = speicher.getItem('hexfarm.thema');
    if (thema === 'hell' || thema === 'dunkel') html.setAttribute('data-thema', thema);
    if (speicher.getItem('hexfarm.leiste') === 'schmal') html.setAttribute('data-leiste', 'schmal');
    var ansicht = speicher.getItem('hexfarm.ansicht');
    var groesse = speicher.getItem('hexfarm.groesse');
    if (ansicht === 'liste') html.setAttribute('data-ansicht', 'liste');
    if (groesse !== 's' && groesse !== 'm' && groesse !== 'l') {
      if (ansicht === 'kacheln') groesse = 'm';
      else if (ansicht === 'kompakt' || (!ansicht && speicher.getItem('hexfarm.kameras') === 'aus')) groesse = 's';
      else groesse = null;
    }
    if (groesse) html.setAttribute('data-groesse', groesse);
  } catch (e) { /* privates Fenster / Speicher gesperrt: wie das System, Karten in der Standardgröße */ }
})();
