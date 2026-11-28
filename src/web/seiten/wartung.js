// ============================================================
//  WARTUNG (/wartung) – Wartungsprogramm nach Druckstunden (Dienst wartung, Rechnung src/wartung/programm.js).
//    Streifen      fällig · bald fällig · Drucker in Ordnung · Druckstunden aller Drucker
//    Jetzt fällig  nach Aufgabe gebündelt – eine Runde durch die Farm: Anleitung einmal, je Drucker ein Knopf
//                  (Name + Stand, ein Klick = erledigt), ab zwei Druckern „Alle n erledigt". Danach, was die
//                  Drucker selbst an Wartung melden – nur der Text, keine Codes. Zahl = Abzeichen WARTUNG.
//    Bald fällig   ≥ 90 % oder laut Schätzung in ≤ 3 Tagen – gleich mit erledigen, ein Gang statt mehrerer
//    Drucker       je Drucker eine Karte (#w-<id>, Ziel der Kapsel „Wartung fällig"): gedruckte Stunden,
//                  Schnitt je Tag, „Als Nächstes“, jede Aufgabe mit Balken, „n fällige erledigt"; eingeklappt:
//                  nachtragen (Aufgabe + Datum), Druckstunden vor HEX-FARM, die letzten Einträge mit „Zurücknehmen"
//    Programm      Aufgaben mit Intervall (Druckstunden und/oder Tage), gilt für Modelle, Verschleißteil;
//                  eingeklappt bearbeiten, „Neue Aufgabe"
//  Systemhinweise und Codes ohne Text stehen nur noch im Kasten auf der Drucker-Seite.
//  POST /wartung/erledigt (drucker, aufgabe = id | 'alle', datum? – oder ueberall=1 + aufgabe: an allen, wo fällig)
//       /wartung/zuruecknehmen (id) · /wartung/stunden-display (drucker, stunden = Gesamtzahl vom Display)
//       /wartung/aufgabe (id?, name, intervall_h, intervall_t, modelle, anleitung, verschleiss, aktiv)
// ============================================================
const { rahmen, esc } = require('../rahmen');
const { modellText, modellName } = require('../kachel');
const { seitenKopf, abschnitt, leer, pill, zusammenfassung } = require('../muster');
const { symbol } = require('../symbole');
const { leiste } = require('../abzeichen');
const { zahl, datum, datumJahr, datumZeit, tagSchluessel, tagNummer } = require('../format');
const { lokalZuMs } = require('./protokoll');
const { t, tx, th, tn } = require('../../sprache');

