-- Packstation → HEX-FARM (docs/de/bedarfsquelle.md):
-- letzter gültiger Stand von GET /api/druckliste.json (nur eine Zeile) und je SKU der
-- zuletzt gesehene Einlagerungs-Zähler – die Differenz wird als Abgang gebucht.
CREATE TABLE packstation_stand (
  id    INTEGER PRIMARY KEY CHECK (id = 1),
  zeit  INTEGER NOT NULL,          -- Abrufzeit in HEX-FARM (ms)
  json  TEXT NOT NULL              -- geprüfter, normalisierter Inhalt
);

CREATE TABLE packstation_zaehler (
  sku     TEXT PRIMARY KEY,        -- groß geschrieben
  gesamt  INTEGER NOT NULL,
  zeit    INTEGER NOT NULL
);
