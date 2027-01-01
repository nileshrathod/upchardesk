import { Hono } from 'hono';
import { z } from 'zod';
import type { D1Database, WorkerEnv } from '../types.ts';
import type { AppVariables } from '../middleware/auth.ts';
import { generateBookingReference, generateId } from '../lib/crypto.ts';
import { writeAuditLog } from '../lib/audit.ts';
import { formatIndianPhoneDisplay, normalizeIndianPhone } from '../lib/phone.ts';
import { incrementUsageMetric } from '../lib/entitlements.ts';
import { computeAvailableSlots, computeDoctorMonthCalendar } from './appointments.ts';
import {
  getClinicWhatsAppAccount,
  queueAppointmentWhatsAppMessage,
  sanitizeWhatsAppAccountForClient,
  scheduleAppointmentReminderJob,
} from '../lib/whatsapp.ts';

const publicBookingRoutes = new Hono<{ Bindings: WorkerEnv; Variables: AppVariables }>();

const PUBLIC_ID_REGEX = /^[a-z0-9][a-z0-9-]{4,60}$/i;
const RATE_LIMIT_WINDOW_MS = 15 * 60_000;
const RATE_LIMIT_MAX_REQUESTS = 20;
const RATE_LIMIT_MAX_PER_PHONE = 8;
const RATE_LIMIT_MAX_PUBLIC_READS = 120;

interface ResolvedPublicClinic {
  id: string;
  public_booking_id: string;
  public_booking_active: number;
  booking_confirmation_mode: 'auto_confirm' | 'manual_approval';
  public_booking_instructions: string;
  clinic_code: string;
  name: string;
  city: string;
  state: string;
  address: string;
  phone: string;
  timezone: string;
  default_language: 'en' | 'gu';
  status: string;
  primary_color: string;
  secondary_color: string;
  logo_url: string;
  dark_logo_url: string;
  theme_config_json: string;
  patient_self_booking_enabled: number;
  appointment_duration_minutes: number;
  reminder_enabled: number;
  reminder_hours_before: number;
  date_format?: string;
}

async function resolvePublicBookingClinic(
  db: D1Database,
  rawPublicId: string
): Promise<
  | { state: 'ok'; clinic: ResolvedPublicClinic }
  | { state: 'retired' }
  | { state: 'disabled'; clinicName: string; clinicPhone: string }
  | { state: 'not_found' }
> {
  const publicId = rawPublicId.trim().toLowerCase();
  if (!PUBLIC_ID_REGEX.test(publicId)) {
    return { state: 'not_found' };
  }

  const clinic = await db
    .prepare(
      `SELECT c.id, c.public_booking_id, c.public_booking_active, c.booking_confirmation_mode,
              c.public_booking_instructions, c.clinic_code, c.name, c.city, c.state, c.address,
              c.phone, c.timezone, c.default_language, c.status,
              cs.primary_color, cs.secondary_color, cs.logo_url, cs.dark_logo_url,
              cs.theme_config_json, cs.patient_self_booking_enabled, cs.appointment_duration_minutes,
              cs.reminder_enabled, cs.reminder_hours_before, cs.date_format
       FROM clinics c
       LEFT JOIN clinic_settings cs ON cs.clinic_id = c.id
       WHERE LOWER(c.public_booking_id) = ? AND c.deleted_at IS NULL`
    )
    .bind(publicId)
    .first<ResolvedPublicClinic>();

  if (!clinic) {
    const retired = await db
      .prepare(`SELECT id FROM clinic_booking_id_history WHERE LOWER(retired_public_booking_id) = ?`)
      .bind(publicId)
      .first<{ id: string }>();
    if (retired) {
      return { state: 'retired' };
    }
    return { state: 'not_found' };
  }

  if (
    clinic.status !== 'active' ||
    clinic.public_booking_active !== 1 ||
    clinic.patient_self_booking_enabled === 0
  ) {
    return {
      state: 'disabled',
      clinicName: clinic.name,
      clinicPhone: formatIndianPhoneDisplay(clinic.phone),
    };
  }

  return { state: 'ok', clinic };
}

