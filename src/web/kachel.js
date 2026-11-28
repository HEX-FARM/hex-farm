// ============================================================
//  Drucker-Karte für die Drucker-Seite (/) und die Detailseite.
//
//  <article class="dk g-<gruppe> ampel-<ampel>" id="k-<id>" data-id data-gruppe data-name data-suche>
//    <a class="dk-kopf" id="kopf-<id>" href="/drucker/<id>">  Statusband  ← kachelKopf()
//    <div class="dk-info" id="info-<id>">                      ← kachelInfo(), von oben nach unten:
//      .dk-ident     Modell-Symbol, Modell („A1 · PrintFlow"), Kapseln: Verbindung, Meldungen,
//                    „Wartung fällig" (Wartungsprogramm oder Erinnerung des Druckers → /wartung#w-<id>), Kamera
//      STATUS        Einsatz .st: Kamera (Größe M/L) bzw. Teil-Bild, Teil × n, Datei,
//                    „fertig in <b>2 h 13</b>", goldener Balken – frei: „Zuletzt: …", „Frei seit …";
//                    abnehmen: „Fertig: …", „Kühlt ab · kalt ab ca. 14:35" bzw. „Kalt – jetzt abnehmen"
//                    (Dienst abkuehlen) und darunter „Platte ist leer"
//      TEMPERATUREN  Düse, Bett, Kammer als Kacheln – nur Werte, die der Drucker live meldet, und nur,
//                    solange er arbeitet (vorbereiten, druckt, Pause, Störung) oder ein Ziel gesetzt ist
//                    (heizt): nach dem Druck kühlt er ab – die Karte samt „Platte ist leer" bleibt ruhig
//      FILAMENT      Rolle (Farbe, Material, Marke, Rest mit Balken), Rollen-Hinweise, AMS nur wenn gemeldet
//      Meldungen     HMS-Fehler (höchstens 2 + „weitere") und Hinweise als Kästchen
//  </article>
//
//  Per SSE werden nur Kopf und Info ersetzt; das Kamerabild (img[data-kamera], ohne src bis
//  app.js es lädt) hängt app.js dabei in die neue Info um – es lädt nicht neu. Größen S/M/L
//  und die Liste macht CSS (uebersicht.js), der Inhalt ist für alle gleich.
//  Meldungen: Fehler (Art 'fehler') stehen auf der Karte; Wartung, Systemhinweise und Codes
//  ohne Text sammelt hinweiseHtml() im Kasten unter den Karten.
//  Der Eintrag sollte über kachelDaten.anreichern() kommen (gruppe, seit, teil, rolle, knapp,
//  zuletzt); ohne Anreicherung wird die Gruppe hier bestimmt.
//  Alles, was aus Druckerdaten oder DB stammt, läuft durch esc(); Farben nur als #RRGGBB.
// ============================================================
const { esc } = require('./rahmen');
const { STATUS, nichtEingerichtet, wasFehlt, BEKANNT_AUS, bekanntText, meldungRot } = require('../drucker/normalform');
const { wikiLink } = require('../drucker/hms');
const { dauer, dauerKurz, endeText, endeTextKurz, seitText, seitDauer, gewichtKurz, uhrzeit } = require('./format');
const { gruppeFuer, endeZeit, zaehlen } = require('./dringlichkeit');
const { symbol, modellSymbol } = require('./symbole');
const { pill, mikroLabel } = require('./muster');
const { t, txn, tx, th, tn, T } = require('../sprache');

const LAUFEND = new Set(['druckt', 'vorbereiten', 'pause']);
const MIT_JOB = new Set(['druckt', 'vorbereiten', 'pause', 'fertig', 'fehler']);
const VERALTET_MS = 3 * 60000; // ohne Adapter-Markierung: laufender Druck ohne Nachricht
const HEX = /^#[0-9A-Fa-f]{6}$/;
// Am Ziel (± 2 °C) zeigt die Karte das Ziel: das Zittern des Reglers änderte sonst fast jede
// Sekunde das HTML – und damit eine SSE-Nachricht an jedes offene Handy. Genau: Detailseite.
const TEMP_TOLERANZ = 2;
// Anzeige-Namen der Modelle, wo der Schlüssel in der Datenbank unhandlich ist
const MODELL_TEXT = { ENDER5MAX: 'Ender-5 Max' };
// Alle Temperaturen auf der Karte nur in diesen Zuständen und bei Störung, sonst nur gesetzte Ziele (messstellen)
const TEMP_AKTIV = new Set(['vorbereiten', 'druckt', 'pause']);

// Detailseite (Live-Werte): „250/250°"
const temp = (v, ziel) => {
  if (v == null || !Number.isFinite(Number(v))) return '–';
  const ist = Math.round(v);
  return ziel ? `${ist}/${Math.round(ziel)}°` : `${ist}°`;
};

// Karte: „215 / 215°", ohne Ziel „38°"; null, wenn der Drucker nichts meldet
function tempKarte(ist, ziel) {
  if (ist == null || !Number.isFinite(Number(ist))) return null;
  const i = Number(ist);
  if (ziel == null || !Number.isFinite(Number(ziel)) || Number(ziel) <= 0) return `${Math.round(i)}°`;
  const z = Math.round(Number(ziel));
  return `${Math.abs(i - Number(ziel)) <= TEMP_TOLERANZ ? z : Math.round(i)} / ${z}°`;
}

// Eintrag mit Gruppe (falls nicht über kachelDaten angereichert)
function mitGruppe(e) {
  return e && e.gruppe ? e : { ...e, gruppe: gruppeFuer(e) };
}

