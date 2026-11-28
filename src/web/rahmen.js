// ============================================================
//  Seitenrahmen, CSS und Browser-Helfer.
//  esc, rahmen, CLIENT_HELFER, jsonFuerScript – für die Farm-Übersicht erweitert.
//  Regeln: alles escapen, keine externen Ressourcen.
//
//  App-Rahmen:
//    ab 1200 px   Seitenleiste links (240 px): Marke, Bereiche, Fuß mit Farmstatus,
//                 Live-Anzeige, Darstellung, Einklappen und Version
//    761–1199 px  schmale Leiste (76 px): Symbol über kleiner Beschriftung – so sieht
//                 auch die eingeklappte Leiste am Desktop aus (localStorage hexfarm.leiste)
//    bis 760 px   Kopfzeile oben (Marke, Farmstatus, Darstellung) und die Leiste unten mit
//                 DRUCKER, FILAMENT, PROTOKOLL, DRUCKPLAN und MEHR (→ /mehr)
//  Darstellung: data-thema="hell|dunkel" an <html> (fehlt = wie das System), gesetzt von
//  /static/thema.js im <head> vor dem ersten Zeichnen; dunkle Farben darum zweimal:
//  per Media-Query (System dunkel, nicht hell gewählt) und für data-thema="dunkel".
//  Seitenmuster (Kopf, Abschnitt, Pill, KPI …) erzeugt muster.js, ihr CSS steht hier.
//  Symbole: das Sprite (symbole.js) steht einmal gleich nach <body>, alle Symbole verweisen
//  per <use> darauf – auch die Karten, die per SSE nachkommen.
//  Orange (Band „Platte abnehmen", Abzeichen DRUCKER, Zahl „Braucht dich") trägt weißen Kleintext:
//  hell #c44400 (5,0:1), dunkel #c94a00 (4,7:1) – WCAG AA auch für 11–13 px.
// ============================================================
const { symbol, sprite } = require('./symbole');
const { t, tx, T, aktuell, clientTexte } = require('../sprache');

const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// JSON sicher in <script> einbetten
const jsonFuerScript = (o) => JSON.stringify(o).replace(/</g, '\\u003c');

// Cache-Brecher für /static: ändert sich mit jedem Start (neue Version = neuer Start)
const STAND = Date.now().toString(36);
const VERSION = require('../../package.json').version;

// Bereiche der Navigation in dieser Reihenfolge. unten: steht am Handy in der Leiste unten
// (die übrigen über MEHR). abzeichen: Zahl am Eintrag (abzeichen.js), versteckt bei 0.
// „Set­tings"/„Einstel­lungen" mit weichem Trennstrich: bricht nur in der schmalen Leiste um.
const BEREICHE = [
  { key: 'drucker', pfad: '/', text: T('Printers'), symbol: 'drucker', abzeichen: 'drucker', unten: true },
  { key: 'filament', pfad: '/filament', text: T('Filament'), symbol: 'filament', abzeichen: 'filament', unten: true },
  { key: 'protokoll', pfad: '/protokoll', text: T('Log'), symbol: 'protokoll', abzeichen: 'protokoll', unten: true },
  { key: 'druckplan', pfad: '/druckplan', text: T('Print plan'), symbol: 'druckplan', abzeichen: 'druckplan', unten: true },
  { key: 'katalog', pfad: '/katalog', text: T('Catalog'), symbol: 'katalog' },
  { key: 'wartung', pfad: '/wartung', text: T('Maintenance'), symbol: 'wartung', abzeichen: 'wartung' },
  { key: 'statistik', pfad: '/statistik', text: T('Statistics'), symbol: 'statistik' },
  { key: 'einstellungen', pfad: '/einstellungen', text: T('Set\u00adtings'), symbol: 'einstellungen' },
];
// nur am Handy: sammelt die Bereiche, die unten keinen Platz haben (zeigt deren Abzeichen mit)
const MEHR = { key: 'mehr', pfad: '/mehr', text: T('More'), symbol: 'mehr', abzeichen: 'wartung', unten: true };
const UNTER_MEHR = new Set(['katalog', 'wartung', 'statistik', 'einstellungen', 'mehr']);

// Seite (data-seite) → Bereich der Navigation, wo sie nicht gleich heißen
const BEREICH_DER_SEITE = { uebersicht: 'drucker', drucker: 'drucker', geraete: 'einstellungen' };
const bereichVon = (seite) => BEREICH_DER_SEITE[seite] || seite;

// Abzeichen: Farbe und Satzanfang für Screenreader und Tooltip („Needs you: 2") – Texte mit t() anzeigen
const ABZEICHEN = {
  drucker: { ton: 'licht', text: T('Needs you') },
  filament: { ton: 'problem', text: T('Warnings') },
  protokoll: { ton: 'leise', text: T('Please check') },
  druckplan: { ton: 'gold', text: T('Idle printers with a suggestion') },
  wartung: { ton: 'leise', text: T('Maintenance due') },
};

// Marke: Sechseck mit „H" wie icon.svg (ohne den dunklen Hintergrund – die Leiste ist schon dunkel)
const LOGO = '<svg class="logo" width="34" height="34" viewBox="66 66 380 380" aria-hidden="true" focusable="false">'
  + '<polygon points="256,71.7 415.6,163.8 415.6,348.2 256,440.3 96.4,348.2 96.4,163.8" fill="#c9a227"/>'
  + '<path d="M178.6 163.8H222.8V237.6H289.2V163.8H333.4V348.2H289.2V274.4H222.8V348.2H178.6Z" fill="#1c1c1c"/></svg>';

// ---- Farben ----
const DUNKEL = `--grund:#141414; --seite:#141414; --karte:#1f1f1f; --flaeche:#1f1f1f; --einsatz:#161616;
    --text:#ececec; --leise:#a09f9a; --rand:#333; --linie:#2e2e2e; --rand-stark:#454545; --balken:#2c2c2c;
    --orange:#c94a00; --offline:#4f6570; --gelb-text:#ffd54f;
    /* ohne Rot und Grün (Farbkonzept „Licht an", 0.9.2): ok = ruhig neutral, Problem = Bernstein */
    --gruen:#d9d6cf; --rot:#f0b429; --gelb:#e0a526; --blau:#8f8c84;
    --hell-gruen:#262626; --hell-gelb:#2e2612; --hell-rot:#3a2e10; --hell-blau:#262626;
    --problem:#f0b429; --problem-text:#f0b429; --fortschritt:#d9d6cf; --rolle-balken:#77746d; --rand-frei:#b5b2ab;
    /* „Licht an": Karten, die dich brauchen, leuchten hell auf dem dunklen Grund */
    --licht:#efeadf; --licht-kopf:#e2dbcb; --licht-text:#1c1c1c; --licht-leise:#5f5b52; --licht-einsatz:#e5dfd1;
    --licht-linie:#d3cbb8; --licht-balken:#d6cfbf; --licht-knopf:#1c1c1c; --licht-knopf-text:#efeadf;
    --licht-ton:#ddd5c3; --licht-ton-text:#3d3a33; --licht-warn:#e9dcb4; --licht-warn-text:#5a4300;
    --licht-problem:#1c1c1c; --licht-problem-text:#f0b429; --licht-gold:#e9dcae; --licht-gold-text:#5a4510;
    --licht-fortschritt:#3d3a33;
    /* dunkle Knöpfe wären auf dunklen Karten unsichtbar → im Dark Mode hell (invertiert) */
    --knopf-haupt:#e9e7e1; --knopf-haupt-text:#141414; --knopf-aus:#4a4945; --knopf-aus-text:#ececec;
    --ton-ok:#262626; --ton-ok-text:#d6d3cb; --ton-warn:#2e2612; --ton-warn-text:#e9c46a;
    --ton-fehler:#3a2e10; --ton-fehler-text:#f0b429; --ton-info:#262626; --ton-info-text:#c9c6bc;
    --ton-neutral:#2c2c2c; --ton-neutral-text:#c9c6bc; --ton-gold:#3a3218; --ton-gold-text:#e2c25a;
    --schatten:0 1px 3px rgba(0,0,0,.45);`;

