// ============================================================
//  Erfundene Demo-Daten für Screenshots und zum Ausprobieren (tools/screenshots.js):
//  Demo-Drucker (seed/demo-drucker.json), Beispiel-Katalog (seed/produktmix.beispiel.csv),
//  30 Tage Verlauf, Rollen, eine Filament-Bestellung, Bedarf von Hand, Warteschlange und
//  Einträge im Wartungsbuch. Nichts davon stammt aus einer echten Farm.
//
//  demoDatenAnlegen(db, { jetzt }) → { drucker, jobs, rollen }
//  Nur für eine frische Datenbank in einem eigenen (tmp-)Ordner gedacht.
// ============================================================
const fs = require('fs');
const path = require('path');
const db = require('../src/db');
const spulen = require('../src/filament/spulen');
const bestellungen = require('../src/filament/bestellungen');
const { importieren } = require('../seed/import');
const { verlaufSchreiben, zufallsfolge } = require('./sim-verlauf');

const SEED = path.join(__dirname, '..', 'seed');
const H = 3600000;
const TAG = 24 * H;

function demoDatenAnlegen(d, { jetzt = Date.now() } = {}) {
  if (d.prepare('SELECT COUNT(*) AS n FROM job').get().n > 0) throw new Error('Demo-Daten nur in eine frische Datenbank.');
  const drucker = db.druckerSeeden(d, path.join(SEED, 'demo-drucker.json'));
  importieren(d, fs.readFileSync(path.join(SEED, 'produktmix.beispiel.csv'), 'utf8'));
  const jobs = verlaufSchreiben(d, { tage: 30, jetzt, zufall: zufallsfolge(7) });

  // Lager: fertige Drucke wie vom Jobs-Dienst gebucht, Verkäufe als Abgang – übrig bleibt ein kleiner Bestand
  d.prepare(`INSERT OR IGNORE INTO lagerbuchung (teil_id, zeit, menge, grund, job_id)
    SELECT dt.teil_id, j.ende, dt.stueck_platte * j.platten_ist, 'druck', j.id
    FROM job j JOIN druckdatei_teil dt ON dt.druckdatei_id = j.druckdatei_id
    WHERE j.ergebnis = 'fertig' AND j.platten_ist > 0`).run();
  const bestandZiel = { Werkzeughalter: 4, 'Kabelclip 10er-Satz': 2, 'Pflanzschild 5er-Satz': 8, 'Regalbox groß': 1, 'Deckel Regalbox': 3 };
  for (const t of d.prepare('SELECT t.id, t.name, COALESCE(SUM(l.menge), 0) AS summe FROM teil t LEFT JOIN lagerbuchung l ON l.teil_id = t.id GROUP BY t.id').all()) {
    const ziel = bestandZiel[t.name] ?? 0;
    if (t.summe !== ziel) {
      d.prepare("INSERT INTO lagerbuchung (teil_id, zeit, menge, grund, notiz) VALUES (?, ?, ?, 'abgang', 'Beispiel-Verkäufe')")
        .run(t.id, jetzt - 2 * H, ziel - t.summe);
    }
  }

  // Rollen: je Drucker eine PETG-Rolle im Platz „ext" (wie die Simulation), dazu Vorrat im Lager
  let rollen = 0;
  const rolle = (eingabe, alterTage) => { spulen.anlegen(d, { netto_g: 1000, ...eingabe }, jetzt - alterTage * TAG); rollen += 1; };
  // eingesetzt nach dem Ende des Verlaufs (sonst buchte der Filament-Dienst 30 Tage Drucke auf sie), Rest unterschiedlich
  const verbraucht = { 'p2s-1': 360, 'p2s-2': 520, 'a1-1': 150, 'a2l-1': 930, 'e5m-1': 200 };
  const wiegen = d.prepare("INSERT INTO spulenbuchung (spule_id, zeit, gramm, grund) VALUES (?, ?, ?, 'wiegen')");
  for (const { id } of d.prepare('SELECT id FROM drucker ORDER BY sortierung, id').all()) {
    const spule = spulen.anlegen(d, { material: 'PETG', marke: 'Beispiel', farbe: 'Schwarz', farbe_hex: '#1C1C1C', netto_g: 1000,
      drucker_id: id, slot: 'ext' }, jetzt - 30 * 60000);
    rollen += 1;
    if (verbraucht[id]) wiegen.run(spule, jetzt - 10 * 60000, -verbraucht[id]);
  }
  for (let i = 0; i < 4; i += 1) rolle({ material: 'PETG', marke: 'Beispiel', farbe: 'Schwarz', farbe_hex: '#1C1C1C' }, 3);
  for (let i = 0; i < 2; i += 1) rolle({ material: 'PLA', marke: 'Beispiel', farbe: 'Weiß', farbe_hex: '#F2F2F2' }, 10);
  bestellungen.anlegen(d, { material: 'PETG', kg: 5, erwartet: jetzt + 3 * TAG, notiz: 'Beispiel-Bestellung' }, jetzt - 2 * TAG);

  // Bedarf von Hand (Druckplan) und zwei Aufträge in der Warteschlange
  const bedarf = d.prepare('INSERT OR REPLACE INTO bedarf_manuell (sku, menge, geaendert) VALUES (?, ?, ?)');
  for (const [sku, menge] of [['BSP-HALTER-1', 12], ['BSP-CLIP-10', 6], ['BSP-BOX-L', 3]]) {
    if (d.prepare('SELECT 1 FROM artikel WHERE sku = ?').get(sku)) bedarf.run(sku, menge, jetzt - 5 * H);
  }
  const datei = (name) => d.prepare('SELECT id FROM druckdatei WHERE name = ?').get(name);
  const auftrag = d.prepare(`INSERT INTO druckauftrag (druckdatei_id, platten, status, erstellt, reihenfolge)
    VALUES (?, ?, 'geplant', ?, ?)`);
  [['Werkzeughalter', 3], ['Kabelclip 10er-Satz', 2]].forEach(([name, platten], i) => {
    const f = datei(name);
    if (f) auftrag.run(f.id, platten, jetzt - (3 - i) * H, i + 1);
  });

  // Wartungsbuch: ein paar erledigte Aufgaben
  const aufgaben = d.prepare('SELECT id FROM wartung_aufgabe WHERE aktiv = 1 ORDER BY sortierung, id LIMIT 3').all();
  const erledigt = d.prepare('INSERT INTO wartung_erledigt (drucker_id, aufgabe_id, zeit, eingetragen, notiz) VALUES (?, ?, ?, ?, ?)');
  aufgaben.forEach((a, i) => {
    erledigt.run('p2s-1', a.id, jetzt - (4 + i * 5) * TAG, jetzt - (4 + i * 5) * TAG, i === 0 ? 'Beispiel-Eintrag' : null);
    if (i < 2) erledigt.run('a1-1', a.id, jetzt - (9 + i * 3) * TAG, jetzt - (9 + i * 3) * TAG, null);
  });
  return { drucker, jobs, rollen };
}

module.exports = { demoDatenAnlegen };