// eingebaute Bambu-Kameras gibt es nur an Bambu-Druckern (ältere Zeilen können „rtsps" an einem Ender haben)
const DRUCKER_KAMERA = new Set(['rtsps', 'bambu6000']);
const hatKamera = (d) => Boolean(d && d.kamera && d.kamera !== 'keine'
  && !(DRUCKER_KAMERA.has(d.kamera) && d.adapter && d.adapter !== 'bambu'));
const druckerHref = (d) => `/drucker/${encodeURIComponent(d.id)}`;

// „ENDER5MAX" → „Ender-5 Max" (nur der Name des Modells; Formulare behalten den Schlüssel)
function modellName(modell) {
  const m = String(modell || '').trim();
  return MODELL_TEXT[m.toUpperCase()] || m;
}

// „A1 · PrintFlow", „Ender-5 Max"
function modellText(d) {
  return [modellName(d && d.modell), d && d.printflow ? 'PrintFlow' : ''].filter(Boolean).join(' · ');
}

// Beschriftung im Statusband
function statusText(e) {
  const z = e.zustand || {};
  switch (e.gruppe) {
    case 'stoerung': return t('Fault');
    case 'abnehmen': return t('Clear plate');
    case 'pause': return t('Paused');
    case 'offline': return t('Offline');
    case 'druckt': return z.status === 'vorbereiten' ? t('Preparing') : t('Printing');
    case 'frei': return z.status === 'unbekannt' ? t('Status unknown') : t('Idle');
    default:
      if (z.status === 'manuell') return t('No live data');
      return nichtEingerichtet(z) ? t('Not set up') : t('Offline (known)');
  }
}

// Zeitpunkt der letzten Nachricht, wenn die Daten veraltet sind – sonst null
// (0 = veraltet, Zeitpunkt unbekannt)
function veraltetSeit(e, jetzt) {
  const z = e.zustand || {};
  if (!z.online) return null;
  const zeit = Number.isFinite(z.zeit) && z.zeit > 0 ? z.zeit : null;
  if (z.veraltet) return zeit || 0;
  if (LAUFEND.has(z.status) && zeit && jetzt - zeit > VERALTET_MS) return zeit;
  return null;
}

// zweite Zeile im Band: „waiting for 1 h 20", „offline for 2 h", „no data for 3 min" …
// (frei: „Frei seit …" steht groß im STATUS-Feld der Karte, nicht doppelt im Band)
function kopfZeile2(e, jetzt) {
  const z = e.zustand || {};
  const seit = Number.isFinite(e.seit) ? e.seit : null;
  const alt = veraltetSeit(e, jetzt);
  if (alt != null) return { text: alt ? t('no data {seit}', { seit: seitText(alt, jetzt) }) : t('no current data'), warn: true };
  switch (e.gruppe) {
    case 'abnehmen': return { text: seit ? t('waiting {seit}', { seit: seitText(seit, jetzt) }) : '' };
    case 'offline':
      if (seit) return { text: t('offline {seit}', { seit: seitText(seit, jetzt) }) };
      return { text: Number.isFinite(z.zeit) && z.zeit > 0 ? t('no data {seit}', { seit: seitText(z.zeit, jetzt) }) : '' };
    case 'stoerung':
      return { text: [z.hinweis, z.status === 'fehler' && seit ? seitText(seit, jetzt) : ''].filter(Boolean).join(' · ') };
    case 'pause':
      return { text: [z.hinweis, seit ? t('paused {seit}', { seit: seitText(seit, jetzt) }) : ''].filter(Boolean).join(' · ') };
    default: return { text: '' };
  }
}

// Inhalt von .dk-kopf (Statusband)
function kachelKopf(eintrag, jetzt = Date.now()) {
  const e = mitGruppe(eintrag);
  const d = e.drucker || {};
  const zeile2 = kopfZeile2(e, jetzt);
  const warn = e.gruppe === 'stoerung' || e.gruppe === 'offline' ? symbol('warnung') : ''; // Bernstein allein reicht nicht
  return `<span class="k-zeile"><span class="k-status">${warn}${esc(statusText(e))}</span>`
    + `<span class="k-name">${esc(d.name)}</span></span>`
    + (zeile2.text ? `<span class="k-seit${zeile2.warn ? ' warn' : ''}">${esc(zeile2.text)}</span>` : '');
}

// ---- 2. Kennung: Modell und Kapseln ----

// Meldung gehört auf die Karte (Art 'fehler' bzw. ohne Art, nicht nur zur Info)
const aufKachel = (f) => f && f.stufe !== 'info' && (!f.art || f.art === 'fehler');
const hatLiveDaten = (z) => Boolean(z.online && z.status !== 'offline' && z.status !== 'manuell');

