import { Hono } from 'hono';
import { z } from 'zod';
import type { WorkerEnv } from '../types.ts';
import type { AppVariables } from '../middleware/auth.ts';
import { requireAuth, requireSuperAdmin } from '../middleware/auth.ts';
import {
  generateId,
  generatePublicBookingId,
  generateToken,
  generateVerificationCode,
  hashPassword,
  sha256Hex,
  verifyPassword,
} from '../lib/crypto.ts';
import { writeAuditLog } from '../lib/audit.ts';
import { PERMISSIONS } from '../lib/rbac.ts';
import { formatIndianPhoneDisplay, generateClinicCode, normalizeIndianPhone } from '../lib/phone.ts';

const authRoutes = new Hono<{ Bindings: WorkerEnv; Variables: AppVariables }>();

function slugify(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
}

async function createSession(
  db: WorkerEnv['DB'],
  userId: string,
  activeClinicId: string | null,
  req: Request
): Promise<string> {
  const rawToken = generateToken(32);
  const tokenHash = await sha256Hex(rawToken);
  const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
  await db
    .prepare(
      `INSERT INTO user_sessions (id, user_id, active_clinic_id, token_hash, expires_at, user_agent)
       VALUES (?, ?, ?, ?, ?, ?)`
    )
    .bind(
      generateId('ses'),
      userId,
      activeClinicId,
      tokenHash,
      expiresAt,
      req.headers.get('user-agent')?.slice(0, 180) ?? ''
    )
    .run();
  return rawToken;
}

// Public bootstrap: subscription plans, public clinic directory (for booking), announcements, domain/QR code resolution
authRoutes.get('/api/public/bootstrap', async (c) => {
  const host = (c.req.header('host') ?? '').split(':')[0].toLowerCase();
  const slugParam = c.req.query('slug')?.trim().toLowerCase() ?? '';
  const codeParam = c.req.query('clinicCode')?.trim().toUpperCase() ?? '';

  const plansRes = await c.env.DB.prepare(
    `SELECT id, code, name, target_audience, description, price_monthly, price_yearly, currency, trial_days
     FROM subscription_plans WHERE is_active = 1 ORDER BY sort_order ASC`
  ).all<Record<string, unknown>>();

  const entitlementsRes = await c.env.DB.prepare(
    `SELECT plan_id, feature_key, limit_value, is_enabled FROM plan_entitlements`
  ).all<{ plan_id: string; feature_key: string; limit_value: number | null; is_enabled: number }>();

  const plans = plansRes.results.map((p) => ({
    ...p,
    entitlements: entitlementsRes.results.filter((e) => e.plan_id === p.id),
  }));

  const publicClinics = await c.env.DB.prepare(
    `SELECT c.id, c.slug, c.clinic_code, c.name, c.city, c.state, c.default_language, c.phone,
            cs.primary_color, cs.secondary_color, cs.logo_url, cs.dark_logo_url, cs.theme_config_json,
            cs.patient_self_booking_enabled, cs.date_format
     FROM clinics c
     LEFT JOIN clinic_settings cs ON cs.clinic_id = c.id
     WHERE c.status = 'active' AND c.deleted_at IS NULL
     ORDER BY c.created_at ASC`
  ).all<Record<string, unknown>>();

  const announcements = await c.env.DB.prepare(
    `SELECT id, title, body, severity, created_at FROM platform_announcements WHERE is_active = 1 ORDER BY created_at DESC LIMIT 3`
  ).all<Record<string, unknown>>();

  // Safe hostname-to-tenant or QR clinicCode resolution
  let resolvedClinic: Record<string, unknown> | null = null;
  if (codeParam && /^[A-Z0-9-]{3,24}$/.test(codeParam)) {
    resolvedClinic =
      (await c.env.DB.prepare(
        `SELECT c.id, c.slug, c.clinic_code, c.name, c.city, c.state, c.address, c.phone, c.default_language,
                cs.primary_color, cs.secondary_color, cs.logo_url, cs.dark_logo_url, cs.theme_config_json, cs.services_json, cs.working_hours_json, cs.date_format
         FROM clinics c
         LEFT JOIN clinic_settings cs ON cs.clinic_id = c.id
         WHERE UPPER(c.clinic_code) = ? AND c.status = 'active' AND c.deleted_at IS NULL`
      )
        .bind(codeParam)
        .first<Record<string, unknown>>()) ?? null;
  } else if (slugParam) {
    resolvedClinic =
      (await c.env.DB.prepare(
        `SELECT c.id, c.slug, c.clinic_code, c.name, c.city, c.state, c.address, c.phone, c.default_language,
                cs.primary_color, cs.secondary_color, cs.logo_url, cs.dark_logo_url, cs.theme_config_json, cs.services_json, cs.working_hours_json, cs.date_format
         FROM clinics c
         LEFT JOIN clinic_settings cs ON cs.clinic_id = c.id
         WHERE c.slug = ? AND c.status = 'active' AND c.deleted_at IS NULL`
      )
        .bind(slugParam)
        .first<Record<string, unknown>>()) ?? null;
  } else if (host && host !== 'localhost' && !host.endsWith('.run.app')) {
    resolvedClinic =
      (await c.env.DB.prepare(
        `SELECT c.id, c.slug, c.clinic_code, c.name, c.city, c.state, c.address, c.phone, c.default_language,
                cs.primary_color, cs.secondary_color, cs.logo_url, cs.dark_logo_url, cs.theme_config_json, cs.services_json, cs.working_hours_json, cs.date_format
         FROM clinic_domains cd
         JOIN clinics c ON c.id = cd.clinic_id
         LEFT JOIN clinic_settings cs ON cs.clinic_id = c.id
         WHERE LOWER(cd.hostname) = ? AND cd.verification_status = 'verified' AND c.status = 'active'`
      )
        .bind(host)
        .first<Record<string, unknown>>()) ?? null;
  }

  const superAdminExists = await c.env.DB.prepare(
    `SELECT id FROM users WHERE is_platform_super_admin = 1 LIMIT 1`
  ).first();

  return c.json({
    appEnv: c.env.APP_ENV ?? 'development',
    primaryDomain: c.env.PRIMARY_DOMAIN || host || 'localhost:3000',
    superAdminInitialized: Boolean(superAdminExists),
    plans,
    clinics: publicClinics.results,
    resolvedClinic,
    announcements: announcements.results,
  });
});

