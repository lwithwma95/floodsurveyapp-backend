-- Restore primary keys and indexes stripped by the live-data dump.
--
-- What happened
-- -------------
-- A dump/reload of live data into `flood` restored rows but not keys. Measured
-- state afterwards:
--     members      3,858,060 rows   NO PRIMARY KEY, 0 indexes
--     shg            364,213 rows   NO PRIMARY KEY, 0 indexes
--     surveys         99,705 rows   NO PRIMARY KEY, 0 indexes
--     villages        28,505 rows   NO PRIMARY KEY, 0 indexes
--     vo              19,769 rows   NO PRIMARY KEY, 0 indexes
--     panchayats       2,722 rows   NO PRIMARY KEY, 0 indexes
--     users               28 rows   NO PRIMARY KEY, no UNIQUE on username
--     roles               18 rows   NO PRIMARY KEY
-- Only bank_details, banks, blocks, cadres and districts kept theirs.
--
-- Effect, measured: a single district's member count took 7.54s and one of the
-- public report's four derived tables took 12.31s. Every query was a full scan
-- of 3.86M rows, and joins between members/shg/surveys were nested full scans.
--
-- members.member_id ALSO lost its AUTO_INCREMENT. That is a correctness bug,
-- not just a slow one: adding a member through /mis would insert member_id 0
-- and then fail on the next insert. Section 1 restores it.
--
-- Index set
-- ---------
-- This is deliberately LEANER than what the live server currently carries.
-- Live has 17 indexes on `members` including one exact duplicate
-- (idx_members_district_flood_affected == idx_members_district_flood), five
-- leftmost-prefix duplicates, and three indexes whose trailing columns add no
-- selectivity (cardinality saturates at column 1). Reproducing that here would
-- waste roughly 700 MB of buffer pool. Ten indexes cover every query in
-- server/src/routes.
--
-- Ordering
-- --------
-- PRIMARY KEYs first, on purpose. InnoDB secondary indexes store the primary
-- key as their row pointer, so building them before the PK exists means they
-- reference the hidden 6-byte rowid and are silently rebuilt when the PK is
-- added. PK first does the work once.
--
-- Every statement is guarded on information_schema and safe to re-run.
-- Expect this to take 20-40 minutes on 3.86M rows. Online DDL: reads keep
-- working throughout.


-- ===========================================================================
-- 1. PRIMARY KEYS  (do these first)
-- ===========================================================================
-- Verified before writing this file: every column below is 100% distinct with
-- zero NULLs, so none of these can fail on duplicate data.

SET @sql := IF((SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='members' AND INDEX_NAME='PRIMARY')=0,
  'ALTER TABLE members ADD PRIMARY KEY (member_id)', 'DO 0');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

-- Restore AUTO_INCREMENT, lost with the primary key. Must run AFTER the PK
-- exists — MySQL rejects an AUTO_INCREMENT column that is not a key.
SET @sql := IF((SELECT EXTRA FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='members' AND COLUMN_NAME='member_id') <> 'auto_increment',
  'ALTER TABLE members MODIFY member_id INT NOT NULL AUTO_INCREMENT', 'DO 0');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @sql := IF((SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='shg' AND INDEX_NAME='PRIMARY')=0,
  'ALTER TABLE shg ADD PRIMARY KEY (shg_code)', 'DO 0');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @sql := IF((SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='surveys' AND INDEX_NAME='PRIMARY')=0,
  'ALTER TABLE surveys ADD PRIMARY KEY (survey_id)', 'DO 0');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @sql := IF((SELECT EXTRA FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='surveys' AND COLUMN_NAME='survey_id') <> 'auto_increment',
  'ALTER TABLE surveys MODIFY survey_id INT NOT NULL AUTO_INCREMENT', 'DO 0');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @sql := IF((SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='villages' AND INDEX_NAME='PRIMARY')=0,
  'ALTER TABLE villages ADD PRIMARY KEY (village_id)', 'DO 0');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @sql := IF((SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='panchayats' AND INDEX_NAME='PRIMARY')=0,
  'ALTER TABLE panchayats ADD PRIMARY KEY (panchayat_id)', 'DO 0');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @sql := IF((SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='vo' AND INDEX_NAME='PRIMARY')=0,
  'ALTER TABLE vo ADD PRIMARY KEY (vo_code)', 'DO 0');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @sql := IF((SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='clf' AND INDEX_NAME='PRIMARY')=0,
  'ALTER TABLE clf ADD PRIMARY KEY (clf_code)', 'DO 0');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @sql := IF((SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='users' AND INDEX_NAME='PRIMARY')=0,
  'ALTER TABLE users ADD PRIMARY KEY (user_id)', 'DO 0');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @sql := IF((SELECT EXTRA FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='users' AND COLUMN_NAME='user_id') <> 'auto_increment',
  'ALTER TABLE users MODIFY user_id INT NOT NULL AUTO_INCREMENT', 'DO 0');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @sql := IF((SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='roles' AND INDEX_NAME='PRIMARY')=0,
  'ALTER TABLE roles ADD PRIMARY KEY (role_id)', 'DO 0');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;


