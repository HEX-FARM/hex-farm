// ============================================================
//  FILAMENT – Materialsummen, Warnungen, Spulen, Slots je Drucker.
//  Rest = Nettogewicht + Buchungen (Verbrauch aus dem Protokoll, Nachwiegen).
//  Aufbau: Seitenkopf (goldener Knopf „Wareneingang" → #wareneingang), Kennzahlen (Bestand,
//  Verbrauch je Tag, Reichweite, Rollen in Druckern, fast leer), Warnungen, dann die Karten
//  Material, Bestellungen (offene zählen zur Reichweite, eintragen/abschließen/löschen), Rollen in den
//  Druckern (je Drucker eine Karte mit der Rollen-Zeile wie auf der Drucker-Karte), Alle Rollen und
//  Wareneingang (bucht offene Bestellungen ab).
// ============================================================
const { rahmen, esc } = require('../rahmen');
const { gramm, datum, datumJahr, tagSchluessel, zahl, gewichtKurz } = require('../format');
const bestellungen = require('../../filament/bestellungen');
const { lokalZuMs } = require('./protokoll');
const spulen = require('../../filament/spulen');
const vorgaben = require('../../vorgaben');
const { seitenKopf, kopfLink, abschnitt, kpiKachel, leer } = require('../muster');
const { leiste } = require('../abzeichen');
const { symbol, modellSymbol } = require('../symbole');
const { modellText } = require('../kachel');
const { t, txn, tx, th, tn } = require('../../sprache');

const gross = (s) => `${s.charAt(0).toUpperCase()}${s.slice(1)}`;
// Der Drucker meldet selbst „Rolle leer" (Text aus der Meldungstabelle, deutsch oder englisch)
const ROLLE_LEER = /rolle leer|spool (is )?empty|filament run ?out/i;

const STIL = `<style>
  /* rund statt eckig: ein schwarzes Quadrat sah im Dark Mode wie eine leere Checkbox aus */
  .farbe { width:16px; height:16px; border-radius:50%; display:inline-block; vertical-align:middle;
           border:1.5px solid var(--leise); margin-right:6px; flex:none; }
  .aktionen { display:flex; gap:6px; flex-wrap:wrap; justify-content:flex-end; align-items:center; }
  .aktionen form { display:flex; gap:6px; align-items:center; margin:0; }
  .aktionen select, .aktionen input { min-height:40px; padding:6px; }
  .aktionen input.brutto { width:88px; text-align:right; }
  /* Tabelle „Alle Rollen": sechs Bedienelemente je Zeile – etwas schmalere Knöpfe, damit sie neben der
     Seitenleiste meist in eine Zeile passen; Balken und Prozent im Rest bleiben zusammen */
  .aktionen button.klein { padding:0 12px; }
  td[data-label="Rest"] > div { white-space:nowrap; }
  .anlegen { display:grid; grid-template-columns:repeat(auto-fill, minmax(170px, 1fr)); gap:10px; align-items:end; }
  .anlegen label { display:flex; flex-direction:column; gap:4px; font-size:13px; color:var(--leise); }
  .anlegen input[type="color"] { width:100%; padding:4px 6px; }
  .anlegen label.haken { flex-direction:row; align-items:center; gap:8px; color:var(--text); min-height:44px; }
  /* offene Bestellungen: je Zeile Material, Menge, Daten – Knöpfe rechts */
  .bestell-liste { list-style:none; margin:0 0 6px; padding:0; }
  .bestellung { display:flex; flex-wrap:wrap; align-items:center; justify-content:space-between; gap:6px 12px; padding:10px 0;
                border-bottom:1px solid var(--rand); }
  .bestellung:last-child { border-bottom:none; }
  .b-text { display:flex; flex-direction:column; gap:2px; min-width:0; flex:1 1 260px; }
  .bestellung.ueber .b-text .klein { color:var(--ton-warn-text); }
  .balken { height:6px; background:var(--balken); border-radius:4px; overflow:hidden; width:80px; display:inline-block; vertical-align:middle; }
  .balken > i { display:block; height:100%; background:var(--gold); }
  form.tara { display:flex; gap:8px; flex-wrap:wrap; align-items:center; margin:0 0 10px; }
  form.tara select, form.tara input { min-height:40px; padding:6px; }
  form.tara input { width:130px; text-align:right; }
  details.einzeln { margin-top:10px; }
  .material-liste td:first-child { white-space:nowrap; }
  /* Rollen in den Druckern: je Drucker eine Karte – Kopf, Rollen-Zeile im Einsatz, Wechsel-Knopf unten */
  .rollen-raster { display:grid; grid-template-columns:repeat(auto-fill, minmax(min(280px, 100%), 1fr)); gap:12px; }
  .rollen-karte { display:flex; flex-direction:column; gap:10px; min-width:0; padding:14px; border:1px solid var(--linie);
                  border-radius:var(--r-karte); background:var(--flaeche); }
  .rk-kopf { display:flex; align-items:center; gap:10px; min-width:0; }
  .rk-kopf > .sym { width:26px; height:26px; flex:none; color:var(--leise); }
  .rk-text { display:flex; flex-wrap:wrap; align-items:baseline; gap:2px 8px; min-width:0; }
  .rk-name { font-size:16px; font-weight:800; text-decoration:none; overflow-wrap:anywhere; }
  .rk-name:hover { text-decoration:underline; }
  .rk-modell { font-size:13px; color:var(--leise); }
  .rollen-karte .rolle-zeile { padding:10px 12px; border-radius:var(--r-einsatz); background:var(--einsatz); }
  .rollen-karte .rz-name { white-space:normal; }
  .rz-slot { display:inline-block; margin-right:6px; padding:1px 7px; border-radius:6px; font-size:11px; font-weight:800;
             background:var(--ton-neutral); color:var(--ton-neutral-text); }
  .rz-id { font-family:ui-monospace,Menlo,monospace; font-size:12px; white-space:nowrap; }
  .rollen-karte form.wechsel { margin:0; }
  .rollen-karte form.wechsel:last-child { margin-top:auto; } /* Knopf unten – Karten einer Reihe fluchten */
  .rollen-karte form.wechsel button { width:100%; }
  @media (max-width:760px) { .rollen-karte { padding:12px; gap:8px; } }
</style>`;

const zurueck = (res, meldung, fehler = false) =>
  res.redirect(`/filament?${fehler ? 'f' : 'm'}=${encodeURIComponent(meldung)}`);

const HEX = /^#[0-9A-Fa-f]{6}$/; // Farben gehen nur geprüft ins style-Attribut
const farbFeld = (hex) => `<i class="farbe" style="background:${HEX.test(hex || '') ? hex : 'transparent'}"></i>`;
const STANDARD_SLOTS = ['ext']; // ohne AMS: eine externe Rolle je Drucker

function slotsVon(eintrag) {
  const s = (eintrag.zustand.slots || []).map((x) => x.slot).filter(Boolean);
  return s.length ? s : STANDARD_SLOTS;
}