// Public clinic lookup by unique QR clinic code (for QR scan -> registration & booking)
authRoutes.get('/api/public/clinics/by-code/:code', async (c) => {
  const rawCode = String(c.req.param('code') ?? '').trim().toUpperCase();
  if (!/^[A-Z0-9-]{3,24}$/.test(rawCode)) {
    return c.json({ error: 'Invalid clinic code format.' }, 400);
  }

  const clinic = await c.env.DB.prepare(
    `SELECT c.id, c.slug, c.clinic_code, c.name, c.city, c.state, c.address, c.phone, c.timezone, c.default_language,
            cs.primary_color, cs.secondary_color, cs.logo_url, cs.dark_logo_url, cs.theme_config_json,
            cs.patient_self_booking_enabled, cs.date_format
     FROM clinics c
     LEFT JOIN clinic_settings cs ON cs.clinic_id = c.id
     WHERE UPPER(c.clinic_code) = ? AND c.status = 'active' AND c.deleted_at IS NULL`
  )
    .bind(rawCode)
    .first<Record<string, unknown>>();

  if (!clinic) {
    return c.json({ error: 'No active clinic found for this code.' }, 404);
  }

  const doctors = await c.env.DB.prepare(
    `SELECT id, display_name, qualifications, specialization, consultation_fee_inr, slot_duration_minutes
     FROM doctor_profiles WHERE clinic_id = ? AND is_active = 1`
  )
    .bind(clinic.id)
    .all();

  return c.json({ clinic, doctors: doctors.results });
});

// Public doctors list for a specific active clinic (for patient self-booking)
authRoutes.get('/api/public/clinics/:slug/doctors', async (c) => {
  const slug = c.req.param('slug');
  const clinic = await c.env.DB.prepare(
    `SELECT id, name, slug, clinic_code, city, state, timezone, default_language FROM clinics WHERE slug = ? AND status = 'active' AND deleted_at IS NULL`
  )
    .bind(slug)
    .first<{ id: string; name: string; slug: string; clinic_code: string; city: string; state: string; timezone: string; default_language: string }>();

  if (!clinic) {
    return c.json({ error: 'Clinic not found or unavailable.' }, 404);
  }

  const doctors = await c.env.DB.prepare(
    `SELECT id, display_name, qualifications, specialization, consultation_fee_inr, slot_duration_minutes
     FROM doctor_profiles WHERE clinic_id = ? AND is_active = 1`
  )
    .bind(clinic.id)
    .all();

  return c.json({ clinic, doctors: doctors.results });
});

// First-run Super Admin setup (locks itself permanently once any super admin exists)
const setupAdminSchema = z.object({
  fullName: z.string().min(2).max(100),
  email: z.string().email(),
  password: z.string().min(8).max(128),
});

authRoutes.post('/api/auth/setup-super-admin', async (c) => {
  const existing = await c.env.DB.prepare(
    `SELECT id FROM users WHERE is_platform_super_admin = 1 LIMIT 1`
  ).first();
  if (existing) {
    return c.json({ error: 'Platform super administrator is already initialized.' }, 409);
  }

  const body = await c.req.json().catch(() => null);
  const parsed = setupAdminSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Invalid input.', details: parsed.error.flatten() }, 400);
  }

  const userId = generateId('usr');
  const passwordHash = await hashPassword(parsed.data.password);
  await c.env.DB.prepare(
    `INSERT INTO users (id, email, full_name, password_hash, preferred_language, is_platform_super_admin, email_verified)
     VALUES (?, ?, ?, ?, 'en', 1, 1)`
  )
    .bind(userId, parsed.data.email.toLowerCase(), parsed.data.fullName, passwordHash)
    .run();

  const token = await createSession(c.env.DB, userId, null, c.req.raw);
  await writeAuditLog(c.env.DB, {
    actorUserId: userId,
    actorRole: 'super_admin',
    action: 'super_admin_initialized',
    entityType: 'user',
    entityId: userId,
  });

  return c.json({ token, userId }, 201);
});