// Kapseln der Kennung – auch im Kopf der Detailseite (app.js hält sie dort live)
function kapselnHtml(eintrag, jetzt = Date.now(), { kamera = true } = {}) {
  const e = mitGruppe(eintrag);
  const d = e.drucker || {};
  const z = e.zustand || {};
  const teile = [];
  if (z.status === 'manuell') teile.push(pill({ ton: 'neutral', symbol: 'info', text: t('No live data') }));
  else if (nichtEingerichtet(z)) teile.push(pill({ ton: 'neutral', symbol: 'offline', text: t('Not connected') }));
  else if (!z.online || z.status === 'offline') {
    const seit = e.gruppe === 'offline' && Number.isFinite(e.seit) ? ` ${seitText(e.seit, jetzt)}` : '';
    teile.push(pill({ ton: 'neutral', symbol: 'offline', text: `${t('Offline')}${seit}` }));
  } else if (veraltetSeit(e, jetzt) != null) {
    teile.push(pill({ ton: 'warn', symbol: 'verbunden', text: t('Data out of date') }));
  } else {
    teile.push(pill({ ton: 'ok', symbol: 'verbunden', text: t('Connected') }));
  }
  if (hatLiveDaten(z)) {
    const fehler = (z.fehler || []).filter(aufKachel);
    if (!fehler.length) teile.push(pill({ ton: 'ok', symbol: 'haken', text: t('No errors') }));
    else {
      const leicht = fehler.every((f) => !meldungRot(f, z)); // rot nur, solange der Drucker deswegen steht
      teile.push(pill({ ton: leicht ? 'warn' : 'fehler', symbol: 'warnung', text: tn(fehler.length, '{n} message', '{n} messages') }));
    }
  }
  // Wartung: fällig im Wartungsprogramm (HEX-FARM zählt die Druckstunden selbst, kachelDaten) oder der Drucker
  // erinnert selbst – Letzteres nur mit Live-Daten und solange er es meldet (ein „OK" wüssten wir nicht)
  const programm = (e.wartung && Array.isArray(e.wartung.faellig) && e.wartung.faellig) || [];
  const erinnert = hatLiveDaten(z) && (z.fehler || []).some((f) => f && f.art === 'wartung');
  if (programm.length || erinnert) {
    teile.push(pill({
      ton: 'warn', symbol: 'schraubenschluessel', text: t('Maintenance due'), href: `/wartung#w-${encodeURIComponent(d.id || '')}`,
      titel: programm.length ? programm.join(', ') : t('The printer reminds you of maintenance'),
    }));
  }
  if (kamera && hatKamera(d)) {
    teile.push(pill({
      ton: 'neutral', symbol: 'kamera', label: t('View camera of {name}', { name: d.name }), titel: t('View camera'), href: druckerHref(d), klasse: 'kamera-pill',
    }));
  }
  return teile.join('');
}

function kennungHtml(e, jetzt, { kamera }) {
  const d = e.drucker || {};
  return `<div class="dk-ident">${symbol(modellSymbol(d.modell), { klasse: 'sym modell-sym', groesse: 32 })}`
    + `<div class="ident-modell">${esc(modellText(d))}</div>`
    + `<div class="pills">${kapselnHtml(e, jetzt, { kamera })}</div></div>`;
}

// ---- 3. STATUS ----

// „Klemme_60.gcode.3mf" → „Klemme_60"
function dateiKurz(name) {
  const ohne = String(name || '').split(/[\\/]/).pop().replace(/(\.(gcode|flow|3mf|gco|bgcode))+$/i, '');
  return ohne || String(name || '');
}

// Kamerabild: Platz im STATUS-Feld (Größe M neben dem Teil, L darüber); app.js lädt es nur,
// wenn die Karte zu sehen ist, höchstens so viele je Topf wie der Kamera-Dienst erlaubt,
// und behält es bei jeder Live-Aktualisierung. Eingebaute Kameras (rtsps, bambu6000) eines
// offline Druckers bekommen kein Bild – der Dienst würde ohnehin ablehnen.
function kameraHtml(d, kamera, z = {}) {
  if (!kamera || !hatKamera(d)) return '';
  if (DRUCKER_KAMERA.has(d.kamera) && z && z.online === false) return '';
  const topf = d.kamera === 'bambu6000' ? 'port6000' : 'ffmpeg';
  return `<a class="dk-bild" href="${esc(druckerHref(d))}" tabindex="-1" aria-hidden="true">`
    + `<img class="kamera" data-kamera="${esc(d.id)}" data-kamera-topf="${topf}" alt="" hidden></a>`;
}

function teilHtml(e, { fertig = false } = {}) {
  const z = e.zustand || {};
  const teil = e.teil;
  const vor = fertig ? `<span class="st-vor">${tx('Done:')}</span> ` : '';
  if (teil && teil.name) {
    const stueck = teil.stueck ? ` <span class="stueck">× ${esc(teil.stueck)}</span>` : '';
    return `<div class="st-teil"><div class="teil-name">${vor}${esc(teil.name)}${stueck}</div>`
      + `${z.datei ? `<div class="datei" title="${esc(z.datei)}">${esc(z.datei)}</div>` : ''}</div>`;
  }
  if (!z.datei) return '';
  // nicht im Katalog: Dateiname (ohne Endung) ist die einzige Angabe – zuordnen im Protokoll
  return `<div class="st-teil"><div class="teil-name" title="${esc(z.datei)}">${vor}${esc(dateiKurz(z.datei))}</div>`
    + `<div class="datei katalog-fehlt">${tx('not in catalog')} · <a href="/protokoll#zuordnen">${tx('assign')}</a></div></div>`;
}

function zeitHtml(e, jetzt) {
  const z = e.zustand || {};
  const ende = endeZeit(e, jetzt);
  if (z.status === 'pause') {
    return z.restMin == null ? '' : `<div class="zeit">${th('{rest} left · paused', { rest: `<b>${esc(dauerKurz(z.restMin))}</b>` })}</div>`;
  }
  if (ende == null) return z.status === 'vorbereiten' ? `<div class="zeit">${tx('Print starting soon …')}</div>` : '';
  return `<div class="zeit">${th('done in {dauer}', { dauer: `<b>${esc(dauerKurz((ende - jetzt) / 60000))}</b>` })}`
    + ` <span class="ende">· ${esc(endeText(ende, jetzt))}</span></div>`;
}

function fortschrittHtml(z) {
  if (!Number.isFinite(z.prozent)) return '';
  const p = Math.round(Math.max(0, Math.min(100, z.prozent)));
  return `<div class="fortschritt-zeile"><div class="fortschritt"><div style="width:${p}%"></div></div>`
    + `<span class="prozent">${p} %</span></div>`;
}