// frei(druckerId, slot) → nur diese Plätze anbieten (Drucker ohne freien Platz entfallen)
function platzOptionen(druckerListe, aktuell, frei = null) {
  const passt = (e, slot) => !frei || frei(e.drucker.id, slot);
  return druckerListe.filter((e) => slotsVon(e).some((slot) => passt(e, slot)))
    .map((e) => `<optgroup label="${esc(e.drucker.name)}">${slotsVon(e).filter((slot) => passt(e, slot)).map((slot) => {
      const wert = `${e.drucker.id}|${slot}`;
      return `<option value="${esc(wert)}"${wert === aktuell ? ' selected' : ''}>${esc(e.drucker.name)} · ${esc(slot)}</option>`;
    }).join('')}</optgroup>`).join('');
}

// Warnungen: Material-Warnungen einzeln, viele fast leere Rollen in EINER Box
// (sonst am Handy eine Wand aus gelben Kästen)
function warnungenHtml(warnungen) {
  const box = (w) => `<div class="${w.stufe === 'rot' ? 'fehlerbox' : 'warn'}">${esc(w.text)}</div>`;
  const rollen = warnungen.filter((w) => w.art === 'spule');
  const andere = warnungen.filter((w) => w.art !== 'spule');
  if (rollen.length <= 2) return warnungen.map(box).join('');
  return `${andere.map(box).join('')}<div class="warn"><b>${tx('{n} spools almost empty', { n: rollen.length })}</b> – ${tx('get new spools ready:')}
    <ul class="klein" style="margin:6px 0 0; padding-left:18px;">${rollen.map((w) => `<li>${esc(w.text)}</li>`).join('')}</ul></div>`;
}

const spuleText = (s) => [s.material, s.marke, s.farbe].filter(Boolean).join(' ');

// Rollenwechsel-Frage an der Druckerkarte: Rest laut Buchung und welche Rolle reinkommt; Warnung
// bei viel Rest (falsche Karte?) oder laufendem Druck – neun gleiche Karten, ein falscher Tipp
// bucht Kilogramm ab und lässt sich nicht zurücknehmen. s = Rolle am Platz | null, neu = Lager-Rolle,
// laeuft = Job 'laeuft' (spulen.druckLaeuft): dann kein „Sonst erst wiegen." – wiegen() lehnt im Druck
// ab. Meldet der Drucker selbst „Rolle leer", ist die Karte richtig – nur die Buchung lag daneben.
function wechselFrage(e, s, neu, laeuft = false) {
  const name = e.drucker.name;
  const z = e.zustand || {};
  const rolleLeer = ROLLE_LEER.test(String(z.hinweis || ''));
  const druckt = ['druckt', 'vorbereiten'].includes(z.status) && !rolleLeer;
  const vorweg = druckt ? `${t('{name} is printing right now{prozent} and reports no empty spool.', { name, prozent: Number.isFinite(z.prozent) ? ` (${Math.round(z.prozent)} %)` : '' })} ` : '';
  const voll = neu.rest_g >= neu.netto_g;
  // leerer Platz: Sorte immer nennen
  const andereSorte = !s || neu.marke !== s.marke || neu.farbe !== s.farbe || neu.netto_g !== s.netto_g;
  const angaben = [
    andereSorte ? `${spuleText(neu)}, ${gramm(neu.netto_g)}` : '',
    voll ? '' : t('opened, {rest} according to bookings', { rest: gramm(Math.max(0, neu.rest_g)) }),
  ].filter(Boolean).join(' – ');
  const rein = `${voll ? t('full spool #{id}', { id: neu.id }) : t('spool #{id}', { id: neu.id })}${angaben ? ` (${angaben})` : ''}`;
  if (!s) return `${vorweg}${gross(t('Put {rolle} from storage into {name}?', { rolle: rein, name }))}`;
  const rest = Math.max(0, s.rest_g);
  const anteil = s.netto_g > 0 ? rest / s.netto_g : 0;
  if (anteil > 0.2) {
    const wieviel = `${gramm(rest)} (${Math.round(anteil * 100)} %)`;
    if (rolleLeer) {
      return t('{name} reports “spool empty” – according to bookings spool #{id} would still have {wieviel}. Book it as empty and put in {rolle}?', { name, id: s.id, wieviel, rolle: rein });
    }
    return `${vorweg}${t('Attention: spool #{id} in {name} still has {wieviel} according to bookings. Wrong printer?', { id: s.id, name, wieviel })}`
      + `${s.tara_g != null && !laeuft ? ` ${t('Otherwise weigh it first.')}` : ''} ${t('Book it as empty anyway and put in {rolle}?', { rolle: rein })}`;
  }
  return `${vorweg}${gross(t('Book spool #{id} in {name} ({rest} left according to bookings) as empty and put in {rolle}?', { id: s.id, name, rest: gramm(rest), rolle: rein }))}`;
}

// Volle, unberührte Lager-Rollen gleicher Sorte → eine Zeile (71 gleiche Zeilen machten
// die Liste unbrauchbar). Eingesetzte, angebrochene und RFID-Rollen bleiben einzeln.
// → Map spule.id → Gruppe (Array, älteste zuerst), nur Gruppen ab 2 Rollen
function lagerGruppen(aktive) {
  const sorten = new Map();
  for (const s of aktive) {
    if (s.drucker_id || s.rfid || s.rest_g !== s.netto_g) continue;
    const k = JSON.stringify([s.material, s.marke, s.farbe, s.farbe_hex, s.netto_g, s.tara_g]);
    if (!sorten.has(k)) sorten.set(k, []);
    sorten.get(k).push(s);
  }
  const zuGruppe = new Map();
  for (const g of sorten.values()) {
    if (g.length < 2) continue;
    g.sort((a, b) => (a.eingang - b.eingang) || (a.id - b.id)); // wie wechseln(): älteste zuerst
    for (const s of g) zuGruppe.set(s.id, g);
  }
  return zuGruppe;
}

// [10, 11, 12, 14] → „#10–#12, #14"
function idBereiche(ids) {
  const sortiert = [...ids].sort((a, b) => a - b);
  const teile = [];
  for (let i = 0; i < sortiert.length; i += 1) {
    let j = i;
    while (j + 1 < sortiert.length && sortiert[j + 1] === sortiert[j] + 1) j += 1;
    teile.push(j > i ? `#${sortiert[i]}–#${sortiert[j]}` : `#${sortiert[i]}`);
    i = j;
  }
  return teile.join(', ');
}

const sorteText = (tl) => `${[tl.material, tl.marke].filter(Boolean).join(' ')} ${gramm(tl.netto_g)}`;
// „5.000 g netto · Tara 1.150 g" in ganzen Gramm – in kg (1,15 kg) sähen Gruppen gleich aus,
// deren Tara sich um ein paar Gramm unterscheidet
const nettoTara = (s) => `${t('{g} g net', { g: zahl(s.netto_g) })}${s.tara_g != null ? ` · ${t('tare {g} g', { g: zahl(s.tara_g) })}` : ''}`;

