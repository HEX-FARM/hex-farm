-- Wartungsprogramm (0.8.0): Aufgaben mit Intervall nach Druckstunden und/oder Tagen (was zuerst erreicht ist),
-- erledigte Wartungen je Drucker. Druckstunden zählt HEX-FARM selbst aus dem Statusverlauf (Status „druckt").
--   wartung_aufgabe.modelle      kommagetrennt wie druckdatei.modelle, leer = alle Modelle
--   wartung_aufgabe.verschleiss  1 = Verschleißteil (Riemen, Düse): ohne Eintrag zählt es ab neu, also alle
--                                Druckstunden des Druckers samt drucker.stunden_vorher; sonst ab Programmstart
--   drucker.stunden_vorher       Druckstunden vor HEX-FARM (von Hand) – für die Gesamtzahl und die Verschleißteile
--   einstellung wartung_start    Programmstart (ms): ab hier zählen Aufgaben, die noch nie erledigt wurden
-- Startwerte nach Bambu Lab (X/Y alle 2 Monate, Z alle 4 Monate, Riemen monatlich prüfen – bei 1–5 Druckstunden
-- am Tag), umgerechnet mit 5 h am Tag; was zuerst erreicht ist, zählt. Dadurch liegen die Intervalle auf
-- 150 / 300 / 600 h und werden zusammen fällig: ein Gang zum Drucker statt mehrerer. Tauschen: Richtwerte ohne
-- Herstellerangabe. Alles im Wartungs-Tab änderbar.
CREATE TABLE wartung_aufgabe (
  id           INTEGER PRIMARY KEY,
  name         TEXT NOT NULL,
  modelle      TEXT NOT NULL DEFAULT '',
  intervall_h  REAL,
  intervall_t  INTEGER,
  verschleiss  INTEGER NOT NULL DEFAULT 0,
  anleitung    TEXT,
  aktiv        INTEGER NOT NULL DEFAULT 1,
  sortierung   INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE wartung_erledigt (
  id          INTEGER PRIMARY KEY,
  drucker_id  TEXT NOT NULL REFERENCES drucker(id),
  aufgabe_id  INTEGER NOT NULL REFERENCES wartung_aufgabe(id),
  zeit        INTEGER NOT NULL,
  eingetragen INTEGER NOT NULL,
  notiz       TEXT
);
CREATE INDEX wartung_erledigt_je ON wartung_erledigt(drucker_id, aufgabe_id, zeit);
-- nur die Druckzeiten, mit bis: die Rechnung liest nicht mehr den ganzen Statusverlauf
CREATE INDEX status_intervall_druckt ON status_intervall(drucker_id, von, bis) WHERE status = 'druckt';
ALTER TABLE drucker ADD COLUMN stunden_vorher REAL NOT NULL DEFAULT 0;
INSERT OR IGNORE INTO einstellung (schluessel, wert) VALUES ('wartung_start', CAST(strftime('%s', 'now') AS INTEGER) * 1000);
INSERT INTO wartung_aufgabe (name, intervall_h, intervall_t, verschleiss, anleitung, sortierung) VALUES
  ('Riemen prüfen', 150, 30, 0, 'Spannung prüfen, beide Riemen gleich straff. Zähne ansehen: nichts ausgefranst, kein Abrieb, kein Schmutz.', 10),
  ('Düse prüfen', 150, NULL, 0, 'Spitze auf Verschleiß und Ablagerungen ansehen, bei Bedarf heiß reinigen.', 20),
  ('Achsen X/Y reinigen und ölen', 300, 60, 0, 'Führungen und Wellen trocken abwischen, dann dünn ölen. Kohlefaserstäbe nur abwischen, nie ölen.', 30),
  ('Z-Achse reinigen und fetten', 600, 120, 0, 'Gewindestangen säubern und dünn fetten, Führungen abwischen.', 40),
  ('Lüfter und Filter reinigen', 600, 120, 0, 'Bauteil- und Hotend-Lüfter entstauben, Filter prüfen.', 50),
  ('Extruder reinigen', 600, NULL, 0, 'Förderzahnräder von Abrieb befreien, Schlauch zum Extruder prüfen.', 60),
  ('Düse tauschen', 1200, NULL, 1, 'Richtwert für Messing – gehärtete Düsen halten länger. Früher, wenn Extrusion oder Oberfläche nachlassen.', 70),
  ('Riemen tauschen', 3000, NULL, 1, 'Richtwert, keine Herstellerangabe. Früher bei sichtbarem Verschleiß oder einer Riemenmeldung des Druckers.', 80);
