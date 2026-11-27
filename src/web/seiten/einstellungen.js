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
const { NAME: QUELLE, AUSWAHL: QUELLE_AUSWAHL } = require('../../packstation/name');
const { tabelleQuelle } = require('../../drucker/hms');

const ADAPTER = ['bambu', 'moonraker', 'creality', 'manuell'];
const KAMERA = ['rtsps', 'bambu6000', 'url', 'keine'];
const MODELLE = ['P2S', 'A1', 'A2L', 'ENDER5MAX', 'X1C', 'P1S', 'H2D', 'ANDERE'];

// Unternavigation: [Sprungmarke, Symbol, Text] in der Reihenfolge der Karten
const UNTERBEREICHE = [
  ['drucker', 'drucker', 'Drucker'], ['betrieb', 'regler', 'Betrieb'], ['abnehmen', 'thermometer', 'Platte abnehmen'],
  ['darstellung', 'thema', 'Darstellung'],
  ['zugang', 'schluessel', 'Zugang & Geräte'], ['push', 'glocke', 'Push-Meldungen'], ['kameras', 'kamera', 'Kameras'],
  ['nurlesen', 'auge', 'Nur-Lese-Nachweis'], ['system', 'system', 'System'],
];
const unterNavigation = () => `<nav class="einst-nav" aria-label="Einstellungen" data-sprungmarken>${UNTERBEREICHE.map(([id, sym, text], i) =>
  `<a href="#${id}"${i ? '' : ' aria-current="location"'}>${symbol(sym)}<span>${esc(text)}</span></a>`).join('')}</nav>`;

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

