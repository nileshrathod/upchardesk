import type { D1Database, WorkerEnv } from '../types.ts';
import { decryptSecret, encryptSecret, generateId } from './crypto.ts';
import { formatIndianPhoneDisplay, normalizeIndianPhone } from './phone.ts';
import { writeAuditLog } from './audit.ts';

export type WhatsAppMessageType =
  | 'booking_request_ack'
  | 'appointment_confirmed'
  | 'appointment_reminder'
  | 'appointment_cancelled'
  | 'appointment_rescheduled'
  | 'arrival_question'
  | 'waiting_time_question'
  | 'eta_question'
  | 'followup_reminder'
  | 'clarification'
  | 'patient_reply'
  | 'opt_out';

export interface ClinicWhatsAppAccount {
  id: string;
  clinic_id: string;
  mode: 'development' | 'live';
  is_enabled: number;
  phone_number_id: string;
  business_account_id: string;
  display_phone_number: string;
  encrypted_access_token: string;
  config_json: string;
  health_status: string;
  webhook_verified_at: string | null;
  last_error: string;
  last_checked_at: string | null;
  updated_at: string;
}

export interface WhatsAppTemplateMap {
  booking_request_ack: string;
  appointment_confirmed: string;
  appointment_reminder: string;
  appointment_cancelled: string;
  appointment_rescheduled: string;
  arrival_question: string;
  followup_reminder: string;
}

export const DEFAULT_WHATSAPP_TEMPLATES: WhatsAppTemplateMap = {
  booking_request_ack: 'upchardesk_booking_request_ack',
  appointment_confirmed: 'upchardesk_appointment_confirmed',
  appointment_reminder: 'upchardesk_appointment_reminder',
  appointment_cancelled: 'upchardesk_appointment_cancelled',
  appointment_rescheduled: 'upchardesk_appointment_rescheduled',
  arrival_question: 'upchardesk_arrival_checkin',
  followup_reminder: 'upchardesk_followup_reminder',
};

const PERMANENT_META_ERROR_CODES = new Set([
  100, // Invalid parameter
  131009, // Parameter value not valid
  131026, // Message undeliverable / recipient not on WhatsApp
  131030, // Recipient phone not in allowed list (sandbox)
  131047, // Re-engagement message required (outside 24h window without template)
  131051, // Unsupported message type
  132000, // Template parameter mismatch
  132001, // Template does not exist / not approved
  132012, // Template format mismatch
  190, // Invalid / expired OAuth access token
]);

const DELIVERY_STATUS_RANK: Record<string, number> = {
  queued: 1,
  sending: 2,
  retry_scheduled: 2,
  dev_simulated: 3,
  not_connected: 3,
  sent: 4,
  delivered: 5,
  read: 6,
  failed: 7,
  cancelled: 7,
};

export function getMasterEncryptionKey(env: WorkerEnv): string {
  const configured = env.WHATSAPP_CREDENTIALS_KEY?.trim() || '';
  if (env.APP_ENV === 'production') {
    if (configured.length < 32) {
      throw new Error(
        'WHATSAPP_CREDENTIALS_KEY must be configured with at least 32 characters in production.'
      );
    }
    return configured;
  }
  return configured || env.SESSION_SECRET || 'upchardesk-dev-local-encryption-key';
}

export function toWhatsAppRecipientDigits(phone: string): string {
  const normalized = normalizeIndianPhone(phone);
  if (normalized) return normalized.replace(/^\+/, '');
  return String(phone ?? '').replace(/\D/g, '');
}

export function parseTemplatesFromConfig(configJson?: string | null): WhatsAppTemplateMap {
  try {
    const parsed = JSON.parse(configJson || '{}') as Record<string, any>;
    if (parsed && typeof parsed.templateMap === 'object' && parsed.templateMap) {
      return { ...DEFAULT_WHATSAPP_TEMPLATES, ...parsed.templateMap };
    }
  } catch {
    // fallback to defaults
  }
  return { ...DEFAULT_WHATSAPP_TEMPLATES };
}

export async function getClinicWhatsAppAccount(
  db: D1Database,
  clinicId: string
): Promise<ClinicWhatsAppAccount | null> {
  return db
    .prepare(
      `SELECT id, clinic_id, mode, is_enabled, phone_number_id, business_account_id,
              display_phone_number, encrypted_access_token, config_json, health_status,
              webhook_verified_at, last_error, last_checked_at, updated_at
       FROM integration_accounts
       WHERE clinic_id = ? AND provider = 'whatsapp_cloud'`
    )
    .bind(clinicId)
    .first<ClinicWhatsAppAccount>();
}

export function sanitizeWhatsAppAccountForClient(account: ClinicWhatsAppAccount | null) {
  if (!account) {
    return {
      isConnected: false,
      isEnabled: false,
      mode: 'development' as const,
      phoneNumberId: '',
      businessAccountId: '',
      displayPhoneNumber: '',
      hasAccessToken: false,
      healthStatus: 'not_configured',
      webhookVerifiedAt: null,
      lastError: '',
      templateMap: DEFAULT_WHATSAPP_TEMPLATES,
      updatedAt: null,
    };
  }
  const hasAccessToken = Boolean(account.encrypted_access_token);
  const isConnected =
    account.is_enabled === 1 &&
    (account.mode === 'live'
      ? Boolean(account.phone_number_id && hasAccessToken && account.health_status !== 'error')
      : true);

  return {
    id: account.id,
    isConnected,
    isEnabled: account.is_enabled === 1,
    mode: account.mode,
    phoneNumberId: account.phone_number_id || '',
    businessAccountId: account.business_account_id || '',
    displayPhoneNumber: account.display_phone_number || '',
    hasAccessToken,
    healthStatus: account.health_status || 'not_configured',
    webhookVerifiedAt: account.webhook_verified_at,
    lastError: account.last_error || '',
    templateMap: parseTemplatesFromConfig(account.config_json),
    updatedAt: account.updated_at,
  };
}

