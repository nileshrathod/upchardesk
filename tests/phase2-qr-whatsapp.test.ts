import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import path from 'node:path';
import workerApp from '../worker/app.ts';
import {
  LocalSqliteD1Adapter,
  applyMigrations,
  seedDevelopmentDemoData,
  seedReferenceData,
} from '../worker/db/sqlite-d1-adapter.ts';
import { decryptSecret, encryptSecret, hmacSha256Hex } from '../worker/lib/crypto.ts';
import { computeReminderScheduledIso, getMasterEncryptionKey } from '../worker/lib/whatsapp.ts';
import { processDueNotificationJobs } from '../worker/routes/notifications.ts';
import type { WorkerEnv } from '../worker/types.ts';

let db: LocalSqliteD1Adapter;
let env: WorkerEnv;

const WEBHOOK_APP_SECRET = 'meta-test-app-secret-2026';
const WEBHOOK_VERIFY_TOKEN = 'upchardesk-verify-token-2026';

// Captured mocked Meta Graph API outbound calls
const metaOutboundCalls: Array<{ url: string; auth: string; body: any }> = [];
let mockMetaResponder: (url: string, body: any) => { status: number; json: any } = () => ({
  status: 200,
  json: {
    messaging_product: 'whatsapp',
    messages: [{ id: `wamid.mock_${Date.now()}_${Math.random().toString(36).slice(2, 8)}` }],
  },
});

const originalFetch = globalThis.fetch;

async function req(
  urlPath: string,
  options: { method?: string; token?: string; body?: unknown; headers?: Record<string, string> } = {}
) {
  const headers: Record<string, string> = {
    Accept: 'application/json',
    ...options.headers,
  };
  if (options.token) headers['Authorization'] = `Bearer ${options.token}`;
  if (options.body !== undefined) headers['Content-Type'] = 'application/json';

  const request = new Request(`http://localhost:3000${urlPath}`, {
    method: options.method ?? 'GET',
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });
  const res = await workerApp.fetch(request, env);
  const text = await res.text();
  let json: any = {};
  try {
    json = JSON.parse(text);
  } catch {
    json = { raw: text };
  }
  return { status: res.status, json, text };
}

async function sendSignedWebhook(payload: Record<string, any>, secret = WEBHOOK_APP_SECRET) {
  const rawBody = JSON.stringify(payload);
  const sig = `sha256=${await hmacSha256Hex(rawBody, secret)}`;
  const request = new Request('http://localhost:3000/api/webhooks/whatsapp', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Hub-Signature-256': sig,
    },
    body: rawBody,
  });
  const res = await workerApp.fetch(request, env);
  const json = await res.json().catch(() => ({}));
  return { status: res.status, json };
}

async function login(email: string, password: string): Promise<string> {
  const res = await req('/api/auth/login', { method: 'POST', body: { email, password } });
  expect(res.status).toBe(200);
  return res.json.token;
}

/**
 * Returns the next upcoming weekday (Mon-Sat) at least `daysAhead` days from now in YYYY-MM-DD.
 */
function nextScheduledDate(daysAhead = 3): string {
  const dt = new Date(Date.now() + daysAhead * 86400_000);
  while (dt.getUTCDay() === 0) {
    dt.setUTCDate(dt.getUTCDate() + 1);
  }
  return dt.toISOString().slice(0, 10);
}

/**
 * Returns the next Sunday (closed day in default Mon-Sat schedule) in YYYY-MM-DD.
 */
function nextSundayDate(): string {
  const dt = new Date(Date.now() + 2 * 86400_000);
  while (dt.getUTCDay() !== 0) {
    dt.setUTCDate(dt.getUTCDate() + 1);
  }
  return dt.toISOString().slice(0, 10);
}

