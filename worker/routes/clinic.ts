import { Hono } from 'hono';
import { z } from 'zod';
import type { WorkerEnv } from '../types.ts';
import type { AppVariables } from '../middleware/auth.ts';
import { requireClinicPermission } from '../middleware/auth.ts';
import { PERMISSIONS } from '../lib/rbac.ts';
import { generateId, generateToken, hashPassword } from '../lib/crypto.ts';
import { writeAuditLog } from '../lib/audit.ts';
import { checkClinicEntitlement } from '../lib/entitlements.ts';
import { formatIndianPhoneDisplay, normalizeIndianPhone } from '../lib/phone.ts';
import { cancelPendingAppointmentReminders } from '../lib/whatsapp.ts';

const clinicRoutes = new Hono<{ Bindings: WorkerEnv; Variables: AppVariables }>();

// Clinic Dashboard Overview (role-scoped, date & doctor filterable)
clinicRoutes.get('/api/clinic/dashboard', async (c) => {
  const ctx = await requireClinicPermission(c, PERMISSIONS.APPOINTMENTS_VIEW);
  if (ctx instanceof Response) return ctx;
  const { auth, clinicId } = ctx;

  const date = c.req.query('date') || new Date().toISOString().slice(0, 10);
  const requestedDoctorId = c.req.query('doctorId') || '';
  // If logged in as doctor (and not owner/admin), default filter to own doctorId unless viewing clinic schedule
  const doctorFilter = requestedDoctorId || (auth.roleCode === 'doctor' && auth.doctorId ? auth.doctorId : '');

  const apptQuery = doctorFilter
    ? `SELECT a.*, p.full_name AS patient_name, p.patient_code, p.phone AS patient_phone, d.display_name AS doctor_name,
              (SELECT wm.delivery_status FROM whatsapp_messages wm
               WHERE wm.clinic_id = a.clinic_id AND wm.appointment_id = a.id AND wm.direction = 'outbound'
               ORDER BY CASE WHEN wm.delivery_status IN ('queued', 'cancelled') THEN 1 ELSE 0 END ASC, wm.updated_at DESC, wm.created_at DESC LIMIT 1) AS latest_whatsapp_status,
              (SELECT COUNT(*) FROM whatsapp_messages wm
               WHERE wm.clinic_id = a.clinic_id AND wm.appointment_id = a.id) AS whatsapp_message_count,
              (SELECT COUNT(*) FROM whatsapp_messages wm
               WHERE wm.clinic_id = a.clinic_id AND wm.appointment_id = a.id AND wm.needs_staff_review = 1) AS needs_whatsapp_review
       FROM appointments a
       JOIN patients p ON p.id = a.patient_id AND p.clinic_id = a.clinic_id
       JOIN doctor_profiles d ON d.id = a.doctor_id AND d.clinic_id = a.clinic_id
       WHERE a.clinic_id = ? AND a.appointment_date = ? AND a.doctor_id = ?
       ORDER BY a.start_time ASC`
    : `SELECT a.*, p.full_name AS patient_name, p.patient_code, p.phone AS patient_phone, d.display_name AS doctor_name,
              (SELECT wm.delivery_status FROM whatsapp_messages wm
               WHERE wm.clinic_id = a.clinic_id AND wm.appointment_id = a.id AND wm.direction = 'outbound'
               ORDER BY CASE WHEN wm.delivery_status IN ('queued', 'cancelled') THEN 1 ELSE 0 END ASC, wm.updated_at DESC, wm.created_at DESC LIMIT 1) AS latest_whatsapp_status,
              (SELECT COUNT(*) FROM whatsapp_messages wm
               WHERE wm.clinic_id = a.clinic_id AND wm.appointment_id = a.id) AS whatsapp_message_count,
              (SELECT COUNT(*) FROM whatsapp_messages wm
               WHERE wm.clinic_id = a.clinic_id AND wm.appointment_id = a.id AND wm.needs_staff_review = 1) AS needs_whatsapp_review
       FROM appointments a
       JOIN patients p ON p.id = a.patient_id AND p.clinic_id = a.clinic_id
       JOIN doctor_profiles d ON d.id = a.doctor_id AND d.clinic_id = a.clinic_id
       WHERE a.clinic_id = ? AND a.appointment_date = ?
       ORDER BY a.start_time ASC`;

  const todayAppts = doctorFilter
    ? await c.env.DB.prepare(apptQuery).bind(clinicId, date, doctorFilter).all<Record<string, unknown>>()
    : await c.env.DB.prepare(apptQuery).bind(clinicId, date).all<Record<string, unknown>>();

  const upcomingRow = await c.env.DB.prepare(
    `SELECT COUNT(*) AS cnt FROM appointments
     WHERE clinic_id = ? AND appointment_date > ? AND status IN ('requested', 'confirmed')`
  )
    .bind(clinicId, date)
    .first<{ cnt: number }>();

  const newPatientsRow = await c.env.DB.prepare(
    `SELECT COUNT(*) AS cnt FROM patients WHERE clinic_id = ? AND registered_at >= date(?, '-30 days')`
  )
    .bind(clinicId, date)
    .first<{ cnt: number }>();

  const followUpsDueRow = await c.env.DB.prepare(
    `SELECT COUNT(*) AS cnt FROM encounters
     WHERE clinic_id = ? AND next_follow_up_date IS NOT NULL AND next_follow_up_date >= ? AND next_follow_up_date <= date(?, '+7 days')`
  )
    .bind(clinicId, date, date)
    .first<{ cnt: number }>();

  const pendingRxRow = auth.permissions.has(PERMISSIONS.PRESCRIPTIONS_VIEW)
    ? await c.env.DB.prepare(
        `SELECT COUNT(*) AS cnt FROM prescriptions WHERE clinic_id = ? AND status = 'draft'`
      )
        .bind(clinicId)
        .first<{ cnt: number }>()
    : { cnt: 0 };

  const failedNotifRow = await c.env.DB.prepare(
    `SELECT COUNT(*) AS cnt FROM notification_jobs WHERE clinic_id = ? AND status = 'failed'`
  )
    .bind(clinicId)
    .first<{ cnt: number }>();

  const list = todayAppts.results;
  const stats = {
    date,
    todayTotal: list.length,
    upcomingCount: upcomingRow?.cnt ?? 0,
    pendingApproval: list.filter((a) => a.status === 'requested').length,
    qrBookingsToday: list.filter((a) => a.booking_source === 'qr_public_booking').length,
    patientReportedArrived: list.filter((a) => a.arrival_status === 'patient_reported_arrived').length,
    waitingTenPlusCount: list.filter((a) => a.waiting_10_plus_minutes === 1 && !['completed', 'cancelled', 'no_show'].includes(String(a.status))).length,
    checkedIn: list.filter((a) => a.status === 'checked_in').length,
    waitingQueue: list.filter((a) => a.status === 'checked_in' || a.status === 'confirmed').length,
    inConsultation: list.filter((a) => a.status === 'in_consultation').length,
    completed: list.filter((a) => a.status === 'completed').length,
    cancelledOrNoShow: list.filter((a) => a.status === 'cancelled' || a.status === 'no_show').length,
    newPatients30d: newPatientsRow?.cnt ?? 0,
    followUpsDue7d: followUpsDueRow?.cnt ?? 0,
    pendingDraftPrescriptions: pendingRxRow?.cnt ?? 0,
    failedNotifications: failedNotifRow?.cnt ?? 0,
  };

  const doctors = await c.env.DB.prepare(
    `SELECT id, display_name, qualifications, specialization FROM doctor_profiles WHERE clinic_id = ? AND is_active = 1`
  )
    .bind(clinicId)
    .all();

  return c.json({
    stats,
    todayAppointments: list,
    doctors: doctors.results,
  });
});

// Clinic Settings & Domains
clinicRoutes.get('/api/clinic/settings', async (c) => {
  const ctx = await requireClinicPermission(c, PERMISSIONS.CLINIC_SETTINGS_VIEW);
  if (ctx instanceof Response) return ctx;
  const { clinicId } = ctx;

  const clinic = await c.env.DB.prepare(`SELECT * FROM clinics WHERE id = ?`).bind(clinicId).first();
  const settings = await c.env.DB.prepare(`SELECT * FROM clinic_settings WHERE clinic_id = ?`).bind(clinicId).first();
  const domains = await c.env.DB.prepare(`SELECT * FROM clinic_domains WHERE clinic_id = ? ORDER BY is_primary DESC`).bind(clinicId).all();

  return c.json({ clinic, settings, domains: domains.results });
});

