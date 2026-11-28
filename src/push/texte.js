// ============================================================
//  PUSH-TEXTE – wie eine Meldung aussieht. Rein: keine Datenbank, kein Netz.
//  Ob und wann gemeldet wird, entscheidet melder.js; Teil, Laufzeit und Grund
//  liefert der Dienst (index.js) aus Katalog und Protokoll.
//
//  Druckermeldung
//    Titel    „<Drucker>: <Wort>"            Name über 8 Zeichen → erstes Wort („A1", „Ender-5")
//    Zeile 1  Grund oder Aufgabe, ein Satz   (bleibt auch zugeklappt sichtbar)
//    Zeile 2  Teil · % · Zeit                ('\n' trennt die Zeilen)
//  Wörter: Platte abnehmen · Serie fertig · Ende prüfen · Fehlstart · fehlgeschlagen ·
//          abgebrochen · Störung · Rolle leer · Filament klemmt · Pause · Offline
//
//  Teil: Katalog > Dateiname > „Druck". Slicer-Standardnamen („0.2mm layer, 2 walls …",
//  „plate_1") erscheinen nie; ein Katalogname, der nur über so einen Namen zugeordnet
//  ist, bekommt ein „?" (geraten – Platten in Bambu Studio eindeutig benennen).
//  Rohe Codes nur, wenn es keinen Text dazu gibt („Code …" in Zeile 2).
// ============================================================
const hms = require('../drucker/hms');
const { dauerKurz, uhrzeit } = require('../web/format');
const { t, T } = require('../sprache');

const NL = '\n';
const FEHLSTART_MIN = 15;              // fehlgeschlagen bei ≤ 1 % und kürzer → „Fehlstart"
const ENDE_PRUEFEN_MIN = 30;           // „fertig" nach weniger als … Minuten …
const ENDE_PRUEFEN_KATALOG_MIN = 120;  // … bei einem Teil, das laut Katalog mindestens so lange dauert
const OHNE_TEXT = T('Error without description.');

// ---- Grund, kurz (Zeile 1) ----
// Eigene Kurzfassungen für häufige Gründe; sonst der erste Satz aus Bambus Text
const KURZ = {
  '0500_806E': T('Object on the heatbed.'),
  '0300_8017': T('Object on the heatbed.'),
  '0300_8003': T('Spaghetti detected (AI).'),
  '0C00_0300_0008': T('Spaghetti detected (AI).'),
  '0300_8002': T('First layer faulty.'),
  '0C00_8001': T('First layer faulty.'),
  '0300_800A': T('Filament jam at the chute (AI).'),
  '0C00_8005': T('Waste chute full.'),
  '0300_8016': T('Nozzle clogged.'),
  '0300_4006': T('Nozzle clogged.'),
  '0300_801C': T('Extruder possibly clogged.'),
  '0300_800D': T('Extruder is not feeding properly.'),
  '0300_801A': T('Extruder is not feeding properly.'),
  '0300_8019': T('No build plate inserted.'),
  '0500_8061': T('No build plate detected.'),
  '0300_8011': T('Wrong build plate.'),
  '0500_8051': T('Wrong build plate.'),
  '0300_8006': T('Plate marker not recognised.'),
  '0500_8062': T('Plate marker not recognised.'),
  '0500_808C': T('Build plate shifted.'),
  '0500_8099': T('Print shifted/fell over (AI).'),
  '0300_8007': T('Power loss during the print.'),
  '0300_800F': T('Door open.'),
  '0300_8042': T('Door open.'),
  '0300_8008': T('Nozzle temperature fault.'),
  '0300_8009': T('Heatbed temperature fault.'),
  '0300_0100_0001': T('Heatbed temperature fault.'),
  '0300_8010': T('Hotend fan fault.'),
  '0300_4000': T('Z axis: homing failed.'),
  '0300_4002': T('Bed levelling failed.'),
  '0500_4008': T('Print start failed.'),
  '07FF_8010': T('Filament stuck.'),
  '07FF_6000_0001': T('Filament stuck.'),
  '12FF_8010': T('Filament stuck.'),
  '12FF_8000_0001': T('Filament stuck.'),
  '07FF_8011': T('Spool empty.'),
  '07FF_8030': T('Spool empty.'),
  '07FF_C030': T('Spool empty.'),
  '0300_8004': T('Spool empty.'),
  '0300_8015': T('Spool empty.'),
  '07FF_2000_0001': T('Spool empty.'),
  '07FF_2000_0002': T('Spool empty.'),
  '12FF_8011': T('Spool empty.'),
  '12FF_C030': T('Spool empty.'),
  '12FF_2000_0001': T('Spool empty.'),
  '12FF_2000_0002': T('Spool empty.'),
};
// HMS ohne den Schwere-Teil: 0300_0100_0001_0001 → 0300_0100_0001
const ohneSchwere = (c) => String(c).toUpperCase().replace(/^(\w{4}_\w{4})_\w{4}_(\w{4})$/, '$1_$2');

