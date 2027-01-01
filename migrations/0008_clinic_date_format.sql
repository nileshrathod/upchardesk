-- Migration 0008: Configurable Per-Clinic Date Format (defaults to DD/MM/YYYY for India)
-- Supported values: DD/MM/YYYY, DD-MM-YYYY, MM/DD/YYYY, YYYY-MM-DD

ALTER TABLE clinic_settings ADD COLUMN date_format TEXT NOT NULL DEFAULT 'DD/MM/YYYY';