// Login (supports Email OR Indian +91 / 10-digit Mobile Number)
const loginSchema = z
  .object({
    email: z.string().optional(),
    phone: z.string().optional(),
    identifier: z.string().optional(),
    password: z.string().min(1),
  })
  .refine((d) => Boolean((d.identifier || d.email || d.phone || '').trim()), {
    message: 'Email or mobile number is required.',
  });

authRoutes.post('/api/auth/login', async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = loginSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Please enter a valid mobile number or email and password.' }, 400);
  }

  const rawIdentifier = (parsed.data.identifier || parsed.data.phone || parsed.data.email || '').trim();
  const isEmailLogin = rawIdentifier.includes('@');

  let user: {
    id: string;
    email: string;
    phone: string | null;
    full_name: string;
    password_hash: string;
    preferred_language: 'en' | 'gu';
    is_platform_super_admin: number;
    email_verified: number;
    status: string;
  } | null = null;

  if (isEmailLogin) {
    user = await c.env.DB.prepare(
      `SELECT id, email, phone, full_name, password_hash, preferred_language, is_platform_super_admin, email_verified, status
       FROM users WHERE LOWER(email) = ?`
    )
      .bind(rawIdentifier.toLowerCase())
      .first();
  } else {
    const normalizedPhone = normalizeIndianPhone(rawIdentifier);
    if (!normalizedPhone) {
      return c.json({ error: 'Enter a valid 10-digit mobile number or email address.' }, 400);
    }
    user = await c.env.DB.prepare(
      `SELECT id, email, phone, full_name, password_hash, preferred_language, is_platform_super_admin, email_verified, status
       FROM users WHERE phone_normalized = ? LIMIT 1`
    )
      .bind(normalizedPhone)
      .first();
  }

  if (!user || user.status !== 'active') {
    await writeAuditLog(c.env.DB, {
      actorRole: 'anonymous',
      action: 'login_failed',
      entityType: 'user',
      outcome: 'denied',
      metadata: { reason: 'invalid_credentials_or_inactive' },
    });
    return c.json({ error: 'Invalid mobile number/email or password.' }, 401);
  }

  const valid = await verifyPassword(parsed.data.password, user.password_hash);
  if (!valid) {
    await writeAuditLog(c.env.DB, {
      actorUserId: user.id,
      actorRole: user.is_platform_super_admin ? 'super_admin' : 'user',
      action: 'login_failed',
      entityType: 'user',
      entityId: user.id,
      outcome: 'denied',
    });
    return c.json({ error: 'Invalid mobile number/email or password.' }, 401);
  }

  // Pick initial active clinic if not super admin
  let activeClinicId: string | null = null;
  if (!user.is_platform_super_admin) {
    const staff = await c.env.DB.prepare(
      `SELECT clinic_id FROM staff_memberships WHERE user_id = ? AND status = 'active' LIMIT 1`
    )
      .bind(user.id)
      .first<{ clinic_id: string }>();

    if (staff) {
      activeClinicId = staff.clinic_id;
    } else {
      const pat = await c.env.DB.prepare(
        `SELECT clinic_id FROM patients WHERE user_id = ? AND status = 'active' LIMIT 1`
      )
        .bind(user.id)
        .first<{ clinic_id: string }>();
      activeClinicId = pat?.clinic_id ?? null;
    }
  }

  await c.env.DB.prepare(
    `UPDATE users SET last_login_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?`
  )
    .bind(user.id)
    .run();

  const token = await createSession(c.env.DB, user.id, activeClinicId, c.req.raw);

  await writeAuditLog(c.env.DB, {
    clinicId: activeClinicId,
    actorUserId: user.id,
    actorRole: user.is_platform_super_admin ? 'super_admin' : 'member',
    action: 'login_success',
    entityType: 'session',
    entityId: user.id,
  });

  return c.json({ token, activeClinicId });
});

// Logout
authRoutes.post('/api/auth/logout', async (c) => {
  const auth = requireAuth(c);
  if (auth instanceof Response) return auth;

  await c.env.DB.prepare(
    `UPDATE user_sessions SET revoked_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?`
  )
    .bind(auth.sessionId)
    .run();

  await writeAuditLog(c.env.DB, {
    clinicId: auth.activeClinicId,
    actorUserId: auth.user.id,
    actorRole: auth.roleCode,
    action: 'logout',
    entityType: 'session',
    entityId: auth.sessionId,
  });

  return c.json({ ok: true });
});

