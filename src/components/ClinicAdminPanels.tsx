import React, { useEffect, useState } from 'react';
import { BarChart, Bar, XAxis, YAxis, Tooltip, ResponsiveContainer, CartesianGrid } from 'recharts';
import {
  Check,
  Download,
  Image as ImageIcon,
  Moon,
  Palette,
  Pencil,
  Plus,
  Printer,
  RotateCcw,
  Shield,
  Sun,
  Upload,
  X,
} from 'lucide-react';
import { apiRequest } from '../lib/api.ts';
import type { Language } from '../i18n/translations.ts';
import { formatCurrencyInr } from '../i18n/translations.ts';
import { downloadClinicReportPdf } from '../lib/pdf.ts';
import type { ClinicPrintBranding } from '../lib/pdf.ts';
import {
  CLINIC_THEME_PRESETS,
  DEFAULT_CLINIC_THEME,
  applyClinicThemeVars,
  getContrastTextColor,
  parseClinicThemeConfig,
} from '../lib/clinicTheme.ts';
import type { ClinicThemeConfig, PaletteColors } from '../lib/clinicTheme.ts';
import { formatTenDigitPhone, toCanonicalIndianPhone } from '../lib/phone.ts';
import { formatTime12h, formatTimeRange12h } from '../lib/time.ts';
import {
  DATE_FORMAT_OPTIONS,
  formatDate,
  formatDateTime,
  getTodayIsoLocal,
  normalizeDateFormat,
} from '../lib/date.ts';
import type { DateFormatOption } from '../lib/date.ts';
import { UpcharDeskLogo, UpcharDeskPrintLogo } from './UpcharDeskLogo.tsx';
import { LogoCropperModal } from './LogoCropperModal.tsx';
import { DataTable } from './DataTable.tsx';
import { ClinicQrCodeCard } from './ClinicQrCodeCard.tsx';
import { IndianPhoneInput } from './IndianPhoneInput.tsx';
import { DateInput } from './DateInput.tsx';

interface AdminProps {
  section: 'staff' | 'reports' | 'settings' | 'billing' | 'audit';
  clinicName?: string;
  clinic?: Record<string, any>;
  resolvedTheme?: 'light' | 'dark';
  branding?: ClinicPrintBranding;
  dateFormat?: DateFormatOption;
  lang: Language;
  permissions: string[];
  onFeedback: (msg: string, isError?: boolean) => void;
  onRefreshSession: () => Promise<void>;
}

const PALETTE_FIELDS: Array<{ key: keyof PaletteColors; label: string; hint: string }> = [
  { key: 'primary', label: 'Primary Brand', hint: 'Buttons, active nav, report & PDF headers' },
  { key: 'secondary', label: 'Secondary Accent', hint: 'Supporting highlights & links' },
  { key: 'accent', label: 'Clinical Accent', hint: 'Alerts, indicators & emphasis' },
  { key: 'surface', label: 'Workspace Background', hint: 'Main application page canvas' },
  { key: 'card', label: 'Card & Panel Surface', hint: 'Tables, modals & forms' },
  { key: 'sidebar', label: 'Sidebar Surface', hint: 'Left navigation panel' },
  { key: 'text', label: 'Primary Text', hint: 'Main body & headings' },
];

