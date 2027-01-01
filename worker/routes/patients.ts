import { Hono } from 'hono';
import { z } from 'zod';
import type { WorkerEnv } from '../types.ts';
import type { AppVariables } from '../middleware/auth.ts';
import { requireClinicPermission } from '../middleware/auth.ts';
import { PERMISSIONS } from '../lib/rbac.ts';
import { generateId } from '../lib/crypto.ts';
import { writeAuditLog } from '../lib/audit.ts';
import { formatIndianPhoneDisplay, normalizeIndianPhone } from '../lib/phone.ts';

const patientRoutes = new Hono<{ Bindings: WorkerEnv; Variables: AppVariables }>();

async function getPatientVisitStats(
  db: WorkerEnv['DB'],
  clinicId: string,
  patientId: string
): Promise<{ last_visited_date: string | null; total_visits: number }> {
  const [apptStats, encStats] = await Promise.all([
    db
      .prepare(
        `SELECT MAX(appointment_date) AS last_date, COUNT(*) AS cnt
         FROM appointments
         WHERE clinic_id = ? AND patient_id = ?
           AND status IN ('checked_in', 'in_consultation', 'completed')`
      )
      .bind(clinicId, patientId)
      .first<{ last_date: string | null; cnt: number }>(),
    db
      .prepare(
        `SELECT MAX(encounter_date) AS last_date, COUNT(*) AS cnt
         FROM encounters
         WHERE clinic_id = ? AND patient_id = ?`
      )
      .bind(clinicId, patientId)
      .first<{ last_date: string | null; cnt: number }>(),
  ]);

  const aDate = apptStats?.last_date ?? null;
  const eDate = encStats?.last_date ?? null;
  const last_visited_date = !aDate ? eDate : !eDate ? aDate : aDate >= eDate ? aDate : eDate;
  const total_visits = Math.max(Number(apptStats?.cnt ?? 0), Number(encStats?.cnt ?? 0));
  return { last_visited_date, total_visits };
}