function seiteFilament(ctx, { meldung = '', fehler = '' } = {}) {
  const db = ctx.db;
  const druckerListe = ctx.manager ? ctx.manager.liste() : [];
  const druckerName = new Map(druckerListe.map((e) => [e.drucker.id, e.drucker.name]));
  const summen = spulen.materialSummen(db);
  const warnungen = spulen.warnungen(db);
  const aktive = spulen.liste(db, { status: 'aktiv' });
  const leere = db.prepare("SELECT COUNT(*) AS n FROM spule WHERE status = 'leer'").get().n;
  const materialien = db.prepare('SELECT code FROM material ORDER BY code').all().map((m) => m.code);
  const aufPlatz = new Map(aktive.filter((s) => s.drucker_id).map((s) => [`${s.drucker_id}|${s.slot}`, s]));

  const { lieferzeit, puffer, grenze } = spulen.nachbestellTage(db);
  const kgText = (g) => (g == null ? '–' : `${zahl(g / 1000, 1)} kg`);
  const materialZeilen = summen.filter((m) => m.spulen || m.mindest_kg || m.bestellt_g);
  // Reichweite: der Bestand; mit offener Bestellung darunter „mit Bestellung …"
  const reichweiteZelle = (m) => (m.reichweite_tage == null ? '–' : `<b>${tx('{n} days', { n: Math.floor(m.reichweite_tage) })}</b>${m.bestellt_g
    ? `<br><span class="klein">${tx('with order {n} days', { n: Math.floor(m.reichweite_mit_tage) })}</span>` : ''}`);
  const materialHtml = materialZeilen.length ? `<div class="breit material-liste"><table class="tabelle karten-handy"><thead><tr><th>${tx('Material')}</th><th>${tx('Total left')}</th><th>${tx('Spools in a printer')}</th>
      <th>${tx('Spools in storage')}</th><th>${tx('Use/day')}</th><th>${tx('Lasts')}</th><th>${tx('Ordered')}</th><th>${tx('Minimum amount')}</th></tr></thead><tbody>
    ${materialZeilen.map((m) => `<tr><td><span class="punkt ${esc(m.ampel)}"></span> <b>${esc(m.code)}</b></td>
      <td data-label="${esc(t('Total left'))}">${esc(gramm(m.rest_g))}</td><td data-label="${esc(t('Spools in a printer'))}">${esc(m.im_drucker)}</td>
      <td data-label="${esc(t('Spools in storage'))}">${esc(m.im_lager)}</td>
      <td data-label="${esc(t('Use/day'))}">${esc(kgText(m.verbrauch_tag_g))}</td>
      <td data-label="${esc(t('Lasts'))}">${reichweiteZelle(m)}</td>
      <td data-label="${esc(t('Ordered'))}"${m.bestellt_g ? '' : ' class="leer-zelle"'}>${m.bestellt_g
    ? `${esc(kgText(m.bestellt_g))}<br><span class="klein">${tx('arrives about {datum}', { datum: datumJahr(m.lieferung) })}</span>` : '–'}</td>
      <td data-label="${esc(t('Minimum amount'))}"${m.mindest_kg ? '' : ' class="leer-zelle"'}>${m.mindest_kg ? `${esc(m.mindest_kg)} kg` : '–'}</td></tr>`).join('')}
  </tbody></table></div>
  <p class="klein">${tx('Use/day = average of the last 14 days from the log (catalog grams per print).')}
  ${th('Red if stock and open orders do not last for delivery time {liefer} + buffer {puffer} days (adjustable under {link}).', { liefer: esc(lieferzeit), puffer: esc(puffer), link: `<a href="/einstellungen#betrieb">${tx('Settings › Operation')}</a>` })}</p>`
    // leer nur ohne aktive Rolle und ohne Mindestmenge (materialSummen zählt jede aktive Rolle)
    : leer({ symbol: 'filament', text: t('No spool in stock – new spools come in through goods in.') });

  const imLager = aktive.filter((x) => !x.drucker_id).length;
  // Rolle am Platz wie auf der Drucker-Karte: Farbe aus der Datenbank (sonst wie der Drucker sie meldet),
  // Material, Marke · Farbe, Nummer, Rest mit Anteil und dünnem Balken; ohne Rolle ein gestrichelter Kreis
  const farbPunkt = (s, sl) => {
    const farbe = [s && s.farbe_hex, sl.farbe].find((f) => HEX.test(f || ''));
    return farbe ? `<i class="rz-farbe" style="background:${farbe}"></i>` : '<i class="rz-farbe ohne"></i>';
  };
  const rollenZeile = (s, sl) => {
    const platz = sl.slot && sl.slot !== 'ext' ? `<span class="rz-slot">${esc(sl.slot)}</span>` : '';
    const material = (s && s.material) || sl.material || '';
    if (!s) {
      return `<div class="rolle-zeile">${farbPunkt(null, { farbe: null })}<span class="rz-name">${platz}`
        + `${material ? `<b>${esc(material)}</b> · ` : ''}${tx('no spool assigned')}</span></div>`;
    }
    const p = s.prozent == null ? 0 : Math.max(0, Math.min(100, s.prozent));
    const zusatz = [s.marke, s.farbe].filter(Boolean).join(' · ');
    return `<div class="rolle-zeile">${farbPunkt(s, sl)}<span class="rz-name">${platz}<b>${esc(material || t('Spool'))}</b>`
      + `${zusatz ? ` ${esc(zusatz)}` : ''} <span class="rz-id">#${esc(s.id)}</span></span>`
      + `<span class="rz-rest"><b>${esc(gewichtKurz(s.rest_g))}</b> · ${p} %</span>`
      + `<span class="rz-balken"><i style="width:${p}%"></i></span></div>`;
  };
  const druckerKarte = (e) => {
    const d = e.drucker;
    const slots = (e.zustand.slots && e.zustand.slots.length) ? e.zustand.slots : [{ slot: 'ext' }];
    const laeuft = spulen.druckLaeuft(db, d.id);
    return `<article class="rollen-karte">
      <div class="rk-kopf">${symbol(modellSymbol(d.modell))}<div class="rk-text">`
      + `<a class="rk-name" href="/drucker/${esc(encodeURIComponent(d.id))}">${esc(d.name)}</a>`
      + `<span class="rk-modell">${esc(modellText(d))}</span></div></div>
      ${slots.map((sl) => {
    const s = aufPlatz.get(`${d.id}|${sl.slot}`);
    // dieselbe Rolle, die wechseln() nehmen wird; gold, wenn der Wechsel fällig ist (Schwelle wie warnungen())
    const neu = spulen.naechsteLagerRolle(db, s || {}); // leerer Platz: Standardmaterial (Einstellungen › Betrieb)
    const faellig = !s || ROLLE_LEER.test(String(e.zustand.hinweis || '')) || s.rest_g < Math.max(spulen.KLEIN_G, (s.netto_g || 0) * 0.05);
    return `${rollenZeile(s, sl)}
        <form method="post" action="/filament/drucker/${encodeURIComponent(d.id)}/wechseln" class="wechsel"
          data-bestaetigen="${esc(neu ? wechselFrage(e, s, neu, laeuft) : '')}">
          <input type="hidden" name="slot" value="${esc(sl.slot)}">
          <input type="hidden" name="alt_id" value="${s ? esc(s.id) : ''}">
          <button class="klein ${faellig ? 'gold' : 'aus'}" type="submit"${neu ? '' : ` disabled title="${esc(t('no spool in storage'))}"`}>${esc(s ? t('Spool empty → put in a new one') : t('Put in a spool from storage'))}</button>
        </form>`;
  }).join('')}
    </article>`;
  };
  const druckerHtml = druckerListe.length ? `<div class="rollen-raster">${druckerListe.map(druckerKarte).join('')}</div>`
    : leer({ symbol: 'drucker', text: t('No printers added yet.'), aktion: { href: '/einstellungen#drucker', text: t('Add printers') } });

  // Aus dem Lager einsetzen (Gruppenzeile und einzelne Lager-Rolle): nur auf einen FREIEN Platz
  // (aus_lager=1, der Server prüft nach). Sonst ginge die leere Rolle des Platzes still als aktiv ins
  // Lager zurück – Wechsel an einem belegten Drucker: Knopf an der Karte.
  const frei = (druckerId, slot) => !aufPlatz.has(`${druckerId}|${slot}`);
  const freiePlaetze = druckerListe.some((e) => slotsVon(e).some((slot) => frei(e.drucker.id, slot)));
  const einsetzenForm = (spuleId, knopf) => `<form method="post" action="/filament/spule/${encodeURIComponent(spuleId)}/zuordnen">
          <input type="hidden" name="aus_lager" value="1">
          <select name="platz" aria-label="${esc(t('Idle printer and slot'))}"><option value="">${tx('idle printer …')}</option>${platzOptionen(druckerListe, '', frei)}</select>
          <button class="klein haupt" type="submit">${esc(knopf)}</button></form>`;

  // Einzelne Rolle: eingesetzte dürfen weiter zwischen Druckern umstecken, Lager-Rollen nur auf freie Plätze.
  // Knöpfe der Zeile ruhig (umrandet); „einsetzen" (Lager → Drucker) bleibt dunkel, „leer" grau
  const spuleZeile = (s) => {
    const platz = s.drucker_id ? `${s.drucker_id}|${s.slot}` : '';
    const prozent = s.prozent == null ? 0 : Math.min(100, s.prozent);
    return `<tr class="${s.rest_g < spulen.KLEIN_G ? 'pruefen' : ''}">
      <td>${farbFeld(s.farbe_hex)}<b>#${esc(s.id)}</b> ${esc(spuleText(s))}
        <div class="klein">${esc(nettoTara(s))}${s.rfid ? ' · RFID' : ''}</div></td>
      <td data-label="${esc(t('Left'))}"><b>${esc(gramm(Math.max(0, s.rest_g)))}</b><div><span class="balken"><i style="width:${prozent}%"></i></span> <span class="klein">${esc(s.prozent ?? '–')} %</span></div></td>
      <td class="l" data-label="${esc(t('Printer / slot'))}">${s.drucker_id ? `${esc(druckerName.get(s.drucker_id) || s.drucker_id)} · ${esc(s.slot)}` : `<span class="klein">${tx('in storage')}</span>`}</td>
      <td class="l klein" data-label="${esc(t('Received'))}">${esc(datum(s.eingang))}</td>
      <td class="aktionen-zelle"><div class="aktionen">
        ${s.drucker_id ? `<form method="post" action="/filament/spule/${encodeURIComponent(s.id)}/zuordnen">
          <select name="platz" aria-label="${esc(t('Printer and slot'))}">${platzOptionen(druckerListe, platz)}</select>
          <button class="klein zweit" type="submit">${tx('assign')}</button></form>`
    : (freiePlaetze ? einsetzenForm(s.id, t('put in')) : `<span class="klein">${tx('no idle printer')}</span>`)}
        ${s.drucker_id ? `<form method="post" action="/filament/spule/${encodeURIComponent(s.id)}/freigeben">
          <button class="klein zweit" type="submit">${tx('take out')}</button></form>` : ''}
        ${s.tara_g != null ? `<form method="post" action="/filament/spule/${encodeURIComponent(s.id)}/wiegen">
          <input class="brutto" name="brutto" type="number" min="0" step="1" placeholder="${esc(t('gross g'))}" aria-label="${esc(t('Gross weight'))}" required>
          <button class="klein zweit" type="submit">${tx('weigh')}</button></form>` : ''}
        <form method="post" action="/filament/spule/${encodeURIComponent(s.id)}/leer" data-bestaetigen="${esc(t('Mark spool #{id} as empty?', { id: s.id }))}">
          <button class="klein aus" type="submit">${tx('empty')}</button></form>
      </div></td></tr>`;
  };

  // Gruppenzeile: „62× PETG Muster Schwarz" – setzt die älteste Rolle der Gruppe ein (nur auf einen freien Platz)
  const gruppenZeile = (g) => {
    const erste = g[0];
    const eingaenge = [...new Set(g.map((s) => datum(s.eingang)))];
    return `<tr class="gruppe">
      <td>${farbFeld(erste.farbe_hex)}<b>${esc(g.length)}×</b> ${esc(spuleText(erste))}
        <div class="klein">${tx('each {angaben}', { angaben: nettoTara(erste) })} · ${esc(idBereiche(g.map((s) => s.id)))}</div></td>
      <td data-label="${esc(t('Left'))}"><b>${esc(gramm(g.reduce((n, s) => n + s.rest_g, 0)))}</b><div class="klein">${tx('all full')}</div></td>
      <td class="l" data-label="${esc(t('Printer / slot'))}"><span class="klein">${tx('in storage')}</span></td>
      <td class="l klein" data-label="${esc(t('Received'))}">${esc(eingaenge.length > 1 ? `${eingaenge[0]}–${eingaenge[eingaenge.length - 1]}` : eingaenge[0])}</td>
      <td class="aktionen-zelle"><div class="aktionen">
        ${freiePlaetze ? einsetzenForm(erste.id, t('put in #{id}', { id: erste.id }))
    : `<span class="klein">${tx('All printers have a spool – to change one, tap “Spool empty → put in a new one” on the printer card.')}</span>`}
      </div></td></tr>`;
  };

  const gruppen = lagerGruppen(aktive);
  const zeilen = aktive.map((s) => {
    const g = gruppen.get(s.id);
    if (!g) return spuleZeile(s);
    return g[0].id === s.id ? gruppenZeile(g) : '';
  }).join('');
  const gruppiert = aktive.filter((s) => gruppen.has(s.id));
  const kopf = `<thead><tr><th>${tx('Reel')}</th><th>${tx('Left')}</th><th class="l">${tx('Printer / slot')}</th><th class="l">${tx('Received')}</th><th></th></tr></thead>`;
  const einzelnHtml = gruppiert.length ? `<details class="einzeln"><summary class="klein">${tx('Show full spools in storage one by one ({n})', { n: gruppiert.length })}</summary>
    <div class="breit"><table class="tabelle karten-handy">${kopf}<tbody>${gruppiert.map(spuleZeile).join('')}</tbody></table></div></details>` : '';

  // Leergewicht einmal je Sorte statt „Tara fehlt" in jeder Zeile. Ohne leere Spule geht auch
  // eine volle Rolle ausgepackt: Tara = brutto − netto (der Server rechnet und prüft 50–3.000 g)
  const ohneTara = spulen.taraFehlt(db);
  const ohneTaraAnzahl = ohneTara.reduce((n, tl) => n + tl.anzahl, 0);
  const taraFelder = `<input name="tara_g" type="number" min="${spulen.TARA_MIN_G}" max="${spulen.TARA_MAX_G}" step="1" placeholder="${esc(t('empty spool g'))}" aria-label="${esc(t('Empty spool in grams'))}">
    <span class="klein">${tx('or')}</span>
    <input name="voll_brutto_g" type="number" min="1" step="1" placeholder="${esc(t('full spool g'))}" aria-label="${esc(t('Full spool unpacked in grams'))}">`;
  const sorteOption = (tl) => `<option value="${esc(JSON.stringify([tl.material, tl.marke, tl.netto_g]))}">${esc(sorteText(tl))} (${txn(tl.anzahl, '{n} spool', '{n} spools')})</option>`;
  const taraHtml = ohneTara.length ? `<form method="post" action="/filament/tara" class="tara"
      data-bestaetigen="${esc(t('Enter the empty weight for all spools of this kind without tare?'))}">
    <span class="klein">${ohneTaraAnzahl === 1 ? th('Empty weight (tare) is missing for {n} spool – without tare no re-weighing.', { n: `<b>${esc(ohneTaraAnzahl)}</b>` })
      : th('Empty weight (tare) is missing for {n} spools – without tare no re-weighing.', { n: `<b>${esc(ohneTaraAnzahl)}</b>` })}
      ${tx('Weigh an empty spool – or a full spool unpacked (without box and bag), then tare = gross − net:')}</span>
    <select name="sorte" aria-label="${esc(t('Kind of spool'))}">${ohneTara.map(sorteOption).join('')}</select>
    ${taraFelder}
    <button class="klein haupt" type="submit">${tx('enter for all')}</button>
  </form>` : '';
  // Tippfehler korrigieren / mit der ersten leeren Spule verfeinern (überschreibt die Tara der Sorte)
  const mitTara = spulen.sortenMitTara(db);
  const taraSpanne = (tl) => (tl.tara_min === tl.tara_max ? `${zahl(tl.tara_min)} g` : `${zahl(tl.tara_min)}–${zahl(tl.tara_max)} g`);
  const taraAendernHtml = mitTara.length ? `<details class="einzeln"><summary class="klein">${tx('Change empty weight ({liste})', { liste: mitTara.map((tl) => `${sorteText(tl)}: ${taraSpanne(tl)}`).join(' · ') })}</summary>
    <form method="post" action="/filament/tara" class="tara"
      data-bestaetigen="${esc(t('Change the empty weight for all active spools of this kind? The amount left does not change – weigh spools again that were already weighed.'))}">
      <input type="hidden" name="ueberschreiben" value="1">
      <select name="sorte" aria-label="${esc(t('Kind of spool'))}">${mitTara.map(sorteOption).join('')}</select>
      ${taraFelder}
      <button class="klein haupt" type="submit">${tx('change for all')}</button>
    </form></details>` : '';
  // Wareneingang: Tara der Standard-Sorte vorschlagen, wenn alle aktiven Rollen dieser Sorte dieselbe
  // haben – sonst entstünde wegen ein paar Gramm eine zweite, gleich aussehende Gruppe. Der Vorschlag
  // gilt nur für diese Sorte: Hinweis am Feld, und der Server lehnt ihn für eine andere ab (tara_vorschlag)
  const standardSorte = vorgaben.sorte(db); // Vorgaben im Wareneingang (Einstellungen › Betrieb)
  const gleicheSorte = (tl) => tl.material === standardSorte.material && (tl.marke || '') === standardSorte.marke && tl.netto_g === standardSorte.netto_g;
  const stdTara = mitTara.find(gleicheSorte);
  const taraVorschlag = stdTara && stdTara.tara_min === stdTara.tara_max && !ohneTara.some(gleicheSorte) ? stdTara.tara_min : null;

  const spulenHtml = aktive.length ? `${taraHtml}<div class="breit"><table class="tabelle karten-handy">${kopf}<tbody>
    ${zeilen}
  </tbody></table></div>${einzelnHtml}${taraAendernHtml}`
    : leer({ symbol: 'filament', text: t('No spools recorded yet.') });

  // Bestellungen: offene zählen zur Reichweite (spulen.summenAus); der Wareneingang bucht sie ab, die älteste zuerst
  const offene = bestellungen.liste(db, { offen: true });
  const jetzt = Date.now();
  const heute = tagSchluessel(jetzt);
  const bestellZeile = (b) => {
    const ueber = b.erwartet < jetzt;
    return `<li class="bestellung${ueber ? ' ueber' : ''}"><div class="b-text"><b>${esc(b.material)} · ${esc(kgText(b.menge_g))}</b>`
      + `<span class="klein">${tx('ordered on {datum}', { datum: datumJahr(b.bestellt) })} · ${esc(ueber ? t('should have arrived on {datum} – overdue', { datum: datumJahr(b.erwartet) })
        : t('arrives about {datum}', { datum: datumJahr(b.erwartet) }))}${b.offen_g < b.menge_g ? ` · ${tx('still open {menge}', { menge: kgText(b.offen_g) })}` : ''}`
      + `${b.notiz ? ` · ${esc(b.notiz)}` : ''}</span></div><div class="aktionen">`
      + `<form method="post" action="/filament/bestellung/${esc(b.id)}/abschliessen" data-bestaetigen="${esc(t('Close the order? What is still open then no longer counts towards how long it lasts.'))}">`
      + `<button class="klein zweit" type="submit" aria-label="${esc(t('Close order {material} from {datum}', { material: b.material, datum: datumJahr(b.bestellt) }))}">${tx('Close')}</button></form>`
      + `<form method="post" action="/filament/bestellung/${esc(b.id)}/loeschen" data-bestaetigen="${esc(t('Delete the order?'))}">`
      + `<button class="klein zweit" type="submit" aria-label="${esc(t('Delete order {material} from {datum}', { material: b.material, datum: datumJahr(b.bestellt) }))}">${tx('Delete')}</button></form>`
      + '</div></li>';
  };
  const bestellForm = `<form method="post" action="/filament/bestellung" class="anlegen">
    <label>${tx('Material')}<input name="material" list="materialien" required value="${esc(standardSorte.material)}"></label>
    <label>${tx('Amount (kg)')}<input name="kg" inputmode="decimal" required placeholder="${esc(t('e.g. 250'))}"></label>
    <label>${tx('Ordered on')}<input name="bestellt" type="date" value="${esc(heute)}" max="${esc(heute)}" required></label>
    <label>${tx('Delivery expected')}<input name="erwartet" type="date"><span class="klein">${tx('empty = ordered + {n} days', { n: lieferzeit })}</span></label>
    <label>${tx('Note')}<input name="notiz" maxlength="200" placeholder="${esc(t('e.g. dealer, number of spools'))}"></label>
    <button class="gold" type="submit">${tx('Enter order')}</button>
  </form>`;
  const bestellHtml = `${offene.length ? `<ul class="bestell-liste">${offene.map(bestellZeile).join('')}</ul>` : `<p class="klein">${tx('No open order.')}</p>`}`
    + `<details class="einzeln"${offene.length ? '' : ' open'}><summary class="klein">${tx('Enter order')}</summary>${bestellForm}</details>`
    + `<p class="klein">${tx('Open orders count towards how long it lasts: “reorder” only shows up again when stock and orders do not last for delivery time + buffer. When the spools arrive, put them into storage through goods in – HEX-FARM books them off the oldest open order of this material.')}</p>`;

  const anlegenHtml = `<form method="post" action="/filament/spule" class="anlegen" data-bestaetigen="${esc(t('Put the spools into storage now? Please check the number.'))}">
    <label>${tx('Number of spools')}<input name="anzahl" type="number" min="1" max="100" step="1" value="1" required></label>
    <label>${tx('Material')}<input name="material" list="materialien" required value="${esc(standardSorte.material)}"></label>
    <datalist id="materialien">${materialien.map((m) => `<option value="${esc(m)}">`).join('')}</datalist>
    <label>${tx('Brand')}<input name="marke" value="${esc(standardSorte.marke)}"></label>
    <label>${tx('Colour')}<input name="farbe" value="${esc(vorgaben.farbe(db))}"></label>
    <label>${tx('Colour (hex)')}<input name="farbe_hex" type="color" value="#1c1c1c"></label>
    <label>${tx('Net per spool (g)')}<input name="netto_g" type="number" min="1" step="1" value="${esc(standardSorte.netto_g)}"></label>
    <label>${tx('Empty spool/tare (g)')}${taraVorschlag != null ? `<span class="klein">${tx('Suggestion for {sorte}', { sorte: sorteText(standardSorte) })}</span>` : ''}<input name="tara_g" type="number" min="${spulen.TARA_MIN_G}" max="${spulen.TARA_MAX_G}" step="1" placeholder="${esc(t('for re-weighing'))}"${taraVorschlag != null ? ` value="${esc(taraVorschlag)}"` : ''}></label>
    ${taraVorschlag != null ? `<input type="hidden" name="tara_vorschlag" value="${esc(taraVorschlag)}">` : ''}
    <label>${tx('Price per spool (€)')}<input name="preis" type="number" min="0" step="0.01"></label>
    <label>${tx('Put the first spool in right away')}<select name="platz"><option value="">${tx('– all into storage –')}</option>${platzOptionen(druckerListe, '')}</select></label>
    ${offene.length ? `<label class="haken"><input type="checkbox" name="aus_bestellung" value="1" checked>${tx('book off the open order')}</label>` : ''}
    <button class="gold" type="submit">${tx('Put into storage')}</button>
  </form>
  <p class="klein">${tx('Without an AMS each printer holds one external spool. HEX-FARM books the use of every finished print off this spool (grams from the catalog). With the empty weight (tare) you can re-weigh a spool, then the amount left is exact again.')}</p>`;

  const kz = kennzahlen({ aktive, summen, warnungen, druckerListe, grenze });
  const inhalt = `${STIL}
${kennzahlenHtml(kz, { grenze })}
${warnungenHtml(warnungen)}
${abschnitt({ titel: t('Material'), id: 'material', inhalt: materialHtml })}
${abschnitt({ titel: t('Orders'), id: 'bestellungen', anzahl: offene.length || null, inhalt: bestellHtml })}
${abschnitt({ titel: t('Spools in the printers'), id: 'drucker-rollen', inhalt: druckerHtml })}
${abschnitt({
    titel: t('All spools ({n} · {lager} of them in storage)', { n: aktive.length, lager: imLager }), id: 'rollen',
    inhalt: `${spulenHtml}${leere ? `<p class="klein">${txn(leere, '{n} empty spool archived.', '{n} empty spools archived.')}</p>` : ''}`,
  })}
${abschnitt({ titel: t('Goods in'), id: 'wareneingang', inhalt: anlegenHtml })}`;
  return rahmen('filament', inhalt, {
    titel: `HEX-FARM · ${t('Filament')}`, meldung, fehler, ...leiste(ctx, { liste: druckerListe, filament: warnungen.length }),
    kopf: seitenKopf({
      symbol: 'filament', titel: t('Filament'), unterzeile: t('Spools, use and how long they last'),
      aktionen: kopfLink({ href: '#wareneingang', text: t('Goods in'), symbol: 'plus', gold: true }),
    }),
  });
}

