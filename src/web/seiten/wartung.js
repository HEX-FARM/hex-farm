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

const plural = (n, eins, mehr) => `${zahl(n)} ${n === 1 ? eins : mehr}`;
const intervallText = (h, t) => [h ? `${zahl(h)} h` : '', t ? plural(t, 'Tag', 'Tage') : ''].filter(Boolean).join(' oder ');
const modelleText = (modelle) => {
  const l = String(modelle || '').split(',').map((m) => m.trim()).filter(Boolean);
  return l.length ? l.map(modellName).join(', ') : 'alle Modelle';
};

// geschätzter Termin: „heute", „morgen", „ca. 12.11." (anderes Jahr: „ca. 12.11.2027")
function terminText(ms, jetzt) {
  if (ms == null || !Number.isFinite(ms)) return '';
  const tage = tagNummer(ms) - tagNummer(jetzt);
  if (tage <= 0) return 'heute';
  if (tage === 1) return 'morgen';
  return `ca. ${tagSchluessel(ms).slice(0, 4) === tagSchluessel(jetzt).slice(0, 4) ? datum(ms) : datumJahr(ms)}`;
}

// ab wann gezählt wird – für Zeilen und Titel
function abText(s) {
  if (s.art === 'erledigt') return `seit der Wartung am ${datumJahr(s.ab)}`;
  if (s.art === 'neu') return 'seit neu (alle Druckstunden)';
  if (s.art === 'live') return `seit den ersten Daten am ${datumJahr(s.ab)}`;
  return `seit Programmstart ${datumJahr(s.ab)}`;
}

// gezählt nach dem Intervall, das weiter ist: „158 h" bzw. „31 Tage"
// abgerundet: „149 / 150 h" ist noch nicht fällig, „150 / 150 h" schon
const gezaehltText = (s) => (s.nach === 'tage' ? plural(Math.floor(s.seitT), 'Tag', 'Tage') : `${zahl(Math.floor(s.seitH))} h`);

// „158 h seit … · alle 150 h oder 30 Tage"
const standText = (s) => `${gezaehltText(s)} ${abText(s)} · alle ${intervallText(s.intervallH, s.intervallT)}`;

// „noch 22 h" bzw. „noch 4 Tage"
const restText = (s) => (s.nach === 'tage'
  ? (s.restT != null ? `noch ${plural(Math.max(0, Math.ceil(s.restT)), 'Tag', 'Tage')}` : '')
  : (s.restH != null ? `noch ${zahl(Math.max(0, Math.ceil(s.restH)))} h` : ''));

