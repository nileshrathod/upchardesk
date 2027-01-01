import { Hono } from 'hono';
import { z } from 'zod';
import type { WorkerEnv } from '../types.ts';
import type { AppVariables } from '../middleware/auth.ts';
import { requireClinicPermission } from '../middleware/auth.ts';
import { PERMISSIONS } from '../lib/rbac.ts';
import { generateId, hmacSha256Hex } from '../lib/crypto.ts';
import { writeAuditLog } from '../lib/audit.ts';

const clinicalRoutes = new Hono<{ Bindings: WorkerEnv; Variables: AppVariables }>();

// Reusable Clinical Note Templates
clinicalRoutes.get('/api/templates', async (c) => {
  const ctx = await requireClinicPermission(c, PERMISSIONS.CONSULTATIONS_VIEW);
  if (ctx instanceof Response) return ctx;
  const rows = await c.env.DB.prepare(
    `SELECT * FROM clinical_note_templates WHERE clinic_id = ? ORDER BY created_at DESC`
  )
    .bind(ctx.clinicId)
    .all();
  return c.json({ templates: rows.results });
});

clinicalRoutes.post('/api/templates', async (c) => {
  const ctx = await requireClinicPermission(c, PERMISSIONS.CONSULTATIONS_MANAGE);
  if (ctx instanceof Response) return ctx;
  const body = await c.req.json().catch(() => null);
  const schema = z.object({
    name: z.string().min(2).max(120),
    category: z.string().max(60).default('general_ayurveda'),
    language: z.enum(['en', 'gu']).default('en'),
    chiefComplaintTemplate: z.string().max(500).default(''),
    examinationTemplate: z.string().max(800).default(''),
    dietaryAdviceTemplate: z.string().max(800).default(''),
    lifestyleTemplate: z.string().max(800).default(''),
  });
  const parsed = schema.safeParse(body);
  if (!parsed.success) return c.json({ error: 'Invalid template fields.' }, 400);

  const id = generateId('tpl');
  await c.env.DB.prepare(
    `INSERT INTO clinical_note_templates
     (id, clinic_id, name, category, language, chief_complaint_template, examination_template, dietary_advice_template, lifestyle_template, created_by_user_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  )
    .bind(
      id,
      ctx.clinicId,
      parsed.data.name,
      parsed.data.category,
      parsed.data.language,
      parsed.data.chiefComplaintTemplate,
      parsed.data.examinationTemplate,
      parsed.data.dietaryAdviceTemplate,
      parsed.data.lifestyleTemplate,
      ctx.auth.user.id
    )
    .run();

  return c.json({ id }, 201);
});

// Consultations (Encounters)
clinicalRoutes.get('/api/encounters', async (c) => {
  const ctx = await requireClinicPermission(c, PERMISSIONS.CONSULTATIONS_VIEW, { clinicalData: true });
  if (ctx instanceof Response) return ctx;
  const patientId = c.req.query('patientId') || '';

  const rows = patientId
    ? await c.env.DB.prepare(
        `SELECT e.*, p.full_name AS patient_name, p.patient_code, d.display_name AS doctor_name
         FROM encounters e
         JOIN patients p ON p.id = e.patient_id AND p.clinic_id = e.clinic_id
         JOIN doctor_profiles d ON d.id = e.doctor_id AND d.clinic_id = e.clinic_id
         WHERE e.clinic_id = ? AND e.patient_id = ?
         ORDER BY e.encounter_date DESC, e.created_at DESC`
      )
        .bind(ctx.clinicId, patientId)
        .all()
    : await c.env.DB.prepare(
        `SELECT e.*, p.full_name AS patient_name, p.patient_code, d.display_name AS doctor_name
         FROM encounters e
         JOIN patients p ON p.id = e.patient_id AND p.clinic_id = e.clinic_id
         JOIN doctor_profiles d ON d.id = e.doctor_id AND d.clinic_id = e.clinic_id
         WHERE e.clinic_id = ?
         ORDER BY e.encounter_date DESC, e.created_at DESC LIMIT 50`
      )
        .bind(ctx.clinicId)
        .all();

  return c.json({ encounters: rows.results });
});

const encounterSchema = z.object({
  patientId: z.string().min(3),
  appointmentId: z.string().nullable().optional(),
  encounterDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  chiefComplaint: z.string().min(2).max(1000),
  presentIllness: z.string().max(2000).optional().default(''),
  relevantHistory: z.string().max(2000).optional().default(''),
  allergiesSnapshot: z.string().max(500).optional().default(''),
  examinationFindings: z.string().max(2000).optional().default(''),
  vitals: z
    .object({
      bp: z.string().max(30).optional(),
      pulse: z.string().max(20).optional(),
      weight_kg: z.string().max(20).optional(),
      temp_f: z.string().max(20).optional(),
    })
    .optional()
    .default({}),
  prakritiAssessment: z.string().max(120).optional().default(''),
  clinicalAssessment: z.string().max(2000).optional().default(''),
  treatmentPlan: z.string().max(2000).optional().default(''),
  dietaryAdvice: z.string().max(2000).optional().default(''),
  lifestyleRecommendations: z.string().max(2000).optional().default(''),
  followUpInstructions: z.string().max(1000).optional().default(''),
  nextFollowUpDate: z.string().max(20).nullable().optional(),
  diagnoses: z
    .array(
      z.object({
        code: z.string().max(40).optional().default(''),
        title: z.string().min(1).max(200),
        ayurvedicTerm: z.string().max(200).optional().default(''),
        severity: z.string().max(40).optional().default(''),
      })
    )
    .optional()
    .default([]),
});

clinicalRoutes.post('/api/encounters', async (c) => {
  const ctx = await requireClinicPermission(c, PERMISSIONS.CONSULTATIONS_MANAGE, { clinicalData: true });
  if (ctx instanceof Response) return ctx;
  const { auth, clinicId } = ctx;

  const body = await c.req.json().catch(() => null);
  const parsed = encounterSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Invalid consultation fields.', details: parsed.error.flatten() }, 400);
  }
  const d = parsed.data;

  // Verify patient belongs to this clinic
  const patient = await c.env.DB.prepare(`SELECT id, allergies FROM patients WHERE id = ? AND clinic_id = ?`)
    .bind(d.patientId, clinicId)
    .first<{ id: string; allergies: string }>();
  if (!patient) return c.json({ error: 'Patient not found in your clinic.' }, 404);

  // Resolve clinician doctor profile
  let doctorId = auth.doctorId;
  if (!doctorId) {
    const doc = await c.env.DB.prepare(`SELECT id FROM doctor_profiles WHERE clinic_id = ? AND is_active = 1 LIMIT 1`)
      .bind(clinicId)
      .first<{ id: string }>();
    doctorId = doc?.id ?? null;
  }
  if (!doctorId) {
    return c.json({ error: 'An active doctor profile is required to record consultations.' }, 400);
  }

  const encounterId = generateId('enc');
  const encounterDate = d.encounterDate || new Date().toISOString().slice(0, 10);

  await c.env.DB.prepare(
    `INSERT INTO encounters
     (id, clinic_id, patient_id, doctor_id, appointment_id, encounter_date, chief_complaint, present_illness,
      relevant_history, allergies_snapshot, examination_findings, vitals_json, prakriti_assessment,
      clinical_assessment, treatment_plan, dietary_advice, lifestyle_recommendations, follow_up_instructions,
      next_follow_up_date, status, author_user_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'draft', ?)`
  )
    .bind(
      encounterId,
      clinicId,
      d.patientId,
      doctorId,
      d.appointmentId ?? null,
      encounterDate,
      d.chiefComplaint,
      d.presentIllness,
      d.relevantHistory,
      d.allergiesSnapshot || patient.allergies || '',
      d.examinationFindings,
      JSON.stringify(d.vitals),
      d.prakritiAssessment,
      d.clinicalAssessment,
      d.treatmentPlan,
      d.dietaryAdvice,
      d.lifestyleRecommendations,
      d.followUpInstructions,
      d.nextFollowUpDate || null,
      auth.user.id
    )
    .run();

  for (const diag of d.diagnoses) {
    await c.env.DB.prepare(
      `INSERT INTO diagnoses (id, clinic_id, encounter_id, code, title, ayurvedic_term, severity)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    )
      .bind(generateId('diag'), clinicId, encounterId, diag.code, diag.title, diag.ayurvedicTerm, diag.severity)
      .run();
  }

  if (d.appointmentId) {
    await c.env.DB.prepare(
      `UPDATE appointments SET status = 'in_consultation', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
       WHERE id = ? AND clinic_id = ? AND status IN ('confirmed', 'checked_in')`
    )
      .bind(d.appointmentId, clinicId)
      .run();
  }

  await writeAuditLog(c.env.DB, {
    clinicId,
    actorUserId: auth.user.id,
    actorRole: auth.roleCode,
    action: 'encounter_draft_created',
    entityType: 'encounter',
    entityId: encounterId,
  });

  return c.json({ id: encounterId, status: 'draft' }, 201);
});

