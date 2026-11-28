// Vorab geladen von „npm test" (node --require): Die Tests prüfen die deutsche Oberfläche Wort für Wort – so bleibt
// die deutsche Fassung beim Übersetzen gleich (src/sprache). Englische Tests setzen die Sprache selbst.
// Einzelne Datei: node --test --require ./test/helfer/deutsch.js test/<name>.test.js
require('../../src/sprache').setzen('de');
