-- Teil-Bild je Druckdatei (Vorschau aus der geslicten .3mf oder ein PNG).
-- Die Datei liegt unter <DATEN_DIR>/bilder/druckdatei-<id>.png, hier steht nur
-- der Zeitpunkt des Uploads (ms) – NULL = kein Bild. Dient auch als Cache-Brecher (?v=…).
ALTER TABLE druckdatei ADD COLUMN bild_stand INTEGER;
-- Rest je Rolle wird ständig über spule_id summiert (Übersicht, Filament-Seite)
CREATE INDEX IF NOT EXISTS spulenbuchung_spule ON spulenbuchung(spule_id);