function ersterSatz(text, n = 45) {
  const s = String(text || '').replace(/\s+/g, ' ').trim().split(/(?<=[.!?])\s/)[0].replace(/[.!?]+$/, '');
  if (!s) return null;
  if (s.length <= n) return `${s}.`;
  return `${s.slice(0, n - 1).replace(/\s+\S*$/, '')}…`;
}

// Eintrag (Normalform oder hms.eintragAusCode) → kurzer Satz
function grundKurz(f, modell = null) {
  if (!f) return null;
  const c = String(f.code || '').toUpperCase();
  const eigen = KURZ[c] || KURZ[ohneSchwere(c)];
  return eigen ? t(eigen) : ersterSatz(f.text) || ersterSatz(hms.hmsText(c, modell)) || t(OHNE_TEXT);
}
const ohneText = (f, modell) => Boolean(f) && grundKurz(f, modell) === t(OHNE_TEXT);

// ---- Rolle leer / Filament klemmt (nur während eines Drucks ein Anlass, siehe melder.js) ----
// 07FF: externe Rolle (P2S/A2L), 070x: AMS, 12FF: Spulenhalter des A1
const ROLLE_LEER = new Set(['07FF_8011', '07FF_8030', '07FF_C030', '0300_8004', '0300_8015', '12FF_8011', '12FF_C030']);
const ROLLE_LEER_HMS = [/^(07FF|12FF)_2000_[0-9A-F]{4}_000[12]$/i, /^070[0-3]_2[0-3]00_[0-9A-F]{4}_0001$/i];
const KLEMMT = new Set(['07FF_8010', '12FF_8010']);
const KLEMMT_HMS = [/^07FF_6000_[0-9A-F]{4}_0001$/i, /^12FF_8000_[0-9A-F]{4}_0001$/i];
const istRolleLeer = (f) => Boolean(f && f.code)
  && (ROLLE_LEER.has(String(f.code).toUpperCase()) || ROLLE_LEER_HMS.some((re) => re.test(f.code)));
const istKlemmt = (f) => Boolean(f && f.code)
  && (KLEMMT.has(String(f.code).toUpperCase()) || KLEMMT_HMS.some((re) => re.test(f.code)));

// ---- Bausteine ----
const kurz = (tl, n) => {
  const s = String(tl ?? '').replace(/\s+/g, ' ').trim();
  return s.length > n ? `${s.slice(0, n - 1)}…` : s;
};
const dateiOhneEndung = (d) => String(d || '').split(/[\\/]/).pop().replace(/(\.(gcode|flow|3mf|gco|bgcode))+$/i, '').trim();
const STANDARDNAME = [/^\d+(?:[.,]\d+)?\s*mm\s+layer\b/i, /^(plate|platte)[\s_-]*\d+$/i, /^(untitled|unbenannt)\b/i];
const istStandardName = (d) => STANDARDNAME.some((re) => re.test(dateiOhneEndung(d)));
const dauer = (minuten) => (minuten == null || !Number.isFinite(minuten) ? null : dauerKurz(minuten));
const prozent = (p) => `${p == null || !Number.isFinite(Number(p)) ? 0 : Math.max(0, Math.min(100, Math.round(Number(p))))} %`;
const fakten = (...tl) => tl.filter((x) => x != null && x !== '').join(' · ');
const zeilen = (a, b) => [a, b].filter(Boolean).join(NL);

