import { Hono } from 'hono';
import { z } from 'zod';
import type { WorkerEnv } from '../types.ts';
import type { AppVariables } from '../middleware/auth.ts';
import { requireSuperAdmin } from '../middleware/auth.ts';
import { generateId, generatePublicBookingId, hashPassword } from '../lib/crypto.ts';
import { writeAuditLog } from '../lib/audit.ts';
import { formatIndianPhoneDisplay, generateClinicCode, normalizeIndianPhone } from '../lib/phone.ts';
import {
  DEFAULT_WHATSAPP_TEMPLATES,
  getClinicWhatsAppAccount,
  sanitizeWhatsAppAccountForClient,
  saveClinicWhatsAppConfig,
} from '../lib/whatsapp.ts';

const superAdminRoutes = new Hono<{ Bindings: WorkerEnv; Variables: AppVariables }>();

function slugifyClinic(text: string): string {
  return (
    text
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 44) || 'clinic'
  );
}

// Platform Overview (aggregated SaaS telemetry without exposing raw clinical records)
superAdminRoutes.get('/api/superadmin/overview', async (c) => {
  const auth = requireSuperAdmin(c);
  if (auth instanceof Response) return auth;

  const [
    clinicsByStatus,
    userCount,
    doctorCount,
    staffCount,
    planDist,
    failedNotifs,
    openSupport,
    recentClinics,
    integrations,
  ] = await Promise.all([
    c.env.DB.prepare(`SELECT status, COUNT(*) AS count FROM clinics WHERE deleted_at IS NULL GROUP BY status`).all<{
      status: string;
      count: number;
    }>(),
    c.env.DB.prepare(`SELECT COUNT(*) AS cnt FROM users`).first<{ cnt: number }>(),
    c.env.DB.prepare(`SELECT COUNT(*) AS cnt FROM doctor_profiles WHERE is_active = 1`).first<{ cnt: number }>(),
    c.env.DB.prepare(`SELECT COUNT(*) AS cnt FROM staff_memberships WHERE status = 'active'`).first<{ cnt: number }>(),
    c.env.DB.prepare(
      `SELECT sp.name AS plan_name, sp.code AS plan_code, ts.status AS subscription_status, COUNT(*) AS count
       FROM tenant_subscriptions ts
       JOIN subscription_plans sp ON sp.id = ts.plan_id
       GROUP BY sp.id, ts.status`
    ).all(),
    c.env.DB.prepare(`SELECT COUNT(*) AS cnt FROM notification_jobs WHERE status = 'failed'`).first<{ cnt: number }>(),
    c.env.DB.prepare(`SELECT COUNT(*) AS cnt FROM support_requests WHERE status IN ('open', 'in_progress')`).first<{
      cnt: number;
    }>(),
    c.env.DB.prepare(
      `SELECT c.id, c.slug, c.clinic_code, c.public_booking_id, c.public_booking_active,
              c.booking_confirmation_mode, c.public_booking_instructions,
              c.name, c.city, c.state, c.address, c.phone, c.email, c.default_language, c.timezone,
              c.status, c.onboarding_completed, c.created_at,
              cs.logo_url, cs.primary_color, cs.secondary_color, cs.patient_self_booking_enabled,
              cs.reminder_enabled, cs.reminder_hours_before, cs.checkin_prompt_enabled, cs.followup_reminder_enabled,
              ia.mode AS wa_mode, ia.is_enabled AS wa_is_enabled, ia.phone_number_id AS wa_phone_number_id,
              ia.business_account_id AS wa_business_account_id, ia.display_phone_number AS wa_display_phone_number,
              ia.health_status AS wa_health_status, ia.webhook_verified_at AS wa_webhook_verified_at,
              ia.last_error AS wa_last_error,
              CASE WHEN ia.encrypted_access_token IS NOT NULL AND ia.encrypted_access_token != '' THEN 1 ELSE 0 END AS wa_has_token,
              sp.name AS plan_name, ts.status AS subscription_status,
              (SELECT COUNT(*) FROM doctor_profiles dp WHERE dp.clinic_id = c.id AND dp.is_active = 1) AS doctor_count,
              (SELECT COUNT(*) FROM staff_memberships sm WHERE sm.clinic_id = c.id AND sm.status = 'active') AS staff_count
       FROM clinics c
       LEFT JOIN clinic_settings cs ON cs.clinic_id = c.id
       LEFT JOIN integration_accounts ia ON ia.clinic_id = c.id AND ia.provider = 'whatsapp_cloud'
       LEFT JOIN tenant_subscriptions ts ON ts.clinic_id = c.id
       LEFT JOIN subscription_plans sp ON sp.id = ts.plan_id
       WHERE c.deleted_at IS NULL
       ORDER BY c.created_at DESC`
    ).all(),
    c.env.DB.prepare(
      `SELECT ia.clinic_id, c.name AS clinic_name, ia.provider, ia.mode, ia.is_enabled,
              ia.phone_number_id, ia.display_phone_number, ia.health_status, ia.webhook_verified_at,
              ia.last_error, ia.updated_at
       FROM integration_accounts ia
       JOIN clinics c ON c.id = ia.clinic_id`
    ).all(),
  ]);

  const totalClinics = clinicsByStatus.results.reduce((s, r) => s + r.count, 0);
  const activeClinics = clinicsByStatus.results.find((r) => r.status === 'active')?.count ?? 0;
  const suspendedClinics = clinicsByStatus.results.find((r) => r.status === 'suspended')?.count ?? 0;
  const appUrl = (c.env.APP_URL || '').replace(/\/+$/, '');

  return c.json({
    metrics: {
      totalClinics,
      activeClinics,
      suspendedClinics,
      totalUsers: userCount?.cnt ?? 0,
      totalDoctors: doctorCount?.cnt ?? 0,
      totalStaff: staffCount?.cnt ?? 0,
      failedNotifications: failedNotifs?.cnt ?? 0,
      openSupportRequests: openSupport?.cnt ?? 0,
    },
    planDistribution: planDist.results,
    clinics: recentClinics.results,
    integrations: integrations.results,
    webhookUrl: appUrl ? `${appUrl}/api/webhooks/whatsapp` : '/api/webhooks/whatsapp',
    defaultTemplates: DEFAULT_WHATSAPP_TEMPLATES,
    freeTierNotice: {
      d1FreeLimitNote:
        'Cloudflare D1 free tier includes daily row read/write and 500 MB per-database storage limits. Monitor clinic growth and archive/export older logs before scaling.',
      cronLimitNote:
        'Cloudflare Workers Free supports up to 5 Cron Triggers per account. Reminders are dispatched in 15-minute batches (not guaranteed sub-second real-time).',
    },
  });
});

