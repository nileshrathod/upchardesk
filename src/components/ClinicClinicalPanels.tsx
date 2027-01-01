import React, { useEffect, useState } from 'react';
import { Plus, FileText, ShieldCheck, RefreshCw, Send, Play, Trash2, Pencil, Eye, X, CheckCircle2 } from 'lucide-react';
import { apiRequest } from '../lib/api.ts';
import type { Language } from '../i18n/translations.ts';
import { TRANSLATIONS } from '../i18n/translations.ts';
import type { ClinicPrintBranding } from '../lib/pdf.ts';
import { DEFAULT_DATE_FORMAT, formatDate, formatDateTime } from '../lib/date.ts';
import type { DateFormatOption } from '../lib/date.ts';
import { PrescriptionPrintModal } from './PrescriptionPrintModal.tsx';
import { DataTable } from './DataTable.tsx';
import { DateInput } from './DateInput.tsx';

interface ClinicalProps {
  section: 'consultations' | 'prescriptions' | 'notifications';
  lang: Language;
  permissions: string[];
  patients: Array<Record<string, any>>;
  branding?: ClinicPrintBranding;
  dateFormat?: DateFormatOption;
  onFeedback: (msg: string, isError?: boolean) => void;
}

export const ClinicClinicalPanels: React.FC<ClinicalProps> = ({
  section,
  lang,
  permissions,
  patients,
  branding,
  dateFormat = DEFAULT_DATE_FORMAT,
  onFeedback,
}) => {
  const t = TRANSLATIONS[lang];
  const canConsult = permissions.includes('consultations.manage');
  const canSignRx = permissions.includes('prescriptions.sign');
  const canManageIntegrations = permissions.includes('integrations.manage');

  // Consultations state
  const [encounters, setEncounters] = useState<Array<Record<string, any>>>([]);
  const [templates, setTemplates] = useState<Array<Record<string, any>>>([]);
  const [showNewEnc, setShowNewEnc] = useState(false);
  const [amendTarget, setAmendTarget] = useState<string | null>(null);
  const [amendReason, setAmendReason] = useState('');
  const [amendContent, setAmendContent] = useState('');

  // Selected consultation View -> Edit state
  const [selectedEncDetail, setSelectedEncDetail] = useState<{
    encounter: Record<string, any>;
    diagnoses: Array<Record<string, any>>;
    notes: Array<Record<string, any>>;
  } | null>(null);
  const [loadingEncDetail, setLoadingEncDetail] = useState(false);
  const [editingEncounter, setEditingEncounter] = useState(false);
  const [savingEncounterEdit, setSavingEncounterEdit] = useState(false);
  const [editEncForm, setEditEncForm] = useState({
    chiefComplaint: '',
    presentIllness: '',
    examinationFindings: '',
    prakritiAssessment: '',
    bp: '',
    pulse: '',
    weightKg: '',
    tempF: '',
    clinicalAssessment: '',
    diagnosisTitle: '',
    ayurvedicTerm: '',
    treatmentPlan: '',
    dietaryAdvice: '',
    lifestyleRecommendations: '',
    followUpInstructions: '',
    nextFollowUpDate: '',
    editReason: '',
  });
  const [editingNoteId, setEditingNoteId] = useState<string | null>(null);
  const [editNoteReason, setEditNoteReason] = useState('');
  const [editNoteContent, setEditNoteContent] = useState('');
  const [savingNoteEdit, setSavingNoteEdit] = useState(false);

  const [encForm, setEncForm] = useState({
    patientId: '',
    chiefComplaint: '',
    presentIllness: '',
    examinationFindings: '',
    prakritiAssessment: 'Pitta-Vata',
    bp: '120/80',
    pulse: '74',
    weightKg: '',
    clinicalAssessment: '',
    diagnosisTitle: '',
    ayurvedicTerm: '',
    treatmentPlan: '',
    dietaryAdvice: '',
    lifestyleRecommendations: '',
    followUpInstructions: '',
    nextFollowUpDate: '',
  });

  // Prescriptions state
  const [prescriptions, setPrescriptions] = useState<Array<Record<string, any>>>([]);
  const [showNewRx, setShowNewRx] = useState(false);
  const [previewRx, setPreviewRx] = useState<any | null>(null);
  const [rxForm, setRxForm] = useState({
    patientId: '',
    language: lang as 'en' | 'gu',
    diagnosisSummary: '',
    dietaryAdvice: '',
    specialPrecautions: '',
    followUpRecommendations: '',
    followUpDate: '',
    items: [
      {
        medicineName: '',
        genericOrClassicalName: '',
        dosage: '',
        route: 'Oral',
        frequency: '',
        duration: '',
        quantity: '',
        foodInstructions: '',
        anupana: '',
        specialInstructions: '',
      },
    ],
  });

  // Notifications / Schedules / WhatsApp state
  const [schedules, setSchedules] = useState<Array<Record<string, any>>>([]);
  const [jobs, setJobs] = useState<Array<Record<string, any>>>([]);
  const [logs, setLogs] = useState<Array<Record<string, any>>>([]);
  const [waMessages, setWaMessages] = useState<Array<Record<string, any>>>([]);
  const [waConfig, setWaConfig] = useState({
    mode: 'development' as 'development' | 'live',
    isEnabled: true,
    phoneNumberId: '',
    businessAccountId: '',
    displayPhoneNumber: '',
    accessToken: '',
    clearAccessToken: false,
  });
  const [waMeta, setWaMeta] = useState<{
    healthStatus: string;
    hasAccessToken: boolean;
    lastError: string;
    webhookUrl: string;
  }>({
    healthStatus: 'not_connected',
    hasAccessToken: false,
    lastError: '',
    webhookUrl: '/api/webhooks/whatsapp',
  });
  const [waDisclosure, setWaDisclosure] = useState('');
  const [schedForm, setSchedForm] = useState({
    patientId: '',
    prescriptionId: '',
    medicineName: '',
    doseInstructions: '',
    timesText: '08:00,20:00',
    startDate: new Date().toISOString().slice(0, 10),
    endDate: new Date(Date.now() + 14 * 86400_000).toISOString().slice(0, 10),
    preferredChannel: 'in_app' as 'in_app' | 'whatsapp' | 'email',
  });

  const loadSectionData = async () => {
    try {
      if (section === 'consultations') {
        const [eRes, tRes] = await Promise.all([
          apiRequest<{ encounters: any[] }>('/api/encounters'),
          apiRequest<{ templates: any[] }>('/api/templates'),
        ]);
        setEncounters(eRes.encounters);
        setTemplates(tRes.templates);
      } else if (section === 'prescriptions') {
        const rRes = await apiRequest<{ prescriptions: any[] }>('/api/prescriptions');
        setPrescriptions(rRes.prescriptions);
      } else if (section === 'notifications') {
        const [nRes, rRes, wmRes] = await Promise.all([
          apiRequest<{ jobs: any[]; logs: any[] }>('/api/notifications/jobs'),
          permissions.includes('prescriptions.view')
            ? apiRequest<{ prescriptions: any[] }>('/api/prescriptions')
            : Promise.resolve({ prescriptions: [] }),
          apiRequest<{ messages: any[] }>('/api/whatsapp/messages').catch(() => ({ messages: [] })),
        ]);
        setJobs(nRes.jobs);
        setLogs(nRes.logs);
        setPrescriptions(rRes.prescriptions);
        setWaMessages(wmRes.messages || []);
        if (permissions.includes('schedules.manage')) {
          const sRes = await apiRequest<{ schedules: any[] }>('/api/schedules');
          setSchedules(sRes.schedules);
        }
        if (canManageIntegrations) {
          const iRes = await apiRequest<{ accounts: any[]; whatsapp?: any; webhookUrl?: string; disclosure: string }>('/api/integrations');
          setWaDisclosure(iRes.disclosure);
          const waSafe = iRes.whatsapp;
          if (waSafe) {
            setWaConfig({
              mode: waSafe.mode === 'live' ? 'live' : 'development',
              isEnabled: Boolean(waSafe.isEnabled),
              phoneNumberId: waSafe.phoneNumberId || '',
              businessAccountId: waSafe.businessAccountId || '',
              displayPhoneNumber: waSafe.displayPhoneNumber || '',
              accessToken: '',
              clearAccessToken: false,
            });
            setWaMeta({
              healthStatus: waSafe.healthStatus || 'not_connected',
              hasAccessToken: Boolean(waSafe.hasAccessToken),
              lastError: waSafe.lastError || '',
              webhookUrl: iRes.webhookUrl || '/api/webhooks/whatsapp',
            });
          }
        }
      }
    } catch (err: any) {
      onFeedback(err.message, true);
    }
  };

  useEffect(() => {
    loadSectionData();
  }, [section]);

  const applyTemplate = (tplId: string) => {
    const tpl = templates.find((x) => x.id === tplId);
    if (!tpl) return;
    setEncForm((prev) => ({
      ...prev,
      chiefComplaint: tpl.chief_complaint_template || prev.chiefComplaint,
      examinationFindings: tpl.examination_template || prev.examinationFindings,
      dietaryAdvice: tpl.dietary_advice_template || prev.dietaryAdvice,
      lifestyleRecommendations: tpl.lifestyle_template || prev.lifestyleRecommendations,
    }));
  };

  const handleCreateEncounter = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await apiRequest('/api/encounters', {
        method: 'POST',
        body: {
          patientId: encForm.patientId,
          chiefComplaint: encForm.chiefComplaint,
          presentIllness: encForm.presentIllness,
          examinationFindings: encForm.examinationFindings,
          prakritiAssessment: encForm.prakritiAssessment,
          vitals: { bp: encForm.bp, pulse: encForm.pulse, weight_kg: encForm.weightKg },
          clinicalAssessment: encForm.clinicalAssessment,
          treatmentPlan: encForm.treatmentPlan,
          dietaryAdvice: encForm.dietaryAdvice,
          lifestyleRecommendations: encForm.lifestyleRecommendations,
          followUpInstructions: encForm.followUpInstructions,
          nextFollowUpDate: encForm.nextFollowUpDate || null,
          diagnoses: encForm.diagnosisTitle
            ? [{ title: encForm.diagnosisTitle, ayurvedicTerm: encForm.ayurvedicTerm }]
            : [],
        },
      });
      setShowNewEnc(false);
      onFeedback('Consultation draft saved.');
      loadSectionData();
    } catch (err: any) {
      onFeedback(err.message, true);
    }
  };

  const parseVitalsSafe = (raw: unknown): Record<string, string> => {
    if (!raw) return {};
    if (typeof raw === 'object') return raw as Record<string, string>;
    try {
      const parsed = JSON.parse(String(raw));
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
      return {};
    }
  };

  const populateEditEncounterForm = (detail: {
    encounter: Record<string, any>;
    diagnoses: Array<Record<string, any>>;
  }) => {
    const enc = detail.encounter;
    const vitals = parseVitalsSafe(enc.vitals_json);
    const primaryDiag = detail.diagnoses?.[0];
    setEditEncForm({
      chiefComplaint: String(enc.chief_complaint ?? ''),
      presentIllness: String(enc.present_illness ?? ''),
      examinationFindings: String(enc.examination_findings ?? ''),
      prakritiAssessment: String(enc.prakriti_assessment ?? ''),
      bp: String(vitals.bp ?? ''),
      pulse: String(vitals.pulse ?? ''),
      weightKg: String(vitals.weight_kg ?? ''),
      tempF: String(vitals.temp_f ?? ''),
      clinicalAssessment: String(enc.clinical_assessment ?? ''),
      diagnosisTitle: String(primaryDiag?.title ?? ''),
      ayurvedicTerm: String(primaryDiag?.ayurvedic_term ?? ''),
      treatmentPlan: String(enc.treatment_plan ?? ''),
      dietaryAdvice: String(enc.dietary_advice ?? ''),
      lifestyleRecommendations: String(enc.lifestyle_recommendations ?? ''),
      followUpInstructions: String(enc.follow_up_instructions ?? ''),
      nextFollowUpDate: String(enc.next_follow_up_date ?? ''),
      editReason: '',
    });
  };

  const openEncounterDetail = async (id: string, openInEditMode = false) => {
    setLoadingEncDetail(true);
    try {
      const detail = await apiRequest<{
        encounter: Record<string, any>;
        diagnoses: Array<Record<string, any>>;
        notes: Array<Record<string, any>>;
      }>(`/api/encounters/${id}`);
      setSelectedEncDetail(detail);
      setEditingNoteId(null);
      if (openInEditMode && canConsult) {
        populateEditEncounterForm(detail);
        setEditingEncounter(true);
      } else {
        setEditingEncounter(false);
      }
    } catch (err: any) {
      onFeedback(err.message, true);
    } finally {
      setLoadingEncDetail(false);
    }
  };

  const startEditSelectedEncounter = () => {
    if (!selectedEncDetail || !canConsult) return;
    populateEditEncounterForm(selectedEncDetail);
    setEditingEncounter(true);
  };

  const handleSaveEncounterEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedEncDetail?.encounter?.id || savingEncounterEdit) return;
    const isFinalized = selectedEncDetail.encounter.status !== 'draft';
    if (isFinalized && editEncForm.editReason.trim().length < 3) {
      onFeedback('Please enter a brief reason for editing this finalized consultation (at least 3 characters).', true);
      return;
    }
    setSavingEncounterEdit(true);
    try {
      const res = await apiRequest<{
        ok: boolean;
        encounter: Record<string, any>;
        diagnoses: Array<Record<string, any>>;
        notes: Array<Record<string, any>>;
      }>(`/api/encounters/${selectedEncDetail.encounter.id}`, {
        method: 'PATCH',
        body: {
          chiefComplaint: editEncForm.chiefComplaint.trim(),
          presentIllness: editEncForm.presentIllness.trim(),
          examinationFindings: editEncForm.examinationFindings.trim(),
          prakritiAssessment: editEncForm.prakritiAssessment.trim(),
          vitals: {
            bp: editEncForm.bp.trim(),
            pulse: editEncForm.pulse.trim(),
            weight_kg: editEncForm.weightKg.trim(),
            temp_f: editEncForm.tempF.trim(),
          },
          clinicalAssessment: editEncForm.clinicalAssessment.trim(),
          treatmentPlan: editEncForm.treatmentPlan.trim(),
          dietaryAdvice: editEncForm.dietaryAdvice.trim(),
          lifestyleRecommendations: editEncForm.lifestyleRecommendations.trim(),
          followUpInstructions: editEncForm.followUpInstructions.trim(),
          nextFollowUpDate: editEncForm.nextFollowUpDate || null,
          diagnoses: editEncForm.diagnosisTitle.trim()
            ? [
                {
                  title: editEncForm.diagnosisTitle.trim(),
                  ayurvedicTerm: editEncForm.ayurvedicTerm.trim(),
                },
              ]
            : [],
          ...(isFinalized ? { editReason: editEncForm.editReason.trim() } : {}),
        },
      });
      setSelectedEncDetail({
        encounter: res.encounter,
        diagnoses: res.diagnoses,
        notes: res.notes,
      });
      setEditingEncounter(false);
      onFeedback(
        isFinalized
          ? 'Consultation updated with audit trail entry.'
          : 'Consultation draft updated.'
      );
      loadSectionData();
    } catch (err: any) {
      onFeedback(err.message, true);
    } finally {
      setSavingEncounterEdit(false);
    }
  };

  const handleSaveNoteEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedEncDetail?.encounter?.id || !editingNoteId || savingNoteEdit) return;
    setSavingNoteEdit(true);
    try {
      await apiRequest(`/api/encounters/${selectedEncDetail.encounter.id}/notes/${editingNoteId}`, {
        method: 'PATCH',
        body: {
          reason: editNoteReason.trim(),
          content: editNoteContent.trim(),
        },
      });
      setEditingNoteId(null);
      onFeedback('Clinical note updated.');
      await openEncounterDetail(selectedEncDetail.encounter.id, false);
    } catch (err: any) {
      onFeedback(err.message, true);
    } finally {
      setSavingNoteEdit(false);
    }
  };

  const handleFinalizeEncounter = async (id: string) => {
    try {
      await apiRequest(`/api/encounters/${id}/finalize`, { method: 'POST' });
      onFeedback('Consultation finalized and locked with audit trail.');
      loadSectionData();
      if (selectedEncDetail?.encounter?.id === id) {
        openEncounterDetail(id, false);
      }
    } catch (err: any) {
      onFeedback(err.message, true);
    }
  };

  const handleSubmitAmendment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!amendTarget) return;
    const targetId = amendTarget;
    try {
      await apiRequest(`/api/encounters/${targetId}/amend`, {
        method: 'POST',
        body: { reason: amendReason, content: amendContent },
      });
      setAmendTarget(null);
      setAmendReason('');
      setAmendContent('');
      onFeedback('Formal clinical amendment appended.');
      loadSectionData();
      if (selectedEncDetail?.encounter?.id === targetId) {
        openEncounterDetail(targetId, false);
      }
    } catch (err: any) {
      onFeedback(err.message, true);
    }
  };

  const handleCreatePrescription = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const res = await apiRequest<{ id: string }>('/api/prescriptions', {
        method: 'POST',
        body: rxForm,
      });
      setShowNewRx(false);
      onFeedback('Prescription draft created. Review and sign before sharing.');
      loadSectionData();
      const detail = await apiRequest(`/api/prescriptions/${res.id}`);
      setPreviewRx(detail);
    } catch (err: any) {
      onFeedback(err.message, true);
    }
  };

  const openPrescriptionPreview = async (id: string) => {
    try {
      const detail = await apiRequest(`/api/prescriptions/${id}`);
      setPreviewRx(detail);
    } catch (err: any) {
      onFeedback(err.message, true);
    }
  };

  const handleFinalizeRx = async (id: string) => {
    await apiRequest(`/api/prescriptions/${id}/finalize`, { method: 'POST' });
    onFeedback('Prescription signed and locked with HMAC approval.');
    loadSectionData();
    const detail = await apiRequest(`/api/prescriptions/${id}`);
    setPreviewRx(detail);
  };

  const handleShareRx = async (id: string) => {
    await apiRequest(`/api/prescriptions/${id}/share`, { method: 'POST' });
    onFeedback('Signed prescription shared with patient portal and notification queued.');
    loadSectionData();
    const detail = await apiRequest(`/api/prescriptions/${id}`);
    setPreviewRx(detail);
  };

  const handleCreateSchedule = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await apiRequest('/api/schedules', {
        method: 'POST',
        body: {
          patientId: schedForm.patientId,
          prescriptionId: schedForm.prescriptionId,
          medicineName: schedForm.medicineName,
          doseInstructions: schedForm.doseInstructions,
          timesOfDay: schedForm.timesText
            .split(',')
            .map((x) => x.trim())
            .filter(Boolean),
          startDate: schedForm.startDate,
          endDate: schedForm.endDate,
          preferredChannel: schedForm.preferredChannel,
        },
      });
      onFeedback('Medicine schedule created from approved prescription.');
      loadSectionData();
    } catch (err: any) {
      onFeedback(err.message, true);
    }
  };

  const handleProcessQueue = async () => {
    try {
      const res = await apiRequest<{ summary: any }>('/api/notifications/process', { method: 'POST' });
      onFeedback(
        `Processed ${res.summary.processed} jobs (${res.summary.sent} sent, ${res.summary.devLogged} dev-logged, ${res.summary.failed} failed).`
      );
      loadSectionData();
    } catch (err: any) {
      onFeedback(err.message, true);
    }
  };

  const handleSaveWhatsApp = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const payload: Record<string, any> = {
        mode: waConfig.mode,
        isEnabled: waConfig.isEnabled,
        phoneNumberId: waConfig.phoneNumberId.trim(),
        businessAccountId: waConfig.businessAccountId.trim(),
        displayPhoneNumber: waConfig.displayPhoneNumber.trim(),
        clearAccessToken: waConfig.clearAccessToken,
      };
      if (waConfig.accessToken.trim()) {
        payload.accessToken = waConfig.accessToken.trim();
      }
      const res = await apiRequest<{ healthStatus: string }>('/api/integrations/whatsapp', {
        method: 'PUT',
        body: payload,
      });
      setWaConfig((prev) => ({ ...prev, accessToken: '', clearAccessToken: false }));
      onFeedback(`WhatsApp Cloud API configuration saved for this clinic (status: ${res.healthStatus}).`);
      loadSectionData();
    } catch (err: any) {
      onFeedback(err.message, true);
    }
  };

  if (section === 'consultations') {
    return (
      <div className="space-y-6">
        <div className="no-print flex flex-wrap items-center justify-between gap-4">
          <div>
            <h2 className="text-xl font-display font-bold">{t.clinical.consultationsTitle}</h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">{t.clinical.finalizedNotice}</p>
          </div>
          {canConsult && (
            <button
              type="button"
              onClick={() => setShowNewEnc(!showNewEnc)}
              className="clinic-btn-primary inline-flex items-center gap-1.5 px-4 py-2 text-sm font-medium rounded-lg whitespace-nowrap"
            >
              <Plus className="w-4 h-4" />
              {t.clinical.newConsultation}
            </button>
          )}
        </div>

        {showNewEnc && (
          <form
            onSubmit={handleCreateEncounter}
            className="no-print clinic-card-surface border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-4"
          >
            <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-slate-200 dark:border-slate-800">
              <h3 className="font-semibold text-sm">Record New Consultation</h3>
              {templates.length > 0 && (
                <select
                  onChange={(e) => applyTemplate(e.target.value)}
                  defaultValue=""
                  className="px-3 py-1.5 text-xs rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                >
                  <option value="" disabled>
                    {t.clinical.applyTemplate}...
                  </option>
                  {templates.map((tpl) => (
                    <option key={tpl.id} value={tpl.id}>
                      {tpl.name} ({tpl.language.toUpperCase()})
                    </option>
                  ))}
                </select>
              )}
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              <div>
                <label className="block text-xs font-medium mb-1">Patient *</label>
                <select
                  required
                  value={encForm.patientId}
                  onChange={(e) => setEncForm({ ...encForm, patientId: e.target.value })}
                  className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                >
                  <option value="">Select patient...</option>
                  {patients.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.full_name} ({p.patient_code})
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium mb-1">{t.clinical.prakriti}</label>
                <input
                  value={encForm.prakritiAssessment}
                  onChange={(e) => setEncForm({ ...encForm, prakritiAssessment: e.target.value })}
                  className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                  placeholder="Vata-Pitta / Pitta-Kapha"
                />
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-xs font-medium mb-1">BP</label>
                  <input value={encForm.bp} onChange={(e) => setEncForm({ ...encForm, bp: e.target.value })} className="w-full px-3 py-2 text-sm font-mono-num rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950" />
                </div>
                <div>
                  <label className="block text-xs font-medium mb-1">Pulse</label>
                  <input value={encForm.pulse} onChange={(e) => setEncForm({ ...encForm, pulse: e.target.value })} className="w-full px-3 py-2 text-sm font-mono-num rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950" />
                </div>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-medium mb-1">{t.clinical.chiefComplaint} *</label>
                <textarea required rows={2} value={encForm.chiefComplaint} onChange={(e) => setEncForm({ ...encForm, chiefComplaint: e.target.value })} className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950" />
              </div>
              <div>
                <label className="block text-xs font-medium mb-1">{t.clinical.examination}</label>
                <textarea rows={2} value={encForm.examinationFindings} onChange={(e) => setEncForm({ ...encForm, examinationFindings: e.target.value })} className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950" />
              </div>
              <div>
                <label className="block text-xs font-medium mb-1">{t.clinical.assessment}</label>
                <input value={encForm.diagnosisTitle} onChange={(e) => setEncForm({ ...encForm, diagnosisTitle: e.target.value })} placeholder="Clinical assessment (doctor authored)" className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950" />
              </div>
              <div>
                <label className="block text-xs font-medium mb-1">Secondary / Specialty Diagnosis Term</label>
                <input value={encForm.ayurvedicTerm} onChange={(e) => setEncForm({ ...encForm, ayurvedicTerm: e.target.value })} placeholder="Optional ICD / specialty term" className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950" />
              </div>
              <div>
                <label className="block text-xs font-medium mb-1">{t.clinical.dietaryAdvice}</label>
                <textarea rows={2} value={encForm.dietaryAdvice} onChange={(e) => setEncForm({ ...encForm, dietaryAdvice: e.target.value })} className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950" />
              </div>
              <div>
                <label className="block text-xs font-medium mb-1">{t.clinical.lifestyle}</label>
                <textarea rows={2} value={encForm.lifestyleRecommendations} onChange={(e) => setEncForm({ ...encForm, lifestyleRecommendations: e.target.value })} className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950" />
              </div>
              <div>
                <label className="block text-xs font-medium mb-1">{t.clinical.followUp}</label>
                <input value={encForm.followUpInstructions} onChange={(e) => setEncForm({ ...encForm, followUpInstructions: e.target.value })} className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950" />
              </div>
              <div>
                <label className="block text-xs font-medium mb-1">
                  {t.clinical.nextFollowUpDate} ({dateFormat})
                </label>
                <DateInput
                  value={encForm.nextFollowUpDate}
                  onChange={(val) => setEncForm({ ...encForm, nextFollowUpDate: val })}
                  format={dateFormat}
                  ariaLabel="Next Follow-Up Date"
                />
              </div>
            </div>

            <div className="flex items-center gap-3 pt-2">
              <button type="submit" className="clinic-btn-primary px-5 py-2 text-sm font-semibold rounded-lg">
                {t.clinical.saveDraft}
              </button>
              <button type="button" onClick={() => setShowNewEnc(false)} className="px-4 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700">
                {t.common.cancel}
              </button>
            </div>
          </form>
        )}

        {/* Amendment Dialog */}
        {amendTarget && (
          <form
            onSubmit={handleSubmitAmendment}
            className="no-print clinic-card-surface border border-slate-300 dark:border-slate-700 rounded-xl p-5 space-y-3"
          >
            <h3 className="text-sm font-semibold">Append Formal Clinical Amendment</h3>
            <input required value={amendReason} onChange={(e) => setAmendReason(e.target.value)} placeholder="Reason for amendment" className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950" />
            <textarea required rows={2} value={amendContent} onChange={(e) => setAmendContent(e.target.value)} placeholder="Amendment clinical note (appended immutably)" className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950" />
            <div className="flex gap-2">
              <button type="submit" className="clinic-btn-primary px-4 py-2 text-xs font-semibold rounded-lg">
                Save Amendment
              </button>
              <button type="button" onClick={() => setAmendTarget(null)} className="px-4 py-2 text-xs rounded-lg border border-slate-300 dark:border-slate-700">
                Cancel
              </button>
            </div>
          </form>
        )}

        {/* Encounters DataTable + View/Edit Detail Panel */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          <div className={selectedEncDetail ? 'lg:col-span-7' : 'lg:col-span-12'}>
            <DataTable
              title="Clinical Consultations & Encounters"
              subtitle="Click any consultation to view full clinical notes; authorized doctors can edit drafts or update finalized records with an audit trail."
              exportFileName="clinic-consultations"
              data={encounters}
              getRowKey={(enc) => enc.id}
              searchPlaceholder="Search patient name, code, doctor, chief complaint, Prakriti, date, or status..."
              emptyMessage="No consultations recorded in this clinic yet."
              branding={branding}
              columns={[
                {
                  key: 'encounter_date',
                  header: 'Date',
                  sortValue: (enc) => enc.encounter_date || '',
                  exportValue: (enc) => formatDate(enc.encounter_date, dateFormat),
                  render: (enc) => <span className="font-mono-num text-xs whitespace-nowrap">{formatDate(enc.encounter_date, dateFormat)}</span>,
                },
                {
                  key: 'patient_name',
                  header: 'Patient & Doctor',
                  exportValue: (enc) => `${enc.patient_name} (${enc.patient_code}) | ${enc.doctor_name}`,
                  render: (enc) => (
                    <div>
                      <button
                        type="button"
                        onClick={() => openEncounterDetail(enc.id, false)}
                        className="text-left font-medium clinic-brand-text hover:underline"
                      >
                        {enc.patient_name}
                      </button>
                      <p className="text-xs font-mono-num text-slate-500">{enc.patient_code} · {enc.doctor_name}</p>
                    </div>
                  ),
                },
                {
                  key: 'chief_complaint',
                  header: 'Chief Complaint',
                  exportValue: (enc) => enc.chief_complaint,
                  render: (enc) => (
                    <button
                      type="button"
                      onClick={() => openEncounterDetail(enc.id, false)}
                      className="text-left text-slate-800 dark:text-slate-200 hover:underline line-clamp-2 max-w-md"
                    >
                      {enc.chief_complaint}
                    </button>
                  ),
                },
                {
                  key: 'prakriti_assessment',
                  header: 'Prakriti',
                  exportValue: (enc) => enc.prakriti_assessment || '—',
                  render: (enc) => <span className="text-xs text-slate-600 dark:text-slate-300">{enc.prakriti_assessment || '—'}</span>,
                },
                {
                  key: 'status',
                  header: 'Status',
                  exportValue: (enc) => enc.status,
                  render: (enc) => (
                    <span
                      className={`text-xs font-medium capitalize ${
                        enc.status === 'draft'
                          ? 'text-amber-700 dark:text-amber-400'
                          : enc.status === 'amended'
                            ? 'text-sky-700 dark:text-sky-400'
                            : 'text-emerald-700 dark:text-emerald-400'
                      }`}
                    >
                      {enc.status}
                    </span>
                  ),
                },
                {
                  key: 'actions',
                  header: 'Actions',
                  isAction: true,
                  align: 'right',
                  render: (enc) => (
                    <div className="inline-flex items-center justify-end gap-3 whitespace-nowrap">
                      <button
                        type="button"
                        onClick={() => openEncounterDetail(enc.id, false)}
                        className="inline-flex items-center gap-1 text-xs font-medium clinic-brand-text hover:underline"
                      >
                        <Eye className="w-3.5 h-3.5" />
                        View
                      </button>
                      {canConsult && (
                        <button
                          type="button"
                          onClick={() => openEncounterDetail(enc.id, true)}
                          className="inline-flex items-center gap-1 text-xs font-medium text-slate-700 dark:text-slate-300 hover:underline"
                        >
                          <Pencil className="w-3.5 h-3.5" />
                          Edit
                        </button>
                      )}
                      {canConsult && enc.status === 'draft' && (
                        <button
                          type="button"
                          onClick={() => handleFinalizeEncounter(enc.id)}
                          className="text-xs font-medium text-emerald-700 dark:text-emerald-400 hover:underline"
                        >
                          {t.clinical.finalizeRecord}
                        </button>
                      )}
                      {canConsult && enc.status !== 'draft' && (
                        <button
                          type="button"
                          onClick={() => setAmendTarget(enc.id)}
                          className="text-xs font-medium text-slate-600 dark:text-slate-400 hover:underline"
                        >
                          {t.clinical.amendRecord}
                        </button>
                      )}
                    </div>
                  ),
                },
              ]}
            />
          </div>

          {selectedEncDetail && (
            <div className="no-print lg:col-span-5 clinic-card-surface border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-5 self-start">
              <div className="flex items-start justify-between gap-2 pb-3 border-b border-slate-200 dark:border-slate-800">
                <div className="min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <h3 className="font-display font-bold text-base truncate">
                      {selectedEncDetail.encounter.patient_name}
                    </h3>
                    <span className="px-2 py-0.5 rounded text-[11px] font-medium bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300">
                      {editingEncounter ? 'Edit Mode' : 'View Mode'}
                    </span>
                    <span
                      className={`px-2 py-0.5 rounded text-[11px] font-semibold capitalize ${
                        selectedEncDetail.encounter.status === 'draft'
                          ? 'bg-amber-50 dark:bg-amber-950/50 text-amber-800 dark:text-amber-300'
                          : selectedEncDetail.encounter.status === 'amended'
                            ? 'bg-sky-50 dark:bg-sky-950/50 text-sky-800 dark:text-sky-300'
                            : 'bg-emerald-50 dark:bg-emerald-950/50 text-emerald-800 dark:text-emerald-300'
                      }`}
                    >
                      {selectedEncDetail.encounter.status}
                    </span>
                  </div>
                  <p className="text-xs font-mono-num text-slate-500 mt-0.5">
                    {selectedEncDetail.encounter.patient_code} · {formatDate(selectedEncDetail.encounter.encounter_date, dateFormat)} · {selectedEncDetail.encounter.doctor_name}
                  </p>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  {!editingEncounter && canConsult && (
                    <button
                      type="button"
                      onClick={startEditSelectedEncounter}
                      className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium rounded-lg border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800"
                    >
                      <Pencil className="w-3.5 h-3.5" />
                      Edit
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      setEditingEncounter(false);
                      setEditingNoteId(null);
                      setSelectedEncDetail(null);
                    }}
                    className="p-1 text-slate-500 hover:text-slate-700 dark:hover:text-slate-300"
                    aria-label="Close consultation record"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>
              </div>

              {loadingEncDetail ? (
                <p className="text-xs text-slate-500 py-6 text-center">Loading consultation record...</p>
              ) : editingEncounter ? (
                <form onSubmit={handleSaveEncounterEdit} className="space-y-3.5 text-xs">
                  {selectedEncDetail.encounter.status !== 'draft' && (
                    <div className="p-3 rounded-lg bg-sky-50 dark:bg-sky-950/40 border border-sky-200 dark:border-sky-800 space-y-1.5">
                      <label className="block font-semibold text-sky-900 dark:text-sky-200">
                        Reason for Editing Finalized Record (Audit Trail) *
                      </label>
                      <input
                        required
                        minLength={3}
                        value={editEncForm.editReason}
                        onChange={(e) => setEditEncForm({ ...editEncForm, editReason: e.target.value })}
                        placeholder="e.g. Updated chief complaint wording / added follow-up advice"
                        className="w-full px-3 py-1.5 text-xs rounded-lg border border-sky-300 dark:border-sky-700 bg-white dark:bg-slate-950"
                      />
                      <p className="text-[11px] text-sky-800 dark:text-sky-300">
                        Your update will be saved and automatically logged in the consultation audit history.
                      </p>
                    </div>
                  )}

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div className="sm:col-span-2">
                      <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                        {t.clinical.chiefComplaint} *
                      </label>
                      <textarea
                        required
                        rows={2}
                        value={editEncForm.chiefComplaint}
                        onChange={(e) => setEditEncForm({ ...editEncForm, chiefComplaint: e.target.value })}
                        className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                      />
                    </div>

                    <div>
                      <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                        {t.clinical.prakriti}
                      </label>
                      <input
                        value={editEncForm.prakritiAssessment}
                        onChange={(e) => setEditEncForm({ ...editEncForm, prakritiAssessment: e.target.value })}
                        className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                      />
                    </div>

                    <div className="grid grid-cols-2 gap-2">
                      <div>
                        <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">BP</label>
                        <input
                          value={editEncForm.bp}
                          onChange={(e) => setEditEncForm({ ...editEncForm, bp: e.target.value })}
                          className="w-full px-2.5 py-2 text-sm font-mono-num rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                        />
                      </div>
                      <div>
                        <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">Pulse</label>
                        <input
                          value={editEncForm.pulse}
                          onChange={(e) => setEditEncForm({ ...editEncForm, pulse: e.target.value })}
                          className="w-full px-2.5 py-2 text-sm font-mono-num rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                        />
                      </div>
                    </div>

                    <div>
                      <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">Weight (kg)</label>
                      <input
                        value={editEncForm.weightKg}
                        onChange={(e) => setEditEncForm({ ...editEncForm, weightKg: e.target.value })}
                        className="w-full px-3 py-2 text-sm font-mono-num rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                      />
                    </div>

                    <div>
                      <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">Temp (°F)</label>
                      <input
                        value={editEncForm.tempF}
                        onChange={(e) => setEditEncForm({ ...editEncForm, tempF: e.target.value })}
                        className="w-full px-3 py-2 text-sm font-mono-num rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                      />
                    </div>

                    <div className="sm:col-span-2">
                      <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                        Present Illness / History
                      </label>
                      <textarea
                        rows={2}
                        value={editEncForm.presentIllness}
                        onChange={(e) => setEditEncForm({ ...editEncForm, presentIllness: e.target.value })}
                        className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                      />
                    </div>

                    <div className="sm:col-span-2">
                      <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                        {t.clinical.examination}
                      </label>
                      <textarea
                        rows={2}
                        value={editEncForm.examinationFindings}
                        onChange={(e) => setEditEncForm({ ...editEncForm, examinationFindings: e.target.value })}
                        className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                      />
                    </div>

                    <div>
                      <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                        Primary Diagnosis
                      </label>
                      <input
                        value={editEncForm.diagnosisTitle}
                        onChange={(e) => setEditEncForm({ ...editEncForm, diagnosisTitle: e.target.value })}
                        placeholder="Diagnosis title"
                        className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                      />
                    </div>

                    <div>
                      <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                        Specialty / ICD Term
                      </label>
                      <input
                        value={editEncForm.ayurvedicTerm}
                        onChange={(e) => setEditEncForm({ ...editEncForm, ayurvedicTerm: e.target.value })}
                        placeholder="Optional specialty term"
                        className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                      />
                    </div>

                    <div className="sm:col-span-2">
                      <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                        Clinical Assessment &amp; Treatment Plan
                      </label>
                      <textarea
                        rows={2}
                        value={editEncForm.treatmentPlan}
                        onChange={(e) => setEditEncForm({ ...editEncForm, treatmentPlan: e.target.value })}
                        className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                      />
                    </div>

                    <div className="sm:col-span-2">
                      <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                        {t.clinical.dietaryAdvice}
                      </label>
                      <textarea
                        rows={2}
                        value={editEncForm.dietaryAdvice}
                        onChange={(e) => setEditEncForm({ ...editEncForm, dietaryAdvice: e.target.value })}
                        className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                      />
                    </div>

                    <div className="sm:col-span-2">
                      <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                        {t.clinical.lifestyle}
                      </label>
                      <textarea
                        rows={2}
                        value={editEncForm.lifestyleRecommendations}
                        onChange={(e) => setEditEncForm({ ...editEncForm, lifestyleRecommendations: e.target.value })}
                        className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                      />
                    </div>

                    <div>
                      <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                        {t.clinical.followUp}
                      </label>
                      <input
                        value={editEncForm.followUpInstructions}
                        onChange={(e) => setEditEncForm({ ...editEncForm, followUpInstructions: e.target.value })}
                        className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                      />
                    </div>

                    <div>
                      <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                        {t.clinical.nextFollowUpDate} ({dateFormat})
                      </label>
                      <DateInput
                        value={editEncForm.nextFollowUpDate}
                        onChange={(val) => setEditEncForm({ ...editEncForm, nextFollowUpDate: val })}
                        format={dateFormat}
                        ariaLabel="Edit Next Follow-Up Date"
                      />
                    </div>
                  </div>

                  <div className="flex items-center gap-2 pt-2">
                    <button
                      type="submit"
                      disabled={savingEncounterEdit}
                      className="clinic-btn-primary px-4 py-2 text-xs font-semibold rounded-lg disabled:opacity-60"
                    >
                      {savingEncounterEdit ? 'Saving Changes...' : 'Save Changes'}
                    </button>
                    <button
                      type="button"
                      disabled={savingEncounterEdit}
                      onClick={() => setEditingEncounter(false)}
                      className="px-4 py-2 text-xs font-medium rounded-lg border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-50"
                    >
                      Cancel
                    </button>
                  </div>
                </form>
              ) : (
                <div className="space-y-4 text-xs">
                  {/* Vitals & Prakriti strip */}
                  {(() => {
                    const vitals = parseVitalsSafe(selectedEncDetail.encounter.vitals_json);
                    return (
                      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 p-3 rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800">
                        <div>
                          <span className="text-slate-500 block">Prakriti</span>
                          <span className="font-semibold">{selectedEncDetail.encounter.prakriti_assessment || '—'}</span>
                        </div>
                        <div>
                          <span className="text-slate-500 block">BP</span>
                          <span className="font-mono-num font-semibold">{vitals.bp || '—'}</span>
                        </div>
                        <div>
                          <span className="text-slate-500 block">Pulse</span>
                          <span className="font-mono-num font-semibold">{vitals.pulse || '—'}</span>
                        </div>
                        <div>
                          <span className="text-slate-500 block">Weight / Temp</span>
                          <span className="font-mono-num font-semibold">
                            {[vitals.weight_kg ? `${vitals.weight_kg} kg` : '', vitals.temp_f ? `${vitals.temp_f}°F` : '']
                              .filter(Boolean)
                              .join(' · ') || '—'}
                          </span>
                        </div>
                      </div>
                    );
                  })()}

                  <div className="space-y-2.5">
                    <div>
                      <span className="text-slate-500 font-medium block">Chief Complaint</span>
                      <p className="text-slate-900 dark:text-slate-100 mt-0.5 whitespace-pre-wrap">
                        {selectedEncDetail.encounter.chief_complaint || '—'}
                      </p>
                    </div>
                    {selectedEncDetail.encounter.present_illness && (
                      <div>
                        <span className="text-slate-500 font-medium block">Present Illness</span>
                        <p className="text-slate-800 dark:text-slate-200 mt-0.5 whitespace-pre-wrap">
                          {selectedEncDetail.encounter.present_illness}
                        </p>
                      </div>
                    )}
                    <div>
                      <span className="text-slate-500 font-medium block">Examination Findings</span>
                      <p className="text-slate-800 dark:text-slate-200 mt-0.5 whitespace-pre-wrap">
                        {selectedEncDetail.encounter.examination_findings || '—'}
                      </p>
                    </div>
                    {selectedEncDetail.diagnoses.length > 0 && (
                      <div>
                        <span className="text-slate-500 font-medium block">Diagnoses</span>
                        <ul className="mt-1 space-y-1">
                          {selectedEncDetail.diagnoses.map((dg: any) => (
                            <li key={dg.id} className="font-medium text-slate-900 dark:text-slate-100">
                              {dg.title}
                              {dg.ayurvedic_term ? <span className="text-slate-500 font-normal"> ({dg.ayurvedic_term})</span> : null}
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}
                    {selectedEncDetail.encounter.treatment_plan && (
                      <div>
                        <span className="text-slate-500 font-medium block">Treatment Plan</span>
                        <p className="text-slate-800 dark:text-slate-200 mt-0.5 whitespace-pre-wrap">
                          {selectedEncDetail.encounter.treatment_plan}
                        </p>
                      </div>
                    )}
                    <div>
                      <span className="text-slate-500 font-medium block">Dietary Advice</span>
                      <p className="text-slate-800 dark:text-slate-200 mt-0.5 whitespace-pre-wrap">
                        {selectedEncDetail.encounter.dietary_advice || '—'}
                      </p>
                    </div>
                    <div>
                      <span className="text-slate-500 font-medium block">Lifestyle Recommendations</span>
                      <p className="text-slate-800 dark:text-slate-200 mt-0.5 whitespace-pre-wrap">
                        {selectedEncDetail.encounter.lifestyle_recommendations || '—'}
                      </p>
                    </div>
                    <div className="grid grid-cols-2 gap-2 pt-2 border-t border-slate-200 dark:border-slate-800">
                      <div>
                        <span className="text-slate-500 block">Follow-Up Instructions</span>
                        <span className="font-medium">{selectedEncDetail.encounter.follow_up_instructions || '—'}</span>
                      </div>
                      <div>
                        <span className="text-slate-500 block">Next Follow-Up Date</span>
                        <span className="font-mono-num font-semibold">
                          {selectedEncDetail.encounter.next_follow_up_date
                            ? formatDate(selectedEncDetail.encounter.next_follow_up_date, dateFormat)
                            : '—'}
                        </span>
                      </div>
                    </div>
                  </div>

                  {/* Quick Draft Finalize Button */}
                  {canConsult && selectedEncDetail.encounter.status === 'draft' && (
                    <div className="pt-2 border-t border-slate-200 dark:border-slate-800">
                      <button
                        type="button"
                        onClick={() => handleFinalizeEncounter(selectedEncDetail.encounter.id)}
                        className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold"
                      >
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        {t.clinical.finalizeRecord}
                      </button>
                    </div>
                  )}

                  {/* Clinical Notes & Formal Amendments */}
                  <div className="pt-3 border-t border-slate-200 dark:border-slate-800 space-y-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <h4 className="font-semibold text-slate-800 dark:text-slate-200">
                        Clinical Notes &amp; Amendments ({selectedEncDetail.notes.length})
                      </h4>
                      {canConsult && selectedEncDetail.encounter.status !== 'draft' && (
                        <button
                          type="button"
                          onClick={() => setAmendTarget(selectedEncDetail.encounter.id)}
                          className="text-[11px] font-semibold clinic-brand-text hover:underline"
                        >
                          + Add Amendment
                        </button>
                      )}
                    </div>

                    {selectedEncDetail.notes.length === 0 ? (
                      <p className="text-[11px] text-slate-500">No amendments or additional notes recorded.</p>
                    ) : (
                      <div className="space-y-2">
                        {selectedEncDetail.notes.map((n: any) => (
                          <div
                            key={n.id}
                            className="p-3 rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 space-y-1.5"
                          >
                            {editingNoteId === n.id ? (
                              <form onSubmit={handleSaveNoteEdit} className="space-y-2">
                                <input
                                  value={editNoteReason}
                                  onChange={(e) => setEditNoteReason(e.target.value)}
                                  placeholder="Amendment reason"
                                  className="w-full px-2.5 py-1.5 text-xs rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                                />
                                <textarea
                                  required
                                  rows={2}
                                  value={editNoteContent}
                                  onChange={(e) => setEditNoteContent(e.target.value)}
                                  className="w-full px-2.5 py-1.5 text-xs rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                                />
                                <div className="flex gap-2">
                                  <button
                                    type="submit"
                                    disabled={savingNoteEdit}
                                    className="clinic-btn-primary px-3 py-1 text-[11px] font-semibold rounded-md disabled:opacity-60"
                                  >
                                    {savingNoteEdit ? 'Saving...' : 'Save Note'}
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => setEditingNoteId(null)}
                                    className="px-2.5 py-1 text-[11px] rounded-md border border-slate-300 dark:border-slate-700"
                                  >
                                    Cancel
                                  </button>
                                </div>
                              </form>
                            ) : (
                              <>
                                <div className="flex items-center justify-between gap-2">
                                  <span className="font-semibold text-slate-800 dark:text-slate-200">
                                    {n.author_name || 'Doctor'} ·{' '}
                                    <span className="font-mono-num font-normal text-[11px] text-slate-500">
                                      {formatDateTime(n.created_at, dateFormat)}
                                    </span>
                                  </span>
                                  {canConsult && (
                                    <button
                                      type="button"
                                      onClick={() => {
                                        setEditingNoteId(n.id);
                                        setEditNoteReason(String(n.amendment_reason ?? ''));
                                        setEditNoteContent(String(n.content ?? ''));
                                      }}
                                      className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-600 dark:text-slate-400 hover:underline"
                                    >
                                      <Pencil className="w-3 h-3" />
                                      Edit
                                    </button>
                                  )}
                                </div>
                                {n.amendment_reason && (
                                  <p className="text-[11px] text-slate-500">
                                    <strong>Reason:</strong> {n.amendment_reason}
                                  </p>
                                )}
                                <p className="text-slate-800 dark:text-slate-200 whitespace-pre-wrap">{n.content}</p>
                              </>
                            )}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    );
  }

  if (section === 'prescriptions') {
    return (
      <div className="space-y-6">
        <div className="no-print flex flex-wrap items-center justify-between gap-4">
          <div>
            <h2 className="text-xl font-display font-bold">{t.clinical.prescriptionsTitle}</h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">{t.clinical.clinicianNotice}</p>
          </div>
          {canSignRx && (
            <button
              type="button"
              onClick={() => setShowNewRx(!showNewRx)}
              className="clinic-btn-primary inline-flex items-center gap-1.5 px-4 py-2 text-sm font-medium rounded-lg whitespace-nowrap"
            >
              <Plus className="w-4 h-4" />
              {t.clinical.newPrescription}
            </button>
          )}
        </div>

        {showNewRx && (
          <form
            onSubmit={handleCreatePrescription}
            className="no-print clinic-card-surface border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-5"
          >
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              <div>
                <label className="block text-xs font-medium mb-1">Patient *</label>
                <select required value={rxForm.patientId} onChange={(e) => setRxForm({ ...rxForm, patientId: e.target.value })} className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950">
                  <option value="">Select patient...</option>
                  {patients.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.full_name} ({p.patient_code})
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium mb-1">Prescription Print Language</label>
                <select value={rxForm.language} onChange={(e) => setRxForm({ ...rxForm, language: e.target.value as 'en' | 'gu' })} className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950">
                  <option value="en">English</option>
                  <option value="gu">ગુજરાતી (Gujarati A4 Print)</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium mb-1">Follow-Up Date ({dateFormat})</label>
                <DateInput
                  value={rxForm.followUpDate}
                  onChange={(val) => setRxForm({ ...rxForm, followUpDate: val })}
                  format={dateFormat}
                  ariaLabel="Follow-Up Date"
                />
              </div>
              <div className="md:col-span-3">
                <label className="block text-xs font-medium mb-1">Clinical Assessment / Diagnosis</label>
                <input value={rxForm.diagnosisSummary} onChange={(e) => setRxForm({ ...rxForm, diagnosisSummary: e.target.value })} placeholder="Doctor-entered diagnosis or clinical assessment" className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950" />
              </div>
            </div>

            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-semibold">Prescribed Medicines</h3>
                <button
                  type="button"
                  onClick={() =>
                    setRxForm({
                      ...rxForm,
                      items: [
                        ...rxForm.items,
                        {
                          medicineName: '',
                          genericOrClassicalName: '',
                          dosage: '',
                          route: 'Oral',
                          frequency: '',
                          duration: '',
                          quantity: '',
                          foodInstructions: '',
                          anupana: '',
                          specialInstructions: '',
                        },
                      ],
                    })
                  }
                  className="text-xs font-medium clinic-brand-text hover:underline"
                >
                  + {t.clinical.addMedicine}
                </button>
              </div>

              {rxForm.items.map((item, idx) => (
                <div key={idx} className="p-4 rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 grid grid-cols-1 md:grid-cols-4 gap-3">
                  <input required placeholder={t.clinical.medicineName} value={item.medicineName} onChange={(e) => { const copy = [...rxForm.items]; copy[idx].medicineName = e.target.value; setRxForm({ ...rxForm, items: copy }); }} className="md:col-span-2 px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900" />
                  <input required placeholder={t.clinical.dosage} value={item.dosage} onChange={(e) => { const copy = [...rxForm.items]; copy[idx].dosage = e.target.value; setRxForm({ ...rxForm, items: copy }); }} className="px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900" />
                  <input required placeholder={t.clinical.frequency} value={item.frequency} onChange={(e) => { const copy = [...rxForm.items]; copy[idx].frequency = e.target.value; setRxForm({ ...rxForm, items: copy }); }} className="px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900" />
                  <input required placeholder={t.clinical.duration} value={item.duration} onChange={(e) => { const copy = [...rxForm.items]; copy[idx].duration = e.target.value; setRxForm({ ...rxForm, items: copy }); }} className="px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900" />
                  <input placeholder={t.clinical.foodInstructions} value={item.foodInstructions} onChange={(e) => { const copy = [...rxForm.items]; copy[idx].foodInstructions = e.target.value; setRxForm({ ...rxForm, items: copy }); }} className="px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900" />
                  <input placeholder={t.clinical.anupana} value={item.anupana} onChange={(e) => { const copy = [...rxForm.items]; copy[idx].anupana = e.target.value; setRxForm({ ...rxForm, items: copy }); }} className="px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900" />
                  <div className="flex items-center justify-end">
                    {rxForm.items.length > 1 && (
                      <button type="button" onClick={() => setRxForm({ ...rxForm, items: rxForm.items.filter((_, i) => i !== idx) })} className="p-2 text-red-600 hover:bg-red-50 rounded-lg" aria-label="Remove medicine row">
                        <Trash2 className="w-4 h-4" />
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <textarea rows={2} placeholder={t.clinical.dietaryAdvice} value={rxForm.dietaryAdvice} onChange={(e) => setRxForm({ ...rxForm, dietaryAdvice: e.target.value })} className="px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950" />
              <textarea rows={2} placeholder="Special precautions & follow-up instructions" value={rxForm.specialPrecautions} onChange={(e) => setRxForm({ ...rxForm, specialPrecautions: e.target.value })} className="px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950" />
            </div>

            <div className="flex gap-3">
              <button type="submit" className="clinic-btn-primary px-5 py-2 text-sm font-semibold rounded-lg">
                Save Prescription Draft
              </button>
              <button type="button" onClick={() => setShowNewRx(false)} className="px-4 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700">
                Cancel
              </button>
            </div>
          </form>
        )}

        <DataTable
          title="Clinic Prescriptions Register"
          subtitle="Clinician-authored prescriptions in English & Gujarati with A4 PDF letterhead"
          exportFileName="clinic-prescriptions"
          data={prescriptions}
          getRowKey={(rx) => rx.id}
          searchPlaceholder="Search Rx number, patient, doctor, diagnosis, language, or status..."
          emptyMessage="No prescriptions created yet."
          branding={branding}
          columns={[
            {
              key: 'prescription_number',
              header: 'Rx Number',
              exportValue: (rx) => `${rx.prescription_number} v${rx.version || 1}`,
              render: (rx) => (
                <span className="font-mono-num text-xs font-semibold">
                  {rx.prescription_number} <span className="text-slate-400 font-normal">v{rx.version}</span>
                </span>
              ),
            },
            {
              key: 'patient_name',
              header: 'Patient & Doctor',
              exportValue: (rx) => `${rx.patient_name} | ${rx.doctor_name}`,
              render: (rx) => (
                <div>
                  <p className="font-medium">{rx.patient_name}</p>
                  <p className="text-xs text-slate-500">{rx.doctor_name}</p>
                </div>
              ),
            },
            {
              key: 'diagnosis_summary',
              header: 'Diagnosis',
              exportValue: (rx) => rx.diagnosis_summary || '—',
              render: (rx) => <span className="text-xs text-slate-600 dark:text-slate-300">{rx.diagnosis_summary || '—'}</span>,
            },
            {
              key: 'language',
              header: 'Language',
              exportValue: (rx) => (rx.language === 'gu' ? 'ગુજરાતી' : 'English'),
              render: (rx) => <span className="text-xs">{rx.language === 'gu' ? 'ગુજરાતી' : 'English'}</span>,
            },
            {
              key: 'status',
              header: 'Status',
              exportValue: (rx) => `${rx.status}${rx.shared_with_patient === 1 ? ' (Shared)' : ''}`,
              render: (rx) => (
                <span className="text-xs">
                  <span className={rx.status === 'finalized' ? 'text-emerald-700 dark:text-emerald-400 font-medium' : 'text-amber-700 dark:text-amber-400 font-medium'}>
                    {rx.status}
                  </span>
                  {rx.shared_with_patient === 1 && <span className="text-slate-500"> · Shared</span>}
                </span>
              ),
            },
            {
              key: 'actions',
              header: 'Actions',
              isAction: true,
              align: 'right',
              render: (rx) => (
                <button
                  type="button"
                  onClick={() => openPrescriptionPreview(rx.id)}
                  className="inline-flex items-center gap-1 text-xs font-medium clinic-brand-text hover:underline whitespace-nowrap"
                >
                  <FileText className="w-3.5 h-3.5" />
                  View / Print A4 PDF
                </button>
              ),
            },
          ]}
        />

        {previewRx && (
          <PrescriptionPrintModal
            data={previewRx}
            lang={lang}
            dateFormat={dateFormat}
            canSign={canSignRx}
            onFinalize={handleFinalizeRx}
            onShare={handleShareRx}
            onClose={() => setPreviewRx(null)}
          />
        )}
      </div>
    );
  }

  // NOTIFICATIONS, MEDICINE SCHEDULES & WHATSAPP
  const finalizedRxList = prescriptions.filter((r) => r.status === 'finalized');

  return (
    <div className="space-y-8">
      <div className="no-print flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-xl font-display font-bold">{t.notifications.title}</h2>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">{t.notifications.cronDisclosure}</p>
        </div>
        <button
          type="button"
          onClick={handleProcessQueue}
          className="clinic-btn-primary inline-flex items-center gap-1.5 px-4 py-2 text-sm font-medium rounded-lg whitespace-nowrap"
        >
          <Play className="w-4 h-4" />
          {t.notifications.processQueue}
        </button>
      </div>

      {/* Medicine Schedule Builder (linked to finalized Rx) */}
      {permissions.includes('schedules.manage') && (
        <div className="space-y-5">
          <form
            onSubmit={handleCreateSchedule}
            className="no-print clinic-card-surface border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-4"
          >
            <h3 className="text-sm font-semibold">{t.notifications.createSchedule} (Linked to Signed Prescription)</h3>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              <select required value={schedForm.patientId} onChange={(e) => setSchedForm({ ...schedForm, patientId: e.target.value })} className="px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950">
                <option value="">Select Patient...</option>
                {patients.map((p) => (
                  <option key={p.id} value={p.id}>{p.full_name}</option>
                ))}
              </select>
              <select required value={schedForm.prescriptionId} onChange={(e) => setSchedForm({ ...schedForm, prescriptionId: e.target.value })} className="px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950">
                <option value="">Select Signed Prescription...</option>
                {finalizedRxList.map((r) => (
                  <option key={r.id} value={r.id}>{r.prescription_number} — {r.patient_name}</option>
                ))}
              </select>
              <select value={schedForm.preferredChannel} onChange={(e) => setSchedForm({ ...schedForm, preferredChannel: e.target.value as any })} className="px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950">
                <option value="in_app">In-App Portal Notification</option>
                <option value="whatsapp">WhatsApp (Requires Patient Consent)</option>
                <option value="email">Email</option>
              </select>
              <input required placeholder="Medicine Name (from prescription)" value={schedForm.medicineName} onChange={(e) => setSchedForm({ ...schedForm, medicineName: e.target.value })} className="px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950" />
              <input required placeholder="Dose instructions" value={schedForm.doseInstructions} onChange={(e) => setSchedForm({ ...schedForm, doseInstructions: e.target.value })} className="px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950" />
              <input required placeholder="Times (HH:MM,HH:MM)" value={schedForm.timesText} onChange={(e) => setSchedForm({ ...schedForm, timesText: e.target.value })} className="px-3 py-2 text-sm font-mono-num rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950" />
            </div>
            <button type="submit" className="clinic-btn-primary inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-lg">
              <Send className="w-3.5 h-3.5" />
              Create Medicine Reminder Schedule
            </button>
          </form>

          <DataTable
            title="Active Medicine Reminder Schedules"
            subtitle="Doctor-approved patient dosage schedules"
            exportFileName="clinic-medicine-schedules"
            data={schedules}
            getRowKey={(s) => s.id}
            searchPlaceholder="Search medicine, patient, Rx number, channel, or status..."
            emptyMessage="No medicine schedules configured yet."
            branding={branding}
            compact
            columns={[
              {
                key: 'medicine_name',
                header: 'Medicine',
                exportValue: (s) => s.medicine_name,
                render: (s) => <span className="font-semibold text-slate-900 dark:text-white">{s.medicine_name}</span>,
              },
              {
                key: 'patient_name',
                header: 'Patient & Rx',
                exportValue: (s) => `${s.patient_name || ''} (${s.prescription_number || ''})`,
                render: (s) => (
                  <span className="text-xs text-slate-600 dark:text-slate-300">
                    {s.patient_name} · <span className="font-mono-num">{s.prescription_number}</span>
                  </span>
                ),
              },
              {
                key: 'window',
                header: 'Schedule Window',
                exportValue: (s) => `${formatDate(s.start_date, dateFormat)} to ${formatDate(s.end_date, dateFormat)}`,
                render: (s) => (
                  <span className="font-mono-num text-xs">
                    {formatDate(s.start_date, dateFormat)} to {formatDate(s.end_date, dateFormat)}
                  </span>
                ),
              },
              {
                key: 'preferred_channel',
                header: 'Channel',
                exportValue: (s) => s.preferred_channel,
                render: (s) => <span className="font-mono-num text-xs">{s.preferred_channel}</span>,
              },
              {
                key: 'status',
                header: 'Status',
                align: 'right',
                exportValue: (s) => s.status,
                render: (s) => (
                  <span className={`text-xs font-medium ${s.status === 'needs_review' ? 'text-amber-600' : 'text-emerald-700 dark:text-emerald-400'}`}>
                    {s.status}
                  </span>
                ),
              },
            ]}
          />
        </div>
      )}

      {/* Per-Clinic WhatsApp Cloud API Configuration */}
      {canManageIntegrations && (
        <form
          onSubmit={handleSaveWhatsApp}
          className="no-print clinic-card-surface border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-4"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <ShieldCheck className="w-4 h-4 clinic-brand-text" />
              <h3 className="text-sm font-semibold">{t.notifications.whatsappConfig}</h3>
            </div>
            <span className="text-xs font-mono-num text-slate-500">
              Status: <strong>{waMeta.healthStatus}</strong> · {waMeta.hasAccessToken ? 'Encrypted Token Stored' : 'No Token Stored'}
            </span>
          </div>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            {waDisclosure || t.notifications.whatsappDisclosure}
          </p>
          {waMeta.lastError && (
            <p className="text-xs font-mono-num text-red-600 dark:text-red-400">
              Last API Error: {waMeta.lastError}
            </p>
          )}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <select value={waConfig.mode} onChange={(e) => setWaConfig({ ...waConfig, mode: e.target.value as any })} className="px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950">
              <option value="development">Development Mode (Log without live send)</option>
              <option value="live">Live Meta Cloud API (Requires Pro/Business Plan)</option>
            </select>
            <input placeholder="Meta Phone Number ID" value={waConfig.phoneNumberId} onChange={(e) => setWaConfig({ ...waConfig, phoneNumberId: e.target.value })} className="px-3 py-2 text-sm font-mono-num rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950" />
            <input placeholder="WhatsApp Business Account ID" value={waConfig.businessAccountId} onChange={(e) => setWaConfig({ ...waConfig, businessAccountId: e.target.value })} className="px-3 py-2 text-sm font-mono-num rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950" />
            <input placeholder="Display WhatsApp Number (e.g. +91 98250 10001)" value={waConfig.displayPhoneNumber} onChange={(e) => setWaConfig({ ...waConfig, displayPhoneNumber: e.target.value })} className="px-3 py-2 text-sm font-mono-num rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950" />
            <input
              type="password"
              autoComplete="new-password"
              placeholder={waMeta.hasAccessToken ? 'Leave blank to keep encrypted token' : 'Meta Permanent System User Access Token'}
              value={waConfig.accessToken}
              onChange={(e) => setWaConfig({ ...waConfig, accessToken: e.target.value, clearAccessToken: false })}
              className="md:col-span-2 px-3 py-2 text-sm font-mono-num rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
            />
          </div>
          <div className="flex flex-wrap items-center justify-between gap-3 text-xs">
            <div className="flex flex-wrap items-center gap-4">
              <label className="flex items-center gap-2">
                <input type="checkbox" checked={waConfig.isEnabled} onChange={(e) => setWaConfig({ ...waConfig, isEnabled: e.target.checked })} />
                <span>WhatsApp Messaging Enabled</span>
              </label>
              {waMeta.hasAccessToken && (
                <label className="flex items-center gap-2 text-amber-700 dark:text-amber-400">
                  <input type="checkbox" checked={waConfig.clearAccessToken} onChange={(e) => setWaConfig({ ...waConfig, clearAccessToken: e.target.checked })} />
                  <span>Clear stored token</span>
                </label>
              )}
            </div>
            <span className="font-mono-num text-[11px] text-slate-500">
              Webhook: {waMeta.webhookUrl}
            </span>
          </div>
          <button type="submit" className="clinic-btn-primary px-4 py-2 text-xs font-semibold rounded-lg">
            Save WhatsApp Integration Settings
          </button>
        </form>
      )}

      {/* Two-Way WhatsApp Message Timeline & Staff Review Log */}
      <DataTable
        title="Two-Way WhatsApp Message Log (Clinic Isolated)"
        subtitle="Outbound confirmations, reminders, check-in prompts, and patient inbound replies for this clinic"
        exportFileName="clinic-whatsapp-messages"
        data={waMessages}
        getRowKey={(m) => m.id}
        searchPlaceholder="Search patient, booking ref, phone, direction, message type, or status..."
        emptyMessage="No WhatsApp messages recorded for this clinic yet."
        branding={branding}
        compact
        columns={[
          {
            key: 'created_at',
            header: 'Time',
            exportValue: (m) => formatDateTime(m.created_at, dateFormat),
            render: (m) => (
              <span className="font-mono-num text-xs text-slate-500">
                {formatDateTime(m.created_at, dateFormat)}
              </span>
            ),
          },
          {
            key: 'direction',
            header: 'Direction & Type',
            exportValue: (m) => `${m.direction} (${m.message_type})`,
            render: (m) => (
              <div className="text-xs">
                <p className={`font-semibold uppercase ${m.direction === 'inbound' ? 'text-sky-700 dark:text-sky-400' : 'text-slate-700 dark:text-slate-300'}`}>
                  {m.direction}
                </p>
                <p className="text-[11px] text-slate-500 font-mono-num">{m.message_type}</p>
              </div>
            ),
          },
          {
            key: 'patient_name',
            header: 'Patient / Ref',
            exportValue: (m) => `${m.patient_name || m.recipient_phone} ${m.booking_reference || ''}`,
            render: (m) => (
              <div className="text-xs">
                <p className="font-medium">{m.patient_name || m.recipient_phone}</p>
                {m.booking_reference && <p className="font-mono-num text-[11px] text-slate-500">{m.booking_reference}</p>}
              </div>
            ),
          },
          {
            key: 'body_preview',
            header: 'Message / Reply',
            exportValue: (m) => m.interactive_reply_title || m.body_preview || '',
            render: (m) => (
              <div className="max-w-sm text-xs">
                <p className="line-clamp-2">{m.interactive_reply_title || m.body_preview || '—'}</p>
                {m.error_detail && <p className="text-red-600 text-[11px] mt-0.5">{m.error_detail}</p>}
                {m.needs_staff_review === 1 && (
                  <p className="text-amber-700 dark:text-amber-400 font-semibold text-[11px] mt-0.5">
                    Needs Staff Review
                  </p>
                )}
              </div>
            ),
          },
          {
            key: 'delivery_status',
            header: 'Delivery Status',
            align: 'right',
            exportValue: (m) => m.delivery_status,
            render: (m) => (
              <span
                className={`font-mono-num text-xs font-medium ${
                  m.delivery_status === 'failed'
                    ? 'text-red-600'
                    : m.delivery_status === 'read' || m.delivery_status === 'delivered' || m.delivery_status === 'sent'
                      ? 'text-emerald-700 dark:text-emerald-400'
                      : 'text-amber-600'
                }`}
              >
                {m.delivery_status}
              </span>
            ),
          },
        ]}
      />

      {/* Durable Notification Jobs DataTable */}
      <DataTable
        title="Notification Jobs Queue & Delivery Logs"
        subtitle={`Delivery log entries recorded: ${logs.length}`}
        exportFileName="clinic-notification-jobs"
        data={jobs}
        getRowKey={(j) => j.id}
        searchPlaceholder="Search recipient, channel, message type, body, status, or error..."
        emptyMessage="No notification jobs queued yet."
        branding={branding}
        compact
        columns={[
          {
            key: 'recipient',
            header: 'Recipient & Channel',
            exportValue: (j) => `${j.patient_name || j.recipient_address} (${j.channel} / ${j.message_type})`,
            render: (j) => (
              <div>
                <p className="font-medium text-slate-900 dark:text-white">{j.patient_name || j.recipient_address}</p>
                <p className="text-xs text-slate-500 font-mono-num">{j.channel} · {j.message_type}</p>
              </div>
            ),
          },
          {
            key: 'body',
            header: 'Message',
            exportValue: (j) => `${j.body || ''}${j.last_error ? ` [Error: ${j.last_error}]` : ''}`,
            render: (j) => (
              <div className="max-w-md text-xs text-slate-700 dark:text-slate-300">
                <p className="line-clamp-2">{j.body}</p>
                {j.last_error && <p className="text-red-600 mt-0.5">{j.last_error}</p>}
              </div>
            ),
          },
          {
            key: 'status',
            header: 'Status',
            exportValue: (j) => j.status,
            render: (j) => (
              <span className={`text-xs font-medium ${j.status === 'failed' ? 'text-red-600' : j.status === 'sent' || j.status === 'dev_logged' ? 'text-emerald-700 dark:text-emerald-400' : 'text-amber-600'}`}>
                {j.status}
              </span>
            ),
          },
          {
            key: 'attempts',
            header: 'Attempts',
            sortValue: (j) => Number(j.attempt_count || 0),
            exportValue: (j) => `${j.attempt_count}/${j.max_attempts}`,
            render: (j) => <span className="font-mono-num text-xs">{j.attempt_count}/{j.max_attempts}</span>,
          },
          {
            key: 'actions',
            header: 'Retry',
            isAction: true,
            align: 'right',
            render: (j) =>
              j.status === 'failed' ? (
                <button
                  type="button"
                  onClick={async () => {
                    await apiRequest(`/api/notifications/jobs/${j.id}/retry`, { method: 'POST' });
                    loadSectionData();
                  }}
                  className="inline-flex items-center gap-1 text-xs clinic-brand-text hover:underline"
                >
                  <RefreshCw className="w-3 h-3" />
                  {t.notifications.retry}
                </button>
              ) : (
                <span className="text-xs text-slate-400">—</span>
              ),
          },
        ]}
      />
    </div>
  );
};
