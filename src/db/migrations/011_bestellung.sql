-- Offene Filament-Bestellungen (0.8.2): zählen zur Reichweite, bis sie eingegangen sind – sonst meldet
-- „Jetzt nachbestellen" jeden Tag, obwohl längst bestellt ist.
--   menge_g    bestellt (Gramm)
--   offen_g    noch nicht eingegangen – der Wareneingang bucht ab (älteste Bestellung zuerst)
--   erwartet   Lieferung erwartet (ms), Vorgabe: bestellt + Lieferzeit
--   geliefert  ganz eingegangen oder von Hand abgeschlossen (ms) – zählt dann nicht mehr
CREATE TABLE filament_bestellung (
  id         INTEGER PRIMARY KEY,
  material   TEXT NOT NULL,
  menge_g    REAL NOT NULL,
  offen_g    REAL NOT NULL,
  bestellt   INTEGER NOT NULL,
  erwartet   INTEGER NOT NULL,
  geliefert  INTEGER,
  notiz      TEXT
);
CREATE INDEX filament_bestellung_offen ON filament_bestellung(material, erwartet) WHERE geliefert IS NULL;