// Kennzahlen oben auf der Seite – nur aus dem, was die Seite ohnehin geladen hat (keine eigene Abfrage)
//   bestand_g  Rest aller aktiven Rollen; verbrauch_g  Summe der Materialien (Schnitt 14 Tage) | null
//   reichweite das Material, das zuerst ausgeht: { tage, material, knapp (mit Bestellungen ≤ Lieferzeit + Puffer),
//              mit (Tage mit offenen Bestellungen) | null, luecke (Tage ohne Material bis zur Lieferung) | 0 } | null
//   imDrucker  eingesetzte Rollen, ohneRolle  Drucker ohne eingesetzte Rolle, fastLeer  Rollen-Warnungen
function kennzahlen({ aktive = [], summen = [], warnungen = [], druckerListe = [], grenze = 0 } = {}) {
  const bestand = aktive.reduce((n, s) => n + Math.max(0, Number(s.rest_g) || 0), 0);
  const mitVerbrauch = summen.filter((m) => Number(m.verbrauch_tag_g) > 0);
  const knappstes = summen.filter((m) => Number.isFinite(m.reichweite_tage))
    .sort((a, b) => a.reichweite_tage - b.reichweite_tage)[0] || null;
  const eingesetzt = aktive.filter((s) => s.drucker_id);
  const bestueckt = new Set(eingesetzt.map((s) => s.drucker_id));
  return {
    bestand_g: bestand,
    rollen: aktive.length,
    imLager: aktive.length - eingesetzt.length,
    verbrauch_g: mitVerbrauch.length ? mitVerbrauch.reduce((n, m) => n + m.verbrauch_tag_g, 0) : null,
    materialien: mitVerbrauch.length,
    reichweite: knappstes ? {
      tage: Math.max(0, Math.floor(knappstes.reichweite_tage)), material: knappstes.code,
      knapp: (knappstes.bestellt_g ? knappstes.reichweite_mit_tage : knappstes.reichweite_tage) <= grenze,
      mit: knappstes.bestellt_g ? Math.floor(knappstes.reichweite_mit_tage) : null,
      luecke: knappstes.luecke_tage >= 1 ? Math.ceil(knappstes.luecke_tage) : 0,
    } : null,
    imDrucker: eingesetzt.length,
    drucker: druckerListe.length,
    ohneRolle: druckerListe.filter((e) => !bestueckt.has(e.drucker.id)).length,
    fastLeer: warnungen.filter((w) => w.art === 'spule').length,
  };
}


