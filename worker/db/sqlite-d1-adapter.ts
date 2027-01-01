import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import type { D1Database, D1PreparedStatement, D1Result } from '../types.ts';
import { hashPassword } from '../lib/crypto.ts';
import { PERMISSIONS, ROLE_PERMISSION_MAP } from '../lib/rbac.ts';

class SqlitePreparedStatement implements D1PreparedStatement {
  private readonly db: DatabaseSync;
  private readonly query: string;
  private params: unknown[];

  constructor(db: DatabaseSync, query: string, params: unknown[] = []) {
    this.db = db;
    this.query = query;
    this.params = params;
  }

  bind(...values: unknown[]): D1PreparedStatement {
    return new SqlitePreparedStatement(this.db, this.query, values);
  }

  async first<T = Record<string, unknown>>(colName?: string): Promise<T | null> {
    const stmt = this.db.prepare(this.query);
    const row = stmt.get(...(this.params as any[])) as Record<string, unknown> | undefined;
    if (!row) return null;
    if (colName) {
      return (row[colName] as T) ?? null;
    }
    return row as T;
  }

  async all<T = Record<string, unknown>>(): Promise<D1Result<T>> {
    const start = Date.now();
    const stmt = this.db.prepare(this.query);
    const rows = stmt.all(...(this.params as any[])) as T[];
    return {
      results: rows,
      success: true,
      meta: { duration: Date.now() - start, rows_read: rows.length },
    };
  }

  async run<T = Record<string, unknown>>(): Promise<D1Result<T>> {
    const start = Date.now();
    const stmt = this.db.prepare(this.query);
    const res = stmt.run(...(this.params as any[]));
    return {
      results: [],
      success: true,
      meta: {
        duration: Date.now() - start,
        changes: Number(res.changes ?? 0),
        last_row_id: Number(res.lastInsertRowid ?? 0),
        changed_db: Number(res.changes ?? 0) > 0,
      },
    };
  }
}

export class LocalSqliteD1Adapter implements D1Database {
  public readonly raw: DatabaseSync;

  constructor(dbPath: string) {
    if (dbPath !== ':memory:') {
      const dir = path.dirname(dbPath);
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
      }
    }
    this.raw = new DatabaseSync(dbPath);
    this.raw.exec('PRAGMA foreign_keys = ON;');
    this.raw.exec('PRAGMA journal_mode = WAL;');
  }

  prepare(query: string): D1PreparedStatement {
    return new SqlitePreparedStatement(this.raw, query);
  }

  async batch<T = unknown>(statements: D1PreparedStatement[]): Promise<D1Result<T>[]> {
    const results: D1Result<T>[] = [];
    this.raw.exec('BEGIN TRANSACTION');
    try {
      for (const stmt of statements) {
        results.push(await stmt.all<T>());
      }
      this.raw.exec('COMMIT');
      return results;
    } catch (err) {
      this.raw.exec('ROLLBACK');
      throw err;
    }
  }

  async exec(query: string): Promise<{ count: number; duration: number }> {
    const start = Date.now();
    this.raw.exec(query);
    return { count: 1, duration: Date.now() - start };
  }

  close(): void {
    this.raw.close();
  }
}

export async function applyMigrations(db: D1Database, migrationsDir: string): Promise<string[]> {
  await db.exec(`
    CREATE TABLE IF NOT EXISTS _d1_migrations (
      name TEXT PRIMARY KEY,
      applied_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
    );
  `);

  const files = fs
    .readdirSync(migrationsDir)
    .filter((f) => f.endsWith('.sql') && !f.startsWith('seed'))
    .sort();

  const applied: string[] = [];
  for (const file of files) {
    const exists = await db
      .prepare(`SELECT name FROM _d1_migrations WHERE name = ?`)
      .bind(file)
      .first();
    if (!exists) {
      const sql = fs.readFileSync(path.join(migrationsDir, file), 'utf8');
      await db.exec(sql);
      await db.prepare(`INSERT INTO _d1_migrations (name) VALUES (?)`).bind(file).run();
      applied.push(file);
    }
  }
  return applied;
}

