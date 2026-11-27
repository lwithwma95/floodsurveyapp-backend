-- Restoration form: A/B trimmed down to the fields ASRLM actually wants
-- mandatory, C reduced to shed condition + repair cost only, D swaps a cost
-- figure for a quantity, and E/F (Economic Summary, Support & Priority) are
-- retired from the form entirely.
--
-- WHAT CHANGED AND WHY
--
-- 1. Fourteen columns that were NOT NULL become NULLable. Each was mandatory
--    only because the form asked for it unconditionally; the form no longer
--    does, so a blank has to be storable as NULL rather than forced to some
--    placeholder. This is the same reasoning migration 029 already applied to
--    the shed/pond fields — NULL means "not asked", not "answered with zero".
--
--    A. Household Identification: bpl_status, family_size, working_adults,
--       flood_inundation_depth_ft, flood_duration_days.
--    B. Agriculture & Rabi: irrigation_source_functional,
--       standing_crop_lost_type, standing_crop_lost_area_bigha,
--       land_reclamation_cost, rabi_input_cost.
--    E/F, retired outright: relief_compensation_received,
--       shg_savings_available, priority_need, remarks.
--
--    primary_occupation, total_landholding_bigha, cultivable_land_bigha,
--    land_damage_type, seed_stock_available, proposed_rabi_area_bigha,
--    pond_damage_type stay NOT NULL — the form still asks for these.
--
-- 2. Five new columns, one per Rabi crop slot: how much of that crop, in
--    grams. Asked only when that slot actually holds a crop (not blank, not
--    "N/A") and only when seed is required at all — see (3). NULLable for the
--    same reason as everything else conditional here.
--
-- 3. seed_stock_available is UNCHANGED as a column — same name, same 'Yes'/
--    'No' values — because the underlying question ("does this household need
--    seed") did not change, only its on-screen label (now "Seed Required") and
--    what answering it unlocks (the Rabi crop selects, which the form now
--    disables until this is 'Yes'). Renaming the column would be a bigger,
--    riskier migration for no behavioural gain, and every existing reader
--    (export, admin view, reports) keeps working unchanged.
--
-- 4. Two new columns replace a cost figure with a quantity: fishery
--    restocking is now recorded as how much fish (fishery_restocking_qty) in
--    which unit (fishery_restocking_unit, 'Unit' or 'Kg') rather than as a
--    rupee estimate. fish_stock_lost_kg and fishery_restocking_cost are NOT
--    dropped — old rows keep whatever was recorded under the previous form —
--    but the API stops asking for them, so every plan saved from now on
--    carries NULL there. Same treatment for restocking_requirement_no,
--    restocking_cost and the five livestock_intended_* columns: Livestock
--    section C now asks only Shed/Shelter Damage and Shed Repair Cost, so
--    those columns are retired the same way, kept for history, never written
--    to again.
--
-- Guarded so a re-run is a no-op. No CHARSET/COLLATE named: inherits the
-- database default like every other column here. The NOT NULL relaxations are
-- unguarded MODIFYs, same as migration 029 — MODIFY to a shape a column
-- already has is a no-op in MySQL, and this table holds at most a few hundred
-- rows.

SET @sql := IF(
  (SELECT COUNT(*) FROM information_schema.columns
    WHERE table_schema = DATABASE() AND table_name = 'restorations'
      AND column_name = 'proposed_rabi_crop_1_qty_gram') = 0,
  'ALTER TABLE restorations
     ADD COLUMN proposed_rabi_crop_1_qty_gram DECIMAL(12,2) NULL AFTER proposed_rabi_crop_1,
     ADD COLUMN proposed_rabi_crop_2_qty_gram DECIMAL(12,2) NULL AFTER proposed_rabi_crop_2,
     ADD COLUMN proposed_rabi_crop_3_qty_gram DECIMAL(12,2) NULL AFTER proposed_rabi_crop_3,
     ADD COLUMN proposed_rabi_crop_4_qty_gram DECIMAL(12,2) NULL AFTER proposed_rabi_crop_4,
     ADD COLUMN proposed_rabi_crop_5_qty_gram DECIMAL(12,2) NULL AFTER proposed_rabi_crop_5',
  'DO 0');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql := IF(
  (SELECT COUNT(*) FROM information_schema.columns
    WHERE table_schema = DATABASE() AND table_name = 'restorations'
      AND column_name = 'fishery_restocking_unit') = 0,
  'ALTER TABLE restorations
     ADD COLUMN fishery_restocking_unit VARCHAR(10)   NULL AFTER fishery_restocking_cost,
     ADD COLUMN fishery_restocking_qty  DECIMAL(12,2) NULL AFTER fishery_restocking_unit',
  'DO 0');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

ALTER TABLE restorations
  MODIFY COLUMN bpl_status                     VARCHAR(3)    NULL,
  MODIFY COLUMN family_size                    INT           NULL,
  MODIFY COLUMN working_adults                 INT           NULL,
  MODIFY COLUMN flood_inundation_depth_ft       DECIMAL(10,2) NULL,
  MODIFY COLUMN flood_duration_days             INT           NULL,
  MODIFY COLUMN irrigation_source_functional   VARCHAR(10)   NULL,
  MODIFY COLUMN standing_crop_lost_type        VARCHAR(160)  NULL,
  MODIFY COLUMN standing_crop_lost_area_bigha  DECIMAL(10,2) NULL,
  MODIFY COLUMN land_reclamation_cost          DECIMAL(14,2) NULL,
  MODIFY COLUMN rabi_input_cost                DECIMAL(14,2) NULL,
  MODIFY COLUMN relief_compensation_received   DECIMAL(14,2) NULL,
  MODIFY COLUMN shg_savings_available          DECIMAL(14,2) NULL,
  MODIFY COLUMN priority_need                  VARCHAR(60)   NULL,
  MODIFY COLUMN remarks                        VARCHAR(500)  NULL;
