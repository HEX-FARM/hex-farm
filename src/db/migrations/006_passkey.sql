-- Passkey-Anmeldung (Teil 4). Nur öffentliche Schlüssel (JWK), keine Geheimnisse.
CREATE TABLE passkey (
  id             INTEGER PRIMARY KEY,
  credential_id  TEXT NOT NULL UNIQUE,       -- base64url
  public_key_jwk TEXT NOT NULL,              -- {"kty":"EC","crv":"P-256","x":…,"y":…}
  sign_count     INTEGER NOT NULL DEFAULT 0,
  name           TEXT NOT NULL,
  created        INTEGER NOT NULL,
  last_used      INTEGER,
  transports     TEXT                        -- JSON-Liste, z. B. ["internal","hybrid"]
);

-- Notfall-Code (tools/zugang-notfall.js): nur als SHA-256, 15 min, einmalig
CREATE TABLE notfall_code (
  id          INTEGER PRIMARY KEY,
  hash        TEXT NOT NULL UNIQUE,
  erstellt    INTEGER NOT NULL,
  gueltig_bis INTEGER NOT NULL,
  benutzt     INTEGER
);
