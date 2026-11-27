-- Index review across every route in server/src/routes.
--
-- Each statement is independent, guarded on information_schema, and safe to
-- re-run. Run them one at a time and in the order given — the DROPs come first
-- on purpose (see below).
--
-- READ THIS BEFORE RUNNING ANY "ADD" IN STAGE 4
-- ---------------------------------------------
-- innodb_buffer_pool_size on this server is 256 MB. `members` is already
-- 763 MB of data + 1,410 MB of index. Every index added to `members` competes
-- for that same 256 MB, so adding them WITHOUT raising the buffer pool can
-- make the server slower overall, not faster — more index to keep warm, same
-- cache to keep it in. Stages 1-3 are all safe at the current pool size.
-- Stage 4 should wait until innodb_buffer_pool_size is at least 3 GB.
--
-- Sizes quoted below are measured from mysql.innodb_index_stats for existing
-- indexes; sizes for proposed indexes are extrapolated from their single-column
-- equivalents and are estimates.


-- ===========================================================================
-- STAGE 1 — DROP redundant indexes. Do this FIRST.
-- ===========================================================================
-- These are pure waste: each is a strict leftmost prefix of an index that
-- already exists, so MySQL can answer everything they answer using the wider
-- index. Dropping them frees 254 MB — a full buffer pool's worth — and speeds
-- up every INSERT/UPDATE on members, with no query plan lost.
--
-- Verified prefix relationships:
--   idx_members_district   (district_id)   <- idx_members_district_flood   (district_id, flood_affected)
--   idx_members_block      (block_id)      <- idx_members_block_flood      (block_id, flood_affected)
--   idx_members_panchayat  (panchayat_id)  <- idx_members_panchayat_flood  (panchayat_id, flood_affected)

-- 1.1  members.idx_members_panchayat — 112 MB
SET @sql := IF((SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='members' AND INDEX_NAME='idx_members_panchayat')>0,
  'ALTER TABLE members DROP KEY idx_members_panchayat', 'DO 0');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

-- 1.2  members.idx_members_block — 75 MB
SET @sql := IF((SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='members' AND INDEX_NAME='idx_members_block')>0,
  'ALTER TABLE members DROP KEY idx_members_block', 'DO 0');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

-- 1.3  members.idx_members_district — 67 MB
SET @sql := IF((SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='members' AND INDEX_NAME='idx_members_district')>0,
  'ALTER TABLE members DROP KEY idx_members_district', 'DO 0');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

-- 1.4-1.7  Exact duplicates of each table's PRIMARY KEY. Small, but free.
SET @sql := IF((SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='blocks' AND INDEX_NAME='block_id')>0,
  'ALTER TABLE blocks DROP KEY block_id', 'DO 0');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @sql := IF((SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='districts' AND INDEX_NAME='district_id')>0,
  'ALTER TABLE districts DROP KEY district_id', 'DO 0');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @sql := IF((SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='panchayats' AND INDEX_NAME='panchayat_id')>0,
  'ALTER TABLE panchayats DROP KEY panchayat_id', 'DO 0');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @sql := IF((SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='shg' AND INDEX_NAME='shg_code')>0,
  'ALTER TABLE shg DROP KEY shg_code', 'DO 0');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;


-- ===========================================================================
-- STAGE 2 — Small tables, large wins. Safe at any buffer pool size.
-- ===========================================================================

-- 2.1  cadres (phone, date_of_birth)  — THE LOGIN PATH
-- auth.routes.js:47  WHERE c.phone = ? AND c.date_of_birth = ?
-- EXPLAIN today: type=ALL, key=NULL — a full scan of all 9,132 cadre rows on
-- every single cadre sign-in. There is no index on `phone` at all.
-- cadre.routes.js:59 also looks up `WHERE phone = ?` during registration.
SET @sql := IF((SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='cadres' AND INDEX_NAME='idx_cadres_phone_dob')=0,
  'ALTER TABLE cadres ADD KEY idx_cadres_phone_dob (phone, date_of_birth)', 'DO 0');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

