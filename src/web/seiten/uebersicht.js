// ============================================================
//  DRUCKER (/) – eine Karte je Drucker, nach Dringlichkeit, live per SSE.
//    Seitenkopf: „Drucker", darunter live je Gruppe eine Kapsel („● 2 abnehmen") und
//      „Nächster fertig: P2S-5 · heute 22:24 · in 1 h 08" mit kleinem Balken; rechts „+ Drucker"
//    Werkzeugleiste: Suche, Status-Chips (?filter=…, auch ohne JavaScript), Offline ausblenden,
//      Sortierung (Dringlichkeit | Name), Ansicht (Karten | Liste), Größe (S | M | L)
//    Ampel-Chips: Störung (mit offline) · Braucht dich (abnehmen, Pause, frei) · Druckt
//    Bereich „Braucht dich" (Störung, Abnehmen, Pause, Offline, frei), danach „Läuft";
//      nach Name sortiert stehen alle Karten in einem Raster (#farm-name, ordnet app.js)
//    darunter der Kasten „Meldungen der Drucker" (Wartung, Systemhinweise, Codes ohne Text)
//  Filter, Suche, Sortierung und Ansicht setzt /static/app.js: data-filter, data-versteckt an der
//  Karte, data-ansicht/data-groesse an <html> (die setzt /static/thema.js schon vor dem Zeichnen).
//  Größen nur per CSS: S = Band und eine Zeile, M = ganze Karte (Kamera klein im STATUS-Feld),
//  L = breiter, Kamera über die ganze Breite; Liste = eine Zeile je Drucker.
// ============================================================
const { rahmen, esc } = require('../rahmen');
const { kachel, gesamtText, zusammenfassungHtml, naechsterText, hinweiseListe, hinweiseHtml } = require('../kachel');
const { gesamtAmpel } = require('../../drucker/normalform');
const { sortieren, bereiche, zaehlen, naechsterFertig, CHIPS, filterPruefen } = require('../dringlichkeit');
const kachelDaten = require('../kachelDaten');
const { symbol } = require('../symbole');
const { seitenKopf, kopfLink, leer } = require('../muster');
const { leiste } = require('../abzeichen');
const { t, tx, th } = require('../../sprache');

// Filter per CSS über data-gruppe (kein JS nötig, um Karten auszublenden); data-versteckt = Suche/Offline (app.js).
// Eine Ampel umfasst mehrere Gruppen (dringlichkeit.CHIPS).
const FILTER_CSS = CHIPS.map(([id, , gruppen]) => {
  const nicht = gruppen.map((g) => `:not([data-gruppe="${g}"])`).join('');
  const eine = (zusatz = '') => gruppen.map((g) => `.dk[data-gruppe="${g}"]${zusatz}`).join(', ');
  return `
  #uebersicht[data-filter="${id}"] .dk${nicht} { display:none; }
  #uebersicht[data-filter="${id}"] .bereich:not(:has(${eine(':not([data-versteckt])')})) { display:none; }
  #uebersicht[data-filter="${id}"]:not(:has(${eine()})) .filter-leer { display:block; }
  #uebersicht[data-filter="${id}"] .alles-gut { display:none; }`;
}).join('');

