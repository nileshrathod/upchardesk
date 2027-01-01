-- Migration 0003: Per-clinic White-Label Light/Dark Theme Palettes & Custom Dark Logo
-- Adds tenant-isolated white-label customization columns to clinic_settings

ALTER TABLE clinic_settings ADD COLUMN dark_logo_url TEXT NOT NULL DEFAULT '';
ALTER TABLE clinic_settings ADD COLUMN theme_config_json TEXT NOT NULL DEFAULT '{}';
