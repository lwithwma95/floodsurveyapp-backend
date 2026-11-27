-- Restoration form, fourth pass:
--
-- 1. The nine Livestock/Fishery columns that migrations 032/033 already
--    retired (stopped writing to, but kept for history) are now dropped
--    outright: livestock_intended_cow/pig/goat/backyard_chicken/broiler,
--    restocking_requirement_no, restocking_cost, fish_stock_lost_kg,
--    fishery_restocking_cost.
--
-- 2. Every column behind sections E (Economic / Financial Summary) and F
--    (Support & Priority) — both retired from the form itself two passes ago
--    — is dropped too: relief_compensation_received, source_of_relief,
--    shg_savings_available, total_estimated_loss, loss_support_gap,
--    priority_need, priority_need_items, scheme_linkage, remarks.
--
--    total_estimated_loss and loss_support_gap going away also retires
--    Priority Rank: it was never its own column (computed on read, RANK()
--    over loss_support_gap, see priorityRankMap() / the RANKED CTE in
--    restorationRecords.routes.js), and with the column it ranked by gone
--    there is nothing left to compute it from. The application code that
--    read/computed it is removed in the same change as this migration.
--
-- The one row in the dev restorations table at the time this was written
-- carries real figures only in total_estimated_loss/loss_support_gap
-- (₹1,481,000 each) — every other column in this list is already NULL on it.
--
-- Guarded per-column so a re-run, or running against a database at a
-- different point in this history, is a no-op.

SET @sql := IF((SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'restorations' AND column_name = 'livestock_intended_cow') > 0,
  'ALTER TABLE restorations DROP COLUMN livestock_intended_cow', 'DO 0');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql := IF((SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'restorations' AND column_name = 'livestock_intended_pig') > 0,
  'ALTER TABLE restorations DROP COLUMN livestock_intended_pig', 'DO 0');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql := IF((SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'restorations' AND column_name = 'livestock_intended_goat') > 0,
  'ALTER TABLE restorations DROP COLUMN livestock_intended_goat', 'DO 0');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql := IF((SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'restorations' AND column_name = 'livestock_intended_backyard_chicken') > 0,
  'ALTER TABLE restorations DROP COLUMN livestock_intended_backyard_chicken', 'DO 0');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql := IF((SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'restorations' AND column_name = 'livestock_intended_broiler') > 0,
  'ALTER TABLE restorations DROP COLUMN livestock_intended_broiler', 'DO 0');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql := IF((SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'restorations' AND column_name = 'restocking_requirement_no') > 0,
  'ALTER TABLE restorations DROP COLUMN restocking_requirement_no', 'DO 0');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql := IF((SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'restorations' AND column_name = 'restocking_cost') > 0,
  'ALTER TABLE restorations DROP COLUMN restocking_cost', 'DO 0');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql := IF((SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'restorations' AND column_name = 'fish_stock_lost_kg') > 0,
  'ALTER TABLE restorations DROP COLUMN fish_stock_lost_kg', 'DO 0');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql := IF((SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'restorations' AND column_name = 'fishery_restocking_cost') > 0,
  'ALTER TABLE restorations DROP COLUMN fishery_restocking_cost', 'DO 0');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql := IF((SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'restorations' AND column_name = 'relief_compensation_received') > 0,
  'ALTER TABLE restorations DROP COLUMN relief_compensation_received', 'DO 0');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql := IF((SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'restorations' AND column_name = 'source_of_relief') > 0,
  'ALTER TABLE restorations DROP COLUMN source_of_relief', 'DO 0');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql := IF((SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'restorations' AND column_name = 'shg_savings_available') > 0,
  'ALTER TABLE restorations DROP COLUMN shg_savings_available', 'DO 0');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- idx_restorations_rank indexes (loss_support_gap, total_estimated_loss) —
-- drop the index before the columns it covers, or MySQL refuses the column
-- drop with "needed in a foreign key constraint" / composite-index error on
-- some server versions.
SET @sql := IF((SELECT COUNT(*) FROM information_schema.statistics WHERE table_schema = DATABASE() AND table_name = 'restorations' AND index_name = 'idx_restorations_rank') > 0,
  'ALTER TABLE restorations DROP INDEX idx_restorations_rank', 'DO 0');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql := IF((SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'restorations' AND column_name = 'total_estimated_loss') > 0,
  'ALTER TABLE restorations DROP COLUMN total_estimated_loss', 'DO 0');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql := IF((SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'restorations' AND column_name = 'loss_support_gap') > 0,
  'ALTER TABLE restorations DROP COLUMN loss_support_gap', 'DO 0');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql := IF((SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'restorations' AND column_name = 'priority_need') > 0,
  'ALTER TABLE restorations DROP COLUMN priority_need', 'DO 0');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql := IF((SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'restorations' AND column_name = 'priority_need_items') > 0,
  'ALTER TABLE restorations DROP COLUMN priority_need_items', 'DO 0');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql := IF((SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'restorations' AND column_name = 'scheme_linkage') > 0,
  'ALTER TABLE restorations DROP COLUMN scheme_linkage', 'DO 0');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql := IF((SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'restorations' AND column_name = 'remarks') > 0,
  'ALTER TABLE restorations DROP COLUMN remarks', 'DO 0');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;
