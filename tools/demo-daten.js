// ============================================================
//  Erfundene Demo-Daten für Screenshots und zum Ausprobieren (tools/screenshots.js):
//  Demo-Drucker (seed/demo-drucker.json), Beispiel-Katalog (seed/produktmix.example.csv bzw. auf Deutsch
//  seed/produktmix.beispiel.csv),
//  30 Tage Verlauf, Rollen, eine Filament-Bestellung, Bedarf von Hand, Warteschlange und
//  Einträge im Wartungsbuch. Nichts davon stammt aus einer echten Farm.
//
//  demoDatenAnlegen(db, { jetzt, sprache }) → { drucker, jobs, rollen }   sprache en | de (Vorgabe: die eingestellte)
//  Nur für eine frische Datenbank in einem eigenen (tmp-)Ordner gedacht.
// ============================================================
const fs = require('fs');
const path = require('path');
const db = require('../src/db');
const spulen = require('../src/filament/spulen');
const bestellungen = require('../src/filament/bestellungen');
const { importieren } = require('../seed/import');
const { verlaufSchreiben, zufallsfolge } = require('./sim-verlauf');
const sprache = require('../src/sprache');

const SEED = path.join(__dirname, '..', 'seed');
const H = 3600000;
const TAG = 24 * H;

// Namen und Texte der Demo-Daten je Sprache (alles erfunden)
const DEMO = {
  en: {
    katalog: 'produktmix.example.csv',
    bestand: { 'Tool holder': 4, 'Cable clips 10-pack': 2, 'Plant labels 5-pack': 8, 'Shelf box large': 1, 'Shelf box lid': 3 },
    bedarf: [['EX-HOLDER-1', 12], ['EX-CLIP-10', 6], ['EX-BOX-L', 3]],
    auftraege: [['Tool holder', 3], ['Cable clips 10-pack', 2]],
    marke: 'Example', schwarz: 'Black', weiss: 'White', verkauf: 'Example sales', bestellung: 'Example order', eintrag: 'Example entry',
  },
  de: {
    katalog: 'produktmix.beispiel.csv',
    bestand: { Werkzeughalter: 4, 'Kabelclip 10er-Satz': 2, 'Pflanzschild 5er-Satz': 8, 'Regalbox groß': 1, 'Deckel Regalbox': 3 },
    bedarf: [['BSP-HALTER-1', 12], ['BSP-CLIP-10', 6], ['BSP-BOX-L', 3]],
    auftraege: [['Werkzeughalter', 3], ['Kabelclip 10er-Satz', 2]],
    marke: 'Beispiel', schwarz: 'Schwarz', weiss: 'Weiß', verkauf: 'Beispiel-Verkäufe', bestellung: 'Beispiel-Bestellung', eintrag: 'Beispiel-Eintrag',
  },
};

