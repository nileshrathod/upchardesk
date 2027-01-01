-- Migration 0002: Clinical Note Templates, Platform Announcements, Support Requests & Onboarding State
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS clinical_note_templates (
  id TEXT PRIMARY KEY,
  clinic_id TEXT NOT NULL,
  name TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'general_ayurveda',
  language TEXT NOT NULL DEFAULT 'en' CHECK (language IN ('en', 'gu')),
  chief_complaint_template TEXT DEFAULT '',
  examination_template TEXT DEFAULT '',
  dietary_advice_template TEXT DEFAULT '',
  lifestyle_template TEXT DEFAULT '',
  created_by_user_id TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  FOREIGN KEY (clinic_id) REFERENCES clinics(id) ON DELETE CASCADE,
  FOREIGN KEY (created_by_user_id) REFERENCES users(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS idx_clinical_note_templates_clinic ON clinical_note_templates(clinic_id);

CREATE TABLE IF NOT EXISTS platform_announcements (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  severity TEXT NOT NULL DEFAULT 'info' CHECK (severity IN ('info', 'maintenance', 'important')),
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
  created_by_user_id TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  FOREIGN KEY (created_by_user_id) REFERENCES users(id) ON DELETE SET NULL
);

CREATE TABLE IF NOT EXISTS support_requests (
  id TEXT PRIMARY KEY,
  clinic_id TEXT,
  submitted_by_user_id TEXT,
  subject TEXT NOT NULL,
  description TEXT NOT NULL,
  priority TEXT NOT NULL DEFAULT 'normal' CHECK (priority IN ('low', 'normal', 'high')),
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'in_progress', 'resolved', 'closed')),
  resolution_notes TEXT DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  FOREIGN KEY (clinic_id) REFERENCES clinics(id) ON DELETE SET NULL,
  FOREIGN KEY (submitted_by_user_id) REFERENCES users(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS idx_support_requests_status ON support_requests(status, created_at);

CREATE TABLE IF NOT EXISTS clinic_documents (
  id TEXT PRIMARY KEY,
  clinic_id TEXT NOT NULL,
  patient_id TEXT NOT NULL,
  title TEXT NOT NULL,
  document_type TEXT NOT NULL DEFAULT 'lab_report' CHECK (document_type IN ('lab_report', 'prescription_copy', 'consent_form', 'referral', 'other')),
  mime_type TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,
  storage_mode TEXT NOT NULL DEFAULT 'metadata_only' CHECK (storage_mode IN ('metadata_only', 'on_demand_pdf', 'r2_object')),
  storage_key TEXT DEFAULT '',
  notes TEXT DEFAULT '',
  uploaded_by_user_id TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  FOREIGN KEY (clinic_id, patient_id) REFERENCES patients(clinic_id, id) ON DELETE CASCADE,
  FOREIGN KEY (uploaded_by_user_id) REFERENCES users(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS idx_clinic_documents_patient ON clinic_documents(clinic_id, patient_id);