// Current authenticated user + workspace context
authRoutes.get('/api/auth/me', async (c) => {
  const auth = requireAuth(c);
  if (auth instanceof Response) return auth;

  let activeClinic: Record<string, unknown> | null = null;
  let subscription: Record<string, unknown> | null = null;

  if (auth.activeClinicId) {
    activeClinic =
      (await c.env.DB.prepare(
        `SELECT c.*, cs.logo_url, cs.dark_logo_url, cs.primary_color, cs.secondary_color, cs.theme_config_json,
                cs.appointment_duration_minutes, cs.allow_overlapping_appointments, cs.cancellation_policy_hours,
                cs.patient_self_booking_enabled, cs.services_json, cs.working_hours_json,
                cs.prescription_header_note, cs.prescription_footer_note, cs.notification_preferences_json,
                cs.date_format
         FROM clinics c
         LEFT JOIN clinic_settings cs ON cs.clinic_id = c.id
         WHERE c.id = ?`
      )
        .bind(auth.activeClinicId)
        .first<Record<string, unknown>>()) ?? null;

    subscription =
      (await c.env.DB.prepare(
        `SELECT ts.*, sp.code AS plan_code, sp.name AS plan_name, sp.price_monthly, sp.currency
         FROM tenant_subscriptions ts
         JOIN subscription_plans sp ON sp.id = ts.plan_id
         WHERE ts.clinic_id = ?`
      )
        .bind(auth.activeClinicId)
        .first<Record<string, unknown>>()) ?? null;
  }

  return c.json({
    user: auth.user,
    roleCode: auth.roleCode,
    permissions: Array.from(auth.permissions),
    activeClinicId: auth.activeClinicId,
    activeClinicStatus: auth.activeClinicStatus,
    doctorId: auth.doctorId,
    patientId: auth.patientId,
    memberships: auth.memberships,
    activeClinic,
    subscription,
  });
});

// Switch active clinic workspace (strictly verified against user memberships)
authRoutes.post('/api/auth/switch-clinic', async (c) => {
  const auth = requireAuth(c);
  if (auth instanceof Response) return auth;

  const body = (await c.req.json().catch(() => null)) as Record<string, any> | null;
  const clinicId = typeof body?.clinicId === 'string' ? body.clinicId : null;

  if (clinicId === null && auth.user.is_platform_super_admin) {
    await c.env.DB.prepare(`UPDATE user_sessions SET active_clinic_id = NULL WHERE id = ?`)
      .bind(auth.sessionId)
      .run();
    return c.json({ ok: true, activeClinicId: null });
  }

  const membership = auth.memberships.find((m) => m.clinic_id === clinicId);
  if (!membership) {
    return c.json({ error: 'You do not belong to the requested clinic workspace.' }, 403);
  }

  await c.env.DB.prepare(`UPDATE user_sessions SET active_clinic_id = ? WHERE id = ?`)
    .bind(clinicId, auth.sessionId)
    .run();

  return c.json({ ok: true, activeClinicId: clinicId });
});

// Update language preference
authRoutes.patch('/api/auth/language', async (c) => {
  const auth = requireAuth(c);
  if (auth instanceof Response) return auth;

  const body = (await c.req.json().catch(() => null)) as Record<string, any> | null;
  const lang = body?.language;
  if (lang !== 'en' && lang !== 'gu') {
    return c.json({ error: 'Supported languages are "en" and "gu".' }, 400);
  }

  await c.env.DB.prepare(`UPDATE users SET preferred_language = ? WHERE id = ?`)
    .bind(lang, auth.user.id)
    .run();

  return c.json({ ok: true, preferred_language: lang });
});

// Clinic Registration (Onboarding Step 1 & 2)
const registerClinicSchema = z.object({
  ownerName: z.string().min(2).max(120),
  email: z.string().email(),
  phone: z.string().min(8).max(24),
  password: z.string().min(8).max(128),
  clinicName: z.string().min(2).max(140),
  clinicType: z.string().min(2).max(60).default('ayurvedic_clinic'),
  country: z.string().min(2).max(60).default('India'),
  state: z.string().min(2).max(60).default('Gujarat'),
  city: z.string().min(2).max(80),
  address: z.string().min(4).max(300),
  timezone: z.string().default('Asia/Kolkata'),
  defaultLanguage: z.enum(['en', 'gu']).default('en'),
  planCode: z.string().default('professional'),
  legalAccepted: z.boolean().refine((v) => v === true, 'Legal and privacy acknowledgement is required.'),
});