const ERGEBNIS_WORT = { fertig: T('done'), abgebrochen: T('cancelled'), fehlgeschlagen: T('failed') };

// „Last: Clip · done 14:32" (heute nur die Uhrzeit, sonst „yesterday 22:15", „Thu 14:00" …)
function zuletztHtml(e, jetzt) {
  const l = e.zuletzt;
  if (!l || !Number.isFinite(l.ende)) return '';
  const name = l.teil || dateiKurz(l.datei) || t('Print');
  const wann = endeTextKurz(l.ende, jetzt);
  return `<div class="st-teil"><div class="zuletzt">${th('Last: {name}', { name: `<b>${esc(name)}</b>` })}`
    + ` <span class="zl-ende">· ${tx(ERGEBNIS_WORT[l.ergebnis] || T('ended'))} ${esc(wann)}</span></div></div>`;
}

// „Idle for 1 h 20" – groß wie „done in …"
function freiHtml(e, jetzt) {
  const z = e.zustand || {};
  if (e.gruppe !== 'frei' || z.status !== 'bereit' || !Number.isFinite(e.seit)) return '';
  return `<div class="zeit">${th('Idle for {dauer}', { dauer: `<b>${esc(seitDauer(e.seit, jetzt))}</b>` })}</div>`;
}

// „Als Nächstes: Teil · noch 4 Platten" (frei) bzw. „Danach: …" (abnehmen) aus der Warteschlange,
// sonst bei „frei" der Vorschlag des Plans (Backup nach Bedarf und Mindestbestand) – Link in den Druckplan
function naechsterHtml(e) {
  const n = e.naechster;
  if (!n || !(n.teil || n.druckdatei)) return '';
  const was = n.teil || n.druckdatei;
  if (n.art === 'vorschlag') {
    return `<div class="naechst vorschlag"><span class="nx-vor">${tx('Suggestion:')}</span> <a href="/druckplan#frei">${esc(was)}</a>`
      + `${n.platten > 1 ? `<span class="nx-mehr"> · ${tx('{n} plates', { n: n.platten })}</span>` : ''}</div>`;
  }
  const rest = n.rest > 1 ? ` · ${t('{n} plates left', { n: n.rest })}` : '';
  return `<div class="naechst"><span class="nx-vor">${esc(e.gruppe === 'abnehmen' ? t('Then:') : t('Next:'))}</span> `
    + `<a href="/druckplan#warteschlange">${esc(was)}</a>${rest ? `<span class="nx-mehr">${esc(rest)}</span>` : ''}</div>`;
}

// Abkühlen vor dem Abnehmen (PETG löst sich kalt, die Platte bleibt heil): ruhig – „Kühlt ab · kalt ab ca. 14:35"
// bzw. „Kalt – jetzt abnehmen"; keine Temperatur (die liefe jede Sekunde und zeichnete die Karte ständig neu)
function abkuehlenHtml(e, jetzt) {
  const a = e.abkuehlen;
  if (!a || e.gruppe !== 'abnehmen') return '';
  if (a.kalt) return `<div class="abkuehlen kalt">${symbol('haken')}<span><b>${tx('Cold')}</b> – ${tx('clear now')}</span></div>`;
  if (a.heizt) {
    return `<div class="abkuehlen">${symbol('thermometer')}<span><b>${tx('Bed still heated')}</b> · `
      + `${tx('clear from {grenze} °C', { grenze: a.grenze })}</span></div>`;
  }
  let text = t('down to {grenze} °C', { grenze: a.grenze });
  if (Number.isFinite(a.abUm)) text = a.abUm <= jetzt ? t('cold soon') : t('cold at about {zeit}', { zeit: endeTextKurz(a.abUm, jetzt) });
  return `<div class="abkuehlen">${symbol('thermometer')}<span><b>${tx('Cooling down')}</b> · ${esc(text)}</span></div>`;
}

function statusHtml(e, jetzt, { kamera }) {
  const d = e.drucker || {};
  const z = e.zustand || {};
  const status = z.status || 'unbekannt';
  if (nichtEingerichtet(z)) return ''; // Statusband sagt es, darunter nur, was fehlt
  const text = [];
  let bildUrl = null;
  if (MIT_JOB.has(status)) {
    bildUrl = e.teil && e.teil.bildUrl;
    text.push(teilHtml(e, { fertig: status === 'fertig' }));
    if (LAUFEND.has(status)) text.push(zeitHtml(e, jetzt));
    if (LAUFEND.has(status) || status === 'fehler') text.push(fortschrittHtml(z));
  } else {
    bildUrl = e.zuletzt && e.zuletzt.bildUrl;
    text.push(zuletztHtml(e, jetzt));
    text.push(freiHtml(e, jetzt));
  }
  text.push(abkuehlenHtml(e, jetzt));
  text.push(naechsterHtml(e));
  const inhalt = text.filter(Boolean);
  const kam = kameraHtml(d, kamera, z);
  if (!inhalt.length && !kam) return '';
  const bild = bildUrl ? `<img class="teil-bild" src="${esc(bildUrl)}" alt="" width="72" height="72" loading="lazy">` : '';
  return `${mikroLabel(t('Status'))}<div class="st">${kam}${bild}${inhalt.join('')}</div>`;
}

// „Platte ist leer" direkt auf der Karte – nur beim Abnehmen und ohne PrintFlow
function platteLeerHtml(e) {
  const d = e.drucker || {};
  if (e.gruppe !== 'abnehmen' || d.printflow) return '';
  return `<form class="platte-leer" method="post" action="/drucker/${esc(encodeURIComponent(d.id))}/platte-leer" data-schnell>`
    + '<input type="hidden" name="weiter" value="/">'
    + `<button class="haupt" type="submit">${tx('Plate is clear')}</button></form>`;
}