// Super-Admin: Create a new clinic with automatic unique public booking URL & QR code + optional primary doctor
const createClinicAdminSchema = z.object({
  name: z.string().trim().min(2).max(140),
  city: z.string().trim().min(2).max(80),
  state: z.string().trim().max(80).default('Gujarat'),
  address: z.string().trim().min(4).max(300),
  phone: z.string().trim().min(8).max(24),
  email: z.string().email().optional(),
  logoUrl: z.string().max(350_000).optional().default(''),
  primaryColor: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional().default('#0B2C66'),
  defaultLanguage: z.enum(['en', 'gu']).default('en'),
  bookingConfirmationMode: z.enum(['auto_confirm', 'manual_approval']).default('auto_confirm'),
  publicBookingActive: z.boolean().default(true),
  publicBookingInstructions: z.string().max(400).optional().default(''),
  reminderEnabled: z.boolean().default(true),
  reminderHoursBefore: z.number().int().min(1).max(168).default(24),
  planCode: z.string().default('professional'),
  // Primary Doctor / Clinic Owner credentials
  ownerName: z.string().trim().min(2).max(120),
  ownerEmail: z.string().email(),
  ownerPassword: z.string().min(8).max(128),
  doctorQualifications: z.string().trim().max(120).optional().default('MBBS / MD'),
  doctorSpecialization: z.string().trim().max(120).optional().default('General Medicine & Consultation'),
  createDefaultSchedule: z.boolean().default(true),
});

