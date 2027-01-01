import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  LayoutDashboard,
  Users,
  Calendar,
  CalendarClock,
  Stethoscope,
  FileText,
  Bell,
  UserCog,
  BarChart3,
  Settings,
  CreditCard,
  Shield,
  LogOut,
  Menu,
  X,
  Plus,
  AlertTriangle,
  PanelLeftClose,
  PanelLeftOpen,
  RefreshCw,
  MessageSquare,
  ChevronLeft,
  ChevronRight,
  Clock,
  Trash2,
  Pencil,
  Search,
  UserPlus,
} from 'lucide-react';
import { apiRequest } from '../lib/api.ts';
import type { Language } from '../i18n/translations.ts';
import { TRANSLATIONS } from '../i18n/translations.ts';
import { parseClinicThemeConfig, resolveClinicLogoUrl } from '../lib/clinicTheme.ts';
import type { ClinicPrintBranding } from '../lib/pdf.ts';
import { formatTenDigitPhone, sanitizeTenDigits, toCanonicalIndianPhone } from '../lib/phone.ts';
import { formatTime12h, formatTimeRange12h } from '../lib/time.ts';
import {
  calculateAgeLabel,
  formatDate,
  getLastVisitSummary,
  getTodayIsoLocal,
  normalizeDateFormat,
} from '../lib/date.ts';
import { ClinicClinicalPanels } from './ClinicClinicalPanels.tsx';
import { ClinicAdminPanels } from './ClinicAdminPanels.tsx';
import { DoctorAvailabilityPanel } from './DoctorAvailabilityPanel.tsx';
import { IndianPhoneInput } from './IndianPhoneInput.tsx';
import { DateInput } from './DateInput.tsx';
import { UpcharDeskLogo } from './UpcharDeskLogo.tsx';
import { DataTable } from './DataTable.tsx';
import { AppointmentWhatsAppDrawer } from './AppointmentWhatsAppDrawer.tsx';
import { ThemeLanguageControls } from './ThemeLanguageControls.tsx';

type SectionId =
  | 'dashboard'
  | 'patients'
  | 'appointments'
  | 'availability'
  | 'consultations'
  | 'prescriptions'
  | 'notifications'
  | 'staff'
  | 'reports'
  | 'settings'
  | 'billing'
  | 'audit';

interface DoctorCalendarDay {
  date: string;
  dayOfWeek: number;
  status: 'available' | 'full' | 'closed' | 'unavailable';
  availableCount: number;
  totalCount: number;
  windows: Array<{ startTime: string; endTime: string }>;
  note?: string;
}

const BOOK_CAL_HEADERS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

