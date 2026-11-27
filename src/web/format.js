// ============================================================
//  Anzeige-Formate (deutsch, Zeitzone aus config)
// ============================================================
const config = require('../config');

const TZ = config.ZEITZONE;

function dauer(minuten) {
  if (minuten == null || !Number.isFinite(minuten)) return '–';
  const m = Math.max(0, Math.round(minuten));
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  const r = m % 60;
  if (h < 24) return r ? `${h} h ${r} min` : `${h} h`;
  const t = Math.floor(h / 24);
  return `${t} d ${h % 24} h`;
}

const uhrzeitFmt = new Intl.DateTimeFormat('de-DE', { timeZone: TZ, hour: '2-digit', minute: '2-digit' });
const datumFmt = new Intl.DateTimeFormat('de-DE', { timeZone: TZ, day: '2-digit', month: '2-digit' });
const datumJahrFmt = new Intl.DateTimeFormat('de-DE', { timeZone: TZ, day: '2-digit', month: '2-digit', year: 'numeric' });
const datumZeitFmt = new Intl.DateTimeFormat('de-DE', {
  timeZone: TZ, day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit',
});
const tagFmt = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' });

const uhrzeit = (ms) => (ms ? uhrzeitFmt.format(new Date(ms)) : '–');
const datum = (ms) => (ms ? datumFmt.format(new Date(ms)) : '–');
const datumJahr = (ms) => (ms ? datumJahrFmt.format(new Date(ms)) : '–'); // „16.10.2026"
const datumZeit = (ms) => (ms ? datumZeitFmt.format(new Date(ms)) : '–');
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
  const t = Math.floor(h / 24);
  return h % 24 ? `${t} d ${h % 24} h` : `${t} d`;
}

// Kalendertag (lokal) als fortlaufende Tagesnummer – Sommerzeit-fest
function tagNummer(ms) {
  const [j, m, t] = tagSchluessel(ms).split('-').map(Number);
  return Date.UTC(j, m - 1, t) / 86400000;
}
const WOCHENTAGE = ['So', 'Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa'];

// Zeitpunkt mit Tageswort: „heute 17:45", „morgen 03:10", „gestern 22:15",
// „Do 14:00" (bis 6 Tage voraus), sonst „12.10. 08:30"
function endeText(ms, jetzt = Date.now()) {
  if (ms == null || !Number.isFinite(ms)) return '–';
  const tage = tagNummer(ms) - tagNummer(jetzt);
  const zeit = uhrzeitFmt.format(new Date(ms));
  if (tage === 0) return `heute ${zeit}`;
  if (tage === 1) return `morgen ${zeit}`;
  if (tage === -1) return `gestern ${zeit}`;
  if (tage > 1 && tage < 7) return `${WOCHENTAGE[new Date(tagNummer(ms) * 86400000).getUTCDay()]} ${zeit}`;
  return `${datumFmt.format(new Date(ms))} ${zeit}`;
}

// „seit 3 min", „seit 1 h 20", „seit 2 d 4 h" (abgerundet); unter 1 min „seit < 1 min"
function seitText(seit, jetzt = Date.now()) {
  if (seit == null || !Number.isFinite(seit)) return '';
  const min = Math.floor((jetzt - seit) / 60000);
  if (min < 1) return 'seit < 1 min';
  return `seit ${dauerKurz(min)}`;
}

const zahl = (n, stellen = 0) =>
  n == null || !Number.isFinite(Number(n)) ? '–'
    : Number(n).toLocaleString('de-DE', { minimumFractionDigits: stellen, maximumFractionDigits: stellen });

const gramm = (g) => (g == null ? '–' : g >= 1000 ? `${zahl(g / 1000, 2)} kg` : `${zahl(g)} g`);

// Rollenrest kurz: „1,8 kg", „850 g" (nie negativ)
function gewichtKurz(g) {
  if (g == null || !Number.isFinite(Number(g))) return '–';
  const n = Math.max(0, Number(g));
  return n >= 1000 ? `${zahl(n / 1000, 1)} kg` : `${zahl(n)} g`;
}

module.exports = {
  dauer, uhrzeit, datum, datumJahr, datumZeit, tagSchluessel, tagNummer, zahl, gramm,
  dauerKurz, endeText, seitText, gewichtKurz,
};