const TOENE = ['ok', 'warn', 'fehler', 'info', 'neutral', 'gold'];

// Schmale Leiste (76 px) – einmal für 761–1199 px, einmal für die eingeklappte Leiste am Desktop
const schmaleLeiste = (p) => `
    ${p} body.app { padding-left:76px; }
    ${p} .seitenleiste { width:76px; gap:10px; padding:12px 4px 10px max(4px, env(safe-area-inset-left)); }
    ${p} .marke { justify-content:center; padding:0; }
    ${p} .marke .wort, ${p} .gesamt-text { position:absolute; width:1px; height:1px; overflow:hidden; clip:rect(0 0 0 0); white-space:nowrap; }
    ${p} .bereiche { gap:2px; }
    ${p} .nav { flex-direction:column; justify-content:center; gap:3px; min-height:58px; padding:6px 0; border-radius:12px;
                font-size:10px; letter-spacing:0; text-align:center; }
    ${p} .nav-text { white-space:normal; overflow:visible; line-height:1.15; max-width:100%; hyphens:auto; -webkit-hyphens:auto;
                     overflow-wrap:anywhere; }
    ${p} .abz { position:absolute; top:3px; left:calc(50% + 4px); margin:0; min-width:18px; height:18px; padding:0 5px; font-size:11px; }
    ${p} .leiste-fuss { padding:10px 0 0; align-items:center; gap:8px; }
    ${p} .seitenleiste .gesamt { justify-content:center; }
    ${p} .live, ${p} .version { display:none; }
    ${p} .fuss-zeile { flex-direction:column; gap:6px; }`;