// Größe S (Kompakt): Band und darunter Teil, „fertig in …" und Balken – keine Kennung, keine
// Temperaturen, Filament nur, wenn ein Rollen-Hinweis ansteht (knapp, unklar, nicht erfasst – dann einzeilig).
// Der Balken steht immer in einer eigenen Zeile: so sind alle Karten einer Reihe gleich aufgebaut.
const groesseS = (p) => `
  ${p} .farm { grid-template-columns:repeat(auto-fill, minmax(min(250px, 100%), 1fr)); gap:10px; }
  ${p} .dk .dk-info { padding:10px 12px 12px; gap:8px; }
  ${p} .dk .dk-ident, ${p} .dk .mikro, ${p} .dk .temps, ${p} .dk .rolle-zeile, ${p} .dk .ams,
  ${p} .dk .st > .dk-bild, ${p} .dk .st > .teil-bild, ${p} .dk .datei, ${p} .dk .zeit .ende,
  ${p} .dk .rolle:not(.knapp):not(.unklar):not(.fehlt) { display:none; }
  ${p} .dk .st { display:flex; flex-wrap:wrap; align-items:center; gap:4px 12px; background:none; padding:0; }
  ${p} .dk .st > .st-teil { flex:1 1 100%; min-width:0; }
  ${p} .dk .st > .zeit { flex:0 1 auto; white-space:nowrap; }
  ${p} .dk .st > .fortschritt-zeile { flex:1 1 100%; min-width:0; }
  ${p} .dk .teil-name, ${p} .dk .zuletzt { font-size:15px; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
  ${p} .dk .zeit b { font-size:20px; }
  ${p} .dk .fortschritt { height:10px; }
  ${p} .dk .rolle.knapp, ${p} .dk .rolle.unklar, ${p} .dk .rolle.fehlt, ${p} .dk .hms, ${p} .dk .hinweis {
    display:block; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }`;

const S = ':root[data-groesse="s"]:not([data-ansicht="liste"]) #uebersicht';
const S_HANDY = ':root:not([data-groesse]):not([data-ansicht="liste"]) #uebersicht'; // Handy ohne eigene Wahl: S
const L = ':root[data-groesse="l"]:not([data-ansicht="liste"]) #uebersicht';
const LISTE = ':root[data-ansicht="liste"] #uebersicht';
const MIT_KAMERA = '.st:has(> .dk-bild > img:not([hidden]))';

