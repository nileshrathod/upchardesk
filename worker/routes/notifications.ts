import { Hono } from 'hono';
import { z } from 'zod';
import type { D1Database, WorkerEnv } from '../types.ts';
import type { AppVariables } from '../middleware/auth.ts';
import { requireClinicPermission } from '../middleware/auth.ts';
import { PERMISSIONS } from '../lib/rbac.ts';
import { generateId, hmacSha256Hex, timingSafeEqualHex } from '../lib/crypto.ts';
import { writeAuditLog } from '../lib/audit.ts';
import { checkClinicEntitlement } from '../lib/entitlements.ts';
import {
  DEFAULT_WHATSAPP_TEMPLATES,
  dispatchSingleWhatsAppJob,
  getClinicWhatsAppAccount,
  processWhatsAppWebhookPayload,
  sanitizeWhatsAppAccountForClient,
  saveClinicWhatsAppConfig,
  triggerArrivalCheckinPrompt,
} from '../lib/whatsapp.ts';

const notificationRoutes = new Hono<{ Bindings: WorkerEnv; Variables: AppVariables }>();

/**
 * Durable notification processor executed by Cloudflare Cron Trigger (`scheduled`)
 * AND exposed as a manual/on-demand recovery endpoint for local dev and ops.
 */
export async function processDueNotificationJobs(
  db: D1Database,
  env: WorkerEnv,
  clinicIdFilter?: string
): Promise<{
  processed: number;
  sent: number;
  devLogged: number;
  failed: number;
  retryScheduled: number;
  cancelled: number;
  expired: number;
}> {
  const nowIso = new Date().toISOString();

  // Safely mark expired pending jobs
  const expQuery = clinicIdFilter
    ? db
        .prepare(
          `UPDATE notification_jobs
           SET status = 'expired', delivery_state = 'cancelled', last_error = 'Job expired before dispatch window'
           WHERE clinic_id = ? AND status = 'pending' AND expires_at IS NOT NULL AND expires_at < ?`
        )
        .bind(clinicIdFilter, nowIso)
    : db
        .prepare(
          `UPDATE notification_jobs
           SET status = 'expired', delivery_state = 'cancelled', last_error = 'Job expired before dispatch window'
           WHERE status = 'pending' AND expires_at IS NOT NULL AND expires_at < ?`
        )
        .bind(nowIso);
  const expRes = await expQuery.run();

  const dueJobs = clinicIdFilter
    ? await db
        .prepare(
          `SELECT * FROM notification_jobs
           WHERE clinic_id = ? AND status = 'pending'
             AND scheduled_for <= ?
             AND (next_retry_at IS NULL OR next_retry_at <= ?)
             AND attempt_count < max_attempts
           ORDER BY scheduled_for ASC LIMIT 50`
        )
        .bind(clinicIdFilter, nowIso, nowIso)
        .all<Record<string, any>>()
    : await db
        .prepare(
          `SELECT * FROM notification_jobs
           WHERE status = 'pending'
             AND scheduled_for <= ?
             AND (next_retry_at IS NULL OR next_retry_at <= ?)
             AND attempt_count < max_attempts
           ORDER BY scheduled_for ASC LIMIT 50`
        )
        .bind(nowIso, nowIso)
        .all<Record<string, any>>();

  let sent = 0;
  let devLogged = 0;
  let failed = 0;
  let retryScheduled = 0;
  let cancelled = 0;

  for (const job of dueJobs.results) {
    if (job.channel === 'whatsapp') {
      const res = await dispatchSingleWhatsAppJob(db, env, job);
      if (res.outcome === 'sent') sent++;
      else if (res.outcome === 'dev_logged') devLogged++;
      else if (res.outcome === 'retry_scheduled') retryScheduled++;
      else if (res.outcome === 'cancelled') cancelled++;
      else failed++;
      continue;
    }

    const attemptCount = Number(job.attempt_count) + 1;

    if (job.channel === 'in_app') {
      await db
        .prepare(
          `UPDATE notification_jobs SET status = 'sent', delivery_state = 'delivered', attempt_count = ?, completed_at = ? WHERE id = ?`
        )
        .bind(attemptCount, nowIso, job.id)
        .run();
      await db
        .prepare(
          `INSERT INTO message_logs (id, clinic_id, notification_job_id, channel, recipient_address, delivery_status)
           VALUES (?, ?, ?, 'in_app', ?, 'delivered')`
        )
        .bind(generateId('mlg'), job.clinic_id, job.id, job.recipient_address)
        .run();
      sent++;
      continue;
    }

    // Email channel fallback
    await db
      .prepare(
        `UPDATE notification_jobs SET status = 'dev_logged', delivery_state = 'dev_simulated', attempt_count = ?, completed_at = ? WHERE id = ?`
      )
      .bind(attemptCount, nowIso, job.id)
      .run();
    devLogged++;
  }

  return {
    processed: dueJobs.results.length,
    sent,
    devLogged,
    failed,
    retryScheduled,
    cancelled,
    expired: expRes.meta.changes ?? 0,
  };
}

