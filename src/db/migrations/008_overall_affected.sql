-- Top-level Affected / Not Affected choice, set from the "Affected" / "Not
-- Affected" buttons on the SHG member picker when the cadre selects who to
-- survey (distinct from the per-category agriculture/enterprise/house flags).
ALTER TABLE surveys
  ADD COLUMN overall_affected ENUM('Yes','No') NULL AFTER mobile_number;
