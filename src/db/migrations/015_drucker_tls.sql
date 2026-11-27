-- Zertifikate der Drucker (0.10.1, Sicherheitsprüfung): beim ersten Verbinden gemerkt, danach vor jedem Senden
-- des Zugangscodes geprüft (src/drucker/tlsPin.js). abweichung = zuletzt gesehenes anderes Zertifikat, bis es
-- unter Einstellungen › Drucker angenommen wird.
CREATE TABLE drucker_tls (
  drucker_id      TEXT NOT NULL,
  dienst          TEXT NOT NULL,                    -- mqtt | kamera6000 | rtsps
  sha256          TEXT NOT NULL,
  erstmals        INTEGER NOT NULL,
  abweichung      TEXT,
  abweichung_zeit INTEGER,
  PRIMARY KEY (drucker_id, dienst)
);
