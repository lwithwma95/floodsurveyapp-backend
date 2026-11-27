-- Restore every secondary index on `members`.
--
-- Why this exists
-- ---------------
-- A bulk re-import of the members data left the table with only its PRIMARY
-- KEY: all seven indexes declared in schema.sql were gone, along with the
-- flood_affected index and the three covering indexes from migration 016.
-- Reloading a table via dump/replace drops secondary indexes unless the dump
-- recreates them, which is exactly what happened here.
--
-- Measured impact with them missing (every query becomes a full 3.8M-row scan):
--     member list for one SHG (survey form)   7.79s   should be milliseconds
--     members in one block (records)          7.01s
--     affected members (dashboard)            5.64s
--     public district report                 25.70s
--
-- This restores all of them, including 016's covering indexes. 016 cannot do
-- that job on its own: once it is recorded in schema_migrations it will not run
-- again, so indexes dropped *after* it was applied stay dropped. Every statement
-- here is guarded on information_schema, so this is a no-op for any index that
-- already exists and is safe to re-run.
--
-- Expect this to take several minutes on a 3.8M-row table — three covering
-- indexes alone took ~72s when 016 first ran. It is an online DDL in InnoDB, so
-- reads keep working while it builds, but do not run it during a busy window.

-- ---- base indexes from schema.sql ----
SET @n := 'idx_members_shg';
SET @c := 'shg_code';
SET @sql := IF((SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='members' AND INDEX_NAME=@n)=0,
  CONCAT('ALTER TABLE members ADD KEY ', @n, ' (', @c, ')'), 'DO 0');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @n := 'idx_members_district';
SET @c := 'district_id';
SET @sql := IF((SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='members' AND INDEX_NAME=@n)=0,
  CONCAT('ALTER TABLE members ADD KEY ', @n, ' (', @c, ')'), 'DO 0');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @n := 'idx_members_block';
SET @c := 'block_id';
SET @sql := IF((SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='members' AND INDEX_NAME=@n)=0,
  CONCAT('ALTER TABLE members ADD KEY ', @n, ' (', @c, ')'), 'DO 0');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @n := 'idx_members_panchayat';
SET @c := 'panchayat_id';
SET @sql := IF((SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='members' AND INDEX_NAME=@n)=0,
  CONCAT('ALTER TABLE members ADD KEY ', @n, ' (', @c, ')'), 'DO 0');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @n := 'idx_members_village';
SET @c := 'village_id';
SET @sql := IF((SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='members' AND INDEX_NAME=@n)=0,
  CONCAT('ALTER TABLE members ADD KEY ', @n, ' (', @c, ')'), 'DO 0');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @n := 'idx_members_name';
SET @c := 'member_name';
SET @sql := IF((SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='members' AND INDEX_NAME=@n)=0,
  CONCAT('ALTER TABLE members ADD KEY ', @n, ' (', @c, ')'), 'DO 0');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @n := 'idx_members_phone';
SET @c := 'phone_no';
SET @sql := IF((SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='members' AND INDEX_NAME=@n)=0,
  CONCAT('ALTER TABLE members ADD KEY ', @n, ' (', @c, ')'), 'DO 0');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

-- ---- flood_affected: drives every "who is affected" count ----
SET @n := 'idx_members_flood_affected';
SET @sql := IF((SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='members' AND INDEX_NAME IN ('idx_members_flood_affected','flood_affected'))=0,
  CONCAT('ALTER TABLE members ADD KEY ', @n, ' (flood_affected)'), 'DO 0');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

-- ---- covering indexes (same definitions as migration 016) ----
-- records.routes.js names these explicitly in FORCE INDEX; keep the names in
-- sync with availableIndexes() there if they are ever changed.
SET @n := 'idx_members_district_flood';
SET @sql := IF((SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='members' AND INDEX_NAME=@n)=0,
  'ALTER TABLE members ADD KEY idx_members_district_flood (district_id, flood_affected)', 'DO 0');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @n := 'idx_members_block_flood';
SET @sql := IF((SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='members' AND INDEX_NAME=@n)=0,
  'ALTER TABLE members ADD KEY idx_members_block_flood (block_id, flood_affected)', 'DO 0');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @n := 'idx_members_panchayat_flood';
SET @sql := IF((SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='members' AND INDEX_NAME=@n)=0,
  'ALTER TABLE members ADD KEY idx_members_panchayat_flood (panchayat_id, flood_affected)', 'DO 0');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;
