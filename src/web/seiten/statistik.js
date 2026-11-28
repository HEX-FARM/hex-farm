// ============================================================
//  STATISTIK – Auslastung, Erfolgsquote, Teile, Filament, Katalog-Abweichung
//  + /api/kachel für ein Dashboard ({titel, ampel, zeilen, hinweise})
//  Aufbau: Seitenkopf mit Zeitraum 7/30/90 (Links), Kennzahl-Kacheln, je Diagramm eine
//  Widget-Karte (Titelleiste auf --einsatz, darunter Diagramm und „Als Tabelle").
//  Breit genug (zwei Karten à 480 px): zwei Spalten, Zeitreihen und die Tabelle über beide.
// ============================================================
const { rahmen, esc } = require('../rahmen');
const { berechnen } = require('../../statistik/kennzahlen');
const { balkenH, saeulen, VZ_CSS } = require('../../statistik/diagramme');
const { zahl, gramm, datum } = require('../format');
const { einstellung } = require('../../db');
const { gesamtAmpel } = require('../../drucker/normalform');
const { seitenKopf, kpiKachel, pill } = require('../muster');
const { leiste } = require('../abzeichen');
const { t, tx, tn, aktuell } = require('../../sprache');

// „24.11" bzw. „24/11" aus YYYY-MM-DD
const tagMonat = (ymd) => `${ymd.slice(8, 10)}${aktuell() === 'de' ? '.' : '/'}${ymd.slice(5, 7)}`;

const ZEITRAEUME = [7, 30, 90];
const prozent = (a) => (a == null ? '–' : `${zahl(a * 100)} %`);
// große Filamentmengen kurz halten, damit die Kachel nicht umbricht (13,9 t statt 13.934,89 kg)
const filamentText = (g) => (g >= 1e6 ? `${zahl(g / 1e6, 1)} t` : g >= 1e5 ? `${zahl(g / 1000)} kg` : gramm(g));

// Drucker ohne Live-Daten (manuell) zählen nicht in die Ø-Auslastung – außer in der Simulation
const ohneLive = (ctx) => (ctx.config && ctx.config.SIM_ALLE ? []
  : ctx.db.prepare("SELECT id FROM drucker WHERE aktiv = 1 AND adapter = 'manuell'").all().map((r) => r.id));

const STIL = `<style>
  .widgets { display:grid; grid-template-columns:repeat(auto-fit, minmax(min(480px, 100%), 1fr)); gap:16px; margin:16px 0; }
  .widgets > .widget { margin:0; }
  .widget { display:flex; flex-direction:column; min-width:0; padding:0; overflow:hidden; }
  .widget-breit { grid-column:1 / -1; }
  .widget-kopf { display:flex; flex-wrap:wrap; align-items:baseline; gap:2px 10px; padding:12px 18px; background:var(--einsatz);
                 border-bottom:1px solid var(--linie); }
  .widget-kopf h2 { margin:0; }
  .widget-zusatz { font-size:13px; color:var(--leise); }
  .widget-inhalt { flex:1; min-width:0; padding:16px 18px; }
  .widget-inhalt > :first-child { margin-top:0; }
  .widget-inhalt .leer { padding:0; }
  .ergebnisse td { vertical-align:middle; }
  .ergebnisse td:last-child { font-weight:800; font-variant-numeric:tabular-nums; }
  .zeitraum-wahl a { min-width:76px; }
  @media (max-width:760px) {
    .widget-kopf, .widget-inhalt { padding-left:14px; padding-right:14px; }
    .sk-aktionen:has(.zeitraum-wahl) { width:100%; }
    .zeitraum-wahl { flex:1; flex-wrap:nowrap; }
    .zeitraum-wahl a { flex:1; min-width:0; }
  }
</style>`;

// Widget-Karte: Titelleiste (Titel + Zusatz in leiser Schrift), darunter der Inhalt
function widget({ titel, zusatz = '', inhalt, breit = false }) {
  return `<section class="abschnitt widget${breit ? ' widget-breit' : ''}"><div class="widget-kopf"><h2>${esc(titel)}</h2>`
    + `${zusatz ? `<span class="widget-zusatz">${esc(zusatz)}</span>` : ''}</div><div class="widget-inhalt">${inhalt}</div></section>`;
}

