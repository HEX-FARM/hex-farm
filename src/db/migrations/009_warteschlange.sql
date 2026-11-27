-- Warteschlange (0.7.0): Reihenfolge der geplanten Druckaufträge und optional ein fester Drucker.
-- reihenfolge: kleiner = früher dran; NULL = hinten (dann nach erstellt). Bisher galt allein erstellt –
-- die bestehenden geplanten Aufträge behalten diese Reihenfolge (id wächst mit erstellt).
-- drucker_ziel: nur dieser Drucker darf den Auftrag drucken (NULL = jeder passende).
-- verknuepfung: wie der Auftrag an seinen Druck kam – NULL von Hand oder mit passender Druckdatei,
-- 'warteschlange' automatisch beim Druckstart, 'geraten' ohne bekannte Druckdatei. Die beiden letzten
-- folgen der Druckdatei: passt sie später nicht (Name kam nach, Druckdatei korrigiert), geht der
-- Auftrag zurück in die Warteschlange.
ALTER TABLE druckauftrag ADD COLUMN reihenfolge INTEGER;
ALTER TABLE druckauftrag ADD COLUMN drucker_ziel TEXT REFERENCES drucker(id);
ALTER TABLE druckauftrag ADD COLUMN verknuepfung TEXT;
UPDATE druckauftrag SET reihenfolge = id WHERE status = 'geplant';
CREATE INDEX druckauftrag_status ON druckauftrag(status, reihenfolge);
