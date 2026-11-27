// ============================================================
//  Lager (lokal): Bestand je Teil = Σ lagerbuchung.menge.
//  Korrekturen buchen immer nur die DIFFERENZ – nie einen Zähler setzen.
//  Nur bei lagerquelle 'lokal' buchen fertige Drucke dazu (nie zwei Bestände addieren).
//  Ganze Sätze je Artikel = kleinster Wert ⌊Bestand ÷ Menge⌋ über seine Stückliste (nur Anzeige).
// ============================================================

// Bestand je Teil mit Buchungen – dieselbe Summe für bestand() und saetze()
const SUMME_JE_TEIL = 'SELECT teil_id, SUM(menge) AS summe FROM lagerbuchung GROUP BY teil_id';

// Bestand aller Teile als Objekt { teilId: menge } (Teile ohne Buchung = 0)
function bestand(db) {
  const erg = {};
  for (const t of db.prepare('SELECT id FROM teil').all()) erg[t.id] = 0;
  for (const z of db.prepare(SUMME_JE_TEIL).all()) {
    erg[z.teil_id] = z.summe || 0;
  }
  return erg;
}

function bestandTeil(db, teilId) {
  return db.prepare('SELECT COALESCE(SUM(menge), 0) AS summe FROM lagerbuchung WHERE teil_id = ?').get(teilId).summe;
}

// Teileliste mit Bestand (für Katalog/Anzeige)
function bestandListe(db) {
  return db.prepare(`SELECT t.*, COALESCE(SUM(l.menge), 0) AS bestand
    FROM teil t LEFT JOIN lagerbuchung l ON l.teil_id = t.id
    GROUP BY t.id ORDER BY t.name`).all();
}

// Ganze Sätze je Artikel mit Stückliste – eine Abfrage für alle Artikel.
// Je Teil ⌊Bestand ÷ Menge⌋, negativer Bestand zählt als 0; der kleinste Wert begrenzt.
// Engpass = alle Teile mit diesem kleinsten Wert (nach Name). Zeilen mit Menge ≤ 0 zählen nicht;
// Artikel ohne Stückliste fehlen. Aktiv-Haken von Artikel und Teil spielen keine Rolle.
// → Map sku → { saetze, teileAnzahl, engpass: [{ teil_id, name, bestand, menge }] }
function saetze(db) {
  const erg = new Map();
  const zeilen = db.prepare(`SELECT at.sku, at.teil_id, at.menge, t.name, COALESCE(b.summe, 0) AS bestand
    FROM artikel_teil at JOIN teil t ON t.id = at.teil_id LEFT JOIN (${SUMME_JE_TEIL}) b ON b.teil_id = at.teil_id
    WHERE at.menge > 0 ORDER BY at.sku, t.name`).all();
  for (const z of zeilen) {
    const n = Math.floor(Math.max(0, z.bestand) / z.menge);
    const teil = { teil_id: z.teil_id, name: z.name, bestand: z.bestand, menge: z.menge };
    const a = erg.get(z.sku);
    if (!a) erg.set(z.sku, { saetze: n, teileAnzahl: 1, engpass: [teil] });
    else {
      a.teileAnzahl += 1;
      if (n < a.saetze) Object.assign(a, { saetze: n, engpass: [teil] });
      else if (n === a.saetze) a.engpass.push(teil);
    }
  }
  return erg;
}

// Bestand auf neuerBestand korrigieren: bucht die Differenz.
// grund 'korrektur' (Standard) oder 'inventur' – eine Inventur wird auch bei
// Differenz 0 gebucht (Nachweis „gezählt am …"), eine Korrektur nicht.
function korrektur(db, teilId, neuerBestand, notiz = null, { grund = 'korrektur', jetzt = Date.now() } = {}) {
  const ziel = Number(neuerBestand);
  if (!Number.isInteger(ziel) || ziel < 0) throw new Error('Bestand muss eine ganze Zahl ≥ 0 sein');
  if (!['korrektur', 'inventur'].includes(grund)) throw new Error(`Unbekannter Grund: ${grund}`);
  const teil = db.prepare('SELECT id FROM teil WHERE id = ?').get(teilId);
  if (!teil) throw new Error('Teil nicht gefunden');
  return db.transaction(() => {
    const alt = bestandTeil(db, teilId);
    const differenz = ziel - alt;
    if (differenz !== 0 || grund === 'inventur') {
      db.prepare('INSERT INTO lagerbuchung (teil_id, zeit, menge, grund, notiz) VALUES (?, ?, ?, ?, ?)')
        .run(teilId, jetzt, differenz, grund, notiz ? String(notiz).slice(0, 500) : null);
    }
    return { alt, neu: ziel, differenz };
  })();
}

module.exports = { bestand, bestandTeil, bestandListe, saetze, korrektur };