// Medicine Schedules (strictly tied to finalized doctor-approved prescriptions)
notificationRoutes.get('/api/schedules', async (c) => {
  const ctx = await requireClinicPermission(c, PERMISSIONS.MEDICINE_SCHEDULES_MANAGE, { clinicalData: true });
  if (ctx instanceof Response) return ctx;
  const patientId = c.req.query('patientId') || '';

  const rows = patientId
    ? await c.env.DB.prepare(
        `SELECT ms.*, p.full_name AS patient_name, rx.prescription_number
         FROM medicine_schedules ms
         JOIN patients p ON p.id = ms.patient_id AND p.clinic_id = ms.clinic_id
         JOIN prescriptions rx ON rx.id = ms.prescription_id AND rx.clinic_id = ms.clinic_id
         WHERE ms.clinic_id = ? AND ms.patient_id = ?
         ORDER BY ms.created_at DESC`
      )
        .bind(ctx.clinicId, patientId)
        .all()
    : await c.env.DB.prepare(
        `SELECT ms.*, p.full_name AS patient_name, rx.prescription_number
         FROM medicine_schedules ms
         JOIN patients p ON p.id = ms.patient_id AND p.clinic_id = ms.clinic_id
         JOIN prescriptions rx ON rx.id = ms.prescription_id AND rx.clinic_id = ms.clinic_id
         WHERE ms.clinic_id = ?
         ORDER BY ms.created_at DESC LIMIT 60`
      )
        .bind(ctx.clinicId)
        .all();

  return c.json({ schedules: rows.results });
});

const createScheduleSchema = z.object({
  patientId: z.string().min(3),
  prescriptionId: z.string().min(3),
  prescriptionItemId: z.string().nullable().optional(),
  medicineName: z.string().min(1).max(200),
  doseInstructions: z.string().min(1).max(240),
  timesOfDay: z.array(z.string().regex(/^\d{2}:\d{2}$/)).min(1).max(6),
  startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  endDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  frequencyLabel: z.string().max(100).default('Twice daily'),
  specialInstructions: z.string().max(300).optional().default(''),
  preferredChannel: z.enum(['in_app', 'whatsapp', 'email']).default('in_app'),
});

