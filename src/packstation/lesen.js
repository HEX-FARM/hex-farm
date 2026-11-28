// ============================================================
//  BEDARFSQUELLE LESEN – die einzige Stelle in src/, die die Bedarfsquelle (HTTP)
//  anspricht (Vertrag: docs/de/bedarfsquelle.md). Der Code heißt weiter „packstation".
//   • nur GET auf genau /api/druckliste.json unter PACKSTATION_URL
//   • keine Weiterleitungen, 5 s Zeitlimit, höchstens 1 MB Antwort
//   • der Inhalt wird streng geprüft und normalisiert (SKU groß, ganze
//     Zahlen, begrenzte Längen) – fremde Felder fallen weg
//  Ein statischer Test erlaubt fetch( in src/ nur hier und in nurLesen.js.
//  Bestand wird NICHT übertragen – ein Feld „bestand" in der Antwort wird verworfen.
// ============================================================
const { name: quelleName } = require('./name');
const { t } = require('../sprache');

const PFAD = '/api/druckliste.json';
const MAX_BYTES = 1024 * 1024;
const MAX_ZEILEN = 5000;
const SKU = /^[A-Z0-9._-]{1,40}$/;
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/;
const TAG = /^\d{4}-\d{2}-\d{2}$/;

class PackstationFehler extends Error {}
const fehler = (text) => new PackstationFehler(text);

// Basis-Adresse prüfen → feste URL des Endpunkts (wirft bei allem anderen)
function packstationUrl(basis) {
  let u;
  try { u = new URL(String(basis || '').trim()); } catch (e) { throw fehler(t('DEMAND_SOURCE_URL is not a valid address')); }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw fehler(t('DEMAND_SOURCE_URL: only http or https'));
  if (u.username || u.password) throw fehler(t('DEMAND_SOURCE_URL must not contain credentials'));
  if ((u.pathname && u.pathname !== '/') || u.search || u.hash) throw fehler(t('DEMAND_SOURCE_URL only with address and port, without a path'));
  return new URL(PFAD, u.origin);
}

// Antworttext lesen, aber nie mehr als max Bytes (Abbruch statt Speicher füllen)
async function textMitGrenze(antwort, max = MAX_BYTES) {
  const laenge = Number(antwort.headers && antwort.headers.get && antwort.headers.get('content-length'));
  if (Number.isFinite(laenge) && laenge > max) throw fehler(t('Response of the {quelle} too large', { quelle: quelleName() }));
  if (!antwort.body || typeof antwort.body.getReader !== 'function') {
    const text = await antwort.text();
    if (Buffer.byteLength(text) > max) throw fehler(t('Response of the {quelle} too large', { quelle: quelleName() }));
    return text;
  }
  const leser = antwort.body.getReader();
  const teile = [];
  let gelesen = 0;
  for (;;) {
    const { done, value } = await leser.read();
    if (done) break;
    gelesen += value.length;
    if (gelesen > max) {
      try { await leser.cancel(); } catch (e) { /* egal */ }
      throw fehler(t('Response of the {quelle} too large', { quelle: quelleName() }));
    }
    teile.push(Buffer.from(value));
  }
  return Buffer.concat(teile).toString('utf8');
}

// ---- Inhalt prüfen und normalisieren ----
const istObjekt = (w) => w !== null && typeof w === 'object' && !Array.isArray(w);
const zeit = (w) => (w == null ? null : typeof w === 'string' && ISO.test(w) && Number.isFinite(Date.parse(w)) ? w : undefined);
const text = (w, max) => (typeof w === 'string' ? w.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max) : '');
function ganz(w, min, max) {
  return Number.isInteger(w) && w >= min && w <= max ? w : undefined;
}

// Liste je SKU: jede Zeile über felder(zeile) → Objekt oder undefined (= ungültig → Fehler)
function liste(roh, name, felder) {
  if (roh == null) return [];
  if (!Array.isArray(roh)) throw fehler(t('{name}: not a list', { name }));
  if (roh.length > MAX_ZEILEN) throw fehler(t('{name}: too many entries', { name }));
  const gesehen = new Set();
  return roh.map((z, i) => {
    if (!istObjekt(z)) throw fehler(t('{name}[{i}]: not an object', { name, i }));
    const sku = typeof z.sku === 'string' ? z.sku.trim().toUpperCase() : '';
    if (!SKU.test(sku)) throw fehler(t('{name}[{i}]: invalid SKU', { name, i }));
    if (gesehen.has(sku)) throw fehler(t('{name}: SKU {sku} twice', { name, sku }));
    gesehen.add(sku);
    const werte = felder(z);
    if (!werte) throw fehler(t('{name}[{i}] ({sku}): invalid values', { name, i, sku }));
    return { sku, ...werte };
  });
}

