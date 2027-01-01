import type { AuthContext, D1Database, RoleCode } from '../types.ts';

export const PERMISSIONS = {
  CLINIC_SETTINGS_VIEW: 'clinic.settings.view',
  CLINIC_SETTINGS_MANAGE: 'clinic.settings.manage',
  STAFF_VIEW: 'staff.view',
  STAFF_MANAGE: 'staff.manage',
  PATIENTS_VIEW: 'patients.view',
  PATIENTS_MANAGE: 'patients.manage',
  PATIENTS_CLINICAL_VIEW: 'patients.clinical.view',
  APPOINTMENTS_VIEW: 'appointments.view',
  APPOINTMENTS_MANAGE: 'appointments.manage',
  CONSULTATIONS_VIEW: 'consultations.view',
  CONSULTATIONS_MANAGE: 'consultations.manage',
  PRESCRIPTIONS_VIEW: 'prescriptions.view',
  PRESCRIPTIONS_CREATE: 'prescriptions.create',
  PRESCRIPTIONS_SIGN: 'prescriptions.sign',
  MEDICINE_SCHEDULES_MANAGE: 'schedules.manage',
  NOTIFICATIONS_VIEW: 'notifications.view',
  NOTIFICATIONS_SEND: 'notifications.send',
  INTEGRATIONS_MANAGE: 'integrations.manage',
  REPORTS_VIEW: 'reports.view',
  BILLING_MANAGE: 'billing.manage',
  DATA_EXPORT: 'data.export',
  CLINIC_AUDIT_VIEW: 'clinic.audit.view',
  PATIENT_SELF_ACCESS: 'patient.self.access',
  PLATFORM_ADMIN: 'platform.admin',
} as const;

export const ROLE_PERMISSION_MAP: Record<RoleCode, string[]> = {
  super_admin: [PERMISSIONS.PLATFORM_ADMIN],
  clinic_owner: [
    PERMISSIONS.CLINIC_SETTINGS_VIEW,
    PERMISSIONS.CLINIC_SETTINGS_MANAGE,
    PERMISSIONS.STAFF_VIEW,
    PERMISSIONS.STAFF_MANAGE,
    PERMISSIONS.PATIENTS_VIEW,
    PERMISSIONS.PATIENTS_MANAGE,
    PERMISSIONS.PATIENTS_CLINICAL_VIEW,
    PERMISSIONS.APPOINTMENTS_VIEW,
    PERMISSIONS.APPOINTMENTS_MANAGE,
    PERMISSIONS.CONSULTATIONS_VIEW,
    PERMISSIONS.CONSULTATIONS_MANAGE,
    PERMISSIONS.PRESCRIPTIONS_VIEW,
    PERMISSIONS.PRESCRIPTIONS_CREATE,
    PERMISSIONS.PRESCRIPTIONS_SIGN,
    PERMISSIONS.MEDICINE_SCHEDULES_MANAGE,
    PERMISSIONS.NOTIFICATIONS_VIEW,
    PERMISSIONS.NOTIFICATIONS_SEND,
    PERMISSIONS.INTEGRATIONS_MANAGE,
    PERMISSIONS.REPORTS_VIEW,
    PERMISSIONS.BILLING_MANAGE,
    PERMISSIONS.DATA_EXPORT,
    PERMISSIONS.CLINIC_AUDIT_VIEW,
  ],
  clinic_admin: [
    PERMISSIONS.CLINIC_SETTINGS_VIEW,
    PERMISSIONS.CLINIC_SETTINGS_MANAGE,
    PERMISSIONS.STAFF_VIEW,
    PERMISSIONS.STAFF_MANAGE,
    PERMISSIONS.PATIENTS_VIEW,
    PERMISSIONS.PATIENTS_MANAGE,
    PERMISSIONS.APPOINTMENTS_VIEW,
    PERMISSIONS.APPOINTMENTS_MANAGE,
    PERMISSIONS.NOTIFICATIONS_VIEW,
    PERMISSIONS.NOTIFICATIONS_SEND,
    PERMISSIONS.REPORTS_VIEW,
    PERMISSIONS.CLINIC_AUDIT_VIEW,
  ],
  doctor: [
    PERMISSIONS.CLINIC_SETTINGS_VIEW,
    PERMISSIONS.STAFF_VIEW,
    PERMISSIONS.PATIENTS_VIEW,
    PERMISSIONS.PATIENTS_MANAGE,
    PERMISSIONS.PATIENTS_CLINICAL_VIEW,
    PERMISSIONS.APPOINTMENTS_VIEW,
    PERMISSIONS.APPOINTMENTS_MANAGE,
    PERMISSIONS.CONSULTATIONS_VIEW,
    PERMISSIONS.CONSULTATIONS_MANAGE,
    PERMISSIONS.PRESCRIPTIONS_VIEW,
    PERMISSIONS.PRESCRIPTIONS_CREATE,
    PERMISSIONS.PRESCRIPTIONS_SIGN,
    PERMISSIONS.MEDICINE_SCHEDULES_MANAGE,
    PERMISSIONS.NOTIFICATIONS_VIEW,
    PERMISSIONS.NOTIFICATIONS_SEND,
    PERMISSIONS.REPORTS_VIEW,
  ],
  receptionist: [
    PERMISSIONS.CLINIC_SETTINGS_VIEW,
    PERMISSIONS.STAFF_VIEW,
    PERMISSIONS.PATIENTS_VIEW,
    PERMISSIONS.PATIENTS_MANAGE,
    PERMISSIONS.APPOINTMENTS_VIEW,
    PERMISSIONS.APPOINTMENTS_MANAGE,
    PERMISSIONS.NOTIFICATIONS_VIEW,
    PERMISSIONS.NOTIFICATIONS_SEND,
  ],
  patient: [PERMISSIONS.PATIENT_SELF_ACCESS],
};

