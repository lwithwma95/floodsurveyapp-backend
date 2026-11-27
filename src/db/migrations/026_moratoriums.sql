-- Moratorium consent for members carrying an outstanding bank loan.
--
-- One row per member. A cadre records whether the member opts into the loan
-- moratorium: 1 = Yes, 2 = No, 0 = Default (nobody has answered yet).
--
-- 0 is stored rather than left NULL because "Default" is a real, chosen state
-- in the UI — the slider sits in the centre until the cadre moves it — and the
-- form submits every visible member at once. Distinguishing "submitted while
-- still Default" from "never submitted" matters when chasing up incomplete
-- lists, and a row's absence already covers the latter.
--
-- Eligibility (validate = 1 AND bank_loan_outstanding > 0) lives in the query,
-- not here: both can change after consent is recorded, and a constraint would
-- wrongly imply the answer stops being valid when they do.
--
-- No CHARACTER SET / COLLATE clause — the table inherits the database default.
-- Pinning one is what broke every join to `members` after a re-import; see
-- 025_restorations.sql for the same reasoning.
--
-- Guarded and idempotent — safe to re-run.

SET @exists := (SELECT COUNT(*) FROM information_schema.TABLES
                 WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'moratoriums');

SET @sql := IF(@exists = 0, '
CREATE TABLE moratoriums (
  moratorium_id INT NOT NULL AUTO_INCREMENT,
  member_code   VARCHAR(20)  NOT NULL,
  member_name   VARCHAR(150) NULL,
  survey_id     INT          NULL,

  district_id   VARCHAR(10)  NULL,
  block_id      VARCHAR(10)  NULL,
  panchayat_id  VARCHAR(10)  NULL,
  village_id    VARCHAR(15)  NULL,
  shg_code      VARCHAR(20)  NULL,

  -- 1 = Yes, 2 = No, 0 = Default (slider untouched).
  consent TINYINT NOT NULL DEFAULT 0,

  -- Copied from the survey at the time of recording. The loan balance changes
  -- as it is repaid, and the figure the cadre was looking at when the member
  -- agreed is the one worth keeping.
  bank_loan_outstanding DECIMAL(14,2) NULL,

  created_by INT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,

  PRIMARY KEY (moratorium_id),
  -- One answer per member; the API upserts on this key so re-submitting a list
  -- corrects it rather than stacking duplicates.
  UNIQUE KEY uk_moratoriums_member (member_code),
  KEY idx_moratoriums_shg (shg_code),
  KEY idx_moratoriums_village (village_id),
  KEY idx_moratoriums_gp (panchayat_id),
  KEY idx_moratoriums_block (block_id),
  KEY idx_moratoriums_consent (consent)
) ENGINE=InnoDB', 'DO 0');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;