// Erinnerungen, die der Drucker selbst meldet (nur online, je Code eine) – nur der Text
function erinnerungen(e) {
  const z = (e && e.zustand) || {};
  if (!z.online) return [];
  const je = new Map();
  for (const f of z.fehler || []) {
    if (f && f.art === 'wartung' && !je.has(f.code)) je.set(f.code, f.text || 'Wartungserinnerung ohne Text');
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
    + `<button class="klein w-chip" type="submit" title="${esc(titel)}" aria-label="${esc(`${a.aufgabe.name} an ${d.name} erledigt`)}">`
    + `<span>${esc(d.name)}</span><span class="w-chip-wert">${esc(wert)}</span>${symbol('haken')}</button></form>`;
}

const gruppeKopf = (name, unter, aktion = '') => `<div class="w-gruppe-kopf"><b class="w-gruppe-name">${esc(name)}</b>`
  + `<span class="klein">${esc(unter)}</span>${aktion}</div>`;

// ---- Jetzt fällig: je Aufgabe eine Runde durch die Farm, dann die Meldungen der Drucker ----
// faellig: [{ d, a }] · meldet: [{ text, drucker: [d] }]
function faelligHtml(faellig, meldet) {
  if (!faellig.length && !meldet.length) return leer({ symbol: 'haken', text: 'Nichts fällig – alle Drucker sind gewartet.' });
  const gruppen = nachAufgabe(faellig).map(({ aufgabe, eintraege }) => {
    const n = eintraege.length;
    const alle = n >= 2 ? `<form method="post" action="/wartung/erledigt">${versteckt('ueberall', '1')}${versteckt('aufgabe', aufgabe.id)}`
      + `<button class="klein haupt" type="submit" aria-label="${esc(`${aufgabe.name} an allen ${n} Druckern erledigt`)}">`
      + `${symbol('haken')}Alle ${n} erledigt</button></form>` : '';
    return `<div class="w-gruppe">${gruppeKopf(aufgabe.name, `${n} Drucker · alle ${intervallText(aufgabe.intervall_h, aufgabe.intervall_t)}`, alle)}`
      + `${aufgabe.anleitung ? `<p class="klein w-anleitung">${esc(aufgabe.anleitung)}</p>` : ''}`
      + `<div class="w-chips">${eintraege.map((x) => chip(x, gezaehltText(x.a), standText(x.a))).join('')}</div></div>`;
  });
  const meldungen = meldet.map(({ text, drucker }) => `<div class="w-gruppe w-meldet">`
    + `${gruppeKopf(text, 'meldet der Drucker selbst – nach der Wartung am Drucker bestätigen')}`
    + `<div class="w-chips">${drucker.map((d) => `<a class="w-chip" href="#w-${esc(d.id)}">${esc(d.name)}</a>`).join('')}</div></div>`);
  return [...gruppen, ...meldungen].join('');
}

// ---- Bald fällig: wie oben, je Drucker der geschätzte Termin ----
function baldHtml(bald, jetzt) {
  return nachAufgabe(bald).map(({ aufgabe, eintraege }) => `<div class="w-gruppe w-bald">`
    + `${gruppeKopf(aufgabe.name, `${eintraege.length} Drucker · alle ${intervallText(aufgabe.intervall_h, aufgabe.intervall_t)}`)}`
    + `<div class="w-chips">${eintraege.map((x) => chip(x, terminText(x.a.faelligUm, jetzt) || restText(x.a),
      [restText(x.a), standText(x.a)].filter(Boolean).join(' · '))).join('')}</div></div>`).join('');
}

// ---- Drucker-Karte ----
function aufgabeZeile(a, jetzt) {
  // ruht (Tage zählen nicht, der Drucker hat nicht gedruckt): keine Tage zeigen, die nach „überfällig" aussehen
  const wert = a.zustand === 'ohne' || (a.ruht && a.nach === 'tage') ? '–'
    : a.nach === 'tage' ? `${zahl(Math.floor(a.seitT))} / ${plural(a.intervallT, 'Tag', 'Tage')}`
      : `${zahl(Math.floor(a.seitH))} / ${zahl(a.intervallH)} h`;
  let rest;
  if (a.zustand === 'faellig') rest = 'fällig';
  else if (a.zustand === 'ohne') rest = 'ohne Live-Daten';
  else if (a.faelligUm != null) rest = terminText(a.faelligUm, jetzt);
  else rest = 'druckt nicht';
  const breite = a.anteil == null ? 0 : Math.max(0, Math.min(100, Math.round(a.anteil * 100)));
  const titel = [a.aufgabe.anleitung, `Zählt ${abText(a)}.`].filter(Boolean).join(' ');
  return `<li class="w-a z-${esc(a.zustand)}" title="${esc(titel)}"><span class="w-a-name">${esc(a.aufgabe.name)}</span>`
    + `<span class="w-a-wert">${esc(wert)}</span>`
    + `<span class="w-a-balken" role="img" aria-label="${esc(`${breite} % des Intervalls`)}"><i style="width:${breite}%"></i></span>`
    + `<span class="w-a-rest">${esc(rest)}</span></li>`;
}

function karteHtml(e, s, { meldet, verlauf, jetzt }) {
  const d = e.drucker;
  if (!s) {
    return `<article class="w-karte" id="w-${esc(d.id)}"><div class="w-kopf"><a class="w-name" href="/drucker/${esc(encodeURIComponent(d.id))}">`
      + `${esc(d.name)}</a></div><p class="klein">Noch keine Zahlen – gleich noch einmal laden.</p></article>`;
  }
  const faellig = s.faellig + meldet.length;
  const kapsel = faellig ? pill({ ton: 'warn', symbol: 'schraubenschluessel', text: `${faellig} fällig` })
    : s.bald ? pill({ ton: 'info', symbol: 'uhr', text: `${s.bald} bald` })
      : pill({ ton: 'ok', symbol: 'haken', text: 'in Ordnung' });
  const zahlen = `<div class="w-zahlen">`
    + `<div><b>${s.ohneLive && !s.vorherH ? '–' : `${esc(zahl(s.gesamtH))} h`}</b><span>gedruckt${s.vorherH
      ? ` (${esc(zahl(s.vorherH, s.vorherH % 1 ? 1 : 0))} h vor HEX-FARM)` : ''}</span></div>`
    + `<div><b>${s.proTagH == null ? '–' : `${esc(zahl(s.proTagH, s.proTagH < 10 && s.proTagH > 0 ? 1 : 0))} h`}</b><span>am Tag (Schnitt 14 Tage)</span></div></div>`
    + `${s.naechste ? `<p class="w-naechste">Als Nächstes: <b>${esc(s.naechste.aufgabe.name)}</b> · ${esc(terminText(s.naechste.faelligUm, jetzt))}</p>` : ''}`;
  const aufgaben = s.aufgaben.length ? `<ul class="w-aufgaben">${s.aufgaben.map((a) => aufgabeZeile(a, jetzt)).join('')}</ul>`
    : '<p class="klein">Für dieses Modell steht keine Aufgabe im Programm.</p>';
  // Drucker für Drucker: alles Fällige an diesem Drucker auf einmal
  const alle = s.faellig ? `<form method="post" action="/wartung/erledigt" class="w-karte-alle">${versteckt('drucker', d.id)}`
    + `${versteckt('aufgabe', 'alle')}<button class="klein haupt" type="submit" aria-label="${esc(`Alle fälligen Wartungen an ${d.name} erledigt`)}">`
    + `${symbol('haken')}${s.faellig === 1 ? 'Fällige erledigt' : `${s.faellig} fällige erledigt`}</button></form>` : '';
  const heute = tagSchluessel(jetzt);
  // Aufgaben des Programms, danach die ohne Intervall (nur Verlauf, z. B. „Sonstiges" – was genau, in die Notiz)
  const option = (a) => `<option value="${esc(a.id)}">${esc(a.name)}</option>`;
  const nurVerlauf = s.nurVerlauf || [];
  const auswahl = s.aufgaben.map((a) => option(a.aufgabe)).join('')
    + (nurVerlauf.length ? `<optgroup label="nur Verlauf">${nurVerlauf.map(option).join('')}</optgroup>` : '');
  const eintragen = s.aufgaben.length || nurVerlauf.length ? `<form method="post" action="/wartung/erledigt" class="w-form">${versteckt('drucker', d.id)}`
    + `<label>Aufgabe<select name="aufgabe">${auswahl}</select></label>`
    + `${versteckt('heute', heute)}<label>Erledigt am<input type="date" name="datum" value="${esc(heute)}" max="${esc(heute)}" required></label>`
    + '<label>Notiz<input name="notiz" maxlength="200" placeholder="z. B. Düse 0,4 gehärtet"></label>'
    + '<button class="klein haupt" type="submit">Eintragen</button></form>' : '';
  // Gesamtzahl vom Display: schon übernommen → vorbelegt mit dem heutigen Stand (zum Vergleich mit dem Display)
  const vorher = `<form method="post" action="/wartung/stunden-display" class="w-form">${versteckt('drucker', d.id)}`
    + `<label>Druckstunden laut Display<input name="stunden" value="${esc(s.vorherH ? String(Math.round(s.gesamtH)) : '')}"`
    + ' inputmode="decimal" placeholder="z. B. 1234"></label><button class="klein zweit" type="submit">Übernehmen</button></form>'
    + '<p class="klein">Die Gesamt-Druckzeit, die der Drucker selbst anzeigt (Bambu: Einstellungen → Gerät). HEX-FARM rechnet heraus,'
    + ' was es schon selbst gezählt hat, und zählt ab dann weiter – nichts doppelt.</p>';
  const eintraege = verlauf.length ? `<ul class="w-verlauf">${verlauf.map((v) => `<li><span>${esc(datumJahr(v.zeit))} · ${esc(v.name)}`
    + `${v.notiz ? ` – ${esc(v.notiz)}` : ''}</span><form method="post" action="/wartung/zuruecknehmen">${versteckt('id', v.id)}`
    + `<button class="klein zweit" type="submit" aria-label="${esc(`${v.name} vom ${datumJahr(v.zeit)} zurücknehmen`)}">Zurücknehmen</button>`
    + '</form></li>').join('')}</ul>` : '';
  const buchLink = `<p class="w-buch"><a href="/wartung/buch/${esc(encodeURIComponent(d.id))}">${symbol('protokoll')}Wartungsbuch: alle Einträge</a></p>`;
  return `<article class="w-karte" id="w-${esc(d.id)}"><div class="w-kopf">`
    + `<a class="w-name" href="/drucker/${esc(encodeURIComponent(d.id))}">${esc(d.name)}</a>`
    + `<span class="klein">${esc(modellText(d))}</span>${kapsel}</div>${zahlen}${aufgaben}${alle}`
    + `${meldet.length ? `<p class="w-meldet-text">Der Drucker meldet selbst: ${esc([...new Set(meldet)].join(' · '))}</p>` : ''}`
    + `<details class="w-mehr"><summary>Nachtragen und Verlauf</summary>${eintragen}${vorher}${eintraege}${buchLink}`
    + '<p class="klein">Nachtragen, was schon gemacht ist – ab dann zählt die Aufgabe neu. Außer der Reihe getauscht oder repariert:'
    + ' „Sonstiges“ mit Notiz. Ohne Eintrag zählt eine Aufgabe ab Programmstart, Riemen und Düse ab neu: dafür die Druckstunden'
    + ' laut Display eintragen.</p></details></article>';
}

// ---- Programm ----
function programmFormular(a = null) {
  const w = (feld) => (a && a[feld] != null ? a[feld] : '');
  const kreuz = (name, an, text) => `<label class="haken"><input type="checkbox" name="${name}" value="1"${an ? ' checked' : ''}>${esc(text)}</label>`;
  return `<form method="post" action="/wartung/aufgabe" class="w-prog-form">${a ? versteckt('id', a.id) : ''}`
    + `<label class="ganz">Aufgabe<input name="name" value="${esc(w('name'))}" maxlength="60" required></label>`
    + `<label>Alle … Druckstunden<input name="intervall_h" value="${esc(w('intervall_h'))}" inputmode="numeric" placeholder="leer = ohne"></label>`
    + `<label>oder alle … Tage<input name="intervall_t" value="${esc(w('intervall_t'))}" inputmode="numeric" placeholder="leer = ohne"></label>`
    + `<label>Gilt für Modelle<input name="modelle" value="${esc(w('modelle'))}" placeholder="leer = alle, z. B. P2S, A1"></label>`
    + `<label class="ganz">Anleitung<input name="anleitung" value="${esc(w('anleitung'))}" maxlength="300"></label>`
    + `${kreuz('verschleiss', a ? a.verschleiss : false, 'Verschleißteil – zählt ab neu')}`
    + `${kreuz('aktiv', a ? a.aktiv : true, 'Aktiv')}`
    + `<div><button class="klein haupt" type="submit">${a ? 'Speichern' : 'Aufgabe anlegen'}</button></div></form>`;
}

function programmHtml(aufgaben) {
  const intervall = (a) => (a.intervall_h || a.intervall_t ? `alle ${intervallText(a.intervall_h, a.intervall_t)}` : 'nur Verlauf – wird nie fällig');
  const zeilen = aufgaben.map((a) => `<details class="w-prog${a.aktiv ? '' : ' aus'}"><summary>`
    + `<span class="w-prog-name">${esc(a.name)}</span>`
    + `<span class="klein">${esc(intervall(a))} · ${esc(modelleText(a.modelle))}`
    + `${a.verschleiss ? ' · Verschleißteil' : ''}${a.aktiv ? '' : ' · aus'}</span></summary>${programmFormular(a)}</details>`).join('');
  return `${zeilen}<details class="w-neu"><summary>${symbol('plus')} Neue Aufgabe</summary>${programmFormular()}</details>`
    + '<p class="klein">Fällig ist, was zuerst erreicht ist: die Druckstunden oder die Tage. Tage zählen nur, wenn der Drucker'
    + ' seitdem gedruckt hat – ein abgeschalteter Drucker meldet nichts. Druckstunden sind die Zeit im Status „druckt“.'
    + ' Beide Intervalle leer: die Aufgabe steht nur im Verlauf (Reparaturen, Tausch außer der Reihe).</p>'
    + '<p class="klein">Startwerte nach Bambu Lab: X/Y-Achsen alle 2 Monate, Z-Achse alle 4 Monate reinigen und schmieren,'
    + ' Riemen monatlich prüfen – bei 1 bis 5 Druckstunden am Tag. HEX-FARM rechnet mit 5 h am Tag in Druckstunden um'
    + ' (150, 300, 600 h), so werden Aufgaben zusammen fällig. Düse und Riemen tauschen sind Richtwerte ohne Herstellerangabe:'
    + ' früher tauschen, wenn die Prüfung Verschleiß zeigt.</p>';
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
    for (const t of texte) {
      if (!meldet.has(t)) meldet.set(t, []);
      if (!meldet.get(t).includes(e.drucker)) meldet.get(t).push(e.drucker);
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
    { symbol: 'schraubenschluessel', zahl: faelligZahl, text: 'fällig', ton: faelligZahl ? 'warn' : 'ok', href: '#faellig' },
    { symbol: 'uhr', zahl: bald.length, text: 'bald fällig', href: bald.length ? '#bald' : '' },
    { symbol: 'haken', zahl: ok, text: 'Drucker in Ordnung', ton: 'ok' },
    stand ? { symbol: 'drucker', zahl: `${zahl(stundenSumme)} h`, text: 'gedruckt (alle Drucker)' } : null,
  ], { label: 'Wartung auf einen Blick' }) : '';

  const karten = stand ? abschnitt({
    titel: 'Drucker', id: 'stand',
    inhalt: liste.length ? `<div class="w-raster">${liste.map((e) => karteHtml(e, je.get(e.drucker.id) || null, {
      meldet: erinnerungen(e), verlauf: w.verlauf(e.drucker.id, 5), jetzt,
    })).join('')}</div>` : leer({ symbol: 'drucker', text: 'Noch keine Drucker.' }),
  }) : '';

  const inhalt = `${STIL}
${streifen}
${stand ? '' : '<div class="info">Das Wartungsprogramm ist nicht aktiv – hier steht nur, was die Drucker selbst melden.</div>'}
${abschnitt({
    titel: 'Jetzt fällig', id: 'faellig', anzahl: faelligZahl || null, anzahlTon: 'warn',
    inhalt: faelligHtml(faellig, [...meldet].map(([text, drucker]) => ({ text, drucker }))),
  })}
${bald.length ? abschnitt({ titel: 'Bald fällig', id: 'bald', anzahl: bald.length, inhalt: `<p class="klein">In den nächsten 3 Tagen`
    + ' oder fast erreicht – beim selben Gang gleich mit erledigen.</p>' + baldHtml(bald, jetzt) }) : ''}
${karten}
${stand ? abschnitt({ titel: 'Wartungsprogramm', id: 'programm', anzahl: stand.aufgaben.filter((a) => a.aktiv).length, inhalt: programmHtml(stand.aufgaben) }) : ''}`;
  return rahmen('wartung', inhalt, {
    titel: 'HEX-FARM · Wartung', meldung, fehler, ...leiste(ctx, { liste }),
    kopf: seitenKopf({ symbol: 'wartung', titel: 'Wartung', unterzeile: 'Wartungsprogramm nach Druckstunden – was fällig ist und was bald kommt' }),
  });
}