const STIL = `<style>
  .w-gruppe { margin:0 0 14px; padding:4px 0 4px 14px; border-left:3px solid var(--rot); }
  .w-gruppe:last-child { margin-bottom:0; }
  .w-gruppe.w-bald { border-left-color:var(--gelb); }
  .w-gruppe.w-meldet { border-left-color:var(--blau); }
  .w-gruppe-kopf { display:flex; flex-wrap:wrap; align-items:center; gap:4px 12px; }
  .w-gruppe-kopf form { margin-left:auto; }
  .w-gruppe-name { font-weight:900; font-size:16px; overflow-wrap:anywhere; }
  .w-anleitung { margin:4px 0 0; }
  .w-chips { display:flex; flex-wrap:wrap; gap:8px; margin:10px 0 0; }
  .w-chips form, .w-verlauf form, .w-karte-alle { margin:0; }
  .w-chip { gap:8px; font-weight:800; background:var(--flaeche); color:var(--text); box-shadow:inset 0 0 0 1px var(--rand-stark); }
  .w-chip:hover { background:var(--einsatz); }
  .w-chip .w-chip-wert { font-weight:400; color:var(--leise); font-variant-numeric:tabular-nums; }
  .w-chip .sym { width:16px; height:16px; }
  a.w-chip { display:inline-flex; align-items:center; min-height:40px; padding:0 14px; border-radius:10px; font-size:14px; text-decoration:none; }
  .w-karte-alle { margin-top:10px; }
  .w-raster { display:grid; grid-template-columns:repeat(auto-fill, minmax(min(340px, 100%), 1fr)); gap:16px; }
  .w-karte { background:var(--flaeche); border:1px solid var(--linie); border-radius:var(--r-karte); padding:16px; min-width:0;
             scroll-margin-top:80px; }
  .w-karte:target { box-shadow:0 0 0 2px var(--gold); }
  .w-kopf { display:flex; flex-wrap:wrap; align-items:center; gap:4px 10px; margin:0 0 10px; }
  .w-kopf .pill { margin-left:auto; }
  .w-name { font-size:18px; font-weight:900; text-decoration:none; color:var(--text); }
  .w-name:hover { text-decoration:underline; }
  .w-zahlen { display:grid; grid-template-columns:repeat(2, minmax(0, 1fr)); gap:8px; margin:0 0 10px; }
  .w-naechste { margin:0 0 8px; font-size:13px; color:var(--leise); }
  .w-naechste b { color:var(--text); }
  .w-zahlen > div { background:var(--einsatz); border-radius:10px; padding:8px 10px; min-width:0; }
  .w-zahlen b { display:block; font-size:17px; font-weight:900; font-variant-numeric:tabular-nums; overflow-wrap:anywhere; }
  .w-zahlen span { display:block; font-size:12px; color:var(--leise); }
  .w-aufgaben { list-style:none; margin:0; padding:0; }
  .w-a { display:grid; grid-template-columns:minmax(0, 1fr) auto; align-items:center; gap:3px 12px; padding:7px 0;
         border-bottom:1px solid var(--rand); font-size:14px; }
  .w-a:last-child { border-bottom:none; }
  .w-a-name { font-weight:700; overflow-wrap:anywhere; }
  .w-a-wert { text-align:right; font-weight:800; font-variant-numeric:tabular-nums; white-space:nowrap; }
  .w-a-balken { height:6px; border-radius:3px; background:var(--balken); overflow:hidden; }
  .w-a-balken > i { display:block; height:100%; border-radius:3px; background:var(--gruen); }
  .w-a-rest { text-align:right; font-size:12px; color:var(--leise); white-space:nowrap; }
  .w-a.z-bald .w-a-balken > i { background:var(--gelb); }
  .w-a.z-faellig .w-a-balken > i { background:var(--rot); }
  .w-a.z-bald .w-a-rest { color:var(--ton-warn-text); font-weight:800; }
  .w-a.z-faellig .w-a-rest { color:var(--ton-fehler-text); font-weight:800; }
  .w-a.z-ohne .w-a-name, .w-a.z-ohne .w-a-wert { color:var(--leise); font-weight:400; }
  .w-meldet-text { margin:8px 0 0; padding:8px 10px; border-radius:8px; background:var(--ton-info); color:var(--ton-info-text); font-size:13px; }
  .w-mehr { margin-top:10px; border-top:1px solid var(--linie); }
  .w-mehr > summary { cursor:pointer; font-size:13px; font-weight:700; color:var(--leise); padding:10px 0 2px; }
  .w-form { display:flex; flex-wrap:wrap; align-items:flex-end; gap:8px 10px; margin:10px 0 0; }
  .w-form label { display:flex; flex-direction:column; gap:4px; font-size:12px; color:var(--leise); flex:1 1 150px; min-width:0; }
  .w-form select, .w-form input { width:100%; }
  .w-verlauf { list-style:none; margin:10px 0 0; padding:0; font-size:13px; }
  .w-verlauf li { display:flex; flex-wrap:wrap; align-items:center; justify-content:space-between; gap:6px 10px; padding:4px 0;
                  border-bottom:1px solid var(--rand); }
  .w-verlauf li:last-child { border-bottom:none; }
  .w-buch { margin:8px 0 0; }
  .w-buch a { display:inline-flex; align-items:center; gap:6px; min-height:32px; font-weight:700; }
  .w-buch .sym { width:16px; height:16px; }
  .w-prog { border-bottom:1px solid var(--linie); }
  .w-prog:last-of-type { border-bottom:none; }
  .w-prog > summary { display:flex; flex-wrap:wrap; align-items:baseline; gap:2px 14px; padding:10px 0; cursor:pointer; }
  .w-prog-name { font-weight:800; flex:1 1 220px; min-width:0; overflow-wrap:anywhere; }
  .w-prog.aus .w-prog-name { color:var(--leise); text-decoration:line-through; }
  .w-prog-form { display:grid; grid-template-columns:repeat(auto-fill, minmax(min(170px, 100%), 1fr)); gap:10px 14px; padding:2px 0 14px;
                 align-items:end; }
  .w-prog-form label { display:flex; flex-direction:column; gap:4px; font-size:13px; color:var(--leise); min-width:0; }
  .w-prog-form label.haken { flex-direction:row; align-items:center; gap:8px; color:var(--text); min-height:44px; }
  .w-prog-form .ganz { grid-column:1 / -1; }
  .w-prog-form input:not([type=checkbox]) { width:100%; }
  .w-neu { margin-top:6px; }
  .w-neu > summary { cursor:pointer; font-weight:800; padding:10px 0; }
</style>`;

const tage = (n) => tn(n, '{n} day', '{n} days', { n: zahl(n) });
const intervallText = (h, tg) => [h ? `${zahl(h)} h` : '', tg ? tage(tg) : ''].filter(Boolean).join(` ${t('or')} `);
const modelleText = (modelle) => {
  const l = String(modelle || '').split(',').map((m) => m.trim()).filter(Boolean);
  return l.length ? l.map(modellName).join(', ') : t('all models');
};

// geschätzter Termin: „heute", „morgen", „ca. 12.11." (anderes Jahr: „ca. 12.11.2027")
function terminText(ms, jetzt) {
  if (ms == null || !Number.isFinite(ms)) return '';
  const bis = tagNummer(ms) - tagNummer(jetzt);
  if (bis <= 0) return t('today');
  if (bis === 1) return t('tomorrow');
  return t('about {datum}', { datum: tagSchluessel(ms).slice(0, 4) === tagSchluessel(jetzt).slice(0, 4) ? datum(ms) : datumJahr(ms) });
}

