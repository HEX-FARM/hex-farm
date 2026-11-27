// ============================================================
//  Drucker-Detail: Seitenkopf mit Modell und denselben Kapseln wie auf der Karte (live),
//  links Kamera und alle Live-Werte (Temperaturen, Schicht …), rechts dieselbe Karte wie auf
//  der Drucker-Seite, Stammdaten, letzte Drucke (mit Teil-Bild), Statusverlauf, Ereignisse.
//  Ab 1100 px zwei Spalten, darunter eine.
//  POST /drucker/:id/platte-leer – mit Accept: application/json als JSON
//  (Knopf direkt auf der Karte, app.js), sonst Weiterleitung.
//  POST /drucker/:id/bekannt – „Bewusst ausgeschaltet" für einen offline Drucker setzen oder (leer) entfernen; ohne
//  Neuverbindung der Drucker, danach Weiterleitung zur Übersicht (oder „weiter").
// ============================================================
const { rahmen, esc } = require('../rahmen');
const { kachel, kapselnHtml, modellText, modellName, werteHtml } = require('../kachel');
const { dauer, gramm, endeText } = require('../format');
const kachelDaten = require('../kachelDaten');
const auth = require('../auth');
const { ergebnisKapsel } = require('./protokoll');
const { seitenKopf, abschnitt, leer } = require('../muster');
const { modellSymbol } = require('../symbole');
const { leiste } = require('../abzeichen');
const { BEKANNT_AUS } = require('../../drucker/normalform');

const STIL = `<style>
  .detail-raster { display:grid; grid-template-columns:minmax(0, 1fr); gap:16px 18px; align-items:start; }
  .detail-spalte { display:flex; flex-direction:column; gap:16px; min-width:0; }
  .detail-raster section { margin:0; }
  @media (min-width:1100px) { .detail-raster { grid-template-columns:minmax(0, 1fr) minmax(0, 1fr); } }
  /* eine Spalte: die Karte gleich unter die Kamera, die Live-Werte danach (dort ist nichts anzutippen) */
  @media (max-width:1099px) {
    .detail-spalte { display:contents; }
    .detail-raster > .detail-spalte > * { order:2; }
    .detail-raster .kamera-karte { order:0; }
    .detail-raster .dk.detail { order:1; }
  }
  .dt-kopfzeile { display:flex; flex-wrap:wrap; align-items:center; gap:6px 12px; }
  .dt-modell { font-weight:800; color:var(--text); }
  .dt-kopfzeile .kamera-pill { display:none; } /* die Kamera steht auf dieser Seite schon groß */
  .kamera-karte { padding:0; overflow:hidden; }
  .kamera-karte .kamera-gross { width:100%; aspect-ratio:16/9; object-fit:contain; background:#111; display:block; }
  .kamera-leiste { display:flex; flex-wrap:wrap; align-items:center; gap:8px 10px; padding:12px 14px; }
  .kamera-karte .kamera-grund { margin:12px 14px 0; }
  .kamera-karte .leerstand { padding:22px 16px; }
  .ld-teil { display:flex; align-items:center; gap:10px; min-width:0; }
  /* lange Dateinamen ohne Katalogteil umbrechen – sonst wird die Tabelle breiter als ihre Spalte */
  .ld-teil > div { min-width:0; overflow-wrap:anywhere; }
  .ld-teil .mono { overflow-wrap:anywhere; }
  .ld-bild { width:40px; height:40px; flex:none; border-radius:6px; object-fit:contain; background:var(--balken); }
  /* Zustand der Zeile als Streifen links wie im Protokoll – auf getönter Fläche verschwände die Kapsel des Ergebnisses */
  .letzte-drucke tr.pruefen td, .letzte-drucke tr.fehler td { background:none; }
  .letzte-drucke tr.pruefen > td:first-child { box-shadow:inset 4px 0 0 var(--gelb); }
  .letzte-drucke tr.fehler > td:first-child { box-shadow:inset 4px 0 0 var(--rot); }
  @media (max-width:760px) {
    .letzte-drucke .karten-handy tr.pruefen, .letzte-drucke .karten-handy tr.fehler { background:none; }
    .letzte-drucke tr.pruefen { border-left:4px solid var(--gelb); }
    .letzte-drucke tr.fehler { border-left:4px solid var(--rot); }
    .letzte-drucke tr.pruefen > td:first-child, .letzte-drucke tr.fehler > td:first-child { box-shadow:none; }
  }
  .zeit-zelle { white-space:nowrap; }
</style>`;