function demoDatenAnlegen(d, { jetzt = Date.now(), sprache: s = sprache.aktuell() } = {}) {
  if (d.prepare('SELECT COUNT(*) AS n FROM job').get().n > 0) throw new Error('Demo data only into a fresh database.');
  const x = DEMO[s] || DEMO.en;
  const drucker = db.druckerSeeden(d, path.join(SEED, 'demo-drucker.json'));
  importieren(d, fs.readFileSync(path.join(SEED, x.katalog), 'utf8'));
  const jobs = verlaufSchreiben(d, { tage: 30, jetzt, zufall: zufallsfolge(7) });

  // Lager: fertige Drucke wie vom Jobs-Dienst gebucht, Verkäufe als Abgang – übrig bleibt ein kleiner Bestand
  d.prepare(`INSERT OR IGNORE INTO lagerbuchung (teil_id, zeit, menge, grund, job_id)
    SELECT dt.teil_id, j.ende, dt.stueck_platte * j.platten_ist, 'druck', j.id
    FROM job j JOIN druckdatei_teil dt ON dt.druckdatei_id = j.druckdatei_id
    WHERE j.ergebnis = 'fertig' AND j.platten_ist > 0`).run();
  const bestandZiel = x.bestand;
  for (const t of d.prepare('SELECT t.id, t.name, COALESCE(SUM(l.menge), 0) AS summe FROM teil t LEFT JOIN lagerbuchung l ON l.teil_id = t.id GROUP BY t.id').all()) {
    const ziel = bestandZiel[t.name] ?? 0;
    if (t.summe !== ziel) {
      d.prepare("INSERT INTO lagerbuchung (teil_id, zeit, menge, grund, notiz) VALUES (?, ?, ?, 'abgang', ?)")
        .run(t.id, jetzt - 2 * H, ziel - t.summe, x.verkauf);
    }
  }

  // Rollen: je Drucker eine PETG-Rolle im Platz „ext" (wie die Simulation), dazu Vorrat im Lager
  let rollen = 0;
  const rolle = (eingabe, alterTage) => { spulen.anlegen(d, { netto_g: 1000, ...eingabe }, jetzt - alterTage * TAG); rollen += 1; };
  // eingesetzt nach dem Ende des Verlaufs (sonst buchte der Filament-Dienst 30 Tage Drucke auf sie), Rest unterschiedlich
  const verbraucht = { 'p2s-1': 360, 'p2s-2': 520, 'a1-1': 150, 'a2l-1': 930, 'e5m-1': 200 };
  const wiegen = d.prepare("INSERT INTO spulenbuchung (spule_id, zeit, gramm, grund) VALUES (?, ?, ?, 'wiegen')");
  for (const { id } of d.prepare('SELECT id FROM drucker ORDER BY sortierung, id').all()) {
    const spule = spulen.anlegen(d, { material: 'PETG', marke: x.marke, farbe: x.schwarz, farbe_hex: '#1C1C1C', netto_g: 1000,
      drucker_id: id, slot: 'ext' }, jetzt - 30 * 60000);
    rollen += 1;
    if (verbraucht[id]) wiegen.run(spule, jetzt - 10 * 60000, -verbraucht[id]);
  }
  for (let i = 0; i < 4; i += 1) rolle({ material: 'PETG', marke: x.marke, farbe: x.schwarz, farbe_hex: '#1C1C1C' }, 3);
  for (let i = 0; i < 2; i += 1) rolle({ material: 'PLA', marke: x.marke, farbe: x.weiss, farbe_hex: '#F2F2F2' }, 10);
  bestellungen.anlegen(d, { material: 'PETG', kg: 5, erwartet: jetzt + 3 * TAG, notiz: x.bestellung }, jetzt - 2 * TAG);

  // Bedarf von Hand (Druckplan) und zwei Aufträge in der Warteschlange
  const bedarf = d.prepare('INSERT OR REPLACE INTO bedarf_manuell (sku, menge, geaendert) VALUES (?, ?, ?)');
  for (const [sku, menge] of x.bedarf) {
    if (d.prepare('SELECT 1 FROM artikel WHERE sku = ?').get(sku)) bedarf.run(sku, menge, jetzt - 5 * H);
  }
  const datei = (name) => d.prepare('SELECT id FROM druckdatei WHERE name = ?').get(name);
  const auftrag = d.prepare(`INSERT INTO druckauftrag (druckdatei_id, platten, status, erstellt, reihenfolge)
    VALUES (?, ?, 'geplant', ?, ?)`);
  x.auftraege.forEach(([name, platten], i) => {
    const f = datei(name);
    if (f) auftrag.run(f.id, platten, jetzt - (3 - i) * H, i + 1);
  });

  // Wartungsbuch: ein paar erledigte Aufgaben
  const aufgaben = d.prepare('SELECT id FROM wartung_aufgabe WHERE aktiv = 1 ORDER BY sortierung, id LIMIT 3').all();
  const erledigt = d.prepare('INSERT INTO wartung_erledigt (drucker_id, aufgabe_id, zeit, eingetragen, notiz) VALUES (?, ?, ?, ?, ?)');
  aufgaben.forEach((a, i) => {
    erledigt.run('p2s-1', a.id, jetzt - (4 + i * 5) * TAG, jetzt - (4 + i * 5) * TAG, i === 0 ? x.eintrag : null);
    if (i < 2) erledigt.run('a1-1', a.id, jetzt - (9 + i * 3) * TAG, jetzt - (9 + i * 3) * TAG, null);
  });
  return { drucker, jobs, rollen };
}

module.exports = { demoDatenAnlegen, DEMO };
