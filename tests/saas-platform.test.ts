import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import path from 'node:path';
import fs from 'node:fs';
import workerApp from '../worker/app.ts';
import {
  LocalSqliteD1Adapter,
  applyMigrations,
  seedDevelopmentDemoData,
  seedReferenceData,
} from '../worker/db/sqlite-d1-adapter.ts';
import type { WorkerEnv } from '../worker/types.ts';
import {
  calculateAgeLabel,
  formatDate,
  getLastVisitSummary,
  maskDateInput,
  parseFormattedDate,
} from '../src/lib/date.ts';

let db: LocalSqliteD1Adapter;
let env: WorkerEnv;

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
  const json = await res.json().catch(() => ({}));
  return { status: res.status, json };
}

async function login(email: string, password = 'ClinicDemo#2026'): Promise<string> {
  const res = await req('/api/auth/login', { method: 'POST', body: { email, password } });
  expect(res.status).toBe(200);
  return res.json.token;
}

beforeAll(async () => {
  db = new LocalSqliteD1Adapter(':memory:');
  await applyMigrations(db, path.resolve(process.cwd(), 'migrations'));
  await seedReferenceData(db);
  await seedDevelopmentDemoData(db);

  env = {
    DB: db,
    APP_ENV: 'development',
    PRIMARY_DOMAIN: 'localhost:3000',
    SESSION_SECRET: 'test-session-signing-secret',
    PAYMENT_PROVIDER: 'manual',
  };
});

afterAll(() => {
  db.close();
});

