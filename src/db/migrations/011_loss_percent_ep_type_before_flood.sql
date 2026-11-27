-- Damaged Type (Partial/Fully) removed from Agriculture, Enterprise, and
-- Livestock tabs entirely — superseded by the per-item loss % sliders /
-- before-flood counts introduced below.
ALTER TABLE surveys
  DROP COLUMN agriculture_damage_type,
  DROP COLUMN enterprise_damage_type,
  DROP COLUMN livestock_damage_type;

-- Agriculture: each crop/fishery item gets a 1-100 loss % slider alongside its
-- existing loss amount; agriculture_avg_loss_percent is the simple average of
-- the five (stored, not just computed client-side, for reporting).
ALTER TABLE surveys
  ADD COLUMN agriculture_paddy_loss_percent TINYINT UNSIGNED NULL AFTER agriculture_paddy_loss_amount,
  ADD COLUMN agriculture_vegetables_loss_percent TINYINT UNSIGNED NULL AFTER agriculture_vegetables_loss_amount,
  ADD COLUMN agriculture_horticulture_loss_percent TINYINT UNSIGNED NULL AFTER agriculture_horticulture_loss_amount,
  ADD COLUMN agriculture_bee_keeping_loss_percent TINYINT UNSIGNED NULL AFTER agriculture_bee_keeping_loss_amount,
  ADD COLUMN agriculture_fishery_loss_percent TINYINT UNSIGNED NULL AFTER agriculture_fishery_loss_amount,
  ADD COLUMN agriculture_avg_loss_percent DECIMAL(5,2) NULL AFTER agriculture_total_loss_amount;

-- Enterprise: each particular now also records an EP type classification.
ALTER TABLE surveys
  ADD COLUMN enterprise_handloom_ep_type ENUM('SVEP','OSF','MED','General') NULL AFTER enterprise_handloom_affected,
  ADD COLUMN enterprise_food_processing_ep_type ENUM('SVEP','OSF','MED','General') NULL AFTER enterprise_food_processing_affected,
  ADD COLUMN enterprise_shop_ep_type ENUM('SVEP','OSF','MED','General') NULL AFTER enterprise_shop_affected,
  ADD COLUMN enterprise_agey_vehicle_ep_type ENUM('SVEP','OSF','MED','General') NULL AFTER enterprise_agey_vehicle_affected,
  ADD COLUMN enterprise_sakhi_express_ep_type ENUM('SVEP','OSF','MED','General') NULL AFTER enterprise_sakhi_express_affected;

-- Livestock: a 1-100 "before flood" count alongside the existing loss count
-- and loss amount, plus an overall loss % (total loss count / total before-
-- flood count across all five types).
ALTER TABLE surveys
  ADD COLUMN livestock_cow_before_flood TINYINT UNSIGNED NULL AFTER enterprise_total_loss_amount,
  ADD COLUMN livestock_pig_before_flood TINYINT UNSIGNED NULL AFTER livestock_cow_loss_amount,
  ADD COLUMN livestock_goat_before_flood TINYINT UNSIGNED NULL AFTER livestock_pig_loss_amount,
  ADD COLUMN livestock_backyard_chicken_before_flood TINYINT UNSIGNED NULL AFTER livestock_goat_loss_amount,
  ADD COLUMN livestock_broiler_before_flood TINYINT UNSIGNED NULL AFTER livestock_backyard_chicken_loss_amount,
  ADD COLUMN livestock_loss_percent DECIMAL(5,2) NULL AFTER livestock_total_loss_amount;

-- Loans: SHG Loan and PMFME Loan now also capture a bank name (Individual
-- Bank Loan's existing bank_name field is reused as-is, now driven by a
-- dropdown client-side instead of free text).
ALTER TABLE surveys
  ADD COLUMN shg_loan_bank_name VARCHAR(150) NULL AFTER shg_loan_outstanding,
  ADD COLUMN pmfme_bank_name VARCHAR(150) NULL AFTER pmfme_outstanding;
