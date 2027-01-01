import { Hono } from 'hono';
import { z } from 'zod';
import type { WorkerEnv } from '../types.ts';
import type { AppVariables } from '../middleware/auth.ts';
import { requireClinicPermission } from '../middleware/auth.ts';
import { PERMISSIONS } from '../lib/rbac.ts';
import { generateId } from '../lib/crypto.ts';
import { writeAuditLog } from '../lib/audit.ts';
import { computeAvailableSlots, computeDoctorMonthCalendar } from './appointments.ts';
import { cancelPendingAppointmentReminders } from '../lib/whatsapp.ts';

const patientPortalRoutes = new Hono<{ Bindings: WorkerEnv; Variables: AppVariables }>();

// Patient Portal Home — strictly scoped to auth.patientId inside auth.activeClinicId
patientPortalRoutes.get('/api/patient-portal/overview', async (c) => {
  const ctx = await requireClinicPermission(c, PERMISSIONS.PATIENT_SELF_ACCESS);
  if (ctx instanceof Response) return ctx;
  const { auth, clinicId } = ctx;

  if (!auth.patientId) {
    return c.json({ error: 'Patient profile not linked to this workspace.' }, 403);
  }

  const [patient, consents, appointments, prescriptions, schedules, doseEvents, notifications, doctors] =
    await Promise.all([
      c.env.DB.prepare(
        `SELECT id, patient_code, full_name, date_of_birth, gender, phone, email, address, preferred_language,
                emergency_contact_name, emergency_contact_phone, allergies
         FROM patients WHERE id = ? AND clinic_id = ?`
      )
        .bind(auth.patientId, clinicId)
        .first(),
      c.env.DB.prepare(`SELECT * FROM patient_consents WHERE clinic_id = ? AND patient_id = ?`)
        .bind(clinicId, auth.patientId)
        .all(),
      c.env.DB.prepare(
        `SELECT a.*, d.display_name AS doctor_name, d.qualifications AS doctor_qualifications
         FROM appointments a
         JOIN doctor_profiles d ON d.id = a.doctor_id AND d.clinic_id = a.clinic_id
         WHERE a.clinic_id = ? AND a.patient_id = ?
         ORDER BY a.appointment_date DESC, a.start_time DESC LIMIT 40`
      )
        .bind(clinicId, auth.patientId)
        .all(),
      c.env.DB.prepare(
        `SELECT rx.*, d.display_name AS doctor_name, d.qualifications, d.registration_number
         FROM prescriptions rx
         JOIN doctor_profiles d ON d.id = rx.doctor_id AND d.clinic_id = rx.clinic_id
         WHERE rx.clinic_id = ? AND rx.patient_id = ? AND rx.status = 'finalized' AND rx.shared_with_patient = 1
         ORDER BY rx.signed_at DESC`
      )
        .bind(clinicId, auth.patientId)
        .all(),
      c.env.DB.prepare(
        `SELECT * FROM medicine_schedules WHERE clinic_id = ? AND patient_id = ? AND status = 'active' ORDER BY created_at DESC`
      )
        .bind(clinicId, auth.patientId)
        .all(),
      c.env.DB.prepare(
        `SELECT * FROM dose_events WHERE clinic_id = ? AND patient_id = ? ORDER BY recorded_at DESC LIMIT 40`
      )
        .bind(clinicId, auth.patientId)
        .all(),
      c.env.DB.prepare(
        `SELECT id, channel, message_type, subject, body, status, is_read, created_at
         FROM notification_jobs
         WHERE clinic_id = ? AND recipient_patient_id = ? AND channel = 'in_app'
         ORDER BY created_at DESC LIMIT 30`
      )
        .bind(clinicId, auth.patientId)
        .all(),
      c.env.DB.prepare(
        `SELECT id, display_name, qualifications, specialization, consultation_fee_inr, slot_duration_minutes
         FROM doctor_profiles WHERE clinic_id = ? AND is_active = 1`
      )
        .bind(clinicId)
        .all(),
    ]);

  return c.json({
    patient,
    consents: consents.results,
    appointments: appointments.results,
    prescriptions: prescriptions.results,
    schedules: schedules.results,
    doseEvents: doseEvents.results,
    notifications: notifications.results,
    doctors: doctors.results,
  });
});