const STIL = `<style>
  /* Kopf: Kapseln je Gruppe und „Nächster fertig" (live per SSE „gesamt") */
  .ue-live { display:flex; flex-wrap:wrap; align-items:center; gap:6px 12px; }
  .zf-pills { display:flex; flex-wrap:wrap; gap:6px; }
  .zf-pills:empty { display:none; }
  .zf-pill { background:var(--flaeche); color:var(--text); box-shadow:inset 0 0 0 1px var(--linie); font-size:13px; font-weight:700; }
  .zf-pill b { font-weight:900; }
  .zf-punkt { width:9px; height:9px; border-radius:50%; flex:none; background:var(--grau); }
  .zf-stoerung .zf-punkt { background:var(--problem); } .zf-dich .zf-punkt { background:var(--licht); box-shadow:0 0 0 1px var(--leise); }
  .zf-druckt .zf-punkt { background:var(--leise); }
  .naechster { font-size:15px; color:var(--leise); line-height:1.6; }
  .naechster b { color:var(--text); }
  .mini-balken { display:inline-block; width:60px; height:8px; margin:0 4px 0 6px; border-radius:4px; background:var(--balken);
                 overflow:hidden; vertical-align:middle; }
  .mini-balken > i { display:block; height:100%; background:var(--fortschritt); border-radius:4px; }

  /* Werkzeugleiste: Suche, Chips, Schalter, Sortierung, Ansicht, Größe */
  .ue-werkzeug { margin-bottom:14px; }
  .ue-werkzeug .wl-suche { flex:1 1 260px; max-width:360px; }
  .chips { display:flex; flex-wrap:wrap; gap:6px; }
  .chip { display:inline-flex; align-items:center; gap:7px; min-height:42px; padding:0 13px; border-radius:999px;
          background:var(--flaeche); color:var(--text); text-decoration:none; font-weight:800; font-size:14px;
          box-shadow:inset 0 0 0 1px var(--linie); white-space:nowrap; }
  .chip b { font-size:16px; font-weight:900; font-variant-numeric:tabular-nums; }
  .chip i { width:10px; height:10px; border-radius:50%; background:var(--grau); display:inline-block; flex:none; }
  /* Ampel ohne Rot und Grün: Störung Bernstein, „Braucht dich" hell wie die Karten, Druckt ruhig */
  .chip.c-stoerung i { background:var(--problem); } .chip.c-dich i { background:var(--licht); box-shadow:0 0 0 1px var(--leise); }
  .chip.c-druckt i { background:var(--leise); }
  .chip.c-stoerung:not(.null):not(.aktiv) { background:var(--problem); color:#1c1c1c; box-shadow:none; }
  .chip.c-stoerung:not(.null):not(.aktiv) i { background:#1c1c1c; }
  .chip.c-dich:not(.null):not(.aktiv) { background:var(--licht); color:var(--licht-text); box-shadow:none; }
  .chip.c-dich:not(.null):not(.aktiv) i { background:var(--licht-text); box-shadow:none; }
  /* Zähler 0: ruhig, aber lesbar (leise Schrift 5,4:1 statt halber Deckkraft) – der Punkt blass,
     ohne Fläche und Rand, damit die Zähler mit Druckern ins Auge fallen */
  .chip.null { opacity:1; color:var(--leise); background:transparent; box-shadow:none; }
  .chip.null i { opacity:.5; }
  .chip.aktiv { background:var(--knopf-haupt); color:var(--knopf-haupt-text); box-shadow:inset 0 0 0 2px var(--gold); opacity:1; }
  .umschalter { min-height:42px; padding:0 14px; border-radius:var(--r-feld); font-size:14px; background:var(--flaeche);
                color:var(--text); box-shadow:inset 0 0 0 1px var(--linie); }
  .umschalter .sym { width:18px; height:18px; color:var(--leise); }
  .umschalter[aria-pressed="true"] { background:var(--ton-gold); color:var(--ton-gold-text); box-shadow:inset 0 0 0 2px var(--gold); }
  .umschalter[aria-pressed="true"] .sym { color:inherit; }
  .wl-sort { position:relative; display:inline-flex; }
  .wl-sort .sym { position:absolute; left:11px; top:50%; width:18px; height:18px; transform:translateY(-50%); color:var(--leise); pointer-events:none; }
  .wl-sort select { padding-left:36px; font-weight:700; font-size:14px; }
  .segment button.g-knopf { min-width:40px; padding:0 10px; font-weight:900; }

  /* Bereiche */
  .bereich { margin:0 0 22px; }
  .bereich h2 { display:flex; align-items:center; gap:8px; margin:4px 2px 12px; }
  .bereich h2 .anzahl { background:var(--licht); color:var(--licht-text); }
  .alles-gut { background:var(--hell-gruen); border-left:4px solid var(--gruen); padding:10px 12px; border-radius:6px; margin:0 0 16px; font-weight:700; }
  .filter-leer { display:none; }
  .such-leer { display:flex; flex-wrap:wrap; align-items:center; gap:8px 12px; }
  #uebersicht .dk[data-versteckt] { display:none; }
  #uebersicht .bereich:has(.dk):not(:has(.dk:not([data-versteckt]))) { display:none; }
  /* Kasten „Meldungen der Drucker" – ruhig, ohne Alarmfarben (Zeilen: .hw-* in rahmen.js) */
  .hinweise { margin:4px 0 18px; }
  .hinweise .ab-kopf a { font-size:14px; font-weight:700; color:var(--leise); text-decoration:none; }
  .hinweise .ab-kopf a:hover { color:var(--text); text-decoration:underline; }

  /* ---- Größen und Liste (Karten-Grundform M: rahmen.js) ---- */
  ${groesseS(S)}
  @media (max-width:760px) { ${groesseS(S_HANDY)} }

  /* L: breitere Karten, Kamera über die ganze Breite oben im STATUS-Feld, Teil-Bild daneben bleibt */
  ${L} .farm { grid-template-columns:repeat(auto-fill, minmax(min(440px, 100%), 1fr)); }
  ${L} .dk .st > .dk-bild { grid-column:1 / -1; grid-row:1; width:100%; margin:0; }
  ${L} .dk ${MIT_KAMERA} > .teil-bild, ${L} .dk ${MIT_KAMERA} > .st-teil { grid-row:2; }
  ${L} .dk ${MIT_KAMERA} > .teil-bild { display:block; }

  /* Liste: eine Zeile je Drucker – Band links, Teil, Balken, Restzeit, Temperaturen */
  ${LISTE} .farm { grid-template-columns:minmax(0, 1fr); gap:8px; }
  ${LISTE} .dk { display:grid; grid-template-columns:220px minmax(0, 1fr); }
  ${LISTE} .dk-kopf .k-zeile { flex-direction:column; align-items:flex-start; gap:0; }
  /* im Band zuerst der Drucker (groß), der Status klein darunter – die Farbe sagt ihn schon */
  ${LISTE} .dk-kopf .k-name { order:-1; margin-left:0; max-width:100%; font-size:18px; font-weight:900; }
  ${LISTE} .dk-kopf .k-status { font-size:12px; font-weight:800; text-transform:uppercase; letter-spacing:.05em; opacity:.92; }
  ${LISTE} .dk .dk-info { flex-direction:row; flex-wrap:wrap; align-items:center; gap:6px 20px; padding:10px 14px;
    border-left:0; border-top:1px solid var(--linie); border-radius:0 var(--r-karte) var(--r-karte) 0; }
  ${LISTE} .dk .dk-ident, ${LISTE} .dk .mikro, ${LISTE} .dk .rolle-zeile, ${LISTE} .dk .ams, ${LISTE} .dk .st > .dk-bild,
  ${LISTE} .dk .st > .teil-bild, ${LISTE} .dk .datei, ${LISTE} .dk .rolle:not(.knapp):not(.unklar) { display:none; }
  /* Teilname mit dem meisten Platz; die Restzeit ohne Uhrzeit („fertig in 2 h 13" – wie am Handy).
     Feste Breite für die Restzeit und die Temperaturen in eigener Zeile: Balken und Zeit stehen in
     allen Zeilen untereinander. Nicht im Katalog: Hinweis mit Link zum Zuordnen bleibt sichtbar. */
  ${LISTE} .dk .st { flex:1 1 420px; background:none; padding:0; align-items:center;
    grid-template-columns:minmax(160px, 1.6fr) minmax(90px, 1fr) 10.5em; column-gap:18px; }
  ${LISTE} .dk .datei.katalog-fehlt { display:block; font-size:12px; color:var(--leise); }
  ${LISTE} .dk .st > .st-teil { grid-column:1; grid-row:1; }
  ${LISTE} .dk .st > .fortschritt-zeile { grid-column:2; grid-row:1; }
  ${LISTE} .dk .st > .zeit { grid-column:3; grid-row:1; white-space:nowrap; }
  ${LISTE} .dk .st > .naechst { grid-column:2; grid-row:1; min-width:0; }
  /* abnehmen: „Kühlt ab …" in der Spalte des Balkens, „Danach" rückt darunter */
  ${LISTE} .dk .st > .abkuehlen { grid-column:2 / -1; grid-row:1; min-width:0; }
  ${LISTE} .dk .st:has(> .abkuehlen) > .naechst { grid-column:2 / -1; grid-row:2; }
  ${LISTE} .dk .zeit .ende { display:none; }
  ${LISTE} .dk .teil-name, ${LISTE} .dk .zuletzt { white-space:nowrap; overflow:hidden; text-overflow:ellipsis; font-size:16px; }
  ${LISTE} .dk .zeit b { font-size:20px; }
  /* Temperaturen nur, wenn sie vom Ziel abweichen (heizt, kühlt) – im Soll und die Kammer bleiben auf der Karte */
  ${LISTE} .dk .temps { display:flex; flex-wrap:wrap; gap:4px 14px; flex:1 1 100%; }
  ${LISTE} .dk .temp { flex-direction:row; gap:4px; padding:0; background:none; }
  ${LISTE} .dk .temp b { font-size:14px; }
  ${LISTE} .dk .temp.im-soll, ${LISTE} .dk .temp.t-kammer { display:none; }
  ${LISTE} .dk .temps:not(:has(> .temp:not(.im-soll):not(.t-kammer))) { display:none; }
  ${LISTE} .dk .st { order:1; } ${LISTE} .dk .temps { order:4; }
  ${LISTE} .dk .platte-leer { order:3; margin:0 0 0 auto; } /* Knopf rechts am Ende der Zeile */
  ${LISTE} .dk .platte-leer button { width:auto; min-height:44px; }
  ${LISTE} .dk .hms, ${LISTE} .dk .hinweis, ${LISTE} .dk .rolle, ${LISTE} .dk .mehr-meldungen { order:4; flex:1 1 100%; }
  ${LISTE} .dk .bekannt-form { order:5; }

  @media (max-width:760px) {
    /* Kopf: „+ Drucker" neben dem Titel, die Live-Zeile darunter über die ganze Breite */
    .seitenkopf { display:grid; grid-template-columns:minmax(0, 1fr) auto; align-items:center; column-gap:10px; }
    .seitenkopf .sk-text { display:contents; }
    .seitenkopf .sk-titel { grid-column:1; grid-row:1; }
    .seitenkopf .sk-aktionen { grid-column:2; grid-row:1; }
    .seitenkopf .sk-unter { grid-column:1 / -1; grid-row:2; }
    .ue-werkzeug { gap:10px; }
    .ue-werkzeug .wl-suche { flex:1 1 100%; max-width:none; }
    .ue-werkzeug .chips { flex-wrap:nowrap; overflow-x:auto; width:100%; scrollbar-width:none; }
    .ue-werkzeug .chips::-webkit-scrollbar { display:none; }
    .chip { min-height:48px; flex:none; }
    .chip.null:not(.aktiv) { display:none; } /* schmal: nur Zähler > 0 */
    .ue-optionen { width:100%; gap:8px; }
    .ue-optionen .umschalter, .ue-optionen .wl-sort { flex:1 1 150px; }
    .ue-optionen .wl-sort select { width:100%; }
    .ue-optionen .segment { flex:1 1 auto; flex-wrap:nowrap; }
    .ue-optionen .segment button { flex:1; min-height:40px; padding:0 8px; }
    .dk .platte-leer button { min-height:54px; }
    ${LISTE} .dk { grid-template-columns:minmax(0, 1fr); }
    ${LISTE} .dk-kopf .k-zeile { flex-direction:row; align-items:baseline; gap:10px; }
    ${LISTE} .dk-kopf .k-name { margin-left:0; } /* Name links, Status klein rechts */
    ${LISTE} .dk-kopf .k-status { margin-left:auto; }
    ${LISTE} .dk .dk-info { border-left:1px solid var(--linie); border-top:0; border-radius:0 0 var(--r-karte) var(--r-karte); }
    ${LISTE} .dk .st { flex-basis:100%; display:flex; flex-wrap:wrap; align-items:center; gap:4px 12px; }
    ${LISTE} .dk .st > .st-teil { flex:1 1 100%; min-width:0; }
    ${LISTE} .dk .st > .zeit { flex:0 1 auto; }
    ${LISTE} .dk .st > .fortschritt-zeile { flex:1 1 130px; min-width:0; }
    ${LISTE} .dk .st > .naechst, ${LISTE} .dk .st > .abkuehlen { flex:1 1 100%; }
    ${LISTE} .dk .platte-leer { flex:1 1 100%; margin:0; }
    ${LISTE} .dk .platte-leer button { width:100%; min-height:54px; }
  }
  ${FILTER_CSS}
</style>`;

