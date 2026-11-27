-- Superseded by members.flood_affected, which is now tagged directly from the
-- SHG member picker (independent of whether a survey has been submitted).
ALTER TABLE surveys
  DROP COLUMN overall_affected;
