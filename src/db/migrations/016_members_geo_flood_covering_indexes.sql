-- Covering indexes for the /records and /dashboard flood-impact aggregates.
--
-- The problem
-- -----------
-- Those screens aggregate, per geography level:
--     COUNT(*), SUM(CASE WHEN flood_affected = 1 ...), SUM(CASE WHEN flood_affected = 2 ...)
-- over `members` (~3.8M rows). The pre-existing single-column indexes
-- (idx_members_district / _block / _panchayat) cover the grouping column but
-- NOT flood_affected, so MySQL resolved the geography via the index and then
-- performed one random row fetch per matching member just to read
-- flood_affected. For the five flood_status=1 districts that is ~500k random
-- reads: measured at 53s for the full district listing, and 245s for a variant
-- the optimizer planned differently.
--
-- Adding flood_affected as a trailing column makes the index covering, so the
-- aggregate is answered entirely from the index with no table access. Same
-- listing measured at ~2.1s afterwards.
--
-- Why the queries pair these with FORCE INDEX
-- -------------------------------------------
-- The optimizer still prefers the older, narrower single-column index (it sees
-- an equally good access path for the WHERE clause and does not account for the
-- row fetches the SELECT list will then require). Left alone it picks the slow
-- plan even once this index exists — verified with EXPLAIN. records.routes.js
-- therefore names these indexes explicitly; keep the names in sync if they are
-- ever changed here.
--
-- Guarded so re-running is a no-op — the district index already exists on
-- databases where it was added by hand during development.

SET @has_idx := (
  SELECT COUNT(*) FROM information_schema.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'members'
    AND INDEX_NAME = 'idx_members_district_flood'
);
SET @sql := IF(@has_idx = 0,
  'ALTER TABLE members ADD KEY idx_members_district_flood (district_id, flood_affected)',
  'DO 0');
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @has_idx := (
  SELECT COUNT(*) FROM information_schema.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'members'
    AND INDEX_NAME = 'idx_members_block_flood'
);
SET @sql := IF(@has_idx = 0,
  'ALTER TABLE members ADD KEY idx_members_block_flood (block_id, flood_affected)',
  'DO 0');
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @has_idx := (
  SELECT COUNT(*) FROM information_schema.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'members'
    AND INDEX_NAME = 'idx_members_panchayat_flood'
);
SET @sql := IF(@has_idx = 0,
  'ALTER TABLE members ADD KEY idx_members_panchayat_flood (panchayat_id, flood_affected)',
  'DO 0');
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;
