-- Converge the `cadres` table created by 002_cadre.sql onto the shape used by
-- the real ASRLMS cadre dataset (~9k rows) that the app is now imported from.
--
-- Why this exists
-- ---------------
-- 002_cadre.sql created `cadres` with an INT primary key named `cadre_id`.
-- The authoritative cadre export instead keys on `id` (BIGINT UNSIGNED) and
-- carries a few wider columns plus `member_status` / `updated_at`. The route
-- handlers (auth.routes.js cadre-login, cadre.routes.js approve/reject/edit)
-- now reference `id`, so a database still on the 002 shape would fail every
-- one of those queries. This migration performs that rename and the
-- accompanying type/width alignment.
--
-- Idempotency
-- -----------
-- Every structural change (the rename, the two ADD COLUMNs) is guarded by an
-- information_schema check, so running this against a database already in the
-- target shape -- e.g. one loaded directly from the export -- is a no-op
-- rather than an error. The MODIFY widenings are naturally idempotent: they
-- restate the target type, so re-applying them changes nothing.
--
-- Ordering note: 013 and 014 run first and already handle member_code
-- (BIGINT -> VARCHAR(20) + leading-zero backfill) and district_id/block_id
-- (-> VARCHAR(10) NULL). This migration deliberately does not repeat them.
--
-- Precondition: on a database still holding 002-era rows, the clf_code/vo_code
-- VARCHAR -> BIGINT change below requires those values to be numeric (they are
-- in the export). Verify with `npm run migrate:dry-run` before applying to a
-- populated deployment.

-- 1. cadre_id -> id, widened to BIGINT UNSIGNED. This is the change the
--    application code actually depends on.
SET @has_cadre_id := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'cadres' AND COLUMN_NAME = 'cadre_id'
);
SET @sql := IF(@has_cadre_id > 0,
  'ALTER TABLE cadres CHANGE COLUMN cadre_id id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT',
  'DO 0');
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- 2. member_status — present in the export, absent from the 002 schema.
SET @has_member_status := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'cadres' AND COLUMN_NAME = 'member_status'
);
SET @sql := IF(@has_member_status = 0,
  'ALTER TABLE cadres ADD COLUMN member_status ENUM(''active'',''inactive'') CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT ''active'' AFTER status',
  'DO 0');
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @has_ms_idx := (
  SELECT COUNT(*) FROM information_schema.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'cadres' AND INDEX_NAME = 'idx_member_status'
);
SET @sql := IF(@has_ms_idx = 0,
  'ALTER TABLE cadres ADD KEY idx_member_status (member_status)',
  'DO 0');
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- 3. updated_at — present in the export, absent from the 002 schema.
SET @has_updated_at := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'cadres' AND COLUMN_NAME = 'updated_at'
);
SET @sql := IF(@has_updated_at = 0,
  'ALTER TABLE cadres ADD COLUMN updated_at TIMESTAMP NULL DEFAULT NULL AFTER created_at',
  'DO 0');
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- 4. Width / type alignment. Restating the target type, so these are no-ops on
--    a database already matching the export.
--
--    The CHARACTER SET / COLLATE on the text columns is deliberate and load
--    bearing: 002_cadre.sql declared no charset, so those columns inherit
--    whatever the database default is. A bare `MODIFY ... VARCHAR(255)` would
--    re-resolve them against that default -- on a deployment whose default is
--    latin1, that silently transcodes and mangles every non-ASCII (Assamese /
--    Bengali) cadre name. Pinning utf8mb4 makes the result identical no matter
--    what the server default happens to be.
ALTER TABLE cadres MODIFY COLUMN name          VARCHAR(255) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL;
ALTER TABLE cadres MODIFY COLUMN guardian_name VARCHAR(255) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NULL;
ALTER TABLE cadres MODIFY COLUMN phone         VARCHAR(20)  CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL;
ALTER TABLE cadres MODIFY COLUMN email         VARCHAR(255) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NULL;
ALTER TABLE cadres MODIFY COLUMN date_of_birth DATE         NULL;
ALTER TABLE cadres MODIFY COLUMN clf_code      BIGINT       NULL;
ALTER TABLE cadres MODIFY COLUMN vo_code       BIGINT       NULL;
ALTER TABLE cadres MODIFY COLUMN approved_by   BIGINT       NULL;
ALTER TABLE cadres MODIFY COLUMN created_at    TIMESTAMP    NULL DEFAULT NULL;
ALTER TABLE cadres MODIFY COLUMN approved_at   TIMESTAMP    NULL DEFAULT NULL;
