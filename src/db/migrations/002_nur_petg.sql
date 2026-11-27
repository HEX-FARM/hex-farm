-- Datenbanken von vor 0.10: Vorgaben für einen reinen PETG-Betrieb (Migration 013 macht sie für neue neutral).
-- PLA/PETG-CF sollen keine „keine Rolle erfasst"-Warnung auslösen.
UPDATE material SET mindest_kg = 0 WHERE code IN ('PLA', 'PETG-CF');