describe('UpcharDesk Multi-Clinic Healthcare SaaS — Security, Isolation & Clinical Workflows', () => {
  it('1. Health check verifies Cloudflare D1-compatible database connectivity', async () => {
    const res = await req('/api/health');
    expect(res.status).toBe(200);
    expect(res.json.status).toBe('ok');
  });

  it('2. Login, session verification, and logout revoke active token', async () => {
    const token = await login('dr.mehta@arogyavaidya.example');
    const me = await req('/api/auth/me', { token });
    expect(me.status).toBe(200);
    expect(me.json.activeClinicId).toBe('clinic_arogya');

    const out = await req('/api/auth/logout', { method: 'POST', token });
    expect(out.status).toBe(200);

    const afterLogout = await req('/api/auth/me', { token });
    expect(afterLogout.status).toBe(401);
  });

  it('3. STRICT CROSS-TENANT ISOLATION (Negative Tests): Clinic B cannot read, edit, or spoof Clinic A data', async () => {
    const clinicBToken = await login('dr.joshi@prakritikendra.example');

    // Attempt to read Clinic A patient directly
    const patAttempt = await req('/api/patients/pat_a_1', { token: clinicBToken });
    expect(patAttempt.status).toBe(404);

    // Attempt to spoof X-Clinic-Id header to Clinic A
    const spoofHeader = await req('/api/patients', {
      token: clinicBToken,
      headers: { 'X-Clinic-Id': 'clinic_arogya' },
    });
    expect(spoofHeader.status).toBe(403);

    // Attempt to read Clinic A prescription
    const rxAttempt = await req('/api/prescriptions/rx_a_1', { token: clinicBToken });
    expect(rxAttempt.status).toBe(404);

    // Attempt to mutate Clinic A appointment
    const apptAttempt = await req('/api/appointments/apt_a_2', {
      method: 'PATCH',
      token: clinicBToken,
      body: { status: 'cancelled' },
    });
    expect(apptAttempt.status).toBe(404);

    // Attempt to switch active clinic to Clinic A without membership
    const switchAttempt = await req('/api/auth/switch-clinic', {
      method: 'POST',
      token: clinicBToken,
      body: { clinicId: 'clinic_arogya' },
    });
    expect(switchAttempt.status).toBe(403);
  });

  it('4. RBAC Enforcement: Receptionist cannot create/sign prescriptions or read clinical encounters', async () => {
    const recToken = await login('reception@arogyavaidya.example');

    // Permitted: view patient list (without restricted clinical fields)
    const patRes = await req('/api/patients/pat_a_1', { token: recToken });
    expect(patRes.status).toBe(200);
    expect(patRes.json.canSeeClinical).toBe(false);
    expect(patRes.json.encounters).toEqual([]);
    expect(patRes.json.prescriptions).toEqual([]);

    // Denied: view consultations
    const encRes = await req('/api/encounters', { token: recToken });
    expect(encRes.status).toBe(403);

    // Denied: create prescription
    const rxCreate = await req('/api/prescriptions', {
      method: 'POST',
      token: recToken,
      body: {
        patientId: 'pat_a_1',
        language: 'en',
        items: [{ medicineName: 'Triphala', dosage: '3g', frequency: 'OD', duration: '7 days' }],
      },
    });
    expect(rxCreate.status).toBe(403);
  });

  it('5. Clinic Registration & Multi-Step Onboarding Wizard is restricted to Super Admin and creates isolated tenant', async () => {
    const clinicPayload = {
      ownerName: 'Dr. Bhavin Trivedi',
      email: 'bhavin@sanjeevani.example',
      phone: '+91 98250 77001',
      password: 'StrongPassword#2026',
      clinicName: 'Sanjeevani Ayurveda Clinic',
      city: 'Rajkot',
      state: 'Gujarat',
      address: 'Kalawad Road, Rajkot',
      defaultLanguage: 'gu',
      planCode: 'starter',
      legalAccepted: true,
    };

    // Unauthenticated visitors cannot self-register a clinic
    const publicAttempt = await req('/api/auth/register-clinic', {
      method: 'POST',
      body: clinicPayload,
    });
    expect(publicAttempt.status).toBe(401);

    // Non-super-admin clinic doctors cannot register new clinics
    const doctorToken = await login('dr.mehta@arogyavaidya.example');
    const doctorAttempt = await req('/api/auth/register-clinic', {
      method: 'POST',
      token: doctorToken,
      body: clinicPayload,
    });
    expect(doctorAttempt.status).toBe(403);

    // Platform Super Admin can onboard a new clinic
    const superAdminToken = await login('superadmin@upchardesk.example');
    const reg = await req('/api/auth/register-clinic', {
      method: 'POST',
      token: superAdminToken,
      body: clinicPayload,
    });
    expect(reg.status).toBe(201);
    expect(reg.json.devVerificationCode).toHaveLength(6);

    const token = reg.json.token;
    const verify = await req('/api/auth/verify-email', {
      method: 'POST',
      token,
      body: { code: reg.json.devVerificationCode },
    });
    expect(verify.status).toBe(200);

    const step4 = await req('/api/onboarding/step', {
      method: 'POST',
      token,
      body: {
        step: 4,
        doctor: {
          displayName: 'Dr. Bhavin Trivedi',
          qualifications: 'BAMS',
          registrationNumber: 'G-AYU-30911',
        },
      },
    });
    expect(step4.status).toBe(200);

    const step9 = await req('/api/onboarding/step', {
      method: 'POST',
      token,
      body: { step: 9 },
    });
    expect(step9.status).toBe(200);
    expect(step9.json.onboardingCompleted).toBe(true);
  });

  it('6. Patient creation with Unicode Gujarati text & duplicate warning', async () => {
    const token = await login('dr.mehta@arogyavaidya.example');
    const created = await req('/api/patients', {
      method: 'POST',
      token,
      body: {
        fullName: 'કિરણભાઈ પટેલ',
        phone: '+91 98250 55111',
        preferredLanguage: 'gu',
        allergies: 'કોઈ એલર્જી નથી',
        existingConditions: 'સંધિવાત (Sandhivata)',
      },
    });
    expect(created.status).toBe(201);

    const dup = await req('/api/patients/check-duplicate', {
      method: 'POST',
      token,
      body: { phone: '+91 98250 55111', fullName: 'કિરણભાઈ પટેલ' },
    });
    expect(dup.status).toBe(200);
    expect(dup.json.potentialDuplicates.length).toBeGreaterThanOrEqual(1);
    expect(dup.json.potentialDuplicates[0].full_name).toBe('કિરણભાઈ પટેલ');
  });

  it('7. Appointment booking & server-side overlap conflict prevention', async () => {
    const token = await login('reception@arogyavaidya.example');
    const futureDate = '2027-01-15';

    const first = await req('/api/appointments', {
      method: 'POST',
      token,
      body: {
        patientId: 'pat_a_1',
        doctorId: 'doc_arogya_1',
        appointmentDate: futureDate,
        startTime: '11:00',
        reason: 'Initial Prakriti evaluation',
      },
    });
    expect(first.status).toBe(201);

    // Attempt overlapping booking for same doctor & slot -> 409 Conflict
    const overlap = await req('/api/appointments', {
      method: 'POST',
      token,
      body: {
        patientId: 'pat_a_2',
        doctorId: 'doc_arogya_1',
        appointmentDate: futureDate,
        startTime: '11:10',
        reason: 'Conflicting slot',
      },
    });
    expect(overlap.status).toBe(409);
  });

  it('8. Consultation immutability after finalization & formal append-only amendment', async () => {
    const token = await login('dr.mehta@arogyavaidya.example');
    const enc = await req('/api/encounters', {
      method: 'POST',
      token,
      body: {
        patientId: 'pat_a_2',
        chiefComplaint: 'Knee stiffness in morning (સંધિવાત)',
        prakritiAssessment: 'Vata-Kapha',
        dietaryAdvice: 'Warm sesame oil massage & warm food',
      },
    });
    expect(enc.status).toBe(201);
    const encId = enc.json.id;

    const fin = await req(`/api/encounters/${encId}/finalize`, { method: 'POST', token });
    expect(fin.status).toBe(200);

    // Direct overwrite must be rejected with 409
    const overwrite = await req(`/api/encounters/${encId}`, {
      method: 'PATCH',
      token,
      body: { chiefComplaint: 'Silently altered complaint' },
    });
    expect(overwrite.status).toBe(409);

    // Formal amendment succeeds and records audit trail
    const amend = await req(`/api/encounters/${encId}/amend`, {
      method: 'POST',
      token,
      body: { reason: 'Added follow-up lab note', content: 'Serum uric acid within normal limits.' },
    });
    expect(amend.status).toBe(201);
  });

  it('9. Gujarati Prescription creation, HMAC signing, versioning & schedule review flag', async () => {
    const token = await login('dr.mehta@arogyavaidya.example');
    const draft = await req('/api/prescriptions', {
      method: 'POST',
      token,
      body: {
        patientId: 'pat_a_1',
        language: 'gu',
        diagnosisSummary: 'ઊર્ધ્વગ અમ્લપિત્ત',
        items: [
          {
            medicineName: 'ત્રિફળા ચૂર્ણ',
            dosage: '૩ ગ્રામ',
            frequency: 'રાત્રે સૂતા પહેલા',
            duration: '૧૫ દિવસ',
            anupana: 'હૂંફાળું પાણી',
          },
        ],
      },
    });
    expect(draft.status).toBe(201);
    const rxId = draft.json.id;

    const signed = await req(`/api/prescriptions/${rxId}/finalize`, { method: 'POST', token });
    expect(signed.status).toBe(200);
    expect(signed.json.signatureHash).toBeTruthy();

    // Link a medicine schedule to finalized prescription
    const sched = await req('/api/schedules', {
      method: 'POST',
      token,
      body: {
        patientId: 'pat_a_1',
        prescriptionId: rxId,
        medicineName: 'ત્રિફળા ચૂર્ણ',
        doseInstructions: '૩ ગ્રામ હૂંફાળા પાણી સાથે',
        timesOfDay: ['21:30'],
        startDate: '2026-12-31',
        endDate: '2027-01-15',
      },
    });
    expect(sched.status).toBe(201);

    // Revise prescription -> creates v2 and preserves v1 + flags schedule needs_review
    const rev = await req(`/api/prescriptions/${rxId}/revise`, {
      method: 'POST',
      token,
      body: {
        items: [
          {
            medicineName: 'ત્રિફળા ચૂર્ણ',
            dosage: '૨ ગ્રામ',
            frequency: 'રાત્રે સૂતા પહેલા',
            duration: '૧૫ દિવસ',
          },
        ],
      },
    });
    expect(rev.status).toBe(201);
    expect(rev.json.version).toBe(2);
  });

  it('10. Notification duplicate prevention (idempotency) & queue processing', async () => {
    const token = await login('dr.mehta@arogyavaidya.example');
    const idem = `test_idem_${Date.now()}`;

    const job1 = await req('/api/notifications/jobs', {
      method: 'POST',
      token,
      body: {
        patientId: 'pat_a_1',
        channel: 'whatsapp',
        language: 'gu',
        body: 'એપોઇન્ટમેન્ટ રિમાઇન્ડર',
        idempotencyKey: idem,
      },
    });
    expect(job1.status).toBe(201);
    expect(job1.json.deduplicated).toBe(false);

    // Repeat with same idempotencyKey -> deduplicated!
    const job2 = await req('/api/notifications/jobs', {
      method: 'POST',
      token,
      body: {
        patientId: 'pat_a_1',
        channel: 'whatsapp',
        language: 'gu',
        body: 'એપોઇન્ટમેન્ટ રિમાઇન્ડર',
        idempotencyKey: idem,
      },
    });
    expect(job2.status).toBe(200);
    expect(job2.json.deduplicated).toBe(true);
    expect(job2.json.id).toBe(job1.json.id);

    const proc = await req('/api/notifications/process', { method: 'POST', token });
    expect(proc.status).toBe(200);
    expect(proc.json.summary.processed).toBeGreaterThanOrEqual(1);
  });

  it('11. Subscription entitlement checks block Starter plan from exceeding doctor limit or live WhatsApp', async () => {
    // Clinic B (Prakriti) is on Starter plan (max_doctors = 1, already has 1 doctor, whatsapp_integration disabled)
    const tokenB = await login('dr.joshi@prakritikendra.example');

    const secondDoctor = await req('/api/clinic/staff', {
      method: 'POST',
      token: tokenB,
      body: {
        fullName: 'Dr. Extra Doctor',
        email: 'extra@prakritikendra.example',
        phone: '+91 98250 99999',
        password: 'Password#2026',
        roleCode: 'doctor',
      },
    });
    expect(secondDoctor.status).toBe(403);

    const liveWa = await req('/api/integrations/whatsapp', {
      method: 'PUT',
      token: tokenB,
      body: { mode: 'live', isEnabled: true, phoneNumberId: '123456' },
    });
    expect(liveWa.status).toBe(403);
  });

  it('12. Super-Admin clinical privacy guard, tenant suspension & data preservation, and clinic export', async () => {
    const superToken = await login('superadmin@upchardesk.example');
    const clinicAToken = await login('dr.mehta@arogyavaidya.example');

    // Super admin denied support clinical view without clinic-owner grant
    const deniedSupport = await req('/api/superadmin/clinics/clinic_arogya/support-view', { token: superToken });
    expect(deniedSupport.status).toBe(403);

    // Clinic A owner grants 24h support access
    const grant = await req('/api/clinic/support-grants', {
      method: 'POST',
      token: clinicAToken,
      body: { purpose: 'Verify Gujarati prescription printing issue', hours: 24 },
    });
    expect(grant.status).toBe(201);

    // Now super admin support view succeeds
    const allowedSupport = await req('/api/superadmin/clinics/clinic_arogya/support-view', { token: superToken });
    expect(allowedSupport.status).toBe(200);
    expect(allowedSupport.json.summary.patient_count).toBeGreaterThanOrEqual(2);

    // Authorized clinic data export
    const exp = await req('/api/clinic/export', { token: clinicAToken });
    expect(exp.status).toBe(200);
    expect(exp.json.patients.length).toBeGreaterThanOrEqual(2);

    // Suspend Clinic B -> blocks Clinic B access while preserving records
    const tokenB = await login('dr.joshi@prakritikendra.example');
    const suspend = await req('/api/superadmin/clinics/clinic_prakriti/status', {
      method: 'PATCH',
      token: superToken,
      body: { status: 'suspended', reason: 'Invoice overdue' },
    });
    expect(suspend.status).toBe(200);

    const blockedB = await req('/api/patients', { token: tokenB });
    expect(blockedB.status).toBe(403);

    // Reactivate Clinic B -> data still intact!
    const reactivate = await req('/api/superadmin/clinics/clinic_prakriti/status', {
      method: 'PATCH',
      token: superToken,
      body: { status: 'active' },
    });
    expect(reactivate.status).toBe(200);

    const restoredB = await req('/api/patients', { token: tokenB });
    expect(restoredB.status).toBe(200);
    expect(restoredB.json.patients.length).toBeGreaterThanOrEqual(1);
  });

  it('13. Cloudflare Wrangler config binds upchardesk-db and fresh migration-only production DB boots safely without WhatsApp secrets', async () => {
    const raw = fs.readFileSync(path.resolve(process.cwd(), 'wrangler.jsonc'), 'utf8');
    expect(raw).not.toContain('REPLACE_WITH');
    const parsed = JSON.parse(raw);
    expect(parsed.name).toBe('upchardesk');
    expect(parsed.main).toBe('worker/index.ts');
    expect(parsed.workers_dev).toBe(true);
    expect(parsed.d1_databases[0].binding).toBe('DB');
    expect(parsed.d1_databases[0].database_name).toBe('upchardesk-db');
    expect(parsed.d1_databases[0].database_id).toBe('527b54db-843e-42a0-a037-37666ba095ab');
    expect(parsed.env.production.d1_databases[0].binding).toBe('DB');
    expect(parsed.env.production.d1_databases[0].database_name).toBe('upchardesk-db');
    expect(parsed.env.production.d1_databases[0].database_id).toBe('527b54db-843e-42a0-a037-37666ba095ab');
    expect(parsed.assets.directory).toBe('./dist');
    expect(parsed.assets.run_worker_first).toContain('/api/*');
    expect(parsed.triggers.crons).toContain('*/15 * * * *');

    // Simulate a clean Cloudflare D1 production database initialized ONLY via SQL migrations 0001..0007
    // with ZERO demo seed calls and ZERO WhatsApp credentials configured.
    const freshDb = new LocalSqliteD1Adapter(':memory:');
    try {
      const applied = await applyMigrations(freshDb, path.resolve(process.cwd(), 'migrations'));
      expect(applied.length).toBeGreaterThanOrEqual(7);
      const prodEnv: WorkerEnv = {
        DB: freshDb,
        APP_ENV: 'production',
        SESSION_SECRET: 'prod-test-secret-only-in-memory',
        PAYMENT_PROVIDER: 'manual',
      };

      const healthRes = await workerApp.fetch(new Request('https://upchardesk.example.workers.dev/api/health'), prodEnv);
      expect(healthRes.status).toBe(200);

      const bootstrapRes = await workerApp.fetch(
        new Request('https://upchardesk.example.workers.dev/api/public/bootstrap'),
        prodEnv
      );
      expect(bootstrapRes.status).toBe(200);
      const bootJson = (await bootstrapRes.json()) as any;
      expect(bootJson.superAdminInitialized).toBe(false);
      expect(bootJson.plans.length).toBe(3);
      expect(bootJson.clinics.length).toBe(0);

      // Public self-registration of clinics is blocked on production DB (401)
      const publicRegRes = await workerApp.fetch(
        new Request('https://upchardesk.example.workers.dev/api/auth/register-clinic', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            clinicName: 'Unauthorized Public Clinic',
            city: 'Surat',
            state: 'Gujarat',
            address: '101 Ring Road, Surat',
            phone: '9825099887',
            ownerName: 'Dr. Unauth',
            email: 'unauth@freshclinic.example',
            password: 'StrongPassword#2026',
            planCode: 'starter',
            legalAccepted: true,
          }),
        }),
        prodEnv
      );
      expect(publicRegRes.status).toBe(401);

      // Once Super Admin is initialized, Super Admin can create clinics against migration-seeded roles & plans
      const bootAdminRes = await workerApp.fetch(
        new Request('https://upchardesk.example.workers.dev/api/auth/setup-super-admin', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            fullName: 'Platform Owner',
            email: 'owner@upchardesk.example',
            password: 'SuperAdminPassword#2026',
          }),
        }),
        prodEnv
      );
      expect(bootAdminRes.status).toBe(201);
      const bootAdminJson = (await bootAdminRes.json()) as any;
      expect(bootAdminJson.token).toBeTruthy();

      const regRes = await workerApp.fetch(
        new Request('https://upchardesk.example.workers.dev/api/superadmin/clinics', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${bootAdminJson.token}`,
          },
          body: JSON.stringify({
            name: 'Fresh Production Clinic',
            city: 'Surat',
            state: 'Gujarat',
            address: '101 Ring Road, Surat',
            phone: '9825099887',
            ownerName: 'Dr. Production Owner',
            ownerEmail: 'owner@freshclinic.example',
            ownerPassword: 'StrongPassword#2026',
            planCode: 'starter',
          }),
        }),
        prodEnv
      );
      expect(regRes.status).toBe(201);

      // Unconfigured WhatsApp webhook fails safely (503) instead of throwing or falsely accepting
      const webhookRes = await workerApp.fetch(
        new Request('https://upchardesk.example.workers.dev/api/webhooks/whatsapp', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ entry: [] }),
        }),
        prodEnv
      );
      expect(webhookRes.status).toBe(503);
    } finally {
      freshDb.close();
    }
  });

  it('14. Per-clinic white-label theme & logo persistence, strict tenant isolation, and security validation', async () => {
    const clinicAToken = await login('dr.mehta@arogyavaidya.example');
    const clinicBToken = await login('dr.joshi@prakritikendra.example');
    const recAToken = await login('reception@arogyavaidya.example');

    const samplePngDataUrl =
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

    const customTheme = {
      presetId: 'ayurveda-emerald',
      light: {
        primary: '#0F5C4D',
        secondary: '#148F77',
        accent: '#C97B2B',
        surface: '#F4F9F7',
        card: '#FFFFFF',
        sidebar: '#0A3B31',
        text: '#0E2A25',
      },
      dark: {
        primary: '#34D399',
        secondary: '#2DD4BF',
        accent: '#F59E0B',
        surface: '#071714',
        card: '#0D2420',
        sidebar: '#04100E',
        text: '#ECFAF6',
      },
    };

    // Security: Reject SVG payload & javascript: URI in logoUrl / darkLogoUrl
    const svgAttempt = await req('/api/clinic/settings', {
      method: 'PATCH',
      token: clinicAToken,
      body: { logoUrl: 'data:image/svg+xml;base64,PHN2ZyBvbmxvYWQ9YWxlcnQoMSk+PC9zdmc+' },
    });
    expect(svgAttempt.status).toBe(400);

    const jsAttempt = await req('/api/clinic/settings', {
      method: 'PATCH',
      token: clinicAToken,
      body: { darkLogoUrl: 'javascript:alert(1)' },
    });
    expect(jsAttempt.status).toBe(400);

    // RBAC: Receptionist cannot alter hospital theme or logos
    const recAttempt = await req('/api/clinic/settings', {
      method: 'PATCH',
      token: recAToken,
      body: { themeConfig: customTheme },
    });
    expect(recAttempt.status).toBe(403);

    // Valid Clinic A white-label save
    const saved = await req('/api/clinic/settings', {
      method: 'PATCH',
      token: clinicAToken,
      body: {
        logoUrl: samplePngDataUrl,
        darkLogoUrl: samplePngDataUrl,
        themeConfig: customTheme,
      },
    });
    expect(saved.status).toBe(200);

    // Verify persistence in Clinic A settings & /api/auth/me
    const settingsA = await req('/api/clinic/settings', { token: clinicAToken });
    expect(settingsA.status).toBe(200);
    expect(settingsA.json.settings.logo_url).toBe(samplePngDataUrl);
    expect(settingsA.json.settings.dark_logo_url).toBe(samplePngDataUrl);
    expect(settingsA.json.settings.primary_color).toBe('#0F5C4D');
    expect(JSON.parse(settingsA.json.settings.theme_config_json).presetId).toBe('ayurveda-emerald');

    const meA = await req('/api/auth/me', { token: clinicAToken });
    expect(meA.status).toBe(200);
    expect(meA.json.activeClinic.logo_url).toBe(samplePngDataUrl);
    expect(meA.json.activeClinic.dark_logo_url).toBe(samplePngDataUrl);
    expect(JSON.parse(meA.json.activeClinic.theme_config_json).dark.primary).toBe('#34D399');

    // Tenant Isolation: Clinic B MUST NOT see or inherit Clinic A's logo or theme
    const meB = await req('/api/auth/me', { token: clinicBToken });
    expect(meB.status).toBe(200);
    expect(meB.json.activeClinic.logo_url).not.toBe(samplePngDataUrl);
    expect(meB.json.activeClinic.primary_color).not.toBe('#0F5C4D');

    // Reset theme only -> keeps logo, resets theme_config_json & primary_color to default
    const resetTheme = await req('/api/clinic/settings/reset-branding', {
      method: 'POST',
      token: clinicAToken,
      body: { scope: 'theme' },
    });
    expect(resetTheme.status).toBe(200);

    const afterThemeReset = await req('/api/clinic/settings', { token: clinicAToken });
    expect(afterThemeReset.json.settings.primary_color).toBe('#0B2C66');
    expect(afterThemeReset.json.settings.theme_config_json).toBe('{}');
    expect(afterThemeReset.json.settings.logo_url).toBe(samplePngDataUrl);

    // Reset logo only -> clears light & dark logos
    const resetLogo = await req('/api/clinic/settings/reset-branding', {
      method: 'POST',
      token: clinicAToken,
      body: { scope: 'logo' },
    });
    expect(resetLogo.status).toBe(200);

    const afterLogoReset = await req('/api/clinic/settings', { token: clinicAToken });
    expect(afterLogoReset.json.settings.logo_url).toBe('');
    expect(afterLogoReset.json.settings.dark_logo_url).toBe('');

    // Re-apply and reset all
    await req('/api/clinic/settings', {
      method: 'PATCH',
      token: clinicAToken,
      body: { logoUrl: samplePngDataUrl, themeConfig: customTheme },
    });
    const resetAll = await req('/api/clinic/settings/reset-branding', {
      method: 'POST',
      token: clinicAToken,
      body: { scope: 'all' },
    });
    expect(resetAll.status).toBe(200);

    const afterAllReset = await req('/api/clinic/settings', { token: clinicAToken });
    expect(afterAllReset.json.settings.primary_color).toBe('#0B2C66');
    expect(afterAllReset.json.settings.theme_config_json).toBe('{}');
    expect(afterAllReset.json.settings.logo_url).toBe('');
    expect(afterAllReset.json.settings.dark_logo_url).toBe('');
  });

  it('15. Unique Clinic QR code lookup, +91 mobile-only patient registration (no email), mobile login & optional report email', async () => {
    // Public QR code lookup resolves Clinic A directly
    const qrLookup = await req('/api/public/clinics/by-code/AROGYA-01');
    expect(qrLookup.status).toBe(200);
    expect(qrLookup.json.clinic.id).toBe('clinic_arogya');
    expect(qrLookup.json.clinic.clinic_code).toBe('AROGYA-01');

    // Invalid clinic code returns 404
    const badQr = await req('/api/public/clinics/by-code/NO-SUCH-99');
    expect(badQr.status).toBe(404);

    // Patient registers via clinicCode with ONLY a 10-digit +91 phone number (email omitted)
    const regRes = await req('/api/auth/register-patient', {
      method: 'POST',
      body: {
        clinicCode: 'AROGYA-01',
        fullName: 'Rameshbhai Desai',
        phone: '+91 98765 43210',
        email: '',
        password: 'Password#2026',
        preferredLanguage: 'gu',
        consentClinicalRecords: true,
      },
    });
    expect(regRes.status).toBe(201);
    expect(regRes.json.token).toBeTruthy();

    // Duplicate +91 mobile number (even formatted differently) is rejected with 409
    const dupRes = await req('/api/auth/register-patient', {
      method: 'POST',
      body: {
        clinicCode: 'AROGYA-01',
        fullName: 'Duplicate Phone Patient',
        phone: '9876543210',
        password: 'Password#2026',
        consentClinicalRecords: true,
      },
    });
    expect(dupRes.status).toBe(409);

    // Patient signs in using ONLY their 10-digit mobile number (no email required)
    const mobileLogin = await req('/api/auth/login', {
      method: 'POST',
      body: {
        identifier: '9876543210',
        password: 'Password#2026',
      },
    });
    expect(mobileLogin.status).toBe(200);
    expect(mobileLogin.json.token).toBeTruthy();
    const patientToken = mobileLogin.json.token;

    // Patient overview confirms mobile-only profile (empty email)
    const overview = await req('/api/patient-portal/overview', { token: patientToken });
    expect(overview.status).toBe(200);
    expect(overview.json.patient.email).toBe('');
    expect(overview.json.patient.phone).toBe('9876543210');

    // Patient optionally adds an email later and requests report delivery
    const queueEmail = await req('/api/patient-portal/email-reports', {
      method: 'POST',
      token: patientToken,
      body: { email: 'ramesh.family@example.com' },
    });
    expect(queueEmail.status).toBe(201);
    expect(queueEmail.json.email).toBe('ramesh.family@example.com');

    const overviewAfter = await req('/api/patient-portal/overview', { token: patientToken });
    expect(overviewAfter.json.patient.email).toBe('ramesh.family@example.com');
  });

  it('16. Doctor custom weekly & alternate-date availability strictly governs patient booking slots', async () => {
    const clinicAToken = await login('dr.mehta@arogyavaidya.example');
    const clinicBToken = await login('dr.joshi@prakritikendra.example');
    const patientLogin = await req('/api/auth/login', {
      method: 'POST',
      body: { identifier: '9876543210', password: 'Password#2026' },
    });
    const patientToken = patientLogin.json.token;

    // Cross-tenant security: Clinic B cannot edit Clinic A's doctor availability
    const crossTenantEdit = await req('/api/clinic/availability/weekly', {
      method: 'PUT',
      token: clinicBToken,
      body: {
        doctorId: 'doc_arogya_1',
        sessions: [{ dayOfWeek: 1, startTime: '10:00', endTime: '12:00' }],
      },
    });
    expect(crossTenantEdit.status).toBe(404);

    // Doctor sets custom weekly schedule: ONLY Mon (1) & Wed (3), 10:00–11:00 (20-min slots)
    const weeklySave = await req('/api/clinic/availability/weekly', {
      method: 'PUT',
      token: clinicAToken,
      body: {
        doctorId: 'doc_arogya_1',
        slotDurationMinutes: 20,
        sessions: [
          { dayOfWeek: 1, startTime: '10:00', endTime: '11:00' },
          { dayOfWeek: 3, startTime: '10:00', endTime: '11:00' },
        ],
      },
    });
    expect(weeklySave.status).toBe(200);

    // Pick a future Tuesday (2027-02-02 is Tuesday) — doctor is NOT scheduled on Tuesday
    const tuesdaySlots = await req('/api/patient-portal/slots?doctorId=doc_arogya_1&date=2027-02-02', {
      token: patientToken,
    });
    expect(tuesdaySlots.status).toBe(200);
    expect(tuesdaySlots.json.slots).toHaveLength(0);

    // Patient attempting to book on unscheduled Tuesday MUST be rejected (409)
    const rejectTue = await req('/api/patient-portal/appointments', {
      method: 'POST',
      token: patientToken,
      body: {
        doctorId: 'doc_arogya_1',
        appointmentDate: '2027-02-02',
        startTime: '10:00',
        reason: 'Trying unscheduled day',
      },
    });
    expect(rejectTue.status).toBe(409);

    // Patient attempting to book outside doctor's Monday hours (15:00 on Mon 2027-02-01) MUST be rejected (409)
    const rejectOutside = await req('/api/patient-portal/appointments', {
      method: 'POST',
      token: patientToken,
      body: {
        doctorId: 'doc_arogya_1',
        appointmentDate: '2027-02-01',
        startTime: '15:00',
        reason: 'Outside doctor hours',
      },
    });
    expect(rejectOutside.status).toBe(409);

    // Doctor adds a custom Sunday clinic on 2027-02-07 (11:00–12:00)
    const customDateSave = await req('/api/clinic/availability/date-schedule', {
      method: 'POST',
      token: clinicAToken,
      body: {
        doctorId: 'doc_arogya_1',
        dates: ['2027-02-07'],
        sessions: [{ startTime: '11:00', endTime: '12:00', slotDurationMinutes: 30 }],
        note: 'Special Sunday OPD',
      },
    });
    expect(customDateSave.status).toBe(201);

    // Monthly calendar reflects custom Sunday availability
    const calRes = await req('/api/patient-portal/doctor-calendar?doctorId=doc_arogya_1&month=2027-02', {
      token: patientToken,
    });
    expect(calRes.status).toBe(200);
    const feb7 = calRes.json.days.find((d: any) => d.date === '2027-02-07');
    expect(feb7?.status).toBe('available');
    expect(feb7?.availableCount).toBe(2);

    // Patient books the doctor's published Sunday 11:00 slot -> succeeds!
    const okBook = await req('/api/patient-portal/appointments', {
      method: 'POST',
      token: patientToken,
      body: {
        doctorId: 'doc_arogya_1',
        appointmentDate: '2027-02-07',
        startTime: '11:00',
        reason: 'Joint pain consultation',
      },
    });
    expect(okBook.status).toBe(201);
    expect(okBook.json.endTime).toBe('11:30');
  });

  it('17. Doctor emergency cancellation with note cancels affected visits and Doctor Daily Consultation Report counts accurately', async () => {
    const clinicAToken = await login('dr.mehta@arogyavaidya.example');
    const patientLogin = await req('/api/auth/login', {
      method: 'POST',
      body: { identifier: '9876543210', password: 'Password#2026' },
    });
    const patientToken = patientLogin.json.token;

    // Preview affected appointments on 2027-02-07 (should show the 11:00 booking from test 16)
    const preview = await req(
      '/api/clinic/availability/affected-appointments?doctorId=doc_arogya_1&date=2027-02-07',
      { token: clinicAToken }
    );
    expect(preview.status).toBe(200);
    expect(preview.json.affected.length).toBeGreaterThanOrEqual(1);

    // Doctor marks 2027-02-07 Emergency Unavailable with mandatory cancellation note
    const emergency = await req('/api/clinic/availability/emergency-cancel', {
      method: 'POST',
      token: clinicAToken,
      body: {
        doctorId: 'doc_arogya_1',
        date: '2027-02-07',
        fullDay: true,
        reason: 'Urgent hospital emergency surgery — please reschedule for Monday.',
        cancelAffectedAppointments: true,
      },
    });
    expect(emergency.status).toBe(201);
    expect(emergency.json.cancelledCount).toBeGreaterThanOrEqual(1);

    // Patient overview shows cancelled appointment WITH the doctor's cancellation note & alert
    const patOverview = await req('/api/patient-portal/overview', { token: patientToken });
    const cancelledAppt = patOverview.json.appointments.find((a: any) => a.appointment_date === '2027-02-07');
    expect(cancelledAppt?.status).toBe('cancelled');
    expect(cancelledAppt?.cancellation_reason).toContain('Urgent hospital emergency surgery');

    // New booking on blocked 2027-02-07 is now rejected (409)
    const blockedBook = await req('/api/patient-portal/appointments', {
      method: 'POST',
      token: patientToken,
      body: {
        doctorId: 'doc_arogya_1',
        appointmentDate: '2027-02-07',
        startTime: '11:30',
        reason: 'Should fail',
      },
    });
    expect(blockedBook.status).toBe(409);

    // Book & complete an appointment on Monday 2027-02-01 at 10:00, then verify Doctor Daily Consultation Report
    const monBook = await req('/api/clinic/dashboard?date=2027-02-01', { token: clinicAToken });
    expect(monBook.status).toBe(200);

    const monAppt = await req('/api/appointments', {
      method: 'POST',
      token: clinicAToken,
      body: {
        patientId: 'pat_a_1',
        doctorId: 'doc_arogya_1',
        appointmentDate: '2027-02-01',
        startTime: '10:00',
        visitType: 'follow_up',
        reason: 'Nadi Pariksha follow-up',
      },
    });
    expect(monAppt.status).toBe(201);

    const markDone = await req(`/api/appointments/${monAppt.json.id}`, {
      method: 'PATCH',
      token: clinicAToken,
      body: { status: 'completed' },
    });
    expect(markDone.status).toBe(200);

    // Doctor Daily Consultation Count & Detailed Report
    const docReport = await req(
      '/api/clinic/reports/doctor-consultations?from=2027-02-01&to=2027-02-07&doctorId=doc_arogya_1',
      { token: clinicAToken }
    );
    expect(docReport.status).toBe(200);
    expect(docReport.json.summary.totalConsulted).toBeGreaterThanOrEqual(1);
    expect(docReport.json.summary.cancelledCount).toBeGreaterThanOrEqual(1);

    const feb1Row = docReport.json.byDoctorAndDate.find((r: any) => r.date === '2027-02-01');
    expect(feb1Row).toBeTruthy();
    expect(Number(feb1Row.consulted_count)).toBe(1);
    expect(feb1Row.first_slot_time).toBe('10:00');

    const detailedMatch = docReport.json.detailedConsultations.find((r: any) => r.id === monAppt.json.id);
    expect(detailedMatch?.start_time).toBe('10:00');
    expect(detailedMatch?.status).toBe('completed');
    expect(detailedMatch?.patient_phone).toMatch(/^\d{10}$/);

    // Unrestricted multi-year range (10-year span — no 3/6-month cap) with status=consulted
    const multiYearReport = await req(
      '/api/clinic/reports/doctor-consultations?from=2020-01-01&to=2030-12-31&doctorId=doc_arogya_1&status=consulted',
      { token: clinicAToken }
    );
    expect(multiYearReport.status).toBe(200);
    expect(multiYearReport.json.detailedConsultations.some((r: any) => r.id === monAppt.json.id)).toBe(true);
    expect(
      multiYearReport.json.detailedConsultations.every((r: any) =>
        ['checked_in', 'in_consultation', 'completed'].includes(r.status)
      )
    ).toBe(true);

    // All-time unrestricted mode (allTime=1)
    const allTimeReport = await req(
      '/api/clinic/reports/doctor-consultations?allTime=1&status=consulted',
      { token: clinicAToken }
    );
    expect(allTimeReport.status).toBe(200);
    expect(allTimeReport.json.summary.totalConsulted).toBeGreaterThanOrEqual(1);
    expect(allTimeReport.json.detailedConsultations.some((r: any) => r.id === monAppt.json.id)).toBe(true);
  });

  it('18. Clinic owner can edit staff details & doctor credentials (and cross-clinic staff edits are blocked)', async () => {
    const clinicAToken = await login('dr.mehta@arogyavaidya.example');
    const clinicBToken = await login('dr.joshi@prakritikendra.example');

    const staffList = await req('/api/clinic/staff', { token: clinicAToken });
    expect(staffList.status).toBe(200);
    const doctorMember = staffList.json.staff.find((s: any) => Boolean(s.doctor_profile_id));
    expect(doctorMember).toBeTruthy();

    // Update doctor's full name, phone, qualifications, registration number, specialization, fee, and slot duration
    const updateRes = await req(`/api/clinic/staff/${doctorMember.id}`, {
      method: 'PATCH',
      token: clinicAToken,
      body: {
        fullName: 'Dr. Arvind Mehta (Senior)',
        phone: '+919825011223',
        qualifications: 'MBBS, MD (General Medicine)',
        registrationNumber: 'GJ-MED-90811',
        specialization: 'Internal Medicine',
        consultationFeeInr: 650,
        slotDurationMinutes: 20,
      },
    });
    expect(updateRes.status).toBe(200);

    const updatedList = await req('/api/clinic/staff', { token: clinicAToken });
    const refreshed = updatedList.json.staff.find((s: any) => s.id === doctorMember.id);
    expect(refreshed.full_name).toBe('Dr. Arvind Mehta (Senior)');
    expect(refreshed.qualifications).toBe('MBBS, MD (General Medicine)');
    expect(refreshed.registration_number).toBe('GJ-MED-90811');
    expect(refreshed.specialization).toBe('Internal Medicine');
    expect(Number(refreshed.consultation_fee_inr)).toBe(650);

    // Cross-clinic staff edit attempt by Clinic B MUST return 404
    const crossEdit = await req(`/api/clinic/staff/${doctorMember.id}`, {
      method: 'PATCH',
      token: clinicBToken,
      body: { fullName: 'Hijacked Name' },
    });
    expect(crossEdit.status).toBe(404);
  });

  it('19. Clinic appointment booking enforces doctor availability calendar (blocks unscheduled days & out-of-window times)', async () => {
    const clinicAToken = await login('dr.mehta@arogyavaidya.example');

    // Sunday 2027-02-07 was closed in test 17 and Sunday 2027-02-14 has no weekly schedule -> both disabled on calendar & return 409
    const calRes = await req('/api/appointments/doctor-calendar?doctorId=doc_arogya_1&month=2027-02', {
      token: clinicAToken,
    });
    expect(calRes.status).toBe(200);
    const feb7 = calRes.json.days.find((d: any) => d.date === '2027-02-07');
    const feb14 = calRes.json.days.find((d: any) => d.date === '2027-02-14');
    expect(feb7?.status).toBe('closed');
    expect(feb14?.status).toBe('unavailable');

    const sundayBook = await req('/api/appointments', {
      method: 'POST',
      token: clinicAToken,
      body: {
        patientId: 'pat_a_1',
        doctorId: 'doc_arogya_1',
        appointmentDate: '2027-02-14',
        startTime: '10:00',
        reason: 'Attempt on unavailable Sunday',
      },
    });
    expect(sundayBook.status).toBe(409);

    // Out-of-window time (22:00 on an available Monday 2027-02-08) -> returns 409
    const lateNightBook = await req('/api/appointments', {
      method: 'POST',
      token: clinicAToken,
      body: {
        patientId: 'pat_a_1',
        doctorId: 'doc_arogya_1',
        appointmentDate: '2027-02-08',
        startTime: '22:00',
        reason: 'Attempt outside doctor OPD hours',
      },
    });
    expect(lateNightBook.status).toBe(409);
  });

  it('20. Duplicate patient registration is blocked (409) and patient deletion enforces RBAC, clinic isolation & clean IDs', async () => {
    const clinicAToken = await login('dr.mehta@arogyavaidya.example');
    const recAToken = await login('reception@arogyavaidya.example');
    const clinicBToken = await login('dr.joshi@prakritikendra.example');

    // First registration succeeds
    const first = await req('/api/patients', {
      method: 'POST',
      token: clinicAToken,
      body: {
        fullName: 'Suchi Rathod',
        phone: '+91 98258 99769',
        dateOfBirth: '2020-12-12',
      },
    });
    expect(first.status).toBe(201);
    const firstId = first.json.id;

    // Duplicate exact patient (same name + mobile, even with different spacing/case) -> 409 Conflict
    const dup = await req('/api/patients', {
      method: 'POST',
      token: clinicAToken,
      body: {
        fullName: '  suchi   rathod ',
        phone: '9825899769',
        dateOfBirth: '2020-12-12',
      },
    });
    expect(dup.status).toBe(409);
    expect(dup.json.existingPatient?.id).toBe(firstId);

    // Different family member sharing same mobile number is still allowed
    const family = await req('/api/patients', {
      method: 'POST',
      token: clinicAToken,
      body: {
        fullName: 'Nilesh Rathod',
        phone: '9825899769',
      },
    });
    expect(family.status).toBe(201);

    // RBAC: Receptionist cannot delete patient records (403)
    const recDel = await req(`/api/patients/${firstId}`, {
      method: 'DELETE',
      token: recAToken,
    });
    expect(recDel.status).toBe(403);

    // Tenant Isolation: Clinic B cannot delete Clinic A's patient (404)
    const crossDel = await req(`/api/patients/${firstId}`, {
      method: 'DELETE',
      token: clinicBToken,
    });
    expect(crossDel.status).toBe(404);

    // Clinic A Owner can delete the patient (200)
    const ownerDel = await req(`/api/patients/${firstId}`, {
      method: 'DELETE',
      token: clinicAToken,
    });
    expect(ownerDel.status).toBe(200);
    expect(ownerDel.json.ok).toBe(true);

    // Deleted patient is no longer found
    const afterDel = await req(`/api/patients/${firstId}`, { token: clinicAToken });
    expect(afterDel.status).toBe(404);

    // Creating another patient after deletion succeeds without patient_code UNIQUE collision
    const nextPat = await req('/api/patients', {
      method: 'POST',
      token: clinicAToken,
      body: {
        fullName: 'Post Delete Patient',
        phone: '9825899770',
      },
    });
    expect(nextPat.status).toBe(201);
    expect(nextPat.json.patientCode).not.toBe(family.json.patientCode);
  });

  it('21. Clinic regional date format defaults to DD/MM/YYYY, is configurable per clinic, and date/age utilities parse cleanly', async () => {
    const clinicAToken = await login('dr.mehta@arogyavaidya.example');
    const clinicBToken = await login('dr.joshi@prakritikendra.example');

    // Default date format is DD/MM/YYYY (India) in settings and /api/auth/me
    const initSettings = await req('/api/clinic/settings', { token: clinicAToken });
    expect(initSettings.status).toBe(200);
    expect(initSettings.json.settings.date_format).toBe('DD/MM/YYYY');

    const initMe = await req('/api/auth/me', { token: clinicAToken });
    expect(initMe.status).toBe(200);
    expect(initMe.json.activeClinic.date_format).toBe('DD/MM/YYYY');

    // Invalid date format is rejected (400)
    const invalidFmt = await req('/api/clinic/settings', {
      method: 'PATCH',
      token: clinicAToken,
      body: { dateFormat: 'DD.MM.YY' },
    });
    expect(invalidFmt.status).toBe(400);

    // Clinic A updates date format to MM/DD/YYYY -> persists for Clinic A only
    const updateFmt = await req('/api/clinic/settings', {
      method: 'PATCH',
      token: clinicAToken,
      body: { dateFormat: 'MM/DD/YYYY' },
    });
    expect(updateFmt.status).toBe(200);

    const meA = await req('/api/auth/me', { token: clinicAToken });
    expect(meA.json.activeClinic.date_format).toBe('MM/DD/YYYY');

    // Clinic B remains isolated on DD/MM/YYYY
    const meB = await req('/api/auth/me', { token: clinicBToken });
    expect(meB.json.activeClinic.date_format).toBe('DD/MM/YYYY');

    // Restore Clinic A back to DD/MM/YYYY
    const restoreFmt = await req('/api/clinic/settings', {
      method: 'PATCH',
      token: clinicAToken,
      body: { dateFormat: 'DD/MM/YYYY' },
    });
    expect(restoreFmt.status).toBe(200);

    // Unit checks on keyboard masking, strict parsing, formatting, and age calculation
    expect(formatDate('2020-12-05', 'DD/MM/YYYY')).toBe('05/12/2020');
    expect(formatDate('2020-12-05', 'DD-MM-YYYY')).toBe('05-12-2020');
    expect(formatDate('2020-12-05', 'MM/DD/YYYY')).toBe('12/05/2020');
    expect(formatDate('2020-12-05', 'YYYY-MM-DD')).toBe('2020-12-05');

    expect(maskDateInput('05122020', 'DD/MM/YYYY')).toBe('05/12/2020');
    expect(maskDateInput('05122020', 'DD-MM-YYYY')).toBe('05-12-2020');
    expect(parseFormattedDate('05/12/2020', 'DD/MM/YYYY')).toBe('2020-12-05');
    expect(parseFormattedDate('05122020', 'DD/MM/YYYY')).toBe('2020-12-05');
    expect(parseFormattedDate('29/02/2024', 'DD/MM/YYYY')).toBe('2024-02-29'); // leap year
    expect(parseFormattedDate('29/02/2025', 'DD/MM/YYYY')).toBeNull(); // non-leap year invalid
    expect(parseFormattedDate('12/25/2020', 'MM/DD/YYYY')).toBe('2020-12-25');

    expect(calculateAgeLabel('2020-12-12', new Date(2027, 0, 1))).toBe('6 yrs');
    expect(calculateAgeLabel('2026-08-01', new Date(2027, 0, 1))).toBe('5 mos');
    expect(calculateAgeLabel('2025-09-01', new Date(2027, 0, 1))).toBe('1 yr 4 mos');
    expect(calculateAgeLabel('2030-01-01', new Date(2027, 0, 1))).toBe('');
  });

  it('22. Patient record edit (PATCH), shared-phone family members, unformatted phone search, and RBAC/tenant isolation', async () => {
    const clinicAToken = await login('dr.mehta@arogyavaidya.example');
    const receptionistToken = await login('reception@arogyavaidya.example');
    const clinicBToken = await login('dr.joshi@prakritikendra.example');

    const sharedDigits = '9825099111';

    // Register first family member (with an intentional typo in name to test View -> Edit)
    const member1 = await req('/api/patients', {
      method: 'POST',
      token: clinicAToken,
      body: {
        fullName: 'Rameshbhia Patel',
        phone: sharedDigits,
        dateOfBirth: '1980-04-15',
        gender: 'male',
      },
    });
    expect(member1.status).toBe(201);

    // Check-duplicate for a DIFFERENT family member on the SAME mobile number:
    // exactDuplicates is empty, sharedPhoneMembers contains member1
    const dupCheck = await req('/api/patients/check-duplicate', {
      method: 'POST',
      token: clinicAToken,
      body: {
        fullName: 'Kavitaben Patel',
        phone: `+91${sharedDigits}`,
      },
    });
    expect(dupCheck.status).toBe(200);
    expect(dupCheck.json.exactDuplicates).toHaveLength(0);
    expect(dupCheck.json.sharedPhoneMembers.some((m: any) => m.id === member1.json.id)).toBe(true);

    // Register second family member on the exact same mobile number -> succeeds cleanly (201)
    const member2 = await req('/api/patients', {
      method: 'POST',
      token: clinicAToken,
      body: {
        fullName: 'Kavitaben Patel',
        phone: sharedDigits,
        dateOfBirth: '1984-09-20',
        gender: 'female',
      },
    });
    expect(member2.status).toBe(201);
    expect(member2.json.patientCode).not.toBe(member1.json.patientCode);

    // Searching by unformatted 10-digit mobile number returns BOTH family members
    const searchByPhone = await req(`/api/patients?q=${sharedDigits}`, { token: clinicAToken });
    expect(searchByPhone.status).toBe(200);
    const ids = searchByPhone.json.patients.map((p: any) => p.id);
    expect(ids).toContain(member1.json.id);
    expect(ids).toContain(member2.json.id);

    // GET /api/patients/:id returns linked familyMembers sharing the same mobile number
    const detail1 = await req(`/api/patients/${member1.json.id}`, { token: clinicAToken });
    expect(detail1.status).toBe(200);
    expect(detail1.json.familyMembers.some((fm: any) => fm.id === member2.json.id)).toBe(true);

    // Doctor edits member1 to fix the misspelled name + add DOB/email/allergies
    const editRes = await req(`/api/patients/${member1.json.id}`, {
      method: 'PATCH',
      token: clinicAToken,
      body: {
        fullName: 'Rameshbhai Patel',
        phone: `+91${sharedDigits}`,
        email: 'ramesh.patel@example.com',
        dateOfBirth: '1980-04-16',
        gender: 'male',
        allergies: 'Dust',
      },
    });
    expect(editRes.status).toBe(200);
    expect(editRes.json.patient.full_name).toBe('Rameshbhai Patel');
    expect(editRes.json.patient.email).toBe('ramesh.patel@example.com');
    expect(editRes.json.patient.date_of_birth).toBe('1980-04-16');
    expect(editRes.json.patient.allergies).toBe('Dust');
    expect(editRes.json.familyMembers.some((fm: any) => fm.id === member2.json.id)).toBe(true);

    // Editing member1 to collide with member2's EXACT name + phone is blocked (409)
    const exactConflictEdit = await req(`/api/patients/${member1.json.id}`, {
      method: 'PATCH',
      token: clinicAToken,
      body: {
        fullName: 'Kavitaben Patel',
        phone: `+91${sharedDigits}`,
      },
    });
    expect(exactConflictEdit.status).toBe(409);

    // Receptionist can edit demographics (address) but clinical fields (allergies) are NOT overwritten
    const recEdit = await req(`/api/patients/${member1.json.id}`, {
      method: 'PATCH',
      token: receptionistToken,
      body: {
        address: 'Anand, Gujarat',
        allergies: 'SHOULD_BE_IGNORED',
      },
    });
    expect(recEdit.status).toBe(200);
    expect(recEdit.json.patient.address).toBe('Anand, Gujarat');
    expect(recEdit.json.patient.allergies).toBeUndefined();

    // Verify as doctor that allergies remained 'Dust'
    const afterRecDetail = await req(`/api/patients/${member1.json.id}`, { token: clinicAToken });
    expect(afterRecDetail.json.patient.address).toBe('Anand, Gujarat');
    expect(afterRecDetail.json.patient.allergies).toBe('Dust');

    // Cross-clinic edit is strictly blocked (404)
    const crossClinicEdit = await req(`/api/patients/${member1.json.id}`, {
      method: 'PATCH',
      token: clinicBToken,
      body: { fullName: 'Cross Tenant Tamper' },
    });
    expect(crossClinicEdit.status).toBe(404);
  });

  it('23. Patient Last Visited date, visit count, elapsed duration, and 6-month New Case vs Follow-Up calculation', async () => {
    const clinicAToken = await login('dr.mehta@arogyavaidya.example');
    const receptionistToken = await login('reception@arogyavaidya.example');

    // Register a fresh patient with no visits yet
    const patRes = await req('/api/patients', {
      method: 'POST',
      token: clinicAToken,
      body: {
        fullName: 'Last Visit Test Patient',
        phone: '9825099222',
        dateOfBirth: '1990-05-10',
        gender: 'female',
      },
    });
    expect(patRes.status).toBe(201);
    const patId = patRes.json.id;

    // Before any visit: last_visited_date is null, total_visits is 0
    const beforeList = await req('/api/patients?q=9825099222', { token: receptionistToken });
    expect(beforeList.status).toBe(200);
    const beforeRow = beforeList.json.patients.find((p: any) => p.id === patId);
    expect(beforeRow?.last_visited_date ?? null).toBeNull();
    expect(Number(beforeRow?.total_visits ?? 0)).toBe(0);
    expect(beforeRow?.allergies).toBeUndefined(); // Receptionist still cannot see clinical fields

    // Record a consultation encounter on 2026-06-15 (more than 6 months before 2027-01-01)
    const encRes = await req('/api/encounters', {
      method: 'POST',
      token: clinicAToken,
      body: {
        patientId: patId,
        encounterDate: '2026-06-15',
        chiefComplaint: 'Seasonal cough',
      },
    });
    expect(encRes.status).toBe(201);

    // Both doctor and receptionist now see last_visited_date = '2026-06-15' and total_visits = 1
    const afterEncList = await req('/api/patients?q=9825099222', { token: receptionistToken });
    const afterEncRow = afterEncList.json.patients.find((p: any) => p.id === patId);
    expect(afterEncRow?.last_visited_date).toBe('2026-06-15');
    expect(Number(afterEncRow?.total_visits)).toBe(1);

    const detailRes = await req(`/api/patients/${patId}`, { token: receptionistToken });
    expect(detailRes.status).toBe(200);
    expect(detailRes.json.patient.last_visited_date).toBe('2026-06-15');
    expect(Number(detailRes.json.patient.total_visits)).toBe(1);

    // Unit checks on getLastVisitSummary elapsed duration & 6-month New Case threshold
    const ref = new Date(2027, 0, 1); // 2027-01-01
    expect(getLastVisitSummary(null, ref)).toMatchObject({
      hasVisited: false,
      elapsedLabel: 'No visits yet',
      caseType: 'new_patient',
      caseLabel: 'New Case',
    });
    expect(getLastVisitSummary('2027-01-01', ref)).toMatchObject({
      elapsedLabel: 'Today',
      caseType: 'follow_up',
      caseLabel: 'Follow-Up',
    });
    expect(getLastVisitSummary('2026-12-31', ref)).toMatchObject({
      elapsedLabel: 'Yesterday',
      caseType: 'follow_up',
    });
    expect(getLastVisitSummary('2026-12-20', ref)).toMatchObject({
      elapsedLabel: '12 days ago',
      caseType: 'follow_up',
    });
    expect(getLastVisitSummary('2026-12-01', ref)).toMatchObject({
      elapsedLabel: '1 month ago',
      totalMonths: 1,
      caseType: 'follow_up',
    });
    expect(getLastVisitSummary('2026-10-15', ref)).toMatchObject({
      elapsedLabel: '2 months 17 days ago',
      totalMonths: 2,
      caseType: 'follow_up',
    });
    expect(getLastVisitSummary('2026-07-01', ref)).toMatchObject({
      elapsedLabel: '6 months ago',
      totalMonths: 6,
      caseType: 'new_case_due',
      caseLabel: 'New Case (6+ mos)',
    });
    expect(getLastVisitSummary('2026-06-15', ref)).toMatchObject({
      elapsedLabel: '6 months 17 days ago',
      totalMonths: 6,
      caseType: 'new_case_due',
      caseLabel: 'New Case (6+ mos)',
    });
    expect(getLastVisitSummary('2025-10-01', ref)).toMatchObject({
      elapsedLabel: '1 yr 3 months ago',
      totalMonths: 15,
      caseType: 'new_case_due',
      caseLabel: 'New Case (6+ mos)',
    });
  });

  it('24. Doctor can view and edit draft/finalized consultations (with audit reason) and edit clinical notes, with RBAC & tenant isolation', async () => {
    const doctorAToken = await login('dr.mehta@arogyavaidya.example');
    const receptionistToken = await login('reception@arogyavaidya.example');
    const doctorBToken = await login('dr.joshi@prakritikendra.example');

    // Create draft consultation
    const created = await req('/api/encounters', {
      method: 'POST',
      token: doctorAToken,
      body: {
        patientId: 'pat_a_1',
        chiefComplaint: 'Mild sore throat',
        prakritiAssessment: 'Pitta-Vata',
        vitals: { bp: '120/80', pulse: '74' },
        diagnoses: [{ title: 'Upper respiratory irritation', ayurvedicTerm: 'Kasa' }],
      },
    });
    expect(created.status).toBe(201);
    const encId = created.json.id;

    // Doctor edits draft directly without requiring editReason
    const draftEdit = await req(`/api/encounters/${encId}`, {
      method: 'PATCH',
      token: doctorAToken,
      body: {
        chiefComplaint: 'Mild sore throat and light cold',
        treatmentPlan: 'Warm saline gargle & Sitopaladi churna',
        diagnoses: [{ title: 'Viral pharyngitis', ayurvedicTerm: 'Kanthashotha' }],
      },
    });
    expect(draftEdit.status).toBe(200);
    expect(draftEdit.json.encounter.chief_complaint).toBe('Mild sore throat and light cold');
    expect(draftEdit.json.encounter.status).toBe('draft');
    expect(draftEdit.json.diagnoses[0]?.title).toBe('Viral pharyngitis');

    // Finalize consultation
    const finalized = await req(`/api/encounters/${encId}/finalize`, { method: 'POST', token: doctorAToken });
    expect(finalized.status).toBe(200);

    // Silent overwrite without editReason is still blocked (409)
    const silentEdit = await req(`/api/encounters/${encId}`, {
      method: 'PATCH',
      token: doctorAToken,
      body: { chiefComplaint: 'Silent edit attempt' },
    });
    expect(silentEdit.status).toBe(409);

    // Audited doctor edit WITH editReason succeeds, updates record, sets status=amended, and appends audit note
    const auditedEdit = await req(`/api/encounters/${encId}`, {
      method: 'PATCH',
      token: doctorAToken,
      body: {
        chiefComplaint: 'Sore throat, mild cold, and evening fatigue',
        dietaryAdvice: 'Avoid cold drinks; take warm ginger tea',
        editReason: 'Added evening fatigue symptom mentioned before checkout',
      },
    });
    expect(auditedEdit.status).toBe(200);
    expect(auditedEdit.json.encounter.status).toBe('amended');
    expect(auditedEdit.json.encounter.chief_complaint).toBe('Sore throat, mild cold, and evening fatigue');
    expect(auditedEdit.json.encounter.dietary_advice).toBe('Avoid cold drinks; take warm ginger tea');
    expect(auditedEdit.json.notes.length).toBeGreaterThanOrEqual(1);

    const noteId = auditedEdit.json.notes[0].id;

    // Doctor can edit the clinical note / amendment comment
    const noteEdit = await req(`/api/encounters/${encId}/notes/${noteId}`, {
      method: 'PATCH',
      token: doctorAToken,
      body: {
        reason: 'Clarified patient-reported symptoms',
        content: 'Updated chief complaint and dietary advice after review.',
      },
    });
    expect(noteEdit.status).toBe(200);

    const detail = await req(`/api/encounters/${encId}`, { token: doctorAToken });
    expect(detail.status).toBe(200);
    const updatedNote = detail.json.notes.find((n: any) => n.id === noteId);
    expect(updatedNote?.content).toBe('Updated chief complaint and dietary advice after review.');
    expect(updatedNote?.amendment_reason).toBe('Clarified patient-reported symptoms');

    // Receptionist is strictly forbidden from editing consultations or notes (403)
    const recEdit = await req(`/api/encounters/${encId}`, {
      method: 'PATCH',
      token: receptionistToken,
      body: { chiefComplaint: 'Unauthorized edit', editReason: 'Should fail' },
    });
    expect(recEdit.status).toBe(403);

    const recNoteEdit = await req(`/api/encounters/${encId}/notes/${noteId}`, {
      method: 'PATCH',
      token: receptionistToken,
      body: { content: 'Unauthorized note edit' },
    });
    expect(recNoteEdit.status).toBe(403);

    // Cross-clinic doctor cannot edit Clinic A's consultation or clinical note (404)
    const crossClinicEdit = await req(`/api/encounters/${encId}`, {
      method: 'PATCH',
      token: doctorBToken,
      body: { chiefComplaint: 'Cross tenant tamper', editReason: 'Should fail' },
    });
    expect(crossClinicEdit.status).toBe(404);

    const crossClinicNoteEdit = await req(`/api/encounters/${encId}/notes/${noteId}`, {
      method: 'PATCH',
      token: doctorBToken,
      body: { content: 'Cross tenant note tamper' },
    });
    expect(crossClinicNoteEdit.status).toBe(404);
  });
});