function seiteDrucker(ctx, id, { meldung = '', jetzt = Date.now() } = {}) {
  const roh = ctx.manager.eintrag(id);
  if (!roh) return null;
  const daten = ctx.kachelDaten || kachelDaten.fuer(ctx.manager);
  const e = daten.anreichern(roh, jetzt);
  const d = e.drucker;
  const ereignisse = ctx.db.prepare(
    'SELECT zeit, art, code, text FROM ereignis WHERE drucker_id = ? ORDER BY zeit DESC LIMIT 25',
  ).all(id);
  const verlauf = ctx.db.prepare(
    'SELECT status, von, bis FROM status_intervall WHERE drucker_id = ? ORDER BY von DESC LIMIT 15',
  ).all(id);
  const drucke = ctx.db.prepare(`SELECT j.start, j.ende, j.ergebnis, j.datei, j.gramm_ist, j.geprueft, dd.name AS druckdatei,
      dd.id AS druckdatei_id, dd.bild_stand
    FROM job j LEFT JOIN druckdatei dd ON dd.id = j.druckdatei_id WHERE j.drucker_id = ?
    ORDER BY COALESCE(j.start, j.ende) DESC, j.id DESC LIMIT 10`).all(id);
  const kamera = d.kamera && d.kamera !== 'keine';
  const href = encodeURIComponent(d.id);
  const wann = (ms) => (ms ? endeText(ms, jetzt) : '–');

  // Teil-Bild aus dem Katalog (wie auf der Karte); ohne Bild ein leeres Feld, damit die Zeilen fluchten
  const teilBild = (j) => (j.druckdatei_id != null && j.bild_stand
    ? `<img class="ld-bild" src="/bilder/druckdatei/${esc(encodeURIComponent(j.druckdatei_id))}.png?v=${esc(encodeURIComponent(String(j.bild_stand)))}" alt="" width="40" height="40" loading="lazy">`
    : '<span class="ld-bild" aria-hidden="true"></span>');

  const kameraKarte = `<section class="kamera-karte">
    ${kamera
    ? `<img class="kamera kamera-gross" id="live" data-live="${esc(d.id)}" alt="Kamera ${esc(d.name)}">
       <div class="hinweis kamera-grund" id="kamera-grund" role="status" hidden></div>
       <div class="kamera-leiste">
         <button class="klein haupt" type="button" data-aktion="live-an">Live ansehen</button>
         <form method="post" action="/kamera/${href}/freigeben"><button class="klein aus" type="submit">Kamera freigeben</button></form>
         <span class="klein">„Freigeben" beendet die Verbindung sofort, z. B. für die Live-Ansicht in Bambu Studio.</span>
       </div>`
    : leer({ symbol: 'kamera', text: 'Keine Kamera eingerichtet.' })}
  </section>`;

  const stammdaten = abschnitt({
    titel: 'Stammdaten',
    inhalt: `<table class="tabelle"><tbody>
    <tr><td>Modell</td><td>${esc(modellName(d.modell))}</td></tr>
    <tr><td>Anbindung</td><td>${esc(ctx.config.SIM_ALLE ? 'sim (SIM_ALLE)' : d.adapter)}</td></tr>
    <tr><td>Adresse</td><td class="mono">${esc(d.host || '–')}</td></tr>
    <tr><td>Kamera</td><td>${esc(d.kamera)}</td></tr>
    <tr><td>PrintFlow3D</td><td>${d.printflow ? 'ja' : 'nein'}</td></tr>
  </tbody></table>`,
  });

  const letzteDrucke = abschnitt({
    titel: 'Letzte Drucke', klasse: 'letzte-drucke',
    aktionen: `<a class="klein" href="/protokoll?drucker=${esc(href)}&amp;tage=30">Alle im Protokoll →</a>`,
    // am Handy wird jede Zeile eine Karte (.karten-handy): Teil mit Bild als Titel, darunter die Werte
    inhalt: drucke.length ? `<div class="breit"><table class="tabelle karten-handy"><thead><tr><th class="l">Teil / Datei</th>
    <th class="l">Start</th><th class="l">Ergebnis</th><th>Dauer</th><th>Gramm</th></tr></thead><tbody>
    ${drucke.map((j) => `<tr class="${j.ergebnis === 'fehlgeschlagen' || j.ergebnis === 'abgebrochen' ? 'fehler' : j.geprueft ? '' : 'pruefen'}">
      <td class="l"><div class="ld-teil">${teilBild(j)}<div>${esc(j.druckdatei || j.datei || '–')}`
      + `${j.druckdatei && j.datei ? `<div class="klein mono">${esc(j.datei)}</div>` : ''}</div></div></td>
      <td class="l zeit-zelle" data-label="Start">${esc(wann(j.start))}</td>
      <td class="l" data-label="Ergebnis">${ergebnisKapsel(j.ergebnis)}</td>
      <td class="zeit-zelle" data-label="Dauer">${esc(j.start && (j.ende || j.ergebnis === 'laeuft') ? dauer(((j.ende || jetzt) - j.start) / 60000) : '–')}</td>
      <td data-label="Gramm">${esc(gramm(j.gramm_ist))}</td></tr>`).join('')}
  </tbody></table></div>` : '<p class="leer">Noch keine Drucke erfasst.</p>',
  });

  const statusverlauf = abschnitt({
    titel: 'Statusverlauf',
    inhalt: verlauf.length ? `<table class="tabelle"><thead><tr><th>Status</th><th>seit</th><th>Dauer</th></tr></thead><tbody>
    ${verlauf.map((v) => `<tr><td>${esc(v.status)}</td><td class="zeit-zelle">${esc(wann(v.von))}</td>
      <td>${esc(dauer(((v.bis || jetzt) - v.von) / 60000))}</td></tr>`).join('')}
  </tbody></table>` : '<p class="leer">Noch kein Verlauf.</p>',
  });

  const ereignisListe = abschnitt({
    titel: 'Ereignisse',
    inhalt: ereignisse.length ? `<div class="breit"><table class="tabelle"><tbody>
    ${ereignisse.map((v) => `<tr class="${v.art === 'fehler' ? 'fehler' : ''}"><td class="zeit-zelle">${esc(wann(v.zeit))}</td>
      <td class="l">${esc(v.art)}</td><td class="l mono">${esc(v.code || '')}</td><td class="l">${esc(v.text || '')}</td></tr>`).join('')}
  </tbody></table></div>` : '<p class="leer">Keine Ereignisse.</p>',
  });

  const inhalt = `${STIL}
<div class="detail-raster">
  <div class="detail-spalte">
    ${kameraKarte}
    ${abschnitt({ titel: 'Live-Werte', inhalt: `<div id="werte-${esc(d.id)}" data-werte="${esc(d.id)}">${werteHtml(e)}</div>` })}
  </div>
  <div class="detail-spalte">
    ${kachel(e, jetzt, { kamera: false, klasse: 'detail' })}
    ${stammdaten}
    ${letzteDrucke}
    ${statusverlauf}
    ${ereignisListe}
  </div>
</div>`;
  // Kapseln im Kopf: app.js übernimmt sie bei jeder Live-Aktualisierung aus der Karte (id kopf-pills-<id>)
  const kopf = seitenKopf({
    symbol: modellSymbol(d.modell),
    titel: d.name,
    unterzeileHtml: `<span class="dt-kopfzeile"><span class="dt-modell">${esc(modellText(d))}</span>`
      + `<span class="pills" id="kopf-pills-${esc(d.id)}">${kapselnHtml(e, jetzt, { kamera: false })}</span></span>`,
    zurueck: { href: '/', text: 'Drucker' },
  });
  return rahmen('drucker', inhalt, { titel: `HEX-FARM · ${d.name}`, meldung, ...leiste(ctx), kopf });
}

