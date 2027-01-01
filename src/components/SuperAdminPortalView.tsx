import React, { useEffect, useState } from 'react';
import {
  LogOut,
  ShieldAlert,
  CreditCard,
  Plus,
  QrCode,
  MessageSquare,
  X,
  Check,
  Copy,
  ShieldCheck,
} from 'lucide-react';
import { apiRequest } from '../lib/api.ts';
import type { Language } from '../i18n/translations.ts';
import { TRANSLATIONS } from '../i18n/translations.ts';
import { UpcharDeskLogo } from './UpcharDeskLogo.tsx';
import { DataTable } from './DataTable.tsx';
import { ClinicQrCodeCard } from './ClinicQrCodeCard.tsx';
import { formatTenDigitPhone } from '../lib/phone.ts';

interface Props {
  session: any;
  lang: Language;
  theme: 'light' | 'dark' | 'system';
  setTheme: (th: 'light' | 'dark' | 'system') => void;
  onLogout: () => void;
}

export const SuperAdminPortalView: React.FC<Props> = ({ session, lang, theme, setTheme, onLogout }) => {
  const t = TRANSLATIONS[lang];
  const [tab, setTab] = useState<'overview' | 'plans' | 'audit'>('overview');
  const [overview, setOverview] = useState<any>(null);
  const [plans, setPlans] = useState<any[]>([]);
  const [auditData, setAuditData] = useState<any>(null);
  const [feedback, setFeedback] = useState<{ msg: string; isError?: boolean } | null>(null);
  const [annTitle, setAnnTitle] = useState('');
  const [annBody, setAnnBody] = useState('');

  // Create Clinic Modal
  const [showCreateClinic, setShowCreateClinic] = useState(false);
  const [creatingClinic, setCreatingClinic] = useState(false);
  const [newClinicForm, setNewClinicForm] = useState({
    name: '',
    city: 'Ahmedabad',
    state: 'Gujarat',
    address: '',
    phone: '',
    defaultLanguage: 'en' as 'en' | 'gu',
    bookingConfirmationMode: 'auto_confirm' as 'auto_confirm' | 'manual_approval',
    publicBookingActive: true,
    publicBookingInstructions: '',
    reminderEnabled: true,
    reminderHoursBefore: 24,
    planCode: 'professional',
    ownerName: '',
    ownerEmail: '',
    ownerPassword: '',
    doctorQualifications: 'MBBS / MD',
    doctorSpecialization: 'General Consultation',
    createDefaultSchedule: true,
  });

  // Selected Clinic QR & WhatsApp Config Drawer
  const [selectedClinicId, setSelectedClinicId] = useState<string | null>(null);
  const [configTab, setConfigTab] = useState<'qr' | 'whatsapp'>('qr');
  const [savingClinicConfig, setSavingClinicConfig] = useState(false);
  const [clinicEditForm, setClinicEditForm] = useState({
    name: '',
    address: '',
    city: '',
    state: '',
    phone: '',
    logoUrl: '',
    defaultLanguage: 'en' as 'en' | 'gu',
    publicBookingActive: true,
    bookingConfirmationMode: 'auto_confirm' as 'auto_confirm' | 'manual_approval',
    publicBookingInstructions: '',
    reminderEnabled: true,
    reminderHoursBefore: 24,
    checkinPromptEnabled: true,
    followupReminderEnabled: true,
  });
  const [waEditForm, setWaEditForm] = useState({
    mode: 'development' as 'development' | 'live',
    isEnabled: true,
    phoneNumberId: '',
    businessAccountId: '',
    displayPhoneNumber: '',
    accessToken: '',
    clearAccessToken: false,
    templateMap: {} as Record<string, string>,
  });
  const [copiedWebhook, setCopiedWebhook] = useState(false);

  const platformBranding = {
    clinicName: 'UpcharDesk Platform Control',
    primaryColor: '#0B2C66',
    secondaryColor: '#0C8CE9',
  };

  const loadAll = async () => {
    const [ov, pl, au] = await Promise.all([
      apiRequest('/api/superadmin/overview'),
      apiRequest<{ plans: any[] }>('/api/superadmin/plans'),
      apiRequest('/api/superadmin/audit-logs'),
    ]);
    setOverview(ov);
    setPlans(pl.plans);
    setAuditData(au);
    return ov;
  };

  useEffect(() => {
    loadAll();
  }, []);

  const notify = (msg: string, isError = false) => {
    setFeedback({ msg, isError });
    window.setTimeout(() => setFeedback(null), 5000);
  };

  const selectedClinic =
    selectedClinicId && overview?.clinics
      ? overview.clinics.find((cl: any) => cl.id === selectedClinicId) || null
      : null;

  const openClinicConfig = (cl: any, initialTab: 'qr' | 'whatsapp' = 'qr') => {
    setSelectedClinicId(cl.id);
    setConfigTab(initialTab);
    setClinicEditForm({
      name: cl.name || '',
      address: cl.address || '',
      city: cl.city || '',
      state: cl.state || '',
      phone: formatTenDigitPhone(cl.phone) || cl.phone || '',
      logoUrl: cl.logo_url || '',
      defaultLanguage: cl.default_language === 'gu' ? 'gu' : 'en',
      publicBookingActive: cl.public_booking_active !== 0,
      bookingConfirmationMode: cl.booking_confirmation_mode === 'manual_approval' ? 'manual_approval' : 'auto_confirm',
      publicBookingInstructions: cl.public_booking_instructions || '',
      reminderEnabled: cl.reminder_enabled !== 0,
      reminderHoursBefore: Number(cl.reminder_hours_before || 24),
      checkinPromptEnabled: cl.checkin_prompt_enabled !== 0,
      followupReminderEnabled: cl.followup_reminder_enabled !== 0,
    });
    setWaEditForm({
      mode: cl.wa_mode === 'live' ? 'live' : 'development',
      isEnabled: cl.wa_is_enabled !== 0,
      phoneNumberId: cl.wa_phone_number_id || '',
      businessAccountId: cl.wa_business_account_id || '',
      displayPhoneNumber: cl.wa_display_phone_number || '',
      accessToken: '',
      clearAccessToken: false,
      templateMap: { ...(overview?.defaultTemplates || {}) },
    });
  };

  const handleCreateClinic = async (e: React.FormEvent) => {
    e.preventDefault();
    setCreatingClinic(true);
    try {
      const res = await apiRequest<{ id: string; publicBookingId: string; publicBookingPath: string }>(
        '/api/superadmin/clinics',
        {
          method: 'POST',
          body: newClinicForm,
        }
      );
      setShowCreateClinic(false);
      setNewClinicForm({
        name: '',
        city: 'Ahmedabad',
        state: 'Gujarat',
        address: '',
        phone: '',
        defaultLanguage: 'en',
        bookingConfirmationMode: 'auto_confirm',
        publicBookingActive: true,
        publicBookingInstructions: '',
        reminderEnabled: true,
        reminderHoursBefore: 24,
        planCode: 'professional',
        ownerName: '',
        ownerEmail: '',
        ownerPassword: '',
        doctorQualifications: 'MBBS / MD',
        doctorSpecialization: 'General Consultation',
        createDefaultSchedule: true,
      });
      notify(`Clinic created with unique QR booking URL ${res.publicBookingPath}.`);
      const ov = await loadAll();
      const created = ov?.clinics?.find((c: any) => c.id === res.id);
      if (created) openClinicConfig(created, 'qr');
    } catch (err: any) {
      notify(err.message, true);
    } finally {
      setCreatingClinic(false);
    }
  };

  const handleSaveClinicConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedClinic) return;
    setSavingClinicConfig(true);
    try {
      await apiRequest(`/api/superadmin/clinics/${selectedClinic.id}`, {
        method: 'PATCH',
        body: clinicEditForm,
      });
      notify(`Saved QR & booking settings for ${clinicEditForm.name}.`);
      await loadAll();
    } catch (err: any) {
      notify(err.message, true);
    } finally {
      setSavingClinicConfig(false);
    }
  };

  const handleRegenerateBookingId = async () => {
    if (!selectedClinic) return;
    try {
      const res = await apiRequest<{ publicBookingId: string; publicBookingPath: string }>(
        `/api/superadmin/clinics/${selectedClinic.id}/booking-id/regenerate`,
        {
          method: 'POST',
          body: { confirmInvalidatePrevious: true },
        }
      );
      notify(`New QR booking URL generated (${res.publicBookingPath}). Previous QR codes are now retired.`);
      await loadAll();
    } catch (err: any) {
      notify(err.message, true);
    }
  };

  const handleSaveClinicWhatsApp = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedClinic) return;
    setSavingClinicConfig(true);
    try {
      const payload: Record<string, any> = {
        mode: waEditForm.mode,
        isEnabled: waEditForm.isEnabled,
        phoneNumberId: waEditForm.phoneNumberId.trim(),
        businessAccountId: waEditForm.businessAccountId.trim(),
        displayPhoneNumber: waEditForm.displayPhoneNumber.trim(),
        clearAccessToken: waEditForm.clearAccessToken,
        templateMap: waEditForm.templateMap,
      };
      if (waEditForm.accessToken.trim()) {
        payload.accessToken = waEditForm.accessToken.trim();
      }
      const res = await apiRequest<{ healthStatus: string }>(`/api/superadmin/clinics/${selectedClinic.id}/whatsapp`, {
        method: 'PUT',
        body: payload,
      });
      setWaEditForm((prev) => ({ ...prev, accessToken: '', clearAccessToken: false }));
      notify(`WhatsApp configuration saved for ${selectedClinic.name} (status: ${res.healthStatus}).`);
      await loadAll();
    } catch (err: any) {
      notify(err.message, true);
    } finally {
      setSavingClinicConfig(false);
    }
  };

  const handleToggleClinicStatus = async (clinicId: string, nextStatus: 'active' | 'suspended') => {
    try {
      await apiRequest(`/api/superadmin/clinics/${clinicId}/status`, {
        method: 'PATCH',
        body: { status: nextStatus, reason: nextStatus === 'suspended' ? 'Suspended by platform admin' : '' },
      });
      notify(`Clinic status updated to ${nextStatus}. Clinical data preserved.`);
      loadAll();
    } catch (err: any) {
      notify(err.message, true);
    }
  };

  const handleTestSupportAccess = async (clinicId: string) => {
    try {
      const res = await apiRequest<{ summary: any }>(`/api/superadmin/clinics/${clinicId}/support-view`);
      notify(
        `Authorized via active grant: ${res.summary.patient_count} patients, ${res.summary.appointment_count} appointments.`
      );
    } catch (err: any) {
      notify(err.message, true);
    }
  };

  const resolveWebhookFullUrl = () => {
    const raw = overview?.webhookUrl || '/api/webhooks/whatsapp';
    if (raw.startsWith('http://') || raw.startsWith('https://')) return raw;
    if (typeof window !== 'undefined') return `${window.location.origin}${raw}`;
    return raw;
  };

  return (
    <div className="min-h-screen bg-stone-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100">
      <header className="no-print h-16 px-6 bg-white dark:bg-slate-900 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-4">
        <div className="flex items-center gap-5 min-w-0">
          <div className="flex items-center gap-2.5 shrink-0">
            <UpcharDeskLogo variant="horizontal" className="hidden sm:block h-9 w-auto" />
            <UpcharDeskLogo variant="icon" className="block sm:hidden h-8 w-8" />
            <span className="hidden lg:inline text-xs font-medium text-slate-400 border-l border-slate-200 dark:border-slate-700 pl-2.5 whitespace-nowrap">
              Platform Control
            </span>
          </div>
          <nav className="flex items-center gap-5 text-sm overflow-x-auto">
            {[
              ['overview', 'Tenants, QR & WhatsApp'],
              ['plans', 'Plans & Entitlements'],
              ['audit', 'Audit & Delivery'],
            ].map(([id, label]) => (
              <button
                key={id}
                type="button"
                onClick={() => setTab(id as any)}
                className={`whitespace-nowrap ${tab === id ? 'font-semibold text-emerald-800 dark:text-emerald-400' : 'text-slate-500 hover:text-slate-900 dark:hover:text-white'}`}
              >
                {label}
              </button>
            ))}
          </nav>
        </div>

        <div className="flex items-center gap-3 shrink-0">
          <div className="hidden md:inline-flex p-0.5 bg-slate-100 dark:bg-slate-800 rounded-md text-xs" role="group" aria-label="Theme mode">
            {(['light', 'dark', 'system'] as const).map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => setTheme(m)}
                className={`px-2 py-1 rounded capitalize ${theme === m ? 'bg-white dark:bg-slate-700 font-semibold' : ''}`}
              >
                {m[0].toUpperCase()}
              </button>
            ))}
          </div>
          <button type="button" onClick={onLogout} className="inline-flex items-center gap-1.5 text-xs text-slate-600 dark:text-slate-300 hover:text-red-600 whitespace-nowrap">
            <LogOut className="w-4 h-4" />
            <span className="hidden sm:inline">{session.user.email} · </span>
            {t.nav.signOut}
          </button>
        </div>
      </header>

      <main className="max-w-7xl mx-auto px-6 py-8 space-y-6">
        <div className="no-print flex flex-wrap items-center justify-between gap-4">
          <div>
            <h1 className="text-2xl font-display font-bold">{t.superAdmin.title}</h1>
            <p className="text-xs text-slate-500 mt-1">{t.superAdmin.privacyGuardNote}</p>
          </div>
          {tab === 'overview' && (
            <button
              type="button"
              onClick={() => setShowCreateClinic((prev) => !prev)}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-lg bg-[#0B2C66] hover:bg-[#082252] text-white whitespace-nowrap"
            >
              <Plus className="w-4 h-4" />
              Create New Clinic &amp; QR Code
            </button>
          )}
        </div>

        {feedback && (
          <div className={`no-print px-4 py-3 rounded-lg border text-sm ${feedback.isError ? 'border-red-300 bg-red-50 dark:bg-red-950/40 text-red-800 dark:text-red-300' : 'border-emerald-300 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-900 dark:text-emerald-300'}`}>
            {feedback.msg}
          </div>
        )}

        {tab === 'overview' && overview && (
          <>
            <div className="no-print grid grid-cols-2 md:grid-cols-6 gap-4">
              {[
                [t.superAdmin.totalClinics, overview.metrics.totalClinics],
                [t.superAdmin.activeClinics, overview.metrics.activeClinics],
                [t.superAdmin.suspendedClinics, overview.metrics.suspendedClinics],
                [t.superAdmin.totalUsers, overview.metrics.totalUsers],
                [t.superAdmin.totalDoctors, overview.metrics.totalDoctors],
                [t.superAdmin.failedNotifications, overview.metrics.failedNotifications],
              ].map(([label, val]) => (
                <div key={String(label)} className="p-4 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl">
                  <p className="text-xs text-slate-500">{label}</p>
                  <p className="mt-1.5 font-mono-num text-2xl font-bold">{val}</p>
                </div>
              ))}
            </div>

            {/* CREATE CLINIC FORM */}
            {showCreateClinic && (
              <form
                onSubmit={handleCreateClinic}
                className="no-print bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-5"
              >
                <div className="flex items-center justify-between gap-2 pb-3 border-b border-slate-200 dark:border-slate-800">
                  <div>
                    <h2 className="text-base font-display font-bold">Provision New Clinic Tenant</h2>
                    <p className="text-xs text-slate-500 mt-0.5">
                      Automatically generates an isolated public QR booking URL (`/book/:publicId`), primary doctor account, and default consultation slots.
                    </p>
                  </div>
                  <button type="button" onClick={() => setShowCreateClinic(false)} className="p-1 text-slate-400 hover:text-slate-700">
                    <X className="w-4 h-4" />
                  </button>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-3 gap-4 text-xs">
                  <div>
                    <label className="block font-medium mb-1">Clinic Display Name *</label>
                    <input required value={newClinicForm.name} onChange={(e) => setNewClinicForm({ ...newClinicForm, name: e.target.value })} placeholder="e.g. Dhanvantari Ayurveda Clinic" className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950" />
                  </div>
                  <div>
                    <label className="block font-medium mb-1">Clinic Phone *</label>
                    <input required value={newClinicForm.phone} onChange={(e) => setNewClinicForm({ ...newClinicForm, phone: e.target.value })} placeholder="10-digit mobile" className="w-full px-3 py-2 font-mono-num rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950" />
                  </div>
                  <div>
                    <label className="block font-medium mb-1">City *</label>
                    <input required value={newClinicForm.city} onChange={(e) => setNewClinicForm({ ...newClinicForm, city: e.target.value })} className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950" />
                  </div>
                  <div className="md:col-span-2">
                    <label className="block font-medium mb-1">Clinic Full Address *</label>
                    <input required value={newClinicForm.address} onChange={(e) => setNewClinicForm({ ...newClinicForm, address: e.target.value })} placeholder="Shop / Complex, Road, Landmark" className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950" />
                  </div>
                  <div>
                    <label className="block font-medium mb-1">State</label>
                    <input value={newClinicForm.state} onChange={(e) => setNewClinicForm({ ...newClinicForm, state: e.target.value })} className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950" />
                  </div>

                  <div>
                    <label className="block font-medium mb-1">Primary Doctor / Owner Name *</label>
                    <input required value={newClinicForm.ownerName} onChange={(e) => setNewClinicForm({ ...newClinicForm, ownerName: e.target.value })} placeholder="Dr. Rajesh Mehta" className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950" />
                  </div>
                  <div>
                    <label className="block font-medium mb-1">Owner Login Email *</label>
                    <input required type="email" value={newClinicForm.ownerEmail} onChange={(e) => setNewClinicForm({ ...newClinicForm, ownerEmail: e.target.value })} placeholder="doctor@clinic.in" className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950" />
                  </div>
                  <div>
                    <label className="block font-medium mb-1">Initial Password (min 8 chars) *</label>
                    <input required type="password" minLength={8} value={newClinicForm.ownerPassword} onChange={(e) => setNewClinicForm({ ...newClinicForm, ownerPassword: e.target.value })} className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950" />
                  </div>

                  <div>
                    <label className="block font-medium mb-1">QR Booking Confirmation Mode</label>
                    <select value={newClinicForm.bookingConfirmationMode} onChange={(e) => setNewClinicForm({ ...newClinicForm, bookingConfirmationMode: e.target.value as any })} className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950">
                      <option value="auto_confirm">Auto-Confirm Available Slots</option>
                      <option value="manual_approval">Pending Clinic Approval</option>
                    </select>
                  </div>
                  <div>
                    <label className="block font-medium mb-1">Default Language</label>
                    <select value={newClinicForm.defaultLanguage} onChange={(e) => setNewClinicForm({ ...newClinicForm, defaultLanguage: e.target.value as any })} className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950">
                      <option value="en">English</option>
                      <option value="gu">ગુજરાતી (Gujarati)</option>
                    </select>
                  </div>
                  <div>
                    <label className="block font-medium mb-1">Reminder Lead Time (Hours Before)</label>
                    <input type="number" min={1} max={168} value={newClinicForm.reminderHoursBefore} onChange={(e) => setNewClinicForm({ ...newClinicForm, reminderHoursBefore: Number(e.target.value) || 24 })} className="w-full px-3 py-2 font-mono-num rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950" />
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-6 text-xs">
                  <label className="flex items-center gap-2">
                    <input type="checkbox" checked={newClinicForm.publicBookingActive} onChange={(e) => setNewClinicForm({ ...newClinicForm, publicBookingActive: e.target.checked })} />
                    <span>Enable Public QR Booking immediately</span>
                  </label>
                  <label className="flex items-center gap-2">
                    <input type="checkbox" checked={newClinicForm.createDefaultSchedule} onChange={(e) => setNewClinicForm({ ...newClinicForm, createDefaultSchedule: e.target.checked })} />
                    <span>Seed Mon–Sat default OPD timings (09:30–13:00, 16:30–19:30)</span>
                  </label>
                </div>

                <div className="flex items-center gap-2">
                  <button
                    type="submit"
                    disabled={creatingClinic}
                    className="px-5 py-2 text-xs font-semibold rounded-lg bg-[#0B2C66] hover:bg-[#082252] text-white disabled:opacity-50"
                  >
                    {creatingClinic ? 'Provisioning Clinic...' : 'Create Clinic & Generate QR'}
                  </button>
                  <button type="button" onClick={() => setShowCreateClinic(false)} className="px-4 py-2 text-xs rounded-lg border border-slate-300 dark:border-slate-700">
                    Cancel
                  </button>
                </div>
              </form>
            )}

            {/* SELECTED CLINIC QR & WHATSAPP CONFIG PANEL */}
            {selectedClinic && (
              <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-6">
                <div className="no-print flex flex-wrap items-center justify-between gap-4 pb-4 border-b border-slate-200 dark:border-slate-800">
                  <div>
                    <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                      Clinic Configuration · Isolated Tenant
                    </p>
                    <h2 className="text-lg font-display font-bold">{selectedClinic.name}</h2>
                  </div>
                  <div className="flex items-center gap-2">
                    <div className="inline-flex p-1 bg-slate-100 dark:bg-slate-800 rounded-lg text-xs">
                      <button
                        type="button"
                        onClick={() => setConfigTab('qr')}
                        className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md font-semibold ${configTab === 'qr' ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-white' : 'text-slate-600 dark:text-slate-400'}`}
                      >
                        <QrCode className="w-3.5 h-3.5" />
                        QR Code &amp; Booking
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfigTab('whatsapp')}
                        className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md font-semibold ${configTab === 'whatsapp' ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-white' : 'text-slate-600 dark:text-slate-400'}`}
                      >
                        <MessageSquare className="w-3.5 h-3.5" />
                        WhatsApp Cloud API
                      </button>
                    </div>
                    <button
                      type="button"
                      onClick={() => setSelectedClinicId(null)}
                      className="p-2 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800"
                      aria-label="Close clinic configuration"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>
                </div>

                {configTab === 'qr' && (
                  <div className="space-y-6">
                    <ClinicQrCodeCard
                      clinicName={selectedClinic.name}
                      clinicCode={selectedClinic.clinic_code}
                      publicBookingId={selectedClinic.public_booking_id}
                      publicBookingActive={selectedClinic.public_booking_active !== 0}
                      bookingConfirmationMode={selectedClinic.booking_confirmation_mode}
                      clinicCity={[selectedClinic.city, selectedClinic.state].filter(Boolean).join(', ')}
                      clinicAddress={selectedClinic.address}
                      clinicPhone={selectedClinic.phone}
                      logoUrl={selectedClinic.logo_url}
                      primaryColor={selectedClinic.primary_color || '#0B2C66'}
                      onRegenerate={handleRegenerateBookingId}
                      compact
                    />

                    <form onSubmit={handleSaveClinicConfig} className="no-print space-y-4 pt-2 border-t border-slate-200 dark:border-slate-800">
                      <h3 className="text-sm font-semibold">Clinic Details, Booking Mode &amp; Reminder Preferences</h3>
                      <div className="grid grid-cols-1 md:grid-cols-3 gap-4 text-xs">
                        <div>
                          <label className="block font-medium mb-1">Display Name</label>
                          <input required value={clinicEditForm.name} onChange={(e) => setClinicEditForm({ ...clinicEditForm, name: e.target.value })} className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950" />
                        </div>
                        <div>
                          <label className="block font-medium mb-1">Clinic Contact Phone</label>
                          <input value={clinicEditForm.phone} onChange={(e) => setClinicEditForm({ ...clinicEditForm, phone: e.target.value })} className="w-full px-3 py-2 font-mono-num rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950" />
                        </div>
                        <div>
                          <label className="block font-medium mb-1">Default Language</label>
                          <select value={clinicEditForm.defaultLanguage} onChange={(e) => setClinicEditForm({ ...clinicEditForm, defaultLanguage: e.target.value as any })} className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950">
                            <option value="en">English</option>
                            <option value="gu">ગુજરાતી (Gujarati)</option>
                          </select>
                        </div>
                        <div className="md:col-span-2">
                          <label className="block font-medium mb-1">Address</label>
                          <input value={clinicEditForm.address} onChange={(e) => setClinicEditForm({ ...clinicEditForm, address: e.target.value })} className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950" />
                        </div>
                        <div>
                          <label className="block font-medium mb-1">City</label>
                          <input value={clinicEditForm.city} onChange={(e) => setClinicEditForm({ ...clinicEditForm, city: e.target.value })} className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950" />
                        </div>
                        <div>
                          <label className="block font-medium mb-1">Booking Confirmation Mode</label>
                          <select value={clinicEditForm.bookingConfirmationMode} onChange={(e) => setClinicEditForm({ ...clinicEditForm, bookingConfirmationMode: e.target.value as any })} className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950">
                            <option value="auto_confirm">Auto-Confirm Available Slots</option>
                            <option value="manual_approval">Pending Clinic Approval (Manual Review)</option>
                          </select>
                        </div>
                        <div>
                          <label className="block font-medium mb-1">Reminder Hours Before Visit</label>
                          <input type="number" min={1} max={168} value={clinicEditForm.reminderHoursBefore} onChange={(e) => setClinicEditForm({ ...clinicEditForm, reminderHoursBefore: Number(e.target.value) || 24 })} className="w-full px-3 py-2 font-mono-num rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950" />
                        </div>
                        <div>
                          <label className="block font-medium mb-1">Logo URL (Optional)</label>
                          <input value={clinicEditForm.logoUrl} onChange={(e) => setClinicEditForm({ ...clinicEditForm, logoUrl: e.target.value })} placeholder="https://... or uploaded in clinic settings" className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950" />
                        </div>
                        <div className="md:col-span-3">
                          <label className="block font-medium mb-1">Public Booking Instructions (shown on patient QR page)</label>
                          <input value={clinicEditForm.publicBookingInstructions} onChange={(e) => setClinicEditForm({ ...clinicEditForm, publicBookingInstructions: e.target.value })} placeholder="e.g. Please arrive 10 minutes before your slot and carry past prescriptions." className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950" />
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-6 text-xs">
                        <label className="flex items-center gap-2">
                          <input type="checkbox" checked={clinicEditForm.publicBookingActive} onChange={(e) => setClinicEditForm({ ...clinicEditForm, publicBookingActive: e.target.checked })} />
                          <span>Public QR Booking Enabled</span>
                        </label>
                        <label className="flex items-center gap-2">
                          <input type="checkbox" checked={clinicEditForm.reminderEnabled} onChange={(e) => setClinicEditForm({ ...clinicEditForm, reminderEnabled: e.target.checked })} />
                          <span>Automatic Appointment Reminders</span>
                        </label>
                        <label className="flex items-center gap-2">
                          <input type="checkbox" checked={clinicEditForm.checkinPromptEnabled} onChange={(e) => setClinicEditForm({ ...clinicEditForm, checkinPromptEnabled: e.target.checked })} />
                          <span>Arrival Check-In WhatsApp Prompts</span>
                        </label>
                        <label className="flex items-center gap-2">
                          <input type="checkbox" checked={clinicEditForm.followupReminderEnabled} onChange={(e) => setClinicEditForm({ ...clinicEditForm, followupReminderEnabled: e.target.checked })} />
                          <span>Follow-Up Reminders</span>
                        </label>
                      </div>

                      <button
                        type="submit"
                        disabled={savingClinicConfig}
                        className="px-5 py-2 text-xs font-semibold rounded-lg bg-[#0B2C66] hover:bg-[#082252] text-white disabled:opacity-50"
                      >
                        {savingClinicConfig ? 'Saving...' : 'Save Clinic QR & Reminder Settings'}
                      </button>
                    </form>
                  </div>
                )}

                {configTab === 'whatsapp' && (
                  <form onSubmit={handleSaveClinicWhatsApp} className="no-print space-y-5 text-xs">
                    <div className="p-4 rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 space-y-2">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <ShieldCheck className="w-4 h-4 text-emerald-700 dark:text-emerald-400" />
                          <span className="font-semibold">
                            Per-Clinic Meta WhatsApp Cloud API Status:{' '}
                            <span className="font-mono-num">
                              {selectedClinic.wa_health_status || 'not_connected'}
                            </span>
                          </span>
                        </div>
                        <span className="text-[11px] text-slate-500">
                          {selectedClinic.wa_has_token ? 'Encrypted Access Token Stored' : 'No Access Token Configured'}
                        </span>
                      </div>
                      {selectedClinic.wa_last_error && (
                        <p className="text-red-600 dark:text-red-400 font-mono-num">
                          Last Error: {selectedClinic.wa_last_error}
                        </p>
                      )}
                      <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-200 dark:border-slate-800">
                        <span className="text-slate-500">
                          Shared Webhook Callback URL:{' '}
                          <strong className="font-mono-num text-slate-800 dark:text-slate-200">{resolveWebhookFullUrl()}</strong>
                        </span>
                        <button
                          type="button"
                          onClick={() => {
                            navigator.clipboard?.writeText(resolveWebhookFullUrl()).catch(() => {});
                            setCopiedWebhook(true);
                            window.setTimeout(() => setCopiedWebhook(false), 2000);
                          }}
                          className="inline-flex items-center gap-1 text-[#0B2C66] dark:text-sky-400 font-medium hover:underline"
                        >
                          {copiedWebhook ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                          {copiedWebhook ? 'Copied' : 'Copy Webhook URL'}
                        </button>
                      </div>
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                      <div>
                        <label className="block font-medium mb-1">Integration Mode</label>
                        <select value={waEditForm.mode} onChange={(e) => setWaEditForm({ ...waEditForm, mode: e.target.value as any })} className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950">
                          <option value="development">Development Mode (Honest dev log — never fakes live delivery)</option>
                          <option value="live">Live Meta WhatsApp Business Cloud API</option>
                        </select>
                      </div>
                      <div className="flex items-end pb-2">
                        <label className="flex items-center gap-2">
                          <input type="checkbox" checked={waEditForm.isEnabled} onChange={(e) => setWaEditForm({ ...waEditForm, isEnabled: e.target.checked })} />
                          <span className="font-medium">WhatsApp Messaging Enabled for this Clinic</span>
                        </label>
                      </div>

                      <div>
                        <label className="block font-medium mb-1">Meta Phone Number ID (Unique per Clinic)</label>
                        <input value={waEditForm.phoneNumberId} onChange={(e) => setWaEditForm({ ...waEditForm, phoneNumberId: e.target.value })} placeholder="e.g. 345678901234567" className="w-full px-3 py-2 font-mono-num rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950" />
                      </div>
                      <div>
                        <label className="block font-medium mb-1">WhatsApp Business Account (WABA) ID</label>
                        <input value={waEditForm.businessAccountId} onChange={(e) => setWaEditForm({ ...waEditForm, businessAccountId: e.target.value })} placeholder="e.g. 987654321098765" className="w-full px-3 py-2 font-mono-num rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950" />
                      </div>
                      <div>
                        <label className="block font-medium mb-1">Display WhatsApp Number</label>
                        <input value={waEditForm.displayPhoneNumber} onChange={(e) => setWaEditForm({ ...waEditForm, displayPhoneNumber: e.target.value })} placeholder="+91 98250 10001" className="w-full px-3 py-2 font-mono-num rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950" />
                      </div>
                      <div>
                        <label className="block font-medium mb-1">
                          System User Access Token (AES-256-GCM Encrypted at Rest)
                        </label>
                        <input
                          type="password"
                          autoComplete="new-password"
                          value={waEditForm.accessToken}
                          onChange={(e) => setWaEditForm({ ...waEditForm, accessToken: e.target.value, clearAccessToken: false })}
                          placeholder={selectedClinic.wa_has_token ? 'Leave blank to keep stored encrypted token' : 'Paste Meta permanent system user token'}
                          className="w-full px-3 py-2 font-mono-num rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                        />
                        {selectedClinic.wa_has_token ? (
                          <label className="flex items-center gap-1.5 mt-1.5 text-[11px] text-amber-700 dark:text-amber-400">
                            <input type="checkbox" checked={waEditForm.clearAccessToken} onChange={(e) => setWaEditForm({ ...waEditForm, clearAccessToken: e.target.checked })} />
                            <span>Clear stored access token on save</span>
                          </label>
                        ) : null}
                      </div>
                    </div>

                    <div className="pt-2 border-t border-slate-200 dark:border-slate-800 space-y-2">
                      <p className="font-semibold">Approved Meta Template Names (Utility Category)</p>
                      <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
                        {Object.entries(overview?.defaultTemplates || {}).map(([key, defName]) => (
                          <div key={key}>
                            <label className="block text-[11px] text-slate-500 mb-1">{key.replace(/_/g, ' ')}</label>
                            <input
                              value={waEditForm.templateMap[key] ?? String(defName)}
                              onChange={(e) =>
                                setWaEditForm({
                                  ...waEditForm,
                                  templateMap: { ...waEditForm.templateMap, [key]: e.target.value },
                                })
                              }
                              className="w-full px-2.5 py-1.5 font-mono-num rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                            />
                          </div>
                        ))}
                      </div>
                    </div>

                    <div className="flex items-center gap-3">
                      <button
                        type="submit"
                        disabled={savingClinicConfig}
                        className="px-5 py-2 text-xs font-semibold rounded-lg bg-[#0B2C66] hover:bg-[#082252] text-white disabled:opacity-50"
                      >
                        {savingClinicConfig ? 'Saving...' : 'Save Per-Clinic WhatsApp Config'}
                      </button>
                      <span className="text-[11px] text-slate-500">
                        Tokens are encrypted server-side and are never returned to the browser.
                      </span>
                    </div>
                  </form>
                )}
              </div>
            )}

            <DataTable
              title="Registered Clinic Tenants"
              subtitle="Multi-tenant clinics provisioned on UpcharDesk with isolated QR booking URLs & WhatsApp numbers"
              exportFileName="upchardesk-clinic-tenants"
              data={overview.clinics ?? []}
              getRowKey={(cl) => cl.id}
              searchPlaceholder="Search clinic name, city, public booking ID, WhatsApp status, plan, or status..."
              emptyMessage="No clinic tenants found."
              branding={platformBranding}
              columns={[
                {
                  key: 'name',
                  header: 'Clinic',
                  exportValue: (cl) => `${cl.name} (/book/${cl.public_booking_id || cl.slug})`,
                  render: (cl) => (
                    <div>
                      <p className="font-semibold">{cl.name}</p>
                      <p className="text-xs text-slate-500 font-mono-num">
                        /book/{cl.public_booking_id || 'pending'}
                      </p>
                    </div>
                  ),
                },
                {
                  key: 'city',
                  header: 'Location',
                  exportValue: (cl) => `${cl.city || ''}${cl.state ? `, ${cl.state}` : ''}`,
                  render: (cl) => (
                    <span className="text-xs text-slate-600 dark:text-slate-300">
                      {cl.city}{cl.state ? `, ${cl.state}` : ''}
                    </span>
                  ),
                },
                {
                  key: 'public_booking_active',
                  header: 'QR Booking',
                  exportValue: (cl) =>
                    `${cl.public_booking_active !== 0 ? 'Active' : 'Paused'} (${cl.booking_confirmation_mode || 'auto_confirm'})`,
                  render: (cl) => (
                    <div className="text-xs">
                      <p className={`font-medium ${cl.public_booking_active !== 0 ? 'text-emerald-700 dark:text-emerald-400' : 'text-amber-600'}`}>
                        {cl.public_booking_active !== 0 ? 'Active' : 'Paused'}
                      </p>
                      <p className="text-[11px] text-slate-500">
                        {cl.booking_confirmation_mode === 'manual_approval' ? 'Manual Approval' : 'Auto-Confirm'}
                      </p>
                    </div>
                  ),
                },
                {
                  key: 'wa_health_status',
                  header: 'WhatsApp API',
                  exportValue: (cl) =>
                    `${cl.wa_health_status || 'not_configured'} (${cl.wa_mode || 'development'})${cl.wa_display_phone_number ? ` ${cl.wa_display_phone_number}` : ''}`,
                  render: (cl) => (
                    <div className="text-xs">
                      <p
                        className={`font-medium ${
                          cl.wa_health_status === 'healthy' && cl.wa_mode === 'live'
                            ? 'text-emerald-700 dark:text-emerald-400'
                            : cl.wa_health_status === 'error'
                              ? 'text-red-600 dark:text-red-400'
                              : cl.wa_mode === 'development' && cl.wa_is_enabled === 1
                                ? 'text-sky-700 dark:text-sky-400'
                                : 'text-slate-500'
                        }`}
                      >
                        {cl.wa_health_status === 'healthy' && cl.wa_mode === 'live'
                          ? 'Live Connected'
                          : cl.wa_health_status === 'error'
                            ? 'API Error'
                            : cl.wa_mode === 'development' && cl.wa_is_enabled === 1
                              ? 'Dev Mode'
                              : cl.wa_health_status || 'Not Connected'}
                      </p>
                      {cl.wa_display_phone_number && (
                        <p className="text-[11px] font-mono-num text-slate-500">{cl.wa_display_phone_number}</p>
                      )}
                    </div>
                  ),
                },
                {
                  key: 'doctor_count',
                  header: 'Doctors / Staff',
                  sortValue: (cl) => Number(cl.doctor_count || 0),
                  exportValue: (cl) => `${cl.doctor_count} doctors / ${cl.staff_count} staff`,
                  render: (cl) => (
                    <span className="font-mono-num text-xs">
                      {cl.doctor_count} / {cl.staff_count}
                    </span>
                  ),
                },
                {
                  key: 'status',
                  header: 'Tenant Status',
                  exportValue: (cl) => cl.status,
                  render: (cl) => (
                    <span className={`text-xs font-medium ${cl.status === 'active' ? 'text-emerald-700 dark:text-emerald-400' : 'text-red-600'}`}>
                      {cl.status}
                    </span>
                  ),
                },
                {
                  key: 'actions',
                  header: 'Admin Actions',
                  isAction: true,
                  align: 'right',
                  render: (cl) => (
                    <div className="space-x-3 whitespace-nowrap text-xs">
                      <button
                        type="button"
                        onClick={() => openClinicConfig(cl, 'qr')}
                        className="text-[#0B2C66] dark:text-sky-400 font-semibold hover:underline"
                      >
                        QR &amp; Settings
                      </button>
                      <button
                        type="button"
                        onClick={() => openClinicConfig(cl, 'whatsapp')}
                        className="text-emerald-700 dark:text-emerald-400 font-semibold hover:underline"
                      >
                        WhatsApp
                      </button>
                      <button type="button" onClick={() => handleTestSupportAccess(cl.id)} className="text-slate-600 dark:text-slate-300 hover:underline">
                        Support Check
                      </button>
                      {cl.status === 'active' ? (
                        <button type="button" onClick={() => handleToggleClinicStatus(cl.id, 'suspended')} className="text-red-600 font-medium hover:underline">
                          {t.superAdmin.suspend}
                        </button>
                      ) : (
                        <button type="button" onClick={() => handleToggleClinicStatus(cl.id, 'active')} className="text-emerald-700 dark:text-emerald-400 font-medium hover:underline">
                          {t.superAdmin.reactivate}
                        </button>
                      )}
                    </div>
                  ),
                },
              ]}
            />

            <div className="no-print grid grid-cols-1 md:grid-cols-2 gap-6">
              <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-3">
                <div className="flex items-center gap-2">
                  <ShieldAlert className="w-4 h-4 text-amber-600" />
                  <h3 className="text-sm font-semibold">Cloudflare Free-Tier Operational Quotas</h3>
                </div>
                <p className="text-xs text-slate-600 dark:text-slate-400">{overview.freeTierNotice.d1FreeLimitNote}</p>
                <p className="text-xs text-slate-600 dark:text-slate-400">{overview.freeTierNotice.cronLimitNote}</p>
              </div>

              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  await apiRequest('/api/superadmin/announcements', {
                    method: 'POST',
                    body: { title: annTitle, body: annBody, severity: 'info' },
                  });
                  setAnnTitle('');
                  setAnnBody('');
                  notify('Platform announcement published.');
                }}
                className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-3"
              >
                <h3 className="text-sm font-semibold">Publish Platform Announcement</h3>
                <input required value={annTitle} onChange={(e) => setAnnTitle(e.target.value)} placeholder="Announcement title" className="w-full px-3 py-2 text-xs rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950" />
                <textarea required rows={2} value={annBody} onChange={(e) => setAnnBody(e.target.value)} placeholder="Announcement details..." className="w-full px-3 py-2 text-xs rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950" />
                <button type="submit" className="px-4 py-2 text-xs font-semibold rounded-lg bg-emerald-800 text-white">
                  Publish Announcement
                </button>
              </form>
            </div>
          </>
        )}

        {tab === 'plans' && (
          <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
            {plans.map((plan) => (
              <form
                key={plan.id}
                onSubmit={async (e) => {
                  e.preventDefault();
                  const fd = new FormData(e.currentTarget);
                  await apiRequest(`/api/superadmin/plans/${plan.id}`, {
                    method: 'PATCH',
                    body: {
                      priceMonthly: Number(fd.get('priceMonthly')),
                      priceYearly: Number(fd.get('priceYearly')),
                      trialDays: Number(fd.get('trialDays')),
                    },
                  });
                  notify(`Updated ${plan.name} plan pricing in D1.`);
                  loadAll();
                }}
                className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-4"
              >
                <div className="flex items-center gap-2">
                  <CreditCard className="w-4 h-4 text-emerald-700" />
                  <h3 className="font-display font-bold">{plan.name}</h3>
                </div>
                <div className="space-y-3 text-xs">
                  <div>
                    <label className="block text-slate-500 mb-1">Monthly Price ({plan.currency})</label>
                    <input type="number" name="priceMonthly" defaultValue={plan.price_monthly} className="w-full px-3 py-2 font-mono-num rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950" />
                  </div>
                  <div>
                    <label className="block text-slate-500 mb-1">Yearly Price ({plan.currency})</label>
                    <input type="number" name="priceYearly" defaultValue={plan.price_yearly} className="w-full px-3 py-2 font-mono-num rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950" />
                  </div>
                  <div>
                    <label className="block text-slate-500 mb-1">Trial Days</label>
                    <input type="number" name="trialDays" defaultValue={plan.trial_days} className="w-full px-3 py-2 font-mono-num rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950" />
                  </div>
                </div>
                <button type="submit" className="w-full py-2 text-xs font-semibold rounded-lg bg-slate-900 dark:bg-emerald-700 text-white">
                  Save Plan Pricing
                </button>
              </form>
            ))}
          </div>
        )}

        {tab === 'audit' && auditData && (
          <DataTable
            title="Platform-Wide Security & Administrative Audit Logs"
            subtitle="Immutable trail of tenant lifecycle and platform security events"
            exportFileName="upchardesk-platform-audit-logs"
            data={auditData.logs ?? []}
            getRowKey={(l) => l.id}
            searchPlaceholder="Search timestamp, clinic, actor, action, or outcome..."
            emptyMessage="No platform audit events recorded yet."
            branding={platformBranding}
            compact
            columns={[
              {
                key: 'created_at',
                header: 'Timestamp',
                exportValue: (l) => String(l.created_at || '').slice(0, 19).replace('T', ' '),
                render: (l) => (
                  <span className="font-mono-num text-xs text-slate-500">
                    {String(l.created_at || '').slice(0, 19).replace('T', ' ')}
                  </span>
                ),
              },
              {
                key: 'clinic_name',
                header: 'Clinic',
                exportValue: (l) => l.clinic_name || 'Platform',
                render: (l) => <span className="text-xs font-medium">{l.clinic_name || 'Platform'}</span>,
              },
              {
                key: 'actor',
                header: 'Actor',
                exportValue: (l) => l.actor_email || l.actor_role || 'System',
                render: (l) => <span className="text-xs">{l.actor_email || l.actor_role || 'System'}</span>,
              },
              {
                key: 'action',
                header: 'Action',
                exportValue: (l) => l.action,
                render: (l) => <span className="font-mono-num text-xs">{l.action}</span>,
              },
              {
                key: 'outcome',
                header: 'Outcome',
                align: 'right',
                exportValue: (l) => l.outcome,
                render: (l) => (
                  <span className={`text-xs font-medium ${l.outcome === 'denied' ? 'text-red-600' : 'text-emerald-700 dark:text-emerald-400'}`}>
                    {l.outcome}
                  </span>
                ),
              },
            ]}
          />
        )}
      </main>
    </div>
  );
};