export async function seedReferenceData(db: D1Database): Promise<void> {
  const roleRows = [
    ['role_super_admin', 'super_admin', 'Platform Super Administrator', 'platform', 'Operates SaaS tenants, plans, and platform security'],
    ['role_clinic_owner', 'clinic_owner', 'Clinic Owner', 'clinic', 'Full control over clinic workspace, staff, branding, billing, and exports'],
    ['role_clinic_admin', 'clinic_admin', 'Clinic Administrator', 'clinic', 'Configurable administrative access to clinic operations'],
    ['role_doctor', 'doctor', 'Doctor', 'clinic', 'Conducts consultations, clinical records, and signed prescriptions'],
    ['role_receptionist', 'receptionist', 'Receptionist', 'clinic', 'Registers patients, manages appointments, queue, and check-ins'],
    ['role_patient', 'patient', 'Patient', 'patient', 'Views own appointments, shared prescriptions, and medicine reminders'],
  ];

  for (const [id, code, name, scope, desc] of roleRows) {
    await db
      .prepare(`INSERT OR IGNORE INTO roles (id, code, name, scope, description) VALUES (?, ?, ?, ?, ?)`)
      .bind(id, code, name, scope, desc)
      .run();
  }

  for (const permCode of Object.values(PERMISSIONS)) {
    const [mod] = permCode.split('.');
    await db
      .prepare(`INSERT OR IGNORE INTO permissions (id, code, module, description) VALUES (?, ?, ?, ?)`)
      .bind(`perm_${permCode.replace(/\./g, '_')}`, permCode, mod, permCode)
      .run();
  }

  for (const [roleCode, perms] of Object.entries(ROLE_PERMISSION_MAP)) {
    const roleId = `role_${roleCode}`;
    for (const permCode of perms) {
      const permId = `perm_${permCode.replace(/\./g, '_')}`;
      await db
        .prepare(`INSERT OR IGNORE INTO role_permissions (role_id, permission_id) VALUES (?, ?)`)
        .bind(roleId, permId)
        .run();
    }
  }

  // Configurable Subscription Plans (prices editable by Super Admin in DB)
  const plans = [
    {
      id: 'plan_starter',
      code: 'starter',
      name: 'Starter',
      target_audience: 'For independent doctors & solo clinics',
      description: 'Essential clinic operations, bilingual A4 prescriptions, and patient booking for single-doctor clinics.',
      price_monthly: 999,
      price_yearly: 9990,
      trial_days: 14,
      sort_order: 1,
      entitlements: [
        ['max_doctors', 1, 1],
        ['max_staff', 3, 1],
        ['monthly_appointments', 300, 1],
        ['patient_portal', null, 1],
        ['whatsapp_integration', null, 0],
        ['prescription_branding', null, 1],
        ['advanced_reports', null, 0],
        ['custom_domain', null, 0],
        ['data_export', null, 1],
      ],
    },
    {
      id: 'plan_professional',
      code: 'professional',
      name: 'Professional',
      target_audience: 'For growing multi-doctor clinics',
      description: 'Multi-doctor scheduling, WhatsApp Cloud API notifications, medicine reminders, and operational analytics.',
      price_monthly: 2499,
      price_yearly: 24990,
      trial_days: 14,
      sort_order: 2,
      entitlements: [
        ['max_doctors', 5, 1],
        ['max_staff', 15, 1],
        ['monthly_appointments', 1500, 1],
        ['patient_portal', null, 1],
        ['whatsapp_integration', null, 1],
        ['prescription_branding', null, 1],
        ['advanced_reports', null, 1],
        ['custom_domain', null, 0],
        ['data_export', null, 1],
      ],
    },
    {
      id: 'plan_business',
      code: 'business',
      name: 'Business',
      target_audience: 'For multi-specialty clinics & nursing homes',
      description: 'High-volume consultations, custom domain support, priority support, and full clinic white-labeling.',
      price_monthly: 4999,
      price_yearly: 49990,
      trial_days: 14,
      sort_order: 3,
      entitlements: [
        ['max_doctors', 20, 1],
        ['max_staff', 60, 1],
        ['monthly_appointments', 10000, 1],
        ['patient_portal', null, 1],
        ['whatsapp_integration', null, 1],
        ['prescription_branding', null, 1],
        ['advanced_reports', null, 1],
        ['custom_domain', null, 1],
        ['data_export', null, 1],
      ],
    },
  ];

  for (const plan of plans) {
    await db
      .prepare(
        `INSERT OR IGNORE INTO subscription_plans
         (id, code, name, target_audience, description, price_monthly, price_yearly, currency, trial_days, sort_order)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'INR', ?, ?)`
      )
      .bind(
        plan.id,
        plan.code,
        plan.name,
        plan.target_audience,
        plan.description,
        plan.price_monthly,
        plan.price_yearly,
        plan.trial_days,
        plan.sort_order
      )
      .run();

    for (const [featureKey, limitValue, isEnabled] of plan.entitlements) {
      await db
        .prepare(
          `INSERT OR IGNORE INTO plan_entitlements (id, plan_id, feature_key, limit_value, is_enabled)
           VALUES (?, ?, ?, ?, ?)`
        )
        .bind(`ent_${plan.code}_${featureKey}`, plan.id, featureKey, limitValue, isEnabled)
        .run();
    }
  }
}