const hexColorSchema = z.string().regex(/^#[0-9a-fA-F]{6}$/);

const paletteModeSchema = z.object({
  primary: hexColorSchema,
  secondary: hexColorSchema,
  accent: hexColorSchema,
  surface: hexColorSchema,
  card: hexColorSchema,
  sidebar: hexColorSchema,
  text: hexColorSchema,
});

const themeConfigSchema = z.object({
  presetId: z.string().max(40).optional(),
  light: paletteModeSchema.optional(),
  dark: paletteModeSchema.optional(),
});

const updateSettingsSchema = z.object({
  name: z.string().min(2).max(140).optional(),
  city: z.string().max(80).optional(),
  state: z.string().max(80).optional(),
  address: z.string().max(300).optional(),
  phone: z.string().max(30).optional(),
  email: z.string().email().optional(),
  timezone: z.string().max(60).optional(),
  defaultLanguage: z.enum(['en', 'gu']).optional(),
  dateFormat: z.enum(['DD/MM/YYYY', 'DD-MM-YYYY', 'MM/DD/YYYY', 'YYYY-MM-DD']).optional(),
  primaryColor: hexColorSchema.optional(),
  secondaryColor: hexColorSchema.optional(),
  logoUrl: z.string().max(350_000).optional(),
  darkLogoUrl: z.string().max(350_000).optional(),
  themeConfig: themeConfigSchema.optional(),
  appointmentDurationMinutes: z.number().int().min(5).max(180).optional(),
  allowOverlappingAppointments: z.boolean().optional(),
  cancellationPolicyHours: z.number().int().min(0).max(168).optional(),
  patientSelfBookingEnabled: z.boolean().optional(),
  services: z.array(z.string().min(1).max(80)).optional(),
  workingHours: z.record(z.string(), z.unknown()).optional(),
  prescriptionHeaderNote: z.string().max(300).optional(),
  prescriptionFooterNote: z.string().max(300).optional(),
  publicBookingActive: z.boolean().optional(),
  bookingConfirmationMode: z.enum(['auto_confirm', 'manual_approval']).optional(),
  publicBookingInstructions: z.string().max(400).optional(),
  reminderEnabled: z.boolean().optional(),
  reminderHoursBefore: z.number().int().min(1).max(168).optional(),
  checkinPromptEnabled: z.boolean().optional(),
  followupReminderEnabled: z.boolean().optional(),
});

function isSafeClinicLogoValue(val: string): boolean {
  if (val === '') return true;
  if (/^https?:\/\/.{3,490}$/i.test(val)) return true;
  // Strictly allow raster PNG, JPEG, or WebP base64 data URLs (never SVG or script payloads)
  if (/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(val) && val.length <= 350_000) {
    return true;
  }
  return false;
}

clinicRoutes.patch('/api/clinic/settings', async (c) => {
  const ctx = await requireClinicPermission(c, PERMISSIONS.CLINIC_SETTINGS_MANAGE);
  if (ctx instanceof Response) return ctx;
  const { auth, clinicId } = ctx;

  const body = await c.req.json().catch(() => null);
  const parsed = updateSettingsSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Invalid clinic settings.', details: parsed.error.flatten() }, 400);
  }
  const d = parsed.data;

  if (d.logoUrl !== undefined && !isSafeClinicLogoValue(d.logoUrl)) {
    return c.json(
      { error: 'Logo must be a valid https:// URL or a cropped PNG/JPEG/WebP image under 250 KB.' },
      400
    );
  }
  if (d.darkLogoUrl !== undefined && !isSafeClinicLogoValue(d.darkLogoUrl)) {
    return c.json(
      { error: 'Dark theme logo must be a valid https:// URL or a cropped PNG/JPEG/WebP image under 250 KB.' },
      400
    );
  }

  await c.env.DB.prepare(
    `UPDATE clinics
     SET name = COALESCE(?, name),
         city = COALESCE(?, city),
         state = COALESCE(?, state),
         address = COALESCE(?, address),
         phone = COALESCE(?, phone),
         email = COALESCE(?, email),
         timezone = COALESCE(?, timezone),
         default_language = COALESCE(?, default_language),
         public_booking_active = COALESCE(?, public_booking_active),
         booking_confirmation_mode = COALESCE(?, booking_confirmation_mode),
         public_booking_instructions = COALESCE(?, public_booking_instructions),
         updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
     WHERE id = ?`
  )
    .bind(
      d.name ?? null,
      d.city ?? null,
      d.state ?? null,
      d.address ?? null,
      d.phone ? (formatIndianPhoneDisplay(d.phone) || d.phone.trim()) : null,
      d.email ?? null,
      d.timezone ?? null,
      d.defaultLanguage ?? null,
      d.publicBookingActive === undefined ? null : d.publicBookingActive ? 1 : 0,
      d.bookingConfirmationMode ?? null,
      d.publicBookingInstructions ?? null,
      clinicId
    )
    .run();

  const resolvedPrimary = d.primaryColor ?? d.themeConfig?.light?.primary ?? null;
  const resolvedSecondary = d.secondaryColor ?? d.themeConfig?.light?.secondary ?? null;

  await c.env.DB.prepare(
    `UPDATE clinic_settings
     SET primary_color = COALESCE(?, primary_color),
         secondary_color = COALESCE(?, secondary_color),
         logo_url = COALESCE(?, logo_url),
         dark_logo_url = COALESCE(?, dark_logo_url),
         theme_config_json = COALESCE(?, theme_config_json),
         appointment_duration_minutes = COALESCE(?, appointment_duration_minutes),
         allow_overlapping_appointments = COALESCE(?, allow_overlapping_appointments),
         cancellation_policy_hours = COALESCE(?, cancellation_policy_hours),
         patient_self_booking_enabled = COALESCE(?, patient_self_booking_enabled),
         services_json = COALESCE(?, services_json),
         working_hours_json = COALESCE(?, working_hours_json),
         prescription_header_note = COALESCE(?, prescription_header_note),
         prescription_footer_note = COALESCE(?, prescription_footer_note),
         reminder_enabled = COALESCE(?, reminder_enabled),
         reminder_hours_before = COALESCE(?, reminder_hours_before),
         checkin_prompt_enabled = COALESCE(?, checkin_prompt_enabled),
         followup_reminder_enabled = COALESCE(?, followup_reminder_enabled),
         date_format = COALESCE(?, date_format),
         updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
     WHERE clinic_id = ?`
  )
    .bind(
      resolvedPrimary,
      resolvedSecondary,
      d.logoUrl !== undefined ? d.logoUrl : null,
      d.darkLogoUrl !== undefined ? d.darkLogoUrl : null,
      d.themeConfig ? JSON.stringify(d.themeConfig) : null,
      d.appointmentDurationMinutes ?? null,
      d.allowOverlappingAppointments === undefined ? null : d.allowOverlappingAppointments ? 1 : 0,
      d.cancellationPolicyHours ?? null,
      d.patientSelfBookingEnabled === undefined ? null : d.patientSelfBookingEnabled ? 1 : 0,
      d.services ? JSON.stringify(d.services) : null,
      d.workingHours ? JSON.stringify(d.workingHours) : null,
      d.prescriptionHeaderNote ?? null,
      d.prescriptionFooterNote ?? null,
      d.reminderEnabled === undefined ? null : d.reminderEnabled ? 1 : 0,
      d.reminderHoursBefore ?? null,
      d.checkinPromptEnabled === undefined ? null : d.checkinPromptEnabled ? 1 : 0,
      d.followupReminderEnabled === undefined ? null : d.followupReminderEnabled ? 1 : 0,
      d.dateFormat ?? null,
      clinicId
    )
    .run();

  await writeAuditLog(c.env.DB, {
    clinicId,
    actorUserId: auth.user.id,
    actorRole: auth.roleCode,
    action: 'clinic_settings_updated',
    entityType: 'clinic_settings',
    entityId: clinicId,
  });

  return c.json({ ok: true });
});

// Reset clinic white-label branding (theme colors, logo, or both) back to platform defaults
clinicRoutes.post('/api/clinic/settings/reset-branding', async (c) => {
  const ctx = await requireClinicPermission(c, PERMISSIONS.CLINIC_SETTINGS_MANAGE);
  if (ctx instanceof Response) return ctx;
  const { auth, clinicId } = ctx;

  const body = (await c.req.json().catch(() => null)) as Record<string, any> | null;
  const scope = ['all', 'theme', 'logo'].includes(body?.scope) ? body?.scope : 'all';

  if (scope === 'all' || scope === 'theme') {
    await c.env.DB.prepare(
      `UPDATE clinic_settings
       SET primary_color = '#0B2C66',
           secondary_color = '#0C8CE9',
           theme_config_json = '{}',
           updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
       WHERE clinic_id = ?`
    )
      .bind(clinicId)
      .run();
  }

  if (scope === 'all' || scope === 'logo') {
    await c.env.DB.prepare(
      `UPDATE clinic_settings
       SET logo_url = '',
           dark_logo_url = '',
           updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
       WHERE clinic_id = ?`
    )
      .bind(clinicId)
      .run();
  }

  await writeAuditLog(c.env.DB, {
    clinicId,
    actorUserId: auth.user.id,
    actorRole: auth.roleCode,
    action: `clinic_branding_reset_${scope}`,
    entityType: 'clinic_settings',
    entityId: clinicId,
  });

  return c.json({ ok: true, scope });
});

// Add custom domain (checks Business plan entitlement)
clinicRoutes.post('/api/clinic/domains', async (c) => {
  const ctx = await requireClinicPermission(c, PERMISSIONS.CLINIC_SETTINGS_MANAGE);
  if (ctx instanceof Response) return ctx;
  const { auth, clinicId } = ctx;

  const ent = await checkClinicEntitlement(c.env.DB, clinicId, 'custom_domain');
  if (!ent.allowed) {
    return c.json({ error: ent.reason }, 403);
  }

  const body = (await c.req.json().catch(() => null)) as Record<string, any> | null;
  const hostname = String(body?.hostname ?? '').trim().toLowerCase();
  if (!/^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$/.test(hostname)) {
    return c.json({ error: 'Enter a valid domain hostname (e.g., clinic.example.com).' }, 400);
  }

  const token = `upchardesk-verify=${generateToken(12)}`;
  const id = generateId('dom');
  try {
    await c.env.DB.prepare(
      `INSERT INTO clinic_domains (id, clinic_id, hostname, domain_type, verification_token, verification_status, is_primary)
       VALUES (?, ?, ?, 'custom_domain', ?, 'pending', 0)`
    )
      .bind(id, clinicId, hostname, token)
      .run();
  } catch {
    return c.json({ error: 'This hostname is already registered.' }, 409);
  }

  await writeAuditLog(c.env.DB, {
    clinicId,
    actorUserId: auth.user.id,
    actorRole: auth.roleCode,
    action: 'custom_domain_requested',
    entityType: 'clinic_domain',
    entityId: id,
    metadata: { hostname },
  });

  return c.json({ id, hostname, verificationToken: token, status: 'pending' }, 201);
});

