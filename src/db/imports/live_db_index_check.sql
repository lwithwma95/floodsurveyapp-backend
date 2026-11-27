-- ---------------------------------------------------------------------------
-- READ-ONLY diagnostic. Run this on the LIVE database FIRST.
-- ---------------------------------------------------------------------------
-- Changes nothing. Every statement is a SELECT. Send the output back and the
-- index plan can be narrowed to exactly what that server is missing.
--
-- Why this is needed: the index recommendations so far were measured against
-- the local copy of `flood`. The live server is a different machine (RDS /
-- MariaDB per server/src/config/db.js) and migrations 015-019 are believed
-- never to have run there, so it may be missing indexes the local copy has.
-- Running the "add" scripts blind could either do nothing or do the wrong
-- thing first.
--
-- Usage:  mysql -h HOST -u USER -p DBNAME < live_db_index_check.sql
-- ---------------------------------------------------------------------------

SELECT '=== 1. Which indexes exist, per table ===' AS section;
SELECT TABLE_NAME,
       INDEX_NAME,
       GROUP_CONCAT(COLUMN_NAME ORDER BY SEQ_IN_INDEX) AS columns,
       IF(NON_UNIQUE = 0, 'UNIQUE', '') AS uniq
FROM information_schema.STATISTICS
WHERE TABLE_SCHEMA = DATABASE()
  AND TABLE_NAME IN ('members','surveys','cadres','shg','bank_details','users',
                     'districts','blocks','panchayats','villages','clf','vo')
GROUP BY TABLE_NAME, INDEX_NAME, NON_UNIQUE
ORDER BY TABLE_NAME, INDEX_NAME;

SELECT '=== 2. The four indexes that decide whether /report takes 3s or 30s ===' AS section;
-- Migration 016 built these. If any row below says MISSING, that is the single
-- biggest cause of the slow public report and slow /records, and it outranks
-- everything else in 022_query_indexes.sql.
SELECT idx.name AS required_index,
       IF(s.INDEX_NAME IS NULL, '>>> MISSING <<<', 'present') AS status
FROM (
  SELECT 'idx_members_district_flood'  AS name
  UNION ALL SELECT 'idx_members_block_flood'
  UNION ALL SELECT 'idx_members_panchayat_flood'
  UNION ALL SELECT 'idx_members_flood_affected'
) idx
LEFT JOIN (
  SELECT DISTINCT INDEX_NAME FROM information_schema.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'members'
) s ON s.INDEX_NAME = idx.name;

SELECT '=== 3. Does members.mmua_grant exist? (migration 017) ===' AS section;
-- Not an index. If this says MISSING, the member picker and full-export return
-- 500 "Unknown column" and no amount of indexing helps. Fix this before indexes.
SELECT IF(COUNT(*) = 0, '>>> MISSING - run migration 017 first <<<', 'present') AS mmua_grant_column
FROM information_schema.COLUMNS
WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'members' AND COLUMN_NAME = 'mmua_grant';

SELECT '=== 4. Buffer pool vs table size — decides if Stage 4 is safe ===' AS section;
-- Rule of thumb: if members(data+index) is larger than the buffer pool, adding
-- more indexes to members can make the server SLOWER. Compare the two numbers.
SELECT ROUND(@@innodb_buffer_pool_size / 1048576) AS buffer_pool_mb;
SELECT TABLE_NAME,
       TABLE_ROWS,
       ROUND(DATA_LENGTH  / 1048576) AS data_mb,
       ROUND(INDEX_LENGTH / 1048576) AS index_mb,
       ROUND((DATA_LENGTH + INDEX_LENGTH) / 1048576) AS total_mb
FROM information_schema.TABLES
WHERE TABLE_SCHEMA = DATABASE()
  AND TABLE_NAME IN ('members','shg','bank_details','surveys','cadres')
ORDER BY (DATA_LENGTH + INDEX_LENGTH) DESC;

SELECT '=== 5. How big is surveys? Decides urgency of the Stage 3 indexes ===' AS section;
-- Under ~10k rows: Stage 3 builds instantly, add them now.
-- Over ~200k rows: add them during a quiet window, they will take real time.
SELECT COUNT(*) AS survey_rows,
       SUM(survey_status = 1) AS completed_surveys
FROM surveys;

SELECT '=== 6. Redundant indexes that can be dropped (Stage 1) ===' AS section;
-- Each row returned is an index whose work is already done by a wider index.
-- Dropping them frees memory and speeds up writes, and costs no query plan.
SELECT s.TABLE_NAME, s.INDEX_NAME AS droppable, w.INDEX_NAME AS covered_by
FROM (
  SELECT TABLE_NAME, INDEX_NAME, GROUP_CONCAT(COLUMN_NAME ORDER BY SEQ_IN_INDEX) cols
  FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE()
  GROUP BY TABLE_NAME, INDEX_NAME
) s
JOIN (
  SELECT TABLE_NAME, INDEX_NAME, GROUP_CONCAT(COLUMN_NAME ORDER BY SEQ_IN_INDEX) cols
  FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE()
  GROUP BY TABLE_NAME, INDEX_NAME
) w
  ON w.TABLE_NAME = s.TABLE_NAME
 AND w.INDEX_NAME <> s.INDEX_NAME
 AND w.cols LIKE CONCAT(s.cols, ',%')
WHERE s.INDEX_NAME <> 'PRIMARY'
ORDER BY s.TABLE_NAME, s.INDEX_NAME;

SELECT '=== 7. Tables with no PRIMARY KEY ===' AS section;
SELECT t.TABLE_NAME, t.TABLE_ROWS
FROM information_schema.TABLES t
LEFT JOIN information_schema.STATISTICS s
  ON s.TABLE_SCHEMA = t.TABLE_SCHEMA AND s.TABLE_NAME = t.TABLE_NAME AND s.INDEX_NAME = 'PRIMARY'
WHERE t.TABLE_SCHEMA = DATABASE() AND t.TABLE_TYPE = 'BASE TABLE' AND s.INDEX_NAME IS NULL;

SELECT '=== 8. Duplicate-key checks, needed before adding any UNIQUE ===' AS section;
SELECT 'members.member_code' AS candidate_key,
       (SELECT COUNT(*) FROM (SELECT member_code FROM members GROUP BY member_code HAVING COUNT(*) > 1) x) AS duplicates
UNION ALL
SELECT 'clf.clf_code',
       (SELECT COUNT(*) FROM (SELECT clf_code FROM clf GROUP BY clf_code HAVING COUNT(*) > 1) x);