// ab wann gezählt wird – für Zeilen und Titel
function abText(s) {
  if (s.art === 'erledigt') return t('since the maintenance on {datum}', { datum: datumJahr(s.ab) });
  if (s.art === 'neu') return t('since new (all print hours)');
  if (s.art === 'live') return t('since the first data on {datum}', { datum: datumJahr(s.ab) });
  return t('since the schedule started {datum}', { datum: datumJahr(s.ab) });
}

// gezählt nach dem Intervall, das weiter ist: „158 h" bzw. „31 Tage"
// abgerundet: „149 / 150 h" ist noch nicht fällig, „150 / 150 h" schon
const gezaehltText = (s) => (s.nach === 'tage' ? tage(Math.floor(s.seitT)) : `${zahl(Math.floor(s.seitH))} h`);

// „158 h seit … · alle 150 h oder 30 Tage"
const standText = (s) => `${gezaehltText(s)} ${abText(s)} · ${t('every {intervall}', { intervall: intervallText(s.intervallH, s.intervallT) })}`;

// „noch 22 h" bzw. „noch 4 Tage"
const restText = (s) => (s.nach === 'tage'
  ? (s.restT != null ? t('{dauer} left', { dauer: tage(Math.max(0, Math.ceil(s.restT))) }) : '')
  : (s.restH != null ? t('{dauer} left', { dauer: `${zahl(Math.max(0, Math.ceil(s.restH)))} h` }) : ''));

// Erinnerungen, die der Drucker selbst meldet (nur online, je Code eine) – nur der Text
function erinnerungen(e) {
  const z = (e && e.zustand) || {};
  if (!z.online) return [];
  const je = new Map();
  for (const f of z.fehler || []) {
    if (f && f.art === 'wartung' && !je.has(f.code)) je.set(f.code, f.text || t('Maintenance reminder without text'));
  }
  return [...je.values()];
}

const versteckt = (name, wert) => `<input type="hidden" name="${esc(name)}" value="${esc(wert)}">`;

// [{ d, a }] → je Aufgabe eine Gruppe, in der Reihenfolge des Programms: [{ aufgabe, eintraege: [{ d, a }] }]
function nachAufgabe(eintraege) {
  const je = new Map();
  for (const x of eintraege) {
    if (!je.has(x.a.aufgabe.id)) je.set(x.a.aufgabe.id, { aufgabe: x.a.aufgabe, eintraege: [] });
    je.get(x.a.aufgabe.id).eintraege.push(x);
  }
  return [...je.values()].sort((p, q) => p.aufgabe.sortierung - q.aufgabe.sortierung || p.aufgabe.id - q.aufgabe.id);
}

// ein Drucker in einer Gruppe: Name + Stand, ein Klick trägt die Aufgabe für ihn als erledigt ein
function chip({ d, a }, wert, titel) {
  return `<form method="post" action="/wartung/erledigt">${versteckt('drucker', d.id)}${versteckt('aufgabe', a.aufgabe.id)}`
    + `<button class="klein w-chip" type="submit" title="${esc(titel)}" aria-label="${esc(t('{aufgabe} on {name} done', { aufgabe: a.aufgabe.name, name: d.name }))}">`
    + `<span>${esc(d.name)}</span><span class="w-chip-wert">${esc(wert)}</span>${symbol('haken')}</button></form>`;
}

const gruppeKopf = (name, unter, aktion = '') => `<div class="w-gruppe-kopf"><b class="w-gruppe-name">${esc(name)}</b>`
  + `<span class="klein">${esc(unter)}</span>${aktion}</div>`;

// ---- Jetzt fällig: je Aufgabe eine Runde durch die Farm, dann die Meldungen der Drucker ----
// faellig: [{ d, a }] · meldet: [{ text, drucker: [d] }]
function faelligHtml(faellig, meldet) {
  if (!faellig.length && !meldet.length) return leer({ symbol: 'haken', text: t('Nothing due – all printers are maintained.') });
  const gruppen = nachAufgabe(faellig).map(({ aufgabe, eintraege }) => {
    const n = eintraege.length;
    const alle = n >= 2 ? `<form method="post" action="/wartung/erledigt">${versteckt('ueberall', '1')}${versteckt('aufgabe', aufgabe.id)}`
      + `<button class="klein haupt" type="submit" aria-label="${esc(t('{aufgabe} done on all {n} printers', { aufgabe: aufgabe.name, n }))}">`
      + `${symbol('haken')}${tx('All {n} done', { n })}</button></form>` : '';
    return `<div class="w-gruppe">${gruppeKopf(aufgabe.name, `${tn(n, '{n} printer', '{n} printers')} · ${t('every {intervall}', { intervall: intervallText(aufgabe.intervall_h, aufgabe.intervall_t) })}`, alle)}`
      + `${aufgabe.anleitung ? `<p class="klein w-anleitung">${esc(aufgabe.anleitung)}</p>` : ''}`
      + `<div class="w-chips">${eintraege.map((x) => chip(x, gezaehltText(x.a), standText(x.a))).join('')}</div></div>`;
  });
  const meldungen = meldet.map(({ text, drucker }) => `<div class="w-gruppe w-meldet">`
    + `${gruppeKopf(text, t('reported by the printer itself – confirm on the printer after the maintenance'))}`
    + `<div class="w-chips">${drucker.map((d) => `<a class="w-chip" href="#w-${esc(d.id)}">${esc(d.name)}</a>`).join('')}</div></div>`);
  return [...gruppen, ...meldungen].join('');
}

