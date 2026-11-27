-- Block-admin validation of completed surveys.
--
--   surveys.validate        0 = not validated yet (default), 1 = Approved, 2 = Rejected
--   surveys.remarks         reason, only meaningful when validate = 2
--                           ('Not Affected' / 'Inactive Member')
--   surveys.verified_by     users.user_id of the block admin who decided
--   surveys.validationdate  when the decision was recorded
--
-- Once validate is 1 or 2 the cadre can no longer edit the survey (enforced in
-- survey.routes.js). A District Admin can reset all four columns back to
-- 0/NULL, which returns the survey to the cadre's control.
--
-- validate is NOT NULL DEFAULT 0 so the ~111k existing rows land on "not
-- validated yet" without a backfill pass, and inserts that omit it stay valid
-- under strict mode. The other three are nullable because "no decision" is a
-- real state for them, and the reset must be able to restore exactly that.
--
-- verified_by carries no FK to users on purpose: the rest of this schema wires
-- surveys to users the same loose way (surveyed_by has no FK either), and a
-- constraint here would block deleting a departed block admin's account while
-- their past validations still need to be readable.
--
-- Each column is added under its own guard so a partially-applied run — this
-- is DDL, which MySQL cannot roll back — can be re-run safely.
--
-- NOTE: validate/remarks were already added by hand on the development
-- database, where validate is NULLable with no default rather than the
-- NOT NULL DEFAULT 0 below. The guards leave that alone rather than rewriting a
-- 114k-row table to change a column that already works, so the two environments
-- can differ in nullability. Every read therefore goes through
-- COALESCE(validate, 0) and every write stores 0 (never NULL) for "not
-- validated", which behaves identically under both definitions.

SET @has_col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'surveys' AND COLUMN_NAME = 'validate'
);
SET @sql := IF(@has_col = 0,
  'ALTER TABLE surveys ADD COLUMN validate TINYINT NOT NULL DEFAULT 0',
  'DO 0');
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @has_col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'surveys' AND COLUMN_NAME = 'remarks'
);
SET @sql := IF(@has_col = 0,
  'ALTER TABLE surveys ADD COLUMN remarks VARCHAR(255) NULL',
  'DO 0');
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @has_col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'surveys' AND COLUMN_NAME = 'verified_by'
);
SET @sql := IF(@has_col = 0,
  'ALTER TABLE surveys ADD COLUMN verified_by INT NULL',
  'DO 0');
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @has_col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'surveys' AND COLUMN_NAME = 'validationdate'
);
SET @sql := IF(@has_col = 0,
  'ALTER TABLE surveys ADD COLUMN validationdate DATETIME NULL',
  'DO 0');
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- The validation screen lists one SHG's members and needs each one's decision,
-- and the Dashboard-style counts filter on validate. Both read it alongside
-- shg_code, so index the pair rather than validate alone.
SET @has_idx := (
  SELECT COUNT(*) FROM information_schema.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'surveys' AND INDEX_NAME = 'idx_surveys_shg_validate'
);
SET @sql := IF(@has_idx = 0,
  'ALTER TABLE surveys ADD INDEX idx_surveys_shg_validate (shg_code, validate)',
  'DO 0');
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;