superAdminRoutes.post('/api/superadmin/clinics', async (c) => {
  const auth = requireSuperAdmin(c);
  if (auth instanceof Response) return auth;

  const body = await c.req.json().catch(() => null);
  const parsed = createClinicAdminSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Invalid clinic creation payload.', details: parsed.error.flatten() }, 400);
  }
  const d = parsed.data;

  const ownerEmailLower = d.ownerEmail.trim().toLowerCase();
  const existingUser = await c.env.DB.prepare(`SELECT id FROM users WHERE LOWER(email) = ?`)
    .bind(ownerEmailLower)
    .first();
  if (existingUser) {
    return c.json({ error: 'A user account with this owner email already exists.' }, 409);
  }

  const plan = await c.env.DB.prepare(
    `SELECT id, trial_days FROM subscription_plans WHERE code = ? AND is_active = 1`
  )
    .bind(d.planCode)
    .first<{ id: string; trial_days: number }>();
  const planId = plan?.id ?? 'plan_professional';
  const trialDays = plan?.trial_days ?? 14;

  const clinicId = generateId('cln');
  const userId = generateId('usr');
  const doctorId = generateId('doc');
  const slug = `${slugifyClinic(d.name)}-${clinicId.slice(-4)}`;
  const clinicCode = generateClinicCode(d.name, clinicId);
  const publicBookingId = generatePublicBookingId(d.name);
  const cleanPhone = formatIndianPhoneDisplay(d.phone) || d.phone.trim();
  const phoneNormalized = normalizeIndianPhone(d.phone) ?? '';
  const passwordHash = await hashPassword(d.ownerPassword);
  const nowIso = new Date().toISOString();
  const trialEnds = new Date(Date.now() + trialDays * 86400_000).toISOString();
  const periodEnds = new Date(Date.now() + 30 * 86400_000).toISOString();

  await c.env.DB.prepare(
    `INSERT INTO clinics
     (id, slug, clinic_code, public_booking_id, public_booking_active, booking_confirmation_mode,
      public_booking_instructions, name, clinic_type, country, state, city, address, phone, email,
      timezone, default_language, status, onboarding_completed, onboarding_step, legal_accepted_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'medical_clinic', 'India', ?, ?, ?, ?, ?, 'Asia/Kolkata', ?, 'active', 1, 6, ?)`
  )
    .bind(
      clinicId,
      slug,
      clinicCode,
      publicBookingId,
      d.publicBookingActive ? 1 : 0,
      d.bookingConfirmationMode,
      d.publicBookingInstructions,
      d.name,
      d.state,
      d.city,
      d.address,
      cleanPhone,
      (d.email || ownerEmailLower).toLowerCase(),
      d.defaultLanguage,
      nowIso
    )
    .run();

  await c.env.DB.prepare(
    `INSERT INTO clinic_settings
     (id, clinic_id, logo_url, primary_color, secondary_color, appointment_duration_minutes,
      patient_self_booking_enabled, reminder_enabled, reminder_hours_before)
     VALUES (?, ?, ?, ?, '#0C8CE9', 20, ?, ?, ?)`
  )
    .bind(
      generateId('set'),
      clinicId,
      d.logoUrl || '',
      d.primaryColor,
      d.publicBookingActive ? 1 : 0,
      d.reminderEnabled ? 1 : 0,
      d.reminderHoursBefore
    )
    .run();

  await c.env.DB.prepare(
    `INSERT INTO users
     (id, email, phone, phone_normalized, full_name, password_hash, preferred_language, email_verified, status)
     VALUES (?, ?, ?, ?, ?, ?, ?, 1, 'active')`
  )
    .bind(userId, ownerEmailLower, cleanPhone, phoneNormalized, d.ownerName, passwordHash, d.defaultLanguage)
    .run();

  await c.env.DB.prepare(
    `INSERT INTO staff_memberships (id, clinic_id, user_id, role_code, status)
     VALUES (?, ?, ?, 'clinic_owner', 'active')`
  )
    .bind(generateId('mem'), clinicId, userId)
    .run();

  await c.env.DB.prepare(
    `INSERT INTO doctor_profiles
     (id, clinic_id, user_id, display_name, qualifications, specialization, slot_duration_minutes, is_active)
     VALUES (?, ?, ?, ?, ?, ?, 20, 1)`
  )
    .bind(doctorId, clinicId, userId, d.ownerName, d.doctorQualifications, d.doctorSpecialization)
    .run();

  if (d.createDefaultSchedule) {
    // Mon–Sat 09:30–13:00 and 16:30–19:30 so the new pilot clinic is ready for QR bookings immediately
    for (const dow of [1, 2, 3, 4, 5, 6]) {
      await c.env.DB.prepare(
        `INSERT INTO availability_rules (id, clinic_id, doctor_id, day_of_week, start_time, end_time, slot_duration_minutes, is_active)
         VALUES (?, ?, ?, ?, '09:30', '13:00', 20, 1)`
      )
        .bind(generateId('avl'), clinicId, doctorId, dow)
        .run();
      await c.env.DB.prepare(
        `INSERT INTO availability_rules (id, clinic_id, doctor_id, day_of_week, start_time, end_time, slot_duration_minutes, is_active)
         VALUES (?, ?, ?, ?, '16:30', '19:30', 20, 1)`
      )
        .bind(generateId('avl'), clinicId, doctorId, dow)
        .run();
    }
  }

  await c.env.DB.prepare(
    `INSERT INTO tenant_subscriptions
     (id, clinic_id, plan_id, billing_interval, status, payment_mode, trial_ends_at, current_period_start, current_period_end)
     VALUES (?, ?, ?, 'monthly', 'active', 'manual_test', ?, ?, ?)`
  )
    .bind(generateId('sub'), clinicId, planId, trialEnds, nowIso, periodEnds)
    .run();

  await writeAuditLog(c.env.DB, {
    clinicId,
    actorUserId: auth.user.id,
    actorRole: 'super_admin',
    action: 'superadmin_clinic_created',
    entityType: 'clinic',
    entityId: clinicId,
    metadata: { publicBookingId, bookingConfirmationMode: d.bookingConfirmationMode },
  });

  const appUrl = (c.env.APP_URL || '').replace(/\/+$/, '');
  return c.json(
    {
      id: clinicId,
      slug,
      clinicCode,
      publicBookingId,
      publicBookingPath: `/book/${publicBookingId}`,
      publicBookingUrl: appUrl ? `${appUrl}/book/${publicBookingId}` : `/book/${publicBookingId}`,
      doctorId,
      ownerEmail: ownerEmailLower,
    },
    201
  );
});

