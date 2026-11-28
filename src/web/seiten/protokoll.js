// ============================================================
//  PROTOKOLL – jeder Druck mit Ergebnis, Platten, Teilen, Gramm.
//  „Bitte prüfen" (geprueft=0) gelb, Fehlschläge rot. Zuordnen lernt
//  Dateinamen-Muster; „Druckdatei ändern" (jede Zeile, auch laufende Drucke)
//  bucht falsch zugeordnete Drucke um; Nachtragen für Drucker ohne Live-Daten.
//  Laufende Drucke stehen immer oben; „Korrigieren" kann auch Start/Ende setzen
//  (Zeiten von Hand, nur abgeschlossene Drucke). „Korrigieren" und „Bestätigen" schicken
//  den Stand beim Laden mit – hat sich der Druck seitdem geändert, wird nichts gespeichert.
//  Alle Formulare: POST → Redirect mit ?m= (bzw. ?f= bei Fehlern).
//  Aufbau: Seitenkopf, Zahlen-Streifen (Drucke, fertig, fehlgeschlagen/abgebrochen – über den ganzen Filter;
//  dazu die Aufgaben „bitte prüfen" und „nicht zugeordnet" mit derselben Menge wie dort, wohin sie führen),
//  Filterleiste (GET, geht ohne JavaScript: der Zeitraum schickt das Formular mit ab), Tabelle mit Teil-Bild aus
//  dem Katalog (aus derselben Abfrage wie die Zeilen) und Ergebnis als Kapsel, dann „Nicht zugeordnet"
//  (#zuordnen) und „Druck nachtragen" (#nachtragen).
//  „Bitte prüfen" zählt überall gleich – Abzeichen PROTOKOLL, Statistik, Streifen und Liste ?pruefen=1:
//  ungeprüft und nicht mehr laufend, ohne Zeitraum (ein älterer Druck wartet genauso auf Bestätigung).
// ============================================================
const { rahmen, esc } = require('../rahmen');
const { datumZeit, dauer, endeText, gramm: grammText, zahl } = require('../format');
const { normalisieren, findenIn } = require('../../katalog/zuordnung');
const { bildUrl } = require('../../katalog/bild');
const { nurDruckdateiName } = require('../../jobs/protokoll');
const { einstellung } = require('../../db');
const {
  seitenKopf, kopfLink, abschnitt, pill, zusammenfassung, leer: leerstand,
} = require('../muster');
const { leiste } = require('../abzeichen');
const hms = require('../../drucker/hms');
const { t, tx, txn, th, tn, T } = require('../../sprache');

const TAGE = [7, 30, 90];
// Anzeige mit t(ERGEBNIS_TEXT[e])
const ERGEBNIS_TEXT = {
  laeuft: T('running'), fertig: T('finished'), fehlgeschlagen: T('failed'), abgebrochen: T('cancelled'), unbekannt: T('unknown'),
};
const ERGEBNISSE = ['fertig', 'fehlgeschlagen', 'abgebrochen', 'unbekannt'];
// Ergebnis als Kapsel: [Ton, Symbol] – Wort steht immer dabei (Farbe nie allein)
const ERGEBNIS_KAPSEL = {
  laeuft: ['info', 'uhr'], fertig: ['ok', 'haken'], fehlgeschlagen: ['fehler', 'kreuz'], abgebrochen: ['fehler', 'kreuz'],
  unbekannt: ['neutral', 'frage'],
};
// Ergebnis als getönte Kapsel – auch in „Letzte Drucke" der Detailseite
const ergebnisKapsel = (ergebnis) => {
  const [ton, sym] = ERGEBNIS_KAPSEL[ergebnis] || ['neutral', 'frage'];
  return pill({ ton, symbol: sym, text: ERGEBNIS_TEXT[ergebnis] ? t(ERGEBNIS_TEXT[ergebnis]) : ergebnis });
};
const TAG_MS = 24 * 60 * 60 * 1000;
// „bitte prüfen": wie das Abzeichen PROTOKOLL (abzeichen.js) und die Statistik – laufende lassen sich noch nicht bestätigen
const PRUEFEN_SQL = "j.geprueft = 0 AND j.ergebnis != 'laeuft'";
// „nicht zugeordnet": wie der Abschnitt #zuordnen – die letzten 90 Tage (und was läuft), alle Drucker
const OFFEN_TAGE = 90;
const OFFEN_SQL = "j.druckdatei_id IS NULL AND (COALESCE(j.ende, j.start, 0) >= @seitOffen OR j.ergebnis = 'laeuft')";