authRoutes.post('/api/auth/register-clinic', async (c) => {
  const superAdmin = requireSuperAdmin(c);
  if (superAdmin instanceof Response) return superAdmin;

  const body = await c.req.json().catch(() => null);
  const parsed = registerClinicSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Validation failed.', details: parsed.error.flatten() }, 400);
  }

  const data = parsed.data;
  const emailLower = data.email.trim().toLowerCase();

  const existingUser = await c.env.DB.prepare(`SELECT id FROM users WHERE LOWER(email) = ?`)
    .bind(emailLower)
    .first();
  if (existingUser) {
    return c.json({ error: 'An account with this email already exists.' }, 409);
  }

  const plan = await c.env.DB.prepare(
    `SELECT id, trial_days FROM subscription_plans WHERE code = ? AND is_active = 1`
  )
    .bind(data.planCode)
    .first<{ id: string; trial_days: number }>();

  const planId = plan?.id ?? 'plan_starter';
  const trialDays = plan?.trial_days ?? 14;

  const userId = generateId('usr');
  const clinicId = generateId('cln');
  const baseSlug = slugify(data.clinicName) || 'medical-clinic';
  const slug = `${baseSlug}-${clinicId.slice(-4)}`;
  const clinicCode = generateClinicCode(data.clinicName, clinicId);
  const publicBookingId = generatePublicBookingId(data.clinicName);
  const phoneDisplay = formatIndianPhoneDisplay(data.phone) || data.phone.trim();
  const phoneNormalized = normalizeIndianPhone(data.phone) ?? '';
  const verificationCode = generateVerificationCode();
  const passwordHash = await hashPassword(data.password);

  const nowIso = new Date().toISOString();
  const trialEnds = new Date(Date.now() + trialDays * 86400_000).toISOString();
  const periodEnds = new Date(Date.now() + 30 * 86400_000).toISOString();

  await c.env.DB.prepare(
    `INSERT INTO users (id, email, phone, phone_normalized, full_name, password_hash, preferred_language, email_verified, verification_code)
     VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?)`
  )
    .bind(userId, emailLower, phoneDisplay, phoneNormalized, data.ownerName, passwordHash, data.defaultLanguage, verificationCode)
    .run();

  await c.env.DB.prepare(
    `INSERT INTO clinics (id, slug, clinic_code, public_booking_id, public_booking_active, name, clinic_type, country, state, city, address, phone, email, timezone, default_language, status, onboarding_completed, onboarding_step, legal_accepted_at)
     VALUES (?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'onboarding', 0, 3, ?)`
  )
    .bind(
      clinicId,
      slug,
      clinicCode,
      publicBookingId,
      data.clinicName,
      data.clinicType,
      data.country,
      data.state,
      data.city,
      data.address,
      phoneDisplay,
      emailLower,
      data.timezone,
      data.defaultLanguage,
      nowIso
    )
    .run();

  await c.env.DB.prepare(
    `INSERT INTO clinic_settings (id, clinic_id, primary_color, secondary_color, appointment_duration_minutes)
     VALUES (?, ?, '#155E4B', '#0F766E', 20)`
  )
    .bind(generateId('set'), clinicId)
    .run();

  const requestHost = (c.req.header('host') ?? '').split(':')[0].toLowerCase();
  const primaryDomain = c.env.PRIMARY_DOMAIN || requestHost || 'localhost:3000';
  await c.env.DB.prepare(
    `INSERT INTO clinic_domains (id, clinic_id, hostname, domain_type, verification_token, verification_status, is_primary, verified_at)
     VALUES (?, ?, ?, 'shared_path', ?, 'verified', 1, ?)`
  )
    .bind(generateId('dom'), clinicId, `${slug}.${primaryDomain}`, generateToken(8), nowIso)
    .run();

  await c.env.DB.prepare(
    `INSERT INTO staff_memberships (id, clinic_id, user_id, role_code, status)
     VALUES (?, ?, ?, 'clinic_owner', 'active')`
  )
    .bind(generateId('mem'), clinicId, userId)
    .run();

  await c.env.DB.prepare(
    `INSERT INTO tenant_subscriptions (id, clinic_id, plan_id, billing_interval, status, payment_mode, trial_ends_at, current_period_start, current_period_end)
     VALUES (?, ?, ?, 'monthly', 'trialing', 'manual_test', ?, ?, ?)`
  )
    .bind(generateId('sub'), clinicId, planId, trialEnds, nowIso.slice(0, 10), periodEnds.slice(0, 10))
    .run();

  const token = await createSession(c.env.DB, userId, clinicId, c.req.raw);

  await writeAuditLog(c.env.DB, {
    clinicId,
    actorUserId: superAdmin.user.id,
    actorRole: 'super_admin',
    action: 'clinic_registered',
    entityType: 'clinic',
    entityId: clinicId,
    metadata: { planId, slug, ownerUserId: userId },
  });

  const isDev = (c.env.APP_ENV ?? 'development') !== 'production';
  return c.json(
    {
      token,
      clinicId,
      slug,
      clinicCode,
      onboardingStep: 3,
      // In development mode only, return the verification code so local setup never requires paid SMS/email
      devVerificationCode: isDev ? verificationCode : undefined,
    },
    201
  );
});