// Super-Admin: Update clinic display details, QR booking settings, and reminder preferences
const updateClinicAdminSchema = z.object({
  name: z.string().trim().min(2).max(140).optional(),
  address: z.string().trim().max(300).optional(),
  city: z.string().trim().max(80).optional(),
  state: z.string().trim().max(80).optional(),
  phone: z.string().trim().max(24).optional(),
  logoUrl: z.string().max(350_000).optional(),
  defaultLanguage: z.enum(['en', 'gu']).optional(),
  publicBookingActive: z.boolean().optional(),
  bookingConfirmationMode: z.enum(['auto_confirm', 'manual_approval']).optional(),
  publicBookingInstructions: z.string().max(400).optional(),
  reminderEnabled: z.boolean().optional(),
  reminderHoursBefore: z.number().int().min(1).max(168).optional(),
  checkinPromptEnabled: z.boolean().optional(),
  followupReminderEnabled: z.boolean().optional(),
});

superAdminRoutes.patch('/api/superadmin/clinics/:id', async (c) => {
  const auth = requireSuperAdmin(c);
  if (auth instanceof Response) return auth;
  const clinicId = c.req.param('id');

  const clinic = await c.env.DB.prepare(`SELECT id FROM clinics WHERE id = ? AND deleted_at IS NULL`)
    .bind(clinicId)
    .first();
  if (!clinic) return c.json({ error: 'Clinic tenant not found.' }, 404);

  const body = await c.req.json().catch(() => null);
  const parsed = updateClinicAdminSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Invalid clinic update payload.', details: parsed.error.flatten() }, 400);
  }
  const d = parsed.data;

  await c.env.DB.prepare(
    `UPDATE clinics
     SET name = COALESCE(?, name),
         address = COALESCE(?, address),
         city = COALESCE(?, city),
         state = COALESCE(?, state),
         phone = COALESCE(?, phone),
         default_language = COALESCE(?, default_language),
         public_booking_active = COALESCE(?, public_booking_active),
         booking_confirmation_mode = COALESCE(?, booking_confirmation_mode),
         public_booking_instructions = COALESCE(?, public_booking_instructions),
         updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
     WHERE id = ?`
  )
    .bind(
      d.name ?? null,
      d.address ?? null,
      d.city ?? null,
      d.state ?? null,
      d.phone ? formatIndianPhoneDisplay(d.phone) || d.phone.trim() : null,
      d.defaultLanguage ?? null,
      d.publicBookingActive === undefined ? null : d.publicBookingActive ? 1 : 0,
      d.bookingConfirmationMode ?? null,
      d.publicBookingInstructions ?? null,
      clinicId
    )
    .run();

  await c.env.DB.prepare(
    `UPDATE clinic_settings
     SET logo_url = COALESCE(?, logo_url),
         patient_self_booking_enabled = COALESCE(?, patient_self_booking_enabled),
         reminder_enabled = COALESCE(?, reminder_enabled),
         reminder_hours_before = COALESCE(?, reminder_hours_before),
         checkin_prompt_enabled = COALESCE(?, checkin_prompt_enabled),
         followup_reminder_enabled = COALESCE(?, followup_reminder_enabled),
         updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
     WHERE clinic_id = ?`
  )
    .bind(
      d.logoUrl !== undefined ? d.logoUrl : null,
      d.publicBookingActive === undefined ? null : d.publicBookingActive ? 1 : 0,
      d.reminderEnabled === undefined ? null : d.reminderEnabled ? 1 : 0,
      d.reminderHoursBefore ?? null,
      d.checkinPromptEnabled === undefined ? null : d.checkinPromptEnabled ? 1 : 0,
      d.followupReminderEnabled === undefined ? null : d.followupReminderEnabled ? 1 : 0,
      clinicId
    )
    .run();

  await writeAuditLog(c.env.DB, {
    clinicId,
    actorUserId: auth.user.id,
    actorRole: 'super_admin',
    action: 'superadmin_clinic_config_updated',
    entityType: 'clinic',
    entityId: clinicId,
    metadata: {
      publicBookingActive: d.publicBookingActive,
      bookingConfirmationMode: d.bookingConfirmationMode,
      reminderHoursBefore: d.reminderHoursBefore,
    },
  });

  return c.json({ ok: true });
});

