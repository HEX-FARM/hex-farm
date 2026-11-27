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
const zeitraumWahl = (tage) => `<div class="segment zeitraum-wahl" role="group" aria-label="Zeitraum">${ZEITRAEUME.map((t) => `<a href="/statistik?tage=${t}"`
  + `${t === tage ? ' aria-current="page"' : ''}>${t} Tage</a>`).join('')}</div>`;

function tabelle(kopf, zeilen) {
  return `<details class="tabelle-ansicht"><summary>Als Tabelle</summary><div class="breit"><table class="tabelle">
    <thead><tr>${kopf.map((k, i) => `<th${i ? '' : ' class="l"'}>${esc(k)}</th>`).join('')}</tr></thead>
    <tbody>${zeilen.map((z) => `<tr>${z.map((w) => `<td>${esc(w)}</td>`).join('')}</tr>`).join('')}</tbody></table></div></details>`;
}

function seiteStatistik(ctx, tage, { jetzt = Date.now() } = {}) {
  const betriebsstunden = Number(einstellung(ctx.db, 'betriebsstunden', '20')) || 20;
  const s = berechnen(ctx.db, { tage, jetzt, betriebsstunden, ohneLive: ohneLive(ctx) });
  const soll = betriebsstunden / 24;

  // Daten erst seit … (HEX-FARM lief noch nicht den ganzen Zeitraum): die Anteile zählen ab da
  const datenSeit = s.datenSeit > s.zeitraum.von ? s.datenSeit : null;
  const abSeit = (d) => (d.seit > s.zeitraum.von ? ` (seit ${datum(d.seit)})` : '');

  const auslastung = balkenH(
    s.auslastung.map((d) => (d.live ? {
      label: d.name, wert: d.anteil24, text: `${prozent(d.anteil24)} · ${zahl(d.stunden)} h`,
      titel: `${d.name}: ${zahl(d.stunden, 1)} Druckstunden = ${prozent(d.anteil24)} von 24 h${abSeit(d)}, ${prozent(d.anteilSoll)} vom Soll`,
    } : { label: d.name, wert: 0, text: 'ohne Live-Daten', titel: `${d.name}: keine Live-Daten – zählt nicht in den Durchschnitt` })),
    { max: 1, ziel: soll, zielText: `Soll ${betriebsstunden} h/Tag`, format: prozent, beschreibung: 'Auslastung je Drucker als Anteil von 24 Stunden' },
  );

  const stundenTag = saeulen(
    s.stundenJeTag.map((t) => ({ label: t.tag.slice(8, 10) + '.' + t.tag.slice(5, 7), wert: t.stunden, titel: `${t.tag}: ${zahl(t.stunden, 1)} Druckstunden` })),
    { format: (v) => zahl(v), einheit: ' h', beschreibung: 'Druckstunden je Tag, alle Drucker' },
  );

  const teile = balkenH(
    s.teileJeTeil.slice(0, 15).map((t) => ({ label: t.teil, wert: t.stueck, text: `${zahl(t.stueck)} Stk` })),
    { format: (v) => zahl(v), beschreibung: 'Gedruckte Teile je Teil' },
  );

  const filament = saeulen(
    s.filamentJeWoche.map((w) => ({ label: w.woche.slice(5), wert: w.gramm / 1000, titel: `${w.woche}: ${gramm(w.gramm)}` })),
    { format: (v) => zahl(v, v < 10 ? 1 : 0), einheit: ' kg', beschreibung: 'Filamentverbrauch je Kalenderwoche in kg' },
  );

  const e = s.ergebnisse;
  // Kapseln wie im Protokoll (Ton + Symbol, das Wort steht immer dabei)
  const ergebnisZeile = (ton, sym, text, n) => `<tr><td>${pill({ ton, symbol: sym, text })}</td><td>${esc(zahl(n))}</td></tr>`;
  const kennzahlen = `<div class="kpi-reihe" role="group" aria-label="Statistik in Zahlen">
    ${kpiKachel({ symbol: 'uhr', ton: 'info', label: 'Druckstunden', wert: zahl(s.druckstunden), unter: `${s.druckerMitLive} Drucker` })}
    ${kpiKachel({
    symbol: 'statistik', ton: 'gold', label: 'Auslastung vom Soll', wert: prozent(s.auslastungGesamt),
    unter: s.druckerMitLive < s.auslastung.length ? `Ø über ${s.druckerMitLive} Drucker mit Live-Daten` : 'Ø über alle Drucker',
  })}
    ${kpiKachel({ symbol: 'haken', ton: 'ok', label: 'Erfolgsquote', wert: prozent(s.erfolgsquote), unter: `${zahl(e.fertig)} fertig · ${zahl(e.fehlgeschlagen)} fehlgeschlagen` })}
    ${kpiKachel({ symbol: 'paket', ton: 'neutral', label: 'Teile gedruckt', wert: zahl(s.teileGesamt), unter: `${zahl(s.jobsAnzahl)} Druck${s.jobsAnzahl === 1 ? '' : 'e'}` })}
    ${kpiKachel({ symbol: 'filament', ton: 'neutral', label: 'Filament verbraucht', wert: filamentText(s.grammGesamt), unter: 'laut Katalog/Drucker' })}
  </div>`;

  const inhalt = `
<style>${VZ_CSS}</style>${STIL}
${kennzahlen}
${s.pruefen ? `<div class="warn">${s.pruefen === 1 ? '1 Druck im Protokoll ist geschätzt und wartet' : `${s.pruefen} Drucke im Protokoll sind geschätzt und warten`} auf Bestätigung → <a href="/protokoll?pruefen=1">Protokoll</a></div>` : ''}
<div class="widgets">
${widget({
    titel: 'Auslastung je Drucker', zusatz: 'Anteil von 24 h',
    inhalt: `${auslastung}${tabelle(['Drucker', 'Druckstunden', 'von 24 h', 'vom Soll'], s.auslastung.map((d) => (d.live
      ? [d.name, zahl(d.stunden, 1), prozent(d.anteil24), prozent(d.anteilSoll)]
      : [d.name, '–', 'ohne Live-Daten', '–'])))}`,
  })}
${widget({
    titel: 'Gedruckte Teile', zusatz: 'fertige Drucke',
    inhalt: s.teileJeTeil.length ? `${teile}${tabelle(['Teil', 'Stück'], s.teileJeTeil.map((t) => [t.teil, zahl(t.stueck)]))}`
      : '<p class="leer">Noch keine fertigen Drucke mit zugeordneter Druckdatei.</p>',
  })}
${widget({
    titel: 'Druckstunden je Tag', zusatz: 'alle Drucker', breit: true,
    inhalt: `${stundenTag}${tabelle(['Tag', 'Druckstunden'], s.stundenJeTag.map((t) => [t.tag, zahl(t.stunden, 1)]))}`,
  })}
${widget({
    titel: 'Filament je Kalenderwoche', zusatz: 'kg',
    inhalt: s.filamentJeWoche.length ? filament : '<p class="leer">Noch kein Verbrauch erfasst.</p>',
  })}
${widget({
    titel: 'Ergebnisse', zusatz: 'Drucke im Zeitraum',
    inhalt: `<table class="tabelle ergebnisse"><tbody>
    ${ergebnisZeile('ok', 'haken', 'fertig', e.fertig)}
    ${ergebnisZeile('fehler', 'kreuz', 'fehlgeschlagen', e.fehlgeschlagen)}
    ${ergebnisZeile('fehler', 'kreuz', 'abgebrochen', e.abgebrochen)}
    ${ergebnisZeile('neutral', 'frage', 'unbekannt (Ende nicht beobachtet)', e.unbekannt)}
  </tbody></table>`,
  })}
${widget({
    titel: 'Druckzeit: echt gegen Katalog', zusatz: 'Minuten je Platte', breit: true,
    inhalt: s.abweichung.length ? `<div class="breit"><table class="tabelle karten-handy"><thead><tr><th>Druckdatei</th><th>Katalog min/Platte</th><th>echt Ø</th><th>Abweichung</th><th>Drucke</th></tr></thead><tbody>
    ${s.abweichung.map((a) => `<tr class="${a.prozent != null && Math.abs(a.prozent) > 0.15 ? 'pruefen' : ''}"><td>${esc(a.name)}</td>
      <td data-label="Katalog min/Platte">${esc(zahl(a.soll))}</td><td data-label="echt Ø">${esc(zahl(a.ist))}</td>`
      + `<td data-label="Abweichung">${a.prozent == null ? '–' : esc(`${a.prozent > 0 ? '+' : ''}${zahl(a.prozent * 100)} %`)}</td>`
      + `<td data-label="Drucke">${esc(zahl(a.n))}</td></tr>`).join('')}
  </tbody></table></div><p class="klein">Mehr als 15 % Abweichung ist markiert – dann im Katalog die Minuten je Platte anpassen, sonst stimmt der Druckplan nicht.</p>`
      : '<p class="leer">Noch keine fertigen Drucke mit beobachtetem Start.</p>',
  })}
</div>`;
  return rahmen('statistik', inhalt, {
    titel: 'HEX-FARM · Statistik', ...leiste(ctx, { protokoll: s.pruefen }),
    kopf: seitenKopf({
      symbol: 'statistik', titel: 'Statistik',
      unterzeile: `${datenSeit ? `Daten seit ${datum(datenSeit)}` : `seit ${datum(s.zeitraum.von)}`} · Soll ${betriebsstunden} Druckstunden je Drucker und Tag`,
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
    `${druckt} von ${liste.length} Druckern druck${druckt === 1 ? 't' : 'en'}`,
    `Heute: ${zahl(s.druckstunden, 1)} Druckstunden, ${zahl(s.teileGesamt)} Teil${s.teileGesamt === 1 ? '' : 'e'}`,
  ];
  const hinweise = [];
  for (const e of liste) {
    if (e.ampel === 'rot') hinweise.push(`${e.drucker.name}: ${e.zustand.online ? 'Fehler' : 'offline'}`);
    else if (e.zustand.status === 'fertig') hinweise.push(`${e.drucker.name}: Platte abnehmen`);
  }
  const filament = ctx.dienste.filament && typeof ctx.dienste.filament.warnungen === 'function'
    ? ctx.dienste.filament.warnungen() : [];
  for (const w of filament) hinweise.push(typeof w === 'string' ? w : w.text || String(w));
  let ampel = gesamtAmpel(liste.map((e) => e.ampel));
  if (ampel === 'gruen' && filament.length) ampel = 'gelb';
  return { titel: 'Druckfarm', ampel, zeilen, hinweise };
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
