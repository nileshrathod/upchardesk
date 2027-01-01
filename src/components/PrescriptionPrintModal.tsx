import React, { useState } from 'react';
import { Download, Printer, ShieldCheck, Share2, X, CopyPlus } from 'lucide-react';
import { downloadBilingualPrescriptionPdf } from '../lib/pdf.ts';
import { parseClinicThemeConfig } from '../lib/clinicTheme.ts';
import type { Language } from '../i18n/translations.ts';
import { TRANSLATIONS } from '../i18n/translations.ts';
import { formatTenDigitPhone } from '../lib/phone.ts';
import {
  calculateAgeLabel,
  DEFAULT_DATE_FORMAT,
  formatDate,
  formatDateTime,
} from '../lib/date.ts';
import type { DateFormatOption } from '../lib/date.ts';
import { UpcharDeskPrintLogo } from './UpcharDeskLogo.tsx';

interface Props {
  data: {
    prescription: Record<string, any>;
    items: Array<Record<string, any>>;
    versions?: Array<Record<string, any>>;
  };
  lang: Language;
  dateFormat?: DateFormatOption;
  canSign?: boolean;
  onFinalize?: (id: string) => Promise<void>;
  onShare?: (id: string) => Promise<void>;
  onRevise?: (id: string) => void;
  onClose: () => void;
}

