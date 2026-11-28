// ============================================================
//  MELDER – reine Regeln: Wann wird aus einem Zustand eine Push-Meldung?
//  Keine Datenbank, kein Netz. Der Dienst (index.js) entscheidet danach
//  über Kategorien, Ruhezeiten, Doppel-Sperre und Obergrenze; wie eine
//  Meldung aussieht, steht in texte.js.
//
//  Anlässe (Kategorie → Wort im Titel)
//   • fertig       Job fertig → „Platte abnehmen" / PrintFlow „Serie fertig" /
//                  „Ende prüfen" (fertig nach < 30 min, laut Katalog ≥ 2 h)
//   • abbruch      Job fehlgeschlagen → „fehlgeschlagen" / „Fehlstart" (≤ 1 %, < 15 min) – dringend
//   • abgebrochen  Job selbst abgebrochen → „abgebrochen" – Standard aus (standardAus)
//   • stoerung     ein roter Grund kommt neu dazu (Code, der eben noch nicht anstand; Text:
//                  hms.grundWaehlen unter den neuen), während online – dringend. Rot ist ein Grund nur,
//                  solange der Drucker deswegen steht (normalform.meldungRot) – meldet er etwas und
//                  druckt weiter, ist das keine Störung; hält er danach an, dann schon. Nicht, was beim
//                  FAILED aus einem Druck heraus und bis NACHLAUF_MS danach rot wird: das meldet
//                  das Job-Ende mit Grund – ein Ereignis, ein Push.
//   • pause        während eines Drucks „Rolle leer" / „Filament klemmt" – dringend;
//                  sonst neu pausiert ohne roten Grund → „Pause" (0300_8001: „Pause aus der
//                  Druckdatei."); mit rotem Grund ist es eine Störung (oder schon gemeldet).
//                  Am Drucker selbst pausiert (0300_8013): nichts.
//   • offline      > 2 min offline, während ein Druck lief
//   • rolle        Rolle fast leer – 1× je 24 h und Rolle
//   • nachbestellen  Material nachbestellen – 1× am Tag je Material
//  Wartungserinnerungen (schmieren, reinigen) sind nie ein Anlass – nur Übersicht.
//
//  Zustandswechsel werden gegen den letzten VOLLSTÄNDIGEN Stand (online + sync)
//  verglichen, den sich der Melder je Drucker merkt. Nach einem App-Start
//  wird der erste Stand nur gemerkt – kein Meldungsschwall nach Neustarts.
//
//  Job-Enden meldet der Dienst erst nach der Gegenprobe (BESTAETIGEN_MS, nochMelden):
//  ein Startfehler wird bis dahin zurückgenommen, ein später Abbruch-Code stuft um.
//  Alle Meldungen eines Druckers tragen den Tag drucker-<id>: die neueste ersetzt die ältere.
// ============================================================
const crypto = require('crypto');
const { ampelFuer, meldungRot } = require('../drucker/normalform');
const { grundWaehlen, kommtInFrage } = require('../drucker/hms');
const { gleicherJob } = require('../jobs/erkennung');
const { fingerabdruck } = require('../jobs/fingerabdruck');
const { t, T, aktuell } = require('../sprache');
const texte = require('./texte');

const MIN = 60000;
const FENSTER = { standard: 10 * MIN, offline: 60 * MIN, tag: 24 * 60 * MIN };
const OFFLINE_NACH_MS = 2 * MIN;
const BESTAETIGEN_MS = 75000; // Job-Ende erst nach dieser Gegenprobe melden
const NACHLAUF_MS = 2 * MIN;  // so lange nach FAILED aus einem Druck gehört ein roter Grund zum Job-Ende
const LAUFEND = new Set(['vorbereiten', 'druckt', 'pause']);
const EIGENE_PAUSE = '0300_8013';
const GEPLANTE_PAUSE = '0300_8001';

// standardAus: erst gemeldet, wenn in den Einstellungen eingeschaltet (push_kategorien_an)
// Titel mit t() anzeigen
const KATEGORIEN = [
  { name: 'fertig', titel: T('Clear plate / series done / check the end') },
  { name: 'abbruch', titel: T('Failed / failed start') },
  { name: 'abgebrochen', titel: T('Cancelled (own cancel)'), standardAus: true },
  { name: 'stoerung', titel: T('Fault') },
  { name: 'pause', titel: T('Pause, spool empty, filament stuck') },
  { name: 'offline', titel: T('Offline during a print (> 2 min)') },
  { name: 'rolle', titel: T('Spool almost empty (once per day and spool)') },
  { name: 'nachbestellen', titel: T('Reorder filament (once a day)') },
];