// Zeitraum als Segment aus Links (geht ohne JavaScript); der gewählte trägt aria-current="page"
const zeitraumWahl = (tage) => `<div class="segment zeitraum-wahl" role="group" aria-label="${esc(t('Time range'))}">${ZEITRAEUME.map((tl) => `<a href="/statistik?tage=${tl}"`
  + `${tl === tage ? ' aria-current="page"' : ''}>${tx('{n} days', { n: tl })}</a>`).join('')}</div>`;

function tabelle(kopf, zeilen) {
  return `<details class="tabelle-ansicht"><summary>${tx('As a table')}</summary><div class="breit"><table class="tabelle">
    <thead><tr>${kopf.map((k, i) => `<th${i ? '' : ' class="l"'}>${esc(k)}</th>`).join('')}</tr></thead>
    <tbody>${zeilen.map((z) => `<tr>${z.map((w) => `<td>${esc(w)}</td>`).join('')}</tr>`).join('')}</tbody></table></div></details>`;
}

function seiteStatistik(ctx, tage, { jetzt = Date.now() } = {}) {
  const betriebsstunden = Number(einstellung(ctx.db, 'betriebsstunden', '20')) || 20;
  const s = berechnen(ctx.db, { tage, jetzt, betriebsstunden, ohneLive: ohneLive(ctx) });
  const soll = betriebsstunden / 24;

  // Daten erst seit … (HEX-FARM lief noch nicht den ganzen Zeitraum): die Anteile zählen ab da
  const datenSeit = s.datenSeit > s.zeitraum.von ? s.datenSeit : null;
  const abSeit = (d) => (d.seit > s.zeitraum.von ? ` (${t('since {datum}', { datum: datum(d.seit) })})` : '');

  const auslastung = balkenH(
    s.auslastung.map((d) => (d.live ? {
      label: d.name, wert: d.anteil24, text: `${prozent(d.anteil24)} · ${zahl(d.stunden)} h`,
      titel: t('{name}: {h} print hours = {anteil} of 24 h{seit}, {soll} of the target', { name: d.name, h: zahl(d.stunden, 1), anteil: prozent(d.anteil24), seit: abSeit(d), soll: prozent(d.anteilSoll) }),
    } : { label: d.name, wert: 0, text: t('no live data'), titel: t('{name}: no live data – does not count towards the average', { name: d.name }) })),
    { max: 1, ziel: soll, zielText: t('Target {h} h/day', { h: betriebsstunden }), format: prozent, beschreibung: t('Utilisation per printer as a share of 24 hours') },
  );

  const stundenTag = saeulen(
    s.stundenJeTag.map((tl) => ({ label: tagMonat(tl.tag), wert: tl.stunden, titel: t('{tag}: {h} print hours', { tag: tl.tag, h: zahl(tl.stunden, 1) }) })),
    { format: (v) => zahl(v), einheit: ' h', beschreibung: t('Print hours per day, all printers') },
  );

  const teile = balkenH(
    s.teileJeTeil.slice(0, 15).map((tl) => ({ label: tl.teil, wert: tl.stueck, text: t('{n} pcs', { n: zahl(tl.stueck) }) })),
    { format: (v) => zahl(v), beschreibung: t('Printed parts per part') },
  );

  const filament = saeulen(
    s.filamentJeWoche.map((w) => ({ label: w.woche.slice(5), wert: w.gramm / 1000, titel: `${w.woche}: ${gramm(w.gramm)}` })),
    { format: (v) => zahl(v, v < 10 ? 1 : 0), einheit: ' kg', beschreibung: t('Filament use per calendar week in kg') },
  );

  const e = s.ergebnisse;
  // Kapseln wie im Protokoll (Ton + Symbol, das Wort steht immer dabei)
  const ergebnisZeile = (ton, sym, text, n) => `<tr><td>${pill({ ton, symbol: sym, text })}</td><td>${esc(zahl(n))}</td></tr>`;
  const kennzahlen = `<div class="kpi-reihe" role="group" aria-label="${esc(t('Statistics in figures'))}">
    ${kpiKachel({ symbol: 'uhr', ton: 'info', label: t('Print hours'), wert: zahl(s.druckstunden), unter: tn(s.druckerMitLive, '{n} printer', '{n} printers') })}
    ${kpiKachel({
    symbol: 'statistik', ton: 'gold', label: t('Utilisation of target'), wert: prozent(s.auslastungGesamt),
    unter: s.druckerMitLive < s.auslastung.length ? t('Ø over {n} printers with live data', { n: s.druckerMitLive }) : t('Ø over all printers'),
  })}
    ${kpiKachel({ symbol: 'haken', ton: 'ok', label: t('Success rate'), wert: prozent(s.erfolgsquote), unter: t('{fertig} finished · {fehl} failed', { fertig: zahl(e.fertig), fehl: zahl(e.fehlgeschlagen) }) })}
    ${kpiKachel({ symbol: 'paket', ton: 'neutral', label: t('Parts printed'), wert: zahl(s.teileGesamt), unter: tn(s.jobsAnzahl, '{n} print', '{n} prints', { n: zahl(s.jobsAnzahl) }) })}
    ${kpiKachel({ symbol: 'filament', ton: 'neutral', label: t('Filament used'), wert: filamentText(s.grammGesamt), unter: t('per catalog/printer') })}
  </div>`;

  const inhalt = `
<style>${VZ_CSS}</style>${STIL}
${kennzahlen}
${s.pruefen ? `<div class="warn">${s.pruefen === 1 ? tx('1 print in the log is estimated and waits for confirmation') : tx('{n} prints in the log are estimated and wait for confirmation', { n: s.pruefen })} → <a href="/protokoll?pruefen=1">${tx('Log')}</a></div>` : ''}
<div class="widgets">
${widget({
    titel: t('Utilisation per printer'), zusatz: t('share of 24 h'),
    inhalt: `${auslastung}${tabelle([t('Printer'), t('Print hours'), t('of 24 h'), t('of the target')], s.auslastung.map((d) => (d.live
      ? [d.name, zahl(d.stunden, 1), prozent(d.anteil24), prozent(d.anteilSoll)]
      : [d.name, '–', t('no live data'), '–'])))}`,
  })}
${widget({
    titel: t('Printed parts'), zusatz: t('finished prints'),
    inhalt: s.teileJeTeil.length ? `${teile}${tabelle([t('Part'), t('Pieces')], s.teileJeTeil.map((tl) => [tl.teil, zahl(tl.stueck)]))}`
      : `<p class="leer">${tx('No finished prints with an assigned print file yet.')}</p>`,
  })}
${widget({
    titel: t('Print hours per day'), zusatz: t('all printers'), breit: true,
    inhalt: `${stundenTag}${tabelle([t('Day'), t('Print hours')], s.stundenJeTag.map((tl) => [tl.tag, zahl(tl.stunden, 1)]))}`,
  })}
${widget({
    titel: t('Filament per calendar week'), zusatz: 'kg',
    inhalt: s.filamentJeWoche.length ? filament : `<p class="leer">${tx('No use recorded yet.')}</p>`,
  })}
${widget({
    titel: t('Results'), zusatz: t('prints in the time range'),
    inhalt: `<table class="tabelle ergebnisse"><tbody>
    ${ergebnisZeile('ok', 'haken', t('finished'), e.fertig)}
    ${ergebnisZeile('fehler', 'kreuz', t('failed'), e.fehlgeschlagen)}
    ${ergebnisZeile('fehler', 'kreuz', t('cancelled'), e.abgebrochen)}
    ${ergebnisZeile('neutral', 'frage', t('unknown (end not observed)'), e.unbekannt)}
  </tbody></table>`,
  })}
${widget({
    titel: t('Print time: real versus catalog'), zusatz: t('minutes per plate'), breit: true,
    inhalt: s.abweichung.length ? `<div class="breit"><table class="tabelle karten-handy"><thead><tr><th>${tx('Print file')}</th><th>${tx('Catalog min/plate')}</th><th>${tx('real Ø')}</th><th>${tx('Deviation')}</th><th>${tx('Prints')}</th></tr></thead><tbody>
    ${s.abweichung.map((a) => `<tr class="${a.prozent != null && Math.abs(a.prozent) > 0.15 ? 'pruefen' : ''}"><td>${esc(a.name)}</td>
      <td data-label="${esc(t('Catalog min/plate'))}">${esc(zahl(a.soll))}</td><td data-label="${esc(t('real Ø'))}">${esc(zahl(a.ist))}</td>`
      + `<td data-label="${esc(t('Deviation'))}">${a.prozent == null ? '–' : esc(`${a.prozent > 0 ? '+' : ''}${zahl(a.prozent * 100)} %`)}</td>`
      + `<td data-label="${esc(t('Prints'))}">${esc(zahl(a.n))}</td></tr>`).join('')}
  </tbody></table></div><p class="klein">${tx('More than 15 % deviation is marked – then adjust the minutes per plate in the catalog, otherwise the print plan is off.')}</p>`
      : `<p class="leer">${tx('No finished prints with an observed start yet.')}</p>`,
  })}
</div>`;
  return rahmen('statistik', inhalt, {
    titel: `HEX-FARM · ${t('Statistics')}`, ...leiste(ctx, { protokoll: s.pruefen }),
    kopf: seitenKopf({
      symbol: 'statistik', titel: t('Statistics'),
      unterzeile: `${datenSeit ? t('Data since {datum}', { datum: datum(datenSeit) }) : t('since {datum}', { datum: datum(s.zeitraum.von) })} · ${t('Target {h} print hours per printer and day', { h: betriebsstunden })}`,
      aktionen: zeitraumWahl(tage),
    }),
  });
}

