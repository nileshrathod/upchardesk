-- Migration 0001: Initial Multi-Tenant BAMS Healthcare SaaS Schema (Cloudflare D1 / SQLite)
-- Foreign key enforcement is enabled per connection/statement in D1 and local SQLite.
PRAGMA foreign_keys = ON;

-- 1. Core Tenant Table: clinics
CREATE TABLE IF NOT EXISTS clinics (
  id TEXT PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  clinic_type TEXT NOT NULL DEFAULT 'ayurvedic_clinic',
  country TEXT NOT NULL DEFAULT 'India',
  state TEXT NOT NULL DEFAULT 'Gujarat',
  city TEXT NOT NULL DEFAULT '',
  address TEXT NOT NULL DEFAULT '',
  phone TEXT NOT NULL DEFAULT '',
  email TEXT NOT NULL DEFAULT '',
  timezone TEXT NOT NULL DEFAULT 'Asia/Kolkata',
  default_language TEXT NOT NULL DEFAULT 'en' CHECK (default_language IN ('en', 'gu')),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('onboarding', 'active', 'suspended', 'deactivated')),
  onboarding_completed INTEGER NOT NULL DEFAULT 0 CHECK (onboarding_completed IN (0, 1)),
  onboarding_step INTEGER NOT NULL DEFAULT 1,
  legal_accepted_at TEXT,
  suspended_reason TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  deleted_at TEXT
);

-- 2. Custom Domains & Shared Subdomain Mapping
CREATE TABLE IF NOT EXISTS clinic_domains (
  id TEXT PRIMARY KEY,
  clinic_id TEXT NOT NULL,
  hostname TEXT NOT NULL UNIQUE,
  domain_type TEXT NOT NULL DEFAULT 'shared_path' CHECK (domain_type IN ('shared_path', 'subdomain', 'custom_domain')),
  verification_token TEXT NOT NULL,
  verification_status TEXT NOT NULL DEFAULT 'pending' CHECK (verification_status IN ('pending', 'verified', 'failed')),
  is_primary INTEGER NOT NULL DEFAULT 0 CHECK (is_primary IN (0, 1)),
  verified_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  FOREIGN KEY (clinic_id) REFERENCES clinics(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_clinic_domains_clinic ON clinic_domains(clinic_id);

-- 3. Clinic Settings & White-Label Branding
CREATE TABLE IF NOT EXISTS clinic_settings (
  id TEXT PRIMARY KEY,
  clinic_id TEXT NOT NULL UNIQUE,
  logo_url TEXT DEFAULT '',
  primary_color TEXT NOT NULL DEFAULT '#155E4B',
  secondary_color TEXT NOT NULL DEFAULT '#0F766E',
  appointment_duration_minutes INTEGER NOT NULL DEFAULT 20 CHECK (appointment_duration_minutes BETWEEN 5 AND 180),
  allow_overlapping_appointments INTEGER NOT NULL DEFAULT 0 CHECK (allow_overlapping_appointments IN (0, 1)),
  cancellation_policy_hours INTEGER NOT NULL DEFAULT 4,
  patient_self_booking_enabled INTEGER NOT NULL DEFAULT 1 CHECK (patient_self_booking_enabled IN (0, 1)),
  services_json TEXT NOT NULL DEFAULT '["Prakriti Parikshan","Nadi Pariksha","General Ayurvedic Consultation","Panchakarma Planning"]',
  working_hours_json TEXT NOT NULL DEFAULT '{}',
  prescription_header_note TEXT DEFAULT '',
  prescription_footer_note TEXT DEFAULT '',
  notification_preferences_json TEXT NOT NULL DEFAULT '{"in_app":true,"whatsapp":false,"email":false}',
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  FOREIGN KEY (clinic_id) REFERENCES clinics(id) ON DELETE CASCADE
);

-- 4. Users (Platform-wide identity table; tenant association is strictly via memberships or patient link)
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  phone TEXT,
  full_name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  preferred_language TEXT NOT NULL DEFAULT 'en' CHECK (preferred_language IN ('en', 'gu')),
  is_platform_super_admin INTEGER NOT NULL DEFAULT 0 CHECK (is_platform_super_admin IN (0, 1)),
  email_verified INTEGER NOT NULL DEFAULT 0 CHECK (email_verified IN (0, 1)),
  verification_code TEXT,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'locked', 'deactivated')),
  last_login_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX IF NOT EXISTS idx_users_phone ON users(phone);

