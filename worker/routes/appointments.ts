import { Hono } from 'hono';
import { z } from 'zod';
import type { WorkerEnv } from '../types.ts';
import type { AppVariables } from '../middleware/auth.ts';
import { requireClinicPermission } from '../middleware/auth.ts';
import { PERMISSIONS } from '../lib/rbac.ts';
import { generateBookingReference, generateId } from '../lib/crypto.ts';
import { writeAuditLog } from '../lib/audit.ts';
import { checkClinicEntitlement, incrementUsageMetric } from '../lib/entitlements.ts';
import {
  cancelPendingAppointmentReminders,
  hasPatientWhatsAppConsent,
  queueAppointmentWhatsAppMessage,
  scheduleAppointmentReminderJob,
} from '../lib/whatsapp.ts';

const appointmentRoutes = new Hono<{ Bindings: WorkerEnv; Variables: AppVariables }>();

function timeToMinutes(hhmm: string): number {
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + m;
}

function minutesToTime(total: number): string {
  const h = Math.floor(total / 60);
  const m = total % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

export async function computeAvailableSlots(
  db: WorkerEnv['DB'],
  clinicId: string,
  doctorId: string,
  dateStr: string
): Promise<{
  slots: Array<{ startTime: string; endTime: string; available: boolean }>;
  closedReason?: string;
  source?: 'custom_date' | 'weekly_rule' | 'closed' | 'none';
  windows?: Array<{ startTime: string; endTime: string }>;
}> {
  const dateObj = new Date(`${dateStr}T00:00:00Z`);
  if (Number.isNaN(dateObj.getTime())) {
    return { slots: [], closedReason: 'Invalid date.', source: 'none' };
  }
  const dayOfWeek = dateObj.getUTCDay();

  // Fetch all clinic-wide and doctor-specific exceptions/overrides for this exact date
  const exceptionsRes = await db
    .prepare(
      `SELECT id, doctor_id, is_closed, start_time, end_time, slot_duration_minutes, reason
       FROM availability_exceptions
       WHERE clinic_id = ? AND exception_date = ? AND (doctor_id IS NULL OR doctor_id = ?)
       ORDER BY doctor_id DESC, start_time ASC`
    )
    .bind(clinicId, dateStr, doctorId)
    .all<{
      id: string;
      doctor_id: string | null;
      is_closed: number;
      start_time: string | null;
      end_time: string | null;
      slot_duration_minutes: number | null;
      reason: string;
    }>();

  const exceptions = exceptionsRes.results;
  const closedExceptions = exceptions.filter((e) => e.is_closed === 1);
  const fullDayClosed = closedExceptions.find((e) => !e.start_time || !e.end_time);
  if (fullDayClosed) {
    return {
      slots: [],
      closedReason: fullDayClosed.reason || 'Doctor or clinic unavailable on this date.',
      source: 'closed',
      windows: [],
    };
  }

  const partialClosedBlocks = closedExceptions.filter((e) => e.start_time && e.end_time) as Array<{
    start_time: string;
    end_time: string;
    reason: string;
  }>;

  const customDateSessions = exceptions.filter(
    (e) => e.is_closed === 0 && e.doctor_id === doctorId && e.start_time && e.end_time
  );

  const [doctorRow, settings] = await Promise.all([
    db
      .prepare(`SELECT slot_duration_minutes FROM doctor_profiles WHERE id = ? AND clinic_id = ?`)
      .bind(doctorId, clinicId)
      .first<{ slot_duration_minutes: number }>(),
    db
      .prepare(`SELECT appointment_duration_minutes, allow_overlapping_appointments FROM clinic_settings WHERE clinic_id = ?`)
      .bind(clinicId)
      .first<{ appointment_duration_minutes: number; allow_overlapping_appointments: number }>(),
  ]);

  const fallbackDuration = doctorRow?.slot_duration_minutes || settings?.appointment_duration_minutes || 20;

  let activeSessions: Array<{ startTime: string; endTime: string; duration: number }> = [];
  let source: 'custom_date' | 'weekly_rule' | 'none' = 'none';

  if (customDateSessions.length > 0) {
    source = 'custom_date';
    activeSessions = customDateSessions.map((s) => ({
      startTime: s.start_time!,
      endTime: s.end_time!,
      duration: s.slot_duration_minutes || fallbackDuration,
    }));
  } else {
    const rulesRes = await db
      .prepare(
        `SELECT start_time, end_time, slot_duration_minutes FROM availability_rules
         WHERE clinic_id = ? AND doctor_id = ? AND day_of_week = ? AND is_active = 1
         ORDER BY start_time ASC`
      )
      .bind(clinicId, doctorId, dayOfWeek)
      .all<{ start_time: string; end_time: string; slot_duration_minutes: number }>();

    if (rulesRes.results.length > 0) {
      source = 'weekly_rule';
      activeSessions = rulesRes.results.map((r) => ({
        startTime: r.start_time,
        endTime: r.end_time,
        duration: r.slot_duration_minutes || fallbackDuration,
      }));
    }
  }

  // Strictly NO hardcoded fallback hours — only show timings explicitly set by the doctor/clinic
  if (activeSessions.length === 0) {
    return {
      slots: [],
      closedReason: 'Doctor has not scheduled availability on this date.',
      source: 'none',
      windows: [],
    };
  }

  const booked = await db
    .prepare(
      `SELECT start_time, end_time FROM appointments
       WHERE clinic_id = ? AND doctor_id = ? AND appointment_date = ? AND status NOT IN ('cancelled', 'no_show')`
    )
    .bind(clinicId, doctorId, dateStr)
    .all<{ start_time: string; end_time: string }>();

  const allowOverlap = settings?.allow_overlapping_appointments === 1;
  const seenStarts = new Set<string>();
  const slots: Array<{ startTime: string; endTime: string; available: boolean }> = [];

  for (const sess of activeSessions) {
    const startMin = timeToMinutes(sess.startTime);
    const endMin = timeToMinutes(sess.endTime);
    const duration = Math.max(5, Math.min(180, sess.duration));
    if (Number.isNaN(startMin) || Number.isNaN(endMin) || endMin <= startMin) continue;

    for (let t = startMin; t + duration <= endMin; t += duration) {
      const s = minutesToTime(t);
      const e = minutesToTime(t + duration);
      if (seenStarts.has(s)) continue;

      // Exclude slots falling inside a partial-day emergency unavailability block
      const inEmergencyBlock = partialClosedBlocks.some(
        (b) => t < timeToMinutes(b.end_time) && t + duration > timeToMinutes(b.start_time)
      );
      if (inEmergencyBlock) continue;

      seenStarts.add(s);
      const hasConflict =
        !allowOverlap &&
        booked.results.some((b) => t < timeToMinutes(b.end_time) && t + duration > timeToMinutes(b.start_time));
      slots.push({ startTime: s, endTime: e, available: !hasConflict });
    }
  }

  slots.sort((a, b) => a.startTime.localeCompare(b.startTime));

  if (slots.length === 0 && partialClosedBlocks.length > 0) {
    return {
      slots: [],
      closedReason: partialClosedBlocks[0].reason || 'Doctor unavailable during scheduled hours.',
      source: 'closed',
      windows: activeSessions.map((s) => ({ startTime: s.startTime, endTime: s.endTime })),
    };
  }

  return {
    slots,
    source,
    windows: activeSessions.map((s) => ({ startTime: s.startTime, endTime: s.endTime })),
  };
}

export async function computeDoctorMonthCalendar(
  db: WorkerEnv['DB'],
  clinicId: string,
  doctorId: string,
  yearMonth: string
): Promise<
  Array<{
    date: string;
    dayOfWeek: number;
    status: 'available' | 'full' | 'closed' | 'unavailable';
    availableCount: number;
    totalCount: number;
    windows: Array<{ startTime: string; endTime: string }>;
    note?: string;
    source?: string;
  }>
> {
  const [yStr, mStr] = yearMonth.split('-');
  const year = Number(yStr);
  const month = Number(mStr);
  if (!year || !month || month < 1 || month > 12) return [];

  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const fromDate = `${yearMonth}-01`;
  const toDate = `${yearMonth}-${String(daysInMonth).padStart(2, '0')}`;

  const [rulesRes, exceptionsRes, bookedRes, doctorRow, settings] = await Promise.all([
    db
      .prepare(
        `SELECT day_of_week, start_time, end_time, slot_duration_minutes FROM availability_rules
         WHERE clinic_id = ? AND doctor_id = ? AND is_active = 1
         ORDER BY start_time ASC`
      )
      .bind(clinicId, doctorId)
      .all<{ day_of_week: number; start_time: string; end_time: string; slot_duration_minutes: number }>(),
    db
      .prepare(
        `SELECT doctor_id, exception_date, is_closed, start_time, end_time, slot_duration_minutes, reason
         FROM availability_exceptions
         WHERE clinic_id = ? AND exception_date BETWEEN ? AND ? AND (doctor_id IS NULL OR doctor_id = ?)
         ORDER BY doctor_id DESC, start_time ASC`
      )
      .bind(clinicId, fromDate, toDate, doctorId)
      .all<{
        doctor_id: string | null;
        exception_date: string;
        is_closed: number;
        start_time: string | null;
        end_time: string | null;
        slot_duration_minutes: number | null;
        reason: string;
      }>(),
    db
      .prepare(
        `SELECT appointment_date, start_time, end_time FROM appointments
         WHERE clinic_id = ? AND doctor_id = ? AND appointment_date BETWEEN ? AND ?
           AND status NOT IN ('cancelled', 'no_show')`
      )
      .bind(clinicId, doctorId, fromDate, toDate)
      .all<{ appointment_date: string; start_time: string; end_time: string }>(),
    db
      .prepare(`SELECT slot_duration_minutes FROM doctor_profiles WHERE id = ? AND clinic_id = ?`)
      .bind(doctorId, clinicId)
      .first<{ slot_duration_minutes: number }>(),
    db
      .prepare(`SELECT appointment_duration_minutes, allow_overlapping_appointments FROM clinic_settings WHERE clinic_id = ?`)
      .bind(clinicId)
      .first<{ appointment_duration_minutes: number; allow_overlapping_appointments: number }>(),
  ]);

  const fallbackDuration = doctorRow?.slot_duration_minutes || settings?.appointment_duration_minutes || 20;
  const allowOverlap = settings?.allow_overlapping_appointments === 1;
  const result = [];

  for (let day = 1; day <= daysInMonth; day++) {
    const dateStr = `${yearMonth}-${String(day).padStart(2, '0')}`;
    const dayOfWeek = new Date(`${dateStr}T00:00:00Z`).getUTCDay();
    const dayEx = exceptionsRes.results.filter((e) => e.exception_date === dateStr);
    const closedEx = dayEx.filter((e) => e.is_closed === 1);
    const fullClosed = closedEx.find((e) => !e.start_time || !e.end_time);

    if (fullClosed) {
      result.push({
        date: dateStr,
        dayOfWeek,
        status: 'closed' as const,
        availableCount: 0,
        totalCount: 0,
        windows: [],
        note: fullClosed.reason || 'Unavailable / Leave',
        source: 'closed',
      });
      continue;
    }

    const partialClosed = closedEx.filter((e) => e.start_time && e.end_time) as Array<{
      start_time: string;
      end_time: string;
      reason: string;
    }>;

    const customOpen = dayEx.filter(
      (e) => e.is_closed === 0 && e.doctor_id === doctorId && e.start_time && e.end_time
    );

    let sessions: Array<{ startTime: string; endTime: string; duration: number }> = [];
    let source = 'none';
    if (customOpen.length > 0) {
      source = 'custom_date';
      sessions = customOpen.map((s) => ({
        startTime: s.start_time!,
        endTime: s.end_time!,
        duration: s.slot_duration_minutes || fallbackDuration,
      }));
    } else {
      const weekly = rulesRes.results.filter((r) => r.day_of_week === dayOfWeek);
      if (weekly.length > 0) {
        source = 'weekly_rule';
        sessions = weekly.map((r) => ({
          startTime: r.start_time,
          endTime: r.end_time,
          duration: r.slot_duration_minutes || fallbackDuration,
        }));
      }
    }

    if (sessions.length === 0) {
      result.push({
        date: dateStr,
        dayOfWeek,
        status: 'unavailable' as const,
        availableCount: 0,
        totalCount: 0,
        windows: [],
        source: 'none',
      });
      continue;
    }

    const dayBooked = bookedRes.results.filter((b) => b.appointment_date === dateStr);
    const seen = new Set<string>();
    let totalCount = 0;
    let availableCount = 0;

    for (const sess of sessions) {
      const sMin = timeToMinutes(sess.startTime);
      const eMin = timeToMinutes(sess.endTime);
      const dur = Math.max(5, Math.min(180, sess.duration));
      for (let t = sMin; t + dur <= eMin; t += dur) {
        const st = minutesToTime(t);
        if (seen.has(st)) continue;
        const blocked = partialClosed.some((b) => t < timeToMinutes(b.end_time) && t + dur > timeToMinutes(b.start_time));
        if (blocked) continue;
        seen.add(st);
        totalCount++;
        const conflict =
          !allowOverlap &&
          dayBooked.some((b) => t < timeToMinutes(b.end_time) && t + dur > timeToMinutes(b.start_time));
        if (!conflict) availableCount++;
      }
    }

    result.push({
      date: dateStr,
      dayOfWeek,
      status:
        totalCount === 0
          ? ('closed' as const)
          : availableCount > 0
            ? ('available' as const)
            : ('full' as const),
      availableCount,
      totalCount,
      windows: sessions.map((s) => ({ startTime: s.startTime, endTime: s.endTime })),
      note: customOpen[0]?.reason || partialClosed[0]?.reason || undefined,
      source,
    });
  }

  return result;
}

// List appointments (day, week, month calendar support)
appointmentRoutes.get('/api/appointments', async (c) => {
  const ctx = await requireClinicPermission(c, PERMISSIONS.APPOINTMENTS_VIEW);
  if (ctx instanceof Response) return ctx;
  const { clinicId } = ctx;

  const from = c.req.query('from') || new Date().toISOString().slice(0, 10);
  const to = c.req.query('to') || from;
  const doctorId = c.req.query('doctorId') || '';
  const status = c.req.query('status') || '';

  const clauses = [`a.clinic_id = ?`, `a.appointment_date BETWEEN ? AND ?`];
  const params: unknown[] = [clinicId, from, to];

  if (doctorId) {
    clauses.push(`a.doctor_id = ?`);
    params.push(doctorId);
  }
  if (status) {
    clauses.push(`a.status = ?`);
    params.push(status);
  }

  const rows = await c.env.DB.prepare(
    `SELECT a.*, p.full_name AS patient_name, p.patient_code, p.phone AS patient_phone, p.preferred_language AS patient_language,
            d.display_name AS doctor_name, d.qualifications AS doctor_qualifications,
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
     WHERE ${clauses.join(' AND ')}
     ORDER BY a.appointment_date ASC, a.start_time ASC`
  )
    .bind(...params)
    .all();

  return c.json({ appointments: rows.results });
});

// Get available appointment slots for a doctor and date
appointmentRoutes.get('/api/appointments/slots', async (c) => {
  const ctx = await requireClinicPermission(c, PERMISSIONS.APPOINTMENTS_VIEW);
  if (ctx instanceof Response) return ctx;
  const { clinicId } = ctx;

  const doctorId = c.req.query('doctorId') || '';
  const date = c.req.query('date') || new Date().toISOString().slice(0, 10);
  if (!doctorId) {
    return c.json({ error: 'doctorId is required.' }, 400);
  }

  const doctor = await c.env.DB.prepare(
    `SELECT id FROM doctor_profiles WHERE id = ? AND clinic_id = ? AND is_active = 1`
  )
    .bind(doctorId, clinicId)
    .first();
  if (!doctor) {
    return c.json({ error: 'Doctor not found in your clinic.' }, 404);
  }

  const result = await computeAvailableSlots(c.env.DB, clinicId, doctorId, date);
  return c.json(result);
});

// Get monthly availability calendar for a doctor inside the clinic workspace
appointmentRoutes.get('/api/appointments/doctor-calendar', async (c) => {
  const ctx = await requireClinicPermission(c, PERMISSIONS.APPOINTMENTS_VIEW);
  if (ctx instanceof Response) return ctx;
  const { clinicId } = ctx;

  const doctorId = c.req.query('doctorId') || '';
  const month = c.req.query('month') || new Date().toISOString().slice(0, 7);
  if (!doctorId || !/^\d{4}-\d{2}$/.test(month)) {
    return c.json({ error: 'Valid doctorId and month (YYYY-MM) are required.' }, 400);
  }

  const doctor = await c.env.DB.prepare(
    `SELECT id FROM doctor_profiles WHERE id = ? AND clinic_id = ? AND is_active = 1`
  )
    .bind(doctorId, clinicId)
    .first();
  if (!doctor) {
    return c.json({ error: 'Doctor not found in your clinic.' }, 404);
  }

  const days = await computeDoctorMonthCalendar(c.env.DB, clinicId, doctorId, month);
  return c.json({ month, doctorId, days });
});

const createApptSchema = z.object({
  patientId: z.string().min(3),
  doctorId: z.string().min(3),
  appointmentDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  startTime: z.string().regex(/^\d{2}:\d{2}$/),
  endTime: z.string().regex(/^\d{2}:\d{2}$/).optional(),
  visitType: z.enum(['new_consultation', 'follow_up', 'panchakarma', 'teleconsult']).default('new_consultation'),
  reason: z.string().max(300).optional().default(''),
  status: z.enum(['requested', 'confirmed']).default('confirmed'),
});

appointmentRoutes.post('/api/appointments', async (c) => {
  const ctx = await requireClinicPermission(c, PERMISSIONS.APPOINTMENTS_MANAGE);
  if (ctx instanceof Response) return ctx;
  const { auth, clinicId } = ctx;

  const body = await c.req.json().catch(() => null);
  const parsed = createApptSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Invalid appointment payload.', details: parsed.error.flatten() }, 400);
  }
  const d = parsed.data;

  // Entitlement check for monthly appointment volume
  const ent = await checkClinicEntitlement(c.env.DB, clinicId, 'monthly_appointments');
  if (!ent.allowed) {
    return c.json({ error: ent.reason }, 403);
  }

  // Strictly validate both patient and doctor belong to THIS clinic tenant
  const [patient, doctor, settings] = await Promise.all([
    c.env.DB.prepare(`SELECT id, user_id, full_name, phone, preferred_language FROM patients WHERE id = ? AND clinic_id = ?`)
      .bind(d.patientId, clinicId)
      .first<{ id: string; user_id: string | null; full_name: string; phone: string; preferred_language: 'en' | 'gu' }>(),
    c.env.DB.prepare(`SELECT id, display_name, slot_duration_minutes FROM doctor_profiles WHERE id = ? AND clinic_id = ? AND is_active = 1`)
      .bind(d.doctorId, clinicId)
      .first<{ id: string; display_name: string; slot_duration_minutes: number }>(),
    c.env.DB.prepare(`SELECT appointment_duration_minutes, allow_overlapping_appointments FROM clinic_settings WHERE clinic_id = ?`)
      .bind(clinicId)
      .first<{ appointment_duration_minutes: number; allow_overlapping_appointments: number }>(),
  ]);

  if (!patient) {
    return c.json({ error: 'Patient does not belong to your clinic.' }, 404);
  }
  if (!doctor) {
    return c.json({ error: 'Doctor does not belong to your clinic.' }, 404);
  }

  const duration = doctor.slot_duration_minutes || settings?.appointment_duration_minutes || 20;
  const startMin = timeToMinutes(d.startTime);
  const endTime = d.endTime || minutesToTime(startMin + duration);
  const endMin = timeToMinutes(endTime);
  if (endMin <= startMin) {
    return c.json({ error: 'Appointment end time must be after start time.' }, 400);
  }

  // Enforce doctor's published availability (rejects unscheduled days, leaves, holidays, and out-of-window times)
  const availability = await computeAvailableSlots(c.env.DB, clinicId, d.doctorId, d.appointmentDate);
  if (
    availability.source === 'closed' ||
    availability.source === 'none' ||
    !availability.windows ||
    availability.windows.length === 0
  ) {
    return c.json(
      {
        error: `Cannot book appointment: ${availability.closedReason || 'Doctor is not available on this date.'}`,
      },
      409
    );
  }

  const fitsWindow = availability.windows.some(
    (w) => startMin >= timeToMinutes(w.startTime) && endMin <= timeToMinutes(w.endTime)
  );
  if (!fitsWindow) {
    return c.json(
      {
        error: 'Cannot book appointment: Selected time is outside the doctor’s scheduled availability for this date.',
      },
      409
    );
  }

  // Check closed holiday/exception (both full-day and partial-day emergency blocks)
  const closedExceptions = await c.env.DB.prepare(
    `SELECT start_time, end_time, reason FROM availability_exceptions
     WHERE clinic_id = ? AND exception_date = ? AND is_closed = 1 AND (doctor_id IS NULL OR doctor_id = ?)`
  )
    .bind(clinicId, d.appointmentDate, d.doctorId)
    .all<{ start_time: string | null; end_time: string | null; reason: string }>();

  for (const ex of closedExceptions.results) {
    const isFullDay = !ex.start_time || !ex.end_time;
    const overlapsPartial =
      ex.start_time &&
      ex.end_time &&
      startMin < timeToMinutes(ex.end_time) &&
      endMin > timeToMinutes(ex.start_time);
    if (isFullDay || overlapsPartial) {
      return c.json({ error: `Cannot book appointment: ${ex.reason || 'Clinic/doctor unavailable'}.` }, 409);
    }
  }

  // Server-side overlap check unless explicitly enabled by clinic settings
  const allowOverlap = settings?.allow_overlapping_appointments === 1;
  if (!allowOverlap) {
    const conflict = await c.env.DB.prepare(
      `SELECT id, start_time, end_time FROM appointments
       WHERE clinic_id = ? AND doctor_id = ? AND appointment_date = ?
         AND status NOT IN ('cancelled', 'no_show')
         AND start_time < ? AND end_time > ?
       LIMIT 1`
    )
      .bind(clinicId, d.doctorId, d.appointmentDate, endTime, d.startTime)
      .first<{ id: string; start_time: string; end_time: string }>();

    if (conflict) {
      return c.json(
        {
          error: `Scheduling conflict: ${doctor.display_name} already has an appointment from ${conflict.start_time} to ${conflict.end_time}.`,
        },
        409
      );
    }
  }

  // Queue number for this doctor + date
  const qRow = await c.env.DB.prepare(
    `SELECT COALESCE(MAX(queue_number), 0) AS max_q FROM appointments WHERE clinic_id = ? AND doctor_id = ? AND appointment_date = ?`
  )
    .bind(clinicId, d.doctorId, d.appointmentDate)
    .first<{ max_q: number }>();
  const queueNumber = (qRow?.max_q ?? 0) + 1;

  const apptId = generateId('apt');
  const bookingReference = generateBookingReference(d.appointmentDate);
  const waConsented = await hasPatientWhatsAppConsent(c.env.DB, clinicId, patient.id);

  try {
    await c.env.DB.prepare(
      `INSERT INTO appointments
       (id, clinic_id, patient_id, doctor_id, appointment_date, start_time, end_time, status, visit_type, reason, queue_number, booked_by_user_id, booking_reference, booking_source, whatsapp_consent)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'clinic_staff', ?)`
    )
      .bind(
        apptId,
        clinicId,
        d.patientId,
        d.doctorId,
        d.appointmentDate,
        d.startTime,
        endTime,
        d.status,
        d.visitType,
        d.reason,
        queueNumber,
        auth.user.id,
        bookingReference,
        waConsented ? 1 : 0
      )
      .run();
  } catch (err: any) {
    // Database partial unique index safeguard against simultaneous booking race conditions
    if (String(err?.message ?? '').includes('UNIQUE')) {
      return c.json({ error: 'This appointment slot was just booked. Please select another slot.' }, 409);
    }
    throw err;
  }

  await incrementUsageMetric(c.env.DB, clinicId, 'monthly_appointments', 1);

  const clinicRow = await c.env.DB.prepare(`SELECT name, timezone FROM clinics WHERE id = ?`)
    .bind(clinicId)
    .first<{ name: string; timezone: string }>();

  // Queue idempotent appointment confirmation notification (in-app + optional WhatsApp if consented)
  const lang = patient.preferred_language || 'en';
  const msgBody =
    lang === 'gu'
      ? `તમારી એપોઇન્ટમેન્ટ ${d.appointmentDate} ના રોજ ${d.startTime} વાગ્યે ${doctor.display_name} સાથે કન્ફર્મ થઈ છે (Ref: ${bookingReference}).`
      : `Your appointment with ${doctor.display_name} at ${clinicRow?.name || 'our clinic'} is confirmed for ${d.appointmentDate} at ${d.startTime} (Ref: ${bookingReference}).`;

  await c.env.DB.prepare(
    `INSERT OR IGNORE INTO notification_jobs
     (id, clinic_id, appointment_id, recipient_user_id, recipient_patient_id, recipient_address, channel, message_type, template_name, language, subject, body, scheduled_for, status, idempotency_key)
     VALUES (?, ?, ?, ?, ?, ?, 'in_app', 'appointment_confirmed', 'appointment_confirmed', ?, ?, ?, strftime('%Y-%m-%dT%H:%M:%fZ','now'), 'pending', ?)`
  )
    .bind(
      generateId('ntf'),
      clinicId,
      apptId,
      patient.user_id,
      patient.id,
      patient.phone,
      lang,
      lang === 'gu' ? 'એપોઇન્ટમેન્ટ કન્ફર્મ' : 'Appointment Confirmed',
      msgBody,
      `apt_confirm_${apptId}`
    )
    .run();

  if (waConsented && d.status === 'confirmed') {
    await scheduleAppointmentReminderJob(c.env.DB, c.env, {
      clinicId,
      appointmentId: apptId,
      patientId: patient.id,
      patientName: patient.full_name,
      patientPhone: patient.phone,
      doctorName: doctor.display_name,
      clinicName: clinicRow?.name || 'Clinic',
      appointmentDate: d.appointmentDate,
      startTime: d.startTime,
      bookingReference,
      language: lang,
      timezone: clinicRow?.timezone || 'Asia/Kolkata',
    });
  }

  await writeAuditLog(c.env.DB, {
    clinicId,
    actorUserId: auth.user.id,
    actorRole: auth.roleCode,
    action: 'appointment_booked',
    entityType: 'appointment',
    entityId: apptId,
    metadata: { appointmentDate: d.appointmentDate, startTime: d.startTime, doctorId: d.doctorId, bookingReference },
  });

  return c.json({ id: apptId, bookingReference, queueNumber, endTime }, 201);
});