// Patient views details of a single shared finalized prescription (strictly own patient_id)
patientPortalRoutes.get('/api/patient-portal/prescriptions/:id', async (c) => {
  const ctx = await requireClinicPermission(c, PERMISSIONS.PATIENT_SELF_ACCESS);
  if (ctx instanceof Response) return ctx;
  const { auth, clinicId } = ctx;
  const rxId = c.req.param('id');

  const rx = await c.env.DB.prepare(
    `SELECT rx.*,
            p.full_name AS patient_name, p.patient_code, p.date_of_birth AS patient_dob, p.gender AS patient_gender, p.phone AS patient_phone, p.address AS patient_address, p.allergies AS patient_allergies,
            d.display_name AS doctor_name, d.qualifications AS doctor_qualifications, d.registration_number AS doctor_registration_number, d.registration_council AS doctor_council, d.signature_label AS doctor_signature_label,
            cl.name AS clinic_name, cl.address AS clinic_address, cl.city AS clinic_city, cl.state AS clinic_state, cl.phone AS clinic_phone, cl.email AS clinic_email,
            cs.logo_url AS clinic_logo_url, cs.primary_color AS clinic_primary_color, cs.secondary_color AS clinic_secondary_color, cs.theme_config_json AS clinic_theme_config_json, cs.prescription_header_note, cs.prescription_footer_note
     FROM prescriptions rx
     JOIN patients p ON p.id = rx.patient_id AND p.clinic_id = rx.clinic_id
     JOIN doctor_profiles d ON d.id = rx.doctor_id AND d.clinic_id = rx.clinic_id
     JOIN clinics cl ON cl.id = rx.clinic_id
     LEFT JOIN clinic_settings cs ON cs.clinic_id = rx.clinic_id
     WHERE rx.id = ? AND rx.clinic_id = ? AND rx.patient_id = ? AND rx.status = 'finalized' AND rx.shared_with_patient = 1`
  )
    .bind(rxId, clinicId, auth.patientId)
    .first();

  if (!rx) return c.json({ error: 'Shared prescription not found.' }, 404);

  const items = await c.env.DB.prepare(
    `SELECT * FROM prescription_items WHERE clinic_id = ? AND prescription_id = ? ORDER BY sort_order ASC`
  )
    .bind(clinicId, rxId)
    .all();

  return c.json({ prescription: rx, items: items.results });
});

// Patient self-service slot lookup (strictly doctor-defined availability only)
patientPortalRoutes.get('/api/patient-portal/slots', async (c) => {
  const ctx = await requireClinicPermission(c, PERMISSIONS.PATIENT_SELF_ACCESS);
  if (ctx instanceof Response) return ctx;
  const doctorId = c.req.query('doctorId') || '';
  const date = c.req.query('date') || new Date().toISOString().slice(0, 10);
  if (!doctorId) return c.json({ error: 'doctorId required.' }, 400);

  const doctor = await c.env.DB.prepare(
    `SELECT id FROM doctor_profiles WHERE id = ? AND clinic_id = ? AND is_active = 1`
  )
    .bind(doctorId, ctx.clinicId)
    .first();
  if (!doctor) return c.json({ error: 'Doctor not found.' }, 404);

  const result = await computeAvailableSlots(c.env.DB, ctx.clinicId, doctorId, date);
  return c.json(result);
});

// Patient monthly doctor availability calendar (shows only dates/timings published by the doctor)
patientPortalRoutes.get('/api/patient-portal/doctor-calendar', async (c) => {
  const ctx = await requireClinicPermission(c, PERMISSIONS.PATIENT_SELF_ACCESS);
  if (ctx instanceof Response) return ctx;
  const doctorId = c.req.query('doctorId') || '';
  const month = c.req.query('month') || new Date().toISOString().slice(0, 7);
  if (!doctorId || !/^\d{4}-\d{2}$/.test(month)) {
    return c.json({ error: 'Valid doctorId and month (YYYY-MM) are required.' }, 400);
  }

  const doctor = await c.env.DB.prepare(
    `SELECT id FROM doctor_profiles WHERE id = ? AND clinic_id = ? AND is_active = 1`
  )
    .bind(doctorId, ctx.clinicId)
    .first();
  if (!doctor) return c.json({ error: 'Doctor not found.' }, 404);

  const days = await computeDoctorMonthCalendar(c.env.DB, ctx.clinicId, doctorId, month);
  return c.json({ month, doctorId, days });
});

