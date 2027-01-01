-- Migration 0007: Idempotent Production Reference Seed Data (Roles, RBAC Permissions & Subscription Plans)
-- Ensures a freshly migrated Cloudflare D1 production database has required system roles,
-- RBAC permissions, and default subscription plans without inserting any demo clinics or test users.

-- 1. Core System Roles
INSERT OR IGNORE INTO roles (id, code, name, scope, description) VALUES
  ('role_super_admin', 'super_admin', 'Platform Super Administrator', 'platform', 'Operates SaaS tenants, plans, and platform security'),
  ('role_clinic_owner', 'clinic_owner', 'Clinic Owner', 'clinic', 'Full control over clinic workspace, staff, branding, billing, and exports'),
  ('role_clinic_admin', 'clinic_admin', 'Clinic Administrator', 'clinic', 'Configurable administrative access to clinic operations'),
  ('role_doctor', 'doctor', 'Doctor', 'clinic', 'Conducts consultations, clinical records, and signed prescriptions'),
  ('role_receptionist', 'receptionist', 'Receptionist', 'clinic', 'Registers patients, manages appointments, queue, and check-ins'),
  ('role_patient', 'patient', 'Patient', 'patient', 'Views own appointments, shared prescriptions, and medicine reminders');

-- 2. RBAC Permissions
INSERT OR IGNORE INTO permissions (id, code, module, description) VALUES
  ('perm_clinic_settings_view', 'clinic.settings.view', 'clinic', 'clinic.settings.view'),
  ('perm_clinic_settings_manage', 'clinic.settings.manage', 'clinic', 'clinic.settings.manage'),
  ('perm_staff_view', 'staff.view', 'staff', 'staff.view'),
  ('perm_staff_manage', 'staff.manage', 'staff', 'staff.manage'),
  ('perm_patients_view', 'patients.view', 'patients', 'patients.view'),
  ('perm_patients_manage', 'patients.manage', 'patients', 'patients.manage'),
  ('perm_patients_clinical_view', 'patients.clinical.view', 'patients', 'patients.clinical.view'),
  ('perm_appointments_view', 'appointments.view', 'appointments', 'appointments.view'),
  ('perm_appointments_manage', 'appointments.manage', 'appointments', 'appointments.manage'),
  ('perm_consultations_view', 'consultations.view', 'consultations', 'consultations.view'),
  ('perm_consultations_manage', 'consultations.manage', 'consultations', 'consultations.manage'),
  ('perm_prescriptions_view', 'prescriptions.view', 'prescriptions', 'prescriptions.view'),
  ('perm_prescriptions_create', 'prescriptions.create', 'prescriptions', 'prescriptions.create'),
  ('perm_prescriptions_sign', 'prescriptions.sign', 'prescriptions', 'prescriptions.sign'),
  ('perm_schedules_manage', 'schedules.manage', 'schedules', 'schedules.manage'),
  ('perm_notifications_view', 'notifications.view', 'notifications', 'notifications.view'),
  ('perm_notifications_send', 'notifications.send', 'notifications', 'notifications.send'),
  ('perm_integrations_manage', 'integrations.manage', 'integrations', 'integrations.manage'),
  ('perm_reports_view', 'reports.view', 'reports', 'reports.view'),
  ('perm_billing_manage', 'billing.manage', 'billing', 'billing.manage'),
  ('perm_data_export', 'data.export', 'data', 'data.export'),
  ('perm_clinic_audit_view', 'clinic.audit.view', 'clinic', 'clinic.audit.view'),
  ('perm_patient_self_access', 'patient.self.access', 'patient', 'patient.self.access'),
  ('perm_platform_admin', 'platform.admin', 'platform', 'platform.admin');

-- 3. Role-to-Permission Mappings
INSERT OR IGNORE INTO role_permissions (role_id, permission_id) VALUES
  -- super_admin
  ('role_super_admin', 'perm_platform_admin'),
  -- clinic_owner
  ('role_clinic_owner', 'perm_clinic_settings_view'),
  ('role_clinic_owner', 'perm_clinic_settings_manage'),
  ('role_clinic_owner', 'perm_staff_view'),
  ('role_clinic_owner', 'perm_staff_manage'),
  ('role_clinic_owner', 'perm_patients_view'),
  ('role_clinic_owner', 'perm_patients_manage'),
  ('role_clinic_owner', 'perm_patients_clinical_view'),
  ('role_clinic_owner', 'perm_appointments_view'),
  ('role_clinic_owner', 'perm_appointments_manage'),
  ('role_clinic_owner', 'perm_consultations_view'),
  ('role_clinic_owner', 'perm_consultations_manage'),
  ('role_clinic_owner', 'perm_prescriptions_view'),
  ('role_clinic_owner', 'perm_prescriptions_create'),
  ('role_clinic_owner', 'perm_prescriptions_sign'),
  ('role_clinic_owner', 'perm_schedules_manage'),
  ('role_clinic_owner', 'perm_notifications_view'),
  ('role_clinic_owner', 'perm_notifications_send'),
  ('role_clinic_owner', 'perm_integrations_manage'),
  ('role_clinic_owner', 'perm_reports_view'),
  ('role_clinic_owner', 'perm_billing_manage'),
  ('role_clinic_owner', 'perm_data_export'),
  ('role_clinic_owner', 'perm_clinic_audit_view'),
  -- clinic_admin
  ('role_clinic_admin', 'perm_clinic_settings_view'),
  ('role_clinic_admin', 'perm_clinic_settings_manage'),
  ('role_clinic_admin', 'perm_staff_view'),
  ('role_clinic_admin', 'perm_staff_manage'),
  ('role_clinic_admin', 'perm_patients_view'),
  ('role_clinic_admin', 'perm_patients_manage'),
  ('role_clinic_admin', 'perm_appointments_view'),
  ('role_clinic_admin', 'perm_appointments_manage'),
  ('role_clinic_admin', 'perm_notifications_view'),
  ('role_clinic_admin', 'perm_notifications_send'),
  ('role_clinic_admin', 'perm_reports_view'),
  ('role_clinic_admin', 'perm_clinic_audit_view'),
  -- doctor
  ('role_doctor', 'perm_clinic_settings_view'),
  ('role_doctor', 'perm_staff_view'),
  ('role_doctor', 'perm_patients_view'),
  ('role_doctor', 'perm_patients_manage'),
  ('role_doctor', 'perm_patients_clinical_view'),
  ('role_doctor', 'perm_appointments_view'),
  ('role_doctor', 'perm_appointments_manage'),
  ('role_doctor', 'perm_consultations_view'),
  ('role_doctor', 'perm_consultations_manage'),
  ('role_doctor', 'perm_prescriptions_view'),
  ('role_doctor', 'perm_prescriptions_create'),
  ('role_doctor', 'perm_prescriptions_sign'),
  ('role_doctor', 'perm_schedules_manage'),
  ('role_doctor', 'perm_notifications_view'),
  ('role_doctor', 'perm_notifications_send'),
  ('role_doctor', 'perm_reports_view'),
  -- receptionist
  ('role_receptionist', 'perm_clinic_settings_view'),
  ('role_receptionist', 'perm_staff_view'),
  ('role_receptionist', 'perm_patients_view'),
  ('role_receptionist', 'perm_patients_manage'),
  ('role_receptionist', 'perm_appointments_view'),
  ('role_receptionist', 'perm_appointments_manage'),
  ('role_receptionist', 'perm_notifications_view'),
  ('role_receptionist', 'perm_notifications_send'),
  -- patient
  ('role_patient', 'perm_patient_self_access');