// ---- 4. TEMPERATUREN: nur mit Live-Daten, nur was der Drucker meldet, nur während er arbeitet oder heizt ----
const MESSSTELLEN = [['duese', T('Nozzle'), 'dueseZiel'], ['bett', T('Bed'), 'bettZiel'], ['kammer', T('Chamber'), null]];

// Arbeitet er (vorbereiten, druckt, Pause, Störung), stehen alle Messstellen auf der Karte. Sonst nur die mit
// gesetztem Ziel (heizt oder hält – am Ziel ruhig dank TEMP_TOLERANZ): frei, abnehmen und offline kühlt er ab,
// jede Sekunde ein anderer Wert hieße jede Sekunde eine neue Karte per SSE (samt Formular „Platte ist leer":
// ein Klick darauf ginge verloren) – auch wenn nach dem Druck nur das Bett sein Ziel hält. Genau: Detailseite.
function messstellen(e) {
  const z = e.zustand || {};
  if (!hatLiveDaten(z)) return [];
  if (TEMP_AKTIV.has(z.status) || e.gruppe === 'stoerung') return MESSSTELLEN;
  const tp = z.temp || {};
  return MESSSTELLEN.filter(([, , ziel]) => ziel && tp[ziel] != null && Number(tp[ziel]) > 0);
}

// im-soll: Ziel gesetzt und erreicht (± TEMP_TOLERANZ) – die Listenansicht klemmet solche Werte aus
function imSoll(ist, ziel) {
  const i = Number(ist);
  const z = Number(ziel);
  return ist != null && ziel != null && Number.isFinite(i) && Number.isFinite(z) && z > 0 && Math.abs(i - z) <= TEMP_TOLERANZ;
}

function tempsHtml(e) {
  const tp = (e.zustand || {}).temp || {};
  const kacheln = messstellen(e).map(([k, name, ziel]) => {
    const wert = tempKarte(tp[k], ziel ? tp[ziel] : null);
    const soll = ziel && imSoll(tp[k], tp[ziel]) ? ' im-soll' : '';
    return wert ? `<div class="temp t-${k}${soll}">${symbol('thermometer', { groesse: 18 })}<span class="t-name">${tx(name)}</span>`
      + `<b>${esc(wert)}</b></div>` : '';
  }).filter(Boolean);
  return kacheln.length ? `${mikroLabel(t('Temperatures'))}<div class="temps">${kacheln.join('')}</div>` : '';
}

// ---- 5. FILAMENT ----

const prozentVon = (rest, netto) => (Number(netto) > 0
  ? Math.round(Math.max(0, Math.min(100, (Number(rest) / Number(netto)) * 100))) : null);

const farbPunkt = (farbe) => (HEX.test(farbe || '')
  ? `<i class="rz-farbe" style="background:${farbe}"></i>` : '<i class="rz-farbe ohne"></i>');

// Rolle am Platz: Farbe (aus der Datenbank, sonst wie der Drucker sie meldet), Material, Marke, Rest
function rollenZeile(e) {
  const r = e.rolle;
  const z = e.zustand || {};
  const slot = (z.slots || []).find((s) => s && s.aktiv) || (z.slots || []).find((s) => s && s.slot === 'ext') || null;
  const farbe = HEX.test(r.farbe_hex || '') ? r.farbe_hex : (slot && slot.farbe) || null;
  const p = prozentVon(r.rest_g, r.netto_g);
  const zusatz = [r.marke, r.farbe].filter(Boolean).join(' · ');
  return `<div class="rolle-zeile">${farbPunkt(farbe)}`
    + `<span class="rz-name"><b>${esc(r.material || t('Spool'))}</b>${zusatz ? ` ${esc(zusatz)}` : ''}</span>`
    + `<span class="rz-rest"><b>${esc(gewichtKurz(r.rest_g))}</b>${p != null ? ` · ${p} %` : ''}</span>`
    + `${p != null ? `<span class="rz-balken${p <= 10 ? ' wenig' : ''}"><i style="width:${p}%"></i></span>` : ''}</div>`;
}

// Rollen-Hinweise (Kästchen): nicht erfasst (fehlt), laut Buchung leer (unklar), reicht nicht (knapp) –
// jedes mit eigener Klasse: Größe S zeigt alle drei einzeilig (uebersicht.js)
function rolleHinweisHtml(e, jetzt) {
  if (!e.rolle) return `<div class="rolle fehlt"><a href="/filament">${tx('Spool not recorded')}</a></div>`;
  // Rest laut Buchung ≤ 0: Die Buchung ist eine Schätzung – kein roter Alarm,
  // sondern ein Hinweis, die Rolle nachzuwiegen bzw. den Wechsel zu buchen
  // (gewogen wird erst nach dem Druck, sonst zählt der laufende doppelt)
  if (e.rolleLeer) {
    return `<div class="rolle unklar">${tx('Spool empty according to bookings')} – <a href="/filament">${tx('weigh it after the print or book a change')}</a></div>`;
  }
  // bleibt bis zum Druckende stehen; „empty at about today 18:20" nur mit Restzeit und nicht in der Pause
  if (e.knapp) {
    const drauf = Number.isFinite(e.rolleJetzt_g) ? e.rolleJetzt_g : e.rolle.rest_g;
    const wann = Number.isFinite(e.leerUm) ? ` – ${th('empty at about {zeit}', { zeit: `<b>${esc(endeText(e.leerUm, jetzt))}</b>` })}` : '';
    return `<div class="rolle knapp">⚠ ${tx('Spool is not enough for this print')}${wann}`
      + ` (${tx('about {drauf} left, needs about {bedarf} more', { drauf: gewichtKurz(drauf), bedarf: gewichtKurz(e.restBedarf_g) })})</div>`;
  }
  return '';
}

