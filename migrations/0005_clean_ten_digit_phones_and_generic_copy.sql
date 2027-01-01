-- UpcharDesk Migration 0005:
-- 1. Strip "+91" and spaces from stored display phone numbers so every patient, staff, and clinic phone is a clean 10-digit string.
-- 2. Replace BAMS-only demo labels with generic medical clinic copy suitable for MBBS, MD, and all independent doctors.

UPDATE patients
SET phone = substr(replace(replace(replace(replace(phone, ' ', ''), '-', ''), '+', ''), '(', ''), -10)
WHERE length(replace(replace(replace(replace(phone, ' ', ''), '-', ''), '+', ''), '(', '')) >= 10;

UPDATE users
SET phone = substr(replace(replace(replace(replace(phone, ' ', ''), '-', ''), '+', ''), '(', ''), -10)
WHERE length(replace(replace(replace(replace(phone, ' ', ''), '-', ''), '+', ''), '(', '')) >= 10;

UPDATE clinics
SET phone = substr(replace(replace(replace(replace(phone, ' ', ''), '-', ''), '+', ''), '(', ''), -10)
WHERE length(replace(replace(replace(replace(phone, ' ', ''), '-', ''), '+', ''), '(', '')) >= 10;

UPDATE roles
SET name = 'Doctor'
WHERE code = 'doctor';

UPDATE subscription_plans
SET target_audience = 'For independent doctors & solo clinics'
WHERE code = 'starter';

UPDATE subscription_plans
SET target_audience = 'For growing multi-doctor clinics'
WHERE code = 'professional';

UPDATE subscription_plans
SET target_audience = 'For multi-specialty clinics & nursing homes'
WHERE code = 'business';

UPDATE clinics
SET name = 'Arogya Medical Clinic'
WHERE id = 'clinic_arogya' AND name LIKE '%Ayurveda%';

UPDATE clinics
SET name = 'Prakriti Health Clinic'
WHERE id = 'clinic_prakriti' AND name LIKE '%Ayurveda%';

UPDATE clinic_settings
SET prescription_header_note = 'Registered Medical Practice · Outpatient Consultation & Care'
WHERE clinic_id = 'clinic_arogya' AND prescription_header_note LIKE '%BAMS%';

UPDATE doctor_profiles
SET qualifications = 'MBBS, MD (General Medicine)',
    registration_council = 'Gujarat Medical Council',
    specialization = 'General Medicine & Internal Care',
    signature_label = 'Dr. Devanshi Mehta, MBBS, MD (Reg. G-MED-14892)'
WHERE id = 'doc_arogya_1' AND qualifications LIKE '%BAMS%';

UPDATE doctor_profiles
SET qualifications = 'MBBS, DNB (Family Medicine)',
    registration_council = 'Gujarat Medical Council',
    specialization = 'Family Medicine & Preventive Care',
    signature_label = 'Dr. Krunal Joshi, MBBS, DNB (Reg. G-MED-19344)'
WHERE id = 'doc_prakriti_1' AND qualifications LIKE '%BAMS%';