-- ===========================================================================
-- 2. users / roles — login correctness, not just speed
-- ===========================================================================
-- auth.routes.js:18 does "SELECT * FROM users WHERE username = ?" and takes
-- rows[0]. Without a UNIQUE key nothing stops two rows sharing a username, and
-- which one wins a login is then arbitrary. Verified unique in the data today.

SET @sql := IF((SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='users' AND INDEX_NAME='username')=0,
  'ALTER TABLE users ADD UNIQUE KEY username (username)', 'DO 0');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @sql := IF((SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='roles' AND INDEX_NAME='role_name')=0,
  'ALTER TABLE roles ADD UNIQUE KEY role_name (role_name)', 'DO 0');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;


-- ===========================================================================
-- 3. members — the lean ten
-- ===========================================================================

-- 3.1 UNIQUE on member_code. Every surveys/bank_details join goes through this
-- column, and the app assumes throughout that it identifies one member.
-- Verified: 3,858,060 rows, 3,858,060 distinct, 0 NULL.
-- This replaces the wide composite the live server carries as `member_code`
-- (member_code, district_id, block_id, flood_affected, mmua_grant), whose
-- cardinality is already maxed at column 1 — the other four columns add no
-- seek value at all.
SET @sql := IF((SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='members' AND INDEX_NAME='uk_members_member_code')=0,
  'ALTER TABLE members ADD UNIQUE KEY uk_members_member_code (member_code)', 'DO 0');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

-- 3.2-3.5 Geography + flood_affected covering indexes. These are what make
-- /records and /report fast: the aggregates read flood_affected straight from
-- the index instead of fetching ~500k rows.
SET @sql := IF((SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='members' AND INDEX_NAME='idx_members_district_flood')=0,
  'ALTER TABLE members ADD KEY idx_members_district_flood (district_id, flood_affected)', 'DO 0');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @sql := IF((SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='members' AND INDEX_NAME='idx_members_block_flood')=0,
  'ALTER TABLE members ADD KEY idx_members_block_flood (block_id, flood_affected)', 'DO 0');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @sql := IF((SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='members' AND INDEX_NAME='idx_members_panchayat_flood')=0,
  'ALTER TABLE members ADD KEY idx_members_panchayat_flood (panchayat_id, flood_affected)', 'DO 0');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

-- Note the column ORDER here. The live server has (shg_code, member_code,
-- flood_affected), which cannot seek on flood_affected at all because the
-- unconstrained member_code sits between them — and member_code is unique, so
-- it saturates cardinality and makes the index ~3x wider for nothing.
SET @sql := IF((SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='members' AND INDEX_NAME='idx_members_shg_flood')=0,
  'ALTER TABLE members ADD KEY idx_members_shg_flood (shg_code, flood_affected)', 'DO 0');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

-- 3.5b/3.5c Parent-filter + child-group covering indexes for /records.
--
-- Added after benchmarking the restore: impactQuery filters on the PARENT geo
-- column and GROUPS BY the CHILD one. (district_id, flood_affected) answers the
-- filter but not the grouping, so MySQL still fetched every matching row.
-- Putting the child column in between makes the whole aggregate index-only.
--
--   block level (WHERE district_id=? GROUP BY block_id)   2.17s -> 0.11s
--   GP level    (WHERE block_id=? GROUP BY panchayat_id)  0.17s -> 0.01s
--
-- Both now report "Using index" in EXPLAIN. These do NOT make 3.2/3.3
-- redundant: (district_id, flood_affected) is not a prefix of
-- (district_id, block_id, flood_affected), and the district-level aggregate
-- needs flood_affected adjacent to district_id.
SET @sql := IF((SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='members' AND INDEX_NAME='idx_members_district_block_flood')=0,
  'ALTER TABLE members ADD KEY idx_members_district_block_flood (district_id, block_id, flood_affected)', 'DO 0');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @sql := IF((SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='members' AND INDEX_NAME='idx_members_block_gp_flood')=0,
  'ALTER TABLE members ADD KEY idx_members_block_gp_flood (block_id, panchayat_id, flood_affected)', 'DO 0');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