export const PrescriptionPrintModal: React.FC<Props> = ({
  data,
  lang,
  dateFormat = DEFAULT_DATE_FORMAT,
  canSign,
  onFinalize,
  onShare,
  onRevise,
  onClose,
}) => {
  const { prescription: rx, items, versions } = data;
  const t = TRANSLATIONS[lang];
  const isGu = rx.language === 'gu';
  const [busy, setBusy] = useState(false);

  const parsedTheme = parseClinicThemeConfig(
    rx.clinic_theme_config_json,
    rx.clinic_primary_color,
    rx.clinic_secondary_color
  );
  const brandPrimary = parsedTheme.light.primary || rx.clinic_primary_color || '#0B2C66';
  const hasCustomLogo = Boolean(rx.clinic_logo_url);

  const handleDownloadPdf = async () => {
    setBusy(true);
    try {
      await downloadBilingualPrescriptionPdf({
        prescription: {
          ...rx,
          clinic_primary_color: brandPrimary,
        },
        items,
      });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 overflow-y-auto"
      role="dialog"
      aria-modal="true"
      aria-label="Prescription preview"
    >
      <div className="w-full max-w-4xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden my-auto">
        {/* Action Toolbar (hidden on print) */}
        <div className="no-print flex flex-wrap items-center justify-between gap-3 px-6 py-4 border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950">
          <div className="flex items-center gap-3 text-sm text-slate-700 dark:text-slate-300">
            <span className="font-mono-num font-semibold text-slate-900 dark:text-white">
              {rx.prescription_number}
            </span>
            <span aria-hidden="true">·</span>
            <span>v{rx.version || 1}</span>
            <span aria-hidden="true">·</span>
            <span className={rx.status === 'finalized' ? 'text-emerald-700 dark:text-emerald-400 font-medium' : 'text-amber-700 dark:text-amber-400 font-medium'}>
              {rx.status === 'finalized' ? 'Clinician Signed' : 'Draft'}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {canSign && rx.status === 'draft' && onFinalize && (
              <button
                type="button"
                disabled={busy}
                onClick={async () => {
                  setBusy(true);
                  try {
                    await onFinalize(rx.id);
                  } finally {
                    setBusy(false);
                  }
                }}
                className="clinic-btn-primary inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg transition-colors whitespace-nowrap"
              >
                <ShieldCheck className="w-4 h-4" />
                {t.clinical.signPrescription}
              </button>
            )}
            {canSign && rx.status === 'finalized' && !rx.shared_with_patient && onShare && (
              <button
                type="button"
                disabled={busy}
                onClick={async () => {
                  setBusy(true);
                  try {
                    await onShare(rx.id);
                  } finally {
                    setBusy(false);
                  }
                }}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg border border-slate-300 dark:border-slate-700 text-slate-800 dark:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors whitespace-nowrap"
              >
                <Share2 className="w-4 h-4" />
                {t.clinical.shareWithPatient}
              </button>
            )}
            {canSign && rx.status === 'finalized' && onRevise && (
              <button
                type="button"
                onClick={() => onRevise(rx.id)}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg border border-slate-300 dark:border-slate-700 text-slate-800 dark:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors whitespace-nowrap"
              >
                <CopyPlus className="w-4 h-4" />
                {t.clinical.createRevision}
              </button>
            )}
            <button
              type="button"
              onClick={() => window.print()}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg border border-slate-300 dark:border-slate-700 text-slate-800 dark:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors whitespace-nowrap"
            >
              <Printer className="w-4 h-4" />
              {t.clinical.printA4}
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={handleDownloadPdf}
              className="clinic-btn-primary inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg transition-colors whitespace-nowrap"
            >
              <Download className="w-4 h-4" />
              {t.clinical.downloadPdf}
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close prescription preview"
              className="p-2 rounded-lg text-slate-500 hover:text-slate-900 dark:hover:text-white hover:bg-slate-200 dark:hover:bg-slate-800"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Printable A4 Sheet */}
        <div className="print-only-sheet bg-white text-slate-900 p-8 md:p-10 max-h-[78vh] overflow-y-auto">
          <div
            className="h-2 w-full mb-6 rounded-sm"
            style={{ backgroundColor: brandPrimary }}
          />

          {/* Letterhead */}
          <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4 pb-6 border-b border-slate-200">
            <div className="flex items-start gap-4">
              {hasCustomLogo && (
                <img
                  src={rx.clinic_logo_url}
                  alt={rx.clinic_name || 'Clinic logo'}
                  className="max-h-14 max-w-[160px] w-auto rounded-md object-contain shrink-0 mt-0.5"
                />
              )}
              <div>
                <h2 className="text-2xl font-bold tracking-tight" style={{ color: brandPrimary }}>
                  {rx.clinic_name}
                </h2>
                <p className="text-sm text-slate-600 mt-1">
                  {rx.clinic_address}
                  {rx.clinic_city ? `, ${rx.clinic_city}` : ''}
                  {rx.clinic_state ? `, ${rx.clinic_state}` : ''}
                </p>
                <p className="text-xs text-slate-500 mt-1 font-mono-num">
                  {formatTenDigitPhone(rx.clinic_phone)} · {rx.clinic_email}
                </p>
                {rx.prescription_header_note && (
                  <p className="text-xs font-medium mt-2" style={{ color: brandPrimary }}>
                    {rx.prescription_header_note}
                  </p>
                )}
              </div>
            </div>

            <div className="sm:text-right">
              <p className="text-base font-bold text-slate-900">{rx.doctor_name}</p>
              <p className="text-sm text-slate-700">{rx.doctor_qualifications}</p>
              <p className="text-xs font-mono-num text-slate-600 mt-1">
                Reg. No: {rx.doctor_registration_number || '—'}
              </p>
              {rx.doctor_council && (
                <p className="text-xs text-slate-500">{rx.doctor_council}</p>
              )}
            </div>
          </div>

          {/* Patient & Rx Header */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 py-4 px-4 my-6 bg-slate-50 border border-slate-200 rounded-lg text-sm">
            <div className="space-y-1">
              <p className="font-semibold text-slate-900">
                {isGu ? 'દર્દીનું નામ' : 'Patient'}: {rx.patient_name}{' '}
                <span className="font-mono-num text-xs text-slate-500">({rx.patient_code})</span>
              </p>
              <p className="text-slate-600 text-xs">
                {isGu ? 'ફોન' : 'Mobile'}: <span className="font-mono-num">{formatTenDigitPhone(rx.patient_phone) || '—'}</span> · {isGu ? 'જન્મ તારીખ' : 'DOB'}:{' '}
                {rx.patient_dob
                  ? `${formatDate(rx.patient_dob, dateFormat)}${calculateAgeLabel(rx.patient_dob) ? ` (${calculateAgeLabel(rx.patient_dob)})` : ''}`
                  : '—'}
              </p>
              <p className="text-slate-600 text-xs">
                {isGu ? 'એલર્જી' : 'Allergies'}: {rx.patient_allergies || (isGu ? 'કોઈ નોંધાયેલ નથી' : 'None reported')}
              </p>
            </div>
            <div className="sm:text-right space-y-1">
              <p className="font-mono-num font-semibold text-slate-900">
                {rx.prescription_number} · v{rx.version || 1}
              </p>
              <p className="text-xs text-slate-600 font-mono-num">
                {isGu ? 'તારીખ' : 'Date'}: {formatDate(rx.signed_at || rx.created_at, dateFormat)}
              </p>
              <p className="text-xs text-slate-600">
                {isGu ? 'ભાષા' : 'Language'}: {isGu ? 'ગુજરાતી (Gujarati)' : 'English'}
              </p>
            </div>
          </div>

          {/* Diagnosis */}
          {rx.diagnosis_summary && (
            <div className="mb-6">
              <h3 className="text-xs font-semibold text-slate-500 mb-1">
                {isGu ? 'નિદાન / ક્લિનિકલ મૂલ્યાંકન' : 'Clinical Assessment / Diagnosis'}
              </h3>
              <p className="text-sm font-medium text-slate-900">{rx.diagnosis_summary}</p>
            </div>
          )}

          {/* Prescribed Medicines */}
          <div className="mb-6">
            <div className="flex items-baseline gap-2 mb-3">
              <span className="text-xl font-bold font-serif" style={{ color: brandPrimary }}>
                Rx
              </span>
              <h3 className="text-sm font-semibold text-slate-900">
                {isGu ? 'સૂચવેલ ઔષધો (Prescribed Medicines)' : 'Prescribed Medicines'}
              </h3>
            </div>

            <div className="overflow-x-auto border border-slate-200 rounded-lg">
              <table className="w-full text-left border-collapse text-sm">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-xs text-slate-600">
                    <th className="py-2.5 px-3 font-semibold">#</th>
                    <th className="py-2.5 px-3 font-semibold">{isGu ? 'ઔષધનું નામ' : 'Medicine'}</th>
                    <th className="py-2.5 px-3 font-semibold">{isGu ? 'માત્રા' : 'Dosage'}</th>
                    <th className="py-2.5 px-3 font-semibold">{isGu ? 'સમય / કેટલી વાર' : 'Frequency'}</th>
                    <th className="py-2.5 px-3 font-semibold">{isGu ? 'સમયગાળો' : 'Duration'}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {items.map((it, idx) => (
                    <tr key={it.id || idx}>
                      <td className="py-3 px-3 font-mono-num text-xs text-slate-500 align-top">{idx + 1}</td>
                      <td className="py-3 px-3 align-top">
                        <p className="font-semibold text-slate-900">{it.medicine_name}</p>
                        {it.generic_or_classical_name && (
                          <p className="text-xs text-slate-500">{it.generic_or_classical_name}</p>
                        )}
                        {(it.food_instructions || it.anupana || it.special_instructions) && (
                          <p className="text-xs text-slate-600 mt-1">
                            {[
                              it.food_instructions ? `${isGu ? 'ભોજન' : 'Food'}: ${it.food_instructions}` : '',
                              it.anupana ? `${isGu ? 'અનુપાન' : 'Anupana'}: ${it.anupana}` : '',
                              it.special_instructions || '',
                            ]
                              .filter(Boolean)
                              .join(' · ')}
                          </p>
                        )}
                      </td>
                      <td className="py-3 px-3 align-top text-slate-800">
                        {it.dosage}
                        <span className="block text-xs text-slate-500">{it.route || 'Oral'}</span>
                      </td>
                      <td className="py-3 px-3 align-top text-slate-800">{it.frequency}</td>
                      <td className="py-3 px-3 align-top text-slate-800 font-mono-num">
                        {it.duration}
                        {it.quantity && <span className="block text-xs text-slate-500">{it.quantity}</span>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          {/* Dietary, Precautions & Follow-up */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-6 mb-8 text-sm">
            {rx.dietary_advice && (
              <div>
                <h4 className="text-xs font-semibold text-slate-500 mb-1">
                  {isGu ? 'પથ્ય / આહાર સલાહ' : 'Dietary Advice (Pathya)'}
                </h4>
                <p className="text-slate-800 leading-relaxed">{rx.dietary_advice}</p>
              </div>
            )}
            {rx.special_precautions && (
              <div>
                <h4 className="text-xs font-semibold text-slate-500 mb-1">
                  {isGu ? 'ખાસ સાવચેતીઓ' : 'Special Precautions'}
                </h4>
                <p className="text-slate-800 leading-relaxed">{rx.special_precautions}</p>
              </div>
            )}
            {(rx.follow_up_recommendations || rx.follow_up_date) && (
              <div className="md:col-span-2">
                <h4 className="text-xs font-semibold text-slate-500 mb-1">
                  {isGu ? 'ફોલો-અપ સૂચનાઓ' : 'Follow-Up Instructions'}
                </h4>
                <p className="text-slate-800">
                  {rx.follow_up_recommendations}
                  {rx.follow_up_date ? ` · ${isGu ? 'આગામી તારીખ' : 'Next Visit'}: ${formatDate(rx.follow_up_date, dateFormat)}` : ''}
                </p>
              </div>
            )}
          </div>

          {/* Clinician Authenticated Signature & White-Label / Default Print Mark */}
          <div className="pt-6 border-t border-slate-200 flex flex-col sm:flex-row sm:items-end justify-between gap-4">
            <div className="space-y-2.5 max-w-md">
              {!hasCustomLogo && <UpcharDeskPrintLogo layout="horizontal" className="h-7 w-auto" />}
              <p className="text-xs text-slate-500">
                {rx.prescription_footer_note ||
                  (isGu
                    ? 'આ પ્રિસ્ક્રિપ્શન અધિકૃત ડોક્ટર દ્વારા પ્રમાણિત છે.'
                    : 'This prescription is issued by an authorized registered medical practitioner.')}
              </p>
            </div>
            <div className="sm:text-right">
              <p className="text-sm font-bold text-slate-900">
                {rx.doctor_signature_label || rx.doctor_name}
              </p>
              <p className="text-xs font-mono-num text-slate-500 mt-0.5">
                {rx.status === 'finalized'
                  ? `Signed ${formatDateTime(rx.signed_at, dateFormat)} · Hash ${String(rx.signature_hash || '').slice(0, 14)}`
                  : 'DRAFT — REQUIRES CLINICIAN SIGNATURE'}
              </p>
            </div>
          </div>

          {versions && versions.length > 1 && (
            <div className="no-print mt-6 pt-4 border-t border-slate-200 text-xs text-slate-500">
              Version history preserved:{' '}
              {versions.map((v) => `v${v.version} (${v.status})`).join(' · ')}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
