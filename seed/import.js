#!/usr/bin/env node
// ============================================================
//  Produktmix-Import: <DATEN_DIR>/produktmix.csv → teil, artikel, artikel_teil,
//  druckdatei, druckdatei_teil. Wiederholbar (zweimal = gleiches Ergebnis).
//
//  Regeln:
//  - Teile über den Namen, Artikel über die SKU, Druckdateien über den Namen (= Teilname).
//  - Gefüllte CSV-Felder überschreiben, leere lassen den Katalog unverändert.
//  - muster wird nur gesetzt, solange die Druckdatei noch keins hat (im Protokoll
//    gelernte oder im Katalog bearbeitete Muster bleiben erhalten).
//  - Teil-Werte stehen in der ersten Zeile eines Teils (erste gefüllte Angabe zählt).
//  - Produkte ohne SKU: nur Teile/Druckdateien, KEINE Stückliste (SKU fehlt).
//  - Stückliste einer SKU = genau die CSV-Zeilen dieser SKU (ersetzt).
//  - Produkt = genau 1 Teil × 1 → SKU wird teil.lager_sku, falls dort noch leer.
//  - Druckdateien mit werte_quelle 'gemessen' oder 'manuell' bleiben unberührt.
//
//  Die eigene Datei liegt im Datenordner (Geschäftszahlen gehören nicht zum Code);
//  seed/produktmix.beispiel.csv zeigt das Format mit erfundenen Produkten.
//
//  CLI:  node seed/import.js [datei.csv]   (DB: $DB_DATEI oder $DATEN_DIR/hexfarm.db)
// ============================================================
const fs = require('fs');
const path = require('path');
const { csvZeileTeilen, textZeilen } = require('../src/plan/bedarf');
const { t } = require('../src/sprache');

// Spalten auch englisch (produktmix.example.csv): englischer Name → Spalte
const SPALTE_EN = {
  product: 'produkt', part: 'teil', quantity: 'menge', grams_each: 'gramm_stueck', hours_each: 'stunden_stueck', margin_each: 'db_stueck',
  min_stock: 'mindestbestand', per_plate: 'stueck_platte', grams_plate: 'gramm_platte', minutes_plate: 'minuten_platte', plates: 'platten',
  models: 'modelle', pattern: 'muster', note: 'hinweis',
};

const BEISPIEL_DATEI = path.join(__dirname, 'produktmix.beispiel.csv');

// Welche Datei der Import nimmt: <DATEN_DIR>/produktmix.csv → { datei, ort: 'Datenordner' } oder null
function dateiFinden(datenDir) {
  const datei = datenDir ? path.join(datenDir, 'produktmix.csv') : null;
  return datei && fs.existsSync(datei) ? { datei, ort: 'Datenordner' } : null;
}
const GESCHUETZT = new Set(['gemessen', 'manuell']);

const TEXT_FELDER = ['produkt', 'sku', 'teil', 'material', 'modelle', 'muster', 'hinweis'];
const ZAHL_FELDER = ['menge', 'gramm_stueck', 'stunden_stueck', 'db_stueck', 'mindestbestand',
  'stueck_platte', 'gramm_platte', 'minuten_platte', 'platten'];
const GANZ_FELDER = new Set(['menge', 'mindestbestand', 'stueck_platte', 'minuten_platte', 'platten']);
const TEIL_FELDER = ['material', 'gramm_stueck', 'stunden_stueck', 'db_stueck', 'mindestbestand',
  'stueck_platte', 'gramm_platte', 'minuten_platte', 'platten', 'modelle', 'muster'];

// Zahl deutsch oder englisch: 3,5 · 3.5 · 1.234,5 → Number; '' → null; sonst NaN
function zahlLesen(s) {
  const tl = String(s ?? '').trim().replace(/\s/g, '');
  if (tl === '') return null;
  if (/^-?\d+(,\d+)?$/.test(tl)) return Number(tl.replace(',', '.'));
  if (/^-?\d+(\.\d+)?$/.test(tl)) return Number(tl);
  if (/^-?\d{1,3}(\.\d{3})+(,\d+)?$/.test(tl)) return Number(tl.replace(/\./g, '').replace(',', '.'));
  return NaN;
}

