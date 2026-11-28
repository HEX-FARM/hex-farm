// ============================================================
//  Diagramme für die Statistik – serverseitig als HTML/CSS (kein JS, keine
//  Bibliothek). Bis v0.2 waren es SVGs mit viewBox: die Schrift skalierte mit
//  der Breite (am Handy ~6 px, am Desktop ~25 px), lange Teilnamen wurden
//  abgeschnitten und Datumsbeschriftungen überlappten. Jetzt ist jeder Text
//  echter HTML-Text in fester Größe; nur Balkenlänge und Säulenhöhe sind relativ.
//  Regeln (dataviz): eine Reihe = eine Farbe, Balken/Säulen ≤ 24 px mit 4 px
//  gerundetem Datenende, eckig an der Grundlinie, 2 px Lücke zwischen Säulen,
//  Haarlinien-Raster, Werte in Textfarbe, Tooltip per title, Tabelle als Alternative.
//  Farben: CSS-Variablen in VZ_CSS (hell/dunkel getrennt gewählt und geprüft).
// ============================================================
const { esc } = require('../web/rahmen');
const { tx } = require('../sprache');

const runde = (n) => Math.round(n * 10) / 10;
const MIN_SAEULE_PX = 6; // 4 px Säule + 2 px Lücke – darunter wird waagerecht gescrollt (90 Tage am Handy)
// Anteil 0…1 (für CSS-calc und Prozentangaben)
const anteil = (v, max) => (max > 0 ? Math.max(0, Math.min(1, v / max)) : 0);

// Schöne Achsenschritte
function achse(max, schritte = 4) {
  if (!(max > 0)) return { max: 1, ticks: [0, 1] };
  const roh = max / schritte;
  const pot = 10 ** Math.floor(Math.log10(roh));
  const schritt = [1, 2, 2.5, 5, 10].map((f) => f * pot).find((s) => s >= roh) || roh;
  const oben = Math.ceil(max / schritt) * schritt;
  const ticks = [];
  for (let v = 0; v <= oben + 1e-9; v += schritt) ticks.push(runde(v));
  return { max: oben, ticks };
}

// role="img" + Beschreibung, wenn angegeben (die Tabelle darunter trägt die Werte)
const rolle = (beschreibung) => (beschreibung ? ` role="img" aria-label="${esc(beschreibung)}"` : '');

// Waagerechte Balken – daten: [{ label, wert, text (Wert-Beschriftung), titel (Tooltip) }]
// optionen: { max, ziel (Wert der Soll-Linie), zielText, format(v), beschreibung }
// Raster: Name | Spur. Der Name nimmt höchstens 42 % ein (danach „…", voller Name im
// Tooltip). In der Spur bleibt rechts Platz (--reserve) für den Wert hinter dem Balken,
// darum rechnen Balkenlänge und Soll-Linie mit (100 % − Reserve), nie unter 0.
// Die Reserve richtet sich nur nach Zeilen mit Balken – ein Text hinter einem leeren
// Balken (z. B. „ohne Live-Daten") steht direkt an der Achse und braucht keine.
function balkenH(daten, { max = null, ziel = null, zielText = '', format = (v) => String(v), beschreibung = '' } = {}) {
  if (!daten.length) return `<p class="leer">${tx('No data.')}</p>`;
  const m = max || Math.max(...daten.map((d) => d.wert), ziel || 0) || 1;
  const texte = daten.map((d) => String(d.text ?? format(d.wert)));
  const mitBalken = texte.filter((tl, i) => anteil(daten[i].wert, m) > 0);
  const reserve = `${(Math.max(0, ...mitBalken.map((tl) => tl.length)) * 0.62 + 0.8).toFixed(1)}em`;
  const stil = `--reserve:${reserve}${ziel != null ? `; --ziel:${anteil(ziel, m).toFixed(4)}` : ''}`;
  const kopf = ziel != null
    ? `<span class="vz-hb-leer"></span><span class="vz-hb-zielkopf"><span>${esc(zielText)}</span></span>`
    : '';
  const zeilen = daten.map((d, i) => {
    const titel = esc(d.titel || `${d.label}: ${texte[i]}`);
    const a = anteil(d.wert, m);
    return `<span class="vz-hb-name" title="${titel}">${esc(d.label)}</span>`
      + `<span class="vz-hb-spur vz-mark" title="${titel}">`
      + `<span class="vz-hb-balken" style="width:calc(max(0px, 100% - var(--reserve)) * ${a.toFixed(4)})${a > 0 ? '; min-width:2px' : ''}"></span>`
      + `<span class="vz-hb-wert">${esc(texte[i])}</span></span>`;
  }).join('');
  return `<div class="vz vz-hb${ziel != null ? ' mit-ziel' : ''}" style="${stil}"${rolle(beschreibung)}>${kopf}${zeilen}</div>`;
}

