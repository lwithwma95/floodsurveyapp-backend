-- bank_details.member_code index.
--
-- The "Download Full Details" export (GET /api/records/full-export) now LEFT
-- JOINs bank_details to carry bank / branch / IFSC into the spreadsheet. The
-- table was bulk-imported from bank_details.csv with no keys at all, so that
-- join had to hash-scan all 463,867 rows: the coverage query behind this change
-- took 12.6s against ~12.5k affected members. Same failure mode migration 019
-- documents for `members` — a bulk import leaves a table with no secondary
-- indexes and every query degrades to a full scan.
--
-- member_code is one row per member here (463,867 rows, 463,867 distinct codes
-- at import time), but this is deliberately a plain KEY rather than UNIQUE: the
-- source CSV carries no such guarantee, and a future re-import that happens to
-- contain a duplicate should not fail outright on an index constraint.
--
-- Guarded on information_schema, so this is a no-op where the index already
-- exists and is safe to re-run.

SET @has_idx := (
  SELECT COUNT(*) FROM information_schema.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'bank_details'
    AND INDEX_NAME = 'idx_bank_details_member_code'
);
SET @sql := IF(@has_idx = 0,
  'ALTER TABLE bank_details ADD KEY idx_bank_details_member_code (member_code)',
  'DO 0');
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;