// Kachel für ein Dashboard
function kachelDaten(ctx, { jetzt = Date.now() } = {}) {
  const liste = ctx.manager.liste();
  const s = berechnen(ctx.db, { tage: 1, jetzt, betriebsstunden: Number(einstellung(ctx.db, 'betriebsstunden', '20')) || 20 });
  const druckt = liste.filter((e) => e.zustand.status === 'druckt').length;
  const zeilen = [
    tn(druckt, '{n} of {gesamt} printers is printing', '{n} of {gesamt} printers are printing', { gesamt: liste.length }),
    t('Today: {h} print hours, {teile}', { h: zahl(s.druckstunden, 1), teile: tn(s.teileGesamt, '{n} part', '{n} parts', { n: zahl(s.teileGesamt) }) }),
  ];
  const hinweise = [];
  for (const e of liste) {
    if (e.ampel === 'rot') hinweise.push(`${e.drucker.name}: ${e.zustand.online ? t('Error') : t('offline')}`);
    else if (e.zustand.status === 'fertig') hinweise.push(`${e.drucker.name}: ${t('Clear plate')}`);
  }
  const filament = ctx.dienste.filament && typeof ctx.dienste.filament.warnungen === 'function'
    ? ctx.dienste.filament.warnungen() : [];
  for (const w of filament) hinweise.push(typeof w === 'string' ? w : w.text || String(w));
  let ampel = gesamtAmpel(liste.map((e) => e.ampel));
  if (ampel === 'gruen' && filament.length) ampel = 'gelb';
  return { titel: t('Print farm'), ampel, zeilen, hinweise };
}

function routen(app, ctx) {
  app.get('/statistik', (req, res) => {
    const tage = ZEITRAEUME.includes(Number(req.query.tage)) ? Number(req.query.tage) : 30;
    res.send(seiteStatistik(ctx, tage));
  });
  app.get('/api/statistik.json', (req, res) => {
    const tage = Math.min(365, Math.max(1, parseInt(req.query.tage, 10) || 30));
    res.json(berechnen(ctx.db, { tage, betriebsstunden: Number(einstellung(ctx.db, 'betriebsstunden', '20')) || 20, ohneLive: ohneLive(ctx) }));
  });
  app.get('/api/kachel', (req, res) => res.json(kachelDaten(ctx)));
}

module.exports = { routen, seiteStatistik, kachelDaten };