// Patient self-booking appointment — strictly restricted to the doctor's published available slots
patientPortalRoutes.post('/api/patient-portal/appointments', async (c) => {
  const ctx = await requireClinicPermission(c, PERMISSIONS.PATIENT_SELF_ACCESS);
  if (ctx instanceof Response) return ctx;
  const { auth, clinicId } = ctx;
  if (!auth.patientId) return c.json({ error: 'Patient account required.' }, 403);

  const settings = await c.env.DB.prepare(
    `SELECT patient_self_booking_enabled, appointment_duration_minutes FROM clinic_settings WHERE clinic_id = ?`
  )
    .bind(clinicId)
    .first<{ patient_self_booking_enabled: number; appointment_duration_minutes: number }>();

  if (settings && settings.patient_self_booking_enabled === 0) {
    return c.json({ error: 'Online self-booking is disabled for this clinic.' }, 403);
  }

  const body = await c.req.json().catch(() => null);
  const schema = z.object({
    doctorId: z.string().min(3),
    appointmentDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    startTime: z.string().regex(/^\d{2}:\d{2}$/),
    reason: z.string().max(260).optional().default(''),
  });
  const parsed = schema.safeParse(body);
  if (!parsed.success) return c.json({ error: 'Invalid booking request.' }, 400);
  const d = parsed.data;

  const doctor = await c.env.DB.prepare(
    `SELECT id, slot_duration_minutes FROM doctor_profiles WHERE id = ? AND clinic_id = ? AND is_active = 1`
  )
    .bind(d.doctorId, clinicId)
    .first<{ id: string; slot_duration_minutes: number }>();
  if (!doctor) return c.json({ error: 'Doctor not available.' }, 404);

  // Strictly enforce doctor-defined availability & emergency unavailability server-side
  const availability = await computeAvailableSlots(c.env.DB, clinicId, d.doctorId, d.appointmentDate);
  const matchingSlot = availability.slots.find((s) => s.startTime === d.startTime);
  if (!matchingSlot) {
    return c.json(
      {
        error:
          availability.closedReason ||
          'Selected time is outside this doctor’s scheduled availability. Please choose from the available time slots.',
      },
      409
    );
  }
  if (!matchingSlot.available) {
    return c.json({ error: 'Selected time slot is no longer available.' }, 409);
  }

  const endTime = matchingSlot.endTime;

  const apptId = generateId('apt');
  try {
    await c.env.DB.prepare(
      `INSERT INTO appointments (id, clinic_id, patient_id, doctor_id, appointment_date, start_time, end_time, status, visit_type, reason, booked_by_user_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'requested', 'new_consultation', ?, ?)`
    )
      .bind(apptId, clinicId, auth.patientId, d.doctorId, d.appointmentDate, d.startTime, endTime, d.reason, auth.user.id)
      .run();
  } catch (err: any) {
    if (String(err?.message ?? '').includes('UNIQUE')) {
      return c.json({ error: 'Selected time slot was just booked. Please pick another available time.' }, 409);
    }
    throw err;
  }

  await writeAuditLog(c.env.DB, {
    clinicId,
    actorUserId: auth.user.id,
    actorRole: 'patient',
    action: 'patient_booked_appointment',
    entityType: 'appointment',
    entityId: apptId,
  });

  return c.json({ id: apptId, status: 'requested', endTime }, 201);
});

// Patient optionally adds or updates their email address for receiving medical reports
patientPortalRoutes.patch('/api/patient-portal/email', async (c) => {
  const ctx = await requireClinicPermission(c, PERMISSIONS.PATIENT_SELF_ACCESS);
  if (ctx instanceof Response) return ctx;
  const { auth, clinicId } = ctx;
  if (!auth.patientId) return c.json({ error: 'Patient account required.' }, 403);

  const body = await c.req.json().catch(() => null);
  const schema = z.object({
    email: z.string().trim().email().or(z.literal('')),
  });
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Please enter a valid email address (or leave blank to clear).' }, 400);
  }

  const nextEmail = parsed.data.email.toLowerCase();
  await c.env.DB.prepare(
    `UPDATE patients SET email = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ? AND clinic_id = ?`
  )
    .bind(nextEmail, auth.patientId, clinicId)
    .run();

  return c.json({ ok: true, email: nextEmail });
});

