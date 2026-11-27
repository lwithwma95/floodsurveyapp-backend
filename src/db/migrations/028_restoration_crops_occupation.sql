-- Restoration: up to four proposed Rabi crops per household.
--
-- The form previously offered one crop, but the source workbook's own sample
-- row is a combination ("Mustard + Winter Vegetables"), so one pick could not
-- represent a real plan. Four slots is the agreed ceiling.
--
-- `proposed_rabi_crop` is KEPT and now holds the combined value the slots add
-- up to, joined with " + " and written by the API — never by the client. That
-- keeps every existing reader (exports, reports, the audit sheet) working
-- unchanged while the individual picks stay queryable on their own.
--
-- Slot 1 is mandatory; 2-4 are optional, so they are NULLable while
-- `proposed_rabi_crop` stays NOT NULL.
--
-- Guarded so a re-run is a no-op. No CHARSET/COLLATE is named anywhere: these
-- columns inherit the database default, which is what every other column here
-- already does.
--
-- The table holds 0 rows at the time of writing, so no backfill is needed.

SET @sql := IF(
  (SELECT COUNT(*) FROM information_schema.columns
    WHERE table_schema = DATABASE() AND table_name = 'restorations'
      AND column_name = 'proposed_rabi_crop_1') = 0,
  'ALTER TABLE restorations
     ADD COLUMN proposed_rabi_crop_1 VARCHAR(120) NULL AFTER proposed_rabi_crop,
     ADD COLUMN proposed_rabi_crop_2 VARCHAR(120) NULL AFTER proposed_rabi_crop_1,
     ADD COLUMN proposed_rabi_crop_3 VARCHAR(120) NULL AFTER proposed_rabi_crop_2,
     ADD COLUMN proposed_rabi_crop_4 VARCHAR(120) NULL AFTER proposed_rabi_crop_3',
  'DO 0');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- Backfill slot 1 from any single-crop plan saved before this migration, so the
-- combined column and the slots agree for every existing row.
UPDATE restorations
   SET proposed_rabi_crop_1 = proposed_rabi_crop
 WHERE proposed_rabi_crop_1 IS NULL
   AND proposed_rabi_crop IS NOT NULL
   AND proposed_rabi_crop <> '';