// List & search patients (tenant-scoped, paginated, role-filtered clinical fields)
patientRoutes.get('/api/patients', async (c) => {
  const ctx = await requireClinicPermission(c, PERMISSIONS.PATIENTS_VIEW);
  if (ctx instanceof Response) return ctx;
  const { auth, clinicId } = ctx;

  const q = (c.req.query('q') ?? '').trim();
  const limit = Math.min(500, Math.max(1, Number(c.req.query('limit') ?? 200)));
  const offset = Math.max(0, Number(c.req.query('offset') ?? 0));
  const canSeeClinical = auth.permissions.has(PERMISSIONS.PATIENTS_CLINICAL_VIEW);

  const visitSelectCols = `
    CASE
      WHEN lv_a.last_appt_date IS NULL THEN lv_e.last_enc_date
      WHEN lv_e.last_enc_date IS NULL THEN lv_a.last_appt_date
      WHEN lv_a.last_appt_date >= lv_e.last_enc_date THEN lv_a.last_appt_date
      ELSE lv_e.last_enc_date
    END AS last_visited_date,
    CASE
      WHEN COALESCE(lv_a.completed_appt_count, 0) >= COALESCE(lv_e.enc_count, 0)
        THEN COALESCE(lv_a.completed_appt_count, 0)
      ELSE COALESCE(lv_e.enc_count, 0)
    END AS total_visits`;

  const visitJoins = `
    LEFT JOIN (
      SELECT patient_id,
             MAX(appointment_date) AS last_appt_date,
             COUNT(*) AS completed_appt_count
      FROM appointments
      WHERE clinic_id = ? AND status IN ('checked_in', 'in_consultation', 'completed')
      GROUP BY patient_id
    ) lv_a ON lv_a.patient_id = p.id
    LEFT JOIN (
      SELECT patient_id,
             MAX(encounter_date) AS last_enc_date,
             COUNT(*) AS enc_count
      FROM encounters
      WHERE clinic_id = ?
      GROUP BY patient_id
    ) lv_e ON lv_e.patient_id = p.id`;

  const selectCols = canSeeClinical
    ? `p.*, d.display_name AS assigned_doctor_name, ${visitSelectCols}`
    : `p.id, p.clinic_id, p.patient_code, p.full_name, p.date_of_birth, p.gender, p.phone, p.email,
       p.address, p.preferred_language, p.emergency_contact_name, p.emergency_contact_phone,
       p.assigned_doctor_id, p.status, p.registered_at, d.display_name AS assigned_doctor_name, ${visitSelectCols}`;

  let rows;
  let totalRow;

  if (q) {
    const like = `%${q}%`;
    const qDigits = q.replace(/\D/g, '');
    const digitsLike = qDigits ? `%${qDigits}%` : '';
    rows = await c.env.DB.prepare(
      `SELECT ${selectCols}
       FROM patients p
       LEFT JOIN doctor_profiles d ON d.id = p.assigned_doctor_id AND d.clinic_id = p.clinic_id
       ${visitJoins}
       WHERE p.clinic_id = ? AND p.status = 'active'
         AND (
           p.full_name LIKE ?
           OR p.phone LIKE ?
           OR p.patient_code LIKE ?
           OR (? != '' AND (p.phone_normalized LIKE ? OR REPLACE(REPLACE(p.phone, ' ', ''), '-', '') LIKE ?))
         )
       ORDER BY p.registered_at DESC
       LIMIT ? OFFSET ?`
    )
      .bind(clinicId, clinicId, clinicId, like, like, like, qDigits, digitsLike, digitsLike, limit, offset)
      .all();

    totalRow = await c.env.DB.prepare(
      `SELECT COUNT(*) AS cnt FROM patients
       WHERE clinic_id = ? AND status = 'active'
         AND (
           full_name LIKE ?
           OR phone LIKE ?
           OR patient_code LIKE ?
           OR (? != '' AND (phone_normalized LIKE ? OR REPLACE(REPLACE(phone, ' ', ''), '-', '') LIKE ?))
         )`
    )
      .bind(clinicId, like, like, like, qDigits, digitsLike, digitsLike)
      .first<{ cnt: number }>();
  } else {
    rows = await c.env.DB.prepare(
      `SELECT ${selectCols}
       FROM patients p
       LEFT JOIN doctor_profiles d ON d.id = p.assigned_doctor_id AND d.clinic_id = p.clinic_id
       ${visitJoins}
       WHERE p.clinic_id = ? AND p.status = 'active'
       ORDER BY p.registered_at DESC
       LIMIT ? OFFSET ?`
    )
      .bind(clinicId, clinicId, clinicId, limit, offset)
      .all();

    totalRow = await c.env.DB.prepare(
      `SELECT COUNT(*) AS cnt FROM patients WHERE clinic_id = ? AND status = 'active'`
    )
      .bind(clinicId)
      .first<{ cnt: number }>();
  }

  return c.json({
    patients: rows.results,
    total: totalRow?.cnt ?? 0,
    limit,
    offset,
  });
});

// Duplicate patient warning check (never auto-merges; separates exact duplicate from family members sharing a mobile number)
patientRoutes.post('/api/patients/check-duplicate', async (c) => {
  const ctx = await requireClinicPermission(c, PERMISSIONS.PATIENTS_VIEW);
  if (ctx instanceof Response) return ctx;
  const { clinicId } = ctx;

  const body = (await c.req.json().catch(() => null)) as Record<string, any> | null;
  const phone = String(body?.phone ?? '').trim();
  const fullName = String(body?.fullName ?? '').trim().replace(/\s+/g, ' ');

  if (!phone && !fullName) {
    return c.json({ potentialDuplicates: [], exactDuplicates: [], sharedPhoneMembers: [] });
  }

  const phoneNorm = normalizeIndianPhone(phone) ?? '';
  const matches = await c.env.DB.prepare(
    `SELECT id, patient_code, full_name, phone, phone_normalized, date_of_birth
     FROM patients
     WHERE clinic_id = ? AND status = 'active'
       AND ((? != '' AND (phone = ? OR (? != '' AND phone_normalized = ?))) OR (? != '' AND LOWER(TRIM(full_name)) = LOWER(?)))
     LIMIT 10`
  )
    .bind(clinicId, phone, phone, phoneNorm, phoneNorm, fullName, fullName)
    .all<{
      id: string;
      patient_code: string;
      full_name: string;
      phone: string;
      phone_normalized: string;
      date_of_birth: string;
    }>();

  const lowerName = fullName.toLowerCase();
  const exactDuplicates = matches.results.filter((m) => {
    const sameName = Boolean(lowerName) && m.full_name.trim().replace(/\s+/g, ' ').toLowerCase() === lowerName;
    const samePhone =
      (Boolean(phoneNorm) && m.phone_normalized === phoneNorm) ||
      (Boolean(phone) && m.phone === phone);
    return sameName && samePhone;
  });

  const sharedPhoneMembers = matches.results.filter((m) => {
    const samePhone =
      (Boolean(phoneNorm) && m.phone_normalized === phoneNorm) ||
      (Boolean(phone) && m.phone === phone);
    const sameName = Boolean(lowerName) && m.full_name.trim().replace(/\s+/g, ' ').toLowerCase() === lowerName;
    return samePhone && !sameName;
  });

  return c.json({
    potentialDuplicates: matches.results,
    exactDuplicates,
    sharedPhoneMembers,
  });
});