// Patient requests an optional email copy of their shared prescriptions & health summary
patientPortalRoutes.post('/api/patient-portal/email-reports', async (c) => {
  const ctx = await requireClinicPermission(c, PERMISSIONS.PATIENT_SELF_ACCESS);
  if (ctx instanceof Response) return ctx;
  const { auth, clinicId } = ctx;
  if (!auth.patientId) return c.json({ error: 'Patient account required.' }, 403);

  const body = (await c.req.json().catch(() => null)) as Record<string, any> | null;
  const patient = await c.env.DB.prepare(
    `SELECT id, full_name, email, preferred_language FROM patients WHERE id = ? AND clinic_id = ?`
  )
    .bind(auth.patientId, clinicId)
    .first<{ id: string; full_name: string; email: string; preferred_language: 'en' | 'gu' }>();

  if (!patient) return c.json({ error: 'Patient record not found.' }, 404);

  const candidateEmail = String(body?.email ?? patient.email ?? '').trim().toLowerCase();
  if (!z.string().email().safeParse(candidateEmail).success) {
    return c.json({ error: 'Please enter a valid email address to receive your reports.' }, 400);
  }

  // Save the optional email on the patient record if newly supplied
  if (candidateEmail !== patient.email) {
    await c.env.DB.prepare(
      `UPDATE patients SET email = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ? AND clinic_id = ?`
    )
      .bind(candidateEmail, auth.patientId, clinicId)
      .run();
  }

  const rxCountRow = await c.env.DB.prepare(
    `SELECT COUNT(*) AS cnt FROM prescriptions WHERE clinic_id = ? AND patient_id = ? AND status = 'finalized' AND shared_with_patient = 1`
  )
    .bind(clinicId, auth.patientId)
    .first<{ cnt: number }>();

  const jobId = generateId('ntf');
  const subject = `Your Clinic Prescriptions & Health Reports (${rxCountRow?.cnt ?? 0} shared records)`;
  const msgBody = `Attached summary for ${patient.full_name}: ${rxCountRow?.cnt ?? 0} clinician-signed prescription(s) and active visit records requested from Patient Portal.`;

  await c.env.DB.prepare(
    `INSERT INTO notification_jobs
     (id, clinic_id, recipient_user_id, recipient_patient_id, recipient_address, channel, message_type, template_name, language, subject, body, scheduled_for, status, idempotency_key)
     VALUES (?, ?, ?, ?, ?, 'email', 'patient_report_bundle', 'patient_report_bundle', ?, ?, ?, strftime('%Y-%m-%dT%H:%M:%fZ','now'), 'pending', ?)`
  )
    .bind(
      jobId,
      clinicId,
      auth.user.id,
      auth.patientId,
      candidateEmail,
      patient.preferred_language || 'en',
      subject,
      msgBody,
      `pat_report_email_${auth.patientId}_${Date.now()}`
    )
    .run();

  await writeAuditLog(c.env.DB, {
    clinicId,
    actorUserId: auth.user.id,
    actorRole: 'patient',
    action: 'patient_reports_email_queued',
    entityType: 'notification_job',
    entityId: jobId,
  });

  return c.json({ ok: true, jobId, email: candidateEmail, sharedPrescriptionsCount: rxCountRow?.cnt ?? 0 }, 201);
});

// Patient requests appointment cancellation
patientPortalRoutes.post('/api/patient-portal/appointments/:id/cancel', async (c) => {
  const ctx = await requireClinicPermission(c, PERMISSIONS.PATIENT_SELF_ACCESS);
  if (ctx instanceof Response) return ctx;
  const { auth, clinicId } = ctx;
  const apptId = c.req.param('id');

  const appt = await c.env.DB.prepare(
    `SELECT id, status FROM appointments WHERE id = ? AND clinic_id = ? AND patient_id = ?`
  )
    .bind(apptId, clinicId, auth.patientId)
    .first<{ id: string; status: string }>();

  if (!appt) return c.json({ error: 'Appointment not found.' }, 404);
  if (['completed', 'cancelled'].includes(appt.status)) {
    return c.json({ error: 'Appointment cannot be cancelled.' }, 400);
  }

  const body = (await c.req.json().catch(() => null)) as Record<string, any> | null;
  const reason = String(body?.reason ?? 'Patient requested cancellation').slice(0, 200);

  await c.env.DB.prepare(
    `UPDATE appointments SET status = 'cancelled', cancellation_reason = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
     WHERE id = ? AND clinic_id = ? AND patient_id = ?`
  )
    .bind(reason, apptId, clinicId, auth.patientId)
    .run();

  await cancelPendingAppointmentReminders(
    c.env.DB,
    clinicId,
    apptId,
    'Appointment cancelled by patient via portal'
  );

  return c.json({ ok: true });
});

