-- HEX-FARM Basisschema. Alle Zeiten: INTEGER, Epoch-Millisekunden UTC.
-- Bestand und Spulenrest sind SUMMEN von Buchungen (nie Zähler).
-- UNIQUE-Indizes auf job_id verhindern Doppelbuchungen nach Neustarts.

-- ---------- Drucker & Zustand ----------
CREATE TABLE drucker (
  id              TEXT PRIMARY KEY,               -- z. B. p2s-1 (klein, a-z0-9-)
  name            TEXT NOT NULL,
  modell          TEXT NOT NULL,                  -- P2S | A1 | A2L | ENDER5MAX | …
  adapter         TEXT NOT NULL,                  -- bambu | moonraker | sim | manuell
  host            TEXT,                           -- IP im LAN
  seriennummer    TEXT,
  kamera          TEXT NOT NULL DEFAULT 'keine',  -- rtsps | bambu6000 | url | sim | keine
  kamera_url      TEXT,                           -- nur bei kamera='url'
  printflow       INTEGER NOT NULL DEFAULT 0,     -- 1 = PrintFlow3D-Plattenwechsler (kein „Platte abnehmen")
  bekannt_hinweis TEXT,                           -- gesetzt → offline/Fehler grau statt rot
  aktiv           INTEGER NOT NULL DEFAULT 1,
  sortierung      INTEGER NOT NULL DEFAULT 0
);

-- Letzter bekannter Zustand (für Abgleich nach Neustart der App)
CREATE TABLE zustand_letzt (
  drucker_id  TEXT PRIMARY KEY REFERENCES drucker(id),
  roh_json    TEXT,
  norm_json   TEXT,
  zeit        INTEGER
);

-- Statusverlauf in Intervallen (für Auslastung)
CREATE TABLE status_intervall (
  id          INTEGER PRIMARY KEY,
  drucker_id  TEXT NOT NULL REFERENCES drucker(id),
  status      TEXT NOT NULL,
  von         INTEGER NOT NULL,
  bis         INTEGER                               -- NULL = läuft noch
);
CREATE INDEX status_intervall_drucker ON status_intervall(drucker_id, von);

-- Ereignisse: HMS-Fehler, online/offline, Hinweise
CREATE TABLE ereignis (
  id          INTEGER PRIMARY KEY,
  drucker_id  TEXT REFERENCES drucker(id),
  zeit        INTEGER NOT NULL,
  art         TEXT NOT NULL,                        -- fehler | online | offline | hinweis | ausgehend
  code        TEXT,
  text        TEXT,
  job_id      INTEGER
);
CREATE INDEX ereignis_drucker_zeit ON ereignis(drucker_id, zeit);

-- ---------- Katalog ----------
CREATE TABLE material (
  code        TEXT PRIMARY KEY,                     -- PETG, PLA, PETG-CF …
  dichte      REAL NOT NULL DEFAULT 1.27,           -- g/cm³
  preis_kg    REAL,
  mindest_kg  REAL NOT NULL DEFAULT 0
);

-- Teil = was ein Drucker produziert
CREATE TABLE teil (
  id              INTEGER PRIMARY KEY,
  name            TEXT NOT NULL UNIQUE,
  lager_sku       TEXT,                             -- SKU, wenn das Teil einzeln verkauft wird
  material        TEXT,
  db_stueck       REAL,                             -- Deckungsbeitrag je Stück (€), für Rangfolge
  mindestbestand  INTEGER NOT NULL DEFAULT 0,
  aktiv           INTEGER NOT NULL DEFAULT 1
);

-- Artikel = was verkauft wird (SKU wie im Shop)
CREATE TABLE artikel (
  sku     TEXT PRIMARY KEY,
  titel   TEXT,
  aktiv   INTEGER NOT NULL DEFAULT 1
);

-- Stückliste: Artikel → Teile
CREATE TABLE artikel_teil (
  sku      TEXT NOT NULL REFERENCES artikel(sku),
  teil_id  INTEGER NOT NULL REFERENCES teil(id),
  menge    INTEGER NOT NULL,
  PRIMARY KEY (sku, teil_id)
);

-- Druckdatei = eine geslicte Platte (bzw. PrintFlow-Datei mit N Platten)
CREATE TABLE druckdatei (
  id              INTEGER PRIMARY KEY,
  name            TEXT NOT NULL,
  muster          TEXT NOT NULL,                    -- normalisierter Dateiname oder /regex/
  platten         INTEGER NOT NULL DEFAULT 1,       -- PrintFlow: Platten je Datei
  minuten_platte  INTEGER,
  gramm_platte    REAL,
  material        TEXT,
  modelle         TEXT,                             -- kommagetrennt, leer = alle
  werte_quelle    TEXT,                             -- produktmix | gemessen | manuell
  pfad            TEXT,
  aktiv           INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE druckdatei_teil (
  druckdatei_id  INTEGER NOT NULL REFERENCES druckdatei(id),
  teil_id        INTEGER NOT NULL REFERENCES teil(id),
  stueck_platte  INTEGER NOT NULL,
  PRIMARY KEY (druckdatei_id, teil_id)
);

-- ---------- Jobs / Protokoll ----------
CREATE TABLE job (
  id                INTEGER PRIMARY KEY,
  drucker_id        TEXT NOT NULL REFERENCES drucker(id),
  fingerabdruck     TEXT NOT NULL,
  fingerabdruck_art TEXT,                            -- stark | schwach | moonraker | manuell
  datei             TEXT,
  start             INTEGER,
  start_quelle      TEXT,                            -- beobachtet | drucker | geschaetzt | nachgetragen | manuell
  ende              INTEGER,
  ende_quelle       TEXT,
  ergebnis          TEXT NOT NULL DEFAULT 'laeuft',  -- laeuft | fertig | fehlgeschlagen | abgebrochen | unbekannt
  fehlercode        TEXT,
  prozent_max       INTEGER,
  schleifen_erkannt INTEGER NOT NULL DEFAULT 0,
  druckdatei_id     INTEGER REFERENCES druckdatei(id),
  platten_ist       INTEGER,
  platten_quelle    TEXT,                            -- datei | schaetzung | manuell
  gramm_ist         REAL,
  gramm_quelle      TEXT,                            -- katalog | drucker | manuell
  slots_json        TEXT,                            -- Slot-Stand beim Start (für Spulenbuchung)
  auftrag_id        INTEGER,
  geprueft          INTEGER NOT NULL DEFAULT 1,      -- 0 = „bitte bestätigen"
  notiz             TEXT,
  UNIQUE (drucker_id, fingerabdruck)
);
CREATE UNIQUE INDEX job_ein_offener ON job(drucker_id) WHERE ergebnis = 'laeuft';
CREATE INDEX job_ende ON job(ende);

-- Lager: Bestand(teil) = Σ menge
CREATE TABLE lagerbuchung (
  id       INTEGER PRIMARY KEY,
  teil_id  INTEGER NOT NULL REFERENCES teil(id),
  zeit     INTEGER NOT NULL,
  menge    INTEGER NOT NULL,
  grund    TEXT NOT NULL,                            -- druck | korrektur | inventur | abgang
  job_id   INTEGER REFERENCES job(id),
  notiz    TEXT
);
CREATE UNIQUE INDEX lager_job ON lagerbuchung(job_id, teil_id) WHERE job_id IS NOT NULL;

-- ---------- Druckplan ----------
CREATE TABLE bedarf_manuell (
  sku       TEXT PRIMARY KEY,
  menge     INTEGER NOT NULL,
  geaendert INTEGER NOT NULL
);

CREATE TABLE druckauftrag (
  id             INTEGER PRIMARY KEY,
  druckdatei_id  INTEGER NOT NULL REFERENCES druckdatei(id),
  platten        INTEGER NOT NULL DEFAULT 1,
  status         TEXT NOT NULL DEFAULT 'geplant',   -- geplant | gestartet | fertig | verworfen
  drucker_id     TEXT REFERENCES drucker(id),
  job_id         INTEGER REFERENCES job(id),
  erstellt       INTEGER NOT NULL,
  gestartet      INTEGER,
  beendet        INTEGER
);

-- ---------- Filament ----------
CREATE TABLE spule (
  id          INTEGER PRIMARY KEY,
  material    TEXT NOT NULL,
  marke       TEXT,
  farbe       TEXT,
  farbe_hex   TEXT,
  netto_g     REAL NOT NULL,                         -- Filament-Nettogewicht beim Eingang
  tara_g      REAL,                                  -- Leerspule (zum Nachwiegen)
  rfid        TEXT UNIQUE,                           -- Bambu tray_uuid
  drucker_id  TEXT REFERENCES drucker(id),
  slot        TEXT,                                  -- A1..A4, B1.., ext
  status      TEXT NOT NULL DEFAULT 'aktiv',         -- aktiv | leer | archiv
  eingang     INTEGER,
  preis       REAL
);
CREATE UNIQUE INDEX spule_platz ON spule(drucker_id, slot) WHERE drucker_id IS NOT NULL AND status = 'aktiv';

-- Spule: Rest = netto_g + Σ gramm (Verbrauch negativ)
CREATE TABLE spulenbuchung (
  id        INTEGER PRIMARY KEY,
  spule_id  INTEGER NOT NULL REFERENCES spule(id),
  zeit      INTEGER NOT NULL,
  gramm     REAL NOT NULL,
  grund     TEXT NOT NULL,                           -- druck | wiegen | korrektur | wechsel
  job_id    INTEGER REFERENCES job(id)
);
CREATE UNIQUE INDEX spule_job ON spulenbuchung(job_id, spule_id) WHERE job_id IS NOT NULL;

-- ---------- Einstellungen ----------
CREATE TABLE einstellung (
  schluessel TEXT PRIMARY KEY,
  wert       TEXT
);
INSERT INTO einstellung (schluessel, wert) VALUES
  ('bedarfsquelle', 'manuell'),     -- manuell | csv | packstation (Bedarfsquelle HTTP)
  ('lagerquelle', 'lokal'),         -- lokal – nie zwei Bestände addieren
  ('betriebsstunden', '20');        -- Soll-Druckstunden je Drucker und Tag

INSERT INTO material (code, dichte, mindest_kg) VALUES
  ('PETG', 1.27, 10),
  ('PLA', 1.24, 2),
  ('PETG-CF', 1.30, 0);