// Update appointment status, check-in, reschedule, or cancel
const updateApptSchema = z.object({
  status: z
    .enum(['requested', 'confirmed', 'checked_in', 'in_consultation', 'completed', 'cancelled', 'no_show'])
    .optional(),
  appointmentDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  startTime: z.string().regex(/^\d{2}:\d{2}$/).optional(),
  endTime: z.string().regex(/^\d{2}:\d{2}$/).optional(),
  cancellationReason: z.string().max(240).optional(),
});

appointmentRoutes.patch('/api/appointments/:id', async (c) => {
  const ctx = await requireClinicPermission(c, PERMISSIONS.APPOINTMENTS_MANAGE);
  if (ctx instanceof Response) return ctx;
  const { auth, clinicId } = ctx;
  const apptId = c.req.param('id');

  const existing = await c.env.DB.prepare(
    `SELECT * FROM appointments WHERE id = ? AND clinic_id = ?`
  )
    .bind(apptId, clinicId)
    .first<Record<string, any>>();

  if (!existing) {
    return c.json({ error: 'Appointment not found in your clinic.' }, 404);
  }

  const body = await c.req.json().catch(() => null);
  const parsed = updateApptSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Invalid appointment update.' }, 400);
  }
  const d = parsed.data;

  // If rescheduling date or time, enforce server-side overlap check
  const nextDate = d.appointmentDate ?? existing.appointment_date;
  const nextStart = d.startTime ?? existing.start_time;
  const nextEnd = d.endTime ?? existing.end_time;
  const isRescheduling = d.appointmentDate !== undefined || d.startTime !== undefined;

  if (isRescheduling) {
    const conflict = await c.env.DB.prepare(
      `SELECT id FROM appointments
       WHERE clinic_id = ? AND doctor_id = ? AND appointment_date = ? AND id != ?
         AND status NOT IN ('cancelled', 'no_show')
         AND start_time < ? AND end_time > ?
       LIMIT 1`
    )
      .bind(clinicId, existing.doctor_id, nextDate, apptId, nextEnd, nextStart)
      .first();

    if (conflict) {
      return c.json({ error: 'Selected reschedule slot conflicts with an existing appointment.' }, 409);
    }
  }

  const checkedInAt = d.status === 'checked_in' ? new Date().toISOString() : existing.checked_in_at;
  const nextArrivalStatus =
    d.status === 'checked_in' ? 'staff_verified_checked_in' : existing.arrival_status || 'not_arrived';

  await c.env.DB.prepare(
    `UPDATE appointments
     SET status = COALESCE(?, status),
         appointment_date = ?,
         start_time = ?,
         end_time = ?,
         cancellation_reason = COALESCE(?, cancellation_reason),
         checked_in_at = ?,
         arrival_status = ?,
         updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
     WHERE id = ? AND clinic_id = ?`
  )
    .bind(
      d.status ?? null,
      nextDate,
      nextStart,
      nextEnd,
      d.cancellationReason ?? null,
      checkedInAt,
      nextArrivalStatus,
      apptId,
      clinicId
    )
    .run();

  // Handle reminder lifecycle & WhatsApp notifications on approve / cancel / reschedule
  const patient = await c.env.DB.prepare(
    `SELECT id, full_name, phone, preferred_language FROM patients WHERE id = ? AND clinic_id = ?`
  )
    .bind(existing.patient_id, clinicId)
    .first<{ id: string; full_name: string; phone: string; preferred_language: 'en' | 'gu' }>();
  const doctor = await c.env.DB.prepare(
    `SELECT display_name FROM doctor_profiles WHERE id = ? AND clinic_id = ?`
  )
    .bind(existing.doctor_id, clinicId)
    .first<{ display_name: string }>();
  const clinicRow = await c.env.DB.prepare(`SELECT name, timezone FROM clinics WHERE id = ?`)
    .bind(clinicId)
    .first<{ name: string; timezone: string }>();

  const ref = existing.booking_reference || apptId;
  const consented = patient ? await hasPatientWhatsAppConsent(c.env.DB, clinicId, patient.id) : false;

  if (d.status === 'cancelled' || d.status === 'no_show') {
    await cancelPendingAppointmentReminders(
      c.env.DB,
      clinicId,
      apptId,
      `Appointment marked as ${d.status}`
    );
    if (d.status === 'cancelled' && patient && consented) {
      await queueAppointmentWhatsAppMessage(c.env.DB, c.env, {
        clinicId,
        appointmentId: apptId,
        patientId: patient.id,
        recipientPhone: patient.phone,
        messageType: 'appointment_cancelled',
        language: patient.preferred_language || 'en',
        bodyText: `Your appointment at ${clinicRow?.name || 'our clinic'} with ${doctor?.display_name || 'your doctor'} on ${nextDate} at ${nextStart} (Ref: ${ref}) has been cancelled.${d.cancellationReason ? ` Reason: ${d.cancellationReason}` : ''}`,
        templateParams: [patient.full_name, clinicRow?.name || 'Clinic', doctor?.display_name || 'Doctor', nextDate, nextStart, ref],
        idempotencyKey: `wa_cancel_${clinicId}_${apptId}_${Date.now()}`,
        dispatchNow: true,
      });
    }
  } else if (isRescheduling) {
    await cancelPendingAppointmentReminders(c.env.DB, clinicId, apptId, 'Appointment rescheduled to a new slot');
    if (patient && consented) {
      await queueAppointmentWhatsAppMessage(c.env.DB, c.env, {
        clinicId,
        appointmentId: apptId,
        patientId: patient.id,
        recipientPhone: patient.phone,
        messageType: 'appointment_rescheduled',
        language: patient.preferred_language || 'en',
        bodyText: `Your appointment at ${clinicRow?.name || 'our clinic'} with ${doctor?.display_name || 'your doctor'} (Ref: ${ref}) has been rescheduled to ${nextDate} at ${nextStart}.`,
        templateParams: [patient.full_name, clinicRow?.name || 'Clinic', doctor?.display_name || 'Doctor', nextDate, nextStart, ref],
        idempotencyKey: `wa_resched_${clinicId}_${apptId}_${nextDate}_${nextStart}`,
        dispatchNow: true,
      });
      await scheduleAppointmentReminderJob(c.env.DB, c.env, {
        clinicId,
        appointmentId: apptId,
        patientId: patient.id,
        patientName: patient.full_name,
        patientPhone: patient.phone,
        doctorName: doctor?.display_name || 'Doctor',
        clinicName: clinicRow?.name || 'Clinic',
        appointmentDate: nextDate,
        startTime: nextStart,
        bookingReference: ref,
        language: patient.preferred_language || 'en',
        timezone: clinicRow?.timezone || 'Asia/Kolkata',
        scheduleVersion: `resched_${nextDate}_${nextStart}`,
      });
    }
  } else if (existing.status === 'requested' && d.status === 'confirmed' && patient && consented) {
    await queueAppointmentWhatsAppMessage(c.env.DB, c.env, {
      clinicId,
      appointmentId: apptId,
      patientId: patient.id,
      recipientPhone: patient.phone,
      messageType: 'appointment_confirmed',
      language: patient.preferred_language || 'en',
      bodyText: `Good news ${patient.full_name}! Your appointment at ${clinicRow?.name || 'our clinic'} with ${doctor?.display_name || 'your doctor'} on ${nextDate} at ${nextStart} is now CONFIRMED (Ref: ${ref}).`,
      templateParams: [patient.full_name, clinicRow?.name || 'Clinic', doctor?.display_name || 'Doctor', nextDate, nextStart, ref],
      idempotencyKey: `wa_approve_${clinicId}_${apptId}`,
      dispatchNow: true,
    });
    await scheduleAppointmentReminderJob(c.env.DB, c.env, {
      clinicId,
      appointmentId: apptId,
      patientId: patient.id,
      patientName: patient.full_name,
      patientPhone: patient.phone,
      doctorName: doctor?.display_name || 'Doctor',
      clinicName: clinicRow?.name || 'Clinic',
      appointmentDate: nextDate,
      startTime: nextStart,
      bookingReference: ref,
      language: patient.preferred_language || 'en',
      timezone: clinicRow?.timezone || 'Asia/Kolkata',
    });
  }

  await writeAuditLog(c.env.DB, {
    clinicId,
    actorUserId: auth.user.id,
    actorRole: auth.roleCode,
    action: d.status === 'checked_in' ? 'appointment_staff_checked_in' : 'appointment_updated',
    entityType: 'appointment',
    entityId: apptId,
    metadata: { status: d.status, rescheduled: isRescheduling, arrivalStatus: nextArrivalStatus },
  });

  return c.json({ ok: true });
});

export default appointmentRoutes;