// Super-Admin: Regenerate clinic public booking ID (invalidates old QR ONLY after explicit confirmation)
superAdminRoutes.post('/api/superadmin/clinics/:id/booking-id/regenerate', async (c) => {
  const auth = requireSuperAdmin(c);
  if (auth instanceof Response) return auth;
  const clinicId = c.req.param('id');

  const body = (await c.req.json().catch(() => null)) as Record<string, any> | null;
  if (body?.confirmInvalidatePrevious !== true) {
    return c.json(
      { error: 'Explicit confirmation (confirmInvalidatePrevious: true) is required to invalidate the existing QR code.' },
      400
    );
  }

  const clinic = await c.env.DB.prepare(
    `SELECT id, name, public_booking_id FROM clinics WHERE id = ? AND deleted_at IS NULL`
  )
    .bind(clinicId)
    .first<{ id: string; name: string; public_booking_id: string }>();
  if (!clinic) return c.json({ error: 'Clinic not found.' }, 404);

  const nextPublicId = generatePublicBookingId(clinic.name);

  if (clinic.public_booking_id) {
    await c.env.DB.prepare(
      `INSERT OR IGNORE INTO clinic_booking_id_history (id, clinic_id, retired_public_booking_id, retired_by_user_id)
       VALUES (?, ?, ?, ?)`
    )
      .bind(generateId('cbh'), clinicId, clinic.public_booking_id, auth.user.id)
      .run();
  }

  await c.env.DB.prepare(
    `UPDATE clinics SET public_booking_id = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?`
  )
    .bind(nextPublicId, clinicId)
    .run();

  await writeAuditLog(c.env.DB, {
    clinicId,
    actorUserId: auth.user.id,
    actorRole: 'super_admin',
    action: 'public_booking_id_regenerated',
    entityType: 'clinic',
    entityId: clinicId,
    metadata: { previousRetired: Boolean(clinic.public_booking_id), nextPublicId },
  });

  const appUrl = (c.env.APP_URL || '').replace(/\/+$/, '');
  return c.json({
    ok: true,
    previousPublicBookingId: clinic.public_booking_id,
    publicBookingId: nextPublicId,
    publicBookingPath: `/book/${nextPublicId}`,
    publicBookingUrl: appUrl ? `${appUrl}/book/${nextPublicId}` : `/book/${nextPublicId}`,
  });
});