function kennzahlenHtml(k, { grenze }) {
  const rw = k.reichweite;
  const vorweg = rw && k.materialien > 1 ? `${rw.material}: ` : ''; // mehrere Materialien: welches gemeint ist
  return `<div class="kpi-reihe" role="group" aria-label="${esc(t('Filament in figures'))}">${[
    kpiKachel({
      symbol: 'paket', ton: 'gold', label: t('Total stock'), wert: gewichtKurz(k.bestand_g),
      unter: `${tn(k.rollen, '{n} spool', '{n} spools')} · ${t('{n} in storage', { n: k.imLager })}`,
    }),
    kpiKachel({
      symbol: 'verbrauch', ton: 'info', label: t('Use per day'), wert: k.verbrauch_g == null ? '–' : gewichtKurz(k.verbrauch_g),
      unter: k.verbrauch_g == null ? t('no prints with grams yet') : t('average of the last 14 days'),
    }),
    kpiKachel({
      symbol: 'kalender', ton: !rw ? 'neutral' : rw.knapp || rw.luecke ? 'warn' : 'ok', label: t('Lasts'),
      wert: rw ? tn(rw.tage, '{n} day', '{n} days') : '–',
      unter: !rw ? t('no estimate without use')
        : rw.mit != null ? `${vorweg}${t('with order {dauer}', { dauer: tn(rw.mit, '{n} day', '{n} days') })}${rw.luecke
          ? ` · ${t('{dauer} gap until delivery', { dauer: tn(rw.luecke, '{n} day', '{n} days') })}` : ''}${rw.knapp ? ` – ${t('order more')}` : ''}`
          : `${vorweg}${rw.knapp ? t('reorder – delivery time + buffer: {n} days', { n: grenze }) : t('delivery time + buffer: {n} days', { n: grenze })}`,
    }),
    kpiKachel({
      symbol: 'drucker', ton: 'neutral', label: t('Spools in printers'), wert: String(k.imDrucker),
      unter: !k.drucker ? t('no printers added') : k.ohneRolle ? tn(k.ohneRolle, '{n} printer without a spool', '{n} printers without a spool') : t('every printer has a spool'),
    }),
    // fast leer = Warnung je Rolle (spulen.warnungen: unter 5 % der Rolle, mindestens 100 g) – Zahl wie im Kasten darunter
    kpiKachel({
      symbol: 'warnung', ton: k.fastLeer ? 'warn' : 'ok', label: t('Low / empty'), wert: String(k.fastLeer),
      unter: k.fastLeer ? (k.fastLeer === 1 ? t('spool almost empty – get a new one ready') : t('spools almost empty – get new ones ready')) : t('no spool almost empty'),
    }),
  ].join('')}</div>`;
}