function shiftBookingMonth(ym: string, delta: number): string {
  const [y, m] = ym.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1 + delta, 1));
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}`;
}

function formatBookingMonthLabel(ym: string): string {
  const [y, m] = ym.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, 1));
  return dt.toLocaleString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' });
}

interface Props {
  session: any;
  lang: Language;
  setLang: (l: Language) => void;
  theme: 'light' | 'dark' | 'system';
  resolvedTheme: 'light' | 'dark';
  setTheme: (th: 'light' | 'dark' | 'system') => void;
  onLogout: () => void;
  onRefreshSession: () => Promise<void>;
}

export const ClinicWorkspace: React.FC<Props> = ({
  session,
  lang,
  setLang,
  theme,
  resolvedTheme,
  setTheme,
  onLogout,
  onRefreshSession,
}) => {
  const t = TRANSLATIONS[lang];
  const permissions: string[] = session.permissions ?? [];
  const clinic = session.activeClinic;
  const dateFormat = normalizeDateFormat(clinic?.date_format);

  const activeLogoUrl = resolveClinicLogoUrl(clinic, resolvedTheme);
  const clinicThemeCfg = useMemo(
    () => parseClinicThemeConfig(clinic?.theme_config_json, clinic?.primary_color, clinic?.secondary_color),
    [clinic?.theme_config_json, clinic?.primary_color, clinic?.secondary_color]
  );
  const clinicBranding: ClinicPrintBranding = useMemo(
    () => ({
      clinicName: clinic?.name || t.brand,
      logoUrl: clinic?.logo_url || null,
      primaryColor: clinicThemeCfg.light.primary,
      secondaryColor: clinicThemeCfg.light.secondary,
      subtitle: clinic?.city ? `${clinic.city}${clinic.state ? `, ${clinic.state}` : ''}` : undefined,
    }),
    [clinic?.name, clinic?.logo_url, clinic?.city, clinic?.state, clinicThemeCfg.light.primary, clinicThemeCfg.light.secondary, t.brand]
  );

  const [section, setSection] = useState<SectionId>('dashboard');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [feedback, setFeedback] = useState<{ msg: string; isError?: boolean } | null>(null);

  // Dashboard state
  const todayIso = getTodayIsoLocal();
  const firstOfMonthIso = `${todayIso.slice(0, 7)}-01`;
  const [dashView, setDashView] = useState<'today' | 'checked_report'>('today');
  const [dashDate, setDashDate] = useState(todayIso);
  const [dashDoctor, setDashDoctor] = useState('');
  const [dashboard, setDashboard] = useState<any>(null);

  // Unrestricted From-To Date Checked Patients Report on Home Dashboard (no 3/6-month cap)
  const [checkedFrom, setCheckedFrom] = useState(firstOfMonthIso);
  const [checkedTo, setCheckedTo] = useState(todayIso);
  const [checkedAllTime, setCheckedAllTime] = useState(false);
  const [checkedDoctorId, setCheckedDoctorId] = useState('');
  const [checkedStatus, setCheckedStatus] = useState<'consulted' | 'all' | 'completed' | 'cancelled' | 'no_show'>('consulted');
  const [checkedReport, setCheckedReport] = useState<any>(null);
  const [loadingCheckedReport, setLoadingCheckedReport] = useState(false);

  // Patients state
  const canDeletePatients =
    permissions.includes('patients.manage') &&
    ['clinic_owner', 'clinic_admin', 'doctor'].includes(session.roleCode ?? '');
  const [patients, setPatients] = useState<any[]>([]);
  const [showNewPatient, setShowNewPatient] = useState(false);
  const [savingPatient, setSavingPatient] = useState(false);
  const savingPatientRef = useRef(false);
  const [deletePatientTarget, setDeletePatientTarget] = useState<any>(null);
  const [deletingPatient, setDeletingPatient] = useState(false);
  const [exactDuplicateHits, setExactDuplicateHits] = useState<any[]>([]);
  const [sharedPhoneHits, setSharedPhoneHits] = useState<any[]>([]);
  const [selectedPatient, setSelectedPatient] = useState<any>(null);
  const [editingPatient, setEditingPatient] = useState(false);
  const [savingEditPatient, setSavingEditPatient] = useState(false);
  const [editPatForm, setEditPatForm] = useState({
    fullName: '',
    phone: '',
    email: '',
    dateOfBirth: '',
    gender: '' as '' | 'female' | 'male' | 'other' | 'prefer_not_to_say',
    preferredLanguage: 'en' as 'en' | 'gu',
    address: '',
    emergencyContactName: '',
    emergencyContactPhone: '',
    allergies: '',
    existingConditions: '',
    currentMedicines: '',
    medicalSurgicalHistory: '',
    familyHistory: '',
  });
  const [patForm, setPatForm] = useState({
    fullName: '',
    phone: '',
    email: '',
    dateOfBirth: '',
    gender: '' as '' | 'female' | 'male' | 'other' | 'prefer_not_to_say',
    address: '',
    preferredLanguage: lang as 'en' | 'gu',
    allergies: '',
    existingConditions: '',
    currentMedicines: '',
    consentWhatsapp: false,
  });

  // Appointments state
  const [calMode, setCalMode] = useState<'day' | 'week' | 'month'>('day');
  const [calDate, setCalDate] = useState(todayIso);
  const [appointments, setAppointments] = useState<any[]>([]);
  const [showBookModal, setShowBookModal] = useState(false);
  const [bookPatientSearch, setBookPatientSearch] = useState('');
  const [cancelTarget, setCancelTarget] = useState<any>(null);
  const [cancelNote, setCancelNote] = useState('');
  const [timelineApptId, setTimelineApptId] = useState<string | null>(null);
  const [refreshingLive, setRefreshingLive] = useState(false);
  const [bookForm, setBookForm] = useState({
    patientId: '',
    doctorId: '',
    appointmentDate: '',
    startTime: '',
    visitType: 'new_consultation' as 'new_consultation' | 'follow_up' | 'panchakarma' | 'teleconsult',
    reason: '',
  });

  const filteredBookPatients = useMemo(() => {
    const q = bookPatientSearch.trim().toLowerCase();
    if (!q) return patients;
    const qDigits = q.replace(/\D/g, '');
    return patients.filter((p) => {
      const nameMatch = String(p.full_name ?? '').toLowerCase().includes(q);
      const codeMatch = String(p.patient_code ?? '').toLowerCase().includes(q);
      const phone10 = formatTenDigitPhone(p.phone);
      const phoneMatch =
        (qDigits.length > 0 && phone10.includes(qDigits)) ||
        String(p.phone ?? '').toLowerCase().includes(q);
      return nameMatch || codeMatch || phoneMatch;
    });
  }, [patients, bookPatientSearch]);
  const [bookCalMonth, setBookCalMonth] = useState(() => new Date().toISOString().slice(0, 7));
  const [bookCalDays, setBookCalDays] = useState<DoctorCalendarDay[]>([]);
  const [loadingBookCal, setLoadingBookCal] = useState(false);
  const [availableSlots, setAvailableSlots] = useState<Array<{ startTime: string; endTime: string; available: boolean }>>([]);
  const [slotWindows, setSlotWindows] = useState<Array<{ startTime: string; endTime: string }>>([]);
  const [loadingBookSlots, setLoadingBookSlots] = useState(false);
  const [slotNotice, setSlotNotice] = useState('');

  const showToast = (msg: string, isError = false) => {
    setFeedback({ msg, isError });
    window.setTimeout(() => setFeedback(null), 5000);
  };

  const loadDashboard = async () => {
    try {
      const params = new URLSearchParams({ date: dashDate });
      if (dashDoctor) params.set('doctorId', dashDoctor);
      const res = await apiRequest(`/api/clinic/dashboard?${params.toString()}`);
      setDashboard(res);
      if (!bookForm.doctorId && res.doctors?.[0]?.id) {
        setBookForm((prev) => ({ ...prev, doctorId: res.doctors[0].id }));
      }
    } catch (err: any) {
      showToast(err.message, true);
    }
  };

  const loadPatients = async () => {
    try {
      const res = await apiRequest<{ patients: any[] }>('/api/patients?limit=500');
      setPatients(res.patients);
    } catch (err: any) {
      showToast(err.message, true);
    }
  };

  const loadAppointments = async () => {
    try {
      const base = new Date(`${calDate}T00:00:00Z`);
      let from = calDate;
      let to = calDate;
      if (calMode === 'week') {
        const end = new Date(base.getTime() + 6 * 86400_000);
        to = end.toISOString().slice(0, 10);
      } else if (calMode === 'month') {
        from = `${calDate.slice(0, 7)}-01`;
        const endM = new Date(Date.UTC(base.getUTCFullYear(), base.getUTCMonth() + 1, 0));
        to = endM.toISOString().slice(0, 10);
      }
      const res = await apiRequest<{ appointments: any[] }>(`/api/appointments?from=${from}&to=${to}`);
      setAppointments(res.appointments);
    } catch (err: any) {
      showToast(err.message, true);
    }
  };

  const loadCheckedPatientsReport = async () => {
    setLoadingCheckedReport(true);
    try {
      const params = new URLSearchParams();
      if (checkedAllTime) {
        params.set('allTime', '1');
      } else {
        if (checkedFrom) params.set('from', checkedFrom);
        if (checkedTo) params.set('to', checkedTo);
      }
      if (checkedDoctorId) params.set('doctorId', checkedDoctorId);
      if (checkedStatus && checkedStatus !== 'all') params.set('status', checkedStatus);
      const res = await apiRequest(`/api/clinic/reports/doctor-consultations?${params.toString()}`);
      setCheckedReport(res);
    } catch (err: any) {
      showToast(err.message, true);
    } finally {
      setLoadingCheckedReport(false);
    }
  };

  useEffect(() => {
    loadDashboard();
    loadPatients();
  }, [dashDate, dashDoctor]);

  useEffect(() => {
    if (section === 'dashboard' && dashView === 'checked_report') {
      loadCheckedPatientsReport();
    }
  }, [section, dashView, checkedFrom, checkedTo, checkedAllTime, checkedDoctorId, checkedStatus]);

  useEffect(() => {
    if (section === 'patients') {
      loadPatients();
    } else if (section === 'appointments') {
      loadAppointments();
      loadDashboard();
      loadPatients();
    }
  }, [section, calMode, calDate]);

  // Automatic 20-second polling while on Dashboard Today's Queue or Appointments so incoming QR bookings & WhatsApp replies appear without page reload
  useEffect(() => {
    if ((section === 'dashboard' && dashView === 'today') || section === 'appointments') {
      const id = window.setInterval(() => {
        if (section === 'dashboard' && dashView === 'today') {
          loadDashboard();
        } else if (section === 'appointments') {
          loadAppointments();
        }
      }, 20_000);
      return () => window.clearInterval(id);
    }
    return undefined;
  }, [section, dashView, dashDate, dashDoctor, calMode, calDate]);

  const handleManualRefresh = async () => {
    setRefreshingLive(true);
    try {
      await loadDashboard();
      if (section === 'appointments') await loadAppointments();
    } finally {
      setRefreshingLive(false);
    }
  };

  // Load selected doctor's monthly availability calendar whenever Book Appointment is open or doctor/month changes
  useEffect(() => {
    if (!showBookModal || !bookForm.doctorId) {
      setBookCalDays([]);
      return;
    }
    let cancelled = false;
    setLoadingBookCal(true);
    apiRequest<{ days: DoctorCalendarDay[] }>(
      `/api/appointments/doctor-calendar?doctorId=${encodeURIComponent(bookForm.doctorId)}&month=${encodeURIComponent(bookCalMonth)}`
    )
      .then((res) => {
        if (cancelled) return;
        const days = res.days ?? [];
        setBookCalDays(days);
        setBookForm((prev) => {
          const currentDay = days.find((d) => d.date === prev.appointmentDate);
          const currentStillOpen =
            currentDay && currentDay.date >= todayIso && currentDay.status === 'available';
          if (currentStillOpen) return prev;
          const firstOpen = days.find((d) => d.date >= todayIso && d.status === 'available');
          return {
            ...prev,
            appointmentDate: firstOpen ? firstOpen.date : '',
            startTime: '',
          };
        });
      })
      .catch(() => {
        if (!cancelled) {
          setBookCalDays([]);
          setBookForm((prev) => ({ ...prev, appointmentDate: '', startTime: '' }));
        }
      })
      .finally(() => {
        if (!cancelled) setLoadingBookCal(false);
      });
    return () => {
      cancelled = true;
    };
  }, [showBookModal, bookForm.doctorId, bookCalMonth, todayIso]);

  // Load slots ONLY for a valid selected doctor + open date
  useEffect(() => {
    if (!showBookModal || !bookForm.doctorId || !bookForm.appointmentDate) {
      setAvailableSlots([]);
      setSlotWindows([]);
      setSlotNotice('');
      return;
    }
    let cancelled = false;
    setLoadingBookSlots(true);
    apiRequest<{
      slots: Array<{ startTime: string; endTime: string; available: boolean }>;
      closedReason?: string;
      windows?: Array<{ startTime: string; endTime: string }>;
    }>(
      `/api/appointments/slots?doctorId=${encodeURIComponent(bookForm.doctorId)}&date=${encodeURIComponent(bookForm.appointmentDate)}`
    )
      .then((res) => {
        if (cancelled) return;
        setAvailableSlots(res.slots ?? []);
        setSlotWindows(res.windows ?? []);
        setSlotNotice(res.closedReason || '');
      })
      .catch(() => {
        if (!cancelled) {
          setAvailableSlots([]);
          setSlotWindows([]);
        }
      })
      .finally(() => {
        if (!cancelled) setLoadingBookSlots(false);
      });
    return () => {
      cancelled = true;
    };
  }, [showBookModal, bookForm.doctorId, bookForm.appointmentDate]);

  const handleStatusChange = async (apptId: string, status: string, cancellationReason?: string) => {
    try {
      await apiRequest(`/api/appointments/${apptId}`, {
        method: 'PATCH',
        body: cancellationReason ? { status, cancellationReason } : { status },
      });
      showToast(`Appointment marked as ${status.replace('_', ' ')}.`);
      loadDashboard();
      if (section === 'appointments') loadAppointments();
    } catch (err: any) {
      showToast(err.message, true);
    }
  };

  const handleConfirmCancelWithNote = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!cancelTarget) return;
    await handleStatusChange(cancelTarget.id, 'cancelled', cancelNote.trim() || 'Cancelled by clinic');
    setCancelTarget(null);
    setCancelNote('');
  };

  const handleCheckDuplicate = async (phoneDigits: string, fullName: string) => {
    const formattedPhone = phoneDigits.length === 10 ? toCanonicalIndianPhone(phoneDigits) : phoneDigits;
    if (phoneDigits.length < 8 && fullName.trim().length < 3) {
      setExactDuplicateHits([]);
      setSharedPhoneHits([]);
      return;
    }
    try {
      const res = await apiRequest<{
        potentialDuplicates: any[];
        exactDuplicates?: any[];
        sharedPhoneMembers?: any[];
      }>('/api/patients/check-duplicate', {
        method: 'POST',
        body: { phone: formattedPhone, fullName },
      });
      setExactDuplicateHits(res.exactDuplicates ?? []);
      setSharedPhoneHits(res.sharedPhoneMembers ?? []);
    } catch {
      // ignore check error
    }
  };

  const handleCreatePatient = async (e: React.FormEvent) => {
    e.preventDefault();
    if (savingPatientRef.current) return;
    if (patForm.phone.length !== 10) {
      showToast('Please enter a valid 10-digit mobile number after +91.', true);
      return;
    }
    savingPatientRef.current = true;
    setSavingPatient(true);
    try {
      const res = await apiRequest<{ patientCode: string }>('/api/patients', {
        method: 'POST',
        body: {
          ...patForm,
          fullName: patForm.fullName.trim(),
          phone: toCanonicalIndianPhone(patForm.phone),
        },
      });
      setShowNewPatient(false);
      setExactDuplicateHits([]);
      setSharedPhoneHits([]);
      setPatForm({
        fullName: '',
        phone: '',
        email: '',
        dateOfBirth: '',
        gender: '',
        address: '',
        preferredLanguage: lang,
        allergies: '',
        existingConditions: '',
        currentMedicines: '',
        consentWhatsapp: false,
      });
      showToast(`Patient registered (${res.patientCode}).`);
      loadPatients();
    } catch (err: any) {
      showToast(err.message, true);
    } finally {
      savingPatientRef.current = false;
      setSavingPatient(false);
    }
  };

  const handleConfirmDeletePatient = async () => {
    if (!deletePatientTarget || deletingPatient) return;
    setDeletingPatient(true);
    try {
      await apiRequest(`/api/patients/${deletePatientTarget.id}`, {
        method: 'DELETE',
      });
      if (selectedPatient?.patient?.id === deletePatientTarget.id) {
        setSelectedPatient(null);
        setEditingPatient(false);
      }
      showToast(`Patient ${deletePatientTarget.full_name} (${deletePatientTarget.patient_code}) deleted.`);
      setDeletePatientTarget(null);
      loadPatients();
      loadDashboard();
    } catch (err: any) {
      showToast(err.message, true);
    } finally {
      setDeletingPatient(false);
    }
  };

  const openPatientDetail = async (id: string) => {
    try {
      const detail = await apiRequest(`/api/patients/${id}`);
      setEditingPatient(false);
      setSelectedPatient(detail);
    } catch (err: any) {
      showToast(err.message, true);
    }
  };

  const startEditPatient = () => {
    if (!selectedPatient?.patient) return;
    const p = selectedPatient.patient;
    setEditPatForm({
      fullName: String(p.full_name ?? ''),
      phone: sanitizeTenDigits(String(p.phone ?? '')),
      email: String(p.email ?? ''),
      dateOfBirth: String(p.date_of_birth ?? ''),
      gender: (p.gender ?? '') as '' | 'female' | 'male' | 'other' | 'prefer_not_to_say',
      preferredLanguage: (p.preferred_language === 'gu' ? 'gu' : 'en') as 'en' | 'gu',
      address: String(p.address ?? ''),
      emergencyContactName: String(p.emergency_contact_name ?? ''),
      emergencyContactPhone: sanitizeTenDigits(String(p.emergency_contact_phone ?? '')),
      allergies: String(p.allergies ?? ''),
      existingConditions: String(p.existing_conditions ?? ''),
      currentMedicines: String(p.current_medicines ?? ''),
      medicalSurgicalHistory: String(p.medical_surgical_history ?? ''),
      familyHistory: String(p.family_history ?? ''),
    });
    setEditingPatient(true);
  };

  const handleSaveEditPatient = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedPatient?.patient?.id || savingEditPatient) return;
    const trimmedName = editPatForm.fullName.trim().replace(/\s+/g, ' ');
    if (trimmedName.length < 2) {
      showToast('Please enter a valid patient full name.', true);
      return;
    }
    if (editPatForm.phone.length !== 10) {
      showToast('Please enter a valid 10-digit mobile number after +91.', true);
      return;
    }
    setSavingEditPatient(true);
    try {
      const payload: Record<string, unknown> = {
        fullName: trimmedName,
        phone: toCanonicalIndianPhone(editPatForm.phone),
        email: editPatForm.email.trim(),
        dateOfBirth: editPatForm.dateOfBirth,
        gender: editPatForm.gender,
        preferredLanguage: editPatForm.preferredLanguage,
        address: editPatForm.address.trim(),
        emergencyContactName: editPatForm.emergencyContactName.trim(),
        emergencyContactPhone: editPatForm.emergencyContactPhone
          ? toCanonicalIndianPhone(editPatForm.emergencyContactPhone) || editPatForm.emergencyContactPhone.trim()
          : '',
      };
      if (selectedPatient.canSeeClinical) {
        payload.allergies = editPatForm.allergies.trim();
        payload.existingConditions = editPatForm.existingConditions.trim();
        payload.currentMedicines = editPatForm.currentMedicines.trim();
        payload.medicalSurgicalHistory = editPatForm.medicalSurgicalHistory.trim();
        payload.familyHistory = editPatForm.familyHistory.trim();
      }
      const res = await apiRequest<{ ok: boolean; patient?: any; familyMembers?: any[] }>(
        `/api/patients/${selectedPatient.patient.id}`,
        {
          method: 'PATCH',
          body: payload,
        }
      );
      setSelectedPatient((prev: any) =>
        prev
          ? {
              ...prev,
              patient: res.patient ?? prev.patient,
              familyMembers: res.familyMembers ?? prev.familyMembers,
            }
          : prev
      );
      setEditingPatient(false);
      showToast('Patient details updated.');
      loadPatients();
      loadDashboard();
    } catch (err: any) {
      showToast(err.message, true);
    } finally {
      setSavingEditPatient(false);
    }
  };

  const startRegisterFamilyMember = (rawPhone: string) => {
    const tenDigits = sanitizeTenDigits(rawPhone);
    setShowBookModal(false);
    setSection('patients');
    setShowNewPatient(true);
    setExactDuplicateHits([]);
    setPatForm((prev) => ({
      ...prev,
      fullName: '',
      phone: tenDigits,
      email: '',
      dateOfBirth: '',
      gender: '',
      allergies: '',
      existingConditions: '',
      currentMedicines: '',
    }));
    if (tenDigits.length === 10) {
      handleCheckDuplicate(tenDigits, '');
    }
  };

  const handleBookAppointment = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const res = await apiRequest<{ queueNumber: number }>('/api/appointments', {
        method: 'POST',
        body: bookForm,
      });
      setShowBookModal(false);
      setBookPatientSearch('');
      showToast(`Appointment booked (Queue #${res.queueNumber}).`);
      loadDashboard();
      loadAppointments();
    } catch (err: any) {
      showToast(err.message, true);
    }
  };

  const rawNavItems: Array<{ id: SectionId; label: string; icon: React.ReactNode; perm?: string }> = [
    { id: 'dashboard', label: t.nav.dashboard, icon: <LayoutDashboard className="w-4 h-4" /> },
    { id: 'patients', label: t.nav.patients, icon: <Users className="w-4 h-4" />, perm: 'patients.view' },
    { id: 'appointments', label: t.nav.appointments, icon: <Calendar className="w-4 h-4" />, perm: 'appointments.view' },
    { id: 'availability', label: 'Doctor Availability', icon: <CalendarClock className="w-4 h-4" />, perm: 'appointments.view' },
    { id: 'consultations', label: t.nav.consultations, icon: <Stethoscope className="w-4 h-4" />, perm: 'consultations.view' },
    { id: 'prescriptions', label: t.nav.prescriptions, icon: <FileText className="w-4 h-4" />, perm: 'prescriptions.view' },
    { id: 'notifications', label: t.nav.notifications, icon: <Bell className="w-4 h-4" />, perm: 'notifications.view' },
    { id: 'staff', label: t.nav.staff, icon: <UserCog className="w-4 h-4" />, perm: 'staff.view' },
    { id: 'reports', label: t.nav.reports, icon: <BarChart3 className="w-4 h-4" />, perm: 'reports.view' },
    { id: 'settings', label: t.nav.settings, icon: <Settings className="w-4 h-4" />, perm: 'clinic.settings.view' },
    { id: 'billing', label: t.nav.billing, icon: <CreditCard className="w-4 h-4" />, perm: 'billing.manage' },
    { id: 'audit', label: t.nav.audit, icon: <Shield className="w-4 h-4" />, perm: 'clinic.audit.view' },
  ];
  const navItems = rawNavItems.filter((item) => !item.perm || permissions.includes(item.perm));

  return (
    <div className="min-h-screen clinic-workspace-surface flex">
      {/* Sidebar */}
      <aside
        className={`no-print fixed inset-y-0 left-0 z-40 clinic-sidebar-surface border-r border-slate-200 dark:border-slate-800 flex flex-col justify-between transition-all lg:translate-x-0 lg:static ${
          sidebarCollapsed ? 'lg:w-20 w-64' : 'w-64'
        } ${mobileMenuOpen ? 'translate-x-0' : '-translate-x-full'}`}
      >
        <div>
          <div className={`h-16 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-2 ${sidebarCollapsed ? 'lg:px-3 px-4' : 'px-4'}`}>
            <div className={`flex items-center gap-2.5 min-w-0 ${sidebarCollapsed ? 'lg:mx-auto' : ''}`}>
              {activeLogoUrl ? (
                <img
                  src={activeLogoUrl}
                  alt={clinic?.name || 'Clinic logo'}
                  className="h-9 max-w-[110px] rounded-md object-contain shrink-0"
                />
              ) : (
                <UpcharDeskLogo variant="icon" className="h-8 w-8 shrink-0" decorative={!sidebarCollapsed} />
              )}
              {!sidebarCollapsed && (
                <div className="min-w-0">
                  <p className="font-display font-bold text-sm truncate clinic-brand-text">
                    {clinic?.name || t.brand}
                  </p>
                  <p className="text-[11px] text-slate-500 truncate font-mono-num">
                    {session.roleCode} · {clinic?.city}
                  </p>
                </div>
              )}
            </div>
            <button
              type="button"
              onClick={() => setMobileMenuOpen(false)}
              className="lg:hidden p-1.5 text-slate-500"
              aria-label="Close sidebar"
            >
              <X className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() => setSidebarCollapsed((prev) => !prev)}
              className="hidden lg:inline-flex p-1.5 rounded-md text-slate-500 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 shrink-0"
              aria-label={sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
              title={sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            >
              {sidebarCollapsed ? <PanelLeftOpen className="w-4 h-4" /> : <PanelLeftClose className="w-4 h-4" />}
            </button>
          </div>

          <nav className="p-3 space-y-1">
            {navItems.map((item) => (
              <button
                key={item.id}
                type="button"
                title={sidebarCollapsed ? item.label : undefined}
                onClick={() => {
                  setSection(item.id);
                  setMobileMenuOpen(false);
                }}
                className={`w-full flex items-center gap-2.5 px-3 py-2 text-sm rounded-lg transition-colors text-left ${
                  sidebarCollapsed ? 'lg:justify-center lg:px-2' : ''
                } ${
                  section === item.id
                    ? 'clinic-nav-active'
                    : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800/70 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                {item.icon}
                <span className={`truncate ${sidebarCollapsed ? 'lg:hidden' : ''}`}>{item.label}</span>
              </button>
            ))}
          </nav>
        </div>

        {/* Sidebar Footer: White-label or Platform Brand, Language, Theme & Sign Out */}
        <div className="p-4 border-t border-slate-200 dark:border-slate-800 space-y-3 text-xs">
          {!sidebarCollapsed ? (
            <>
              <div className="flex items-center justify-between gap-2 pb-2 border-b border-slate-100 dark:border-slate-800/80">
                {activeLogoUrl ? (
                  <div className="flex items-center gap-2 min-w-0">
                    <img src={activeLogoUrl} alt={clinic?.name || 'Clinic logo'} className="h-6 max-w-[90px] object-contain shrink-0" />
                    <span className="text-[11px] font-semibold truncate clinic-brand-text">{clinic?.name}</span>
                  </div>
                ) : (
                  <UpcharDeskLogo variant="horizontal" className="h-7 w-auto" />
                )}
              </div>
              <div className="pt-2 flex items-center justify-between gap-2">
                <span className="truncate font-medium text-slate-700 dark:text-slate-300">{session.user.full_name}</span>
                <button
                  type="button"
                  onClick={onLogout}
                  className="inline-flex items-center gap-1 text-slate-500 hover:text-red-600 whitespace-nowrap"
                >
                  <LogOut className="w-3.5 h-3.5" />
                  {t.nav.signOut}
                </button>
              </div>
            </>
          ) : (
            <div className="flex flex-col items-center gap-3">
              {activeLogoUrl ? (
                <img src={activeLogoUrl} alt={clinic?.name || 'Clinic logo'} className="h-7 w-7 object-contain rounded" />
              ) : (
                <UpcharDeskLogo variant="icon" className="h-7 w-7" decorative />
              )}
              <button
                type="button"
                onClick={onLogout}
                title={t.nav.signOut}
                aria-label={t.nav.signOut}
                className="p-2 rounded-lg text-slate-500 hover:text-red-600 hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                <LogOut className="w-4 h-4" />
              </button>
            </div>
          )}
        </div>
      </aside>

      {/* Main Content */}
      <div className="flex-1 min-w-0 flex flex-col">
        {/* Top Bar (Contextual Breadcrumb + 1 Primary Action) */}
        <header className="no-print h-16 px-6 clinic-card-surface border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-4 sticky top-0 z-20">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              className="lg:hidden p-2 rounded-lg border border-slate-200 dark:border-slate-800"
              aria-label="Open menu"
            >
              <Menu className="w-4 h-4" />
            </button>
            {activeLogoUrl ? (
              <img src={activeLogoUrl} alt={clinic?.name || 'Clinic logo'} className="lg:hidden h-7 max-w-[90px] object-contain" />
            ) : (
              <UpcharDeskLogo variant="icon" className="lg:hidden h-7 w-7" decorative />
            )}
            <p className="text-sm text-slate-500 dark:text-slate-400 truncate">
              <span className="font-semibold clinic-brand-text">{clinic?.name}</span>
              <span className="mx-2">/</span>
              <span className="font-semibold text-slate-900 dark:text-white capitalize">{section}</span>
            </p>
          </div>

          <div className="flex items-center gap-2.5 shrink-0">
            <ThemeLanguageControls lang={lang} setLang={setLang} theme={theme} setTheme={setTheme} />
            {permissions.includes('appointments.manage') && (
              <button
                type="button"
                onClick={() => {
                  setSection('appointments');
                  setShowBookModal(true);
                }}
                className="clinic-btn-primary inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-lg transition-colors whitespace-nowrap shrink-0"
              >
                <Plus className="w-4 h-4" />
                {t.dashboard.quickBook}
              </button>
            )}
          </div>
        </header>

        <main className="flex-1 p-6 max-w-7xl w-full mx-auto space-y-6">
          {feedback && (
            <div
              role="status"
              className={`no-print px-4 py-3 rounded-lg border text-sm ${
                feedback.isError
                  ? 'border-red-300 bg-red-50 dark:bg-red-950/40 text-red-800 dark:text-red-300'
                  : 'border-emerald-300 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-900 dark:text-emerald-300'
              }`}
            >
              {feedback.msg}
            </div>
          )}

          {/* DASHBOARD SECTION */}
          {section === 'dashboard' && (
            <div className="space-y-6">
              <div className="no-print flex flex-wrap items-center justify-between gap-4">
                <div className="space-y-2">
                  <h1 className="text-xl font-display font-bold">{t.dashboard.title}</h1>
                  <div className="inline-flex p-1 bg-slate-200/70 dark:bg-slate-900 rounded-lg text-xs">
                    <button
                      type="button"
                      onClick={() => setDashView('today')}
                      className={`px-3 py-1.5 rounded-md font-semibold transition-colors ${
                        dashView === 'today'
                          ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-xs'
                          : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                      }`}
                    >
                      Today&apos;s Queue &amp; Overview
                    </button>
                    <button
                      type="button"
                      onClick={() => setDashView('checked_report')}
                      className={`px-3 py-1.5 rounded-md font-semibold transition-colors ${
                        dashView === 'checked_report'
                          ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-xs'
                          : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                      }`}
                    >
                      Checked Patients Report (Any Date Range)
                    </button>
                  </div>
                </div>

                {dashView === 'today' && (
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={handleManualRefresh}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800"
                    >
                      <RefreshCw className={`w-3.5 h-3.5 ${refreshingLive ? 'animate-spin' : ''}`} />
                      Refresh
                    </button>
                    <DateInput
                      value={dashDate}
                      onChange={setDashDate}
                      format={dateFormat}
                      compact
                      ariaLabel="Dashboard date"
                      className="w-40"
                    />
                    <select
                      value={dashDoctor}
                      onChange={(e) => setDashDoctor(e.target.value)}
                      className="px-3 py-1.5 text-xs rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                    >
                      <option value="">{t.dashboard.allDoctors}</option>
                      {(dashboard?.doctors ?? []).map((d: any) => (
                        <option key={d.id} value={d.id}>{d.display_name}</option>
                      ))}
                    </select>
                  </div>
                )}
              </div>

              {dashView === 'today' && dashboard && (
                <>
                  {(Number(dashboard.stats.waitingTenPlusCount || 0) > 0 || Number(dashboard.stats.pendingApproval || 0) > 0) && (
                    <div className="no-print flex flex-wrap items-center justify-between gap-3 px-4 py-3 rounded-xl border border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-950/30 text-xs text-amber-900 dark:text-amber-200">
                      <div className="flex items-center gap-2">
                        <AlertTriangle className="w-4 h-4 shrink-0" />
                        <span>
                          {Number(dashboard.stats.waitingTenPlusCount || 0) > 0 && (
                            <strong>{dashboard.stats.waitingTenPlusCount} patient(s) reported waiting 10+ minutes. </strong>
                          )}
                          {Number(dashboard.stats.pendingApproval || 0) > 0 && (
                            <span>{dashboard.stats.pendingApproval} QR booking(s) pending clinic approval.</span>
                          )}
                        </span>
                      </div>
                      <span className="font-mono-num text-[11px] opacity-80">Auto-refreshes every 20s</span>
                    </div>
                  )}

                  <div className="no-print grid grid-cols-2 md:grid-cols-5 gap-4">
                    {[
                      [t.dashboard.todayAppointments, dashboard.stats.todayTotal],
                      ['QR Bookings Today', dashboard.stats.qrBookingsToday ?? 0],
                      ['Pending Approval', dashboard.stats.pendingApproval ?? 0],
                      ['Patient Arrived (WA)', dashboard.stats.patientReportedArrived ?? 0],
                      ['Waiting 10+ Min', dashboard.stats.waitingTenPlusCount ?? 0],
                      [t.dashboard.checkedIn, dashboard.stats.checkedIn],
                      [t.dashboard.completed, dashboard.stats.completed],
                      [t.dashboard.cancelledMissed, dashboard.stats.cancelledOrNoShow],
                      [t.dashboard.upcoming, dashboard.stats.upcomingCount],
                      [t.dashboard.failedNotifications, dashboard.stats.failedNotifications],
                    ].map(([label, val]) => (
                      <div key={String(label)} className="clinic-card-surface p-4 border border-slate-200 dark:border-slate-800 rounded-xl">
                        <p className="text-xs text-slate-500 dark:text-slate-400 truncate">{label}</p>
                        <p className={`mt-1.5 font-mono-num text-2xl font-bold ${label === 'Waiting 10+ Min' && Number(val) > 0 ? 'text-amber-700 dark:text-amber-400' : ''}`}>
                          {val}
                        </p>
                      </div>
                    ))}
                  </div>

                  {/* Live Queue DataTable */}
                  <DataTable
                    title={`Appointment Queue (${formatDate(dashDate, dateFormat)})`}
                    subtitle={`Timezone: ${clinic?.timezone || 'Asia/Kolkata'} · QR bookings & WhatsApp check-in updates sync automatically`}
                    exportFileName={`appointment-queue-${dashDate}`}
                    data={dashboard.todayAppointments ?? []}
                    getRowKey={(a) => a.id}
                    searchPlaceholder="Search patient name, 10-digit mobile, booking ref, code, doctor, token, reason, or status..."
                    emptyMessage={t.dashboard.noAppointmentsToday}
                    branding={clinicBranding}
                    columns={[
                      {
                        key: 'start_time',
                        header: 'Time / Ref',
                        exportValue: (a) => `${formatTimeRange12h(a.start_time, a.end_time, ' - ')} (Token #${a.queue_number || '-'} / ${a.booking_reference || ''})`,
                        render: (a) => (
                          <div className="font-mono-num text-xs">
                            <p className="font-semibold">{formatTimeRange12h(a.start_time, a.end_time)}</p>
                            <p className="text-slate-500">
                              Token #{a.queue_number || '—'}
                              {a.booking_source === 'qr_public_booking' ? ' · QR' : ''}
                            </p>
                            {a.booking_reference && (
                              <p className="text-[11px] text-slate-400">{a.booking_reference}</p>
                            )}
                          </div>
                        ),
                      },
                      {
                        key: 'patient_name',
                        header: 'Patient & Mobile',
                        exportValue: (a) => `${a.patient_name} (${a.patient_code}) | ${formatTenDigitPhone(a.patient_phone)}`,
                        render: (a) => (
                          <div>
                            <p className="font-medium">{a.patient_name}</p>
                            <p className="text-xs font-mono-num text-slate-500">{a.patient_code} · {formatTenDigitPhone(a.patient_phone)}</p>
                            {a.booked_on_behalf === 1 && a.booked_by_name && (
                              <p className="text-[11px] text-slate-500">
                                Booked by {a.booked_by_name}{a.booked_by_relation ? ` (${a.booked_by_relation})` : ''}
                              </p>
                            )}
                          </div>
                        ),
                      },
                      {
                        key: 'doctor_name',
                        header: 'Doctor & Reason',
                        exportValue: (a) => `${a.doctor_name} | ${a.reason || a.visit_type || ''}`,
                        render: (a) => (
                          <div className="text-xs">
                            <p className="font-medium">{a.doctor_name}</p>
                            <p className="text-slate-500 line-clamp-1">{a.reason || a.visit_type}</p>
                          </div>
                        ),
                      },
                      {
                        key: 'status',
                        header: 'Status & Arrival',
                        exportValue: (a) =>
                          [
                            String(a.status || '').replace('_', ' '),
                            a.arrival_status === 'patient_reported_arrived' ? 'Patient Reported Arrived' : '',
                            a.waiting_10_plus_minutes === 1 ? 'Waiting 10+ min' : '',
                            a.latest_whatsapp_status ? `WA: ${a.latest_whatsapp_status}` : '',
                          ]
                            .filter(Boolean)
                            .join(' | '),
                        render: (a) => (
                          <div className="text-xs space-y-0.5">
                            <p
                              className={`font-medium ${
                                a.status === 'completed'
                                  ? 'text-emerald-700 dark:text-emerald-400'
                                  : a.status === 'cancelled' || a.status === 'no_show'
                                    ? 'text-red-600'
                                    : a.status === 'requested'
                                      ? 'text-amber-700 dark:text-amber-400 font-semibold'
                                      : 'text-slate-700 dark:text-slate-200'
                              }`}
                            >
                              {a.status === 'requested' ? 'Pending Approval' : String(a.status || '').replace('_', ' ')}
                            </p>
                            {a.arrival_status === 'patient_reported_arrived' && a.status !== 'checked_in' && (
                              <p className="text-[11px] font-semibold text-sky-700 dark:text-sky-400">
                                Patient Reported Arrived
                              </p>
                            )}
                            {a.waiting_10_plus_minutes === 1 && (
                              <p className="text-[11px] font-bold text-amber-700 dark:text-amber-400">
                                Waiting 10+ min!
                              </p>
                            )}
                            {a.latest_whatsapp_status && (
                              <p className="text-[11px] font-mono-num text-slate-500">
                                WA: {a.latest_whatsapp_status}
                              </p>
                            )}
                          </div>
                        ),
                      },
                      {
                        key: 'actions',
                        header: 'Workflow Actions',
                        isAction: true,
                        align: 'right',
                        render: (a) => (
                          <div className="text-xs space-x-2 whitespace-nowrap">
                            {a.status === 'requested' && (
                              <button type="button" onClick={() => handleStatusChange(a.id, 'confirmed')} className="text-emerald-700 dark:text-emerald-400 font-semibold hover:underline">
                                Approve
                              </button>
                            )}
                            {a.status === 'confirmed' && (
                              <button type="button" onClick={() => handleStatusChange(a.id, 'checked_in')} className="clinic-brand-text font-medium hover:underline">
                                {a.arrival_status === 'patient_reported_arrived' ? 'Verify Arrival' : t.appointments.checkIn}
                              </button>
                            )}
                            {(a.status === 'checked_in' || a.status === 'confirmed') && permissions.includes('consultations.manage') && (
                              <button type="button" onClick={() => handleStatusChange(a.id, 'in_consultation')} className="font-medium hover:underline">
                                {t.appointments.startConsult}
                              </button>
                            )}
                            {a.status === 'in_consultation' && (
                              <button type="button" onClick={() => handleStatusChange(a.id, 'completed')} className="text-emerald-700 dark:text-emerald-400 font-medium hover:underline">
                                {t.appointments.complete}
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => setTimelineApptId(a.id)}
                              className="inline-flex items-center gap-1 text-slate-600 dark:text-slate-300 hover:underline"
                            >
                              <MessageSquare className="w-3 h-3" />
                              WhatsApp
                            </button>
                            {!['completed', 'cancelled', 'no_show'].includes(a.status) && (
                              <button
                                type="button"
                                onClick={() => {
                                  setCancelTarget(a);
                                  setCancelNote('');
                                }}
                                className="text-red-600 hover:underline"
                              >
                                {t.appointments.cancel}
                              </button>
                            )}
                          </div>
                        ),
                      },
                    ]}
                  />
                </>
              )}

              {/* UNRESTRICTED FROM-DATE TO TO-DATE DOCTOR CHECKED PATIENTS REPORT */}
              {dashView === 'checked_report' && (
                <div className="space-y-6">
                  <div className="no-print clinic-card-surface border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-4">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div>
                        <h2 className="text-sm font-display font-bold">
                          Doctor Checked Patients Report — Anytime Date Range
                        </h2>
                        <p className="text-xs text-slate-500 mt-0.5">
                          Select any From Date and To Date (or All Time — no 3-month or 6-month limit) to see total patients checked and search, sort, or export every patient record.
                        </p>
                      </div>
                      <div className="inline-flex flex-wrap p-0.5 bg-slate-100 dark:bg-slate-800 rounded-lg text-[11px] gap-0.5">
                        {[
                          {
                            label: 'Today',
                            active: !checkedAllTime && checkedFrom === todayIso && checkedTo === todayIso,
                            onClick: () => {
                              setCheckedAllTime(false);
                              setCheckedFrom(todayIso);
                              setCheckedTo(todayIso);
                            },
                          },
                          {
                            label: 'This Month',
                            active: !checkedAllTime && checkedFrom === firstOfMonthIso && checkedTo === todayIso,
                            onClick: () => {
                              setCheckedAllTime(false);
                              setCheckedFrom(firstOfMonthIso);
                              setCheckedTo(todayIso);
                            },
                          },
                          {
                            label: 'Last Month',
                            active: false,
                            onClick: () => {
                              const now = new Date();
                              const prevStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1)).toISOString().slice(0, 10);
                              const prevEnd = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 0)).toISOString().slice(0, 10);
                              setCheckedAllTime(false);
                              setCheckedFrom(prevStart);
                              setCheckedTo(prevEnd);
                            },
                          },
                          {
                            label: 'This Year',
                            active: !checkedAllTime && checkedFrom === `${todayIso.slice(0, 4)}-01-01` && checkedTo === todayIso,
                            onClick: () => {
                              setCheckedAllTime(false);
                              setCheckedFrom(`${todayIso.slice(0, 4)}-01-01`);
                              setCheckedTo(todayIso);
                            },
                          },
                          {
                            label: 'All Time',
                            active: checkedAllTime,
                            onClick: () => {
                              setCheckedAllTime(true);
                            },
                          },
                        ].map((btn) => (
                          <button
                            key={btn.label}
                            type="button"
                            onClick={btn.onClick}
                            className={`px-2.5 py-1 rounded-md font-medium transition-colors ${
                              btn.active
                                ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-white shadow-xs'
                                : 'text-slate-600 dark:text-slate-300 hover:bg-white/70 dark:hover:bg-slate-700/60'
                            }`}
                          >
                            {btn.label}
                          </button>
                        ))}
                      </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                      <div>
                        <label className="block text-[11px] font-medium text-slate-500 mb-1">From Date ({dateFormat})</label>
                        <DateInput
                          value={checkedFrom}
                          onChange={(val) => {
                            setCheckedAllTime(false);
                            setCheckedFrom(val);
                          }}
                          format={dateFormat}
                          compact
                          ariaLabel="From Date"
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] font-medium text-slate-500 mb-1">To Date ({dateFormat})</label>
                        <DateInput
                          value={checkedTo}
                          onChange={(val) => {
                            setCheckedAllTime(false);
                            setCheckedTo(val);
                          }}
                          format={dateFormat}
                          compact
                          ariaLabel="To Date"
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] font-medium text-slate-500 mb-1">Doctor</label>
                        <select
                          value={checkedDoctorId}
                          onChange={(e) => setCheckedDoctorId(e.target.value)}
                          className="w-full px-3 py-2 text-xs rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                        >
                          <option value="">All Clinic Doctors</option>
                          {(checkedReport?.doctors ?? dashboard?.doctors ?? []).map((d: any) => (
                            <option key={d.id} value={d.id}>{d.display_name}</option>
                          ))}
                        </select>
                      </div>
                      <div>
                        <label className="block text-[11px] font-medium text-slate-500 mb-1">Visit Status Filter</label>
                        <select
                          value={checkedStatus}
                          onChange={(e) => setCheckedStatus(e.target.value as any)}
                          className="w-full px-3 py-2 text-xs rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                        >
                          <option value="consulted">Checked / Consulted Only</option>
                          <option value="all">All Appointments (Checked + Booked + Cancelled)</option>
                          <option value="completed">Completed Only</option>
                          <option value="cancelled">Cancelled Only</option>
                          <option value="no_show">No-Show Only</option>
                        </select>
                      </div>
                    </div>
                  </div>

                  {loadingCheckedReport && !checkedReport ? (
                    <div className="p-8 text-center text-xs text-slate-500">Loading patient records...</div>
                  ) : (
                    checkedReport && (
                      <>
                        <div className="no-print grid grid-cols-2 lg:grid-cols-4 gap-4">
                          {[
                            ['Patients Checked', checkedReport.summary?.totalConsulted ?? 0],
                            ['Unique Patients Seen', checkedReport.summary?.uniquePatientsConsulted ?? 0],
                            ['Total Scheduled in Period', checkedReport.summary?.totalScheduled ?? 0],
                            ['Active OPD Days', checkedReport.summary?.activeDays ?? 0],
                          ].map(([label, val]) => (
                            <div key={String(label)} className="clinic-card-surface p-5 border border-slate-200 dark:border-slate-800 rounded-xl">
                              <p className="text-xs text-slate-500 dark:text-slate-400">{label}</p>
                              <p className="mt-1.5 font-mono-num text-2xl font-bold clinic-brand-text">{val}</p>
                            </div>
                          ))}
                        </div>

                        <DataTable
                          title={`Checked Patients Record (${checkedAllTime ? 'All Time' : `${checkedFrom ? formatDate(checkedFrom, dateFormat) : 'Start'} to ${checkedTo ? formatDate(checkedTo, dateFormat) : 'Present'}`})`}
                          subtitle={`Showing ${(checkedReport.detailedConsultations ?? []).length} matching record(s) · Unrestricted history`}
                          exportFileName={`checked-patients-${checkedAllTime ? 'all-time' : `${checkedFrom}-to-${checkedTo}`}`}
                          data={checkedReport.detailedConsultations ?? []}
                          getRowKey={(r) => r.id}
                          searchPlaceholder="Search by patient name, 10-digit mobile, Patient ID, doctor, date, status, or complaint..."
                          emptyMessage="No patient records found for the selected date range and filter."
                          branding={clinicBranding}
                          columns={[
                            {
                              key: 'appointment_date',
                              header: 'Date & Time',
                              exportValue: (r) => `${formatDate(r.appointment_date, dateFormat)} ${formatTimeRange12h(r.start_time, r.end_time, ' - ')}`,
                              render: (r) => (
                                <div className="font-mono-num text-xs">
                                  <p className="font-semibold">{formatDate(r.appointment_date, dateFormat)}</p>
                                  <p className="text-slate-500">{formatTimeRange12h(r.start_time, r.end_time)}</p>
                                </div>
                              ),
                            },
                            {
                              key: 'patient_code',
                              header: 'Patient ID',
                              exportValue: (r) => r.patient_code,
                              render: (r) => <span className="font-mono-num text-xs font-semibold">{r.patient_code}</span>,
                            },
                            {
                              key: 'patient_name',
                              header: 'Patient Name',
                              exportValue: (r) => r.patient_name,
                              render: (r) => <span className="font-medium">{r.patient_name}</span>,
                            },
                            {
                              key: 'patient_phone',
                              header: 'Mobile Number',
                              exportValue: (r) => formatTenDigitPhone(r.patient_phone),
                              render: (r) => (
                                <span className="font-mono-num text-xs">{formatTenDigitPhone(r.patient_phone) || '—'}</span>
                              ),
                            },
                            {
                              key: 'doctor_name',
                              header: 'Doctor',
                              exportValue: (r) => r.doctor_name,
                              render: (r) => <span className="text-xs">{r.doctor_name}</span>,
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
                              header: 'Complaint / Visit Notes',
                              exportValue: (r) =>
                                [r.chief_complaint || r.reason || r.visit_type, r.cancellation_reason ? `Cancelled: ${r.cancellation_reason}` : '']
                                  .filter(Boolean)
                                  .join(' | ') || '—',
                              render: (r) => (
                                <div className="text-xs max-w-xs">
                                  <p className="text-slate-700 dark:text-slate-300 line-clamp-2">
                                    {r.chief_complaint || r.reason || r.visit_type || '—'}
                                  </p>
                                  {r.cancellation_reason && (
                                    <p className="text-[11px] text-red-600 dark:text-red-400 mt-0.5">
                                      Cancel Note: {r.cancellation_reason}
                                    </p>
                                  )}
                                </div>
                              ),
                            },
                          ]}
                        />
                      </>
                    )
                  )}
                </div>
              )}
            </div>
          )}

          {/* PATIENTS SECTION */}
          {section === 'patients' && (
            <div className="space-y-6">
              <div className="no-print flex flex-wrap items-center justify-between gap-4">
                <div>
                  <h1 className="text-xl font-display font-bold">{t.patients.title}</h1>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Instant multi-column search by Patient Name, Mobile Number, Patient ID, Email, DOB, Allergies, or Language — with View All, CSV &amp; Branded PDF migration export.
                  </p>
                </div>
                {permissions.includes('patients.manage') && (
                  <button
                    type="button"
                    onClick={() => setShowNewPatient(!showNewPatient)}
                    className="clinic-btn-primary inline-flex items-center gap-1.5 px-4 py-2 text-sm font-medium rounded-lg whitespace-nowrap"
                  >
                    <Plus className="w-4 h-4" />
                    {t.patients.registerNew}
                  </button>
                )}
              </div>

              {showNewPatient && (
                <form onSubmit={handleCreatePatient} className="no-print clinic-card-surface border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-4">
                  {exactDuplicateHits.length > 0 && (
                    <div className="p-3.5 rounded-lg border border-amber-300 bg-amber-50 dark:bg-amber-950/40 text-amber-900 dark:text-amber-200 text-xs flex items-start gap-2">
                      <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                      <div className="space-y-1">
                        <p className="font-semibold">{t.patients.duplicateWarning}</p>
                        <p className="font-mono-num">
                          Existing record:{' '}
                          {exactDuplicateHits.map((m) => `${m.full_name} (${m.patient_code}, ${formatTenDigitPhone(m.phone)})`).join(' · ')}
                        </p>
                        <div className="flex flex-wrap gap-2 pt-0.5">
                          {exactDuplicateHits.map((m) => (
                            <button
                              key={m.id}
                              type="button"
                              onClick={() => openPatientDetail(m.id)}
                              className="underline font-semibold hover:opacity-80"
                            >
                              Open {m.full_name} ({m.patient_code})
                            </button>
                          ))}
                        </div>
                      </div>
                    </div>
                  )}

                  {exactDuplicateHits.length === 0 && sharedPhoneHits.length > 0 && (
                    <div className="p-3.5 rounded-lg border border-sky-200 dark:border-sky-800 bg-sky-50 dark:bg-sky-950/40 text-sky-900 dark:text-sky-200 text-xs flex items-start gap-2">
                      <Users className="w-4 h-4 shrink-0 mt-0.5 text-sky-600 dark:text-sky-400" />
                      <div>
                        <p className="font-semibold">Shared family mobile number — new family member allowed</p>
                        <p className="mt-0.5 text-sky-800 dark:text-sky-300">
                          Already linked to this number:{' '}
                          <span className="font-mono-num font-medium">
                            {sharedPhoneHits.map((m) => `${m.full_name} (${m.patient_code})`).join(', ')}
                          </span>
                          . You can save this new family member normally and search all family members by mobile number.
                        </p>
                      </div>
                    </div>
                  )}

                  <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-slate-200 dark:border-slate-800">
                    <div>
                      <h2 className="text-sm font-display font-bold">New Patient Registration</h2>
                      <p className="text-xs text-slate-500 mt-0.5">
                        Registration date is recorded automatically. Type the birth date directly using your keyboard ({dateFormat}) or pick from the calendar.
                      </p>
                    </div>
                    <div className="inline-flex items-center gap-2 px-3 py-1.5 rounded-lg bg-slate-100 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-xs">
                      <span className="text-slate-500 font-medium">Registration Date (Auto):</span>
                      <span className="font-mono-num font-bold text-slate-900 dark:text-white">
                        {formatDate(todayIso, dateFormat)}
                      </span>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                    <div>
                      <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                        {t.patients.fullName} *
                      </label>
                      <input
                        required
                        placeholder={t.patients.fullName}
                        value={patForm.fullName}
                        onBlur={() => handleCheckDuplicate(patForm.phone, patForm.fullName)}
                        onChange={(e) => setPatForm({ ...patForm, fullName: e.target.value })}
                        className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                        Mobile Number *
                      </label>
                      <IndianPhoneInput
                        value={patForm.phone}
                        onChange={(digits) => setPatForm({ ...patForm, phone: digits })}
                        onBlur={() => handleCheckDuplicate(patForm.phone, patForm.fullName)}
                        placeholder="10-digit mobile number"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                        Email <span className="text-slate-400 font-normal">(Optional)</span>
                      </label>
                      <input
                        type="email"
                        placeholder="Email (optional — for report delivery)"
                        value={patForm.email}
                        onChange={(e) => setPatForm({ ...patForm, email: e.target.value })}
                        className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                      />
                    </div>

                    <div>
                      <div className="flex items-center justify-between gap-2 mb-1">
                        <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                          Date of Birth ({dateFormat})
                        </label>
                        {calculateAgeLabel(patForm.dateOfBirth) && (
                          <span className="px-2 py-0.5 rounded bg-emerald-50 dark:bg-emerald-950/60 border border-emerald-200 dark:border-emerald-800 text-[11px] font-mono-num font-semibold text-emerald-800 dark:text-emerald-300">
                            Age: {calculateAgeLabel(patForm.dateOfBirth)}
                          </span>
                        )}
                      </div>
                      <DateInput
                        value={patForm.dateOfBirth}
                        onChange={(val) => setPatForm({ ...patForm, dateOfBirth: val })}
                        format={dateFormat}
                        isBirthDate
                        max={todayIso}
                        ariaLabel="Date of Birth"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                        Gender
                      </label>
                      <select
                        value={patForm.gender}
                        onChange={(e) => setPatForm({ ...patForm, gender: e.target.value as any })}
                        className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                      >
                        <option value="">{t.patients.gender}</option>
                        <option value="female">Female</option>
                        <option value="male">Male</option>
                        <option value="other">Other</option>
                        <option value="prefer_not_to_say">Prefer not to say</option>
                      </select>
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                        Preferred Language
                      </label>
                      <select
                        value={patForm.preferredLanguage}
                        onChange={(e) => setPatForm({ ...patForm, preferredLanguage: e.target.value as any })}
                        className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                      >
                        <option value="en">English</option>
                        <option value="gu">ગુજરાતી (Gujarati)</option>
                      </select>
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                        {t.patients.address}
                      </label>
                      <input
                        placeholder={t.patients.address}
                        value={patForm.address}
                        onChange={(e) => setPatForm({ ...patForm, address: e.target.value })}
                        className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                        {t.patients.allergies}
                      </label>
                      <input
                        placeholder={t.patients.allergies}
                        value={patForm.allergies}
                        onChange={(e) => setPatForm({ ...patForm, allergies: e.target.value })}
                        className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                        {t.patients.conditions}
                      </label>
                      <input
                        placeholder={t.patients.conditions}
                        value={patForm.existingConditions}
                        onChange={(e) => setPatForm({ ...patForm, existingConditions: e.target.value })}
                        className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                      />
                    </div>
                    <div className="md:col-span-3">
                      <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                        {t.patients.currentMedicines}
                      </label>
                      <input
                        placeholder={t.patients.currentMedicines}
                        value={patForm.currentMedicines}
                        onChange={(e) => setPatForm({ ...patForm, currentMedicines: e.target.value })}
                        className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                      />
                    </div>
                  </div>
                  <label className="flex items-center gap-2 text-xs text-slate-600 dark:text-slate-300">
                    <input type="checkbox" checked={patForm.consentWhatsapp} onChange={(e) => setPatForm({ ...patForm, consentWhatsapp: e.target.checked })} />
                    <span>Patient explicitly opted in to WhatsApp appointment/medicine notifications</span>
                  </label>
                  <div className="flex gap-2">
                    <button
                      type="submit"
                      disabled={savingPatient}
                      className="clinic-btn-primary px-5 py-2 text-sm font-semibold rounded-lg disabled:opacity-60 disabled:cursor-not-allowed"
                    >
                      {savingPatient ? 'Saving Patient...' : 'Save Patient'}
                    </button>
                    <button
                      type="button"
                      disabled={savingPatient}
                      onClick={() => setShowNewPatient(false)}
                      className="px-4 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 disabled:opacity-50"
                    >
                      Cancel
                    </button>
                  </div>
                </form>
              )}

              <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
                <div className={selectedPatient ? 'lg:col-span-7' : 'lg:col-span-12'}>
                  <DataTable
                    title="Patient Registry"
                    subtitle={`Complete clinic patient directory (${patients.length} registered)`}
                    exportFileName="clinic-patients-registry"
                    data={patients}
                    getRowKey={(p) => p.id}
                    searchPlaceholder="Search by patient name, cell phone, Patient ID, email, DOB, gender, or language..."
                    emptyMessage="No patients registered in this clinic yet."
                    branding={clinicBranding}
                    columns={[
                      {
                        key: 'patient_code',
                        header: 'Patient ID',
                        exportValue: (p) => p.patient_code,
                        render: (p) => <span className="font-mono-num text-xs font-semibold">{p.patient_code}</span>,
                      },
                      {
                        key: 'full_name',
                        header: 'Patient Name',
                        exportValue: (p) => p.full_name,
                        render: (p) => (
                          <div>
                            <button
                              type="button"
                              onClick={() => openPatientDetail(p.id)}
                              title={`View ${p.full_name}'s record`}
                              className="text-left font-medium clinic-brand-text hover:underline"
                            >
                              {p.full_name}
                            </button>
                            {p.email && <p className="text-xs text-slate-500">{p.email}</p>}
                          </div>
                        ),
                      },
                      {
                        key: 'phone',
                        header: 'Mobile Number',
                        exportValue: (p) => formatTenDigitPhone(p.phone),
                        render: (p) => <span className="font-mono-num text-xs">{formatTenDigitPhone(p.phone)}</span>,
                      },
                      {
                        key: 'demographics',
                        header: 'DOB / Age / Gender',
                        exportValue: (p) => {
                          const dobStr = p.date_of_birth ? formatDate(p.date_of_birth, dateFormat) : '';
                          const ageStr = calculateAgeLabel(p.date_of_birth);
                          return [dobStr ? (ageStr ? `${dobStr} (${ageStr})` : dobStr) : '', p.gender].filter(Boolean).join(' / ') || '—';
                        },
                        render: (p) => {
                          const dobStr = p.date_of_birth ? formatDate(p.date_of_birth, dateFormat) : '';
                          const ageStr = calculateAgeLabel(p.date_of_birth);
                          return (
                            <span className="text-xs font-mono-num text-slate-600 dark:text-slate-300">
                              {dobStr || '—'}
                              {ageStr ? ` (${ageStr})` : ''}
                              {p.gender ? ` · ${p.gender}` : ''}
                            </span>
                          );
                        },
                      },
                      {
                        key: 'last_visited',
                        header: 'Last Visited',
                        sortValue: (p) => p.last_visited_date || '',
                        exportValue: (p) => {
                          const summary = getLastVisitSummary(p.last_visited_date);
                          if (!summary.hasVisited) return 'No visits yet';
                          const formatted = formatDate(summary.isoDate, dateFormat);
                          const visits = Number(p.total_visits ?? 0);
                          return `${formatted} (${summary.elapsedLabel}${visits > 0 ? `, ${visits} visit${visits === 1 ? '' : 's'}` : ''})`;
                        },
                        render: (p) => {
                          const summary = getLastVisitSummary(p.last_visited_date);
                          const visits = Number(p.total_visits ?? 0);
                          if (!summary.hasVisited) {
                            return (
                              <div className="text-xs">
                                <p className="text-slate-400">No visits yet</p>
                                {p.registered_at && (
                                  <p className="text-[11px] font-mono-num text-slate-400">
                                    Reg: {formatDate(p.registered_at, dateFormat)}
                                  </p>
                                )}
                              </div>
                            );
                          }
                          return (
                            <div className="text-xs">
                              <p className="font-mono-num font-medium text-slate-800 dark:text-slate-200 whitespace-nowrap">
                                {formatDate(summary.isoDate, dateFormat)}
                                {visits > 0 && (
                                  <span className="ml-1.5 text-[11px] font-normal text-slate-500">
                                    ({visits} visit{visits === 1 ? '' : 's'})
                                  </span>
                                )}
                              </p>
                              <p
                                className={`text-[11px] whitespace-nowrap ${
                                  summary.caseType === 'new_case_due'
                                    ? 'text-amber-700 dark:text-amber-400 font-medium'
                                    : 'text-slate-500 dark:text-slate-400'
                                }`}
                              >
                                {summary.elapsedLabel}
                              </p>
                            </div>
                          );
                        },
                      },
                      {
                        key: 'case_status',
                        header: 'Case Status',
                        exportValue: (p) => getLastVisitSummary(p.last_visited_date).caseLabel,
                        render: (p) => {
                          const summary = getLastVisitSummary(p.last_visited_date);
                          const badgeClass =
                            summary.caseType === 'new_case_due'
                              ? 'bg-amber-50 dark:bg-amber-950/50 text-amber-800 dark:text-amber-300 border-amber-300 dark:border-amber-800'
                              : summary.caseType === 'follow_up'
                                ? 'bg-emerald-50 dark:bg-emerald-950/50 text-emerald-800 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800'
                                : 'bg-slate-100 dark:bg-slate-800/80 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700';
                          return (
                            <span
                              className={`inline-flex items-center px-2 py-0.5 rounded border text-[11px] font-semibold whitespace-nowrap ${badgeClass}`}
                            >
                              {summary.caseLabel}
                            </span>
                          );
                        },
                      },
                      {
                        key: 'preferred_language',
                        header: 'Language',
                        exportValue: (p) => (p.preferred_language === 'gu' ? 'ગુજરાતી' : 'English'),
                        render: (p) => <span className="text-xs">{p.preferred_language === 'gu' ? 'ગુજરાતી' : 'English'}</span>,
                      },
                      {
                        key: 'actions',
                        header: 'Actions',
                        isAction: true,
                        align: 'right',
                        render: (p) => (
                          <div className="inline-flex items-center justify-end gap-3">
                            <button
                              type="button"
                              onClick={() => openPatientDetail(p.id)}
                              className="text-xs font-medium clinic-brand-text hover:underline whitespace-nowrap"
                            >
                              Open Record
                            </button>
                            {canDeletePatients && (
                              <button
                                type="button"
                                onClick={() => setDeletePatientTarget(p)}
                                title={`Delete ${p.full_name}`}
                                className="inline-flex items-center gap-1 text-xs font-medium text-red-600 dark:text-red-400 hover:underline whitespace-nowrap"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                                Delete
                              </button>
                            )}
                          </div>
                        ),
                      },
                    ]}
                  />
                </div>

                {selectedPatient && (
                  <div className="no-print lg:col-span-5 clinic-card-surface border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-5 self-start">
                    <div className="flex items-start justify-between gap-2 pb-3 border-b border-slate-200 dark:border-slate-800">
                      <div className="min-w-0">
                        <div className="flex items-center gap-2 flex-wrap">
                          <h3 className="font-display font-bold text-base truncate">{selectedPatient.patient.full_name}</h3>
                          <span className="px-2 py-0.5 rounded text-[11px] font-medium bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300">
                            {editingPatient ? 'Edit Mode' : 'View Mode'}
                          </span>
                        </div>
                        <p className="text-xs font-mono-num text-slate-500 mt-0.5">
                          {selectedPatient.patient.patient_code} · {formatTenDigitPhone(selectedPatient.patient.phone)}
                        </p>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        {!editingPatient && permissions.includes('patients.manage') && (
                          <button
                            type="button"
                            onClick={startEditPatient}
                            className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium rounded-lg border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800"
                          >
                            <Pencil className="w-3.5 h-3.5" />
                            Edit
                          </button>
                        )}
                        {!editingPatient && canDeletePatients && (
                          <button
                            type="button"
                            onClick={() => setDeletePatientTarget(selectedPatient.patient)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/40 rounded-lg"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                            Delete
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => {
                            setEditingPatient(false);
                            setSelectedPatient(null);
                          }}
                          className="p-1 text-slate-500 hover:text-slate-700 dark:hover:text-slate-300"
                          aria-label="Close patient record"
                        >
                          <X className="w-4 h-4" />
                        </button>
                      </div>
                    </div>

                    {editingPatient ? (
                      <form onSubmit={handleSaveEditPatient} className="space-y-3.5 text-xs">
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                          <div className="sm:col-span-2">
                            <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                              {t.patients.fullName} *
                            </label>
                            <input
                              required
                              value={editPatForm.fullName}
                              onChange={(e) => setEditPatForm({ ...editPatForm, fullName: e.target.value })}
                              placeholder="Patient full name"
                              className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                            />
                          </div>
                          <div className="sm:col-span-2">
                            <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                              Mobile Number *
                            </label>
                            <IndianPhoneInput
                              value={editPatForm.phone}
                              onChange={(digits) => setEditPatForm({ ...editPatForm, phone: digits })}
                              placeholder="10-digit mobile number"
                            />
                            <p className="text-[11px] text-slate-500 mt-1">
                              Family members may share the same mobile number.
                            </p>
                          </div>
                          <div className="sm:col-span-2">
                            <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                              Email <span className="text-slate-400 font-normal">(Optional)</span>
                            </label>
                            <input
                              type="email"
                              value={editPatForm.email}
                              onChange={(e) => setEditPatForm({ ...editPatForm, email: e.target.value })}
                              placeholder="Email (optional)"
                              className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                            />
                          </div>
                          <div className="sm:col-span-2">
                            <div className="flex items-center justify-between gap-2 mb-1">
                              <label className="block font-medium text-slate-700 dark:text-slate-300">
                                Date of Birth ({dateFormat})
                              </label>
                              {calculateAgeLabel(editPatForm.dateOfBirth) && (
                                <span className="px-2 py-0.5 rounded bg-emerald-50 dark:bg-emerald-950/60 border border-emerald-200 dark:border-emerald-800 text-[11px] font-mono-num font-semibold text-emerald-800 dark:text-emerald-300">
                                  Age: {calculateAgeLabel(editPatForm.dateOfBirth)}
                                </span>
                              )}
                            </div>
                            <DateInput
                              value={editPatForm.dateOfBirth}
                              onChange={(val) => setEditPatForm({ ...editPatForm, dateOfBirth: val })}
                              format={dateFormat}
                              isBirthDate
                              max={todayIso}
                              ariaLabel="Edit Patient Date of Birth"
                            />
                          </div>
                          <div>
                            <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                              Gender
                            </label>
                            <select
                              value={editPatForm.gender}
                              onChange={(e) => setEditPatForm({ ...editPatForm, gender: e.target.value as any })}
                              className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                            >
                              <option value="">Not specified</option>
                              <option value="female">Female</option>
                              <option value="male">Male</option>
                              <option value="other">Other</option>
                              <option value="prefer_not_to_say">Prefer not to say</option>
                            </select>
                          </div>
                          <div>
                            <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                              Preferred Language
                            </label>
                            <select
                              value={editPatForm.preferredLanguage}
                              onChange={(e) => setEditPatForm({ ...editPatForm, preferredLanguage: e.target.value as any })}
                              className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                            >
                              <option value="en">English</option>
                              <option value="gu">ગુજરાતી (Gujarati)</option>
                            </select>
                          </div>
                          <div className="sm:col-span-2">
                            <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                              {t.patients.address}
                            </label>
                            <input
                              value={editPatForm.address}
                              onChange={(e) => setEditPatForm({ ...editPatForm, address: e.target.value })}
                              placeholder="Address"
                              className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                            />
                          </div>
                          <div>
                            <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                              Emergency Contact Name
                            </label>
                            <input
                              value={editPatForm.emergencyContactName}
                              onChange={(e) => setEditPatForm({ ...editPatForm, emergencyContactName: e.target.value })}
                              placeholder="Contact person"
                              className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                            />
                          </div>
                          <div>
                            <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                              Emergency Contact Phone
                            </label>
                            <input
                              value={editPatForm.emergencyContactPhone}
                              onChange={(e) => setEditPatForm({ ...editPatForm, emergencyContactPhone: sanitizeTenDigits(e.target.value) })}
                              placeholder="10-digit mobile"
                              inputMode="numeric"
                              maxLength={10}
                              className="w-full px-3 py-2 text-sm font-mono-num rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                            />
                          </div>

                          {selectedPatient.canSeeClinical && (
                            <>
                              <div className="sm:col-span-2 pt-2 border-t border-slate-200 dark:border-slate-800">
                                <p className="font-semibold text-slate-700 dark:text-slate-300">Clinical Details</p>
                              </div>
                              <div className="sm:col-span-2">
                                <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                                  {t.patients.allergies}
                                </label>
                                <input
                                  value={editPatForm.allergies}
                                  onChange={(e) => setEditPatForm({ ...editPatForm, allergies: e.target.value })}
                                  placeholder="Known allergies"
                                  className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                                />
                              </div>
                              <div className="sm:col-span-2">
                                <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                                  {t.patients.conditions}
                                </label>
                                <input
                                  value={editPatForm.existingConditions}
                                  onChange={(e) => setEditPatForm({ ...editPatForm, existingConditions: e.target.value })}
                                  placeholder="Existing conditions"
                                  className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                                />
                              </div>
                              <div className="sm:col-span-2">
                                <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                                  {t.patients.currentMedicines}
                                </label>
                                <input
                                  value={editPatForm.currentMedicines}
                                  onChange={(e) => setEditPatForm({ ...editPatForm, currentMedicines: e.target.value })}
                                  placeholder="Current medicines"
                                  className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                                />
                              </div>
                              <div className="sm:col-span-2">
                                <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                                  Medical / Surgical History
                                </label>
                                <textarea
                                  rows={2}
                                  value={editPatForm.medicalSurgicalHistory}
                                  onChange={(e) => setEditPatForm({ ...editPatForm, medicalSurgicalHistory: e.target.value })}
                                  placeholder="Past medical or surgical history"
                                  className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                                />
                              </div>
                              <div className="sm:col-span-2">
                                <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                                  Family History
                                </label>
                                <textarea
                                  rows={2}
                                  value={editPatForm.familyHistory}
                                  onChange={(e) => setEditPatForm({ ...editPatForm, familyHistory: e.target.value })}
                                  placeholder="Relevant family medical history"
                                  className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                                />
                              </div>
                            </>
                          )}
                        </div>

                        <div className="flex items-center gap-2 pt-2">
                          <button
                            type="submit"
                            disabled={savingEditPatient}
                            className="clinic-btn-primary px-4 py-2 text-xs font-semibold rounded-lg disabled:opacity-60"
                          >
                            {savingEditPatient ? 'Saving Changes...' : 'Save Changes'}
                          </button>
                          <button
                            type="button"
                            disabled={savingEditPatient}
                            onClick={() => setEditingPatient(false)}
                            className="px-4 py-2 text-xs font-medium rounded-lg border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-50"
                          >
                            Cancel
                          </button>
                        </div>
                      </form>
                    ) : (
                      <>
                        <div className="grid grid-cols-2 gap-3 text-xs p-3.5 rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800">
                          <div>
                            <span className="text-slate-500 block">Date of Birth &amp; Age</span>
                            <span className="font-mono-num font-semibold">
                              {selectedPatient.patient.date_of_birth
                                ? `${formatDate(selectedPatient.patient.date_of_birth, dateFormat)}${
                                    calculateAgeLabel(selectedPatient.patient.date_of_birth)
                                      ? ` (${calculateAgeLabel(selectedPatient.patient.date_of_birth)})`
                                      : ''
                                  }`
                                : '—'}
                            </span>
                          </div>
                          <div>
                            <span className="text-slate-500 block">Registered On</span>
                            <span className="font-mono-num font-semibold">
                              {formatDate(selectedPatient.patient.registered_at || selectedPatient.patient.created_at, dateFormat) || '—'}
                            </span>
                          </div>
                          {(() => {
                            const lv = getLastVisitSummary(selectedPatient.patient.last_visited_date);
                            const totalVisits = Number(selectedPatient.patient.total_visits ?? 0);
                            const badgeClass =
                              lv.caseType === 'new_case_due'
                                ? 'bg-amber-50 dark:bg-amber-950/50 text-amber-800 dark:text-amber-300 border-amber-300 dark:border-amber-800'
                                : lv.caseType === 'follow_up'
                                  ? 'bg-emerald-50 dark:bg-emerald-950/50 text-emerald-800 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800'
                                  : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700';
                            return (
                              <div className="col-span-2 pt-2 border-t border-slate-200 dark:border-slate-800 flex items-center justify-between gap-2 flex-wrap">
                                <div>
                                  <span className="text-slate-500 block">Last Visited</span>
                                  {lv.hasVisited ? (
                                    <span className="font-mono-num font-semibold">
                                      {formatDate(lv.isoDate, dateFormat)}{' '}
                                      <span className="font-sans font-normal text-slate-600 dark:text-slate-400">
                                        ({lv.elapsedLabel}{totalVisits > 0 ? ` · ${totalVisits} visit${totalVisits === 1 ? '' : 's'}` : ''})
                                      </span>
                                    </span>
                                  ) : (
                                    <span className="font-medium text-slate-500">No visits yet</span>
                                  )}
                                </div>
                                <span
                                  className={`inline-flex items-center px-2 py-0.5 rounded border text-[11px] font-semibold whitespace-nowrap ${badgeClass}`}
                                >
                                  {lv.caseLabel}
                                </span>
                              </div>
                            );
                          })()}
                          <div>
                            <span className="text-slate-500 block">Gender</span>
                            <span className="font-medium capitalize">
                              {selectedPatient.patient.gender ? String(selectedPatient.patient.gender).replace(/_/g, ' ') : '—'}
                            </span>
                          </div>
                          <div>
                            <span className="text-slate-500 block">Preferred Language</span>
                            <span className="font-medium">
                              {selectedPatient.patient.preferred_language === 'gu' ? 'ગુજરાતી (Gujarati)' : 'English'}
                            </span>
                          </div>
                          <div className="col-span-2">
                            <span className="text-slate-500 block">Email</span>
                            <span className="font-medium break-all">{selectedPatient.patient.email || '—'}</span>
                          </div>
                          <div className="col-span-2">
                            <span className="text-slate-500 block">Address</span>
                            <span className="font-medium">{selectedPatient.patient.address || '—'}</span>
                          </div>
                          {(selectedPatient.patient.emergency_contact_name || selectedPatient.patient.emergency_contact_phone) && (
                            <div className="col-span-2">
                              <span className="text-slate-500 block">Emergency Contact</span>
                              <span className="font-medium">
                                {[
                                  selectedPatient.patient.emergency_contact_name,
                                  selectedPatient.patient.emergency_contact_phone
                                    ? formatTenDigitPhone(selectedPatient.patient.emergency_contact_phone)
                                    : '',
                                ]
                                  .filter(Boolean)
                                  .join(' · ')}
                              </span>
                            </div>
                          )}
                        </div>

                        <div className="p-3 rounded-lg bg-sky-50/70 dark:bg-sky-950/30 border border-sky-200/80 dark:border-sky-900 text-xs space-y-2">
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-semibold text-sky-900 dark:text-sky-200 inline-flex items-center gap-1.5">
                              <Users className="w-3.5 h-3.5" />
                              Family Members on {formatTenDigitPhone(selectedPatient.patient.phone)}
                            </span>
                            {permissions.includes('patients.manage') && (
                              <button
                                type="button"
                                onClick={() => startRegisterFamilyMember(selectedPatient.patient.phone)}
                                className="inline-flex items-center gap-1 text-[11px] font-semibold text-sky-700 dark:text-sky-300 hover:underline whitespace-nowrap"
                              >
                                <UserPlus className="w-3 h-3" />
                                Add Family Member
                              </button>
                            )}
                          </div>
                          {(selectedPatient.familyMembers ?? []).length > 0 ? (
                            <div className="flex flex-wrap gap-1.5">
                              {(selectedPatient.familyMembers ?? []).map((fm: any) => (
                                <button
                                  key={fm.id}
                                  type="button"
                                  onClick={() => openPatientDetail(fm.id)}
                                  className="px-2.5 py-1 rounded-md bg-white dark:bg-slate-900 border border-sky-200 dark:border-sky-800 text-slate-800 dark:text-slate-200 hover:border-sky-400 transition-colors"
                                >
                                  <span className="font-medium">{fm.full_name}</span>{' '}
                                  <span className="font-mono-num text-[11px] text-slate-500">({fm.patient_code})</span>
                                </button>
                              ))}
                            </div>
                          ) : (
                            <p className="text-[11px] text-slate-500 dark:text-slate-400">
                              No other family members linked to this mobile number yet.
                            </p>
                          )}
                        </div>

                        {selectedPatient.canSeeClinical ? (
                          <div className="text-xs space-y-2">
                            <p><strong className="text-slate-500">Allergies:</strong> {selectedPatient.patient.allergies || 'None reported'}</p>
                            <p><strong className="text-slate-500">Conditions:</strong> {selectedPatient.patient.existing_conditions || '—'}</p>
                            <p><strong className="text-slate-500">Current Medicines:</strong> {selectedPatient.patient.current_medicines || '—'}</p>
                            {selectedPatient.patient.medical_surgical_history && (
                              <p><strong className="text-slate-500">Medical / Surgical History:</strong> {selectedPatient.patient.medical_surgical_history}</p>
                            )}
                            {selectedPatient.patient.family_history && (
                              <p><strong className="text-slate-500">Family History:</strong> {selectedPatient.patient.family_history}</p>
                            )}
                            <p className="pt-2 font-mono-num text-slate-500">
                              Appointments: {selectedPatient.appointments.length} · Consultations: {selectedPatient.encounters.length} · Prescriptions: {selectedPatient.prescriptions.length}
                            </p>
                          </div>
                        ) : (
                          <p className="text-xs text-slate-500">
                            Clinical history and prescriptions are restricted to authorized clinicians.
                          </p>
                        )}

                        <div className="pt-3 border-t border-slate-200 dark:border-slate-800">
                          <h4 className="text-xs font-semibold mb-2">{t.patients.consents}</h4>
                          <div className="space-y-2 text-xs">
                            {(selectedPatient.consents ?? []).map((cn: any) => (
                              <div key={cn.id} className="flex items-center justify-between">
                                <span>{cn.consent_type.replace(/_/g, ' ')}</span>
                                <button
                                  type="button"
                                  onClick={async () => {
                                    await apiRequest(`/api/patients/${selectedPatient.patient.id}/consents`, {
                                      method: 'PUT',
                                      body: { consentType: cn.consent_type, granted: cn.granted !== 1 },
                                    });
                                    openPatientDetail(selectedPatient.patient.id);
                                  }}
                                  className={`font-medium ${cn.granted === 1 ? 'text-emerald-700 dark:text-emerald-400' : 'text-slate-400'}`}
                                >
                                  {cn.granted === 1 ? 'Granted (Revoke)' : 'Revoked (Grant)'}
                                </button>
                              </div>
                            ))}
                          </div>
                        </div>
                      </>
                    )}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* APPOINTMENTS SECTION */}
          {section === 'appointments' && (
            <div className="space-y-6">
              <div className="no-print flex flex-wrap items-center justify-between gap-4">
                <div>
                  <h1 className="text-xl font-display font-bold">{t.appointments.title}</h1>
                  <p className="text-xs text-slate-500 mt-0.5">{t.appointments.conflictHint}</p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={handleManualRefresh}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 whitespace-nowrap"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${refreshingLive ? 'animate-spin' : ''}`} />
                    Refresh
                  </button>
                  <button
                    type="button"
                    onClick={() => setSection('availability')}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 whitespace-nowrap"
                  >
                    <CalendarClock className="w-3.5 h-3.5 clinic-brand-text" />
                    Manage Doctor Timings &amp; Leave
                  </button>
                  <div className="inline-flex p-1 bg-slate-200/70 dark:bg-slate-900 rounded-lg text-xs">
                    {(['day', 'week', 'month'] as const).map((m) => (
                      <button
                        key={m}
                        type="button"
                        onClick={() => setCalMode(m)}
                        className={`px-3 py-1 rounded-md font-medium capitalize ${calMode === m ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white' : 'text-slate-600 dark:text-slate-400'}`}
                      >
                        {m}
                      </button>
                    ))}
                  </div>
                  <DateInput
                    value={calDate}
                    onChange={setCalDate}
                    format={dateFormat}
                    compact
                    ariaLabel="Appointments schedule date"
                    className="w-40"
                  />
                </div>
              </div>

              {showBookModal && (
                <form onSubmit={handleBookAppointment} className="no-print clinic-card-surface border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-5">
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      <h3 className="text-sm font-semibold">{t.appointments.bookNew}</h3>
                      <p className="text-xs text-slate-500 mt-0.5">
                        Select a doctor to see their active schedule. Unavailable, holiday, and fully booked dates are disabled automatically.
                      </p>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between gap-2">
                        <label className="block text-xs font-medium">Patient *</label>
                        {permissions.includes('patients.manage') && (
                          <button
                            type="button"
                            onClick={() => startRegisterFamilyMember(bookPatientSearch)}
                            className="inline-flex items-center gap-1 text-[11px] font-medium clinic-brand-text hover:underline"
                          >
                            <UserPlus className="w-3 h-3" />
                            + Family Member
                          </button>
                        )}
                      </div>
                      <div className="relative">
                        <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                        <input
                          type="text"
                          value={bookPatientSearch}
                          onChange={(e) => {
                            const nextVal = e.target.value;
                            setBookPatientSearch(nextVal);
                            const q = nextVal.trim().toLowerCase();
                            const qDigits = q.replace(/\D/g, '');
                            if (q) {
                              const matches = patients.filter((p) => {
                                const nameMatch = String(p.full_name ?? '').toLowerCase().includes(q);
                                const codeMatch = String(p.patient_code ?? '').toLowerCase().includes(q);
                                const phone10 = formatTenDigitPhone(p.phone);
                                const phoneMatch =
                                  (qDigits.length > 0 && phone10.includes(qDigits)) ||
                                  String(p.phone ?? '').toLowerCase().includes(q);
                                return nameMatch || codeMatch || phoneMatch;
                              });
                              if (matches.length === 1) {
                                setBookForm((prev) => ({ ...prev, patientId: matches[0].id }));
                              }
                            }
                          }}
                          placeholder="Search by mobile number, name, or ID..."
                          className="w-full pl-8 pr-7 py-1.5 text-xs rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                        />
                        {bookPatientSearch && (
                          <button
                            type="button"
                            onClick={() => setBookPatientSearch('')}
                            className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"
                            aria-label="Clear patient search"
                          >
                            <X className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                      <select
                        required
                        value={bookForm.patientId}
                        onChange={(e) => {
                          const nextId = e.target.value;
                          const picked = patients.find((p) => p.id === nextId);
                          const lv = picked ? getLastVisitSummary(picked.last_visited_date) : null;
                          setBookForm((prev) => ({
                            ...prev,
                            patientId: nextId,
                            visitType:
                              lv && (prev.visitType === 'new_consultation' || prev.visitType === 'follow_up')
                                ? lv.caseType === 'follow_up'
                                  ? 'follow_up'
                                  : 'new_consultation'
                                : prev.visitType,
                          }));
                        }}
                        className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                      >
                        <option value="">
                          {bookPatientSearch.trim()
                            ? filteredBookPatients.length > 0
                              ? `Select from ${filteredBookPatients.length} matching patient${filteredBookPatients.length === 1 ? '' : 's'}...`
                              : 'No matching patient found'
                            : 'Select Patient...'}
                        </option>
                        {filteredBookPatients.map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.full_name} · {formatTenDigitPhone(p.phone)} ({p.patient_code})
                          </option>
                        ))}
                      </select>
                      {bookForm.patientId &&
                        (() => {
                          const picked = patients.find((p) => p.id === bookForm.patientId);
                          if (!picked) return null;
                          const lv = getLastVisitSummary(picked.last_visited_date);
                          return (
                            <div
                              className={`flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg border text-[11px] ${
                                lv.caseType === 'new_case_due'
                                  ? 'bg-amber-50 dark:bg-amber-950/40 border-amber-300 dark:border-amber-800 text-amber-900 dark:text-amber-200'
                                  : lv.caseType === 'follow_up'
                                    ? 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-200 dark:border-emerald-800 text-emerald-900 dark:text-emerald-200'
                                    : 'bg-slate-50 dark:bg-slate-900 border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-300'
                              }`}
                            >
                              <span>
                                {lv.hasVisited
                                  ? `Last visited: ${formatDate(lv.isoDate, dateFormat)} (${lv.elapsedLabel})`
                                  : 'First visit (no prior visits)'}
                              </span>
                              <span className="font-semibold whitespace-nowrap">{lv.caseLabel}</span>
                            </div>
                          );
                        })()}
                      {bookPatientSearch.trim() && (
                        <p className="text-[11px] text-slate-500">
                          {filteredBookPatients.length > 1
                            ? `${filteredBookPatients.length} records match "${bookPatientSearch.trim()}" — pick the right family member above.`
                            : filteredBookPatients.length === 1
                              ? `Matched: ${filteredBookPatients[0].full_name} (${filteredBookPatients[0].patient_code}).`
                              : 'No existing record found. Click "+ Family Member" above to register.'}
                        </p>
                      )}
                    </div>
                    <div>
                      <label className="block text-xs font-medium mb-1">Doctor *</label>
                      <select
                        required
                        value={bookForm.doctorId}
                        onChange={(e) => {
                          setAvailableSlots([]);
                          setSlotWindows([]);
                          setSlotNotice('');
                          setBookForm({
                            ...bookForm,
                            doctorId: e.target.value,
                            appointmentDate: '',
                            startTime: '',
                          });
                        }}
                        className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                      >
                        <option value="">Select Doctor...</option>
                        {(dashboard?.doctors ?? []).map((d: any) => (
                          <option key={d.id} value={d.id}>
                            {d.display_name}{d.qualifications ? ` (${d.qualifications})` : ''}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="block text-xs font-medium mb-1">Visit Type</label>
                      <select
                        value={bookForm.visitType}
                        onChange={(e) => setBookForm({ ...bookForm, visitType: e.target.value as any })}
                        className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                      >
                        <option value="new_consultation">New Consultation</option>
                        <option value="follow_up">Follow-Up</option>
                        <option value="panchakarma">Procedure / Therapy</option>
                        <option value="teleconsult">Teleconsult</option>
                      </select>
                    </div>
                  </div>

                  {/* Availability-Driven Calendar + Live Doctor Slots */}
                  <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
                    <div className="lg:col-span-6 rounded-xl border border-slate-200 dark:border-slate-800 p-3.5 bg-slate-50/50 dark:bg-slate-950/40 space-y-2.5">
                      <div className="flex items-center justify-between">
                        <button
                          type="button"
                          onClick={() => setBookCalMonth((m) => shiftBookingMonth(m, -1))}
                          className="p-1 rounded-md border border-slate-300 dark:border-slate-700 hover:bg-white dark:hover:bg-slate-800"
                          aria-label="Previous month"
                        >
                          <ChevronLeft className="w-4 h-4" />
                        </button>
                        <span className="text-xs font-display font-bold">
                          {formatBookingMonthLabel(bookCalMonth)}
                        </span>
                        <button
                          type="button"
                          onClick={() => setBookCalMonth((m) => shiftBookingMonth(m, 1))}
                          className="p-1 rounded-md border border-slate-300 dark:border-slate-700 hover:bg-white dark:hover:bg-slate-800"
                          aria-label="Next month"
                        >
                          <ChevronRight className="w-4 h-4" />
                        </button>
                      </div>

                      <div className="grid grid-cols-7 gap-1 text-center text-[10px] font-semibold text-slate-500">
                        {BOOK_CAL_HEADERS.map((h) => (
                          <div key={h}>{h}</div>
                        ))}
                      </div>

                      {!bookForm.doctorId ? (
                        <p className="text-center text-xs text-slate-400 py-8">
                          Select a doctor above to view their available days.
                        </p>
                      ) : loadingBookCal ? (
                        <p className="text-center text-xs text-slate-400 py-8">
                          Loading doctor availability calendar...
                        </p>
                      ) : (
                        <div className="grid grid-cols-7 gap-1">
                          {Array.from({ length: bookCalDays[0]?.dayOfWeek ?? 0 }).map((_, idx) => (
                            <div key={`empty-${idx}`} className="h-11" />
                          ))}
                          {bookCalDays.map((day) => {
                            const isPast = day.date < todayIso;
                            const isBookable = !isPast && day.status === 'available';
                            const isSelected = bookForm.appointmentDate === day.date;
                            const dayNum = Number(day.date.slice(8, 10));

                            const tone = isSelected
                              ? 'clinic-btn-primary border-transparent ring-2 ring-offset-1 ring-slate-900 dark:ring-white'
                              : isBookable
                                ? 'border-emerald-300 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-900 dark:text-emerald-200 hover:bg-emerald-100 dark:hover:bg-emerald-900/50 cursor-pointer'
                                : day.status === 'closed' && !isPast
                                  ? 'border-red-200 dark:border-red-900/60 bg-red-50/70 dark:bg-red-950/30 text-red-500 cursor-not-allowed'
                                  : day.status === 'full' && !isPast
                                    ? 'border-amber-200 dark:border-amber-900/60 bg-amber-50/70 dark:bg-amber-950/30 text-amber-600 cursor-not-allowed'
                                    : 'border-transparent bg-transparent text-slate-300 dark:text-slate-700 cursor-not-allowed';

                            return (
                              <button
                                key={day.date}
                                type="button"
                                disabled={!isBookable}
                                onClick={() =>
                                  setBookForm((prev) => ({
                                    ...prev,
                                    appointmentDate: day.date,
                                    startTime: '',
                                  }))
                                }
                                title={
                                  isPast
                                    ? 'Past date'
                                    : day.status === 'closed'
                                      ? `Doctor unavailable: ${day.note || 'Off / Leave'}`
                                      : isBookable
                                        ? `${day.availableCount} slot(s) open · ${day.windows.map((w) => formatTimeRange12h(w.startTime, w.endTime)).join(', ')}`
                                        : day.status === 'full'
                                          ? 'All slots booked'
                                          : 'Doctor not scheduled on this day'
                                }
                                className={`h-11 rounded-lg border flex flex-col items-center justify-center leading-tight transition-colors ${tone}`}
                              >
                                <span className="text-xs font-mono-num font-bold">{dayNum}</span>
                                {!isPast && day.status === 'available' && (
                                  <span className="text-[9px] font-mono-num opacity-90">{day.availableCount}</span>
                                )}
                                {!isPast && day.status === 'closed' && (
                                  <span className="text-[8px] font-semibold">Off</span>
                                )}
                                {!isPast && day.status === 'full' && (
                                  <span className="text-[8px] font-semibold">Full</span>
                                )}
                              </button>
                            );
                          })}
                        </div>
                      )}

                      <div className="flex flex-wrap items-center gap-3 pt-1 text-[10px] text-slate-500">
                        <span className="inline-flex items-center gap-1"><span className="w-2 h-2 rounded-xs bg-emerald-500" /> Available</span>
                        <span className="inline-flex items-center gap-1"><span className="w-2 h-2 rounded-xs bg-red-400" /> Off / Leave</span>
                        <span className="inline-flex items-center gap-1"><span className="w-2 h-2 rounded-xs bg-amber-400" /> Full</span>
                        <span className="inline-flex items-center gap-1"><span className="w-2 h-2 rounded-xs bg-slate-300 dark:bg-slate-700" /> Unavailable</span>
                      </div>
                    </div>

                    <div className="lg:col-span-6 rounded-xl border border-slate-200 dark:border-slate-800 p-4 flex flex-col justify-between space-y-3">
                      <div className="space-y-3">
                        <div className="flex items-center justify-between gap-2">
                          <p className="text-xs font-semibold flex items-center gap-1.5 text-slate-700 dark:text-slate-200">
                            <Clock className="w-3.5 h-3.5 clinic-brand-text" />
                            {bookForm.appointmentDate
                              ? `${t.appointments.availableSlots} (${formatDate(bookForm.appointmentDate, dateFormat)})`
                              : t.appointments.availableSlots}
                          </p>
                          {slotWindows.length > 0 && (
                            <span className="text-[11px] font-mono-num text-slate-500 text-right">
                              OPD: {slotWindows.map((w) => formatTimeRange12h(w.startTime, w.endTime)).join(' & ')}
                            </span>
                          )}
                        </div>

                        {!bookForm.doctorId ? (
                          <p className="text-xs text-slate-500 py-4">
                            Choose a doctor first to load available timings.
                          </p>
                        ) : !bookForm.appointmentDate ? (
                          <div className="p-3 rounded-lg bg-amber-50/70 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900/50 text-xs text-amber-800 dark:text-amber-200">
                            No open dates available for this doctor in {formatBookingMonthLabel(bookCalMonth)}. Switch months on the calendar or update the doctor&apos;s schedule under <strong>Doctor Availability</strong>.
                          </div>
                        ) : loadingBookSlots ? (
                          <p className="text-xs text-slate-400 py-4">Loading available slots...</p>
                        ) : slotNotice ? (
                          <p className="text-xs text-amber-600">{slotNotice}</p>
                        ) : availableSlots.length === 0 ? (
                          <p className="text-xs text-slate-500 py-4">
                            Doctor is not available on this date.
                          </p>
                        ) : (
                          <div className="flex flex-wrap gap-2">
                            {availableSlots.map((sl) => (
                              <button
                                key={sl.startTime}
                                type="button"
                                disabled={!sl.available}
                                onClick={() => setBookForm({ ...bookForm, startTime: sl.startTime })}
                                className={`px-3 py-1.5 text-xs font-mono-num whitespace-nowrap rounded-lg border transition-colors ${
                                  bookForm.startTime === sl.startTime
                                    ? 'clinic-btn-primary border-transparent'
                                    : sl.available
                                      ? 'border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800'
                                      : 'opacity-35 line-through cursor-not-allowed border-slate-200 dark:border-slate-800'
                                }`}
                              >
                                {formatTime12h(sl.startTime)}
                              </button>
                            ))}
                          </div>
                        )}
                      </div>

                      <div className="space-y-3 pt-2 border-t border-slate-200 dark:border-slate-800">
                        <input
                          placeholder={t.appointments.reason}
                          value={bookForm.reason}
                          onChange={(e) => setBookForm({ ...bookForm, reason: e.target.value })}
                          className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                        />
                        <div className="flex gap-2">
                          <button
                            type="submit"
                            disabled={!bookForm.patientId || !bookForm.doctorId || !bookForm.appointmentDate || !bookForm.startTime}
                            className="clinic-btn-primary px-5 py-2 text-sm font-semibold rounded-lg disabled:opacity-40"
                          >
                            Confirm Booking
                          </button>
                          <button
                            type="button"
                            onClick={() => setShowBookModal(false)}
                            className="px-4 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700"
                          >
                            Cancel
                          </button>
                        </div>
                      </div>
                    </div>
                  </div>
                </form>
              )}

              <DataTable
                title={`Appointments Schedule (${calMode.toUpperCase()} — ${formatDate(calDate, dateFormat)})`}
                subtitle="Includes clinic desk, patient portal, and QR public bookings with WhatsApp status"
                exportFileName={`appointments-${calMode}-${calDate}`}
                data={appointments}
                getRowKey={(a) => a.id}
                searchPlaceholder="Search date, time, booking ref, patient, mobile, doctor, source, or status..."
                emptyMessage="No appointments scheduled in this window."
                branding={clinicBranding}
                columns={[
                  {
                    key: 'appointment_date',
                    header: 'Date / Time / Ref',
                    exportValue: (a) => `${formatDate(a.appointment_date, dateFormat)} ${formatTimeRange12h(a.start_time, a.end_time, ' - ')} (${a.booking_reference || ''})`,
                    render: (a) => (
                      <div className="font-mono-num text-xs">
                        <p>{formatDate(a.appointment_date, dateFormat)} · {formatTimeRange12h(a.start_time, a.end_time)}</p>
                        <p className="text-[11px] text-slate-500">
                          {a.booking_reference || '—'}
                          {a.booking_source === 'qr_public_booking' ? ' · QR Booking' : ''}
                        </p>
                      </div>
                    ),
                  },
                  {
                    key: 'patient_name',
                    header: 'Patient & Mobile',
                    exportValue: (a) => `${a.patient_name}${a.patient_phone ? ` (${formatTenDigitPhone(a.patient_phone)})` : ''}`,
                    render: (a) => (
                      <div>
                        <p className="font-medium">{a.patient_name}</p>
                        {a.patient_phone && <p className="text-xs font-mono-num text-slate-500">{formatTenDigitPhone(a.patient_phone)}</p>}
                      </div>
                    ),
                  },
                  {
                    key: 'doctor_name',
                    header: 'Doctor',
                    exportValue: (a) => a.doctor_name,
                    render: (a) => <span className="text-xs text-slate-600 dark:text-slate-300">{a.doctor_name}</span>,
                  },
                  {
                    key: 'status',
                    header: 'Status & WhatsApp',
                    exportValue: (a) =>
                      [
                        String(a.status || '').replace('_', ' '),
                        a.arrival_status === 'patient_reported_arrived' ? 'Patient Reported Arrived' : '',
                        a.waiting_10_plus_minutes === 1 ? 'Waiting 10+ min' : '',
                        a.latest_whatsapp_status ? `WA: ${a.latest_whatsapp_status}` : '',
                        a.cancellation_reason ? `Cancelled: ${a.cancellation_reason}` : '',
                      ]
                        .filter(Boolean)
                        .join(' | '),
                    render: (a) => (
                      <div className="text-xs space-y-0.5">
                        <span className={`font-medium ${a.status === 'cancelled' || a.status === 'no_show' ? 'text-red-600' : a.status === 'requested' ? 'text-amber-700 dark:text-amber-400 font-semibold' : ''}`}>
                          {a.status === 'requested' ? 'Pending Approval' : String(a.status || '').replace('_', ' ')}
                        </span>
                        {a.arrival_status === 'patient_reported_arrived' && a.status !== 'checked_in' && (
                          <p className="text-[11px] font-semibold text-sky-700 dark:text-sky-400">
                            Patient Reported Arrived
                          </p>
                        )}
                        {a.waiting_10_plus_minutes === 1 && (
                          <p className="text-[11px] font-bold text-amber-700 dark:text-amber-400">
                            Waiting 10+ min!
                          </p>
                        )}
                        {a.latest_whatsapp_status && (
                          <p className="text-[11px] font-mono-num text-slate-500">
                            WA: {a.latest_whatsapp_status}
                          </p>
                        )}
                        {a.cancellation_reason && (
                          <p className="text-[11px] text-red-600 dark:text-red-400 max-w-[220px] truncate" title={a.cancellation_reason}>
                            {a.cancellation_reason}
                          </p>
                        )}
                      </div>
                    ),
                  },
                  {
                    key: 'actions',
                    header: 'Actions',
                    isAction: true,
                    align: 'right',
                    render: (a) => (
                      <div className="text-xs space-x-2 whitespace-nowrap">
                        {a.status === 'requested' && (
                          <button type="button" onClick={() => handleStatusChange(a.id, 'confirmed')} className="text-emerald-700 dark:text-emerald-400 font-semibold hover:underline">
                            Approve
                          </button>
                        )}
                        {a.status === 'confirmed' && (
                          <button type="button" onClick={() => handleStatusChange(a.id, 'checked_in')} className="clinic-brand-text hover:underline">
                            {a.arrival_status === 'patient_reported_arrived' ? 'Verify Arrival' : 'Check In'}
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => setTimelineApptId(a.id)}
                          className="inline-flex items-center gap-1 text-slate-600 dark:text-slate-300 hover:underline"
                        >
                          <MessageSquare className="w-3 h-3" />
                          WhatsApp
                        </button>
                        {!['completed', 'cancelled', 'no_show'].includes(a.status) && (
                          <>
                            <button
                              type="button"
                              onClick={() => {
                                setCancelTarget(a);
                                setCancelNote('');
                              }}
                              className="text-red-600 hover:underline"
                            >
                              Cancel
                            </button>
                            <button type="button" onClick={() => handleStatusChange(a.id, 'no_show')} className="text-amber-700 hover:underline">
                              No-Show
                            </button>
                          </>
                        )}
                      </div>
                    ),
                  },
                ]}
              />
            </div>
          )}

          {/* DOCTOR AVAILABILITY CALENDAR & EMERGENCY LEAVE SECTION */}
          {section === 'availability' && (
            <DoctorAvailabilityPanel
              session={session}
              branding={clinicBranding}
              dateFormat={dateFormat}
              onFeedback={showToast}
            />
          )}

          {/* CLINICAL PANELS */}
          {(section === 'consultations' || section === 'prescriptions' || section === 'notifications') && (
            <ClinicClinicalPanels
              section={section}
              lang={lang}
              permissions={permissions}
              patients={patients}
              branding={clinicBranding}
              dateFormat={dateFormat}
              onFeedback={showToast}
            />
          )}

          {/* ADMIN PANELS */}
          {(section === 'staff' || section === 'reports' || section === 'settings' || section === 'billing' || section === 'audit') && (
            <ClinicAdminPanels
              section={section}
              clinicName={clinic?.name}
              clinic={clinic}
              resolvedTheme={resolvedTheme}
              branding={clinicBranding}
              dateFormat={dateFormat}
              lang={lang}
              permissions={permissions}
              onFeedback={showToast}
              onRefreshSession={onRefreshSession}
            />
          )}
        </main>
      </div>

      {/* Inline Appointment Cancellation Note Modal (no window.prompt) */}
      {cancelTarget && (
        <div className="no-print fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-4">
          <form
            onSubmit={handleConfirmCancelWithNote}
            className="w-full max-w-md clinic-card-surface border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-4 shadow-xl"
          >
            <div className="flex items-start justify-between gap-2">
              <div>
                <h3 className="text-base font-display font-bold text-red-700 dark:text-red-400">
                  Cancel Appointment
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  {cancelTarget.patient_name} · {formatDate(cancelTarget.appointment_date, dateFormat)} {formatTime12h(cancelTarget.start_time)}
                </p>
              </div>
              <button type="button" onClick={() => setCancelTarget(null)} className="p-1 text-slate-400 hover:text-slate-700">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div>
              <label className="block text-xs font-medium mb-1">
                Cancellation Note <span className="text-slate-400 font-normal">(Recorded on appointment &amp; visible to patient)</span>
              </label>
              <textarea
                rows={3}
                required
                minLength={3}
                maxLength={220}
                value={cancelNote}
                onChange={(e) => setCancelNote(e.target.value)}
                placeholder="e.g. Doctor called for emergency; patient requested reschedule..."
                className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
              />
            </div>
            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setCancelTarget(null)}
                className="px-4 py-2 text-xs font-medium rounded-lg border border-slate-300 dark:border-slate-700"
              >
                Keep Appointment
              </button>
              <button
                type="submit"
                className="px-4 py-2 text-xs font-semibold rounded-lg bg-red-600 hover:bg-red-700 text-white"
              >
                Confirm Cancellation
              </button>
            </div>
          </form>
        </div>
      )}
      {/* Inline Patient Deletion Confirmation Modal (no window.confirm) */}
      {deletePatientTarget && (
        <div className="no-print fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="w-full max-w-md clinic-card-surface border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-4 shadow-xl">
            <div className="flex items-start justify-between gap-2">
              <div className="flex items-start gap-2.5">
                <div className="p-2 rounded-lg bg-red-50 dark:bg-red-950/50 text-red-600 dark:text-red-400">
                  <Trash2 className="w-4 h-4" />
                </div>
                <div>
                  <h3 className="text-base font-display font-bold text-red-700 dark:text-red-400">
                    Delete Patient Record
                  </h3>
                  <p className="text-xs font-mono-num text-slate-500 mt-0.5">
                    {deletePatientTarget.full_name} · {deletePatientTarget.patient_code} · {formatTenDigitPhone(deletePatientTarget.phone)}
                  </p>
                </div>
              </div>
              <button
                type="button"
                disabled={deletingPatient}
                onClick={() => setDeletePatientTarget(null)}
                className="p-1 text-slate-400 hover:text-slate-700"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
              This permanently removes this patient and any linked appointments, consultations, or prescriptions under this record from your clinic. This action cannot be undone.
            </p>
            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                disabled={deletingPatient}
                onClick={() => setDeletePatientTarget(null)}
                className="px-4 py-2 text-xs font-medium rounded-lg border border-slate-300 dark:border-slate-700 disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={deletingPatient}
                onClick={handleConfirmDeletePatient}
                className="px-4 py-2 text-xs font-semibold rounded-lg bg-red-600 hover:bg-red-700 text-white disabled:opacity-60"
              >
                {deletingPatient ? 'Deleting...' : 'Confirm Delete'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* WhatsApp Communication Timeline & Check-In Drawer */}
      {timelineApptId && (
        <AppointmentWhatsAppDrawer
          appointmentId={timelineApptId}
          clinicName={clinic?.name || t.brand}
          dateFormat={dateFormat}
          canManage={permissions.includes('appointments.manage')}
          onClose={() => setTimelineApptId(null)}
          onStatusUpdated={() => {
            loadDashboard();
            if (section === 'appointments') loadAppointments();
          }}
          onFeedback={showToast}
        />
      )}
    </div>
  );
};
