-- members.mmua_grant — MMUA beneficiary status, captured by the cadre in the
-- "Not Affected" confirmation dialog on /survey/new.
--
--   0 = not asked (default for every existing row)
--   1 = Yes
--   2 = No
--
-- Only the Not Affected path collects this: those members never reach the
-- survey form, so that dialog is the only place the answer can be recorded.
-- Resetting a member's flood tag clears this back to 0 (see lookup.routes.js),
-- since the answer was part of the same decision.
--
-- The column was added by hand on the development database first; the guard
-- makes this a no-op there and a real add everywhere else. NOT NULL DEFAULT 0
-- means existing rows land on "not asked" without a table rewrite pass to
-- backfill, and inserts that omit the column stay valid under strict mode.

SET @has_col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'members' AND COLUMN_NAME = 'mmua_grant'
);
SET @sql := IF(@has_col = 0,
  'ALTER TABLE members ADD COLUMN mmua_grant TINYINT NOT NULL DEFAULT 0',
  'DO 0');
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;