function chipsHtml(zaehler, filter) {
  const chip = (id, name, anzahl) => `<a class="chip${id ? ` c-${id}` : ''}${anzahl ? '' : ' null'}${filter === id ? ' aktiv' : ''}"`
    + ` href="/${id ? `?filter=${id}` : ''}" data-filter="${id}"${filter === id ? ' aria-current="true"' : ''}>`
    + `${id ? '<i></i>' : ''}<span>${esc(name)}</span> <b data-zaehler="${id ? `ampel_${id}` : 'gesamt'}">${anzahl}</b></a>`;
  return `<nav class="chips" id="chips" aria-label="${esc(t('Filter'))}">${chip('', t('All'), zaehler.gesamt)}`
    + `${CHIPS.map(([id, name]) => chip(id, t(name), zaehler[`ampel_${id}`] || 0)).join('')}</nav>`;
}

// „Next done: <b>P2S-5</b> · today 22:24 · in 1 h 08 ▬▬ 67 %" (app.js baut es bei SSE „gesamt" genauso)
function naechsterHtml(n, jetzt) {
  if (!n) return '';
  const p = Number.isFinite(n.prozent) ? n.prozent : null;
  return `${th('Next done: {name}', { name: `<b>${esc(n.name)}</b>` })} · ${esc(naechsterText(n, jetzt))}`
    + (p == null ? '' : `<span class="mini-balken" aria-hidden="true"><i style="width:${p}%"></i></span><b class="mini-prozent">${p} %</b>`);
}