// CSV (Semikolon, UTF-8, #-Kommentare) → { zeilen, fehler }
function produktmixLesen(text) {
  const zeilen = textZeilen(text);
  const fehler = [];
  if (!zeilen.length) return { zeilen: [], fehler: [{ zeile: 0, text: t('File is empty') }] };
  const kopf = csvZeileTeilen(zeilen[0].text, ';').map((k) => k.toLowerCase()).map((k) => SPALTE_EN[k] || k);
  if (!kopf.includes('teil')) return { zeilen: [], fehler: [{ zeile: zeilen[0].nr, text: t('Header row without a “part” column') }] };
  const erg = [];
  for (const z of zeilen.slice(1)) {
    const felder = csvZeileTeilen(z.text, ';');
    const roh = {};
    kopf.forEach((k, i) => { roh[k] = felder[i] ?? ''; });
    const zeile = { nr: z.nr };
    for (const f of TEXT_FELDER) zeile[f] = String(roh[f] ?? '').trim() || null;
    let ok = true;
    for (const f of ZAHL_FELDER) {
      const n = zahlLesen(roh[f]);
      if (Number.isNaN(n) || (n !== null && n < 0) || (n !== null && GANZ_FELDER.has(f) && !Number.isInteger(n))) {
        fehler.push({ zeile: z.nr, text: t('{feld} “{wert}” is not a valid number', { feld: f, wert: roh[f] }) });
        ok = false;
      }
      zeile[f] = Number.isNaN(n) ? null : n;
    }
    if (!zeile.teil) {
      fehler.push({ zeile: z.nr, text: t('Part missing') });
      ok = false;
    }
    if (ok) erg.push(zeile);
  }
  return { zeilen: erg, fehler };
}

const gleich = (a, b) => (a == null && b == null) || a === b
  || (typeof a === 'number' && typeof b === 'number' && Math.abs(a - b) < 1e-9);

// Nur geänderte Felder schreiben → { geaendert: bool }
function aktualisieren(db, tabelle, schluessel, wert, alt, neu) {
  const felder = Object.keys(neu).filter((k) => neu[k] !== undefined && !gleich(alt[k], neu[k]));
  if (!felder.length) return false;
  db.prepare(`UPDATE ${tabelle} SET ${felder.map((f) => `${f} = @${f}`).join(', ')} WHERE ${schluessel} = @__schluessel`)
    .run({ ...Object.fromEntries(felder.map((f) => [f, neu[f]])), __schluessel: wert });
  return true;
}

// Werte eines Teils zusammenführen: je Feld die erste gefüllte Angabe
function teileSammeln(zeilen) {
  const teile = new Map();
  for (const z of zeilen) {
    const tl = teile.get(z.teil) || { name: z.teil };
    for (const f of TEIL_FELDER) if (tl[f] == null && z[f] != null) tl[f] = z[f];
    teile.set(z.teil, tl);
  }
  return teile;
}