const auswahl = (name, werte, aktuell) =>
  `<select name="${name}">${werte.map((w) => `<option${w === aktuell ? ' selected' : ''}>${esc(w)}</option>`).join('')}</select>`;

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
  if (!/^[a-z0-9-]{1,30}$/.test(d.id)) fehler.push('ID: nur a–z, 0–9 und Bindestrich (max. 30)');
  if (!d.name) fehler.push('Name fehlt');
  if (d.host && !/^[A-Za-z0-9.-]{1,253}$/.test(d.host)) fehler.push('Adresse: nur IP oder Hostname');
  if (d.seriennummer && !/^[A-Z0-9]{4,40}$/.test(d.seriennummer)) fehler.push('Seriennummer: nur Buchstaben/Ziffern');
  if (d.kamera === 'url' && !/^(https?|rtsps?):\/\/[^\s"'<>]+$/.test(d.kamera_url)) fehler.push('Kamera-URL muss mit http(s):// oder rtsp(s):// beginnen');
  if ((d.kamera === 'rtsps' || d.kamera === 'bambu6000') && d.adapter !== 'bambu') {
    fehler.push(`Kamera „${d.kamera}“ gibt es nur bei Bambu-Druckern – „keine“ oder „url“ wählen`);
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
  return s < 60 ? `vor ${s} s` : `vor ${dauerKurz(Math.floor(s / 60))}`; // abrunden wie im Druckplan: 90 s = vor 1 min
}

// Kamera-Status als Tabelle: alle Drucker mit Kamera, dazu – falls schon angefragt – ihr Relay
function kameraHtml(drucker, kamera, jetzt = Date.now()) {
  if (!kamera) return '<p class="leer">Kameradienst nicht aktiv.</p>';
  const relays = new Map((kamera.relays || []).map((r) => [r.id, r]));
  const mitKamera = drucker.filter((d) => d.aktiv && d.kamera && d.kamera !== 'keine');
  if (!mitKamera.length) return '<p class="leer">Kein Drucker mit Kamera eingerichtet.</p>';
  const zustand = (r) => {
    if (!r) return 'noch nicht angefragt';
    if (r.gesperrt) return `freigegeben (noch ${r.sperreRestS} s)`;
    if (r.laeuft) {
      const art = r.modus === 'live' ? 'Live-Bilder' : 'Standbilder';
      return `läuft · ${art}${r.abonnenten ? ` · ${r.abonnenten} Live-Ansicht${r.abonnenten > 1 ? 'en' : ''}` : ''}`;
    }
    if (r.neustartGeplant) return 'verbindet neu …';
    return 'aus (kein Bedarf)';
  };
  const toepfe = kamera.max6000 == null
    ? `${esc(kamera.aktiv)} von höchstens ${esc(kamera.max)} Kamera-Verbindungen aktiv.`
    : `Kameras über ffmpeg (z. B. P2S): ${esc(kamera.aktiv)} von höchstens ${esc(kamera.max)} aktiv · `
      + `Port-6000-Kameras (z. B. A1, A2L): ${esc(kamera.aktiv6000)} von höchstens ${esc(kamera.max6000)} aktiv.`;
  return `<p class="klein">${toepfe} Eine Verbindung startet erst, wenn jemand ein Bild ansieht; an der Grenze abgewiesene Anfragen stehen unter „Fehler“.</p>
  <div class="breit"><table class="tabelle zeilen-handy"><thead><tr><th>Drucker</th><th class="l">Art</th><th class="l">Zustand</th>
    <th class="l">letztes Bild</th><th>Bilder</th><th>Starts</th><th class="l">Fehler</th></tr></thead><tbody>
  ${mitKamera.map((d) => {
    const r = relays.get(d.id);
    const fehler = r && r.fehler ? `${esc(r.fehler)}${r.fehlerZeit ? ` (${esc(vorText(r.fehlerZeit, jetzt))})` : ''}`
      : r && r.abweisung ? `${esc(r.abweisung)}${r.abweisungZeit ? ` (${esc(vorText(r.abweisungZeit, jetzt))})` : ''}` : '';
    return `<tr class="${r && r.fehler && !r.laeuft ? 'fehler' : ''}"><td><b>${esc(d.name)}</b></td><td class="l" data-label="Art">${esc(d.kamera)}</td>
      <td class="l" data-label="Zustand">${esc(zustand(r))}</td><td class="l" data-label="letztes Bild">${esc(r ? vorText(r.bildZeit, jetzt) : '–')}</td>
      <td data-label="Bilder">${esc(r ? r.bilderSeitStart : '–')}</td><td data-label="Starts">${esc(r ? r.starts : '–')}</td>
      <td class="l klein${fehler ? '' : ' leer-zelle'}" data-label="Fehler">${fehler}</td></tr>`;
  }).join('')}
  </tbody></table></div>`;
}

// Bedarfsquelle: von Hand (inkl. CSV) oder über HTTP (Wert „packstation“, Name aus BEDARFSQUELLE_NAME)
const QUELLE_TEXT = { manuell: 'von Hand / CSV', packstation: QUELLE_AUSWAHL };
// Bedarfsquelle nur anbieten, wenn eine eingetragen ist oder die Quelle schon darauf steht
// (PACKSTATION_URL leer → taucht nicht auf)
const packstationZeigen = (ctx, quelle) => Boolean((ctx.config && ctx.config.PACKSTATION_URL)
  || (ctx.dienste && ctx.dienste.packstation && ctx.dienste.packstation.aktiv) || quelle === 'packstation');

function quelleAuswahl(aktuell, { mitPackstation = true } = {}) {
  const wert = aktuell === 'csv' ? 'manuell' : aktuell;
  const quellen = Object.entries(QUELLE_TEXT).filter(([w]) => mitPackstation || w !== 'packstation');
  return `<select name="bedarfsquelle">${quellen.map(([w, t]) => `<option value="${w}"${w === wert ? ' selected' : ''}>${esc(t)}</option>`).join('')}</select>`;
}

// Zeile der Bedarfsquelle unter Betrieb: Adresse, letzter Abruf, Fehler
function packstationHtml(ctx, jetzt = Date.now()) {
  const p = ctx.dienste && ctx.dienste.packstation;
  const st = p && typeof p.status === 'function' ? p.status() : null;
  const vor = (ms) => (ms ? vorText(ms, jetzt) : '–');
  let text;
  if (!p || !p.aktiv) {
    text = `aus – ${esc((p && p.grund) || 'Dienst nicht geladen')} <span class="klein">(PACKSTATION_URL in der .env, z. B. http://127.0.0.1:3000)</span>`;
  } else {
    text = `<span class="mono">${esc(st.url)}</span> · letzter Abruf ${esc(vor(st.letzterErfolg))} · alle ${esc(st.minuten)} min`
      + `${st.fehler ? `<div class="fehlerbox" style="margin:6px 0 0;">${esc(st.fehler)}</div>` : ''}`
      + `${st.ohneTeile && st.ohneTeile.length ? `<div class="warn" style="margin:6px 0 0;">Eingelagert, aber ohne Stückliste – nicht abgebucht: ${esc(st.ohneTeile.join(', '))} → <a href="/katalog#artikel">Katalog</a></div>` : ''}`;
  }
  return `<div class="zeile"><span>${esc(QUELLE)}</span><span>${text}</span></div>`;
}

// Einlagerungen buchen nur ab, wenn die Bedarfsquelle ihren Zähler mitschickt (ältere Quellen ohne)
function scansBuchenAb(ctx) {
  if (!(ctx.dienste && ctx.dienste.packstation && ctx.dienste.packstation.aktiv)) return false;
  const s = standLesen(ctx.db);
  return Boolean(s && s.daten && s.daten.einlagerung && s.daten.einlagerung.seit);
}

// Herkunft der Schlüssel (src/geheim.js) – nie die Werte selbst
const GEHEIM_QUELLE = { env: '.env', datenordner: 'Datenordner (geheim/)', fluechtig: 'nur im Speicher', aus: 'keiner' };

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
  if (!stand.length) return '<p class="klein">Zertifikat: wird beim ersten Verbinden gemerkt und danach vor jeder Anmeldung geprüft.</p>';
  // je Dienst ein Häkchen mit dem vollen Fingerabdruck: angenommen wird nur genau das hier gezeigte Zertifikat
  const zeilen = stand.map((z) => (z.abweichung
    ? `<li><b>${esc(z.name)}: anderes Zertifikat</b> seit ${esc(datumZeit(z.abweichungZeit))} – neu <span class="mono">${esc(z.abweichungKurz)}</span>,
        ${z.kurz ? `gemerkt <span class="mono">${esc(z.kurz)}</span>` : 'passt zu keinem gemerkten Zertifikat dieses Druckers'}. Der Zugangscode wird so lange nicht gesendet.
        <label class="haken"><input type="checkbox" name="zertifikat_annehmen" value="${esc(`${z.dienst}:${z.abweichungVoll}`)}"> dieses neue
        Zertifikat annehmen (nur, wenn du weißt, warum es sich geändert hat – z. B. Drucker zurückgesetzt oder getauscht)</label></li>`
    : `<li>${esc(z.name)}: <span class="mono">${esc(z.kurz)}</span> (gemerkt ${esc(datumZeit(z.erstmals))})</li>`)).join('');
  return `<div class="klein">Zertifikat des Druckers:<ul>${zeilen}</ul></div>`;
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
      return `<p class="klein">Zugangscode: ✓ steht in der .env (<span class="mono">${esc(config.envName(d.id, 'CODE'))}</span>) – hat Vorrang vor diesem Formular.</p>`;
    }
    if (!codeSpeicherbar) {
      return `<p class="klein">Zugangscode: ${quelle ? '✓ gespeichert' : '✗ fehlt'} – speichern geht gerade nicht${config.druckerCodes && config.druckerCodes.fehler
        ? ` (${esc(config.druckerCodes.fehler)})` : ''}; in der .env <span class="mono">${esc(config.envName(d.id || 'id', 'CODE'))}=…</span> eintragen.</p>`;
    }
    return `<label>Zugangscode (LAN-Code vom Drucker-Display, nur Bambu)<input name="zugangscode" type="password" autocomplete="off"
        spellcheck="false" maxlength="32" class="mono" placeholder="${quelle ? 'gespeichert – leer lassen = bleibt' : 'z. B. 8 Zeichen vom Display'}"></label>
      ${quelle ? '<label class="haken"><input type="checkbox" name="zugangscode_entfernen" value="1"> gespeicherten Zugangscode entfernen</label>' : ''}`;
  };
  const formular = (d, neu) => {
    // Drucker ändern verlangt eine frische Passkey-Bestätigung (public/passkey.js)
    return `<form method="post" action="/einstellungen/drucker" class="formular"${config.LOGIN_AUS ? '' : ' data-stufe="1"'}>
      ${neu ? '<input type="hidden" name="neu" value="1">' : `<input type="hidden" name="id" value="${esc(d.id)}">`}
      ${neu ? '<label>ID<input name="id" placeholder="p2s-7" required pattern="[a-z0-9\\-]{1,30}"></label>' : ''}
      <label>Name<input name="name" value="${esc(d.name || '')}" required></label>
      <label>Modell${auswahl('modell', MODELLE, d.modell || 'P2S')}</label>
      <label>Anbindung${auswahl('adapter', ADAPTER, d.adapter || 'bambu')}</label>
      <label>Adresse (feste IP im LAN)<input name="host" value="${esc(d.host || '')}" class="mono" placeholder="192.168.x.x"></label>
      <label>Seriennummer<input name="seriennummer" value="${esc(d.seriennummer || '')}" class="mono"></label>
      <label>Kamera${auswahl('kamera', KAMERA, d.kamera || 'keine')}<span class="klein">P2S: rtsps · A1, A2L, P1S: bambu6000 · ohne eingebaute Kamera: keine</span></label>
      <label>Kamera-URL (nur bei „url“)<input name="kamera_url" value="${esc(urlMaskiert(d.kamera_url))}"></label>
      <label>Bekannter Hinweis (grau statt rot)<input name="bekannt_hinweis" value="${esc(d.bekannt_hinweis || '')}"></label>
      <label>Reihenfolge<input name="sortierung" value="${esc(d.sortierung ?? 0)}" inputmode="numeric"></label>
      <label class="haken"><input type="checkbox" name="printflow" ${d.printflow ? 'checked' : ''}> PrintFlow3D-Plattenwechsler</label>
      <label class="haken"><input type="checkbox" name="aktiv" ${neu || d.aktiv ? 'checked' : ''}> aktiv</label>
      ${neu || d.adapter === 'bambu' ? codeFeld(d, neu) : ''}
      ${!neu && d.adapter === 'bambu' ? zertifikatFeld(ctx, d) : ''}
      <div><button class="klein ${neu ? 'gold' : 'haupt'}" type="submit">${neu ? 'Anlegen' : 'Speichern'}</button></div>
    </form>`;
  };
  // Zugangscode (nur Bambu): .env, gespeichert oder fehlt? Kapsel mit Wort – Farbe nie allein
  const codeZelle = (d) => {
    if (d.adapter !== 'bambu') return '<span class="klein">–</span>';
    const quelle = codeQuelle(d.id);
    if (quelle === 'env') return pill({ ton: 'ok', symbol: 'haken', text: 'in der .env' });
    if (quelle === 'gespeichert') return pill({ ton: 'ok', symbol: 'haken', text: 'gespeichert' });
    return pill({ ton: 'fehler', symbol: 'kreuz', text: 'fehlt', titel: 'Im Formular „bearbeiten“ eintragen' });
  };
  const druckerTabelle = `<div class="breit"><table class="tabelle zeilen-handy einst-drucker"><thead><tr>
      <th>Drucker</th><th class="l">Modell</th><th class="l">Anbindung</th><th class="l">Adresse</th><th class="l">Seriennummer</th><th class="l">Kamera</th><th class="l">Code</th></tr></thead>
    <tbody>${drucker.map((d) => `<tr class="${d.aktiv ? '' : 'pruefen'}"><td><b>${esc(d.name)}</b>${d.aktiv ? '' : ' <span class="klein">(inaktiv)</span>'}</td>
      <td class="l" data-label="Modell">${esc(modellText(d))}</td><td class="l" data-label="Anbindung">${esc(d.adapter)}</td>
      <td class="l mono" data-label="Adresse">${esc(d.host || '–')}</td><td class="l mono" data-label="Seriennummer">${esc(d.seriennummer || '–')}</td>
      <td class="l" data-label="Kamera">${esc(d.kamera)}</td><td class="l" data-label="Code">${codeZelle(d)}</td></tr>`).join('')}</tbody></table></div>
    ${drucker.map((d) => `<details class="bearbeiten"><summary>${esc(d.name)} bearbeiten</summary>${formular(d, false)}</details>`).join('')}`;

  const betriebHtml = `<form method="post" action="/einstellungen/betrieb" class="formular">
    <label>Soll-Druckstunden je Drucker und Tag<input name="betriebsstunden" value="${esc(betriebsstunden)}" inputmode="numeric"></label>
    <label>Filament-Lieferzeit (Tage)<input name="lieferzeit_tage" value="${esc(vorgaben.lieferzeitTage(db))}" inputmode="numeric"></label>
    <label>Puffer (Tage)<input name="puffer_tage" value="${esc(einstellung(db, 'puffer_tage', '14'))}" inputmode="numeric"></label>
    <label>Bedarfsquelle${quelleAuswahl(quelle, { mitPackstation: packstationZeigen(ctx, quelle) })}</label>
    <label>Bestseller-Vorrat (Tage)<input name="bestseller_vorrat_tage" value="${esc(verkaufModul.vorratTage(db))}" inputmode="numeric"></label>
    <label>Standard-Material<input name="filament_material" value="${esc(vorgaben.material(db))}" maxlength="20" autocapitalize="characters" spellcheck="false"></label>
    <label>Standard-Marke<input name="filament_marke" value="${esc(vorgaben.marke(db))}" maxlength="40" placeholder="leer = keine"></label>
    <label>Standard-Farbe<input name="filament_farbe" value="${esc(vorgaben.farbe(db))}" maxlength="40" placeholder="leer = keine"></label>
    <label>Netto je Rolle (g)<input name="filament_netto_g" value="${esc(vorgaben.nettoG(db))}" inputmode="numeric"></label>
    <div><button class="klein haupt" type="submit">Speichern</button></div>
  </form>
  <p class="klein">Nachbestell-Warnung beim Filament, sobald die Reichweite unter Lieferzeit + Puffer fällt. Lieferzeit = vom Bestellen
  bis die Rollen da sind.</p>
  <p class="klein">Standard-Material, -Marke, -Farbe und Netto: Vorschlag im Wareneingang; das Material gilt außerdem für Druckdateien
  ohne Angabe und im Druckplan für Drucker ohne zugeordnete Rolle.</p>
  <p class="klein">Bestseller-Vorrat: Hat der Druckplan sonst nichts zu tun, schlägt er Teile der meistverkauften Artikel vor –
  so viel, dass der Bestand für so viele Tage Verkauf reicht (Verkäufe der letzten 7 bzw. 30 Tage von der ${esc(QUELLE)}). 0 = aus.</p>
  ${packstationZeigen(ctx, quelle) ? packstationHtml(ctx) : ''}
  <div class="zeile"><span>Lagerquelle</span><span>${esc(einstellung(db, 'lagerquelle', 'lokal'))} <span class="klein">(Teile-Lager = gedruckt, noch nicht versandfertig: fertige Drucke buchen dazu${scansBuchenAb(ctx) ? `, Einlagerungen der ${esc(QUELLE)} buchen ab` : ''})</span></span></div>
  <div class="zeile"><span>Katalog (Teile, Artikel, Druckdateien, Bestand)</span><a class="knopf klein zweit" href="/katalog">${symbol('katalog')}Katalog öffnen</a></div>`;

  // Platte abnehmen: Abkühlen vor dem Abnehmen (Dienst abkuehlen) – Grenze, Höchstwartezeit, gemessene Dauer je Drucker
  const abk = ctx.dienste && ctx.dienste.abkuehlen;
  let abnehmenHtml = '<p class="klein">Abkühlen ist nicht aktiv.</p>';
  if (abk) {
    const { grenze, maxMin } = abk.einstellungen();
    const mitPlatte = drucker.filter((d) => !d.printflow && d.aktiv !== 0);
    const meist = abk.meistJeDrucker(mitPlatte.map((d) => d.id));
    abnehmenHtml = `<form method="post" action="/einstellungen/abnehmen" class="formular">
    <label>Abnehmen ab Bett-Temperatur (°C)<input name="abnehmen_bett_c" value="${esc(grenze)}" inputmode="numeric"></label>
    <label>Höchstens warten (min)<input name="abnehmen_max_min" value="${esc(maxMin)}" inputmode="numeric"></label>
    <div><button class="klein haupt" type="submit">Speichern</button></div>
  </form>
  <p class="klein">PETG löst sich von texturiertem PEI am besten kalt – Bett höchstens 35 °C (Bambu: Raumtemperatur), heiß abgezogen
  kann die Beschichtung ausreißen. Die Karte zeigt „Kühlt ab · kalt ab ca. …“, die Meldung „Platte abnehmen“ kommt einmal, wenn das Bett
  kalt ist – spätestens nach der Höchstwartezeit. Braucht ein geschlossener Drucker länger, die Höchstwartezeit hochsetzen. Platte biegen
  statt hebeln, kein Werkzeug aus Metall. PrintFlow wechselt die Platten selbst.</p>
  ${mitPlatte.map((d) => {
    const m = meist[d.id] || {};
    return `<div class="zeile"><span>${esc(d.name)}</span><span class="klein">${m.meistMin != null
      ? `meist ${esc(m.meistMin)} min bis kalt (${esc(m.anzahl)}× gemessen)` : 'noch nicht gemessen'}</span></div>`;
  }).join('')}`;
  }

  const zugangHtml = `<div class="zeile"><span>Adresse (PUBLIC_URL)</span><span class="mono">${esc(zugangInfo.origin)}</span></div>
  <div class="zeile"><span>Passkeys</span><span>${passkeyAnzahl} <a class="knopf klein zweit" href="/geraete">${symbol('schluessel')}Geräte &amp; Passkeys</a></span></div>
  <div class="zeile"><span>Hinter tailscale serve (HINTER_PROXY)</span><span>${config.HINTER_PROXY ? 'ja' : 'nein'}${zugangInfo.secure ? ' · Cookies nur über https' : ''}</span></div>
  ${zugangInfo.fehler ? `<div class="warn">${esc(zugangInfo.fehler)}</div>` : ''}
  ${!config.LOGIN_AUS && !zugangInfo.secure && !['localhost', '127.0.0.1'].includes(zugangInfo.rpId)
    ? '<div class="warn">PUBLIC_URL ist kein https – Passkeys und Push gehen so nur am Mac über localhost. Auf dem HEX-FARM-Rechner: tailscale serve und PUBLIC_URL=https://&lt;rechner&gt;.…ts.net (docs/de/installation.md).</div>' : ''}
  ${config.LOGIN_AUS ? '' : '<p class="klein">Drucker ändern und Passkeys verwalten verlangen eine frische Bestätigung mit Touch ID (gilt 5 Minuten).</p>'}`;

  const nurLesenHtml = `<p class="klein">Nachrichten an Drucker: HEX-FARM darf an Drucker nur Statusabfragen senden. Alles, was hinausgeht, steht hier (seit dem letzten Start).</p>
  ${arten.length ? `<table class="tabelle"><thead><tr><th>Art</th><th>Anzahl</th></tr></thead><tbody>
    ${arten.map(([a, n]) => `<tr><td class="mono">${esc(a)}</td><td>${n}</td></tr>`).join('')}</tbody></table>`
    : leer({ symbol: 'auge', text: 'Noch nichts gesendet.' })}
  ${ausgehend.length ? `<details><summary>Letzte ${ausgehend.length} Nachrichten</summary><div class="breit"><table class="tabelle"><tbody>
    ${ausgehend.map((e) => `<tr><td>${esc(datumZeit(e.zeit))}</td><td class="l">${esc(e.drucker)}</td><td class="l mono">${esc(e.ziel || '')}</td>
      <td class="l mono">${esc(JSON.stringify(e.inhalt).slice(0, 160))}</td></tr>`).join('')}</tbody></table></div></details>` : ''}`;

  const texte = tabelleQuelle();
  const TEXTE_ART = {
    HMS_TEXTE: 'HMS_TEXTE', Datenordner: 'Datenordner',
    keine: 'keine – nur eigene Texte, Codes verlinken das Bambu-Wiki',
  };
  const systemHtml = `<div class="zeile"><span>Version</span><span>${esc(require('../../../package.json').version)}</span></div>
  <div class="zeile"><span>Modus</span><span>${config.SIM_ALLE ? 'Simulation' : 'Live'}${config.LOGIN_AUS ? ' · Login AUS' : ''}</span></div>
  <div class="zeile"><span>Datenordner</span><span class="mono">${esc(config.DATEN_DIR)}</span></div>
  <div class="zeile"><span>Lauschadresse</span><span class="mono">${esc(!config.HOST || ['0.0.0.0', '::'].includes(config.HOST) ? 'alle Adressen' : config.HOST)}</span></div>
  ${config.geheimQuellen ? `<div class="zeile"><span>Schlüssel (Anmeldung · Push)</span><span>${esc(GEHEIM_QUELLE[config.geheimQuellen.sitzung] || config.geheimQuellen.sitzung)}
    · ${esc(GEHEIM_QUELLE[config.geheimQuellen.vapid] || config.geheimQuellen.vapid)}</span></div>` : ''}
  <div class="zeile" id="meldungstexte"><span>Meldungstexte (Bambu-Tabelle)</span><span>${esc(TEXTE_ART[texte.art] || texte.art)}${texte.stand ? ` · Stand ${esc(texte.stand)}` : ''}${texte.codes ? ` · ${texte.codes} Codes` : ''}</span></div>
  ${texte.fehler.map((f) => `<div class="warn">Meldungstexte: ${esc(f)}</div>`).join('')}
  <div class="zeile"><span>Backups (täglich, 14 Stände)</span><span class="klein">${backups.length ? esc(backups.slice(0, 3).join(', ')) : 'noch keins'}</span></div>
  ${config.LOGIN_AUS ? '' : '<form method="post" action="/logout" style="margin-top:12px;"><button class="aus" type="submit">Abmelden</button></form>'}`;

  const inhalt = `${STIL}
<div class="einst">
${unterNavigation()}
<div class="einst-inhalt">
${abschnitt({
    titel: 'Drucker', anzahl: drucker.length, id: 'drucker',
    inhalt: `${config.SIM_ALLE ? '<div class="info">SIM_ALLE=1: Änderungen werden gespeichert, aber alle Drucker bleiben simuliert.</div>' : ''}
  <p class="klein">Zugangscodes (LAN-Code vom Drucker-Display) trägst du im Formular „bearbeiten“ ein. HEX-FARM verwahrt sie auf dem
  HEX-FARM-Rechner im Datenordner (<span class="mono">geheim/</span>, nur für HEX-FARM lesbar) und zeigt sie nie wieder an; ein Code in der
  <span class="mono">.env</span> hat Vorrang. Für Bambu-Drucker reicht der normale LAN-Code – kein Entwicklermodus, kein „LAN only“.
  Beim P2S für die Kamera „LAN Mode Liveview“ einschalten.</p>
  ${druckerTabelle}
  <details class="bearbeiten"><summary><b>+ Drucker hinzufügen</b></summary>${formular({}, true)}</details>`,
  })}
${abschnitt({ titel: 'Betrieb', id: 'betrieb', inhalt: betriebHtml })}
${abschnitt({ titel: 'Platte abnehmen', id: 'abnehmen', inhalt: abnehmenHtml })}
${abschnitt({
    titel: 'Darstellung', id: 'darstellung',
    inhalt: `<p class="klein">Hell, dunkel oder wie das Gerät eingestellt ist. Die Wahl merkt sich dieser Browser – der Knopf in der Seitenleiste
  (am Handy oben neben dem Farmstatus) schaltet ebenso um.</p>
  ${themaWahl()}`,
  })}
${abschnitt({ titel: 'Zugang & Geräte', id: 'zugang', inhalt: zugangHtml })}
${push.abschnitt(ctx)}
${abschnitt({ titel: 'Kameras', id: 'kameras', inhalt: kameraHtml(drucker, kamera) })}
${abschnitt({ titel: 'Nur-Lese-Nachweis', id: 'nurlesen', inhalt: nurLesenHtml })}
${abschnitt({ titel: 'System', id: 'system', inhalt: systemHtml })}
</div>
</div>`;
  return rahmen('einstellungen', inhalt, {
    titel: 'HEX-FARM · Einstellungen', meldung, fehler, skripte: ['passkey.js', 'push.js'], ...leiste(ctx),
    kopf: seitenKopf({
      symbol: 'einstellungen', titel: 'Einstellungen',
      unterzeile: 'Drucker, Betrieb, Zugang und Meldungen – und was HEX-FARM an die Drucker sendet',
    }),
  });
}

