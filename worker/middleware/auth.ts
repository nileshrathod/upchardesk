import type { Context, MiddlewareHandler } from 'hono';
import type { AuthContext, AuthUser, ClinicMembershipSummary, RoleCode, WorkerEnv } from '../types.ts';
import { sha256Hex } from '../lib/crypto.ts';
import { hasPermission, resolveEffectivePermissions, verifyTenantScope } from '../lib/rbac.ts';
import { writeAuditLog } from '../lib/audit.ts';

export type AppVariables = {
  auth: AuthContext | null;
};

export type AppContext = Context<{ Bindings: WorkerEnv; Variables: AppVariables }>;

export const securityHeadersMiddleware: MiddlewareHandler<{
  Bindings: WorkerEnv;
  Variables: AppVariables;
}> = async (c, next) => {
  await next();
  c.header('X-Content-Type-Options', 'nosniff');
  c.header('Referrer-Policy', 'strict-origin-when-cross-origin');
  c.header('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  c.header('Cache-Control', 'no-store');
};

export const sessionAuthMiddleware: MiddlewareHandler<{
  Bindings: WorkerEnv;
  Variables: AppVariables;
}> = async (c, next) => {
  c.set('auth', null);

  const authHeader = c.req.header('Authorization');
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    await next();
    return;
  }

  const rawToken = authHeader.slice(7).trim();
  if (!rawToken || rawToken.length < 16) {
    await next();
    return;
  }

  const tokenHash = await sha256Hex(rawToken);
  const nowIso = new Date().toISOString();

  const session = await c.env.DB.prepare(
    `SELECT id, user_id, active_clinic_id, expires_at
     FROM user_sessions
     WHERE token_hash = ? AND revoked_at IS NULL AND expires_at > ?`
  )
    .bind(tokenHash, nowIso)
    .first<{ id: string; user_id: string; active_clinic_id: string | null; expires_at: string }>();

  if (!session) {
    await next();
    return;
  }

  const user = await c.env.DB.prepare(
    `SELECT id, email, phone, full_name, preferred_language, is_platform_super_admin, email_verified, status
     FROM users
     WHERE id = ? AND status = 'active'`
  )
    .bind(session.user_id)
    .first<AuthUser>();

  if (!user) {
    await next();
    return;
  }

  // Load verified staff memberships
  const staffRows = await c.env.DB.prepare(
    `SELECT sm.clinic_id, sm.role_code, sm.custom_permissions_json,
            cl.name AS clinic_name, cl.slug AS clinic_slug, cl.status AS clinic_status,
            dp.id AS doctor_id
     FROM staff_memberships sm
     JOIN clinics cl ON cl.id = sm.clinic_id AND cl.deleted_at IS NULL
     LEFT JOIN doctor_profiles dp ON dp.clinic_id = sm.clinic_id AND dp.user_id = sm.user_id AND dp.is_active = 1
     WHERE sm.user_id = ? AND sm.status = 'active'`
  )
    .bind(user.id)
    .all<{
      clinic_id: string;
      role_code: RoleCode;
      custom_permissions_json: string | null;
      clinic_name: string;
      clinic_slug: string;
      clinic_status: string;
      doctor_id: string | null;
    }>();

  // Load verified patient records linked to this user
  const patientRows = await c.env.DB.prepare(
    `SELECT p.id AS patient_id, p.clinic_id,
            cl.name AS clinic_name, cl.slug AS clinic_slug, cl.status AS clinic_status
     FROM patients p
     JOIN clinics cl ON cl.id = p.clinic_id AND cl.deleted_at IS NULL
     WHERE p.user_id = ? AND p.status = 'active'`
  )
    .bind(user.id)
    .all<{
      patient_id: string;
      clinic_id: string;
      clinic_name: string;
      clinic_slug: string;
      clinic_status: string;
    }>();

  const memberships: ClinicMembershipSummary[] = [];
  const customPermMap = new Map<string, string | null>();

  for (const s of staffRows.results) {
    memberships.push({
      clinic_id: s.clinic_id,
      clinic_name: s.clinic_name,
      clinic_slug: s.clinic_slug,
      clinic_status: s.clinic_status,
      role_code: s.role_code,
      doctor_id: s.doctor_id,
    });
    customPermMap.set(s.clinic_id, s.custom_permissions_json);
  }

  for (const p of patientRows.results) {
    if (!memberships.some((m) => m.clinic_id === p.clinic_id)) {
      memberships.push({
        clinic_id: p.clinic_id,
        clinic_name: p.clinic_name,
        clinic_slug: p.clinic_slug,
        clinic_status: p.clinic_status,
        role_code: 'patient',
        patient_id: p.patient_id,
      });
    }
  }

  let activeClinicId: string | null = null;
  let activeClinicStatus: string | null = null;
  let roleCode: RoleCode = user.is_platform_super_admin ? 'super_admin' : 'patient';
  let doctorId: string | null = null;
  let patientId: string | null = null;
  let customPerms: string | null = null;

  if (session.active_clinic_id) {
    const matched = memberships.find((m) => m.clinic_id === session.active_clinic_id);
    if (matched) {
      activeClinicId = matched.clinic_id;
      activeClinicStatus = matched.clinic_status;
      roleCode = matched.role_code;
      doctorId = matched.doctor_id ?? null;
      patientId = matched.patient_id ?? null;
      customPerms = customPermMap.get(matched.clinic_id) ?? null;
    }
  } else if (!user.is_platform_super_admin && memberships.length > 0) {
    const first = memberships[0];
    activeClinicId = first.clinic_id;
    activeClinicStatus = first.clinic_status;
    roleCode = first.role_code;
    doctorId = first.doctor_id ?? null;
    patientId = first.patient_id ?? null;
    customPerms = customPermMap.get(first.clinic_id) ?? null;
  }

  const permissions = resolveEffectivePermissions(roleCode, customPerms);

  c.set('auth', {
    user,
    sessionId: session.id,
    activeClinicId,
    activeClinicStatus,
    roleCode,
    permissions,
    doctorId,
    patientId,
    memberships,
  });

  await next();
};