clinicalRoutes.get('/api/encounters/:id', async (c) => {
  const ctx = await requireClinicPermission(c, PERMISSIONS.CONSULTATIONS_VIEW, { clinicalData: true });
  if (ctx instanceof Response) return ctx;
  const encId = c.req.param('id');

  const encounter = await c.env.DB.prepare(
    `SELECT e.*, p.full_name AS patient_name, p.patient_code, p.date_of_birth, p.gender, p.phone AS patient_phone,
            d.display_name AS doctor_name, d.qualifications, d.registration_number
     FROM encounters e
     JOIN patients p ON p.id = e.patient_id AND p.clinic_id = e.clinic_id
     JOIN doctor_profiles d ON d.id = e.doctor_id AND d.clinic_id = e.clinic_id
     WHERE e.id = ? AND e.clinic_id = ?`
  )
    .bind(encId, ctx.clinicId)
    .first();

  if (!encounter) return c.json({ error: 'Consultation record not found.' }, 404);

  const [diagnoses, notes] = await Promise.all([
    c.env.DB.prepare(`SELECT * FROM diagnoses WHERE clinic_id = ? AND encounter_id = ?`).bind(ctx.clinicId, encId).all(),
    c.env.DB.prepare(
      `SELECT cn.*, u.full_name AS author_name FROM clinical_notes cn
       JOIN users u ON u.id = cn.author_user_id
       WHERE cn.clinic_id = ? AND cn.encounter_id = ? ORDER BY cn.created_at ASC`
    )
      .bind(ctx.clinicId, encId)
      .all(),
  ]);

  return c.json({ encounter, diagnoses: diagnoses.results, notes: notes.results });
});

