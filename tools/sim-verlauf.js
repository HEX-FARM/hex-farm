// ============================================================
//  Erzeugt einen simulierten Verlauf (Statusintervalle + Jobs) für die
//  Entwicklung – NUR für die Entwicklungsdatenbank.
//  Aufruf:  node tools/sim-verlauf.js [tage=30]   (nutzt ./data-dev/hexfarm.db)
//  Als Funktion (tools/demo-daten.js): verlaufSchreiben(db, { tage, jetzt, zufall }) → Zahl der Jobs
// ============================================================
const path = require('path');
const db = require('../src/db');

const H = 3600000;

// gleichbleibende Zufallsfolge (Park–Miller): gleicher Startwert → gleicher Verlauf
function zufallsfolge(start = 42) {
  let wert = start;
  return () => { wert = (wert * 16807) % 2147483647; return wert / 2147483647; };
}

function verlaufSchreiben(d, { tage = 30, jetzt = Date.now(), zufall = zufallsfolge() } = {}) {
  const drucker = d.prepare('SELECT * FROM drucker WHERE aktiv = 1').all();
  const dateien = d.prepare('SELECT * FROM druckdatei WHERE aktiv = 1').all();
  const intervall = d.prepare('INSERT INTO status_intervall (drucker_id, status, von, bis) VALUES (?, ?, ?, ?)');
  const job = d.prepare(`INSERT OR IGNORE INTO job (drucker_id, fingerabdruck, fingerabdruck_art, datei, start, start_quelle, ende, ende_quelle,
    ergebnis, prozent_max, druckdatei_id, platten_ist, platten_quelle, gramm_ist, gramm_quelle, geprueft)
    VALUES (?, ?, 'stark', ?, ?, 'drucker', ?, 'beobachtet', ?, ?, ?, ?, 'datei', ?, 'katalog', 1)`);
  const beginn = jetzt - tage * 24 * H;
  let n = 0;
  d.transaction(() => {
    for (const dr of drucker) {
      if (dr.adapter === 'manuell') continue;
      let t = beginn;
      while (t < jetzt - 2 * H) {
        const f = dateien.length ? dateien[Math.floor(zufall() * dateien.length)] : null;
        const minuten = f ? (f.minuten_platte || 300) * (f.platten || 1) : 180 + zufall() * 480;
        const dauer = minuten * 60000 * (0.9 + zufall() * 0.25);
        const ende = Math.min(t + dauer, jetzt - H);
        const fehl = zufall() < 0.06;
        const echtEnde = fehl ? t + dauer * (0.1 + zufall() * 0.6) : ende;
        intervall.run(dr.id, 'druckt', t, echtEnde);
        const platten = fehl ? 0 : (f ? f.platten : 1);
        const gramm = f && f.gramm_platte ? f.gramm_platte * (f.platten || 1) * (fehl ? 0.4 : 1) : null;
        job.run(dr.id, `sim|${dr.id}|${t}`, f ? f.name : 'Sim.gcode.3mf', t, echtEnde, fehl ? 'fehlgeschlagen' : 'fertig',
          fehl ? 40 : 100, f ? f.id : null, platten, gramm);
        n += 1;
        const pause = (0.3 + zufall() * 3) * H; // Platte abnehmen, Leerlauf
        intervall.run(dr.id, 'bereit', echtEnde, echtEnde + pause);
        t = echtEnde + pause;
      }
    }
  })();
  return n;
}

if (require.main === module) {
  const tage = parseInt(process.argv[2], 10) || 30;
  const datei = path.resolve(__dirname, '..', process.env.DATA_DIR || process.env.DATEN_DIR || 'data-dev', 'hexfarm.db');
  if (!/data-dev/.test(datei) && !process.argv.includes('--ja')) {
    console.error(`Aborted: ${datei} is not a development database (data-dev).`);
    process.exit(1);
  }
  const d = db.oeffnen(datei);
  db.druckerSeeden(d, path.join(__dirname, '..', 'seed', 'demo-drucker.json'));
  const n = verlaufSchreiben(d, { tage });
  console.log(`${n} simulated jobs over ${tage} days written to ${datei}.`);
  d.close();
}

module.exports = { verlaufSchreiben, zufallsfolge };
