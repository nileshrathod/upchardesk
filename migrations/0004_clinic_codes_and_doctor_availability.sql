-- Migration 0004: Unique Clinic QR Join Codes, Normalized +91 Mobile Keys & Doctor Custom Availability

ALTER TABLE clinics ADD COLUMN clinic_code TEXT NOT NULL DEFAULT '';
UPDATE clinics SET clinic_code = 'AROGYA-01' WHERE id = 'clinic_arogya' AND clinic_code = '';
UPDATE clinics SET clinic_code = 'PRAKRITI-01' WHERE id = 'clinic_prakriti' AND clinic_code = '';
UPDATE clinics
SET clinic_code = 'UD-' || UPPER(SUBSTR(REPLACE(id, '_', ''), -6))
WHERE clinic_code = '';

CREATE UNIQUE INDEX IF NOT EXISTS idx_clinics_clinic_code
  ON clinics(clinic_code) WHERE clinic_code != '';

ALTER TABLE users ADD COLUMN phone_normalized TEXT NOT NULL DEFAULT '';
UPDATE users
SET phone_normalized = CASE
  WHEN phone IS NULL OR TRIM(phone) = '' THEN ''
  WHEN LENGTH(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(TRIM(phone), ' ', ''), '-', ''), '(', ''), ')', ''), '+', '')) = 10
    THEN '+91' || REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(TRIM(phone), ' ', ''), '-', ''), '(', ''), ')', ''), '+', '')
  WHEN LENGTH(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(TRIM(phone), ' ', ''), '-', ''), '(', ''), ')', ''), '+', '')) = 12
       AND SUBSTR(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(TRIM(phone), ' ', ''), '-', ''), '(', ''), ')', ''), '+', ''), 1, 2) = '91'
    THEN '+' || REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(TRIM(phone), ' ', ''), '-', ''), '(', ''), ')', ''), '+', '')
  ELSE '+' || REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(TRIM(phone), ' ', ''), '-', ''), '(', ''), ')', ''), '+', '')
END
WHERE phone_normalized = '';

CREATE INDEX IF NOT EXISTS idx_users_phone_normalized ON users(phone_normalized);

ALTER TABLE patients ADD COLUMN phone_normalized TEXT NOT NULL DEFAULT '';
UPDATE patients
SET phone_normalized = CASE
  WHEN phone IS NULL OR TRIM(phone) = '' THEN ''
  WHEN LENGTH(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(TRIM(phone), ' ', ''), '-', ''), '(', ''), ')', ''), '+', '')) = 10
    THEN '+91' || REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(TRIM(phone), ' ', ''), '-', ''), '(', ''), ')', ''), '+', '')
  WHEN LENGTH(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(TRIM(phone), ' ', ''), '-', ''), '(', ''), ')', ''), '+', '')) = 12
       AND SUBSTR(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(TRIM(phone), ' ', ''), '-', ''), '(', ''), ')', ''), '+', ''), 1, 2) = '91'
    THEN '+' || REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(TRIM(phone), ' ', ''), '-', ''), '(', ''), ')', ''), '+', '')
  ELSE '+' || REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(TRIM(phone), ' ', ''), '-', ''), '(', ''), ')', ''), '+', '')
END
WHERE phone_normalized = '';

CREATE INDEX IF NOT EXISTS idx_patients_clinic_phone_normalized ON patients(clinic_id, phone_normalized);

ALTER TABLE availability_exceptions ADD COLUMN slot_duration_minutes INTEGER;
ALTER TABLE availability_exceptions ADD COLUMN emergency_cancelled_count INTEGER NOT NULL DEFAULT 0;
