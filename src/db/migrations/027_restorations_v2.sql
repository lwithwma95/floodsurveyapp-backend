-- Restoration planning, second revision.
--
-- Replaces the first-cut `restorations` table (migration 025) with the schema
-- from Docs/Post_Flood_Rabi_Livestock_Fishery_Data_Collection.xlsx — the
-- 50-column household planning sheet covering agriculture/Rabi, livestock,
-- fishery, financial summary and priority.
--
-- The old table is DROPPED rather than migrated: it held 0 rows, and its shape
-- (four crop slots + per-livestock counts) has no meaningful mapping onto the
-- new one. Verified empty before writing this.
--
-- Columns fall into three kinds, and the API enforces the distinction:
--
--   DERIVED  - never stored as input. Read live from members/surveys at request
--              time (member name, spouse, SHG, village, GP, block, district,
--              category, flood-affected land, livestock lost, pond area, fish
--              loss, existing debt). Storing them would let a copy drift from
--              the survey it came from.
--   ENTERED  - the cadre fills these; all are mandatory.
--   COMPUTED - written on save from the sheet's own formulas:
--                total_estimated_loss = agri + livestock + fish       (AP)
--                loss_support_gap     = total_estimated_loss - relief (AR)
--              Priority Rank (AW) is NOT stored — see restoration.routes.js.
--
-- No CHARACTER SET / COLLATE clause: the table inherits the database default.
-- Pinning one is what broke every join to `members` after a re-import.
--
-- Guarded and idempotent — safe to re-run.

SET @sql := IF((SELECT COUNT(*) FROM information_schema.TABLES
                 WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='restorations') > 0
               AND (SELECT COUNT(*) FROM information_schema.COLUMNS
                     WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='restorations'
                       AND COLUMN_NAME='total_estimated_loss') = 0,
  'DROP TABLE restorations', 'DO 0');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @sql := IF((SELECT COUNT(*) FROM information_schema.TABLES
                 WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='restorations') = 0, '
CREATE TABLE restorations (
  restoration_id INT NOT NULL AUTO_INCREMENT,

  -- Identity + scope. member_code is the anchor; the geo ids are denormalised
  -- so a plan stays attached to where it was recorded even if the SHG is later
  -- re-mapped, exactly as `surveys` does.
  member_code  VARCHAR(20) NOT NULL,
  survey_id    INT NULL,
  district_id  VARCHAR(10) NULL,
  block_id     VARCHAR(10) NULL,
  panchayat_id VARCHAR(10) NULL,
  village_id   VARCHAR(15) NULL,
  shg_code     VARCHAR(20) NULL,

  -- ---- A. Household identification (entered; the rest of the group derives)
  bpl_status         VARCHAR(3)  NOT NULL,
  family_size        INT         NOT NULL,
  working_adults     INT         NOT NULL,
  primary_occupation VARCHAR(120) NOT NULL,
  total_landholding_bigha  DECIMAL(10,2) NOT NULL,
  flood_inundation_depth_ft DECIMAL(10,2) NOT NULL,
  flood_duration_days      INT NOT NULL,

  -- ---- B. Agriculture & Rabi season planning
  cultivable_land_bigha       DECIMAL(10,2) NOT NULL,
  land_damage_type            VARCHAR(40)  NOT NULL,
  irrigation_source_functional VARCHAR(10) NOT NULL,
  seed_stock_available        VARCHAR(3)   NOT NULL,
  standing_crop_lost_type     VARCHAR(160) NOT NULL,
  standing_crop_lost_area_bigha DECIMAL(10,2) NOT NULL,
  estimated_agri_loss         DECIMAL(14,2) NOT NULL,
  land_reclamation_cost       DECIMAL(14,2) NOT NULL,
  proposed_rabi_crop          VARCHAR(255) NOT NULL,
  proposed_rabi_area_bigha    DECIMAL(10,2) NOT NULL,
  rabi_input_cost             DECIMAL(14,2) NOT NULL,

  -- ---- C. Livestock (type/number/value derive from the survey)
  shed_shelter_damage      VARCHAR(30)   NOT NULL,
  shed_repair_cost         DECIMAL(14,2) NOT NULL,
  restocking_requirement_no INT          NOT NULL,
  restocking_cost          DECIMAL(14,2) NOT NULL,

  -- ---- D. Fishery (pond area + fish loss value derive from the survey)
  pond_damage_type      VARCHAR(40)   NOT NULL,
  fish_stock_lost_kg    DECIMAL(12,2) NOT NULL,
  pond_repair_cost      DECIMAL(14,2) NOT NULL,
  fishery_restocking_cost DECIMAL(14,2) NOT NULL,

  -- ---- E. Economic / financial summary
  -- total_estimated_loss and loss_support_gap are COMPUTED on save from the
  -- sheet formulas. Stored rather than derived on read so a saved plan keeps
  -- the figures it was approved with, and recomputed on every write so they can
  -- never drift from their own inputs.
  relief_compensation_received DECIMAL(14,2) NOT NULL,
  shg_savings_available        DECIMAL(14,2) NOT NULL,
  total_estimated_loss         DECIMAL(14,2) NOT NULL DEFAULT 0,
  loss_support_gap             DECIMAL(14,2) NOT NULL DEFAULT 0,

  -- ---- F. Support & priority
  priority_need    VARCHAR(60)  NOT NULL,
  scheme_linkage   VARCHAR(60)  NOT NULL,
  remarks          VARCHAR(500) NOT NULL,

  created_by INT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,

  PRIMARY KEY (restoration_id),
  -- One plan per member; the API upserts on this key.
  UNIQUE KEY uk_restorations_member (member_code),

  -- Indexes for the read paths this table actually has:
  --  * the SHG member list and the GP/Village/SHG cascade filter on geography
  --  * Priority Rank orders the whole cohort by loss_support_gap DESC, so that
  --    column is indexed with total_estimated_loss beside it (the rank formula
  --    blanks rows whose total loss is 0, so both are read together)
  KEY idx_restorations_shg (shg_code),
  KEY idx_restorations_village (village_id),
  KEY idx_restorations_gp (panchayat_id),
  KEY idx_restorations_block (block_id),
  KEY idx_restorations_district (district_id),
  KEY idx_restorations_rank (loss_support_gap, total_estimated_loss),
  KEY idx_restorations_survey (survey_id)
) ENGINE=InnoDB', 'DO 0');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;
