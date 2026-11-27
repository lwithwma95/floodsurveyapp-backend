-- Restoration form, second pass: nine fields migration 032 made optional are
-- now dropped outright, at the user's explicit confirmation that existing data
-- in them may be permanently destroyed.
--
-- A. Household Identification: bpl_status, family_size,
--    flood_inundation_depth_ft, flood_duration_days.
-- B. Agriculture & Rabi: irrigation_source_functional, standing_crop_lost_type,
--    standing_crop_lost_area_bigha, land_reclamation_cost, rabi_input_cost.
--
-- working_adults is NOT included — the user's removal list named the other
-- four A. fields but left this one out, so it stays on the form (optional).
--
-- Unlike every other "retirement" in this feature (livestock restocking,
-- fish_stock_lost_kg, fishery_restocking_cost), which kept the column and
-- just stopped writing to it, these are genuinely DROPped: confirmed with the
-- user, who chose this over keeping the columns inert, aware that the four
-- rows already in the dev restorations table carry data in every one of these
-- columns and that data is gone once this runs.
--
-- Guarded per-column so a re-run, or running against a database at a
-- different point in this history, is a no-op either way.

SET @sql := IF(
  (SELECT COUNT(*) FROM information_schema.columns
    WHERE table_schema = DATABASE() AND table_name = 'restorations'
      AND column_name = 'bpl_status') > 0,
  'ALTER TABLE restorations DROP COLUMN bpl_status', 'DO 0');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql := IF(
  (SELECT COUNT(*) FROM information_schema.columns
    WHERE table_schema = DATABASE() AND table_name = 'restorations'
      AND column_name = 'family_size') > 0,
  'ALTER TABLE restorations DROP COLUMN family_size', 'DO 0');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql := IF(
  (SELECT COUNT(*) FROM information_schema.columns
    WHERE table_schema = DATABASE() AND table_name = 'restorations'
      AND column_name = 'flood_inundation_depth_ft') > 0,
  'ALTER TABLE restorations DROP COLUMN flood_inundation_depth_ft', 'DO 0');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql := IF(
  (SELECT COUNT(*) FROM information_schema.columns
    WHERE table_schema = DATABASE() AND table_name = 'restorations'
      AND column_name = 'flood_duration_days') > 0,
  'ALTER TABLE restorations DROP COLUMN flood_duration_days', 'DO 0');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql := IF(
  (SELECT COUNT(*) FROM information_schema.columns
    WHERE table_schema = DATABASE() AND table_name = 'restorations'
      AND column_name = 'irrigation_source_functional') > 0,
  'ALTER TABLE restorations DROP COLUMN irrigation_source_functional', 'DO 0');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql := IF(
  (SELECT COUNT(*) FROM information_schema.columns
    WHERE table_schema = DATABASE() AND table_name = 'restorations'
      AND column_name = 'standing_crop_lost_type') > 0,
  'ALTER TABLE restorations DROP COLUMN standing_crop_lost_type', 'DO 0');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql := IF(
  (SELECT COUNT(*) FROM information_schema.columns
    WHERE table_schema = DATABASE() AND table_name = 'restorations'
      AND column_name = 'standing_crop_lost_area_bigha') > 0,
  'ALTER TABLE restorations DROP COLUMN standing_crop_lost_area_bigha', 'DO 0');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql := IF(
  (SELECT COUNT(*) FROM information_schema.columns
    WHERE table_schema = DATABASE() AND table_name = 'restorations'
      AND column_name = 'land_reclamation_cost') > 0,
  'ALTER TABLE restorations DROP COLUMN land_reclamation_cost', 'DO 0');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql := IF(
  (SELECT COUNT(*) FROM information_schema.columns
    WHERE table_schema = DATABASE() AND table_name = 'restorations'
      AND column_name = 'rabi_input_cost') > 0,
  'ALTER TABLE restorations DROP COLUMN rabi_input_cost', 'DO 0');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;