// ---- Bald fällig: wie oben, je Drucker der geschätzte Termin ----
function baldHtml(bald, jetzt) {
  return nachAufgabe(bald).map(({ aufgabe, eintraege }) => `<div class="w-gruppe w-bald">`
    + `${gruppeKopf(aufgabe.name, `${tn(eintraege.length, '{n} printer', '{n} printers')} · ${t('every {intervall}', { intervall: intervallText(aufgabe.intervall_h, aufgabe.intervall_t) })}`)}`
    + `<div class="w-chips">${eintraege.map((x) => chip(x, terminText(x.a.faelligUm, jetzt) || restText(x.a),
      [restText(x.a), standText(x.a)].filter(Boolean).join(' · '))).join('')}</div></div>`).join('');
}

// ---- Drucker-Karte ----
function aufgabeZeile(a, jetzt) {
  // ruht (Tage zählen nicht, der Drucker hat nicht gedruckt): keine Tage zeigen, die nach „überfällig" aussehen
  const wert = a.zustand === 'ohne' || (a.ruht && a.nach === 'tage') ? '–'
    : a.nach === 'tage' ? `${zahl(Math.floor(a.seitT))} / ${tage(a.intervallT)}`
      : `${zahl(Math.floor(a.seitH))} / ${zahl(a.intervallH)} h`;
  let rest;
  if (a.zustand === 'faellig') rest = t('due');
  else if (a.zustand === 'ohne') rest = t('no live data');
  else if (a.faelligUm != null) rest = terminText(a.faelligUm, jetzt);
  else rest = t('not printing');
  const breite = a.anteil == null ? 0 : Math.max(0, Math.min(100, Math.round(a.anteil * 100)));
  const titel = [a.aufgabe.anleitung, t('Counts {ab}.', { ab: abText(a) })].filter(Boolean).join(' ');
  return `<li class="w-a z-${esc(a.zustand)}" title="${esc(titel)}"><span class="w-a-name">${esc(a.aufgabe.name)}</span>`
    + `<span class="w-a-wert">${esc(wert)}</span>`
    + `<span class="w-a-balken" role="img" aria-label="${esc(t('{n} % of the interval', { n: breite }))}"><i style="width:${breite}%"></i></span>`
    + `<span class="w-a-rest">${esc(rest)}</span></li>`;
}

