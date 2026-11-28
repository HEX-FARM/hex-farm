// ============================================================
//  Bedarf je SKU – Quellen:
//    manuell  Tabelle bedarf_manuell (Eingabe auf der Druckplan-Seite)
//    csv      eingefügte „sku;menge"-Zeilen → ersetzen bedarf_manuell komplett
//    packstation  offene Bestellungen je SKU aus dem letzten Stand der Bedarfsquelle (HTTP)
//             (Dienst src/packstation, nur Zwischenspeicher – HEX-FARM ruft keinen Shop auf)
//    andere Werte gelten wie „manuell“.
// ============================================================
const { einstellung } = require('../db');
const { standLesen } = require('../packstation');
const { name: quelleName } = require('../packstation/name');
const { t } = require('../sprache');

const QUELLEN = ['manuell', 'csv', 'packstation'];
const PACKSTATION_ALT_MS = 24 * 3600000; // älterer Bestellstand → Warnung im Druckplan

// Eine CSV-Zeile teilen – Felder dürfen in "…" stehen ("" = Anführungszeichen)
function csvZeileTeilen(zeile, trenner = ';') {
  const felder = [];
  let feld = '';
  let inQuote = false;
  for (let i = 0; i < zeile.length; i += 1) {
    const c = zeile[i];
    if (inQuote) {
      if (c === '"' && zeile[i + 1] === '"') { feld += '"'; i += 1; }
      else if (c === '"') inQuote = false;
      else feld += c;
    } else if (c === '"' && feld.trim() === '') {
      inQuote = true;
      feld = '';
    } else if (c === trenner) {
      felder.push(feld.trim());
      feld = '';
    } else {
      feld += c;
    }
  }
  felder.push(feld.trim());
  return felder;
}

// Trennzeichen einer Zeile raten: Semikolon > Tab > Komma
function trennerRaten(zeile) {
  if (zeile.includes(';')) return ';';
  if (zeile.includes('\t')) return '\t';
  return ',';
}

// UTF-8-BOM entfernen, Zeilen trennen, Leer- und #-Kommentarzeilen verwerfen
function textZeilen(text) {
  return String(text || '')
    .replace(/^﻿/, '')
    .split(/\r\n|\n|\r/)
    .map((z, i) => ({ nr: i + 1, text: z }))
    .filter((z) => z.text.trim() !== '' && !z.text.trim().startsWith('#'));
}

const SKU_NAMEN = ['sku', 'artikelnummer', 'artikelnr', 'art.-nr.', 'art-nr', 'artnr', 'sku/artikelnummer'];
const MENGE_NAMEN = ['menge', 'anzahl', 'bedarf', 'quantity', 'qty', 'stueck', 'stück'];

// „sku;menge" – Kopfzeile optional, BOM tolerant, Trenner ; , oder Tab.
// → { eintraege: [{ sku, menge }] (je SKU summiert, nur menge > 0), fehler: [{ zeile, text }] }
function csvParsen(text) {
  const zeilen = textZeilen(text);
  const fehler = [];
  const summen = new Map();
  let spalteSku = 0;
  let spalteMenge = 1;
  zeilen.forEach((z, index) => {
    const felder = csvZeileTeilen(z.text, trennerRaten(z.text));
    if (index === 0) {
      const klein = felder.map((f) => f.toLowerCase());
      const istKopf = felder.length < 2 || !/^-?\d+([.,]\d+)?$/.test(felder[1] || '');
      if (istKopf) {
        const s = klein.findIndex((f) => SKU_NAMEN.includes(f));
        const m = klein.findIndex((f) => MENGE_NAMEN.includes(f));
        if (s >= 0) spalteSku = s;
        if (m >= 0) spalteMenge = m;
        return;
      }
    }
    const sku = (felder[spalteSku] || '').trim();
    const roh = (felder[spalteMenge] || '').trim().replace(',', '.');
    if (!sku) {
      fehler.push({ zeile: z.nr, text: t('SKU missing') });
      return;
    }
    const menge = Number(roh);
    if (roh === '' || !Number.isFinite(menge) || menge < 0 || !Number.isInteger(menge)) {
      fehler.push({ zeile: z.nr, text: t('Quantity “{menge}” for {sku} is not a whole number ≥ 0', { menge: felder[spalteMenge] || '', sku }) });
      return;
    }
    summen.set(sku, (summen.get(sku) || 0) + menge);
  });
  const eintraege = [...summen.entries()].filter(([, m]) => m > 0).map(([sku, menge]) => ({ sku, menge }));
  return { eintraege, fehler };
}