export async function saveClinicWhatsAppConfig(
  db: D1Database,
  env: WorkerEnv,
  clinicId: string,
  input: {
    mode: 'development' | 'live';
    isEnabled: boolean;
    phoneNumberId?: string;
    businessAccountId?: string;
    displayPhoneNumber?: string;
    accessToken?: string;
    clearAccessToken?: boolean;
    templateMap?: Partial<WhatsAppTemplateMap>;
  }
): Promise<{ healthStatus: string; hasAccessToken: boolean }> {
  const existing = await getClinicWhatsAppAccount(db, clinicId);
  const nextPhoneNumberId = (input.phoneNumberId ?? existing?.phone_number_id ?? '').trim();
  const nextWabaId = (input.businessAccountId ?? existing?.business_account_id ?? '').trim();
  const nextDisplayPhone = (input.displayPhoneNumber ?? existing?.display_phone_number ?? '').trim();

  // Enforce strict per-clinic uniqueness of WhatsApp Business Phone Number ID
  if (nextPhoneNumberId) {
    const conflict = await db
      .prepare(
        `SELECT clinic_id FROM integration_accounts
         WHERE provider = 'whatsapp_cloud' AND phone_number_id = ? AND clinic_id != ?`
      )
      .bind(nextPhoneNumberId, clinicId)
      .first<{ clinic_id: string }>();
    if (conflict) {
      throw new Error('This WhatsApp Phone Number ID is already connected to another clinic.');
    }
  }

  let nextEncryptedToken = existing?.encrypted_access_token ?? '';
  if (input.clearAccessToken) {
    nextEncryptedToken = '';
  } else if (input.accessToken && input.accessToken.trim().length > 0) {
    nextEncryptedToken = await encryptSecret(input.accessToken.trim(), getMasterEncryptionKey(env));
  }

  const mergedTemplates: WhatsAppTemplateMap = {
    ...parseTemplatesFromConfig(existing?.config_json),
    ...(input.templateMap || {}),
  };

  let existingCfg: Record<string, any> = {};
  try {
    existingCfg = JSON.parse(existing?.config_json || '{}');
  } catch {
    existingCfg = {};
  }
  const nextConfigJson = JSON.stringify({
    ...existingCfg,
    templates: Object.values(mergedTemplates),
    templateMap: mergedTemplates,
  });

  const hasAccessToken = Boolean(nextEncryptedToken);
  let healthStatus = 'not_configured';
  if (input.isEnabled) {
    if (input.mode === 'live') {
      healthStatus = nextPhoneNumberId && hasAccessToken ? 'healthy' : 'degraded';
    } else {
      healthStatus = 'healthy';
    }
  }

  if (existing) {
    await db
      .prepare(
        `UPDATE integration_accounts
         SET mode = ?, is_enabled = ?, phone_number_id = ?, business_account_id = ?,
             display_phone_number = ?, encrypted_access_token = ?, config_json = ?,
             health_status = ?, last_error = '', last_checked_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'),
             updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
         WHERE id = ? AND clinic_id = ?`
      )
      .bind(
        input.mode,
        input.isEnabled ? 1 : 0,
        nextPhoneNumberId,
        nextWabaId,
        nextDisplayPhone,
        nextEncryptedToken,
        nextConfigJson,
        healthStatus,
        existing.id,
        clinicId
      )
      .run();
  } else {
    await db
      .prepare(
        `INSERT INTO integration_accounts
         (id, clinic_id, provider, mode, is_enabled, phone_number_id, business_account_id, display_phone_number, encrypted_access_token, config_json, health_status)
         VALUES (?, ?, 'whatsapp_cloud', ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .bind(
        generateId('int'),
        clinicId,
        input.mode,
        input.isEnabled ? 1 : 0,
        nextPhoneNumberId,
        nextWabaId,
        nextDisplayPhone,
        nextEncryptedToken,
        nextConfigJson,
        healthStatus
      )
      .run();
  }

  return { healthStatus, hasAccessToken };
}

export async function hasPatientWhatsAppConsent(
  db: D1Database,
  clinicId: string,
  patientId: string
): Promise<boolean> {
  const row = await db
    .prepare(
      `SELECT granted FROM patient_consents
       WHERE clinic_id = ? AND patient_id = ? AND consent_type = 'whatsapp_notifications'`
    )
    .bind(clinicId, patientId)
    .first<{ granted: number }>();
  return row?.granted === 1;
}

/**
 * Resolves a clinic's local wall-clock date/time in a given IANA timezone to a UTC Date.
 */
function resolveLocalDateTimeInTimeZone(
  dateStr: string,
  timeStr: string,
  timezone: string
): Date {
  if (timezone === 'Asia/Kolkata' || timezone === 'Asia/Calcutta') {
    return new Date(`${dateStr}T${timeStr}:00+05:30`);
  }
  const [y, m, d] = dateStr.split('-').map(Number);
  const [hh, mm] = timeStr.split(':').map(Number);
  if (![y, m, d, hh, mm].every(Number.isFinite)) {
    return new Date(NaN);
  }
  const utcGuessMs = Date.UTC(y, m - 1, d, hh, mm, 0);
  try {
    const fmt = new Intl.DateTimeFormat('en-US', {
      timeZone: timezone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    });
    const parts = Object.fromEntries(
      fmt.formatToParts(new Date(utcGuessMs)).map((p) => [p.type, p.value])
    );
    const tzAsUtcMs = Date.UTC(
      Number(parts.year),
      Number(parts.month) - 1,
      Number(parts.day),
      Number(parts.hour),
      Number(parts.minute),
      Number(parts.second)
    );
    const offsetMs = tzAsUtcMs - utcGuessMs;
    return new Date(utcGuessMs - offsetMs);
  } catch {
    return new Date(`${dateStr}T${timeStr}:00+05:30`);
  }
}

/**
 * Computes UTC ISO timestamp for a clinic's appointment reminder
 * (e.g., 24 hours before `appointmentDate` + `startTime` in the clinic's timezone;
 * `hoursBefore = 0` computes the exact appointment start timestamp).
 */
export function computeReminderScheduledIso(
  appointmentDate: string,
  startTime: string,
  hoursBefore: number,
  timezone = 'Asia/Kolkata'
): string {
  const apptInstant = resolveLocalDateTimeInTimeZone(appointmentDate, startTime, timezone);
  if (Number.isNaN(apptInstant.getTime())) {
    return new Date().toISOString();
  }
  const safeHours = Number.isFinite(hoursBefore) ? Math.max(0, hoursBefore) : 0;
  const scheduledMs = apptInstant.getTime() - safeHours * 3600_000;
  return new Date(scheduledMs).toISOString();
}

export interface QueueWhatsAppOptions {
  clinicId: string;
  appointmentId?: string | null;
  patientId?: string | null;
  recipientUserId?: string | null;
  recipientPhone: string;
  messageType: WhatsAppMessageType;
  language?: 'en' | 'gu';
  bodyText: string;
  templateName?: string;
  templateParams?: string[];
  interactiveButtons?: Array<{ id: string; title: string }>;
  scheduledForIso?: string;
  expiresAtIso?: string | null;
  idempotencyKey: string;
  dispatchNow?: boolean;
  bypassConsentCheck?: boolean;
}

export async function queueAppointmentWhatsAppMessage(
  db: D1Database,
  env: WorkerEnv,
  opts: QueueWhatsAppOptions
): Promise<{
  jobId: string;
  messageId: string | null;
  deduplicated: boolean;
  deliveryStatus: string;
  providerMessageId?: string;
  errorDetail?: string;
}> {
  const existing = await db
    .prepare(`SELECT id, status, delivery_state, provider_message_id FROM notification_jobs WHERE idempotency_key = ?`)
    .bind(opts.idempotencyKey)
    .first<{ id: string; status: string; delivery_state: string; provider_message_id: string }>();

  if (existing) {
    return {
      jobId: existing.id,
      messageId: null,
      deduplicated: true,
      deliveryStatus: existing.delivery_state || existing.status,
      providerMessageId: existing.provider_message_id || undefined,
    };
  }

  const cleanPhone = formatIndianPhoneDisplay(opts.recipientPhone);
  const jobId = generateId('ntf');
  const messageId = generateId('wam');
  const nowIso = new Date().toISOString();
  const scheduledFor = opts.scheduledForIso || nowIso;

  const acct = await getClinicWhatsAppAccount(db, opts.clinicId);
  const templates = parseTemplatesFromConfig(acct?.config_json);
  const resolvedTemplate =
    opts.templateName ||
    (opts.messageType in templates
      ? templates[opts.messageType as keyof WhatsAppTemplateMap]
      : '');

  const payload = {
    kind: opts.interactiveButtons?.length ? 'interactive_buttons' : resolvedTemplate ? 'template' : 'text',
    templateName: resolvedTemplate,
    templateParams: opts.templateParams ?? [],
    interactiveButtons: opts.interactiveButtons ?? [],
    bypassConsentCheck: Boolean(opts.bypassConsentCheck),
  };

  await db
    .prepare(
      `INSERT INTO notification_jobs
       (id, clinic_id, appointment_id, recipient_user_id, recipient_patient_id, recipient_address,
        channel, message_type, template_name, language, subject, body, payload_json,
        scheduled_for, expires_at, status, delivery_state, max_attempts, idempotency_key)
       VALUES (?, ?, ?, ?, ?, ?, 'whatsapp', ?, ?, ?, ?, ?, ?, ?, ?, 'pending', 'queued', 3, ?)`
    )
    .bind(
      jobId,
      opts.clinicId,
      opts.appointmentId ?? null,
      opts.recipientUserId ?? null,
      opts.patientId ?? null,
      cleanPhone,
      opts.messageType,
      resolvedTemplate,
      opts.language ?? 'en',
      opts.messageType.replace(/_/g, ' '),
      opts.bodyText,
      JSON.stringify(payload),
      scheduledFor,
      opts.expiresAtIso ?? null,
      opts.idempotencyKey
    )
    .run();

  await db
    .prepare(
      `INSERT INTO whatsapp_messages
       (id, clinic_id, appointment_id, patient_id, notification_job_id, phone_number_id,
        direction, message_type, template_name, recipient_phone, body_preview, delivery_status, event_timestamp)
       VALUES (?, ?, ?, ?, ?, ?, 'outbound', ?, ?, ?, ?, 'queued', ?)`
    )
    .bind(
      messageId,
      opts.clinicId,
      opts.appointmentId ?? null,
      opts.patientId ?? null,
      jobId,
      acct?.phone_number_id ?? '',
      opts.messageType,
      resolvedTemplate,
      cleanPhone,
      opts.bodyText.slice(0, 500),
      nowIso
    )
    .run();

  if (opts.dispatchNow && scheduledFor <= nowIso) {
    const jobRow = await db.prepare(`SELECT * FROM notification_jobs WHERE id = ?`).bind(jobId).first<Record<string, any>>();
    if (jobRow) {
      const result = await dispatchSingleWhatsAppJob(db, env, jobRow);
      return {
        jobId,
        messageId,
        deduplicated: false,
        deliveryStatus: result.deliveryStatus,
        providerMessageId: result.providerMessageId,
        errorDetail: result.errorDetail,
      };
    }
  }

  return {
    jobId,
    messageId,
    deduplicated: false,
    deliveryStatus: 'queued',
  };
}

/**
 * Cancels all pending reminders for an appointment (e.g., on cancellation or rescheduling).
 */
export async function cancelPendingAppointmentReminders(
  db: D1Database,
  clinicId: string,
  appointmentId: string,
  reason = 'Appointment status changed'
): Promise<number> {
  const nowIso = new Date().toISOString();
  const res = await db
    .prepare(
      `UPDATE notification_jobs
       SET status = 'cancelled', delivery_state = 'cancelled', last_error = ?, completed_at = ?
       WHERE clinic_id = ? AND appointment_id = ? AND status = 'pending' AND message_type IN ('appointment_reminder', 'arrival_question')`
    )
    .bind(reason, nowIso, clinicId, appointmentId)
    .run();

  await db
    .prepare(
      `UPDATE whatsapp_messages
       SET delivery_status = 'cancelled', error_detail = ?, updated_at = ?
       WHERE clinic_id = ? AND appointment_id = ? AND direction = 'outbound'
         AND delivery_status IN ('queued', 'retry_scheduled') AND message_type IN ('appointment_reminder', 'arrival_question')`
    )
    .bind(reason, nowIso, clinicId, appointmentId)
    .run();

  await db
    .prepare(
      `UPDATE whatsapp_checkin_sessions
       SET state = 'cancelled', updated_at = ?
       WHERE clinic_id = ? AND appointment_id = ? AND state IN ('awaiting_arrival', 'awaiting_waiting_time', 'awaiting_eta')`
    )
    .bind(nowIso, clinicId, appointmentId)
    .run();

  return res.meta.changes ?? 0;
}

/**
 * Schedules a clinic-configured reminder (default 24h before appointment) if reminder_enabled = 1.
 */
export async function scheduleAppointmentReminderJob(
  db: D1Database,
  env: WorkerEnv,
  params: {
    clinicId: string;
    appointmentId: string;
    patientId: string;
    patientName: string;
    patientPhone: string;
    doctorName: string;
    clinicName: string;
    appointmentDate: string;
    startTime: string;
    bookingReference: string;
    language?: 'en' | 'gu';
    timezone?: string;
    scheduleVersion?: string;
  }
): Promise<{ scheduled: boolean; jobId?: string; scheduledFor?: string }> {
  const settings = await db
    .prepare(`SELECT reminder_enabled, reminder_hours_before FROM clinic_settings WHERE clinic_id = ?`)
    .bind(params.clinicId)
    .first<{ reminder_enabled: number; reminder_hours_before: number }>();

  if (!settings || settings.reminder_enabled !== 1) {
    return { scheduled: false };
  }

  const hoursBefore = Number(settings.reminder_hours_before || 24);
  const scheduledForIso = computeReminderScheduledIso(
    params.appointmentDate,
    params.startTime,
    hoursBefore,
    params.timezone || 'Asia/Kolkata'
  );
  // Expire reminder at appointment time so stale reminders never fire after the visit
  const expiresAtIso = computeReminderScheduledIso(
    params.appointmentDate,
    params.startTime,
    0,
    params.timezone || 'Asia/Kolkata'
  );

  // If appointment is already in the past, do not schedule
  if (expiresAtIso <= new Date().toISOString()) {
    return { scheduled: false };
  }

  const lang = params.language === 'gu' ? 'gu' : 'en';
  const bodyText =
    lang === 'gu'
      ? `યાદ અપાવવા: ${params.patientName}, તમારી ${params.clinicName} માં ${params.doctorName} સાથે એપોઇન્ટમેન્ટ ${params.appointmentDate} ના રોજ ${params.startTime} વાગ્યે છે (Ref: ${params.bookingReference}).`
      : `Reminder: Hello ${params.patientName}, your appointment at ${params.clinicName} with ${params.doctorName} is on ${params.appointmentDate} at ${params.startTime} (Ref: ${params.bookingReference}).`;

  const versionTag = params.scheduleVersion || `${params.appointmentDate}_${params.startTime}`;
  const res = await queueAppointmentWhatsAppMessage(db, env, {
    clinicId: params.clinicId,
    appointmentId: params.appointmentId,
    patientId: params.patientId,
    recipientPhone: params.patientPhone,
    messageType: 'appointment_reminder',
    language: lang,
    bodyText,
    templateParams: [
      params.patientName,
      params.clinicName,
      params.doctorName,
      params.appointmentDate,
      params.startTime,
      params.bookingReference,
    ],
    scheduledForIso,
    expiresAtIso,
    idempotencyKey: `wa_rem_${params.clinicId}_${params.appointmentId}_${versionTag}`,
    dispatchNow: false,
  });

  return { scheduled: true, jobId: res.jobId, scheduledFor: scheduledForIso };
}

/**
 * Dispatches Message 1 (Arrival question) for an appointment and creates/refreshes an active check-in session.
 */
export async function triggerArrivalCheckinPrompt(
  db: D1Database,
  env: WorkerEnv,
  clinicId: string,
  appointmentId: string
): Promise<{
  ok: boolean;
  sessionId?: string;
  deliveryStatus?: string;
  providerMessageId?: string;
  error?: string;
}> {
  const appt = await db
    .prepare(
      `SELECT a.id, a.clinic_id, a.patient_id, a.doctor_id, a.appointment_date, a.start_time, a.status,
              a.booking_reference, a.whatsapp_consent,
              p.full_name AS patient_name, p.phone AS patient_phone, p.phone_normalized, p.preferred_language,
              d.display_name AS doctor_name, c.name AS clinic_name
       FROM appointments a
       JOIN patients p ON p.id = a.patient_id AND p.clinic_id = a.clinic_id
       JOIN doctor_profiles d ON d.id = a.doctor_id AND d.clinic_id = a.clinic_id
       JOIN clinics c ON c.id = a.clinic_id
       WHERE a.id = ? AND a.clinic_id = ?`
    )
    .bind(appointmentId, clinicId)
    .first<Record<string, any>>();

  if (!appt) {
    return { ok: false, error: 'Appointment not found in this clinic.' };
  }
  if (['cancelled', 'no_show', 'completed'].includes(appt.status)) {
    return { ok: false, error: `Cannot send arrival check-in for ${appt.status} appointment.` };
  }

  const consented = await hasPatientWhatsAppConsent(db, clinicId, appt.patient_id);
  if (!consented) {
    return { ok: false, error: 'Patient has not granted WhatsApp communication consent (or opted out).' };
  }

  const acct = await getClinicWhatsAppAccount(db, clinicId);
  const phoneNormalized = appt.phone_normalized || normalizeIndianPhone(appt.patient_phone) || appt.patient_phone;
  const expiresAt = new Date(Date.now() + 6 * 3600_000).toISOString();

  // Upsert check-in session for this exact clinic + appointment
  const existingSession = await db
    .prepare(`SELECT id FROM whatsapp_checkin_sessions WHERE clinic_id = ? AND appointment_id = ?`)
    .bind(clinicId, appointmentId)
    .first<{ id: string }>();

  const sessionId = existingSession?.id || generateId('wcs');
  if (existingSession) {
    await db
      .prepare(
        `UPDATE whatsapp_checkin_sessions
         SET state = 'awaiting_arrival', phone_number_id = ?, expires_at = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
         WHERE id = ? AND clinic_id = ?`
      )
      .bind(acct?.phone_number_id ?? '', expiresAt, sessionId, clinicId)
      .run();
  } else {
    await db
      .prepare(
        `INSERT INTO whatsapp_checkin_sessions
         (id, clinic_id, appointment_id, patient_id, patient_phone_normalized, phone_number_id, state, expires_at)
         VALUES (?, ?, ?, ?, ?, ?, 'awaiting_arrival', ?)`
      )
      .bind(sessionId, clinicId, appointmentId, appt.patient_id, phoneNormalized, acct?.phone_number_id ?? '', expiresAt)
      .run();
  }

  const bodyText = `Hello ${appt.patient_name}, are you at ${appt.clinic_name} for your appointment with ${appt.doctor_name}?`;
  const sent = await queueAppointmentWhatsAppMessage(db, env, {
    clinicId,
    appointmentId,
    patientId: appt.patient_id,
    recipientPhone: appt.patient_phone,
    messageType: 'arrival_question',
    language: appt.preferred_language === 'gu' ? 'gu' : 'en',
    bodyText,
    interactiveButtons: [
      { id: `checkin_yes:${sessionId}`, title: 'Yes, I have arrived' },
      { id: `checkin_no:${sessionId}`, title: 'No, not yet' },
    ],
    idempotencyKey: `wa_arrival_${clinicId}_${appointmentId}_${Date.now()}`,
    dispatchNow: true,
    bypassConsentCheck: false,
  });

  if (sent.providerMessageId) {
    await db
      .prepare(`UPDATE whatsapp_checkin_sessions SET arrival_prompt_wamid = ? WHERE id = ? AND clinic_id = ?`)
      .bind(sent.providerMessageId, sessionId, clinicId)
      .run();
  }

  return {
    ok: true,
    sessionId,
    deliveryStatus: sent.deliveryStatus,
    providerMessageId: sent.providerMessageId,
    error: sent.errorDetail,
  };
}

/**
 * Builds the Meta WhatsApp Cloud API request body for template, interactive button, or text messages.
 */
export function buildMetaCloudApiPayload(
  recipientDigits: string,
  job: Record<string, any>
): Record<string, unknown> {
  let payload: Record<string, any> = {};
  try {
    payload = JSON.parse(job.payload_json || '{}');
  } catch {
    payload = {};
  }

  if (payload.kind === 'interactive_buttons' && Array.isArray(payload.interactiveButtons) && payload.interactiveButtons.length > 0) {
    return {
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to: recipientDigits,
      type: 'interactive',
      interactive: {
        type: 'button',
        body: { text: String(job.body || '').slice(0, 1024) },
        action: {
          buttons: payload.interactiveButtons.slice(0, 3).map((b: { id: string; title: string }) => ({
            type: 'reply',
            reply: {
              id: String(b.id).slice(0, 256),
              title: String(b.title).slice(0, 20),
            },
          })),
        },
      },
    };
  }

  if (payload.kind === 'template' && payload.templateName) {
    const langCode = job.language === 'gu' ? 'gu' : 'en';
    const params: string[] = Array.isArray(payload.templateParams) ? payload.templateParams : [];
    return {
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to: recipientDigits,
      type: 'template',
      template: {
        name: String(payload.templateName),
        language: { code: langCode },
        ...(params.length > 0
          ? {
              components: [
                {
                  type: 'body',
                  parameters: params.map((text) => ({ type: 'text', text: String(text).slice(0, 200) })),
                },
              ],
            }
          : {}),
      },
    };
  }

  return {
    messaging_product: 'whatsapp',
    recipient_type: 'individual',
    to: recipientDigits,
    type: 'text',
    text: {
      preview_url: false,
      body: String(job.body || '').slice(0, 1024),
    },
  };
}

/**
 * Executes a single WhatsApp job with strict consent check, appointment status recheck (for reminders),
 * honest connection/error reporting, and bounded backoff retries for retryable errors.
 */
export async function dispatchSingleWhatsAppJob(
  db: D1Database,
  env: WorkerEnv,
  job: Record<string, any>
): Promise<{
  outcome: 'sent' | 'dev_logged' | 'failed' | 'retry_scheduled' | 'cancelled' | 'not_connected';
  deliveryStatus: string;
  providerMessageId?: string;
  errorDetail?: string;
}> {
  const nowIso = new Date().toISOString();
  const attemptCount = Number(job.attempt_count || 0) + 1;
  const maxAttempts = Number(job.max_attempts || 3);

  let payloadMeta: Record<string, any> = {};
  try {
    payloadMeta = JSON.parse(job.payload_json || '{}');
  } catch {
    payloadMeta = {};
  }

  // 1. Recheck appointment status immediately before dispatching reminders/arrival prompts
  if (job.appointment_id && ['appointment_reminder', 'arrival_question', 'followup_reminder'].includes(job.message_type)) {
    const appt = await db
      .prepare(`SELECT status FROM appointments WHERE id = ? AND clinic_id = ?`)
      .bind(job.appointment_id, job.clinic_id)
      .first<{ status: string }>();

    if (!appt || ['cancelled', 'no_show', 'completed'].includes(appt.status)) {
      const reason = !appt ? 'Appointment no longer exists' : `Skipped because appointment is ${appt.status}`;
      await db
        .prepare(
          `UPDATE notification_jobs
           SET status = 'cancelled', delivery_state = 'cancelled', attempt_count = ?, last_error = ?, completed_at = ?
           WHERE id = ?`
        )
        .bind(attemptCount, reason, nowIso, job.id)
        .run();
      await db
        .prepare(
          `UPDATE whatsapp_messages
           SET delivery_status = 'cancelled', error_detail = ?, updated_at = ?
           WHERE notification_job_id = ? AND clinic_id = ?`
        )
        .bind(reason, nowIso, job.id, job.clinic_id)
        .run();
      return { outcome: 'cancelled', deliveryStatus: 'cancelled', errorDetail: reason };
    }
  }

  // 2. Respect patient consent & opt-out before sending
  if (job.recipient_patient_id && !payloadMeta.bypassConsentCheck) {
    const consented = await hasPatientWhatsAppConsent(db, job.clinic_id, job.recipient_patient_id);
    if (!consented) {
      const reason = 'Patient has not granted or has revoked WhatsApp consent.';
      await db
        .prepare(
          `UPDATE notification_jobs
           SET status = 'cancelled', delivery_state = 'cancelled', attempt_count = ?, last_error = ?, completed_at = ?
           WHERE id = ?`
        )
        .bind(attemptCount, reason, nowIso, job.id)
        .run();
      await db
        .prepare(
          `UPDATE whatsapp_messages
           SET delivery_status = 'cancelled', error_detail = ?, updated_at = ?
           WHERE notification_job_id = ? AND clinic_id = ?`
        )
        .bind(reason, nowIso, job.id, job.clinic_id)
        .run();
      return { outcome: 'cancelled', deliveryStatus: 'cancelled', errorDetail: reason };
    }
  }

  // 3. Load THIS clinic's own WhatsApp Business Platform configuration (strictly isolated)
  const acct = await getClinicWhatsAppAccount(db, job.clinic_id);
  if (!acct || acct.is_enabled === 0) {
    const msg = 'Clinic WhatsApp Business integration is not connected. Manual contact fallback available.';
    await db
      .prepare(
        `UPDATE notification_jobs
         SET status = 'failed', delivery_state = 'not_connected', attempt_count = ?, last_error = ?, completed_at = ?
         WHERE id = ?`
      )
      .bind(attemptCount, msg, nowIso, job.id)
      .run();
    await db
      .prepare(
        `UPDATE whatsapp_messages
         SET delivery_status = 'not_connected', error_code = 'NOT_CONNECTED', error_detail = ?, updated_at = ?
         WHERE notification_job_id = ? AND clinic_id = ?`
      )
      .bind(msg, nowIso, job.id, job.clinic_id)
      .run();
    await db
      .prepare(
        `INSERT INTO message_logs (id, clinic_id, notification_job_id, channel, recipient_address, delivery_status, error_code, error_detail)
         VALUES (?, ?, ?, 'whatsapp', ?, 'failed', 'NOT_CONNECTED', ?)`
      )
      .bind(generateId('mlg'), job.clinic_id, job.id, job.recipient_address, msg)
      .run();
    return { outcome: 'not_connected', deliveryStatus: 'not_connected', errorDetail: msg };
  }

  // 4. Development / Test mode — clearly labelled as dev_simulated, NEVER claims live WhatsApp delivery
  if (acct.mode === 'development') {
    const devWamid = `dev_wamid_${job.id}`;
    await db
      .prepare(
        `UPDATE notification_jobs
         SET status = 'dev_logged', delivery_state = 'dev_simulated', provider_message_id = ?,
             attempt_count = ?, completed_at = ?, last_error = ''
         WHERE id = ?`
      )
      .bind(devWamid, attemptCount, nowIso, job.id)
      .run();
    await db
      .prepare(
        `UPDATE whatsapp_messages
         SET delivery_status = 'dev_simulated', provider_message_id = ?, phone_number_id = ?,
             error_detail = 'Development mode only — not sent to Meta WhatsApp Cloud API', updated_at = ?
         WHERE notification_job_id = ? AND clinic_id = ?`
      )
      .bind(devWamid, acct.phone_number_id || '', nowIso, job.id, job.clinic_id)
      .run();
    await db
      .prepare(
        `INSERT INTO message_logs (id, clinic_id, notification_job_id, channel, provider_message_id, recipient_address, delivery_status, error_detail)
         VALUES (?, ?, ?, 'whatsapp', ?, ?, 'dev_simulated', 'Development mode only — not dispatched to live WhatsApp')`
      )
      .bind(generateId('mlg'), job.clinic_id, job.id, devWamid, job.recipient_address)
      .run();
    return { outcome: 'dev_logged', deliveryStatus: 'dev_simulated', providerMessageId: devWamid };
  }

  // 5. Live Meta WhatsApp Cloud API mode
  const decryptedToken = await decryptSecret(acct.encrypted_access_token, getMasterEncryptionKey(env));
  if (!acct.phone_number_id || !decryptedToken) {
    const errMsg = !acct.phone_number_id
      ? 'WhatsApp Phone Number ID is missing for this clinic.'
      : 'WhatsApp Business access token is missing or invalid for this clinic.';
    await db
      .prepare(
        `UPDATE notification_jobs
         SET status = 'failed', delivery_state = 'failed', attempt_count = ?, last_error = ?, completed_at = ?
         WHERE id = ?`
      )
      .bind(attemptCount, errMsg, nowIso, job.id)
      .run();
    await db
      .prepare(
        `UPDATE whatsapp_messages
         SET delivery_status = 'failed', error_code = 'CONFIG_MISSING', error_detail = ?, updated_at = ?
         WHERE notification_job_id = ? AND clinic_id = ?`
      )
      .bind(errMsg, nowIso, job.id, job.clinic_id)
      .run();
    await db
      .prepare(
        `UPDATE integration_accounts SET health_status = 'error', last_error = ?, last_checked_at = ? WHERE id = ?`
      )
      .bind(errMsg, nowIso, acct.id)
      .run();
    await db
      .prepare(
        `INSERT INTO message_logs (id, clinic_id, notification_job_id, channel, recipient_address, delivery_status, error_code, error_detail)
         VALUES (?, ?, ?, 'whatsapp', ?, 'failed', 'CONFIG_MISSING', ?)`
      )
      .bind(generateId('mlg'), job.clinic_id, job.id, job.recipient_address, errMsg)
      .run();
    return { outcome: 'failed', deliveryStatus: 'failed', errorDetail: errMsg };
  }

  const recipientDigits = toWhatsAppRecipientDigits(job.recipient_address);
  if (recipientDigits.length < 10) {
    const errMsg = 'Invalid recipient mobile number for WhatsApp delivery.';
    await db
      .prepare(
        `UPDATE notification_jobs
         SET status = 'failed', delivery_state = 'failed', attempt_count = ?, last_error = ?, completed_at = ?
         WHERE id = ?`
      )
      .bind(attemptCount, errMsg, nowIso, job.id)
      .run();
    await db
      .prepare(
        `UPDATE whatsapp_messages
         SET delivery_status = 'failed', error_code = 'INVALID_PHONE', error_detail = ?, updated_at = ?
         WHERE notification_job_id = ? AND clinic_id = ?`
      )
      .bind(errMsg, nowIso, job.id, job.clinic_id)
      .run();
    return { outcome: 'failed', deliveryStatus: 'failed', errorDetail: errMsg };
  }

  // Mark as sending
  await db
    .prepare(`UPDATE notification_jobs SET status = 'processing', delivery_state = 'sending', attempt_count = ? WHERE id = ?`)
    .bind(attemptCount, job.id)
    .run();
  await db
    .prepare(`UPDATE whatsapp_messages SET delivery_status = 'sending', updated_at = ? WHERE notification_job_id = ? AND clinic_id = ?`)
    .bind(nowIso, job.id, job.clinic_id)
    .run();

  const apiVersion = env.WHATSAPP_API_VERSION || 'v21.0';
  const baseUrl = (env.WHATSAPP_API_BASE_URL || 'https://graph.facebook.com').replace(/\/+$/, '');
  const versionedBase = /\/v\d+(\.\d+)?$/i.test(baseUrl) ? baseUrl : `${baseUrl}/${apiVersion}`;
  const endpoint = `${versionedBase}/${encodeURIComponent(acct.phone_number_id)}/messages`;
  const reqBody = buildMetaCloudApiPayload(recipientDigits, job);

  let statusCode = 0;
  let metaJson: Record<string, any> | null = null;
  let networkError = '';

  try {
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${decryptedToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(reqBody),
      signal: AbortSignal.timeout(15_000),
    });
    statusCode = res.status;
    metaJson = (await res.json().catch(() => null)) as Record<string, any> | null;
  } catch (err: any) {
    networkError = String(err?.message || 'Network error calling WhatsApp Cloud API');
  }

  if (statusCode >= 200 && statusCode < 300 && metaJson?.messages?.[0]?.id) {
    const wamid = String(metaJson.messages[0].id);
    await db
      .prepare(
        `UPDATE notification_jobs
         SET status = 'sent', delivery_state = 'sent', provider_message_id = ?, last_error = '', completed_at = ?
         WHERE id = ?`
      )
      .bind(wamid, nowIso, job.id)
      .run();
    await db
      .prepare(
        `UPDATE whatsapp_messages
         SET delivery_status = 'sent', provider_message_id = ?, phone_number_id = ?, error_code = '', error_detail = '', event_timestamp = ?, updated_at = ?
         WHERE notification_job_id = ? AND clinic_id = ?`
      )
      .bind(wamid, acct.phone_number_id, nowIso, nowIso, job.id, job.clinic_id)
      .run();
    await db
      .prepare(
        `UPDATE integration_accounts SET health_status = 'healthy', last_error = '', last_checked_at = ? WHERE id = ?`
      )
      .bind(nowIso, acct.id)
      .run();
    await db
      .prepare(
        `INSERT INTO message_logs (id, clinic_id, notification_job_id, channel, provider_message_id, recipient_address, delivery_status)
         VALUES (?, ?, ?, 'whatsapp', ?, ?, 'sent')`
      )
      .bind(generateId('mlg'), job.clinic_id, job.id, wamid, job.recipient_address)
      .run();
    return { outcome: 'sent', deliveryStatus: 'sent', providerMessageId: wamid };
  }

  // Classify permanent vs retryable failure
  const metaErrCode = Number(metaJson?.error?.code || 0);
  const safeErrDetail =
    networkError ||
    String(metaJson?.error?.message || `WhatsApp API returned HTTP ${statusCode || 500}`).slice(0, 240);
  const isPermanent =
    PERMANENT_META_ERROR_CODES.has(metaErrCode) ||
    (statusCode >= 400 && statusCode < 500 && statusCode !== 429);
  const shouldRetry = !isPermanent && attemptCount < maxAttempts;

  const backoffMinutes = Math.pow(2, attemptCount) * 2; // 4m, 8m
  const nextRetryIso = new Date(Date.now() + backoffMinutes * 60_000).toISOString();

  await db
    .prepare(
      `UPDATE notification_jobs
       SET status = ?, delivery_state = ?, next_retry_at = ?, last_error = ?, completed_at = ?
       WHERE id = ?`
    )
    .bind(
      shouldRetry ? 'pending' : 'failed',
      shouldRetry ? 'retry_scheduled' : 'failed',
      shouldRetry ? nextRetryIso : null,
      safeErrDetail,
      shouldRetry ? null : nowIso,
      job.id
    )
    .run();

  await db
    .prepare(
      `UPDATE whatsapp_messages
       SET delivery_status = ?, error_code = ?, error_detail = ?, updated_at = ?
       WHERE notification_job_id = ? AND clinic_id = ?`
    )
    .bind(
      shouldRetry ? 'retry_scheduled' : 'failed',
      String(metaErrCode || statusCode || 'NETWORK_ERROR'),
      safeErrDetail,
      nowIso,
      job.id,
      job.clinic_id
    )
    .run();

  if (metaErrCode === 190 || statusCode === 401) {
    await db
      .prepare(`UPDATE integration_accounts SET health_status = 'error', last_error = ?, last_checked_at = ? WHERE id = ?`)
      .bind('WhatsApp access token rejected by Meta. Please reconnect.', nowIso, acct.id)
      .run();
  }

  await db
    .prepare(
      `INSERT INTO message_logs (id, clinic_id, notification_job_id, channel, recipient_address, delivery_status, error_code, error_detail)
       VALUES (?, ?, ?, 'whatsapp', ?, 'failed', ?, ?)`
    )
    .bind(
      generateId('mlg'),
      job.clinic_id,
      job.id,
      job.recipient_address,
      String(metaErrCode || statusCode || 'NETWORK_ERROR'),
      safeErrDetail
    )
    .run();

  return {
    outcome: shouldRetry ? 'retry_scheduled' : 'failed',
    deliveryStatus: shouldRetry ? 'retry_scheduled' : 'failed',
    errorDetail: safeErrDetail,
  };
}

/**
 * Processes Meta WhatsApp Cloud API webhook payload (delivery status events + incoming patient replies).
 * Strictly resolves the target clinic from `metadata.phone_number_id` — NEVER allows cross-clinic access.
 */
export async function processWhatsAppWebhookPayload(
  db: D1Database,
  env: WorkerEnv,
  payload: Record<string, any>
): Promise<{
  statusUpdatesProcessed: number;
  inboundMessagesProcessed: number;
  duplicatesIgnored: number;
  unmappedPhoneNumberIds: number;
}> {
  let statusUpdatesProcessed = 0;
  let inboundMessagesProcessed = 0;
  let duplicatesIgnored = 0;
  let unmappedPhoneNumberIds = 0;

  const entries = Array.isArray(payload?.entry) ? payload.entry : [];
  for (const entry of entries) {
    const changes = Array.isArray(entry?.changes) ? entry.changes : [];
    for (const change of changes) {
      if (change?.field && change.field !== 'messages') continue;
      const value = change?.value;
      if (!value || typeof value !== 'object') continue;

      const phoneNumberId = String(value?.metadata?.phone_number_id ?? '').trim();
      if (!phoneNumberId) {
        unmappedPhoneNumberIds++;
        continue;
      }

      // Resolve clinic STRICTLY via verified phone_number_id stored in integration_accounts
      const acct = await db
        .prepare(
          `SELECT id, clinic_id, mode, is_enabled, phone_number_id
           FROM integration_accounts
           WHERE provider = 'whatsapp_cloud' AND phone_number_id = ?`
        )
        .bind(phoneNumberId)
        .first<{ id: string; clinic_id: string; mode: string; is_enabled: number; phone_number_id: string }>();

      if (!acct) {
        unmappedPhoneNumberIds++;
        continue;
      }

      const clinicId = acct.clinic_id;
      const nowIso = new Date().toISOString();

      await db
        .prepare(`UPDATE integration_accounts SET webhook_verified_at = COALESCE(webhook_verified_at, ?), last_checked_at = ? WHERE id = ?`)
        .bind(nowIso, nowIso, acct.id)
        .run();

      // A. Delivery Status Notifications (sent -> delivered -> read / failed)
      const statuses = Array.isArray(value.statuses) ? value.statuses : [];
      for (const st of statuses) {
        const wamid = String(st?.id ?? '').trim();
        const rawStatus = String(st?.status ?? '').toLowerCase();
        if (!wamid || !['sent', 'delivered', 'read', 'failed'].includes(rawStatus)) continue;

        const tsSeconds = Number(st?.timestamp || 0);
        const eventIso = tsSeconds > 0 ? new Date(tsSeconds * 1000).toISOString() : nowIso;
        const rank = DELIVERY_STATUS_RANK[rawStatus] ?? 1;
        const dedupKey = `st:${clinicId}:${wamid}:${rawStatus}`;

        const inserted = await db
          .prepare(
            `INSERT OR IGNORE INTO whatsapp_webhook_events
             (id, clinic_id, event_dedup_key, event_type, provider_message_id, status_rank, event_timestamp)
             VALUES (?, ?, ?, 'status', ?, ?, ?)`
          )
          .bind(generateId('wwe'), clinicId, dedupKey, wamid, rank, eventIso)
          .run();

        if ((inserted.meta.changes ?? 0) === 0) {
          duplicatesIgnored++;
          continue;
        }

        // Prevent out-of-order regression (e.g. a late 'sent' event arriving after 'delivered' or 'read')
        const existingMsg = await db
          .prepare(
            `SELECT id, delivery_status, notification_job_id, recipient_phone
             FROM whatsapp_messages
             WHERE clinic_id = ? AND direction = 'outbound' AND provider_message_id = ?`
          )
          .bind(clinicId, wamid)
          .first<{ id: string; delivery_status: string; notification_job_id: string | null; recipient_phone: string }>();

        if (!existingMsg) continue;

        const currentRank = DELIVERY_STATUS_RANK[existingMsg.delivery_status] ?? 0;
        const firstErr = Array.isArray(st?.errors) && st.errors[0] ? st.errors[0] : null;
        const errCode = firstErr ? String(firstErr.code ?? '') : '';
        const errDetail = firstErr ? String(firstErr.title || firstErr.message || '').slice(0, 240) : '';

        if (rank >= currentRank || rawStatus === 'failed') {
          await db
            .prepare(
              `UPDATE whatsapp_messages
               SET delivery_status = ?, error_code = CASE WHEN ? != '' THEN ? ELSE error_code END,
                   error_detail = CASE WHEN ? != '' THEN ? ELSE error_detail END,
                   event_timestamp = ?, updated_at = ?
               WHERE id = ? AND clinic_id = ?`
            )
            .bind(rawStatus, errCode, errCode, errDetail, errDetail, eventIso, nowIso, existingMsg.id, clinicId)
            .run();

          if (existingMsg.notification_job_id) {
            await db
              .prepare(
                `UPDATE notification_jobs
                 SET delivery_state = ?, status = CASE WHEN ? = 'failed' THEN 'failed' ELSE status END,
                     last_error = CASE WHEN ? != '' THEN ? ELSE last_error END
                 WHERE id = ? AND clinic_id = ?`
              )
              .bind(rawStatus, rawStatus, errDetail, errDetail, existingMsg.notification_job_id, clinicId)
              .run();
          }

          await db
            .prepare(
              `INSERT INTO message_logs (id, clinic_id, notification_job_id, channel, provider_message_id, recipient_address, delivery_status, error_code, error_detail)
               VALUES (?, ?, ?, 'whatsapp', ?, ?, ?, ?, ?)`
            )
            .bind(
              generateId('mlg'),
              clinicId,
              existingMsg.notification_job_id,
              wamid,
              existingMsg.recipient_phone,
              rawStatus,
              errCode,
              errDetail
            )
            .run();
        }
        statusUpdatesProcessed++;
      }

      // B. Inbound Patient Replies (interactive buttons or text)
      const messages = Array.isArray(value.messages) ? value.messages : [];
      for (const msg of messages) {
        const inboundWamid = String(msg?.id ?? '').trim();
        const fromRaw = String(msg?.from ?? '').trim();
        if (!inboundWamid || !fromRaw) continue;

        const tsSeconds = Number(msg?.timestamp || 0);
        const eventIso = tsSeconds > 0 ? new Date(tsSeconds * 1000).toISOString() : nowIso;
        const fromNormalized = normalizeIndianPhone(fromRaw) || `+${fromRaw.replace(/\D/g, '')}`;
        const fromDisplay = formatIndianPhoneDisplay(fromRaw);
        const replyToWamid = String(msg?.context?.id ?? '').trim();

        let replyId = '';
        let replyTitle = '';
        let textBody = '';

        if (msg?.type === 'interactive' && msg?.interactive?.button_reply) {
          replyId = String(msg.interactive.button_reply.id ?? '').trim();
          replyTitle = String(msg.interactive.button_reply.title ?? '').trim();
          textBody = replyTitle || replyId;
        } else if (msg?.type === 'button' && msg?.button) {
          replyId = String(msg.button.payload ?? '').trim();
          replyTitle = String(msg.button.text ?? '').trim();
          textBody = replyTitle || replyId;
        } else if (msg?.type === 'text' && msg?.text?.body) {
          textBody = String(msg.text.body).trim().slice(0, 500);
        } else {
          // Unsupported message media type — store metadata safely and skip automation
          textBody = `[Unsupported message type: ${String(msg?.type ?? 'unknown')}]`;
        }

        // Strict idempotency check per clinic + inbound wamid
        const existingInbound = await db
          .prepare(
            `SELECT id FROM whatsapp_messages WHERE clinic_id = ? AND direction = 'inbound' AND provider_message_id = ?`
          )
          .bind(clinicId, inboundWamid)
          .first<{ id: string }>();

        if (existingInbound) {
          duplicatesIgnored++;
          continue;
        }

        // Handle explicit OPT-OUT keywords first (STOP / UNSUBSCRIBE / OPT OUT)
        const upperText = textBody.toUpperCase().trim();
        if (['STOP', 'UNSUBSCRIBE', 'OPT OUT', 'OPTOUT', 'STOP WHATSAPP'].includes(upperText)) {
          const matchingPatients = await db
            .prepare(`SELECT id FROM patients WHERE clinic_id = ? AND phone_normalized = ?`)
            .bind(clinicId, fromNormalized)
            .all<{ id: string }>();

          for (const pat of matchingPatients.results) {
            await db
              .prepare(
                `INSERT INTO patient_consents (id, clinic_id, patient_id, consent_type, granted, revoked_at, source, notes)
                 VALUES (?, ?, ?, 'whatsapp_notifications', 0, ?, 'whatsapp_opt_out', 'Patient replied STOP on WhatsApp')
                 ON CONFLICT(clinic_id, patient_id, consent_type)
                 DO UPDATE SET granted = 0, revoked_at = excluded.revoked_at, source = 'whatsapp_opt_out',
                               notes = 'Patient replied STOP on WhatsApp', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')`
              )
              .bind(generateId('cns'), clinicId, pat.id, nowIso)
              .run();

            await db
              .prepare(
                `UPDATE notification_jobs
                 SET status = 'cancelled', delivery_state = 'cancelled', last_error = 'Patient opted out via WhatsApp STOP', completed_at = ?
                 WHERE clinic_id = ? AND recipient_patient_id = ? AND channel = 'whatsapp' AND status = 'pending'`
              )
              .bind(nowIso, clinicId, pat.id)
              .run();

            await db
              .prepare(
                `UPDATE whatsapp_messages
                 SET delivery_status = 'cancelled', error_detail = 'Patient opted out via WhatsApp STOP', updated_at = ?
                 WHERE clinic_id = ? AND patient_id = ? AND direction = 'outbound' AND delivery_status IN ('queued', 'retry_scheduled')`
              )
              .bind(nowIso, clinicId, pat.id)
              .run();

            await db
              .prepare(
                `UPDATE appointments
                 SET whatsapp_consent = 0, updated_at = ?
                 WHERE clinic_id = ? AND patient_id = ? AND status IN ('requested', 'confirmed', 'checked_in')`
              )
              .bind(nowIso, clinicId, pat.id)
              .run();

            await db
              .prepare(
                `UPDATE whatsapp_checkin_sessions
                 SET state = 'cancelled', updated_at = ?
                 WHERE clinic_id = ? AND patient_id = ? AND state IN ('awaiting_arrival', 'awaiting_waiting_time', 'awaiting_eta')`
              )
              .bind(nowIso, clinicId, pat.id)
              .run();
          }

          await db
            .prepare(
              `INSERT INTO whatsapp_messages
               (id, clinic_id, patient_id, phone_number_id, direction, provider_message_id, message_type, recipient_phone, body_preview, delivery_status, event_timestamp)
               VALUES (?, ?, ?, ?, 'inbound', ?, 'opt_out', ?, ?, 'received', ?)`
            )
            .bind(
              generateId('wam'),
              clinicId,
              matchingPatients.results[0]?.id ?? null,
              phoneNumberId,
              inboundWamid,
              fromDisplay,
              textBody,
              eventIso
            )
            .run();

          await writeAuditLog(db, {
            clinicId,
            actorRole: 'patient',
            action: 'whatsapp_patient_opt_out',
            entityType: 'patient_consent',
            entityId: matchingPatients.results[0]?.id ?? fromDisplay,
          });
          inboundMessagesProcessed++;
          continue;
        }

        // Resolve check-in session safely (1. button sessionId + sender phone, 2. context.id wamid + sender phone, 3. single unambiguous active session)
        let session: Record<string, any> | null = null;
        let parsedAction: 'checkin_yes' | 'checkin_no' | 'waiting_yes' | 'waiting_no' | null = null;
        let sessionIdFromButton = '';

        const btnMatch = replyId.match(/^(checkin_yes|checkin_no|waiting_yes|waiting_no):([a-z0-9_]+)$/i);
        if (btnMatch) {
          parsedAction = btnMatch[1].toLowerCase() as any;
          sessionIdFromButton = btnMatch[2];
          session = await db
            .prepare(
              `SELECT * FROM whatsapp_checkin_sessions
               WHERE id = ? AND clinic_id = ? AND patient_phone_normalized = ?`
            )
            .bind(sessionIdFromButton, clinicId, fromNormalized)
            .first<Record<string, any>>();
        } else if (replyToWamid) {
          session = await db
            .prepare(
              `SELECT * FROM whatsapp_checkin_sessions
               WHERE clinic_id = ? AND patient_phone_normalized = ? AND (arrival_prompt_wamid = ? OR waiting_prompt_wamid = ?)`
            )
            .bind(clinicId, fromNormalized, replyToWamid, replyToWamid)
            .first<Record<string, any>>();
        } else {
          // Only match by phone if there is EXACTLY ONE active unexpired session in THIS clinic
          const activeSessions = await db
            .prepare(
              `SELECT * FROM whatsapp_checkin_sessions
               WHERE clinic_id = ? AND patient_phone_normalized = ?
                 AND state IN ('awaiting_arrival', 'awaiting_waiting_time', 'awaiting_eta')
                 AND expires_at > ?
               ORDER BY updated_at DESC`
            )
            .bind(clinicId, fromNormalized, nowIso)
            .all<Record<string, any>>();

          if (activeSessions.results.length === 1) {
            session = activeSessions.results[0];
          } else if (activeSessions.results.length > 1) {
            // Ambiguous family/multiple appointments -> NEVER mutate an arbitrary appointment; flag for staff review!
            await db
              .prepare(
                `INSERT INTO whatsapp_messages
                 (id, clinic_id, phone_number_id, direction, provider_message_id, reply_to_provider_message_id,
                  message_type, recipient_phone, body_preview, interactive_reply_id, interactive_reply_title,
                  delivery_status, needs_staff_review, event_timestamp)
                 VALUES (?, ?, ?, 'inbound', ?, ?, 'patient_reply', ?, ?, ?, ?, 'received', 1, ?)`
              )
              .bind(
                generateId('wam'),
                clinicId,
                phoneNumberId,
                inboundWamid,
                replyToWamid,
                fromDisplay,
                textBody,
                replyId,
                replyTitle,
                eventIso
              )
              .run();

            await queueAppointmentWhatsAppMessage(db, env, {
              clinicId,
              recipientPhone: fromDisplay,
              messageType: 'clarification',
              bodyText:
                'We found multiple active appointments linked to this phone number. Please tap the button directly on the appointment message or confirm your booking reference at the clinic reception desk.',
              idempotencyKey: `wa_clarify_${clinicId}_${inboundWamid}`,
              dispatchNow: true,
              bypassConsentCheck: true,
            });
            inboundMessagesProcessed++;
            continue;
          }
        }

        // If no matching session in this clinic -> safely store for staff review without touching any appointment
        if (!session) {
          await db
            .prepare(
              `INSERT INTO whatsapp_messages
               (id, clinic_id, phone_number_id, direction, provider_message_id, reply_to_provider_message_id,
                message_type, recipient_phone, body_preview, interactive_reply_id, interactive_reply_title,
                delivery_status, needs_staff_review, event_timestamp)
               VALUES (?, ?, ?, 'inbound', ?, ?, 'patient_reply', ?, ?, ?, ?, 'received', 1, ?)`
            )
            .bind(
              generateId('wam'),
              clinicId,
              phoneNumberId,
              inboundWamid,
              replyToWamid,
              fromDisplay,
              textBody,
              replyId,
              replyTitle,
              eventIso
            )
            .run();
          inboundMessagesProcessed++;
          continue;
        }

        // Load appointment strictly inside THIS clinic and verify eligibility
        const appt = await db
          .prepare(
            `SELECT a.*, p.full_name AS patient_name, d.display_name AS doctor_name, c.name AS clinic_name
             FROM appointments a
             JOIN patients p ON p.id = a.patient_id AND p.clinic_id = a.clinic_id
             JOIN doctor_profiles d ON d.id = a.doctor_id AND d.clinic_id = a.clinic_id
             JOIN clinics c ON c.id = a.clinic_id
             WHERE a.id = ? AND a.clinic_id = ?`
          )
          .bind(session.appointment_id, clinicId)
          .first<Record<string, any>>();

        // Record inbound message on the appointment timeline
        const inboundMsgId = generateId('wam');
        const isExpiredOrInactive =
          !appt ||
          ['cancelled', 'no_show', 'completed'].includes(appt.status) ||
          session.state === 'cancelled' ||
          session.state === 'expired' ||
          (session.expires_at && session.expires_at < nowIso);

        await db
          .prepare(
            `INSERT INTO whatsapp_messages
             (id, clinic_id, appointment_id, patient_id, phone_number_id, direction, provider_message_id,
              reply_to_provider_message_id, message_type, recipient_phone, body_preview,
              interactive_reply_id, interactive_reply_title, delivery_status, needs_staff_review, event_timestamp)
             VALUES (?, ?, ?, ?, ?, 'inbound', ?, ?, 'patient_reply', ?, ?, ?, ?, 'received', ?, ?)`
          )
          .bind(
            inboundMsgId,
            clinicId,
            appt?.id ?? null,
            session.patient_id ?? null,
            phoneNumberId,
            inboundWamid,
            replyToWamid,
            fromDisplay,
            textBody,
            replyId,
            replyTitle,
            isExpiredOrInactive ? 1 : 0,
            eventIso
          )
          .run();

        if (isExpiredOrInactive || !appt) {
          inboundMessagesProcessed++;
          continue;
        }

        // Infer action from plain text if patient typed Yes/No instead of tapping button
        if (!parsedAction) {
          const lower = textBody.toLowerCase();
          if (session.state === 'awaiting_arrival') {
            if (/^(yes|y|arrived|here|yes, i have arrived)\b/.test(lower)) parsedAction = 'checkin_yes';
            else if (/^(no|n|not yet|no, not yet)\b/.test(lower)) parsedAction = 'checkin_no';
          } else if (session.state === 'awaiting_waiting_time') {
            if (/^(yes|y|10|longer)\b/.test(lower)) parsedAction = 'waiting_yes';
            else if (/^(no|n|less)\b/.test(lower)) parsedAction = 'waiting_no';
          }
        }

        // Process Check-in State Transitions
        if (parsedAction === 'checkin_yes' && session.state === 'awaiting_arrival') {
          // Record patient-reported arrival SEPARATELY from staff-verified checked_in status
          await db
            .prepare(
              `UPDATE appointments
               SET arrival_status = CASE WHEN arrival_status = 'staff_verified_checked_in' THEN arrival_status ELSE 'patient_reported_arrived' END,
                   patient_reported_arrived_at = COALESCE(patient_reported_arrived_at, ?),
                   updated_at = ?
               WHERE id = ? AND clinic_id = ?`
            )
            .bind(eventIso, nowIso, appt.id, clinicId)
            .run();

          await db
            .prepare(
              `UPDATE whatsapp_checkin_sessions
               SET state = 'awaiting_waiting_time', updated_at = ?
               WHERE id = ? AND clinic_id = ?`
            )
            .bind(nowIso, session.id, clinicId)
            .run();

          await writeAuditLog(db, {
            clinicId,
            actorRole: 'patient',
            action: 'whatsapp_patient_reported_arrived',
            entityType: 'appointment',
            entityId: appt.id,
            metadata: { arrivalStatus: 'patient_reported_arrived' },
          });

          // Send Message 2: Waiting-time question
          const waitSent = await queueAppointmentWhatsAppMessage(db, env, {
            clinicId,
            appointmentId: appt.id,
            patientId: appt.patient_id,
            recipientPhone: fromDisplay,
            messageType: 'waiting_time_question',
            bodyText: 'Have you been waiting for 10 minutes or longer?',
            interactiveButtons: [
              { id: `waiting_yes:${session.id}`, title: 'Yes' },
              { id: `waiting_no:${session.id}`, title: 'No' },
            ],
            idempotencyKey: `wa_wait_${clinicId}_${appt.id}_${session.id}`,
            dispatchNow: true,
            bypassConsentCheck: true,
          });

          if (waitSent.providerMessageId) {
            await db
              .prepare(`UPDATE whatsapp_checkin_sessions SET waiting_prompt_wamid = ? WHERE id = ? AND clinic_id = ?`)
              .bind(waitSent.providerMessageId, session.id, clinicId)
              .run();
          }
        } else if (parsedAction === 'checkin_no' && session.state === 'awaiting_arrival') {
          await db
            .prepare(
              `UPDATE appointments
               SET arrival_status = 'patient_not_yet_arrived', updated_at = ?
               WHERE id = ? AND clinic_id = ? AND arrival_status != 'staff_verified_checked_in'`
            )
            .bind(nowIso, appt.id, clinicId)
            .run();

          await db
            .prepare(
              `UPDATE whatsapp_checkin_sessions SET state = 'awaiting_eta', updated_at = ? WHERE id = ? AND clinic_id = ?`
            )
            .bind(nowIso, session.id, clinicId)
            .run();

          await queueAppointmentWhatsAppMessage(db, env, {
            clinicId,
            appointmentId: appt.id,
            patientId: appt.patient_id,
            recipientPhone: fromDisplay,
            messageType: 'eta_question',
            bodyText: `Thank you for letting us know. Your appointment with ${appt.doctor_name} remains active. Please reply with your expected arrival time if you are running late.`,
            idempotencyKey: `wa_eta_${clinicId}_${appt.id}_${session.id}`,
            dispatchNow: true,
            bypassConsentCheck: true,
          });
        } else if ((parsedAction === 'waiting_yes' || parsedAction === 'waiting_no') && session.state === 'awaiting_waiting_time') {
          const waitedTenPlus = parsedAction === 'waiting_yes' ? 1 : 0;
          await db
            .prepare(
              `UPDATE appointments
               SET waiting_10_plus_minutes = ?, waiting_reported_at = ?, updated_at = ?
               WHERE id = ? AND clinic_id = ?`
            )
            .bind(waitedTenPlus, eventIso, nowIso, appt.id, clinicId)
            .run();

          await db
            .prepare(
              `UPDATE whatsapp_checkin_sessions SET state = 'completed', updated_at = ? WHERE id = ? AND clinic_id = ?`
            )
            .bind(nowIso, session.id, clinicId)
            .run();

          await writeAuditLog(db, {
            clinicId,
            actorRole: 'patient',
            action: 'whatsapp_waiting_time_reported',
            entityType: 'appointment',
            entityId: appt.id,
            metadata: { waiting10PlusMinutes: waitedTenPlus === 1 },
          });
        } else if (session.state === 'awaiting_eta' && textBody) {
          await db
            .prepare(
              `UPDATE appointments
               SET expected_arrival_note = ?, updated_at = ?
               WHERE id = ? AND clinic_id = ?`
            )
            .bind(textBody.slice(0, 160), nowIso, appt.id, clinicId)
            .run();

          await db
            .prepare(
              `UPDATE whatsapp_checkin_sessions SET state = 'awaiting_arrival', updated_at = ? WHERE id = ? AND clinic_id = ?`
            )
            .bind(nowIso, session.id, clinicId)
            .run();
        }

        inboundMessagesProcessed++;
      }
    }
  }

  return {
    statusUpdatesProcessed,
    inboundMessagesProcessed,
    duplicatesIgnored,
    unmappedPhoneNumberIds,
  };
}