// Staff & Doctor Management
clinicRoutes.get('/api/clinic/staff', async (c) => {
  const ctx = await requireClinicPermission(c, PERMISSIONS.STAFF_VIEW);
  if (ctx instanceof Response) return ctx;
  const { clinicId } = ctx;

  const staff = await c.env.DB.prepare(
    `SELECT sm.id, sm.user_id, sm.role_code, sm.status, sm.custom_permissions_json, sm.created_at,
            u.full_name, u.email, u.phone, u.preferred_language,
            dp.id AS doctor_profile_id, dp.qualifications, dp.registration_number, dp.specialization,
            dp.consultation_fee_inr, dp.slot_duration_minutes
     FROM staff_memberships sm
     JOIN users u ON u.id = sm.user_id
     LEFT JOIN doctor_profiles dp ON dp.clinic_id = sm.clinic_id AND dp.user_id = sm.user_id
     WHERE sm.clinic_id = ?
     ORDER BY sm.created_at ASC`
  )
    .bind(clinicId)
    .all();

  return c.json({ staff: staff.results });
});

const createStaffSchema = z.object({
  fullName: z.string().min(2).max(120),
  email: z.string().email(),
  phone: z.string().min(8).max(24),
  password: z.string().min(8).max(128),
  roleCode: z.enum(['clinic_admin', 'doctor', 'receptionist']),
  preferredLanguage: z.enum(['en', 'gu']).default('en'),
  qualifications: z.string().max(120).optional(),
  registrationNumber: z.string().max(80).optional(),
  specialization: z.string().max(120).optional(),
  consultationFeeInr: z.coerce.number().int().min(0).max(50000).optional(),
  slotDurationMinutes: z.coerce.number().int().min(5).max(120).optional(),
  customPermissions: z
    .object({
      allow: z.array(z.string()).optional(),
      deny: z.array(z.string()).optional(),
    })
    .optional(),
});