function quelleLesen(db) {
  const q = einstellung(db, 'bedarfsquelle', 'manuell');
  return QUELLEN.includes(q) ? q : 'manuell';
}

// Bedarf aus dem letzten Stand der Bedarfsquelle: offene Menge je SKU
function packstationBedarf(db, jetzt = Date.now()) {
  const quelle = 'packstation';
  const s = standLesen(db);
  if (!s) {
    return { quelle, eintraege: [], deaktiviert: true,
      hinweis: t('No data from the {quelle} yet – check DEMAND_SOURCE_URL (Settings › Operation).', { quelle: quelleName() }) };
  }
  const b = (s.daten && s.daten.bestellungen) || {};
  const stand = b.stand ? Date.parse(b.stand) : null;
  const eintraege = (b.je_sku || []).filter((z) => z.offen > 0)
    .map((z) => ({ sku: z.sku, menge: z.offen, titel: z.titel || '', bestellungen: z.bestellungen, seit: z.seit, geaendert: stand || s.zeit }));
  const info = { quelle, eintraege, stand, abgerufen: s.zeit };
  if (!stand) {
    return { ...info, deaktiviert: true,
      hinweis: t('The {quelle} has not loaded any orders yet – refresh the orders there.', { quelle: quelleName() }) };
  }
  const teile = [];
  // Scheitert der Abruf in der Bedarfsquelle, kann sie die Zeit ihres Zwischenspeichers trotzdem
  // auf „jetzt" setzen und die alten Daten behalten – der Stand wirkt dann frisch, ist es aber nicht.
  if (b.fehler) {
    teile.push(t('Attention: the {quelle} reports an error while fetching the orders (“{fehler}”) – the open orders may be out of date, even if they look fresh.', { quelle: quelleName(), fehler: b.fehler }));
  } else if (jetzt - stand > PACKSTATION_ALT_MS) {
    teile.push(t('The orders of the {quelle} are {h} h old – refresh them there.', { quelle: quelleName(), h: Math.floor((jetzt - stand) / 3600000) }));
  }
  return teile.length ? { ...info, hinweis: teile.join(' ') } : info;
}

// Bedarf lesen
// → { quelle, eintraege: [{ sku, menge, geaendert }], deaktiviert?, hinweis? }
function bedarfLesen(db, quelle = quelleLesen(db), { jetzt = Date.now() } = {}) {
  if (quelle === 'packstation') return packstationBedarf(db, jetzt);
  const eintraege = db.prepare('SELECT sku, menge, geaendert FROM bedarf_manuell WHERE menge > 0 ORDER BY sku').all();
  return { quelle, eintraege };
}

// Alle Bedarfe ersetzen (CSV-Übernahme)
function bedarfErsetzen(db, eintraege, jetzt = Date.now()) {
  const einf = db.prepare('INSERT INTO bedarf_manuell (sku, menge, geaendert) VALUES (?, ?, ?)');
  db.transaction(() => {
    db.prepare('DELETE FROM bedarf_manuell').run();
    for (const e of eintraege) if (e.menge > 0) einf.run(e.sku, e.menge, jetzt);
  })();
  return eintraege.length;
}

// Einzelnen Bedarf setzen; menge 0 löscht
function bedarfSetzen(db, sku, menge, jetzt = Date.now()) {
  const s = String(sku || '').trim();
  const m = Number(menge);
  if (!s) throw new Error(t('SKU missing'));
  if (!Number.isInteger(m) || m < 0) throw new Error(t('Quantity must be a whole number ≥ 0'));
  if (m === 0) {
    db.prepare('DELETE FROM bedarf_manuell WHERE sku = ?').run(s);
  } else {
    db.prepare(`INSERT INTO bedarf_manuell (sku, menge, geaendert) VALUES (?, ?, ?)
      ON CONFLICT(sku) DO UPDATE SET menge = excluded.menge, geaendert = excluded.geaendert`).run(s, m, jetzt);
  }
}

// CSV einfügen → parsen und alles ersetzen. Bei Fehlern wird NICHTS gespeichert.
function bedarfAusCsv(db, text, jetzt = Date.now()) {
  const erg = csvParsen(text);
  if (erg.fehler.length) return { ...erg, gespeichert: false };
  bedarfErsetzen(db, erg.eintraege, jetzt);
  return { ...erg, gespeichert: true };
}

module.exports = {
  QUELLEN, PACKSTATION_ALT_MS,
  csvZeileTeilen, trennerRaten, textZeilen, csvParsen,
  quelleLesen, bedarfLesen, bedarfErsetzen, bedarfSetzen, bedarfAusCsv,
};
