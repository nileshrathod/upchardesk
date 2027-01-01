import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  Bell,
  Calendar,
  Check,
  ChevronLeft,
  ChevronRight,
  Clock,
  FileText,
  LogOut,
  Mail,
  Send,
  X,
} from 'lucide-react';
import { apiRequest } from '../lib/api.ts';
import type { Language } from '../i18n/translations.ts';
import { TRANSLATIONS } from '../i18n/translations.ts';
import { parseClinicThemeConfig, resolveClinicLogoUrl } from '../lib/clinicTheme.ts';
import { formatTenDigitPhone } from '../lib/phone.ts';
import { formatTime12h, formatTimeRange12h } from '../lib/time.ts';
import { formatDate, getTodayIsoLocal, normalizeDateFormat } from '../lib/date.ts';
import type { ClinicPrintBranding } from '../lib/pdf.ts';
import { PrescriptionPrintModal } from './PrescriptionPrintModal.tsx';
import { UpcharDeskLogo } from './UpcharDeskLogo.tsx';
import { DataTable } from './DataTable.tsx';

interface Props {
  session: any;
  lang: Language;
  setLang: (l: Language) => void;
  theme: 'light' | 'dark' | 'system';
  resolvedTheme: 'light' | 'dark';
  setTheme: (th: 'light' | 'dark' | 'system') => void;
  onLogout: () => void;
}

interface CalendarDay {
  date: string;
  dayOfWeek: number;
  status: 'available' | 'full' | 'closed' | 'unavailable';
  availableCount: number;
  totalCount: number;
  windows: Array<{ startTime: string; endTime: string }>;
  note?: string;
}

const CAL_HEADERS = ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'];

function shiftMonth(yearMonth: string, delta: number): string {
  const [y, m] = yearMonth.split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 1 + delta, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

function formatMonthLabel(yearMonth: string): string {
  const [y, m] = yearMonth.split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 1, 1));
  return d.toLocaleDateString('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' });
}