function routen(app, ctx) {
  const zurueck = (res, m, f) => res.redirect(`/einstellungen?${m ? `m=${encodeURIComponent(m)}` : `f=${encodeURIComponent(f)}`}`);

  app.get('/einstellungen', (req, res) => res.send(seiteEinstellungen(ctx, { meldung: req.query.m || '', fehler: req.query.f || '' })));

  app.post('/einstellungen/drucker', (req, res) => {
    // Schutz gegen gestohlene Sitzungen: Drucker ändern nur mit frischer Touch-ID-Bestätigung
    if (!auth.stufeGueltig(req, ctx.config)) {
      return zurueck(res, null, 'Drucker ändern braucht eine frische Bestätigung mit Touch ID (Passkey) – bitte erneut speichern.');
    }
    const { d, fehler } = druckerAusFormular(req.body);
    if (fehler.length) return zurueck(res, null, fehler.join(' · '));
    const vorhanden = ctx.db.prepare('SELECT id, kamera_url FROM drucker WHERE id = ?').get(d.id);
    // maskierte Kamera-URL unverändert zurück → gespeichertes Passwort bleibt
    if (d.kamera_url && (d.kamera_url.includes(`:${URL_MASKE}@`) || d.kamera_url.includes(`=${encodeURIComponent(URL_MASKE)}`) || d.kamera_url.includes(`=${URL_MASKE}`))) {
      if (vorhanden && vorhanden.kamera_url && urlMaskiert(vorhanden.kamera_url) === d.kamera_url) d.kamera_url = vorhanden.kamera_url;
      else return zurueck(res, null, 'Kamera-URL: Passwort bitte neu eingeben (*** ist nur die Anzeige des gespeicherten).');
    }
    if (req.body.neu && vorhanden) return zurueck(res, null, `Die ID ${d.id} gibt es schon.`);
    if (!req.body.neu && !vorhanden) return zurueck(res, null, 'Unbekannter Drucker.');
    // Zugangscode aus dem Formular: erst prüfen, dann (nach dem Drucker) speichern – nie loggen, nie anzeigen
    const codes = ctx.config.druckerCodes;
    const neuerCode = String(req.body.zugangscode ?? '').trim();
    const codeEntfernen = req.body.zugangscode_entfernen === '1' && !neuerCode;
    const imEnv = typeof ctx.config.envCodeFuer === 'function' && Boolean(ctx.config.envCodeFuer(d.id));
    let codeText = '';
    if ((neuerCode || codeEntfernen) && !imEnv) {
      if (!codes) return zurueck(res, null, 'Zugangscodes können hier nicht gespeichert werden – in die .env eintragen.');
      if (codes.fehler) return zurueck(res, null, codes.fehler);
      if (neuerCode && !geheim.CODE_MUSTER.test(neuerCode)) {
        return zurueck(res, null, 'Zugangscode: 4 bis 32 Buchstaben oder Ziffern (LAN-Code vom Drucker-Display).');
      }
    } else if (neuerCode && imEnv) {
      codeText = ' Der Zugangscode aus der .env hat Vorrang – der eingegebene wurde nicht gespeichert.';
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
        if (neuerCode) { codes.setzen(d.id, neuerCode); codeText = ' Zugangscode gespeichert.'; }
        else if (codes.entfernen(d.id)) codeText = ' Zugangscode entfernt.';
      } catch (e) {
        codeText = ` Zugangscode NICHT gespeichert: ${e.message}`;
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
          (ctx.log || console).warn(`[${d.id}] Neues Zertifikat für ${m[1]} angenommen (Einstellungen).`);
        } else {
          veraltet += 1;
        }
      }
      if (angenommen) codeText += ` Neues Zertifikat angenommen (${angenommen}).`;
      if (veraltet) codeText += ' Ein Zertifikat hat sich inzwischen erneut geändert – NICHT angenommen, bitte neu prüfen.';
    }
    ctx.manager.neuLaden();
    // alte Kameraverbindung beenden (schlägt fehl, wenn keine Kamera/kein Code – egal)
    try {
      if (ctx.dienste.kamera && typeof ctx.dienste.kamera.freigeben === 'function') ctx.dienste.kamera.freigeben(d.id);
    } catch (e) { /* nichts zu beenden */ }
    return zurueck(res, `${d.name} gespeichert – Verbindung wird neu aufgebaut.${codeText}`);
  });

  app.post('/einstellungen/abnehmen', (req, res) => {
    const abk = ctx.dienste && ctx.dienste.abkuehlen;
    if (!abk) return zurueck(res, null, 'Abkühlen ist nicht aktiv.');
    try {
      const e = abk.einstellungenSpeichern(req.body || {});
      return zurueck(res, `Gespeichert: abnehmen ab ${e.grenze} °C, höchstens ${e.maxMin} min warten.`);
    } catch (e) {
      return zurueck(res, null, e.message);
    }
  });

  app.post('/einstellungen/betrieb', (req, res) => {
    const h = Number(String(req.body.betriebsstunden || '').replace(',', '.'));
    if (!(h > 0 && h <= 24)) return zurueck(res, null, 'Soll-Druckstunden: Zahl zwischen 1 und 24.');
    const liefer = parseInt(req.body.lieferzeit_tage ?? String(vorgaben.lieferzeitTage(ctx.db)), 10);
    const puffer = parseInt(req.body.puffer_tage ?? '14', 10);
    if (!(liefer >= 0 && liefer <= 365)) return zurueck(res, null, 'Lieferzeit: 0 bis 365 Tage.');
    if (!(puffer >= 0 && puffer <= 365)) return zurueck(res, null, 'Puffer: 0 bis 365 Tage.');
    // ohne Feld (älteres Formular): bleibt, wie es ist
    const vorratText = String(req.body.bestseller_vorrat_tage ?? '').trim();
    const vorrat = vorratText === '' ? null : /^\d{1,2}$/.test(vorratText) ? Number(vorratText) : NaN;
    if (vorrat !== null && !(vorrat >= 0 && vorrat <= verkaufModul.MAX_TAGE)) {
      return zurueck(res, null, `Bestseller-Vorrat: 0 bis ${verkaufModul.MAX_TAGE} Tage (0 = aus).`);
    }
    const filament = vorgaben.ausFormular(req.body); // fehlende Felder (älteres Formular) bleiben
    if (filament.fehler) return zurueck(res, null, filament.fehler);
    const quelle = req.body.bedarfsquelle;
    if (quelle !== undefined && !Object.keys(QUELLE_TEXT).includes(quelle)) {
      return zurueck(res, null, `Bedarfsquelle: nur „von Hand“ oder „${QUELLE_AUSWAHL}“ .`);
    }
    if (quelle !== undefined) einstellungSetzen(ctx.db, 'bedarfsquelle', quelle);
    einstellungSetzen(ctx.db, 'betriebsstunden', h);
    einstellungSetzen(ctx.db, 'lieferzeit_tage', liefer);
    einstellungSetzen(ctx.db, 'puffer_tage', puffer);
    if (vorrat !== null) einstellungSetzen(ctx.db, 'bestseller_vorrat_tage', vorrat);
    for (const [schluessel, wert] of Object.entries(filament.werte)) einstellungSetzen(ctx.db, schluessel, wert);
    return zurueck(res, 'Gespeichert.');
  });
}

module.exports = { routen, seiteEinstellungen, druckerAusFormular, kameraHtml, urlMaskiertFuerTest: urlMaskiert };