// AMS: nur, wenn der Drucker Fächer meldet (mit nur externer Rolle nie)
function amsHtml(z) {
  const faecher = (z.slots || []).filter((s) => s && s.slot && !/^ext/i.test(String(s.slot)));
  if (!faecher.length) return '';
  return `<div class="ams">${faecher.map((s) => {
    const rest = s.restProzent != null && Number.isFinite(Number(s.restProzent)) ? ` · ${Math.round(Number(s.restProzent))} %` : '';
    return `<span class="ams-slot${s.aktiv ? ' aktiv' : ''}">${farbPunkt(s.farbe)}<b>${esc(s.slot)}</b> ${esc(s.material || '?')}${rest}`
      + `${s.aktiv ? `<span class="vh"> (${tx('active')})</span>` : ''}</span>`;
  }).join('')}</div>`;
}

function filamentHtml(e, jetzt) {
  const z = e.zustand || {};
  if (!z.online && z.status !== 'manuell') return ''; // offline/nicht eingerichtet: nur Rauschen
  const teile = [];
  if ('rolle' in e) { // nur angereichert (sonst wüssten wir nichts über die Rolle)
    if (e.rolle) teile.push(rollenZeile(e));
    teile.push(rolleHinweisHtml(e, jetzt));
  }
  if (z.online) teile.push(amsHtml(z));
  const inhalt = teile.filter(Boolean);
  return inhalt.length ? `${mikroLabel(t('Filament'))}${inhalt.join('')}` : '';
}

// ---- 6. Meldungen und Hinweise ----

// Code klein; ohne Text verlinkt er Bambus Wiki-Seite zum HMS-Code (die Nummer ist dann die einzige Angabe)
function codeHtml(f) {
  if (!f.code) return '';
  const wiki = !f.text && wikiLink(f.code);
  return wiki ? ` <a class="hms-code" href="${esc(wiki)}" target="_blank" rel="noopener noreferrer" title="${esc(t('Look it up in the Bambu wiki'))}">${esc(f.code)}</a>`
    : ` <span class="hms-code">${esc(f.code)}</span>`;
}