function karteHtml(e, s, { meldet, verlauf, jetzt }) {
  const d = e.drucker;
  if (!s) {
    return `<article class="w-karte" id="w-${esc(d.id)}"><div class="w-kopf"><a class="w-name" href="/drucker/${esc(encodeURIComponent(d.id))}">`
      + `${esc(d.name)}</a></div><p class="klein">${tx('No figures yet – reload in a moment.')}</p></article>`;
  }
  const faellig = s.faellig + meldet.length;
  const kapsel = faellig ? pill({ ton: 'warn', symbol: 'schraubenschluessel', text: t('{n} due', { n: faellig }) })
    : s.bald ? pill({ ton: 'info', symbol: 'uhr', text: t('{n} soon', { n: s.bald }) })
      : pill({ ton: 'ok', symbol: 'haken', text: t('all fine') });
  const zahlen = `<div class="w-zahlen">`
    + `<div><b>${s.ohneLive && !s.vorherH ? '–' : `${esc(zahl(s.gesamtH))} h`}</b><span>${tx('printed')}${s.vorherH
      ? ` (${tx('{h} h before HEX-FARM', { h: zahl(s.vorherH, s.vorherH % 1 ? 1 : 0) })})` : ''}</span></div>`
    + `<div><b>${s.proTagH == null ? '–' : `${esc(zahl(s.proTagH, s.proTagH < 10 && s.proTagH > 0 ? 1 : 0))} h`}</b><span>${tx('per day (14-day average)')}</span></div></div>`
    + `${s.naechste ? `<p class="w-naechste">${th('Next: {aufgabe}', { aufgabe: `<b>${esc(s.naechste.aufgabe.name)}</b>` })} · ${esc(terminText(s.naechste.faelligUm, jetzt))}</p>` : ''}`;
  const aufgaben = s.aufgaben.length ? `<ul class="w-aufgaben">${s.aufgaben.map((a) => aufgabeZeile(a, jetzt)).join('')}</ul>`
    : `<p class="klein">${tx('There is no task in the schedule for this model.')}</p>`;
  // Drucker für Drucker: alles Fällige an diesem Drucker auf einmal
  const alle = s.faellig ? `<form method="post" action="/wartung/erledigt" class="w-karte-alle">${versteckt('drucker', d.id)}`
    + `${versteckt('aufgabe', 'alle')}<button class="klein haupt" type="submit" aria-label="${esc(t('All due maintenance on {name} done', { name: d.name }))}">`
    + `${symbol('haken')}${s.faellig === 1 ? tx('Due one done') : tx('{n} due ones done', { n: s.faellig })}</button></form>` : '';
  const heute = tagSchluessel(jetzt);
  // Aufgaben des Programms, danach die ohne Intervall (nur Verlauf, z. B. „Sonstiges" – was genau, in die Notiz)
  const option = (a) => `<option value="${esc(a.id)}">${esc(a.name)}</option>`;
  const nurVerlauf = s.nurVerlauf || [];
  const auswahl = s.aufgaben.map((a) => option(a.aufgabe)).join('')
    + (nurVerlauf.length ? `<optgroup label="${esc(t('history only'))}">${nurVerlauf.map(option).join('')}</optgroup>` : '');
  const eintragen = s.aufgaben.length || nurVerlauf.length ? `<form method="post" action="/wartung/erledigt" class="w-form">${versteckt('drucker', d.id)}`
    + `<label>${tx('Task')}<select name="aufgabe">${auswahl}</select></label>`
    + `${versteckt('heute', heute)}<label>${tx('Done on')}<input type="date" name="datum" value="${esc(heute)}" max="${esc(heute)}" required></label>`
    + `<label>${tx('Note')}<input name="notiz" maxlength="200" placeholder="${esc(t('e.g. nozzle 0.4 hardened'))}"></label>`
    + `<button class="klein haupt" type="submit">${tx('Enter')}</button></form>` : '';
  // Gesamtzahl vom Display: schon übernommen → vorbelegt mit dem heutigen Stand (zum Vergleich mit dem Display)
  const vorher = `<form method="post" action="/wartung/stunden-display" class="w-form">${versteckt('drucker', d.id)}`
    + `<label>${tx('Print hours on the display')}<input name="stunden" value="${esc(s.vorherH ? String(Math.round(s.gesamtH)) : '')}"`
    + ` inputmode="decimal" placeholder="${esc(t('e.g. 1234'))}"></label><button class="klein zweit" type="submit">${tx('Take over')}</button></form>`
    + `<p class="klein">${tx('The total print time the printer shows itself (Bambu: Settings → Device). HEX-FARM subtracts what it has already counted itself and keeps counting from there – nothing twice.')}</p>`;
  const eintraege = verlauf.length ? `<ul class="w-verlauf">${verlauf.map((v) => `<li><span>${esc(datumJahr(v.zeit))} · ${esc(v.name)}`
    + `${v.notiz ? ` – ${esc(v.notiz)}` : ''}</span><form method="post" action="/wartung/zuruecknehmen">${versteckt('id', v.id)}`
    + `<button class="klein zweit" type="submit" aria-label="${esc(t('Undo {name} from {datum}', { name: v.name, datum: datumJahr(v.zeit) }))}">${tx('Undo')}</button>`
    + '</form></li>').join('')}</ul>` : '';
  const buchLink = `<p class="w-buch"><a href="/wartung/buch/${esc(encodeURIComponent(d.id))}">${symbol('protokoll')}${tx('Maintenance log: all entries')}</a></p>`;
  return `<article class="w-karte" id="w-${esc(d.id)}"><div class="w-kopf">`
    + `<a class="w-name" href="/drucker/${esc(encodeURIComponent(d.id))}">${esc(d.name)}</a>`
    + `<span class="klein">${esc(modellText(d))}</span>${kapsel}</div>${zahlen}${aufgaben}${alle}`
    + `${meldet.length ? `<p class="w-meldet-text">${th('The printer reports itself: {texte}', { texte: esc([...new Set(meldet)].join(' · ')) })}</p>` : ''}`
    + `<details class="w-mehr"><summary>${tx('Add entries and history')}</summary>${eintragen}${vorher}${eintraege}${buchLink}`
    + `<p class="klein">${tx('Add what has already been done – from then on the task counts anew. Replaced or repaired out of turn: “Other” with a note. Without an entry a task counts from the start of the schedule, belts and nozzle from new: enter the print hours on the display for that.')}</p></details></article>`;
}

// ---- Programm ----
function programmFormular(a = null) {
  const w = (feld) => (a && a[feld] != null ? a[feld] : '');
  const kreuz = (name, an, text) => `<label class="haken"><input type="checkbox" name="${name}" value="1"${an ? ' checked' : ''}>${esc(text)}</label>`;
  return `<form method="post" action="/wartung/aufgabe" class="w-prog-form">${a ? versteckt('id', a.id) : ''}`
    + `<label class="ganz">${tx('Task')}<input name="name" value="${esc(w('name'))}" maxlength="60" required></label>`
    + `<label>${tx('Every … print hours')}<input name="intervall_h" value="${esc(w('intervall_h'))}" inputmode="numeric" placeholder="${esc(t('empty = none'))}"></label>`
    + `<label>${tx('or every … days')}<input name="intervall_t" value="${esc(w('intervall_t'))}" inputmode="numeric" placeholder="${esc(t('empty = none'))}"></label>`
    + `<label>${tx('Applies to models')}<input name="modelle" value="${esc(w('modelle'))}" placeholder="${esc(t('empty = all, e.g. P2S, A1'))}"></label>`
    + `<label class="ganz">${tx('Instructions')}<input name="anleitung" value="${esc(w('anleitung'))}" maxlength="300"></label>`
    + `${kreuz('verschleiss', a ? a.verschleiss : false, t('Wear part – counts from new'))}`
    + `${kreuz('aktiv', a ? a.aktiv : true, t('Active'))}`
    + `<div><button class="klein haupt" type="submit">${a ? tx('Save') : tx('Add task')}</button></div></form>`;
}