const STIL = `<style>
  .protokoll-filter { margin:0 0 16px; }
  .protokoll-filter select { min-width:170px; }
  .protokoll-filter .segment button { min-height:32px; } /* gleich hoch wie Auswahl und Schalter (42 px) */
  .seiten { display:flex; gap:10px; align-items:center; justify-content:center; margin:14px 0 2px; }
  /* Tabelle: Teil-Bild vorn, Ergebnis als Kapsel. Zwölf Spalten neben der Seitenleiste: etwas weniger Rand
     je Zelle, damit sie bei 1440 px ganz passt (schmaler scrollt sie in ihrer Karte) */
  @media (min-width:761px) {
    .protokoll-tabelle th, .protokoll-tabelle td { padding-left:5px; padding-right:5px; }
    .protokoll-tabelle time > span { display:block; } /* Tag über der Uhrzeit */
    .protokoll-tabelle td[data-label="Dauer"] { white-space:nowrap; } /* „10 h 44 min" in einer Zeile */
  }
  .protokoll-tabelle th.pb-zelle, .protokoll-tabelle td.pb-zelle { width:48px; padding-left:8px; padding-right:0; }
  .pb-bild { display:block; width:40px; height:40px; border-radius:6px; object-fit:contain; background:var(--balken); }
  .pb-kapseln { display:flex; flex-direction:column; align-items:flex-start; gap:4px; }
  /* „Während des Drucks": Meldungen und Pausen – Bernstein wie jede Störung, Code klein daneben */
  .pb-meldungen { margin:0 0 4px; padding:0; list-style:none; color:var(--problem-text); font-weight:700; font-size:13px; }
  .pb-meldungen li { overflow-wrap:anywhere; }
  .pb-meldungen .mono { font-size:11px; font-weight:400; opacity:.85; }
  .protokoll-tabelle time { white-space:nowrap; }
  .protokoll-tabelle .mono { font-size:13px; overflow-wrap:anywhere; }
  .protokoll-tabelle td.pb-datei { min-width:150px; } /* Dateiname an _ . - umbrechen (<wbr>), nicht mitten im Wort */
  /* Hinweise nicht Wort für Wort umbrechen; Aufklapp-Zeilen der Aktionen mit hängendem Einzug
     („Druckdatei / ändern": die zweite Zeile steht unter dem Text, nicht unter dem Dreieck) */
  .protokoll-tabelle td[data-label="Hinweise"] { min-width:110px; }
  .protokoll-tabelle td.aktionen-zelle > details > summary { padding-left:13px; text-indent:-13px; }
  /* aufgeklappte Formulare (Korrigieren, Druckdatei ändern): Felder so breit wie das Formular – sonst macht die
     längste Druckdatei in der Auswahl die Spalte breit und die Tabelle scrollt seitlich */
  .pb-form { display:flex; flex-direction:column; gap:6px; margin-top:6px; min-width:180px; }
  .pb-form select, .pb-form input:not([type="checkbox"]) { width:100%; min-width:0; }
  /* Zustand der Zeile als Streifen links statt als Fläche – die Kapseln tragen Farbe und Wort
     (auf gelber Fläche verschwände die gelbe Kapsel „bitte prüfen") */
  .protokoll-tabelle tr.pruefen td, .protokoll-tabelle tr.fehler td { background:none; }
  .protokoll-tabelle tr.pruefen > td:first-child { box-shadow:inset 4px 0 0 var(--gelb); }
  .protokoll-tabelle tr.fehler > td:first-child { box-shadow:inset 4px 0 0 var(--rot); }
  .nachtragen { display:grid; grid-template-columns:repeat(auto-fill, minmax(210px, 1fr)); gap:10px; align-items:end; }
  .nachtragen label { display:flex; flex-direction:column; gap:4px; font-size:13px; color:var(--leise); }
  .nachtragen select, .nachtragen input { width:100%; }
  @media (max-width:760px) {
    .protokoll-filter { gap:8px; }
    .protokoll-filter select { flex:1 1 100%; }
    .protokoll-filter .segment { flex:1 1 100%; flex-wrap:nowrap; }
    .protokoll-filter .segment button { flex:1; padding:0 8px; }
    .protokoll-filter .wl-schalter, .protokoll-filter > button { flex:1 1 auto; }
    /* Karte je Druck: Teil-Bild oben rechts, Zustand als Streifen links */
    .protokoll-tabelle tr { position:relative; }
    .protokoll-tabelle td.pb-zelle { position:absolute; top:8px; right:10px; width:auto; min-height:0; padding:0; }
    .protokoll-tabelle .pb-ohne { display:none; }
    .protokoll-tabelle td.pb-zelle + td, .protokoll-tabelle td.pb-zelle + td + td { padding-right:50px; }
    .karten-handy.protokoll-tabelle tr.pruefen, .karten-handy.protokoll-tabelle tr.fehler { background:none; }
    .protokoll-tabelle tr.pruefen { border-left:4px solid var(--gelb); }
    .protokoll-tabelle tr.fehler { border-left:4px solid var(--rot); }
    .protokoll-tabelle tr.pruefen > td:first-child, .protokoll-tabelle tr.fehler > td:first-child { box-shadow:none; }
  }
</style>`;
const PRO_SEITE = 100; // Zeilen je Seite – vorher brach die Liste still bei 500 ab
// Im Filter „bitte prüfen" nimmt jedes Bestätigen eine Zeile aus der Liste; mit Seiten
// rutschten Zeilen der nächsten Seite unbemerkt nach vorn. Dort darum eine Seite (bis 500).
const PRO_SEITE_PRUEFEN = 500;

// ---- Zeitzone: datetime-local ↔ Epoch-ms ----

// Intl-Formatierer je Zeitzone nur einmal bauen – die Seite füllt bis zu 1000 Zeitfelder vor
const formatierer = new Map();
function formatiererFuer(tz, art) {
  const schluessel = `${art}|${tz}`;
  if (!formatierer.has(schluessel)) {
    formatierer.set(schluessel, art === 'teile'
      ? new Intl.DateTimeFormat('en-US', {
        timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
        hour: '2-digit', minute: '2-digit', second: '2-digit',
      })
      : new Intl.DateTimeFormat('sv-SE', {
        timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
      }));
  }
  return formatierer.get(schluessel);
}

function tzVersatz(ms, tz) {
  const tl = Object.fromEntries(formatiererFuer(tz, 'teile').formatToParts(new Date(ms)).map((p) => [p.type, p.value]));
  const wand = Date.UTC(Number(tl.year), Number(tl.month) - 1, Number(tl.day), Number(tl.hour) % 24, Number(tl.minute), Number(tl.second));
  return wand - Math.floor(ms / 1000) * 1000;
}

// '2026-09-29T10:30' (Wandzeit in tz) → ms oder null (auch für 30.02. oder 24:00).
// Herbst-Umstellung: 02:00–02:59 gibt es zweimal – genommen wird die spätere (Winterzeit),
// mit naheBei (ms, z. B. der bisherige Wert) die näher daran liegende; ohne naheBei mit bis bzw.
// ab (ms, z. B. das andere Feld) die späteste nicht danach bzw. die früheste nicht davor, wenn es sie gibt.
// Frühjahrs-Umstellung: 02:xx gibt es nicht – wird zu 03:xx.
function lokalZuMs(text, tz, { naheBei = null, bis = null, ab = null } = {}) {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::\d{2})?$/.exec(String(text || '').trim());
  if (!m) return null;
  const [jahr, monat, tag, stunde, minute] = m.slice(1).map(Number);
  const wand = Date.UTC(jahr, monat - 1, tag, stunde, minute);
  const d = new Date(wand);
  if (!Number.isFinite(wand) || d.getUTCFullYear() !== jahr || d.getUTCMonth() !== monat - 1 || d.getUTCDate() !== tag
    || d.getUTCHours() !== stunde || d.getUTCMinutes() !== minute) return null;
  let ms = wand - tzVersatz(wand, tz);
  ms = wand - tzVersatz(ms, tz); // Sommerzeit-Grenze
  // doppelte Stunde: die frühere Lesart (Versatz von vor der Umstellung) zeigt dieselbe Wandzeit
  const frueher = wand - tzVersatz(ms - 6 * 3600000, tz);
  const doppelt = frueher < ms && msZuLokal(frueher, tz) === msZuLokal(ms, tz);
  if (doppelt && naheBei != null && Math.abs(frueher - naheBei) < Math.abs(ms - naheBei)) ms = frueher;
  if (doppelt && naheBei == null && ((bis != null && ms > bis && frueher <= bis) || (ab != null && frueher >= ab))) ms = frueher;
  return ms;
}

function msZuLokal(ms, tz) {
  return formatiererFuer(tz, 'feld').format(new Date(ms)).replace(' ', 'T');
}

// ---- Filter ----

function filterLesen(q = {}) {
  const drucker = /^[a-z0-9-]{1,40}$/.test(String(q.drucker || '')) ? String(q.drucker) : '';
  const tl = parseInt(q.tage, 10);
  const seite = parseInt(q.seite, 10);
  return {
    drucker, tage: TAGE.includes(tl) ? tl : 7, pruefen: q.pruefen === '1', meldungen: q.meldungen === '1',
    seite: Number.isInteger(seite) && seite >= 1 && seite <= 100000 ? seite : 1,
  };
}

function filterPfad(f) {
  const teile = [];
  if (f.drucker) teile.push(`drucker=${encodeURIComponent(f.drucker)}`);
  if (f.tage !== 7) teile.push(`tage=${f.tage}`);
  if (f.pruefen) teile.push('pruefen=1');
  if (f.meldungen) teile.push('meldungen=1');
  if (f.seite > 1) teile.push(`seite=${f.seite}`);
  return `/protokoll${teile.length ? `?${teile.join('&')}` : ''}`;
}

