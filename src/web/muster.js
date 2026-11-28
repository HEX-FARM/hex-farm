// ============================================================
//  Seitenmuster: gemeinsame Bausteine aller Seiten (CSS in rahmen.js).
//    seitenKopf    Symbol + Titel, Unterzeile, Aktionen rechts (höchstens ein goldener Knopf)
//    kopfLink      Knopf-Link für die Aktionen im Kopf (gold = Hauptaktion, sonst umrandet)
//    abschnitt     Karte mit GROSSER Überschrift, Zahl und Aktionen rechts
//    mikroLabel    kleine Überschrift in einer Karte mit Haarlinie bis zum Rand
//    pill          getönte Kapsel mit Symbol und Text (ok, warn, fehler, info, neutral, gold)
//    kpiKachel     Kennzahl mit getöntem Symbol, Beschriftung, großem Wert, Unterzeile
//    zusammenfassung  ein Streifen „Symbol + Zahl + Wort", getrennt durch Haarlinien
//    reiter        Unterreiter als Links mit goldenem Strich unter dem aktiven
//    leer          leerer Zustand: großes blasses Symbol, ein Satz, optional eine Aktion
//    themaWahl     System / Hell / Dunkel – zeigt den Stand auch ohne JavaScript (CSS aus data-thema),
//                  umschalten kann nur JavaScript (app.js)
//  Texte werden escapt; Parameter mit „Html" im Namen sind fertiges, escaptes HTML.
// ============================================================
const { esc } = require('./rahmen');
const { symbol } = require('./symbole');
const { t, tx } = require('../sprache');

const TOENE = ['ok', 'warn', 'fehler', 'info', 'neutral', 'gold'];
const ton = (wert) => (TOENE.includes(wert) ? wert : 'neutral');

// zurueck: { href, text } – Link über dem Titel (z. B. Detailseite → „Drucker")
// aktionen: fertiges HTML (kopfLink, Formulare)
function seitenKopf({ symbol: sym = '', titel = '', unterzeile = '', unterzeileHtml = '', aktionen = '', zurueck = null } = {}) {
  const zur = zurueck && zurueck.href
    ? `<a class="sk-zurueck" href="${esc(zurueck.href)}">${symbol('zurueck')}${esc(zurueck.text || t('Back'))}</a>` : '';
  const unter = unterzeileHtml || (unterzeile ? esc(unterzeile) : '');
  return `<header class="seitenkopf"><div class="sk-text">${zur}`
    + `<h1 class="sk-titel">${sym ? symbol(sym, { groesse: 28 }) : ''}<span>${esc(titel)}</span></h1>`
    + `${unter ? `<div class="sk-unter">${unter}</div>` : ''}</div>`
    + `${aktionen ? `<div class="sk-aktionen">${aktionen}</div>` : ''}</header>`;
}

// label: ausführlicher Name für Screenreader (muss den sichtbaren Text enthalten, z. B. „Drucker hinzufügen")
function kopfLink({ href, text, symbol: sym = '', gold = false, label = '' } = {}) {
  return `<a class="knopf klein ${gold ? 'gold' : 'zweit'}" href="${esc(href)}"${label ? ` aria-label="${esc(label)}"` : ''}>`
    + `${sym ? symbol(sym) : ''}${esc(text)}</a>`;
}

// attribute: weitere data-*-Attribute für Skripte, z. B. { 'data-origin': … } (andere Namen fallen weg, Werte escapt)
function abschnitt({
  titel = '', anzahl = null, anzahlTon = '', aktionen = '', inhalt = '', id = '', klasse = '', attribute = null,
} = {}) {
  const zahl = anzahl == null || anzahl === '' ? ''
    : ` <span class="anzahl${anzahlTon ? ` ton-${ton(anzahlTon)}` : ''}">${esc(anzahl)}</span>`;
  const kopf = titel || aktionen
    ? `<div class="ab-kopf"><h2>${esc(titel)}${zahl}</h2>${aktionen ? `<div class="ab-aktionen">${aktionen}</div>` : ''}</div>` : '';
  const weitere = Object.entries(attribute || {}).filter(([k]) => /^data-[a-z0-9-]+$/.test(k))
    .map(([k, v]) => ` ${k}="${esc(v)}"`).join('');
  return `<section class="abschnitt${klasse ? ` ${esc(klasse)}` : ''}"${id ? ` id="${esc(id)}"` : ''}${weitere}>${kopf}${inhalt}</section>`;
}

// ebene: 3 → <h3 class="mikro"> (Unterüberschrift in einer Karte, z. B. „Geräte" unter Push-Meldungen), sonst <div>
const mikroLabel = (text, { ebene = 0 } = {}) => (ebene === 3 || ebene === 4
  ? `<h${ebene} class="mikro">${esc(text)}</h${ebene}>` : `<div class="mikro">${esc(text)}</div>`);

