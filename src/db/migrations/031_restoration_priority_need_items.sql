-- Restoration: what, specifically, the Priority Need is for.
--
-- Priority Need already records the KIND of help a household wants — seed and
-- input support, livestock restocking, cash assistance. It never recorded which
-- crop, which animal or which cost that help is meant to cover, so two plans
-- reading "Seed/Input Support" could mean potato seed and mustard seed and
-- nothing distinguished them.
--
-- The form now asks a follow-up whose options are drawn from the plan's own
-- answers: the crops actually chosen, the animals actually lost, the costs
-- actually entered. Most needs take one answer; "Multiple Needs" takes several,
-- which is what makes it different from the single-purpose needs.
--
-- Stored as the chosen LABELS joined by ", " rather than as ids: the options are
-- generated from the plan itself and have no id space of their own, and a
-- spreadsheet export of "Potato, Cattle" is readable where a list of numbers
-- would not be. 500 characters is far more than the widest possible union of
-- five crops, five animals and six costs.
--
-- NULLable: a need whose options are all empty — cash assistance on a plan with
-- no costs entered — has nothing to record, and rows saved before this column
-- existed have no answer. NULL keeps "nothing to ask" distinct from "asked and
-- left empty", the same way the other conditional columns here do.
--
-- Guarded so a re-run is a no-op. No CHARSET/COLLATE named: it inherits the
-- database default like every other column here.

SET @sql := IF(
  (SELECT COUNT(*) FROM information_schema.columns
    WHERE table_schema = DATABASE() AND table_name = 'restorations'
      AND column_name = 'priority_need_items') = 0,
  'ALTER TABLE restorations
     ADD COLUMN priority_need_items VARCHAR(500) NULL AFTER priority_need',
  'DO 0');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;