const kurz = (tl, n) => {
  const s = String(tl ?? '').replace(/\s+/g, ' ').trim();
  return s.length > n ? `${s.slice(0, n - 1)}…` : s;
};
// wie kurz, aber '\n' (Zeile 1 / Zeile 2) bleibt
const textKurz = (tl, n) => {
  const s = String(tl ?? '').split('\n').map((z) => z.replace(/\s+/g, ' ').trim()).filter(Boolean).join('\n');
  return s.length > n ? `${s.slice(0, n - 1)}…` : s;
};

// zeit: wann es passiert ist (Job-Ende, Zustandswechsel) – der Service Worker
// stellt die Uhrzeit vor den Text, wenn die Meldung über 5 min später ankommt
function ereignis({ kategorie, drucker = null, art = kategorie, titel, text = '', dringend = false,
  fenster = FENSTER.standard, schluessel = null, tag = null, url = null, ttl = null, zeit = null }) {
  const id = drucker ? String(drucker.id) : null;
  return {
    kategorie,
    drucker_id: id,
    titel: kurz(titel, 80),
    text: textKurz(text, 240),
    dringend: Boolean(dringend),
    fenster,
    schluessel: schluessel || `${id || 'farm'}:${art}`,
    tag: tag || (id ? `drucker-${id}` : `farm-${art}`),
    url: url || (id ? `/drucker/${encodeURIComponent(id)}` : '/'),
    ttl: ttl || (dringend ? 12 * 3600 : 4 * 3600),
    zeit: Number.isFinite(zeit) ? zeit : null,
  };
}

const neuerMerker = () => new Map();
const nameVon = (d) => (d && (d.name || d.id)) || '?';
const hatCode = (fehler, code) => fehler.some((f) => f && String(f.code).toUpperCase() === code);
const codeVon = (f) => String(f.code).toUpperCase();

// Was an einem vollständigen Stand meldenswert wäre (m: gemerkter letzter Stand)
function lage(drucker, neu, m, jetzt) {
  const fehler = neu.fehler || [];
  const hinweis = String(neu.hinweis || '');
  const laeuft = LAUFEND.has(neu.status);
  const leer = laeuft && (fehler.some(texte.istRolleLeer) || /rolle leer/i.test(hinweis));
  const klemmt = laeuft && !leer && (fehler.some(texte.istKlemmt) || /klemmt/i.test(hinweis));
  // rote Gründe: was eine Störung wäre. Rolle/Filament-Codes nie (während des Drucks eigener
  // Anlass, im Leerlauf – Filament gezogen, Rolle gewechselt – kein Alarm), Lade-Dialoge,
  // Wartung, Hinweise und Pausen-Codes nimmt kommtInFrage aus; gelb nie – und rot ist eine Meldung nur, solange
  // der Drucker deswegen steht (meldungRot): druckt er weiter oder ist er fertig, gibt es keine Störung
  const rote = ampelFuer(drucker, neu) !== 'rot' ? []
    : fehler.filter((f) => kommtInFrage(f) && meldungRot(f, neu) && !texte.istRolleLeer(f) && !texte.istKlemmt(f));
  // FAILED aus einem Druck heraus: Beginn merken, solange FAILED steht
  let nachLaufSeit = null;
  if (neu.status === 'fehler' && m) nachLaufSeit = m.lief ? jetzt : m.nachLaufSeit || null;
  return {
    laeuft,
    rolle: leer ? 'rolle_leer' : klemmt ? 'klemmt' : null,
    rote,
    nachLaufSeit,
    nachLauf: nachLaufSeit != null && jetzt - nachLaufSeit <= NACHLAUF_MS,
    pause: neu.status === 'pause',
    eigenePause: hatCode(fehler, EIGENE_PAUSE),
    geplant: hatCode(fehler, GEPLANTE_PAUSE),
  };
}