async function checkPublicRateLimit(
  db: D1Database,
  bucketKey: string,
  maxRequests = RATE_LIMIT_MAX_REQUESTS
): Promise<boolean> {
  const now = Date.now();
  const row = await db
    .prepare(`SELECT window_start_ms, request_count FROM public_booking_rate_limits WHERE bucket_key = ?`)
    .bind(bucketKey)
    .first<{ window_start_ms: number; request_count: number }>();

  if (!row || now - Number(row.window_start_ms) > RATE_LIMIT_WINDOW_MS) {
    await db
      .prepare(
        `INSERT INTO public_booking_rate_limits (bucket_key, window_start_ms, request_count, updated_at)
         VALUES (?, ?, 1, strftime('%Y-%m-%dT%H:%M:%fZ','now'))
         ON CONFLICT(bucket_key) DO UPDATE SET window_start_ms = excluded.window_start_ms, request_count = 1, updated_at = excluded.updated_at`
      )
      .bind(bucketKey, now)
      .run();
    return true;
  }

  if (Number(row.request_count) >= maxRequests) {
    return false;
  }

  await db
    .prepare(
      `UPDATE public_booking_rate_limits SET request_count = request_count + 1, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE bucket_key = ?`
    )
    .bind(bucketKey)
    .run();
  return true;
}

function normalizePhoneWithCountry(phoneInput: string, countryCode = '+91'): { normalized: string; display: string } | null {
  const raw = String(phoneInput ?? '').trim();
  const ccDigits = String(countryCode || '+91').replace(/\D/g, '') || '91';
  if (ccDigits === '91') {
    const norm = normalizeIndianPhone(raw);
    if (!norm) return null;
    return { normalized: norm, display: formatIndianPhoneDisplay(norm) };
  }
  const digits = raw.replace(/\D/g, '');
  if (digits.length < 7 || digits.length > 15) return null;
  const normalized = digits.startsWith(ccDigits) ? `+${digits}` : `+${ccDigits}${digits}`;
  return { normalized, display: digits };
}

// 1. Clinic-specific public booking landing page metadata (NEVER exposes internal clinic.id or other clinics)
publicBookingRoutes.get('/api/public/book/:publicId', async (c) => {
  const resolved = await resolvePublicBookingClinic(c.env.DB, c.req.param('publicId') || '');

  if (resolved.state === 'retired') {
    return c.json(
      {
        code: 'QR_REGENERATED',
        error: 'This QR code or booking link is no longer active because the clinic updated its booking link. Please scan the latest QR code at the clinic or call reception.',
      },
      410
    );
  }
  if (resolved.state === 'not_found') {
    return c.json(
      {
        code: 'NOT_FOUND',
        error: 'Clinic booking page not found. Please check the QR code and try again.',
      },
      404
    );
  }
  if (resolved.state === 'disabled') {
    return c.json(
      {
        code: 'BOOKING_DISABLED',
        clinicName: resolved.clinicName,
        clinicPhone: resolved.clinicPhone,
        error: `Online appointment booking is currently paused for ${resolved.clinicName}. Please contact the clinic directly to schedule your visit.`,
      },
      403
    );
  }

  const { clinic } = resolved;

  const clientIp =
    c.req.header('cf-connecting-ip') ||
    c.req.header('x-forwarded-for')?.split(',')[0]?.trim() ||
    'local';
  const readAllowed = await checkPublicRateLimit(
    c.env.DB,
    `pub_read:${clinic.id}:${clientIp}`,
    RATE_LIMIT_MAX_PUBLIC_READS
  );
  if (!readAllowed) {
    return c.json({ error: 'Too many requests. Please wait a moment and try again.' }, 429);
  }

  const [doctorsRes, waAcct] = await Promise.all([
    c.env.DB.prepare(
      `SELECT id, display_name, qualifications, specialization, consultation_fee_inr, slot_duration_minutes
       FROM doctor_profiles
       WHERE clinic_id = ? AND is_active = 1
       ORDER BY created_at ASC`
    )
      .bind(clinic.id)
      .all<Record<string, unknown>>(),
    getClinicWhatsAppAccount(c.env.DB, clinic.id),
  ]);

  const waSafe = sanitizeWhatsAppAccountForClient(waAcct);
  const clinicPhone = formatIndianPhoneDisplay(clinic.phone);
  const manualWhatsappDigits = waSafe.displayPhoneNumber
    ? waSafe.displayPhoneNumber.replace(/\D/g, '')
    : clinicPhone.length === 10
      ? `91${clinicPhone}`
      : '';

  return c.json({
    clinic: {
      publicBookingId: clinic.public_booking_id,
      name: clinic.name,
      city: clinic.city,
      state: clinic.state,
      address: clinic.address,
      phone: clinicPhone,
      timezone: clinic.timezone || 'Asia/Kolkata',
      defaultLanguage: clinic.default_language || 'en',
      dateFormat: clinic.date_format || 'DD/MM/YYYY',
      supportedLanguages: ['en', 'gu'],
      bookingConfirmationMode: clinic.booking_confirmation_mode || 'auto_confirm',
      bookingInstructions:
        clinic.public_booking_instructions ||
        'Select your preferred doctor, date, and available slot below. No login or app installation required.',
      branding: {
        primaryColor: clinic.primary_color || '#0B2C66',
        secondaryColor: clinic.secondary_color || '#0C8CE9',
        logoUrl: clinic.logo_url || '',
        darkLogoUrl: clinic.dark_logo_url || '',
        themeConfigJson: clinic.theme_config_json || '{}',
      },
      whatsapp: {
        automatedAvailable: waSafe.isConnected,
        mode: waSafe.mode,
        displayPhoneNumber: waSafe.displayPhoneNumber || '',
        manualClickToChatUrl: manualWhatsappDigits
          ? `https://wa.me/${manualWhatsappDigits}?text=${encodeURIComponent(`Hello ${clinic.name}, I would like help with an appointment.`)}`
          : '',
      },
    },
    doctors: doctorsRes.results,
    formTokenIssuedAt: Date.now(),
  });
});