clinicRoutes.post('/api/clinic/staff', async (c) => {
  const ctx = await requireClinicPermission(c, PERMISSIONS.STAFF_MANAGE);
  if (ctx instanceof Response) return ctx;
  const { auth, clinicId } = ctx;

  const body = await c.req.json().catch(() => null);
  const parsed = createStaffSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Invalid staff details.', details: parsed.error.flatten() }, 400);
  }
  const d = parsed.data;

  // Check subscription plan limits for staff & doctors
  const staffCount = await c.env.DB.prepare(
    `SELECT COUNT(*) AS cnt FROM staff_memberships WHERE clinic_id = ? AND status = 'active'`
  )
    .bind(clinicId)
    .first<{ cnt: number }>();

  const staffEnt = await checkClinicEntitlement(c.env.DB, clinicId, 'max_staff', staffCount?.cnt ?? 0);
  if (!staffEnt.allowed) {
    return c.json({ error: staffEnt.reason }, 403);
  }

  if (d.roleCode === 'doctor') {
    const docCount = await c.env.DB.prepare(
      `SELECT COUNT(*) AS cnt FROM doctor_profiles WHERE clinic_id = ? AND is_active = 1`
    )
      .bind(clinicId)
      .first<{ cnt: number }>();
    const docEnt = await checkClinicEntitlement(c.env.DB, clinicId, 'max_doctors', docCount?.cnt ?? 0);
    if (!docEnt.allowed) {
      return c.json({ error: docEnt.reason }, 403);
    }
  }

  const emailLower = d.email.trim().toLowerCase();
  const existingUser = await c.env.DB.prepare(`SELECT id FROM users WHERE LOWER(email) = ?`)
    .bind(emailLower)
    .first<{ id: string }>();

  if (existingUser) {
    return c.json({ error: 'A user with this email already exists.' }, 409);
  }

  const userId = generateId('usr');
  const membershipId = generateId('mem');
  const passwordHash = await hashPassword(d.password);

  const staffPhoneDisplay = formatIndianPhoneDisplay(d.phone);
  const staffPhoneNorm = normalizeIndianPhone(d.phone);

  await c.env.DB.prepare(
    `INSERT INTO users (id, email, phone, phone_normalized, full_name, password_hash, preferred_language, email_verified)
     VALUES (?, ?, ?, ?, ?, ?, ?, 1)`
  )
    .bind(userId, emailLower, staffPhoneDisplay, staffPhoneNorm, d.fullName, passwordHash, d.preferredLanguage)
    .run();

  await c.env.DB.prepare(
    `INSERT INTO staff_memberships (id, clinic_id, user_id, role_code, custom_permissions_json, status)
     VALUES (?, ?, ?, ?, ?, 'active')`
  )
    .bind(
      membershipId,
      clinicId,
      userId,
      d.roleCode,
      d.customPermissions ? JSON.stringify(d.customPermissions) : null
    )
    .run();

  let doctorId: string | null = null;
  if (d.roleCode === 'doctor') {
    doctorId = generateId('doc');
    const qual = d.qualifications || 'MBBS';
    const regNo = d.registrationNumber || 'PENDING-REG';
    await c.env.DB.prepare(
      `INSERT INTO doctor_profiles (id, clinic_id, user_id, display_name, qualifications, registration_number, specialization, consultation_fee_inr, slot_duration_minutes, signature_label)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
      .bind(
        doctorId,
        clinicId,
        userId,
        d.fullName,
        qual,
        regNo,
        d.specialization || 'General Medicine',
        d.consultationFeeInr ?? 400,
        d.slotDurationMinutes ?? 20,
        `${d.fullName}, ${qual} (Reg. ${regNo})`
      )
      .run();

    for (let day = 1; day <= 6; day++) {
      await c.env.DB.prepare(
        `INSERT INTO availability_rules (id, clinic_id, doctor_id, day_of_week, start_time, end_time, slot_duration_minutes)
         VALUES (?, ?, ?, ?, '09:30', ?, ?)`
      )
        .bind(generateId('avr'), clinicId, doctorId, day, day === 6 ? '14:00' : '18:30', d.slotDurationMinutes ?? 20)
        .run();
    }
  }

  await writeAuditLog(c.env.DB, {
    clinicId,
    actorUserId: auth.user.id,
    actorRole: auth.roleCode,
    action: 'staff_created',
    entityType: 'staff_membership',
    entityId: membershipId,
    metadata: { roleCode: d.roleCode },
  });

  return c.json({ id: membershipId, userId, doctorId }, 201);
});

const updateStaffSchema = z.object({
  fullName: z.string().trim().min(2).max(120).optional(),
  email: z.string().trim().email().optional(),
  phone: z.string().trim().min(8).max(24).optional(),
  password: z.string().min(8).max(128).optional().or(z.literal('')),
  roleCode: z.enum(['clinic_admin', 'doctor', 'receptionist']).optional(),
  preferredLanguage: z.enum(['en', 'gu']).optional(),
  status: z.enum(['active', 'suspended', 'removed']).optional(),
  enableDoctorProfile: z.boolean().optional(),
  qualifications: z.string().trim().max(120).optional(),
  registrationNumber: z.string().trim().max(80).optional(),
  specialization: z.string().trim().max(120).optional(),
  consultationFeeInr: z.coerce.number().int().min(0).max(50000).optional(),
  slotDurationMinutes: z.coerce.number().int().min(5).max(120).optional(),
  customPermissions: z
    .object({
      allow: z.array(z.string()).optional(),
      deny: z.array(z.string()).optional(),
    })
    .optional(),
});

clinicRoutes.patch('/api/clinic/staff/:id', async (c) => {
  const ctx = await requireClinicPermission(c, PERMISSIONS.STAFF_MANAGE);
  if (ctx instanceof Response) return ctx;
  const { auth, clinicId } = ctx;
  const membershipId = c.req.param('id');

  const body = await c.req.json().catch(() => null);
  const parsed = updateStaffSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Invalid staff update details.', details: parsed.error.flatten() }, 400);
  }
  const d = parsed.data;

  const existing = await c.env.DB.prepare(
    `SELECT sm.id, sm.user_id, sm.role_code, sm.status,
            u.full_name, u.email, u.phone, u.preferred_language,
            dp.id AS doctor_profile_id, dp.qualifications, dp.registration_number,
            dp.specialization, dp.consultation_fee_inr, dp.slot_duration_minutes
     FROM staff_memberships sm
     JOIN users u ON u.id = sm.user_id
     LEFT JOIN doctor_profiles dp ON dp.clinic_id = sm.clinic_id AND dp.user_id = sm.user_id
     WHERE sm.id = ? AND sm.clinic_id = ?`
  )
    .bind(membershipId, clinicId)
    .first<{
      id: string;
      user_id: string;
      role_code: string;
      status: string;
      full_name: string;
      email: string;
      phone: string;
      preferred_language: string;
      doctor_profile_id: string | null;
      qualifications: string | null;
      registration_number: string | null;
      specialization: string | null;
      consultation_fee_inr: number | null;
      slot_duration_minutes: number | null;
    }>();

  if (!existing) {
    return c.json({ error: 'Staff member not found in your clinic.' }, 404);
  }
  if (existing.role_code === 'clinic_owner' && d.status && d.status !== 'active') {
    return c.json({ error: 'Cannot suspend the primary clinic owner.' }, 400);
  }
  if (existing.role_code === 'clinic_owner' && d.roleCode) {
    return c.json({ error: 'Cannot change the role of the primary clinic owner.' }, 400);
  }

  // Check email uniqueness if email is being changed
  let nextEmail = existing.email;
  if (d.email !== undefined) {
    const emailLower = d.email.trim().toLowerCase();
    if (emailLower !== existing.email.toLowerCase()) {
      const conflict = await c.env.DB.prepare(
        `SELECT id FROM users WHERE LOWER(email) = ? AND id != ?`
      )
        .bind(emailLower, existing.user_id)
        .first<{ id: string }>();
      if (conflict) {
        return c.json({ error: 'Another user account already uses this email address.' }, 409);
      }
      nextEmail = emailLower;
    }
  }

  let nextPhoneDisplay = existing.phone;
  let nextPhoneNorm: string | null = null;
  if (d.phone !== undefined) {
    const norm = normalizeIndianPhone(d.phone);
    if (!norm) {
      return c.json({ error: 'Please enter a valid 10-digit Indian mobile number.' }, 400);
    }
    nextPhoneDisplay = formatIndianPhoneDisplay(norm);
    nextPhoneNorm = norm;
  }

  const nextFullName = d.fullName ?? existing.full_name;
  const nextPreferredLang = d.preferredLanguage ?? existing.preferred_language;
  const nextPasswordHash = d.password && d.password.trim().length >= 8 ? await hashPassword(d.password) : null;

  await c.env.DB.prepare(
    `UPDATE users
     SET full_name = ?,
         email = ?,
         phone = ?,
         phone_normalized = COALESCE(?, phone_normalized),
         preferred_language = ?,
         password_hash = COALESCE(?, password_hash),
         updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
     WHERE id = ?`
  )
    .bind(
      nextFullName,
      nextEmail,
      nextPhoneDisplay,
      nextPhoneNorm,
      nextPreferredLang,
      nextPasswordHash,
      existing.user_id
    )
    .run();

  const nextRoleCode = existing.role_code === 'clinic_owner' ? 'clinic_owner' : (d.roleCode ?? existing.role_code);
  const nextStatus = existing.role_code === 'clinic_owner' ? 'active' : (d.status ?? existing.status);

  await c.env.DB.prepare(
    `UPDATE staff_memberships
     SET role_code = ?,
         status = ?,
         custom_permissions_json = COALESCE(?, custom_permissions_json),
         updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
     WHERE id = ? AND clinic_id = ?`
  )
    .bind(
      nextRoleCode,
      nextStatus,
      d.customPermissions ? JSON.stringify(d.customPermissions) : null,
      membershipId,
      clinicId
    )
    .run();

  const hasDoctorFieldUpdate =
    d.qualifications !== undefined ||
    d.registrationNumber !== undefined ||
    d.specialization !== undefined ||
    d.consultationFeeInr !== undefined ||
    d.slotDurationMinutes !== undefined ||
    d.enableDoctorProfile === true;

  let doctorProfileId = existing.doctor_profile_id;

  if (doctorProfileId) {
    const nextQual = (d.qualifications ?? existing.qualifications ?? 'MBBS').trim() || 'MBBS';
    const nextReg = (d.registrationNumber ?? existing.registration_number ?? '').trim() || 'PENDING-REG';
    const nextSpec = (d.specialization ?? existing.specialization ?? 'General Medicine').trim() || 'General Medicine';
    const nextFee = d.consultationFeeInr ?? existing.consultation_fee_inr ?? 400;
    const nextSlotDur = d.slotDurationMinutes ?? existing.slot_duration_minutes ?? 20;
    const nextIsActive = nextStatus === 'active' ? 1 : 0;

    await c.env.DB.prepare(
      `UPDATE doctor_profiles
       SET display_name = ?,
           qualifications = ?,
           registration_number = ?,
           specialization = ?,
           consultation_fee_inr = ?,
           slot_duration_minutes = ?,
           signature_label = ?,
           is_active = ?,
           updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
       WHERE id = ? AND clinic_id = ?`
    )
      .bind(
        nextFullName,
        nextQual,
        nextReg,
        nextSpec,
        nextFee,
        nextSlotDur,
        `${nextFullName}, ${nextQual} (Reg. ${nextReg})`,
        nextIsActive,
        doctorProfileId,
        clinicId
      )
      .run();
  } else if (nextRoleCode === 'doctor' || (existing.role_code === 'clinic_owner' && hasDoctorFieldUpdate)) {
    const docCount = await c.env.DB.prepare(
      `SELECT COUNT(*) AS cnt FROM doctor_profiles WHERE clinic_id = ? AND is_active = 1`
    )
      .bind(clinicId)
      .first<{ cnt: number }>();
    const docEnt = await checkClinicEntitlement(c.env.DB, clinicId, 'max_doctors', docCount?.cnt ?? 0);
    if (!docEnt.allowed) {
      return c.json({ error: docEnt.reason }, 403);
    }

    doctorProfileId = generateId('doc');
    const nextQual = (d.qualifications || 'MBBS').trim();
    const nextReg = (d.registrationNumber || 'PENDING-REG').trim();
    const nextSpec = (d.specialization || 'General Medicine').trim();
    const nextFee = d.consultationFeeInr ?? 400;
    const nextSlotDur = d.slotDurationMinutes ?? 20;

    await c.env.DB.prepare(
      `INSERT INTO doctor_profiles (id, clinic_id, user_id, display_name, qualifications, registration_number, specialization, consultation_fee_inr, slot_duration_minutes, signature_label)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
      .bind(
        doctorProfileId,
        clinicId,
        existing.user_id,
        nextFullName,
        nextQual,
        nextReg,
        nextSpec,
        nextFee,
        nextSlotDur,
        `${nextFullName}, ${nextQual} (Reg. ${nextReg})`
      )
      .run();

    for (let day = 1; day <= 6; day++) {
      await c.env.DB.prepare(
        `INSERT INTO availability_rules (id, clinic_id, doctor_id, day_of_week, start_time, end_time, slot_duration_minutes)
         VALUES (?, ?, ?, ?, '09:30', ?, ?)`
      )
        .bind(generateId('avr'), clinicId, doctorProfileId, day, day === 6 ? '14:00' : '18:30', nextSlotDur)
        .run();
    }
  }

  await writeAuditLog(c.env.DB, {
    clinicId,
    actorUserId: auth.user.id,
    actorRole: auth.roleCode,
    action: 'staff_updated',
    entityType: 'staff_membership',
    entityId: membershipId,
    metadata: {
      roleCode: nextRoleCode,
      status: nextStatus,
      passwordReset: Boolean(nextPasswordHash),
      doctorProfileUpdated: Boolean(doctorProfileId),
    },
  });

  return c.json({ ok: true, id: membershipId, doctorProfileId });
});

function canManageDoctorAvailability(
  auth: { permissions: Set<string>; doctorId: string | null },
  targetDoctorId: string | null
): boolean {
  if (auth.permissions.has(PERMISSIONS.CLINIC_SETTINGS_MANAGE)) return true;
  if (targetDoctorId && auth.doctorId && auth.doctorId === targetDoctorId) return true;
  return false;
}

// Availability Rules, Custom Date Schedules & Holidays/Emergency Leaves
clinicRoutes.get('/api/clinic/availability', async (c) => {
  const ctx = await requireClinicPermission(c, PERMISSIONS.APPOINTMENTS_VIEW);
  if (ctx instanceof Response) return ctx;
  const { clinicId } = ctx;
  const doctorId = c.req.query('doctorId') || '';

  const doctors = await c.env.DB.prepare(
    `SELECT id, user_id, display_name, qualifications, specialization, slot_duration_minutes
     FROM doctor_profiles WHERE clinic_id = ? AND is_active = 1 ORDER BY display_name ASC`
  )
    .bind(clinicId)
    .all();

  const rules = doctorId
    ? await c.env.DB.prepare(
        `SELECT ar.*, dp.display_name AS doctor_name
         FROM availability_rules ar
         JOIN doctor_profiles dp ON dp.id = ar.doctor_id AND dp.clinic_id = ar.clinic_id
         WHERE ar.clinic_id = ? AND ar.doctor_id = ?
         ORDER BY ar.day_of_week ASC, ar.start_time ASC`
      )
        .bind(clinicId, doctorId)
        .all()
    : await c.env.DB.prepare(
        `SELECT ar.*, dp.display_name AS doctor_name
         FROM availability_rules ar
         JOIN doctor_profiles dp ON dp.id = ar.doctor_id AND dp.clinic_id = ar.clinic_id
         WHERE ar.clinic_id = ?
         ORDER BY dp.display_name ASC, ar.day_of_week ASC, ar.start_time ASC`
      )
        .bind(clinicId)
        .all();

  const exceptions = doctorId
    ? await c.env.DB.prepare(
        `SELECT ae.*, dp.display_name AS doctor_name
         FROM availability_exceptions ae
         LEFT JOIN doctor_profiles dp ON dp.id = ae.doctor_id AND dp.clinic_id = ae.clinic_id
         WHERE ae.clinic_id = ? AND (ae.doctor_id IS NULL OR ae.doctor_id = ?)
         ORDER BY ae.exception_date DESC, ae.start_time ASC`
      )
        .bind(clinicId, doctorId)
        .all()
    : await c.env.DB.prepare(
        `SELECT ae.*, dp.display_name AS doctor_name
         FROM availability_exceptions ae
         LEFT JOIN doctor_profiles dp ON dp.id = ae.doctor_id AND dp.clinic_id = ae.clinic_id
         WHERE ae.clinic_id = ?
         ORDER BY ae.exception_date DESC, ae.start_time ASC`
      )
        .bind(clinicId)
        .all();

  return c.json({
    doctors: doctors.results,
    rules: rules.results,
    exceptions: exceptions.results,
  });
});

