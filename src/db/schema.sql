-- Flood Assessment System schema (MySQL)
-- Reference / hierarchy tables: no hard FK constraints (source data has occasional
-- orphan references); indexed columns only, for fast lookups + robust bulk import.

CREATE TABLE IF NOT EXISTS districts (
  district_id   VARCHAR(10)  NOT NULL PRIMARY KEY,
  state_id      VARCHAR(5)   NULL,
  district_name VARCHAR(100) NOT NULL,
  district_lgd  VARCHAR(20)  NULL
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS blocks (
  block_id    VARCHAR(10)  NOT NULL PRIMARY KEY,
  district_id VARCHAR(10)  NOT NULL,
  block_name  VARCHAR(150) NOT NULL,
  block_lgd   VARCHAR(20)  NULL,
  KEY idx_blocks_district (district_id)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS panchayats (
  panchayat_id   VARCHAR(10)  NOT NULL PRIMARY KEY,
  block_id       VARCHAR(10)  NOT NULL,
  district_id    VARCHAR(10)  NOT NULL,
  panchayat_name VARCHAR(150) NOT NULL,
  panchayat_lgd  VARCHAR(20)  NULL,
  KEY idx_panchayats_block (block_id),
  KEY idx_panchayats_district (district_id)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS villages (
  village_id   VARCHAR(15)  NOT NULL PRIMARY KEY,
  panchayat_id VARCHAR(10)  NOT NULL,
  block_id     VARCHAR(10)  NOT NULL,
  district_id  VARCHAR(10)  NOT NULL,
  village_name VARCHAR(200) NOT NULL,
  village_lgd  VARCHAR(20)  NULL,
  KEY idx_villages_panchayat (panchayat_id),
  KEY idx_villages_block (block_id),
  KEY idx_villages_district (district_id)
) ENGINE=InnoDB;

-- clf table already exists in the flood DB (district_name, district_id, block_name,
-- block_id, clf_code, clf_name). Just ensure an index on clf_code.
CREATE TABLE IF NOT EXISTS clf (
  district_name VARCHAR(40) NOT NULL,
  district_id   BIGINT      NOT NULL,
  block_name    VARCHAR(40) NOT NULL,
  block_id      BIGINT      NOT NULL,
  clf_code      BIGINT      NOT NULL,
  clf_name      VARCHAR(40) NOT NULL,
  KEY idx_clf_block (block_id),
  KEY idx_clf_district (district_id)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS vo (
  vo_code       VARCHAR(20)  NOT NULL PRIMARY KEY,
  vo_name       VARCHAR(200) NOT NULL,
  clf_code      VARCHAR(20)  NULL,
  gp_name       VARCHAR(150) NULL,
  block_name    VARCHAR(150) NULL,
  district_name VARCHAR(100) NULL,
  region        VARCHAR(50)  NULL,
  KEY idx_vo_clf (clf_code)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS shg (
  shg_code       VARCHAR(20)  NOT NULL PRIMARY KEY,
  shg_id         INT          NULL,
  shg_name       VARCHAR(255) NULL,
  vo_code        VARCHAR(20)  NULL,
  clf_code       VARCHAR(20)  NULL,
  district_id    VARCHAR(10)  NULL,
  block_id       VARCHAR(10)  NULL,
  panchayat_id   VARCHAR(10)  NULL,
  village_id     VARCHAR(15)  NULL,
  member_count   INT          NULL,
  formation_date DATE         NULL,
  category       VARCHAR(50)  NULL,
  KEY idx_shg_vo (vo_code),
  KEY idx_shg_clf (clf_code),
  KEY idx_shg_district (district_id),
  KEY idx_shg_block (block_id),
  KEY idx_shg_panchayat (panchayat_id),
  KEY idx_shg_village (village_id)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS members (
  member_code     VARCHAR(20)  NOT NULL PRIMARY KEY,
  member_id       INT          NULL,
  member_name     VARCHAR(150) NOT NULL,
  gender          VARCHAR(10)  NULL,
  father_husband  VARCHAR(150) NULL,
  dob             DATE         NULL,
  phone_no        VARCHAR(20)  NULL,
  designation     VARCHAR(50)  NULL,
  bank_name       VARCHAR(150) NULL,
  account_no      VARCHAR(50)  NULL,
  social_category VARCHAR(20)  NULL,
  address_line1   VARCHAR(255) NULL,
  shg_code        VARCHAR(20)  NULL,
  district_id     VARCHAR(10)  NULL,
  block_id        VARCHAR(10)  NULL,
  panchayat_id    VARCHAR(10)  NULL,
  village_id      VARCHAR(15)  NULL,
  relation_name   VARCHAR(150) NULL,
  mmua_grant      TINYINT(1)   NOT NULL DEFAULT 0,
  KEY idx_members_shg (shg_code),
  KEY idx_members_district (district_id),
  KEY idx_members_block (block_id),
  KEY idx_members_panchayat (panchayat_id),
  KEY idx_members_village (village_id),
  KEY idx_members_name (member_name),
  KEY idx_members_phone (phone_no)
) ENGINE=InnoDB;

-- App tables

CREATE TABLE IF NOT EXISTS users (
  user_id       INT AUTO_INCREMENT PRIMARY KEY,
  username      VARCHAR(50)  NOT NULL UNIQUE,
  password_hash VARCHAR(100) NOT NULL,
  name          VARCHAR(150) NOT NULL,
  role          ENUM('state_admin','district_admin','block_admin','cadre') NOT NULL,
  district_id   VARCHAR(10)  NULL,
  block_id      VARCHAR(10)  NULL,
  phone         VARCHAR(20)  NULL,
  status        ENUM('active','inactive') NOT NULL DEFAULT 'active',
  created_by    INT          NULL,
  created_at    TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_users_district (district_id),
  KEY idx_users_block (block_id),
  KEY idx_users_role (role)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS surveys (
  survey_id       INT AUTO_INCREMENT PRIMARY KEY,
  survey_date     DATE NOT NULL,

  -- location / hierarchy snapshot (denormalized for fast dashboard aggregation)
  district_id     VARCHAR(10)  NOT NULL,
  block_id        VARCHAR(10)  NOT NULL,
  panchayat_id    VARCHAR(10)  NULL,
  village_id      VARCHAR(15)  NULL,
  clf_code        VARCHAR(20)  NULL,
  vo_code         VARCHAR(20)  NULL,
  shg_code        VARCHAR(20)  NOT NULL,
  shg_name        VARCHAR(255) NULL,

  -- member snapshot
  member_code     VARCHAR(20)  NOT NULL,
  member_name     VARCHAR(150) NOT NULL,
  member_id       INT          NULL,
  mobile_number   VARCHAR(20)  NULL,

  -- surveyor
  surveyed_by       INT NULL,
  surveyor_name     VARCHAR(150) NULL,
  surveyor_contact  VARCHAR(20)  NULL,
  designation       VARCHAR(100) NULL,

  -- household
  total_family_members  INT NULL,
  female_members         INT NULL,
  pregnant_women         INT NULL,
  lactating_mother       INT NULL,
  male_members           INT NULL,
  children_5_18          INT NULL,
  house_fully_damaged     TINYINT(1) NOT NULL DEFAULT 0,
  house_partially_damaged TINYINT(1) NOT NULL DEFAULT 0,
  family_member_demise    INT NULL,
  family_member_missing   INT NULL,

  -- agriculture
  agriculture_affected    TINYINT(1) NOT NULL DEFAULT 0,
  area_affected_bigha     DECIMAL(8,2) NULL,
  area_affected_katha     DECIMAL(8,2) NULL,
  crop_type               VARCHAR(100) NULL,
  replantation_possible   TINYINT(1) NULL,
  seed_required           TINYINT(1) NULL,
  seed_qty_kg             DECIMAL(8,2) NULL,

  -- enterprise / business
  enterprise_affected TINYINT(1) NOT NULL DEFAULT 0,
  enterprise_type      VARCHAR(150) NULL,
  damage_nature         VARCHAR(255) NULL,

  -- livestock loss (counts)
  livestock_cow     INT NULL,
  livestock_pig     INT NULL,
  livestock_goat    INT NULL,
  livestock_duck    INT NULL,
  livestock_chicken INT NULL,

  -- loans
  shg_loan_individual   TINYINT(1) NOT NULL DEFAULT 0,
  shg_loan_outstanding  DECIMAL(12,2) NULL,
  bank_loan_individual  TINYINT(1) NOT NULL DEFAULT 0,
  bank_name              VARCHAR(150) NULL,
  bank_loan_outstanding DECIMAL(12,2) NULL,
  pmfme_loan             TINYINT(1) NOT NULL DEFAULT 0,
  pmfme_outstanding      DECIMAL(12,2) NULL,
  cef_loan                TINYINT(1) NOT NULL DEFAULT 0,
  cef_outstanding         DECIMAL(12,2) NULL,
  agey_loan               TINYINT(1) NOT NULL DEFAULT 0,
  agey_outstanding        DECIMAL(12,2) NULL,

  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,

  KEY idx_surveys_district (district_id),
  KEY idx_surveys_block (block_id),
  KEY idx_surveys_panchayat (panchayat_id),
  KEY idx_surveys_village (village_id),
  KEY idx_surveys_member (member_code),
  KEY idx_surveys_shg (shg_code),
  KEY idx_surveys_surveyor (surveyed_by)
) ENGINE=InnoDB;
