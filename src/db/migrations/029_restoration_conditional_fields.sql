-- Restoration: a fifth Rabi crop slot, per-animal restocking intent, and the
-- fields that are now conditional rather than always-required.
--
-- WHAT CHANGED AND WHY
--
-- 1. proposed_rabi_crop_5 — a fifth slot. Every slot is answered explicitly
--    now, with "N/A" as a valid answer, so a plan records a deliberate decision
--    for each rather than leaving blanks that could mean either "none" or
--    "not asked".
--
-- 2. livestock_intended_* — how many of each animal the household intends to
--    restock. The survey records what was LOST per animal; the plan needs what
--    is intended per animal, and only for the animals that were actually lost.
--    NULL means the survey showed no loss of that kind, so it was never asked.
--
-- 3. Columns relaxed to NULL. These were NOT NULL when every field on the form
--    was mandatory. They are now conditional:
--      shed_*/restocking_*   - only asked when the household lost livestock
--      fish_*/pond_repair_*/ - only asked when Pond Damage Type is not "None"
--      fishery_restocking_cost
--      scheme_linkage        - no longer collected at all
--    Making them NULLable lets "not applicable" be stored as absence rather
--    than as a 0 that would be indistinguishable from a real zero.
--
-- scheme_linkage is KEPT rather than dropped: the column costs nothing, and
-- dropping it would discard the field's history if it is ever reinstated.
--
-- estimated_agri_loss stays NOT NULL — it is still always written, but now
-- derived from surveys.agriculture_total_loss_amount instead of typed in.
--
-- Guarded so a re-run is a no-op. No CHARSET/COLLATE named: these inherit the
-- database default like every other column here.

SET @sql := IF(
  (SELECT COUNT(*) FROM information_schema.columns
    WHERE table_schema = DATABASE() AND table_name = 'restorations'
      AND column_name = 'proposed_rabi_crop_5') = 0,
  'ALTER TABLE restorations
     ADD COLUMN proposed_rabi_crop_5 VARCHAR(120) NULL AFTER proposed_rabi_crop_4',
  'DO 0');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql := IF(
  (SELECT COUNT(*) FROM information_schema.columns
    WHERE table_schema = DATABASE() AND table_name = 'restorations'
      AND column_name = 'livestock_intended_cow') = 0,
  'ALTER TABLE restorations
     ADD COLUMN livestock_intended_cow              INT NULL AFTER shed_repair_cost,
     ADD COLUMN livestock_intended_pig              INT NULL AFTER livestock_intended_cow,
     ADD COLUMN livestock_intended_goat             INT NULL AFTER livestock_intended_pig,
     ADD COLUMN livestock_intended_backyard_chicken INT NULL AFTER livestock_intended_goat,
     ADD COLUMN livestock_intended_broiler          INT NULL AFTER livestock_intended_backyard_chicken',
  'DO 0');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

ALTER TABLE restorations
  MODIFY COLUMN shed_shelter_damage      VARCHAR(30)    NULL,
  MODIFY COLUMN shed_repair_cost         DECIMAL(14,2)  NULL,
  MODIFY COLUMN restocking_requirement_no INT           NULL,
  MODIFY COLUMN restocking_cost          DECIMAL(14,2)  NULL,
  MODIFY COLUMN fish_stock_lost_kg       DECIMAL(12,2)  NULL,
  MODIFY COLUMN pond_repair_cost         DECIMAL(14,2)  NULL,
  MODIFY COLUMN fishery_restocking_cost  DECIMAL(14,2)  NULL,
  MODIFY COLUMN scheme_linkage           VARCHAR(60)    NULL;