// info(drucker, zustand) → { teil, stueck, rolle } – nur gerufen, wenn wirklich gemeldet wird
const infoVon = (info, drucker, z) => (typeof info === 'function' ? info(drucker, z) || {} : {});

// Zustand vom Manager ('zustand', drucker, neu) → [ereignis]
function zustandPruefen(merker, drucker, neu, jetzt = Date.now(), info = null) {
  if (!drucker || !neu) return [];
  const id = drucker.id;
  const m = merker.get(id);
  if (!neu.online) {
    if (m && m.online) {
      m.online = false;
      m.offlineSeit = jetzt;
      m.gemeldet = false; // m.lief bleibt der letzte sichere Stand
    }
    return [];
  }
  if (neu.sync === false) return []; // unvollständiger Stand nach (Re-)Connect: nichts entscheiden
  const l = lage(drucker, neu, m, jetzt);
  const bekannt = new Set((m && m.roteCodes) || []);
  const neueRote = l.rote.filter((f) => !bekannt.has(codeVon(f)));
  const aus = [];
  if (m) {
    let anlass = null;
    if (l.rolle) anlass = m.rolle ? null : l.rolle; // Rolle leer/klemmt sticht alles andere
    else if (neueRote.length && !l.nachLauf) anlass = 'stoerung';
    else if (l.pause && !m.pause && !l.eigenePause && !l.rote.length) anlass = 'pause'; // mit rotem Grund: gemeldet
    if (anlass) {
      const k = { ...infoVon(info, drucker, neu), datei: neu.datei || null };
      const tl = anlass === 'stoerung' ? texte.stoerungText(drucker, neu, grundWaehlen(neueRote), k)
        : anlass === 'pause' ? texte.pauseText(drucker, neu, k, { geplant: l.geplant })
          : texte.rolleText(drucker, neu, k, { leer: anlass === 'rolle_leer' });
      aus.push(ereignis({ kategorie: anlass === 'stoerung' ? 'stoerung' : 'pause', drucker, art: anlass, ...tl, zeit: jetzt }));
    }
  }
  merker.set(id, {
    name: nameVon(drucker), modell: drucker.modell || null, online: true, offlineSeit: null, gemeldet: false,
    lief: l.laeuft, nachLaufSeit: l.nachLaufSeit, rolle: l.rolle, pause: l.pause,
    // rote Codes, die gemeldet (oder dem Job-Ende überlassen) sind und noch anstehen; die hinter
    // „Rolle leer" zurückstehen, kommen, sobald die Rolle wieder läuft
    roteCodes: l.rolle ? l.rote.map(codeVon).filter((c) => bekannt.has(c)) : l.rote.map(codeVon),
    // für „Offline": was zuletzt lief
    datei: l.laeuft ? neu.datei || null : (m && m.datei) || null,
    prozent: l.laeuft ? neu.prozent ?? null : (m ? m.prozent : null),
  });
  return aus;
}

// Takt (alle 30 s): offline > 2 min, während ein Druck lief → einmal melden
function offlinePruefen(merker, jetzt = Date.now(), info = null) {
  const aus = [];
  for (const [id, m] of merker) {
    if (m.online || !m.offlineSeit || !m.lief || m.gemeldet) continue;
    if (jetzt - m.offlineSeit < OFFLINE_NACH_MS) continue;
    m.gemeldet = true;
    const drucker = { id, name: m.name, modell: m.modell };
    const k = { ...infoVon(info, drucker, { datei: m.datei }), datei: m.datei, prozent: m.prozent };
    aus.push(ereignis({ kategorie: 'offline', drucker, ...texte.offlineText(drucker, m.offlineSeit, k), fenster: FENSTER.offline, zeit: jetzt }));
  }
  return aus;
}

// Gegenprobe vor dem Melden eines Job-Endes (BESTAETIGEN_MS danach):
// zeile = Job frisch aus der DB, z = letzter Rohzustand des Druckers.
// Nicht melden, wenn der Job wieder offen ist (Startfehler zurückgenommen) oder derselbe
// Druck schon wieder läuft. Sonst gilt das AKTUELLE Ergebnis – umgestuft heißt „abgebrochen".
function nochMelden(zeile, drucker, z) {
  if (!zeile || zeile.ergebnis === 'laeuft') return false;
  if (z && z.online && LAUFEND.has(z.status) && gleicherJob(zeile, z, fingerabdruck(drucker, z))) return false;
  return true;
}

