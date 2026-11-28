-- Sprache der Oberfläche (0.11.0, src/sprache): en | de. Unter Settings → Appearance änderbar; UI_LANGUAGE in der .env hat Vorrang.
-- Neue Installationen starten englisch. Datenbanken von vor 0.11 bleiben deutsch – wie bisher.
-- temp.migration_start (src/db/index.js): Stand vor diesem Lauf – 0 = die Datenbank ist eben erst entstanden.
INSERT OR IGNORE INTO einstellung (schluessel, wert)
  SELECT 'sprache', CASE WHEN (SELECT stand FROM temp.migration_start) > 0 THEN 'de' ELSE 'en' END;
-- Neue Datenbank: die mitgelieferten Wartungsaufgaben (010, 012) beim ersten Start einmal in die Sprache der
-- Oberfläche bringen (src/wartung/vorgaben.js) – danach sind es Daten des Nutzers und bleiben, wie sie sind.
INSERT OR IGNORE INTO einstellung (schluessel, wert)
  SELECT 'vorgaben_uebersetzen', '1' WHERE (SELECT stand FROM temp.migration_start) = 0;