// Werkzeugleiste – Suche, Schalter, Sortierung und Ansicht brauchen JavaScript (bis dahin versteckt, data-nur-js)
function werkzeugHtml(zaehler, filter) {
  const segment = (attr, wert, inhalt, label = '') => `<button type="button" data-${attr}-wert="${wert}" aria-pressed="false"`
    + `${attr === 'groesse' ? ' class="g-knopf"' : ''}>${inhalt}${label ? `<span class="vh"> (${label})</span>` : ''}</button>`;
  return `<div class="werkzeugleiste ue-werkzeug">
  <div class="wl-suche" data-nur-js hidden>${symbol('suche')}<input type="search" id="ue-suche" placeholder="${esc(t('Search printer, part or file'))}"`
    + ` aria-label="${esc(t('Search printer, part or file'))}" autocomplete="off" spellcheck="false" enterkeyhint="search"></div>
  ${chipsHtml(zaehler, filter)}
  <div class="wl-gruppe ue-optionen" data-nur-js hidden>
    <button type="button" class="umschalter" id="ue-offline" aria-pressed="false">${symbol('offline')}${tx('Hide offline')}</button>
    <label class="wl-sort">${symbol('sortieren')}<span class="vh">${tx('Sort by')}</span><select id="ue-sortierung">`
    + `<option value="dringlichkeit">${tx('Urgency')}</option><option value="name">${tx('Name')}</option></select></label>`
    + `<div class="segment" role="group" aria-label="${esc(t('View'))}">${segment('ansicht', 'karten', `${symbol('kacheln')}${tx('Cards')}`)}`
    + `${segment('ansicht', 'liste', `${symbol('liste')}${tx('List')}`)}</div>`
    + `<div class="segment ue-groessen" role="group" aria-label="${esc(t('Card size'))}">${segment('groesse', 's', 'S', esc(t('small')))}`
    + `${segment('groesse', 'm', 'M', esc(t('medium')))}${segment('groesse', 'l', 'L', esc(t('large')))}</div>
  </div>
</div>`;
}