-- 2.2  cadres (block_id, status, created_at)
-- cadre.routes.js:150  WHERE c.block_id = ? AND c.status = ? ORDER BY c.created_at DESC
-- EXPLAIN today: key=idx_block, then "Using filesort". Ordering by created_at
-- inside the index removes the sort. Supersedes idx_block and idx_status for
-- this query; both are left in place because other queries filter on status alone.
SET @sql := IF((SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='cadres' AND INDEX_NAME='idx_cadres_block_status_created')=0,
  'ALTER TABLE cadres ADD KEY idx_cadres_block_status_created (block_id, status, created_at)', 'DO 0');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

-- 2.3  shg (block_id, clf_code, clf_name)
-- lookup.routes.js:79  SELECT DISTINCT clf_code, clf_name FROM shg
--                      WHERE block_id = ? AND clf_code IS NOT NULL ORDER BY clf_name
-- EXPLAIN today: key=idx_shg_block then "Using temporary; Using filesort" —
-- 1,413 rows read and sorted. With all three columns in the index the DISTINCT
-- and the ORDER BY are both answered from the index, no temp table, no sort.
SET @sql := IF((SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='shg' AND INDEX_NAME='idx_shg_block_clf')=0,
  'ALTER TABLE shg ADD KEY idx_shg_block_clf (block_id, clf_code, clf_name)', 'DO 0');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

-- 2.4  shg (clf_code, vo_code, vo_name)
-- lookup.routes.js:93  SELECT DISTINCT vo_code, vo_name FROM shg
--                      WHERE clf_code = ? AND vo_code IS NOT NULL ORDER BY vo_name
-- Same shape as 2.3, one level down the hierarchy. Both run on every cadre
-- registration and every MIS/records drill-down through CLF -> VO.
SET @sql := IF((SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='shg' AND INDEX_NAME='idx_shg_clf_vo')=0,
  'ALTER TABLE shg ADD KEY idx_shg_clf_vo (clf_code, vo_code, vo_name)', 'DO 0');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

-- 2.5  bank_details (member_code, id)
-- mis.routes.js:403-409 runs THREE correlated subqueries per member row, each
-- "WHERE bd.member_code = ? ORDER BY bd.id LIMIT 1" (bank_name, ifsc, branch).
-- mis.routes.js:221 does the same shape on save. The existing index is on
-- member_code alone, so each of those three still sorts to find the lowest id;
-- adding id makes it a single index seek. 463,867 rows.
SET @sql := IF((SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='bank_details' AND INDEX_NAME='idx_bank_details_member_id')=0,
  'ALTER TABLE bank_details ADD KEY idx_bank_details_member_id (member_code, id)', 'DO 0');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

-- 2.6  clf — this table has NO PRIMARY KEY at all (759 rows).
-- Every InnoDB table without one gets a hidden 6-byte clustered rowid that
-- nothing can use, and replication/recovery both suffer. clf_code is unique in
-- the data today. Verify before running:
--     SELECT clf_code, COUNT(*) c FROM clf GROUP BY clf_code HAVING c > 1;
-- If that returns no rows, this is safe:
-- ALTER TABLE clf ADD PRIMARY KEY (clf_code);


-- ===========================================================================
-- STAGE 3 — surveys. Only 30 rows TODAY, so these cost nothing to add now,
-- and they are the difference between fast and unusable once real survey data
-- lands. Add them before the survey drive, not after.
-- ===========================================================================

-- 3.1  surveys (member_code, survey_id)
-- The "latest survey per member" pattern, which appears in SIX places:
--   records.routes.js:288 LATEST_COMPLETED_SURVEY, :449 LATEST_SURVEY_JOIN,
--   records.routes.js:630, :842, survey.routes.js:112, lookup.routes.js:150
-- all shaped "MAX(survey_id) GROUP BY member_code" or
-- "WHERE member_code = ? ORDER BY survey_id DESC LIMIT 1".
-- With this index MAX(survey_id) per member is an index-backed lookup instead
-- of a scan-and-sort.
SET @sql := IF((SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='surveys' AND INDEX_NAME='idx_surveys_member_survey')=0,
  'ALTER TABLE surveys ADD KEY idx_surveys_member_survey (member_code, survey_id)', 'DO 0');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

