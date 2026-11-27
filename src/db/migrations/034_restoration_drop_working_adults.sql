-- Restoration form, third pass: Working Adults is dropped from A. Household
-- Identification. It was the one field from the original A. optional list
-- that migration 033 kept; the user has now asked for it removed too, the
-- same way as the other nine (column dropped outright, not just left unused).
--
-- The dev restorations table is empty at the time this was written, so there
-- is no data to lose here.
--
-- Guarded so a re-run, or running against a database at a different point in
-- this history, is a no-op.

SET @sql := IF(
  (SELECT COUNT(*) FROM information_schema.columns
    WHERE table_schema = DATABASE() AND table_name = 'restorations'
      AND column_name = 'working_adults') > 0,
  'ALTER TABLE restorations DROP COLUMN working_adults', 'DO 0');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;