// ---- Meldungen während eines Drucks (0.9.2) ----
// Der Manager schreibt jede neue Meldung eines Druckers mit Uhrzeit in „ereignis" (art 'fehler'), Pausen stehen in
// „status_intervall". Je Druck: was zwischen Start und Ende (laufend: jetzt) kam – nur, was den Druck betrifft
// (hms.kommtInFrage: keine Wartung, keine Codes ohne Text, keine Systemhinweise, Abbruch- und Lade-Dialoge),
// je Code einmal mit Anzahl – dazu die Pausen mit Gesamtdauer. Je Drucker eine Abfrage über den ganzen Zeitraum.
// jobs: [{ id, drucker_id, drucker_modell, start, ende }] → Map(job.id → { liste: [{ code, text, anzahl }], pausen, pauseMin })
function meldungenFuer(db, jobs, jetzt = Date.now()) {
  const erg = new Map();
  const jeDrucker = new Map();
  for (const j of jobs) {
    if (!j.start) continue;
    if (!jeDrucker.has(j.drucker_id)) jeDrucker.set(j.drucker_id, []);
    jeDrucker.get(j.drucker_id).push(j);
  }
  const ereignisse = db.prepare(`SELECT zeit, code, text FROM ereignis WHERE art = 'fehler' AND drucker_id = ?
    AND zeit >= ? AND zeit <= ? AND code IS NOT NULL ORDER BY zeit`);
  const pausen = db.prepare(`SELECT von, bis FROM status_intervall WHERE drucker_id = ? AND status = 'pause'
    AND von <= ? AND COALESCE(bis, ?) >= ? ORDER BY von`);
  for (const [id, liste] of jeDrucker) {
    const von = Math.min(...liste.map((j) => j.start));
    const bis = Math.max(...liste.map((j) => j.ende || jetzt));
    const ev = ereignisse.all(id, von, bis);
    const pa = pausen.all(id, bis, jetzt, von);
    for (const j of liste) {
      const ende = j.ende || jetzt;
      const jeCode = new Map();
      for (const e of ev) {
        if (e.zeit < j.start || e.zeit > ende) continue;
        const eintrag = hms.eintragAusCode(e.code, j.drucker_modell);
        if (!eintrag || !hms.kommtInFrage(eintrag)) continue;
        const k = jeCode.get(eintrag.code) || { code: eintrag.code, text: e.text || eintrag.text || null, anzahl: 0 };
        k.anzahl += 1;
        jeCode.set(eintrag.code, k);
      }
      let anzahl = 0;
      let ms = 0;
      for (const p of pa) {
        const a = Math.max(p.von, j.start);
        const b = Math.min(p.bis || jetzt, ende);
        if (b > a) { anzahl += 1; ms += b - a; }
      }
      if (jeCode.size || anzahl) erg.set(j.id, { liste: [...jeCode.values()], pausen: anzahl, pauseMin: Math.round(ms / 60000) });
    }
  }
  return erg;
}

function meldungenHtml(m) {
  if (!m) return '';
  const zeilen = m.liste.map((k) => `<li>${esc(k.text || t('Error without text'))} <span class="mono">${esc(k.code)}</span>`
    + `${k.anzahl > 1 ? ` ×${k.anzahl}` : ''}</li>`);
  if (m.pausen) zeilen.push(`<li>${tx('Pause')}${m.pausen > 1 ? ` ${m.pausen}×` : ''} · ${esc(dauer(m.pauseMin))}</li>`);
  return `<ul class="pb-meldungen" aria-label="${esc(t('During the print'))}">${zeilen.join('')}</ul>`;
}

function hinweise(j, { lagerLokal = true } = {}) {
  const h = [];
  if (j.fingerabdruck_art === 'manuell') h.push(t('added by hand'));
  if (j.ende_quelle === 'nachgetragen') h.push(t('added later – the app was off during the print'));
  if (j.start_quelle === 'geschaetzt') h.push(t('start estimated'));
  if (j.start_quelle === 'nachgetragen') h.push(t('start unknown'));
  if (j.ende_quelle === 'geschaetzt') h.push(t('end estimated'));
  if (j.ende_quelle === 'zuletzt_gesehen') h.push(t('end = last seen'));
  if (j.fingerabdruck_art !== 'manuell' && (j.start_quelle === 'manuell' || j.ende_quelle === 'manuell')) h.push(t('times by hand'));
  if (j.platten_quelle === 'schaetzung') h.push(t('plates estimated'));
  if (j.platten_quelle === 'manuell') h.push(t('plates by hand'));
  if (j.gramm_quelle === 'drucker') h.push(t('grams from the printer'));
  if (j.gramm_quelle === 'manuell') h.push(t('grams by hand'));
  if (j.fingerabdruck_art === 'schwach') h.push(t('weak identification'));
  if (j.schleifen_erkannt > 0) h.push(t('PrintFlow: {n} plate changes detected (hint)', { n: j.schleifen_erkannt }));
  if (j.fehlercode) h.push(t('Code {code}', { code: j.fehlercode }));
  if (!j.druckdatei_id) h.push(t('not assigned'));
  if (lagerLokal && j.ergebnis === 'fertig' && j.druckdatei_id && !j.buchungen && j.platten_ist > 0) h.push(t('not booked into stock'));
  if (j.notiz) h.push(j.notiz);
  return h;
}

function teileText(j, teileJeDatei) {
  const liste = teileJeDatei.get(j.druckdatei_id) || [];
  if (!liste.length) return '–';
  return liste.map((tl) => (j.platten_ist != null
    ? `${tl.stueck_platte * j.platten_ist}× ${tl.name}`
    : t('{n}×/plate {name}', { n: tl.stueck_platte, name: tl.name }))).join(', ');
}

// Stand eines Drucks beim Laden der Seite (Ergebnis|Start|Ende in ms) – die Formulare Korrigieren und
// Bestätigen schicken ihn mit. Weicht er beim Absenden ab (z. B. hat die Erkennung den Druck inzwischen
// wieder geöffnet und beendet), sind die vorausgefüllten Werte veraltet und gälten doch als Eingabe –
// bzw. bestätigt würde ein Stand, den niemand gesehen hat.
const standVon = (j) => `${j.ergebnis}|${j.start ?? ''}|${j.ende ?? ''}`;

// ---- Seite ----

