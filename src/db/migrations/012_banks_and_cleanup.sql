-- Bank Name dropdowns (Individual Bank Loan / PMFME Loan) now come from this
-- table instead of a hardcoded client-side list.
CREATE TABLE banks (
  bank_id INT AUTO_INCREMENT PRIMARY KEY,
  bank_name VARCHAR(150) NOT NULL UNIQUE
);

INSERT INTO banks (bank_name) VALUES
  ('State Bank of India (SBI)'),
  ('Assam Gramin Vikash Bank'),
  ('Punjab National Bank'),
  ('Bank of Baroda'),
  ('Central Bank of India'),
  ('Union Bank of India'),
  ('Indian Bank'),
  ('UCO Bank'),
  ('Canara Bank'),
  ('HDFC Bank'),
  ('ICICI Bank'),
  ('Axis Bank');

-- EP Type removed from AGEY Vehicle / Sakhi Express (kept only on the
-- Handloom/Food Processing/Shop items). Bank Name removed from the SHG loan
-- section entirely (no longer collected there).
ALTER TABLE surveys
  DROP COLUMN enterprise_agey_vehicle_ep_type,
  DROP COLUMN enterprise_sakhi_express_ep_type,
  DROP COLUMN shg_loan_bank_name;
