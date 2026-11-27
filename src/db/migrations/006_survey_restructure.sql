-- Agriculture: itemized crop checkboxes (Paddy/Vegetables/Horticulture/Bee Keeping)
-- plus a separate Fishery item with its own pond-area field, replacing the old
-- single crop_type + area_affected_katha + agriculture_loss_amount fields.
ALTER TABLE surveys
  ADD COLUMN agriculture_damage_type ENUM('Partial','Fully') NULL AFTER agriculture_affected,
  ADD COLUMN agriculture_paddy_affected TINYINT(1) NOT NULL DEFAULT 0 AFTER area_affected_bigha,
  ADD COLUMN agriculture_paddy_loss_amount DECIMAL(12,2) NULL AFTER agriculture_paddy_affected,
  ADD COLUMN agriculture_vegetables_affected TINYINT(1) NOT NULL DEFAULT 0 AFTER agriculture_paddy_loss_amount,
  ADD COLUMN agriculture_vegetables_loss_amount DECIMAL(12,2) NULL AFTER agriculture_vegetables_affected,
  ADD COLUMN agriculture_horticulture_affected TINYINT(1) NOT NULL DEFAULT 0 AFTER agriculture_vegetables_loss_amount,
  ADD COLUMN agriculture_horticulture_loss_amount DECIMAL(12,2) NULL AFTER agriculture_horticulture_affected,
  ADD COLUMN agriculture_bee_keeping_affected TINYINT(1) NOT NULL DEFAULT 0 AFTER agriculture_horticulture_loss_amount,
  ADD COLUMN agriculture_bee_keeping_loss_amount DECIMAL(12,2) NULL AFTER agriculture_bee_keeping_affected,
  ADD COLUMN agriculture_fishery_affected TINYINT(1) NOT NULL DEFAULT 0 AFTER agriculture_bee_keeping_loss_amount,
  ADD COLUMN agriculture_fishery_pond_area_bigha DECIMAL(3,1) NULL AFTER agriculture_fishery_affected,
  ADD COLUMN agriculture_fishery_loss_amount DECIMAL(12,2) NULL AFTER agriculture_fishery_pond_area_bigha,
  ADD COLUMN agriculture_total_loss_amount DECIMAL(12,2) NULL AFTER agriculture_fishery_loss_amount;

ALTER TABLE surveys
  DROP COLUMN area_affected_katha,
  DROP COLUMN crop_type,
  DROP COLUMN agriculture_loss_amount;

-- Enterprise: itemized loss table (Handloom/Food Processing/Shop split into
-- Product + Machinery loss; AGEY Vehicle/Sakhi Express as single-amount items),
-- replacing the old enterprise_type + enterprise_loss_amount + damage_nature.
ALTER TABLE surveys
  ADD COLUMN enterprise_damage_type ENUM('Partial','Fully') NULL AFTER enterprise_affected,
  ADD COLUMN enterprise_handloom_affected TINYINT(1) NOT NULL DEFAULT 0 AFTER enterprise_damage_type,
  ADD COLUMN enterprise_handloom_product_loss_amount DECIMAL(12,2) NULL AFTER enterprise_handloom_affected,
  ADD COLUMN enterprise_handloom_machinery_loss_amount DECIMAL(12,2) NULL AFTER enterprise_handloom_product_loss_amount,
  ADD COLUMN enterprise_food_processing_affected TINYINT(1) NOT NULL DEFAULT 0 AFTER enterprise_handloom_machinery_loss_amount,
  ADD COLUMN enterprise_food_processing_product_loss_amount DECIMAL(12,2) NULL AFTER enterprise_food_processing_affected,
  ADD COLUMN enterprise_food_processing_machinery_loss_amount DECIMAL(12,2) NULL AFTER enterprise_food_processing_product_loss_amount,
  ADD COLUMN enterprise_shop_affected TINYINT(1) NOT NULL DEFAULT 0 AFTER enterprise_food_processing_machinery_loss_amount,
  ADD COLUMN enterprise_shop_product_loss_amount DECIMAL(12,2) NULL AFTER enterprise_shop_affected,
  ADD COLUMN enterprise_shop_machinery_loss_amount DECIMAL(12,2) NULL AFTER enterprise_shop_product_loss_amount,
  ADD COLUMN enterprise_agey_vehicle_affected TINYINT(1) NOT NULL DEFAULT 0 AFTER enterprise_shop_machinery_loss_amount,
  ADD COLUMN enterprise_agey_vehicle_loss_amount DECIMAL(12,2) NULL AFTER enterprise_agey_vehicle_affected,
  ADD COLUMN enterprise_sakhi_express_affected TINYINT(1) NOT NULL DEFAULT 0 AFTER enterprise_agey_vehicle_loss_amount,
  ADD COLUMN enterprise_sakhi_express_loss_amount DECIMAL(12,2) NULL AFTER enterprise_sakhi_express_affected,
  ADD COLUMN enterprise_total_loss_amount DECIMAL(12,2) NULL AFTER enterprise_sakhi_express_loss_amount;

ALTER TABLE surveys
  DROP COLUMN enterprise_type,
  DROP COLUMN enterprise_loss_amount,
  DROP COLUMN damage_nature;

-- Livestock: drop Total Owned / Unit Price (only Loss Count + Loss Amount remain,
-- Loss Amount now entered directly instead of computed from a unit price), and
-- drop the long-unused duck/chicken columns superseded by backyard_chicken/broiler
-- back in migration 005.
ALTER TABLE surveys
  ADD COLUMN livestock_damage_type ENUM('Partial','Fully') NULL AFTER enterprise_total_loss_amount,
  ADD COLUMN livestock_total_loss_amount DECIMAL(12,2) NULL AFTER livestock_broiler_loss_amount;

ALTER TABLE surveys
  DROP COLUMN livestock_cow_total,
  DROP COLUMN livestock_cow_unit_price,
  DROP COLUMN livestock_pig_total,
  DROP COLUMN livestock_pig_unit_price,
  DROP COLUMN livestock_goat_total,
  DROP COLUMN livestock_goat_unit_price,
  DROP COLUMN livestock_backyard_chicken_total,
  DROP COLUMN livestock_backyard_chicken_unit_price,
  DROP COLUMN livestock_broiler_total,
  DROP COLUMN livestock_broiler_unit_price,
  DROP COLUMN livestock_duck,
  DROP COLUMN livestock_duck_total,
  DROP COLUMN livestock_chicken,
  DROP COLUMN livestock_chicken_total;

-- Loans: MMUA Fund Received is no longer collected.
ALTER TABLE surveys
  DROP COLUMN mmua_fund_received;
