-- Startwerte je Farm (0.10.0, src/vorgaben.js): Material, Marke, Farbe und Netto der Rollen im Wareneingang,
-- Material für Drucker ohne Rolle, Filament-Lieferzeit und Mindestmengen. Unter Einstellungen › Betrieb änderbar.
-- Neue Installationen starten neutral: PLA, keine Marke und Farbe, 1000 g, 14 Tage, keine Mindestmengen.
-- Datenbanken von vor 0.10 übernehmen, was ihre Rollen am häufigsten haben (Material, Marke, Farbe, Netto), sonst
-- die Werte, die bis 0.9 im Code standen (PETG, 5000 g, 98 Tage); ihre Mindestmengen bleiben.
-- temp.migration_start (src/db/index.js): Stand vor diesem Lauf – 0 = die Datenbank ist eben erst entstanden.
-- INSERT OR IGNORE: schon gespeicherte Werte (z. B. lieferzeit_tage aus den Einstellungen) bleiben.
INSERT OR IGNORE INTO einstellung (schluessel, wert)
  SELECT 'filament_material', CASE WHEN (SELECT stand FROM temp.migration_start) > 0
    THEN COALESCE((SELECT UPPER(material) FROM spule WHERE TRIM(COALESCE(material, '')) <> '' GROUP BY UPPER(material) ORDER BY COUNT(*) DESC, MIN(id) LIMIT 1), 'PETG')
    ELSE 'PLA' END;
INSERT OR IGNORE INTO einstellung (schluessel, wert)
  SELECT 'filament_marke', CASE WHEN (SELECT stand FROM temp.migration_start) > 0
    THEN COALESCE((SELECT marke FROM spule WHERE TRIM(COALESCE(marke, '')) <> '' GROUP BY marke ORDER BY COUNT(*) DESC, MIN(id) LIMIT 1), '')
    ELSE '' END;
INSERT OR IGNORE INTO einstellung (schluessel, wert)
  SELECT 'filament_farbe', CASE WHEN (SELECT stand FROM temp.migration_start) > 0
    THEN COALESCE((SELECT farbe FROM spule WHERE TRIM(COALESCE(farbe, '')) <> '' GROUP BY farbe ORDER BY COUNT(*) DESC, MIN(id) LIMIT 1), '')
    ELSE '' END;
INSERT OR IGNORE INTO einstellung (schluessel, wert)
  SELECT 'filament_netto_g', CASE WHEN (SELECT stand FROM temp.migration_start) > 0
    THEN COALESCE((SELECT CAST(netto_g AS INTEGER) FROM spule WHERE netto_g > 0 GROUP BY CAST(netto_g AS INTEGER) ORDER BY COUNT(*) DESC, MIN(id) LIMIT 1), 5000)
    ELSE 1000 END;
INSERT OR IGNORE INTO einstellung (schluessel, wert)
  SELECT 'lieferzeit_tage', CASE WHEN (SELECT stand FROM temp.migration_start) > 0 THEN '98' ELSE '14' END;
-- neue Datenbank: keine Mindestmengen vorgeben (bestehende behalten ihre)
UPDATE material SET mindest_kg = 0 WHERE (SELECT stand FROM temp.migration_start) = 0;