-- 3.6 The MMUA aggregate: WHERE flood_affected IN (1,2), grouped by district,
-- summing mmua_grant. All three columns in one index makes it covering.
SET @sql := IF((SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='members' AND INDEX_NAME='idx_members_flood_district_mmua')=0,
  'ALTER TABLE members ADD KEY idx_members_flood_district_mmua (flood_affected, district_id, mmua_grant)', 'DO 0');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

-- 3.7-3.9 Single-column indexes with no composite partner.
-- village_id: used by the /mis village drill-down and the village fallback.
-- member_name / phone_no: both genuinely used — lookup.routes.js:221 does
-- PREFIX matching (term%, not %term%) on the unscoped member search.
SET @sql := IF((SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='members' AND INDEX_NAME='idx_members_village')=0,
  'ALTER TABLE members ADD KEY idx_members_village (village_id)', 'DO 0');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @sql := IF((SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='members' AND INDEX_NAME='idx_members_name')=0,
  'ALTER TABLE members ADD KEY idx_members_name (member_name)', 'DO 0');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @sql := IF((SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='members' AND INDEX_NAME='idx_members_phone')=0,
  'ALTER TABLE members ADD KEY idx_members_phone (phone_no)', 'DO 0');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;


-- ===========================================================================
-- 4. surveys — now 99,705 rows, no longer a toy table
-- ===========================================================================
-- These were "add them before the drive" advice when surveys held 30 rows.
-- The drive has happened: 99,705 rows, 97,749 completed. They are load-bearing now.

SET @sql := IF((SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='surveys' AND INDEX_NAME='idx_surveys_member_survey')=0,
  'ALTER TABLE surveys ADD KEY idx_surveys_member_survey (member_code, survey_id)', 'DO 0');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @sql := IF((SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='surveys' AND INDEX_NAME='idx_surveys_status_member')=0,
  'ALTER TABLE surveys ADD KEY idx_surveys_status_member (survey_status, member_code, survey_id)', 'DO 0');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @sql := IF((SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='surveys' AND INDEX_NAME='idx_surveys_district_block')=0,
  'ALTER TABLE surveys ADD KEY idx_surveys_district_block (district_id, block_id)', 'DO 0');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @sql := IF((SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='surveys' AND INDEX_NAME='idx_surveys_block_gp')=0,
  'ALTER TABLE surveys ADD KEY idx_surveys_block_gp (block_id, panchayat_id)', 'DO 0');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @sql := IF((SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='surveys' AND INDEX_NAME='idx_surveys_gp_village')=0,
  'ALTER TABLE surveys ADD KEY idx_surveys_gp_village (panchayat_id, village_id)', 'DO 0');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @sql := IF((SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='surveys' AND INDEX_NAME='idx_surveys_village_shg')=0,
  'ALTER TABLE surveys ADD KEY idx_surveys_village_shg (village_id, shg_code)', 'DO 0');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @sql := IF((SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='surveys' AND INDEX_NAME='idx_surveys_shg_date')=0,
  'ALTER TABLE surveys ADD KEY idx_surveys_shg_date (shg_code, survey_date)', 'DO 0');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @sql := IF((SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='surveys' AND INDEX_NAME='idx_surveys_surveyor_gp')=0,
  'ALTER TABLE surveys ADD KEY idx_surveys_surveyor_gp (surveyed_by, panchayat_id)', 'DO 0');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;