// Super-Admin: Configure a clinic's isolated WhatsApp Business Platform integration
const superAdminWhatsappSchema = z.object({
  mode: z.enum(['development', 'live']).default('development'),
  isEnabled: z.boolean().default(true),
  phoneNumberId: z.string().max(80).optional().default(''),
  businessAccountId: z.string().max(80).optional().default(''),
  displayPhoneNumber: z.string().max(32).optional().default(''),
  accessToken: z.string().max(600).optional(),
  clearAccessToken: z.boolean().optional(),
  templateMap: z.record(z.string(), z.string().max(100)).optional(),
});

superAdminRoutes.put('/api/superadmin/clinics/:id/whatsapp', async (c) => {
  const auth = requireSuperAdmin(c);
  if (auth instanceof Response) return auth;
  const clinicId = c.req.param('id');

  const clinic = await c.env.DB.prepare(`SELECT id FROM clinics WHERE id = ? AND deleted_at IS NULL`)
    .bind(clinicId)
    .first();
  if (!clinic) return c.json({ error: 'Clinic not found.' }, 404);

  const body = await c.req.json().catch(() => null);
  const parsed = superAdminWhatsappSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Invalid WhatsApp configuration.', details: parsed.error.flatten() }, 400);
  }
  const d = parsed.data;

  try {
    const saved = await saveClinicWhatsAppConfig(c.env.DB, c.env, clinicId, {
      mode: d.mode,
      isEnabled: d.isEnabled,
      phoneNumberId: d.phoneNumberId,
      businessAccountId: d.businessAccountId,
      displayPhoneNumber: d.displayPhoneNumber,
      accessToken: d.accessToken,
      clearAccessToken: d.clearAccessToken,
      templateMap: d.templateMap as any,
    });

    await writeAuditLog(c.env.DB, {
      clinicId,
      actorUserId: auth.user.id,
      actorRole: 'super_admin',
      action: 'superadmin_whatsapp_configured',
      entityType: 'integration_account',
      entityId: clinicId,
      metadata: { mode: d.mode, isEnabled: d.isEnabled, hasToken: saved.hasAccessToken },
    });

    const updated = await getClinicWhatsAppAccount(c.env.DB, clinicId);
    return c.json({
      ok: true,
      healthStatus: saved.healthStatus,
      whatsapp: sanitizeWhatsAppAccountForClient(updated),
    });
  } catch (err: any) {
    return c.json({ error: err?.message || 'Unable to save WhatsApp configuration.' }, 409);
  }
});