// ---- Wartungsbuch (/wartung/buch/:id): alle Einträge eines Druckers mit Notiz und Druckstunden-Stand ----
function seiteBuch(ctx, id, { meldung = '', fehler = '' } = {}) {
  const w = ctx.dienste && ctx.dienste.wartung;
  const b = w ? w.buch(id) : null;
  if (!b) return null;
  const d = b.drucker;
  const stunden = (z) => (z.vorHexfarm ? `≤ ${zahl(Math.round(z.stunden))} h (vor HEX-FARM)` : `${zahl(Math.round(z.stunden))} h`);
  const zeilen = b.eintraege.map((z) => `<tr><td>${esc(datumJahr(z.zeit))}</td>`
    + `<td class="l" data-label="Wartung"><b>${esc(z.name)}</b>${z.notiz ? `<br><span class="klein">${esc(z.notiz)}</span>` : ''}</td>`
    + `<td data-label="Druckstunden">${esc(stunden(z))}</td>`
    + `<td class="l" data-label="Eingetragen"><span class="klein">${esc(datumZeit(z.eingetragen))}</span></td>`
    + `<td><form method="post" action="/wartung/zuruecknehmen">${versteckt('id', z.id)}${versteckt('zurueck', 'buch')}`
    + `<button class="klein zweit" type="submit" aria-label="${esc(`${z.name} vom ${datumJahr(z.zeit)} zurücknehmen`)}">Zurücknehmen</button>`
    + '</form></td></tr>').join('');
  const inhalt = abschnitt({
    titel: 'Einträge', id: 'eintraege', anzahl: b.eintraege.length || null,
    inhalt: b.eintraege.length ? `<div class="breit"><table class="tabelle zeilen-handy"><thead><tr><th>Datum</th><th class="l">Wartung</th>`
      + `<th>Druckstunden</th><th class="l">Eingetragen</th><th><span class="vh">Zurücknehmen</span></th></tr></thead><tbody>${zeilen}</tbody></table></div>`
      : leer({ symbol: 'wartung', text: 'Noch keine Wartung eingetragen.', aktion: { href: `/wartung#w-${encodeURIComponent(d.id)}`, text: 'Zur Karte' } }),
  }) + '<p class="klein">Druckstunden: der Stand an dem Tag – Stunden vor HEX-FARM plus was HEX-FARM bis dahin gezählt hat.'
    + ' Eintragen geht auf der Karte des Druckers im Wartungs-Tab („Nachtragen und Verlauf“).</p>';
  return rahmen('wartung', inhalt, {
    titel: `HEX-FARM · Wartungsbuch ${d.name}`, meldung, fehler, ...leiste(ctx),
    kopf: seitenKopf({
      symbol: 'wartung', titel: `Wartungsbuch ${d.name}`, unterzeile: 'Alle eingetragenen Wartungen, Reparaturen und getauschten Teile',
      zurueck: { href: `/wartung#w-${encodeURIComponent(d.id)}`, text: 'Wartung' },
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
    if (!w) return zurueck(res, null, 'Das Wartungsprogramm ist nicht aktiv.');
    const b = req.body || {};
    try {
      // eine Aufgabe an allen Druckern, an denen sie fällig ist (Runde durch die Farm)
      if (b.ueberall === '1') {
        const r = w.aufgabeUeberall(b.aufgabe);
        if (r.drucker.length) auffrischen();
        return zurueck(res, r.drucker.length ? `${r.aufgabe} erledigt: ${r.drucker.join(', ')}.` : `${r.aufgabe}: nirgends mehr fällig.`);
      }
      // alles Fällige an einem Drucker
      if (b.aufgabe === 'alle') {
        const r = w.alleFaelligen(b.drucker);
        if (r.namen.length) auffrischen();
        return zurueck(res, r.namen.length ? `${r.drucker}: ${r.namen.join(', ')} erledigt.` : `${r.drucker}: nichts mehr fällig.`);
      }
      // ohne Datum, heute oder der Tag, an dem die Seite geladen wurde (vorbelegt – nach Mitternacht abgeschickt):
      // jetzt; ein früherer Tag: 12 Uhr an dem Tag
      let zeit = null;
      const tag = String(b.datum || '').trim();
      if (tag && tag !== tagSchluessel(Date.now()) && tag !== String(b.heute || '').trim()) {
        zeit = /^\d{4}-\d{2}-\d{2}$/.test(tag) ? lokalZuMs(`${tag}T12:00`, tz()) : null;
        if (zeit == null) throw new Error('Das Datum stimmt nicht.');
      }
      const r = w.erledigt({ druckerId: b.drucker, aufgabeId: b.aufgabe, zeit, notiz: b.notiz });
      auffrischen();
      return zurueck(res, `Eingetragen: ${r.aufgabe} an ${r.drucker}${zeit != null ? ` am ${datumJahr(r.zeit)}` : ''}.`);
    } catch (e) {
      return zurueck(res, null, e.message);
    }
  });

  // Wartungsbuch eines Druckers (Link auf der Karte)
  app.get('/wartung/buch/:id', (req, res) => {
    const html = seiteBuch(ctx, req.params.id, { meldung: text(req.query.m), fehler: text(req.query.f) });
    return html ? res.send(html) : zurueck(res, null, 'Unbekannter Drucker.');
  });

  app.post('/wartung/zuruecknehmen', (req, res) => {
    const w = dienst();
    if (!w) return zurueck(res, null, 'Das Wartungsprogramm ist nicht aktiv.');
    const b = req.body || {};
    const r = w.zuruecknehmen(b.id);
    if (!r) return zurueck(res, null, 'Diesen Eintrag gibt es nicht mehr.');
    auffrischen();
    const m = `Zurückgenommen: ${r.name} an ${r.drucker}.`;
    // aus dem Wartungsbuch: dorthin zurück
    if (b.zurueck === 'buch') return res.redirect(`/wartung/buch/${encodeURIComponent(r.drucker_id)}?m=${encodeURIComponent(m)}`);
    return zurueck(res, m);
  });

  app.post('/wartung/stunden-display', (req, res) => {
    const w = dienst();
    if (!w) return zurueck(res, null, 'Das Wartungsprogramm ist nicht aktiv.');
    try {
      const b = req.body || {};
      const r = w.stundenLautDisplay(b.drucker, b.stunden);
      auffrischen();
      const h = (n) => `${zahl(n, n % 1 ? 1 : 0)} h`;
      if (r.weniger) {
        return zurueck(res, `${r.drucker}: Das Display zeigt weniger, als HEX-FARM schon gezählt hat (${h(Math.floor(r.gezaehlt))})`
          + ' – es bleibt bei HEX-FARMs eigener Zählung.');
      }
      if (!r.vorher) return zurueck(res, `${r.drucker}: keine Druckstunden vor HEX-FARM – es zählt, was HEX-FARM selbst sieht.`);
      return zurueck(res, `${r.drucker}: ${h(r.stunden)} laut Display übernommen – davon ${h(r.vorher)} vor HEX-FARM.`);
    } catch (e) {
      return zurueck(res, null, e.message);
    }
  });

  app.post('/wartung/aufgabe', (req, res) => {
    const w = dienst();
    if (!w) return zurueck(res, null, 'Das Wartungsprogramm ist nicht aktiv.');
    try {
      const a = w.aufgabeSpeichern(req.body || {});
      auffrischen();
      return zurueck(res, `Gespeichert: ${a.name}${a.aktiv ? '' : ' (aus)'}.`);
    } catch (e) {
      return zurueck(res, null, e.message);
    }
  });
}

module.exports = { routen, seiteWartung, seiteBuch };
