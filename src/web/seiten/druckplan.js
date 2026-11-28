// ============================================================
//  DRUCKPLAN – was als Nächstes gedruckt wird.
//  Freie Drucker mit Vorschlag, Warteschlange (Reihenfolge, Ziel-Drucker), Vorschlagstabelle (Stufen),
//  Bedarfseingabe (manuell / CSV) oder aus der Bedarfsquelle (HTTP).
//  Aufbau: Seitenkopf, Zahlen-Streifen (freie Drucker, Vorschläge, Warteschlange, Bedarf –
//  je ein Sprung zum Abschnitt), Hinweise, dann die Karten Freie Drucker (#frei, je Drucker eine
//  Karte, der Vorschlag im Einsatz), Warteschlange (#warteschlange: geplant in Reihenfolge, darunter
//  „läuft gerade"), Vorschläge (#vorschlaege), Bedarf je SKU (#bedarf). Stufen und Auftrags-Status als
//  getönte Kapseln. Routen der Warteschlange: POST /druckplan/warteschlange (anstellen),
//  /druckplan/auftrag/:id/verschieben (richtung hoch|runter|oben), /druckplan/auftrag/:id/ziel.
// ============================================================
const { rahmen, esc } = require('../rahmen');
const { dauer, dauerKurz, zahl, gramm, datumZeit } = require('../format');
const { STATUS } = require('../../drucker/normalform');
const bedarfModul = require('../../plan/bedarf');
const { name: QUELLE, kurz: QUELLE_KURZ } = require('../../packstation/name');
const planModul = require('../../plan');
const { seitenKopf, abschnitt, pill, zusammenfassung, leer } = require('../muster');
const { leiste, vorschlaegeFuerFreie } = require('../abzeichen');
const { symbol, modellSymbol } = require('../symbole');
const { modellText } = require('../kachel');
const { t, txn, tx, th, tn, T } = require('../../sprache');

const STIL = `<style>
  /* Freie Drucker: je Drucker eine Karte – Kopf, Vorschlag im Einsatz, goldener Knopf unten */
  .frei-raster { display:grid; grid-template-columns:repeat(auto-fill, minmax(min(290px, 100%), 1fr)); gap:12px; }
  .frei-karte { display:flex; flex-direction:column; gap:10px; min-width:0; padding:14px; border:1px solid var(--linie);
                border-radius:var(--r-karte); background:var(--flaeche); }
  .fk-kopf { display:flex; align-items:center; gap:10px; min-width:0; }
  .fk-kopf > .sym { width:26px; height:26px; flex:none; color:var(--leise); }
  .fk-text { display:flex; flex-wrap:wrap; align-items:baseline; gap:2px 8px; min-width:0; }
  .fk-name { font-size:17px; font-weight:800; text-decoration:none; overflow-wrap:anywhere; }
  .fk-name:hover { text-decoration:underline; }
  .fk-modell { font-size:13px; color:var(--leise); }
  .fk-vorschlag { display:flex; flex-direction:column; align-items:flex-start; gap:6px; }
  .frei-karte.ohne .fk-vorschlag { color:var(--leise); }
  .fk-was { font-size:16px; font-weight:800; overflow-wrap:anywhere; }
  .fk-angaben { display:flex; flex-wrap:wrap; gap:4px 12px; font-size:13px; color:var(--leise); }
  .fk-angaben > span { display:inline-flex; align-items:center; gap:4px; }
  .fk-angaben .sym { width:15px; height:15px; flex:none; }
  .fk-warnung { display:flex; align-items:flex-start; gap:6px; padding:7px 10px; border-radius:8px; font-size:13px; font-weight:700;
                background:var(--ton-fehler); color:var(--ton-fehler-text); }
  .fk-warnung .sym { width:16px; height:16px; flex:none; margin-top:1px; }
  .frei-karte form { margin:auto 0 0; }
  .frei-karte form button { width:100%; }
  .aktionen { display:flex; gap:6px; flex-wrap:wrap; justify-content:flex-end; align-items:center; }
  /* Vorschläge: Knöpfe untereinander (übernehmen, darunter Drucker und „gestartet an"), lange Stufen umbrechen –
     so passt die Tabelle neben die Seitenleiste */
  .vorschlag-liste .aktionen { display:grid; grid-template-columns:minmax(0, 1fr); gap:6px; justify-items:stretch; min-width:170px; }
  /* eine Spur so breit wie die Zelle: sonst wächst sie auf die volle Breite der Drucker-Auswahl und ragt aus der Zelle */
  .vorschlag-liste .aktionen form { display:grid; grid-template-columns:minmax(0, 1fr); gap:6px; }
  .vorschlag-liste .aktionen select { width:100%; max-width:none; }
  .vorschlag-liste .stufe { white-space:normal; }
  /* Zeiten und €/h nicht mitten in der Angabe umbrechen („16 h 48" / „min") */
  td[data-label="Druckzeit"], td[data-label="DB/h"] { white-space:nowrap; }
  .aktionen form { display:flex; gap:6px; align-items:center; margin:0; }
  .aktionen select { min-height:40px; padding:6px; max-width:170px; }
  .bedarf-neu { display:flex; gap:8px; flex-wrap:wrap; align-items:center; }
  .bedarf-neu input { width:230px; max-width:100%; } /* Platzhalter „SKU, z. B. BSP-HALTER-1" ganz sichtbar */
  textarea.csv { width:100%; min-height:140px; font-family:ui-monospace,Menlo,monospace; }
  .knapp { color:var(--ton-fehler-text); font-weight:700; } /* Ton-Text: auch auf dunkler Karte gut lesbar */
  ol.anleitung { margin:8px 0 2px; padding-left:20px; display:flex; flex-direction:column; gap:6px; }
  td input.menge { width:90px; min-height:40px; padding:6px; text-align:right; }
  /* Warteschlange: Pfeile nebeneinander, Ziel-Auswahl kompakt, Formular zum Anstellen in einer Zeile */
  .warteschlange .pfeile { display:inline-flex; gap:4px; }
  .warteschlange .pfeile form { margin:0; }
  .warteschlange .pfeile button { min-width:40px; }
  .ziel-form { display:flex; flex-wrap:wrap; gap:6px; align-items:center; margin:0; }
  .ziel-form select { min-height:40px; padding:6px; max-width:170px; min-width:0; flex:1 1 120px; }
  .ws-neu { display:flex; flex-wrap:wrap; gap:10px; align-items:flex-end; margin-top:14px; }
  .ws-neu label { display:flex; flex-direction:column; gap:4px; font-size:13px; font-weight:700; min-width:0; max-width:100%; }
  .ws-neu select, .ws-neu input { min-height:40px; padding:6px; max-width:100%; }
  .ws-neu select { width:100%; }
  .ws-neu input[type=number] { width:90px; }
  .ws-unter { margin:18px 0 8px; font-size:15px; }
</style>`;

