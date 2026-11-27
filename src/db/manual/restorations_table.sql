-- =============================================================================
--  restorations — full table, indexes and all, for MANUAL migration on the
--  production database.
-- =============================================================================
--
--  WHAT THIS IS
--  ------------
--  The whole restorations table as the application expects it today: every
--  column from migrations 027 through 030, and all eight secondary indexes. Run it by
--  hand (mysql client, Workbench, RDS console) on the production database.
--
--  It is the manual alternative to `npm run migrate`. You do not need both --
--  but running both is harmless, see IDEMPOTENCY below.
--
--
--  SAFE TO RUN ON A DATABASE IN ANY OF THESE STATES
--  ------------------------------------------------
--    no restorations table at all   -> creates it complete
--    table at the 027 or 028 shape  -> adds the missing columns, relaxes the
--                                      NULLability, adds any missing index
--    table already current          -> does nothing
--
--  Every statement is guarded by an information_schema check, so a second run
--  is a no-op rather than an error. Nothing here drops a column or a table, and
--  nothing rewrites a row's data, so it cannot lose a plan that has already
--  been entered.
--
--
--  IDEMPOTENCY / interaction with the migration runner
--  ---------------------------------------------------
--  Running this file does NOT write to schema_migrations, so a later
--  `npm run migrate` will still consider 027-030 pending and run them. That is
--  safe: all four are themselves guarded and will find their work already done
--  and do nothing. Do NOT reach for `npm run migrate:baseline` to "tidy that
--  up" -- baseline marks pending files as applied WITHOUT running them, which
--  on a hand-migrated database silently skips anything genuinely outstanding.
--
--
--  CHARACTER SET
--  -------------
--  No CHARSET or COLLATE is named anywhere on purpose. Columns inherit the
--  database default, which is what every other table here does. Naming
--  utf8mb4_0900_ai_ci (the local server's default) would fail outright on a
--  MySQL 5.7 instance, where that collation does not exist.
--
--  Requires MySQL 5.7+ for the prepared-statement guards. The application's
--  own Priority Rank query uses a window function and needs MySQL 8.0+.
--
--
--  WHAT THE COLUMNS MEAN, where it is not obvious
--  ----------------------------------------------
--  Several columns are NULLable specifically so that "not applicable" can be
--  told apart from a real zero. A household whose shed is undamaged stores NULL
--  in shed_repair_cost, not 0 -- the same for the fishery fields when the pond
--  is undamaged, and for source_of_relief when no relief was received. Reports
--  that treat those as 0 will understate nothing, but reports that AVERAGE them
--  will be wrong if the NULLs are coalesced.
--
--  estimated_agri_loss, total_estimated_loss and loss_support_gap are computed
--  by the API on every save from the survey's own figures. They are stored so a
--  plan keeps the numbers it was approved with.
--
--  scheme_linkage is retained but no longer collected; it is left NULLable so
--  the field can be reinstated without a data migration.
-- =============================================================================


-- -----------------------------------------------------------------------------
-- 1. The table, for a database that has none.
--    Skipped entirely when restorations already exists; section 2 then brings
--    an older one up to date.
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS restorations (
  restoration_id INT NOT NULL AUTO_INCREMENT,
  member_code    VARCHAR(20) NOT NULL,
  survey_id      INT         NULL,

  -- Geography, copied from the member when the plan is saved, so an export
  -- cannot drift from the geography the plan was filed under.
  district_id    VARCHAR(10) NULL,
  block_id       VARCHAR(10) NULL,
  panchayat_id   VARCHAR(10) NULL,
  village_id     VARCHAR(15) NULL,
  shg_code       VARCHAR(20) NULL,

  -- ---- A. Household identification
  bpl_status                VARCHAR(3)    NOT NULL,
  family_size               INT           NOT NULL,
  working_adults            INT           NOT NULL,
  primary_occupation        VARCHAR(120)  NOT NULL,
  total_landholding_bigha   DECIMAL(10,2) NOT NULL,
  flood_inundation_depth_ft DECIMAL(10,2) NOT NULL,
  flood_duration_days       INT           NOT NULL,

  -- ---- B. Agriculture & Rabi season planning
  cultivable_land_bigha         DECIMAL(10,2) NOT NULL,
  land_damage_type              VARCHAR(40)   NOT NULL,
  irrigation_source_functional  VARCHAR(10)   NOT NULL,
  seed_stock_available          VARCHAR(3)    NOT NULL,
  standing_crop_lost_type       VARCHAR(160)  NOT NULL,
  standing_crop_lost_area_bigha DECIMAL(10,2) NOT NULL,
  -- Derived from the survey's crop particulars, never typed by the cadre.
  estimated_agri_loss           DECIMAL(14,2) NOT NULL,
  land_reclamation_cost         DECIMAL(14,2) NOT NULL,
  -- The five slots are the real answer; proposed_rabi_crop is the joined
  -- display string kept for reports that predate the slots.
  proposed_rabi_crop            VARCHAR(255)  NOT NULL,
  proposed_rabi_crop_1          VARCHAR(120)  NULL,
  proposed_rabi_crop_2          VARCHAR(120)  NULL,
  proposed_rabi_crop_3          VARCHAR(120)  NULL,
  proposed_rabi_crop_4          VARCHAR(120)  NULL,
  proposed_rabi_crop_5          VARCHAR(120)  NULL,
  proposed_rabi_area_bigha      DECIMAL(10,2) NOT NULL,
  rabi_input_cost               DECIMAL(14,2) NOT NULL,

  -- ---- C. Livestock
  -- NULL where the household lost no livestock, or the shed is undamaged.
  shed_shelter_damage                 VARCHAR(30)   NULL,
  shed_repair_cost                    DECIMAL(14,2) NULL,
  livestock_intended_cow              INT           NULL,
  livestock_intended_pig              INT           NULL,
  livestock_intended_goat             INT           NULL,
  livestock_intended_backyard_chicken INT           NULL,
  livestock_intended_broiler          INT           NULL,
  -- Computed as the total of the five intents above.
  restocking_requirement_no           INT           NULL,
  restocking_cost                     DECIMAL(14,2) NULL,

  -- ---- D. Fishery
  -- All three NULL when Pond Damage Type is "None".
  pond_damage_type        VARCHAR(40)   NOT NULL,
  fish_stock_lost_kg      DECIMAL(12,2) NULL,
  pond_repair_cost        DECIMAL(14,2) NULL,
  fishery_restocking_cost DECIMAL(14,2) NULL,

  -- ---- E. Economic / financial summary
  relief_compensation_received DECIMAL(14,2) NOT NULL,
  -- NULL when no relief was received: every option on the list names a real
  -- donor, so there is no honest answer to store for a household that got none.
  source_of_relief             VARCHAR(60)   NULL,
  shg_savings_available        DECIMAL(14,2) NOT NULL,
  total_estimated_loss         DECIMAL(14,2) NOT NULL DEFAULT 0,
  loss_support_gap             DECIMAL(14,2) NOT NULL DEFAULT 0,

  -- ---- F. Support & priority
  priority_need  VARCHAR(60)  NOT NULL,
  scheme_linkage VARCHAR(60)  NULL,
  remarks        VARCHAR(500) NOT NULL,

  created_by INT       NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,

  PRIMARY KEY (restoration_id),
  -- One plan per household. The API upserts on this key, so re-saving a plan
  -- updates it rather than filing a second one.
  UNIQUE KEY uk_restorations_member (member_code)
) ENGINE=InnoDB;


-- -----------------------------------------------------------------------------
-- 2. Bring an OLDER restorations table up to the current shape.
--    Each block is a no-op when the column is already there, so this section is
--    what makes the file safe on a database sitting at 027 or 028.
-- -----------------------------------------------------------------------------

-- 028: the first four Rabi crop slots.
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

-- 029: a fifth slot.
SET @sql := IF(
  (SELECT COUNT(*) FROM information_schema.columns
    WHERE table_schema = DATABASE() AND table_name = 'restorations'
      AND column_name = 'proposed_rabi_crop_5') = 0,
  'ALTER TABLE restorations
     ADD COLUMN proposed_rabi_crop_5 VARCHAR(120) NULL AFTER proposed_rabi_crop_4',
  'DO 0');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- 029: per-animal restocking intent. NULL means the survey showed no loss of
-- that kind, so the question was never put to the household.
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

-- 030: who the relief came from.
SET @sql := IF(
  (SELECT COUNT(*) FROM information_schema.columns
    WHERE table_schema = DATABASE() AND table_name = 'restorations'
      AND column_name = 'source_of_relief') = 0,
  'ALTER TABLE restorations
     ADD COLUMN source_of_relief VARCHAR(60) NULL AFTER relief_compensation_received',
  'DO 0');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- 029: the conditional columns become NULLable. These were NOT NULL when every
-- field on the form was mandatory; they are now answered only when they apply,
-- and "not applicable" has to be storable as absence rather than as a 0 that
-- would be indistinguishable from a real zero.
--
-- Unguarded on purpose: MODIFY COLUMN to a shape a column already has is a
-- no-op in MySQL, and this runs against a table with at most a few hundred
-- rows. Widening NOT NULL to NULL never fails on existing data.
ALTER TABLE restorations
  MODIFY COLUMN shed_shelter_damage       VARCHAR(30)   NULL,
  MODIFY COLUMN shed_repair_cost          DECIMAL(14,2) NULL,
  MODIFY COLUMN restocking_requirement_no INT           NULL,
  MODIFY COLUMN restocking_cost           DECIMAL(14,2) NULL,
  MODIFY COLUMN fish_stock_lost_kg        DECIMAL(12,2) NULL,
  MODIFY COLUMN pond_repair_cost          DECIMAL(14,2) NULL,
  MODIFY COLUMN fishery_restocking_cost   DECIMAL(14,2) NULL,
  MODIFY COLUMN scheme_linkage            VARCHAR(60)   NULL;

-- 028: Primary Occupation became a controlled vocabulary; widen it if this
-- database still has the narrower column.
SET @sql := IF(
  (SELECT CHARACTER_MAXIMUM_LENGTH FROM information_schema.columns
    WHERE table_schema = DATABASE() AND table_name = 'restorations'
      AND column_name = 'primary_occupation') < 120,
  'ALTER TABLE restorations MODIFY COLUMN primary_occupation VARCHAR(120) NOT NULL',
  'DO 0');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;


-- -----------------------------------------------------------------------------
-- 3. Indexes.
--
--    Added separately from the CREATE TABLE so that a database which already
--    had the table gets them too. Each is guarded on its own name: CREATE INDEX
--    has no IF NOT EXISTS in MySQL, and a duplicate is an error, not a no-op.
--
--    What each one is for:
--      uk_restorations_member  one plan per household; the API upserts on it
--      idx_restorations_shg    the admin member list, and the cadre's SHG list
--      idx_restorations_village / _gp / _block / _district
--                              the District > Block > GP > Village drilldown,
--                              and the role-scoped full export -- a district
--                              admin's download filters on district_id, a block
--                              admin's on block_id
--      idx_restorations_rank   Priority Rank, which orders every plan by
--                              loss_support_gap and skips those with no loss;
--                              both columns are in the index so the ordering
--                              and the filter are served by it
--      idx_restorations_survey joins back to the survey a plan was built from
-- -----------------------------------------------------------------------------

-- One plan per household. Guarded separately because a table created by an
-- older script may lack it.
SET @sql := IF(
  (SELECT COUNT(*) FROM information_schema.statistics
    WHERE table_schema = DATABASE() AND table_name = 'restorations'
      AND index_name = 'uk_restorations_member') = 0,
  'ALTER TABLE restorations ADD UNIQUE KEY uk_restorations_member (member_code)',
  'DO 0');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql := IF(
  (SELECT COUNT(*) FROM information_schema.statistics
    WHERE table_schema = DATABASE() AND table_name = 'restorations'
      AND index_name = 'idx_restorations_shg') = 0,
  'CREATE INDEX idx_restorations_shg ON restorations (shg_code)', 'DO 0');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql := IF(
  (SELECT COUNT(*) FROM information_schema.statistics
    WHERE table_schema = DATABASE() AND table_name = 'restorations'
      AND index_name = 'idx_restorations_village') = 0,
  'CREATE INDEX idx_restorations_village ON restorations (village_id)', 'DO 0');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql := IF(
  (SELECT COUNT(*) FROM information_schema.statistics
    WHERE table_schema = DATABASE() AND table_name = 'restorations'
      AND index_name = 'idx_restorations_gp') = 0,
  'CREATE INDEX idx_restorations_gp ON restorations (panchayat_id)', 'DO 0');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql := IF(
  (SELECT COUNT(*) FROM information_schema.statistics
    WHERE table_schema = DATABASE() AND table_name = 'restorations'
      AND index_name = 'idx_restorations_block') = 0,
  'CREATE INDEX idx_restorations_block ON restorations (block_id)', 'DO 0');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql := IF(
  (SELECT COUNT(*) FROM information_schema.statistics
    WHERE table_schema = DATABASE() AND table_name = 'restorations'
      AND index_name = 'idx_restorations_district') = 0,
  'CREATE INDEX idx_restorations_district ON restorations (district_id)', 'DO 0');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql := IF(
  (SELECT COUNT(*) FROM information_schema.statistics
    WHERE table_schema = DATABASE() AND table_name = 'restorations'
      AND index_name = 'idx_restorations_rank') = 0,
  'CREATE INDEX idx_restorations_rank ON restorations (loss_support_gap, total_estimated_loss)', 'DO 0');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql := IF(
  (SELECT COUNT(*) FROM information_schema.statistics
    WHERE table_schema = DATABASE() AND table_name = 'restorations'
      AND index_name = 'idx_restorations_survey') = 0,
  'CREATE INDEX idx_restorations_survey ON restorations (survey_id)', 'DO 0');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;


-- -----------------------------------------------------------------------------
-- 4. Verify. Both rows should read OK.
-- -----------------------------------------------------------------------------
SELECT
  CASE WHEN COUNT(*) = 55 THEN CONCAT('OK - ', COUNT(*), ' columns')
       ELSE CONCAT('CHECK - expected 55 columns, found ', COUNT(*)) END AS columns_check
FROM information_schema.columns
WHERE table_schema = DATABASE() AND table_name = 'restorations';

SELECT
  CASE WHEN COUNT(DISTINCT index_name) = 9
       THEN CONCAT('OK - ', COUNT(DISTINCT index_name), ' indexes (incl. PRIMARY)')
       ELSE CONCAT('CHECK - expected 9 indexes, found ', COUNT(DISTINCT index_name)) END AS indexes_check
FROM information_schema.statistics
WHERE table_schema = DATABASE() AND table_name = 'restorations';