const patientCreateSchema = z.object({
  fullName: z.string().min(2).max(140),
  dateOfBirth: z.string().max(20).optional().default(''),
  gender: z.enum(['female', 'male', 'other', 'prefer_not_to_say', '']).optional().default(''),
  phone: z.string().min(8).max(24),
  email: z.string().email().or(z.literal('')).optional().default(''),
  address: z.string().max(300).optional().default(''),
  preferredLanguage: z.enum(['en', 'gu']).optional().default('en'),
  emergencyContactName: z.string().max(120).optional().default(''),
  emergencyContactPhone: z.string().max(24).optional().default(''),
  allergies: z.string().max(500).optional().default(''),
  existingConditions: z.string().max(500).optional().default(''),
  medicalSurgicalHistory: z.string().max(1000).optional().default(''),
  currentMedicines: z.string().max(500).optional().default(''),
  familyHistory: z.string().max(500).optional().default(''),
  assignedDoctorId: z.string().nullable().optional(),
  consentClinicalRecords: z.boolean().default(true),
  consentWhatsapp: z.boolean().default(false),
});

patientRoutes.post('/api/patients', async (c) => {
  const ctx = await requireClinicPermission(c, PERMISSIONS.PATIENTS_MANAGE);
  if (ctx instanceof Response) return ctx;
  const { auth, clinicId } = ctx;

  const body = await c.req.json().catch(() => null);
  const parsed = patientCreateSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Invalid patient details.', details: parsed.error.flatten() }, 400);
  }
  const d = parsed.data;

  // Validate assignedDoctorId belongs strictly to this clinic
  let assignedDoctorId: string | null = d.assignedDoctorId ?? null;
  if (assignedDoctorId) {
    const doc = await c.env.DB.prepare(
      `SELECT id FROM doctor_profiles WHERE id = ? AND clinic_id = ?`
    )
      .bind(assignedDoctorId, clinicId)
      .first();
    if (!doc) {
      return c.json({ error: 'Assigned doctor does not belong to this clinic.' }, 400);
    }
  }

  const cleanFullName = d.fullName.trim().replace(/\s+/g, ' ');
  const phoneNorm = normalizeIndianPhone(d.phone) ?? '';
  const formattedPhone = phoneNorm ? formatIndianPhoneDisplay(phoneNorm) : d.phone.trim();

  // Prevent accidental duplicate registrations (same clinic + same name + same mobile number)
  const exactDuplicate = await c.env.DB.prepare(
    `SELECT id, patient_code, full_name
     FROM patients
     WHERE clinic_id = ? AND status = 'active'
       AND LOWER(TRIM(full_name)) = LOWER(?)
       AND ((? != '' AND phone_normalized = ?) OR phone = ?)
     LIMIT 1`
  )
    .bind(clinicId, cleanFullName, phoneNorm, phoneNorm, formattedPhone)
    .first<{ id: string; patient_code: string; full_name: string }>();

  if (exactDuplicate) {
    return c.json(
      {
        error: `Patient "${exactDuplicate.full_name}" is already registered with this mobile number (${exactDuplicate.patient_code}). Duplicate entry was prevented.`,
        existingPatient: {
          id: exactDuplicate.id,
          patientCode: exactDuplicate.patient_code,
          fullName: exactDuplicate.full_name,
        },
      },
      409
    );
  }

  // Generate collision-free patient_code using highest existing sequence for the year (safe after deletions)
  const year = new Date().getUTCFullYear();
  const codePrefix = `PT-${year}-`;
  const lastCodeRow = await c.env.DB.prepare(
    `SELECT patient_code FROM patients
     WHERE clinic_id = ? AND patient_code LIKE ?
     ORDER BY LENGTH(patient_code) DESC, patient_code DESC
     LIMIT 1`
  )
    .bind(clinicId, `${codePrefix}%`)
    .first<{ patient_code: string }>();

  const lastSeq = lastCodeRow
    ? Number.parseInt(lastCodeRow.patient_code.slice(codePrefix.length), 10) || 0
    : 0;

  const patientId = generateId('pat');
  let patientCode = `${codePrefix}${String(lastSeq + 1).padStart(4, '0')}`;

  for (let attempt = 0; attempt < 5; attempt++) {
    patientCode = `${codePrefix}${String(lastSeq + 1 + attempt).padStart(4, '0')}`;
    try {
      await c.env.DB.prepare(
        `INSERT INTO patients
         (id, clinic_id, patient_code, full_name, date_of_birth, gender, phone, phone_normalized, email, address,
          preferred_language, emergency_contact_name, emergency_contact_phone,
          allergies, existing_conditions, medical_surgical_history, current_medicines, family_history, assigned_doctor_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
        .bind(
          patientId,
          clinicId,
          patientCode,
          cleanFullName,
          d.dateOfBirth,
          d.gender,
          formattedPhone,
          phoneNorm,
          d.email,
          d.address,
          d.preferredLanguage,
          d.emergencyContactName,
          d.emergencyContactPhone,
          d.allergies,
          d.existingConditions,
          d.medicalSurgicalHistory,
          d.currentMedicines,
          d.familyHistory,
          assignedDoctorId
        )
        .run();
      break;
    } catch (err: any) {
      if (attempt < 4 && String(err?.message ?? '').includes('UNIQUE')) {
        continue;
      }
      throw err;
    }
  }

  const consents: Array<[string, number]> = [
    ['clinical_records', d.consentClinicalRecords ? 1 : 0],
    ['appointment_reminders', 1],
    ['medicine_reminders', 1],
    ['whatsapp_notifications', d.consentWhatsapp ? 1 : 0],
  ];
  for (const [ctype, granted] of consents) {
    await c.env.DB.prepare(
      `INSERT INTO patient_consents (id, clinic_id, patient_id, consent_type, granted, granted_at, source)
       VALUES (?, ?, ?, ?, ?, CASE WHEN ? = 1 THEN strftime('%Y-%m-%dT%H:%M:%fZ','now') ELSE NULL END, 'clinic_desk')`
    )
      .bind(generateId('con'), clinicId, patientId, ctype, granted, granted)
      .run();
  }

  await writeAuditLog(c.env.DB, {
    clinicId,
    actorUserId: auth.user.id,
    actorRole: auth.roleCode,
    action: 'patient_created',
    entityType: 'patient',
    entityId: patientId,
    metadata: { patientCode },
  });

  return c.json({ id: patientId, patientCode }, 201);
});

// Single patient record with history (strictly tenant-isolated & role-scoped)
patientRoutes.get('/api/patients/:id', async (c) => {
  const ctx = await requireClinicPermission(c, PERMISSIONS.PATIENTS_VIEW, { clinicalData: true });
  if (ctx instanceof Response) return ctx;
  const { auth, clinicId } = ctx;
  const patientId = c.req.param('id');

  const canSeeClinical = auth.permissions.has(PERMISSIONS.PATIENTS_CLINICAL_VIEW);

  const patient = await c.env.DB.prepare(
    `SELECT * FROM patients WHERE id = ? AND clinic_id = ?`
  )
    .bind(patientId, clinicId)
    .first<Record<string, unknown>>();

  if (!patient) {
    await writeAuditLog(c.env.DB, {
      clinicId,
      actorUserId: auth.user.id,
      actorRole: auth.roleCode,
      action: 'patient_read_denied_or_missing',
      entityType: 'patient',
      entityId: patientId,
      outcome: 'denied',
    });
    return c.json({ error: 'Patient not found in your clinic.' }, 404);
  }

  // Strip restricted clinical columns if caller lacks PATIENTS_CLINICAL_VIEW (e.g., receptionist)
  const safePatient = canSeeClinical
    ? patient
    : {
        id: patient.id,
        clinic_id: patient.clinic_id,
        patient_code: patient.patient_code,
        full_name: patient.full_name,
        date_of_birth: patient.date_of_birth,
        gender: patient.gender,
        phone: patient.phone,
        email: patient.email,
        address: patient.address,
        preferred_language: patient.preferred_language,
        emergency_contact_name: patient.emergency_contact_name,
        emergency_contact_phone: patient.emergency_contact_phone,
        assigned_doctor_id: patient.assigned_doctor_id,
        registered_at: patient.registered_at,
      };

  const [consents, appointments, documents] = await Promise.all([
    c.env.DB.prepare(`SELECT * FROM patient_consents WHERE clinic_id = ? AND patient_id = ?`)
      .bind(clinicId, patientId)
      .all(),
    c.env.DB.prepare(
      `SELECT a.*, d.display_name AS doctor_name
       FROM appointments a
       JOIN doctor_profiles d ON d.id = a.doctor_id AND d.clinic_id = a.clinic_id
       WHERE a.clinic_id = ? AND a.patient_id = ?
       ORDER BY a.appointment_date DESC, a.start_time DESC LIMIT 50`
    )
      .bind(clinicId, patientId)
      .all(),
    canSeeClinical
      ? c.env.DB.prepare(
          `SELECT * FROM clinic_documents WHERE clinic_id = ? AND patient_id = ? ORDER BY created_at DESC`
        )
          .bind(clinicId, patientId)
          .all()
      : c.env.DB.prepare(
          `SELECT * FROM clinic_documents WHERE clinic_id = ? AND patient_id = ? AND document_type = 'consent_form' ORDER BY created_at DESC`
        )
          .bind(clinicId, patientId)
          .all(),
  ]);

  let encounters: unknown[] = [];
  let prescriptions: unknown[] = [];
  let schedules: unknown[] = [];

  if (canSeeClinical) {
    const [encRes, rxRes, schRes] = await Promise.all([
      c.env.DB.prepare(
        `SELECT e.*, d.display_name AS doctor_name
         FROM encounters e
         JOIN doctor_profiles d ON d.id = e.doctor_id AND d.clinic_id = e.clinic_id
         WHERE e.clinic_id = ? AND e.patient_id = ?
         ORDER BY e.encounter_date DESC, e.created_at DESC`
      )
        .bind(clinicId, patientId)
        .all(),
      c.env.DB.prepare(
        `SELECT rx.*, d.display_name AS doctor_name, d.qualifications, d.registration_number
         FROM prescriptions rx
         JOIN doctor_profiles d ON d.id = rx.doctor_id AND d.clinic_id = rx.clinic_id
         WHERE rx.clinic_id = ? AND rx.patient_id = ?
         ORDER BY rx.created_at DESC`
      )
        .bind(clinicId, patientId)
        .all(),
      c.env.DB.prepare(
        `SELECT * FROM medicine_schedules WHERE clinic_id = ? AND patient_id = ? ORDER BY created_at DESC`
      )
        .bind(clinicId, patientId)
        .all(),
    ]);
    encounters = encRes.results;
    prescriptions = rxRes.results;
    schedules = schRes.results;
  }

  const [visitStats, familyMembersRes] = await Promise.all([
    getPatientVisitStats(c.env.DB, clinicId, patientId),
    (() => {
      const patientPhoneNorm =
        String(patient.phone_normalized ?? '') || (normalizeIndianPhone(String(patient.phone ?? '')) ?? '');
      return patientPhoneNorm
        ? c.env.DB.prepare(
            `SELECT id, patient_code, full_name, date_of_birth, gender, phone
             FROM patients
             WHERE clinic_id = ? AND status = 'active' AND id != ?
               AND (phone_normalized = ? OR phone = ?)
             ORDER BY full_name ASC
             LIMIT 20`
          )
            .bind(clinicId, patientId, patientPhoneNorm, String(patient.phone ?? ''))
            .all()
        : Promise.resolve({ results: [] });
    })(),
  ]);

  return c.json({
    patient: { ...safePatient, ...visitStats },
    canSeeClinical,
    familyMembers: familyMembersRes.results,
    consents: consents.results,
    appointments: appointments.results,
    encounters,
    prescriptions,
    schedules,
    documents: documents.results,
  });
});

// Update patient demographics (and clinical fields if authorized)
patientRoutes.patch('/api/patients/:id', async (c) => {
  const ctx = await requireClinicPermission(c, PERMISSIONS.PATIENTS_MANAGE);
  if (ctx instanceof Response) return ctx;
  const { auth, clinicId } = ctx;
  const patientId = c.req.param('id');

  const existing = await c.env.DB.prepare(
    `SELECT id, full_name, phone, phone_normalized FROM patients WHERE id = ? AND clinic_id = ? AND status = 'active'`
  )
    .bind(patientId, clinicId)
    .first<{ id: string; full_name: string; phone: string; phone_normalized: string }>();
  if (!existing) {
    return c.json({ error: 'Patient not found in your clinic.' }, 404);
  }

  const body = await c.req.json().catch(() => null);
  const parsed = patientCreateSchema.partial().safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Invalid patient update fields.', details: parsed.error.flatten() }, 400);
  }
  const d = parsed.data;
  const canEditClinical = auth.permissions.has(PERMISSIONS.PATIENTS_CLINICAL_VIEW);

  const cleanFullName = d.fullName !== undefined ? d.fullName.trim().replace(/\s+/g, ' ') : null;
  if (cleanFullName !== null && cleanFullName.length < 2) {
    return c.json({ error: 'Patient full name must be at least 2 characters.' }, 400);
  }

  const updatedPhoneNorm = d.phone !== undefined ? (normalizeIndianPhone(d.phone) ?? '') : null;
  const updatedPhoneDisplay =
    d.phone !== undefined ? (updatedPhoneNorm ? formatIndianPhoneDisplay(updatedPhoneNorm) : d.phone.trim()) : null;

  const nextFullName = cleanFullName ?? existing.full_name;
  const nextPhoneNorm = updatedPhoneNorm ?? existing.phone_normalized ?? (normalizeIndianPhone(existing.phone) ?? '');
  const nextPhoneDisplay = updatedPhoneDisplay ?? existing.phone;

  // Prevent exact duplicate with another patient in the same clinic (same name + same mobile number),
  // while explicitly allowing family members with different names to share the same mobile number.
  const exactConflict = await c.env.DB.prepare(
    `SELECT id, patient_code, full_name
     FROM patients
     WHERE clinic_id = ? AND status = 'active' AND id != ?
       AND LOWER(TRIM(full_name)) = LOWER(?)
       AND ((? != '' AND phone_normalized = ?) OR phone = ?)
     LIMIT 1`
  )
    .bind(clinicId, patientId, nextFullName, nextPhoneNorm, nextPhoneNorm, nextPhoneDisplay)
    .first<{ id: string; patient_code: string; full_name: string }>();

  if (exactConflict) {
    return c.json(
      {
        error: `Another patient "${exactConflict.full_name}" (${exactConflict.patient_code}) already exists with this exact name and mobile number.`,
      },
      409
    );
  }

  const emergencyPhoneFormatted =
    d.emergencyContactPhone !== undefined
      ? (() => {
          const trimmed = d.emergencyContactPhone.trim();
          if (!trimmed) return '';
          const norm = normalizeIndianPhone(trimmed);
          return norm ? formatIndianPhoneDisplay(norm) : trimmed;
        })()
      : null;

  await c.env.DB.prepare(
    `UPDATE patients
     SET full_name = COALESCE(?, full_name),
         date_of_birth = COALESCE(?, date_of_birth),
         gender = COALESCE(?, gender),
         phone = COALESCE(?, phone),
         phone_normalized = COALESCE(?, phone_normalized),
         email = COALESCE(?, email),
         address = COALESCE(?, address),
         preferred_language = COALESCE(?, preferred_language),
         emergency_contact_name = COALESCE(?, emergency_contact_name),
         emergency_contact_phone = COALESCE(?, emergency_contact_phone),
         allergies = COALESCE(?, allergies),
         existing_conditions = COALESCE(?, existing_conditions),
         medical_surgical_history = COALESCE(?, medical_surgical_history),
         current_medicines = COALESCE(?, current_medicines),
         family_history = COALESCE(?, family_history),
         updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
     WHERE id = ? AND clinic_id = ?`
  )
    .bind(
      cleanFullName,
      d.dateOfBirth ?? null,
      d.gender ?? null,
      updatedPhoneDisplay,
      updatedPhoneNorm,
      d.email !== undefined ? d.email.trim() : null,
      d.address !== undefined ? d.address.trim() : null,
      d.preferredLanguage ?? null,
      d.emergencyContactName !== undefined ? d.emergencyContactName.trim() : null,
      emergencyPhoneFormatted,
      canEditClinical ? (d.allergies !== undefined ? d.allergies.trim() : null) : null,
      canEditClinical ? (d.existingConditions !== undefined ? d.existingConditions.trim() : null) : null,
      canEditClinical ? (d.medicalSurgicalHistory !== undefined ? d.medicalSurgicalHistory.trim() : null) : null,
      canEditClinical ? (d.currentMedicines !== undefined ? d.currentMedicines.trim() : null) : null,
      canEditClinical ? (d.familyHistory !== undefined ? d.familyHistory.trim() : null) : null,
      patientId,
      clinicId
    )
    .run();

  const updated = await c.env.DB.prepare(`SELECT * FROM patients WHERE id = ? AND clinic_id = ?`)
    .bind(patientId, clinicId)
    .first<Record<string, unknown>>();

  const safeUpdated =
    updated && !canEditClinical
      ? {
          id: updated.id,
          clinic_id: updated.clinic_id,
          patient_code: updated.patient_code,
          full_name: updated.full_name,
          date_of_birth: updated.date_of_birth,
          gender: updated.gender,
          phone: updated.phone,
          email: updated.email,
          address: updated.address,
          preferred_language: updated.preferred_language,
          emergency_contact_name: updated.emergency_contact_name,
          emergency_contact_phone: updated.emergency_contact_phone,
          assigned_doctor_id: updated.assigned_doctor_id,
          registered_at: updated.registered_at,
        }
      : updated;

  const updatedPhoneNormFinal =
    String(updated?.phone_normalized ?? '') || (normalizeIndianPhone(String(updated?.phone ?? '')) ?? '');
  const [visitStats, familyMembersRes] = await Promise.all([
    getPatientVisitStats(c.env.DB, clinicId, patientId),
    updatedPhoneNormFinal
      ? c.env.DB.prepare(
          `SELECT id, patient_code, full_name, date_of_birth, gender, phone
           FROM patients
           WHERE clinic_id = ? AND status = 'active' AND id != ?
             AND (phone_normalized = ? OR phone = ?)
           ORDER BY full_name ASC
           LIMIT 20`
        )
          .bind(clinicId, patientId, updatedPhoneNormFinal, String(updated?.phone ?? ''))
          .all()
      : Promise.resolve({ results: [] }),
  ]);

  await writeAuditLog(c.env.DB, {
    clinicId,
    actorUserId: auth.user.id,
    actorRole: auth.roleCode,
    action: 'patient_updated',
    entityType: 'patient',
    entityId: patientId,
  });

  return c.json({
    ok: true,
    patient: safeUpdated ? { ...safeUpdated, ...visitStats } : safeUpdated,
    familyMembers: familyMembersRes.results,
  });
});

// Delete a patient record (strictly tenant-isolated; restricted to clinic_owner, clinic_admin, or doctor)
patientRoutes.delete('/api/patients/:id', async (c) => {
  const ctx = await requireClinicPermission(c, PERMISSIONS.PATIENTS_MANAGE);
  if (ctx instanceof Response) return ctx;
  const { auth, clinicId } = ctx;
  const patientId = c.req.param('id');

  if (!['clinic_owner', 'clinic_admin', 'doctor'].includes(auth.roleCode)) {
    await writeAuditLog(c.env.DB, {
      clinicId,
      actorUserId: auth.user.id,
      actorRole: auth.roleCode,
      action: 'patient_delete_denied_role',
      entityType: 'patient',
      entityId: patientId,
      outcome: 'denied',
    });
    return c.json(
      { error: 'Only Clinic Owners, Clinic Admins, or Doctors can delete patient records.' },
      403
    );
  }

  const existing = await c.env.DB.prepare(
    `SELECT id, patient_code FROM patients WHERE id = ? AND clinic_id = ?`
  )
    .bind(patientId, clinicId)
    .first<{ id: string; patient_code: string }>();

  if (!existing) {
    await writeAuditLog(c.env.DB, {
      clinicId,
      actorUserId: auth.user.id,
      actorRole: auth.roleCode,
      action: 'patient_delete_denied_or_missing',
      entityType: 'patient',
      entityId: patientId,
      outcome: 'denied',
    });
    return c.json({ error: 'Patient not found in your clinic.' }, 404);
  }

  await c.env.DB.prepare(`DELETE FROM patients WHERE id = ? AND clinic_id = ?`)
    .bind(patientId, clinicId)
    .run();

  await writeAuditLog(c.env.DB, {
    clinicId,
    actorUserId: auth.user.id,
    actorRole: auth.roleCode,
    action: 'patient_deleted',
    entityType: 'patient',
    entityId: patientId,
    metadata: { patientCode: existing.patient_code },
  });

  return c.json({ ok: true, deletedPatientId: patientId, patientCode: existing.patient_code });
});

// Update patient consent status
patientRoutes.put('/api/patients/:id/consents', async (c) => {
  const ctx = await requireClinicPermission(c, PERMISSIONS.PATIENTS_MANAGE);
  if (ctx instanceof Response) return ctx;
  const { auth, clinicId } = ctx;
  const patientId = c.req.param('id');

  const body = await c.req.json().catch(() => null);
  const schema = z.object({
    consentType: z.enum([
      'clinical_records',
      'appointment_reminders',
      'medicine_reminders',
      'whatsapp_notifications',
      'email_notifications',
    ]),
    granted: z.boolean(),
    notes: z.string().max(200).optional().default(''),
  });
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Invalid consent payload.' }, 400);
  }

  const exists = await c.env.DB.prepare(`SELECT id FROM patients WHERE id = ? AND clinic_id = ?`)
    .bind(patientId, clinicId)
    .first();
  if (!exists) return c.json({ error: 'Patient not found.' }, 404);

  const nowIso = new Date().toISOString();
  const existingConsent = await c.env.DB.prepare(
    `SELECT id FROM patient_consents WHERE clinic_id = ? AND patient_id = ? AND consent_type = ?`
  )
    .bind(clinicId, patientId, parsed.data.consentType)
    .first<{ id: string }>();

  if (existingConsent) {
    await c.env.DB.prepare(
      `UPDATE patient_consents
       SET granted = ?,
           granted_at = CASE WHEN ? = 1 THEN ? ELSE granted_at END,
           revoked_at = CASE WHEN ? = 0 THEN ? ELSE NULL END,
           notes = ?,
           updated_at = ?
       WHERE id = ? AND clinic_id = ?`
    )
      .bind(
        parsed.data.granted ? 1 : 0,
        parsed.data.granted ? 1 : 0,
        nowIso,
        parsed.data.granted ? 1 : 0,
        nowIso,
        parsed.data.notes,
        nowIso,
        existingConsent.id,
        clinicId
      )
      .run();
  } else {
    await c.env.DB.prepare(
      `INSERT INTO patient_consents (id, clinic_id, patient_id, consent_type, granted, granted_at, revoked_at, source, notes)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'clinic_desk', ?)`
    )
      .bind(
        generateId('con'),
        clinicId,
        patientId,
        parsed.data.consentType,
        parsed.data.granted ? 1 : 0,
        parsed.data.granted ? nowIso : null,
        parsed.data.granted ? null : nowIso,
        parsed.data.notes
      )
      .run();
  }

  await writeAuditLog(c.env.DB, {
    clinicId,
    actorUserId: auth.user.id,
    actorRole: auth.roleCode,
    action: 'patient_consent_updated',
    entityType: 'patient_consent',
    entityId: patientId,
    metadata: { consentType: parsed.data.consentType, granted: parsed.data.granted },
  });

  return c.json({ ok: true });
});

// Add validated document metadata (never stores large binary blobs in D1)
patientRoutes.post('/api/patients/:id/documents', async (c) => {
  const ctx = await requireClinicPermission(c, PERMISSIONS.PATIENTS_MANAGE);
  if (ctx instanceof Response) return ctx;
  const { auth, clinicId } = ctx;
  const patientId = c.req.param('id');

  const body = await c.req.json().catch(() => null);
  const schema = z.object({
    title: z.string().min(2).max(160),
    documentType: z.enum(['lab_report', 'prescription_copy', 'consent_form', 'referral', 'other']),
    mimeType: z.enum(['application/pdf', 'image/jpeg', 'image/png']),
    sizeBytes: z.number().int().min(1).max(5 * 1024 * 1024),
    notes: z.string().max(300).optional().default(''),
  });
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Invalid document metadata. Allowed: PDF, JPEG, PNG up to 5 MB.' }, 400);
  }

  const pat = await c.env.DB.prepare(`SELECT id FROM patients WHERE id = ? AND clinic_id = ?`)
    .bind(patientId, clinicId)
    .first();
  if (!pat) return c.json({ error: 'Patient not found.' }, 404);

  const id = generateId('docf');
  await c.env.DB.prepare(
    `INSERT INTO clinic_documents (id, clinic_id, patient_id, title, document_type, mime_type, size_bytes, storage_mode, notes, uploaded_by_user_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'metadata_only', ?, ?)`
  )
    .bind(
      id,
      clinicId,
      patientId,
      parsed.data.title,
      parsed.data.documentType,
      parsed.data.mimeType,
      parsed.data.sizeBytes,
      parsed.data.notes,
      auth.user.id
    )
    .run();

  await writeAuditLog(c.env.DB, {
    clinicId,
    actorUserId: auth.user.id,
    actorRole: auth.roleCode,
    action: 'patient_document_logged',
    entityType: 'clinic_document',
    entityId: id,
  });

  return c.json({ id }, 201);
});

export default patientRoutes;