-- 3.2  surveys (survey_status, member_code, survey_id)
-- records.routes.js:291  WHERE survey_status = 1 GROUP BY member_code
-- records.routes.js:271  member_code IN (SELECT member_code FROM surveys WHERE survey_status = 1)
-- This is the inner half of the public report and of every /records level.
-- Covering: status filter, grouping column, and the MAX() target all in one index.
SET @sql := IF((SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='surveys' AND INDEX_NAME='idx_surveys_status_member')=0,
  'ALTER TABLE surveys ADD KEY idx_surveys_status_member (survey_status, member_code, survey_id)', 'DO 0');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

-- 3.3  surveys (district_id, survey_status) and (block_id, survey_status)
-- dashboard.routes.js:104/126/133 filter by the scoped district/block and then
-- aggregate. The existing idx_surveys_district / _block stop at the geo column.
SET @sql := IF((SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='surveys' AND INDEX_NAME='idx_surveys_district_status')=0,
  'ALTER TABLE surveys ADD KEY idx_surveys_district_status (district_id, survey_status)', 'DO 0');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @sql := IF((SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='surveys' AND INDEX_NAME='idx_surveys_block_status')=0,
  'ALTER TABLE surveys ADD KEY idx_surveys_block_status (block_id, survey_status)', 'DO 0');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

-- 3.4  surveys (surveyed_by, panchayat_id)
-- cadre.routes.js:242  WHERE s.surveyed_by = ? GROUP BY panchayat_id
-- The cadre's own "My Stats" page. idx_surveys_surveyor covers the filter;
-- adding panchayat_id lets the grouping come from the index too.
SET @sql := IF((SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='surveys' AND INDEX_NAME='idx_surveys_surveyor_gp')=0,
  'ALTER TABLE surveys ADD KEY idx_surveys_surveyor_gp (surveyed_by, panchayat_id)', 'DO 0');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

-- --- 3.5-3.9  the /dashboard drill-down chain -----------------------------
-- dashboard.routes.js /drilldown walks District -> Block -> GP -> Village ->
-- SHG -> Member. Every level filters on the PARENT geo column and groups (or
-- orders) by the CHILD one. The existing idx_surveys_* indexes are all single
-- column, so they answer the filter and then leave MySQL to build a temp table
-- and sort — EXPLAIN shows "Using temporary" at the block/GP/village/SHG levels
-- and "Using filesort" at the member level. Each parent+child pair below turns
-- that into a single ordered index read.

-- 3.5  block level: WHERE s.district_id = ? GROUP BY s.block_id   (line 180)
SET @sql := IF((SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='surveys' AND INDEX_NAME='idx_surveys_district_block')=0,
  'ALTER TABLE surveys ADD KEY idx_surveys_district_block (district_id, block_id)', 'DO 0');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

-- 3.6  GP level: WHERE s.block_id = ? GROUP BY s.panchayat_id     (line 192)
SET @sql := IF((SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='surveys' AND INDEX_NAME='idx_surveys_block_gp')=0,
  'ALTER TABLE surveys ADD KEY idx_surveys_block_gp (block_id, panchayat_id)', 'DO 0');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

-- 3.7  village level: WHERE s.panchayat_id = ? GROUP BY s.village_id (line 204)
SET @sql := IF((SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='surveys' AND INDEX_NAME='idx_surveys_gp_village')=0,
  'ALTER TABLE surveys ADD KEY idx_surveys_gp_village (panchayat_id, village_id)', 'DO 0');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

-- 3.8  SHG level: WHERE s.village_id = ? GROUP BY s.shg_code      (line 216)
SET @sql := IF((SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='surveys' AND INDEX_NAME='idx_surveys_village_shg')=0,
  'ALTER TABLE surveys ADD KEY idx_surveys_village_shg (village_id, shg_code)', 'DO 0');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

-- 3.9  member level: WHERE shg_code = ? ORDER BY survey_date DESC (line 228)
SET @sql := IF((SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='surveys' AND INDEX_NAME='idx_surveys_shg_date')=0,
  'ALTER TABLE surveys ADD KEY idx_surveys_shg_date (shg_code, survey_date)', 'DO 0');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;


