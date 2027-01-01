-- Migration 0006: Phase 2 Clinic-Specific QR Booking & Two-Way WhatsApp Business Platform Integration
-- Non-destructive additive migration preserving all Phase 1 tables, rows, and constraints.

-- 1. Clinic-specific opaque public booking identity & booking rules
ALTER TABLE clinics ADD COLUMN public_booking_id TEXT NOT NULL DEFAULT '';
ALTER TABLE clinics ADD COLUMN public_booking_active INTEGER NOT NULL DEFAULT 1 CHECK (public_booking_active IN (0, 1));
ALTER TABLE clinics ADD COLUMN booking_confirmation_mode TEXT NOT NULL DEFAULT 'auto_confirm' CHECK (booking_confirmation_mode IN ('auto_confirm', 'manual_approval'));
ALTER TABLE clinics ADD COLUMN public_booking_instructions TEXT NOT NULL DEFAULT '';

-- Backfill existing clinics with opaque public booking IDs (never exposing internal DB id)
UPDATE clinics SET public_booking_id = 'arogya-med-8k2m4p' WHERE id = 'clinic_arogya' AND public_booking_id = '';
UPDATE clinics SET public_booking_id = 'prakriti-care-9n5r7q' WHERE id = 'clinic_prakriti' AND public_booking_id = '';
UPDATE clinics
SET public_booking_id = 'clinic-' || LOWER(HEX(RANDOMBLOB(6)))
WHERE public_booking_id = '';

CREATE UNIQUE INDEX IF NOT EXISTS idx_clinics_public_booking_id
  ON clinics(public_booking_id) WHERE public_booking_id != '';

-- Track retired/regenerated public booking IDs for graceful handling of old printed QR codes
CREATE TABLE IF NOT EXISTS clinic_booking_id_history (
  id TEXT PRIMARY KEY,
  clinic_id TEXT NOT NULL,
  retired_public_booking_id TEXT NOT NULL UNIQUE,
  retired_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  retired_by_user_id TEXT,
  FOREIGN KEY (clinic_id) REFERENCES clinics(id) ON DELETE CASCADE,
  FOREIGN KEY (retired_by_user_id) REFERENCES users(id) ON DELETE SET NULL
);

-- 2. Clinic-configurable reminder & WhatsApp check-in settings
ALTER TABLE clinic_settings ADD COLUMN reminder_enabled INTEGER NOT NULL DEFAULT 1 CHECK (reminder_enabled IN (0, 1));
ALTER TABLE clinic_settings ADD COLUMN reminder_hours_before INTEGER NOT NULL DEFAULT 24 CHECK (reminder_hours_before BETWEEN 1 AND 168);
ALTER TABLE clinic_settings ADD COLUMN checkin_prompt_enabled INTEGER NOT NULL DEFAULT 1 CHECK (checkin_prompt_enabled IN (0, 1));
ALTER TABLE clinic_settings ADD COLUMN followup_reminder_enabled INTEGER NOT NULL DEFAULT 0 CHECK (followup_reminder_enabled IN (0, 1));

-- 3. Extend existing appointments table with booking reference, source, consent & WhatsApp check-in tracking
ALTER TABLE appointments ADD COLUMN booking_reference TEXT NOT NULL DEFAULT '';
ALTER TABLE appointments ADD COLUMN booking_source TEXT NOT NULL DEFAULT 'clinic_staff' CHECK (booking_source IN ('clinic_staff', 'patient_portal', 'qr_public_booking', 'whatsapp'));
ALTER TABLE appointments ADD COLUMN booked_on_behalf INTEGER NOT NULL DEFAULT 0 CHECK (booked_on_behalf IN (0, 1));
ALTER TABLE appointments ADD COLUMN booked_by_name TEXT NOT NULL DEFAULT '';
ALTER TABLE appointments ADD COLUMN booked_by_relation TEXT NOT NULL DEFAULT '';
ALTER TABLE appointments ADD COLUMN whatsapp_consent INTEGER NOT NULL DEFAULT 0 CHECK (whatsapp_consent IN (0, 1));
ALTER TABLE appointments ADD COLUMN arrival_status TEXT NOT NULL DEFAULT 'not_arrived' CHECK (arrival_status IN ('not_arrived', 'patient_reported_arrived', 'patient_not_yet_arrived', 'staff_verified_checked_in'));
ALTER TABLE appointments ADD COLUMN patient_reported_arrived_at TEXT;
ALTER TABLE appointments ADD COLUMN waiting_10_plus_minutes INTEGER CHECK (waiting_10_plus_minutes IN (0, 1));
ALTER TABLE appointments ADD COLUMN waiting_reported_at TEXT;
ALTER TABLE appointments ADD COLUMN expected_arrival_note TEXT NOT NULL DEFAULT '';
ALTER TABLE appointments ADD COLUMN public_idempotency_key TEXT NOT NULL DEFAULT '';