// Verify Email / Phone (Onboarding Step 3)
authRoutes.post('/api/auth/verify-email', async (c) => {
  const auth = requireAuth(c);
  if (auth instanceof Response) return auth;

  const body = (await c.req.json().catch(() => null)) as Record<string, any> | null;
  const code = String(body?.code ?? '').trim();

  const row = await c.env.DB.prepare(`SELECT verification_code FROM users WHERE id = ?`)
    .bind(auth.user.id)
    .first<{ verification_code: string | null }>();

  if (!row || !row.verification_code || row.verification_code !== code) {
    return c.json({ error: 'Invalid verification code.' }, 400);
  }

  await c.env.DB.prepare(
    `UPDATE users SET email_verified = 1, verification_code = NULL WHERE id = ?`
  )
    .bind(auth.user.id)
    .run();

  if (auth.activeClinicId) {
    await c.env.DB.prepare(
      `UPDATE clinics SET onboarding_step = MAX(onboarding_step, 4) WHERE id = ?`
    )
      .bind(auth.activeClinicId)
      .run();
  }

  return c.json({ ok: true, emailVerified: true });
});

// Save & resume Onboarding Wizard Steps (4 through 9)
authRoutes.post('/api/onboarding/step', async (c) => {
  const auth = requireAuth(c);
  if (auth instanceof Response) return auth;

  if (!auth.activeClinicId || !auth.permissions.has(PERMISSIONS.CLINIC_SETTINGS_MANAGE)) {
    return c.json({ error: 'Clinic owner permission required for onboarding.' }, 403);
  }

  const body = (await c.req.json().catch(() => null)) as Record<string, any> | null;
  const step = Number(body?.step ?? 0);
  const clinicId = auth.activeClinicId;

  if (step === 4) {
    // Add primary doctor profile for clinic owner
    const docSchema = z.object({
      displayName: z.string().min(2).max(120),
      qualifications: z.string().min(2).max(120).default('MBBS'),
      registrationNumber: z.string().min(2).max(80),
      registrationCouncil: z.string().min(2).max(140).default('State Medical Council'),
      specialization: z.string().max(120).default('General Medicine'),
      consultationFeeInr: z.coerce.number().int().min(0).max(50000).default(400),
      slotDurationMinutes: z.coerce.number().int().min(10).max(120).default(20),
    });
    const parsed = docSchema.safeParse(body?.doctor);
    if (!parsed.success) {
      return c.json({ error: 'Please provide valid doctor details.', details: parsed.error.flatten() }, 400);
    }

    const existingDoc = await c.env.DB.prepare(
      `SELECT id FROM doctor_profiles WHERE clinic_id = ? AND user_id = ?`
    )
      .bind(clinicId, auth.user.id)
      .first<{ id: string }>();

    const doctorId = existingDoc?.id ?? generateId('doc');
    if (existingDoc) {
      await c.env.DB.prepare(
        `UPDATE doctor_profiles
         SET display_name = ?, qualifications = ?, registration_number = ?, registration_council = ?,
             specialization = ?, consultation_fee_inr = ?, slot_duration_minutes = ?,
             signature_label = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
         WHERE id = ? AND clinic_id = ?`
      )
        .bind(
          parsed.data.displayName,
          parsed.data.qualifications,
          parsed.data.registrationNumber,
          parsed.data.registrationCouncil,
          parsed.data.specialization,
          parsed.data.consultationFeeInr,
          parsed.data.slotDurationMinutes,
          `${parsed.data.displayName}, ${parsed.data.qualifications} (Reg. ${parsed.data.registrationNumber})`,
          doctorId,
          clinicId
        )
        .run();
    } else {
      await c.env.DB.prepare(
        `INSERT INTO doctor_profiles (id, clinic_id, user_id, display_name, qualifications, registration_number, registration_council, specialization, consultation_fee_inr, slot_duration_minutes, signature_label)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
        .bind(
          doctorId,
          clinicId,
          auth.user.id,
          parsed.data.displayName,
          parsed.data.qualifications,
          parsed.data.registrationNumber,
          parsed.data.registrationCouncil,
          parsed.data.specialization,
          parsed.data.consultationFeeInr,
          parsed.data.slotDurationMinutes,
          `${parsed.data.displayName}, ${parsed.data.qualifications} (Reg. ${parsed.data.registrationNumber})`
        )
        .run();
    }

    await c.env.DB.prepare(`UPDATE clinics SET onboarding_step = 5 WHERE id = ?`).bind(clinicId).run();
    return c.json({ ok: true, nextStep: 5, doctorId });
  }

  if (step === 5) {
    // Configure working hours, slot duration & services
    const duration = Math.min(180, Math.max(5, Number(body?.appointmentDurationMinutes ?? 20)));
    const workingHours = body?.workingHours ?? {};
    const services = Array.isArray(body?.services) ? body.services : ['Outpatient Consultation', 'Follow-Up Care'];

    await c.env.DB.prepare(
      `UPDATE clinic_settings
       SET appointment_duration_minutes = ?, working_hours_json = ?, services_json = ?,
           updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
       WHERE clinic_id = ?`
    )
      .bind(duration, JSON.stringify(workingHours), JSON.stringify(services), clinicId)
      .run();

    // Seed default Mon–Sat availability rules for the clinic's doctor(s)
    const doc = await c.env.DB.prepare(
      `SELECT id FROM doctor_profiles WHERE clinic_id = ? LIMIT 1`
    )
      .bind(clinicId)
      .first<{ id: string }>();

    if (doc) {
      await c.env.DB.prepare(`DELETE FROM availability_rules WHERE clinic_id = ? AND doctor_id = ?`)
        .bind(clinicId, doc.id)
        .run();
      const dayKeys = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
      for (let d = 0; d < 7; d++) {
        const cfg = workingHours[dayKeys[d]] ?? { open: '09:30', close: '18:30', active: d !== 0 };
        if (cfg.active) {
          await c.env.DB.prepare(
            `INSERT INTO availability_rules (id, clinic_id, doctor_id, day_of_week, start_time, end_time, slot_duration_minutes)
             VALUES (?, ?, ?, ?, ?, ?, ?)`
          )
            .bind(generateId('avr'), clinicId, doc.id, d, cfg.open || '09:30', cfg.close || '18:30', duration)
            .run();
        }
      }
    }

    await c.env.DB.prepare(`UPDATE clinics SET onboarding_step = 6 WHERE id = ?`).bind(clinicId).run();
    return c.json({ ok: true, nextStep: 6 });
  }

  if (step === 6) {
    // Clinic branding
    const primaryColor = /^#[0-9a-fA-F]{6}$/.test(body?.primaryColor ?? '') ? body?.primaryColor : '#155E4B';
    const secondaryColor = /^#[0-9a-fA-F]{6}$/.test(body?.secondaryColor ?? '') ? body?.secondaryColor : '#0F766E';
    const logoUrl = typeof body?.logoUrl === 'string' && (body.logoUrl === '' || /^https?:\/\//i.test(body.logoUrl))
      ? body.logoUrl
      : '';
    const headerNote = String(body?.prescriptionHeaderNote ?? '').slice(0, 240);
    const footerNote = String(body?.prescriptionFooterNote ?? '').slice(0, 240);

    await c.env.DB.prepare(
      `UPDATE clinic_settings
       SET primary_color = ?, secondary_color = ?, logo_url = ?, prescription_header_note = ?, prescription_footer_note = ?,
           updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
       WHERE clinic_id = ?`
    )
      .bind(primaryColor, secondaryColor, logoUrl, headerNote, footerNote, clinicId)
      .run();

    await c.env.DB.prepare(`UPDATE clinics SET onboarding_step = 7 WHERE id = ?`).bind(clinicId).run();
    return c.json({ ok: true, nextStep: 7 });
  }

  if (step === 7) {
    // Notification preferences
    const prefs = {
      in_app: true,
      whatsapp: Boolean(body?.whatsappEnabled),
      email: Boolean(body?.emailEnabled),
    };
    await c.env.DB.prepare(
      `UPDATE clinic_settings SET notification_preferences_json = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE clinic_id = ?`
    )
      .bind(JSON.stringify(prefs), clinicId)
      .run();

    await c.env.DB.prepare(`UPDATE clinics SET onboarding_step = 8 WHERE id = ?`).bind(clinicId).run();
    return c.json({ ok: true, nextStep: 8 });
  }

  if (step === 9) {
    // Complete onboarding & activate clinic workspace
    await c.env.DB.prepare(
      `UPDATE clinics SET status = 'active', onboarding_completed = 1, onboarding_step = 9, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?`
    )
      .bind(clinicId)
      .run();

    await writeAuditLog(c.env.DB, {
      clinicId,
      actorUserId: auth.user.id,
      actorRole: auth.roleCode,
      action: 'onboarding_completed',
      entityType: 'clinic',
      entityId: clinicId,
    });

    return c.json({ ok: true, onboardingCompleted: true });
  }

  return c.json({ error: 'Invalid onboarding step.' }, 400);
});

// Patient self-registration for a chosen active clinic (Mobile +91 as unique key; Email strictly optional)
const registerPatientSchema = z
  .object({
    clinicSlug: z.string().optional().default(''),
    clinicCode: z.string().optional().default(''),
    fullName: z.string().min(2).max(120),
    email: z.string().trim().email().or(z.literal('')).optional().default(''),
    phone: z.string().min(10).max(24),
    password: z.string().min(8).max(128),
    dateOfBirth: z.string().optional().default(''),
    preferredLanguage: z.enum(['en', 'gu']).default('gu'),
    consentClinicalRecords: z.boolean().refine((v) => v === true, 'Consent for clinical record handling is required.'),
    consentReminders: z.boolean().default(true),
  })
  .refine((d) => Boolean(d.clinicSlug.trim() || d.clinicCode.trim()), {
    message: 'Please select a clinic or scan a valid clinic QR code.',
  });

authRoutes.post('/api/auth/register-patient', async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = registerPatientSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Please complete all required patient registration fields.', details: parsed.error.flatten() }, 400);
  }

  const data = parsed.data;
  const normalizedPhone = normalizeIndianPhone(data.phone);
  if (!normalizedPhone) {
    return c.json({ error: 'Please enter a valid 10-digit Indian mobile number.' }, 400);
  }
  const displayPhone = formatIndianPhoneDisplay(normalizedPhone);

  let clinic: { id: string; slug: string; clinic_code: string } | null = null;
  if (data.clinicCode.trim()) {
    clinic = await c.env.DB.prepare(
      `SELECT id, slug, clinic_code FROM clinics WHERE UPPER(clinic_code) = ? AND status = 'active' AND deleted_at IS NULL`
    )
      .bind(data.clinicCode.trim().toUpperCase())
      .first();
  } else {
    clinic = await c.env.DB.prepare(
      `SELECT id, slug, clinic_code FROM clinics WHERE slug = ? AND status = 'active' AND deleted_at IS NULL`
    )
      .bind(data.clinicSlug.trim())
      .first();
  }

  if (!clinic) {
    return c.json({ error: 'Selected clinic was not found or is not accepting registrations.' }, 404);
  }

  // Enforce mobile phone number as the unique key
  const existingPhoneUser = await c.env.DB.prepare(`SELECT id FROM users WHERE phone_normalized = ? LIMIT 1`)
    .bind(normalizedPhone)
    .first();
  if (existingPhoneUser) {
    return c.json(
      { error: 'An account with this mobile number already exists. Please sign in using your mobile number.' },
      409
    );
  }

  const existingClinicPatient = await c.env.DB.prepare(
    `SELECT id FROM patients WHERE clinic_id = ? AND phone_normalized = ? AND status = 'active' LIMIT 1`
  )
    .bind(clinic.id, normalizedPhone)
    .first();
  if (existingClinicPatient) {
    return c.json(
      { error: 'This mobile number is already registered with this clinic. Please sign in or contact the clinic desk.' },
      409
    );
  }

  const optionalEmail = data.email.trim().toLowerCase();
  if (optionalEmail) {
    const existingEmail = await c.env.DB.prepare(`SELECT id FROM users WHERE LOWER(email) = ?`)
      .bind(optionalEmail)
      .first();
    if (existingEmail) {
      return c.json({ error: 'An account with this email already exists. Please sign in.' }, 409);
    }
  }

  const userId = generateId('usr');
  const patientId = generateId('pat');
  const passwordHash = await hashPassword(data.password);
  const countRow = await c.env.DB.prepare(`SELECT COUNT(*) AS cnt FROM patients WHERE clinic_id = ?`)
    .bind(clinic.id)
    .first<{ cnt: number }>();
  const seq = String((countRow?.cnt ?? 0) + 1).padStart(4, '0');
  const patientCode = `PT-${new Date().getUTCFullYear()}-${seq}`;

  // Users table keeps a unique internal email identifier when patient omits optional email
  const storedUserEmail = optionalEmail || `mobile.${normalizedPhone.replace('+', '')}@phone.upchardesk.local`;

  await c.env.DB.prepare(
    `INSERT INTO users (id, email, phone, phone_normalized, full_name, password_hash, preferred_language, email_verified)
     VALUES (?, ?, ?, ?, ?, ?, ?, 1)`
  )
    .bind(userId, storedUserEmail, displayPhone, normalizedPhone, data.fullName, passwordHash, data.preferredLanguage)
    .run();

  await c.env.DB.prepare(
    `INSERT INTO patients (id, clinic_id, user_id, patient_code, full_name, date_of_birth, gender, phone, phone_normalized, email, preferred_language)
     VALUES (?, ?, ?, ?, ?, ?, '', ?, ?, ?, ?)`
  )
    .bind(
      patientId,
      clinic.id,
      userId,
      patientCode,
      data.fullName,
      data.dateOfBirth,
      displayPhone,
      normalizedPhone,
      optionalEmail,
      data.preferredLanguage
    )
    .run();

  const consents: Array<[string, number]> = [
    ['clinical_records', 1],
    ['appointment_reminders', data.consentReminders ? 1 : 0],
    ['medicine_reminders', data.consentReminders ? 1 : 0],
    ['whatsapp_notifications', 0],
    ['email_notifications', optionalEmail ? 1 : 0],
  ];
  for (const [ctype, granted] of consents) {
    await c.env.DB.prepare(
      `INSERT INTO patient_consents (id, clinic_id, patient_id, consent_type, granted, granted_at, source)
       VALUES (?, ?, ?, ?, ?, CASE WHEN ? = 1 THEN strftime('%Y-%m-%dT%H:%M:%fZ','now') ELSE NULL END, 'self_registration')`
    )
      .bind(generateId('con'), clinic.id, patientId, ctype, granted, granted)
      .run();
  }

  const token = await createSession(c.env.DB, userId, clinic.id, c.req.raw);

  await writeAuditLog(c.env.DB, {
    clinicId: clinic.id,
    actorUserId: userId,
    actorRole: 'patient',
    action: 'patient_self_registered',
    entityType: 'patient',
    entityId: patientId,
    metadata: { hasEmail: Boolean(optionalEmail), viaClinicCode: Boolean(data.clinicCode.trim()) },
  });

  return c.json(
    {
      token,
      patientId,
      patientCode,
      clinicId: clinic.id,
      clinicCode: clinic.clinic_code,
      phone: displayPhone,
    },
    201
  );
});

export default authRoutes;