// Hauptfunktion. text = CSV-Inhalt. → Zusammenfassung
function importieren(db, text) {
  const { zeilen, fehler } = produktmixLesen(text);
  const erg = {
    teile: { neu: 0, geaendert: 0 },
    druckdateien: { neu: 0, geaendert: 0, geschuetzt: 0 },
    artikel: { neu: 0, geaendert: 0 },
    ohneSku: [],
    fehler,
  };
  if (!zeilen.length) return erg;

  const teile = teileSammeln(zeilen);
  const produkte = new Map(); // sku → { titel, teile: Map(name → menge) }
  const ohneSku = new Set();
  for (const z of zeilen) {
    if (!z.produkt && !z.sku) continue;
    if (!z.sku) { ohneSku.add(z.produkt); continue; }
    const p = produkte.get(z.sku) || { titel: z.produkt, teile: new Map() };
    p.teile.set(z.teil, (p.teile.get(z.teil) || 0) + (z.menge || 1));
    produkte.set(z.sku, p);
  }
  erg.ohneSku = [...ohneSku];

  db.transaction(() => {
    const teilIds = new Map();
    // ---- Teile ----
    for (const tl of teile.values()) {
      const alt = db.prepare('SELECT * FROM teil WHERE name = ?').get(tl.name);
      const werte = {
        material: tl.material ? tl.material.toUpperCase() : undefined,
        db_stueck: tl.db_stueck ?? undefined,
        mindestbestand: tl.mindestbestand ?? undefined,
      };
      if (!alt) {
        const id = db.prepare('INSERT INTO teil (name, material, db_stueck, mindestbestand) VALUES (?, ?, ?, ?)')
          .run(tl.name, werte.material ?? null, werte.db_stueck ?? null, werte.mindestbestand ?? 0).lastInsertRowid;
        teilIds.set(tl.name, Number(id));
        erg.teile.neu += 1;
      } else {
        teilIds.set(tl.name, alt.id);
        if (aktualisieren(db, 'teil', 'id', alt.id, alt, werte)) erg.teile.geaendert += 1;
      }
    }

    // ---- Druckdateien (eine je Teil mit Werten) ----
    for (const tl of teile.values()) {
      const stueck = tl.stueck_platte || 1;
      const gramm = tl.gramm_platte ?? (tl.gramm_stueck != null ? Math.round(tl.gramm_stueck * stueck * 10) / 10 : null);
      const minuten = tl.minuten_platte ?? (tl.stunden_stueck != null ? Math.round(tl.stunden_stueck * 60 * stueck) : null);
      if (gramm == null && minuten == null) continue;
      const teilId = teilIds.get(tl.name);
      const alt = db.prepare('SELECT * FROM druckdatei WHERE name = ? ORDER BY id LIMIT 1').get(tl.name);
      if (alt && GESCHUETZT.has(alt.werte_quelle)) { erg.druckdateien.geschuetzt += 1; continue; }
      const werte = {
        platten: tl.platten ?? undefined,
        minuten_platte: minuten ?? undefined,
        gramm_platte: gramm ?? undefined,
        material: tl.material ? tl.material.toUpperCase() : undefined,
        modelle: tl.modelle ?? undefined,
        // Muster nur setzen, solange die Druckdatei keins hat – gelernte/bearbeitete Muster bleiben
        muster: tl.muster && !(alt && String(alt.muster || '').trim()) ? tl.muster : undefined,
        werte_quelle: 'produktmix',
      };
      let ddId;
      let geaendert = false;
      if (!alt) {
        ddId = Number(db.prepare(`INSERT INTO druckdatei (name, muster, platten, minuten_platte, gramm_platte, material, modelle, werte_quelle)
          VALUES (?, ?, ?, ?, ?, ?, ?, 'produktmix')`).run(
          tl.name, werte.muster ?? '', werte.platten ?? 1, werte.minuten_platte ?? null, werte.gramm_platte ?? null,
          werte.material ?? null, werte.modelle ?? null,
        ).lastInsertRowid);
        erg.druckdateien.neu += 1;
      } else {
        ddId = alt.id;
        geaendert = aktualisieren(db, 'druckdatei', 'id', alt.id, alt, werte);
      }
      const dt = db.prepare('SELECT stueck_platte FROM druckdatei_teil WHERE druckdatei_id = ? AND teil_id = ?').get(ddId, teilId);
      if (!dt) {
        db.prepare('INSERT INTO druckdatei_teil (druckdatei_id, teil_id, stueck_platte) VALUES (?, ?, ?)').run(ddId, teilId, stueck);
        geaendert = geaendert || Boolean(alt);
      } else if (tl.stueck_platte != null && dt.stueck_platte !== tl.stueck_platte) {
        db.prepare('UPDATE druckdatei_teil SET stueck_platte = ? WHERE druckdatei_id = ? AND teil_id = ?').run(tl.stueck_platte, ddId, teilId);
        geaendert = true;
      }
      if (geaendert) erg.druckdateien.geaendert += 1;
    }

    // ---- Artikel + Stückliste ----
    for (const [sku, p] of produkte) {
      const alt = db.prepare('SELECT * FROM artikel WHERE sku = ?').get(sku);
      let geaendert = false;
      if (!alt) {
        db.prepare('INSERT INTO artikel (sku, titel) VALUES (?, ?)').run(sku, p.titel);
        erg.artikel.neu += 1;
      } else {
        geaendert = aktualisieren(db, 'artikel', 'sku', sku, alt, { titel: p.titel ?? undefined });
      }
      const bisher = db.prepare('SELECT teil_id, menge FROM artikel_teil WHERE sku = ? ORDER BY teil_id').all(sku);
      const soll = [...p.teile.entries()].map(([name, menge]) => ({ teil_id: teilIds.get(name), menge }))
        .sort((a, b) => a.teil_id - b.teil_id);
      if (JSON.stringify(bisher) !== JSON.stringify(soll)) {
        db.prepare('DELETE FROM artikel_teil WHERE sku = ?').run(sku);
        const einf = db.prepare('INSERT INTO artikel_teil (sku, teil_id, menge) VALUES (?, ?, ?)');
        for (const s of soll) einf.run(sku, s.teil_id, s.menge);
        geaendert = geaendert || Boolean(alt);
      }
      // Einzelteil-Artikel → Lager-SKU des Teils
      if (soll.length === 1 && soll[0].menge === 1) {
        db.prepare("UPDATE teil SET lager_sku = ? WHERE id = ? AND (lager_sku IS NULL OR lager_sku = '')").run(sku, soll[0].teil_id);
      }
      if (geaendert) erg.artikel.geaendert += 1;
    }
  })();
  return erg;
}