export async function seedDevelopmentDemoData(db: D1Database): Promise<void> {
  const existingClinic = await db.prepare(`SELECT id FROM clinics WHERE id = 'clinic_arogya'`).first();
  if (existingClinic) return;

  const devPasswordHash = await hashPassword('ClinicDemo#2026');
  const today = new Date().toISOString().slice(0, 10);
  const nextWeek = new Date(Date.now() + 7 * 86400_000).toISOString().slice(0, 10);
  const nextMonth = new Date(Date.now() + 30 * 86400_000).toISOString().slice(0, 10);

  // Two independent demo clinics for real multi-tenant verification
  await db
    .prepare(
      `INSERT INTO clinics (id, slug, clinic_code, name, clinic_type, country, state, city, address, phone, email, timezone, default_language, status, onboarding_completed, onboarding_step, legal_accepted_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', 1, 9, strftime('%Y-%m-%dT%H:%M:%fZ','now'))`
    )
    .bind(
      'clinic_arogya',
      'arogya-vaidya-ahmedabad',
      'AROGYA-01',
      'Arogya Medical Clinic',
      'general_clinic',
      'India',
      'Gujarat',
      'Ahmedabad',
      '204 Navrangpura Heritage Complex, C.G. Road, Ahmedabad 380009',
      '9825011001',
      'care@arogyavaidya.example',
      'Asia/Kolkata',
      'en'
    )
    .run();

  await db
    .prepare(
      `INSERT INTO clinics (id, slug, clinic_code, name, clinic_type, country, state, city, address, phone, email, timezone, default_language, status, onboarding_completed, onboarding_step, legal_accepted_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', 1, 9, strftime('%Y-%m-%dT%H:%M:%fZ','now'))`
    )
    .bind(
      'clinic_prakriti',
      'prakriti-chikitsa-vadodara',
      'PRAKRITI-01',
      'Prakriti Health Clinic',
      'multi_specialty_clinic',
      'India',
      'Gujarat',
      'Vadodara',
      '12 Alkapuri Medical Plaza, R.C. Dutt Road, Vadodara 390007',
      '9825022002',
      'desk@prakritikendra.example',
      'Asia/Kolkata',
      'gu'
    )
    .run();

  // Clinic settings
  const defaultHours = JSON.stringify({
    mon: { open: '09:30', close: '19:00', active: true },
    tue: { open: '09:30', close: '19:00', active: true },
    wed: { open: '09:30', close: '19:00', active: true },
    thu: { open: '09:30', close: '19:00', active: true },
    fri: { open: '09:30', close: '19:00', active: true },
    sat: { open: '09:30', close: '14:00', active: true },
    sun: { open: '09:30', close: '13:00', active: false },
  });

  await db
    .prepare(
      `INSERT INTO clinic_settings (id, clinic_id, primary_color, secondary_color, appointment_duration_minutes, working_hours_json, prescription_header_note, prescription_footer_note)
       VALUES ('set_arogya', 'clinic_arogya', '#155E4B', '#0F766E', 20, ?, 'Registered Medical Practice · Outpatient Consultation & Care', 'Please bring previous records on follow-up visit. Emergency care: visit nearest hospital.')`
    )
    .bind(defaultHours)
    .run();

  await db
    .prepare(
      `INSERT INTO clinic_settings (id, clinic_id, primary_color, secondary_color, appointment_duration_minutes, working_hours_json, prescription_header_note, prescription_footer_note)
       VALUES ('set_prakriti', 'clinic_prakriti', '#1E4E5F', '#2E7D6B', 30, ?, 'પ્રકૃતિ હેલ્થ ક્લિનિક · આઉટપેશન્ટ પરામર્શ અને સારવાર', 'ફોલો-અપ મુલાકાત સમયે આ પ્રિસ્ક્રિપ્શન સાથે લાવવું.')`
    )
    .bind(defaultHours)
    .run();

  // Domains (Shared path default + custom domain verification preview)
  await db
    .prepare(
      `INSERT INTO clinic_domains (id, clinic_id, hostname, domain_type, verification_token, verification_status, is_primary, verified_at)
       VALUES ('dom_arogya', 'clinic_arogya', 'arogya-vaidya-ahmedabad.upchardesk.local', 'shared_path', 'ud-verify-arogya01', 'verified', 1, strftime('%Y-%m-%dT%H:%M:%fZ','now'))`
    )
    .run();

  await db
    .prepare(
      `INSERT INTO clinic_domains (id, clinic_id, hostname, domain_type, verification_token, verification_status, is_primary, verified_at)
       VALUES ('dom_prakriti', 'clinic_prakriti', 'prakriti-chikitsa-vadodara.upchardesk.local', 'shared_path', 'ud-verify-prakriti01', 'verified', 1, strftime('%Y-%m-%dT%H:%M:%fZ','now'))`
    )
    .run();

  // Subscriptions
  await db
    .prepare(
      `INSERT INTO tenant_subscriptions (id, clinic_id, plan_id, billing_interval, status, payment_mode, current_period_start, current_period_end)
       VALUES ('sub_arogya', 'clinic_arogya', 'plan_professional', 'monthly', 'active', 'manual_test', ?, ?)`
    )
    .bind(today, nextMonth)
    .run();

  await db
    .prepare(
      `INSERT INTO tenant_subscriptions (id, clinic_id, plan_id, billing_interval, status, payment_mode, trial_ends_at, current_period_start, current_period_end)
       VALUES ('sub_prakriti', 'clinic_prakriti', 'plan_starter', 'monthly', 'trialing', 'manual_test', ?, ?, ?)`
    )
    .bind(nextWeek, today, nextMonth)
    .run();

  // Demo users across roles & two isolated clinics (synthetic test data only)
  const users: Array<[string, string, string, string, string, number]> = [
    ['usr_super', 'superadmin@upchardesk.example', '9000000001', 'Platform Operations Admin', 'en', 1],
    ['usr_arogya_owner', 'dr.mehta@arogyavaidya.example', '9825011001', 'Dr. Devanshi Mehta', 'en', 0],
    ['usr_arogya_rec', 'reception@arogyavaidya.example', '9825011002', 'Hetal Patel', 'gu', 0],
    ['usr_arogya_pat', 'patient.aarav@example.test', '9825033001', 'Aarav Shah', 'gu', 0],
    ['usr_prakriti_owner', 'dr.joshi@prakritikendra.example', '9825022002', 'Dr. Krunal Joshi', 'gu', 0],
  ];

  for (const [id, email, phone, fullName, lang, isSuper] of users) {
    const phoneNorm = '+91' + phone.replace(/\D/g, '').slice(-10);
    await db
      .prepare(
        `INSERT INTO users (id, email, phone, phone_normalized, full_name, password_hash, preferred_language, is_platform_super_admin, email_verified)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1)`
      )
      .bind(id, email, phone, phoneNorm, fullName, devPasswordHash, lang, isSuper)
      .run();
  }

  // Staff memberships
  await db
    .prepare(`INSERT INTO staff_memberships (id, clinic_id, user_id, role_code, status) VALUES ('mem_1', 'clinic_arogya', 'usr_arogya_owner', 'clinic_owner', 'active')`)
    .run();
  await db
    .prepare(`INSERT INTO staff_memberships (id, clinic_id, user_id, role_code, status) VALUES ('mem_2', 'clinic_arogya', 'usr_arogya_rec', 'receptionist', 'active')`)
    .run();
  await db
    .prepare(`INSERT INTO staff_memberships (id, clinic_id, user_id, role_code, status) VALUES ('mem_3', 'clinic_prakriti', 'usr_prakriti_owner', 'clinic_owner', 'active')`)
    .run();

  // Doctor profiles
  await db
    .prepare(
      `INSERT INTO doctor_profiles (id, clinic_id, user_id, display_name, qualifications, registration_number, registration_council, specialization, consultation_fee_inr, slot_duration_minutes, signature_label)
       VALUES ('doc_arogya_1', 'clinic_arogya', 'usr_arogya_owner', 'Dr. Devanshi Mehta', 'MBBS, MD (General Medicine)', 'G-MED-14892', 'Gujarat Medical Council', 'General Medicine & Internal Care', 400, 20, 'Dr. Devanshi Mehta, MBBS, MD (Reg. G-MED-14892)')`
    )
    .run();

  await db
    .prepare(
      `INSERT INTO doctor_profiles (id, clinic_id, user_id, display_name, qualifications, registration_number, registration_council, specialization, consultation_fee_inr, slot_duration_minutes, signature_label)
       VALUES ('doc_prakriti_1', 'clinic_prakriti', 'usr_prakriti_owner', 'Dr. Krunal Joshi', 'MBBS, DNB (Family Medicine)', 'G-MED-19344', 'Gujarat Medical Council', 'Family Medicine & Preventive Care', 500, 30, 'Dr. Krunal Joshi, MBBS, DNB (Reg. G-MED-19344)')`
    )
    .run();

  // Doctor weekly availability (Mon–Sat)
  for (let day = 1; day <= 6; day++) {
    await db
      .prepare(
        `INSERT INTO availability_rules (id, clinic_id, doctor_id, day_of_week, start_time, end_time, slot_duration_minutes)
         VALUES (?, 'clinic_arogya', 'doc_arogya_1', ?, '09:30', ?, 20)`
      )
      .bind(`avr_a_${day}`, day, day === 6 ? '14:00' : '18:30')
      .run();

    await db
      .prepare(
        `INSERT INTO availability_rules (id, clinic_id, doctor_id, day_of_week, start_time, end_time, slot_duration_minutes)
         VALUES (?, 'clinic_prakriti', 'doc_prakriti_1', ?, '10:00', ?, 30)`
      )
      .bind(`avr_p_${day}`, day, day === 6 ? '14:00' : '18:00')
      .run();
  }

  // Synthetic Patients (Clinic A & Clinic B — completely isolated)
  await db
    .prepare(
      `INSERT INTO patients (id, clinic_id, user_id, patient_code, full_name, date_of_birth, gender, phone, phone_normalized, email, address, preferred_language, allergies, existing_conditions, current_medicines, assigned_doctor_id)
       VALUES ('pat_a_1', 'clinic_arogya', 'usr_arogya_pat', 'AV-2026-001', 'Aarav Shah', '1989-06-14', 'male', '9825033001', '+919825033001', 'patient.aarav@example.test', 'Satellite Road, Ahmedabad', 'gu', 'No known drug allergies', 'Acid reflux, mild insomnia', 'None currently', 'doc_arogya_1')`
    )
    .run();

  await db
    .prepare(
      `INSERT INTO patients (id, clinic_id, user_id, patient_code, full_name, date_of_birth, gender, phone, phone_normalized, email, address, preferred_language, allergies, existing_conditions, current_medicines, assigned_doctor_id)
       VALUES ('pat_a_2', 'clinic_arogya', NULL, 'AV-2026-002', 'Meera Desai', '1978-11-03', 'female', '9825033002', '+919825033002', 'meera.d@example.test', 'Paldi, Ahmedabad', 'en', 'Sulfa sensitivity', 'Knee stiffness', 'Calcium supplement', 'doc_arogya_1')`
    )
    .run();

  await db
    .prepare(
      `INSERT INTO patients (id, clinic_id, user_id, patient_code, full_name, date_of_birth, gender, phone, phone_normalized, email, address, preferred_language, allergies, existing_conditions, current_medicines, assigned_doctor_id)
       VALUES ('pat_b_1', 'clinic_prakriti', NULL, 'PK-2026-001', 'Rameshbhai Parmar', '1967-02-20', 'male', '9825044001', '+919825044001', 'ramesh.p@example.test', 'Manjalpur, Vadodara', 'gu', 'None reported', 'Lower back discomfort', 'None', 'doc_prakriti_1')`
    )
    .run();

  // Consents
  for (const ctype of ['clinical_records', 'appointment_reminders', 'medicine_reminders', 'whatsapp_notifications']) {
    await db
      .prepare(
        `INSERT INTO patient_consents (id, clinic_id, patient_id, consent_type, granted, granted_at, source)
         VALUES (?, 'clinic_arogya', 'pat_a_1', ?, 1, strftime('%Y-%m-%dT%H:%M:%fZ','now'), 'registration')`
      )
      .bind(`con_a1_${ctype}`, ctype)
      .run();
  }

  // Appointments for today
  await db
    .prepare(
      `INSERT INTO appointments (id, clinic_id, patient_id, doctor_id, appointment_date, start_time, end_time, status, visit_type, reason, queue_number, booked_by_user_id)
       VALUES ('apt_a_1', 'clinic_arogya', 'pat_a_1', 'doc_arogya_1', ?, '10:00', '10:20', 'completed', 'new_consultation', 'Acidity and digestive heaviness after meals', 1, 'usr_arogya_rec')`
    )
    .bind(today)
    .run();

  await db
    .prepare(
      `INSERT INTO appointments (id, clinic_id, patient_id, doctor_id, appointment_date, start_time, end_time, status, visit_type, reason, queue_number, booked_by_user_id, checked_in_at)
       VALUES ('apt_a_2', 'clinic_arogya', 'pat_a_2', 'doc_arogya_1', ?, '10:40', '11:00', 'checked_in', 'follow_up', 'Follow-up for knee stiffness and Vata shamana regimen', 2, 'usr_arogya_rec', strftime('%Y-%m-%dT%H:%M:%fZ','now'))`
    )
    .bind(today)
    .run();

  await db
    .prepare(
      `INSERT INTO appointments (id, clinic_id, patient_id, doctor_id, appointment_date, start_time, end_time, status, visit_type, reason, queue_number, booked_by_user_id)
       VALUES ('apt_b_1', 'clinic_prakriti', 'pat_b_1', 'doc_prakriti_1', ?, '11:00', '11:30', 'confirmed', 'panchakarma', 'Kati Basti assessment', 1, 'usr_prakriti_owner')`
    )
    .bind(today)
    .run();

  // Sample Finalized Encounter & Prescription in Clinic A (Bilingual Gujarati + English)
  await db
    .prepare(
      `INSERT INTO encounters (id, clinic_id, patient_id, doctor_id, appointment_id, encounter_date, chief_complaint, present_illness, examination_findings, vitals_json, prakriti_assessment, clinical_assessment, treatment_plan, dietary_advice, lifestyle_recommendations, follow_up_instructions, next_follow_up_date, status, finalized_at, finalized_by_user_id, author_user_id)
       VALUES ('enc_a_1', 'clinic_arogya', 'pat_a_1', 'doc_arogya_1', 'apt_a_1', ?, 'Burning sensation in epigastrium after spicy meals (અમ્લપિત્ત)', 'Symptoms persisting for 3 weeks, aggravated by late dinner and tea on empty stomach.', 'Nadi: Pitta-pradhana; Jihva: slightly coated; Abdomen soft, mild epigastric tenderness.', '{"bp":"122/78","pulse":"76","weight_kg":"71","temp_f":"98.4"}', 'Pitta-Vata', 'Urdhwaga Amlapitta (Clinician evaluated)', 'Pitta-shamana oral formulations with Pathya diet for 14 days.', 'Avoid fermented, overly spicy and sour food. Prefer warm home-cooked moong dal, bottle gourd (દૂધી), and buttermilk in afternoon.', 'Dinner before 8:00 PM; 15-minute evening walk; avoid daytime sleeping.', 'Review after 14 days with symptom diary.', ?, 'finalized', strftime('%Y-%m-%dT%H:%M:%fZ','now'), 'usr_arogya_owner', 'usr_arogya_owner')`
    )
    .bind(today, nextWeek)
    .run();

  await db
    .prepare(
      `INSERT INTO diagnoses (id, clinic_id, encounter_id, code, title, ayurvedic_term, severity)
       VALUES ('diag_a_1', 'clinic_arogya', 'enc_a_1', 'AYU-AP-01', 'Acid Dyspepsia / Reflux', 'Urdhwaga Amlapitta (ઊર્ધ્વગ અમ્લપિત્ત)', 'Moderate')`
    )
    .run();

  await db
    .prepare(
      `INSERT INTO prescriptions (id, clinic_id, patient_id, doctor_id, encounter_id, prescription_number, version, language, diagnosis_summary, special_precautions, dietary_advice, follow_up_recommendations, follow_up_date, status, shared_with_patient, signed_at, signed_by_user_id, signature_hash)
       VALUES ('rx_a_1', 'clinic_arogya', 'pat_a_1', 'doc_arogya_1', 'enc_a_1', 'RX-AV-2026-0001', 1, 'gu', 'Urdhwaga Amlapitta (ઊર્ધ્વગ અમ્લપિત્ત)', 'તીખો, ખાટો અને તળેલો ખોરાક ટાળવો. લક્ષણો વધે તો તાત્કાલિક સંપર્ક કરવો.', 'સવારે અને સાંજે હળવો સાત્વિક ખોરાક, મગનું પાણી અને દૂધીનું શાક.', '૧૪ દિવસ પછી ફોલો-અપ માટે આવવું.', ?, 'finalized', 1, strftime('%Y-%m-%dT%H:%M:%fZ','now'), 'usr_arogya_owner', 'verified-clinician-signature-demo')`
    )
    .bind(nextWeek)
    .run();

  await db
    .prepare(
      `INSERT INTO prescription_items (id, clinic_id, prescription_id, sort_order, medicine_name, generic_or_classical_name, dosage, route, frequency, duration, quantity, food_instructions, anupana, special_instructions)
       VALUES ('rxi_a_1', 'clinic_arogya', 'rx_a_1', 1, 'Avipattikar Churna (અવિપત્તિકર ચૂર્ણ)', 'Classical Ayurvedic Formulation', '3 gm (½ tsp)', 'Oral', 'સવારે અને સાંજે (Twice daily)', '14 days', '100 gm jar', 'જમ્યા પહેલા ૧૫ મિનિટ (15 min before meals)', 'હૂંફાળું પાણી (Lukewarm water)', 'Clinician prescribed dose')`
    )
    .run();

  await db
    .prepare(
      `INSERT INTO prescription_items (id, clinic_id, prescription_id, sort_order, medicine_name, generic_or_classical_name, dosage, route, frequency, duration, quantity, food_instructions, anupana, special_instructions)
       VALUES ('rxi_a_2', 'clinic_arogya', 'rx_a_1', 2, 'Kamadudha Ras (કામદુધા રસ - સાદો)', 'Classical Pitta Shamana', '1 Tablet', 'Oral', 'સવારે અને રાત્રે (Twice daily)', '14 days', '30 Tablets', 'જમ્યા પછી (After meals)', 'સાદું પાણી અથવા દૂધ (Water or milk)', 'Do not exceed prescribed dose')`
    )
    .run();

  // Medicine Schedule linked to finalized prescription
  await db
    .prepare(
      `INSERT INTO medicine_schedules (id, clinic_id, patient_id, prescription_id, prescription_item_id, medicine_name, dose_instructions, times_of_day_json, start_date, end_date, frequency_label, special_instructions, preferred_channel, status, created_by_user_id)
       VALUES ('sch_a_1', 'clinic_arogya', 'pat_a_1', 'rx_a_1', 'rxi_a_1', 'Avipattikar Churna (અવિપત્તિકર ચૂર્ણ)', '3 gm (½ tsp) with lukewarm water before meals', '["08:00","19:30"]', ?, ?, 'Twice daily', 'જમ્યા પહેલા ૧૫ મિનિટ', 'in_app', 'active', 'usr_arogya_owner')`
    )
    .bind(today, nextWeek)
    .run();

  // Clinical Note Templates for Clinic A
  await db
    .prepare(
      `INSERT INTO clinical_note_templates (id, clinic_id, name, category, language, chief_complaint_template, examination_template, dietary_advice_template, lifestyle_template, created_by_user_id)
       VALUES ('tpl_a_1', 'clinic_arogya', 'Amlapitta (Pitta Balance) Template', 'kayachikitsa', 'en', 'Epigastric burning, sour belching, heaviness after meals', 'Nadi: Pitta-pradhana | Jihva: | Agni: | Koshtha:', 'Warm freshly cooked food, moong, bottle gourd, pomegranate. Avoid sour, fermented, spicy foods.', 'Regular meal times, dinner before 8 PM, avoid afternoon sleep.', 'usr_arogya_owner')`
    )
    .run();

  await db
    .prepare(
      `INSERT INTO clinical_note_templates (id, clinic_id, name, category, language, chief_complaint_template, examination_template, dietary_advice_template, lifestyle_template, created_by_user_id)
       VALUES ('tpl_a_2', 'clinic_arogya', 'સંધિવાત (Sandhivata) નમૂનો', 'vata_vyadhi', 'gu', 'સાંધાનો દુખાવો અને જકડાઈ જવું, ખાસ કરીને સવારે', 'નાડી: વાત-પ્રધાન | સાંધાની તપાસ: | અગ્નિ:', 'ગરમ, સ્નિગ્ધ અને સુપાચ્ય ખોરાક. ઠંડો અને વાસી ખોરાક ટાળવો.', 'હળવી કસરત, તલના તેલથી અભ્યંગ, ઠંડા પવનથી બચવું.', 'usr_arogya_owner')`
    )
    .run();

  // Integration accounts (default development mode — no external keys required)
  await db
    .prepare(
      `INSERT INTO integration_accounts (id, clinic_id, provider, mode, is_enabled, health_status, config_json)
       VALUES ('int_a_wa', 'clinic_arogya', 'whatsapp_cloud', 'development', 1, 'healthy', '{"templates":["appointment_confirmed","appointment_reminder","prescription_shared","medicine_reminder"]}')`
    )
    .run();

  // Sample in-app notification job
  await db
    .prepare(
      `INSERT INTO notification_jobs (id, clinic_id, recipient_user_id, recipient_patient_id, recipient_address, channel, message_type, language, subject, body, scheduled_for, status, idempotency_key, completed_at)
       VALUES ('ntf_a_1', 'clinic_arogya', 'usr_arogya_pat', 'pat_a_1', '9825033001', 'in_app', 'prescription_shared', 'gu', 'પ્રિસ્ક્રિપ્શન ઉપલબ્ધ છે', 'Dr. Devanshi Mehta દ્વારા તમારું પ્રિસ્ક્રિપ્શન RX-AV-2026-0001 શેર કરવામાં આવ્યું છે.', strftime('%Y-%m-%dT%H:%M:%fZ','now'), 'sent', 'seed_rx_a_1_shared', strftime('%Y-%m-%dT%H:%M:%fZ','now'))`
    )
    .run();

  // Platform announcement
  await db
    .prepare(
      `INSERT INTO platform_announcements (id, title, body, severity, created_by_user_id)
       VALUES ('ann_1', 'Cloudflare D1 & Gujarati A4 Print Ready', 'Bilingual English and Gujarati A4 prescription printing and DPDP patient consent logs are active for all workspaces.', 'info', 'usr_super')`
    )
    .run();
}