export const ClinicAdminPanels: React.FC<AdminProps> = ({
  section,
  clinicName,
  clinic,
  resolvedTheme = 'light',
  branding,
  dateFormat,
  lang,
  permissions,
  onFeedback,
  onRefreshSession,
}) => {
  const effectiveDateFormat: DateFormatOption = dateFormat ?? normalizeDateFormat(clinic?.date_format);
  // Staff
  const [staff, setStaff] = useState<any[]>([]);
  const [showAddStaff, setShowAddStaff] = useState(false);
  const [staffForm, setStaffForm] = useState({
    fullName: '',
    email: '',
    phone: '',
    password: '',
    roleCode: 'doctor' as 'doctor' | 'receptionist' | 'clinic_admin',
    qualifications: 'MBBS',
    registrationNumber: '',
    specialization: 'General Medicine',
    consultationFeeInr: 400,
    slotDurationMinutes: 20,
  });
  const [editingStaff, setEditingStaff] = useState<any | null>(null);
  const [savingStaffEdit, setSavingStaffEdit] = useState(false);
  const [editStaffForm, setEditStaffForm] = useState({
    fullName: '',
    email: '',
    phone: '',
    password: '',
    roleCode: 'doctor' as 'clinic_owner' | 'doctor' | 'receptionist' | 'clinic_admin',
    status: 'active' as 'active' | 'suspended',
    enableDoctorProfile: false,
    qualifications: '',
    registrationNumber: '',
    specialization: '',
    consultationFeeInr: 400,
    slotDurationMinutes: 20,
  });

  // Reports & Doctor Daily Consultations (Unrestricted date range — no 3/6-month cap)
  const [report, setReport] = useState<any>(null);
  const [docReport, setDocReport] = useState<any>(null);
  const [reportDoctorId, setReportDoctorId] = useState<string>('');
  const [reportStatus, setReportStatus] = useState<'all' | 'consulted' | 'completed' | 'cancelled' | 'no_show'>('all');
  const [reportAllTime, setReportAllTime] = useState<boolean>(false);
  const [fromDate, setFromDate] = useState(`${getTodayIsoLocal().slice(0, 7)}-01`);
  const [toDate, setToDate] = useState(getTodayIsoLocal());

  // Settings & White-Label Studio
  const [settingsData, setSettingsData] = useState<any>(null);
  const [domainInput, setDomainInput] = useState('');
  const [grantPurpose, setGrantPurpose] = useState('');
  const [themeDraft, setThemeDraft] = useState<ClinicThemeConfig>(DEFAULT_CLINIC_THEME);
  const [paletteTab, setPaletteTab] = useState<'light' | 'dark'>('light');
  const [logoLightDraft, setLogoLightDraft] = useState('');
  const [logoDarkDraft, setLogoDarkDraft] = useState('');
  const [dateFormatDraft, setDateFormatDraft] = useState<DateFormatOption>(effectiveDateFormat);
  const [cropperTarget, setCropperTarget] = useState<'light' | 'dark' | null>(null);
  const [savingBrand, setSavingBrand] = useState(false);

  // Billing
  const [billingData, setBillingData] = useState<any>(null);

  // Audit logs
  const [auditLogs, setAuditLogs] = useState<any[]>([]);

  const canManageSettings = permissions.includes('clinic.settings.manage');

  const load = async () => {
    try {
      if (section === 'staff') {
        const res = await apiRequest<{ staff: any[] }>('/api/clinic/staff');
        setStaff(res.staff);
      } else if (section === 'reports') {
        const docQs = new URLSearchParams();
        if (reportAllTime) {
          docQs.set('allTime', '1');
        } else {
          if (fromDate) docQs.set('from', fromDate);
          if (toDate) docQs.set('to', toDate);
        }
        if (reportDoctorId) docQs.set('doctorId', reportDoctorId);
        if (reportStatus && reportStatus !== 'all') docQs.set('status', reportStatus);

        const repFrom = reportAllTime ? '2000-01-01' : fromDate;
        const repTo = reportAllTime ? '2099-12-31' : toDate;
        const [res, docRes] = await Promise.all([
          apiRequest(`/api/clinic/reports?from=${repFrom}&to=${repTo}`),
          apiRequest(`/api/clinic/reports/doctor-consultations?${docQs.toString()}`),
        ]);
        setReport(res);
        setDocReport(docRes);
      } else if (section === 'settings') {
        const res = await apiRequest<any>('/api/clinic/settings');
        setSettingsData(res);
        const parsed = parseClinicThemeConfig(
          res?.settings?.theme_config_json,
          res?.settings?.primary_color,
          res?.settings?.secondary_color
        );
        setThemeDraft(parsed);
        setLogoLightDraft(res?.settings?.logo_url || '');
        setLogoDarkDraft(res?.settings?.dark_logo_url || '');
        setDateFormatDraft(normalizeDateFormat(res?.settings?.date_format));
      } else if (section === 'billing') {
        const res = await apiRequest('/api/clinic/subscription');
        setBillingData(res);
      } else if (section === 'audit') {
        const res = await apiRequest<{ logs: any[] }>('/api/clinic/audit-logs');
        setAuditLogs(res.logs);
      }
    } catch (err: any) {
      onFeedback(err.message, true);
    }
  };

  useEffect(() => {
    load();
  }, [section, fromDate, toDate, reportDoctorId, reportStatus, reportAllTime]);

  // Live preview of theme changes while clinic owner tweaks colors in Settings
  useEffect(() => {
    if (section === 'settings' && settingsData) {
      applyClinicThemeVars(themeDraft, resolvedTheme);
    }
  }, [section, settingsData, themeDraft, resolvedTheme]);

  const handleAddStaff = async (e: React.FormEvent) => {
    e.preventDefault();
    const canonicalPhone = staffForm.phone.length === 10 ? toCanonicalIndianPhone(staffForm.phone) : staffForm.phone;
    if (!canonicalPhone) {
      onFeedback('Please enter a valid 10-digit mobile number.', true);
      return;
    }
    try {
      await apiRequest('/api/clinic/staff', {
        method: 'POST',
        body: { ...staffForm, phone: canonicalPhone },
      });
      setShowAddStaff(false);
      setStaffForm({
        fullName: '',
        email: '',
        phone: '',
        password: '',
        roleCode: 'doctor',
        qualifications: 'MBBS',
        registrationNumber: '',
        specialization: 'General Medicine',
        consultationFeeInr: 400,
        slotDurationMinutes: 20,
      });
      onFeedback('Team member added to clinic workspace.');
      await load();
      await onRefreshSession();
    } catch (err: any) {
      onFeedback(err.message, true);
    }
  };

  const openEditStaff = (member: any) => {
    setEditingStaff(member);
    setEditStaffForm({
      fullName: member.full_name || '',
      email: member.email || '',
      phone: formatTenDigitPhone(member.phone || ''),
      password: '',
      roleCode: member.role_code || 'receptionist',
      status: member.status === 'suspended' ? 'suspended' : 'active',
      enableDoctorProfile: Boolean(member.doctor_profile_id),
      qualifications: member.qualifications || 'MBBS',
      registrationNumber: member.registration_number || '',
      specialization: member.specialization || 'General Medicine',
      consultationFeeInr: Number(member.consultation_fee_inr ?? 400),
      slotDurationMinutes: Number(member.slot_duration_minutes ?? 20),
    });
  };

  const handleUpdateStaff = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingStaff) return;
    const canonicalPhone =
      editStaffForm.phone.length === 10 ? toCanonicalIndianPhone(editStaffForm.phone) : editStaffForm.phone;
    if (!canonicalPhone) {
      onFeedback('Please enter a valid 10-digit mobile number.', true);
      return;
    }
    if (editStaffForm.password && editStaffForm.password.trim().length < 8) {
      onFeedback('New password must be at least 8 characters (or leave blank to keep unchanged).', true);
      return;
    }

    setSavingStaffEdit(true);
    try {
      const showDoctorFields =
        Boolean(editingStaff.doctor_profile_id) ||
        editStaffForm.roleCode === 'doctor' ||
        editStaffForm.enableDoctorProfile;

      const payload: Record<string, any> = {
        fullName: editStaffForm.fullName.trim(),
        email: editStaffForm.email.trim(),
        phone: canonicalPhone,
      };
      if (editStaffForm.password.trim()) {
        payload.password = editStaffForm.password.trim();
      }
      if (editingStaff.role_code !== 'clinic_owner') {
        payload.roleCode = editStaffForm.roleCode;
        payload.status = editStaffForm.status;
      }
      if (showDoctorFields) {
        payload.enableDoctorProfile = true;
        payload.qualifications = editStaffForm.qualifications.trim();
        payload.registrationNumber = editStaffForm.registrationNumber.trim();
        payload.specialization = editStaffForm.specialization.trim();
        payload.consultationFeeInr = Number(editStaffForm.consultationFeeInr) || 0;
        payload.slotDurationMinutes = Number(editStaffForm.slotDurationMinutes) || 20;
      }

      await apiRequest(`/api/clinic/staff/${editingStaff.id}`, {
        method: 'PATCH',
        body: payload,
      });
      setEditingStaff(null);
      onFeedback('Staff profile & doctor credentials updated successfully.');
      await load();
      await onRefreshSession();
    } catch (err: any) {
      onFeedback(err.message, true);
    } finally {
      setSavingStaffEdit(false);
    }
  };

  const handleExportClinicData = async () => {
    try {
      const data = await apiRequest('/api/clinic/export');
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `clinic-export-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      URL.revokeObjectURL(url);
      onFeedback('Clinic portable JSON backup exported and audited.');
    } catch (err: any) {
      onFeedback(err.message, true);
    }
  };

  const handleSaveBrandingStudio = async () => {
    setSavingBrand(true);
    try {
      await apiRequest('/api/clinic/settings', {
        method: 'PATCH',
        body: {
          primaryColor: themeDraft.light.primary,
          secondaryColor: themeDraft.light.secondary,
          logoUrl: logoLightDraft.trim(),
          darkLogoUrl: logoDarkDraft.trim(),
          themeConfig: themeDraft,
        },
      });
      onFeedback('Hospital logo and Light/Dark theme palette saved across workspace, reports, and PDFs.');
      await onRefreshSession();
      await load();
    } catch (err: any) {
      onFeedback(err.message, true);
    } finally {
      setSavingBrand(false);
    }
  };

  const handleResetBranding = async (scope: 'theme' | 'logo' | 'all') => {
    setSavingBrand(true);
    try {
      await apiRequest('/api/clinic/settings/reset-branding', {
        method: 'POST',
        body: { scope },
      });
      const label =
        scope === 'logo'
          ? 'Custom logos reset to UpcharDesk default.'
          : scope === 'theme'
            ? 'Light & Dark color palettes reset to UpcharDesk default.'
            : 'All logos and theme colors reset to UpcharDesk default.';
      onFeedback(label);
      await onRefreshSession();
      await load();
    } catch (err: any) {
      onFeedback(err.message, true);
    } finally {
      setSavingBrand(false);
    }
  };

  const updatePaletteToken = (mode: 'light' | 'dark', key: keyof PaletteColors, value: string) => {
    setThemeDraft((prev) => ({
      ...prev,
      presetId: 'custom',
      [mode]: {
        ...prev[mode],
        [key]: value,
      },
    }));
  };

  if (section === 'staff') {
    return (
      <div className="space-y-6">
        <div className="no-print flex items-center justify-between gap-4">
          <h2 className="text-xl font-display font-bold">Doctors & Clinic Staff</h2>
          {permissions.includes('staff.manage') && (
            <button
              type="button"
              onClick={() => setShowAddStaff(!showAddStaff)}
              className="clinic-btn-primary inline-flex items-center gap-1.5 px-4 py-2 text-sm font-medium rounded-lg whitespace-nowrap"
            >
              <Plus className="w-4 h-4" />
              Add Doctor / Staff
            </button>
          )}
        </div>

        {showAddStaff && (
          <form onSubmit={handleAddStaff} className="no-print clinic-card-surface border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-4">
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              <input required placeholder="Full Name" value={staffForm.fullName} onChange={(e) => setStaffForm({ ...staffForm, fullName: e.target.value })} className="px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950" />
              <input required type="email" placeholder="Work Email" value={staffForm.email} onChange={(e) => setStaffForm({ ...staffForm, email: e.target.value })} className="px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950" />
              <IndianPhoneInput
                value={staffForm.phone}
                onChange={(digits) => setStaffForm({ ...staffForm, phone: digits })}
                required
                placeholder="10-digit mobile number"
              />
              <input required type="password" minLength={8} placeholder="Initial Password (min 8 chars)" value={staffForm.password} onChange={(e) => setStaffForm({ ...staffForm, password: e.target.value })} className="px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950" />
              <select value={staffForm.roleCode} onChange={(e) => setStaffForm({ ...staffForm, roleCode: e.target.value as any })} className="px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950">
                <option value="doctor">Doctor</option>
                <option value="receptionist">Receptionist</option>
                <option value="clinic_admin">Clinic Administrator</option>
              </select>
              {staffForm.roleCode === 'doctor' && (
                <>
                  <input placeholder="Qualifications (e.g. MBBS, MD, BDS)" value={staffForm.qualifications} onChange={(e) => setStaffForm({ ...staffForm, qualifications: e.target.value })} className="px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950" />
                  <input placeholder="Medical Reg. No. (e.g. G-MED-20411)" value={staffForm.registrationNumber} onChange={(e) => setStaffForm({ ...staffForm, registrationNumber: e.target.value })} className="px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950" />
                  <input placeholder="Specialization (e.g. General Medicine)" value={staffForm.specialization} onChange={(e) => setStaffForm({ ...staffForm, specialization: e.target.value })} className="px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950" />
                </>
              )}
            </div>
            <button type="submit" className="clinic-btn-primary px-5 py-2 text-sm font-semibold rounded-lg">
              Create Staff Account
            </button>
          </form>
        )}

        <DataTable
          title="Clinic Doctors & Staff Directory"
          subtitle="All active and invited clinicians, receptionists, and administrators"
          exportFileName="clinic-staff-directory"
          data={staff}
          getRowKey={(m) => m.id}
          searchPlaceholder="Search by name, email, 10-digit mobile, role, or registration number..."
          emptyMessage="No clinic staff accounts found."
          branding={branding}
          columns={[
            {
              key: 'full_name',
              header: 'Name',
              exportValue: (m) => m.full_name,
              render: (m) => <span className="font-medium">{m.full_name}</span>,
            },
            {
              key: 'contact',
              header: 'Email & Mobile',
              exportValue: (m) => `${m.email || ''} | ${formatTenDigitPhone(m.phone)}`,
              render: (m) => (
                <span className="text-xs text-slate-600 dark:text-slate-300 font-mono-num">
                  {m.email}{m.phone ? ` · ${formatTenDigitPhone(m.phone)}` : ''}
                </span>
              ),
            },
            {
              key: 'role_code',
              header: 'Role',
              exportValue: (m) => m.role_code,
              render: (m) => <span className="text-xs font-mono-num">{m.role_code}</span>,
            },
            {
              key: 'credentials',
              header: 'Doctor Credentials',
              exportValue: (m) =>
                m.doctor_profile_id ? `${m.qualifications || ''} · Reg. ${m.registration_number || '—'}` : '—',
              render: (m) => (
                <span className="text-xs text-slate-600 dark:text-slate-300">
                  {m.doctor_profile_id ? `${m.qualifications} · Reg. ${m.registration_number}` : '—'}
                </span>
              ),
            },
            {
              key: 'status',
              header: 'Status',
              align: 'right',
              exportValue: (m) => m.status,
              render: (m) => (
                <span className={`text-xs font-medium ${m.status === 'active' ? 'text-emerald-700 dark:text-emerald-400' : 'text-amber-600'}`}>
                  {m.status}
                </span>
              ),
            },
            ...(permissions.includes('staff.manage')
              ? [
                  {
                    key: 'actions',
                    header: 'Actions',
                    align: 'right' as const,
                    sortable: false,
                    searchable: false,
                    render: (m: any) => (
                      <button
                        type="button"
                        onClick={() => openEditStaff(m)}
                        className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium rounded-md border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 whitespace-nowrap"
                      >
                        <Pencil className="w-3.5 h-3.5" />
                        Edit
                      </button>
                    ),
                  },
                ]
              : []),
          ]}
        />

        {editingStaff && (
          <div className="no-print fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 overflow-y-auto">
            <div className="clinic-card-surface border border-slate-200 dark:border-slate-800 rounded-2xl w-full max-w-2xl p-6 space-y-5 shadow-2xl my-auto">
              <div className="flex items-start justify-between gap-3 border-b border-slate-200 dark:border-slate-800 pb-3">
                <div>
                  <h3 className="text-base font-display font-bold">
                    Edit Staff &amp; Doctor Credentials
                  </h3>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Update contact details, fix typos, reset password, or edit medical credentials for{' '}
                    <span className="font-semibold text-slate-700 dark:text-slate-200">{editingStaff.full_name}</span>.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setEditingStaff(null)}
                  className="p-1.5 rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
                  aria-label="Close edit modal"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <form onSubmit={handleUpdateStaff} className="space-y-5">
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div>
                    <label className="block text-xs font-medium mb-1">Full Name *</label>
                    <input
                      required
                      value={editStaffForm.fullName}
                      onChange={(e) => setEditStaffForm({ ...editStaffForm, fullName: e.target.value })}
                      className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium mb-1">Work Email *</label>
                    <input
                      required
                      type="email"
                      value={editStaffForm.email}
                      onChange={(e) => setEditStaffForm({ ...editStaffForm, email: e.target.value })}
                      className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium mb-1">Mobile Number *</label>
                    <IndianPhoneInput
                      value={editStaffForm.phone}
                      onChange={(digits) => setEditStaffForm({ ...editStaffForm, phone: digits })}
                      required
                      placeholder="10-digit mobile number"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium mb-1">Role</label>
                    {editingStaff.role_code === 'clinic_owner' ? (
                      <input
                        readOnly
                        value="Clinic Owner (Primary)"
                        className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-100 dark:bg-slate-900 text-slate-500 cursor-not-allowed"
                      />
                    ) : (
                      <select
                        value={editStaffForm.roleCode}
                        onChange={(e) => setEditStaffForm({ ...editStaffForm, roleCode: e.target.value as any })}
                        className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                      >
                        <option value="doctor">Doctor</option>
                        <option value="receptionist">Receptionist</option>
                        <option value="clinic_admin">Clinic Administrator</option>
                      </select>
                    )}
                  </div>
                  <div>
                    <label className="block text-xs font-medium mb-1">Account Status</label>
                    {editingStaff.role_code === 'clinic_owner' ? (
                      <input
                        readOnly
                        value="Active"
                        className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-100 dark:bg-slate-900 text-emerald-700 dark:text-emerald-400 cursor-not-allowed"
                      />
                    ) : (
                      <select
                        value={editStaffForm.status}
                        onChange={(e) => setEditStaffForm({ ...editStaffForm, status: e.target.value as any })}
                        className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                      >
                        <option value="active">Active</option>
                        <option value="suspended">Suspended (Login Disabled)</option>
                      </select>
                    )}
                  </div>
                  <div>
                    <label className="block text-xs font-medium mb-1">Reset Password (Optional)</label>
                    <input
                      type="password"
                      minLength={8}
                      placeholder="Leave blank to keep current"
                      value={editStaffForm.password}
                      onChange={(e) => setEditStaffForm({ ...editStaffForm, password: e.target.value })}
                      className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                    />
                  </div>
                </div>

                {editingStaff.role_code === 'clinic_owner' && !editingStaff.doctor_profile_id && (
                  <label className="flex items-center gap-2 text-xs font-medium cursor-pointer">
                    <input
                      type="checkbox"
                      checked={editStaffForm.enableDoctorProfile}
                      onChange={(e) => setEditStaffForm({ ...editStaffForm, enableDoctorProfile: e.target.checked })}
                      className="rounded border-slate-300"
                    />
                    Also configure this clinic owner as a consulting Doctor
                  </label>
                )}

                {(Boolean(editingStaff.doctor_profile_id) ||
                  editStaffForm.roleCode === 'doctor' ||
                  editStaffForm.enableDoctorProfile) && (
                  <div className="pt-4 border-t border-slate-200 dark:border-slate-800 space-y-3">
                    <h4 className="text-xs font-bold uppercase tracking-wider text-slate-500">
                      Doctor Credentials &amp; Consultation Profile
                    </h4>
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                      <div>
                        <label className="block text-xs font-medium mb-1">Qualifications</label>
                        <input
                          placeholder="e.g. MBBS, MD, BDS, BAMS"
                          value={editStaffForm.qualifications}
                          onChange={(e) => setEditStaffForm({ ...editStaffForm, qualifications: e.target.value })}
                          className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-medium mb-1">Medical Registration No.</label>
                        <input
                          placeholder="e.g. G-MED-20411"
                          value={editStaffForm.registrationNumber}
                          onChange={(e) => setEditStaffForm({ ...editStaffForm, registrationNumber: e.target.value })}
                          className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-medium mb-1">Specialization</label>
                        <input
                          placeholder="e.g. General Medicine, Pediatrics"
                          value={editStaffForm.specialization}
                          onChange={(e) => setEditStaffForm({ ...editStaffForm, specialization: e.target.value })}
                          className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                        />
                      </div>
                      <div className="grid grid-cols-2 gap-3">
                        <div>
                          <label className="block text-xs font-medium mb-1">Fee (₹)</label>
                          <input
                            type="number"
                            min={0}
                            max={50000}
                            value={editStaffForm.consultationFeeInr}
                            onChange={(e) => setEditStaffForm({ ...editStaffForm, consultationFeeInr: Number(e.target.value) })}
                            className="w-full px-3 py-2 text-sm font-mono-num rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                          />
                        </div>
                        <div>
                          <label className="block text-xs font-medium mb-1">Slot (min)</label>
                          <input
                            type="number"
                            min={5}
                            max={120}
                            value={editStaffForm.slotDurationMinutes}
                            onChange={(e) => setEditStaffForm({ ...editStaffForm, slotDurationMinutes: Number(e.target.value) })}
                            className="w-full px-3 py-2 text-sm font-mono-num rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                          />
                        </div>
                      </div>
                    </div>
                  </div>
                )}

                <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-200 dark:border-slate-800">
                  <button
                    type="button"
                    onClick={() => setEditingStaff(null)}
                    className="px-4 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={savingStaffEdit}
                    className="clinic-btn-primary px-5 py-2 text-sm font-semibold rounded-lg disabled:opacity-50"
                  >
                    {savingStaffEdit ? 'Saving Changes...' : 'Save Changes'}
                  </button>
                </div>
              </form>
            </div>
          </div>
        )}
      </div>
    );
  }

  if (section === 'reports') {
    const reportPrimary = branding?.primaryColor || clinic?.primary_color || '#0B2C66';
    return (
      <div className="space-y-6">
        {/* Dedicated Print-Only Header using custom Clinic Logo or Grayscale UpcharDesk Logo */}
        <div className="hidden print:flex items-center justify-between pb-4 mb-4 border-b-2" style={{ borderColor: reportPrimary }}>
          <div className="flex items-center gap-3">
            {branding?.logoUrl && (
              <img
                src={branding.logoUrl}
                alt={clinicName || 'Clinic logo'}
                className="max-h-12 max-w-[140px] object-contain"
              />
            )}
            <div>
              <h1 className="text-xl font-bold" style={{ color: reportPrimary }}>
                {clinicName || 'Clinic Operational Report'}
              </h1>
              <p className="text-xs text-slate-600 font-mono-num">
                Reporting Period: {formatDate(fromDate, effectiveDateFormat)} to {formatDate(toDate, effectiveDateFormat)}
              </p>
            </div>
          </div>
          {!branding?.logoUrl && <UpcharDeskPrintLogo layout="horizontal" className="h-9 w-auto" />}
        </div>

        <div className="no-print flex flex-wrap items-center justify-between gap-4">
          <div>
            <h2 className="text-xl font-display font-bold">Clinic Operational &amp; Doctor Consultation Reports</h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Track daily doctor consultation counts by day, date, and exact time slot, plus export clinic-branded CSV &amp; PDF reports.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex flex-wrap p-0.5 bg-slate-100 dark:bg-slate-800 rounded-lg text-[11px] gap-0.5">
              {[
                {
                  label: 'Today',
                  active: !reportAllTime && fromDate === new Date().toISOString().slice(0, 10) && toDate === new Date().toISOString().slice(0, 10),
                  onClick: () => {
                    const today = new Date().toISOString().slice(0, 10);
                    setReportAllTime(false);
                    setFromDate(today);
                    setToDate(today);
                  },
                },
                {
                  label: 'This Month',
                  active: !reportAllTime && fromDate === `${new Date().toISOString().slice(0, 7)}-01` && toDate === new Date().toISOString().slice(0, 10),
                  onClick: () => {
                    const today = new Date().toISOString().slice(0, 10);
                    setReportAllTime(false);
                    setFromDate(`${today.slice(0, 7)}-01`);
                    setToDate(today);
                  },
                },
                {
                  label: 'Last Month',
                  active: false,
                  onClick: () => {
                    const now = new Date();
                    const prevStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1)).toISOString().slice(0, 10);
                    const prevEnd = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 0)).toISOString().slice(0, 10);
                    setReportAllTime(false);
                    setFromDate(prevStart);
                    setToDate(prevEnd);
                  },
                },
                {
                  label: 'This Year',
                  active: !reportAllTime && fromDate === `${new Date().toISOString().slice(0, 4)}-01-01` && toDate === new Date().toISOString().slice(0, 10),
                  onClick: () => {
                    const today = new Date().toISOString().slice(0, 10);
                    setReportAllTime(false);
                    setFromDate(`${today.slice(0, 4)}-01-01`);
                    setToDate(today);
                  },
                },
                {
                  label: 'All Time',
                  active: reportAllTime,
                  onClick: () => {
                    setReportAllTime(true);
                  },
                },
              ].map((p) => (
                <button
                  key={p.label}
                  type="button"
                  onClick={p.onClick}
                  className={`px-2.5 py-1 rounded-md font-medium transition-colors ${
                    p.active
                      ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-white shadow-xs'
                      : 'hover:bg-white dark:hover:bg-slate-700'
                  }`}
                >
                  {p.label}
                </button>
              ))}
            </div>
            <select
              value={reportDoctorId}
              onChange={(e) => setReportDoctorId(e.target.value)}
              className="px-3 py-1.5 text-xs rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
            >
              <option value="">All Doctors</option>
              {(docReport?.doctors ?? []).map((d: any) => (
                <option key={d.id} value={d.id}>
                  {d.display_name}
                </option>
              ))}
            </select>
            <select
              value={reportStatus}
              onChange={(e) => setReportStatus(e.target.value as any)}
              className="px-3 py-1.5 text-xs rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
            >
              <option value="all">All Visits</option>
              <option value="consulted">Checked / Consulted Only</option>
              <option value="completed">Completed Only</option>
              <option value="cancelled">Cancelled Only</option>
              <option value="no_show">No-Show Only</option>
            </select>
            <DateInput
              value={fromDate}
              onChange={(val) => {
                setReportAllTime(false);
                setFromDate(val);
              }}
              format={effectiveDateFormat}
              compact
              ariaLabel="Report From Date"
              className="w-36"
            />
            <span className="text-xs text-slate-500">to</span>
            <DateInput
              value={toDate}
              onChange={(val) => {
                setReportAllTime(false);
                setToDate(val);
              }}
              format={effectiveDateFormat}
              compact
              ariaLabel="Report To Date"
              className="w-36"
            />
            {report && (
              <>
                <button
                  type="button"
                  onClick={() => window.print()}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 whitespace-nowrap"
                >
                  <Printer className="w-3.5 h-3.5" />
                  Print Report
                </button>
                <button
                  type="button"
                  onClick={async () => {
                    await downloadClinicReportPdf({
                      clinicName: clinicName || 'Clinic Operational Report',
                      branding,
                      fromDate,
                      toDate,
                      summary: report.summary,
                      byDay: report.byDay || [],
                      metricDefinitions: report.metricDefinitions,
                    });
                  }}
                  className="clinic-btn-primary inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg whitespace-nowrap"
                >
                  <Download className="w-3.5 h-3.5" />
                  Download Branded PDF
                </button>
              </>
            )}
            {permissions.includes('data.export') && (
              <button type="button" onClick={handleExportClinicData} className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 whitespace-nowrap">
                <Download className="w-3.5 h-3.5" />
                Export Clinic JSON
              </button>
            )}
          </div>
        </div>

        {/* DOCTOR DAILY CONSULTATION COUNT & DETAILED PATIENT VISIT REPORT */}
        {docReport && (
          <div className="space-y-6">
            <div className="grid grid-cols-2 lg:grid-cols-5 gap-4">
              {[
                ['Patients Consulted', docReport.summary.totalConsulted],
                ['Unique Patients Seen', docReport.summary.uniquePatientsConsulted],
                ['Total Booked Visits', docReport.summary.totalScheduled],
                ['Cancelled / Emergency', docReport.summary.cancelledCount],
                ['Active Clinic Days', docReport.summary.activeDays],
              ].map(([label, val]) => (
                <div key={String(label)} className="clinic-card-surface p-5 border border-slate-200 dark:border-slate-800 rounded-xl">
                  <p className="text-xs text-slate-500">{label}</p>
                  <p className="mt-2 font-mono-num text-2xl font-bold clinic-brand-text">{val}</p>
                </div>
              ))}
            </div>

            <DataTable
              title="Doctor Daily Consultation Count (By Day, Date & OPD Hours)"
              subtitle={`Period: ${reportAllTime ? 'All Time' : `${formatDate(fromDate, effectiveDateFormat)} to ${formatDate(toDate, effectiveDateFormat)}`}${reportDoctorId ? ' · Filtered Doctor' : ' · All Clinic Doctors'}`}
              exportFileName={`doctor-daily-consultation-summary-${fromDate}-to-${toDate}`}
              data={docReport.byDoctorAndDate || []}
              getRowKey={(r, idx) => `${r.doctor_id}-${r.date}-${idx}`}
              searchPlaceholder="Search doctor name, date, or counts..."
              emptyMessage="No doctor consultations recorded for this date range."
              branding={branding}
              columns={[
                {
                  key: 'date',
                  header: 'Date & Day',
                  exportValue: (r) => {
                    const day = new Date(`${r.date}T00:00:00Z`).toLocaleDateString('en-IN', { weekday: 'short', timeZone: 'UTC' });
                    return `${formatDate(r.date, effectiveDateFormat)} (${day})`;
                  },
                  render: (r) => {
                    const day = new Date(`${r.date}T00:00:00Z`).toLocaleDateString('en-IN', { weekday: 'short', timeZone: 'UTC' });
                    return (
                      <span className="font-mono-num text-xs font-semibold">
                        {formatDate(r.date, effectiveDateFormat)} <span className="text-slate-500 font-normal">({day})</span>
                      </span>
                    );
                  },
                },
                {
                  key: 'doctor_name',
                  header: 'Doctor',
                  exportValue: (r) => `${r.doctor_name} (${r.doctor_qualifications || ''})`,
                  render: (r) => (
                    <div>
                      <p className="font-medium text-xs">{r.doctor_name}</p>
                      <p className="text-[11px] text-slate-500">{r.doctor_qualifications}</p>
                    </div>
                  ),
                },
                {
                  key: 'time_span',
                  header: 'Consultation Hours',
                  exportValue: (r) =>
                    r.first_slot_time && r.last_slot_time
                      ? `${formatTime12h(r.first_slot_time)} to ${formatTime12h(r.last_slot_time)}`
                      : '—',
                  render: (r) => (
                    <span className="font-mono-num text-xs text-slate-600 dark:text-slate-300">
                      {r.first_slot_time && r.last_slot_time
                        ? formatTimeRange12h(r.first_slot_time, r.last_slot_time)
                        : '—'}
                    </span>
                  ),
                },
                {
                  key: 'consulted_count',
                  header: 'Patients Consulted',
                  sortValue: (r) => Number(r.consulted_count || 0),
                  exportValue: (r) => Number(r.consulted_count || 0),
                  render: (r) => (
                    <span className="font-mono-num text-sm font-bold text-emerald-700 dark:text-emerald-400">
                      {r.consulted_count || 0}
                    </span>
                  ),
                },
                {
                  key: 'total_booked',
                  header: 'Total Booked',
                  sortValue: (r) => Number(r.total_booked || 0),
                  exportValue: (r) => Number(r.total_booked || 0),
                  render: (r) => <span className="font-mono-num text-xs">{r.total_booked || 0}</span>,
                },
                {
                  key: 'cancelled_count',
                  header: 'Cancelled / No-Show',
                  align: 'right',
                  sortValue: (r) => Number(r.cancelled_count || 0) + Number(r.no_show_count || 0),
                  exportValue: (r) => `${r.cancelled_count || 0} cancelled / ${r.no_show_count || 0} no-show`,
                  render: (r) => (
                    <span className="font-mono-num text-xs text-red-600 dark:text-red-400">
                      {r.cancelled_count || 0} / {r.no_show_count || 0}
                    </span>
                  ),
                },
              ]}
            />

            <DataTable
              title="Detailed Patient-by-Patient Consultation Log (Date & Exact Time)"
              subtitle={`Exact slot-level patient report for ${reportAllTime ? 'All Time' : `${formatDate(fromDate, effectiveDateFormat)} to ${formatDate(toDate, effectiveDateFormat)}`}`}
              exportFileName={`doctor-detailed-consultations-${fromDate}-to-${toDate}`}
              data={docReport.detailedConsultations || []}
              getRowKey={(r) => r.id}
              searchPlaceholder="Search patient name, mobile, Patient ID, doctor, date, time, status, or cancellation note..."
              emptyMessage="No patient appointments found in the selected period."
              branding={branding}
              columns={[
                {
                  key: 'appointment_date',
                  header: 'Date & Time',
                  exportValue: (r) => `${formatDate(r.appointment_date, effectiveDateFormat)} ${formatTimeRange12h(r.start_time, r.end_time, ' - ')}`,
                  render: (r) => (
                    <div className="font-mono-num text-xs">
                      <p className="font-semibold">{formatDate(r.appointment_date, effectiveDateFormat)}</p>
                      <p className="text-slate-500">{formatTimeRange12h(r.start_time, r.end_time)}</p>
                    </div>
                  ),
                },
                {
                  key: 'doctor_name',
                  header: 'Doctor',
                  exportValue: (r) => r.doctor_name,
                  render: (r) => <span className="text-xs font-medium">{r.doctor_name}</span>,
                },
                {
                  key: 'patient_name',
                  header: 'Patient & Mobile',
                  exportValue: (r) => `${r.patient_name} (${r.patient_code}) | ${formatTenDigitPhone(r.patient_phone)}`,
                  render: (r) => (
                    <div>
                      <p className="font-medium text-xs">{r.patient_name}</p>
                      <p className="font-mono-num text-[11px] text-slate-500">
                        {r.patient_code} · {formatTenDigitPhone(r.patient_phone)}
                      </p>
                    </div>
                  ),
                },
                {
                  key: 'status',
                  header: 'Status',
                  exportValue: (r) => String(r.status || '').replace('_', ' '),
                  render: (r) => (
                    <span
                      className={`text-xs font-medium ${
                        r.status === 'completed' || r.status === 'in_consultation'
                          ? 'text-emerald-700 dark:text-emerald-400'
                          : r.status === 'cancelled' || r.status === 'no_show'
                            ? 'text-red-600 dark:text-red-400'
                            : 'text-amber-700 dark:text-amber-400'
                      }`}
                    >
                      {String(r.status || '').replace('_', ' ')}
                    </span>
                  ),
                },
                {
                  key: 'notes',
                  header: 'Reason / Clinical Note / Cancellation Note',
                  exportValue: (r) =>
                    [r.chief_complaint || r.reason, r.cancellation_reason ? `Cancelled: ${r.cancellation_reason}` : '']
                      .filter(Boolean)
                      .join(' | ') || '—',
                  render: (r) => (
                    <div className="text-xs max-w-xs space-y-0.5">
                      <p className="text-slate-700 dark:text-slate-300 line-clamp-2">
                        {r.chief_complaint || r.reason || r.visit_type || '—'}
                      </p>
                      {r.cancellation_reason && (
                        <p className="text-[11px] text-red-600 dark:text-red-400">
                          Cancel Note: {r.cancellation_reason}
                        </p>
                      )}
                    </div>
                  ),
                },
              ]}
            />
          </div>
        )}

        {report && (
          <>
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
              {[
                ['Total Appointments', report.summary.totalAppointments],
                ['Completion Rate', `${report.summary.completionRatePercent}%`],
                ['No-Show Rate', `${report.summary.noShowRatePercent}%`],
                ['Signed Prescriptions', report.summary.prescriptionsFinalized],
              ].map(([label, val]) => (
                <div key={String(label)} className="clinic-card-surface p-5 border border-slate-200 dark:border-slate-800 rounded-xl">
                  <p className="text-xs text-slate-500">{label}</p>
                  <p className="mt-2 font-mono-num text-2xl font-bold">{val}</p>
                </div>
              ))}
            </div>

            <div className="clinic-card-surface border border-slate-200 dark:border-slate-800 rounded-xl p-6">
              <h3 className="text-sm font-semibold mb-4">Daily Appointment Volume</h3>
              <div className="h-64 w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={report.byDay}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                    <XAxis dataKey="date" tick={{ fontSize: 11 }} tickFormatter={(v) => formatDate(v, effectiveDateFormat)} />
                    <YAxis allowDecimals={false} tick={{ fontSize: 11 }} />
                    <Tooltip labelFormatter={(v) => formatDate(String(v), effectiveDateFormat)} />
                    <Bar dataKey="completed" name="Completed" fill={reportPrimary} radius={[4, 4, 0, 0]} />
                    <Bar dataKey="total" name="Total Scheduled" fill="#94a3b8" radius={[4, 4, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
              <div className="mt-4 pt-4 border-t border-slate-200 dark:border-slate-800 text-xs text-slate-500 space-y-1">
                <p><strong>Calculation Transparency:</strong> {report.metricDefinitions.completionRatePercent}</p>
                <p>{report.metricDefinitions.noShowRatePercent}</p>
              </div>
            </div>

            <DataTable
              title="Daily Operational Breakdown"
              subtitle={`Reporting period: ${reportAllTime ? 'All Time' : `${formatDate(fromDate, effectiveDateFormat)} to ${formatDate(toDate, effectiveDateFormat)}`}`}
              exportFileName={`clinic-report-${fromDate}-to-${toDate}`}
              data={report.byDay || []}
              getRowKey={(row, idx) => `${row.date}-${idx}`}
              searchPlaceholder="Search by date or counts..."
              emptyMessage="No appointment records in the selected date range."
              branding={branding}
              columns={[
                {
                  key: 'date',
                  header: 'Date',
                  exportValue: (r) => formatDate(r.date, effectiveDateFormat),
                  render: (r) => <span className="font-mono-num font-medium">{formatDate(r.date, effectiveDateFormat)}</span>,
                },
                {
                  key: 'total',
                  header: 'Total Scheduled',
                  sortValue: (r) => Number(r.total || 0),
                  exportValue: (r) => Number(r.total || 0),
                  render: (r) => <span className="font-mono-num">{r.total || 0}</span>,
                },
                {
                  key: 'completed',
                  header: 'Completed',
                  sortValue: (r) => Number(r.completed || 0),
                  exportValue: (r) => Number(r.completed || 0),
                  render: (r) => <span className="font-mono-num text-emerald-700 dark:text-emerald-400 font-medium">{r.completed || 0}</span>,
                },
                {
                  key: 'completionRate',
                  header: 'Completion %',
                  align: 'right',
                  sortValue: (r) => (r.total ? Math.round((Number(r.completed || 0) / Number(r.total)) * 100) : 0),
                  exportValue: (r) => (r.total ? `${Math.round((Number(r.completed || 0) / Number(r.total)) * 100)}%` : '0%'),
                  render: (r) => (
                    <span className="font-mono-num text-xs">
                      {r.total ? `${Math.round((Number(r.completed || 0) / Number(r.total)) * 100)}%` : '0%'}
                    </span>
                  ),
                },
              ]}
            />
          </>
        )}
      </div>
    );
  }

  if (section === 'settings' && settingsData) {
    const cl = settingsData.clinic;
    const st = settingsData.settings;
    const activePalette = themeDraft[paletteTab];
    const lightPrimaryFg = getContrastTextColor(themeDraft.light.primary);
    const darkPrimaryFg = getContrastTextColor(themeDraft.dark.primary);

    return (
      <div className="space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h2 className="text-xl font-display font-bold">Hospital White-Label Branding, Theme & Settings</h2>
            <p className="text-xs text-slate-500 mt-1">
              Customize your hospital&apos;s own logo and Light/Dark color themes. Changes automatically style your clinic portal, patient portal, printed reports, prescriptions, and exported PDFs.
            </p>
          </div>
          {canManageSettings && (
            <button
              type="button"
              disabled={savingBrand}
              onClick={() => handleResetBranding('all')}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-lg border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 whitespace-nowrap disabled:opacity-50"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              Reset All to Default
            </button>
          )}
        </div>

        {/* 0. CLINIC-SPECIFIC QR BOOKING CODE & PRINTABLE RECEPTION SHEET */}
        {(cl?.public_booking_id || cl?.clinic_code) && (
          <ClinicQrCodeCard
            clinicName={cl.name}
            clinicCode={cl.clinic_code}
            publicBookingId={cl.public_booking_id}
            publicBookingActive={cl.public_booking_active !== 0}
            bookingConfirmationMode={cl.booking_confirmation_mode}
            clinicCity={[cl.city, cl.state].filter(Boolean).join(', ')}
            clinicAddress={cl.address}
            clinicPhone={cl.phone}
            logoUrl={logoLightDraft || cl.logo_url || null}
            primaryColor={themeDraft.light.primary}
          />
        )}

        {/* 1. HOSPITAL LOGO UPLOAD & CROP STUDIO */}
        <section className="clinic-card-surface border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <ImageIcon className="w-4 h-4 clinic-brand-text" />
              <div>
                <h3 className="text-sm font-semibold">Hospital / Clinic Logo Configuration</h3>
                <p className="text-xs text-slate-500">
                  Upload a logo from your phone or computer — crop, zoom, rotate, and resize it cleanly for sidebar headers, prescriptions, and PDF reports.
                </p>
              </div>
            </div>
            {canManageSettings && (logoLightDraft || logoDarkDraft) && (
              <button
                type="button"
                disabled={savingBrand}
                onClick={() => handleResetBranding('logo')}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                Reset Logos to Default
              </button>
            )}
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
            {/* Light Theme & Print Logo */}
            <div className="p-4 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-950/60 space-y-3">
              <div className="flex items-center justify-between">
                <span className="inline-flex items-center gap-1.5 text-xs font-semibold">
                  <Sun className="w-3.5 h-3.5 text-amber-500" />
                  Primary Logo (Light Theme & PDF / Print)
                </span>
                <span className="text-[11px] text-slate-500">
                  {logoLightDraft ? 'Custom Logo Active' : 'Using UpcharDesk Default'}
                </span>
              </div>

              <div className="h-24 rounded-lg border border-slate-200 bg-white flex items-center justify-center p-3 overflow-hidden">
                {logoLightDraft ? (
                  <img
                    src={logoLightDraft}
                    alt="Clinic light theme logo"
                    className="max-h-full max-w-full object-contain"
                  />
                ) : (
                  <UpcharDeskLogo variant="horizontal" forceTheme="light" className="h-10 w-auto" />
                )}
              </div>

              {canManageSettings && (
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setCropperTarget('light')}
                    className="clinic-btn-primary inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-lg"
                  >
                    <Upload className="w-3.5 h-3.5" />
                    Upload & Crop Logo
                  </button>
                  {logoLightDraft && (
                    <button
                      type="button"
                      onClick={() => setLogoLightDraft('')}
                      className="px-3 py-2 text-xs font-medium rounded-lg border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800"
                    >
                      Clear
                    </button>
                  )}
                </div>
              )}
            </div>

            {/* Dark Theme Logo (Optional) */}
            <div className="p-4 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-950/60 space-y-3">
              <div className="flex items-center justify-between">
                <span className="inline-flex items-center gap-1.5 text-xs font-semibold">
                  <Moon className="w-3.5 h-3.5 text-sky-400" />
                  Dark Theme Logo (Optional)
                </span>
                <span className="text-[11px] text-slate-500">
                  {logoDarkDraft ? 'Custom Dark Logo Active' : 'Falls back to Primary Logo'}
                </span>
              </div>

              <div className="h-24 rounded-lg border border-slate-700 bg-slate-950 flex items-center justify-center p-3 overflow-hidden">
                {logoDarkDraft || logoLightDraft ? (
                  <img
                    src={logoDarkDraft || logoLightDraft}
                    alt="Clinic dark theme logo"
                    className="max-h-full max-w-full object-contain"
                  />
                ) : (
                  <UpcharDeskLogo variant="horizontal" forceTheme="dark" className="h-10 w-auto" />
                )}
              </div>

              {canManageSettings && (
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setCropperTarget('dark')}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-lg border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800"
                  >
                    <Upload className="w-3.5 h-3.5" />
                    Upload & Crop Dark Logo
                  </button>
                  {logoDarkDraft && (
                    <button
                      type="button"
                      onClick={() => setLogoDarkDraft('')}
                      className="px-3 py-2 text-xs font-medium rounded-lg border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800"
                    >
                      Clear
                    </button>
                  )}
                </div>
              )}
            </div>
          </div>
        </section>

        {/* 2. BUILT-IN HOSPITAL THEME PRESETS & CUSTOM LIGHT/DARK COLOR PICKER STUDIO */}
        <section className="clinic-card-surface border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <Palette className="w-4 h-4 clinic-brand-text" />
              <div>
                <h3 className="text-sm font-semibold">Hospital Color Palette Studio (Light & Dark Themes)</h3>
                <p className="text-xs text-slate-500">
                  Start from a professional hospital theme preset or pick any custom hex color for Light and Dark modes.
                </p>
              </div>
            </div>
            {canManageSettings && (
              <button
                type="button"
                disabled={savingBrand}
                onClick={() => handleResetBranding('theme')}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                Reset Theme to Default
              </button>
            )}
          </div>

          {/* Curated Presets */}
          <div>
            <p className="text-xs font-semibold text-slate-600 dark:text-slate-300 mb-2.5">
              Built-in Professional Hospital & Clinic Presets
            </p>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
              {CLINIC_THEME_PRESETS.map((preset) => {
                const selected = themeDraft.presetId === preset.id;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    disabled={!canManageSettings}
                    onClick={() =>
                      setThemeDraft({
                        presetId: preset.id,
                        light: { ...preset.light },
                        dark: { ...preset.dark },
                      })
                    }
                    className={`text-left p-3.5 rounded-xl border transition-all ${
                      selected
                        ? 'border-slate-900 dark:border-white ring-1 ring-slate-900 dark:ring-white bg-slate-50 dark:bg-slate-800/70'
                        : 'border-slate-200 dark:border-slate-800 hover:border-slate-400 dark:hover:border-slate-600'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-semibold">{preset.name}</span>
                      {selected && <Check className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />}
                    </div>
                    <p className="text-[11px] text-slate-500 mt-0.5 line-clamp-1">{preset.subtitle}</p>
                    <div className="flex items-center gap-1.5 mt-2.5">
                      {[preset.light.primary, preset.light.secondary, preset.light.accent, preset.light.surface, preset.dark.surface, preset.dark.primary].map(
                        (hex, i) => (
                          <span
                            key={`${preset.id}-${i}`}
                            className="w-5 h-5 rounded-md border border-slate-300 dark:border-slate-600"
                            style={{ backgroundColor: hex }}
                            title={hex}
                          />
                        )
                      )}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Custom Color Pickers for Light & Dark */}
          <div className="space-y-4 pt-2 border-t border-slate-200 dark:border-slate-800">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="inline-flex p-1 bg-slate-100 dark:bg-slate-800 rounded-lg text-xs">
                <button
                  type="button"
                  onClick={() => setPaletteTab('light')}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md font-medium ${
                    paletteTab === 'light'
                      ? 'bg-white dark:bg-slate-950 text-slate-900 dark:text-white shadow-xs'
                      : 'text-slate-600 dark:text-slate-400'
                  }`}
                >
                  <Sun className="w-3.5 h-3.5" />
                  Light Theme Colors
                </button>
                <button
                  type="button"
                  onClick={() => setPaletteTab('dark')}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md font-medium ${
                    paletteTab === 'dark'
                      ? 'bg-white dark:bg-slate-950 text-slate-900 dark:text-white shadow-xs'
                      : 'text-slate-600 dark:text-slate-400'
                  }`}
                >
                  <Moon className="w-3.5 h-3.5" />
                  Dark Theme Colors
                </button>
              </div>
              <span className="text-[11px] text-slate-500">
                Changes preview live across your workspace — click Save Branding to keep them.
              </span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
              {PALETTE_FIELDS.map((field) => (
                <div
                  key={`${paletteTab}-${field.key}`}
                  className="p-3 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-950/50 space-y-2"
                >
                  <div>
                    <label className="block text-xs font-semibold">{field.label}</label>
                    <p className="text-[11px] text-slate-500">{field.hint}</p>
                  </div>
                  <div className="flex items-center gap-2">
                    <input
                      type="color"
                      disabled={!canManageSettings}
                      value={activePalette[field.key]}
                      onChange={(e) => updatePaletteToken(paletteTab, field.key, e.target.value)}
                      className="h-9 w-12 rounded border border-slate-300 dark:border-slate-700 cursor-pointer bg-transparent"
                      aria-label={`${paletteTab} ${field.label}`}
                    />
                    <input
                      type="text"
                      disabled={!canManageSettings}
                      value={activePalette[field.key]}
                      onChange={(e) => {
                        const v = e.target.value.trim();
                        if (/^#[0-9a-fA-F]{0,6}$/.test(v)) {
                          updatePaletteToken(paletteTab, field.key, v);
                        }
                      }}
                      className="w-full px-2.5 py-1.5 text-xs font-mono-num uppercase rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                    />
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* Live Brand Preview Strip (Light + Dark + Report Header) */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-2 border-t border-slate-200 dark:border-slate-800">
            {[
              {
                mode: 'Light Theme & Report Preview',
                pal: themeDraft.light,
                fg: lightPrimaryFg,
                logo: logoLightDraft,
                isDark: false,
              },
              {
                mode: 'Dark Theme Workspace Preview',
                pal: themeDraft.dark,
                fg: darkPrimaryFg,
                logo: logoDarkDraft || logoLightDraft,
                isDark: true,
              },
            ].map((item) => (
              <div
                key={item.mode}
                className="rounded-xl border border-slate-200 dark:border-slate-700 overflow-hidden"
                style={{ backgroundColor: item.pal.surface, color: item.pal.text }}
              >
                <div className="h-1.5 w-full" style={{ backgroundColor: item.pal.primary }} />
                <div className="p-4 flex items-center justify-between gap-3" style={{ backgroundColor: item.pal.card }}>
                  <div className="flex items-center gap-2.5 min-w-0">
                    {item.logo ? (
                      <img src={item.logo} alt="Preview logo" className="h-8 max-w-[100px] object-contain" />
                    ) : (
                      <UpcharDeskLogo variant="icon" forceTheme={item.isDark ? 'dark' : 'light'} className="h-7 w-7 shrink-0" decorative />
                    )}
                    <div className="min-w-0">
                      <p className="text-xs font-bold truncate" style={{ color: item.pal.primary }}>
                        {cl.name}
                      </p>
                      <p className="text-[10px] opacity-70 truncate">{item.mode}</p>
                    </div>
                  </div>
                  <span
                    className="px-2.5 py-1 rounded-md text-[11px] font-semibold shrink-0"
                    style={{ backgroundColor: item.pal.primary, color: item.fg }}
                  >
                    Primary CTA
                  </span>
                </div>
              </div>
            ))}
          </div>

          {canManageSettings && (
            <div className="flex flex-wrap items-center gap-3 pt-2">
              <button
                type="button"
                disabled={savingBrand}
                onClick={handleSaveBrandingStudio}
                className="clinic-btn-primary px-5 py-2.5 text-sm font-semibold rounded-lg disabled:opacity-50"
              >
                {savingBrand ? 'Saving Hospital Branding...' : 'Save Logo & Theme Configuration'}
              </button>
              <button
                type="button"
                onClick={() => {
                  const parsed = parseClinicThemeConfig(st?.theme_config_json, st?.primary_color, st?.secondary_color);
                  setThemeDraft(parsed);
                  setLogoLightDraft(st?.logo_url || '');
                  setLogoDarkDraft(st?.dark_logo_url || '');
                  onFeedback('Unsaved preview changes reverted.');
                }}
                className="px-4 py-2.5 text-xs font-medium rounded-lg border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                Discard Unsaved Preview
              </button>
            </div>
          )}
        </section>

        {/* 3. CLINIC PROFILE, QR BOOKING MODE & PRESCRIPTION LETTERHEAD FORM */}
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            const fd = new FormData(e.currentTarget);
            try {
              await apiRequest('/api/clinic/settings', {
                method: 'PATCH',
                body: {
                  name: fd.get('name'),
                  phone: fd.get('phone'),
                  address: fd.get('address'),
                  defaultLanguage: fd.get('defaultLanguage'),
                  dateFormat: dateFormatDraft,
                  appointmentDurationMinutes: Number(fd.get('duration')),
                  prescriptionHeaderNote: fd.get('headerNote'),
                  prescriptionFooterNote: fd.get('footerNote'),
                  publicBookingActive: fd.get('publicBookingActive') === 'on',
                  bookingConfirmationMode: fd.get('bookingConfirmationMode'),
                  publicBookingInstructions: fd.get('publicBookingInstructions'),
                  reminderEnabled: fd.get('reminderEnabled') === 'on',
                  reminderHoursBefore: Number(fd.get('reminderHoursBefore')) || 24,
                },
              });
              onFeedback(`Clinic profile, regional date format (${dateFormatDraft}), and reminder preferences updated.`);
              await onRefreshSession();
              load();
            } catch (err: any) {
              onFeedback(err.message, true);
            }
          }}
          className="clinic-card-surface border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-4"
        >
          <h3 className="text-sm font-semibold">Clinic Profile, Regional Date Format, QR Booking Mode &amp; Letterhead Details</h3>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-medium mb-1">Clinic / Hospital Name</label>
              <input name="name" defaultValue={cl.name} className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950" />
            </div>
            <div>
              <label className="block text-xs font-medium mb-1">Contact Mobile (10 Digits)</label>
              <input name="phone" defaultValue={formatTenDigitPhone(cl.phone)} className="w-full px-3 py-2 text-sm font-mono-num rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950" />
            </div>
            <div className="md:col-span-2">
              <label className="block text-xs font-medium mb-1">Clinic Address</label>
              <input name="address" defaultValue={cl.address} className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950" />
            </div>
            <div>
              <label className="block text-xs font-medium mb-1">Default Language</label>
              <select name="defaultLanguage" defaultValue={cl.default_language} className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950">
                <option value="en">English</option>
                <option value="gu">ગુજરાતી (Gujarati)</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium mb-1">
                Regional Date Format <span className="text-slate-400 font-normal">(Applies to all calendars &amp; screens)</span>
              </label>
              <select
                name="dateFormat"
                disabled={!canManageSettings}
                value={dateFormatDraft}
                onChange={(e) => setDateFormatDraft(normalizeDateFormat(e.target.value))}
                className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
              >
                {DATE_FORMAT_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label} — {opt.regionHint}
                  </option>
                ))}
              </select>
              <p className="text-[11px] text-slate-500 mt-1">
                Live preview of today&apos;s date:{' '}
                <span className="font-mono-num font-semibold text-slate-800 dark:text-slate-200">
                  {formatDate(getTodayIsoLocal(), dateFormatDraft)}
                </span>
              </p>
            </div>
            <div>
              <label className="block text-xs font-medium mb-1">Default Slot Minutes</label>
              <input type="number" name="duration" defaultValue={st?.appointment_duration_minutes || 20} className="w-full px-3 py-2 text-sm font-mono-num rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950" />
            </div>
            <div>
              <label className="block text-xs font-medium mb-1">QR Booking Confirmation Mode</label>
              <select name="bookingConfirmationMode" defaultValue={cl.booking_confirmation_mode || 'auto_confirm'} className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950">
                <option value="auto_confirm">Auto-Confirm Available Slots</option>
                <option value="manual_approval">Pending Clinic Approval (Staff Reviews First)</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium mb-1">WhatsApp Reminder Timing (Hours Before Appointment)</label>
              <input type="number" min={1} max={168} name="reminderHoursBefore" defaultValue={st?.reminder_hours_before || 24} className="w-full px-3 py-2 text-sm font-mono-num rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950" />
            </div>
            <div className="md:col-span-2">
              <label className="block text-xs font-medium mb-1">Public QR Booking Page Instructions</label>
              <input name="publicBookingInstructions" defaultValue={cl.public_booking_instructions || ''} placeholder="e.g. Please arrive 10 minutes before your slot." className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950" />
            </div>
            <div className="md:col-span-2 flex flex-wrap items-center gap-6 text-xs">
              <label className="flex items-center gap-2">
                <input type="checkbox" name="publicBookingActive" defaultChecked={cl.public_booking_active !== 0} />
                <span>Public QR Booking Active</span>
              </label>
              <label className="flex items-center gap-2">
                <input type="checkbox" name="reminderEnabled" defaultChecked={st?.reminder_enabled !== 0} />
                <span>Schedule Automatic Appointment Reminders</span>
              </label>
            </div>
            <div className="md:col-span-2">
              <label className="block text-xs font-medium mb-1">Prescription Letterhead Subtitle</label>
              <input name="headerNote" defaultValue={st?.prescription_header_note || ''} className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950" />
            </div>
            <div className="md:col-span-2">
              <label className="block text-xs font-medium mb-1">Prescription Footer Disclaimer</label>
              <input name="footerNote" defaultValue={st?.prescription_footer_note || ''} className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950" />
            </div>
          </div>
          {canManageSettings && (
            <button type="submit" className="clinic-btn-primary px-5 py-2 text-sm font-semibold rounded-lg">
              Save Clinic Profile &amp; QR Settings
            </button>
          )}
        </form>

        {/* Custom Domains */}
        <div className="clinic-card-surface border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-4">
          <h3 className="text-sm font-semibold">Workspace URL & Custom Domains</h3>
          <p className="text-xs text-slate-500">
            Shared-domain clinic URLs work on Cloudflare Free Tier by default. Custom domains require DNS verification and Business plan entitlement (Cloudflare Custom Hostnames for SaaS has free-tier hostname caps).
          </p>
          <div className="space-y-2 text-xs">
            {(settingsData.domains ?? []).map((dom: any) => (
              <div key={dom.id} className="flex items-center justify-between py-2 border-b border-slate-100 dark:border-slate-800 font-mono-num">
                <span>{dom.hostname} ({dom.domain_type})</span>
                <span className={dom.verification_status === 'verified' ? 'text-emerald-700 dark:text-emerald-400' : 'text-amber-600'}>
                  {dom.verification_status}
                </span>
              </div>
            ))}
          </div>
          <div className="flex gap-2">
            <input value={domainInput} onChange={(e) => setDomainInput(e.target.value)} placeholder="clinic.yourdomain.in" className="flex-1 px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950" />
            <button
              type="button"
              onClick={async () => {
                try {
                  await apiRequest('/api/clinic/domains', { method: 'POST', body: { hostname: domainInput } });
                  setDomainInput('');
                  onFeedback('Custom domain registered with DNS verification token.');
                  load();
                } catch (err: any) {
                  onFeedback(err.message, true);
                }
              }}
              className="px-4 py-2 text-xs font-semibold rounded-lg border border-slate-300 dark:border-slate-700"
            >
              Add Custom Domain
            </button>
          </div>
        </div>

        {/* Time-Limited Support Grant for Super Admin */}
        <div className="clinic-card-surface border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-3">
          <div className="flex items-center gap-2">
            <Shield className="w-4 h-4 clinic-brand-text" />
            <h3 className="text-sm font-semibold">Authorize Time-Limited Support Access</h3>
          </div>
          <p className="text-xs text-slate-500">
            Platform super administrators cannot view your clinical records by default. Grant temporary 24-hour audited access only when requesting troubleshooting support.
          </p>
          <div className="flex gap-2">
            <input value={grantPurpose} onChange={(e) => setGrantPurpose(e.target.value)} placeholder="Purpose (e.g., Assist with prescription print alignment)" className="flex-1 px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950" />
            <button
              type="button"
              onClick={async () => {
                try {
                  await apiRequest('/api/clinic/support-grants', { method: 'POST', body: { purpose: grantPurpose, hours: 24 } });
                  setGrantPurpose('');
                  onFeedback('24-hour audited support access grant issued.');
                } catch (err: any) {
                  onFeedback(err.message, true);
                }
              }}
              className="clinic-btn-primary px-4 py-2 text-xs font-semibold rounded-lg whitespace-nowrap"
            >
              Grant 24h Access
            </button>
          </div>
        </div>

        {/* Interactive Logo Cropper Modal */}
        {cropperTarget && (
          <LogoCropperModal
            title={cropperTarget === 'light' ? 'Crop & Resize Primary Clinic Logo' : 'Crop & Resize Dark Theme Logo'}
            initialAspect="square"
            onClose={() => setCropperTarget(null)}
            onSave={(dataUrl) => {
              if (cropperTarget === 'light') {
                setLogoLightDraft(dataUrl);
              } else {
                setLogoDarkDraft(dataUrl);
              }
              setCropperTarget(null);
              onFeedback('Logo cropped and optimized. Click "Save Logo & Theme Configuration" to publish.');
            }}
          />
        )}
      </div>
    );
  }

  if (section === 'billing' && billingData) {
    return (
      <div className="space-y-6">
        <h2 className="text-xl font-display font-bold">Subscription & Entitlements</h2>
        <p className="text-xs text-amber-700 dark:text-amber-400">{billingData.paymentModeNotice}</p>

        <div className="clinic-card-surface border border-slate-200 dark:border-slate-800 rounded-xl p-6">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div>
              <p className="text-xs text-slate-500">Current Plan</p>
              <h3 className="text-xl font-display font-bold">{billingData.subscription?.plan_name}</h3>
              <p className="text-xs font-mono-num text-slate-500 mt-1">
                Status: {billingData.subscription?.status} · Period ends {formatDate(billingData.subscription?.current_period_end, effectiveDateFormat)}
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              {(billingData.availablePlans ?? []).map((p: any) => (
                <button
                  key={p.code}
                  type="button"
                  disabled={p.code === billingData.subscription?.plan_code}
                  onClick={async () => {
                    try {
                      await apiRequest('/api/clinic/subscription/change-plan', {
                        method: 'POST',
                        body: { planCode: p.code, billingInterval: 'monthly' },
                      });
                      onFeedback(`Switched to ${p.name} plan (manual/test mode).`);
                      load();
                      onRefreshSession();
                    } catch (err: any) {
                      onFeedback(err.message, true);
                    }
                  }}
                  className="px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-300 dark:border-slate-700 disabled:opacity-40"
                >
                  Switch to {p.name} ({formatCurrencyInr(p.price_monthly, lang, p.currency)})
                </button>
              ))}
            </div>
          </div>

          <div className="mt-6 grid grid-cols-2 md:grid-cols-3 gap-3 pt-4 border-t border-slate-200 dark:border-slate-800 text-xs">
            {(billingData.entitlements ?? []).map((e: any) => (
              <div key={e.feature_key} className="flex items-center justify-between py-1.5">
                <span className="text-slate-600 dark:text-slate-300">{e.feature_key.replace(/_/g, ' ')}</span>
                <span className="font-mono-num font-semibold">
                  {!e.is_enabled ? 'Disabled' : e.limit_value ?? 'Enabled'}
                </span>
              </div>
            ))}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <DataTable
        title="Clinic Security & Activity Audit Log"
        subtitle="Immutable record of clinic data access, branding updates, prescriptions, and exports"
        exportFileName="clinic-audit-logs"
        data={auditLogs}
        getRowKey={(l) => l.id}
        searchPlaceholder="Search timestamp, actor, role, action, entity, or outcome..."
        emptyMessage="No clinic audit logs recorded yet."
        branding={branding}
        compact
        columns={[
          {
            key: 'created_at',
            header: 'Timestamp',
            exportValue: (l) => formatDateTime(l.created_at, effectiveDateFormat),
            render: (l) => (
              <span className="font-mono-num text-xs text-slate-500">
                {formatDateTime(l.created_at, effectiveDateFormat)}
              </span>
            ),
          },
          {
            key: 'actor',
            header: 'Actor',
            exportValue: (l) => l.actor_name || l.actor_email || l.actor_role || 'System',
            render: (l) => (
              <span className="text-xs">{l.actor_name || l.actor_email || l.actor_role || 'System'}</span>
            ),
          },
          {
            key: 'action',
            header: 'Action & Entity',
            exportValue: (l) => `${l.action} (${l.entity_type || ''})`,
            render: (l) => (
              <span className="font-mono-num text-xs">
                {l.action} ({l.entity_type})
              </span>
            ),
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
    </div>
  );
};