beforeAll(async () => {
  db = new LocalSqliteD1Adapter(':memory:');
  await applyMigrations(db, path.resolve(process.cwd(), 'migrations'));
  await seedReferenceData(db);
  await seedDevelopmentDemoData(db);

  env = {
    DB: db,
    APP_ENV: 'development',
    APP_URL: 'https://upchardesk.example',
    PRIMARY_DOMAIN: 'localhost:3000',
    SESSION_SECRET: 'test-session-signing-secret',
    WHATSAPP_CREDENTIALS_KEY: 'test-aes-gcm-master-key-for-whatsapp-tokens',
    WHATSAPP_APP_SECRET: WEBHOOK_APP_SECRET,
    WHATSAPP_VERIFY_TOKEN: WEBHOOK_VERIFY_TOKEN,
    WHATSAPP_API_BASE_URL: 'https://graph.facebook.com/v21.0',
    PAYMENT_PROVIDER: 'manual',
  };

  vi.stubGlobal('fetch', async (input: any, init?: any) => {
    const url = typeof input === 'string' ? input : input?.url || '';
    if (url.startsWith('https://graph.facebook.com/')) {
      const parsedBody = init?.body ? JSON.parse(String(init.body)) : {};
      const auth = String(init?.headers?.Authorization || init?.headers?.authorization || '');
      metaOutboundCalls.push({ url, auth, body: parsedBody });
      const mock = mockMetaResponder(url, parsedBody);
      return new Response(JSON.stringify(mock.json), {
        status: mock.status,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    return originalFetch(input, init);
  });
});

beforeEach(() => {
  metaOutboundCalls.length = 0;
  mockMetaResponder = () => ({
    status: 200,
    json: {
      messaging_product: 'whatsapp',
      messages: [{ id: `wamid.mock_${Date.now()}_${Math.random().toString(36).slice(2, 8)}` }],
    },
  });
});

afterAll(() => {
  vi.unstubAllGlobals();
  db.close();
});

describe('UpcharDesk Phase 2 — Clinic-Specific QR Booking & Two-Way WhatsApp Integration (Scenarios A–H)', () => {
  let superAdminToken = '';
  let clinicAId = '';
  let clinicAPublicId = '';
  let clinicADoctorId = '';
  let clinicAToken = '';
  const clinicAPhoneNumberId = '100011112222333';
  const clinicAAccessToken = 'EAAG_CLINIC_A_SECRET_SYSTEM_TOKEN_999';

  let clinicBId = '';
  let clinicBPublicId = '';
  let clinicBDoctorId = '';
  let clinicBToken = '';
  const clinicBPhoneNumberId = '900088887777666';

  let sharedClinicABookingId = '';
  let sharedClinicAWamid = '';

  it('Scenario A: Super-admin creates Pilot Clinic A, generates unique QR URL, configures encrypted WhatsApp, and safely regenerates QR ID', async () => {
    superAdminToken = await login('superadmin@upchardesk.example', 'ClinicDemo#2026');

    // Create Pilot Clinic A
    const createA = await req('/api/superadmin/clinics', {
      method: 'POST',
      token: superAdminToken,
      body: {
        name: 'Dhanvantari Pilot Ayurveda Clinic',
        city: 'Rajkot',
        state: 'Gujarat',
        address: '12 Kalawad Road, Near KKV Hall, Rajkot',
        phone: '9825012345',
        defaultLanguage: 'en',
        bookingConfirmationMode: 'auto_confirm',
        publicBookingActive: true,
        publicBookingInstructions: 'Please arrive 10 minutes before your appointment.',
        reminderEnabled: true,
        reminderHoursBefore: 24,
        ownerName: 'Dr. Hemant Vyas',
        ownerEmail: 'dr.vyas@dhanvantaripilot.example',
        ownerPassword: 'PilotClinic#2026',
        doctorQualifications: 'BAMS, MD (Ayurveda)',
        doctorSpecialization: 'Panchakarma & General Medicine',
        createDefaultSchedule: true,
      },
    });
    expect(createA.status).toBe(201);
    expect(createA.json.publicBookingId).toMatch(/^dhanvantari-/);
    expect(createA.json.publicBookingPath).toBe(`/book/${createA.json.publicBookingId}`);
    clinicAId = createA.json.id;
    clinicAPublicId = createA.json.publicBookingId;
    clinicADoctorId = createA.json.doctorId;

    // Configure Clinic A's isolated WhatsApp Cloud API credentials (encrypted at rest)
    const waSave = await req(`/api/superadmin/clinics/${clinicAId}/whatsapp`, {
      method: 'PUT',
      token: superAdminToken,
      body: {
        mode: 'live',
        isEnabled: true,
        phoneNumberId: clinicAPhoneNumberId,
        businessAccountId: 'waba_clinic_a_001',
        displayPhoneNumber: '+91 98250 12345',
        accessToken: clinicAAccessToken,
      },
    });
    expect(waSave.status).toBe(200);
    expect(waSave.json.healthStatus).toBe('healthy');
    expect(waSave.json.whatsapp.isConnected).toBe(true);
    expect(waSave.json.whatsapp.hasAccessToken).toBe(true);
    // CRITICAL: raw access token must NEVER be returned to client
    expect(JSON.stringify(waSave.json)).not.toContain(clinicAAccessToken);

    // Verify DB stores ciphertext, NOT plaintext token
    const rawRow = await db
      .prepare(`SELECT encrypted_access_token FROM integration_accounts WHERE clinic_id = ? AND provider = 'whatsapp_cloud'`)
      .bind(clinicAId)
      .first<{ encrypted_access_token: string }>();
    expect(rawRow?.encrypted_access_token).toBeTruthy();
    expect(rawRow?.encrypted_access_token).toContain('aes256gcm$');
    expect(rawRow?.encrypted_access_token).not.toContain(clinicAAccessToken);

    // Regenerating publicBookingId without explicit confirmation is rejected
    const badRegen = await req(`/api/superadmin/clinics/${clinicAId}/booking-id/regenerate`, {
      method: 'POST',
      token: superAdminToken,
      body: { confirmInvalidatePrevious: false },
    });
    expect(badRegen.status).toBe(400);

    // Regenerate with explicit confirmation -> old QR returns 410, new QR works
    const oldPublicId = clinicAPublicId;
    const goodRegen = await req(`/api/superadmin/clinics/${clinicAId}/booking-id/regenerate`, {
      method: 'POST',
      token: superAdminToken,
      body: { confirmInvalidatePrevious: true },
    });
    expect(goodRegen.status).toBe(200);
    expect(goodRegen.json.publicBookingId).not.toBe(oldPublicId);
    clinicAPublicId = goodRegen.json.publicBookingId;

    const retiredResp = await req(`/api/public/book/${oldPublicId}`);
    expect(retiredResp.status).toBe(410);
    expect(retiredResp.json.code).toBe('QR_REGENERATED');

    const freshResp = await req(`/api/public/book/${clinicAPublicId}`);
    expect(freshResp.status).toBe(200);
    expect(freshResp.json.clinic.name).toBe('Dhanvantari Pilot Ayurveda Clinic');
    // Internal DB clinic ID must never be exposed in public booking payload
    expect(JSON.stringify(freshResp.json)).not.toContain(clinicAId);

    clinicAToken = await login('dr.vyas@dhanvantaripilot.example', 'PilotClinic#2026');
  });

  it('Scenario B: Patient scans Clinic A QR, sees only Clinic A, books open slot, and appointment appears in Clinic A dashboard', async () => {
    const landing = await req(`/api/public/book/${clinicAPublicId}`);
    expect(landing.status).toBe(200);
    expect(landing.json.clinic.name).toBe('Dhanvantari Pilot Ayurveda Clinic');
    expect(landing.json.doctors).toHaveLength(1);
    expect(landing.json.doctors[0].id).toBe(clinicADoctorId);
    // Must not expose any other clinic
    expect(JSON.stringify(landing.json)).not.toContain('Arogya Vaidya');
    expect(JSON.stringify(landing.json)).not.toContain('Prakriti');

    const visitDate = nextScheduledDate(4);
    const slotsRes = await req(
      `/api/public/book/${clinicAPublicId}/slots?doctorId=${clinicADoctorId}&date=${visitDate}`
    );
    expect(slotsRes.status).toBe(200);
    expect(slotsRes.json.slots.length).toBeGreaterThan(0);
    const firstSlot = slotsRes.json.slots.find((s: any) => s.available);
    expect(firstSlot).toBeTruthy();

    const bookRes = await req(`/api/public/book/${clinicAPublicId}/appointments`, {
      method: 'POST',
      headers: { 'Idempotency-Key': 'idem-scenario-b-1' },
      body: {
        fullName: 'Nisha Patel',
        countryCode: '+91',
        phone: '9898123456',
        doctorId: clinicADoctorId,
        appointmentDate: visitDate,
        startTime: firstSlot.startTime,
        reason: 'Acidity and indigestion follow-up',
        bookedOnBehalf: true,
        bookedByName: 'Kiran Patel',
        bookedByRelation: 'Husband',
        preferredLanguage: 'en',
        whatsappConsent: true,
      },
    });
    expect(bookRes.status).toBe(201);
    expect(bookRes.json.status).toBe('confirmed');
    expect(bookRes.json.bookingStateLabel).toBe('Appointment Confirmed');
    expect(bookRes.json.bookingReference).toMatch(/^UD-/);
    expect(bookRes.json.whatsapp.deliveryStatus).toBe('sent');
    expect(bookRes.json.whatsapp.reminderScheduled).toBe(true);
    sharedClinicABookingId = bookRes.json.id;

    // Verify outbound WhatsApp used Clinic A's own phoneNumberId and token
    expect(metaOutboundCalls.length).toBe(1);
    expect(metaOutboundCalls[0].url).toContain(`/${clinicAPhoneNumberId}/messages`);
    expect(metaOutboundCalls[0].auth).toBe(`Bearer ${clinicAAccessToken}`);

    // Capture the provider wamid for Scenario E webhook tests
    const comms = await req(`/api/appointments/${sharedClinicABookingId}/communications`, {
      token: clinicAToken,
    });
    expect(comms.status).toBe(200);
    const confirmMsg = comms.json.messages.find((m: any) => m.message_type === 'appointment_confirmed');
    const reminderMsg = comms.json.messages.find((m: any) => m.message_type === 'appointment_reminder');
    expect(confirmMsg).toBeTruthy();
    expect(confirmMsg.delivery_status).toBe('sent');
    expect(reminderMsg).toBeTruthy();
    expect(reminderMsg.delivery_status).toBe('queued');
    sharedClinicAWamid = confirmMsg.provider_message_id;
    expect(sharedClinicAWamid).toMatch(/^wamid\./);

    // Immediately visible in Clinic A's dashboard
    const dashA = await req(`/api/clinic/dashboard?date=${visitDate}`, { token: clinicAToken });
    expect(dashA.status).toBe(200);
    expect(dashA.json.stats.qrBookingsToday).toBeGreaterThanOrEqual(1);
    const found = dashA.json.todayAppointments.find((a: any) => a.id === sharedClinicABookingId);
    expect(found).toBeTruthy();
    expect(found.booking_source).toBe('qr_public_booking');
    expect(found.booked_on_behalf).toBe(1);
    expect(found.booked_by_name).toBe('Kiran Patel');
    expect(found.latest_whatsapp_status).toBe('sent');
  });

  it('Scenario B2: Manual-approval mode saves QR booking as Pending Clinic Approval (requested) and sends confirmation only after clinic approves', async () => {
    // Switch Clinic A temporarily to manual_approval
    const patchMode = await req(`/api/superadmin/clinics/${clinicAId}`, {
      method: 'PATCH',
      token: superAdminToken,
      body: { bookingConfirmationMode: 'manual_approval' },
    });
    expect(patchMode.status).toBe(200);

    const visitDate = nextScheduledDate(5);
    const bookReq = await req(`/api/public/book/${clinicAPublicId}/appointments`, {
      method: 'POST',
      body: {
        fullName: 'Ramesh Desai',
        countryCode: '+91',
        phone: '9879112233',
        doctorId: clinicADoctorId,
        appointmentDate: visitDate,
        startTime: '10:10',
        reason: 'Knee stiffness',
        whatsappConsent: true,
      },
    });
    expect(bookReq.status).toBe(201);
    expect(bookReq.json.status).toBe('requested');
    expect(bookReq.json.bookingStateLabel).toBe('Pending Clinic Approval');
    expect(bookReq.json.whatsapp.reminderScheduled).toBe(false);

    // Clinic A staff approves requested booking -> confirmed + triggers WhatsApp confirmation
    metaOutboundCalls.length = 0;
    const approve = await req(`/api/appointments/${bookReq.json.id}`, {
      method: 'PATCH',
      token: clinicAToken,
      body: { status: 'confirmed' },
    });
    expect(approve.status).toBe(200);
    expect(metaOutboundCalls.length).toBe(1);
    expect(metaOutboundCalls[0].url).toContain(`/${clinicAPhoneNumberId}/messages`);

    // Restore Clinic A back to auto_confirm
    await req(`/api/superadmin/clinics/${clinicAId}`, {
      method: 'PATCH',
      token: superAdminToken,
      body: { bookingConfirmationMode: 'auto_confirm' },
    });
  });

  it('Scenario C: Multi-clinic strict tenant isolation between Clinic A and Clinic B', async () => {
    // Create Clinic B
    const createB = await req('/api/superadmin/clinics', {
      method: 'POST',
      token: superAdminToken,
      body: {
        name: 'Shreeji Ortho & General Clinic',
        city: 'Surat',
        state: 'Gujarat',
        address: '45 Ring Road, Surat',
        phone: '9825099887',
        defaultLanguage: 'en',
        ownerName: 'Dr. Kavita Shah',
        ownerEmail: 'dr.shah@shreejiclinic.example',
        ownerPassword: 'ClinicBPass#2026',
        createDefaultSchedule: true,
      },
    });
    expect(createB.status).toBe(201);
    clinicBId = createB.json.id;
    clinicBPublicId = createB.json.publicBookingId;
    clinicBDoctorId = createB.json.doctorId;
    clinicBToken = await login('dr.shah@shreejiclinic.example', 'ClinicBPass#2026');

    // Clinic B cannot steal Clinic A's Meta phone_number_id
    const dupPhoneId = await req(`/api/superadmin/clinics/${clinicBId}/whatsapp`, {
      method: 'PUT',
      token: superAdminToken,
      body: {
        mode: 'live',
        isEnabled: true,
        phoneNumberId: clinicAPhoneNumberId,
        accessToken: 'EAAG_CLINIC_B_TOKEN',
      },
    });
    expect(dupPhoneId.status).toBe(409);

    // Clinic B cannot see Clinic A's QR booking in its dashboard or appointments
    const visitDate = nextScheduledDate(4);
    const dashB = await req(`/api/clinic/dashboard?date=${visitDate}`, { token: clinicBToken });
    expect(dashB.status).toBe(200);
    expect(dashB.json.todayAppointments.some((a: any) => a.id === sharedClinicABookingId)).toBe(false);

    // Clinic B cannot access Clinic A's appointment WhatsApp timeline
    const crossComms = await req(`/api/appointments/${sharedClinicABookingId}/communications`, {
      token: clinicBToken,
    });
    expect(crossComms.status).toBe(404);

    // Passing Clinic A's doctorId to Clinic B's public QR endpoint is rejected (404)
    const crossDoctorSlots = await req(
      `/api/public/book/${clinicBPublicId}/slots?doctorId=${clinicADoctorId}&date=${visitDate}`
    );
    expect(crossDoctorSlots.status).toBe(404);

    const crossDoctorBook = await req(`/api/public/book/${clinicBPublicId}/appointments`, {
      method: 'POST',
      body: {
        fullName: 'Cross Tenant Test',
        countryCode: '+91',
        phone: '9825055443',
        doctorId: clinicADoctorId,
        appointmentDate: visitDate,
        startTime: '09:30',
        whatsappConsent: false,
      },
    });
    expect(crossDoctorBook.status).toBe(404);
  });

  it('Scenario D: Enforces doctor availability, rejects closed days & invalid slots, prevents concurrent double booking, and deduplicates idempotency keys', async () => {
    const sunday = nextSundayDate();
    const closedDayBook = await req(`/api/public/book/${clinicAPublicId}/appointments`, {
      method: 'POST',
      body: {
        fullName: 'Sunday Visitor',
        countryCode: '+91',
        phone: '9825033311',
        doctorId: clinicADoctorId,
        appointmentDate: sunday,
        startTime: '10:00',
        whatsappConsent: false,
      },
    });
    expect(closedDayBook.status).toBe(409);

    const openDate = nextScheduledDate(6);
    const outOfHours = await req(`/api/public/book/${clinicAPublicId}/appointments`, {
      method: 'POST',
      body: {
        fullName: 'Midnight Visitor',
        countryCode: '+91',
        phone: '9825033312',
        doctorId: clinicADoctorId,
        appointmentDate: openDate,
        startTime: '23:30',
        whatsappConsent: false,
      },
    });
    expect(outOfHours.status).toBe(409);

    // Anti-bot honeypot filled -> rejected
    const botRes = await req(`/api/public/book/${clinicAPublicId}/appointments`, {
      method: 'POST',
      body: {
        fullName: 'Spam Bot',
        countryCode: '+91',
        phone: '9825033313',
        doctorId: clinicADoctorId,
        appointmentDate: openDate,
        startTime: '09:30',
        website: 'https://spam.example',
        whatsappConsent: false,
      },
    });
    expect(botRes.status).toBe(400);

    // Concurrent requests for exact same slot -> only ONE succeeds (201), the other gets 409
    const [r1, r2] = await Promise.all([
      req(`/api/public/book/${clinicAPublicId}/appointments`, {
        method: 'POST',
        body: {
          fullName: 'Patient One',
          countryCode: '+91',
          phone: '9825044401',
          doctorId: clinicADoctorId,
          appointmentDate: openDate,
          startTime: '09:50',
          whatsappConsent: false,
        },
      }),
      req(`/api/public/book/${clinicAPublicId}/appointments`, {
        method: 'POST',
        body: {
          fullName: 'Patient Two',
          countryCode: '+91',
          phone: '9825044402',
          doctorId: clinicADoctorId,
          appointmentDate: openDate,
          startTime: '09:50',
          whatsappConsent: false,
        },
      }),
    ]);
    const statuses = [r1.status, r2.status].sort();
    expect(statuses).toEqual([201, 409]);

    // Idempotency key prevents duplicate booking on retry
    const idem1 = await req(`/api/public/book/${clinicAPublicId}/appointments`, {
      method: 'POST',
      headers: { 'Idempotency-Key': 'idem-repeat-test-key' },
      body: {
        fullName: 'Retry Patient',
        countryCode: '+91',
        phone: '9825044403',
        doctorId: clinicADoctorId,
        appointmentDate: openDate,
        startTime: '10:30',
        whatsappConsent: false,
      },
    });
    expect(idem1.status).toBe(201);
    const idem2 = await req(`/api/public/book/${clinicAPublicId}/appointments`, {
      method: 'POST',
      headers: { 'Idempotency-Key': 'idem-repeat-test-key' },
      body: {
        fullName: 'Retry Patient',
        countryCode: '+91',
        phone: '9825044403',
        doctorId: clinicADoctorId,
        appointmentDate: openDate,
        startTime: '10:30',
        whatsappConsent: false,
      },
    });
    expect(idem2.status).toBe(200);
    expect(idem2.json.deduplicated).toBe(true);
    expect(idem2.json.id).toBe(idem1.json.id);
  });

  it('Scenario E: Meta Webhook verification, signature enforcement, monotonic delivery status tracking, and idempotency', async () => {
    // GET Webhook Verification Challenge
    const challengeRes = await req(
      `/api/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=${WEBHOOK_VERIFY_TOKEN}&hub.challenge=CHALLENGE_9988`
    );
    expect(challengeRes.status).toBe(200);
    expect(challengeRes.text).toBe('CHALLENGE_9988');

    const badVerify = await req(
      `/api/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=wrong-token&hub.challenge=CHALLENGE_9988`
    );
    expect(badVerify.status).toBe(403);

    // Invalid signature rejected with 401
    const badSig = await sendSignedWebhook(
      { object: 'whatsapp_business_account', entry: [] },
      'wrong-secret'
    );
    expect(badSig.status).toBe(401);

    // Valid signed webhook: delivered -> read -> out-of-order sent (ignored)
    const deliveredHook = await sendSignedWebhook({
      object: 'whatsapp_business_account',
      entry: [
        {
          id: 'waba_clinic_a_001',
          changes: [
            {
              field: 'messages',
              value: {
                messaging_product: 'whatsapp',
                metadata: { phone_number_id: clinicAPhoneNumberId, display_phone_number: '919825012345' },
                statuses: [
                  { id: sharedClinicAWamid, status: 'delivered', timestamp: '1760000100' },
                  { id: sharedClinicAWamid, status: 'read', timestamp: '1760000200' },
                  { id: sharedClinicAWamid, status: 'sent', timestamp: '1760000050' },
                ],
              },
            },
          ],
        },
      ],
    });
    expect(deliveredHook.status).toBe(200);

    const comms = await req(`/api/appointments/${sharedClinicABookingId}/communications`, {
      token: clinicAToken,
    });
    expect(comms.status).toBe(200);
    const updatedConfirm = comms.json.messages.find(
      (m: any) => m.provider_message_id === sharedClinicAWamid
    );
    expect(updatedConfirm?.delivery_status).toBe('read');
  });

  it('Scenario F: Two-way Arrival Check-In & Waiting 10+ Min workflow, idempotency, cross-clinic webhook isolation, and STOP opt-out', async () => {
    // 1. Clinic A staff triggers arrival check-in prompt (Message 1)
    const triggerRes = await req(`/api/appointments/${sharedClinicABookingId}/whatsapp/arrival-checkin`, {
      method: 'POST',
      token: clinicAToken,
    });
    expect(triggerRes.status).toBe(201);
    expect(triggerRes.json.deliveryStatus).toBe('sent');
    const sessionId = triggerRes.json.sessionId as string;
    expect(sessionId).toBeTruthy();

    // Verify interactive buttons sent
    expect(metaOutboundCalls.length).toBe(1);
    expect(metaOutboundCalls[0].body.type).toBe('interactive');
    expect(metaOutboundCalls[0].body.interactive.action.buttons[0].reply.id).toBe(`checkin_yes:${sessionId}`);

    // 2. Spoofed webhook using Clinic B's phone_number_id CANNOT update Clinic A's session!
    // Give Clinic B its own phoneNumberId first
    await req(`/api/superadmin/clinics/${clinicBId}/whatsapp`, {
      method: 'PUT',
      token: superAdminToken,
      body: {
        mode: 'development',
        isEnabled: true,
        phoneNumberId: clinicBPhoneNumberId,
        businessAccountId: 'waba_clinic_b_002',
      },
    });

    await sendSignedWebhook({
      object: 'whatsapp_business_account',
      entry: [
        {
          id: 'waba_clinic_b_002',
          changes: [
            {
              field: 'messages',
              value: {
                messaging_product: 'whatsapp',
                metadata: { phone_number_id: clinicBPhoneNumberId },
                messages: [
                  {
                    id: 'wamid.inbound_spoof_001',
                    from: '919898123456',
                    timestamp: '1760000300',
                    type: 'interactive',
                    interactive: {
                      type: 'button_reply',
                      button_reply: { id: `checkin_yes:${sessionId}`, title: 'Yes, I have arrived' },
                    },
                  },
                ],
              },
            },
          ],
        },
      ],
    });
    const afterSpoof = await req(`/api/appointments/${sharedClinicABookingId}/communications`, {
      token: clinicAToken,
    });
    expect(afterSpoof.json.appointment.arrival_status).toBe('not_arrived');

    // 3. Legitimate inbound reply on Clinic A's phone_number_id: "Yes, I have arrived"
    metaOutboundCalls.length = 0;
    const arrivalHook = await sendSignedWebhook({
      object: 'whatsapp_business_account',
      entry: [
        {
          id: 'waba_clinic_a_001',
          changes: [
            {
              field: 'messages',
              value: {
                messaging_product: 'whatsapp',
                metadata: { phone_number_id: clinicAPhoneNumberId },
                messages: [
                  {
                    id: 'wamid.inbound_arrive_001',
                    from: '919898123456',
                    timestamp: '1760000400',
                    type: 'interactive',
                    interactive: {
                      type: 'button_reply',
                      button_reply: { id: `checkin_yes:${sessionId}`, title: 'Yes, I have arrived' },
                    },
                  },
                ],
              },
            },
          ],
        },
      ],
    });
    expect(arrivalHook.status).toBe(200);

    // Must record patient_reported_arrived (NOT falsely overwrite staff-verified checked_in) AND send Message 2!
    const afterArrive = await req(`/api/appointments/${sharedClinicABookingId}/communications`, {
      token: clinicAToken,
    });
    expect(afterArrive.json.appointment.arrival_status).toBe('patient_reported_arrived');
    expect(afterArrive.json.appointment.status).toBe('confirmed');
    expect(metaOutboundCalls.length).toBe(1);
    expect(metaOutboundCalls[0].body.interactive.body.text).toContain('waiting for 10 minutes or longer');

    // 4. Duplicate webhook with same wamid is ignored cleanly (idempotent)
    metaOutboundCalls.length = 0;
    const dupHook = await sendSignedWebhook({
      object: 'whatsapp_business_account',
      entry: [
        {
          id: 'waba_clinic_a_001',
          changes: [
            {
              field: 'messages',
              value: {
                messaging_product: 'whatsapp',
                metadata: { phone_number_id: clinicAPhoneNumberId },
                messages: [
                  {
                    id: 'wamid.inbound_arrive_001',
                    from: '919898123456',
                    timestamp: '1760000400',
                    type: 'interactive',
                    interactive: {
                      type: 'button_reply',
                      button_reply: { id: `checkin_yes:${sessionId}`, title: 'Yes, I have arrived' },
                    },
                  },
                ],
              },
            },
          ],
        },
      ],
    });
    expect(dupHook.json.duplicatesIgnored).toBe(1);
    expect(metaOutboundCalls.length).toBe(0);

    // 5. Patient replies "Yes, waiting 10+ min" -> waiting_10_plus_minutes = 1 on dashboard!
    await sendSignedWebhook({
      object: 'whatsapp_business_account',
      entry: [
        {
          id: 'waba_clinic_a_001',
          changes: [
            {
              field: 'messages',
              value: {
                messaging_product: 'whatsapp',
                metadata: { phone_number_id: clinicAPhoneNumberId },
                messages: [
                  {
                    id: 'wamid.inbound_wait_001',
                    from: '919898123456',
                    timestamp: '1760000500',
                    type: 'interactive',
                    interactive: {
                      type: 'button_reply',
                      button_reply: { id: `waiting_yes:${sessionId}`, title: 'Yes, waiting 10+ min' },
                    },
                  },
                ],
              },
            },
          ],
        },
      ],
    });

    const afterWait = await req(`/api/appointments/${sharedClinicABookingId}/communications`, {
      token: clinicAToken,
    });
    expect(afterWait.json.appointment.waiting_10_plus_minutes).toBe(1);
    expect(afterWait.json.checkinSession.state).toBe('completed');

    const visitDate = afterWait.json.appointment.appointment_date;
    const dashAfterWait = await req(`/api/clinic/dashboard?date=${visitDate}`, { token: clinicAToken });
    expect(dashAfterWait.json.stats.waitingTenPlusCount).toBe(1);
    expect(dashAfterWait.json.stats.patientReportedArrived).toBe(1);

    // 6. Patient texts STOP -> revokes WhatsApp consent cleanly
    await sendSignedWebhook({
      object: 'whatsapp_business_account',
      entry: [
        {
          id: 'waba_clinic_a_001',
          changes: [
            {
              field: 'messages',
              value: {
                messaging_product: 'whatsapp',
                metadata: { phone_number_id: clinicAPhoneNumberId },
                messages: [
                  {
                    id: 'wamid.inbound_stop_001',
                    from: '919898123456',
                    timestamp: '1760000600',
                    type: 'text',
                    text: { body: 'STOP' },
                  },
                ],
              },
            },
          ],
        },
      ],
    });

    const consentRow = await db
      .prepare(
        `SELECT granted FROM patient_consents pc
         JOIN patients p ON p.id = pc.patient_id
         WHERE pc.clinic_id = ? AND p.phone_normalized = '+919898123456' AND pc.consent_type = 'whatsapp_notifications'`
      )
      .bind(clinicAId)
      .first<{ granted: number }>();
    expect(consentRow?.granted).toBe(0);
  });

  it('Scenario G: Reminder scheduling, cancellation cleanup (no stale reminder sent), and reschedule reminder refresh', async () => {
    const futureDate = nextScheduledDate(7);
    const bookRes = await req(`/api/public/book/${clinicAPublicId}/appointments`, {
      method: 'POST',
      body: {
        fullName: 'Meera Joshi',
        countryCode: '+91',
        phone: '9825077665',
        doctorId: clinicADoctorId,
        appointmentDate: futureDate,
        startTime: '11:10',
        whatsappConsent: true,
      },
    });
    expect(bookRes.status).toBe(201);
    expect(bookRes.json.whatsapp.reminderScheduled).toBe(true);
    const apptId = bookRes.json.id as string;

    // Verify a pending reminder job exists for this appointment
    const pendingBefore = await db
      .prepare(
        `SELECT id, status FROM notification_jobs WHERE clinic_id = ? AND appointment_id = ? AND message_type = 'appointment_reminder'`
      )
      .bind(clinicAId, apptId)
      .all<{ id: string; status: string }>();
    expect(pendingBefore.results.some((j) => j.status === 'pending')).toBe(true);

    // Reschedule to another date -> old reminder cancelled, fresh pending reminder created
    const newDate = nextScheduledDate(9);
    const resched = await req(`/api/appointments/${apptId}`, {
      method: 'PATCH',
      token: clinicAToken,
      body: { appointmentDate: newDate, startTime: '11:30' },
    });
    expect(resched.status).toBe(200);

    const afterResched = await db
      .prepare(
        `SELECT id, status, body FROM notification_jobs WHERE clinic_id = ? AND appointment_id = ? AND message_type = 'appointment_reminder'`
      )
      .bind(clinicAId, apptId)
      .all<{ id: string; status: string; body: string }>();
    expect(afterResched.results.some((j) => j.status === 'cancelled')).toBe(true);
    expect(afterResched.results.some((j) => j.status === 'pending' && j.body.includes(newDate))).toBe(true);

    // Now cancel the appointment -> ALL pending reminders cancelled so cron never sends stale reminders
    await req(`/api/appointments/${apptId}`, {
      method: 'PATCH',
      token: clinicAToken,
      body: { status: 'cancelled', cancellationReason: 'Patient requested cancellation' },
    });

    const afterCancel = await db
      .prepare(
        `SELECT status FROM notification_jobs WHERE clinic_id = ? AND appointment_id = ? AND message_type = 'appointment_reminder' AND status = 'pending'`
      )
      .bind(clinicAId, apptId)
      .all();
    expect(afterCancel.results).toHaveLength(0);

    // Force-run cron processor — must not send any reminder for cancelled appointment
    metaOutboundCalls.length = 0;
    await processDueNotificationJobs(db, env, clinicAId);
    expect(metaOutboundCalls.some((c) => JSON.stringify(c.body).includes(newDate))).toBe(false);
  });

  it('Scenario H: Booking succeeds cleanly even when WhatsApp fails or is disconnected, and failure status is recorded honestly', async () => {
    // Configure Clinic B in LIVE mode with invalid token, mock Meta returning 401
    await req(`/api/superadmin/clinics/${clinicBId}/whatsapp`, {
      method: 'PUT',
      token: superAdminToken,
      body: {
        mode: 'live',
        isEnabled: true,
        phoneNumberId: clinicBPhoneNumberId,
        businessAccountId: 'waba_clinic_b_002',
        accessToken: 'INVALID_EXPIRED_TOKEN',
      },
    });

    mockMetaResponder = () => ({
      status: 401,
      json: {
        error: {
          message: 'Error validating access token: Session has expired.',
          type: 'OAuthException',
          code: 190,
        },
      },
    });

    const visitDate = nextScheduledDate(4);
    const bookB = await req(`/api/public/book/${clinicBPublicId}/appointments`, {
      method: 'POST',
      body: {
        fullName: 'Devika Nair',
        countryCode: '+91',
        phone: '9825066554',
        doctorId: clinicBDoctorId,
        appointmentDate: visitDate,
        startTime: '10:30',
        whatsappConsent: true,
      },
    });

    // Core booking MUST still succeed even though WhatsApp failed!
    expect(bookB.status).toBe(201);
    expect(bookB.json.status).toBe('confirmed');
    // Must NEVER claim sent/delivered when Meta rejected the token
    expect(bookB.json.whatsapp.deliveryStatus).toBe('failed');
    expect(bookB.json.whatsapp.detail).toContain('Session has expired');

    // Appointment is saved and visible on Clinic B's dashboard with honest WA failure state
    const commsB = await req(`/api/appointments/${bookB.json.id}/communications`, {
      token: clinicBToken,
    });
    expect(commsB.status).toBe(200);
    expect(commsB.json.messages[0].delivery_status).toBe('failed');
    expect(commsB.json.messages[0].error_code).toBe('190');
    expect(commsB.json.whatsappStatus.healthStatus).toBe('error');
  });

  it('Scenario I: AES-256-GCM tamper detection and production WHATSAPP_CREDENTIALS_KEY fail-closed enforcement', async () => {
    const strongKey = 'audit-verified-master-key-at-least-32-chars-2026';
    const secret = 'EAAG_LIVE_META_TOKEN_EXAMPLE_SECRET';
    const enc1 = await encryptSecret(secret, strongKey);
    const enc2 = await encryptSecret(secret, strongKey);

    // Random 12-byte IV ensures unique ciphertext per encryption
    expect(enc1).not.toBe(enc2);
    expect(await decryptSecret(enc1, strongKey)).toBe(secret);

    // Wrong key, tampered ciphertext, truncated IV, and non-hex inputs MUST fail cleanly (return null)
    expect(await decryptSecret(enc1, 'wrong-master-key-different-secret-9999')).toBeNull();
    const parts = enc1.split('$');
    const flippedHex = (parts[2][0] === 'a' ? 'b' : 'a') + parts[2].slice(1);
    expect(await decryptSecret(`${parts[0]}$${parts[1]}$${flippedHex}`, strongKey)).toBeNull();
    expect(await decryptSecret(`aes256gcm$aabbcc$${parts[2]}`, strongKey)).toBeNull();
    expect(await decryptSecret(`aes256gcm$zzzzzzzzzzzzzzzzzzzzzzzz$${parts[2]}`, strongKey)).toBeNull();

    // Production environment MUST refuse missing or short WHATSAPP_CREDENTIALS_KEY
    expect(() =>
      getMasterEncryptionKey({ ...env, APP_ENV: 'production', WHATSAPP_CREDENTIALS_KEY: '' })
    ).toThrow(/WHATSAPP_CREDENTIALS_KEY/);
    expect(() =>
      getMasterEncryptionKey({ ...env, APP_ENV: 'production', WHATSAPP_CREDENTIALS_KEY: 'too-short-key' })
    ).toThrow(/WHATSAPP_CREDENTIALS_KEY/);
    expect(
      getMasterEncryptionKey({ ...env, APP_ENV: 'production', WHATSAPP_CREDENTIALS_KEY: strongKey })
    ).toBe(strongKey);
  });

  it('Scenario J: Meta Graph API endpoint never duplicates version segment and reminder timestamps honor 0h expiry & clinic timezone', async () => {
    // 0 hours before 2026-08-10 10:00 IST (+05:30) MUST equal exact appointment UTC time 04:30:00Z (not 03:30:00Z)
    expect(computeReminderScheduledIso('2026-08-10', '10:00', 0, 'Asia/Kolkata')).toBe(
      '2026-08-10T04:30:00.000Z'
    );
    expect(computeReminderScheduledIso('2026-08-10', '10:00', 24, 'Asia/Kolkata')).toBe(
      '2026-08-09T04:30:00.000Z'
    );
    // Non-IST timezone (Asia/Dubai UTC+04:00) must also resolve accurately
    expect(computeReminderScheduledIso('2026-08-10', '10:00', 0, 'Asia/Dubai')).toBe(
      '2026-08-10T06:00:00.000Z'
    );

    // Outbound Meta Cloud API URL must NOT duplicate /v21.0/v21.0 even when WHATSAPP_API_BASE_URL includes /v21.0
    const visitDate = nextScheduledDate(15);
    const slotsRes = await req(
      `/api/public/book/${clinicAPublicId}/slots?doctorId=${clinicADoctorId}&date=${visitDate}`
    );
    const openSlot = slotsRes.json.slots.find((s: any) => s.available);
    expect(openSlot).toBeTruthy();

    const bookRes = await req(`/api/public/book/${clinicAPublicId}/appointments`, {
      method: 'POST',
      headers: { 'x-forwarded-for': '203.0.113.50' },
      body: {
        fullName: 'Rohan Desai',
        countryCode: '+91',
        phone: '9825099112',
        doctorId: clinicADoctorId,
        appointmentDate: visitDate,
        startTime: openSlot.startTime,
        whatsappConsent: true,
      },
    });
    expect(bookRes.status).toBe(201);
    expect(metaOutboundCalls.length).toBeGreaterThanOrEqual(1);
    expect(metaOutboundCalls[0].url).toBe(
      `https://graph.facebook.com/v21.0/${clinicAPhoneNumberId}/messages`
    );
    expect(metaOutboundCalls[0].url).not.toContain('/v21.0/v21.0/');
  });

  it('Scenario K: STOP opt-out strictly blocks arrival check-ins and reschedule/cancel WhatsApp messages even when appointment originally had whatsapp_consent = 1', async () => {
    const visitDate = nextScheduledDate(16);
    const bookRes = await req(`/api/public/book/${clinicAPublicId}/appointments`, {
      method: 'POST',
      headers: { 'x-forwarded-for': '203.0.113.51' },
      body: {
        fullName: 'Komal Trivedi',
        countryCode: '+91',
        phone: '9825088441',
        doctorId: clinicADoctorId,
        appointmentDate: visitDate,
        startTime: '10:50',
        whatsappConsent: true,
      },
    });
    expect(bookRes.status).toBe(201);
    const apptId = bookRes.json.id as string;

    // Patient replies STOP on WhatsApp
    const stopRes = await sendSignedWebhook({
      object: 'whatsapp_business_account',
      entry: [
        {
          id: 'waba_clinic_a_001',
          changes: [
            {
              field: 'messages',
              value: {
                messaging_product: 'whatsapp',
                metadata: { phone_number_id: clinicAPhoneNumberId },
                messages: [
                  {
                    from: '919825088441',
                    id: 'wamid.inbound_stop_strict_k',
                    timestamp: String(Math.floor(Date.now() / 1000)),
                    type: 'text',
                    text: { body: 'STOP' },
                  },
                ],
              },
            },
          ],
        },
      ],
    });
    expect(stopRes.status).toBe(200);

    // Arrival check-in prompt MUST be blocked
    metaOutboundCalls.length = 0;
    const checkinBlocked = await req(`/api/appointments/${apptId}/whatsapp/arrival-checkin`, {
      method: 'POST',
      token: clinicAToken,
    });
    expect(checkinBlocked.status).toBe(400);
    expect(metaOutboundCalls).toHaveLength(0);

    // Rescheduling the appointment MUST NOT send any automated WhatsApp message
    const nextDate = nextScheduledDate(18);
    const reschedRes = await req(`/api/appointments/${apptId}`, {
      method: 'PATCH',
      token: clinicAToken,
      body: { appointmentDate: nextDate, startTime: '11:50' },
    });
    expect(reschedRes.status).toBe(200);
    expect(metaOutboundCalls).toHaveLength(0);
  });

  it('Scenario L: Emergency bulk cancel clears reminders, cross-clinic export/edit is blocked, and wrong sender phone cannot hijack check-in button session', async () => {
    // 1. Cross-clinic export & mutation enforcement
    const exportAttempt = await req('/api/clinic/export', {
      token: clinicAToken,
      headers: { 'X-Clinic-Id': clinicBId },
    });
    expect(exportAttempt.status).toBe(403);

    const crossDoctorException = await req('/api/clinic/availability/exceptions', {
      method: 'POST',
      token: clinicAToken,
      body: {
        doctorId: clinicBDoctorId,
        exceptionDate: nextScheduledDate(19),
        isClosed: true,
        reason: 'Cross-tenant test',
      },
    });
    expect(crossDoctorException.status).toBe(404);

    // 2. Book appointment in Clinic A, trigger arrival check-in, then attempt hijack from a DIFFERENT phone number
    const visitDate = nextScheduledDate(17);
    const bookVictim = await req(`/api/public/book/${clinicAPublicId}/appointments`, {
      method: 'POST',
      headers: { 'x-forwarded-for': '203.0.113.52' },
      body: {
        fullName: 'Sandeep Mehta',
        countryCode: '+91',
        phone: '9825055110',
        doctorId: clinicADoctorId,
        appointmentDate: visitDate,
        startTime: '11:30',
        whatsappConsent: true,
      },
    });
    expect(bookVictim.status).toBe(201);
    const victimApptId = bookVictim.json.id as string;

    const triggerRes = await req(`/api/appointments/${victimApptId}/whatsapp/arrival-checkin`, {
      method: 'POST',
      token: clinicAToken,
    });
    expect(triggerRes.status).toBe(201);
    const sessionId = triggerRes.json.sessionId as string;

    // Attacker with different phone number sends victim's button ID to Clinic A webhook
    const hijackRes = await sendSignedWebhook({
      object: 'whatsapp_business_account',
      entry: [
        {
          id: 'waba_clinic_a_001',
          changes: [
            {
              field: 'messages',
              value: {
                messaging_product: 'whatsapp',
                metadata: { phone_number_id: clinicAPhoneNumberId },
                messages: [
                  {
                    from: '919999888777',
                    id: 'wamid.inbound_hijack_attempt',
                    timestamp: String(Math.floor(Date.now() / 1000)),
                    type: 'interactive',
                    interactive: {
                      type: 'button_reply',
                      button_reply: { id: `checkin_yes:${sessionId}`, title: 'Yes, I have arrived' },
                    },
                  },
                ],
              },
            },
          ],
        },
      ],
    });
    expect(hijackRes.status).toBe(200);

    // Victim's appointment MUST remain untouched (not arrived) and message flagged for staff review
    const victimAppt = await db
      .prepare(`SELECT arrival_status FROM appointments WHERE id = ? AND clinic_id = ?`)
      .bind(victimApptId, clinicAId)
      .first<{ arrival_status: string }>();
    expect(victimAppt?.arrival_status).toBe('not_arrived');

    const flaggedMsg = await db
      .prepare(`SELECT needs_staff_review FROM whatsapp_messages WHERE provider_message_id = 'wamid.inbound_hijack_attempt'`)
      .first<{ needs_staff_review: number }>();
    expect(flaggedMsg?.needs_staff_review).toBe(1);

    // 3. Emergency bulk cancel cancels pending WhatsApp reminders for affected appointments
    const emergRes = await req('/api/clinic/availability/emergency-cancel', {
      method: 'POST',
      token: clinicAToken,
      body: {
        doctorId: clinicADoctorId,
        date: visitDate,
        fullDay: true,
        reason: 'Doctor emergency surgery',
        cancelAffectedAppointments: true,
      },
    });
    expect(emergRes.status).toBe(201);
    expect(emergRes.json.cancelledCount).toBeGreaterThanOrEqual(1);

    const remainingPending = await db
      .prepare(
        `SELECT COUNT(*) AS cnt FROM notification_jobs
         WHERE clinic_id = ? AND appointment_id = ? AND message_type = 'appointment_reminder' AND status = 'pending'`
      )
      .bind(clinicAId, victimApptId)
      .first<{ cnt: number }>();
    expect(remainingPending?.cnt).toBe(0);
  });

  it('Scenario M: Ambiguous multi-appointment plain-text reply flags staff review without mutating appointments, and per-phone rate limit blocks spam', async () => {
    const d1 = nextScheduledDate(20);
    const d2 = nextScheduledDate(22);
    const sharedPhone = '9825044332';

    // Book two family appointments under the same phone number in Clinic A
    const b1 = await req(`/api/public/book/${clinicAPublicId}/appointments`, {
      method: 'POST',
      headers: { 'x-forwarded-for': '203.0.113.60' },
      body: {
        fullName: 'Asha Bhatt',
        countryCode: '+91',
        phone: sharedPhone,
        doctorId: clinicADoctorId,
        appointmentDate: d1,
        startTime: '10:10',
        whatsappConsent: true,
      },
    });
    const b2 = await req(`/api/public/book/${clinicAPublicId}/appointments`, {
      method: 'POST',
      headers: { 'x-forwarded-for': '203.0.113.61' },
      body: {
        fullName: 'Ramesh Bhatt',
        countryCode: '+91',
        phone: sharedPhone,
        doctorId: clinicADoctorId,
        appointmentDate: d2,
        startTime: '10:30',
        whatsappConsent: true,
      },
    });
    expect(b1.status).toBe(201);
    expect(b2.status).toBe(201);

    // Trigger arrival check-in on BOTH appointments so two active sessions exist for this phone
    expect((await req(`/api/appointments/${b1.json.id}/whatsapp/arrival-checkin`, { method: 'POST', token: clinicAToken })).status).toBe(201);
    expect((await req(`/api/appointments/${b2.json.id}/whatsapp/arrival-checkin`, { method: 'POST', token: clinicAToken })).status).toBe(201);

    // Patient sends plain-text "Yes" without button context
    metaOutboundCalls.length = 0;
    const ambigRes = await sendSignedWebhook({
      object: 'whatsapp_business_account',
      entry: [
        {
          id: 'waba_clinic_a_001',
          changes: [
            {
              field: 'messages',
              value: {
                messaging_product: 'whatsapp',
                metadata: { phone_number_id: clinicAPhoneNumberId },
                messages: [
                  {
                    from: `91${sharedPhone}`,
                    id: 'wamid.inbound_ambiguous_family',
                    timestamp: String(Math.floor(Date.now() / 1000)),
                    type: 'text',
                    text: { body: 'Yes' },
                  },
                ],
              },
            },
          ],
        },
      ],
    });
    expect(ambigRes.status).toBe(200);

    // NEITHER appointment should be mutated; inbound message flagged needs_staff_review = 1
    const a1 = await db.prepare(`SELECT arrival_status FROM appointments WHERE id = ?`).bind(b1.json.id).first<{ arrival_status: string }>();
    const a2 = await db.prepare(`SELECT arrival_status FROM appointments WHERE id = ?`).bind(b2.json.id).first<{ arrival_status: string }>();
    expect(a1?.arrival_status).toBe('not_arrived');
    expect(a2?.arrival_status).toBe('not_arrived');

    const ambigMsg = await db
      .prepare(`SELECT needs_staff_review FROM whatsapp_messages WHERE provider_message_id = 'wamid.inbound_ambiguous_family'`)
      .first<{ needs_staff_review: number }>();
    expect(ambigMsg?.needs_staff_review).toBe(1);

    // Per-phone rate limiting blocks rapid attempts across rotating IPs after threshold (8)
    const spamPhone = '9825011998';
    let hit429 = false;
    for (let i = 0; i < 10; i++) {
      const r = await req(`/api/public/book/${clinicAPublicId}/appointments`, {
        method: 'POST',
        headers: { 'x-forwarded-for': `198.51.100.${i + 1}` },
        body: {
          fullName: 'Rate Limit Probe',
          countryCode: '+91',
          phone: spamPhone,
          doctorId: clinicADoctorId,
          appointmentDate: d1,
          startTime: '10:10',
        },
      });
      if (r.status === 429) {
        hit429 = true;
        break;
      }
    }
    expect(hit429).toBe(true);
  });
});
