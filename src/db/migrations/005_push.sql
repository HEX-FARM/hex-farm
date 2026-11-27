-- Web Push (Teil 3): Abos je Gerät, Sperre gegen doppelte Meldungen, Protokoll.
-- endpoint/p256dh/auth kommen vom Browser; p256dh/auth sind die öffentlichen
-- Schlüssel des Geräts (keine Geheimnisse des Servers). VAPID_PRIVAT steht nur in der .env.
CREATE TABLE push_abo (
  id             INTEGER PRIMARY KEY,
  endpoint       TEXT NOT NULL UNIQUE,
  p256dh         TEXT NOT NULL,
  auth           TEXT NOT NULL,
  geraet         TEXT,
  vapid_k        TEXT,                        -- öffentlicher VAPID-Schlüssel beim Abonnieren
  erstellt       INTEGER NOT NULL,
  zuletzt_ok     INTEGER,
  letzter_fehler TEXT,
  fehler_anzahl  INTEGER NOT NULL DEFAULT 0,
  aktiv          INTEGER NOT NULL DEFAULT 1
);

-- schluessel = <drucker>:<anlass> bzw. rolle:<id> / nachbestellen:<material>
CREATE TABLE push_gesendet (
  schluessel TEXT PRIMARY KEY,
  zeit       INTEGER NOT NULL
);

CREATE TABLE push_meldung (
  id         INTEGER PRIMARY KEY,
  zeit       INTEGER NOT NULL,
  kategorie  TEXT NOT NULL,
  drucker_id TEXT,
  titel      TEXT NOT NULL,
  text       TEXT,
  dringend   INTEGER NOT NULL DEFAULT 0,
  status     TEXT NOT NULL,                  -- gesendet | test | aus | ruhezeit | grenze | keine_abos | fehler
  empfaenger INTEGER NOT NULL DEFAULT 0      -- Geräte, die angenommen haben
);
CREATE INDEX push_meldung_zeit ON push_meldung(zeit);