const CSS = `
  :root { --gold:#c9a227; --dunkel:#1c1c1c; --grund:#f2f0ea; --karte:#fff; --text:#1c1c1c; --leise:#6b6a66;
          --rand:#e5e2d9; --gruen:#4a4945; --rot:#8a5a00; --gelb:#b7791f; --blau:#6b6a66; --grau:#9e9e9e;
          --orange:#c44400; --offline:#546e7a; --gelb-text:#8a6100;
          --hell-gruen:#eceae4; --hell-gelb:#fbf3df; --hell-rot:#fff1cc; --hell-blau:#eceae4; --balken:#ece9e0;
          /* ohne Rot und Grün (Farbkonzept „Licht an", 0.9.2): ok = ruhig neutral, Problem = Bernstein */
          --problem:#f0b429; --problem-text:#8a5a00; --fortschritt:#4a4945; --rolle-balken:#9e9b93; --rand-frei:#6b6a66;
          /* „Licht an" im hellen Design umgekehrt: Karten, die dich brauchen, sind dunkel – stärkster Kontrast zur Seite */
          --licht:#2b2925; --licht-kopf:#3a3731; --licht-text:#f4f1ea; --licht-leise:#c9c4b8; --licht-einsatz:#35322c;
          --licht-linie:#4a463e; --licht-balken:#4a463e; --licht-knopf:#f4f1ea; --licht-knopf-text:#1c1c1c;
          --licht-ton:#3f3b34; --licht-ton-text:#e6e1d6; --licht-warn:#3a3220; --licht-warn-text:#e9c46a;
          --licht-problem:#f0b429; --licht-problem-text:#1c1c1c; --licht-gold:#3a3218; --licht-gold-text:#e2c25a;
          --licht-fortschritt:#f4f1ea;
          --knopf-haupt:#1c1c1c; --knopf-haupt-text:#fff; --knopf-aus:#6f6e6a; --knopf-aus-text:#fff;
          --leiste-unten:0px;
          /* Seite, Karten, Einsätze, Haarlinien */
          --seite:#f2f0ea; --flaeche:#fff; --einsatz:#f7f5ef; --linie:#e5e2d9; --rand-stark:#cfcbc0;
          /* Seitenleiste und Leiste unten (in beiden Darstellungen dunkel) */
          --leiste:#1c1c1c; --leiste-text:#bdbab2; --leiste-aktiv:#2c2c2c; --leiste-aktiv-text:#fff;
          --leiste-linie:#333; --leiste-hover:#2a2a2a; --leiste-breite:240px;
          /* Töne für Pills, Symbole und Kästchen: Hintergrund / Text */
          --ton-ok:#eceae4; --ton-ok-text:#3d3a33; --ton-warn:#fbf3df; --ton-warn-text:#6b5410;
          --ton-fehler:#fff1cc; --ton-fehler-text:#6b4d00; --ton-info:#eceae4; --ton-info-text:#3d3a33;
          --ton-neutral:#ece9e0; --ton-neutral-text:#4a4945; --ton-gold:#f6ecc8; --ton-gold-text:#6b5410;
          /* Messstellen (in beiden Darstellungen gleich): ruhig – der Name steht daneben */
          --duese:#9e9b93; --bett:#9e9b93; --kammer:#9e9b93;
          /* Radien und Schatten */
          --r-karte:14px; --r-einsatz:10px; --r-feld:10px; --r-knopf:12px; --r-pill:999px;
          --schatten:0 1px 3px rgba(0,0,0,.08); }
  @media (prefers-color-scheme: dark) {
    :root:not([data-thema="hell"]) { ${DUNKEL} }
  }
  :root[data-thema="dunkel"] { ${DUNKEL} color-scheme:dark; }
  :root[data-thema="hell"] { color-scheme:light; }
  * { box-sizing:border-box; -webkit-tap-highlight-color:transparent; }
  [hidden] { display:none !important; }
  body { font-family:system-ui,-apple-system,sans-serif; margin:0; background:var(--seite); color:var(--text); }
  a { color:inherit; }
  :focus-visible { outline:2px solid var(--gold); outline-offset:2px; }
  .vh { position:absolute !important; width:1px; height:1px; padding:0; margin:-1px; overflow:hidden; clip:rect(0 0 0 0); white-space:nowrap; border:0; }
  .sprung { position:absolute; left:12px; top:-80px; z-index:60; padding:10px 14px; border-radius:10px; background:var(--gold);
            color:var(--dunkel); font-weight:800; text-decoration:none; }
  .sprung:focus { top:12px; }

  /* ---- App-Rahmen: Seitenleiste ---- */
  body.app { padding-left:var(--leiste-breite); }
  .seitenleiste { position:fixed; z-index:20; top:0; bottom:0; left:0; width:var(--leiste-breite); display:flex; flex-direction:column;
                  gap:14px; background:var(--leiste); color:var(--leiste-text); overflow-y:auto; overscroll-behavior:contain;
                  padding:16px 12px 12px max(12px, env(safe-area-inset-left)); scrollbar-width:thin;
                  box-shadow:inset -1px 0 0 var(--leiste-linie); }
  .marke { display:flex; align-items:center; gap:10px; min-height:44px; padding:2px 8px; color:var(--gold); text-decoration:none;
           font-size:20px; font-weight:900; letter-spacing:1px; white-space:nowrap; }
  .marke .logo { width:34px; height:34px; flex:none; }
  .bereiche { display:flex; flex-direction:column; gap:4px; }
  .nav { position:relative; display:flex; align-items:center; gap:12px; min-height:46px; padding:0 12px; border-radius:12px;
         color:var(--leiste-text); text-decoration:none; font-size:14px; font-weight:800; letter-spacing:.6px; text-transform:uppercase; }
  .nav .sym { flex:none; }
  .nav-text { min-width:0; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
  .nav:hover { color:#fff; background:var(--leiste-hover); }
  .nav[aria-current="page"] { background:var(--leiste-aktiv); color:var(--leiste-aktiv-text); box-shadow:inset 3px 0 0 #efeadf; }
  .nav-mehr { display:none; }
  .abz { margin-left:auto; display:inline-flex; align-items:center; justify-content:center; min-width:22px; height:22px; padding:0 7px;
         border-radius:999px; font-size:12px; font-weight:900; letter-spacing:0; line-height:1; text-transform:none; }
  .abz b { font-weight:900; }
  /* Abzeichen: „braucht dich" hell wie die Karten, Problem Bernstein, Erinnerung ruhig umrandet, Warteschlange gold */
  .abz-licht { background:#efeadf; color:#1c1c1c; }
  .abz-problem { background:#f0b429; color:#1c1c1c; }
  .abz-leise { background:transparent; color:#d6d3cb; box-shadow:inset 0 0 0 1px #5a5852; }
  .abz-gold { background:var(--gold); color:#1c1c1c; }
  .leiste-fuss { margin-top:auto; display:flex; flex-direction:column; gap:10px; padding:12px 4px 0; border-top:1px solid var(--leiste-linie); }
  .seitenleiste .gesamt { display:flex; align-items:flex-start; gap:8px; min-width:0; font-size:13px; font-weight:700; line-height:1.35; color:#ddd; }
  .seitenleiste .gesamt .punkt { margin-top:3px; }
  .gesamt-text { min-width:0; overflow-wrap:anywhere; }
  .live { display:flex; align-items:center; gap:8px; font-size:12px; color:var(--leiste-text); }
  .live::before { content:''; width:8px; height:8px; border-radius:50%; background:var(--grau); flex:none; }
  .live.an::before { background:#d9d6cf; }
  .live.aus::before { background:var(--rot); }
  .fuss-zeile { display:flex; align-items:center; gap:6px; }
  .leiste-knopf { min-height:40px; width:40px; padding:0; border-radius:10px; background:transparent; color:var(--leiste-text);
                  border:1px solid var(--leiste-linie); }
  .leiste-knopf:hover { color:#fff; background:var(--leiste-hover); }
  .leiste-knopf .sym { width:20px; height:20px; }
  .thema-knopf .sym { display:none; }
  :root:not([data-thema]) .thema-knopf .t-system, :root[data-thema="hell"] .thema-knopf .t-hell,
  :root[data-thema="dunkel"] .thema-knopf .t-dunkel { display:block; }
  :root[data-leiste="schmal"] .einklappen .sym { transform:scaleX(-1); }
  .version { margin-left:auto; font-size:12px; color:#8a8781; white-space:nowrap; }
  .punkt { width:12px; height:12px; border-radius:50%; display:inline-block; background:var(--grau); flex:none; }
  .punkt.gruen { background:var(--gruen); } .punkt.gelb { background:var(--gelb); } .punkt.rot { background:var(--rot); } .punkt.grau { background:var(--grau); }
  /* Seitenleiste (immer dunkel): wie die Karten – braucht dich hell, Störung Bernstein, alles läuft ruhig grau */
  .seitenleiste .punkt.gruen { background:#8f8c84; } .seitenleiste .punkt.gelb { background:#efeadf; } .seitenleiste .punkt.rot { background:#f0b429; }
  main { max-width:1600px; margin:0 auto; padding:24px 24px 40px; }

  /* ---- Seitenmuster (muster.js) ---- */
  .seitenkopf { display:flex; flex-wrap:wrap; align-items:center; gap:10px 16px; margin:0 0 18px; }
  .sk-text { flex:1 1 320px; min-width:0; }
  .sk-zurueck { display:inline-flex; align-items:center; gap:6px; min-height:24px; margin:0 0 4px; font-size:14px; font-weight:700;
                color:var(--leise); text-decoration:none; }
  .sk-zurueck .sym { width:16px; height:16px; }
  .sk-zurueck:hover { color:var(--text); }
  .sk-titel { display:flex; align-items:center; gap:10px; margin:0; font-size:24px; font-weight:800; line-height:1.2; overflow-wrap:anywhere; }
  .sk-titel .sym { width:28px; height:28px; flex:none; color:var(--gold); }
  .sk-unter { margin:4px 0 0; font-size:15px; color:var(--leise); line-height:1.4; }
  .sk-aktionen { display:flex; flex-wrap:wrap; gap:8px; align-items:center; }
  section { background:var(--flaeche); border:1px solid var(--linie); border-radius:var(--r-karte); padding:18px; margin:16px 0;
            box-shadow:var(--schatten); }
  h2 { font-size:15px; margin:0 0 10px; text-transform:uppercase; letter-spacing:.8px; color:var(--leise); }
  .ab-kopf { display:flex; flex-wrap:wrap; align-items:center; gap:8px 12px; margin:0 0 12px; }
  .ab-kopf h2 { display:flex; align-items:center; gap:8px; margin:0; }
  .ab-aktionen { margin-left:auto; display:flex; flex-wrap:wrap; gap:8px; align-items:center; }
  .anzahl { display:inline-flex; align-items:center; justify-content:center; min-width:24px; padding:1px 8px; border-radius:999px;
            font-size:13px; letter-spacing:0; background:var(--ton-neutral); color:var(--ton-neutral-text); }
  /* Kapsel: neutral, bis ein Ton (.ton-*) sie färbt – darum VOR den Tönen (gleiche Spezifität, der spätere gewinnt) */
  .pill { display:inline-flex; align-items:center; gap:5px; padding:4px 10px; border-radius:var(--r-pill); font-size:12px; font-weight:700;
          line-height:1.2; white-space:nowrap; background:var(--ton-neutral); color:var(--ton-neutral-text); text-decoration:none; }
  .pill .sym { width:14px; height:14px; flex:none; }
  ${TOENE.map((w) => `.ton-${w} { background:var(--ton-${w}); color:var(--ton-${w}-text); }`).join('\n  ')}
  .mikro { display:flex; align-items:center; gap:10px; margin:14px 0 8px; font-size:11px; font-weight:800; letter-spacing:1px;
           text-transform:uppercase; color:var(--leise); }
  .mikro::after { content:''; flex:1; height:1px; background:var(--linie); }
  .mikro:first-child { margin-top:0; }
  .einsatz { background:var(--einsatz); border-radius:var(--r-einsatz); padding:12px; }
  /* 160 px: fünf Kacheln passen schon neben die schmale Leiste (1000 px) in eine Reihe; auto-fit dehnt sie */
  .kpi-reihe { display:grid; grid-template-columns:repeat(auto-fit, minmax(min(160px, 100%), 1fr)); gap:12px; margin:16px 0; }
  /* Kennzahl: getöntes Symbol neben der Beschriftung, darunter Wert und Unterzeile über die ganze Breite
     (.kpi-text löst sich ins Raster auf – so bleibt das Markup l/w/u wie bei den Statistik-Kacheln).
     align-content:start: die Zeilen wachsen nicht mit der Höhe der Nachbarn – alle Werte auf einer Linie */
  .kpi-kachel { display:grid; grid-template-columns:auto minmax(0, 1fr); align-items:center; align-content:start; column-gap:10px; min-width:0;
                padding:14px 16px; background:var(--flaeche); border:1px solid var(--linie); border-radius:var(--r-karte); box-shadow:var(--schatten); }
  .kpi-sym { grid-column:1; grid-row:1; display:flex; align-items:center; justify-content:center; width:36px; height:36px; border-radius:10px; }
  .kpi-sym .sym { width:20px; height:20px; }
  .kpi-text { display:contents; }
  /* lange Wörter („DRUCK-STUNDEN") in schmalen Kacheln (fünf in einer Reihe ab 1000 px) trennen statt über den Rand –
     nur Wörter ab 10 Zeichen mit je 5 davor und danach, sonst würde „AUSLAS-TUNG VOM SOLL" dreizeilig */
  .kpi-kachel .l { grid-column:2; grid-row:1; font-size:11px; font-weight:800; letter-spacing:1px; line-height:1.3; text-transform:uppercase;
                   color:var(--leise); hyphens:auto; -webkit-hyphens:auto; hyphenate-limit-chars:10 5 5; }
  .kpi-kachel:not(:has(.kpi-sym)) .l { grid-column:1 / -1; }
  .kpi-kachel .w { grid-column:1 / -1; margin-top:8px; font-size:26px; font-weight:900; line-height:1.15; white-space:nowrap;
                   font-variant-numeric:tabular-nums; }
  .kpi-kachel .u { grid-column:1 / -1; margin-top:2px; font-size:12px; line-height:1.35; color:var(--leise); }
  /* Trennlinie links an jedem Teil; die am Zeilenanfang (auch nach einem Umbruch) schneidet overflow weg */
  .zusammenfassung { display:flex; flex-wrap:wrap; align-items:center; row-gap:6px; margin:16px 0; padding:12px 4px 12px 0; overflow:hidden;
                     background:var(--flaeche); border:1px solid var(--linie); border-radius:var(--r-karte); box-shadow:var(--schatten); }
  .zf-teil { display:flex; align-items:center; gap:8px; min-height:32px; padding:4px 16px; margin-left:-1px; border-left:1px solid var(--linie);
             font-size:15px; color:inherit; text-decoration:none; }
  a.zf-teil:hover .zf-text { color:var(--text); text-decoration:underline; }
  a.zf-teil:focus-visible { outline-offset:-2px; border-radius:8px; }
  .zf-teil b { font-size:17px; font-weight:900; font-variant-numeric:tabular-nums; }
  .zf-teil .zf-text { color:var(--leise); }
  .zf-teil .sym { width:20px; height:20px; flex:none; color:var(--leise); }
  ${TOENE.map((w) => `.zf-teil.zf-${w} .sym { color:var(--ton-${w}-text); }`).join('\n  ')}
  .zf-teil.zf-warn b { color:var(--ton-warn-text); } /* „bitte prüfen" u. ä.: auch die Zahl gelb */
  .reiter { display:flex; gap:4px 22px; margin:0 0 16px; border-bottom:1px solid var(--linie); overflow-x:auto; scrollbar-width:none; }
  .reiter::-webkit-scrollbar { display:none; }
  .reiter a { display:inline-flex; align-items:center; gap:8px; min-height:44px; padding:10px 2px 8px; margin-bottom:-1px;
              border-bottom:3px solid transparent; font-size:15px; font-weight:800; letter-spacing:.5px; text-transform:uppercase;
              color:var(--leise); text-decoration:none; white-space:nowrap; }
  .reiter a:hover { color:var(--text); }
  .reiter a[aria-current] { color:var(--text); border-bottom-color:var(--gold); }
  .leerstand { display:flex; flex-direction:column; align-items:center; gap:10px; padding:28px 16px; text-align:center; color:var(--leise); }
  .leerstand > .sym { width:48px; height:48px; opacity:.5; }
  .leerstand p { margin:0; max-width:46ch; }
  .werkzeugleiste { display:flex; flex-wrap:wrap; align-items:center; gap:12px; margin:0 0 16px; }
  .wl-gruppe { display:flex; flex-wrap:wrap; align-items:center; gap:6px; }
  .werkzeugleiste input:not([type="checkbox"]):not([type="radio"]), .werkzeugleiste select { min-height:42px; border-radius:var(--r-feld);
    border:1px solid var(--linie); background:var(--flaeche); }
  .wl-suche { position:relative; flex:1 1 240px; min-width:0; max-width:420px; }
  .wl-suche .sym { position:absolute; left:12px; top:50%; width:18px; height:18px; transform:translateY(-50%); color:var(--leise); pointer-events:none; }
  .wl-suche input { width:100%; padding-left:38px; }
  .segment { display:inline-flex; flex-wrap:wrap; gap:4px; padding:4px; border-radius:12px; background:var(--flaeche); border:1px solid var(--linie); }
  .segment button { min-height:36px; padding:0 12px; gap:6px; border-radius:9px; font-size:14px; background:transparent; color:var(--leise); }
  .segment button .sym { width:18px; height:18px; }
  .segment button[aria-pressed="true"] { background:var(--gold); color:var(--dunkel); }
  /* Segmente als Links (z. B. Zeitraum der Statistik): der gewählte trägt aria-current */
  .segment a { display:inline-flex; align-items:center; justify-content:center; gap:6px; min-height:36px; padding:0 12px; border-radius:9px;
               font-size:14px; font-weight:800; color:var(--leise); text-decoration:none; white-space:nowrap; }
  .segment a:hover { color:var(--text); }
  .segment a[aria-current] { background:var(--gold); color:var(--dunkel); }
  /* Darstellung: Welche Wahl gilt, kommt aus data-thema an <html> (thema.js setzt es vor dem ersten Zeichnen) –
     so stimmt die Wahl auch ohne JavaScript und blitzt nie falsch auf; aria-pressed ist nur für Screenreader */
  .thema-wahl button[aria-pressed] { background:transparent; color:var(--leise); }
  :root:not([data-thema]) .thema-wahl [data-thema-wert="system"], :root[data-thema="hell"] .thema-wahl [data-thema-wert="hell"],
  :root[data-thema="dunkel"] .thema-wahl [data-thema-wert="dunkel"] { background:var(--gold); color:var(--dunkel); }
  /* Schalter in einer Formular-Leiste (geht ohne JavaScript): Häkchen in einer Fläche wie die Felder daneben */
  .wl-schalter { display:inline-flex; align-items:center; gap:8px; min-height:42px; padding:0 14px; border-radius:var(--r-feld);
                 background:var(--flaeche); box-shadow:inset 0 0 0 1px var(--linie); font-size:14px; font-weight:700; cursor:pointer; }
  .wl-schalter input { width:18px; height:18px; margin:0; accent-color:var(--gold); }
  .wl-schalter:has(input:checked) { background:var(--ton-gold); color:var(--ton-gold-text); box-shadow:inset 0 0 0 2px var(--gold); }

  /* ---- Kästen, Knöpfe, Formulare, Tabellen ---- */
  .meldung { background:var(--hell-gruen); border-left:4px solid var(--gruen); padding:10px 12px; border-radius:6px; margin:14px 0; }
  .warn { background:var(--hell-gelb); border-left:4px solid var(--gelb); padding:10px 12px; border-radius:6px; margin:14px 0; }
  .fehlerbox { background:var(--hell-rot); border-left:4px solid var(--rot); padding:10px 12px; border-radius:6px; margin:14px 0; }
  .info { background:var(--hell-blau); border-left:4px solid var(--blau); padding:10px 12px; border-radius:6px; margin:14px 0; }
  button, .knopf { min-height:54px; padding:0 20px; border:none; border-radius:12px; font-size:16px; font-weight:800; cursor:pointer;
                   display:inline-flex; align-items:center; justify-content:center; gap:8px; text-decoration:none; }
  button.klein, .knopf.klein { min-height:40px; padding:0 14px; font-size:14px; border-radius:10px; }
  .haupt { background:var(--knopf-haupt); color:var(--knopf-haupt-text); }
  .gold { background:var(--gold); color:var(--dunkel); }
  .aus { background:var(--knopf-aus); color:var(--knopf-aus-text); }
  /* zweite Wahl im Seitenkopf: umrandet und ruhig neben dem einen goldenen Knopf */
  .zweit { background:transparent; color:var(--text); box-shadow:inset 0 0 0 1px var(--rand-stark); }
  .zweit:hover { background:var(--flaeche); }
  .knopf .sym, button .sym { width:18px; height:18px; flex:none; }
  /* gesperrte Knöpfe sichtbar als gesperrt (sonst wirkt z. B. „Push einschalten" ohne VAPID klickbar) */
  button:disabled, .knopf[aria-disabled="true"] { opacity:.45; cursor:not-allowed; filter:saturate(.4); }
  input, select, textarea { font:inherit; padding:10px; border-radius:10px; border:1px solid var(--rand); background:var(--karte); color:var(--text); min-height:44px; }
  /* Häkchen nie schrumpfen lassen (in Flex-Zeilen mit langem Text wurden sie 15 px schmal); überall gold statt Browser-Blau */
  input[type="checkbox"], input[type="radio"] { flex:none; min-height:0; accent-color:var(--gold); }
  .mono { font-family:ui-monospace,Menlo,monospace; }
  :where(.klein) { font-size:12px; color:var(--leise); } /* :where → Knopffarben (.gold/.haupt/.aus) gewinnen immer */
  .leer { color:var(--leise); padding:8px 0; }
  .zeile { display:flex; align-items:center; justify-content:space-between; gap:10px; padding:10px 0; border-bottom:1px solid var(--rand); }
  .zeile:last-child { border-bottom:none; }
  .zeile > * { min-width:0; }
  .zeile > :first-child { min-width:min-content; } /* Beschriftung nie schmaler als ihr längstes Wort (sonst überlappt sie den Wert) */
  .zeile .mono { overflow-wrap:anywhere; } /* lange Pfade/Adressen sprengen sonst die Handybreite */
  .tabelle { width:100%; border-collapse:collapse; font-size:14px; }
  .tabelle th, .tabelle td { padding:8px 6px; border-bottom:1px solid var(--rand); text-align:right; vertical-align:top; }
  /* Kopfzeile wie im Entwurf: GROSS, 11 px, leise, auf der Einsatzfarbe */
  .tabelle th { font-size:11px; font-weight:800; letter-spacing:.6px; text-transform:uppercase; color:var(--leise); background:var(--einsatz); }
  .tabelle th:first-child, .tabelle td:first-child { text-align:left; }
  .tabelle td.l, .tabelle th.l { text-align:left; }
  .tabelle tr.pruefen td { background:var(--hell-gelb); }
  .tabelle tr.fehler td { background:var(--hell-rot); }
  /* position:relative: Unsichtbares (.vh, absolut) in Tabellenköpfen gehört zum Scroll-Kasten – sonst ragt es
     bei schmalem Fenster (z. B. 1024 px) über den rechten Rand und die ganze Seite scrollt seitlich */
  .breit { overflow-x:auto; position:relative; }
  #toast { position:fixed; top:20px; left:50%; transform:translateX(-50%); z-index:30; display:none;
           padding:14px 22px; border-radius:12px; font-size:18px; font-weight:800; color:#fff; max-width:92%; text-align:center; }
  #toast.gruen { background:var(--knopf-haupt); color:var(--knopf-haupt-text); display:block; }
  #toast.rot { background:var(--problem); color:#1c1c1c; display:block; }

  /* ---- Meldungen der Drucker (Übersicht und Wartung) – ruhig, ohne Alarmfarben ---- */
  .hw-liste { list-style:none; margin:0; padding:0; }
  .hw { display:flex; flex-wrap:wrap; align-items:baseline; gap:4px 12px; padding:10px 0; border-bottom:1px solid var(--rand); font-size:14px; }
  .hw:last-child { border-bottom:none; }
  .hw-art { flex:none; min-width:76px; text-align:center; font-size:11px; font-weight:800; text-transform:uppercase; letter-spacing:.5px;
            padding:3px 8px; border-radius:8px; background:var(--balken); color:var(--leise); }
  .hw-hinweis .hw-art { background:var(--hell-gelb); color:var(--gelb-text); }
  .hw-wartung .hw-art { background:var(--hell-blau); color:var(--text); }
  .hw-text { flex:1 1 280px; min-width:0; font-weight:700; overflow-wrap:anywhere; }
  .hw-intern .hw-text { font-weight:400; color:var(--leise); }
  .hw-drucker { font-weight:800; }
  .hw-drucker a { text-decoration:none; }
  .hw-drucker a:hover { text-decoration:underline; }
  .hw-code { font-size:11px; color:var(--leise); font-family:ui-monospace,Menlo,monospace; white-space:nowrap; }
  .hw-notiz, .hw-ohne { margin:10px 0 0; }
  .hw-notiz > summary, .hw-ohne > summary { cursor:pointer; font-size:13px; font-weight:700; color:var(--leise); padding:6px 0; }
  .hw-notiz p { margin:4px 0 0; }

  /* ---- Drucker-Karten (Grundform = Größe M; S, L und Liste: seiten/uebersicht.js) ----
     <article class="dk g-<gruppe> ampel-<ampel>" data-gruppe>
       <a class="dk-kopf"> farbiges Statusband (lautestes Element)
       <div class="dk-info"> Kennung, STATUS-Feld (.st), Temperaturen, Filament, Meldungen */
  .farm { display:grid; grid-template-columns:repeat(auto-fill, minmax(min(320px, 100%), 1fr)); gap:16px; }
  .dk { background:var(--flaeche); border-radius:var(--r-karte); overflow:hidden; box-shadow:var(--schatten);
        display:flex; flex-direction:column; color:inherit; min-width:0; }
  .dk-kopf { display:flex; flex-direction:column; justify-content:center; gap:2px; min-height:58px; padding:9px 14px;
             text-decoration:none; background:var(--balken); color:var(--text); }
  .dk-kopf .k-zeile { display:flex; align-items:baseline; gap:10px; min-width:0; }
  .dk-kopf .k-status { font-size:19px; font-weight:900; line-height:1.2; white-space:nowrap; }
  .dk-kopf .k-name { margin-left:auto; font-size:16px; font-weight:800; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; min-width:0; }
  .dk-kopf .k-seit { font-size:13px; font-weight:700; opacity:.92; }
  .dk-kopf .k-seit.warn { opacity:1; text-decoration:underline; text-underline-offset:3px; }
  /* „Licht an" (0.9.2): was dich braucht, leuchtet – die Karte setzt ihre Farbwerte selbst, alles darin passt sich an.
     Störung und offline zusätzlich in Bernstein mit Rahmen; was druckt, bleibt dunkel und ruhig; frei = gestrichelt. */
  .dk.g-stoerung, .dk.g-offline, .dk.g-abnehmen, .dk.g-pause {
    --flaeche:var(--licht); --text:var(--licht-text); --leise:var(--licht-leise); --einsatz:var(--licht-einsatz);
    --linie:var(--licht-linie); --balken:var(--licht-balken); --rand-stark:var(--licht-leise);
    --knopf-haupt:var(--licht-knopf); --knopf-haupt-text:var(--licht-knopf-text);
    --ton-neutral:var(--licht-ton); --ton-neutral-text:var(--licht-ton-text); --ton-info:var(--licht-ton); --ton-info-text:var(--licht-ton-text);
    --ton-ok:var(--licht-ton); --ton-ok-text:var(--licht-ton-text); --ton-warn:var(--licht-warn); --ton-warn-text:var(--licht-warn-text);
    --ton-fehler:var(--licht-problem); --ton-fehler-text:var(--licht-problem-text); --ton-gold:var(--licht-gold); --ton-gold-text:var(--licht-gold-text);
    --fortschritt:var(--licht-fortschritt); --rolle-balken:var(--licht-leise); color:var(--text); }
  .dk.g-abnehmen .dk-kopf, .dk.g-pause .dk-kopf { background:var(--licht-kopf); color:var(--licht-text); }
  .dk.g-stoerung .dk-kopf, .dk.g-offline .dk-kopf { background:var(--problem); color:#1c1c1c; }
  .dk.g-stoerung, .dk.g-offline { box-shadow:0 0 0 3px var(--problem); }
  .dk.g-druckt .dk-kopf, .dk.g-ohne .dk-kopf { background:var(--flaeche); color:var(--text);
    box-shadow:inset 0 1px 0 var(--linie), inset 1px 0 0 var(--linie), inset -1px 0 0 var(--linie); }
  .dk.g-ohne .dk-kopf { color:var(--leise); }
  .dk.g-frei { outline:2px dashed var(--rand-frei); outline-offset:-2px; box-shadow:none; }
  .dk.g-frei .dk-kopf { background:transparent; color:var(--text); }
  .dk.g-frei .dk-info { border-color:transparent; }
  .dk .k-status .sym { width:20px; height:20px; margin-right:6px; vertical-align:-3px; }
  /* gleich hohe Karten je Reihe: das STATUS-Feld oben, Knopf, Temperaturen und Filament unten auf einer Linie */
  :root:not([data-ansicht="liste"]) .farm .dk .dk-info > .st { margin-bottom:auto; }
  .dk .dk-info { display:flex; flex-direction:column; gap:10px; flex:1; min-width:0; padding:12px 14px 14px;
                 border:1px solid var(--linie); border-top:0; border-radius:0 0 var(--r-karte) var(--r-karte); }
  .dk .mikro { margin:2px 0 -4px; }
  /* Kennung: Modell-Symbol, Modell, Kapseln */
  .dk-ident { display:grid; grid-template-columns:32px minmax(0, 1fr); align-items:center; column-gap:10px; row-gap:6px; }
  .dk-ident .modell-sym { grid-row:1 / span 2; width:32px; height:32px; color:var(--leise); }
  .ident-modell { font-size:14px; font-weight:800; line-height:1.2; }
  .pills { display:flex; flex-wrap:wrap; gap:5px; min-width:0; }
  /* STATUS-Feld: Bild (Kamera oder Teil) neben dem Teil, darunter Zeit und Balken */
  .dk .st { display:grid; grid-template-columns:auto minmax(0, 1fr); align-items:center; row-gap:10px;
            padding:12px; border-radius:var(--r-einsatz); background:var(--einsatz); }
  .dk .st > .dk-bild, .dk .st > .teil-bild { grid-column:1; grid-row:1; margin-right:12px; }
  .dk .st > .st-teil { grid-column:2; grid-row:1; min-width:0; }
  .dk .st > .zeit, .dk .st > .fortschritt-zeile, .dk .st > .naechst { grid-column:1 / -1; }
  /* „Als Nächstes" / „Danach" aus der Warteschlange (gold wie „Auftrag" im Druckplan), „Vorschlag" aus dem Plan ruhig */
  .dk .naechst { font-size:14px; line-height:1.35; padding:7px 10px; border-radius:8px; background:var(--ton-gold); color:var(--ton-gold-text);
                 overflow-wrap:anywhere; }
  .dk .naechst .nx-vor { font-weight:700; }
  .dk .naechst a { font-weight:900; color:inherit; text-decoration:none; }
  .dk .naechst a:hover { text-decoration:underline; }
  .dk .naechst.vorschlag { background:none; color:var(--leise); padding:0 2px; }
  .dk .naechst.vorschlag a { color:var(--text); font-weight:800; }
  /* „Kühlt ab · kalt ab ca. 14:35" (blau) bzw. „Kalt – jetzt abnehmen" (grün) – PETG kalt abnehmen schont die Platte */
  .dk .st > .abkuehlen { grid-column:1 / -1; }
  .dk .abkuehlen { display:flex; align-items:center; gap:8px; font-size:14px; line-height:1.35; padding:7px 10px; border-radius:8px;
                   background:var(--ton-info); color:var(--ton-info-text); overflow-wrap:anywhere; }
  .dk .abkuehlen .sym { width:18px; height:18px; flex:0 0 auto; }
  .dk .abkuehlen.kalt { background:var(--ton-ok); color:var(--ton-ok-text); }
  .dk .dk-bild { display:block; width:128px; border-radius:8px; overflow:hidden; background:#111; }
  .dk .dk-bild:has(> img[hidden]) { display:none; }
  .dk .kamera { width:100%; aspect-ratio:16/9; object-fit:cover; display:block; }
  .dk .st:has(> .dk-bild > img:not([hidden])) > .teil-bild { display:none; } /* M: die Kamera ersetzt das Teil-Bild */
  .dk .teil-bild { width:72px; height:72px; border-radius:8px; object-fit:contain; background:var(--balken); }
  .dk .teil-name { font-size:17px; font-weight:800; line-height:1.25; overflow-wrap:anywhere; }
  .dk .teil-name .stueck { font-size:14px; color:var(--leise); white-space:nowrap; }
  .dk .st-vor { color:var(--leise); font-weight:700; }
  .dk .datei { margin-top:2px; font-size:12px; color:var(--leise); font-family:ui-monospace,Menlo,monospace; white-space:nowrap;
               overflow:hidden; text-overflow:ellipsis; }
  /* „nicht im Katalog · zuordnen" ist ein Hinweis, kein Dateiname: normale Schrift, darf umbrechen */
  .dk .datei.katalog-fehlt { font-family:inherit; white-space:normal; overflow:visible; }
  .dk .zuletzt { font-size:15px; line-height:1.35; color:var(--leise); overflow-wrap:anywhere; }
  .dk .zuletzt b { color:var(--text); font-weight:800; }
  .dk .zl-ende { white-space:nowrap; }
  .dk .zeit { font-size:15px; color:var(--leise); line-height:1.3; }
  .dk .zeit b { font-size:26px; font-weight:900; color:var(--text); letter-spacing:-.3px; }
  .dk .zeit .ende { white-space:nowrap; }
  .dk .fortschritt-zeile { display:flex; align-items:center; gap:10px; }
  .dk .fortschritt { flex:1; height:14px; background:var(--balken); border-radius:7px; overflow:hidden; }
  .dk .fortschritt > div { height:100%; background:var(--fortschritt); border-radius:7px; }
  .dk .prozent { font-size:14px; font-weight:800; min-width:3.3em; text-align:right; font-variant-numeric:tabular-nums; }
  .dk .platte-leer { margin:0; }
  .dk .platte-leer button { width:100%; }
  /* Temperaturen: Kacheln mit Thermometer in der Farbe der Messstelle */
  .dk .temps { display:grid; grid-template-columns:repeat(auto-fit, minmax(78px, 1fr)); gap:8px; }
  .dk .temp { display:flex; flex-direction:column; align-items:center; gap:2px; min-width:0; padding:8px 4px;
              border-radius:var(--r-einsatz); background:var(--einsatz); }
  .dk .temp .sym { width:18px; height:18px; flex:none; }
  .dk .t-duese .sym { color:var(--duese); } .dk .t-bett .sym { color:var(--bett); } .dk .t-kammer .sym { color:var(--kammer); }
  .dk .t-name { font-size:11px; font-weight:700; color:var(--leise); }
  .dk .temp b { font-size:15px; font-weight:800; white-space:nowrap; font-variant-numeric:tabular-nums; }
  /* Filament: Rolle mit Farbe, Material, Rest und dünnem Balken (Karte und /filament); AMS-Fächer nur, wenn gemeldet */
  .rolle-zeile { display:grid; grid-template-columns:auto minmax(0, 1fr) auto; align-items:center; column-gap:10px; row-gap:6px; }
  .rz-farbe { display:inline-block; width:22px; height:22px; flex:none; border-radius:50%; box-shadow:inset 0 0 0 1px rgba(128,128,128,.45); }
  .rz-farbe.ohne { box-shadow:none; border:2px dashed var(--rand-stark); }
  .rolle-zeile > .rz-farbe { grid-row:1 / span 2; }
  .rz-name { min-width:0; font-size:14px; color:var(--leise); white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
  .rz-name b, .rz-rest b { color:var(--text); font-weight:800; }
  .rz-rest { font-size:14px; color:var(--leise); white-space:nowrap; font-variant-numeric:tabular-nums; }
  .rz-balken { grid-column:2 / -1; height:6px; border-radius:3px; background:var(--balken); overflow:hidden; }
  .rz-balken > i { display:block; height:100%; border-radius:3px; background:var(--rolle-balken); }
  .rz-balken.wenig > i { background:var(--problem); } /* höchstens 10 % Rest */
  .dk .ams { display:flex; flex-wrap:wrap; gap:6px; }
  .dk .ams-slot { display:inline-flex; align-items:center; gap:6px; padding:4px 10px; border-radius:var(--r-pill); font-size:12px;
                  background:var(--einsatz); }
  .dk .ams-slot .rz-farbe { width:12px; height:12px; }
  .dk .ams-slot.aktiv { box-shadow:inset 0 0 0 2px var(--fortschritt); }
  /* Kästchen: Rollen-Hinweise, Meldungen (HMS), Hinweise */
  .dk .rolle, .dk .hinweis, .dk .hms { font-size:13px; line-height:1.35; padding:7px 10px; border-radius:8px;
                                       background:var(--ton-neutral); color:var(--ton-neutral-text); }
  .dk .rolle a { color:inherit; }
  .dk .rolle.knapp { background:var(--ton-fehler); color:var(--ton-fehler-text); font-weight:700; }
  .dk .rolle.unklar { background:var(--ton-warn); color:var(--ton-warn-text); font-weight:700; }
  .dk .hms { background:var(--ton-fehler); color:var(--ton-fehler-text); display:-webkit-box; -webkit-line-clamp:2; line-clamp:2;
             -webkit-box-orient:vertical; overflow:hidden; }
  .dk .hms.leicht { background:var(--ton-warn); color:var(--ton-warn-text); }
  .dk .hms-text { font-weight:800; }
  .dk .hms-code { font-size:11px; opacity:.8; font-family:ui-monospace,Menlo,monospace; }
  .dk a.hms-code { color:inherit; text-decoration:underline dotted; }
  .dk .mehr-meldungen { font-size:13px; font-weight:700; color:var(--leise); }
  .dk .hinweis.wichtig { background:var(--ton-warn); color:var(--ton-warn-text); font-weight:800; }
  /* „Als bekannt markieren" / „Hinweis entfernen": klein unter den Hinweisen, ohne Umweg über die Einstellungen */
  .dk .bekannt-form { margin:0; }
  .dk .bekannt-form button { min-height:36px; }
  /* Detailseite: Kennung steht im Seitenkopf, die große Kamera links */
  .dk.detail .dk-ident, .dk.detail .dk-bild { display:none; }
  .werte-tabelle td:first-child { color:var(--leise); }
  summary { cursor:pointer; }
  .nur-handy { display:none; }

  /* ---- schmale Leiste: 761–1199 px immer, am Desktop eingeklappt ---- */
  @media (min-width:761px) and (max-width:1199px) {
    ${schmaleLeiste('')}
    .leiste-knopf.einklappen { display:none; }
  }
  @media (min-width:1200px) {
    ${schmaleLeiste(':root[data-leiste="schmal"]')}
  }

  @media (max-width:760px) {
    .nur-handy { display:block; }
    /* Tippflächen am Handy mindestens 24 px (WCAG 2.5.8), Aufklapp-Zeilen deutlich höher */
    summary { padding:7px 0; }
    input[type="checkbox"], input[type="radio"] { width:24px; height:24px; }
    /* Tabellen mit .karten-handy: jede Zeile eine Karte, Beschriftung aus data-label.
       Zelle ohne data-label = Titel über die ganze Breite; .aktionen-zelle = Knöpfe darunter; .leer-zelle fällt weg */
    .karten-handy thead { display:none; }
    .karten-handy, .karten-handy tbody, .karten-handy tr, .karten-handy td { display:block; width:100%; }
    .karten-handy tr { border:1px solid var(--rand); border-radius:12px; margin:0 0 10px; padding:6px 12px; overflow:hidden; }
    .karten-handy td { position:relative; text-align:left; border:none; padding:3px 0 3px 128px; min-height:24px; }
    .karten-handy td[data-label]::before { content:attr(data-label); position:absolute; left:0; top:5px; width:120px;
      color:var(--leise); font-size:12px; font-weight:400; font-family:system-ui,-apple-system,sans-serif; }
    .karten-handy td:not([data-label]) { padding-left:0; }
    .karten-handy td.aktionen-zelle { padding-top:8px; }
    .karten-handy td.aktionen-zelle .aktionen { justify-content:flex-start; }
    .karten-handy td.leer-zelle { display:none; }
    .karten-handy tr.fehler { background:var(--hell-rot); }
    .karten-handy tr.pruefen { background:var(--hell-gelb); }
    .karten-handy td .mono { overflow-wrap:anywhere; }
    /* Tabellen mit .zeilen-handy (Übersichten zum Nachsehen, z. B. Drucker in den Einstellungen): je Zeile ein kurzer
       Block – erste Zelle als Titel, dann „Beschriftung Wert" fortlaufend; viel kürzer als eine Karte je Zeile */
    .zeilen-handy thead { display:none; }
    .zeilen-handy, .zeilen-handy tbody { display:block; width:100%; }
    .zeilen-handy tr { display:flex; flex-wrap:wrap; align-items:baseline; gap:3px 14px; padding:10px 8px; border-bottom:1px solid var(--linie); }
    .zeilen-handy tr.pruefen { background:var(--hell-gelb); } .zeilen-handy tr.fehler { background:var(--hell-rot); }
    .tabelle.zeilen-handy td { display:block; padding:0; border:0; text-align:left; background:none; }
    .zeilen-handy td:first-child { flex:1 1 100%; font-size:16px; }
    .zeilen-handy td[data-label]::before { content:attr(data-label) ' '; font-size:12px; font-weight:400; color:var(--leise);
      font-family:system-ui,-apple-system,sans-serif; }
    .zeilen-handy td.leer-zelle { display:none; }
    .zeilen-handy td .mono, .zeilen-handy td.mono { overflow-wrap:anywhere; }
    /* Kopfzeile oben: Marke, Farmstatus (mit „…"), Darstellung */
    body.app { padding-left:0; padding-bottom:var(--leiste-unten); }
    .seitenleiste { position:sticky; top:0; bottom:auto; width:auto; flex-direction:row; align-items:center; gap:8px; overflow:visible; box-shadow:none;
                    padding:max(8px, env(safe-area-inset-top)) max(10px, env(safe-area-inset-right)) 8px max(10px, env(safe-area-inset-left)); }
    .marke { min-height:40px; gap:8px; padding:0 2px; font-size:17px; }
    .marke .logo { width:28px; height:28px; }
    .leiste-fuss { flex:1; flex-direction:row; align-items:center; gap:8px; min-width:0; margin:0; padding:0; border:none; }
    .seitenleiste .gesamt { flex:1; align-items:center; justify-content:flex-end; }
    .seitenleiste .gesamt .punkt { margin-top:0; }
    .gesamt-text { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; overflow-wrap:normal; }
    .live, .version, .leiste-knopf.einklappen { display:none; }
    /* Leiste unten mit Symbolen (wie eine App) */
    .bereiche { position:fixed; left:0; right:0; bottom:0; z-index:20; display:grid; grid-template-columns:repeat(5, minmax(0, 1fr)); gap:2px;
                background:var(--leiste); border-top:1px solid var(--leiste-linie);
                padding:4px max(4px, env(safe-area-inset-right)) calc(4px + env(safe-area-inset-bottom)) max(4px, env(safe-area-inset-left)); }
    .nav { flex-direction:column; justify-content:center; gap:3px; min-height:56px; padding:6px 2px; border-radius:10px;
           font-size:10px; letter-spacing:.2px; color:#aaa; }
    .nav:not(.unten) { display:none; }
    .nav-mehr { display:flex; }
    .nav-text { max-width:100%; }
    .nav:hover { background:transparent; }
    .nav[aria-current="page"] { background:transparent; color:var(--gold); box-shadow:none; }
    .abz, .nav[aria-current="page"] .abz { position:absolute; top:3px; left:calc(50% + 4px); margin:0; min-width:18px; height:18px; padding:0 5px; font-size:11px; }

    :root { --leiste-unten:calc(66px + env(safe-area-inset-bottom)); }
    #toast { top:auto; bottom:calc(var(--leiste-unten) + 12px); }
    main { padding:12px max(10px, env(safe-area-inset-right)) 16px max(10px, env(safe-area-inset-left)); }
    /* Sprung zu einem Abschnitt (#push, #wareneingang …): nicht unter der Kopfzeile oben verschwinden */
    section[id] { scroll-margin-top:calc(68px + env(safe-area-inset-top)); }
    .seitenkopf { margin-bottom:14px; }
    .sk-titel { font-size:22px; }
    section { padding:14px; }
    .zf-teil { padding:4px 12px; }
    /* Kennzahlen am Handy zu zweit nebeneinander */
    .kpi-reihe { grid-template-columns:repeat(2, minmax(0, 1fr)); gap:10px; }
    .kpi-reihe > .kpi-kachel:last-child:nth-child(odd) { grid-column:1 / -1; } /* ungerade Zahl: die letzte über die ganze Breite */
    .kpi-kachel { padding:12px; column-gap:8px; }
    .kpi-sym { width:30px; height:30px; border-radius:8px; }
    .kpi-sym .sym { width:18px; height:18px; }
    .kpi-kachel .w { margin-top:6px; font-size:22px; }
    .werkzeugleiste .wl-chips { flex-wrap:nowrap; overflow-x:auto; width:100%; scrollbar-width:none; }
  }
`;