// Teil: Katalog > echter Dateiname > „Druck"; „2× " bei mehreren Teilen je Druck
function teilText({ teil = null, stueck = null, datei = null } = {}) {
  const standard = datei ? istStandardName(datei) : false;
  if (teil) return `${Number(stueck) > 1 ? `${stueck}× ` : ''}${kurz(String(teil).replace(/-Satz$/, ''), 28)}${standard ? '?' : ''}`;
  if (!datei || standard) return t('Print');
  return kurz(dateiOhneEndung(datei), 28) || t('Print');
}

// „Ende prüfen": Teil dauert laut Katalog ≥ 2 h, „fertig" kam nach < 30 min – Startfehler oder falsches FINISH.
// Ein Alarm, keine Abnahme-Meldung: wartet nie aufs Abkühlen (push/index.js)
const endePruefen = (k = {}) => k.referenzMin >= ENDE_PRUEFEN_KATALOG_MIN && k.laufzeitMin != null && k.laufzeitMin < ENDE_PRUEFEN_MIN;

// Bett beim Melden (abkuehlen): kalt → „, Bett 34 °C", nach der Höchstwartezeit → „, Bett noch 41 °C"
function bettText(b) {
  if (!b || b.grad == null || !Number.isFinite(Number(b.grad))) return '';
  if (b.kalt) return `, ${t('bed {grad} °C', { grad: Math.round(b.grad) })}`;
  return `, ${t('bed still {grad} °C', { grad: Math.round(b.grad) })}`;
}

// nächster Auftrag der Warteschlange { teil, rest } → „Dose 30x20 (noch 3 Platten)" | null
function danachText(d) {
  if (!d || !d.teil) return null;
  return `${kurz(String(d.teil).replace(/-Satz$/, ''), 28)}${Number(d.rest) > 1 ? ` (${t('{n} plates left', { n: d.rest })})` : ''}`;
}

// bis 8 Zeichen ganz, sonst das erste Wort; eine Nummer am Ende bleibt, damit „Ender-5 Max"
// und „Ender-5 Max 2" nicht beide „Ender-5" heißen. Satzzeichen am Ende zählen nicht („Ender-5 Max 2.")
const kurzname = (name) => {
  const roh = String(name).trim();
  const s = roh.replace(/[.,;:!?]+$/, '') || roh;
  if (s.length <= 8) return s;
  const w = s.split(/\s+/);
  const nr = w.length > 1 && /^\d+$/.test(w[w.length - 1]) ? ` ${w[w.length - 1]}` : '';
  return `${w[0]}${nr}`;
};
const titel = (drucker, wort) => `${kurzname((drucker && (drucker.name || drucker.id)) || '?')}: ${wort}`;

