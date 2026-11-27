-- Align the restorations table's collation with the rest of the database.
--
-- Production error (2026-10-05, /api/restoration-records/browse and
-- /api/restoration/shgs): "Illegal mix of collations (utf8mb4_unicode_ci,
-- IMPLICIT) and (utf8mb4_0900_ai_ci, IMPLICIT) for operation '='".
--
-- The restorations table was created with the local server's default
-- (utf8mb4_0900_ai_ci), while production's members/districts/shg tables use
-- utf8mb4_unicode_ci. Every join from restorations to members on member_code
-- compares the two and MySQL refuses. Local never showed it because every
-- table there shares one collation.
--
-- The target is read from members at run time rather than hard-coded, so this
-- is correct on both databases: it converts restorations to whatever members
-- uses, and does nothing where the two already match.
--
-- Idempotent: once the collations match, the guard is false and nothing runs.

SET @target := (SELECT TABLE_COLLATION FROM information_schema.tables
  WHERE table_schema = DATABASE() AND table_name = 'members');
SET @current := (SELECT TABLE_COLLATION FROM information_schema.tables
  WHERE table_schema = DATABASE() AND table_name = 'restorations');

SET @sql := IF(@target IS NOT NULL AND @current IS NOT NULL AND @current <> @target,
  CONCAT('ALTER TABLE restorations CONVERT TO CHARACTER SET ',
         SUBSTRING_INDEX(@target, '_', 1), ' COLLATE ', @target),
  'DO 0');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;
