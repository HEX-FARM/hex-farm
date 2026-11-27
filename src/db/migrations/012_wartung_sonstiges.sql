-- Wartungsbuch (0.8.2): Aufgaben ohne Intervall stehen nur im Verlauf und werden nie fällig – für Reparaturen und
-- Tausch außer der Reihe. „Sonstiges" als Vorgabe; was genau gemacht wurde, steht in der Notiz des Eintrags.
INSERT INTO wartung_aufgabe (name, intervall_h, intervall_t, verschleiss, anleitung, sortierung)
  VALUES ('Sonstiges', NULL, NULL, 0, 'Reparatur oder Tausch außer der Reihe – was genau, in die Notiz schreiben.', 1000);
