-- Push-Abos merken sich die Sitzung, in der sie angelegt wurden (0.10.1, Sicherheitsprüfung): Ist diese Sitzung
-- beendet (Passkey abgemeldet), markiert die Liste das Abo – ein mit einem gestohlenen Cookie angelegtes fällt so auf.
-- Zugestellt wird trotzdem weiter (Störungsmeldungen dürfen nie still verstummen). Bestehende Abos: NULL.
ALTER TABLE push_abo ADD COLUMN sitzung_nonce TEXT;
