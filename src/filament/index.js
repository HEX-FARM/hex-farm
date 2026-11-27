// ============================================================
//  Dienst „filament": Spulen, Verbrauch, RFID-Abgleich, Warnungen.
//  (a) Jobs 'abgeschlossen' → Verbrauch auf die Spule des aktiven Slots buchen;
//      beim Start nachholen, was während einer Pause liegen blieb.
//  (b) Manager 'zustand' → RFID der Slots mit bekannten Spulen abgleichen.
//  Buchungen eines wieder geöffneten Jobs löscht der Jobs-Dienst selbst.
// ============================================================
const spulen = require('./spulen');

function erstellen(ctx) {
  const { db } = ctx;
  const log = ctx.log || console;
  const hoerer = [];

  const sicher = (name, fn) => (...args) => {
    try { return fn(...args); } catch (e) { log.error(`[filament] ${name}: ${e.message}`); return null; }
  };

  const nachholen = () => spulen.nachholen(db);
  const n = sicher('nachholen', nachholen)();
  if (n) log.log(`[filament] ${n} Spulenbuchung(en) nachgeholt.`);

  // (a) Verbrauch
  const jobs = ctx.dienste && ctx.dienste.jobs;
  if (jobs && typeof jobs.on === 'function') {
    const ab = sicher('verbrauch', (job) => spulen.verbrauchBuchen(db, job));
    jobs.on('abgeschlossen', ab);
    hoerer.push([jobs, 'abgeschlossen', ab]);
  }

  // (b) RFID-Abgleich – nur wenn sich die RFID-Belegung eines Druckers ändert
  const letzteBelegung = new Map();
  const manager = ctx.manager;
  if (manager && typeof manager.on === 'function') {
    const zustand = sicher('rfid', (drucker, z) => {
      if (!drucker || !z || !z.online || !Array.isArray(z.slots)) return;
      const signatur = z.slots.map((s) => `${s.slot}:${s.rfid || ''}`).join('|');
      if (letzteBelegung.get(drucker.id) === signatur) return;
      letzteBelegung.set(drucker.id, signatur);
      const aenderungen = spulen.rfidAbgleich(db, drucker.id, z.slots);
      for (const a of aenderungen) log.log(`[filament] Spule #${a.spule_id} ${a.art}: ${a.drucker_id} ${a.slot} (RFID)`);
    });
    manager.on('zustand', zustand);
    hoerer.push([manager, 'zustand', zustand]);
  }

  return {
    liste: (optionen) => spulen.liste(db, optionen),
    spule: (id) => spulen.spule(db, id),
    materialSummen: () => spulen.materialSummen(db),
    materialRest: () => spulen.materialRest(db),
    warnungen: () => spulen.warnungen(db),
    anlegen: (eingabe) => spulen.anlegen(db, eingabe),
    zuordnen: (spuleId, druckerId, slot) => spulen.zuordnen(db, spuleId, druckerId, slot),
    freigeben: (spuleId) => spulen.freigeben(db, spuleId),
    wiegen: (spuleId, bruttoGramm) => spulen.wiegen(db, spuleId, bruttoGramm),
    leerMarkieren: (spuleId) => spulen.leerMarkieren(db, spuleId),
    verbrauchBuchen: (job) => spulen.verbrauchBuchen(db, job),
    nachholen,
    stop() {
      for (const [quelle, ereignis, fn] of hoerer) quelle.removeListener(ereignis, fn);
      hoerer.length = 0;
    },
  };
}

module.exports = { erstellen };
