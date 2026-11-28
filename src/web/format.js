// ============================================================
//  Anzeige-Formate in der Sprache der Oberfläche (src/sprache: en-GB bzw. de-DE), Zeitzone aus config
// ============================================================
const config = require('../config');
const { t, T, locale } = require('../sprache');

const TZ = config.ZEITZONE;

function dauer(minuten) {
  if (minuten == null || !Number.isFinite(minuten)) return '–';
  const m = Math.max(0, Math.round(minuten));
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  const r = m % 60;
  if (h < 24) return r ? `${h} h ${r} min` : `${h} h`;
  const d = Math.floor(h / 24);
  return `${d} d ${h % 24} h`;
}

// Formate je Sprache: Deutsch „16.10.", „16.10.2026, 17:45" – Englisch „16 Oct", „16 Oct 2026, 17:45"
const OPTIONEN = {
  uhrzeit: { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' },
  datum: { de: { day: '2-digit', month: '2-digit' }, en: { day: 'numeric', month: 'short' } },
  datumJahr: { de: { day: '2-digit', month: '2-digit', year: 'numeric' }, en: { day: 'numeric', month: 'short', year: 'numeric' } },
  datumZeit: {
    de: { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' },
    en: { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' },
  },
};
const formate = new Map();
function fmt(art) {
  const l = locale();
  const k = `${l}|${art}`;
  if (!formate.has(k)) {
    const o = OPTIONEN[art];
    formate.set(k, new Intl.DateTimeFormat(l, { timeZone: TZ, ...(o.de ? o[l.slice(0, 2)] || o.en : o) }));
  }
  return formate.get(k);
}
const tagFmt = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' });

const uhrzeit = (ms) => (ms ? fmt('uhrzeit').format(new Date(ms)) : '–');
const datum = (ms) => (ms ? fmt('datum').format(new Date(ms)) : '–');
const datumJahr = (ms) => (ms ? fmt('datumJahr').format(new Date(ms)) : '–'); // „16.10.2026" | „16 Oct 2026"
const datumZeit = (ms) => (ms ? fmt('datumZeit').format(new Date(ms)) : '–');
// Kalendertag in lokaler Zeit als 'YYYY-MM-DD' (für Gruppierung)
const tagSchluessel = (ms) => tagFmt.format(new Date(ms));

// ---- Übersicht: kurze, große Zeitangaben ----

// „2 h 13", „45 min", „1 d 3 h" – für große Anzeigen (Minuten zweistellig)
function dauerKurz(minuten) {
  if (minuten == null || !Number.isFinite(minuten)) return '–';
  const m = Math.max(0, Math.round(minuten));
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  const r = m % 60;
  if (h < 24) return r ? `${h} h ${String(r).padStart(2, '0')}` : `${h} h`;
  const d = Math.floor(h / 24);
  return h % 24 ? `${d} d ${h % 24} h` : `${d} d`;
}

// Kalendertag (lokal) als fortlaufende Tagesnummer – Sommerzeit-fest
function tagNummer(ms) {
  const [j, m, tg] = tagSchluessel(ms).split('-').map(Number);
  return Date.UTC(j, m - 1, tg) / 86400000;
}
const WOCHENTAGE = [T('Sun'), T('Mon'), T('Tue'), T('Wed'), T('Thu'), T('Fri'), T('Sat')];

// Zeitpunkt mit Tageswort: „today 17:45", „tomorrow 03:10", „yesterday 22:15",
// „Thu 14:00" (bis 6 Tage voraus), sonst „12 Oct 08:30" – deutsch „heute 17:45" … „Do 14:00", „12.10. 08:30"
function endeText(ms, jetzt = Date.now()) {
  if (ms == null || !Number.isFinite(ms)) return '–';
  const tage = tagNummer(ms) - tagNummer(jetzt);
  const zeit = fmt('uhrzeit').format(new Date(ms));
  if (tage === 0) return t('today {zeit}', { zeit });
  if (tage === 1) return t('tomorrow {zeit}', { zeit });
  if (tage === -1) return t('yesterday {zeit}', { zeit });
  if (tage > 1 && tage < 7) return `${t(WOCHENTAGE[new Date(tagNummer(ms) * 86400000).getUTCDay()])} ${zeit}`;
  return `${fmt('datum').format(new Date(ms))} ${zeit}`;
}

// wie endeText, heute aber nur die Uhrzeit: „14:32", „yesterday 22:15", „Thu 14:00"
function endeTextKurz(ms, jetzt = Date.now()) {
  if (ms == null || !Number.isFinite(ms)) return '–';
  return tagNummer(ms) === tagNummer(jetzt) ? fmt('uhrzeit').format(new Date(ms)) : endeText(ms, jetzt);
}

// nur die Dauer seit einem Zeitpunkt: „3 min", „1 h 20", unter 1 min „< 1 min"
function seitDauer(seit, jetzt = Date.now()) {
  if (seit == null || !Number.isFinite(seit)) return '';
  const min = Math.floor((jetzt - seit) / 60000);
  return min < 1 ? '< 1 min' : dauerKurz(min);
}

// „for 3 min", „for 1 h 20", „for 2 d 4 h" (abgerundet); unter 1 min „for < 1 min" – deutsch „seit …"
function seitText(seit, jetzt = Date.now()) {
  if (seit == null || !Number.isFinite(seit)) return '';
  const min = Math.floor((jetzt - seit) / 60000);
  if (min < 1) return t('for < 1 min');
  return t('for {dauer}', { dauer: dauerKurz(min) });
}

const zahl = (n, stellen = 0) =>
  n == null || !Number.isFinite(Number(n)) ? '–'
    : Number(n).toLocaleString(locale(), { minimumFractionDigits: stellen, maximumFractionDigits: stellen });

const gramm = (g) => (g == null ? '–' : g >= 1000 ? `${zahl(g / 1000, 2)} kg` : `${zahl(g)} g`);

// Rollenrest kurz: „1,8 kg", „850 g" (nie negativ)
function gewichtKurz(g) {
  if (g == null || !Number.isFinite(Number(g))) return '–';
  const n = Math.max(0, Number(g));
  return n >= 1000 ? `${zahl(n / 1000, 1)} kg` : `${zahl(n)} g`;
}

module.exports = {
  dauer, uhrzeit, datum, datumJahr, datumZeit, tagSchluessel, tagNummer, zahl, gramm,
  dauerKurz, endeText, endeTextKurz, seitText, seitDauer, gewichtKurz,
};