// optionen.jetzt: Uhr von außen (Tests mit fester Zeit), sonst Date.now()
function seiteProtokoll(ctx, query = {}, { jetzt = Date.now() } = {}) {
  const { db } = ctx;
  const tz = (ctx.config && ctx.config.ZEITZONE) || 'Europe/Berlin';
  const f = filterLesen(query);
  const seit = jetzt - f.tage * TAG_MS;
  const lagerLokal = einstellung(db, 'lagerquelle', 'lokal') === 'lokal';

  const drucker = db.prepare('SELECT id, name, adapter FROM drucker WHERE aktiv = 1 ORDER BY sortierung, id').all();
  // „bitte prüfen" zeigt alle offenen Drucke, nicht nur die des Zeitraums (sonst fehlen ältere, die das Abzeichen zählt)
  const bedingungen = [f.pruefen ? PRUEFEN_SQL : "(COALESCE(j.ende, j.start, 0) >= @seit OR j.ergebnis = 'laeuft')"];
  if (f.drucker) bedingungen.push('j.drucker_id = @drucker');
  const filterSql = `WHERE ${bedingungen.join(' AND ')}`;
  const parameter = { seit, drucker: f.drucker };
  // Zähler in EINEM Durchgang: Drucke, fertig, fehlgeschlagen über den ganzen Filter (nicht nur die angezeigte
  // Seite); die Aufgaben ohne Zeitraum, mit derselben Menge wie dort, wohin sie führen – „bitte prüfen" wie das
  // Abzeichen und die Liste ?pruefen=1 (der Drucker-Filter gilt), „nicht zugeordnet" wie der Abschnitt #zuordnen
  const imFilter = `(${bedingungen.join(' AND ')})`;
  const zaehler = db.prepare(`SELECT COALESCE(SUM(${imFilter}), 0) AS alle,
      COALESCE(SUM(${imFilter} AND j.ergebnis = 'fertig'), 0) AS fertig,
      COALESCE(SUM(${imFilter} AND j.ergebnis IN ('fehlgeschlagen', 'abgebrochen')), 0) AS fehler,
      COALESCE(SUM(${PRUEFEN_SQL}${f.drucker ? ' AND j.drucker_id = @drucker' : ''}), 0) AS pruefen,
      COALESCE(SUM(${OFFEN_SQL}), 0) AS offen
    FROM job j`).get({ ...parameter, seitOffen: jetzt - OFFEN_TAGE * TAG_MS });
  // Meldungen während der Drucke: für alle Drucke im Filter (auch für die Zahl im Streifen und „nur mit Meldungen")
  const imZeitraum = db.prepare(`SELECT j.id, j.drucker_id, j.start, j.ende, d.modell AS drucker_modell
    FROM job j JOIN drucker d ON d.id = j.drucker_id ${filterSql}`).all(parameter);
  const meldungen = meldungenFuer(db, imZeitraum, jetzt);
  const nurMit = f.meldungen ? ' AND j.id IN (SELECT value FROM json_each(@mitMeldungen))' : '';
  const anzahlListe = f.meldungen ? meldungen.size : zaehler.alle;
  const proSeite = f.pruefen ? PRO_SEITE_PRUEFEN : PRO_SEITE;
  const seiten = Math.max(1, Math.ceil(anzahlListe / proSeite));
  const seite = Math.min(f.seite, seiten);
  const zurueck = filterPfad({ ...f, seite });
  // Teil-Bild (dd.bild_stand) kommt aus derselben Abfrage – keine Abfrage je Zeile
  const jobs = db.prepare(`SELECT j.*, d.name AS drucker_name, d.modell AS drucker_modell, dd.name AS druckdatei_name, dd.platten AS datei_platten,
      dd.bild_stand AS bild_stand, (SELECT COUNT(*) FROM lagerbuchung l WHERE l.job_id = j.id) AS buchungen
    FROM job j JOIN drucker d ON d.id = j.drucker_id LEFT JOIN druckdatei dd ON dd.id = j.druckdatei_id
    ${filterSql}${nurMit}
    ORDER BY (j.ergebnis = 'laeuft') DESC, COALESCE(j.start, j.ende) DESC, j.id DESC LIMIT @limit OFFSET @offset`)
    .all({ ...parameter, mitMeldungen: JSON.stringify([...meldungen.keys()]), limit: proSeite, offset: (seite - 1) * proSeite });

  const teileJeDatei = new Map();
  for (const tl of db.prepare(`SELECT dt.druckdatei_id, dt.stueck_platte, tl.name
      FROM druckdatei_teil dt JOIN teil tl ON tl.id = dt.teil_id ORDER BY tl.name`).all()) {
    if (!teileJeDatei.has(tl.druckdatei_id)) teileJeDatei.set(tl.druckdatei_id, []);
    teileJeDatei.get(tl.druckdatei_id).push(tl);
  }
  const druckdateien = db.prepare('SELECT id, name, platten, modelle, muster FROM druckdatei WHERE aktiv = 1 ORDER BY name COLLATE NOCASE').all();
  // Optionstexte nur einmal bauen – die Auswahl steht auch in jeder Tabellenzeile (bis 500)
  const optionsTexte = druckdateien.map((d) => `${esc(d.name)}${d.platten > 1 ? ` (${tx('{n} plates', { n: d.platten })})` : ''}${d.modelle ? ` – ${esc(d.modelle)}` : ''}`);
  // gewaehlt: Druckdatei des Jobs vorauswählen (eine inaktive steht nicht in der Liste → keine Vorauswahl)
  const dateiOptionen = (leer, gewaehlt = null) => `${leer ? `<option value="">${esc(leer)}</option>` : ''}${druckdateien.map((d, i) => `<option value="${esc(d.id)}"${d.id === gewaehlt ? ' selected' : ''}>${optionsTexte[i]}</option>`).join('')}`;
  const verdeckt = `<input type="hidden" name="zurueck" value="${esc(zurueck)}">`;

  // Druckdatei ändern/zuordnen – in jeder Zeile, auch bei laufenden Drucken (gebucht wird dann beim Druckende).
  // Die Häkchen wirken nur über den Dateinamen und fehlen darum ohne ihn – auch bei Drucken, die von Hand
  // mit gewählter Druckdatei nachgetragen wurden (dort steht nur deren Name); „alle" nur mit bisheriger Druckdatei
  // und nur an Druckern desselben Modells.
  // „künftige Drucke …" ist nur bei nicht zugeordneten Drucken vorausgewählt – sonst könnte ein Haken
  // einen allgemeinen Namen (z. B. Standardname des Slicers) von der bisherigen Druckdatei wegnehmen. Führt der
  // Name bei einem anderen Modell der Farm schon zu einer Druckdatei (und zu einer anderen als beim Modell dieses
  // Druckers), ist er wohl allgemein: dann auch bei nicht zugeordneten Drucken nicht vorausgewählt, dazu ein Hinweis
  // (ebenso „Muster lernen" unter „Nicht zugeordnet").
  // Der Hinweis zeigt, wohin der Name für das Modell dieses Druckers heute führt (im Speicher, je
  // Modell und Dateiname einmal gerechnet).
  const druckdateiNamen = new Set(db.prepare('SELECT name FROM druckdatei').all().map((d) => normalisieren(d.name)));
  const wohin = new Map();
  const wohinFuer = (modell, datei) => {
    const schluessel = `${modell}\n${datei}`;
    if (!wohin.has(schluessel)) wohin.set(schluessel, findenIn(druckdateien, datei, { modell }));
    return wohin.get(schluessel);
  };
  const farmModelle = db.prepare("SELECT DISTINCT UPPER(TRIM(modell)) AS m FROM drucker WHERE TRIM(COALESCE(modell, '')) != '' ORDER BY m")
    .all().map((d) => d.m);
  // erstes anderes Modell der Farm, bei dem der Name schon zu einer Druckdatei führt – zu einer anderen als beim
  // Modell dieses Druckers (eine „alle"-Druckdatei, deren Muster erst nach den Drucken eingetragen wurde, zählt
  // nicht: lernen bestätigt dann nur) → { modell, druckdatei } | null
  const anderswo = (j) => {
    const eigenes = String(j.drucker_modell || '').trim().toUpperCase();
    const hier = wohinFuer(j.drucker_modell, j.datei);
    for (const m of farmModelle) {
      const d = m === eigenes ? null : wohinFuer(m, j.datei);
      if (d && (!hier || d.id !== hier.id)) return { modell: m, druckdatei: d };
    }
    return null;
  };
  const anderswoHinweis = (a) => (a ? `<span class="klein">${th('With {modell} this name leads to “{datei}” – a generic slicer name? Only learn the pattern on purpose.', { modell: esc(a.modell), datei: esc(a.druckdatei.name) })}</span>` : '');
  const dateiAendern = (j) => {
    const mitName = Boolean(normalisieren(j.datei)) && !nurDruckdateiName(j, druckdateiNamen);
    const heute = mitName ? wohinFuer(j.drucker_modell, j.datei) : null;
    const woanders = mitName && !j.druckdatei_id ? anderswo(j) : null;
    const hinweisName = mitName ? `<span class="klein">${heute ? th('With {modell} this file name leads to “{datei}” today.', { modell: esc(j.drucker_modell), datei: esc(heute.name) })
      : th('With {modell} this file name leads to no print file today.', { modell: esc(j.drucker_modell) })}</span>` : '';
    const nurModell = j.drucker_modell ? ` (${tx('only {name}', { name: j.drucker_modell })})` : '';
    return `<details><summary class="klein">${j.druckdatei_id ? tx('Change print file') : tx('Assign print file')}</summary>
        <form method="post" action="/protokoll/${esc(j.id)}/zuordnen" class="pb-form"
          data-bestaetigen="${esc(t('Change the print file? Stock and filament of the affected prints are booked again.'))}">${verdeckt}
          <select name="druckdatei_id" required>${dateiOptionen(t('– choose print file –'), j.druckdatei_id)}</select>
          ${mitName ? `<label class="klein"><input type="checkbox" name="lernen" value="1"${j.druckdatei_id || woanders ? '' : ' checked'}> ${tx('future prints with this file name too')}</label>` : ''}
          ${mitName && j.druckdatei_id ? `<label class="klein"><input type="checkbox" name="alle" value="1"> ${th('also rebook earlier prints of this file that count as “{datei}” so far', { datei: esc(j.druckdatei_name) })}${nurModell}</label>` : ''}
          ${hinweisName}${anderswoHinweis(woanders)}
          <button class="klein haupt" type="submit">${tx('Change')}</button>
        </form></details>`;
  };

  // Dateiname mit Umbruch-Stellen nach _ . - (sonst bricht „Klemme_60.gcode.3mf" mitten im Wort oder sprengt die Spalte)
  const dateiName = (name) => (name ? esc(name).replace(/[_.-]/g, '$&<wbr>') : '–');

  // Zeitpunkt kurz („heute 07:03", „gestern 22:15", „24.10. 14:00"), voll im Tooltip. Tag und Uhrzeit je ein
  // span: am Desktop untereinander (schmale Spalte – so passt die Tabelle neben die Seitenleiste, auch mit einem
  // aufgeklappten Formular), am Handy in einer Zeile
  const zeitHtml = (ms) => {
    const d = new Date(Number(ms));
    if (!ms || Number.isNaN(d.getTime())) return '–';
    const text = endeText(Number(ms), jetzt);
    const i = text.lastIndexOf(' ');
    const inhalt = i > 0 ? `<span>${esc(text.slice(0, i))}</span> <span>${esc(text.slice(i + 1))}</span>` : esc(text);
    return `<time datetime="${d.toISOString()}" title="${esc(datumZeit(ms))}">${inhalt}</time>`;
  };

  // Teil-Bild aus dem Katalog (Bild der Druckdatei); ohne Bild ein leeres Feld, damit die Zeilen fluchten
  const teilBild = (j) => {
    const url = j.druckdatei_id != null ? bildUrl({ id: j.druckdatei_id, bild_stand: j.bild_stand }) : null;
    return url ? `<img class="pb-bild" src="${esc(url)}" alt="" width="40" height="40" loading="lazy" decoding="async">`
      : '<span class="pb-bild pb-ohne" aria-hidden="true"></span>';
  };

  const zeile = (j) => {
    const klassen = [];
    if (!j.geprueft) klassen.push('pruefen');
    if (j.ergebnis === 'fehlgeschlagen' || j.ergebnis === 'abgebrochen') klassen.push('fehler');
    const dauerMin = j.start && (j.ende || j.ergebnis === 'laeuft') ? ((j.ende || jetzt) - j.start) / 60000 : null;
    const platten = j.platten_ist == null ? '–' : `${j.platten_ist}${j.datei_platten > 1 ? `/${j.datei_platten}` : ''}`;
    const aktionen = [];
    if (j.ergebnis !== 'laeuft') {
      if (!j.geprueft) {
        aktionen.push(`<form method="post" action="/protokoll/${j.id}/bestaetigen" style="display:inline">${verdeckt}
          <input type="hidden" name="stand" value="${esc(standVon(j))}">
          <button class="klein gold" type="submit">${tx('Confirm')}</button></form>`);
      }
      aktionen.push(`<details><summary class="klein">${tx('Correct')}</summary>
        <form method="post" action="/protokoll/${j.id}/korrigieren" class="pb-form"
          data-bestaetigen="${esc(t('Save the correction? Stock is booked again.'))}">${verdeckt}
          <input type="hidden" name="stand" value="${esc(standVon(j))}">
          <select name="ergebnis">${ERGEBNISSE.map((e) => `<option value="${e}"${e === j.ergebnis ? ' selected' : ''}>${tx(ERGEBNIS_TEXT[e])}</option>`).join('')}</select>
          <label class="klein">${tx('Start')}<br><input name="start" type="datetime-local" value="${j.start ? esc(msZuLokal(j.start, tz)) : ''}" style="width:100%"></label>
          <label class="klein">${tx('End')}<br><input name="ende" type="datetime-local" value="${j.ende ? esc(msZuLokal(j.ende, tz)) : ''}" style="width:100%"></label>
          <input name="platten" type="number" min="0" max="999" step="1"
            placeholder="${esc(t('Plates (so far {n}; empty = automatic)', { n: j.platten_ist == null ? '–' : j.platten_ist }))}" value="">
          <input name="gramm" type="number" min="0" step="0.1" placeholder="${esc(t('Grams (empty = calculate)'))}">
          <input name="notiz" type="text" maxlength="500" placeholder="${esc(t('Note'))}">
          <button class="klein haupt" type="submit">${tx('Save')}</button>
        </form></details>`);
    }
    if (druckdateien.length) aktionen.push(dateiAendern(j)); // leerer Katalog: nichts zur Auswahl
    const h = hinweise(j, { lagerLokal });
    const endeMs = j.ergebnis === 'laeuft' ? null : j.ende;
    const teile = teileText(j, teileJeDatei);
    const gramm = grammText(j.gramm_ist);
    // data-label: am Handy wird jede Zeile zur Karte (CSS oben), die Beschriftung kommt davor;
    // leer-zelle: Zellen ohne Wert („–") fallen am Handy weg, damit die Karten kurz bleiben
    const leer = (wert, klasse = '') => `${klasse}${wert === '–' ? ' leer-zelle' : ''}`.trim();
    return `<tr class="${klassen.join(' ')}">
      <td class="pb-zelle">${teilBild(j)}</td>
      <td class="l" data-label="${esc(t('Start'))}">${zeitHtml(j.start)}</td>
      <td class="${leer(endeMs ? '' : '–', 'l')}" data-label="${esc(t('End'))}">${zeitHtml(endeMs)}</td>
      <td data-label="${esc(t('Duration'))}">${esc(dauer(dauerMin))}</td>
      <td class="l" data-label="${esc(t('Printer'))}">${esc(j.drucker_name)}</td>
      <td class="l pb-datei" data-label="${esc(t('File'))}"><span class="mono">${dateiName(j.datei)}</span>${j.druckdatei_name ? `<br><span class="klein">→ ${esc(j.druckdatei_name)}</span>` : ''}</td>
      <td class="l" data-label="${esc(t('Result'))}"><div class="pb-kapseln">${ergebnisKapsel(j.ergebnis)}`
      + `${j.geprueft ? '' : pill({ ton: 'warn', symbol: 'warnung', text: t('please check') })}</div></td>
      <td class="${leer(platten)}" data-label="${esc(t('Plates'))}">${esc(platten)}</td>
      <td class="${leer(teile, 'l')}" data-label="${esc(t('Parts'))}">${esc(teile)}</td>
      <td class="${leer(gramm)}" data-label="${esc(t('Grams'))}">${esc(gramm)}</td>
      <td class="l klein${h.length || meldungen.has(j.id) ? '' : ' leer-zelle'}" data-label="${esc(t('Hints'))}">${meldungenHtml(meldungen.get(j.id))}${h.map(esc).join('<br>')}</td>
      <td class="l aktionen-zelle${aktionen.length ? '' : ' leer-zelle'}">${aktionen.join('')}</td>
    </tr>`;
  };

  // Nicht zugeordnete Jobs (90 Tage, alle Drucker – dieselbe Menge zählt der Streifen), gruppiert nach normalisiertem Dateinamen
  const offen = db.prepare(`SELECT j.id, j.datei, j.start, j.ende, j.ergebnis, d.name AS drucker_name, d.modell AS drucker_modell
    FROM job j JOIN drucker d ON d.id = j.drucker_id
    WHERE ${OFFEN_SQL}
    ORDER BY COALESCE(j.start, j.ende) DESC, j.id DESC LIMIT 300`).all({ seitOffen: jetzt - OFFEN_TAGE * TAG_MS });
  const gruppen = new Map();
  for (const j of offen) {
    const schluessel = normalisieren(j.datei) || `#${j.id}`;
    if (!gruppen.has(schluessel)) gruppen.set(schluessel, { neuester: j, anzahl: 0, drucker: new Set() });
    const g = gruppen.get(schluessel);
    g.anzahl += 1;
    g.drucker.add(j.drucker_name);
  }

  // höchstens 300 Drucke in 50 Gruppen auf der Seite – sind es mehr, sagt die Karte, wie viele davon sie zeigt
  const sichtbar = [...gruppen.values()].slice(0, 50);
  const gezeigt = sichtbar.reduce((n, g) => n + g.anzahl, 0);
  const auswahlHinweis = druckdateien.length && gezeigt < zaehler.offen
    ? ` ${t('Showing the newest {n} of {gesamt} – older ones move up after assigning.', { n: zahl(gezeigt), gesamt: zahl(zaehler.offen) })}` : '';
  const zuordnenHtml = !gruppen.size
    ? leerstand({ symbol: 'haken', text: t('All prints are assigned to a print file.') })
    : !druckdateien.length
      ? `<div class="warn">${tx('The catalog has no print files yet – please add them in the catalog first.')}</div>`
      : sichtbar.map((g) => {
        const j = g.neuester;
        const woanders = anderswo(j); // gelernt wird für das Modell dieses (neuesten) Drucks
        return `<div class="zeile" style="flex-wrap:wrap">
          <div><span class="mono">${esc(j.datei || '–')}</span><br>
            <span class="klein">${txn(g.anzahl, '{n} print', '{n} prints')} · ${esc([...g.drucker].join(', '))} · ${tx('last {zeit}', { zeit: datumZeit(j.start || j.ende) })}</span>${woanders ? `<br>
            ${anderswoHinweis(woanders)}` : ''}</div>
          <form method="post" action="/protokoll/${j.id}/zuordnen" style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">${verdeckt}
            <select name="druckdatei_id" required>${dateiOptionen(t('– choose print file –'))}</select>
            <label class="klein"><input type="checkbox" name="lernen" value="1"${woanders ? '' : ' checked'}> ${tx('learn pattern')}</label>
            <button class="klein gold" type="submit">${tx('Assign')}</button>
          </form></div>`;
      }).join('');

  const manuellZuerst = [...drucker].sort((a, b) => (a.adapter === 'manuell' ? 0 : 1) - (b.adapter === 'manuell' ? 0 : 1));
  const von = (seite - 1) * proSeite + 1;
  const bis = Math.min(seite * proSeite, anzahlListe);
  const navi = seiten > 1 ? `<nav class="seiten" aria-label="${esc(t('Pages'))}">
    ${seite > 1 ? `<a class="knopf klein zweit" href="${esc(filterPfad({ ...f, seite: seite - 1 }))}">${tx('« Newer')}</a>` : ''}
    <span class="klein">${tx('Page {seite} of {seiten}', { seite, seiten })}</span>
    ${seite < seiten ? `<a class="knopf klein zweit" href="${esc(filterPfad({ ...f, seite: seite + 1 }))}">${tx('Older »')}</a>` : ''}
  </nav>` : '';

  // Drucke, fertig, fehlgeschlagen über den ganzen Filter; die Aufgaben wie dort, wohin sie führen:
  // „bitte prüfen" filtert mit einem Tipp, „nicht zugeordnet" springt zum Abschnitt
  const streifen = zusammenfassung([
    { symbol: 'protokoll', zahl: zahl(zaehler.alle), text: zaehler.alle === 1 ? t('print') : t('prints') },
    { symbol: 'haken', zahl: zahl(zaehler.fertig), text: t('finished'), ton: 'ok' },
    { symbol: 'kreuz', zahl: zahl(zaehler.fehler), text: t('failed / cancelled'), ton: 'fehler' },
    {
      symbol: 'warnung', zahl: zahl(zaehler.pruefen), text: t('please check'), ton: 'warn',
      href: zaehler.pruefen && !f.pruefen ? filterPfad({ ...f, pruefen: true, seite: 1 }) : '',
    },
    { symbol: 'frage', zahl: zahl(zaehler.offen), text: t('not assigned'), ton: 'info', href: zaehler.offen ? '#zuordnen' : '' },
    // Drucke mit Meldungen nur, wenn es welche gibt (oder der Filter gewählt ist) – sonst bleibt der Streifen ruhig
    ...(meldungen.size || f.meldungen ? [{
      symbol: 'warnung', zahl: zahl(meldungen.size), text: t('with messages'), ton: 'fehler',
      href: meldungen.size && !f.meldungen ? filterPfad({ ...f, meldungen: true, seite: 1 }) : '',
    }] : []),
  ], { label: t('Log in figures') });

  // Filterleiste: ein GET-Formular. Der Zeitraum sind Absende-Knöpfe (name="tage") – sie nehmen Drucker und
  // „bitte prüfen" mit; „Filtern" schickt den aktuellen Zeitraum mit. Kein JavaScript nötig.
  // Im Filter „bitte prüfen" gilt kein Zeitraum (alle offenen): die Knöpfe sind dann gesperrt – Haken weg und
  // „Filtern" führt zurück in den gemerkten Zeitraum.
  const zeitraumAus = f.pruefen ? ` disabled title="${esc(t('The filter “please check” shows all open prints, from any time range'))}"` : '';
  const filterHtml = `<form method="get" action="/protokoll" class="werkzeugleiste protokoll-filter">
    <select name="drucker" aria-label="${esc(t('Printer'))}"><option value="">${tx('All printers')}</option>${drucker.map((d) => `<option value="${esc(d.id)}"${d.id === f.drucker ? ' selected' : ''}>${esc(d.name)}</option>`).join('')}</select>
    <div class="segment" role="group" aria-label="${esc(t('Time range'))}">${TAGE.map((tl) => `<button type="submit" name="tage" value="${tl}" aria-pressed="${!f.pruefen && tl === f.tage}"${zeitraumAus}>${tx('{n} days', { n: tl })}</button>`).join('')}</div>
    <label class="wl-schalter"><input type="checkbox" name="pruefen" value="1"${f.pruefen ? ' checked' : ''}> ${tx('only “please check”')}</label>
    <label class="wl-schalter"><input type="checkbox" name="meldungen" value="1"${f.meldungen ? ' checked' : ''}> ${tx('only with messages')}</label>
    <button class="klein haupt" type="submit" name="tage" value="${f.tage}">${tx('Apply filter')}</button>
  </form>`;

  const tabelleHtml = jobs.length ? `<div class="breit"><table class="tabelle protokoll-tabelle karten-handy">
    <thead><tr><th class="pb-zelle"><span class="vh">${tx('Part image')}</span></th><th class="l">${tx('Start')}</th><th class="l">${tx('End')}</th><th>${tx('Duration')}</th><th class="l">${tx('Printer')}</th><th class="l">${tx('File')}</th><th class="l">${tx('Result')}</th>
      <th>${tx('Plates')}</th><th class="l">${tx('Parts')}</th><th>${tx('Grams')}</th><th class="l">${tx('Hints')}</th><th class="l"><span class="vh">${tx('Actions')}</span></th></tr></thead>
    <tbody>${jobs.map(zeile).join('')}</tbody></table></div>${navi}`
    : f.meldungen ? leerstand({ symbol: 'haken', text: t('No prints with messages in this filter.') })
      : f.pruefen ? leerstand({ symbol: 'haken', text: t('Nothing to check – all prints are confirmed.') })
      : leerstand({ symbol: 'protokoll', text: t('No prints in the chosen time range.') });

  const inhalt = `${STIL}
${streifen}
${filterHtml}
${abschnitt({
    titel: f.pruefen ? t('Please check') : t('Prints'), id: 'drucke',
    aktionen: [f.pruefen ? `<span class="klein">${tx('all time ranges')}</span>` : '',
      f.meldungen ? `<span class="klein">${tx('only with messages')}</span>` : '',
      seiten > 1 ? `<span class="klein">${tx('Showing {von}–{bis} of {n}', { von, bis, n: zahl(anzahlListe) })}</span>` : ''].filter(Boolean).join(''),
    inhalt: tabelleHtml,
  })}
${abschnitt({
    titel: t('Not assigned'), id: 'zuordnen',
    inhalt: `<p class="klein">${tx('Prints of the last {n} days on all printers without a print file, grouped by file name.', { n: OFFEN_TAGE })}${esc(auswahlHinweis)}
  ${tx('Choose a print file – with “learn pattern” future and earlier prints with the same file name are assigned and booked automatically – only on printers for whose model the name then leads to this print file.')}</p>
  ${zuordnenHtml}`,
  })}
${abschnitt({
    titel: t('Add print'), id: 'nachtragen',
    inhalt: `<p class="klein">${tx('For printers without live data (e.g. Ender-5 Max) or forgotten prints. End empty = calculate from the catalog.')}</p>
  <form method="post" action="/protokoll/nachtragen" class="nachtragen">${verdeckt}
    <label>${tx('Printer')}<select name="drucker_id" required>${manuellZuerst.map((d) => `<option value="${esc(d.id)}">${esc(d.name)}</option>`).join('')}</select></label>
    <label>${tx('Print file')}<select name="druckdatei_id">${dateiOptionen(t('– none / unknown –'))}</select></label>
    <label>${tx('or file name')}<input name="datei" type="text" maxlength="300"></label>
    <label>${tx('Start')}<input name="start" type="datetime-local" required value="${esc(msZuLokal(jetzt - 2 * 60 * 60000, tz))}"></label>
    <label>${tx('End')}<input name="ende" type="datetime-local"></label>
    <label>${tx('Result')}<select name="ergebnis">${ERGEBNISSE.map((e) => `<option value="${e}">${tx(ERGEBNIS_TEXT[e])}</option>`).join('')}</select></label>
    <label>${tx('Plates (empty = from the file)')}<input name="platten" type="number" min="0" max="999" step="1"></label>
    <label>${tx('Grams (empty = catalog)')}<input name="gramm" type="number" min="0" step="0.1"></label>
    <label>${tx('Note')}<input name="notiz" type="text" maxlength="500"></label>
    <button class="gold" type="submit">${tx('Add entry')}</button>
  </form>`,
  })}`;
  return rahmen('protokoll', inhalt, {
    titel: `HEX-FARM · ${t('Log')}`,
    meldung: String(query.m || '').slice(0, 400),
    fehler: String(query.f || '').slice(0, 300),
    ...leiste(ctx),
    kopf: seitenKopf({
      symbol: 'protokoll', titel: t('Log'), unterzeile: t('All prints – check, correct, assign'),
      aktionen: kopfLink({ href: '#nachtragen', text: t('Add print'), symbol: 'plus' }),
    }),
  });
}

