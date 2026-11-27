-- Restoration: who the relief came from.
--
-- Relief/Compensation Received records HOW MUCH a household got. It never
-- recorded WHO gave it, so the figure could not be attributed — a plan showing
-- 12,000 received could not distinguish state disaster relief from a local
-- collection, which is exactly the split ASRLM needs when deciding where the
-- remaining gap should be met from.
--
-- NULLable on purpose, and for two reasons:
--   1. Rows saved before this migration have no answer, and inventing one
--      ("Govt") would be a fabricated attribution.
--   2. It is conditional going forward — a household that received no relief
--      has no source to name. The API stores NULL there rather than forcing a
--      choice off a list with no "none" on it, the same way it already does
--      for an undamaged shed or pond.
--
-- VARCHAR(60) matches priority_need and scheme_linkage; the longest option
-- ("Society Group") is 13 characters.
--
-- Guarded so a re-run is a no-op. No CHARSET/COLLATE named: inherits the
-- database default like every other column here.

SET @sql := IF(
  (SELECT COUNT(*) FROM information_schema.columns
    WHERE table_schema = DATABASE() AND table_name = 'restorations'
      AND column_name = 'source_of_relief') = 0,
  'ALTER TABLE restorations
     ADD COLUMN source_of_relief VARCHAR(60) NULL AFTER relief_compensation_received',
  'DO 0');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;