function programmHtml(aufgaben) {
  const intervall = (a) => (a.intervall_h || a.intervall_t ? t('every {intervall}', { intervall: intervallText(a.intervall_h, a.intervall_t) }) : t('history only – never due'));
  const zeilen = aufgaben.map((a) => `<details class="w-prog${a.aktiv ? '' : ' aus'}"><summary>`
    + `<span class="w-prog-name">${esc(a.name)}</span>`
    + `<span class="klein">${esc(intervall(a))} · ${esc(modelleText(a.modelle))}`
    + `${a.verschleiss ? ` · ${t('wear part')}` : ''}${a.aktiv ? '' : ` · ${t('off')}`}</span></summary>${programmFormular(a)}</details>`).join('');
  return `${zeilen}<details class="w-neu"><summary>${symbol('plus')} ${tx('New task')}</summary>${programmFormular()}</details>`
    + `<p class="klein">${tx('Due is whatever is reached first: the print hours or the days. Days only count if the printer has printed since then – a printer that is switched off reports nothing. Print hours are the time in the status “printing”. Both intervals empty: the task is only in the history (repairs, replacement out of turn).')}</p>`
    + `<p class="klein">${tx('Starting values after Bambu Lab: clean and lubricate the X/Y axes every 2 months, the Z axis every 4 months, check the belts monthly – at 1 to 5 print hours a day. HEX-FARM converts this into print hours with 5 h a day (150, 300, 600 h), so tasks fall due together. Replacing nozzle and belts are guide values without manufacturer figures: replace earlier if the check shows wear.')}</p>`;
}

function seiteWartung(ctx = {}, { meldung = '', fehler = '', jetzt = Date.now() } = {}) {
  const liste = ctx.manager ? ctx.manager.liste() : [];
  const w = ctx.dienste && ctx.dienste.wartung;
  let stand = null;
  if (w) {
    try {
      stand = w.stand(jetzt);
      // neuer Drucker seit der letzten Rechnung → einmal neu rechnen
      if (liste.some((e) => !stand.je.has(e.drucker.id))) {
        w.leeren();
        stand = w.stand(jetzt);
      }
    } catch (e) {
      stand = null; // die Seite zeigt dann nur, was die Drucker selbst melden
    }
  }
  const je = (stand && stand.je) || new Map();

  const faellig = []; // [{ d, a }] in der Reihenfolge der Drucker
  const bald = [];
  const meldet = new Map(); // Text → [d] – dieselbe Erinnerung an mehreren Druckern steht einmal da
  let meldungen = 0; // je Drucker und Code eine – wie das Abzeichen
  let ok = 0;
  let stundenSumme = 0;
  for (const e of liste) {
    const s = je.get(e.drucker.id) || null;
    const texte = erinnerungen(e);
    meldungen += texte.length;
    for (const tl of texte) {
      if (!meldet.has(tl)) meldet.set(tl, []);
      if (!meldet.get(tl).includes(e.drucker)) meldet.get(tl).push(e.drucker);
    }
    const hier = s ? s.aufgaben.filter((a) => a.zustand === 'faellig') : [];
    for (const a of hier) faellig.push({ d: e.drucker, a });
    // in Ordnung wie auf der Karte: nichts fällig, nichts bald, keine Meldung
    if (!hier.length && !texte.length && !(s && s.bald)) ok += 1;
    if (s) {
      stundenSumme += s.gesamtH;
      for (const a of s.aufgaben) if (a.zustand === 'bald') bald.push({ d: e.drucker, a });
    }
  }
  // je Aufgabe: was zuerst kommt, zuerst
  bald.sort((x, y) => (x.a.faelligUm ?? Infinity) - (y.a.faelligUm ?? Infinity) || y.a.anteil - x.a.anteil);
  const faelligZahl = faellig.length + meldungen;

  const streifen = liste.length ? zusammenfassung([
    { symbol: 'schraubenschluessel', zahl: faelligZahl, text: t('due'), ton: faelligZahl ? 'warn' : 'ok', href: '#faellig' },
    { symbol: 'uhr', zahl: bald.length, text: t('due soon'), href: bald.length ? '#bald' : '' },
    { symbol: 'haken', zahl: ok, text: t('printers fine'), ton: 'ok' },
    stand ? { symbol: 'drucker', zahl: `${zahl(stundenSumme)} h`, text: t('printed (all printers)') } : null,
  ], { label: t('Maintenance at a glance') }) : '';

  const karten = stand ? abschnitt({
    titel: t('Printers'), id: 'stand',
    inhalt: liste.length ? `<div class="w-raster">${liste.map((e) => karteHtml(e, je.get(e.drucker.id) || null, {
      meldet: erinnerungen(e), verlauf: w.verlauf(e.drucker.id, 5), jetzt,
    })).join('')}</div>` : leer({ symbol: 'drucker', text: t('No printers yet.') }),
  }) : '';

  const inhalt = `${STIL}
${streifen}
${stand ? '' : `<div class="info">${tx('The maintenance schedule is not active – this only shows what the printers report themselves.')}</div>`}
${abschnitt({
    titel: t('Due now'), id: 'faellig', anzahl: faelligZahl || null, anzahlTon: 'warn',
    inhalt: faelligHtml(faellig, [...meldet].map(([text, drucker]) => ({ text, drucker }))),
  })}
${bald.length ? abschnitt({ titel: t('Due soon'), id: 'bald', anzahl: bald.length, inhalt: `<p class="klein">${tx('In the next 3 days or almost reached – do it on the same round.')}</p>`
    + baldHtml(bald, jetzt) }) : ''}
${karten}
${stand ? abschnitt({ titel: t('Maintenance schedule'), id: 'programm', anzahl: stand.aufgaben.filter((a) => a.aktiv).length, inhalt: programmHtml(stand.aufgaben) }) : ''}`;
  return rahmen('wartung', inhalt, {
    titel: `HEX-FARM · ${t('Maintenance')}`, meldung, fehler, ...leiste(ctx, { liste }),
    kopf: seitenKopf({ symbol: 'wartung', titel: t('Maintenance'), unterzeile: t('Maintenance schedule by print hours – what is due and what comes soon') }),
  });
}

