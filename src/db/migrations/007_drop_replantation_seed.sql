-- Possibility of Replantation / Seed Required fields removed from the
-- Agriculture Loss tab; no longer collected.
ALTER TABLE surveys
  DROP COLUMN replantation_possible,
  DROP COLUMN seed_required,
  DROP COLUMN seed_qty_kg;