// ---- Job-Ende ----
// k = { teil, stueck, laufzeitMin (nur bei beobachtetem Start), referenzMin (Katalog), grund (Eintrag | null),
//       danach ({ teil, rest } – nächster Auftrag der Warteschlange für diesen Drucker | null),
//       bett ({ grad, kalt } beim Melden nach dem Abkühlen | null) }
function jobText(job, drucker, k = {}) {
  if (!job) return null;
  const tl = teilText({ teil: k.teil, stueck: k.stueck, datei: job.datei });
  const lauf = dauer(k.laufzeitMin);
  const nach = lauf ? t('after {dauer}', { dauer: lauf }) : null;
  if (job.ergebnis === 'fertig') {
    if (endePruefen(k)) {
      return { titel: titel(drucker, t('Check the end')), dringend: false,
        text: zeilen(t('Reported done {wann}.', { wann: nach || t('right away') }), t('{teil} takes about {dauer}.', { teil: tl.replace(/\?$/, ''), dauer: dauer(k.referenzMin) })) };
    }
    const danach = danachText(k.danach);
    if (drucker && drucker.printflow) {
      return { titel: titel(drucker, t('Series done')), dringend: false,
        text: zeilen(`${tl}${lauf ? ` ${t('in {dauer}', { dauer: lauf })}` : ''}.`, danach ? t('Take out the parts, next: {danach}.', { danach }) : t('Take out the parts, start a new series.')) };
    }
    return { titel: titel(drucker, t('Clear plate')), dringend: false,
      text: zeilen(`${t('{teil} done', { teil: tl })}${nach ? ` ${nach}` : ''}${bettText(k.bett)}.`,
        danach ? t('Tap “Plate is clear”, next: {danach}.', { danach }) : t('Then tap “Plate is clear”.')) };
  }
  if (job.ergebnis === 'abgebrochen') {
    return { titel: titel(drucker, t('cancelled')), dringend: false,
      text: zeilen(t('Clear the plate.'), fakten(tl, prozent(job.prozent_max), nach)) };
  }
  if (job.ergebnis === 'fehlgeschlagen') {
    const fehlstart = (Number(job.prozent_max) || 0) <= 1 && (k.laufzeitMin == null || k.laufzeitMin < FEHLSTART_MIN);
    const g = k.grund || null;
    const modell = drucker && drucker.modell;
    const code = g && ohneText(g, modell) ? t('Code {code}', { code: g.code }) : null;
    return { titel: titel(drucker, fehlstart ? t('Failed start') : t('failed')), dringend: true,
      text: zeilen(g ? grundKurz(g, modell) : t('No reason reported.'), fakten(tl, fehlstart ? null : prozent(job.prozent_max), nach, code)) };
  }
  return null; // 'unbekannt': ohne Meldung
}

// ---- Zustand ----
// k = { teil, stueck, datei, rolle: { material, farbe } | null }
function rolleText(drucker, neu, k = {}, { leer = true } = {}) {
  const fakt = fakten(teilText(k), prozent(neu.prozent));
  if (leer) {
    const r = k.rolle ? [k.rolle.material, k.rolle.farbe].filter(Boolean).join(' ') : '';
    return { titel: titel(drucker, t('Spool empty')), dringend: true, text: zeilen(r ? t('Load {rolle}, resume.', { rolle: r }) : t('Load a new spool, resume.'), fakt) };
  }
  return { titel: titel(drucker, t('Filament stuck')), dringend: true, text: zeilen(t('Check the feed, resume.'), fakt) };
}

function stoerungText(drucker, neu, grund, k = {}) {
  const modell = drucker && drucker.modell;
  // Störung heißt: der Drucker steht deswegen (normalform.meldungRot) – pausiert oder nach einem Abbruch
  const lage = neu.status === 'pause' ? t('on pause') : null;
  const code = ohneText(grund, modell) ? t('Code {code}', { code: grund.code }) : null; // sonst ließe er sich nicht nachschlagen
  return { titel: titel(drucker, t('Fault')), dringend: true,
    text: zeilen(grundKurz(grund, modell), lage ? fakten(teilText(k), prozent(neu.prozent), lage, code) : code) };
}

function pauseText(drucker, neu, k = {}, { geplant = false } = {}) {
  const rest = dauer(neu.restMin);
  return { titel: titel(drucker, t('Pause')), dringend: false,
    text: zeilen(geplant ? t('Pause from the print file.') : t('Resume on the printer.'), fakten(teilText(k), prozent(neu.prozent), rest ? t('{dauer} left', { dauer: rest }) : null)) };
}

// k = { teil, stueck, datei, prozent } des letzten Stands, in dem der Druck lief
function offlineText(drucker, seit, k = {}) {
  return { titel: titel(drucker, t('Offline')), dringend: false,
    text: zeilen(t('No connection since {zeit}.', { zeit: uhrzeit(seit) }), t('Was running: {fakten}', { fakten: fakten(teilText(k), prozent(k.prozent)) })) };
}

const testText = () => ({ titel: t('HEX-FARM: test notification'), dringend: false,
  text: zeilen(t('Push arrives on this device.'), t('Line 2: part · 47 % · after 2 h 06')) });

module.exports = {
  NL, KURZ, FEHLSTART_MIN, grundKurz, ersterSatz, istRolleLeer, istKlemmt, istStandardName, teilText, danachText, bettText, endePruefen, kurzname, titel,
  jobText, rolleText, stoerungText, pauseText, offlineText, testText,
};