// filter: optional aus ?filter= (Positivliste) – sonst setzt app.js ihn aus der URL
// ctx: für die Abzeichen der Navigation (Datenbank, Dienste) – ohne nur, was der Manager kennt
function seiteUebersicht(manager, { meldung = '', simHinweis = false, filter = '', jetzt = Date.now(), ctx = null } = {}) {
  const daten = kachelDaten.fuer(manager);
  const liste = sortieren(manager.liste().map((e) => daten.anreichern(e, jetzt)), jetzt);
  const { abzeichen } = leiste(ctx || { manager }, { liste });
  const gesamt = { ampel: gesamtAmpel(liste.map((e) => e.ampel)), text: gesamtText(liste) };
  const f = filterPruefen(filter);
  const zaehler = zaehlen(liste);
  const n = naechsterFertig(liste, jetzt);
  const nachId = new Map(liste.map((e) => [e.drucker.id, e]));
  const [dich, rest] = bereiche(liste);
  const kacheln = (ids) => ids.map((id) => kachel(nachId.get(id), jetzt)).join('\n');
  const hinweise = hinweiseListe(liste).length;

  const kopf = seitenKopf({
    symbol: 'drucker',
    titel: t('Printers'),
    unterzeileHtml: liste.length
      ? `<span class="ue-live"><span class="zf-pills" id="ue-zf">${zusammenfassungHtml(liste)}</span>`
        + `<span class="naechster" id="naechster"${n ? '' : ' hidden'}>${naechsterHtml(n, jetzt)}</span></span>`
      : esc(t('No printers added yet.')),
    // „+ Drucker" nur, solange noch keiner angelegt ist – sonst über die Einstellungen
    aktionen: liste.length ? '' : kopfLink({ href: '/einstellungen#drucker', text: t('Printer'), symbol: 'plus', label: t('Add printer') }),
  });
  // Kamera-Grenzen je Topf: app.js fragt in der Übersicht nie mehr Kameras an, als der Dienst zulässt
  const kd = ctx && ctx.dienste && ctx.dienste.kamera;
  const kameraGrenzen = kd && Number.isFinite(kd.max)
    ? ` data-kamera-max="${esc(kd.max)}"${Number.isFinite(kd.max6000) ? ` data-kamera-max6000="${esc(kd.max6000)}"` : ''}` : '';

  const inhalt = `${STIL}
${simHinweis ? `<div class="info"><b>${tx('Simulation:')}</b> ${tx('All printers are simulated (SIM_ALL=1). No real printers connected.')}</div>` : ''}
${liste.length === 0
    ? `<section>${leer({ symbol: 'drucker', text: t('No printers added yet.'), aktion: { href: '/einstellungen#drucker', text: t('Add printers') } })}</section>`
    : `<div id="uebersicht"${f ? ` data-filter="${esc(f)}"` : ''}${kameraGrenzen}>
${werkzeugHtml(zaehler, f)}
<p class="alles-gut" id="alles-gut"${dich.ids.length ? ' hidden' : ''}>${tx('Nothing to do – no printer needs you right now.')}</p>
<p class="leer filter-leer">${tx('No printer in this filter.')} <a href="/" data-filter="">${tx('Show all')}</a></p>
<p class="leer such-leer" id="such-leer" hidden><span id="such-leer-text">${tx('No printer matches the search.')}</span>`
      + ` <button type="button" class="klein zweit" id="such-leeren">${tx('Clear search')}</button></p>
<div class="bereich" id="b-dich" data-bereich="dich"${dich.ids.length ? '' : ' hidden'}>
  <h2>${tx('Needs you')} <span class="anzahl" id="anzahl-dich">${dich.ids.length}</span></h2>
  <div class="farm" id="farm-dich">${kacheln(dich.ids)}</div>
</div>
<div class="bereich" id="b-rest" data-bereich="rest"${rest.ids.length ? '' : ' hidden'}>
  <h2>${tx('Running')}</h2>
  <div class="farm" id="farm-rest">${kacheln(rest.ids)}</div>
</div>
<div class="bereich" id="b-name" data-bereich="name" hidden>
  <h2 class="vh">${tx('All printers by name')}</h2>
  <div class="farm" id="farm-name"></div>
</div>
<section class="hinweise" id="hinweise" aria-live="polite"${hinweise ? '' : ' hidden'}>
  <div class="ab-kopf"><h2>${tx('Printer messages')} <span class="anzahl" id="anzahl-hinweise">${hinweise}</span></h2>`
      + `<a class="ab-aktionen" href="/wartung">${tx('All about maintenance →')}</a></div>
  <div id="hinweise-inhalt">${hinweiseHtml(liste)}</div>
</section>
</div>`}
<p class="klein" id="verbindung">${tx('Connecting live …')}</p>`;
  return rahmen('uebersicht', inhalt, { titel: `HEX-FARM · ${t('Printers')}`, gesamt, abzeichen, meldung, kopf });
}

module.exports = { seiteUebersicht, naechsterHtml };