-- Backfill booking_reference for existing appointments
UPDATE appointments
SET booking_reference = 'UD-' || UPPER(SUBSTR(REPLACE(id, '_', ''), -8))
WHERE booking_reference = '';

CREATE UNIQUE INDEX IF NOT EXISTS idx_appointments_booking_ref
  ON appointments(clinic_id, booking_reference) WHERE booking_reference != '';
CREATE UNIQUE INDEX IF NOT EXISTS idx_appointments_public_idempotency
  ON appointments(clinic_id, public_idempotency_key) WHERE public_idempotency_key != '';
CREATE INDEX IF NOT EXISTS idx_appointments_arrival_status
  ON appointments(clinic_id, appointment_date, arrival_status);

-- 4. Extend per-clinic integration_accounts for multi-clinic WhatsApp Business Cloud API
ALTER TABLE integration_accounts ADD COLUMN display_phone_number TEXT NOT NULL DEFAULT '';
ALTER TABLE integration_accounts ADD COLUMN encrypted_access_token TEXT NOT NULL DEFAULT '';
ALTER TABLE integration_accounts ADD COLUMN webhook_verified_at TEXT;
ALTER TABLE integration_accounts ADD COLUMN last_error TEXT NOT NULL DEFAULT '';

CREATE UNIQUE INDEX IF NOT EXISTS idx_integration_wa_phone_number_id
  ON integration_accounts(phone_number_id)
  WHERE provider = 'whatsapp_cloud' AND phone_number_id != '';

-- 5. Extend notification_jobs for appointment linking, bounded backoff retry & Meta message ID tracking
ALTER TABLE notification_jobs ADD COLUMN appointment_id TEXT;
ALTER TABLE notification_jobs ADD COLUMN next_retry_at TEXT;
ALTER TABLE notification_jobs ADD COLUMN provider_message_id TEXT NOT NULL DEFAULT '';
ALTER TABLE notification_jobs ADD COLUMN delivery_state TEXT NOT NULL DEFAULT 'queued';

CREATE INDEX IF NOT EXISTS idx_notification_jobs_appointment
  ON notification_jobs(clinic_id, appointment_id);
CREATE INDEX IF NOT EXISTS idx_notification_jobs_provider_msg
  ON notification_jobs(provider_message_id) WHERE provider_message_id != '';