// Suspend, Reactivate, Activate, or Deactivate a clinic tenant (NEVER erases clinical records)
superAdminRoutes.patch('/api/superadmin/clinics/:id/status', async (c) => {
  const auth = requireSuperAdmin(c);
  if (auth instanceof Response) return auth;
  const clinicId = c.req.param('id');

  const body = (await c.req.json().catch(() => null)) as Record<string, any> | null;
  const status = body?.status;
  const reason = String(body?.reason ?? '').slice(0, 240);
  if (!['active', 'suspended', 'deactivated'].includes(status)) {
    return c.json({ error: 'Status must be active, suspended, or deactivated.' }, 400);
  }

  const clinic = await c.env.DB.prepare(`SELECT id, name FROM clinics WHERE id = ?`).bind(clinicId).first();
  if (!clinic) return c.json({ error: 'Clinic tenant not found.' }, 404);

  await c.env.DB.prepare(
    `UPDATE clinics SET status = ?, suspended_reason = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?`
  )
    .bind(status, status === 'suspended' ? reason || 'Administrative suspension' : null, clinicId)
    .run();

  await writeAuditLog(c.env.DB, {
    clinicId,
    actorUserId: auth.user.id,
    actorRole: 'super_admin',
    action: `tenant_status_${status}`,
    entityType: 'clinic',
    entityId: clinicId,
    metadata: { reason },
  });

  return c.json({ ok: true, status });
});

// Manage Subscription Plans & Entitlements (no hardcoded prices)
superAdminRoutes.get('/api/superadmin/plans', async (c) => {
  const auth = requireSuperAdmin(c);
  if (auth instanceof Response) return auth;

  const plans = await c.env.DB.prepare(`SELECT * FROM subscription_plans ORDER BY sort_order ASC`).all<Record<string, any>>();
  const ents = await c.env.DB.prepare(`SELECT * FROM plan_entitlements`).all<Record<string, any>>();

  return c.json({
    plans: plans.results.map((p) => ({
      ...p,
      entitlements: ents.results.filter((e) => e.plan_id === p.id),
    })),
  });
});

superAdminRoutes.patch('/api/superadmin/plans/:id', async (c) => {
  const auth = requireSuperAdmin(c);
  if (auth instanceof Response) return auth;
  const planId = c.req.param('id');

  const body = await c.req.json().catch(() => null);
  const schema = z.object({
    name: z.string().min(2).max(80).optional(),
    priceMonthly: z.number().int().min(0).optional(),
    priceYearly: z.number().int().min(0).optional(),
    currency: z.string().length(3).optional(),
    trialDays: z.number().int().min(0).max(90).optional(),
    entitlements: z
      .array(
        z.object({
          featureKey: z.string(),
          limitValue: z.number().int().nullable(),
          isEnabled: z.boolean(),
        })
      )
      .optional(),
  });
  const parsed = schema.safeParse(body);
  if (!parsed.success) return c.json({ error: 'Invalid plan update.' }, 400);
  const d = parsed.data;

  await c.env.DB.prepare(
    `UPDATE subscription_plans
     SET name = COALESCE(?, name),
         price_monthly = COALESCE(?, price_monthly),
         price_yearly = COALESCE(?, price_yearly),
         currency = COALESCE(?, currency),
         trial_days = COALESCE(?, trial_days),
         updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
     WHERE id = ?`
  )
    .bind(d.name ?? null, d.priceMonthly ?? null, d.priceYearly ?? null, d.currency ?? null, d.trialDays ?? null, planId)
    .run();

  if (d.entitlements) {
    for (const ent of d.entitlements) {
      await c.env.DB.prepare(
        `UPDATE plan_entitlements SET limit_value = ?, is_enabled = ? WHERE plan_id = ? AND feature_key = ?`
      )
        .bind(ent.limitValue, ent.isEnabled ? 1 : 0, planId, ent.featureKey)
        .run();
    }
  }

  await writeAuditLog(c.env.DB, {
    actorUserId: auth.user.id,
    actorRole: 'super_admin',
    action: 'subscription_plan_updated',
    entityType: 'subscription_plan',
    entityId: planId,
  });

  return c.json({ ok: true });
});