-- Sessions Table (Server-verified opaque session tokens stored as SHA-256 hash)
CREATE TABLE IF NOT EXISTS user_sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  active_clinic_id TEXT,
  token_hash TEXT NOT NULL UNIQUE,
  expires_at TEXT NOT NULL,
  revoked_at TEXT,
  ip_address TEXT,
  user_agent TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  FOREIGN KEY (active_clinic_id) REFERENCES clinics(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS idx_user_sessions_user ON user_sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_user_sessions_expires ON user_sessions(expires_at);

-- 5. Roles
CREATE TABLE IF NOT EXISTS roles (
  id TEXT PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  scope TEXT NOT NULL CHECK (scope IN ('platform', 'clinic', 'patient')),
  description TEXT NOT NULL DEFAULT ''
);

-- 6. Permissions
CREATE TABLE IF NOT EXISTS permissions (
  id TEXT PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  module TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT ''
);

-- 7. Role-Permissions Mapping
CREATE TABLE IF NOT EXISTS role_permissions (
  role_id TEXT NOT NULL,
  permission_id TEXT NOT NULL,
  PRIMARY KEY (role_id, permission_id),
  FOREIGN KEY (role_id) REFERENCES roles(id) ON DELETE CASCADE,
  FOREIGN KEY (permission_id) REFERENCES permissions(id) ON DELETE CASCADE
);

-- 8. Staff Memberships (Binds a User to a Clinic Tenant with a Role & Optional Custom Permission Overrides)
CREATE TABLE IF NOT EXISTS staff_memberships (
  id TEXT PRIMARY KEY,
  clinic_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  role_code TEXT NOT NULL,
  custom_permissions_json TEXT DEFAULT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('invited', 'active', 'suspended', 'removed')),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (clinic_id, user_id),
  UNIQUE (clinic_id, id),
  FOREIGN KEY (clinic_id) REFERENCES clinics(id) ON DELETE CASCADE,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  FOREIGN KEY (role_code) REFERENCES roles(code)
);
CREATE INDEX IF NOT EXISTS idx_staff_memberships_user ON staff_memberships(user_id);
CREATE INDEX IF NOT EXISTS idx_staff_memberships_clinic ON staff_memberships(clinic_id);

