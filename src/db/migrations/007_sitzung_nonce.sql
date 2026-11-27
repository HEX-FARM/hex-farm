-- Sitzungen fest an den Passkey binden (Sicherheitsbefund v0.2):
-- SQLite vergibt gelöschte Passkey-IDs neu – ohne Zufallswert würde ein altes
-- Cookie für den neuen Passkey mit derselben ID wieder gelten. Abmelden erneuert
-- den Wert und beendet damit alle Sitzungen dieses Passkeys.
ALTER TABLE passkey ADD COLUMN sitzung_nonce TEXT;
UPDATE passkey SET sitzung_nonce = lower(hex(randomblob(16)));
-- Push-Abos gehören zu dem Passkey, mit dem sie angelegt wurden
ALTER TABLE push_abo ADD COLUMN passkey_id INTEGER;