-- ===========================================================================
-- 5. shg
-- ===========================================================================
SET @sql := IF((SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='shg' AND INDEX_NAME='idx_shg_village')=0,
  'ALTER TABLE shg ADD KEY idx_shg_village (village_id)', 'DO 0');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @sql := IF((SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='shg' AND INDEX_NAME='idx_shg_panchayat')=0,
  'ALTER TABLE shg ADD KEY idx_shg_panchayat (panchayat_id)', 'DO 0');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @sql := IF((SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='shg' AND INDEX_NAME='idx_shg_district')=0,
  'ALTER TABLE shg ADD KEY idx_shg_district (district_id)', 'DO 0');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

-- Covering for lookup.routes.js:79 — DISTINCT clf_code, clf_name
-- WHERE block_id = ? ORDER BY clf_name. Also serves plain block_id lookups as
-- a prefix, so no separate idx_shg_block is needed.
SET @sql := IF((SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='shg' AND INDEX_NAME='idx_shg_block_clf')=0,
  'ALTER TABLE shg ADD KEY idx_shg_block_clf (block_id, clf_code, clf_name)', 'DO 0');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

-- Covering for lookup.routes.js:93 — DISTINCT vo_code, vo_name
-- WHERE clf_code = ? ORDER BY vo_name. Prefix also serves clf_code lookups.
SET @sql := IF((SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='shg' AND INDEX_NAME='idx_shg_clf_vo')=0,
  'ALTER TABLE shg ADD KEY idx_shg_clf_vo (clf_code, vo_code, vo_name)', 'DO 0');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @sql := IF((SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='shg' AND INDEX_NAME='idx_shg_vo')=0,
  'ALTER TABLE shg ADD KEY idx_shg_vo (vo_code)', 'DO 0');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;


-- ===========================================================================
-- 6. villages / panchayats / vo
-- ===========================================================================
SET @sql := IF((SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='villages' AND INDEX_NAME='idx_villages_panchayat')=0,
  'ALTER TABLE villages ADD KEY idx_villages_panchayat (panchayat_id)', 'DO 0');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @sql := IF((SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='villages' AND INDEX_NAME='idx_villages_block')=0,
  'ALTER TABLE villages ADD KEY idx_villages_block (block_id)', 'DO 0');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @sql := IF((SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='villages' AND INDEX_NAME='idx_villages_district')=0,
  'ALTER TABLE villages ADD KEY idx_villages_district (district_id)', 'DO 0');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @sql := IF((SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='panchayats' AND INDEX_NAME='idx_panchayats_block')=0,
  'ALTER TABLE panchayats ADD KEY idx_panchayats_block (block_id)', 'DO 0');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @sql := IF((SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='panchayats' AND INDEX_NAME='idx_panchayats_district')=0,
  'ALTER TABLE panchayats ADD KEY idx_panchayats_district (district_id)', 'DO 0');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @sql := IF((SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='vo' AND INDEX_NAME='idx_vo_clf')=0,
  'ALTER TABLE vo ADD KEY idx_vo_clf (clf_code)', 'DO 0');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;


-- ===========================================================================
-- 7. users / cadres scope filters
-- ===========================================================================
SET @sql := IF((SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='users' AND INDEX_NAME='idx_users_district')=0,
  'ALTER TABLE users ADD KEY idx_users_district (district_id)', 'DO 0');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @sql := IF((SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='users' AND INDEX_NAME='idx_users_block')=0,
  'ALTER TABLE users ADD KEY idx_users_block (block_id)', 'DO 0');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

-- Cadre login: auth.routes.js:47 WHERE c.phone = ? AND c.date_of_birth = ?
-- `cadres` kept its indexes through the dump but never had one on phone.
SET @sql := IF((SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='cadres' AND INDEX_NAME='idx_cadres_phone_dob')=0,
  'ALTER TABLE cadres ADD KEY idx_cadres_phone_dob (phone, date_of_birth)', 'DO 0');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @sql := IF((SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='cadres' AND INDEX_NAME='idx_cadres_block_status_created')=0,
  'ALTER TABLE cadres ADD KEY idx_cadres_block_status_created (block_id, status, created_at)', 'DO 0');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

-- bank_details kept idx_bank_details_member_code; add id so the three
-- correlated "ORDER BY bd.id LIMIT 1" subqueries in mis.routes.js:403-409
-- become a single index seek instead of a seek-then-sort.
SET @sql := IF((SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='bank_details' AND INDEX_NAME='idx_bank_details_member_id')=0,
  'ALTER TABLE bank_details ADD KEY idx_bank_details_member_id (member_code, id)', 'DO 0');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;
