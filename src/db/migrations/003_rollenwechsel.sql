-- Rollenwechsel während eines Drucks: die neue Rolle merkt sich ihre Vorgängerin,
-- damit der laufende Job erst den Rest der alten Rolle verbraucht (keine Doppelzählung).
ALTER TABLE spule ADD COLUMN vorgaenger_id INTEGER REFERENCES spule(id);
ALTER TABLE spule ADD COLUMN eingesetzt INTEGER;
-- Rohstand aus der Zeit vor dem Zugangscode-Filter verwerfen (Sicherheitsbefund S8)
UPDATE zustand_letzt SET roh_json = NULL;
