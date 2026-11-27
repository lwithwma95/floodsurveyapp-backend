-- Backfill members.village_id from the member's SHG.
--
-- The source import left village_id NULL on ~342k members (about 9% of the
-- table) while populating it on every one of their SHGs. An SHG belongs to
-- exactly one village, so the SHG row is an authoritative source for the
-- members in it.
--
-- Why it matters
-- --------------
-- The cadre survey form merges the selected member's record over the form, so
-- a NULL village_id there wiped the Village the cadre had just chosen from the
-- dropdown, and POST /surveys then rejected the submit with
-- "district_id, block_id, panchayat_id, village_id, ... are required" — while
-- the dropdowns visibly showed a village. It also left the Village column blank
-- for those members in /records and in the full-details export.
--
-- SurveyForm.jsx keeps a client-side fallback for the same case. That stays:
-- it covers the 18 members below whose shg_code matches no SHG row, and any
-- future import that reintroduces the gap. This migration fixes the stored data
-- so every other screen (records, exports, drill-downs) is correct too.
--
-- Scope of the change, measured before writing this:
--     342,041  members with NULL village_id
--     342,023  resolvable from their SHG   <- updated here
--          18  shg_code matches no SHG row <- left NULL, nothing to copy from
--           0  SHG's own village_id is NULL
--
-- panchayat_id needs no equivalent backfill; it is already fully populated.
--
-- Idempotent: the WHERE clause only ever matches rows that are still NULL, so
-- re-running is a no-op. Rows that already have a village_id are never touched,
-- so this cannot overwrite good data.

UPDATE members m
JOIN shg sh ON sh.shg_code = m.shg_code
SET m.village_id = sh.village_id
WHERE m.village_id IS NULL
  AND sh.village_id IS NOT NULL;