// Säulen über der Zeit – daten: [{ label (kurz, Achse), wert, titel }]
// optionen: { format(v), einheit, hoehe (px), labelJede, beschreibung }
// Jede Säule bekommt mindestens MIN_SAEULE_PX; reicht die Breite nicht (90 Tage am
// Handy), scrollt das Diagramm waagerecht, statt die Säulen unsichtbar zu machen.
// Beschriftet wird jede n-te Säule und immer die letzte; eine reguläre Beschriftung
// weniger als n Säulen vor der letzten entfällt (sonst überlappen „KW43" und „KW44").
// Die letzte steht rechtsbündig an ihrer Säule (CSS) – mittig ragte sie über den Rand.
function saeulen(daten, { format = (v) => String(v), einheit = '', hoehe = 180, labelJede = null, beschreibung = '' } = {}) {
  if (!daten.length) return `<p class="leer">${tx('No data.')}</p>`;
  const { max, ticks } = achse(Math.max(...daten.map((d) => d.wert)));
  const n = daten.length;
  const jede = labelJede || Math.ceil(n / 8);
  const beschriftet = (i) => i === n - 1 || (i % jede === 0 && n - 1 - i >= jede);
  const raster = ticks.map((tl) => `<div class="vz-raster${tl === 0 ? ' basis' : ''}" style="bottom:${(anteil(tl, max) * 100).toFixed(2)}%">`
    + `<span>${esc(format(tl))}</span></div>`).join('');
  const saeulenHtml = daten.map((d, i) => {
    const titel = esc(d.titel || `${d.label}: ${format(d.wert)}${einheit}`);
    return `<div class="vz-sl vz-mark" title="${titel}"><div class="vz-sl-saeule" style="height:${(anteil(d.wert, max) * 100).toFixed(2)}%"></div>`
      + `${beschriftet(i) ? `<span class="vz-sl-label">${esc(d.label)}</span>` : ''}</div>`;
  }).join('');
  return `<div class="vz-rollen"><div class="vz vz-saeulen" style="--hoehe:${Math.max(80, Number(hoehe) || 180)}px; `
    + `min-width:${n * MIN_SAEULE_PX}px"${rolle(beschreibung)}>`
    + `${raster}<div class="vz-sl-flaeche">${saeulenHtml}</div></div></div>`;
}

// CSS für die Diagramme (Farben hell/dunkel getrennt gewählt, gegen die Kartenfläche geprüft).
// Dunkel wie der Seitenrahmen: System dunkel (außer „Hell" gewählt) oder data-thema="dunkel"
const VZ_DUNKEL = '--vz-reihe:#3987e5; --vz-raster:#2c2c2a; --vz-achse:#4a4945;';
const VZ_CSS = `
  .vz { --vz-reihe:#2a78d6; --vz-raster:#e8e6df; --vz-achse:#c9c6bc; font-size:13px; }
  @media (prefers-color-scheme: dark) { :root:not([data-thema="hell"]) .vz { ${VZ_DUNKEL} } }
  :root[data-thema="dunkel"] .vz { ${VZ_DUNKEL} }
  .vz .vz-mark:hover .vz-hb-balken, .vz .vz-mark:hover .vz-sl-saeule { filter:brightness(1.15); }

  /* waagerechte Balken */
  .vz-hb { display:grid; grid-template-columns:fit-content(42%) minmax(0, 1fr); column-gap:10px; align-items:center; }
  .vz-hb-name { min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; text-align:right; font-weight:600; color:var(--text); }
  .vz-hb-spur { position:relative; display:flex; align-items:center; height:30px; min-width:0; border-left:1px solid var(--vz-achse); }
  .vz-hb-balken { height:18px; flex:none; border-radius:0 4px 4px 0; background:var(--vz-reihe); }
  /* eigener Grund und eine Ebene höher: die gestrichelte Soll-Linie läuft hinter der Beschriftung durch, nicht hindurch */
  .vz-hb-wert { position:relative; z-index:1; margin-left:4px; padding:0 4px 0 2px; background:var(--flaeche); white-space:nowrap;
    font-weight:600; color:var(--text); font-variant-numeric:tabular-nums; }
  .vz-hb.mit-ziel .vz-hb-spur::after { content:''; position:absolute; top:0; bottom:0; pointer-events:none;
    left:calc(max(0px, 100% - var(--reserve)) * var(--ziel)); border-left:1.5px dashed var(--text); opacity:.55; }
  .vz-hb-zielkopf { position:relative; height:18px; }
  .vz-hb-zielkopf span { position:absolute; bottom:2px; left:calc(max(0px, 100% - var(--reserve)) * var(--ziel)); transform:translateX(-50%);
    font-size:11px; color:var(--leise); white-space:nowrap; }

  /* Säulen */
  /* rtl am Scroll-Behälter: Ein zu breites Diagramm startet rechts beim neuesten Tag */
  .vz-rollen { overflow-x:auto; overflow-y:hidden; direction:rtl; }
  .vz-rollen > .vz { direction:ltr; }
  .vz-saeulen { position:relative; height:var(--hoehe); margin:10px 0 28px 3.4em; }
  .vz-raster { position:absolute; left:0; right:0; border-top:1px solid var(--vz-raster); }
  .vz-raster.basis { border-top-color:var(--vz-achse); }
  .vz-raster span { position:absolute; right:calc(100% + 6px); top:0; transform:translateY(-50%);
    font-size:12px; color:var(--leise); white-space:nowrap; font-variant-numeric:tabular-nums; }
  .vz-sl-flaeche { position:absolute; inset:0; display:flex; align-items:flex-end; gap:2px; }
  .vz-sl { position:relative; flex:1 1 0; min-width:0; height:100%; display:flex; align-items:flex-end; justify-content:center; }
  .vz-sl-saeule { width:100%; max-width:24px; border-radius:4px 4px 0 0; background:var(--vz-reihe); }
  .vz-sl-label { position:absolute; top:calc(100% + 6px); left:50%; transform:translateX(-50%); font-size:12px; color:var(--leise); white-space:nowrap; }
  .vz-sl:last-child .vz-sl-label { left:auto; right:0; transform:none; } /* letzte rechtsbündig: nie abgeschnitten */

  /* Kennzahlen: seit 0.6 als Kacheln aus muster.kpiKachel (CSS in rahmen.js) */
  details.tabelle-ansicht summary { cursor:pointer; color:var(--leise); font-size:13px; margin-top:8px; }
`;

module.exports = { balkenH, saeulen, achse, VZ_CSS };