-- 9. Doctor Profiles (Tenant-scoped)
CREATE TABLE IF NOT EXISTS doctor_profiles (
  id TEXT PRIMARY KEY,
  clinic_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  display_name TEXT NOT NULL,
  qualifications TEXT NOT NULL DEFAULT 'BAMS',
  registration_number TEXT NOT NULL DEFAULT '',
  registration_council TEXT NOT NULL DEFAULT 'NCISM / State Ayurveda Board',
  specialization TEXT NOT NULL DEFAULT 'Ayurveda & Kayachikitsa',
  consultation_fee_inr INTEGER NOT NULL DEFAULT 300,
  slot_duration_minutes INTEGER NOT NULL DEFAULT 20,
  signature_label TEXT NOT NULL DEFAULT '',
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (clinic_id, user_id),
  UNIQUE (clinic_id, id),
  FOREIGN KEY (clinic_id) REFERENCES clinics(id) ON DELETE CASCADE,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_doctor_profiles_clinic ON doctor_profiles(clinic_id);

-- 10. Patients (Strictly Tenant-Scoped with composite unique key for cross-tenant FK enforcement)
CREATE TABLE IF NOT EXISTS patients (
  id TEXT PRIMARY KEY,
  clinic_id TEXT NOT NULL,
  user_id TEXT,
  patient_code TEXT NOT NULL,
  full_name TEXT NOT NULL,
  date_of_birth TEXT,
  gender TEXT CHECK (gender IN ('female', 'male', 'other', 'prefer_not_to_say', '')),
  phone TEXT NOT NULL,
  email TEXT DEFAULT '',
  address TEXT DEFAULT '',
  preferred_language TEXT NOT NULL DEFAULT 'en' CHECK (preferred_language IN ('en', 'gu')),
  emergency_contact_name TEXT DEFAULT '',
  emergency_contact_phone TEXT DEFAULT '',
  allergies TEXT DEFAULT '',
  existing_conditions TEXT DEFAULT '',
  medical_surgical_history TEXT DEFAULT '',
  current_medicines TEXT DEFAULT '',
  family_history TEXT DEFAULT '',
  assigned_doctor_id TEXT,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived')),
  registered_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (clinic_id, patient_code),
  UNIQUE (clinic_id, id),
  FOREIGN KEY (clinic_id) REFERENCES clinics(id) ON DELETE CASCADE,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL,
  FOREIGN KEY (clinic_id, assigned_doctor_id) REFERENCES doctor_profiles(clinic_id, id)
);
CREATE INDEX IF NOT EXISTS idx_patients_clinic_name ON patients(clinic_id, full_name);
CREATE INDEX IF NOT EXISTS idx_patients_clinic_phone ON patients(clinic_id, phone);
CREATE INDEX IF NOT EXISTS idx_patients_user ON patients(user_id);

-- 11. Patient Consents (DPDP-aware consent tracking per purpose)
CREATE TABLE IF NOT EXISTS patient_consents (
  id TEXT PRIMARY KEY,
  clinic_id TEXT NOT NULL,
  patient_id TEXT NOT NULL,
  consent_type TEXT NOT NULL CHECK (consent_type IN ('clinical_records', 'appointment_reminders', 'medicine_reminders', 'whatsapp_notifications', 'email_notifications')),
  granted INTEGER NOT NULL DEFAULT 0 CHECK (granted IN (0, 1)),
  granted_at TEXT,
  revoked_at TEXT,
  source TEXT NOT NULL DEFAULT 'patient_portal',
  notes TEXT DEFAULT '',
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (clinic_id, patient_id, consent_type),
  FOREIGN KEY (clinic_id, patient_id) REFERENCES patients(clinic_id, id) ON DELETE CASCADE
);

-- 12. Availability Rules (Weekly schedule per doctor/clinic)
CREATE TABLE IF NOT EXISTS availability_rules (
  id TEXT PRIMARY KEY,
  clinic_id TEXT NOT NULL,
  doctor_id TEXT NOT NULL,
  day_of_week INTEGER NOT NULL CHECK (day_of_week BETWEEN 0 AND 6),
  start_time TEXT NOT NULL,
  end_time TEXT NOT NULL,
  slot_duration_minutes INTEGER NOT NULL DEFAULT 20,
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
  FOREIGN KEY (clinic_id, doctor_id) REFERENCES doctor_profiles(clinic_id, id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_availability_rules_clinic_doc ON availability_rules(clinic_id, doctor_id, day_of_week);

-- 13. Availability Exceptions (Holidays, leaves, special hours)
CREATE TABLE IF NOT EXISTS availability_exceptions (
  id TEXT PRIMARY KEY,
  clinic_id TEXT NOT NULL,
  doctor_id TEXT,
  exception_date TEXT NOT NULL,
  is_closed INTEGER NOT NULL DEFAULT 1 CHECK (is_closed IN (0, 1)),
  start_time TEXT,
  end_time TEXT,
  reason TEXT DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  FOREIGN KEY (clinic_id) REFERENCES clinics(id) ON DELETE CASCADE,
  FOREIGN KEY (clinic_id, doctor_id) REFERENCES doctor_profiles(clinic_id, id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_availability_exceptions_clinic_date ON availability_exceptions(clinic_id, exception_date);

-- 14. Appointments (Tenant-scoped with composite FKs and active slot uniqueness safeguard)
CREATE TABLE IF NOT EXISTS appointments (
  id TEXT PRIMARY KEY,
  clinic_id TEXT NOT NULL,
  patient_id TEXT NOT NULL,
  doctor_id TEXT NOT NULL,
  appointment_date TEXT NOT NULL,
  start_time TEXT NOT NULL,
  end_time TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'confirmed' CHECK (status IN ('requested', 'confirmed', 'checked_in', 'in_consultation', 'completed', 'cancelled', 'no_show')),
  visit_type TEXT NOT NULL DEFAULT 'new_consultation' CHECK (visit_type IN ('new_consultation', 'follow_up', 'panchakarma', 'teleconsult')),
  reason TEXT DEFAULT '',
  queue_number INTEGER,
  cancellation_reason TEXT DEFAULT '',
  booked_by_user_id TEXT,
  checked_in_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (clinic_id, id),
  FOREIGN KEY (clinic_id) REFERENCES clinics(id) ON DELETE CASCADE,
  FOREIGN KEY (clinic_id, patient_id) REFERENCES patients(clinic_id, id) ON DELETE CASCADE,
  FOREIGN KEY (clinic_id, doctor_id) REFERENCES doctor_profiles(clinic_id, id) ON DELETE CASCADE,
  FOREIGN KEY (booked_by_user_id) REFERENCES users(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS idx_appointments_clinic_date ON appointments(clinic_id, appointment_date, doctor_id);
CREATE INDEX IF NOT EXISTS idx_appointments_clinic_patient ON appointments(clinic_id, patient_id);
-- Partial unique index prevents simultaneous double-booking of exact same doctor start slot for active appointments
CREATE UNIQUE INDEX IF NOT EXISTS idx_appointments_no_double_book
  ON appointments(clinic_id, doctor_id, appointment_date, start_time)
  WHERE status NOT IN ('cancelled', 'no_show');

-- 15. Encounters (Doctor Consultations)
CREATE TABLE IF NOT EXISTS encounters (
  id TEXT PRIMARY KEY,
  clinic_id TEXT NOT NULL,
  patient_id TEXT NOT NULL,
  doctor_id TEXT NOT NULL,
  appointment_id TEXT,
  encounter_date TEXT NOT NULL,
  chief_complaint TEXT NOT NULL DEFAULT '',
  present_illness TEXT DEFAULT '',
  relevant_history TEXT DEFAULT '',
  allergies_snapshot TEXT DEFAULT '',
  examination_findings TEXT DEFAULT '',
  vitals_json TEXT DEFAULT '{}',
  prakriti_assessment TEXT DEFAULT '',
  clinical_assessment TEXT DEFAULT '',
  treatment_plan TEXT DEFAULT '',
  dietary_advice TEXT DEFAULT '',
  lifestyle_recommendations TEXT DEFAULT '',
  follow_up_instructions TEXT DEFAULT '',
  next_follow_up_date TEXT,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'finalized', 'amended')),
  finalized_at TEXT,
  finalized_by_user_id TEXT,
  author_user_id TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (clinic_id, id),
  FOREIGN KEY (clinic_id) REFERENCES clinics(id) ON DELETE CASCADE,
  FOREIGN KEY (clinic_id, patient_id) REFERENCES patients(clinic_id, id) ON DELETE CASCADE,
  FOREIGN KEY (clinic_id, doctor_id) REFERENCES doctor_profiles(clinic_id, id) ON DELETE CASCADE,
  FOREIGN KEY (clinic_id, appointment_id) REFERENCES appointments(clinic_id, id) ON DELETE SET NULL,
  FOREIGN KEY (author_user_id) REFERENCES users(id)
);
CREATE INDEX IF NOT EXISTS idx_encounters_clinic_patient ON encounters(clinic_id, patient_id);

-- 16. Clinical Notes & Append-Only Amendments
CREATE TABLE IF NOT EXISTS clinical_notes (
  id TEXT PRIMARY KEY,
  clinic_id TEXT NOT NULL,
  encounter_id TEXT NOT NULL,
  note_type TEXT NOT NULL DEFAULT 'consultation' CHECK (note_type IN ('consultation', 'amendment', 'progress', 'diet_lifestyle')),
  content TEXT NOT NULL,
  amendment_reason TEXT DEFAULT '',
  author_user_id TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  FOREIGN KEY (clinic_id, encounter_id) REFERENCES encounters(clinic_id, id) ON DELETE CASCADE,
  FOREIGN KEY (author_user_id) REFERENCES users(id)
);
CREATE INDEX IF NOT EXISTS idx_clinical_notes_encounter ON clinical_notes(clinic_id, encounter_id);

-- 17. Diagnoses
CREATE TABLE IF NOT EXISTS diagnoses (
  id TEXT PRIMARY KEY,
  clinic_id TEXT NOT NULL,
  encounter_id TEXT NOT NULL,
  code TEXT DEFAULT '',
  title TEXT NOT NULL,
  ayurvedic_term TEXT DEFAULT '',
  severity TEXT DEFAULT '',
  notes TEXT DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  FOREIGN KEY (clinic_id, encounter_id) REFERENCES encounters(clinic_id, id) ON DELETE CASCADE
);

-- 18. Prescriptions (Immutable once finalized; revisions create new version linked via parent_prescription_id)
CREATE TABLE IF NOT EXISTS prescriptions (
  id TEXT PRIMARY KEY,
  clinic_id TEXT NOT NULL,
  patient_id TEXT NOT NULL,
  doctor_id TEXT NOT NULL,
  encounter_id TEXT,
  prescription_number TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  parent_prescription_id TEXT,
  language TEXT NOT NULL DEFAULT 'en' CHECK (language IN ('en', 'gu')),
  diagnosis_summary TEXT DEFAULT '',
  special_precautions TEXT DEFAULT '',
  dietary_advice TEXT DEFAULT '',
  follow_up_recommendations TEXT DEFAULT '',
  follow_up_date TEXT,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'finalized', 'superseded')),
  shared_with_patient INTEGER NOT NULL DEFAULT 0 CHECK (shared_with_patient IN (0, 1)),
  signed_at TEXT,
  signed_by_user_id TEXT,
  signature_hash TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (clinic_id, prescription_number, version),
  UNIQUE (clinic_id, id),
  FOREIGN KEY (clinic_id) REFERENCES clinics(id) ON DELETE CASCADE,
  FOREIGN KEY (clinic_id, patient_id) REFERENCES patients(clinic_id, id) ON DELETE CASCADE,
  FOREIGN KEY (clinic_id, doctor_id) REFERENCES doctor_profiles(clinic_id, id) ON DELETE CASCADE,
  FOREIGN KEY (clinic_id, encounter_id) REFERENCES encounters(clinic_id, id) ON DELETE SET NULL,
  FOREIGN KEY (clinic_id, parent_prescription_id) REFERENCES prescriptions(clinic_id, id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS idx_prescriptions_clinic_patient ON prescriptions(clinic_id, patient_id);

-- 19. Prescription Items
CREATE TABLE IF NOT EXISTS prescription_items (
  id TEXT PRIMARY KEY,
  clinic_id TEXT NOT NULL,
  prescription_id TEXT NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0,
  medicine_name TEXT NOT NULL,
  generic_or_classical_name TEXT DEFAULT '',
  dosage TEXT NOT NULL,
  route TEXT NOT NULL DEFAULT 'Oral',
  frequency TEXT NOT NULL,
  duration TEXT NOT NULL,
  quantity TEXT DEFAULT '',
  food_instructions TEXT DEFAULT '',
  anupana TEXT DEFAULT '',
  special_instructions TEXT DEFAULT '',
  FOREIGN KEY (clinic_id, prescription_id) REFERENCES prescriptions(clinic_id, id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_prescription_items_rx ON prescription_items(clinic_id, prescription_id);

-- 20. Medicine Schedules (Linked to finalized, doctor-approved prescriptions)
CREATE TABLE IF NOT EXISTS medicine_schedules (
  id TEXT PRIMARY KEY,
  clinic_id TEXT NOT NULL,
  patient_id TEXT NOT NULL,
  prescription_id TEXT NOT NULL,
  prescription_item_id TEXT,
  medicine_name TEXT NOT NULL,
  dose_instructions TEXT NOT NULL,
  times_of_day_json TEXT NOT NULL DEFAULT '["08:00","20:00"]',
  start_date TEXT NOT NULL,
  end_date TEXT NOT NULL,
  frequency_label TEXT NOT NULL DEFAULT 'Twice daily',
  special_instructions TEXT DEFAULT '',
  preferred_channel TEXT NOT NULL DEFAULT 'in_app' CHECK (preferred_channel IN ('in_app', 'whatsapp', 'email')),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'paused', 'needs_review', 'completed')),
  created_by_user_id TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (clinic_id, id),
  FOREIGN KEY (clinic_id) REFERENCES clinics(id) ON DELETE CASCADE,
  FOREIGN KEY (clinic_id, patient_id) REFERENCES patients(clinic_id, id) ON DELETE CASCADE,
  FOREIGN KEY (clinic_id, prescription_id) REFERENCES prescriptions(clinic_id, id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_medicine_schedules_clinic_patient ON medicine_schedules(clinic_id, patient_id);

-- 21. Dose Events (Explicitly distinguishes patient self-report vs clinician verification)
CREATE TABLE IF NOT EXISTS dose_events (
  id TEXT PRIMARY KEY,
  clinic_id TEXT NOT NULL,
  schedule_id TEXT NOT NULL,
  patient_id TEXT NOT NULL,
  scheduled_for TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'not_recorded' CHECK (status IN ('taken', 'skipped', 'not_recorded')),
  reported_by_role TEXT NOT NULL DEFAULT 'patient' CHECK (reported_by_role IN ('patient', 'caregiver', 'clinician')),
  verification_status TEXT NOT NULL DEFAULT 'patient_self_reported' CHECK (verification_status IN ('patient_self_reported', 'clinician_verified')),
  notes TEXT DEFAULT '',
  recorded_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  FOREIGN KEY (clinic_id, schedule_id) REFERENCES medicine_schedules(clinic_id, id) ON DELETE CASCADE,
  FOREIGN KEY (clinic_id, patient_id) REFERENCES patients(clinic_id, id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_dose_events_schedule ON dose_events(clinic_id, schedule_id, scheduled_for);

-- 22. Notification Jobs (Durable queue with idempotency key & retry handling)
CREATE TABLE IF NOT EXISTS notification_jobs (
  id TEXT PRIMARY KEY,
  clinic_id TEXT NOT NULL,
  recipient_user_id TEXT,
  recipient_patient_id TEXT,
  recipient_address TEXT NOT NULL,
  channel TEXT NOT NULL CHECK (channel IN ('in_app', 'whatsapp', 'email')),
  message_type TEXT NOT NULL,
  template_name TEXT DEFAULT '',
  language TEXT NOT NULL DEFAULT 'en' CHECK (language IN ('en', 'gu')),
  subject TEXT DEFAULT '',
  body TEXT NOT NULL,
  payload_json TEXT DEFAULT '{}',
  scheduled_for TEXT NOT NULL,
  expires_at TEXT,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'processing', 'sent', 'failed', 'expired', 'cancelled', 'dev_logged')),
  attempt_count INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT 3,
  last_error TEXT DEFAULT '',
  idempotency_key TEXT NOT NULL UNIQUE,
  is_read INTEGER NOT NULL DEFAULT 0 CHECK (is_read IN (0, 1)),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  completed_at TEXT,
  FOREIGN KEY (clinic_id) REFERENCES clinics(id) ON DELETE CASCADE,
  FOREIGN KEY (recipient_user_id) REFERENCES users(id) ON DELETE SET NULL,
  FOREIGN KEY (clinic_id, recipient_patient_id) REFERENCES patients(clinic_id, id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS idx_notification_jobs_clinic_status ON notification_jobs(clinic_id, status, scheduled_for);
CREATE INDEX IF NOT EXISTS idx_notification_jobs_recipient_user ON notification_jobs(recipient_user_id, channel, is_read);

-- 23. Message Logs (Delivery & Webhook audit log per clinic)
CREATE TABLE IF NOT EXISTS message_logs (
  id TEXT PRIMARY KEY,
  clinic_id TEXT NOT NULL,
  notification_job_id TEXT,
  channel TEXT NOT NULL,
  provider_message_id TEXT DEFAULT '',
  recipient_address TEXT NOT NULL,
  delivery_status TEXT NOT NULL CHECK (delivery_status IN ('queued', 'sent', 'delivered', 'read', 'failed', 'dev_simulated')),
  error_code TEXT DEFAULT '',
  error_detail TEXT DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  FOREIGN KEY (clinic_id) REFERENCES clinics(id) ON DELETE CASCADE,
  FOREIGN KEY (notification_job_id) REFERENCES notification_jobs(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS idx_message_logs_clinic ON message_logs(clinic_id, created_at);

-- 24. Integration Accounts (Per-clinic WhatsApp Business Cloud API & Email config; tokens never exposed to frontend)
CREATE TABLE IF NOT EXISTS integration_accounts (
  id TEXT PRIMARY KEY,
  clinic_id TEXT NOT NULL,
  provider TEXT NOT NULL CHECK (provider IN ('whatsapp_cloud', 'email_smtp_api')),
  mode TEXT NOT NULL DEFAULT 'development' CHECK (mode IN ('development', 'live')),
  is_enabled INTEGER NOT NULL DEFAULT 0 CHECK (is_enabled IN (0, 1)),
  phone_number_id TEXT DEFAULT '',
  business_account_id TEXT DEFAULT '',
  secret_ref TEXT DEFAULT '',
  config_json TEXT NOT NULL DEFAULT '{}',
  health_status TEXT NOT NULL DEFAULT 'not_configured' CHECK (health_status IN ('not_configured', 'healthy', 'degraded', 'error')),
  last_checked_at TEXT,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (clinic_id, provider),
  FOREIGN KEY (clinic_id) REFERENCES clinics(id) ON DELETE CASCADE
);

-- 25. Subscription Plans (Configurable by Super Admin; no hardcoded prices)
CREATE TABLE IF NOT EXISTS subscription_plans (
  id TEXT PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  target_audience TEXT NOT NULL DEFAULT '',
  description TEXT NOT NULL DEFAULT '',
  price_monthly INTEGER NOT NULL DEFAULT 0,
  price_yearly INTEGER NOT NULL DEFAULT 0,
  currency TEXT NOT NULL DEFAULT 'INR',
  trial_days INTEGER NOT NULL DEFAULT 14,
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

-- 26. Plan Entitlements (Concrete limits & feature flags per plan)
CREATE TABLE IF NOT EXISTS plan_entitlements (
  id TEXT PRIMARY KEY,
  plan_id TEXT NOT NULL,
  feature_key TEXT NOT NULL,
  limit_value INTEGER,
  is_enabled INTEGER NOT NULL DEFAULT 1 CHECK (is_enabled IN (0, 1)),
  UNIQUE (plan_id, feature_key),
  FOREIGN KEY (plan_id) REFERENCES subscription_plans(id) ON DELETE CASCADE
);

-- 27. Tenant Subscriptions
CREATE TABLE IF NOT EXISTS tenant_subscriptions (
  id TEXT PRIMARY KEY,
  clinic_id TEXT NOT NULL UNIQUE,
  plan_id TEXT NOT NULL,
  billing_interval TEXT NOT NULL DEFAULT 'monthly' CHECK (billing_interval IN ('monthly', 'yearly')),
  status TEXT NOT NULL DEFAULT 'trialing' CHECK (status IN ('trialing', 'active', 'past_due', 'grace_period', 'cancelled', 'expired')),
  payment_mode TEXT NOT NULL DEFAULT 'manual_test' CHECK (payment_mode IN ('manual_test', 'provider_live')),
  trial_ends_at TEXT,
  current_period_start TEXT NOT NULL,
  current_period_end TEXT NOT NULL,
  grace_period_ends_at TEXT,
  cancelled_at TEXT,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  FOREIGN KEY (clinic_id) REFERENCES clinics(id) ON DELETE CASCADE,
  FOREIGN KEY (plan_id) REFERENCES subscription_plans(id)
);

-- 28. Usage Records (Monthly tenant resource tracking)
CREATE TABLE IF NOT EXISTS usage_records (
  id TEXT PRIMARY KEY,
  clinic_id TEXT NOT NULL,
  metric_key TEXT NOT NULL,
  period_ym TEXT NOT NULL,
  quantity INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (clinic_id, metric_key, period_ym),
  FOREIGN KEY (clinic_id) REFERENCES clinics(id) ON DELETE CASCADE
);

-- 29. Invoices
CREATE TABLE IF NOT EXISTS invoices (
  id TEXT PRIMARY KEY,
  clinic_id TEXT NOT NULL,
  subscription_id TEXT NOT NULL,
  invoice_number TEXT NOT NULL UNIQUE,
  amount INTEGER NOT NULL,
  currency TEXT NOT NULL DEFAULT 'INR',
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'open', 'paid', 'void', 'manual_waived')),
  issued_at TEXT NOT NULL,
  due_at TEXT NOT NULL,
  paid_at TEXT,
  notes TEXT DEFAULT '',
  FOREIGN KEY (clinic_id) REFERENCES clinics(id) ON DELETE CASCADE,
  FOREIGN KEY (subscription_id) REFERENCES tenant_subscriptions(id) ON DELETE CASCADE
);

-- 30. Payment Events (Idempotent payment webhook & manual adjustment log; never stores raw card data)
CREATE TABLE IF NOT EXISTS payment_events (
  id TEXT PRIMARY KEY,
  clinic_id TEXT NOT NULL,
  invoice_id TEXT,
  provider TEXT NOT NULL DEFAULT 'manual',
  provider_event_id TEXT NOT NULL UNIQUE,
  event_type TEXT NOT NULL,
  amount INTEGER NOT NULL DEFAULT 0,
  currency TEXT NOT NULL DEFAULT 'INR',
  status TEXT NOT NULL,
  metadata_json TEXT DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  FOREIGN KEY (clinic_id) REFERENCES clinics(id) ON DELETE CASCADE,
  FOREIGN KEY (invoice_id) REFERENCES invoices(id) ON DELETE SET NULL
);

-- 31. Audit Logs (Never logs raw clinical text; logs actor, action, entity, tenant, timestamp)
CREATE TABLE IF NOT EXISTS audit_logs (
  id TEXT PRIMARY KEY,
  clinic_id TEXT,
  actor_user_id TEXT,
  actor_role TEXT NOT NULL,
  action TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  entity_id TEXT DEFAULT '',
  outcome TEXT NOT NULL DEFAULT 'success' CHECK (outcome IN ('success', 'denied', 'error')),
  metadata_json TEXT DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  FOREIGN KEY (clinic_id) REFERENCES clinics(id) ON DELETE SET NULL,
  FOREIGN KEY (actor_user_id) REFERENCES users(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS idx_audit_logs_clinic_time ON audit_logs(clinic_id, created_at);
CREATE INDEX IF NOT EXISTS idx_audit_logs_time ON audit_logs(created_at);

-- 32. Support Access Grants (Time-limited, purpose-limited, explicitly approved break-glass access for super-admin)
CREATE TABLE IF NOT EXISTS support_access_grants (
  id TEXT PRIMARY KEY,
  clinic_id TEXT NOT NULL,
  granted_to_user_id TEXT NOT NULL,
  granted_by_user_id TEXT NOT NULL,
  purpose TEXT NOT NULL,
  scope TEXT NOT NULL DEFAULT 'read_metadata' CHECK (scope IN ('read_metadata', 'read_clinical_support')),
  expires_at TEXT NOT NULL,
  revoked_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  FOREIGN KEY (clinic_id) REFERENCES clinics(id) ON DELETE CASCADE,
  FOREIGN KEY (granted_to_user_id) REFERENCES users(id),
  FOREIGN KEY (granted_by_user_id) REFERENCES users(id)
);