const weeklyAvailabilitySchema = z.object({
  doctorId: z.string().min(3),
  slotDurationMinutes: z.coerce.number().int().min(5).max(180).optional(),
  sessions: z.array(
    z.object({
      dayOfWeek: z.number().int().min(0).max(6),
      startTime: z.string().regex(/^\d{2}:\d{2}$/),
      endTime: z.string().regex(/^\d{2}:\d{2}$/),
      slotDurationMinutes: z.coerce.number().int().min(5).max(180).optional(),
    })
  ),
});

clinicRoutes.put('/api/clinic/availability/weekly', async (c) => {
  const ctx = await requireClinicPermission(c, PERMISSIONS.APPOINTMENTS_MANAGE);
  if (ctx instanceof Response) return ctx;
  const { auth, clinicId } = ctx;

  const body = await c.req.json().catch(() => null);
  const parsed = weeklyAvailabilitySchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Invalid weekly availability schedule.', details: parsed.error.flatten() }, 400);
  }
  const d = parsed.data;

  if (!canManageDoctorAvailability(auth, d.doctorId)) {
    return c.json({ error: 'You can only edit your own availability unless you are a clinic manager.' }, 403);
  }

  const doc = await c.env.DB.prepare(
    `SELECT id, slot_duration_minutes FROM doctor_profiles WHERE id = ? AND clinic_id = ? AND is_active = 1`
  )
    .bind(d.doctorId, clinicId)
    .first<{ id: string; slot_duration_minutes: number }>();

  if (!doc) {
    return c.json({ error: 'Doctor not found in your clinic.' }, 404);
  }

  for (const s of d.sessions) {
    if (s.endTime <= s.startTime) {
      return c.json({ error: `End time (${s.endTime}) must be after start time (${s.startTime}).` }, 400);
    }
  }

  const defaultDur = d.slotDurationMinutes ?? doc.slot_duration_minutes ?? 20;
  if (d.slotDurationMinutes) {
    await c.env.DB.prepare(
      `UPDATE doctor_profiles SET slot_duration_minutes = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ? AND clinic_id = ?`
    )
      .bind(defaultDur, d.doctorId, clinicId)
      .run();
  }

  await c.env.DB.prepare(`DELETE FROM availability_rules WHERE clinic_id = ? AND doctor_id = ?`)
    .bind(clinicId, d.doctorId)
    .run();

  for (const s of d.sessions) {
    await c.env.DB.prepare(
      `INSERT INTO availability_rules (id, clinic_id, doctor_id, day_of_week, start_time, end_time, slot_duration_minutes, is_active)
       VALUES (?, ?, ?, ?, ?, ?, ?, 1)`
    )
      .bind(generateId('avr'), clinicId, d.doctorId, s.dayOfWeek, s.startTime, s.endTime, s.slotDurationMinutes ?? defaultDur)
      .run();
  }

  await writeAuditLog(c.env.DB, {
    clinicId,
    actorUserId: auth.user.id,
    actorRole: auth.roleCode,
    action: 'doctor_weekly_availability_updated',
    entityType: 'doctor_profile',
    entityId: d.doctorId,
    metadata: { sessionCount: d.sessions.length, slotDurationMinutes: defaultDur },
  });

  return c.json({ ok: true, sessionCount: d.sessions.length });
});

// Add custom available date(s) & timings (supports weekends, alternate dates, special clinic hours)
const dateScheduleSchema = z.object({
  doctorId: z.string().min(3),
  dates: z.array(z.string().regex(/^\d{4}-\d{2}-\d{2}$/)).min(1).max(31),
  sessions: z
    .array(
      z.object({
        startTime: z.string().regex(/^\d{2}:\d{2}$/),
        endTime: z.string().regex(/^\d{2}:\d{2}$/),
        slotDurationMinutes: z.coerce.number().int().min(5).max(180).optional(),
      })
    )
    .min(1)
    .max(6),
  note: z.string().max(180).optional().default('Custom doctor availability'),
});

clinicRoutes.post('/api/clinic/availability/date-schedule', async (c) => {
  const ctx = await requireClinicPermission(c, PERMISSIONS.APPOINTMENTS_MANAGE);
  if (ctx instanceof Response) return ctx;
  const { auth, clinicId } = ctx;

  const body = await c.req.json().catch(() => null);
  const parsed = dateScheduleSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Invalid custom date schedule.', details: parsed.error.flatten() }, 400);
  }
  const d = parsed.data;

  if (!canManageDoctorAvailability(auth, d.doctorId)) {
    return c.json({ error: 'You can only manage your own calendar unless you are a clinic manager.' }, 403);
  }

  const doc = await c.env.DB.prepare(
    `SELECT id, slot_duration_minutes FROM doctor_profiles WHERE id = ? AND clinic_id = ? AND is_active = 1`
  )
    .bind(d.doctorId, clinicId)
    .first<{ id: string; slot_duration_minutes: number }>();
  if (!doc) {
    return c.json({ error: 'Doctor not found in your clinic.' }, 404);
  }

  for (const s of d.sessions) {
    if (s.endTime <= s.startTime) {
      return c.json({ error: `End time (${s.endTime}) must be after start time (${s.startTime}).` }, 400);
    }
  }

  const createdIds: string[] = [];
  for (const dateStr of d.dates) {
    // Replace existing custom open sessions on that date for this doctor
    await c.env.DB.prepare(
      `DELETE FROM availability_exceptions WHERE clinic_id = ? AND doctor_id = ? AND exception_date = ? AND is_closed = 0`
    )
      .bind(clinicId, d.doctorId, dateStr)
      .run();

    for (const s of d.sessions) {
      const id = generateId('avx');
      await c.env.DB.prepare(
        `INSERT INTO availability_exceptions (id, clinic_id, doctor_id, exception_date, is_closed, start_time, end_time, slot_duration_minutes, reason)
         VALUES (?, ?, ?, ?, 0, ?, ?, ?, ?)`
      )
        .bind(id, clinicId, d.doctorId, dateStr, s.startTime, s.endTime, s.slotDurationMinutes ?? doc.slot_duration_minutes ?? 20, d.note)
        .run();
      createdIds.push(id);
    }
  }

  await writeAuditLog(c.env.DB, {
    clinicId,
    actorUserId: auth.user.id,
    actorRole: auth.roleCode,
    action: 'doctor_custom_dates_saved',
    entityType: 'doctor_profile',
    entityId: d.doctorId,
    metadata: { dateCount: d.dates.length, sessionCount: d.sessions.length },
  });

  return c.json({ ok: true, ids: createdIds }, 201);
});

// Preview active appointments affected by a proposed emergency unavailability window
clinicRoutes.get('/api/clinic/availability/affected-appointments', async (c) => {
  const ctx = await requireClinicPermission(c, PERMISSIONS.APPOINTMENTS_VIEW);
  if (ctx instanceof Response) return ctx;
  const { clinicId } = ctx;

  const doctorId = c.req.query('doctorId') || '';
  const date = c.req.query('date') || '';
  const startTime = c.req.query('startTime') || '';
  const endTime = c.req.query('endTime') || '';

  if (!doctorId || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    return c.json({ error: 'doctorId and valid date (YYYY-MM-DD) are required.' }, 400);
  }

  const rows =
    startTime && endTime
      ? await c.env.DB.prepare(
          `SELECT a.id, a.appointment_date, a.start_time, a.end_time, a.status, a.reason,
                  p.full_name AS patient_name, p.patient_code, p.phone AS patient_phone
           FROM appointments a
           JOIN patients p ON p.id = a.patient_id AND p.clinic_id = a.clinic_id
           WHERE a.clinic_id = ? AND a.doctor_id = ? AND a.appointment_date = ?
             AND a.status IN ('requested', 'confirmed', 'checked_in')
             AND a.start_time < ? AND a.end_time > ?
           ORDER BY a.start_time ASC`
        )
          .bind(clinicId, doctorId, date, endTime, startTime)
          .all()
      : await c.env.DB.prepare(
          `SELECT a.id, a.appointment_date, a.start_time, a.end_time, a.status, a.reason,
                  p.full_name AS patient_name, p.patient_code, p.phone AS patient_phone
           FROM appointments a
           JOIN patients p ON p.id = a.patient_id AND p.clinic_id = a.clinic_id
           WHERE a.clinic_id = ? AND a.doctor_id = ? AND a.appointment_date = ?
             AND a.status IN ('requested', 'confirmed', 'checked_in')
           ORDER BY a.start_time ASC`
        )
          .bind(clinicId, doctorId, date)
          .all();

  return c.json({ affected: rows.results });
});