-- ===========================================================================
-- STAGE 4 — members. DO NOT RUN until innodb_buffer_pool_size >= 3 GB.
-- ===========================================================================
-- Each of these adds 150-260 MB to a table whose indexes already total
-- 1,410 MB against a 256 MB buffer pool. Added now they will evict more than
-- they save. Added after the pool is raised they close the last real gaps.
--
-- Migration 016 built covering (geo, flood_affected) indexes for district,
-- block and panchayat — but NOT for village or shg, which is why the two
-- deepest levels of /records are the slowest.

-- 4.1  members (village_id, flood_affected)
-- records.routes.js impactQuery at the village level groups on
-- COALESCE(m.village_id, msh.village_id) and filters m.panchayat_id.
-- Completes the set 016 started. Est. +150 MB.
-- SET @sql := IF((SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='members' AND INDEX_NAME='idx_members_village_flood')=0,
--   'ALTER TABLE members ADD KEY idx_members_village_flood (village_id, flood_affected)', 'DO 0');
-- PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

-- 4.2  members (shg_code, flood_affected)
-- records.routes.js:845  WHERE m.shg_code = ? AND m.flood_affected = 1
-- records.routes.js:862  m.shg_code IN (SELECT shg_code FROM shg WHERE village_id = ?)
-- The SHG level of /records and the survey form's member picker. Est. +195 MB.
-- SET @sql := IF((SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='members' AND INDEX_NAME='idx_members_shg_flood')=0,
--   'ALTER TABLE members ADD KEY idx_members_shg_flood (shg_code, flood_affected)', 'DO 0');
-- PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

-- 4.3  members (shg_code, member_name)
-- lookup.routes.js:225 and mis.routes.js:410 both do
-- "WHERE m.shg_code = ? ORDER BY m.member_name". Removes the filesort.
-- Only worth it if 4.2 is NOT enough on its own — measure first, because
-- member_name is a 150-char column and this is the most expensive index here.
-- Est. +260 MB.
-- SET @sql := IF((SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='members' AND INDEX_NAME='idx_members_shg_name')=0,
--   'ALTER TABLE members ADD KEY idx_members_shg_name (shg_code, member_name)', 'DO 0');
-- PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;


-- ===========================================================================
-- NOT RECOMMENDED — deliberately left out
-- ===========================================================================
-- * members (district_id, flood_affected, mmua_grant) etc. — widening the 016
--   covering indexes to include mmua_grant would make the MMUA joins covering,
--   but adds ~40 MB each for a column used by two aggregates. Fix the unscoped
--   query instead (see below); it is 200x better for free.
--
-- * An index for "SELECT district_id, COUNT(*) FROM members GROUP BY district_id"
--   (mis.routes.js:272). EXPLAIN already shows type=index / "Using index" — it
--   is an index-only scan of all 3.84M entries and takes 3.7s. No index makes
--   a full-table GROUP BY fast; this needs caching or a summary table, not an index.
--
-- * members.member_code — the existing 8-column index (member_code, shg_code,
--   district_id, block_id, panchayat_id, village_id, flood_affected, mmua_grant)
--   is 240 MB and only its first column is ever used for seeking. Replacing it
--   with UNIQUE (member_code) would reclaim ~150 MB AND enforce the uniqueness
--   that member_code is assumed to have everywhere in the app (there are 0
--   duplicates today). Left out of this file because swapping a 3.8M-row index
--   deserves its own maintenance window:
--     ALTER TABLE members ADD UNIQUE KEY uk_members_member_code (member_code);
--     ALTER TABLE members DROP KEY member_code;
--
-- ===========================================================================
-- TWO QUERY BUGS THAT NO INDEX CAN FIX
-- ===========================================================================
-- 1. records.routes.js impactQuery, the `mg` (MMUA) derived table has no
--    scope filter — every other derived table in the same query is scoped by
--    ${memberWhere}, this one only has "WHERE m.flood_affected IN (1,2)".
--    So every /records page at every level aggregates the whole state.
--    Measured at village level: 1,594 ms returning 1,008 groups, versus 8 ms
--    returning the 5 groups actually used. Adding ${memberWhere} to it is a
--    one-line change worth ~200x.
--
-- 2. mis.routes.js:270-273, the district landing page runs
--    "SELECT district_id, COUNT(*) FROM shg GROUP BY district_id" and the same
--    over members with no WHERE clause: 214 ms + 3,709 ms on every load.