function importierenDatei(db, datei) {
  return importieren(db, fs.readFileSync(datei, 'utf8'));
}

function zusammenfassung(erg) {
  const tl = [
    t('Parts: {neu} new, {geaendert} changed', erg.teile),
    t('Print files: {neu} new, {geaendert} changed', erg.druckdateien)
      + `${erg.druckdateien.geschuetzt ? `, ${t('{n} protected (measured/manual)', { n: erg.druckdateien.geschuetzt })}` : ''}`,
    t('Products: {neu} new, {geaendert} changed', erg.artikel),
  ];
  if (erg.ohneSku.length) tl.push(t('{n} product(s) without SKU – no bill of materials', { n: erg.ohneSku.length }));
  if (erg.fehler.length) tl.push(t('{n} row(s) with errors skipped', { n: erg.fehler.length }));
  return tl.join(' · ');
}

if (require.main === module) {
  const config = require('../src/config');
  const dbModul = require('../src/db');
  const gefunden = dateiFinden(config.DATEN_DIR);
  if (!process.argv[2] && !gefunden) {
    console.error(`No produktmix.csv in the data folder (${config.DATEN_DIR}) – give a file or put it there (template: seed/produktmix.example.csv).`);
    process.exit(2);
  }
  const datei = path.resolve(process.argv[2] || gefunden.datei);
  const dbDatei = process.env.DB_FILE || process.env.DB_DATEI || path.join(config.DATEN_DIR, 'hexfarm.db');
  const db = dbModul.oeffnen(dbDatei);
  try {
    const erg = importierenDatei(db, datei);
    console.log(`Import from ${datei} into ${dbDatei}`);
    console.log(zusammenfassung(erg));
    for (const f of erg.fehler) console.log(`  Row ${f.zeile}: ${f.text}`);
    if (erg.ohneSku.length) console.log(`  Without SKU: ${erg.ohneSku.join(', ')}`);
  } finally {
    db.close();
  }
}

module.exports = {
  BEISPIEL_DATEI, dateiFinden, zahlLesen, produktmixLesen, importieren, importierenDatei, zusammenfassung,
};