export function requireAuth(c: AppContext): AuthContext | Response {
  const auth = c.get('auth');
  if (!auth) {
    return c.json({ error: 'Authentication required. Please sign in.' }, 401);
  }
  return auth;
}

export async function requireClinicPermission(
  c: AppContext,
  permission: string,
  options: { allowOnboarding?: boolean; clinicalData?: boolean } = {}
): Promise<{ auth: AuthContext; clinicId: string } | Response> {
  const auth = c.get('auth');
  if (!auth) {
    return c.json({ error: 'Authentication required.' }, 401);
  }

  // Never trust a header-supplied clinic ID that conflicts with verified session membership
  const requestedClinicHeader = c.req.header('X-Clinic-Id');
  const targetClinicId = requestedClinicHeader || auth.activeClinicId || '';

  const tenantCheck = await verifyTenantScope(c.env.DB, auth, targetClinicId, {
    requireActiveClinic: true,
    clinicalData: options.clinicalData ?? false,
  });

  if (!tenantCheck.allowed) {
    await writeAuditLog(c.env.DB, {
      clinicId: targetClinicId || auth.activeClinicId,
      actorUserId: auth.user.id,
      actorRole: auth.roleCode,
      action: 'tenant_access_denied',
      entityType: 'clinic',
      entityId: targetClinicId,
      outcome: 'denied',
      metadata: { path: c.req.path, reason: tenantCheck.reason },
    });
    return c.json({ error: tenantCheck.reason ?? 'Access denied.' }, 403);
  }

  if (!tenantCheck.viaSupportGrant && !hasPermission(auth, permission)) {
    await writeAuditLog(c.env.DB, {
      clinicId: targetClinicId,
      actorUserId: auth.user.id,
      actorRole: auth.roleCode,
      action: 'permission_denied',
      entityType: 'route',
      entityId: c.req.path,
      outcome: 'denied',
      metadata: { required_permission: permission },
    });
    return c.json({ error: `Insufficient permissions (${permission}).` }, 403);
  }

  return { auth, clinicId: targetClinicId };
}

export function requireSuperAdmin(c: AppContext): AuthContext | Response {
  const auth = c.get('auth');
  if (!auth) {
    return c.json({ error: 'Authentication required.' }, 401);
  }
  if (!auth.user.is_platform_super_admin) {
    return c.json({ error: 'Platform super administrator access required.' }, 403);
  }
  return auth;
}