export function resolveEffectivePermissions(
  roleCode: RoleCode,
  customPermissionsJson?: string | null
): Set<string> {
  const base = new Set<string>(ROLE_PERMISSION_MAP[roleCode] ?? []);
  if (customPermissionsJson && roleCode === 'clinic_admin') {
    try {
      const parsed = JSON.parse(customPermissionsJson) as {
        allow?: string[];
        deny?: string[];
      };
      for (const p of parsed.allow ?? []) {
        if (p !== PERMISSIONS.PLATFORM_ADMIN && p !== PERMISSIONS.PRESCRIPTIONS_SIGN) {
          base.add(p);
        }
      }
      for (const p of parsed.deny ?? []) {
        base.delete(p);
      }
    } catch {
      // Ignore malformed custom JSON safely
    }
  }
  return base;
}

export function hasPermission(auth: AuthContext, permission: string): boolean {
  return auth.permissions.has(permission);
}

/**
 * Verifies that a caller is authorized to operate within a specific clinic tenant.
 * Blocks cross-tenant access and blocks suspended/deactivated clinics while preserving records.
 * Super admins do NOT get automatic access to clinical records without a valid time-limited support grant.
 */
export async function verifyTenantScope(
  db: D1Database,
  auth: AuthContext,
  targetClinicId: string,
  options: { requireActiveClinic?: boolean; clinicalData?: boolean } = {}
): Promise<{ allowed: boolean; reason?: string; viaSupportGrant?: boolean }> {
  const { requireActiveClinic = true, clinicalData = false } = options;

  if (!targetClinicId) {
    return { allowed: false, reason: 'No active clinic workspace selected.' };
  }

  // Super admin access check: never unrestricted clinical access by default
  if (auth.roleCode === 'super_admin' && auth.activeClinicId !== targetClinicId) {
    if (clinicalData) {
      const nowIso = new Date().toISOString();
      const grant = await db
        .prepare(
          `SELECT id FROM support_access_grants
           WHERE clinic_id = ? AND granted_to_user_id = ? AND scope = 'read_clinical_support'
             AND revoked_at IS NULL AND expires_at > ?
           LIMIT 1`
        )
        .bind(targetClinicId, auth.user.id, nowIso)
        .first<{ id: string }>();

      if (grant) {
        return { allowed: true, viaSupportGrant: true };
      }
      return {
        allowed: false,
        reason: 'Super administrators require an active, clinic-authorized support access grant to view clinical records.',
      };
    }
    return { allowed: false, reason: 'Cross-tenant access denied.' };
  }

  // Must match verified session active clinic and verified membership
  const membership = auth.memberships.find((m) => m.clinic_id === targetClinicId);
  if (!membership || auth.activeClinicId !== targetClinicId) {
    return { allowed: false, reason: 'Unauthorized cross-clinic access denied.' };
  }

  const clinic = await db
    .prepare(`SELECT status FROM clinics WHERE id = ? AND deleted_at IS NULL`)
    .bind(targetClinicId)
    .first<{ status: string }>();

  if (!clinic) {
    return { allowed: false, reason: 'Clinic workspace not found.' };
  }

  if (requireActiveClinic && (clinic.status === 'suspended' || clinic.status === 'deactivated')) {
    return {
      allowed: false,
      reason:
        'This clinic workspace is currently suspended. Clinical records are safely preserved; please contact platform support.',
    };
  }

  return { allowed: true };
}