// ---- Wartungsbuch (/wartung/buch/:id): alle Einträge eines Druckers mit Notiz und Druckstunden-Stand ----
function seiteBuch(ctx, id, { meldung = '', fehler = '' } = {}) {
  const w = ctx.dienste && ctx.dienste.wartung;
  const b = w ? w.buch(id) : null;
  if (!b) return null;
  const d = b.drucker;
  const stunden = (z) => (z.vorHexfarm ? `≤ ${zahl(Math.round(z.stunden))} h (${t('before HEX-FARM')})` : `${zahl(Math.round(z.stunden))} h`);
  const zeilen = b.eintraege.map((z) => `<tr><td>${esc(datumJahr(z.zeit))}</td>`
    + `<td class="l" data-label="${esc(t('Maintenance'))}"><b>${esc(z.name)}</b>${z.notiz ? `<br><span class="klein">${esc(z.notiz)}</span>` : ''}</td>`
    + `<td data-label="${esc(t('Print hours'))}">${esc(stunden(z))}</td>`
    + `<td class="l" data-label="${esc(t('Entered'))}"><span class="klein">${esc(datumZeit(z.eingetragen))}</span></td>`
    + `<td><form method="post" action="/wartung/zuruecknehmen">${versteckt('id', z.id)}${versteckt('zurueck', 'buch')}`
    + `<button class="klein zweit" type="submit" aria-label="${esc(t('Undo {name} from {datum}', { name: z.name, datum: datumJahr(z.zeit) }))}">${tx('Undo')}</button>`
    + '</form></td></tr>').join('');
  const inhalt = abschnitt({
    titel: t('Entries'), id: 'eintraege', anzahl: b.eintraege.length || null,
    inhalt: b.eintraege.length ? `<div class="breit"><table class="tabelle zeilen-handy"><thead><tr><th>${tx('Date')}</th><th class="l">${tx('Maintenance')}</th>`
      + `<th>${tx('Print hours')}</th><th class="l">${tx('Entered')}</th><th><span class="vh">${tx('Undo')}</span></th></tr></thead><tbody>${zeilen}</tbody></table></div>`
      : leer({ symbol: 'wartung', text: t('No maintenance entered yet.'), aktion: { href: `/wartung#w-${encodeURIComponent(d.id)}`, text: t('To the card') } }),
  }) + `<p class="klein">${tx('Print hours: the count on that day – hours before HEX-FARM plus what HEX-FARM had counted until then. You enter maintenance on the printer’s card in the maintenance tab (“Add entries and history”).')}</p>`;
  return rahmen('wartung', inhalt, {
    titel: `HEX-FARM · ${t('Maintenance log {name}', { name: d.name })}`, meldung, fehler, ...leiste(ctx),
    kopf: seitenKopf({
      symbol: 'wartung', titel: t('Maintenance log {name}', { name: d.name }), unterzeile: t('All entered maintenance, repairs and replaced parts'),
      zurueck: { href: `/wartung#w-${encodeURIComponent(d.id)}`, text: t('Maintenance') },
    }),
  });
}

