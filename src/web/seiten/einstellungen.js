// ============================================================
//  EINSTELLUNGEN – Drucker verwalten, Betrieb, Darstellung, Zugang & Geräte, Push-Meldungen,
//  Kamera-Status, Nur-Lese-Nachweis, System. Zugangscodes stehen NIE hier, nur in der .env.
//  Eine Seite mit Karten; die Unternavigation (Sprungmarken) steht am Desktop links und bleibt
//  stehen, schmaler als waagerechte Leiste oben (app.js markiert den Abschnitt, der oben steht).
// ============================================================
const fs = require('fs');
const path = require('path');
const { rahmen, esc } = require('../rahmen');
const { einstellung, einstellungSetzen } = require('../../db');
const { datumZeit, dauerKurz } = require('../format');
const auth = require('../auth');
const passkey = require('../passkey');
const geheim = require('../../geheim');
const vorgaben = require('../../vorgaben');
const { zugang } = require('../../config');
const push = require('./push');
const {
  seitenKopf, themaWahl, abschnitt, pill, leer,
} = require('../muster');
const { modellText } = require('../kachel');
const { symbol } = require('../symbole');
const { leiste } = require('../abzeichen');
const verkaufModul = require('../../plan/verkauf');
const { standLesen } = require('../../packstation');
const { name: QUELLE, auswahl: QUELLE_AUSWAHL } = require('../../packstation/name');
const { tabelleQuelle } = require('../../drucker/hms');
const sprache = require('../../sprache');

const { t, tx, th, tn, T } = sprache;

const ADAPTER = ['bambu', 'moonraker', 'creality', 'manuell'];
const KAMERA = ['rtsps', 'bambu6000', 'url', 'keine'];
const MODELLE = ['P2S', 'A1', 'A2L', 'ENDER5MAX', 'X1C', 'P1S', 'H2D', 'ANDERE'];
// Anzeige der Werte, die nicht für sich stehen (deutsch die Werte selbst)
const WERT_TEXT = { manuell: T('manual'), keine: T('none'), ANDERE: T('OTHER') };

// Unternavigation: [Sprungmarke, Symbol, Text] in der Reihenfolge der Karten
const UNTERBEREICHE = [
  ['drucker', 'drucker', T('Printers')], ['betrieb', 'regler', T('Operation')], ['abnehmen', 'thermometer', T('Clear plate')],
  ['darstellung', 'thema', T('Appearance')],
  ['zugang', 'schluessel', T('Access & devices')], ['push', 'glocke', T('Push notifications')], ['kameras', 'kamera', T('Cameras')],
  ['nurlesen', 'auge', T('Read-only record')], ['system', 'system', T('System')],
];
const unterNavigation = () => `<nav class="einst-nav" aria-label="${esc(t('Settings'))}" data-sprungmarken>${UNTERBEREICHE.map(([id, sym, text], i) =>
  `<a href="#${id}"${i ? '' : ' aria-current="location"'}>${symbol(sym)}<span>${esc(t(text))}</span></a>`).join('')}</nav>`;

const STIL = `<style>
  .formular { display:grid; grid-template-columns:repeat(auto-fill, minmax(200px, 1fr)); gap:10px 14px; padding:12px 0; align-items:end; }
  .formular label { display:flex; flex-direction:column; gap:4px; font-size:13px; color:var(--leise); }
  .formular label.haken { flex-direction:row; align-items:center; gap:8px; color:var(--text); }
  .formular input:not([type=checkbox]), .formular select { width:100%; }
  details.bearbeiten { border-top:1px solid var(--linie); padding:10px 0; }
  details.bearbeiten summary { cursor:pointer; font-weight:700; }
  details.bearbeiten:first-of-type { margin-top:12px; }
  .einst-drucker td { vertical-align:middle; }
  /* Unternavigation: schmal eine waagerechte Leiste oben (wie Reiter), ab 1100 px links und stehend */
  .einst { display:grid; grid-template-columns:minmax(0, 1fr); column-gap:24px; }
  .einst-nav { display:flex; gap:2px 18px; overflow-x:auto; scrollbar-width:none; border-bottom:1px solid var(--linie); }
  .einst-nav::-webkit-scrollbar { display:none; }
  .einst-nav a { display:inline-flex; align-items:center; gap:8px; flex:none; min-height:44px; padding:10px 2px 8px; margin-bottom:-1px;
                 border-bottom:3px solid transparent; font-size:14px; font-weight:800; color:var(--leise); text-decoration:none; white-space:nowrap; }
  .einst-nav a .sym { width:18px; height:18px; flex:none; }
  .einst-nav a:hover { color:var(--text); }
  .einst-nav a[aria-current] { color:var(--text); border-bottom-color:var(--gold); }
  .einst-nav a[aria-current] .sym { color:var(--gold); }
  @media (min-width:1100px) {
    .einst { grid-template-columns:220px minmax(0, 1fr); align-items:start; }
    .einst-nav { position:sticky; top:16px; flex-direction:column; gap:2px; margin:16px 0; padding:0 12px 0 0; overflow:visible;
                 border-bottom:0; border-right:1px solid var(--linie); }
    .einst-nav a { min-height:42px; padding:0 12px; margin:0; border-bottom:0; border-radius:10px; font-size:15px; font-weight:700; }
    .einst-nav a:hover { background:var(--flaeche); }
    .einst-nav a[aria-current] { background:var(--flaeche); box-shadow:inset 3px 0 0 var(--gold), var(--schatten); }
    .einst-inhalt > section { scroll-margin-top:16px; }
  }
  /* Push-Meldungen: Knöpfe, Anlässe als Haken-Liste, Ruhezeit als eigener Block */
  .push-knoepfe { display:flex; flex-wrap:wrap; gap:8px; margin:4px 0; }
  .push-anlaesse { margin:0; }
  .haken-liste { display:grid; grid-template-columns:repeat(auto-fill, minmax(min(280px, 100%), 1fr)); gap:2px 18px; margin:0 0 12px; }
  .push-anlaesse label.haken { display:flex; align-items:center; gap:10px; min-height:36px; line-height:1.3; }
  .push-anlaesse input[type=checkbox] { width:20px; height:20px; margin:0; accent-color:var(--gold); }
  .ruhezeit { display:flex; flex-wrap:wrap; align-items:flex-end; gap:10px 18px; margin:0 0 12px; }
  .ruhezeit label:not(.haken) { display:flex; flex-direction:column; gap:4px; font-size:13px; color:var(--leise); }
  .ruhezeit input:not([type=checkbox]) { width:104px; }
  .ruhezeit .dringend { flex:1 1 100%; }
  @media (max-width:760px) {
    /* Zeilen „Beschriftung – Wert" untereinander: lange Adressen und Pfade brechen sonst mitten im Wort */
    .einst .zeile { flex-direction:column; align-items:flex-start; gap:4px; }
    .einst .zeile > :first-child { min-width:0; font-size:13px; color:var(--leise); }
    .push-knoepfe button { flex:1 1 100%; }
    .push-anlaesse input[type=checkbox] { width:24px; height:24px; }
  }
</style>`;