// ---- Routen ----

// Druckdatei-Namen (bis 120 Zeichen) in Meldungen kürzen – die Seite zeigt höchstens 400 Zeichen
const kurz = (name, max = 60) => {
  const s = String(name);
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
};

// Warum nichts gelernt wurde (zuordnung.lernen → konflikt), höchstens etwa 130 Zeichen – „andere" nennt den
// Ausweg und kürzt dafür den bisherigen Namen stärker (die ganze Meldung bleibt so unter 400 Zeichen)
function konfliktText(k, ziel) {
  if (!k) return '';
  const m = String(k.modell || '').slice(0, 20);
  if (k.grund === 'modell') return ` ${t('Pattern not learned: “{ziel}” does not apply to {modell}.', { ziel: kurz(ziel, 30), modell: m })}`;
  if (k.grund === 'inaktiv') return ` ${t('Pattern not learned: “{ziel}” is switched off.', { ziel: kurz(ziel, 30) })}`;
  if (k.grund === 'vorrang') {
    return ` ${k.druckdatei ? t('Pattern not learned: with {modell} the name still leads to “{datei}”.', { modell: m, datei: kurz(k.druckdatei.name, 30) }) : t('Pattern not learned.')}`;
  }
  const liste = k.modelle.map((x) => x.modell);
  const modelle = `${liste.slice(0, 3).join(', ')}${liste.length > 3 ? ' …' : ''}`;
  return ` ${t('Pattern not learned: it would redirect {modelle} (so far “{bisher}”) – change it for all models in the catalog.', { modelle, bisher: kurz(k.modelle[0].name, 20) })}`;
}

