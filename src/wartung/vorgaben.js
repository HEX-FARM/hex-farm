// ============================================================
//  Mitgelieferte Wartungsaufgaben in der Sprache der Oberfläche (0.11.0)
//  Migrationen 010 und 012 legen sie deutsch an. Eine neue Datenbank (Migration 016 setzt „vorgaben_uebersetzen")
//  bringt sie beim ersten Start einmal in die Sprache der Oberfläche. Danach sind es Daten des Nutzers:
//  Umschalten der Sprache ändert sie nicht, eigene Änderungen bleiben.
// ============================================================
const { einstellung } = require('../db');

// deutscher Name aus der Migration → englische Fassung (Name, Anleitung)
const ENGLISCH = Object.freeze({
  'Riemen prüfen': ['Check belts',
    'Check the tension: both belts equally tight. Look at the teeth: nothing frayed, no wear, no dirt.'],
  'Düse prüfen': ['Check nozzle', 'Look at the tip for wear and deposits, clean it hot if needed.'],
  'Achsen X/Y reinigen und ölen': ['Clean and oil X/Y axes',
    'Wipe guides and rods dry, then oil them thinly. Only wipe carbon rods, never oil them.'],
  'Z-Achse reinigen und fetten': ['Clean and grease Z axis', 'Clean the lead screws and grease them thinly, wipe the guides.'],
  'Lüfter und Filter reinigen': ['Clean fans and filters', 'Dust off the part and hotend fans, check the filters.'],
  'Extruder reinigen': ['Clean extruder', 'Remove debris from the drive gears, check the tube to the extruder.'],
  'Düse tauschen': ['Replace nozzle',
    'Guide value for brass – hardened nozzles last longer. Earlier if extrusion or surface quality drops.'],
  'Riemen tauschen': ['Replace belts',
    'Guide value, not from the manufacturer. Earlier on visible wear or a belt message from the printer.'],
  Sonstiges: ['Other', 'Repair or replacement out of turn – write what exactly into the note.'],
});

// einmal nach dem Anlegen der Datenbank: Aufgaben, die noch so heißen wie in der Migration, übersetzen; Merker löschen
function uebersetzen(db, sprache) {
  if (!einstellung(db, 'vorgaben_uebersetzen')) return 0;
  let geaendert = 0;
  db.transaction(() => {
    if (sprache === 'en') {
      const upd = db.prepare('UPDATE wartung_aufgabe SET name = ?, anleitung = ? WHERE name = ?');
      for (const [de, [name, anleitung]] of Object.entries(ENGLISCH)) geaendert += upd.run(name, anleitung, de).changes;
    }
    db.prepare("DELETE FROM einstellung WHERE schluessel = 'vorgaben_uebersetzen'").run();
  })();
  return geaendert;
}

module.exports = { ENGLISCH, uebersetzen };