// Text der Option = Wert; wo die Anzeige anders lautet (WERT_TEXT), steht der Wert im value-Attribut
const auswahl = (name, werte, aktuell) => `<select name="${name}">${werte.map((w) => {
  const text = WERT_TEXT[w] ? t(WERT_TEXT[w]) : w;
  return `<option${text === w ? '' : ` value="${esc(w)}"`}${w === aktuell ? ' selected' : ''}>${esc(text)}</option>`;
}).join('')}</select>`;
const wertText = (w) => (WERT_TEXT[w] ? t(WERT_TEXT[w]) : w);

// Eingaben prüfen – nie ungeprüft in Adapter/URLs übernehmen
function druckerAusFormular(b) {
  const fehler = [];
  const d = {
    id: String(b.id || '').trim().toLowerCase(),
    name: String(b.name || '').trim().slice(0, 40),
    modell: MODELLE.includes(b.modell) ? b.modell : 'ANDERE',
    adapter: ADAPTER.includes(b.adapter) ? b.adapter : 'manuell',
    host: String(b.host || '').trim(),
    seriennummer: String(b.seriennummer || '').trim().toUpperCase(),
    kamera: KAMERA.includes(b.kamera) ? b.kamera : 'keine',
    kamera_url: String(b.kamera_url || '').trim(),
    printflow: b.printflow ? 1 : 0,
    bekannt_hinweis: String(b.bekannt_hinweis || '').trim().slice(0, 120) || null,
    aktiv: b.aktiv ? 1 : 0,
    sortierung: parseInt(b.sortierung, 10) || 0,
  };
  if (!/^[a-z0-9-]{1,30}$/.test(d.id)) fehler.push(t('ID: only a–z, 0–9 and hyphen (max. 30)'));
  if (!d.name) fehler.push(t('Name missing'));
  if (d.host && !/^[A-Za-z0-9.-]{1,253}$/.test(d.host)) fehler.push(t('Address: only an IP or host name'));
  if (d.seriennummer && !/^[A-Z0-9]{4,40}$/.test(d.seriennummer)) fehler.push(t('Serial number: only letters/digits'));
  if (d.kamera === 'url' && !/^(https?|rtsps?):\/\/[^\s"'<>]+$/.test(d.kamera_url)) fehler.push(t('The camera URL must start with http(s):// or rtsp(s)://'));
  if ((d.kamera === 'rtsps' || d.kamera === 'bambu6000') && d.adapter !== 'bambu') {
    fehler.push(t('Camera “{kamera}” only exists on Bambu printers – choose “{keine}” or “url”', { kamera: d.kamera, keine: wertText('keine') }));
  }
  if (d.kamera !== 'url') d.kamera_url = null;
  if (!d.host) d.host = null;
  if (!d.seriennummer) d.seriennummer = null;
  return { d, fehler };
}

function ausgehendZusammenfassung(liste) {
  const zaehler = new Map();
  for (const e of liste) {
    const i = e.inhalt || {};
    const art = i.pushing ? `pushing.${i.pushing.command}` : i.info ? `info.${i.info.command}`
      : i.methode ? `${i.methode} ${i.pfad || ''}`.trim() : Object.keys(i).join(',') || '?';
    zaehler.set(art, (zaehler.get(art) || 0) + 1);
  }
  return [...zaehler.entries()];
}

// „vor 12 s", „vor 3 min", „vor 2 h 10" – für den Kamera-Status
function vorText(ms, jetzt) {
  if (!Number.isFinite(ms) || ms <= 0) return '–';
  const s = Math.max(0, Math.round((jetzt - ms) / 1000));
  return s < 60 ? t('{dauer} ago', { dauer: `${s} s` }) : t('{dauer} ago', { dauer: dauerKurz(Math.floor(s / 60)) }); // abrunden wie im Druckplan: 90 s = vor 1 min
}

// Kamera-Status als Tabelle: alle Drucker mit Kamera, dazu – falls schon angefragt – ihr Relay
function kameraHtml(drucker, kamera, jetzt = Date.now()) {
  if (!kamera) return `<p class="leer">${tx('Camera service not active.')}</p>`;
  const relays = new Map((kamera.relays || []).map((r) => [r.id, r]));
  const mitKamera = drucker.filter((d) => d.aktiv && d.kamera && d.kamera !== 'keine');
  if (!mitKamera.length) return `<p class="leer">${tx('No printer with a camera set up.')}</p>`;
  const zustand = (r) => {
    if (!r) return t('not requested yet');
    if (r.gesperrt) return t('released ({n} s left)', { n: r.sperreRestS });
    if (r.laeuft) {
      const art = r.modus === 'live' ? t('live images') : t('still images');
      return `${t('running')} · ${art}${r.abonnenten ? ` · ${tn(r.abonnenten, '{n} live view', '{n} live views')}` : ''}`;
    }
    if (r.neustartGeplant) return t('reconnecting …');
    return t('off (not needed)');
  };
  const toepfe = kamera.max6000 == null
    ? tx('{n} of at most {max} camera connections active.', { n: kamera.aktiv, max: kamera.max })
    : `${tx('Cameras via ffmpeg (e.g. P2S): {n} of at most {max} active', { n: kamera.aktiv, max: kamera.max })} · `
      + `${tx('Port 6000 cameras (e.g. A1, A2L): {n} of at most {max} active.', { n: kamera.aktiv6000, max: kamera.max6000 })}`;
  return `<p class="klein">${toepfe} ${tx('A connection only starts when someone looks at an image; requests refused at the limit are listed under “Error”.')}</p>
  <div class="breit"><table class="tabelle zeilen-handy"><thead><tr><th>${tx('Printer')}</th><th class="l">${tx('Type')}</th><th class="l">${tx('State')}</th>
    <th class="l">${tx('last image')}</th><th>${tx('Images')}</th><th>${tx('Starts')}</th><th class="l">${tx('Error')}</th></tr></thead><tbody>
  ${mitKamera.map((d) => {
    const r = relays.get(d.id);
    const fehler = r && r.fehler ? `${esc(r.fehler)}${r.fehlerZeit ? ` (${esc(vorText(r.fehlerZeit, jetzt))})` : ''}`
      : r && r.abweisung ? `${esc(r.abweisung)}${r.abweisungZeit ? ` (${esc(vorText(r.abweisungZeit, jetzt))})` : ''}` : '';
    return `<tr class="${r && r.fehler && !r.laeuft ? 'fehler' : ''}"><td><b>${esc(d.name)}</b></td><td class="l" data-label="${esc(t('Type'))}">${esc(d.kamera)}</td>
      <td class="l" data-label="${esc(t('State'))}">${esc(zustand(r))}</td><td class="l" data-label="${esc(t('last image'))}">${esc(r ? vorText(r.bildZeit, jetzt) : '–')}</td>
      <td data-label="${esc(t('Images'))}">${esc(r ? r.bilderSeitStart : '–')}</td><td data-label="${esc(t('Starts'))}">${esc(r ? r.starts : '–')}</td>
      <td class="l klein${fehler ? '' : ' leer-zelle'}" data-label="${esc(t('Error'))}">${fehler}</td></tr>`;
  }).join('')}
  </tbody></table></div>`;
}

// Bedarfsquelle: von Hand (inkl. CSV) oder über HTTP (Wert „packstation“, Name aus BEDARFSQUELLE_NAME)
// Name der Quelle: manuell übersetzt, packstation = Name der Bedarfsquelle (QUELLE_AUSWAHL)
const QUELLE_TEXT = { manuell: T('by hand / CSV'), packstation: null };
const quelleText = (w) => (w === 'packstation' ? QUELLE_AUSWAHL() : t(QUELLE_TEXT[w]));
// Bedarfsquelle nur anbieten, wenn eine eingetragen ist oder die Quelle schon darauf steht
// (PACKSTATION_URL leer → taucht nicht auf)
const packstationZeigen = (ctx, quelle) => Boolean((ctx.config && ctx.config.PACKSTATION_URL)
  || (ctx.dienste && ctx.dienste.packstation && ctx.dienste.packstation.aktiv) || quelle === 'packstation');

function quelleAuswahl(aktuell, { mitPackstation = true } = {}) {
  const wert = aktuell === 'csv' ? 'manuell' : aktuell;
  const quellen = Object.entries(QUELLE_TEXT).filter(([w]) => mitPackstation || w !== 'packstation');
  return `<select name="bedarfsquelle">${quellen.map(([w]) => `<option value="${w}"${w === wert ? ' selected' : ''}>${esc(quelleText(w))}</option>`).join('')}</select>`;
}

// Zeile der Bedarfsquelle unter Betrieb: Adresse, letzter Abruf, Fehler
function packstationHtml(ctx, jetzt = Date.now()) {
  const p = ctx.dienste && ctx.dienste.packstation;
  const st = p && typeof p.status === 'function' ? p.status() : null;
  const vor = (ms) => (ms ? vorText(ms, jetzt) : '–');
  let text;
  if (!p || !p.aktiv) {
    text = `${tx('off – {grund}', { grund: p && p.grund ? t(p.grund) : t('service not loaded') })} <span class="klein">(${tx('DEMAND_SOURCE_URL in the .env, e.g. http://127.0.0.1:3000')})</span>`;
  } else {
    text = `<span class="mono">${esc(st.url)}</span> · ${tx('last fetch {vor}', { vor: vor(st.letzterErfolg) })} · ${tx('every {n} min', { n: st.minuten })}`
      + `${st.fehler ? `<div class="fehlerbox" style="margin:6px 0 0;">${esc(st.fehler)}</div>` : ''}`
      + `${st.ohneTeile && st.ohneTeile.length ? `<div class="warn" style="margin:6px 0 0;">${th('Put into stock but without a bill of materials – not booked off: {liste}', { liste: esc(st.ohneTeile.join(', ')) })} → <a href="/katalog#artikel">${tx('Catalog')}</a></div>` : ''}`;
  }
  return `<div class="zeile"><span>${esc(QUELLE())}</span><span>${text}</span></div>`;
}

// Einlagerungen buchen nur ab, wenn die Bedarfsquelle ihren Zähler mitschickt (ältere Quellen ohne)
function scansBuchenAb(ctx) {
  if (!(ctx.dienste && ctx.dienste.packstation && ctx.dienste.packstation.aktiv)) return false;
  const s = standLesen(ctx.db);
  return Boolean(s && s.daten && s.daten.einlagerung && s.daten.einlagerung.seit);
}

// Herkunft der Schlüssel (src/geheim.js) – nie die Werte selbst
const GEHEIM_QUELLE = { env: '.env', datenordner: T('data folder (geheim/)'), fluechtig: T('in memory only'), aus: T('not set') };

// Passwort in einer Kamera-URL nie zurück in die Seite (wie die LAN-Codes): rtsp://nutzer:***@host/…
const URL_MASKE = '***';
// auch Zugangsdaten in der Abfrage (…?user=admin&pwd=…) und ein Passwort mit „/" (rtsp://u:a/b@host)
const GEHEIME_PARAMETER = /^(pwd|pw|pass|passwd|password|passwort|kennwort|token|access_token|auth_token|key|secret|auth|apikey|api_key|code|sig|signature|session|sessionid|sid)$/i;
function urlMaskiert(url) {
  const text = String(url || '');
  // Benutzer:Passwort vor dem letzten @ der Adresse, auch wenn das Passwort „/" enthält
  let maskiert = text.replace(/^([a-z][a-z0-9+.-]*:\/\/[^:@/?#]*):[^?#]*@/i, `$1:${URL_MASKE}@`);
  // Parameter im Pfad (…/stream;password=…)
  maskiert = maskiert.replace(/;(pwd|pass|passwd|password|passwort|token|key|secret|auth)=[^;&?#/]*/gi, `;$1=${URL_MASKE}`);
  try {
    const u = new URL(maskiert);
    let geaendert = false;
    for (const [k] of u.searchParams) {
      if (GEHEIME_PARAMETER.test(k)) { u.searchParams.set(k, URL_MASKE); geaendert = true; }
    }
    if (geaendert) maskiert = u.href;
  } catch (e) { /* ungültige Adresse: nur die Benutzer-Maske */ }
  return maskiert;
}

// Zertifikate des Druckers (src/drucker/tlsPin.js): Stand und – bei Abweichung – annehmen (mit der Bestätigung des Formulars)
function zertifikatFeld(ctx, d) {
  const pins = ctx.tlsPins;
  if (!pins || !d || !d.id) return '';
  const stand = pins.stand(d.id);
  if (!stand.length) return `<p class="klein">${tx('Certificate: remembered on the first connection and checked before every sign-in after that.')}</p>`;
  // je Dienst ein Häkchen mit dem vollen Fingerabdruck: angenommen wird nur genau das hier gezeigte Zertifikat
  const zeilen = stand.map((z) => (z.abweichung
    ? `<li><b>${th('{dienst}: different certificate', { dienst: esc(z.name) })}</b> ${tx('since {zeit}', { zeit: datumZeit(z.abweichungZeit) })} – ${th('new {neu}', { neu: `<span class="mono">${esc(z.abweichungKurz)}</span>` })},
        ${z.kurz ? th('remembered {alt}', { alt: `<span class="mono">${esc(z.kurz)}</span>` }) : tx('matches no remembered certificate of this printer')}. ${tx('The access code is not sent until then.')}
        <label class="haken"><input type="checkbox" name="zertifikat_annehmen" value="${esc(`${z.dienst}:${z.abweichungVoll}`)}"> ${tx('accept this new certificate (only if you know why it changed – e.g. printer reset or replaced)')}</label></li>`
    : `<li>${esc(z.name)}: <span class="mono">${esc(z.kurz)}</span> (${tx('remembered {zeit}', { zeit: datumZeit(z.erstmals) })})</li>`)).join('');
  return `<div class="klein">${tx('Certificate of the printer:')}<ul>${zeilen}</ul></div>`;
}

// Sprache der Oberfläche (Settings → Appearance): eine je Installation; UI_LANGUAGE in der .env hat Vorrang
function spracheHtml(ctx) {
  const fest = sprache.lesen(ctx.config && ctx.config.UI_LANGUAGE);
  const optionen = sprache.SPRACHEN.map((s) => `<option value="${s}"${s === sprache.aktuell() ? ' selected' : ''}>${esc(sprache.NAMEN[s])}</option>`).join('');
  return `<form method="post" action="/einstellungen/sprache" class="formular">
    <label>${tx('Language')}<select name="sprache"${fest ? ' disabled' : ''}>${optionen}</select></label>
    ${fest ? '' : `<div><button class="klein haupt" type="submit">${tx('Save')}</button></div>`}
  </form>
  <p class="klein">${fest ? tx('Set by UI_LANGUAGE in the .env – change it there.')
    : tx('Applies to the whole installation and to push notifications. Your own names and texts (printers, catalog, maintenance tasks) stay as you entered them.')}</p>`;
}

function seiteEinstellungen(ctx, { meldung = '', fehler = '' } = {}) {
  const { db, manager, config } = ctx;
  const drucker = db.prepare('SELECT * FROM drucker ORDER BY sortierung, id').all();
  const betriebsstunden = einstellung(db, 'betriebsstunden', '20');
  const quelle = einstellung(db, 'bedarfsquelle', 'manuell');
  const ausgehend = manager.ausgehend.slice(0, 50);
  const arten = ausgehendZusammenfassung(manager.ausgehend);
  const zugangInfo = zugang(config);
  const passkeyAnzahl = passkey.anzahl(db);
  const kamera = ctx.dienste.kamera && typeof ctx.dienste.kamera.status === 'function' ? ctx.dienste.kamera.status() : null;
  let backups = [];
  try {
    backups = fs.readdirSync(path.join(config.DATEN_DIR, 'backup')).filter((f) => f.endsWith('.db')).sort().reverse();
  } catch (e) { /* noch keins */ }

  // Zugangscode: 'env' (DRUCKER_<ID>_CODE, hat Vorrang) | 'gespeichert' (Drucker-Formular, <DATEN_DIR>/geheim) | ''
  const codeQuelle = (id) => {
    if (typeof config.envCodeFuer === 'function' ? config.envCodeFuer(id) : config.codeFuer(id)) return 'env';
    return config.druckerCodes && config.druckerCodes.get(id) ? 'gespeichert' : '';
  };
  const codeSpeicherbar = Boolean(config.druckerCodes && !config.druckerCodes.fehler);
  // Feld für den LAN-Code – der gespeicherte Code kommt nie zurück in die Seite (leer lassen = bleibt)
  const codeFeld = (d, neu) => {
    const quelle = neu ? '' : codeQuelle(d.id);
    if (quelle === 'env') {
      return `<p class="klein">${th('Access code: ✓ is in the .env ({name}) – takes precedence over this form.', { name: `<span class="mono">${esc(config.envName(d.id, 'CODE'))}</span>` })}</p>`;
    }
    if (!codeSpeicherbar) {
      return `<p class="klein">${tx('Access code:')} ${quelle ? tx('✓ saved') : tx('✗ missing')} – ${tx('saving does not work right now')}${config.druckerCodes && config.druckerCodes.fehler
        ? ` (${esc(config.druckerCodes.fehler)})` : ''}; ${th('enter {name} in the .env.', { name: `<span class="mono">${esc(config.envName(d.id || 'id', 'CODE'))}=…</span>` })}</p>`;
    }
    return `<label>${tx('Access code (LAN code from the printer display, Bambu only)')}<input name="zugangscode" type="password" autocomplete="off"
        spellcheck="false" maxlength="32" class="mono" placeholder="${esc(quelle ? t('saved – leave empty = keep') : t('e.g. 8 characters from the display'))}"></label>
      ${quelle ? `<label class="haken"><input type="checkbox" name="zugangscode_entfernen" value="1"> ${tx('remove the saved access code')}</label>` : ''}`;
  };
  const formular = (d, neu) => {
    // Drucker ändern verlangt eine frische Passkey-Bestätigung (public/passkey.js)
    return `<form method="post" action="/einstellungen/drucker" class="formular"${config.LOGIN_AUS ? '' : ' data-stufe="1"'}>
      ${neu ? '<input type="hidden" name="neu" value="1">' : `<input type="hidden" name="id" value="${esc(d.id)}">`}
      ${neu ? '<label>ID<input name="id" placeholder="p2s-7" required pattern="[a-z0-9\\-]{1,30}"></label>' : ''}
      <label>${tx('Name')}<input name="name" value="${esc(d.name || '')}" required></label>
      <label>${tx('Model')}${auswahl('modell', MODELLE, d.modell || 'P2S')}</label>
      <label>${tx('Connection type')}${auswahl('adapter', ADAPTER, d.adapter || 'bambu')}</label>
      <label>${tx('Address (fixed IP in the LAN)')}<input name="host" value="${esc(d.host || '')}" class="mono" placeholder="192.168.x.x"></label>
      <label>${tx('Serial number')}<input name="seriennummer" value="${esc(d.seriennummer || '')}" class="mono"></label>
      <label>${tx('Camera')}${auswahl('kamera', KAMERA, d.kamera || 'keine')}<span class="klein">${tx('P2S: rtsps · A1, A2L, P1S: bambu6000 · without a built-in camera: {keine}', { keine: wertText('keine') })}</span></label>
      <label>${tx('Camera URL (only with “url”)')}<input name="kamera_url" value="${esc(urlMaskiert(d.kamera_url))}"></label>
      <label>${tx('Known note (grey instead of red)')}<input name="bekannt_hinweis" value="${esc(d.bekannt_hinweis || '')}"></label>
      <label>${tx('Order')}<input name="sortierung" value="${esc(d.sortierung ?? 0)}" inputmode="numeric"></label>
      <label class="haken"><input type="checkbox" name="printflow" ${d.printflow ? 'checked' : ''}> ${tx('PrintFlow3D plate changer')}</label>
      <label class="haken"><input type="checkbox" name="aktiv" ${neu || d.aktiv ? 'checked' : ''}> ${tx('active')}</label>
      ${neu || d.adapter === 'bambu' ? codeFeld(d, neu) : ''}
      ${!neu && d.adapter === 'bambu' ? zertifikatFeld(ctx, d) : ''}
      <div><button class="klein ${neu ? 'gold' : 'haupt'}" type="submit">${neu ? tx('Create') : tx('Save')}</button></div>
    </form>`;
  };
  // Zugangscode (nur Bambu): .env, gespeichert oder fehlt? Kapsel mit Wort – Farbe nie allein
  const codeZelle = (d) => {
    if (d.adapter !== 'bambu') return '<span class="klein">–</span>';
    const quelle = codeQuelle(d.id);
    if (quelle === 'env') return pill({ ton: 'ok', symbol: 'haken', text: t('in the .env') });
    if (quelle === 'gespeichert') return pill({ ton: 'ok', symbol: 'haken', text: t('saved') });
    return pill({ ton: 'fehler', symbol: 'kreuz', text: t('missing'), titel: t('Enter it in the “edit” form') });
  };
  const druckerTabelle = `<div class="breit"><table class="tabelle zeilen-handy einst-drucker"><thead><tr>
      <th>${tx('Printer')}</th><th class="l">${tx('Model')}</th><th class="l">${tx('Connection type')}</th><th class="l">${tx('Address')}</th><th class="l">${tx('Serial number')}</th><th class="l">${tx('Camera')}</th><th class="l">${tx('Code')}</th></tr></thead>
    <tbody>${drucker.map((d) => `<tr class="${d.aktiv ? '' : 'pruefen'}"><td><b>${esc(d.name)}</b>${d.aktiv ? '' : ` <span class="klein">(${tx('inactive')})</span>`}</td>
      <td class="l" data-label="${esc(t('Model'))}">${esc(modellText(d))}</td><td class="l" data-label="${esc(t('Connection type'))}">${esc(wertText(d.adapter))}</td>
      <td class="l mono" data-label="${esc(t('Address'))}">${esc(d.host || '–')}</td><td class="l mono" data-label="${esc(t('Serial number'))}">${esc(d.seriennummer || '–')}</td>
      <td class="l" data-label="${esc(t('Camera'))}">${esc(wertText(d.kamera))}</td><td class="l" data-label="${esc(t('Code'))}">${codeZelle(d)}</td></tr>`).join('')}</tbody></table></div>
    ${drucker.map((d) => `<details class="bearbeiten"><summary>${tx('edit {name}', { name: d.name })}</summary>${formular(d, false)}</details>`).join('')}`;

  const betriebHtml = `<form method="post" action="/einstellungen/betrieb" class="formular">
    <label>${tx('Target print hours per printer and day')}<input name="betriebsstunden" value="${esc(betriebsstunden)}" inputmode="numeric"></label>
    <label>${tx('Filament delivery time (days)')}<input name="lieferzeit_tage" value="${esc(vorgaben.lieferzeitTage(db))}" inputmode="numeric"></label>
    <label>${tx('Buffer (days)')}<input name="puffer_tage" value="${esc(einstellung(db, 'puffer_tage', '14'))}" inputmode="numeric"></label>
    <label>${tx('Demand source')}${quelleAuswahl(quelle, { mitPackstation: packstationZeigen(ctx, quelle) })}</label>
    <label>${tx('Best-seller stock (days)')}<input name="bestseller_vorrat_tage" value="${esc(verkaufModul.vorratTage(db))}" inputmode="numeric"></label>
    <label>${tx('Default material')}<input name="filament_material" value="${esc(vorgaben.material(db))}" maxlength="20" autocapitalize="characters" spellcheck="false"></label>
    <label>${tx('Default brand')}<input name="filament_marke" value="${esc(vorgaben.marke(db))}" maxlength="40" placeholder="${esc(t('empty = not set'))}"></label>
    <label>${tx('Default colour')}<input name="filament_farbe" value="${esc(vorgaben.farbe(db))}" maxlength="40" placeholder="${esc(t('empty = not set'))}"></label>
    <label>${tx('Net per spool (g)')}<input name="filament_netto_g" value="${esc(vorgaben.nettoG(db))}" inputmode="numeric"></label>
    <div><button class="klein haupt" type="submit">${tx('Save')}</button></div>
  </form>
  <p class="klein">${tx('Reorder warning for filament as soon as how long it lasts drops below delivery time + buffer. Delivery time = from ordering until the spools are there.')}</p>
  <p class="klein">${tx('Default material, brand, colour and net weight: suggestion in goods in; the material also applies to print files without one and in the print plan to printers without an assigned spool.')}</p>
  <p class="klein">${tx('Best-seller stock: if the print plan has nothing else to do, it suggests parts of the best-selling products – as much as makes the stock last for that many days of sales (sales of the last 7 or 30 days from the {quelle}). 0 = off.', { quelle: QUELLE() })}</p>
  ${packstationZeigen(ctx, quelle) ? packstationHtml(ctx) : ''}
  <div class="zeile"><span>${tx('Stock source')}</span><span>${esc(einstellung(db, 'lagerquelle', 'lokal') === 'lokal' ? t('local') : einstellung(db, 'lagerquelle', 'lokal'))} <span class="klein">(${tx('parts stock = printed, not ready to ship yet: finished prints add to it')}${scansBuchenAb(ctx) ? `, ${tx('goods put into stock at the {quelle} book off', { quelle: QUELLE() })}` : ''})</span></span></div>
  <div class="zeile"><span>${tx('Catalog (parts, products, print files, stock)')}</span><a class="knopf klein zweit" href="/katalog">${symbol('katalog')}${tx('Open catalog')}</a></div>`;

  // Platte abnehmen: Abkühlen vor dem Abnehmen (Dienst abkuehlen) – Grenze, Höchstwartezeit, gemessene Dauer je Drucker
  const abk = ctx.dienste && ctx.dienste.abkuehlen;
  let abnehmenHtml = `<p class="klein">${tx('Cool-down is not active.')}</p>`;
  if (abk) {
    const { grenze, maxMin } = abk.einstellungen();
    const mitPlatte = drucker.filter((d) => !d.printflow && d.aktiv !== 0);
    const meist = abk.meistJeDrucker(mitPlatte.map((d) => d.id));
    abnehmenHtml = `<form method="post" action="/einstellungen/abnehmen" class="formular">
    <label>${tx('Clear from bed temperature (°C)')}<input name="abnehmen_bett_c" value="${esc(grenze)}" inputmode="numeric"></label>
    <label>${tx('Wait at most (min)')}<input name="abnehmen_max_min" value="${esc(maxMin)}" inputmode="numeric"></label>
    <div><button class="klein haupt" type="submit">${tx('Save')}</button></div>
  </form>
  <p class="klein">${tx('PETG comes off textured PEI best when cold – bed at most 35 °C (Bambu: room temperature); pulled off hot, the coating can tear. The card shows “Cooling down · cold at about …”, the notification “Clear plate” comes once when the bed is cold – at the latest after the maximum wait. If an enclosed printer needs longer, raise the maximum wait. Bend the plate instead of levering it, no metal tools. PrintFlow changes the plates itself.')}</p>
  ${mitPlatte.map((d) => {
    const m = meist[d.id] || {};
    return `<div class="zeile"><span>${esc(d.name)}</span><span class="klein">${m.meistMin != null
      ? tx('usually {min} min until cold (measured {n}×)', { min: m.meistMin, n: m.anzahl }) : tx('not measured yet')}</span></div>`;
  }).join('')}`;
  }

  const zugangHtml = `<div class="zeile"><span>${tx('Address (PUBLIC_URL)')}</span><span class="mono">${esc(zugangInfo.origin)}</span></div>
  <div class="zeile"><span>${tx('Passkeys')}</span><span>${passkeyAnzahl} <a class="knopf klein zweit" href="/geraete">${symbol('schluessel')}${tx('Devices & passkeys')}</a></span></div>
  <div class="zeile"><span>${tx('Behind tailscale serve (BEHIND_PROXY)')}</span><span>${config.HINTER_PROXY ? tx('yes') : tx('no')}${zugangInfo.secure ? ` · ${tx('cookies only over https')}` : ''}</span></div>
  ${zugangInfo.fehler ? `<div class="warn">${esc(zugangInfo.fehler)}</div>` : ''}
  ${!config.LOGIN_AUS && !zugangInfo.secure && !['localhost', '127.0.0.1'].includes(zugangInfo.rpId)
    ? `<div class="warn">${tx('PUBLIC_URL is not https – this way passkeys and push only work on the Mac via localhost. On the HEX-FARM computer: tailscale serve and PUBLIC_URL=https://<computer>.…ts.net ({anleitung}).', { anleitung: sprache.aktuell() === 'de' ? 'docs/de/installation.md' : 'docs/installation.md' })}</div>` : ''}
  ${config.LOGIN_AUS ? '' : `<p class="klein">${tx('Changing printers and managing passkeys need a fresh confirmation with Touch ID (valid for 5 minutes).')}</p>`}`;

  const nurLesenHtml = `<p class="klein">${tx('Messages to printers: HEX-FARM may only send status requests to printers. Everything that goes out is listed here (since the last start).')}</p>
  ${arten.length ? `<table class="tabelle"><thead><tr><th>${tx('Type')}</th><th>${tx('Count')}</th></tr></thead><tbody>
    ${arten.map(([a, n]) => `<tr><td class="mono">${esc(a)}</td><td>${n}</td></tr>`).join('')}</tbody></table>`
    : leer({ symbol: 'auge', text: t('Nothing sent yet.') })}
  ${ausgehend.length ? `<details><summary>${tx('Last {n} messages', { n: ausgehend.length })}</summary><div class="breit"><table class="tabelle"><tbody>
    ${ausgehend.map((e) => `<tr><td>${esc(datumZeit(e.zeit))}</td><td class="l">${esc(e.drucker)}</td><td class="l mono">${esc(e.ziel || '')}</td>
      <td class="l mono">${esc(JSON.stringify(e.inhalt).slice(0, 160))}</td></tr>`).join('')}</tbody></table></div></details>` : ''}`;

  const texte = tabelleQuelle();
  const TEXTE_ART = {
    HMS_TEXTE: 'HMS_TEXTS', Datenordner: t('Data folder'),
    keine: t('none – only own texts, codes link to the Bambu wiki'),
  };
  const geheimText = (q) => (GEHEIM_QUELLE[q] ? t(GEHEIM_QUELLE[q]) : q);
  const systemHtml = `<div class="zeile"><span>${tx('Version')}</span><span>${esc(require('../../../package.json').version)}</span></div>
  <div class="zeile"><span>${tx('Mode')}</span><span>${config.SIM_ALLE ? tx('Simulation') : 'Live'}${config.LOGIN_AUS ? ` · ${tx('Login OFF')}` : ''}</span></div>
  <div class="zeile"><span>${tx('Data folder')}</span><span class="mono">${esc(config.DATEN_DIR)}</span></div>
  <div class="zeile"><span>${tx('Listening address')}</span><span class="mono">${esc(!config.HOST || ['0.0.0.0', '::'].includes(config.HOST) ? t('all addresses') : config.HOST)}</span></div>
  ${config.geheimQuellen ? `<div class="zeile"><span>${tx('Keys (sign-in · push)')}</span><span>${esc(geheimText(config.geheimQuellen.sitzung))}
    · ${esc(geheimText(config.geheimQuellen.vapid))}</span></div>` : ''}
  <div class="zeile" id="meldungstexte"><span>${tx('Message texts (Bambu table)')}</span><span>${esc(TEXTE_ART[texte.art] || texte.art)}${texte.stand ? ` · ${tx('as of {stand}', { stand: texte.stand })}` : ''}${texte.codes ? ` · ${tx('{n} codes', { n: texte.codes })}` : ''}</span></div>
  ${texte.fehler.map((f) => `<div class="warn">${tx('Message texts:')} ${esc(f)}</div>`).join('')}
  <div class="zeile"><span>${tx('Backups (daily, 14 kept)')}</span><span class="klein">${backups.length ? esc(backups.slice(0, 3).join(', ')) : tx('none yet')}</span></div>
  ${config.LOGIN_AUS ? '' : `<form method="post" action="/logout" style="margin-top:12px;"><button class="aus" type="submit">${tx('Sign out')}</button></form>`}`;

  const inhalt = `${STIL}
<div class="einst">
${unterNavigation()}
<div class="einst-inhalt">
${abschnitt({
    titel: t('Printers'), anzahl: drucker.length, id: 'drucker',
    inhalt: `${config.SIM_ALLE ? `<div class="info">${tx('SIM_ALL=1: changes are saved, but all printers stay simulated.')}</div>` : ''}
  <p class="klein">${th('You enter access codes (LAN code from the printer display) in the “edit” form. HEX-FARM keeps them on the HEX-FARM computer in the data folder ({geheim}, readable only by HEX-FARM) and never shows them again; a code in the {env} takes precedence. For Bambu printers the normal LAN code is enough – no developer mode, no “LAN only”. On the P2S switch on “LAN Mode Liveview” for the camera.', { geheim: '<span class="mono">geheim/</span>', env: '<span class="mono">.env</span>' })}</p>
  ${druckerTabelle}
  <details class="bearbeiten"><summary><b>${tx('+ Add printer')}</b></summary>${formular({}, true)}</details>`,
  })}
${abschnitt({ titel: t('Operation'), id: 'betrieb', inhalt: betriebHtml })}
${abschnitt({ titel: t('Clear plate'), id: 'abnehmen', inhalt: abnehmenHtml })}
${abschnitt({
    titel: t('Appearance'), id: 'darstellung',
    inhalt: `<p class="klein">${tx('Light, dark or as the device is set. This browser remembers the choice – the button in the sidebar (on the phone at the top next to the farm status) switches it as well.')}</p>
  ${themaWahl()}
  ${spracheHtml(ctx)}`,
  })}
${abschnitt({ titel: t('Access & devices'), id: 'zugang', inhalt: zugangHtml })}
${push.abschnitt(ctx)}
${abschnitt({ titel: t('Cameras'), id: 'kameras', inhalt: kameraHtml(drucker, kamera) })}
${abschnitt({ titel: t('Read-only record'), id: 'nurlesen', inhalt: nurLesenHtml })}
${abschnitt({ titel: t('System'), id: 'system', inhalt: systemHtml })}
</div>
</div>`;
  return rahmen('einstellungen', inhalt, {
    titel: `HEX-FARM · ${t('Settings')}`, meldung, fehler, skripte: ['passkey.js', 'push.js'], ...leiste(ctx),
    kopf: seitenKopf({
      symbol: 'einstellungen', titel: t('Settings'),
      unterzeile: t('Printers, operation, access and notifications – and what HEX-FARM sends to the printers'),
    }),
  });
}

function routen(app, ctx) {
  const zurueck = (res, m, f) => res.redirect(`/einstellungen?${m ? `m=${encodeURIComponent(m)}` : `f=${encodeURIComponent(f)}`}`);

  app.get('/einstellungen', (req, res) => res.send(seiteEinstellungen(ctx, { meldung: req.query.m || '', fehler: req.query.f || '' })));

  app.post('/einstellungen/drucker', (req, res) => {
    // Schutz gegen gestohlene Sitzungen: Drucker ändern nur mit frischer Touch-ID-Bestätigung
    if (!auth.stufeGueltig(req, ctx.config)) {
      return zurueck(res, null, t('Changing printers needs a fresh confirmation with Touch ID (passkey) – please save again.'));
    }
    const { d, fehler } = druckerAusFormular(req.body);
    if (fehler.length) return zurueck(res, null, fehler.join(' · '));
    const vorhanden = ctx.db.prepare('SELECT id, kamera_url FROM drucker WHERE id = ?').get(d.id);
    // maskierte Kamera-URL unverändert zurück → gespeichertes Passwort bleibt
    if (d.kamera_url && (d.kamera_url.includes(`:${URL_MASKE}@`) || d.kamera_url.includes(`=${encodeURIComponent(URL_MASKE)}`) || d.kamera_url.includes(`=${URL_MASKE}`))) {
      if (vorhanden && vorhanden.kamera_url && urlMaskiert(vorhanden.kamera_url) === d.kamera_url) d.kamera_url = vorhanden.kamera_url;
      else return zurueck(res, null, t('Camera URL: please enter the password again (*** only shows the saved one).'));
    }
    if (req.body.neu && vorhanden) return zurueck(res, null, t('The ID {id} already exists.', { id: d.id }));
    if (!req.body.neu && !vorhanden) return zurueck(res, null, t('Unknown printer.'));
    // Zugangscode aus dem Formular: erst prüfen, dann (nach dem Drucker) speichern – nie loggen, nie anzeigen
    const codes = ctx.config.druckerCodes;
    const neuerCode = String(req.body.zugangscode ?? '').trim();
    const codeEntfernen = req.body.zugangscode_entfernen === '1' && !neuerCode;
    const imEnv = typeof ctx.config.envCodeFuer === 'function' && Boolean(ctx.config.envCodeFuer(d.id));
    let codeText = '';
    if ((neuerCode || codeEntfernen) && !imEnv) {
      if (!codes) return zurueck(res, null, t('Access codes cannot be saved here – enter them in the .env.'));
      if (codes.fehler) return zurueck(res, null, codes.fehler);
      if (neuerCode && !geheim.CODE_MUSTER.test(neuerCode)) {
        return zurueck(res, null, t('Access code: 4 to 32 letters or digits (LAN code from the printer display).'));
      }
    } else if (neuerCode && imEnv) {
      codeText = ` ${t('The access code from the .env takes precedence – the one entered was not saved.')}`;
    }
    if (vorhanden) {
      ctx.db.prepare(`UPDATE drucker SET name=@name, modell=@modell, adapter=@adapter, host=@host, seriennummer=@seriennummer,
        kamera=@kamera, kamera_url=@kamera_url, printflow=@printflow, bekannt_hinweis=@bekannt_hinweis, aktiv=@aktiv, sortierung=@sortierung
        WHERE id=@id`).run(d);
    } else {
      ctx.db.prepare(`INSERT INTO drucker (id, name, modell, adapter, host, seriennummer, kamera, kamera_url, printflow, bekannt_hinweis, aktiv, sortierung)
        VALUES (@id, @name, @modell, @adapter, @host, @seriennummer, @kamera, @kamera_url, @printflow, @bekannt_hinweis, @aktiv, @sortierung)`).run(d);
    }
    if (!imEnv && (neuerCode || codeEntfernen)) {
      try {
        if (neuerCode) { codes.setzen(d.id, neuerCode); codeText = ` ${t('Access code saved.')}`; }
        else if (codes.entfernen(d.id)) codeText = ` ${t('Access code removed.')}`;
      } catch (e) {
        codeText = ` ${t('Access code NOT saved: {fehler}', { fehler: e.message })}`;
      }
    }
    if (ctx.tlsPins && vorhanden && req.body.zertifikat_annehmen != null) {
      const werte = [].concat(req.body.zertifikat_annehmen).slice(0, 5);
      let angenommen = 0;
      let veraltet = 0;
      for (const w of werte) {
        const m = /^(mqtt|kamera6000|rtsps):([0-9a-f]{64})$/.exec(String(w));
        if (!m) continue;
        if (ctx.tlsPins.annehmen(d.id, m[1], m[2])) {
          angenommen += 1;
          (ctx.log || console).warn(`[${d.id}] New certificate for ${m[1]} accepted (settings).`);
        } else {
          veraltet += 1;
        }
      }
      if (angenommen) codeText += ` ${t('New certificate accepted ({n}).', { n: angenommen })}`;
      if (veraltet) codeText += ` ${t('A certificate has changed again in the meantime – NOT accepted, please check again.')}`;
    }
    ctx.manager.neuLaden();
    // alte Kameraverbindung beenden (schlägt fehl, wenn keine Kamera/kein Code – egal)
    try {
      if (ctx.dienste.kamera && typeof ctx.dienste.kamera.freigeben === 'function') ctx.dienste.kamera.freigeben(d.id);
    } catch (e) { /* nichts zu beenden */ }
    return zurueck(res, `${t('{name} saved – reconnecting.', { name: d.name })}${codeText}`);
  });

  app.post('/einstellungen/abnehmen', (req, res) => {
    const abk = ctx.dienste && ctx.dienste.abkuehlen;
    if (!abk) return zurueck(res, null, t('Cool-down is not active.'));
    try {
      const e = abk.einstellungenSpeichern(req.body || {});
      return zurueck(res, t('Saved: clear from {grenze} °C, wait at most {min} min.', { grenze: e.grenze, min: e.maxMin }));
    } catch (e) {
      return zurueck(res, null, e.message);
    }
  });

  app.post('/einstellungen/betrieb', (req, res) => {
    const h = Number(String(req.body.betriebsstunden || '').replace(',', '.'));
    if (!(h > 0 && h <= 24)) return zurueck(res, null, t('Target print hours: a number between 1 and 24.'));
    const liefer = parseInt(req.body.lieferzeit_tage ?? String(vorgaben.lieferzeitTage(ctx.db)), 10);
    const puffer = parseInt(req.body.puffer_tage ?? '14', 10);
    if (!(liefer >= 0 && liefer <= 365)) return zurueck(res, null, t('Delivery time: 0 to 365 days.'));
    if (!(puffer >= 0 && puffer <= 365)) return zurueck(res, null, t('Buffer: 0 to 365 days.'));
    // ohne Feld (älteres Formular): bleibt, wie es ist
    const vorratText = String(req.body.bestseller_vorrat_tage ?? '').trim();
    const vorrat = vorratText === '' ? null : /^\d{1,2}$/.test(vorratText) ? Number(vorratText) : NaN;
    if (vorrat !== null && !(vorrat >= 0 && vorrat <= verkaufModul.MAX_TAGE)) {
      return zurueck(res, null, t('Best-seller stock: 0 to {max} days (0 = off).', { max: verkaufModul.MAX_TAGE }));
    }
    const filament = vorgaben.ausFormular(req.body); // fehlende Felder (älteres Formular) bleiben
    if (filament.fehler) return zurueck(res, null, filament.fehler);
    const quelle = req.body.bedarfsquelle;
    if (quelle !== undefined && !Object.keys(QUELLE_TEXT).includes(quelle)) {
      return zurueck(res, null, t('Demand source: only “{hand}” or “{quelle}”.', { hand: t('by hand'), quelle: QUELLE_AUSWAHL() }));
    }
    if (quelle !== undefined) einstellungSetzen(ctx.db, 'bedarfsquelle', quelle);
    einstellungSetzen(ctx.db, 'betriebsstunden', h);
    einstellungSetzen(ctx.db, 'lieferzeit_tage', liefer);
    einstellungSetzen(ctx.db, 'puffer_tage', puffer);
    if (vorrat !== null) einstellungSetzen(ctx.db, 'bestseller_vorrat_tage', vorrat);
    for (const [schluessel, wert] of Object.entries(filament.werte)) einstellungSetzen(ctx.db, schluessel, wert);
    return zurueck(res, t('Saved.'));
  });

  // Sprache: Einstellung speichern; ohne UI_LANGUAGE in der .env gilt sie sofort (die Antwort kommt schon in der neuen Sprache)
  app.post('/einstellungen/sprache', (req, res) => {
    const s = sprache.lesen(req.body && req.body.sprache);
    if (!s) return zurueck(res, null, t('Language: only English or German.'));
    einstellungSetzen(ctx.db, 'sprache', s);
    const fest = sprache.lesen(ctx.config && ctx.config.UI_LANGUAGE);
    if (!fest) sprache.setzen(s);
    if (ctx.sse && typeof ctx.sse.aktualisieren === 'function') ctx.sse.aktualisieren();
    return res.redirect(`/einstellungen?m=${encodeURIComponent(fest ? t('Saved – UI_LANGUAGE in the .env still applies.') : t('Language saved.'))}#darstellung`);
  });
}

module.exports = { routen, seiteEinstellungen, druckerAusFormular, kameraHtml, urlMaskiertFuerTest: urlMaskiert };