// Eintrag der Navigation: Symbol, Beschriftung, Abzeichen (versteckt bei 0)
function navEintrag(b, { aktuell, abzeichen, klasse = '' }) {
  const a = b.abzeichen ? ABZEICHEN[b.abzeichen] : null;
  const n = a ? Math.max(0, Math.floor(Number((abzeichen || {})[b.abzeichen]) || 0)) : 0;
  const zahl = a ? `<span class="abz abz-${a.ton}" data-abzeichen="${b.abzeichen}" title="${esc(`${t(a.text)}: ${n}`)}"${n ? '' : ' hidden'}>`
    + `<span class="vh">${tx(a.text)}: </span><b>${n}</b></span>` : '';
  return `<a href="${b.pfad}" class="nav${klasse ? ` ${klasse}` : ''}${b.unten ? ' unten' : ''}"${aktuell ? ' aria-current="page"' : ''}>`
    + `${symbol(b.symbol)}<span class="nav-text">${tx(b.text)}</span>${zahl}</a>`;
}

// Inhalt der Farmstatus-Zeile (app.js baut sie bei SSE „gesamt" genauso nach)
const gesamtHtml = (gesamt) => (gesamt
  ? `<span class="punkt ${esc(gesamt.ampel)}"></span><span class="gesamt-text">${esc(gesamt.text)}</span>` : '');

