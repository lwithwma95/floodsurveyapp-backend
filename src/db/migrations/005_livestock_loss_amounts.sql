-- Agriculture / Enterprise: monetary loss amount alongside the existing detail fields
ALTER TABLE surveys
  ADD COLUMN agriculture_loss_amount DECIMAL(12,2) NULL AFTER crop_type,
  ADD COLUMN enterprise_loss_amount DECIMAL(12,2) NULL AFTER enterprise_type;

-- Livestock: replace Duck/Chicken with Backyard Chicken/Broiler, and add a per-type
-- Unit Price so a monetary Loss Amount (= Unit Price x Loss count) can be computed.
-- The old livestock_duck*/livestock_chicken* columns are left in place (unused) rather
-- than dropped, consistent with how earlier superseded fields were handled.
ALTER TABLE surveys
  ADD COLUMN livestock_cow_unit_price DECIMAL(10,2) NULL AFTER livestock_cow_total,
  ADD COLUMN livestock_cow_loss_amount DECIMAL(12,2) NULL AFTER livestock_cow,
  ADD COLUMN livestock_pig_unit_price DECIMAL(10,2) NULL AFTER livestock_pig_total,
  ADD COLUMN livestock_pig_loss_amount DECIMAL(12,2) NULL AFTER livestock_pig,
  ADD COLUMN livestock_goat_unit_price DECIMAL(10,2) NULL AFTER livestock_goat_total,
  ADD COLUMN livestock_goat_loss_amount DECIMAL(12,2) NULL AFTER livestock_goat,
  ADD COLUMN livestock_backyard_chicken_total INT NULL AFTER livestock_chicken_total,
  ADD COLUMN livestock_backyard_chicken INT NULL AFTER livestock_backyard_chicken_total,
  ADD COLUMN livestock_backyard_chicken_unit_price DECIMAL(10,2) NULL AFTER livestock_backyard_chicken,
  ADD COLUMN livestock_backyard_chicken_loss_amount DECIMAL(12,2) NULL AFTER livestock_backyard_chicken_unit_price,
  ADD COLUMN livestock_broiler_total INT NULL AFTER livestock_backyard_chicken_loss_amount,
  ADD COLUMN livestock_broiler INT NULL AFTER livestock_broiler_total,
  ADD COLUMN livestock_broiler_unit_price DECIMAL(10,2) NULL AFTER livestock_broiler,
  ADD COLUMN livestock_broiler_loss_amount DECIMAL(12,2) NULL AFTER livestock_broiler_unit_price;

-- MMUA: the Outstanding Amount field added last turn is being removed again per
-- direct instruction; table is empty so a hard drop is safe (no data loss).
ALTER TABLE surveys DROP COLUMN mmua_outstanding;