const encounterUpdateSchema = encounterSchema.partial().extend({
  editReason: z.string().max(300).optional(),
});

// Edit consultation record:
// - Draft encounters can be updated directly by authorized clinicians.
// - Finalized/amended encounters reject silent overwrites (409), but allow audited doctor edits when an explicit editReason (>= 3 chars) is provided.
clinicalRoutes.patch('/api/encounters/:id', async (c) => {
  const ctx = await requireClinicPermission(c, PERMISSIONS.CONSULTATIONS_MANAGE, { clinicalData: true });
  if (ctx instanceof Response) return ctx;
  const encId = c.req.param('id');

  const existing = await c.env.DB.prepare(
    `SELECT * FROM encounters WHERE id = ? AND clinic_id = ?`
  )
    .bind(encId, ctx.clinicId)
    .first<Record<string, any>>();

  if (!existing) return c.json({ error: 'Consultation not found.' }, 404);

  const body = await c.req.json().catch(() => null);
  const parsed = encounterUpdateSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Invalid consultation update.', details: parsed.error.flatten() }, 400);
  }
  const d = parsed.data;
  const editReason = String(d.editReason ?? '').trim();

  if (existing.status !== 'draft' && editReason.length < 3) {
    return c.json(
      {
        error:
          'Finalized clinical records cannot be silently overwritten. Provide a reason for edit (at least 3 characters) or add a formal amendment.',
      },
      409
    );
  }

  const nextStatus = existing.status === 'draft' ? 'draft' : 'amended';

  await c.env.DB.prepare(
    `UPDATE encounters
     SET encounter_date = COALESCE(?, encounter_date),
         chief_complaint = COALESCE(?, chief_complaint),
         present_illness = COALESCE(?, present_illness),
         relevant_history = COALESCE(?, relevant_history),
         examination_findings = COALESCE(?, examination_findings),
         vitals_json = COALESCE(?, vitals_json),
         prakriti_assessment = COALESCE(?, prakriti_assessment),
         clinical_assessment = COALESCE(?, clinical_assessment),
         treatment_plan = COALESCE(?, treatment_plan),
         dietary_advice = COALESCE(?, dietary_advice),
         lifestyle_recommendations = COALESCE(?, lifestyle_recommendations),
         follow_up_instructions = COALESCE(?, follow_up_instructions),
         next_follow_up_date = CASE WHEN ? = 1 THEN ? ELSE next_follow_up_date END,
         status = ?,
         updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
     WHERE id = ? AND clinic_id = ?`
  )
    .bind(
      d.encounterDate ?? null,
      d.chiefComplaint !== undefined ? d.chiefComplaint.trim() : null,
      d.presentIllness !== undefined ? d.presentIllness.trim() : null,
      d.relevantHistory !== undefined ? d.relevantHistory.trim() : null,
      d.examinationFindings !== undefined ? d.examinationFindings.trim() : null,
      d.vitals ? JSON.stringify(d.vitals) : null,
      d.prakritiAssessment !== undefined ? d.prakritiAssessment.trim() : null,
      d.clinicalAssessment !== undefined ? d.clinicalAssessment.trim() : null,
      d.treatmentPlan !== undefined ? d.treatmentPlan.trim() : null,
      d.dietaryAdvice !== undefined ? d.dietaryAdvice.trim() : null,
      d.lifestyleRecommendations !== undefined ? d.lifestyleRecommendations.trim() : null,
      d.followUpInstructions !== undefined ? d.followUpInstructions.trim() : null,
      d.nextFollowUpDate !== undefined ? 1 : 0,
      d.nextFollowUpDate ? d.nextFollowUpDate : null,
      nextStatus,
      encId,
      ctx.clinicId
    )
    .run();

  if (d.diagnoses !== undefined) {
    await c.env.DB.prepare(`DELETE FROM diagnoses WHERE clinic_id = ? AND encounter_id = ?`)
      .bind(ctx.clinicId, encId)
      .run();
    for (const diag of d.diagnoses) {
      await c.env.DB.prepare(
        `INSERT INTO diagnoses (id, clinic_id, encounter_id, code, title, ayurvedic_term, severity)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
        .bind(generateId('diag'), ctx.clinicId, encId, diag.code, diag.title.trim(), diag.ayurvedicTerm, diag.severity)
        .run();
    }
  }

  if (existing.status !== 'draft') {
    const changedFields: string[] = [];
    if (d.chiefComplaint !== undefined && d.chiefComplaint.trim() !== String(existing.chief_complaint ?? '')) {
      changedFields.push('Chief Complaint');
    }
    if (d.presentIllness !== undefined && d.presentIllness.trim() !== String(existing.present_illness ?? '')) {
      changedFields.push('Present Illness');
    }
    if (d.examinationFindings !== undefined && d.examinationFindings.trim() !== String(existing.examination_findings ?? '')) {
      changedFields.push('Examination Findings');
    }
    if (d.prakritiAssessment !== undefined && d.prakritiAssessment.trim() !== String(existing.prakriti_assessment ?? '')) {
      changedFields.push('Prakriti');
    }
    if (d.vitals !== undefined && JSON.stringify(d.vitals) !== String(existing.vitals_json ?? '{}')) {
      changedFields.push('Vitals');
    }
    if (d.clinicalAssessment !== undefined && d.clinicalAssessment.trim() !== String(existing.clinical_assessment ?? '')) {
      changedFields.push('Clinical Assessment');
    }
    if (d.treatmentPlan !== undefined && d.treatmentPlan.trim() !== String(existing.treatment_plan ?? '')) {
      changedFields.push('Treatment Plan');
    }
    if (d.dietaryAdvice !== undefined && d.dietaryAdvice.trim() !== String(existing.dietary_advice ?? '')) {
      changedFields.push('Dietary Advice');
    }
    if (d.lifestyleRecommendations !== undefined && d.lifestyleRecommendations.trim() !== String(existing.lifestyle_recommendations ?? '')) {
      changedFields.push('Lifestyle');
    }
    if (d.followUpInstructions !== undefined && d.followUpInstructions.trim() !== String(existing.follow_up_instructions ?? '')) {
      changedFields.push('Follow-Up Instructions');
    }
    if (d.nextFollowUpDate !== undefined && (d.nextFollowUpDate || null) !== (existing.next_follow_up_date || null)) {
      changedFields.push('Next Follow-Up Date');
    }
    if (d.diagnoses !== undefined) {
      changedFields.push('Diagnoses');
    }

    const summaryNote =
      changedFields.length > 0
        ? `Doctor updated consultation record (${changedFields.join(', ')}).`
        : 'Doctor reviewed and updated consultation record.';

    await c.env.DB.prepare(
      `INSERT INTO clinical_notes (id, clinic_id, encounter_id, note_type, content, amendment_reason, author_user_id)
       VALUES (?, ?, ?, 'amendment', ?, ?, ?)`
    )
      .bind(generateId('note'), ctx.clinicId, encId, summaryNote, editReason, ctx.auth.user.id)
      .run();

    await writeAuditLog(c.env.DB, {
      clinicId: ctx.clinicId,
      actorUserId: ctx.auth.user.id,
      actorRole: ctx.auth.roleCode,
      action: 'encounter_amended_edit',
      entityType: 'encounter',
      entityId: encId,
      metadata: { reason: editReason, changedFields },
    });
  } else {
    await writeAuditLog(c.env.DB, {
      clinicId: ctx.clinicId,
      actorUserId: ctx.auth.user.id,
      actorRole: ctx.auth.roleCode,
      action: 'encounter_draft_updated',
      entityType: 'encounter',
      entityId: encId,
    });
  }

  const [updatedEnc, diagnoses, notes] = await Promise.all([
    c.env.DB.prepare(
      `SELECT e.*, p.full_name AS patient_name, p.patient_code, p.date_of_birth, p.gender, p.phone AS patient_phone,
              d.display_name AS doctor_name, d.qualifications, d.registration_number
       FROM encounters e
       JOIN patients p ON p.id = e.patient_id AND p.clinic_id = e.clinic_id
       JOIN doctor_profiles d ON d.id = e.doctor_id AND d.clinic_id = e.clinic_id
       WHERE e.id = ? AND e.clinic_id = ?`
    )
      .bind(encId, ctx.clinicId)
      .first(),
    c.env.DB.prepare(`SELECT * FROM diagnoses WHERE clinic_id = ? AND encounter_id = ?`).bind(ctx.clinicId, encId).all(),
    c.env.DB.prepare(
      `SELECT cn.*, u.full_name AS author_name FROM clinical_notes cn
       JOIN users u ON u.id = cn.author_user_id
       WHERE cn.clinic_id = ? AND cn.encounter_id = ? ORDER BY cn.created_at ASC`
    )
      .bind(ctx.clinicId, encId)
      .all(),
  ]);

  return c.json({
    ok: true,
    encounter: updatedEnc,
    diagnoses: diagnoses.results,
    notes: notes.results,
  });
});

// Edit an existing clinical note / amendment comment (authorized clinician only, audited)
clinicalRoutes.patch('/api/encounters/:id/notes/:noteId', async (c) => {
  const ctx = await requireClinicPermission(c, PERMISSIONS.CONSULTATIONS_MANAGE, { clinicalData: true });
  if (ctx instanceof Response) return ctx;
  const encId = c.req.param('id');
  const noteId = c.req.param('noteId');

  const existing = await c.env.DB.prepare(
    `SELECT id FROM clinical_notes WHERE id = ? AND encounter_id = ? AND clinic_id = ?`
  )
    .bind(noteId, encId, ctx.clinicId)
    .first();

  if (!existing) {
    return c.json({ error: 'Clinical note not found in your clinic.' }, 404);
  }

  const body = (await c.req.json().catch(() => null)) as Record<string, any> | null;
  const content = String(body?.content ?? '').trim();
  const reason = body?.reason !== undefined ? String(body.reason ?? '').trim() : null;
  if (content.length < 3 || content.length > 2000) {
    return c.json({ error: 'Clinical note content must be between 3 and 2000 characters.' }, 400);
  }

  await c.env.DB.prepare(
    `UPDATE clinical_notes
     SET content = ?,
         amendment_reason = COALESCE(?, amendment_reason)
     WHERE id = ? AND encounter_id = ? AND clinic_id = ?`
  )
    .bind(content, reason, noteId, encId, ctx.clinicId)
    .run();

  await writeAuditLog(c.env.DB, {
    clinicId: ctx.clinicId,
    actorUserId: ctx.auth.user.id,
    actorRole: ctx.auth.roleCode,
    action: 'encounter_note_updated',
    entityType: 'clinical_note',
    entityId: noteId,
    metadata: { encounterId: encId },
  });

  return c.json({ ok: true, id: noteId });
});

// Finalize Consultation
clinicalRoutes.post('/api/encounters/:id/finalize', async (c) => {
  const ctx = await requireClinicPermission(c, PERMISSIONS.CONSULTATIONS_MANAGE, { clinicalData: true });
  if (ctx instanceof Response) return ctx;
  const encId = c.req.param('id');

  const existing = await c.env.DB.prepare(
    `SELECT id, status, appointment_id FROM encounters WHERE id = ? AND clinic_id = ?`
  )
    .bind(encId, ctx.clinicId)
    .first<{ id: string; status: string; appointment_id: string | null }>();

  if (!existing) return c.json({ error: 'Consultation not found.' }, 404);
  if (existing.status !== 'draft') {
    return c.json({ error: 'Consultation is already finalized.' }, 409);
  }

  await c.env.DB.prepare(
    `UPDATE encounters
     SET status = 'finalized', finalized_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'),
         finalized_by_user_id = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
     WHERE id = ? AND clinic_id = ?`
  )
    .bind(ctx.auth.user.id, encId, ctx.clinicId)
    .run();

  if (existing.appointment_id) {
    await c.env.DB.prepare(
      `UPDATE appointments SET status = 'completed', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
       WHERE id = ? AND clinic_id = ?`
    )
      .bind(existing.appointment_id, ctx.clinicId)
      .run();
  }

  await writeAuditLog(c.env.DB, {
    clinicId: ctx.clinicId,
    actorUserId: ctx.auth.user.id,
    actorRole: ctx.auth.roleCode,
    action: 'encounter_finalized',
    entityType: 'encounter',
    entityId: encId,
  });

  return c.json({ ok: true, status: 'finalized' });
});

// Append-only Amendment to a Finalized Consultation
clinicalRoutes.post('/api/encounters/:id/amend', async (c) => {
  const ctx = await requireClinicPermission(c, PERMISSIONS.CONSULTATIONS_MANAGE, { clinicalData: true });
  if (ctx instanceof Response) return ctx;
  const encId = c.req.param('id');

  const existing = await c.env.DB.prepare(`SELECT status FROM encounters WHERE id = ? AND clinic_id = ?`)
    .bind(encId, ctx.clinicId)
    .first<{ status: string }>();

  if (!existing) return c.json({ error: 'Consultation not found.' }, 404);
  if (existing.status === 'draft') {
    return c.json({ error: 'Draft consultations can be edited directly before finalization.' }, 400);
  }

  const body = (await c.req.json().catch(() => null)) as Record<string, any> | null;
  const content = String(body?.content ?? '').trim();
  const reason = String(body?.reason ?? '').trim();
  if (content.length < 3 || reason.length < 3) {
    return c.json({ error: 'Both amendment note content and reason are required.' }, 400);
  }

  const noteId = generateId('note');
  await c.env.DB.prepare(
    `INSERT INTO clinical_notes (id, clinic_id, encounter_id, note_type, content, amendment_reason, author_user_id)
     VALUES (?, ?, ?, 'amendment', ?, ?, ?)`
  )
    .bind(noteId, ctx.clinicId, encId, content, reason, ctx.auth.user.id)
    .run();

  await c.env.DB.prepare(
    `UPDATE encounters SET status = 'amended', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ? AND clinic_id = ?`
  )
    .bind(encId, ctx.clinicId)
    .run();

  await writeAuditLog(c.env.DB, {
    clinicId: ctx.clinicId,
    actorUserId: ctx.auth.user.id,
    actorRole: ctx.auth.roleCode,
    action: 'encounter_amended',
    entityType: 'encounter',
    entityId: encId,
    metadata: { noteId },
  });

  return c.json({ id: noteId, status: 'amended' }, 201);
});

// ================= PRESCRIPTIONS =================

clinicalRoutes.get('/api/prescriptions', async (c) => {
  const ctx = await requireClinicPermission(c, PERMISSIONS.PRESCRIPTIONS_VIEW, { clinicalData: true });
  if (ctx instanceof Response) return ctx;
  const patientId = c.req.query('patientId') || '';

  const rows = patientId
    ? await c.env.DB.prepare(
        `SELECT rx.*, p.full_name AS patient_name, p.patient_code, d.display_name AS doctor_name, d.qualifications, d.registration_number
         FROM prescriptions rx
         JOIN patients p ON p.id = rx.patient_id AND p.clinic_id = rx.clinic_id
         JOIN doctor_profiles d ON d.id = rx.doctor_id AND d.clinic_id = rx.clinic_id
         WHERE rx.clinic_id = ? AND rx.patient_id = ?
         ORDER BY rx.created_at DESC`
      )
        .bind(ctx.clinicId, patientId)
        .all()
    : await c.env.DB.prepare(
        `SELECT rx.*, p.full_name AS patient_name, p.patient_code, d.display_name AS doctor_name, d.qualifications, d.registration_number
         FROM prescriptions rx
         JOIN patients p ON p.id = rx.patient_id AND p.clinic_id = rx.clinic_id
         JOIN doctor_profiles d ON d.id = rx.doctor_id AND d.clinic_id = rx.clinic_id
         WHERE rx.clinic_id = ?
         ORDER BY rx.created_at DESC LIMIT 60`
      )
        .bind(ctx.clinicId)
        .all();

  return c.json({ prescriptions: rows.results });
});

const rxItemSchema = z.object({
  medicineName: z.string().min(1).max(200),
  genericOrClassicalName: z.string().max(200).optional().default(''),
  dosage: z.string().min(1).max(120),
  route: z.string().max(60).optional().default('Oral'),
  frequency: z.string().min(1).max(120),
  duration: z.string().min(1).max(80),
  quantity: z.string().max(60).optional().default(''),
  foodInstructions: z.string().max(160).optional().default(''),
  anupana: z.string().max(160).optional().default(''),
  specialInstructions: z.string().max(300).optional().default(''),
});

const createRxSchema = z.object({
  patientId: z.string().min(3),
  encounterId: z.string().nullable().optional(),
  language: z.enum(['en', 'gu']).default('en'),
  diagnosisSummary: z.string().max(500).optional().default(''),
  specialPrecautions: z.string().max(800).optional().default(''),
  dietaryAdvice: z.string().max(800).optional().default(''),
  followUpRecommendations: z.string().max(600).optional().default(''),
  followUpDate: z.string().max(20).nullable().optional(),
  items: z.array(rxItemSchema).min(1),
});

clinicalRoutes.post('/api/prescriptions', async (c) => {
  const ctx = await requireClinicPermission(c, PERMISSIONS.PRESCRIPTIONS_CREATE, { clinicalData: true });
  if (ctx instanceof Response) return ctx;
  const { auth, clinicId } = ctx;

  const body = await c.req.json().catch(() => null);
  const parsed = createRxSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Invalid prescription fields. At least one medicine item is required.', details: parsed.error.flatten() }, 400);
  }
  const d = parsed.data;

  const patient = await c.env.DB.prepare(`SELECT id FROM patients WHERE id = ? AND clinic_id = ?`)
    .bind(d.patientId, clinicId)
    .first();
  if (!patient) return c.json({ error: 'Patient not found in your clinic.' }, 404);

  let doctorId = auth.doctorId;
  if (!doctorId) {
    const doc = await c.env.DB.prepare(`SELECT id FROM doctor_profiles WHERE clinic_id = ? AND is_active = 1 LIMIT 1`)
      .bind(clinicId)
      .first<{ id: string }>();
    doctorId = doc?.id ?? null;
  }
  if (!doctorId) return c.json({ error: 'Active doctor profile required to create a prescription.' }, 400);

  const cntRow = await c.env.DB.prepare(`SELECT COUNT(*) AS cnt FROM prescriptions WHERE clinic_id = ?`)
    .bind(clinicId)
    .first<{ cnt: number }>();
  const rxNumber = `RX-${new Date().getUTCFullYear()}-${String((cntRow?.cnt ?? 0) + 1).padStart(4, '0')}`;
  const rxId = generateId('rx');

  await c.env.DB.prepare(
    `INSERT INTO prescriptions
     (id, clinic_id, patient_id, doctor_id, encounter_id, prescription_number, version, language,
      diagnosis_summary, special_precautions, dietary_advice, follow_up_recommendations, follow_up_date, status)
     VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, 'draft')`
  )
    .bind(
      rxId,
      clinicId,
      d.patientId,
      doctorId,
      d.encounterId ?? null,
      rxNumber,
      d.language,
      d.diagnosisSummary,
      d.specialPrecautions,
      d.dietaryAdvice,
      d.followUpRecommendations,
      d.followUpDate || null
    )
    .run();

  for (let i = 0; i < d.items.length; i++) {
    const it = d.items[i];
    await c.env.DB.prepare(
      `INSERT INTO prescription_items
       (id, clinic_id, prescription_id, sort_order, medicine_name, generic_or_classical_name, dosage, route, frequency, duration, quantity, food_instructions, anupana, special_instructions)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
      .bind(
        generateId('rxi'),
        clinicId,
        rxId,
        i + 1,
        it.medicineName,
        it.genericOrClassicalName,
        it.dosage,
        it.route,
        it.frequency,
        it.duration,
        it.quantity,
        it.foodInstructions,
        it.anupana,
        it.specialInstructions
      )
      .run();
  }

  await writeAuditLog(c.env.DB, {
    clinicId,
    actorUserId: auth.user.id,
    actorRole: auth.roleCode,
    action: 'prescription_draft_created',
    entityType: 'prescription',
    entityId: rxId,
    metadata: { rxNumber, itemCount: d.items.length },
  });

  return c.json({ id: rxId, prescriptionNumber: rxNumber, version: 1, status: 'draft' }, 201);
});