function platzLesen(wert) {
  const [druckerId, slot] = String(wert || '').split('|');
  return druckerId && slot ? { druckerId, slot } : null;
}

function routen(app, ctx) {
  const db = ctx.db;
  const sicher = (fn) => (req, res) => {
    try {
      fn(req, res);
    } catch (e) {
      zurueck(res, e.message, true);
    }
  };
  const id = (req) => parseInt(req.params.id, 10);

  app.get('/filament', (req, res) => {
    res.send(seiteFilament(ctx, {
      meldung: typeof req.query.m === 'string' ? req.query.m : '',
      fehler: typeof req.query.f === 'string' ? req.query.f : '',
    }));
  });

  app.post('/filament/spule', sicher((req, res) => {
    const b = req.body;
    const platz = platzLesen(b.platz);
    const anzahl = parseInt(b.anzahl || '1', 10);
    if (!Number.isInteger(anzahl) || anzahl < 1 || anzahl > 100) throw new Error(t('Number: 1 to 100 spools'));
    // Tara-Vorschlag der Standard-Sorte unverändert für eine andere Sorte abgeschickt: ablehnen statt
    // still übernehmen – eine 1-kg-Rolle bekäme sonst das Leergewicht der 5-kg-Spule
    const vorschlag = String(b.tara_vorschlag ?? '').trim();
    const standardSorte = vorgaben.sorte(db);
    const istStandard = String(b.material ?? '').trim().toUpperCase() === standardSorte.material
      && String(b.marke ?? '').trim() === standardSorte.marke
      && Number(String(b.netto_g ?? '').trim().replace(',', '.') || standardSorte.netto_g) === standardSorte.netto_g;
    if (vorschlag && Number.isFinite(Number(vorschlag)) && String(b.tara_g ?? '').trim() === vorschlag && !istStandard) {
      throw new Error(t('Empty weight {g} g is the suggestion for {sorte} – for another kind please weigh its empty spool or leave the field empty.', { g: zahl(Number(vorschlag)), sorte: sorteText(standardSorte) }));
    }
    const { ids, gebucht } = db.transaction(() => {
      const neu = [];
      for (let i = 0; i < anzahl; i += 1) {
        neu.push(spulen.anlegen(db, {
          material: b.material, marke: b.marke, farbe: b.farbe, farbe_hex: b.farbe_hex,
          netto_g: b.netto_g, tara_g: b.tara_g, preis: b.preis,
          drucker_id: i === 0 && platz ? platz.druckerId : null, slot: i === 0 && platz ? platz.slot : null,
        }));
      }
      // Lieferung einer Bestellung: die neuen Rollen (netto) von der ältesten offenen Bestellung abbuchen
      if (b.aus_bestellung !== '1') return { ids: neu, gebucht: [] };
      const netto = neu.reduce((n, sid) => n + (Number((spulen.spule(db, sid) || {}).netto_g) || 0), 0);
      return { ids: neu, gebucht: bestellungen.eingangBuchen(db, (spulen.spule(db, neu[0]) || {}).material, netto) };
    })();
    const offen = gebucht.length ? gebucht[gebucht.length - 1].offen_g : 0;
    const bestellText = !gebucht.length ? ''
      : offen > 0 ? ` ${t('Booked off the order – {kg} kg still open.', { kg: zahl(offen / 1000, 1) })}`
        : ` ${t('The order has now arrived completely.')}`;
    zurueck(res, (ids.length === 1 ? t('Spool #{id} put into storage.', { id: ids[0] })
      : t('{n} spools put into storage (#{von}–#{bis}).', { n: ids.length, von: ids[0], bis: ids[ids.length - 1] })) + bestellText);
  }));

  // ---- Bestellungen ----
  const tz = () => (ctx.config && ctx.config.ZEITZONE) || 'Europe/Berlin';
  // Datumsfeld → ms: leer → null, heute → jetzt, sonst 12 Uhr an dem Tag
  const tagLesen = (wert, jetzt) => {
    const tl = String(wert ?? '').trim();
    if (!tl) return null;
    if (tl === tagSchluessel(jetzt)) return jetzt;
    const ms = /^\d{4}-\d{2}-\d{2}$/.test(tl) ? lokalZuMs(`${tl}T12:00`, tz()) : null;
    if (ms == null) throw new Error(t('The date is not valid.'));
    return ms;
  };

  app.post('/filament/bestellung', sicher((req, res) => {
    const b = req.body || {};
    const jetzt = Date.now();
    const neu = bestellungen.anlegen(db, {
      material: b.material, kg: b.kg, bestellt: tagLesen(b.bestellt, jetzt), erwartet: tagLesen(b.erwartet, jetzt), notiz: b.notiz,
    }, jetzt);
    zurueck(res, t('Order entered: {material} {kg} kg, arrives about {datum}.', { material: neu.material, kg: zahl(neu.menge_g / 1000, 1), datum: datumJahr(neu.erwartet) }));
  }));

  app.post('/filament/bestellung/:id/abschliessen', sicher((req, res) => {
    const alt = bestellungen.abschliessen(db, id(req));
    if (!alt) throw new Error(t('This order is no longer open.'));
    zurueck(res, t('Order {material} from {datum} closed.', { material: alt.material, datum: datumJahr(alt.bestellt) }));
  }));

  app.post('/filament/bestellung/:id/loeschen', sicher((req, res) => {
    const alt = bestellungen.loeschen(db, id(req));
    if (!alt) throw new Error(t('This order no longer exists.'));
    zurueck(res, t('Order {material} from {datum} deleted.', { material: alt.material, datum: datumJahr(alt.bestellt) }));
  }));

  const druckerNameVon = (druckerId) => (db.prepare('SELECT name FROM drucker WHERE id = ?').get(druckerId) || {}).name || druckerId;

  app.post('/filament/drucker/:druckerId/wechseln', sicher((req, res) => {
    const druckerId = String(req.params.druckerId);
    if (!db.prepare('SELECT 1 FROM drucker WHERE id = ?').get(druckerId)) throw new Error(t('Unknown printer'));
    const slot = /^(ext\d?|[A-Z]{1,3}\d{1,2})$/.test(req.body.slot || '') ? req.body.slot : 'ext';
    const altRoh = String(req.body.alt_id ?? '');
    const altErwartet = altRoh === '' ? null : parseInt(altRoh, 10);
    if (altErwartet !== null && !Number.isInteger(altErwartet)) throw new Error(t('Invalid spool'));
    const vorher = spulen.spuleAmPlatz(db, druckerId, slot); // synchron direkt vor wechseln() – nichts dazwischen
    const erg = spulen.wechseln(db, druckerId, slot, Date.now(), { altErwartet });
    const neu = spulen.spule(db, erg.neu);
    const rein = t('{rolle} is now in {name}.', { rolle: neu.rest_g >= neu.netto_g ? t('full spool #{id}', { id: erg.neu }) : t('spool #{id}', { id: erg.neu }), name: druckerNameVon(druckerId) });
    let raus = '';
    if (erg.alt && erg.waehrendDruck) raus = t('Spool #{id} out (the rest is settled with the running print), ', { id: erg.alt });
    else if (erg.alt) {
      raus = vorher && vorher.rest_g >= 1 ? t('Spool #{id} booked as empty (according to bookings {rest} were still on it), ', { id: erg.alt, rest: gramm(vorher.rest_g) })
        : t('Spool #{id} booked as empty, ', { id: erg.alt });
    }
    zurueck(res, raus ? `${raus}${rein}` : gross(rein));
  }));

  app.post('/filament/spule/:id/zuordnen', sicher((req, res) => {
    const platz = platzLesen(req.body.platz);
    if (!platz) throw new Error(t('Please choose printer and slot'));
    if (req.body.aus_lager === '1') {
      // Gruppenzeile: nur aus dem Lager auf einen freien Platz. Eine veraltete Seite (zweites Gerät,
      // Zurück-Taste) zöge sonst eine eingesetzte Rolle aus ihrem Drucker.
      const s = spulen.spule(db, id(req));
      if (s && s.drucker_id) throw new Error(t('Spool #{id} is now in {name} – please reload the page.', { id: s.id, name: druckerNameVon(s.drucker_id) }));
      const belegt = spulen.spuleAmPlatz(db, platz.druckerId, platz.slot);
      if (belegt) throw new Error(t('{name} already has spool #{id} – to change it, tap “Spool empty → put in a new one” on the printer card.', { name: druckerNameVon(platz.druckerId), id: belegt.id }));
    }
    spulen.zuordnen(db, id(req), platz.druckerId, platz.slot);
    zurueck(res, t('Spool #{id} is now in {name}.', { id: id(req), name: `${druckerNameVon(platz.druckerId)}${platz.slot === 'ext' ? '' : ` ${platz.slot}`}` }));
  }));

  app.post('/filament/spule/:id/freigeben', sicher((req, res) => {
    if (!spulen.freigeben(db, id(req))) throw new Error(t('Spool not found'));
    zurueck(res, t('Spool #{id} is back in storage.', { id: id(req) }));
  }));

  app.post('/filament/tara', sicher((req, res) => {
    let sorte = null;
    try { sorte = JSON.parse(String(req.body.sorte || '')); } catch (e) { sorte = null; }
    if (!Array.isArray(sorte) || sorte.length !== 3 || typeof sorte[0] !== 'string'
      || !(sorte[1] === null || typeof sorte[1] === 'string') || !Number.isFinite(sorte[2])) throw new Error(t('Please choose the kind of spool'));
    // genau eins: leere Spule (= Tara) oder volle Rolle ausgepackt (Tara = brutto − netto)
    const leer = String(req.body.tara_g ?? '').trim();
    const voll = String(req.body.voll_brutto_g ?? '').trim();
    if (Boolean(leer) === Boolean(voll)) throw new Error(t('Please weigh and enter either the empty spool or the full spool'));
    let tara;
    let herkunft = '';
    if (voll) {
      const brutto = Number(voll.replace(',', '.'));
      if (!Number.isFinite(brutto) || brutto <= sorte[2]) throw new Error(t('Full spool: gross must be more than {g} g net', { g: zahl(sorte[2]) }));
      tara = spulen.taraPruefen(brutto - sorte[2]);
      herkunft = ` (${t('{brutto} g gross − {netto} g net', { brutto: zahl(brutto), netto: zahl(sorte[2]) })})`;
    } else {
      tara = spulen.taraPruefen(leer);
    }
    const ueberschreiben = req.body.ueberschreiben === '1';
    const n = spulen.taraNachtragen(db, { material: sorte[0], marke: sorte[1], netto_g: sorte[2] }, tara, { ueberschreiben });
    if (!n) throw new Error(ueberschreiben ? t('No active spool of this kind found') : t('No spool of this kind without empty weight found'));
    const wo = { g: zahl(tara), herkunft, rollen: tn(n, '{n} spool', '{n} spools') };
    zurueck(res, ueberschreiben ? t('Empty weight {g} g{herkunft} changed for {rollen} – please weigh spools again that were already weighed.', wo)
      : t('Empty weight {g} g{herkunft} entered for {rollen} – re-weighing works now.', wo));
  }));

  app.post('/filament/spule/:id/wiegen', sicher((req, res) => {
    const erg = spulen.wiegen(db, id(req), req.body.brutto);
    const korrektur = zahl(erg.differenz, Number.isInteger(erg.differenz) ? 0 : 1);
    zurueck(res, t('Spool #{id}: {rest} g left (correction {korrektur} g).', { id: id(req), rest: zahl(Math.round(erg.neu)), korrektur: `${erg.differenz > 0 ? '+' : ''}${korrektur}` }));
  }));

  app.post('/filament/spule/:id/leer', sicher((req, res) => {
    spulen.leerMarkieren(db, id(req));
    zurueck(res, t('Spool #{id} marked as empty.', { id: id(req) }));
  }));
}

module.exports = { seiteFilament, routen, lagerGruppen, idBereiche, kennzahlen };
