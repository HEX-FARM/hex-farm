// Gemeinsame Test-Helfer: In-Memory-DB mit Schema und Druckern
//  testDb()            wie eine Farm, die vor 0.10 entstanden ist (Migrationen bis 012, dann der Rest: PETG, 5000 g,
//                      98 Tage, Mindestmenge PETG 10 kg) und Marke „Muster“ und Farbe „Schwarz“ eingestellt hat
//  testDb({ neu: true }) frische Installation: neutrale Startwerte (src/vorgaben.js)
const Database = require('better-sqlite3');
const db = require('../../src/db');

const DRUCKER = [
  { id: 'p2s-1', name: 'P2S-1', modell: 'P2S', adapter: 'bambu', seriennummer: 'SN-P2S-1', kamera: 'rtsps', printflow: 0 },
  { id: 'a1-1', name: 'A1 PrintFlow', modell: 'A1', adapter: 'bambu', seriennummer: 'SN-A1-1', kamera: 'bambu6000', printflow: 1 },
  { id: 'e5m-1', name: 'Ender-5 Max', modell: 'ENDER5MAX', adapter: 'manuell', seriennummer: null, kamera: 'keine', printflow: 0 },
];

function testDb({ drucker = DRUCKER, neu = false } = {}) {
  let d;
  if (neu) d = db.oeffnen(':memory:');
  else {
    d = new Database(':memory:');
    d.pragma('foreign_keys = ON');
    db.migrieren(d, { bis: 12 });
    db.migrieren(d);
    // wie unter Einstellungen › Betrieb gespeichert
    for (const [k, w] of [['filament_marke', 'Muster'], ['filament_farbe', 'Schwarz']]) {
      d.prepare('UPDATE einstellung SET wert = ? WHERE schluessel = ?').run(w, k);
    }
  }
  const einf = d.prepare(`INSERT INTO drucker (id, name, modell, adapter, seriennummer, kamera, printflow, sortierung)
    VALUES (@id, @name, @modell, @adapter, @seriennummer, @kamera, @printflow, 0)`);
  drucker.forEach((x) => einf.run(x));
  return d;
}

const stillesLog = { log() {}, warn() {}, error() {} };

module.exports = { testDb, DRUCKER, stillesLog };
