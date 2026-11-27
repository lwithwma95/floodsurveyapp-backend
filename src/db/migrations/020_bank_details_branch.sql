-- bank_details.branch — the `branch_name` column from bank_details.csv, which
-- the first pass of the import dropped on the floor.
--
-- The column was added by hand on the development database first; the guard
-- makes this a no-op there and a real add everywhere else. NOT NULL DEFAULT ''
-- matches the other columns' NOT NULL shape while letting existing rows land
-- somewhere valid without a backfill pass.
--
-- Note the source's own convention: bank_details.csv marks "not on record" with
-- a literal '-' rather than an empty string, and 05_bank_details.js stores that
-- verbatim across all five value columns. So '' in this column means "row
-- predates the branch import", while '-' means "the source has no branch for
-- this member" — 38,569 of the 463,867 rows.

SET @has_col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'bank_details' AND COLUMN_NAME = 'branch'
);
SET @sql := IF(@has_col = 0,
  'ALTER TABLE bank_details ADD COLUMN branch VARCHAR(255) NOT NULL DEFAULT ''''',
  'DO 0');
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;