// 2. Clinic-isolated monthly availability calendar for public QR booking
publicBookingRoutes.get('/api/public/book/:publicId/calendar', async (c) => {
  const resolved = await resolvePublicBookingClinic(c.env.DB, c.req.param('publicId') || '');
  if (resolved.state !== 'ok') {
    return c.json({ error: 'Clinic public booking is unavailable.' }, resolved.state === 'retired' ? 410 : 404);
  }
  const { clinic } = resolved;

  const doctorId = c.req.query('doctorId') || '';
  const month = c.req.query('month') || new Date().toISOString().slice(0, 7);
  if (!doctorId || !/^\d{4}-\d{2}$/.test(month)) {
    return c.json({ error: 'Valid doctorId and month (YYYY-MM) are required.' }, 400);
  }

  // Strictly enforce doctor belongs to THIS clinic
  const doctor = await c.env.DB.prepare(
    `SELECT id FROM doctor_profiles WHERE id = ? AND clinic_id = ? AND is_active = 1`
  )
    .bind(doctorId, clinic.id)
    .first();
  if (!doctor) {
    return c.json({ error: 'Selected doctor does not belong to this clinic.' }, 404);
  }

  const days = await computeDoctorMonthCalendar(c.env.DB, clinic.id, doctorId, month);
  return c.json({ month, doctorId, days });
});

// 3. Clinic-isolated available slots for a date & doctor
publicBookingRoutes.get('/api/public/book/:publicId/slots', async (c) => {
  const resolved = await resolvePublicBookingClinic(c.env.DB, c.req.param('publicId') || '');
  if (resolved.state !== 'ok') {
    return c.json({ error: 'Clinic public booking is unavailable.' }, resolved.state === 'retired' ? 410 : 404);
  }
  const { clinic } = resolved;

  const doctorId = c.req.query('doctorId') || '';
  const date = c.req.query('date') || new Date().toISOString().slice(0, 10);
  if (!doctorId || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    return c.json({ error: 'Valid doctorId and date (YYYY-MM-DD) are required.' }, 400);
  }

  const doctor = await c.env.DB.prepare(
    `SELECT id FROM doctor_profiles WHERE id = ? AND clinic_id = ? AND is_active = 1`
  )
    .bind(doctorId, clinic.id)
    .first();
  if (!doctor) {
    return c.json({ error: 'Selected doctor does not belong to this clinic.' }, 404);
  }

  const result = await computeAvailableSlots(c.env.DB, clinic.id, doctorId, date);
  return c.json(result);
});