// Kein Inline-JavaScript (CSP script-src 'self'): Die Logik steckt in
// /static/app.js, Seitendaten kommen als <script type="application/json">.
// aktiv: Seite (data-seite) – daraus der aktive Bereich der Navigation (BEREICH_DER_SEITE)
// gesamt: { ampel, text } – Farmstatus in der Seitenleiste bzw. Kopfzeile
// abzeichen: { drucker, filament, protokoll, druckplan, wartung } – Zahlen an der Navigation
// kopf: Seitenkopf (muster.seitenKopf), steht vor den Meldungen ?m=/?f=
// skripte: zusätzliche Dateien aus src/web/public (vor app.js geladen, registrieren window.hexfarm[seite])
function rahmen(aktiv, inhalt, {
  titel = 'HEX-FARM', gesamt = null, meldung = '', fehler = '', daten = null, skripte = [], abzeichen = null, kopf = '',
} = {}) {
  const bereich = bereichVon(aktiv);
  const nav = BEREICHE.map((b) => navEintrag(b, { aktuell: b.key === bereich, abzeichen })).join('')
    + navEintrag(MEHR, { aktuell: UNTER_MEHR.has(bereich), abzeichen, klasse: 'nav-mehr' });
  // data-stand: app.js baut den Status nur bei neuem Stand neu (aria-live sagt sonst dasselbe noch einmal)
  const texte = clientTexte(); // Deutsch: Texte für die Skripte im Browser
  const statusTitel = gesamt ? ` title="${esc(gesamt.text)}" data-stand="${esc(`${gesamt.ampel}|${gesamt.text}`)}"` : '';
  return `<!doctype html>
<html lang="${aktuell()}"><head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="color-scheme" content="light dark">
<meta name="theme-color" content="#1c1c1c">
<meta name="mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-status-bar-style" content="black">
<meta name="apple-mobile-web-app-title" content="HEX-FARM">
<link rel="manifest" href="/static/manifest.webmanifest">
<link rel="icon" href="/static/icon.svg" type="image/svg+xml">
<link rel="apple-touch-icon" href="/static/apple-touch-icon.png">
<title>${esc(titel)}</title>
<script src="/static/thema.js?v=${STAND}"></script>
<style>${CSS}</style></head>
<body class="app" data-seite="${esc(aktiv)}">
${sprite()}
<a class="sprung" href="#inhalt">${tx('Skip to content')}</a>
<header class="seitenleiste" id="leiste">
  <a class="marke" href="/" title="HEX-FARM v${esc(VERSION)}">${LOGO}<span class="wort">HEX-FARM</span></a>
  <nav class="bereiche" aria-label="${esc(t('Sections'))}">${nav}</nav>
  <div class="leiste-fuss">
    <div class="gesamt" id="gesamt" aria-live="polite"${statusTitel}>${gesamtHtml(gesamt)}</div>
    <div class="live" id="leiste-live" hidden>Live</div>
    <div class="fuss-zeile">
      <button type="button" class="leiste-knopf thema-knopf" id="thema-knopf" aria-label="${esc(t('Change appearance'))}" title="${esc(t('Change appearance'))}" hidden>`
    + `${symbol('thema', { klasse: 'sym t-system' })}${symbol('sonne', { klasse: 'sym t-hell' })}${symbol('mond', { klasse: 'sym t-dunkel' })}</button>
      <button type="button" class="leiste-knopf einklappen" id="leiste-knopf" aria-controls="leiste" aria-expanded="true" aria-label="${esc(t('Collapse sidebar'))}" title="${esc(t('Collapse sidebar'))}" hidden>${symbol('einklappen')}</button>
      <span class="version">v${esc(VERSION)}</span>
    </div>
  </div>
</header>
<div id="toast"></div>
<main id="inhalt">
${kopf}
${meldung ? `<div class="meldung">${esc(meldung)}</div>` : ''}
${fehler ? `<div class="fehlerbox">${esc(fehler)}</div>` : ''}
${inhalt}
</main>
${daten ? `<script type="application/json" id="seitendaten">${jsonFuerScript(daten)}</script>` : ''}${texte && Object.keys(texte).length
    ? `\n<script type="application/json" id="texte">${jsonFuerScript(texte)}</script>` : ''}
${skripte.map((s) => `<script src="/static/${encodeURIComponent(s)}?v=${STAND}" defer></script>`).join('\n')}
<script src="/static/app.js?v=${STAND}" defer></script>
</body></html>`;
}

module.exports = { esc, jsonFuerScript, rahmen, CSS, BEREICHE, ABZEICHEN, VERSION, STAND, LOGO };