function abschnitt(roh, name) {
  if (roh == null) return { stand: null, fehler: '' };
  if (!istObjekt(roh)) throw fehler(t('{name}: not an object', { name }));
  const stand = zeit(roh.stand);
  if (stand === undefined) throw fehler(t('{name}.stand: not an ISO time', { name }));
  return { stand, fehler: text(roh.fehler, 200) };
}

// → normalisierter Stand oder wirft PackstationFehler
function pruefen(daten) {
  if (!istObjekt(daten)) throw fehler(t('Response is not a JSON object'));
  if (daten.version !== 1) throw fehler(t('Unknown interface version {v} (expected 1)', { v: String(daten.version).slice(0, 10) }));
  const erzeugt = zeit(daten.erzeugt);
  if (!erzeugt) throw fehler(t('erzeugt: not an ISO time'));

  const b = istObjekt(daten.bestellungen) ? daten.bestellungen : {};
  const v = istObjekt(daten.verkauf) ? daten.verkauf : {};
  const e = istObjekt(daten.einlagerung) ? daten.einlagerung : {};
  const a = istObjekt(daten.artikel) ? daten.artikel : {};
  const seit = zeit(e.seit);
  if (seit === undefined) throw fehler(t('einlagerung.seit: not an ISO time'));

  return {
    version: 1,
    packstation: text(daten.packstation, 20),
    erzeugt,
    bestellungen: {
      ...abschnitt(daten.bestellungen, 'bestellungen'),
      je_sku: liste(b.je_sku, 'bestellungen.je_sku', (z) => {
        const offen = ganz(z.offen, 0, 1e6);
        const anzahl = z.bestellungen == null ? null : ganz(z.bestellungen, 0, 1e6);
        if (offen === undefined || anzahl === undefined) return undefined;
        const seitTag = typeof z.seit === 'string' && TAG.test(z.seit) ? z.seit : null;
        return { titel: text(z.titel, 120), offen, bestellungen: anzahl, seit: seitTag };
      }),
    },
    verkauf: {
      ...abschnitt(daten.verkauf, 'verkauf'),
      je_sku: liste(v.je_sku, 'verkauf.je_sku', (z) => {
        const t7 = ganz(z.t7, 0, 1e7);
        const t30 = ganz(z.t30, 0, 1e7);
        return t7 === undefined || t30 === undefined ? undefined : { t7, t30 };
      }),
    },
    einlagerung: {
      seit,
      je_sku: liste(e.je_sku, 'einlagerung.je_sku', (z) => {
        const gesamt = ganz(z.gesamt, -1e7, 1e9);
        return gesamt === undefined ? undefined : { gesamt };
      }),
    },
    artikel: {
      stand: zeit(a.stand) || null,
      je_sku: liste(a.je_sku, 'artikel.je_sku', (z) => ({ titel: text(z.titel, 120) })),
    },
  };
}

// Stand abrufen. optionen.anfrage: fetch-Ersatz (Tests); timeoutMs
async function druckliste(basis, { anfrage = fetch, timeoutMs = 5000 } = {}) {
  const url = packstationUrl(basis);
  let antwort;
  try {
    antwort = await anfrage(url, {
      method: 'GET',
      headers: { accept: 'application/json' },
      redirect: 'error', // keine Umleitung auf andere Pfade oder Hosts
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (e) {
    const grund = e && e.name === 'TimeoutError' ? t('no response in {n} s', { n: Math.round(timeoutMs / 1000) })
      : (e && e.cause && e.cause.code) || (e && e.message) || t('network error');
    throw fehler(t('{quelle} not reachable ({grund})', { quelle: quelleName(), grund: String(grund).slice(0, 80) }));
  }
  if (!antwort.ok) throw fehler(t('{quelle} answers with HTTP {status}', { quelle: quelleName(), status: antwort.status }));
  const roh = await textMitGrenze(antwort);
  let daten;
  try { daten = JSON.parse(roh); } catch (e) { throw fehler(t('Response of the {quelle} is not JSON', { quelle: quelleName() })); }
  return pruefen(daten);
}

module.exports = { PFAD, MAX_BYTES, SKU, PackstationFehler, packstationUrl, textMitGrenze, pruefen, druckliste };