export const PatientPortalView: React.FC<Props> = ({
  session,
  lang,
  setLang,
  theme,
  resolvedTheme,
  setTheme,
  onLogout,
}) => {
  const t = TRANSLATIONS[lang];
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
    }),
    [clinic?.name, clinic?.logo_url, clinicThemeCfg.light.primary, clinicThemeCfg.light.secondary, t.brand]
  );

  const todayIso = useMemo(() => getTodayIsoLocal(), []);
  const [data, setData] = useState<any>(null);
  const [feedback, setFeedback] = useState<{ msg: string; isError?: boolean } | null>(null);
  const [previewRx, setPreviewRx] = useState<any>(null);

  // Doctor-driven self-booking calendar
  const [doctorId, setDoctorId] = useState('');
  const [calMonth, setCalMonth] = useState(todayIso.slice(0, 7));
  const [calendarDays, setCalendarDays] = useState<CalendarDay[]>([]);
  const [loadingCal, setLoadingCal] = useState(false);
  const [date, setDate] = useState('');
  const [slots, setSlots] = useState<Array<{ startTime: string; endTime: string; available: boolean }>>([]);
  const [slotClosedReason, setSlotClosedReason] = useState('');
  const [slotWindows, setSlotWindows] = useState<Array<{ startTime: string; endTime: string }>>([]);
  const [startTime, setStartTime] = useState('');
  const [reason, setReason] = useState('');
  const [bookingBusy, setBookingBusy] = useState(false);

  // Optional email for reports
  const [reportEmail, setReportEmail] = useState('');
  const [emailBusy, setEmailBusy] = useState(false);

  const showMsg = (msg: string, isError = false) => {
    setFeedback({ msg, isError });
  };

  const load = async () => {
    try {
      const res = await apiRequest('/api/patient-portal/overview');
      setData(res);
      if (!doctorId && res.doctors?.[0]?.id) {
        setDoctorId(res.doctors[0].id);
      }
      if (res.patient?.email) {
        setReportEmail(res.patient.email);
      }
    } catch (err: any) {
      showMsg(err.message, true);
    }
  };

  useEffect(() => {
    load();
  }, []);

  // Load selected doctor's monthly availability calendar
  const loadDoctorCalendar = async (docId: string, ym: string) => {
    if (!docId) return;
    setLoadingCal(true);
    try {
      const res = await apiRequest<{ days: CalendarDay[] }>(
        `/api/patient-portal/doctor-calendar?doctorId=${encodeURIComponent(docId)}&month=${encodeURIComponent(ym)}`
      );
      const days = res.days ?? [];
      setCalendarDays(days);

      // Keep current selected date if it's still an available future date in this month, otherwise pick first available
      const validCurrent = days.find((d) => d.date === date && d.date >= todayIso && d.status === 'available');
      if (!validCurrent) {
        const firstOpen = days.find((d) => d.date >= todayIso && d.status === 'available');
        setDate(firstOpen ? firstOpen.date : '');
        setStartTime('');
      }
    } catch {
      setCalendarDays([]);
    } finally {
      setLoadingCal(false);
    }
  };

  useEffect(() => {
    if (doctorId) {
      loadDoctorCalendar(doctorId, calMonth);
    }
  }, [doctorId, calMonth]);

  // Load exact open slots for the chosen doctor + date
  useEffect(() => {
    if (doctorId && date) {
      apiRequest<{
        slots: Array<{ startTime: string; endTime: string; available: boolean }>;
        closedReason?: string;
        windows?: Array<{ startTime: string; endTime: string }>;
      }>(`/api/patient-portal/slots?doctorId=${encodeURIComponent(doctorId)}&date=${encodeURIComponent(date)}`)
        .then((res) => {
          setSlots(res.slots ?? []);
          setSlotClosedReason(res.closedReason || '');
          setSlotWindows(res.windows ?? []);
          setStartTime('');
        })
        .catch(() => {
          setSlots([]);
          setSlotClosedReason('');
          setSlotWindows([]);
        });
    } else {
      setSlots([]);
      setSlotClosedReason('');
      setSlotWindows([]);
      setStartTime('');
    }
  }, [doctorId, date]);

  const handleBook = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!doctorId || !date || !startTime) return;
    setBookingBusy(true);
    try {
      await apiRequest('/api/patient-portal/appointments', {
        method: 'POST',
        body: { doctorId, appointmentDate: date, startTime, reason },
      });
      setStartTime('');
      setReason('');
      showMsg(`Appointment booked for ${formatDate(date, dateFormat)} at ${formatTime12h(startTime)}.`);
      await load();
      await loadDoctorCalendar(doctorId, calMonth);
    } catch (err: any) {
      showMsg(err.message, true);
    } finally {
      setBookingBusy(false);
    }
  };

  const handleLogDose = async (scheduleId: string, status: 'taken' | 'skipped') => {
    try {
      await apiRequest('/api/patient-portal/dose-events', {
        method: 'POST',
        body: {
          scheduleId,
          scheduledFor: new Date().toISOString().slice(0, 16),
          status,
        },
      });
      showMsg(`Dose recorded as ${status} (patient self-reported).`);
      load();
    } catch (err: any) {
      showMsg(err.message, true);
    }
  };

  const handleSaveEmail = async () => {
    setEmailBusy(true);
    try {
      await apiRequest('/api/patient-portal/email', {
        method: 'PATCH',
        body: { email: reportEmail.trim() },
      });
      showMsg(reportEmail.trim() ? `Optional report email saved (${reportEmail.trim()}).` : 'Email cleared from your profile.');
      await load();
    } catch (err: any) {
      showMsg(err.message, true);
    } finally {
      setEmailBusy(false);
    }
  };

  const handleEmailReports = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!reportEmail.trim()) {
      showMsg('Enter an email address first to receive your prescriptions & reports.', true);
      return;
    }
    setEmailBusy(true);
    try {
      const res = await apiRequest<{ email: string; sharedPrescriptionsCount: number }>('/api/patient-portal/email-reports', {
        method: 'POST',
        body: { email: reportEmail.trim() },
      });
      showMsg(
        `Queued email delivery of your reports (${res.sharedPrescriptionsCount} shared prescription(s)) to ${res.email}.`
      );
      await load();
    } catch (err: any) {
      showMsg(err.message, true);
    } finally {
      setEmailBusy(false);
    }
  };

  const leadingEmptyDays = calendarDays.length > 0 ? calendarDays[0].dayOfWeek : 0;
  const openSlotsOnly = slots.filter((s) => s.available);
  const selectedDayMeta = calendarDays.find((d) => d.date === date);
  const cancellationAlerts = (data?.notifications ?? []).filter((n: any) => n.message_type === 'appointment_cancelled');

  return (
    <div className="min-h-screen clinic-workspace-surface">
      <header className="no-print h-16 px-6 clinic-card-surface border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-4">
        <div className="flex items-center gap-3 min-w-0">
          {activeLogoUrl ? (
            <img
              src={activeLogoUrl}
              alt={clinic?.name || 'Clinic logo'}
              className="h-9 max-w-[140px] rounded-md object-contain shrink-0"
            />
          ) : (
            <UpcharDeskLogo variant="icon" className="h-8 w-8 shrink-0" decorative />
          )}
          <p className="font-display font-bold text-base clinic-brand-text truncate">
            {clinic?.name || t.brand}
          </p>
        </div>
        <div className="flex items-center gap-3 text-xs shrink-0">
          <div className="hidden sm:inline-flex p-0.5 bg-slate-100 dark:bg-slate-800 rounded-md" role="group" aria-label="Theme mode">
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
          <div className="inline-flex p-0.5 bg-slate-100 dark:bg-slate-800 rounded-md">
            <button type="button" onClick={() => setLang('en')} className={`px-2 py-1 rounded ${lang === 'en' ? 'bg-white dark:bg-slate-700 font-semibold' : ''}`}>EN</button>
            <button type="button" onClick={() => setLang('gu')} className={`px-2 py-1 rounded ${lang === 'gu' ? 'bg-white dark:bg-slate-700 font-semibold' : ''}`}>ગુ</button>
          </div>
          <button type="button" onClick={onLogout} className="inline-flex items-center gap-1 text-slate-600 dark:text-slate-300 hover:text-red-600 whitespace-nowrap">
            <LogOut className="w-4 h-4" />
            {t.nav.signOut}
          </button>
        </div>
      </header>

      <main className="max-w-6xl mx-auto px-6 py-8 space-y-8">
        <div className="no-print flex flex-wrap items-end justify-between gap-4">
          <div>
            <h1 className="text-2xl font-display font-bold">{t.patientPortal.title}</h1>
            {data?.patient && (
              <p className="text-xs text-slate-500 font-mono-num mt-1">
                {data.patient.full_name} · {data.patient.patient_code} · {formatTenDigitPhone(data.patient.phone)}
                {data.patient.email ? ` · ${data.patient.email}` : ' · Mobile-only account'}
              </p>
            )}
          </div>
        </div>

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

        {/* Emergency Cancellation Alerts from Clinic */}
        {cancellationAlerts.length > 0 && (
          <div className="no-print p-4 rounded-xl border border-amber-300 dark:border-amber-800 bg-amber-50/70 dark:bg-amber-950/30 space-y-2">
            <p className="text-xs font-bold text-amber-900 dark:text-amber-200 flex items-center gap-1.5">
              <Bell className="w-3.5 h-3.5" />
              Clinic Schedule Alerts &amp; Cancellation Notes
            </p>
            {cancellationAlerts.slice(0, 3).map((n: any) => (
              <p key={n.id} className="text-xs text-amber-900/90 dark:text-amber-100/90">
                {n.body}
              </p>
            ))}
          </div>
        )}

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          {/* Doctor-Published Availability Calendar & Self-Booking */}
          <form
            onSubmit={handleBook}
            className="no-print lg:col-span-6 clinic-card-surface border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-4 self-start"
          >
            <div className="flex items-start justify-between gap-2">
              <div>
                <h2 className="text-base font-display font-semibold flex items-center gap-2">
                  <Calendar className="w-4 h-4 clinic-brand-text" />
                  {t.patientPortal.bookAppointment}
                </h2>
                <p className="text-[11px] text-slate-500 mt-0.5">
                  Select a doctor to view ONLY the dates &amp; timings published by that doctor.
                </p>
              </div>
            </div>

            <div>
              <label className="block text-xs font-medium mb-1">Select Doctor</label>
              <select
                value={doctorId}
                onChange={(e) => {
                  setDoctorId(e.target.value);
                  setDate('');
                  setStartTime('');
                }}
                className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
              >
                {(data?.doctors ?? []).map((d: any) => (
                  <option key={d.id} value={d.id}>
                    {d.display_name} ({d.qualifications})
                  </option>
                ))}
              </select>
            </div>

            {/* Interactive Doctor Availability Calendar */}
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-3.5 bg-slate-50/50 dark:bg-slate-950/40 space-y-2.5">
              <div className="flex items-center justify-between">
                <button
                  type="button"
                  onClick={() => setCalMonth((m) => shiftMonth(m, -1))}
                  className="p-1 rounded-md border border-slate-300 dark:border-slate-700 hover:bg-white dark:hover:bg-slate-800"
                  aria-label="Previous month"
                >
                  <ChevronLeft className="w-4 h-4" />
                </button>
                <span className="text-xs font-display font-bold">{formatMonthLabel(calMonth)}</span>
                <button
                  type="button"
                  onClick={() => setCalMonth((m) => shiftMonth(m, 1))}
                  className="p-1 rounded-md border border-slate-300 dark:border-slate-700 hover:bg-white dark:hover:bg-slate-800"
                  aria-label="Next month"
                >
                  <ChevronRight className="w-4 h-4" />
                </button>
              </div>

              <div className="grid grid-cols-7 gap-1 text-center text-[10px] font-semibold text-slate-500">
                {CAL_HEADERS.map((h) => (
                  <div key={h}>{h}</div>
                ))}
              </div>

              {loadingCal ? (
                <p className="text-center text-xs text-slate-400 py-6">Loading doctor timings...</p>
              ) : (
                <div className="grid grid-cols-7 gap-1">
                  {Array.from({ length: leadingEmptyDays }).map((_, idx) => (
                    <div key={`e-${idx}`} className="h-11" />
                  ))}
                  {calendarDays.map((day) => {
                    const isPast = day.date < todayIso;
                    const isBookable = !isPast && day.status === 'available';
                    const isSelected = date === day.date;
                    const dayNum = Number(day.date.slice(8, 10));

                    const tone = isSelected
                      ? 'clinic-btn-primary border-transparent ring-2 ring-offset-1 ring-slate-900 dark:ring-white'
                      : isBookable
                        ? 'border-emerald-300 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-900 dark:text-emerald-200 hover:bg-emerald-100 dark:hover:bg-emerald-900/50 cursor-pointer'
                        : day.status === 'closed' && !isPast
                          ? 'border-red-200 dark:border-red-900/60 bg-red-50/70 dark:bg-red-950/30 text-red-500 cursor-not-allowed'
                          : 'border-transparent bg-transparent text-slate-300 dark:text-slate-700 cursor-not-allowed';

                    return (
                      <button
                        key={day.date}
                        type="button"
                        disabled={!isBookable}
                        onClick={() => setDate(day.date)}
                        title={
                          day.status === 'closed'
                            ? `Doctor unavailable: ${day.note || 'Closed'}`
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
                      </button>
                    );
                  })}
                </div>
              )}

              <div className="flex flex-wrap items-center gap-3 pt-1 text-[10px] text-slate-500">
                <span className="inline-flex items-center gap-1"><span className="w-2 h-2 rounded-xs bg-emerald-500" /> Doctor Available</span>
                <span className="inline-flex items-center gap-1"><span className="w-2 h-2 rounded-xs bg-red-400" /> Emergency / Off</span>
                <span className="inline-flex items-center gap-1"><span className="w-2 h-2 rounded-xs bg-slate-300 dark:bg-slate-700" /> Not Scheduled</span>
              </div>
            </div>

            {/* Available Time Slots for Selected Date */}
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <p className="text-xs font-semibold flex items-center gap-1.5">
                  <Clock className="w-3.5 h-3.5 clinic-brand-text" />
                  {date ? `Available Timings on ${formatDate(date, dateFormat)}` : 'Select an available green date above'}
                </p>
                {slotWindows.length > 0 && (
                  <span className="text-[11px] font-mono-num text-slate-500 text-right">
                    OPD: {slotWindows.map((w) => formatTimeRange12h(w.startTime, w.endTime)).join(' & ')}
                  </span>
                )}
              </div>

              {!date ? (
                <p className="text-xs text-slate-500 py-2">
                  No available dates selected in {formatMonthLabel(calMonth)}. Switch months or pick a highlighted date.
                </p>
              ) : slotClosedReason ? (
                <div className="p-3 rounded-lg bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-900/50 text-xs text-red-700 dark:text-red-300 flex items-start gap-2">
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>{slotClosedReason}</span>
                </div>
              ) : openSlotsOnly.length === 0 ? (
                <p className="text-xs text-amber-700 dark:text-amber-300 py-2">
                  No open slots remaining for this doctor on {formatDate(date, dateFormat)}. Please choose another green date.
                </p>
              ) : (
                <div className="flex flex-wrap gap-1.5 max-h-40 overflow-y-auto pr-1">
                  {openSlotsOnly.map((sl) => (
                    <button
                      key={sl.startTime}
                      type="button"
                      onClick={() => setStartTime(sl.startTime)}
                      className={`px-3 py-1.5 text-xs font-mono-num whitespace-nowrap rounded-lg border transition-colors ${
                        startTime === sl.startTime
                          ? 'clinic-btn-primary border-transparent font-semibold'
                          : 'border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800'
                      }`}
                    >
                      {formatTimeRange12h(sl.startTime, sl.endTime)}
                    </button>
                  ))}
                </div>
              )}
              {selectedDayMeta?.note && date && !slotClosedReason && (
                <p className="text-[11px] text-slate-500">Schedule Note: {selectedDayMeta.note}</p>
              )}
            </div>

            <input
              placeholder="Reason for visit (optional)"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
            />

            <button
              type="submit"
              disabled={!date || !startTime || bookingBusy}
              className="clinic-btn-primary w-full py-2.5 text-sm font-semibold rounded-lg disabled:opacity-40"
            >
              {bookingBusy
                ? 'Booking Slot...'
                : startTime
                  ? `Confirm Slot (${formatDate(date, dateFormat)} at ${formatTime12h(startTime)})`
                  : 'Select an Available Time Slot'}
            </button>
          </form>

          {/* Right Column: Active Medicine Schedules + Optional Email Reports */}
          <div className="lg:col-span-6 space-y-6">
            <DataTable
              title={t.patientPortal.mySchedules}
              subtitle={t.patientPortal.selfReportNote}
              exportFileName="my-medicine-schedules"
              data={data?.schedules ?? []}
              getRowKey={(s) => s.id}
              searchPlaceholder="Search medicine, dosage, or dates..."
              emptyMessage="No active medicine schedules yet."
              branding={clinicBranding}
              compact
              columns={[
                {
                  key: 'medicine_name',
                  header: 'Medicine & Dosage',
                  exportValue: (s) => `${s.medicine_name} — ${s.dose_instructions || ''}`,
                  render: (s) => (
                    <div>
                      <p className="font-semibold text-sm">{s.medicine_name}</p>
                      <p className="text-xs text-slate-600 dark:text-slate-400">
                        {s.dose_instructions}{s.special_instructions ? ` · ${s.special_instructions}` : ''}
                      </p>
                    </div>
                  ),
                },
                {
                  key: 'dates',
                  header: 'Duration',
                  exportValue: (s) => `${formatDate(s.start_date, dateFormat)} to ${formatDate(s.end_date, dateFormat)}`,
                  render: (s) => (
                    <span className="font-mono-num text-xs text-slate-500">
                      {formatDate(s.start_date, dateFormat)} → {formatDate(s.end_date, dateFormat)}
                    </span>
                  ),
                },
                {
                  key: 'actions',
                  header: 'Log Dose',
                  isAction: true,
                  align: 'right',
                  render: (s) => (
                    <div className="inline-flex items-center gap-1.5">
                      <button type="button" onClick={() => handleLogDose(s.id, 'taken')} className="clinic-btn-primary inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium rounded-lg">
                        <Check className="w-3 h-3" />
                        {t.patientPortal.markTaken}
                      </button>
                      <button type="button" onClick={() => handleLogDose(s.id, 'skipped')} className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium rounded-lg border border-slate-300 dark:border-slate-700">
                        <X className="w-3 h-3" />
                        {t.patientPortal.markSkipped}
                      </button>
                    </div>
                  ),
                },
              ]}
            />

            {/* Optional Email for Medical Reports */}
            <form
              onSubmit={handleEmailReports}
              className="no-print clinic-card-surface border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-3"
            >
              <div className="flex items-start gap-2.5">
                <Mail className="w-4 h-4 clinic-brand-text shrink-0 mt-0.5" />
                <div>
                  <h3 className="text-sm font-semibold">Optional Email for Report Delivery</h3>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Email is never required. If you want your shared prescriptions and clinic reports sent by email, enter an email address below anytime.
                  </p>
                </div>
              </div>
              <div className="flex flex-wrap gap-2">
                <input
                  type="email"
                  value={reportEmail}
                  onChange={(e) => setReportEmail(e.target.value)}
                  placeholder="Optional email (e.g. family@example.com)"
                  className="flex-1 min-w-[200px] px-3 py-2 text-xs rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                />
                <button
                  type="button"
                  disabled={emailBusy}
                  onClick={handleSaveEmail}
                  className="px-3 py-2 text-xs font-medium rounded-lg border border-slate-300 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-40"
                >
                  Save Email
                </button>
                <button
                  type="submit"
                  disabled={emailBusy || !reportEmail.trim()}
                  className="clinic-btn-primary inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-lg disabled:opacity-40"
                >
                  <Send className="w-3.5 h-3.5" />
                  Email My Reports
                </button>
              </div>
            </form>
          </div>
        </div>

        {/* Shared Prescriptions DataTable */}
        <DataTable
          title={t.patientPortal.myPrescriptions}
          subtitle="Clinician-signed prescriptions shared by your doctor"
          exportFileName="my-prescriptions"
          data={data?.prescriptions ?? []}
          getRowKey={(rx) => rx.id}
          searchPlaceholder="Search Rx number, doctor, or diagnosis..."
          emptyMessage="No clinician-shared prescriptions available yet."
          branding={clinicBranding}
          columns={[
            {
              key: 'prescription_number',
              header: 'Rx Number',
              exportValue: (rx) => `${rx.prescription_number} v${rx.version || 1}`,
              render: (rx) => <span className="font-semibold font-mono-num text-xs">{rx.prescription_number} · v{rx.version}</span>,
            },
            {
              key: 'doctor_name',
              header: 'Doctor',
              exportValue: (rx) => rx.doctor_name,
              render: (rx) => <span className="text-xs font-medium">{rx.doctor_name}</span>,
            },
            {
              key: 'diagnosis_summary',
              header: 'Diagnosis / Notes',
              exportValue: (rx) => rx.diagnosis_summary || '—',
              render: (rx) => <span className="text-xs text-slate-600 dark:text-slate-300">{rx.diagnosis_summary || '—'}</span>,
            },
            {
              key: 'actions',
              header: 'A4 PDF',
              isAction: true,
              align: 'right',
              render: (rx) => (
                <button
                  type="button"
                  onClick={async () => {
                    const detail = await apiRequest(`/api/patient-portal/prescriptions/${rx.id}`);
                    setPreviewRx(detail);
                  }}
                  className="inline-flex items-center gap-1 text-xs font-medium clinic-brand-text hover:underline whitespace-nowrap"
                >
                  <FileText className="w-3.5 h-3.5" />
                  View / Download A4 PDF
                </button>
              ),
            },
          ]}
        />

        {/* Appointments DataTable & Privacy Consents */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          <div className="lg:col-span-8">
            <DataTable
              title={t.patientPortal.myAppointments}
              subtitle="Upcoming visits, completed consultations, and any doctor cancellation notes"
              exportFileName="my-appointments"
              data={data?.appointments ?? []}
              getRowKey={(a) => a.id}
              searchPlaceholder="Search date, time, doctor, status, or cancellation note..."
              emptyMessage="No appointments booked yet."
              branding={clinicBranding}
              compact
              columns={[
                {
                  key: 'appointment_date',
                  header: 'Date & Time',
                  exportValue: (a) => `${formatDate(a.appointment_date, dateFormat)} ${formatTimeRange12h(a.start_time, a.end_time, ' - ')}`,
                  render: (a) => (
                    <span className="font-mono-num text-xs font-semibold">
                      {formatDate(a.appointment_date, dateFormat)} · {formatTimeRange12h(a.start_time, a.end_time)}
                    </span>
                  ),
                },
                {
                  key: 'doctor_name',
                  header: 'Doctor',
                  exportValue: (a) => a.doctor_name,
                  render: (a) => <span className="text-xs">{a.doctor_name}</span>,
                },
                {
                  key: 'status',
                  header: 'Status & Notes',
                  exportValue: (a) =>
                    `${a.status}${a.cancellation_reason ? ` — ${a.cancellation_reason}` : ''}`,
                  render: (a) => (
                    <div>
                      <span
                        className={`text-xs font-medium ${
                          a.status === 'cancelled'
                            ? 'text-red-600 dark:text-red-400'
                            : a.status === 'completed'
                              ? 'text-emerald-700 dark:text-emerald-400'
                              : ''
                        }`}
                      >
                        {String(a.status || '').replace('_', ' ')}
                      </span>
                      {a.cancellation_reason && (
                        <p className="text-[11px] text-red-600 dark:text-red-400 mt-0.5 max-w-xs">
                          Note: {a.cancellation_reason}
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
                  render: (a) =>
                    ['requested', 'confirmed'].includes(a.status) ? (
                      <button
                        type="button"
                        onClick={async () => {
                          await apiRequest(`/api/patient-portal/appointments/${a.id}/cancel`, { method: 'POST' });
                          showMsg('Appointment cancelled.');
                          load();
                          if (doctorId) loadDoctorCalendar(doctorId, calMonth);
                        }}
                        className="text-xs text-red-600 hover:underline"
                      >
                        Cancel
                      </button>
                    ) : (
                      <span className="text-xs text-slate-400">—</span>
                    ),
                },
              ]}
            />
          </div>

          <section className="no-print lg:col-span-4 clinic-card-surface border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-3 self-start">
            <h2 className="text-base font-display font-semibold">{t.patientPortal.privacyConsents}</h2>
            {(data?.consents ?? [])
              .filter((c: any) => c.consent_type !== 'clinical_records')
              .map((c: any) => (
                <div key={c.id} className="py-2 flex items-center justify-between text-xs border-b border-slate-100 dark:border-slate-800 last:border-0">
                  <span>{c.consent_type.replace(/_/g, ' ')}</span>
                  <button
                    type="button"
                    onClick={async () => {
                      await apiRequest('/api/patient-portal/consents', {
                        method: 'PUT',
                        body: { consentType: c.consent_type, granted: c.granted !== 1 },
                      });
                      load();
                    }}
                    className={c.granted === 1 ? 'text-emerald-700 dark:text-emerald-400 font-medium' : 'text-slate-400'}
                  >
                    {c.granted === 1 ? 'Opted In' : 'Opted Out'}
                  </button>
                </div>
              ))}
          </section>
        </div>
      </main>

      <footer className="no-print border-t border-slate-200 dark:border-slate-800 mt-10 py-6 px-6">
        <div className="max-w-6xl mx-auto flex flex-col sm:flex-row items-center justify-between gap-3 text-xs text-slate-500 dark:text-slate-400">
          {activeLogoUrl ? (
            <div className="flex items-center gap-2">
              <img src={activeLogoUrl} alt={clinic?.name || 'Clinic logo'} className="h-6 max-w-[110px] object-contain" />
              <span className="font-semibold clinic-brand-text">{clinic?.name}</span>
            </div>
          ) : (
            <UpcharDeskLogo variant="horizontal" className="h-7 w-auto" />
          )}
          <p>{clinic?.name} · Patient Health Portal</p>
        </div>
      </footer>

      {previewRx && (
        <PrescriptionPrintModal
          data={previewRx}
          lang={lang}
          dateFormat={dateFormat}
          canSign={false}
          onClose={() => setPreviewRx(null)}
        />
      )}
    </div>
  );
};
