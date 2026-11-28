// Server für Tests starten – wie src/server.js, aber ohne feste Lauschadresse (HOST '' = alle Adressen, wie bis 0.9).
// Grund: Mit fester Adresse (Vorgabe seit 0.10: 127.0.0.1) bindet Node den Port erst asynchron – die Tests lesen
// server.address().port aber gleich nach starten(). Ein Test, der die Adresse prüft, übergibt HOST selbst.
const server = require('../../src/server');

// Sprache: Deutsch wie die übrigen Tests (test/helfer/deutsch.js), außer ein Test übergibt UI_LANGUAGE selbst.
const starten = (uebersteuern = {}) => server.starten({ HOST: '', UI_LANGUAGE: 'de', ...uebersteuern });

module.exports = { starten };