notificationRoutes.post('/api/schedules', async (c) => {
  const ctx = await requireClinicPermission(c, PERMISSIONS.MEDICINE_SCHEDULES_MANAGE, { clinicalData: true });
  if (ctx instanceof Response) return ctx;
  const { auth, clinicId } = ctx;

  const body = await c.req.json().catch(() => null);
  const parsed = createScheduleSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Invalid medicine schedule details.', details: parsed.error.flatten() }, 400);
  }
  const d = parsed.data;

  // Verify prescription is finalized & doctor-approved inside THIS clinic
  const rx = await c.env.DB.prepare(
    `SELECT id, status, patient_id FROM prescriptions WHERE id = ? AND clinic_id = ?`
  )
    .bind(d.prescriptionId, clinicId)
    .first<{ id: string; status: string; patient_id: string }>();

  if (!rx || rx.patient_id !== d.patientId) {
    return c.json({ error: 'Linked prescription not found for this patient in your clinic.' }, 404);
  }
  if (rx.status !== 'finalized') {
    return c.json({ error: 'Medicine schedules can only be created from finalized, doctor-approved prescriptions.' }, 400);
  }

  const scheduleId = generateId('sch');
  await c.env.DB.prepare(
    `INSERT INTO medicine_schedules
     (id, clinic_id, patient_id, prescription_id, prescription_item_id, medicine_name, dose_instructions, times_of_day_json, start_date, end_date, frequency_label, special_instructions, preferred_channel, created_by_user_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  )
    .bind(
      scheduleId,
      clinicId,
      d.patientId,
      d.prescriptionId,
      d.prescriptionItemId ?? null,
      d.medicineName,
      d.doseInstructions,
      JSON.stringify(d.timesOfDay),
      d.startDate,
      d.endDate,
      d.frequencyLabel,
      d.specialInstructions,
      d.preferredChannel,
      auth.user.id
    )
    .run();

  // Queue initial reminder job with idempotency key
  const patient = await c.env.DB.prepare(`SELECT user_id, phone, preferred_language FROM patients WHERE id = ? AND clinic_id = ?`)
    .bind(d.patientId, clinicId)
    .first<{ user_id: string | null; phone: string; preferred_language: 'en' | 'gu' }>();

  if (patient) {
    const lang = patient.preferred_language || 'en';
    const msg =
      lang === 'gu'
        ? `દવાનો સમય: ${d.medicineName} — ${d.doseInstructions} (${d.timesOfDay.join(', ')})`
        : `Medicine Reminder: ${d.medicineName} — ${d.doseInstructions} (${d.timesOfDay.join(', ')})`;

    await c.env.DB.prepare(
      `INSERT OR IGNORE INTO notification_jobs
       (id, clinic_id, recipient_user_id, recipient_patient_id, recipient_address, channel, message_type, template_name, language, subject, body, scheduled_for, status, idempotency_key)
       VALUES (?, ?, ?, ?, ?, ?, 'medicine_reminder', 'medicine_reminder', ?, ?, ?, strftime('%Y-%m-%dT%H:%M:%fZ','now'), 'pending', ?)`
    )
      .bind(
        generateId('ntf'),
        clinicId,
        patient.user_id,
        d.patientId,
        patient.phone,
        d.preferredChannel,
        lang,
        lang === 'gu' ? 'દવા લેવાની યાદ' : 'Medicine Reminder',
        msg,
        `med_rem_${scheduleId}_${d.startDate}`
      )
      .run();
  }

  await writeAuditLog(c.env.DB, {
    clinicId,
    actorUserId: auth.user.id,
    actorRole: auth.roleCode,
    action: 'medicine_schedule_created',
    entityType: 'medicine_schedule',
    entityId: scheduleId,
    metadata: { prescriptionId: d.prescriptionId },
  });

  return c.json({ id: scheduleId }, 201);
});

// Notification Jobs, Queue Dispatch, Retries & Delivery Logs
notificationRoutes.get('/api/notifications/jobs', async (c) => {
  const ctx = await requireClinicPermission(c, PERMISSIONS.NOTIFICATIONS_VIEW);
  if (ctx instanceof Response) return ctx;

  const jobs = await c.env.DB.prepare(
    `SELECT nj.*, p.full_name AS patient_name
     FROM notification_jobs nj
     LEFT JOIN patients p ON p.id = nj.recipient_patient_id AND p.clinic_id = nj.clinic_id
     WHERE nj.clinic_id = ?
     ORDER BY nj.created_at DESC LIMIT 80`
  )
    .bind(ctx.clinicId)
    .all();

  const logs = await c.env.DB.prepare(
    `SELECT * FROM message_logs WHERE clinic_id = ? ORDER BY created_at DESC LIMIT 80`
  )
    .bind(ctx.clinicId)
    .all();

  return c.json({ jobs: jobs.results, logs: logs.results });
});

// Create a manual notification job (with duplicate prevention via idempotencyKey)
notificationRoutes.post('/api/notifications/jobs', async (c) => {
  const ctx = await requireClinicPermission(c, PERMISSIONS.NOTIFICATIONS_SEND);
  if (ctx instanceof Response) return ctx;

  const body = await c.req.json().catch(() => null);
  const schema = z.object({
    patientId: z.string().min(3),
    channel: z.enum(['in_app', 'whatsapp', 'email']).default('in_app'),
    messageType: z.string().min(2).max(60).default('appointment_reminder'),
    language: z.enum(['en', 'gu']).default('en'),
    subject: z.string().max(140).default('Clinic Reminder'),
    body: z.string().min(3).max(1000),
    idempotencyKey: z.string().min(4).max(120).optional(),
  });
  const parsed = schema.safeParse(body);
  if (!parsed.success) return c.json({ error: 'Invalid notification job payload.' }, 400);
  const d = parsed.data;

  const patient = await c.env.DB.prepare(
    `SELECT id, user_id, phone, email FROM patients WHERE id = ? AND clinic_id = ?`
  )
    .bind(d.patientId, ctx.clinicId)
    .first<{ id: string; user_id: string | null; phone: string; email: string }>();

  if (!patient) return c.json({ error: 'Patient not found in your clinic.' }, 404);

  const idempotencyKey = d.idempotencyKey || `${ctx.clinicId}_${d.patientId}_${d.messageType}_${Date.now()}`;
  const existing = await c.env.DB.prepare(
    `SELECT id, status FROM notification_jobs WHERE idempotency_key = ?`
  )
    .bind(idempotencyKey)
    .first<{ id: string; status: string }>();

  if (existing) {
    return c.json({ id: existing.id, deduplicated: true, status: existing.status }, 200);
  }

  const jobId = generateId('ntf');
  const address = d.channel === 'email' ? patient.email || patient.phone : patient.phone;

  await c.env.DB.prepare(
    `INSERT INTO notification_jobs
     (id, clinic_id, recipient_user_id, recipient_patient_id, recipient_address, channel, message_type, language, subject, body, scheduled_for, status, idempotency_key)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, strftime('%Y-%m-%dT%H:%M:%fZ','now'), 'pending', ?)`
  )
    .bind(
      jobId,
      ctx.clinicId,
      patient.user_id,
      patient.id,
      address,
      d.channel,
      d.messageType,
      d.language,
      d.subject,
      d.body,
      idempotencyKey
    )
    .run();

  return c.json({ id: jobId, deduplicated: false, status: 'pending' }, 201);
});

// On-demand fallback processor for clinic notification queue
notificationRoutes.post('/api/notifications/process', async (c) => {
  const ctx = await requireClinicPermission(c, PERMISSIONS.NOTIFICATIONS_SEND);
  if (ctx instanceof Response) return ctx;

  const summary = await processDueNotificationJobs(c.env.DB, c.env, ctx.clinicId);
  return c.json({ ok: true, summary });
});

// Retry a failed notification job
notificationRoutes.post('/api/notifications/jobs/:id/retry', async (c) => {
  const ctx = await requireClinicPermission(c, PERMISSIONS.NOTIFICATIONS_SEND);
  if (ctx instanceof Response) return ctx;
  const jobId = c.req.param('id');

  const job = await c.env.DB.prepare(
    `SELECT id, status FROM notification_jobs WHERE id = ? AND clinic_id = ?`
  )
    .bind(jobId, ctx.clinicId)
    .first<{ id: string; status: string }>();

  if (!job) return c.json({ error: 'Notification job not found.' }, 404);

  await c.env.DB.prepare(
    `UPDATE notification_jobs SET status = 'pending', attempt_count = 0, last_error = '' WHERE id = ? AND clinic_id = ?`
  )
    .bind(jobId, ctx.clinicId)
    .run();

  const summary = await processDueNotificationJobs(c.env.DB, c.env, ctx.clinicId);
  return c.json({ ok: true, summary });
});

// Clinic Integrations (Official Meta WhatsApp Business Cloud API per tenant — never exposes tokens)
notificationRoutes.get('/api/integrations', async (c) => {
  const ctx = await requireClinicPermission(c, PERMISSIONS.INTEGRATIONS_MANAGE);
  if (ctx instanceof Response) return ctx;

  const accounts = await c.env.DB.prepare(
    `SELECT id, provider, mode, is_enabled, phone_number_id, business_account_id, display_phone_number,
            config_json, health_status, webhook_verified_at, last_error, last_checked_at, updated_at
     FROM integration_accounts WHERE clinic_id = ?`
  )
    .bind(ctx.clinicId)
    .all();

  const waAcct = await getClinicWhatsAppAccount(c.env.DB, ctx.clinicId);
  const waEntitlement = await checkClinicEntitlement(c.env.DB, ctx.clinicId, 'whatsapp_integration');
  const appUrl = (c.env.APP_URL || '').replace(/\/+$/, '');

  return c.json({
    accounts: accounts.results,
    whatsapp: sanitizeWhatsAppAccountForClient(waAcct),
    webhookUrl: appUrl ? `${appUrl}/api/webhooks/whatsapp` : '/api/webhooks/whatsapp',
    defaultTemplates: DEFAULT_WHATSAPP_TEMPLATES,
    whatsappEntitlement: waEntitlement,
    disclosure:
      'Optional Meta WhatsApp Business Platform messaging may incur Meta conversation charges and requires approved message templates. Core clinic workflows and QR booking operate fully even without WhatsApp.',
  });
});

notificationRoutes.put('/api/integrations/whatsapp', async (c) => {
  const ctx = await requireClinicPermission(c, PERMISSIONS.INTEGRATIONS_MANAGE);
  if (ctx instanceof Response) return ctx;
  const { auth, clinicId } = ctx;

  const body = await c.req.json().catch(() => null);
  const schema = z.object({
    mode: z.enum(['development', 'live']).default('development'),
    isEnabled: z.boolean().default(true),
    phoneNumberId: z.string().max(80).optional().default(''),
    businessAccountId: z.string().max(80).optional().default(''),
    displayPhoneNumber: z.string().max(32).optional().default(''),
    accessToken: z.string().max(600).optional(),
    clearAccessToken: z.boolean().optional(),
    templateMap: z.record(z.string(), z.string().max(100)).optional(),
  });
  const parsed = schema.safeParse(body);
  if (!parsed.success) return c.json({ error: 'Invalid WhatsApp integration settings.' }, 400);
  const d = parsed.data;

  if (d.mode === 'live') {
    const ent = await checkClinicEntitlement(c.env.DB, clinicId, 'whatsapp_integration');
    if (!ent.allowed) {
      return c.json({ error: ent.reason }, 403);
    }
  }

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
      actorRole: auth.roleCode,
      action: 'whatsapp_integration_updated',
      entityType: 'integration_account',
      entityId: clinicId,
      metadata: { mode: d.mode, isEnabled: d.isEnabled, hasToken: saved.hasAccessToken },
    });

    const updated = await getClinicWhatsAppAccount(c.env.DB, clinicId);
    return c.json({ ok: true, healthStatus: saved.healthStatus, whatsapp: sanitizeWhatsAppAccountForClient(updated) });
  } catch (err: any) {
    return c.json({ error: err?.message || 'Unable to save WhatsApp integration settings.' }, 409);
  }
});

// Clinic-scoped WhatsApp Communication Timeline for a specific appointment
notificationRoutes.get('/api/appointments/:id/communications', async (c) => {
  const ctx = await requireClinicPermission(c, PERMISSIONS.APPOINTMENTS_VIEW);
  if (ctx instanceof Response) return ctx;
  const apptId = c.req.param('id');

  const appt = await c.env.DB.prepare(
    `SELECT a.id, a.booking_reference, a.booking_source, a.status, a.whatsapp_consent,
            a.arrival_status, a.patient_reported_arrived_at, a.waiting_10_plus_minutes,
            a.waiting_reported_at, a.expected_arrival_note, a.checked_in_at,
            a.appointment_date, a.start_time, a.end_time,
            p.full_name AS patient_name, p.phone AS patient_phone,
            d.display_name AS doctor_name
     FROM appointments a
     JOIN patients p ON p.id = a.patient_id AND p.clinic_id = a.clinic_id
     JOIN doctor_profiles d ON d.id = a.doctor_id AND d.clinic_id = a.clinic_id
     WHERE a.id = ? AND a.clinic_id = ?`
  )
    .bind(apptId, ctx.clinicId)
    .first<Record<string, any>>();

  if (!appt) {
    return c.json({ error: 'Appointment not found in your clinic.' }, 404);
  }

  const [messages, session, waAcct] = await Promise.all([
    c.env.DB.prepare(
      `SELECT id, direction, provider_message_id, message_type, template_name, recipient_phone,
              body_preview, interactive_reply_id, interactive_reply_title, delivery_status,
              error_code, error_detail, needs_staff_review, event_timestamp, created_at
       FROM whatsapp_messages
       WHERE clinic_id = ? AND appointment_id = ?
       ORDER BY created_at ASC`
    )
      .bind(ctx.clinicId, apptId)
      .all(),
    c.env.DB.prepare(
      `SELECT id, state, expires_at, updated_at
       FROM whatsapp_checkin_sessions
       WHERE clinic_id = ? AND appointment_id = ?`
    )
      .bind(ctx.clinicId, apptId)
      .first(),
    getClinicWhatsAppAccount(c.env.DB, ctx.clinicId),
  ]);

  return c.json({
    appointment: appt,
    messages: messages.results,
    checkinSession: session,
    whatsappStatus: sanitizeWhatsAppAccountForClient(waAcct),
  });
});

// Trigger Message 1 (Arrival check-in question) for an appointment in this clinic
notificationRoutes.post('/api/appointments/:id/whatsapp/arrival-checkin', async (c) => {
  const ctx = await requireClinicPermission(c, PERMISSIONS.APPOINTMENTS_MANAGE);
  if (ctx instanceof Response) return ctx;
  const apptId = c.req.param('id');

  const res = await triggerArrivalCheckinPrompt(c.env.DB, c.env, ctx.clinicId, apptId);
  if (!res.ok) {
    return c.json({ error: res.error || 'Could not send arrival check-in prompt.' }, 400);
  }

  await writeAuditLog(c.env.DB, {
    clinicId: ctx.clinicId,
    actorUserId: ctx.auth.user.id,
    actorRole: ctx.auth.roleCode,
    action: 'whatsapp_arrival_prompt_triggered',
    entityType: 'appointment',
    entityId: apptId,
    metadata: { deliveryStatus: res.deliveryStatus },
  });

  return c.json(res, 201);
});

// Clinic-wide WhatsApp message timeline & staff review inbox (strictly clinic-isolated)
notificationRoutes.get('/api/whatsapp/messages', async (c) => {
  const ctx = await requireClinicPermission(c, PERMISSIONS.NOTIFICATIONS_VIEW);
  if (ctx instanceof Response) return ctx;

  const rows = await c.env.DB.prepare(
    `SELECT wm.*, p.full_name AS patient_name, a.booking_reference, a.appointment_date, a.start_time
     FROM whatsapp_messages wm
     LEFT JOIN patients p ON p.id = wm.patient_id AND p.clinic_id = wm.clinic_id
     LEFT JOIN appointments a ON a.id = wm.appointment_id AND a.clinic_id = wm.clinic_id
     WHERE wm.clinic_id = ?
     ORDER BY wm.created_at DESC LIMIT 120`
  )
    .bind(ctx.clinicId)
    .all();

  return c.json({ messages: rows.results });
});

// Official Meta WhatsApp Webhook Verification (GET) & Inbound / Delivery Status Callback (POST)
notificationRoutes.get('/api/webhooks/whatsapp', (c) => {
  const mode = c.req.query('hub.mode');
  const token = c.req.query('hub.verify_token');
  const challenge = c.req.query('hub.challenge');
  const expected = c.env.WHATSAPP_VERIFY_TOKEN;

  if (mode === 'subscribe' && expected && token && timingSafeEqualHex(token, expected) && challenge) {
    return c.text(challenge, 200);
  }
  return c.json({ error: 'Webhook verification failed.' }, 403);
});

notificationRoutes.post('/api/webhooks/whatsapp', async (c) => {
  const rawBody = await c.req.text();
  const signature = c.req.header('x-hub-signature-256') ?? '';
  const appSecret = c.env.WHATSAPP_APP_SECRET;

  if (appSecret) {
    const expected = `sha256=${await hmacSha256Hex(rawBody, appSecret)}`;
    if (!timingSafeEqualHex(signature, expected)) {
      return c.json({ error: 'Invalid webhook signature.' }, 401);
    }
  } else if ((c.env.APP_ENV ?? 'development') === 'production') {
    return c.json({ error: 'WHATSAPP_APP_SECRET not configured.' }, 503);
  }

  let parsedBody: Record<string, any> | null = null;
  try {
    parsedBody = JSON.parse(rawBody);
  } catch {
    return c.json({ error: 'Malformed JSON webhook payload.' }, 400);
  }

  if (!parsedBody || parsedBody.object !== 'whatsapp_business_account') {
    return c.json({ received: true, ignored: true });
  }

  const summary = await processWhatsAppWebhookPayload(c.env.DB, c.env, parsedBody);
  return c.json({ received: true, ...summary });
});

export default notificationRoutes;