-- 6. Two-way WhatsApp communication timeline & idempotent webhook event log (strictly clinic-scoped)
CREATE TABLE IF NOT EXISTS whatsapp_messages (
  id TEXT PRIMARY KEY,
  clinic_id TEXT NOT NULL,
  appointment_id TEXT,
  patient_id TEXT,
  notification_job_id TEXT,
  phone_number_id TEXT NOT NULL DEFAULT '',
  direction TEXT NOT NULL CHECK (direction IN ('outbound', 'inbound')),
  provider_message_id TEXT NOT NULL DEFAULT '',
  reply_to_provider_message_id TEXT NOT NULL DEFAULT '',
  message_type TEXT NOT NULL,
  template_name TEXT NOT NULL DEFAULT '',
  recipient_phone TEXT NOT NULL,
  body_preview TEXT NOT NULL DEFAULT '',
  interactive_reply_id TEXT NOT NULL DEFAULT '',
  interactive_reply_title TEXT NOT NULL DEFAULT '',
  delivery_status TEXT NOT NULL DEFAULT 'queued' CHECK (delivery_status IN ('queued', 'sending', 'sent', 'delivered', 'read', 'failed', 'retry_scheduled', 'received', 'not_connected', 'dev_simulated', 'cancelled')),
  error_code TEXT NOT NULL DEFAULT '',
  error_detail TEXT NOT NULL DEFAULT '',
  needs_staff_review INTEGER NOT NULL DEFAULT 0 CHECK (needs_staff_review IN (0, 1)),
  event_timestamp TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  FOREIGN KEY (clinic_id) REFERENCES clinics(id) ON DELETE CASCADE,
  FOREIGN KEY (clinic_id, appointment_id) REFERENCES appointments(clinic_id, id) ON DELETE SET NULL,
  FOREIGN KEY (clinic_id, patient_id) REFERENCES patients(clinic_id, id) ON DELETE SET NULL,
  FOREIGN KEY (notification_job_id) REFERENCES notification_jobs(id) ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS idx_wa_messages_clinic_appt ON whatsapp_messages(clinic_id, appointment_id, created_at);
CREATE INDEX IF NOT EXISTS idx_wa_messages_clinic_phone ON whatsapp_messages(clinic_id, recipient_phone, created_at);
CREATE UNIQUE INDEX IF NOT EXISTS idx_wa_messages_inbound_dedup
  ON whatsapp_messages(clinic_id, direction, provider_message_id)
  WHERE provider_message_id != '';

-- 7. Active WhatsApp check-in interaction sessions (prevents ambiguous phone-only matching)
CREATE TABLE IF NOT EXISTS whatsapp_checkin_sessions (
  id TEXT PRIMARY KEY,
  clinic_id TEXT NOT NULL,
  appointment_id TEXT NOT NULL,
  patient_id TEXT NOT NULL,
  patient_phone_normalized TEXT NOT NULL,
  phone_number_id TEXT NOT NULL DEFAULT '',
  state TEXT NOT NULL DEFAULT 'awaiting_arrival' CHECK (state IN ('awaiting_arrival', 'awaiting_waiting_time', 'awaiting_eta', 'completed', 'expired', 'cancelled')),
  arrival_prompt_wamid TEXT NOT NULL DEFAULT '',
  waiting_prompt_wamid TEXT NOT NULL DEFAULT '',
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  FOREIGN KEY (clinic_id) REFERENCES clinics(id) ON DELETE CASCADE,
  FOREIGN KEY (clinic_id, appointment_id) REFERENCES appointments(clinic_id, id) ON DELETE CASCADE,
  FOREIGN KEY (clinic_id, patient_id) REFERENCES patients(clinic_id, id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_wa_checkin_sessions_lookup
  ON whatsapp_checkin_sessions(clinic_id, patient_phone_normalized, state, expires_at);
CREATE UNIQUE INDEX IF NOT EXISTS idx_wa_checkin_sessions_appt
  ON whatsapp_checkin_sessions(clinic_id, appointment_id);

-- 8. Webhook status event idempotency log (handles out-of-order / duplicate Meta delivery webhooks)
CREATE TABLE IF NOT EXISTS whatsapp_webhook_events (
  id TEXT PRIMARY KEY,
  clinic_id TEXT,
  event_dedup_key TEXT NOT NULL UNIQUE,
  event_type TEXT NOT NULL,
  provider_message_id TEXT NOT NULL DEFAULT '',
  status_rank INTEGER NOT NULL DEFAULT 0,
  event_timestamp TEXT NOT NULL,
  received_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

-- 9. Public booking sliding-window rate limiter (D1 & SQLite compatible)
CREATE TABLE IF NOT EXISTS public_booking_rate_limits (
  bucket_key TEXT PRIMARY KEY,
  window_start_ms INTEGER NOT NULL,
  request_count INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