// Emergency Unavailability & Optional Bulk Cancellation with Cancellation Note
const emergencyCancelSchema = z.object({
  doctorId: z.string().min(3),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  fullDay: z.boolean().default(true),
  startTime: z.string().regex(/^\d{2}:\d{2}$/).optional(),
  endTime: z.string().regex(/^\d{2}:\d{2}$/).optional(),
  reason: z.string().min(4).max(240),
  cancelAffectedAppointments: z.boolean().default(true),
});

clinicRoutes.post('/api/clinic/availability/emergency-cancel', async (c) => {
  const ctx = await requireClinicPermission(c, PERMISSIONS.APPOINTMENTS_MANAGE);
  if (ctx instanceof Response) return ctx;
  const { auth, clinicId } = ctx;

  const body = await c.req.json().catch(() => null);
  const parsed = emergencyCancelSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Please provide a valid date and cancellation note (min 4 chars).', details: parsed.error.flatten() }, 400);
  }
  const d = parsed.data;

  if (!canManageDoctorAvailability(auth, d.doctorId)) {
    return c.json({ error: 'You can only mark your own emergency leave unless you are a clinic manager.' }, 403);
  }

  if (!d.fullDay && (!d.startTime || !d.endTime || d.endTime <= d.startTime)) {
    return c.json({ error: 'For partial-day unavailability, provide a valid start and end time.' }, 400);
  }

  const doc = await c.env.DB.prepare(
    `SELECT id, display_name FROM doctor_profiles WHERE id = ? AND clinic_id = ? AND is_active = 1`
  )
    .bind(d.doctorId, clinicId)
    .first<{ id: string; display_name: string }>();
  if (!doc) {
    return c.json({ error: 'Doctor not found in your clinic.' }, 404);
  }

  let cancelledAppointments: Array<Record<string, any>> = [];

  if (d.cancelAffectedAppointments) {
    const affectedRes = d.fullDay
      ? await c.env.DB.prepare(
          `SELECT a.id, a.start_time, a.end_time, a.patient_id,
                  p.user_id AS patient_user_id, p.full_name AS patient_name, p.phone AS patient_phone, p.email AS patient_email, p.preferred_language AS patient_language
           FROM appointments a
           JOIN patients p ON p.id = a.patient_id AND p.clinic_id = a.clinic_id
           WHERE a.clinic_id = ? AND a.doctor_id = ? AND a.appointment_date = ?
             AND a.status IN ('requested', 'confirmed', 'checked_in')`
        )
          .bind(clinicId, d.doctorId, d.date)
          .all<Record<string, any>>()
      : await c.env.DB.prepare(
          `SELECT a.id, a.start_time, a.end_time, a.patient_id,
                  p.user_id AS patient_user_id, p.full_name AS patient_name, p.phone AS patient_phone, p.email AS patient_email, p.preferred_language AS patient_language
           FROM appointments a
           JOIN patients p ON p.id = a.patient_id AND p.clinic_id = a.clinic_id
           WHERE a.clinic_id = ? AND a.doctor_id = ? AND a.appointment_date = ?
             AND a.status IN ('requested', 'confirmed', 'checked_in')
             AND a.start_time < ? AND a.end_time > ?`
        )
          .bind(clinicId, d.doctorId, d.date, d.endTime!, d.startTime!)
          .all<Record<string, any>>();

    cancelledAppointments = affectedRes.results;

    for (const appt of cancelledAppointments) {
      await c.env.DB.prepare(
        `UPDATE appointments
         SET status = 'cancelled', cancellation_reason = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
         WHERE id = ? AND clinic_id = ?`
      )
        .bind(d.reason, appt.id, clinicId)
        .run();

      await cancelPendingAppointmentReminders(
        c.env.DB,
        clinicId,
        appt.id,
        `Doctor emergency leave: ${d.reason}`
      );

      const lang = appt.patient_language === 'gu' ? 'gu' : 'en';
      const msgBody =
        lang === 'gu'
          ? `${d.date} ના રોજ ${appt.start_time} વાગ્યે ${doc.display_name} સાથેની તમારી એપોઇન્ટમેન્ટ રદ કરવામાં આવી છે. કારણ: ${d.reason}`
          : `Your appointment on ${d.date} at ${appt.start_time} with ${doc.display_name} has been cancelled. Reason: ${d.reason}`;

      await c.env.DB.prepare(
        `INSERT OR IGNORE INTO notification_jobs
         (id, clinic_id, recipient_user_id, recipient_patient_id, recipient_address, channel, message_type, template_name, language, subject, body, scheduled_for, status, idempotency_key)
         VALUES (?, ?, ?, ?, ?, 'in_app', 'appointment_cancelled', 'appointment_cancelled', ?, ?, ?, strftime('%Y-%m-%dT%H:%M:%fZ','now'), 'pending', ?)`
      )
        .bind(
          generateId('ntf'),
          clinicId,
          appt.patient_user_id ?? null,
          appt.patient_id,
          appt.patient_phone || '',
          lang,
          lang === 'gu' ? 'એપોઇન્ટમેન્ટ રદ સૂચના' : 'Appointment Cancellation Notice',
          msgBody,
          `apt_emerg_cancel_${appt.id}`
        )
        .run();
    }
  }

  const exceptionId = generateId('avx');
  await c.env.DB.prepare(
    `INSERT INTO availability_exceptions (id, clinic_id, doctor_id, exception_date, is_closed, start_time, end_time, reason, emergency_cancelled_count)
     VALUES (?, ?, ?, ?, 1, ?, ?, ?, ?)`
  )
    .bind(
      exceptionId,
      clinicId,
      d.doctorId,
      d.date,
      d.fullDay ? null : d.startTime ?? null,
      d.fullDay ? null : d.endTime ?? null,
      d.reason,
      cancelledAppointments.length
    )
    .run();

  await writeAuditLog(c.env.DB, {
    clinicId,
    actorUserId: auth.user.id,
    actorRole: auth.roleCode,
    action: 'doctor_emergency_cancel',
    entityType: 'availability_exception',
    entityId: exceptionId,
    metadata: {
      doctorId: d.doctorId,
      date: d.date,
      fullDay: d.fullDay,
      cancelledCount: cancelledAppointments.length,
    },
  });

  return c.json(
    {
      ok: true,
      exceptionId,
      cancelledCount: cancelledAppointments.length,
      cancelledAppointments: cancelledAppointments.map((a) => ({
        id: a.id,
        patientName: a.patient_name,
        startTime: a.start_time,
        endTime: a.end_time,
      })),
    },
    201
  );
});

clinicRoutes.delete('/api/clinic/availability/exceptions/:id', async (c) => {
  const ctx = await requireClinicPermission(c, PERMISSIONS.APPOINTMENTS_MANAGE);
  if (ctx instanceof Response) return ctx;
  const { auth, clinicId } = ctx;
  const exId = c.req.param('id');

  const existing = await c.env.DB.prepare(
    `SELECT id, doctor_id FROM availability_exceptions WHERE id = ? AND clinic_id = ?`
  )
    .bind(exId, clinicId)
    .first<{ id: string; doctor_id: string | null }>();

  if (!existing) {
    return c.json({ error: 'Schedule override not found.' }, 404);
  }
  if (!canManageDoctorAvailability(auth, existing.doctor_id)) {
    return c.json({ error: 'Not authorized to remove this schedule override.' }, 403);
  }

  await c.env.DB.prepare(`DELETE FROM availability_exceptions WHERE id = ? AND clinic_id = ?`)
    .bind(exId, clinicId)
    .run();

  return c.json({ ok: true });
});