-- 4. Default Configurable Subscription Plans (Editable by Super Admin)
INSERT OR IGNORE INTO subscription_plans
  (id, code, name, target_audience, description, price_monthly, price_yearly, currency, trial_days, sort_order)
VALUES
  ('plan_starter', 'starter', 'Starter', 'For independent doctors & solo clinics', 'Essential clinic operations, bilingual A4 prescriptions, and patient booking for single-doctor clinics.', 999, 9990, 'INR', 14, 1),
  ('plan_professional', 'professional', 'Professional', 'For growing multi-doctor clinics', 'Multi-doctor scheduling, WhatsApp Cloud API notifications, medicine reminders, and operational analytics.', 2499, 24990, 'INR', 14, 2),
  ('plan_business', 'business', 'Business', 'For multi-specialty clinics & nursing homes', 'High-volume consultations, custom domain support, priority support, and full clinic white-labeling.', 4999, 49990, 'INR', 14, 3);

-- 5. Plan Entitlements
INSERT OR IGNORE INTO plan_entitlements (id, plan_id, feature_key, limit_value, is_enabled) VALUES
  ('ent_starter_max_doctors', 'plan_starter', 'max_doctors', 1, 1),
  ('ent_starter_max_staff', 'plan_starter', 'max_staff', 3, 1),
  ('ent_starter_monthly_appointments', 'plan_starter', 'monthly_appointments', 300, 1),
  ('ent_starter_patient_portal', 'plan_starter', 'patient_portal', NULL, 1),
  ('ent_starter_whatsapp_integration', 'plan_starter', 'whatsapp_integration', NULL, 0),
  ('ent_starter_prescription_branding', 'plan_starter', 'prescription_branding', NULL, 1),
  ('ent_starter_advanced_reports', 'plan_starter', 'advanced_reports', NULL, 0),
  ('ent_starter_custom_domain', 'plan_starter', 'custom_domain', NULL, 0),
  ('ent_starter_data_export', 'plan_starter', 'data_export', NULL, 1),

  ('ent_professional_max_doctors', 'plan_professional', 'max_doctors', 5, 1),
  ('ent_professional_max_staff', 'plan_professional', 'max_staff', 15, 1),
  ('ent_professional_monthly_appointments', 'plan_professional', 'monthly_appointments', 1500, 1),
  ('ent_professional_patient_portal', 'plan_professional', 'patient_portal', NULL, 1),
  ('ent_professional_whatsapp_integration', 'plan_professional', 'whatsapp_integration', NULL, 1),
  ('ent_professional_prescription_branding', 'plan_professional', 'prescription_branding', NULL, 1),
  ('ent_professional_advanced_reports', 'plan_professional', 'advanced_reports', NULL, 1),
  ('ent_professional_custom_domain', 'plan_professional', 'custom_domain', NULL, 0),
  ('ent_professional_data_export', 'plan_professional', 'data_export', NULL, 1),

  ('ent_business_max_doctors', 'plan_business', 'max_doctors', 20, 1),
  ('ent_business_max_staff', 'plan_business', 'max_staff', 60, 1),
  ('ent_business_monthly_appointments', 'plan_business', 'monthly_appointments', 10000, 1),
  ('ent_business_patient_portal', 'plan_business', 'patient_portal', NULL, 1),
  ('ent_business_whatsapp_integration', 'plan_business', 'whatsapp_integration', NULL, 1),
  ('ent_business_prescription_branding', 'plan_business', 'prescription_branding', NULL, 1),
  ('ent_business_advanced_reports', 'plan_business', 'advanced_reports', NULL, 1),
  ('ent_business_custom_domain', 'plan_business', 'custom_domain', NULL, 1),
  ('ent_business_data_export', 'plan_business', 'data_export', NULL, 1);