// Get full prescription detail (for A4 print / PDF rendering & review)
clinicalRoutes.get('/api/prescriptions/:id', async (c) => {
  const ctx = await requireClinicPermission(c, PERMISSIONS.PRESCRIPTIONS_VIEW, { clinicalData: true });
  if (ctx instanceof Response) return ctx;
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
     WHERE rx.id = ? AND rx.clinic_id = ?`
  )
    .bind(rxId, ctx.clinicId)
    .first<Record<string, unknown>>();

  if (!rx) return c.json({ error: 'Prescription not found in your clinic.' }, 404);

  const items = await c.env.DB.prepare(
    `SELECT * FROM prescription_items WHERE clinic_id = ? AND prescription_id = ? ORDER BY sort_order ASC`
  )
    .bind(ctx.clinicId, rxId)
    .all();

  const versions = await c.env.DB.prepare(
    `SELECT id, prescription_number, version, status, signed_at, created_at FROM prescriptions
     WHERE clinic_id = ? AND prescription_number = ? ORDER BY version DESC`
  )
    .bind(ctx.clinicId, rx.prescription_number)
    .all();

  return c.json({ prescription: rx, items: items.results, versions: versions.results });
});

// Finalize & Sign Prescription (clinician approval; immutable thereafter)
clinicalRoutes.post('/api/prescriptions/:id/finalize', async (c) => {
  const ctx = await requireClinicPermission(c, PERMISSIONS.PRESCRIPTIONS_SIGN, { clinicalData: true });
  if (ctx instanceof Response) return ctx;
  const rxId = c.req.param('id');

  const rx = await c.env.DB.prepare(
    `SELECT id, prescription_number, version, status, patient_id FROM prescriptions WHERE id = ? AND clinic_id = ?`
  )
    .bind(rxId, ctx.clinicId)
    .first<{ id: string; prescription_number: string; version: number; status: string; patient_id: string }>();

  if (!rx) return c.json({ error: 'Prescription not found.' }, 404);
  if (rx.status !== 'draft') {
    return c.json({ error: 'This prescription is already finalized and locked.' }, 409);
  }

  const items = await c.env.DB.prepare(
    `SELECT medicine_name, dosage, frequency, duration FROM prescription_items WHERE clinic_id = ? AND prescription_id = ?`
  )
    .bind(ctx.clinicId, rxId)
    .all();

  if (items.results.length === 0) {
    return c.json({ error: 'Cannot finalize an empty prescription.' }, 400);
  }

  const signedAt = new Date().toISOString();
  if (c.env.APP_ENV === 'production' && !c.env.SESSION_SECRET?.trim()) {
    return c.json({ error: 'Server signing secret is not configured in production.' }, 503);
  }
  const signingSecret = c.env.SESSION_SECRET || 'upchardesk-dev-signing-key';
  const signatureHash = await hmacSha256Hex(
    `${rx.id}|${rx.prescription_number}|v${rx.version}|${ctx.auth.user.id}|${signedAt}|${JSON.stringify(items.results)}`,
    signingSecret
  );

  await c.env.DB.prepare(
    `UPDATE prescriptions
     SET status = 'finalized', signed_at = ?, signed_by_user_id = ?, signature_hash = ?,
         updated_at = ?
     WHERE id = ? AND clinic_id = ?`
  )
    .bind(signedAt, ctx.auth.user.id, signatureHash, signedAt, rxId, ctx.clinicId)
    .run();

  await writeAuditLog(c.env.DB, {
    clinicId: ctx.clinicId,
    actorUserId: ctx.auth.user.id,
    actorRole: ctx.auth.roleCode,
    action: 'prescription_finalized_signed',
    entityType: 'prescription',
    entityId: rxId,
    metadata: { rxNumber: rx.prescription_number, version: rx.version },
  });

  return c.json({ ok: true, status: 'finalized', signedAt, signatureHash });
});

// Revise a Finalized Prescription (creates new version while preserving original signed copy + flags active medicine schedules for review)
clinicalRoutes.post('/api/prescriptions/:id/revise', async (c) => {
  const ctx = await requireClinicPermission(c, PERMISSIONS.PRESCRIPTIONS_CREATE, { clinicalData: true });
  if (ctx instanceof Response) return ctx;
  const rxId = c.req.param('id');

  const original = await c.env.DB.prepare(
    `SELECT * FROM prescriptions WHERE id = ? AND clinic_id = ?`
  )
    .bind(rxId, ctx.clinicId)
    .first<Record<string, any>>();

  if (!original) return c.json({ error: 'Prescription not found.' }, 404);
  if (original.status !== 'finalized') {
    return c.json({ error: 'Only finalized prescriptions require creating a revised version.' }, 400);
  }

  const body = await c.req.json().catch(() => null);
  const parsed = createRxSchema.partial({ patientId: true }).safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Invalid revised prescription items.' }, 400);
  }
  const d = parsed.data;

  const newRxId = generateId('rx');
  const nextVersion = Number(original.version) + 1;

  await c.env.DB.prepare(
    `INSERT INTO prescriptions
     (id, clinic_id, patient_id, doctor_id, encounter_id, prescription_number, version, parent_prescription_id,
      language, diagnosis_summary, special_precautions, dietary_advice, follow_up_recommendations, follow_up_date, status)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'draft')`
  )
    .bind(
      newRxId,
      ctx.clinicId,
      original.patient_id,
      original.doctor_id,
      original.encounter_id,
      original.prescription_number,
      nextVersion,
      original.id,
      d.language ?? original.language,
      d.diagnosisSummary ?? original.diagnosis_summary,
      d.specialPrecautions ?? original.special_precautions,
      d.dietaryAdvice ?? original.dietary_advice,
      d.followUpRecommendations ?? original.follow_up_recommendations,
      d.followUpDate ?? original.follow_up_date
    )
    .run();

  for (let i = 0; i < d.items.length; i++) {
    const it = d.items[i];
    await c.env.DB.prepare(
      `INSERT INTO prescription_items
       (id, clinic_id, prescription_id, sort_order, medicine_name, generic_or_classical_name, dosage, route, frequency, duration, quantity, food_instructions, anupana, special_instructions)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
      .bind(
        generateId('rxi'),
        ctx.clinicId,
        newRxId,
        i + 1,
        it.medicineName,
        it.genericOrClassicalName,
        it.dosage,
        it.route,
        it.frequency,
        it.duration,
        it.quantity,
        it.foodInstructions,
        it.anupana,
        it.specialInstructions
      )
      .run();
  }

  // Flag any existing active medicine schedules linked to the previous prescription for clinician review
  await c.env.DB.prepare(
    `UPDATE medicine_schedules SET status = 'needs_review', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
     WHERE clinic_id = ? AND prescription_id = ? AND status = 'active'`
  )
    .bind(ctx.clinicId, original.id)
    .run();

  await writeAuditLog(c.env.DB, {
    clinicId: ctx.clinicId,
    actorUserId: ctx.auth.user.id,
    actorRole: ctx.auth.roleCode,
    action: 'prescription_revision_created',
    entityType: 'prescription',
    entityId: newRxId,
    metadata: { parentId: original.id, version: nextVersion },
  });

  return c.json({ id: newRxId, prescriptionNumber: original.prescription_number, version: nextVersion }, 201);
});