// Jobs 'abgeschlossen' (job, { grund }) – nur echte Erkennung, keine Korrekturen.
// k: { teil, stueck, laufzeitMin, referenzMin, grund } vom Dienst, siehe texte.jobText.
// Doppel-Sperre je Job: jedes Druckende kommt (auch zwei kurz nacheinander), derselbe Job
// – nach Rücknahme erneut abgeschlossen – höchstens einmal in 10 min.
function jobEreignis(job, info, drucker = null, k = {}) {
  if (!job || !info || info.grund !== 'erkennung') return null;
  const d = drucker || { id: job.drucker_id, name: job.drucker_id };
  const tl = texte.jobText(job, d, k);
  if (!tl) return null;
  const kategorie = job.ergebnis === 'fertig' ? 'fertig' : job.ergebnis === 'abgebrochen' ? 'abgebrochen' : 'abbruch';
  return ereignis({ kategorie, drucker: d, ...tl, zeit: job.ende, schluessel: job.id != null ? `${d.id}:job:${job.id}` : null });
}

// filament.warnungen() → [ereignis]
function filamentEreignisse(warnungen) {
  const aus = [];
  for (const w of Array.isArray(warnungen) ? warnungen : []) {
    if (!w || typeof w !== 'object') continue;
    if (w.art === 'spule' && w.spule_id != null) {
      aus.push(ereignis({
        kategorie: 'rolle', titel: t('Spool almost empty'), text: w.text, fenster: FENSTER.tag,
        schluessel: `rolle:${w.spule_id}`, tag: `rolle-${w.spule_id}`, url: '/filament', ttl: 12 * 3600,
      }));
    } else if (w.art === 'material') {
      const m = kurz(w.material || '?', 20);
      aus.push(ereignis({
        kategorie: 'nachbestellen', titel: t('Reorder {material}', { material: m }), text: w.text, fenster: FENSTER.tag,
        schluessel: `nachbestellen:${m}`, tag: `nachbestellen-${m}`, url: '/filament', ttl: 24 * 3600,
      }));
    }
  }
  return aus;
}

// ---- Ruhezeit ----
const zeitMinuten = (hhmm) => {
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(String(hhmm || ''));
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
};

function ortsMinuten(jetzt, zeitzone = 'Europe/Berlin') {
  const teile = new Intl.DateTimeFormat('en-GB', { timeZone: zeitzone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
    .formatToParts(new Date(jetzt));
  const h = Number((teile.find((tl) => tl.type === 'hour') || {}).value);
  const m = Number((teile.find((tl) => tl.type === 'minute') || {}).value);
  return (h % 24) * 60 + m;
}

// von/bis „HH:MM" in der Zeitzone; über Mitternacht erlaubt (22:00–07:00)
function inRuhezeit(jetzt, von, bis, zeitzone = 'Europe/Berlin') {
  const v = zeitMinuten(von);
  const b = zeitMinuten(bis);
  if (v === null || b === null || v === b) return false;
  const tl = ortsMinuten(jetzt, zeitzone);
  return v < b ? tl >= v && tl < b : tl >= v || tl < b;
}

// Push-„Topic": ersetzt eine noch nicht zugestellte Meldung mit gleichem Tag
const thema = (tag) => crypto.createHash('sha256').update(String(tag)).digest('base64url').slice(0, 32);

// Inhalt, den der Service Worker bekommt (verschlüsselt); zeit = gesendet, ereignis = passiert
const nutzlast = (ev, jetzt = Date.now()) => ({
  titel: ev.titel, text: ev.text, tag: ev.tag, url: ev.url, dringend: Boolean(ev.dringend), zeit: jetzt, sprache: aktuell(),
  ereignis: Number.isFinite(ev.zeit) ? ev.zeit : jetzt,
});

module.exports = {
  KATEGORIEN, FENSTER, OFFLINE_NACH_MS, BESTAETIGEN_MS, NACHLAUF_MS, ereignis, neuerMerker, zustandPruefen, offlinePruefen,
  nochMelden, jobEreignis, filamentEreignisse, inRuhezeit, zeitMinuten, thema, nutzlast,
};