// HMS/Fehler: deutscher Text zuerst, Code klein; höchstens `anzahl` Kästchen, dann „+ n weitere"
function fehlerHtml(e, anzahl = 2) {
  const z = e.zustand || {};
  const d = e.drucker || {};
  const alle = (z.fehler || []).filter(aufKachel);
  const zeilen = alle.slice(0, anzahl).map((f) =>
    `<div class="hms${meldungRot(f, z) ? '' : ' leicht'}"><span class="hms-text">${esc(f.text || t('Error'))}</span>${codeHtml(f)}</div>`);
  const mehr = alle.length - zeilen.length;
  if (mehr > 0 && d.id != null) {
    zeilen.push(`<a class="mehr-meldungen" href="${esc(`${druckerHref(d)}#werte-${d.id}`)}">+ ${txn(mehr, '{n} more message', '{n} more messages')}</a>`);
  }
  return zeilen.join('');
}

function meldungenHtml(e) {
  const d = e.drucker || {};
  const z = e.zustand || {};
  const teile = [];
  if (z.status === 'manuell') {
    // der bekannte Hinweis (unten) sagt es schon genauer
    if (!d.bekannt_hinweis) teile.push(`<div class="hinweis">${tx('No live connection – add prints in the log.')}</div>`);
  } else if (nichtEingerichtet(z)) {
    // Statusband sagt „Not set up" – hier nur, was fehlt
    teile.push(`<div class="hinweis">${esc(wasFehlt(z.hinweis))}</div>`);
  } else {
    teile.push(fehlerHtml(e));
    // Hinweis: bei Störung/Pause steht er schon im Band, bei veralteten Daten ebenso
    if (z.hinweis && !z.veraltet && e.gruppe !== 'stoerung' && e.gruppe !== 'pause') {
      teile.push(`<div class="hinweis${e.gruppe === 'offline' ? ' wichtig' : ''}">${esc(z.hinweis)}</div>`);
    }
  }
  if (d.bekannt_hinweis) teile.push(`<div class="hinweis">ℹ ${esc(bekanntText(d.bekannt_hinweis))}</div>`);
  teile.push(bekanntFormHtml(e));
  return teile.filter(Boolean).join('');
}

// Offline und nicht bekannt → „Als bekannt markieren" (grau statt rot, raus aus „Braucht dich");
// mit bekanntem Hinweis → „Hinweis entfernen" (eigener Text: mit Rückfrage). Ein Klick, ohne
// Neuverbindung (POST /drucker/:id/bekannt). „Bewusst ausgeschaltet" endet, sobald er wieder online ist.
function bekanntFormHtml(e) {
  const d = e.drucker || {};
  const setzen = !d.bekannt_hinweis && e.gruppe === 'offline';
  if (!setzen && !d.bekannt_hinweis) return '';
  const frage = !setzen && d.bekannt_hinweis !== BEKANNT_AUS ? ` data-bestaetigen="${esc(t('Remove the note “{hinweis}”?', { hinweis: d.bekannt_hinweis }))}"` : '';
  return `<form class="bekannt-form" method="post" action="/drucker/${esc(encodeURIComponent(d.id))}/bekannt"${frage}>`
    + `<input type="hidden" name="hinweis" value="${setzen ? esc(BEKANNT_AUS) : ''}">`
    + `<button class="klein zweit" type="submit">${esc(setzen ? t('Mark as known') : t('Remove note'))}</button></form>`;
}

// Inhalt von .dk-info. kamera: false → ohne Kamerabild und Kamera-Kapsel (Detailseite)
function kachelInfo(eintrag, jetzt = Date.now(), { kamera = true } = {}) {
  const e = mitGruppe(eintrag);
  return [
    kennungHtml(e, jetzt, { kamera }),
    statusHtml(e, jetzt, { kamera }),
    platteLeerHtml(e),
    tempsHtml(e),
    filamentHtml(e, jetzt),
    meldungenHtml(e),
  ].filter(Boolean).join('\n');
}

const kachelKlassen = (e, extra = '') => `dk g-${esc(e.gruppe)} ampel-${esc(e.ampel || 'grau')}${extra ? ` ${esc(extra)}` : ''}`;

// Suchtext der Karte (data-suche, Suche im Browser): Name, Teil und Datei des laufenden Drucks –
// klein und mit ss statt ß (groß geschrieben wird aus „ß" „SS"; app.js faltet die Eingabe genauso)
function suchText(eintrag) {
  const e = mitGruppe(eintrag);
  const d = e.drucker || {};
  const z = e.zustand || {};
  const job = MIT_JOB.has(z.status);
  return [d.name, job && e.teil ? e.teil.name : null, job ? z.datei : null]
    .filter((x) => x != null && x !== '').map(String).join(' ')
    .toLocaleLowerCase('de-DE').replace(/ß/g, 'ss').replace(/\s+/g, ' ').trim();
}

// ganze Karte. optionen: { kamera: false } (Detailseite), klasse: zusätzliche Klasse
function kachel(eintrag, jetzt = Date.now(), { kamera = true, klasse = '' } = {}) {
  const e = mitGruppe(eintrag);
  const d = e.drucker || {};
  const id = esc(d.id);
  return `<article class="${kachelKlassen(e, klasse)}" id="k-${id}" data-id="${id}" data-gruppe="${esc(e.gruppe)}"`
    + ` data-name="${esc(d.name)}" data-suche="${esc(suchText(e))}">
  <a class="dk-kopf" id="kopf-${id}" href="${esc(druckerHref(d))}">${kachelKopf(e, jetzt)}</a>
  <div class="dk-info" id="info-${id}">${kachelInfo(e, jetzt, { kamera })}</div>
</article>`;
}

// Detailseite: alle Live-Werte als Tabelle (per SSE-Ereignis „werte" aktualisiert)
function werteHtml(eintrag) {
  const z = (eintrag && eintrag.zustand) || {};
  const tp = z.temp || {};
  const status = z.status || 'unbekannt';
  const zeilen = [
    [t('Status'), `${STATUS[status] ? t(STATUS[status]) : status}${z.rohStatus ? ` (${z.rohStatus})` : ''}`],
    [t('Connection'), z.online ? `online${z.sync === false ? ` (${t('state incomplete')})` : ''}` : 'offline'],
    [t('File'), z.datei || '–'],
    [t('Progress'), Number.isFinite(z.prozent) ? `${Math.round(z.prozent)} %` : '–'],
    [t('Time left'), dauer(z.restMin)],
    [t('Layer'), z.schicht != null && z.schichtenGesamt ? `${z.schicht} / ${z.schichtenGesamt}` : '–'],
    [t('Nozzle'), temp(tp.duese, tp.dueseZiel)],
    [t('Bed'), temp(tp.bett, tp.bettZiel)],
  ];
  if (tp.kammer != null) zeilen.push([t('Chamber'), temp(tp.kammer)]);
  for (const s of z.slots || []) {
    if (!s) continue;
    const rest = s.restProzent == null ? '' : ` · ${Math.round(s.restProzent)} %`;
    zeilen.push([`${t('Spool')} ${s.slot === 'ext' ? `(${t('external')})` : s.slot || ''}`, `${s.material || '?'}${rest}${s.aktiv ? ` · ${t('active')}` : ''}`]);
  }
  zeilen.push([t('Last message'), z.zeit ? uhrzeit(z.zeit) : '–']);
  if (z.hinweis) zeilen.push([t('Hint'), z.hinweis]);
  const fehler = (z.fehler || []).filter(Boolean).map((f) =>
    `<tr class="${f.stufe === 'info' ? '' : 'fehler'}"><td class="l">${esc(meldungText(f))}</td>`
    + `<td class="l mono">${esc(f.code || '')}</td><td class="l"${f.stufe ? ` title="${esc(t('Level: {stufe}', { stufe: f.stufe }))}"` : ''}>${tx(ART_TEXT[f.art] || T('Error'))}</td></tr>`).join('');
  return `<table class="tabelle werte-tabelle"><tbody>${zeilen.map(([k, v]) =>
    `<tr><td>${esc(k)}</td><td>${esc(v)}</td></tr>`).join('')}</tbody></table>`
    + (fehler ? `<h2 style="margin-top:14px;">${tx('Messages')}</h2><table class="tabelle"><tbody>${fehler}</tbody></table>` : '');
}

// ---- Hinweis-Kasten unter den Karten: Wartung, Systemhinweise, Codes ohne Text ----
const ART_TEXT = { fehler: T('Error'), hinweis: T('Hint'), wartung: T('Maintenance'), intern: T('no text') };
const ART_RANG = { hinweis: 0, wartung: 1, intern: 2 };
const meldungText = (f) => f.text || (f.art === 'intern' ? t('Internal message – Bambu has no text for it') : t('Error'));

// gleiche Meldung auf mehreren Druckern → eine Zeile: [{ code, art, text, drucker: [{ id, name }] }]
function hinweiseListe(liste) {
  const nachCode = new Map();
  for (const e of liste || []) {
    const z = (e && e.zustand) || {};
    if (!z.online) continue; // offline: alter Stand, nicht mehr aktuell
    for (const f of z.fehler || []) {
      if (!f || !(f.art in ART_RANG)) continue;
      const k = nachCode.get(f.code) || { code: f.code, art: f.art, text: meldungText(f), drucker: [] };
      if (!k.drucker.some((d) => d.id === e.drucker.id)) k.drucker.push({ id: e.drucker.id, name: e.drucker.name });
      nachCode.set(f.code, k);
    }
  }
  const nachName = (a, b) => String(a.name).localeCompare(String(b.name), 'de', { numeric: true });
  return [...nachCode.values()]
    .map((h) => ({ ...h, drucker: h.drucker.sort(nachName) }))
    .sort((a, b) => ART_RANG[a.art] - ART_RANG[b.art] || String(a.code).localeCompare(String(b.code)));
}

// Inhalt des Kastens ('' = keine Meldungen); nurArten: nur diese Arten (z. B. ['wartung'] – /wartung teilt so auf)
function hinweiseHtml(liste, { nurArten = null } = {}) {
  const eintraege = hinweiseListe(liste).filter((h) => !nurArten || nurArten.includes(h.art));
  if (!eintraege.length) return '';
  // ohne Text: die Nummer ist die einzige Angabe – statt dreimal derselbe Satz (Erklärung unten)
  const zeile = (h) => `<li class="hw hw-${esc(h.art)}"><span class="hw-art">${tx(ART_TEXT[h.art])}</span>`
    + (h.art === 'intern' ? `<span class="hw-text mono">${esc(h.code)}</span>` : `<span class="hw-text">${esc(h.text)}</span>`)
    + `<span class="hw-drucker">${h.drucker.map((d) => `<a href="/drucker/${esc(encodeURIComponent(d.id))}">${esc(d.name)}</a>`).join(', ')}</span>`
    + (h.art === 'intern' ? '' : `<span class="hw-code">${esc(h.code)}</span>`) + '</li>';
  const mitText = eintraege.filter((h) => h.art !== 'intern');
  const ohneText = eintraege.filter((h) => h.art === 'intern');
  const arten = new Set(eintraege.map((h) => h.art));
  const notizen = [
    t('These raise no alarm and do not show as a fault.'),
    arten.has('wartung') ? t('Maintenance done? Confirm it on the printer – as long as it reports it, it stays here.') : '',
    arten.has('intern') ? t('“no text”: Bambu has no description for these numbers – they are only here for completeness.') : '',
  ].filter(Boolean);
  // Codes ohne Text sagen nichts → eingeklappt; die Erklärung hinter „Was heißt das?"
  const intern = ohneText.length
    ? `<details class="hw-ohne"><summary>${txn(ohneText.length, '{n} code without text', '{n} codes without text')}</summary>`
      + `<ul class="hw-liste">${ohneText.map(zeile).join('')}</ul></details>` : '';
  return `${mitText.length ? `<ul class="hw-liste">${mitText.map(zeile).join('')}</ul>` : ''}${intern}`
    + `<details class="hw-notiz"><summary>${tx('What does this mean?')}</summary><p class="klein">${notizen.map(esc).join(' ')}</p></details>`;
}

// Gesamtzeile in der Seitenleiste: „1 fault · 2 to clear · 3 printing · 2 idle"
function gesamtText(liste) {
  const z = zaehlen(liste);
  const teile = [];
  if (z.stoerung) teile.push(tn(z.stoerung, '{n} fault', '{n} faults'));
  if (z.abnehmen) teile.push(t('{n} to clear', { n: z.abnehmen }));
  if (z.pause) teile.push(t('{n} paused', { n: z.pause }));
  if (z.offline) teile.push(t('{n} offline', { n: z.offline }));
  if (z.druckt) teile.push(t('{n} printing', { n: z.druckt }));
  if (z.frei) teile.push(t('{n} idle', { n: z.frei }));
  return teile.join(' · ') || tn((liste || []).length, '{n} printer', '{n} printers');
}

// Live-Zusammenfassung im Kopf der Drucker-Seite: je Gruppe mit Druckern eine Kapsel
// „● 2 need you" (Punkt in der Farbe des Statusbands). SSE „gesamt" bringt sie fertig mit.
// Ampel wie die Filter-Chips: Störung (mit offline) · braucht dich (abnehmen, Pause, frei) · druckt
const ZUSAMMENFASSUNG = [
  ['stoerung', T('fault'), T('faults')], ['dich', T('needs you'), T('need you')], ['druckt', T('is printing'), T('are printing')],
];
function zusammenfassungHtml(liste) {
  const z = zaehlen(liste);
  return ZUSAMMENFASSUNG.filter(([g]) => z[`ampel_${g}`] > 0).map(([g, eins, mehr]) => {
    const n = z[`ampel_${g}`];
    return `<span class="pill zf-pill zf-${g}"><i class="zf-punkt"></i><b>${n}</b> ${tx(n === 1 ? eins : mehr)}</span>`;
  }).join('');
}

// „today 17:45 · in 2 h 13" für „Next done: P2S-3 · …"
function naechsterText(n, jetzt = Date.now()) {
  if (!n) return '';
  return `${endeText(n.ende, jetzt)} · ${t('in {dauer}', { dauer: dauerKurz(n.restMin) })}`;
}

module.exports = {
  kachel, kachelKopf, kachelInfo, kachelKlassen, kapselnHtml, werteHtml, gesamtText, zusammenfassungHtml, naechsterText,
  statusText, dateiKurz, modellText, modellName, suchText, tempKarte, VERALTET_MS, hinweiseListe, hinweiseHtml,
};