function zielMit(req, text, fehler = false) {
  let ziel = String((req.body && req.body.zurueck) || '/protokoll');
  if (!/^\/protokoll(\?[A-Za-z0-9=&%._-]*)?$/.test(ziel)) ziel = '/protokoll';
  return `${ziel}${ziel.includes('?') ? '&' : '?'}${fehler ? 'f' : 'm'}=${encodeURIComponent(text)}`;
}

function routen(app, ctx) {
  const tz = () => (ctx.config && ctx.config.ZEITZONE) || 'Europe/Berlin';
  const dienst = () => {
    const d = ctx.dienste && ctx.dienste.jobs;
    if (!d) throw new Error(t('The jobs service is not running.'));
    return d;
  };
  const aktion = (fn) => (req, res) => {
    try {
      res.redirect(zielMit(req, fn(req)));
    } catch (e) {
      res.redirect(zielMit(req, e.message || t('Error'), true));
    }
  };
  const idAus = (req) => {
    if (!/^\d{1,12}$/.test(req.params.id)) throw new Error(t('Invalid print number.'));
    return Number(req.params.id);
  };

  app.get('/protokoll', (req, res) => res.send(seiteProtokoll(ctx, req.query)));

  app.post('/protokoll/nachtragen', aktion((req) => {
    const b = req.body || {};
    const start = lokalZuMs(b.start, tz());
    if (start == null) throw new Error(t('Please enter the start.'));
    const ende = b.ende ? lokalZuMs(b.ende, tz()) : null;
    if (b.ende && ende == null) throw new Error(t('End invalid.'));
    const job = dienst().nachtragen({
      druckerId: String(b.drucker_id || ''),
      druckdateiId: b.druckdatei_id ? Number(b.druckdatei_id) : null,
      datei: String(b.datei || '').slice(0, 300),
      start, ende,
      ergebnis: String(b.ergebnis || 'fertig'),
      platten: b.platten === '' || b.platten == null ? null : Number(b.platten),
      gramm: b.gramm === '' || b.gramm == null ? null : Number(String(b.gramm).replace(',', '.')),
      notiz: b.notiz ? String(b.notiz) : null,
    });
    return t('Print added (#{id}).', { id: job.id });
  }));

  // Stand des Drucks jetzt (Ergebnis, Start, Ende). Formular einer älteren Seite: Stand beim Laden ≠ jetzt
  // → ablehnen (ohne stand wie bisher)
  const standJetzt = (b, id) => {
    const bisher = ctx.db.prepare('SELECT ergebnis, start, ende FROM job WHERE id = ?').get(id) || {};
    if (b.stand != null && bisher.ergebnis != null && String(b.stand) !== standVon(bisher)) {
      throw new Error(t('The print has changed in the meantime – please reload the page.'));
    }
    return bisher;
  };

  app.post('/protokoll/:id/bestaetigen', aktion((req) => {
    const id = idAus(req);
    standJetzt(req.body || {}, id);
    const job = dienst().bestaetigen(id);
    if (!job) throw new Error(t('Print not found.'));
    return t('Confirmed.');
  }));

  app.post('/protokoll/:id/korrigieren', aktion((req) => {
    const b = req.body || {};
    const id = idAus(req);
    const bisher = standJetzt(b, id);
    // Zeiten: leer oder so, wie vorausgefüllt → unverändert (sekundengenau, auch in der doppelten
    // Herbststunde); geändert → Wandzeit in der Zeitzone, im Zweifel nah am bisherigen Wert – ohne ihn
    // (z. B. Nachtrag „Start unbekannt") die Lesart, die zum anderen Feld passt (Start nicht nach dem Ende,
    // Ende nicht vor dem Start)
    const zeit = (feld, alt, name, grenze) => {
      const text = String(b[feld] || '').trim().replace(/^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}):\d{2}(\.\d+)?$/, '$1');
      if (!text || (alt != null && text === msZuLokal(alt, tz()))) return null;
      const ms = lokalZuMs(text, tz(), alt != null ? { naheBei: alt } : grenze);
      if (ms == null) throw new Error(t('{name} invalid.', { name }));
      return ms;
    };
    const start = zeit('start', bisher.start, t('Start'), { bis: bisher.ende });
    const ende = zeit('ende', bisher.ende, t('End'), { ab: bisher.start });
    dienst().korrigieren(id, {
      ergebnis: b.ergebnis ? String(b.ergebnis) : null,
      platten: b.platten === '' || b.platten == null ? null : Number(b.platten),
      gramm: b.gramm === '' || b.gramm == null ? null : Number(String(b.gramm).replace(',', '.')),
      notiz: b.notiz ? String(b.notiz) : null,
      start, ende,
    });
    return start != null || ende != null
      ? t('Correction saved, times taken over by hand, stock booked again.')
      : t('Correction saved, stock booked again.');
  }));

  // Zuordnen (Abschnitt „Nicht zugeordnet") und „Druckdatei ändern" (jede Zeile; alle=1 bucht
  // gleichnamige Drucke der bisherigen Druckdatei mit um)
  app.post('/protokoll/:id/zuordnen', aktion((req) => {
    const b = req.body || {};
    if (!/^\d{1,12}$/.test(String(b.druckdatei_id || ''))) throw new Error(t('Please choose a print file.'));
    const erg = dienst().zuordnen(idAus(req), Number(b.druckdatei_id), { lernen: b.lernen === '1', alleGleichen: b.alle === '1' });
    const auch = erg.auch && erg.auch.length ? ` (${t('also applies to {liste}', { liste: `${erg.auch.slice(0, 3).join(', ')}${erg.auch.length > 3 ? ' …' : ''}` })})` : '';
    const gelernt = erg.gelernt ? ` ${t('Pattern learned{auch}.', { auch })}` : konfliktText(erg.konflikt, erg.neu.name);
    const uebrig = erg.uebrig ? ` ${tn(erg.uebrig, '1 earlier print stays (the name does not lead to the new print file).', '{n} earlier prints stay (the name does not lead to the new print file).')}` : '';
    const n = erg.weitere.length;
    if (erg.unveraendert) {
      // nichts neu gebucht – mit Lernen kommen aber noch nicht zugeordnete Gleichnamige dazu
      const dazu = n ? ` ${tn(n, '1 more print assigned.', '{n} more prints assigned.')}` : '';
      return `${t('Print file unchanged.')}${dazu}${gelernt}`;
    }
    if (!erg.alt) return `${n ? t('Assigned (+{n} more).', { n }) : t('Assigned.')}${gelernt}`;
    const gebucht = erg.job.ergebnis === 'laeuft' ? t('Booked when the print ends.') : t('Stock and filament booked again.');
    return `${t('Print file changed: “{alt}” → “{neu}”', { alt: kurz(erg.alt.name), neu: kurz(erg.neu.name) })}${n ? ` (${t('+{n} more prints', { n })})` : ''}. ${gebucht}${gelernt}${uebrig}`;
  }));
}

module.exports = {
  routen, seiteProtokoll, lokalZuMs, msZuLokal, filterLesen, hinweise, meldungenFuer, ERGEBNIS_TEXT, ergebnisKapsel,
};
