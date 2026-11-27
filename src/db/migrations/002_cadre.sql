-- Cadre registration/approval model: a dedicated `cadres` table (self-registration,
-- Block Admin approval) replacing the earlier admin-provisioned `users` cadre role.

CREATE TABLE IF NOT EXISTS roles (
  role_id   INT AUTO_INCREMENT PRIMARY KEY,
  role_name VARCHAR(100) NOT NULL UNIQUE,
  tier      ENUM('block','clf_vo') NOT NULL
) ENGINE=InnoDB;

INSERT INTO roles (role_name, tier) VALUES
  ('Jeevika Sakhi', 'block'),
  ('Bank Sakhi', 'block'),
  ('Krishi Sakhi', 'block'),
  ('Pashu Sakhi', 'block'),
  ('Bima Sakhi', 'block'),
  ('Digipay Sakhi', 'block'),
  ('CRP-EP', 'block'),
  ('Community Auditor (CLF/VO)', 'clf_vo'),
  ('Master Book Keeper (CLF/VO)', 'clf_vo'),
  ('Vitta Sakhi', 'block'),
  ('Sanjog Sakhi', 'block'),
  ('MCP Trainer', 'block'),
  ('Matsya Sakhi', 'block'),
  ('Business Development Support Persons (BDSP)', 'block')
ON DUPLICATE KEY UPDATE role_name = role_name;

CREATE TABLE IF NOT EXISTS cadres (
  cadre_id          INT AUTO_INCREMENT PRIMARY KEY,
  member_code       BIGINT NULL UNIQUE,
  name              VARCHAR(150) NOT NULL,
  guardian_name     VARCHAR(100) NULL,
  phone             VARCHAR(15) NOT NULL UNIQUE,
  email             VARCHAR(150) NULL,
  date_of_birth     DATE NOT NULL,
  gender            ENUM('male','female','other') NULL,
  primary_role_id   INT NOT NULL,
  secondary_role_id INT NULL,
  district_id       VARCHAR(10) NOT NULL,
  block_id          VARCHAR(10) NOT NULL,
  clf_code          VARCHAR(20) NULL,
  vo_code           VARCHAR(20) NULL,
  status            ENUM('pending','approved','rejected') NOT NULL DEFAULT 'pending',
  created_at        DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  approved_by       INT NULL,
  approved_at       DATETIME NULL,
  KEY idx_cadres_district (district_id),
  KEY idx_cadres_block (block_id),
  KEY idx_cadres_status (status),
  KEY idx_cadres_primary_role (primary_role_id),
  KEY idx_cadres_secondary_role (secondary_role_id),
  KEY idx_cadres_approved_by (approved_by)
) ENGINE=InnoDB;

ALTER TABLE users MODIFY COLUMN role ENUM('state_admin','district_admin','block_admin') NOT NULL;