// Meldung an einen (sicheren, relativen) Pfad hängen
function mitMeldung(pfad, meldung) {
  const ohneAnker = String(pfad).split('#')[0] || '/';
  return `${ohneAnker}${ohneAnker.includes('?') ? '&' : '?'}m=${encodeURIComponent(meldung)}`;
}

// „Platte ist leer": nur, solange der Drucker wirklich auf „fertig" steht –
// sonst würde der Fingerabdruck eines schon laufenden neuen Drucks gemerkt.
function platteLeer(ctx, id) {
  const e = ctx.manager.eintrag(id);
  if (!e) return { status: 404, ok: false, meldung: 'Drucker nicht gefunden.' };
  const roh = ctx.manager.zustaende && ctx.manager.zustaende.get(id);
  if (e.zustand.status === 'fertig') {
    ctx.manager.platteLeer(id);
    return { status: 200, ok: true, meldung: `${e.drucker.name}: Platte als leer markiert.` };
  }
  if (roh && (roh.status === 'fertig' || roh.status === 'fehler') && e.zustand.status === 'bereit') {
    return { status: 200, ok: true, meldung: `${e.drucker.name}: Platte war schon als leer markiert.` };
  }
  return { status: 409, ok: false, meldung: `${e.drucker.name} ist nicht mehr fertig – nichts zu tun.` };
}