clinicRoutes.post('/api/clinic/availability/exceptions', async (c) => {
  const ctx = await requireClinicPermission(c, PERMISSIONS.APPOINTMENTS_MANAGE);
  if (ctx instanceof Response) return ctx;
  const { auth, clinicId } = ctx;

  const body = await c.req.json().catch(() => null);
  const schema = z.object({
    doctorId: z.string().nullable().optional(),
    exceptionDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    isClosed: z.boolean().default(true),
    startTime: z.string().optional(),
    endTime: z.string().optional(),
    reason: z.string().max(160).default('Clinic holiday'),
  });
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Invalid exception details.' }, 400);
  }

  if (!canManageDoctorAvailability(auth, parsed.data.doctorId ?? null)) {
    return c.json({ error: 'Not authorized to add this availability exception.' }, 403);
  }

  if (parsed.data.doctorId) {
    const doc = await c.env.DB.prepare(
      `SELECT id FROM doctor_profiles WHERE id = ? AND clinic_id = ?`
    )
      .bind(parsed.data.doctorId, clinicId)
      .first();
    if (!doc) {
      return c.json({ error: 'Doctor not found in your clinic.' }, 404);
    }
  }

  const id = generateId('avx');
  await c.env.DB.prepare(
    `INSERT INTO availability_exceptions (id, clinic_id, doctor_id, exception_date, is_closed, start_time, end_time, reason)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  )
    .bind(
      id,
      clinicId,
      parsed.data.doctorId || null,
      parsed.data.exceptionDate,
      parsed.data.isClosed ? 1 : 0,
      parsed.data.startTime ?? null,
      parsed.data.endTime ?? null,
      parsed.data.reason
    )
    .run();

  return c.json({ id }, 201);
});

// Clinic Operational Reports & Transparent Metric Definitions
clinicRoutes.get('/api/clinic/reports', async (c) => {
  const ctx = await requireClinicPermission(c, PERMISSIONS.REPORTS_VIEW);
  if (ctx instanceof Response) return ctx;
  const { clinicId } = ctx;

  const fromDate = c.req.query('from') || new Date(Date.now() - 30 * 86400_000).toISOString().slice(0, 10);
  const toDate = c.req.query('to') || new Date().toISOString().slice(0, 10);

  const byStatus = await c.env.DB.prepare(
    `SELECT status, COUNT(*) AS count FROM appointments
     WHERE clinic_id = ? AND appointment_date BETWEEN ? AND ?
     GROUP BY status`
  )
    .bind(clinicId, fromDate, toDate)
    .all<{ status: string; count: number }>();

  const byDay = await c.env.DB.prepare(
    `SELECT appointment_date AS date,
            COUNT(*) AS total,
            SUM(CASE WHEN status = 'completed' THEN 1 ELSE 0 END) AS completed,
            SUM(CASE WHEN status = 'cancelled' THEN 1 ELSE 0 END) AS cancelled,
            SUM(CASE WHEN status = 'no_show' THEN 1 ELSE 0 END) AS no_show
     FROM appointments
     WHERE clinic_id = ? AND appointment_date BETWEEN ? AND ?
     GROUP BY appointment_date
     ORDER BY appointment_date ASC`
  )
    .bind(clinicId, fromDate, toDate)
    .all();

  const byDoctor = await c.env.DB.prepare(
    `SELECT d.display_name AS doctor_name,
            COUNT(a.id) AS total_appointments,
            SUM(CASE WHEN a.status = 'completed' THEN 1 ELSE 0 END) AS completed
     FROM doctor_profiles d
     LEFT JOIN appointments a ON a.doctor_id = d.id AND a.clinic_id = d.clinic_id
       AND a.appointment_date BETWEEN ? AND ?
     WHERE d.clinic_id = ?
     GROUP BY d.id`
  )
    .bind(fromDate, toDate, clinicId)
    .all();

  const rxCount = await c.env.DB.prepare(
    `SELECT COUNT(*) AS total,
            SUM(CASE WHEN status = 'finalized' THEN 1 ELSE 0 END) AS finalized
     FROM prescriptions WHERE clinic_id = ? AND date(created_at) BETWEEN ? AND ?`
  )
    .bind(clinicId, fromDate, toDate)
    .first<{ total: number; finalized: number }>();

  const newPatients = await c.env.DB.prepare(
    `SELECT COUNT(*) AS cnt FROM patients WHERE clinic_id = ? AND date(registered_at) BETWEEN ? AND ?`
  )
    .bind(clinicId, fromDate, toDate)
    .first<{ cnt: number }>();

  const notifStats = await c.env.DB.prepare(
    `SELECT status, COUNT(*) AS count FROM notification_jobs
     WHERE clinic_id = ? AND date(created_at) BETWEEN ? AND ?
     GROUP BY status`
  )
    .bind(clinicId, fromDate, toDate)
    .all<{ status: string; count: number }>();

  const totalAppts = byStatus.results.reduce((s, r) => s + r.count, 0);
  const completedCount = byStatus.results.find((r) => r.status === 'completed')?.count ?? 0;
  const cancelledCount = byStatus.results.find((r) => r.status === 'cancelled')?.count ?? 0;
  const noShowCount = byStatus.results.find((r) => r.status === 'no_show')?.count ?? 0;

  return c.json({
    range: { from: fromDate, to: toDate },
    summary: {
      totalAppointments: totalAppts,
      completedAppointments: completedCount,
      cancelledAppointments: cancelledCount,
      noShowAppointments: noShowCount,
      noShowRatePercent: totalAppts > 0 ? Number(((noShowCount / totalAppts) * 100).toFixed(1)) : 0,
      completionRatePercent: totalAppts > 0 ? Number(((completedCount / totalAppts) * 100).toFixed(1)) : 0,
      newPatients: newPatients?.cnt ?? 0,
      prescriptionsTotal: rxCount?.total ?? 0,
      prescriptionsFinalized: rxCount?.finalized ?? 0,
    },
    metricDefinitions: {
      noShowRatePercent: 'Calculated as (no_show appointments / total appointments in selected date range) × 100.',
      completionRatePercent: 'Calculated as (completed appointments / total appointments in selected date range) × 100.',
      prescriptionsFinalized: 'Count of clinician-signed finalized prescriptions created within the date range.',
    },
    byStatus: byStatus.results,
    byDay: byDay.results,
    byDoctor: byDoctor.results,
    notificationsByStatus: notifStats.results,
  });
});

// Detailed Doctor Consultation Count & Patient Visit Report (Any From–To Date Range or All Time — No 3/6 Month Cap)
clinicRoutes.get('/api/clinic/reports/doctor-consultations', async (c) => {
  const ctx = await requireClinicPermission(c, PERMISSIONS.REPORTS_VIEW);
  if (ctx instanceof Response) return ctx;
  const { auth, clinicId } = ctx;

  const allTime = c.req.query('allTime') === '1';
  const rawFrom = c.req.query('from') || '';
  const rawTo = c.req.query('to') || '';
  const fromDate = allTime ? '' : rawFrom || new Date().toISOString().slice(0, 10);
  const toDate = allTime ? '' : rawTo || fromDate;
  const doctorId = c.req.query('doctorId') || '';
  const statusFilter = c.req.query('status') || '';
  const canSeeClinical = auth.permissions.has(PERMISSIONS.PATIENTS_CLINICAL_VIEW);

  const doctors = await c.env.DB.prepare(
    `SELECT id, display_name, qualifications, specialization FROM doctor_profiles WHERE clinic_id = ? AND is_active = 1 ORDER BY display_name ASC`
  )
    .bind(clinicId)
    .all();

  const clauses = [`a.clinic_id = ?`];
  const params: unknown[] = [clinicId];
  if (fromDate && toDate) {
    clauses.push(`a.appointment_date BETWEEN ? AND ?`);
    params.push(fromDate, toDate);
  } else if (fromDate) {
    clauses.push(`a.appointment_date >= ?`);
    params.push(fromDate);
  } else if (toDate) {
    clauses.push(`a.appointment_date <= ?`);
    params.push(toDate);
  }
  if (doctorId) {
    clauses.push(`a.doctor_id = ?`);
    params.push(doctorId);
  }
  if (statusFilter === 'consulted') {
    clauses.push(`a.status IN ('completed', 'in_consultation')`);
  } else if (['requested', 'confirmed', 'checked_in', 'in_consultation', 'completed', 'cancelled', 'no_show'].includes(statusFilter)) {
    clauses.push(`a.status = ?`);
    params.push(statusFilter);
  }
  const whereSql = clauses.join(' AND ');

  const byDoctorAndDate = await c.env.DB.prepare(
    `SELECT a.doctor_id,
            d.display_name AS doctor_name,
            d.qualifications AS doctor_qualifications,
            a.appointment_date AS date,
            COUNT(*) AS total_booked,
            SUM(CASE WHEN a.status IN ('completed', 'in_consultation') THEN 1 ELSE 0 END) AS consulted_count,
            SUM(CASE WHEN a.status = 'completed' THEN 1 ELSE 0 END) AS completed_count,
            SUM(CASE WHEN a.status = 'cancelled' THEN 1 ELSE 0 END) AS cancelled_count,
            SUM(CASE WHEN a.status = 'no_show' THEN 1 ELSE 0 END) AS no_show_count,
            MIN(a.start_time) AS first_slot_time,
            MAX(a.end_time) AS last_slot_time
     FROM appointments a
     JOIN doctor_profiles d ON d.id = a.doctor_id AND d.clinic_id = a.clinic_id
     WHERE ${whereSql}
     GROUP BY a.doctor_id, a.appointment_date
     ORDER BY a.appointment_date DESC, d.display_name ASC`
  )
    .bind(...params)
    .all<Record<string, any>>();

  const detailed = await c.env.DB.prepare(
    `SELECT a.id, a.appointment_date, a.start_time, a.end_time, a.status, a.visit_type, a.queue_number,
            a.reason, a.cancellation_reason,
            d.id AS doctor_id, d.display_name AS doctor_name, d.qualifications AS doctor_qualifications,
            p.id AS patient_id, p.patient_code, p.full_name AS patient_name, p.phone AS patient_phone,
            ${canSeeClinical ? 'e.chief_complaint, e.clinical_assessment, e.status AS encounter_status' : "'' AS chief_complaint, '' AS clinical_assessment, '' AS encounter_status"}
     FROM appointments a
     JOIN doctor_profiles d ON d.id = a.doctor_id AND d.clinic_id = a.clinic_id
     JOIN patients p ON p.id = a.patient_id AND p.clinic_id = a.clinic_id
     ${canSeeClinical ? 'LEFT JOIN encounters e ON e.appointment_id = a.id AND e.clinic_id = a.clinic_id' : ''}
     WHERE ${whereSql}
     ORDER BY a.appointment_date DESC, a.start_time ASC`
  )
    .bind(...params)
    .all<Record<string, any>>();

  const rows = detailed.results;
  const consultedRows = rows.filter((r) => r.status === 'completed' || r.status === 'in_consultation');
  const uniquePatients = new Set(consultedRows.map((r) => r.patient_id)).size;

  return c.json({
    range: { from: fromDate || null, to: toDate || null, allTime, doctorId: doctorId || null, status: statusFilter || 'all' },
    doctors: doctors.results,
    summary: {
      totalScheduled: rows.length,
      totalConsulted: consultedRows.length,
      completedCount: rows.filter((r) => r.status === 'completed').length,
      cancelledCount: rows.filter((r) => r.status === 'cancelled').length,
      noShowCount: rows.filter((r) => r.status === 'no_show').length,
      uniquePatientsConsulted: uniquePatients,
      activeDays: byDoctorAndDate.results.length,
    },
    byDoctorAndDate: byDoctorAndDate.results,
    detailedConsultations: rows,
  });
});

// Clinic Data Export (Portability & Authorized Backup for Clinic Owner)
clinicRoutes.get('/api/clinic/export', async (c) => {
  const ctx = await requireClinicPermission(c, PERMISSIONS.DATA_EXPORT, { clinicalData: true });
  if (ctx instanceof Response) return ctx;
  const { auth, clinicId } = ctx;

  const ent = await checkClinicEntitlement(c.env.DB, clinicId, 'data_export');
  if (!ent.allowed) {
    return c.json({ error: ent.reason }, 403);
  }

  const [clinic, patients, appointments, encounters, prescriptions] = await Promise.all([
    c.env.DB.prepare(`SELECT id, slug, name, city, state, timezone, default_language FROM clinics WHERE id = ?`)
      .bind(clinicId)
      .first(),
    c.env.DB.prepare(`SELECT * FROM patients WHERE clinic_id = ?`).bind(clinicId).all(),
    c.env.DB.prepare(`SELECT * FROM appointments WHERE clinic_id = ?`).bind(clinicId).all(),
    c.env.DB.prepare(`SELECT * FROM encounters WHERE clinic_id = ?`).bind(clinicId).all(),
    c.env.DB.prepare(`SELECT * FROM prescriptions WHERE clinic_id = ?`).bind(clinicId).all(),
  ]);

  await writeAuditLog(c.env.DB, {
    clinicId,
    actorUserId: auth.user.id,
    actorRole: auth.roleCode,
    action: 'clinic_data_exported',
    entityType: 'clinic',
    entityId: clinicId,
    metadata: {
      patientCount: patients.results.length,
      appointmentCount: appointments.results.length,
    },
  });

  return c.json({
    exportedAt: new Date().toISOString(),
    clinic,
    patients: patients.results,
    appointments: appointments.results,
    encounters: encounters.results,
    prescriptions: prescriptions.results,
  });
});

// Clinic Audit Logs
clinicRoutes.get('/api/clinic/audit-logs', async (c) => {
  const ctx = await requireClinicPermission(c, PERMISSIONS.CLINIC_AUDIT_VIEW);
  if (ctx instanceof Response) return ctx;
  const { clinicId } = ctx;

  const logs = await c.env.DB.prepare(
    `SELECT a.*, u.full_name AS actor_name, u.email AS actor_email
     FROM audit_logs a
     LEFT JOIN users u ON u.id = a.actor_user_id
     WHERE a.clinic_id = ?
     ORDER BY a.created_at DESC
     LIMIT 100`
  )
    .bind(clinicId)
    .all();

  return c.json({ logs: logs.results });
});

// Clinic Subscription, Billing & Support Grants
clinicRoutes.get('/api/clinic/subscription', async (c) => {
  const ctx = await requireClinicPermission(c, PERMISSIONS.BILLING_MANAGE);
  if (ctx instanceof Response) return ctx;
  const { clinicId } = ctx;

  const sub = await c.env.DB.prepare(
    `SELECT ts.*, sp.code AS plan_code, sp.name AS plan_name, sp.price_monthly, sp.price_yearly, sp.currency
     FROM tenant_subscriptions ts
     JOIN subscription_plans sp ON sp.id = ts.plan_id
     WHERE ts.clinic_id = ?`
  )
    .bind(clinicId)
    .first<{ plan_id: string } & Record<string, unknown>>();

  const entitlements = sub
    ? await c.env.DB.prepare(`SELECT feature_key, limit_value, is_enabled FROM plan_entitlements WHERE plan_id = ?`)
        .bind(sub.plan_id)
        .all()
    : { results: [] };

  const usage = await c.env.DB.prepare(
    `SELECT metric_key, period_ym, quantity FROM usage_records WHERE clinic_id = ? ORDER BY period_ym DESC LIMIT 20`
  )
    .bind(clinicId)
    .all();

  const invoices = await c.env.DB.prepare(
    `SELECT * FROM invoices WHERE clinic_id = ? ORDER BY issued_at DESC LIMIT 20`
  )
    .bind(clinicId)
    .all();

  const grants = await c.env.DB.prepare(
    `SELECT sg.*, u.email AS granted_to_email
     FROM support_access_grants sg
     JOIN users u ON u.id = sg.granted_to_user_id
     WHERE sg.clinic_id = ?
     ORDER BY sg.created_at DESC LIMIT 20`
  )
    .bind(clinicId)
    .all();

  const plans = await c.env.DB.prepare(
    `SELECT id, code, name, target_audience, price_monthly, price_yearly, currency FROM subscription_plans WHERE is_active = 1 ORDER BY sort_order ASC`
  ).all();

  return c.json({
    subscription: sub,
    entitlements: entitlements.results,
    usage: usage.results,
    invoices: invoices.results,
    supportGrants: grants.results,
    availablePlans: plans.results,
    paymentModeNotice:
      'Subscription billing is operating in manually managed / test mode (no live card gateway connected). No live charges are made.',
  });
});

clinicRoutes.post('/api/clinic/subscription/change-plan', async (c) => {
  const ctx = await requireClinicPermission(c, PERMISSIONS.BILLING_MANAGE);
  if (ctx instanceof Response) return ctx;
  const { auth, clinicId } = ctx;

  const body = (await c.req.json().catch(() => null)) as Record<string, any> | null;
  const planCode = String(body?.planCode ?? '');
  const billingInterval = body?.billingInterval === 'yearly' ? 'yearly' : 'monthly';

  const plan = await c.env.DB.prepare(
    `SELECT id, name, price_monthly, price_yearly, currency FROM subscription_plans WHERE code = ? AND is_active = 1`
  )
    .bind(planCode)
    .first<{ id: string; name: string; price_monthly: number; price_yearly: number; currency: string }>();

  if (!plan) {
    return c.json({ error: 'Selected plan not found.' }, 404);
  }

  const sub = await c.env.DB.prepare(`SELECT id FROM tenant_subscriptions WHERE clinic_id = ?`)
    .bind(clinicId)
    .first<{ id: string }>();

  if (!sub) {
    return c.json({ error: 'No subscription record found.' }, 404);
  }

  await c.env.DB.prepare(
    `UPDATE tenant_subscriptions
     SET plan_id = ?, billing_interval = ?, status = 'active', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
     WHERE clinic_id = ?`
  )
    .bind(plan.id, billingInterval, clinicId)
    .run();

  const invId = generateId('inv');
  const amount = billingInterval === 'yearly' ? plan.price_yearly : plan.price_monthly;
  const nowIso = new Date().toISOString();
  await c.env.DB.prepare(
    `INSERT INTO invoices (id, clinic_id, subscription_id, invoice_number, amount, currency, status, issued_at, due_at, notes)
     VALUES (?, ?, ?, ?, ?, ?, 'open', ?, ?, 'Manual / test subscription mode — offline settlement pending')`
  )
    .bind(invId, clinicId, sub.id, `INV-${Date.now().toString().slice(-6)}`, amount, plan.currency, nowIso, nowIso)
    .run();

  await writeAuditLog(c.env.DB, {
    clinicId,
    actorUserId: auth.user.id,
    actorRole: auth.roleCode,
    action: 'subscription_plan_changed',
    entityType: 'tenant_subscription',
    entityId: sub.id,
    metadata: { planCode, billingInterval, mode: 'manual_test' },
  });

  return c.json({ ok: true, planName: plan.name, invoiceId: invId, paymentMode: 'manual_test' });
});

// Explicit time-limited Support Access Grant created by Clinic Owner
clinicRoutes.post('/api/clinic/support-grants', async (c) => {
  const ctx = await requireClinicPermission(c, PERMISSIONS.CLINIC_SETTINGS_MANAGE);
  if (ctx instanceof Response) return ctx;
  const { auth, clinicId } = ctx;

  const body = (await c.req.json().catch(() => null)) as Record<string, any> | null;
  const purpose = String(body?.purpose ?? '').trim();
  const hours = Math.min(72, Math.max(1, Number(body?.hours ?? 24)));
  if (purpose.length < 6) {
    return c.json({ error: 'Please specify a clear purpose for granting temporary support access.' }, 400);
  }

  const superAdmin = await c.env.DB.prepare(
    `SELECT id FROM users WHERE is_platform_super_admin = 1 LIMIT 1`
  ).first<{ id: string }>();

  if (!superAdmin) {
    return c.json({ error: 'No platform administrator account found.' }, 404);
  }

  const id = generateId('sgr');
  const expiresAt = new Date(Date.now() + hours * 3600_000).toISOString();
  await c.env.DB.prepare(
    `INSERT INTO support_access_grants (id, clinic_id, granted_to_user_id, granted_by_user_id, purpose, scope, expires_at)
     VALUES (?, ?, ?, ?, ?, 'read_clinical_support', ?)`
  )
    .bind(id, clinicId, superAdmin.id, auth.user.id, purpose, expiresAt)
    .run();

  await writeAuditLog(c.env.DB, {
    clinicId,
    actorUserId: auth.user.id,
    actorRole: auth.roleCode,
    action: 'support_access_granted',
    entityType: 'support_access_grant',
    entityId: id,
    metadata: { hours, expiresAt },
  });

  return c.json({ id, expiresAt }, 201);
});

export default clinicRoutes;