// label: Name für eine Kapsel nur mit Symbol (z. B. Kamera) – sonst reicht der Text
// klasse: zusätzliche Klasse (nur a-z, 0-9, -), z. B. um eine Kapsel an einer Stelle auszublenden
function pill({ ton: tonWert = 'neutral', symbol: sym = '', text = '', titel = '', href = '', label = '', klasse = '' } = {}) {
  const inhalt = `${sym ? symbol(sym, { groesse: 14 }) : ''}${text ? `<span>${esc(text)}</span>` : ''}`
    + `${!text && label ? `<span class="vh">${esc(label)}</span>` : ''}`;
  const titelAttr = titel ? ` title="${esc(titel)}"` : '';
  const k = `pill ton-${ton(tonWert)}${klasse ? ` ${String(klasse).replace(/[^a-z0-9 -]/gi, '')}` : ''}`;
  return href
    ? `<a class="${k}" href="${esc(href)}"${titelAttr}>${inhalt}</a>`
    : `<span class="${k}"${titelAttr}>${inhalt}</span>`;
}

// gleicher Aufbau wie die Statistik-Kacheln (l = Beschriftung, w = Wert, u = Unterzeile)
function kpiKachel({ symbol: sym = '', ton: tonWert = 'neutral', label = '', wert = '', unter = '' } = {}) {
  return `<div class="kpi-kachel">${sym ? `<span class="kpi-sym ton-${ton(tonWert)}">${symbol(sym)}</span>` : ''}`
    + `<div class="kpi-text"><div class="l">${esc(label)}</div><div class="w">${esc(wert)}</div>`
    + `${unter ? `<div class="u">${esc(unter)}</div>` : ''}</div></div>`;
}

// teile: [{ symbol, zahl, text, ton, href }] – leere Einträge fallen weg
function zusammenfassung(teile = [], { label = t('Summary') } = {}) {
  const teil = (x) => {
    const klasse = `zf-teil${x.ton ? ` zf-${ton(x.ton)}` : ''}`;
    const inhalt = `${x.symbol ? symbol(x.symbol) : ''}<b>${esc(x.zahl)}</b> <span class="zf-text">${esc(x.text)}</span>`;
    return x.href ? `<a class="${klasse}" href="${esc(x.href)}">${inhalt}</a>` : `<div class="${klasse}">${inhalt}</div>`;
  };
  return `<div class="zusammenfassung" role="group" aria-label="${esc(label)}">${teile.filter(Boolean).map(teil).join('')}</div>`;
}

// eintraege: [{ href, text, aktiv, anzahl }] – aktiv bekommt aria-current (Standard „page";
// für Sprungmarken auf derselben Seite aktuell: 'location')
// sprungmarken: app.js setzt aria-current beim Scrollen auf den Abschnitt, der gerade oben steht
// klasse: zusätzliche Klasse (nur a-z, 0-9, -), z. B. für eine Leiste, die oben stehen bleibt
function reiter(eintraege = [], { label = t('Subsections'), aktuell = 'page', klasse = '', sprungmarken = false } = {}) {
  const wert = ['page', 'location', 'true'].includes(aktuell) ? aktuell : 'page';
  const k = String(klasse || '').replace(/[^a-z0-9 -]/gi, '').trim();
  return `<nav class="reiter${k ? ` ${k}` : ''}" aria-label="${esc(label)}"${sprungmarken ? ' data-sprungmarken' : ''}>`
    + `${eintraege.map((r) => `<a href="${esc(r.href)}"`
    + `${r.aktiv ? ` aria-current="${wert}"` : ''}>${esc(r.text)}`
    + `${r.anzahl == null || r.anzahl === '' ? '' : ` <span class="anzahl">${esc(r.anzahl)}</span>`}</a>`).join('')}</nav>`;
}

// aktion: { href, text } – optional, goldener kleiner Knopf
function leer({ symbol: sym = 'info', text = '', aktion = null } = {}) {
  return `<div class="leerstand">${symbol(sym, { groesse: 48 })}<p>${esc(text)}</p>`
    + `${aktion && aktion.href ? `<a class="knopf klein gold" href="${esc(aktion.href)}">${esc(aktion.text)}</a>` : ''}</div>`;
}

// Darstellung wählen – dieselbe Wahl wie der Knopf in der Seitenleiste (localStorage hexfarm.thema, gelesen von
// /static/thema.js vor dem ersten Zeichnen). Welche Wahl gilt, zeigt CSS aus data-thema an <html> – auch ohne
// JavaScript (dann gilt immer „System"). aria-pressed: ohne JavaScript stimmt „System"; app.js setzt es nach.
function themaWahl() {
  const knopf = (wert, sym, text) => `<button type="button" data-thema-wert="${wert}" aria-pressed="${wert === 'system'}">`
    + `${symbol(sym)}${text}</button>`;
  return `<div class="segment thema-wahl" role="group" aria-label="${esc(t('Appearance'))}">`
    + `${knopf('system', 'thema', esc(t('System')))}${knopf('hell', 'sonne', esc(t('Light')))}${knopf('dunkel', 'mond', esc(t('Dark')))}</div>`
    + `<noscript><p class="klein">${tx('Switching needs JavaScript – without it, the device setting applies.')}</p></noscript>`;
}

module.exports = {
  seitenKopf, kopfLink, abschnitt, mikroLabel, pill, kpiKachel, zusammenfassung, reiter, leer, themaWahl, TOENE,
};