function routen(app, ctx) {
  const dienst = () => (ctx.dienste && ctx.dienste.wartung) || null;
  const tz = () => (ctx.config && ctx.config.ZEITZONE) || 'Europe/Berlin';
  const text = (v) => (typeof v === 'string' ? v.slice(0, 300) : '');
  const zurueck = (res, m, f) => res.redirect(`/wartung?${m ? `m=${encodeURIComponent(m)}` : `f=${encodeURIComponent(f)}`}`);
  // Karten (Kapsel „Wartung fällig") und Abzeichen offener Seiten gleich neu
  const auffrischen = () => { if (ctx.sse && typeof ctx.sse.aktualisieren === 'function') ctx.sse.aktualisieren(); };

  app.get('/wartung', (req, res) => res.send(seiteWartung(ctx, { meldung: text(req.query.m), fehler: text(req.query.f) })));

  app.post('/wartung/erledigt', (req, res) => {
    const w = dienst();
    if (!w) return zurueck(res, null, t('The maintenance schedule is not active.'));
    const b = req.body || {};
    try {
      // eine Aufgabe an allen Druckern, an denen sie fällig ist (Runde durch die Farm)
      if (b.ueberall === '1') {
        const r = w.aufgabeUeberall(b.aufgabe);
        if (r.drucker.length) auffrischen();
        return zurueck(res, r.drucker.length ? t('{aufgabe} done: {drucker}.', { aufgabe: r.aufgabe, drucker: r.drucker.join(', ') }) : t('{aufgabe}: no longer due anywhere.', { aufgabe: r.aufgabe }));
      }
      // alles Fällige an einem Drucker
      if (b.aufgabe === 'alle') {
        const r = w.alleFaelligen(b.drucker);
        if (r.namen.length) auffrischen();
        return zurueck(res, r.namen.length ? t('{drucker}: {namen} done.', { drucker: r.drucker, namen: r.namen.join(', ') }) : t('{drucker}: nothing due any more.', { drucker: r.drucker }));
      }
      // ohne Datum, heute oder der Tag, an dem die Seite geladen wurde (vorbelegt – nach Mitternacht abgeschickt):
      // jetzt; ein früherer Tag: 12 Uhr an dem Tag
      let zeit = null;
      const tag = String(b.datum || '').trim();
      if (tag && tag !== tagSchluessel(Date.now()) && tag !== String(b.heute || '').trim()) {
        zeit = /^\d{4}-\d{2}-\d{2}$/.test(tag) ? lokalZuMs(`${tag}T12:00`, tz()) : null;
        if (zeit == null) throw new Error(t('The date is not valid.'));
      }
      const r = w.erledigt({ druckerId: b.drucker, aufgabeId: b.aufgabe, zeit, notiz: b.notiz });
      auffrischen();
      return zurueck(res, zeit != null ? t('Entered: {aufgabe} on {drucker} on {datum}.', { aufgabe: r.aufgabe, drucker: r.drucker, datum: datumJahr(r.zeit) })
        : t('Entered: {aufgabe} on {drucker}.', { aufgabe: r.aufgabe, drucker: r.drucker }));
    } catch (e) {
      return zurueck(res, null, e.message);
    }
  });

  // Wartungsbuch eines Druckers (Link auf der Karte)
  app.get('/wartung/buch/:id', (req, res) => {
    const html = seiteBuch(ctx, req.params.id, { meldung: text(req.query.m), fehler: text(req.query.f) });
    return html ? res.send(html) : zurueck(res, null, t('Unknown printer.'));
  });

  app.post('/wartung/zuruecknehmen', (req, res) => {
    const w = dienst();
    if (!w) return zurueck(res, null, t('The maintenance schedule is not active.'));
    const b = req.body || {};
    const r = w.zuruecknehmen(b.id);
    if (!r) return zurueck(res, null, t('This entry no longer exists.'));
    auffrischen();
    const m = t('Undone: {name} on {drucker}.', { name: r.name, drucker: r.drucker });
    // aus dem Wartungsbuch: dorthin zurück
    if (b.zurueck === 'buch') return res.redirect(`/wartung/buch/${encodeURIComponent(r.drucker_id)}?m=${encodeURIComponent(m)}`);
    return zurueck(res, m);
  });

  app.post('/wartung/stunden-display', (req, res) => {
    const w = dienst();
    if (!w) return zurueck(res, null, t('The maintenance schedule is not active.'));
    try {
      const b = req.body || {};
      const r = w.stundenLautDisplay(b.drucker, b.stunden);
      auffrischen();
      const h = (n) => `${zahl(n, n % 1 ? 1 : 0)} h`;
      if (r.weniger) {
        return zurueck(res, t('{drucker}: the display shows less than HEX-FARM has already counted ({h}) – HEX-FARM keeps its own count.', { drucker: r.drucker, h: h(Math.floor(r.gezaehlt)) }));
      }
      if (!r.vorher) return zurueck(res, t('{drucker}: no print hours before HEX-FARM – what HEX-FARM sees itself counts.', { drucker: r.drucker }));
      return zurueck(res, t('{drucker}: {h} from the display taken over – {vorher} of it before HEX-FARM.', { drucker: r.drucker, h: h(r.stunden), vorher: h(r.vorher) }));
    } catch (e) {
      return zurueck(res, null, e.message);
    }
  });

  app.post('/wartung/aufgabe', (req, res) => {
    const w = dienst();
    if (!w) return zurueck(res, null, t('The maintenance schedule is not active.'));
    try {
      const a = w.aufgabeSpeichern(req.body || {});
      auffrischen();
      return zurueck(res, a.aktiv ? t('Saved: {name}.', { name: a.name }) : t('Saved: {name} (off).', { name: a.name }));
    } catch (e) {
      return zurueck(res, null, e.message);
    }
  });
}

module.exports = { routen, seiteWartung, seiteBuch };