// Patient self-reports a medicine dose (explicitly tagged `patient_self_reported`, never alters prescription)
patientPortalRoutes.post('/api/patient-portal/dose-events', async (c) => {
  const ctx = await requireClinicPermission(c, PERMISSIONS.PATIENT_SELF_ACCESS);
  if (ctx instanceof Response) return ctx;
  const { auth, clinicId } = ctx;
  if (!auth.patientId) return c.json({ error: 'Patient account required.' }, 403);

  const body = await c.req.json().catch(() => null);
  const schema = z.object({
    scheduleId: z.string().min(3),
    scheduledFor: z.string().min(4).max(40),
    status: z.enum(['taken', 'skipped', 'not_recorded']),
    notes: z.string().max(240).optional().default(''),
  });
  const parsed = schema.safeParse(body);
  if (!parsed.success) return c.json({ error: 'Invalid dose log.' }, 400);

  const schedule = await c.env.DB.prepare(
    `SELECT id FROM medicine_schedules WHERE id = ? AND clinic_id = ? AND patient_id = ?`
  )
    .bind(parsed.data.scheduleId, clinicId, auth.patientId)
    .first();

  if (!schedule) return c.json({ error: 'Medicine schedule not found.' }, 404);

  const id = generateId('dos');
  await c.env.DB.prepare(
    `INSERT INTO dose_events (id, clinic_id, schedule_id, patient_id, scheduled_for, status, reported_by_role, verification_status, notes)
     VALUES (?, ?, ?, ?, ?, ?, 'patient', 'patient_self_reported', ?)`
  )
    .bind(id, clinicId, parsed.data.scheduleId, auth.patientId, parsed.data.scheduledFor, parsed.data.status, parsed.data.notes)
    .run();

  return c.json({ id, verificationStatus: 'patient_self_reported' }, 201);
});

// Patient updates own notification/WhatsApp consents
patientPortalRoutes.put('/api/patient-portal/consents', async (c) => {
  const ctx = await requireClinicPermission(c, PERMISSIONS.PATIENT_SELF_ACCESS);
  if (ctx instanceof Response) return ctx;
  const { auth, clinicId } = ctx;
  if (!auth.patientId) return c.json({ error: 'Patient account required.' }, 403);

  const body = await c.req.json().catch(() => null);
  const schema = z.object({
    consentType: z.enum(['appointment_reminders', 'medicine_reminders', 'whatsapp_notifications', 'email_notifications']),
    granted: z.boolean(),
  });
  const parsed = schema.safeParse(body);
  if (!parsed.success) return c.json({ error: 'Invalid consent update.' }, 400);

  const nowIso = new Date().toISOString();
  const existing = await c.env.DB.prepare(
    `SELECT id FROM patient_consents WHERE clinic_id = ? AND patient_id = ? AND consent_type = ?`
  )
    .bind(clinicId, auth.patientId, parsed.data.consentType)
    .first<{ id: string }>();

  if (existing) {
    await c.env.DB.prepare(
      `UPDATE patient_consents SET granted = ?, granted_at = CASE WHEN ? = 1 THEN ? ELSE granted_at END,
       revoked_at = CASE WHEN ? = 0 THEN ? ELSE NULL END, updated_at = ?
       WHERE id = ? AND clinic_id = ?`
    )
      .bind(
        parsed.data.granted ? 1 : 0,
        parsed.data.granted ? 1 : 0,
        nowIso,
        parsed.data.granted ? 1 : 0,
        nowIso,
        nowIso,
        existing.id,
        clinicId
      )
      .run();
  } else {
    await c.env.DB.prepare(
      `INSERT INTO patient_consents (id, clinic_id, patient_id, consent_type, granted, granted_at, source)
       VALUES (?, ?, ?, ?, ?, ?, 'patient_portal')`
    )
      .bind(generateId('con'), clinicId, auth.patientId, parsed.data.consentType, parsed.data.granted ? 1 : 0, parsed.data.granted ? nowIso : null)
      .run();
  }

  return c.json({ ok: true });
});

export default patientPortalRoutes;