const publicBookSchema = z.object({
  fullName: z.string().trim().min(2, 'Please enter patient full name').max(120),
  countryCode: z.literal('+91').default('+91'),
  phone: z.string().trim().min(10).max(20),
  doctorId: z.string().min(3),
  appointmentDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  startTime: z.string().regex(/^\d{2}:\d{2}$/),
  reason: z.string().trim().max(180).optional().default(''),
  bookedOnBehalf: z.boolean().optional().default(false),
  bookedByName: z.string().trim().max(100).optional().default(''),
  bookedByRelation: z.string().trim().max(60).optional().default(''),
  preferredLanguage: z.enum(['en', 'gu']).optional(),
  whatsappConsent: z.boolean().default(false),
  idempotencyKey: z.string().trim().max(120).optional(),
  // Anti-bot honeypot field (must remain empty)
  website: z.string().max(100).optional().default(''),
});

// 4. Submit public QR appointment booking (strictly clinic-isolated, atomic, idempotent, no login required)
publicBookingRoutes.post('/api/public/book/:publicId/appointments', async (c) => {
  const rawPublicId = c.req.param('publicId') || '';
  const resolved = await resolvePublicBookingClinic(c.env.DB, rawPublicId);
  if (resolved.state === 'retired') {
    return c.json(
      { code: 'QR_REGENERATED', error: 'This booking QR code has been replaced. Please scan the clinic’s updated QR code.' },
      410
    );
  }
  if (resolved.state === 'disabled') {
    return c.json(
      {
        code: 'BOOKING_DISABLED',
        clinicPhone: resolved.clinicPhone,
        error: `Online booking is paused for ${resolved.clinicName}. Please call ${resolved.clinicPhone || 'the clinic'}.`,
      },
      403
    );
  }
  if (resolved.state !== 'ok') {
    return c.json({ error: 'Clinic booking page not found.' }, 404);
  }
  const { clinic } = resolved;

  // Rate limiting per client IP + clinic
  const clientIp =
    c.req.header('cf-connecting-ip') ||
    c.req.header('x-forwarded-for')?.split(',')[0]?.trim() ||
    'local';
  const rateAllowed = await checkPublicRateLimit(c.env.DB, `pub_book:${clinic.id}:${clientIp}`);
  if (!rateAllowed) {
    return c.json(
      {
        error: 'Too many booking attempts from this connection. Please wait a few minutes or call the clinic directly.',
        clinicPhone: formatIndianPhoneDisplay(clinic.phone),
      },
      429
    );
  }

  const body = await c.req.json().catch(() => null);
  const parsed = publicBookSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Please check your booking details and try again.', details: parsed.error.flatten() }, 400);
  }
  const d = parsed.data;

  // Anti-bot honeypot check
  if (d.website && d.website.trim().length > 0) {
    return c.json({ error: 'Booking request rejected.' }, 400);
  }

  const normalizedPhoneObj = normalizePhoneWithCountry(d.phone, d.countryCode);
  if (!normalizedPhoneObj) {
    return c.json({ error: 'Please enter a valid mobile number (10 digits for India +91).' }, 400);
  }

  // Secondary per-phone rate limit to mitigate IP-rotating booking spam for a clinic
  const phoneRateAllowed = await checkPublicRateLimit(
    c.env.DB,
    `pub_phone:${clinic.id}:${normalizedPhoneObj.normalized}`,
    RATE_LIMIT_MAX_PER_PHONE
  );
  if (!phoneRateAllowed) {
    return c.json(
      {
        error: 'Too many booking attempts for this mobile number. Please wait a few minutes or call the clinic directly.',
        clinicPhone: formatIndianPhoneDisplay(clinic.phone),
      },
      429
    );
  }

  // Strictly derive clinic from publicId and verify doctor belongs to THIS clinic
  const doctor = await c.env.DB.prepare(
    `SELECT id, display_name, qualifications, slot_duration_minutes
     FROM doctor_profiles
     WHERE id = ? AND clinic_id = ? AND is_active = 1`
  )
    .bind(d.doctorId, clinic.id)
    .first<{ id: string; display_name: string; qualifications: string; slot_duration_minutes: number }>();

  if (!doctor) {
    return c.json({ error: 'Selected doctor is not available at this clinic.' }, 404);
  }

  // Idempotency check (Header takes precedence or body idempotencyKey)
  const idempotencyKey = (c.req.header('idempotency-key') || d.idempotencyKey || '').trim().slice(0, 120);
  if (idempotencyKey) {
    const existingAppt = await c.env.DB.prepare(
      `SELECT a.id, a.booking_reference, a.status, a.appointment_date, a.start_time, a.end_time, a.queue_number,
              d.display_name AS doctor_name
       FROM appointments a
       JOIN doctor_profiles d ON d.id = a.doctor_id AND d.clinic_id = a.clinic_id
       WHERE a.clinic_id = ? AND a.public_idempotency_key = ?`
    )
      .bind(clinic.id, idempotencyKey)
      .first<Record<string, any>>();

    if (existingAppt) {
      return c.json(
        {
          id: existingAppt.id,
          deduplicated: true,
          bookingReference: existingAppt.booking_reference,
          status: existingAppt.status,
          bookingStateLabel:
            existingAppt.status === 'confirmed'
              ? 'Appointment Confirmed'
              : existingAppt.status === 'requested'
                ? 'Pending Clinic Approval'
                : existingAppt.status,
          appointmentDate: existingAppt.appointment_date,
          startTime: existingAppt.start_time,
          endTime: existingAppt.end_time,
          queueNumber: existingAppt.queue_number,
          doctorName: existingAppt.doctor_name,
          clinicName: clinic.name,
          clinicAddress: clinic.address,
          clinicPhone: formatIndianPhoneDisplay(clinic.phone),
        },
        200
      );
    }
  }

  // Re-verify live doctor availability and slot capacity on the server
  const availability = await computeAvailableSlots(c.env.DB, clinic.id, doctor.id, d.appointmentDate);
  const targetSlot = availability.slots.find((s) => s.startTime === d.startTime);
  if (!targetSlot) {
    return c.json(
      {
        error:
          availability.closedReason ||
          'This time slot is outside the doctor’s scheduled availability. Please pick an available slot.',
      },
      409
    );
  }
  if (!targetSlot.available) {
    return c.json(
      {
        error: 'This appointment slot has just been booked by another patient. Please select another available slot.',
      },
      409
    );
  }

  // Find or create patient strictly inside THIS clinic
  // Match by clinic_id + phone_normalized + case-insensitive name so family members booking with the same phone get their own patient row
  let patient = await c.env.DB.prepare(
    `SELECT id, full_name, phone, preferred_language
     FROM patients
     WHERE clinic_id = ? AND phone_normalized = ? AND LOWER(TRIM(full_name)) = LOWER(TRIM(?))
     LIMIT 1`
  )
    .bind(clinic.id, normalizedPhoneObj.normalized, d.fullName)
    .first<{ id: string; full_name: string; phone: string; preferred_language: 'en' | 'gu' }>();

  const lang: 'en' | 'gu' = d.preferredLanguage || clinic.default_language || 'en';
  if (!patient) {
    const patientId = generateId('pat');
    const patientCode = `QR-${Date.now().toString(36).toUpperCase().slice(-5)}${Math.floor(Math.random() * 90 + 10)}`;
    await c.env.DB.prepare(
      `INSERT INTO patients
       (id, clinic_id, patient_code, full_name, phone, phone_normalized, preferred_language, assigned_doctor_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    )
      .bind(
        patientId,
        clinic.id,
        patientCode,
        d.fullName,
        normalizedPhoneObj.display,
        normalizedPhoneObj.normalized,
        lang,
        doctor.id
      )
      .run();
    patient = {
      id: patientId,
      full_name: d.fullName,
      phone: normalizedPhoneObj.display,
      preferred_language: lang,
    };
  }

  // Duplicate active booking check for same patient + doctor + date + startTime
  const dupActive = await c.env.DB.prepare(
    `SELECT id, booking_reference FROM appointments
     WHERE clinic_id = ? AND patient_id = ? AND doctor_id = ? AND appointment_date = ? AND start_time = ?
       AND status NOT IN ('cancelled', 'no_show')
     LIMIT 1`
  )
    .bind(clinic.id, patient.id, doctor.id, d.appointmentDate, d.startTime)
    .first<{ id: string; booking_reference: string }>();

  if (dupActive) {
    return c.json(
      {
        error: `An appointment is already booked for this slot (Reference: ${dupActive.booking_reference}).`,
        bookingReference: dupActive.booking_reference,
      },
      409
    );
  }

  // Record explicit patient consents (NEVER assume WhatsApp consent without explicit opt-in)
  const nowIso = new Date().toISOString();
  await c.env.DB.prepare(
    `INSERT INTO patient_consents (id, clinic_id, patient_id, consent_type, granted, granted_at, source, notes)
     VALUES (?, ?, ?, 'clinical_records', 1, ?, 'qr_public_booking', 'Appointment scheduling via clinic QR page')
     ON CONFLICT(clinic_id, patient_id, consent_type)
     DO UPDATE SET granted = 1, granted_at = COALESCE(granted_at, excluded.granted_at), updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')`
  )
    .bind(generateId('cns'), clinic.id, patient.id, nowIso)
    .run();

  await c.env.DB.prepare(
    `INSERT INTO patient_consents (id, clinic_id, patient_id, consent_type, granted, granted_at, revoked_at, source, notes)
     VALUES (?, ?, ?, 'whatsapp_notifications', ?, ?, ?, 'qr_public_booking', ?)
     ON CONFLICT(clinic_id, patient_id, consent_type)
     DO UPDATE SET granted = excluded.granted,
                   granted_at = CASE WHEN excluded.granted = 1 THEN excluded.granted_at ELSE granted_at END,
                   revoked_at = CASE WHEN excluded.granted = 0 THEN excluded.revoked_at ELSE NULL END,
                   source = 'qr_public_booking',
                   notes = excluded.notes,
                   updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')`
  )
    .bind(
      generateId('cns'),
      clinic.id,
      patient.id,
      d.whatsappConsent ? 1 : 0,
      d.whatsappConsent ? nowIso : null,
      d.whatsappConsent ? null : nowIso,
      d.whatsappConsent
        ? 'Explicit opt-in on clinic QR booking page for appointment confirmations, reminders, and check-in'
        : 'Patient declined WhatsApp notifications on clinic QR booking page'
    )
    .run();

  // Compute next queue token for this doctor + date
  const qRow = await c.env.DB.prepare(
    `SELECT COALESCE(MAX(queue_number), 0) AS max_q
     FROM appointments WHERE clinic_id = ? AND doctor_id = ? AND appointment_date = ?`
  )
    .bind(clinic.id, doctor.id, d.appointmentDate)
    .first<{ max_q: number }>();
  const queueNumber = (qRow?.max_q ?? 0) + 1;

  const apptId = generateId('apt');
  const bookingReference = generateBookingReference(d.appointmentDate);
  const initialStatus: 'confirmed' | 'requested' =
    clinic.booking_confirmation_mode === 'manual_approval' ? 'requested' : 'confirmed';

  // Atomic insert protected by partial unique index `idx_appointments_no_double_book`
  try {
    await c.env.DB.prepare(
      `INSERT INTO appointments
       (id, clinic_id, patient_id, doctor_id, appointment_date, start_time, end_time, status,
        visit_type, reason, queue_number, booking_reference, booking_source,
        booked_on_behalf, booked_by_name, booked_by_relation, whatsapp_consent, public_idempotency_key)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'new_consultation', ?, ?, ?, 'qr_public_booking', ?, ?, ?, ?, ?)`
    )
      .bind(
        apptId,
        clinic.id,
        patient.id,
        doctor.id,
        d.appointmentDate,
        d.startTime,
        targetSlot.endTime,
        initialStatus,
        d.reason,
        queueNumber,
        bookingReference,
        d.bookedOnBehalf ? 1 : 0,
        d.bookedOnBehalf ? d.bookedByName : '',
        d.bookedOnBehalf ? d.bookedByRelation : '',
        d.whatsappConsent ? 1 : 0,
        idempotencyKey
      )
      .run();
  } catch (err: any) {
    if (String(err?.message ?? '').includes('UNIQUE')) {
      return c.json(
        {
          error: 'This appointment slot was just booked by someone else. Please pick another time slot.',
        },
        409
      );
    }
    throw err;
  }

  await incrementUsageMetric(c.env.DB, clinic.id, 'monthly_appointments', 1);

  // Queue WhatsApp confirmation or request acknowledgement ONLY if consented
  let whatsappOutcome: {
    consented: boolean;
    deliveryStatus: string;
    detail?: string;
    reminderScheduled?: boolean;
  } = {
    consented: d.whatsappConsent,
    deliveryStatus: d.whatsappConsent ? 'queued' : 'not_consented',
  };

  if (d.whatsappConsent) {
    const isConfirmed = initialStatus === 'confirmed';
    const messageType = isConfirmed ? 'appointment_confirmed' : 'booking_request_ack';
    const bodyText = isConfirmed
      ? lang === 'gu'
        ? `નમસ્તે ${d.fullName}, ${clinic.name} માં ${doctor.display_name} સાથે તમારી એપોઇન્ટમેન્ટ ${d.appointmentDate} ના રોજ ${d.startTime} વાગ્યે કન્ફર્મ થઈ છે. Ref: ${bookingReference}`
        : `Hello ${d.fullName}, your appointment at ${clinic.name} with ${doctor.display_name} is CONFIRMED for ${d.appointmentDate} at ${d.startTime}. Ref: ${bookingReference}. Reply STOP to opt out.`
      : lang === 'gu'
        ? `નમસ્તે ${d.fullName}, ${clinic.name} માં ${doctor.display_name} માટે તમારી એપોઇન્ટમેન્ટ વિનંતી (${d.appointmentDate} ${d.startTime}) મળી છે અને ક્લિનિકની મંજૂરી બાકી છે. Ref: ${bookingReference}`
        : `Hello ${d.fullName}, we received your appointment request at ${clinic.name} with ${doctor.display_name} for ${d.appointmentDate} at ${d.startTime} (Ref: ${bookingReference}). It is awaiting clinic approval.`;

    const waRes = await queueAppointmentWhatsAppMessage(c.env.DB, c.env, {
      clinicId: clinic.id,
      appointmentId: apptId,
      patientId: patient.id,
      recipientPhone: normalizedPhoneObj.display,
      messageType,
      language: lang,
      bodyText,
      templateParams: [d.fullName, clinic.name, doctor.display_name, d.appointmentDate, d.startTime, bookingReference],
      idempotencyKey: `wa_pub_${clinic.id}_${apptId}_${messageType}`,
      dispatchNow: true,
    });

    let reminderScheduled = false;
    if (isConfirmed) {
      const rem = await scheduleAppointmentReminderJob(c.env.DB, c.env, {
        clinicId: clinic.id,
        appointmentId: apptId,
        patientId: patient.id,
        patientName: d.fullName,
        patientPhone: normalizedPhoneObj.display,
        doctorName: doctor.display_name,
        clinicName: clinic.name,
        appointmentDate: d.appointmentDate,
        startTime: d.startTime,
        bookingReference,
        language: lang,
        timezone: clinic.timezone || 'Asia/Kolkata',
      });
      reminderScheduled = rem.scheduled;
    }

    whatsappOutcome = {
      consented: true,
      deliveryStatus: waRes.deliveryStatus,
      detail: waRes.errorDetail,
      reminderScheduled,
    };
  }

  await writeAuditLog(c.env.DB, {
    clinicId: clinic.id,
    actorRole: 'patient',
    action: 'public_qr_appointment_created',
    entityType: 'appointment',
    entityId: apptId,
    metadata: {
      bookingReference,
      status: initialStatus,
      doctorId: doctor.id,
      appointmentDate: d.appointmentDate,
      startTime: d.startTime,
      whatsappConsent: d.whatsappConsent,
    },
  });

  return c.json(
    {
      id: apptId,
      deduplicated: false,
      bookingReference,
      status: initialStatus,
      bookingStateLabel:
        initialStatus === 'confirmed' ? 'Appointment Confirmed' : 'Pending Clinic Approval',
      appointmentDate: d.appointmentDate,
      startTime: d.startTime,
      endTime: targetSlot.endTime,
      queueNumber,
      doctorName: doctor.display_name,
      doctorQualifications: doctor.qualifications,
      clinicName: clinic.name,
      clinicAddress: clinic.address,
      clinicPhone: formatIndianPhoneDisplay(clinic.phone),
      whatsapp: whatsappOutcome,
    },
    201
  );
});

export default publicBookingRoutes;