// Share finalized prescription with patient portal + queue notification
clinicalRoutes.post('/api/prescriptions/:id/share', async (c) => {
  const ctx = await requireClinicPermission(c, PERMISSIONS.PRESCRIPTIONS_SIGN, { clinicalData: true });
  if (ctx instanceof Response) return ctx;
  const rxId = c.req.param('id');

  const rx = await c.env.DB.prepare(
    `SELECT rx.id, rx.prescription_number, rx.status, rx.language, p.id AS patient_id, p.user_id, p.phone, d.display_name AS doctor_name
     FROM prescriptions rx
     JOIN patients p ON p.id = rx.patient_id AND p.clinic_id = rx.clinic_id
     JOIN doctor_profiles d ON d.id = rx.doctor_id AND d.clinic_id = rx.clinic_id
     WHERE rx.id = ? AND rx.clinic_id = ?`
  )
    .bind(rxId, ctx.clinicId)
    .first<Record<string, any>>();

  if (!rx) return c.json({ error: 'Prescription not found.' }, 404);
  if (rx.status !== 'finalized') {
    return c.json({ error: 'Only finalized, clinician-signed prescriptions can be shared with patients.' }, 400);
  }

  await c.env.DB.prepare(
    `UPDATE prescriptions SET shared_with_patient = 1, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ? AND clinic_id = ?`
  )
    .bind(rxId, ctx.clinicId)
    .run();

  const bodyMsg =
    rx.language === 'gu'
      ? `${rx.doctor_name} દ્વારા તમારું પ્રિસ્ક્રિપ્શન ${rx.prescription_number} પોર્ટલ પર શેર કરવામાં આવ્યું છે.`
      : `Your signed prescription ${rx.prescription_number} from ${rx.doctor_name} is now available in your patient portal.`;

  await c.env.DB.prepare(
    `INSERT OR IGNORE INTO notification_jobs
     (id, clinic_id, recipient_user_id, recipient_patient_id, recipient_address, channel, message_type, template_name, language, subject, body, scheduled_for, status, idempotency_key)
     VALUES (?, ?, ?, ?, ?, 'in_app', 'prescription_shared', 'prescription_shared', ?, ?, ?, strftime('%Y-%m-%dT%H:%M:%fZ','now'), 'pending', ?)`
  )
    .bind(
      generateId('ntf'),
      ctx.clinicId,
      rx.user_id ?? null,
      rx.patient_id,
      rx.phone,
      rx.language,
      rx.language === 'gu' ? 'પ્રિસ્ક્રિપ્શન શેર થયું' : 'Prescription Available',
      bodyMsg,
      `rx_share_${rxId}`
    )
    .run();

  await writeAuditLog(c.env.DB, {
    clinicId: ctx.clinicId,
    actorUserId: ctx.auth.user.id,
    actorRole: ctx.auth.roleCode,
    action: 'prescription_shared_with_patient',
    entityType: 'prescription',
    entityId: rxId,
  });

  return c.json({ ok: true, sharedWithPatient: true });
});

export default clinicalRoutes;
