-- surveys: an index that lets "validate = 1" (or IN (1,2)) be SEEKED rather
-- than scanned for.
--
-- WHY THIS ONE, out of everything indexing could touch
-- ------------------------------------------------------------------
-- Four route files (moratorium, restoration, validation, records) compute
-- "the latest survey per member" as a derived table, then filter it down —
-- restoration's and moratorium's eligibility checks both filter on
-- `validate = 1` as a genuine row-eliminating WHERE clause, not just inside a
-- conditional aggregate. `validate` had NO index at all, so every one of those
-- filters forced a full scan-and-check of the whole surveys table before the
-- eligible handful of rows could be found.
--
-- That handful is not hypothetical: as of writing, survey_id.validate = 1 on
-- only 8 rows out of 115,908 (validate IN (1,2) on 10) — this is about as
-- selective as a column gets. member_code rides along in the same index so the
-- self-join back from "the max survey_id per member" to the full row (used by
-- every one of those four files) can also be served from it, rather than a
-- second unindexed pass.
--
-- MEASURED, not assumed (scratch-tested locally before writing this file, then
-- reverted so the numbers are honest):
--   restoration's per-block eligible-member query   2.78s -> 1.35s
--   moratorium's per-block eligible-GP query         2.40s -> 1.32s
-- Both real production query shapes, both roughly halved.
--
-- WHAT THIS DOES NOT FIX, so nobody mistakes it for the whole story
-- ------------------------------------------------------------------
-- The remaining ~1.3s in both cases above is the OTHER half of the same
-- pattern: the inner "MAX(survey_id) GROUP BY member_code" that finds each
-- member's latest survey is computed UNSCOPED in all four files — it walks
-- every one of the ~115,908 survey rows even when the caller only wants one
-- block's worth. No index removes that cost, because there is no WHERE clause
-- on it for an index to seek against; the fix there is scoping the subquery
-- itself (e.g. adding a block_id filter before the GROUP BY), which is a
-- query-shape change to business logic, not an index, and is left for a
-- separate change.
--
-- Guarded so a re-run is a no-op. No CHARSET/COLLATE named: inherits the
-- database default like every other index here.

SET @sql := IF(
  (SELECT COUNT(*) FROM information_schema.statistics
    WHERE table_schema = DATABASE() AND table_name = 'surveys'
      AND index_name = 'idx_surveys_validate') = 0,
  'CREATE INDEX idx_surveys_validate ON surveys (validate, member_code)',
  'DO 0');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;