function routen(app, ctx) {
  app.get('/drucker/:id', (req, res) => {
    const html = seiteDrucker(ctx, req.params.id, { meldung: req.query.m || '' });
    if (!html) return res.status(404).send('Drucker nicht gefunden');
    return res.send(html);
  });
  app.post('/drucker/:id/platte-leer', (req, res) => {
    const id = req.params.id;
    const erg = platteLeer(ctx, id);
    if (/application\/json/i.test(req.get('accept') || '')) {
      return res.status(erg.status).set('Cache-Control', 'no-store').json({ ok: erg.ok, meldung: erg.meldung });
    }
    if (erg.status === 404) return res.status(404).send('Drucker nicht gefunden');
    const weiter = req.body && req.body.weiter ? auth.sichererPfad(req.body.weiter) : `/drucker/${encodeURIComponent(id)}`;
    return res.redirect(303, mitMeldung(weiter, erg.meldung));
  });
  // „Bekannter Hinweis" setzen oder (leer) entfernen – nur Anzeige, die Drucker bleiben verbunden.
  // Ohne Touch-ID-Bestätigung nur das, was die Karte anbietet: entfernen, oder „Bewusst ausgeschaltet"
  // für einen Drucker, der gerade offline ist. Eigene Texte (dämpfen Störungen dauerhaft) nur in den
  // Einstellungen – sonst könnte eine gestohlene Sitzung die Alarme aller Drucker abschalten.
  app.post('/drucker/:id/bekannt', (req, res) => {
    const id = req.params.id;
    const d = ctx.manager.drucker && ctx.manager.drucker.get(id);
    if (!d) return res.status(404).send('Drucker nicht gefunden');
    const text = String((req.body && req.body.hinweis) || '').trim();
    const z = ctx.manager.zustaende && ctx.manager.zustaende.get(id);
    const offline = !z || z.online === false;
    if (text && !(text === BEKANNT_AUS && offline)) {
      return res.status(403).send('Abgelehnt: hier nur „Bewusst ausgeschaltet" für einen offline Drucker – eigene Hinweise bitte in den Einstellungen.');
    }
    ctx.manager.bekanntSetzen(id, text);
    const weiter = req.body && req.body.weiter ? auth.sichererPfad(req.body.weiter) : '/';
    const meldung = d.bekannt_hinweis ? `${d.name}: als bekannt markiert („${d.bekannt_hinweis}“).` : `${d.name}: Hinweis entfernt.`;
    return res.redirect(303, mitMeldung(weiter, meldung));
  });
}

module.exports = { seiteDrucker, routen, mitMeldung };
