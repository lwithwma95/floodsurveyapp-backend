-- Proposed Rabi Crop quantity: gram -> kg (SI unit).
--
-- The cadre still TYPES the quantity in grams — that is the natural unit for
-- a seed packet — but what gets stored (and exported) is now the kilogram
-- equivalent, matching every other weight figure in the system. The form
-- shows both: the gram input the cadre types into, and a read-only Kg column
-- beside it computed live (gram / 1000) — the same number this migration
-- computes for whatever was already saved.
--
-- Each of the five columns is renamed AND its stored value divided by 1000,
-- as one guarded unit: the guard checks the NEW name is absent (migration not
-- yet run), then both the rename and the UPDATE fire off that same check —
-- checking the OLD name instead would pass for the rename but then read false
-- for the UPDATE right after the rename made the old name disappear, running
-- the rename without ever converting the data.
--
-- Column type is unchanged (DECIMAL(12,2)): every value seen in the dev table
-- (5000, 20000, 3000, 10000, 50000, 1000 grams) is a multiple of 100g, so 2
-- decimal places of kg (10g precision) loses nothing real. A gram figure
-- entered to single-gram precision would round in the third decimal place —
-- not a realistic input for a Rabi seed quantity, and not worth widening the
-- column for.

SET @needs_1 := (SELECT COUNT(*) FROM information_schema.columns
  WHERE table_schema = DATABASE() AND table_name = 'restorations'
    AND column_name = 'proposed_rabi_crop_1_qty_kg') = 0;
SET @sql := IF(@needs_1,
  'ALTER TABLE restorations CHANGE COLUMN proposed_rabi_crop_1_qty_gram proposed_rabi_crop_1_qty_kg DECIMAL(12,2) NULL',
  'DO 0');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;
SET @sql := IF(@needs_1,
  'UPDATE restorations SET proposed_rabi_crop_1_qty_kg = proposed_rabi_crop_1_qty_kg / 1000 WHERE proposed_rabi_crop_1_qty_kg IS NOT NULL',
  'DO 0');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @needs_2 := (SELECT COUNT(*) FROM information_schema.columns
  WHERE table_schema = DATABASE() AND table_name = 'restorations'
    AND column_name = 'proposed_rabi_crop_2_qty_kg') = 0;
SET @sql := IF(@needs_2,
  'ALTER TABLE restorations CHANGE COLUMN proposed_rabi_crop_2_qty_gram proposed_rabi_crop_2_qty_kg DECIMAL(12,2) NULL',
  'DO 0');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;
SET @sql := IF(@needs_2,
  'UPDATE restorations SET proposed_rabi_crop_2_qty_kg = proposed_rabi_crop_2_qty_kg / 1000 WHERE proposed_rabi_crop_2_qty_kg IS NOT NULL',
  'DO 0');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @needs_3 := (SELECT COUNT(*) FROM information_schema.columns
  WHERE table_schema = DATABASE() AND table_name = 'restorations'
    AND column_name = 'proposed_rabi_crop_3_qty_kg') = 0;
SET @sql := IF(@needs_3,
  'ALTER TABLE restorations CHANGE COLUMN proposed_rabi_crop_3_qty_gram proposed_rabi_crop_3_qty_kg DECIMAL(12,2) NULL',
  'DO 0');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;
SET @sql := IF(@needs_3,
  'UPDATE restorations SET proposed_rabi_crop_3_qty_kg = proposed_rabi_crop_3_qty_kg / 1000 WHERE proposed_rabi_crop_3_qty_kg IS NOT NULL',
  'DO 0');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @needs_4 := (SELECT COUNT(*) FROM information_schema.columns
  WHERE table_schema = DATABASE() AND table_name = 'restorations'
    AND column_name = 'proposed_rabi_crop_4_qty_kg') = 0;
SET @sql := IF(@needs_4,
  'ALTER TABLE restorations CHANGE COLUMN proposed_rabi_crop_4_qty_gram proposed_rabi_crop_4_qty_kg DECIMAL(12,2) NULL',
  'DO 0');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;
SET @sql := IF(@needs_4,
  'UPDATE restorations SET proposed_rabi_crop_4_qty_kg = proposed_rabi_crop_4_qty_kg / 1000 WHERE proposed_rabi_crop_4_qty_kg IS NOT NULL',
  'DO 0');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @needs_5 := (SELECT COUNT(*) FROM information_schema.columns
  WHERE table_schema = DATABASE() AND table_name = 'restorations'
    AND column_name = 'proposed_rabi_crop_5_qty_kg') = 0;
SET @sql := IF(@needs_5,
  'ALTER TABLE restorations CHANGE COLUMN proposed_rabi_crop_5_qty_gram proposed_rabi_crop_5_qty_kg DECIMAL(12,2) NULL',
  'DO 0');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;
SET @sql := IF(@needs_5,
  'UPDATE restorations SET proposed_rabi_crop_5_qty_kg = proposed_rabi_crop_5_qty_kg / 1000 WHERE proposed_rabi_crop_5_qty_kg IS NOT NULL',
  'DO 0');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;