const zurueck = (res, meldung, fehler = false, anker = '') =>
  res.redirect(`/druckplan?${fehler ? 'f' : 'm'}=${encodeURIComponent(meldung)}${anker ? `#${anker}` : ''}`);

function dienst(ctx) {
  if (!ctx.dienste.plan) ctx.dienste.plan = planModul.erstellen(ctx);
  return ctx.dienste.plan;
}

// Stufe als Kapsel: 1 Rückstand rot, 2 unter Mindestbestand gelb, 3 Auffüllen blau, 4 Bestseller-Vorrat neutral,
// Auftrag (0) gold
const STUFE_KAPSEL = { 1: ['fehler', 'warnung'], 2: ['warn', 'paket'], 3: ['info', 'plus'], 4: ['neutral', 'statistik'] };
const stufeHtml = (stufe, text) => {
  const s = [1, 2, 3, 4].includes(Number(stufe)) ? Number(stufe) : 0;
  const [ton, sym] = STUFE_KAPSEL[s] || ['gold', 'liste'];
  return pill({ ton, symbol: sym, text, klasse: `stufe s${s}` });
};
// Status eines offenen Auftrags: geplant (neutral) oder gestartet (an einem Drucker, grün)
// Status eines Auftrags – deutsch die Schlüssel selbst
const AUFTRAG_STATUS = { geplant: T('planned'), gestartet: T('started') };
const statusHtml = (status) => pill({
  ton: status === 'gestartet' ? 'ok' : 'neutral', symbol: status === 'gestartet' ? 'drucker' : 'kalender',
  text: AUFTRAG_STATUS[status] ? t(AUFTRAG_STATUS[status]) : status, klasse: 'auftrag-status',
});
const dbStunde = (v) => (v == null ? '–' : `${zahl(v, 2)} €/h`);

// Platten eines Durchlaufs an einem Drucker (PrintFlow-Datei: bis zu dateiPlatten)
const laufPlatten = (v) => (v.dateiPlatten > 1 ? Math.min(v.platten, v.dateiPlatten) : 1);

function druckerOptionen(liste, vorwahl = null) {
  return liste.map(({ drucker: d, zustand: z }) => {
    const status = STATUS[z.status] ? t(STATUS[z.status]) : z.status || '';
    return `<option value="${esc(d.id)}"${d.id === vorwahl ? ' selected' : ''}>${esc(d.name)} · ${esc(status)}</option>`;
  }).join('');
}

// „gestartet an [Drucker]" – startet einen Durchlauf
function startForm({ druckdateiId = null, platten = 1, auftragId = null }, druckerListe, vorwahl) {
  if (!druckerListe.length) return '';
  return `<form method="post" action="/druckplan/starten">
    ${auftragId ? `<input type="hidden" name="auftrag_id" value="${esc(auftragId)}">`
    : `<input type="hidden" name="druckdatei_id" value="${esc(druckdateiId)}"><input type="hidden" name="platten" value="${esc(platten)}">`}
    <select name="drucker_id" aria-label="${esc(t('Printer'))}">${druckerOptionen(druckerListe, vorwahl)}</select>
    <button class="klein haupt" type="submit">${tx('started on')}</button>
  </form>`;
}

// Freie Drucker als Karten: Kopf (Modell-Umriss, Name → Detailseite, Modell und Material), darunter der
// Vorschlag im Einsatz (Stufe, Druckdatei, Teil, Platten, Zeit, Filament, DB/h) und „gestartet an …" in Gold
function freieDruckerHtml(freie) {
  if (!freie.length) return leer({ symbol: 'drucker', text: t('No printer is idle right now (status “ready”).') });
  return `<div class="frei-raster">${freie.map((f) => {
    const v = f.vorschlag;
    const angaben = [modellText({ modell: f.modell, printflow: f.printflow }), (f.materialien || []).join(', ')].filter(Boolean).join(' · ');
    const kopf = `<div class="fk-kopf">${symbol(modellSymbol(f.modell))}<div class="fk-text">`
      + `<a class="fk-name" href="/drucker/${esc(encodeURIComponent(f.drucker_id))}">${esc(f.name)}</a>`
      + `<span class="fk-modell">${esc(angaben)}</span></div></div>`;
    const hinweis = f.hinweis ? `<div class="klein">${esc(f.hinweis)}</div>` : '';
    if (!v) {
      return `<article class="frei-karte ohne">${kopf}<div class="einsatz fk-vorschlag">`
        + `${esc(f.belegt ? t('Just started.') : t('No matching suggestion for model and loaded material.'))}</div>${hinweis}</article>`;
    }
    const knopf = v.art === 'auftrag'
      ? `<form method="post" action="/druckplan/starten"><input type="hidden" name="auftrag_id" value="${esc(v.auftrag_id)}">
           <input type="hidden" name="drucker_id" value="${esc(f.drucker_id)}"><input type="hidden" name="zurueck" value="frei">
           <button class="gold" type="submit">${tx('started on {name}', { name: f.name })}</button></form>`
      : `<form method="post" action="/druckplan/starten"><input type="hidden" name="druckdatei_id" value="${esc(v.druckdatei_id)}">
           <input type="hidden" name="platten" value="${esc(v.platten)}"><input type="hidden" name="drucker_id" value="${esc(f.drucker_id)}">
           <button class="gold" type="submit">${tx('started on {name}', { name: f.name })}</button></form>`;
    const filament = `${gramm(v.gramm)}${v.material ? ` ${v.material}` : ''}`;
    return `<article class="frei-karte">${kopf}
      <div class="einsatz fk-vorschlag">
        ${stufeHtml(v.art === 'auftrag' ? 0 : v.stufe, v.art === 'auftrag' ? t('Job #{id}', { id: v.auftrag_id }) : v.stufeText)}
        <div class="fk-was">${esc(v.druckdatei)}</div>
        <div class="fk-angaben"><span>${esc(v.teil)}</span><span>${txn(v.platten, '{n} plate', '{n} plates')}</span>`
      + `<span>${symbol('uhr')}${esc(dauer(v.minuten))}</span><span>${symbol('filament')}${esc(filament)}</span>`
      + `<span>${esc(dbStunde(v.dbStunde))}</span></div>
        ${f.warnung ? `<div class="fk-warnung">${symbol('warnung')}<span>${esc(f.warnung)}</span></div>` : ''}
      </div>
      ${hinweis}
      ${knopf}</article>`;
  }).join('')}</div>`;
}

// Was dem Druckplan fehlt, damit er überhaupt etwas vorschlagen kann
function voraussetzungen(db, erg) {
  const mindest = db.prepare('SELECT COUNT(*) AS n FROM teil WHERE aktiv = 1 AND mindestbestand > 0').get().n;
  const stueckliste = db.prepare(`SELECT COUNT(DISTINCT at.sku) AS n FROM artikel_teil at
    JOIN artikel a ON a.sku = at.sku WHERE a.aktiv = 1`).get().n;
  return { mindest, stueckliste, bedarf: (erg.bedarf || []).length, quelle: erg.bedarfsquelle || 'manuell' };
}

// Leer-Zustand: erklärt, was fehlt – statt nur „keine Fehlmengen"
function anleitungHtml(v) {
  const punkt = (ok, text) => `<li>${ok ? '✓' : '✗'} ${text}</li>`;
  return `<div class="info"><b>${tx('How the print plan makes suggestions:')}</b>
    <ol class="anleitung">
      ${punkt(v.mindest > 0, `${th('{b}Set a minimum stock per part{b_end} ({n} parts have one) – then parts below the minimum get onto the list even without orders.', { b: '<b>', b_end: '</b>', n: esc(v.mindest) })} <a href="/katalog#teile">${tx('Catalog → Parts')}</a>`)}
      ${punkt(v.stueckliste > 0, `${th('{b}Create products (SKU) with a bill of materials{b_end} ({n} present) – otherwise demand per SKU cannot be assigned to parts.', { b: '<b>', b_end: '</b>', n: esc(v.stueckliste) })} <a href="/katalog#artikel">${tx('Catalog → Products')}</a>`)}
      ${punkt(v.bedarf > 0, `${th('{b}Enter demand per SKU{b_end} ({n} entries) – one by one or as CSV.', { b: '<b>', b_end: '</b>', n: esc(v.bedarf) })} <a href="#bedarf">${tx('Demand below')}</a>`)}
    </ol></div>`;
}

// pruefen(): liefert die Voraussetzungen – nur aufgerufen, wenn es keine Vorschläge gibt
function vorschlaegeHtml(erg, druckerListe, vorwahl, pruefen = null) {
  if (!erg.vorschlaege.length) {
    const v = pruefen ? pruefen() : null;
    if (v && (!v.mindest && (!v.stueckliste || !v.bedarf))) return anleitungHtml(v);
    return leer({ symbol: 'haken', text: t('No shortfalls – stock and running jobs cover demand and minimum stock.') });
  }
  return `<div class="breit vorschlag-liste"><table class="tabelle karten-handy"><thead><tr>
    <th>${tx('Part')}</th><th>${tx('Demand')}</th><th>${tx('Stock')}</th><th>${tx('in progress')}</th><th>${tx('Short')}</th><th class="l">${tx('Print file')}</th>
    <th>${tx('Plates')}</th><th>${tx('Print time')}</th><th>${tx('Filament')}</th><th>${tx('M/h')}</th><th class="l">${tx('Stage')}</th><th></th></tr></thead><tbody>
    ${erg.vorschlaege.map((v) => {
    const mit = v.deckt.filter((d) => d.teil_id !== v.teil_id);
    return `<tr>
      <td>${esc(v.teil)}${v.mindestbestand ? `<div class="klein">${tx('Minimum stock {n}', { n: v.mindestbestand })}</div>` : ''}</td>
      <td data-label="${esc(t('Demand'))}">${esc(v.bedarf)}</td><td data-label="${esc(t('Stock'))}">${esc(v.bestand)}</td>
      <td data-label="${esc(t('in progress'))}">${esc(v.inArbeit)}</td><td data-label="${esc(t('Short'))}"><b>${esc(v.stufe === 4 ? v.offen : v.fehl)}</b>${v.stufe === 4
    ? `<div class="klein">${tx('≈ {n}/day sold · stock for {tage} days', { n: zahl(v.verkaufTag, v.verkaufTag < 10 ? 1 : 0), tage: v.vorratTage })}</div>` : ''}</td>
      <td class="l" data-label="${esc(t('Print file'))}">${esc(v.druckdatei)}<div class="klein">${tx('{n} pcs/plate', { n: v.stueckPlatte })}${v.dateiPlatten > 1 ? ` · PrintFlow ${tx('{n} plates', { n: v.dateiPlatten })}` : ''}</div>
        ${mit.length ? `<div class="klein">+ ${mit.map((d) => `${esc(d.stueck)}× ${esc(d.teil)}`).join(', ')}</div>` : ''}</td>
      <td data-label="${esc(t('Plates'))}">${esc(v.platten)}</td><td data-label="${esc(t('Print time'))}">${esc(dauer(v.minuten))}</td>
      <td data-label="${esc(t('Filament'))}">${esc(gramm(v.gramm))}${v.filamentWarnung ? `<div class="klein knapp">${esc(v.filamentWarnung)}</div>` : ''}</td>
      <td data-label="${esc(t('M/h'))}">${esc(dbStunde(v.dbStunde))}</td>
      <td class="l" data-label="${esc(t('Stage'))}">${stufeHtml(v.stufe, v.stufeText)}</td>
      <td class="aktionen-zelle"><div class="aktionen">
        <form method="post" action="/druckplan/uebernehmen"><input type="hidden" name="druckdatei_id" value="${esc(v.druckdatei_id)}">
          <input type="hidden" name="platten" value="${esc(v.platten)}"><button class="klein gold" type="submit">${tx('take over')}</button></form>
        ${startForm({ druckdateiId: v.druckdatei_id, platten: laufPlatten(v) }, druckerListe, vorwahl)}
      </div></td></tr>`;
  }).join('')}
  </tbody></table></div>
  <p class="klein">${tx('“take over” creates a planned job for all plates (then counts as “in progress”).')}
  ${tx('“started on” reports one run (1 plate, PrintFlow up to all plates of the file) as running.')}</p>`;
}

// Kleiner Knopf-Formular (↑↑ ↑ ↓, verwerfen …) – POST, danach zurück auf /druckplan#warteschlange
const knopfForm = (pfad, felder, text, { klasse = 'klein zweit', label = '', frage = '' } = {}) => `<form method="post" action="${esc(pfad)}"${frage ? ` data-bestaetigen="${esc(frage)}"` : ''}>`
  + `${Object.entries(felder).map(([k, v]) => `<input type="hidden" name="${esc(k)}" value="${esc(v)}">`).join('')}`
  + `<button class="${esc(klasse)}" type="submit"${label ? ` aria-label="${esc(label)}" title="${esc(label)}"` : ''}>${text}</button></form>`;

// Ziel-Drucker eines Auftrags: „jeder passende" oder genau einer (ein inzwischen deaktivierter bleibt gewählt)
function zielForm(a, druckerListe) {
  const inaktiv = a.drucker_ziel && !druckerListe.some(({ drucker: d }) => d.id === a.drucker_ziel)
    ? [`<option value="${esc(a.drucker_ziel)}" selected>${tx('only {name} (not active)', { name: a.ziel_name || a.drucker_ziel })}</option>`] : [];
  const optionen = [`<option value="">${tx('any matching')}</option>`, ...inaktiv].concat(druckerListe.map(({ drucker: d }) =>
    `<option value="${esc(d.id)}"${d.id === a.drucker_ziel ? ' selected' : ''}>${tx('only {name}', { name: d.name })}</option>`)).join('');
  return `<form method="post" action="/druckplan/auftrag/${encodeURIComponent(a.id)}/ziel" class="ziel-form">
    <select name="drucker_id" aria-label="${esc(t('Printer for job #{id}', { id: a.id }))}">${optionen}</select>
    <button class="klein zweit" type="submit">${tx('set')}</button></form>`;
}

// Warteschlange: geplante Aufträge in Reihenfolge (oben = als Nächstes), darunter, was gerade läuft.
// Jeder freie Drucker bekommt den ersten passenden Auftrag mit Platten übrig (Modell, Material, Ziel) –
// auf seiner Karte „Als Nächstes"; startet dort ein Druck dieser Datei, wird der Auftrag von selbst verknüpft.
function warteschlangeHtml(reihe, laufend, druckerListe, vorwahl, dateien) {
  const pfeile = (a, i) => [
    i > 0 ? knopfForm(`/druckplan/auftrag/${encodeURIComponent(a.id)}/verschieben`, { richtung: 'oben' }, '↑↑', { label: t('Job #{id} to the top', { id: a.id }) }) : '',
    i > 0 ? knopfForm(`/druckplan/auftrag/${encodeURIComponent(a.id)}/verschieben`, { richtung: 'hoch' }, '↑', { label: t('Job #{id} up', { id: a.id }) }) : '',
    i < reihe.length - 1 ? knopfForm(`/druckplan/auftrag/${encodeURIComponent(a.id)}/verschieben`, { richtung: 'runter' }, '↓', { label: t('Job #{id} down', { id: a.id }) }) : '',
  ].join('');
  const tabelle = reihe.length ? `<div class="breit"><table class="tabelle karten-handy warteschlange"><thead><tr><th>${tx('Place')}</th>
    <th class="l">${tx('Part / print file')}</th><th>${tx('Plates')}</th><th>${tx('Print time')}</th><th class="l">${tx('For')}</th><th></th></tr></thead><tbody>
    ${reihe.map((a, i) => `<tr>
      <td data-label="${esc(t('Place'))}"><b>${i + 1}</b><div class="klein">#${esc(a.id)}</div></td>
      <td class="l" data-label="${esc(t('Part / print file'))}"><b>${esc(a.teil || a.druckdatei)}</b>${a.teil ? `<div class="klein">${esc(a.druckdatei)}</div>` : ''}
        ${a.modelle ? `<div class="klein">${tx('only {name}', { name: String(a.modelle).split(',').map((m) => m.trim()).filter(Boolean).join(', ') })}</div>` : ''}</td>
      <td data-label="${esc(t('Plates'))}">${esc(a.platten)}</td>
      <td data-label="${esc(t('Print time'))}">${esc(dauer(a.minuten_platte == null ? null : a.minuten_platte * a.platten))}</td>
      <td class="l" data-label="${esc(t('For'))}">${zielForm(a, druckerListe)}</td>
      <td class="aktionen-zelle"><div class="aktionen">
        <div class="pfeile">${pfeile(a, i)}</div>
        ${startForm({ auftragId: a.id }, druckerListe, vorwahl)}
        ${knopfForm(`/druckplan/auftrag/${encodeURIComponent(a.id)}/verwerfen`, {}, esc(t('discard')), { klasse: 'klein aus', frage: t('Discard job #{id}?', { id: a.id }) })}
      </div></td></tr>`).join('')}
  </tbody></table></div>` : leer({ symbol: 'liste', text: t('The queue is empty – idle printers get suggestions from the plan.') });
  const laeuft = laufend.length ? `<h3 class="ws-unter">${tx('Running now')}</h3>
  <div class="breit"><table class="tabelle karten-handy"><thead><tr><th>${tx('Job')}</th><th class="l">${tx('Print file')}</th><th>${tx('Plates')}</th>
    <th class="l">${tx('Printer')}</th><th>${tx('since')}</th><th></th></tr></thead><tbody>
    ${laufend.map((a) => `<tr><td><b>#${esc(a.id)}</b></td><td class="l" data-label="${esc(t('Print file'))}">${esc(a.druckdatei)}</td>
      <td data-label="${esc(t('Plates'))}">${esc(a.platten)}</td><td class="l" data-label="${esc(t('Printer'))}">${statusHtml(a.status)} ${esc(a.drucker_name || '–')}</td>
      <td data-label="${esc(t('since'))}">${esc(datumZeit(a.gestartet || a.erstellt))}</td>
      <td class="aktionen-zelle"><div class="aktionen">${knopfForm(`/druckplan/auftrag/${encodeURIComponent(a.id)}/verwerfen`, {}, esc(t('discard')),
    { klasse: 'klein aus', frage: t('Discard job #{id}?', { id: a.id }) })}</div></td></tr>`).join('')}
  </tbody></table></div>` : '';
  const neu = dateien.length ? `<form method="post" action="/druckplan/warteschlange" class="ws-neu">
    <label>${tx('Print file')}<select name="druckdatei_id" required>${dateien.map((d) => `<option value="${esc(d.id)}">${esc(d.name)}${d.modelle ? ` (${tx('only {name}', { name: d.modelle })})` : ''}</option>`).join('')}</select></label>
    <label>${tx('Plates')}<input name="platten" type="number" min="1" max="999" step="1" value="1" required></label>
    <label>${tx('For')}<select name="drucker_id"><option value="">${tx('any matching')}</option>${druckerListe.map(({ drucker: d }) => `<option value="${esc(d.id)}">${tx('only {name}', { name: d.name })}</option>`).join('')}</select></label>
    <button class="gold" type="submit">${tx('+ Add to queue')}</button></form>`
    : `<p class="klein">${th('The queue needs print files in the {katalog}.', { katalog: `<a href="/katalog#druckdateien">${tx('Catalog')}</a>` })}</p>`;
  return `${tabelle}${neu}${laeuft}
  <p class="klein">${tx('What comes next is at the top. Every idle printer shows on its card the job it gets (model, material, “For” – two printers never get the same run). If you start a print of this file there, HEX-FARM counts the plates down by itself, even if the file name only arrives after the start. You only need “started on” for files the catalog does not recognise – if the printer is printing right now, it applies to this print. Failed prints go back to the top. If the queue is empty, the plan suggests what is missing for demand and minimum stock – and, with sales figures from the {quelle}, stock for the best sellers.', { quelle: QUELLE() })}</p>`;
}

// Bedarf aus der Bedarfsquelle (nur lesen): offene Bestellungen je SKU
// „gerade eben" / „vor 12 min" / „vor 3 h 05"
const vor = (ms, jetzt) => {
  const min = Math.floor((jetzt - ms) / 60000);
  return min < 1 ? t('just now') : t('{dauer} ago', { dauer: dauerKurz(min) });
};

function packstationHtml(erg, jetzt = Date.now()) {
  const info = erg.bedarfInfo || {};
  const zeilen = erg.bedarf || [];
  const stand = info.stand ? esc(t('Orders as of {zeit} ({vor})', { zeit: datumZeit(info.stand), vor: vor(info.stand, jetzt) })) : esc(t('No order data yet'));
  const abgerufen = info.abgerufen ? ` · ${tx('last fetched {vor}', { vor: vor(info.abgerufen, jetzt) })}` : '';
  return `<div class="info"><b>${tx('Demand source: {quelle}.', { quelle: QUELLE_KURZ() })}</b> ${tx('HEX-FARM reads the open orders per SKU that are not ready to ship yet (read-only, GET /api/druckliste.json).')} ${stand}${abgerufen}.</div>
  ${zeilen.length ? `<div class="breit"><table class="tabelle"><thead><tr><th>SKU</th><th class="l">${tx('Title')}</th><th>${tx('open')}</th>
    <th>${tx('Orders')}</th><th class="l">${tx('since')}</th></tr></thead><tbody>
    ${zeilen.map((z) => `<tr><td class="mono" style="white-space:nowrap">${esc(z.sku)}</td><td class="l">${esc(z.titel || '')}</td><td><b>${esc(z.menge)}</b></td>
      <td>${esc(z.bestellungen ?? '–')}</td><td class="l klein">${esc(z.seit ? t('{tag}/{monat}', { tag: z.seit.slice(8, 10), monat: z.seit.slice(5, 7) }) : '–')}</td></tr>`).join('')}
  </tbody></table></div>` : `<p class="leer">${esc(info.stand ? t('No open orders – everything is ready to ship.') : t('No data from the {quelle} yet.', { quelle: QUELLE() }))}</p>`}
  <p class="klein">${tx('Change the source:')} <a href="/einstellungen#betrieb">${tx('Settings › Operation')}</a>. ${tx('If the {quelle} reports goods put into stock, HEX-FARM takes ready-to-ship goods off the parts stock automatically (“printed, not ready to ship yet”).', { quelle: QUELLE() })}</p>`;
}

// Bedarfsquelle eingetragen (PACKSTATION_URL)? Sonst wird sie nicht angeboten.
const packstationAktiv = (ctx) => Boolean(ctx.dienste && ctx.dienste.packstation && ctx.dienste.packstation.aktiv);

function bedarfHtml(ctx, erg) {
  if (erg.bedarfsquelle === 'packstation') {
    return `${packstationHtml(erg)}
    <details style="margin-top:12px"><summary class="klein">${tx('Demand by hand (not used while the {quelle} is the source)', { quelle: QUELLE() })}</summary>
      ${bedarfVonHandHtml(ctx, erg)}</details>`;
  }
  return bedarfVonHandHtml(ctx, erg);
}

function bedarfVonHandHtml(ctx, erg) {
  const zeilen = bedarfModul.bedarfLesen(ctx.db, 'manuell').eintraege;
  const skus = ctx.db.prepare(`SELECT sku, titel FROM artikel WHERE aktiv = 1
    UNION SELECT lager_sku, name FROM teil WHERE lager_sku IS NOT NULL AND lager_sku <> '' ORDER BY 1`).all();
  const quelle = erg.bedarfsquelle;
  return `
  ${quelle === 'packstation' ? '' : `<div class="info"><b>${tx('Demand source: {quelle}.', { quelle: quelle === 'manuell' ? t('manual') : quelle })}</b> ${tx('Demand per SKU is kept here by hand (one by one or as CSV “sku;menge”).')}${packstationAktiv(ctx) ? ` ${th('With the source “{quelle}” ({link}) the open orders come from there automatically.', { quelle: esc(QUELLE()), link: `<a href="/einstellungen#betrieb">${tx('Settings › Operation')}</a>` })}` : ''} ${tx('HEX-FARM does not call any shop or inventory system itself.')}</div>`}
  <datalist id="skus">${skus.map((s) => `<option value="${esc(s.sku)}">${esc(s.titel || '')}</option>`).join('')}</datalist>
  ${zeilen.length ? `<div class="breit"><table class="tabelle karten-handy"><thead><tr><th>SKU</th><th>${tx('Quantity')}</th><th class="l">${tx('changed')}</th><th></th></tr></thead><tbody>
    ${zeilen.map((z) => `<tr><td class="mono" style="white-space:nowrap">${esc(z.sku)}</td>
      <td data-label="${esc(t('Quantity'))}"><input class="menge" form="b-${esc(z.sku)}" type="number" name="menge" min="0" step="1" value="${esc(z.menge)}" required aria-label="${esc(t('Quantity {sku}', { sku: z.sku }))}"></td>
      <td class="l klein" data-label="${esc(t('changed'))}">${esc(datumZeit(z.geaendert))}</td>
      <td class="aktionen-zelle"><form id="b-${esc(z.sku)}" method="post" action="/druckplan/bedarf" class="aktionen"><input type="hidden" name="sku" value="${esc(z.sku)}">
        <button class="klein haupt" type="submit">${tx('save')}</button></form></td></tr>`).join('')}
  </tbody></table></div><p class="klein">${tx('Save quantity 0 = delete the row.')}</p>` : leer({ symbol: 'kalender', text: t('No demand entered yet.') })}
  <form method="post" action="/druckplan/bedarf" class="bedarf-neu">
    <input name="sku" list="skus" placeholder="${esc(t('SKU, e.g. BSP-HALTER-1'))}" required aria-label="SKU">
    <input name="menge" type="number" min="0" step="1" placeholder="${esc(t('Quantity'))}" required aria-label="${esc(t('Quantity'))}" style="width:110px">
    <button class="haupt" type="submit">${tx('Set demand')}</button>
  </form>
  <form method="post" action="/druckplan/bedarf/csv" data-bestaetigen="${esc(t('Replace all current demand with the pasted list?'))}" style="margin-top:14px">
    <label for="csv"><b>${tx('Paste CSV')}</b> <span class="klein">${tx('– one row per SKU: “sku;menge” (comma or tab work too, header optional). Replaces ALL demand.')}</span></label>
    <textarea id="csv" name="csv" class="csv" placeholder="sku;menge&#10;BSP-HALTER-1;5&#10;BSP-CLIP-10;2"></textarea>
    <button class="gold" type="submit">${tx('Take over CSV')}</button>
  </form>`;
}

function seiteDruckplan(ctx, { meldung = '', fehler = '', modell = '' } = {}) {
  const plan = dienst(ctx);
  const erg = plan.berechnen(modell ? { modell } : {});
  const reihe = plan.warteschlange();
  const laufend = plan.auftraegeOffen().filter((a) => a.status === 'gestartet');
  const dateien = ctx.db.prepare('SELECT id, name, modelle FROM druckdatei WHERE aktiv = 1 ORDER BY name, id').all();
  const druckerListe = ctx.manager ? ctx.manager.liste() : [];
  const vorwahl = (erg.freieDrucker[0] || {}).drucker_id || null;
  const modelle = [...new Set(druckerListe.map((e) => e.drucker.modell))].sort();

  // Zahlen-Streifen: je ein Sprung zum Abschnitt; Bedarf = offene Stück über alle SKUs
  const bedarfStueck = (erg.bedarf || []).reduce((n, z) => n + Math.max(0, Number(z.menge) || 0), 0);
  const nFrei = erg.freieDrucker.length;
  const nVorschlaege = erg.vorschlaege.length;
  const streifen = zusammenfassung([
    { symbol: 'drucker', zahl: nFrei, text: nFrei === 1 ? t('idle printer') : t('idle printers'), ton: 'ok', href: '#frei' },
    { symbol: 'druckplan', zahl: nVorschlaege, text: nVorschlaege === 1 ? t('suggestion') : t('suggestions'), ton: 'gold', href: '#vorschlaege' },
    {
      symbol: 'liste', zahl: reihe.length, text: t('in the queue'), ton: 'info', href: '#warteschlange',
    },
    { symbol: 'paket', zahl: zahl(bedarfStueck), text: t('pcs of open demand'), href: '#bedarf' },
  ], { label: t('Print plan in figures') });
  const modellFilter = `<form method="get" action="/druckplan" class="aktionen">
      <select name="modell" aria-label="${esc(t('Printer model'))}">
        <option value="">${tx('all models')}</option>
        ${modelle.map((m) => `<option value="${esc(m)}"${m === modell ? ' selected' : ''}>${tx('only {name}', { name: m })}</option>`).join('')}
      </select>
      <button class="klein zweit" type="submit">${tx('filter')}</button>
    </form>`;

  const inhalt = `${STIL}
${streifen}
${erg.hinweise.map((h) => `<div class="warn">${esc(h)}</div>`).join('')}
${abschnitt({ titel: t('Idle printers'), id: 'frei', inhalt: freieDruckerHtml(erg.freieDrucker) })}
${abschnitt({ titel: t('Queue'), id: 'warteschlange', inhalt: warteschlangeHtml(reihe, laufend, druckerListe, vorwahl, dateien) })}
${abschnitt({
    titel: t('Suggestions'), id: 'vorschlaege', aktionen: modellFilter,
    inhalt: `${vorschlaegeHtml(erg, druckerListe, vorwahl, () => voraussetzungen(ctx.db, erg))}
  ${erg.ohneDatei.length ? `<div class="warn"><b>${tx('Shortfalls without a matching print file:')}</b>
    ${erg.ohneDatei.map((z) => `${esc(z.teil)} (${esc(z.fehl)})`).join(', ')} → <a href="/katalog#druckdateien">${tx('Catalog')}</a></div>` : ''}
  ${erg.unbekannteSkus.length ? `<div class="warn"><b>${tx('SKUs without a bill of materials:')}</b>
    ${erg.unbekannteSkus.map((s) => `${esc(s.sku)} (${esc(s.menge)})`).join(', ')} – ${tx('not planned.')} → <a href="/katalog#artikel">${tx('Catalog')}</a></div>` : ''}
  <p class="klein">${tx('Stages: 1 backlog (demand > stock + in progress) · 2 below minimum stock · 3 top-up by margin per print hour · 4 best-seller stock (sales, what runs out first).')}
  ${tx('Print file = the one with the most pieces per hour. A plate with several parts counts for all of them.')}</p>`,
  })}
${abschnitt({ titel: t('Demand per SKU'), id: 'bedarf', inhalt: bedarfHtml(ctx, erg) })}`;
  // Abzeichen DRUCKPLAN: freie Drucker mit Vorschlag – ungefiltert (wie ohne ?modell=), sonst fehlten andere Modelle
  const fuerAbzeichen = modell ? {} : { druckplan: vorschlaegeFuerFreie(erg) };
  return rahmen('druckplan', inhalt, {
    titel: `HEX-FARM · ${t('Print plan')}`, meldung, fehler, ...leiste(ctx, { liste: druckerListe, ...fuerAbzeichen }),
    kopf: seitenKopf({
      symbol: 'druckplan', titel: t('Print plan'),
      unterzeile: t('What should be printed next – by demand and margin per print hour'),
    }),
  });
}

function routen(app, ctx) {
  const plan = () => dienst(ctx);
  const sicher = (fn) => (req, res) => {
    try {
      fn(req, res);
    } catch (e) {
      zurueck(res, e.message, true);
    }
  };

  app.get('/druckplan', (req, res) => {
    const modell = typeof req.query.modell === 'string' ? req.query.modell.slice(0, 40) : '';
    res.send(seiteDruckplan(ctx, {
      meldung: typeof req.query.m === 'string' ? req.query.m : '',
      fehler: typeof req.query.f === 'string' ? req.query.f : '',
      modell,
    }));
  });

  app.post('/druckplan/uebernehmen', sicher((req, res) => {
    const id = plan().auftragAnlegen(parseInt(req.body.druckdatei_id, 10), parseInt(req.body.platten, 10));
    zurueck(res, t('Job #{id} taken over – at the end of the queue.', { id }), false, 'warteschlange');
  }));

  // Warteschlange: anstellen, verschieben, Ziel-Drucker
  app.post('/druckplan/warteschlange', sicher((req, res) => {
    const ziel = String(req.body.drucker_id || '').trim() || null;
    const id = plan().auftragAnlegen(parseInt(req.body.druckdatei_id, 10), parseInt(req.body.platten, 10), { druckerZiel: ziel });
    zurueck(res, t('Job #{id} in the queue.', { id }), false, 'warteschlange');
  }));

  app.post('/druckplan/auftrag/:id/verschieben', sicher((req, res) => {
    const id = parseInt(req.params.id, 10);
    const bewegt = plan().verschieben(id, String(req.body.richtung || ''));
    zurueck(res, bewegt ? t('Job #{id} moved.', { id }) : t('Job #{id} is already there.', { id }), false, 'warteschlange');
  }));

  app.post('/druckplan/auftrag/:id/ziel', sicher((req, res) => {
    const id = parseInt(req.params.id, 10);
    const ziel = String(req.body.drucker_id || '').trim() || null;
    plan().zielSetzen(id, ziel);
    zurueck(res, ziel ? t('Job #{id} only for {ziel}.', { id, ziel }) : t('Job #{id} for any matching printer.', { id }), false, 'warteschlange');
  }));

  app.post('/druckplan/starten', sicher((req, res) => {
    const druckerId = String(req.body.drucker_id || '');
    let erg;
    if (req.body.auftrag_id) {
      erg = plan().gestartetAn(parseInt(req.body.auftrag_id, 10), druckerId);
    } else {
      erg = plan().sofortStarten(parseInt(req.body.druckdatei_id, 10), parseInt(req.body.platten, 10) || 1, druckerId);
    }
    const d = ctx.db.prepare('SELECT name FROM drucker WHERE id = ?').get(druckerId);
    const name = d ? d.name : druckerId;
    zurueck(res, t('Job #{id} runs on {name}.', { id: erg.id, name }) + (erg.job_id ? ` ${t('Linked to the running print (print #{job}).', { job: erg.job_id })}` : '')
      + (erg.vorherigeFertig ? ` ${t('Previous job there marked as finished.')}` : ''), false, req.body.zurueck === 'frei' ? 'frei' : (req.body.auftrag_id ? 'warteschlange' : ''));
  }));

  app.post('/druckplan/auftrag/:id/verwerfen', sicher((req, res) => {
    plan().verwerfen(parseInt(req.params.id, 10));
    zurueck(res, t('Job #{id} discarded.', { id: req.params.id }), false, 'warteschlange');
  }));

  app.post('/druckplan/bedarf', sicher((req, res) => {
    const sku = String(req.body.sku || '').trim().slice(0, 80);
    const roh = String(req.body.menge ?? '').trim();
    const menge = roh === '' ? NaN : Number(roh); // leeres Feld ist nicht „0 = löschen"
    bedarfModul.bedarfSetzen(ctx.db, sku, menge);
    zurueck(res, menge === 0 ? t('Demand for {sku} deleted.', { sku }) : t('Demand {sku}: {menge}.', { sku, menge }));
  }));

  app.post('/druckplan/bedarf/csv', sicher((req, res) => {
    const erg = bedarfModul.bedarfAusCsv(ctx.db, String(req.body.csv || ''));
    if (!erg.gespeichert) {
      const liste = erg.fehler.slice(0, 5).map((f) => t('Row {zeile}: {text}', { zeile: f.zeile, text: f.text })).join(' · ');
      return zurueck(res, t('CSV not taken over – {liste}', { liste: `${liste}${erg.fehler.length > 5 ? ' …' : ''}` }), true);
    }
    const n = erg.eintraege.length;
    return zurueck(res, tn(n, '{n} SKU taken over from the CSV.', '{n} SKUs taken over from the CSV.'));
  }));
}

module.exports = { seiteDruckplan, routen, voraussetzungen, anleitungHtml };