// Platform Audit Logs & Support Requests & Announcements
superAdminRoutes.get('/api/superadmin/audit-logs', async (c) => {
  const auth = requireSuperAdmin(c);
  if (auth instanceof Response) return auth;

  const logs = await c.env.DB.prepare(
    `SELECT a.*, u.email AS actor_email, c.name AS clinic_name
     FROM audit_logs a
     LEFT JOIN users u ON u.id = a.actor_user_id
     LEFT JOIN clinics c ON c.id = a.clinic_id
     ORDER BY a.created_at DESC LIMIT 120`
  ).all();

  const failedNotifications = await c.env.DB.prepare(
    `SELECT nj.id, nj.clinic_id, c.name AS clinic_name, nj.channel, nj.message_type, nj.status, nj.attempt_count, nj.last_error, nj.created_at
     FROM notification_jobs nj
     JOIN clinics c ON c.id = nj.clinic_id
     WHERE nj.status = 'failed'
     ORDER BY nj.created_at DESC LIMIT 50`
  ).all();

  const supportRequests = await c.env.DB.prepare(
    `SELECT sr.*, c.name AS clinic_name, u.email AS submitted_by_email
     FROM support_requests sr
     LEFT JOIN clinics c ON c.id = sr.clinic_id
     LEFT JOIN users u ON u.id = sr.submitted_by_user_id
     ORDER BY sr.created_at DESC LIMIT 50`
  ).all();

  return c.json({
    logs: logs.results,
    failedNotifications: failedNotifications.results,
    supportRequests: supportRequests.results,
  });
});

superAdminRoutes.post('/api/superadmin/announcements', async (c) => {
  const auth = requireSuperAdmin(c);
  if (auth instanceof Response) return auth;

  const body = (await c.req.json().catch(() => null)) as Record<string, any> | null;
  const title = String(body?.title ?? '').trim();
  const message = String(body?.body ?? '').trim();
  const severity = ['info', 'maintenance', 'important'].includes(body?.severity) ? body?.severity : 'info';
  if (title.length < 3 || message.length < 5) {
    return c.json({ error: 'Title and message are required.' }, 400);
  }

  const id = generateId('ann');
  await c.env.DB.prepare(
    `INSERT INTO platform_announcements (id, title, body, severity, created_by_user_id) VALUES (?, ?, ?, ?, ?)`
  )
    .bind(id, title, message, severity, auth.user.id)
    .run();

  return c.json({ id }, 201);
});

// Audited, time-limited break-glass check for Super Admin support view
superAdminRoutes.get('/api/superadmin/clinics/:id/support-view', async (c) => {
  const auth = requireSuperAdmin(c);
  if (auth instanceof Response) return auth;
  const clinicId = c.req.param('id');
  const nowIso = new Date().toISOString();

  const grant = await c.env.DB.prepare(
    `SELECT id, purpose, expires_at FROM support_access_grants
     WHERE clinic_id = ? AND granted_to_user_id = ? AND revoked_at IS NULL AND expires_at > ?
     ORDER BY expires_at DESC LIMIT 1`
  )
    .bind(clinicId, auth.user.id, nowIso)
    .first<{ id: string; purpose: string; expires_at: string }>();

  if (!grant) {
    await writeAuditLog(c.env.DB, {
      clinicId,
      actorUserId: auth.user.id,
      actorRole: 'super_admin',
      action: 'support_clinical_access_denied',
      entityType: 'clinic',
      entityId: clinicId,
      outcome: 'denied',
      metadata: { reason: 'no_active_clinic_owner_grant' },
    });
    return c.json(
      {
        error:
          'Denied: Super administrators cannot access clinic patient/clinical data without an active, time-limited support access grant created by the clinic owner.',
      },
      403
    );
  }

  const summary = await c.env.DB.prepare(
    `SELECT
       (SELECT COUNT(*) FROM patients WHERE clinic_id = ?) AS patient_count,
       (SELECT COUNT(*) FROM appointments WHERE clinic_id = ?) AS appointment_count,
       (SELECT COUNT(*) FROM prescriptions WHERE clinic_id = ?) AS prescription_count`
  )
    .bind(clinicId, clinicId, clinicId)
    .first();

  await writeAuditLog(c.env.DB, {
    clinicId,
    actorUserId: auth.user.id,
    actorRole: 'super_admin',
    action: 'support_clinical_access_used',
    entityType: 'support_access_grant',
    entityId: grant.id,
    metadata: { purpose: grant.purpose },
  });

  return c.json({ grant, summary });
});

export default superAdminRoutes;
