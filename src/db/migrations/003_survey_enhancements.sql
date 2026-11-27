-- Guardian name for cadre registration auto-fill (member lookup)
ALTER TABLE members ADD COLUMN relation_name VARCHAR(150) NULL AFTER father_husband;

-- Livestock: separate "total owned" from "lost" (existing livestock_* columns become the loss count)
ALTER TABLE surveys
  ADD COLUMN livestock_cow_total     INT NULL AFTER livestock_cow,
  ADD COLUMN livestock_pig_total     INT NULL AFTER livestock_pig,
  ADD COLUMN livestock_goat_total    INT NULL AFTER livestock_goat,
  ADD COLUMN livestock_duck_total    INT NULL AFTER livestock_duck,
  ADD COLUMN livestock_chicken_total INT NULL AFTER livestock_chicken;

ALTER TABLE surveys ADD COLUMN mmua_fund_received TINYINT(1) NOT NULL DEFAULT 0 AFTER agey_outstanding;
