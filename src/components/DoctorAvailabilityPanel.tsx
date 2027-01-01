import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Calendar,
  CalendarClock,
  CalendarPlus,
  ChevronLeft,
  ChevronRight,
  Clock,
  Plus,
  Save,
  Trash2,
  XCircle,
} from 'lucide-react';
import { apiRequest } from '../lib/api.ts';
import { formatTenDigitPhone } from '../lib/phone.ts';
import { formatTime12h, formatTimeRange12h } from '../lib/time.ts';
import { DEFAULT_DATE_FORMAT, formatDate } from '../lib/date.ts';
import type { DateFormatOption } from '../lib/date.ts';
import type { ClinicPrintBranding } from '../lib/pdf.ts';
import { DataTable } from './DataTable.tsx';
import { DateInput } from './DateInput.tsx';

interface Props {
  session: any;
  branding?: ClinicPrintBranding;
  dateFormat?: DateFormatOption;
  onFeedback: (msg: string, isError?: boolean) => void;
}

interface DaySession {
  startTime: string;
  endTime: string;
}

interface CalendarDay {
  date: string;
  dayOfWeek: number;
  status: 'available' | 'full' | 'closed' | 'unavailable';
  availableCount: number;
  totalCount: number;
  windows: Array<{ startTime: string; endTime: string }>;
  note?: string;
  source?: string;
}

const DAY_NAMES = [
  { idx: 1, short: 'Mon', label: 'Monday' },
  { idx: 2, short: 'Tue', label: 'Tuesday' },
  { idx: 3, short: 'Wed', label: 'Wednesday' },
  { idx: 4, short: 'Thu', label: 'Thursday' },
  { idx: 5, short: 'Fri', label: 'Friday' },
  { idx: 6, short: 'Sat', label: 'Saturday' },
  { idx: 0, short: 'Sun', label: 'Sunday' },
];

const CALENDAR_HEADERS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

const EMERGENCY_PRESETS = [
  'Doctor unavailable due to an urgent clinical emergency.',
  'Doctor called for emergency hospital duty; please rebook next available slot.',
  'Unexpected personal emergency — clinic desk will assist with rescheduling.',
  'Doctor attending mandatory medical conference / CME.',
];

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

export const DoctorAvailabilityPanel: React.FC<Props> = ({
  session,
  branding,
  dateFormat = DEFAULT_DATE_FORMAT,
  onFeedback,
}) => {
  const permissions: string[] = session.permissions ?? [];
  const isManager = permissions.includes('clinic.settings.manage');
  const ownDoctorId: string | null = session.doctorId ?? null;
  const canManageAppointments = permissions.includes('appointments.manage');

  const [tab, setTab] = useState<'weekly' | 'calendar' | 'emergency'>('weekly');
  const [doctors, setDoctors] = useState<any[]>([]);
  const [rules, setRules] = useState<any[]>([]);
  const [exceptions, setExceptions] = useState<any[]>([]);
  const [selectedDoctorId, setSelectedDoctorId] = useState<string>(ownDoctorId || '');

  // Weekly recurring state: map dayOfWeek (0..6) -> sessions[]
  const [weeklyMap, setWeeklyMap] = useState<Record<number, DaySession[]>>({
    0: [],
    1: [],
    2: [],
    3: [],
    4: [],
    5: [],
    6: [],
  });
  const [slotDuration, setSlotDuration] = useState<number>(20);
  const [savingWeekly, setSavingWeekly] = useState(false);

  // Monthly calendar & custom dates state
  const [month, setMonth] = useState<string>(new Date().toISOString().slice(0, 7));
  const [calendarDays, setCalendarDays] = useState<CalendarDay[]>([]);
  const [loadingCal, setLoadingCal] = useState(false);
  const [selectedDates, setSelectedDates] = useState<string[]>([]);
  const [customSessions, setCustomSessions] = useState<DaySession[]>([{ startTime: '10:00', endTime: '13:00' }]);
  const [customDuration, setCustomDuration] = useState<number>(20);
  const [customNote, setCustomNote] = useState<string>('Custom doctor availability');
  const [savingCustom, setSavingCustom] = useState(false);

  // Emergency cancel state
  const [emergDate, setEmergDate] = useState<string>(new Date().toISOString().slice(0, 10));
  const [emergFullDay, setEmergFullDay] = useState<boolean>(true);
  const [emergStart, setEmergStart] = useState<string>('09:30');
  const [emergEnd, setEmergEnd] = useState<string>('13:00');
  const [emergReason, setEmergReason] = useState<string>('');
  const [emergCancelAppts, setEmergCancelAppts] = useState<boolean>(true);
  const [affectedAppts, setAffectedAppts] = useState<any[]>([]);
  const [loadingAffected, setLoadingAffected] = useState(false);
  const [savingEmerg, setSavingEmerg] = useState(false);

  const canEditSelectedDoctor =
    canManageAppointments && (isManager || (Boolean(ownDoctorId) && ownDoctorId === selectedDoctorId));

  const loadAvailability = async (targetDocId?: string) => {
    try {
      const docParam = targetDocId || selectedDoctorId;
      const url = docParam
        ? `/api/clinic/availability?doctorId=${encodeURIComponent(docParam)}`
        : '/api/clinic/availability';
      const res = await apiRequest<{ doctors: any[]; rules: any[]; exceptions: any[] }>(url);
      setDoctors(res.doctors ?? []);
      setRules(res.rules ?? []);
      setExceptions(res.exceptions ?? []);

      const resolvedDocId =
        docParam || (ownDoctorId && res.doctors.some((d) => d.id === ownDoctorId) ? ownDoctorId : res.doctors[0]?.id || '');

      if (resolvedDocId && resolvedDocId !== selectedDoctorId) {
        setSelectedDoctorId(resolvedDocId);
      }

      const activeDoc = (res.doctors ?? []).find((d) => d.id === resolvedDocId);
      if (activeDoc?.slot_duration_minutes) {
        setSlotDuration(activeDoc.slot_duration_minutes);
        setCustomDuration(activeDoc.slot_duration_minutes);
      }

      const nextMap: Record<number, DaySession[]> = { 0: [], 1: [], 2: [], 3: [], 4: [], 5: [], 6: [] };
      for (const r of (res.rules ?? []).filter((row) => row.doctor_id === resolvedDocId && row.is_active !== 0)) {
        const dIdx = Number(r.day_of_week);
        if (!nextMap[dIdx]) nextMap[dIdx] = [];
        nextMap[dIdx].push({ startTime: r.start_time, endTime: r.end_time });
      }
      setWeeklyMap(nextMap);
    } catch (err: any) {
      onFeedback(err.message, true);
    }
  };

  const loadCalendar = async (docId: string, ym: string) => {
    if (!docId) return;
    setLoadingCal(true);
    try {
      const res = await apiRequest<{ days: CalendarDay[] }>(
        `/api/appointments/doctor-calendar?doctorId=${encodeURIComponent(docId)}&month=${encodeURIComponent(ym)}`
      );
      setCalendarDays(res.days ?? []);
    } catch (err: any) {
      onFeedback(err.message, true);
    } finally {
      setLoadingCal(false);
    }
  };

  const loadAffectedAppointments = async () => {
    if (!selectedDoctorId || !emergDate) return;
    setLoadingAffected(true);
    try {
      const qs = new URLSearchParams({ doctorId: selectedDoctorId, date: emergDate });
      if (!emergFullDay && emergStart && emergEnd && emergEnd > emergStart) {
        qs.set('startTime', emergStart);
        qs.set('endTime', emergEnd);
      }
      const res = await apiRequest<{ affected: any[] }>(`/api/clinic/availability/affected-appointments?${qs.toString()}`);
      setAffectedAppts(res.affected ?? []);
    } catch {
      setAffectedAppts([]);
    } finally {
      setLoadingAffected(false);
    }
  };

  useEffect(() => {
    loadAvailability(selectedDoctorId || undefined);
  }, [selectedDoctorId]);

  useEffect(() => {
    if (selectedDoctorId) {
      loadCalendar(selectedDoctorId, month);
    }
  }, [selectedDoctorId, month]);

  useEffect(() => {
    if (tab === 'emergency' && selectedDoctorId && emergDate) {
      loadAffectedAppointments();
    }
  }, [tab, selectedDoctorId, emergDate, emergFullDay, emergStart, emergEnd]);

  const applyWeeklyPreset = (preset: 'mon_fri' | 'mon_sat' | 'weekends' | 'mwf' | 'tts' | 'clear') => {
    const empty: Record<number, DaySession[]> = { 0: [], 1: [], 2: [], 3: [], 4: [], 5: [], 6: [] };
    if (preset === 'mon_fri') {
      [1, 2, 3, 4, 5].forEach((d) => {
        empty[d] = [
          { startTime: '09:30', endTime: '13:00' },
          { startTime: '16:00', endTime: '19:00' },
        ];
      });
    } else if (preset === 'mon_sat') {
      [1, 2, 3, 4, 5].forEach((d) => {
        empty[d] = [
          { startTime: '09:30', endTime: '13:00' },
          { startTime: '16:00', endTime: '19:00' },
        ];
      });
      empty[6] = [{ startTime: '09:30', endTime: '13:30' }];
    } else if (preset === 'weekends') {
      empty[6] = [{ startTime: '10:00', endTime: '14:00' }];
      empty[0] = [{ startTime: '10:00', endTime: '13:00' }];
    } else if (preset === 'mwf') {
      [1, 3, 5].forEach((d) => {
        empty[d] = [{ startTime: '10:00', endTime: '14:00' }];
      });
    } else if (preset === 'tts') {
      [2, 4, 6].forEach((d) => {
        empty[d] = [{ startTime: '10:00', endTime: '14:00' }];
      });
    }
    setWeeklyMap(empty);
  };

  const handleSaveWeekly = async () => {
    if (!selectedDoctorId) return;
    const sessions: Array<{ dayOfWeek: number; startTime: string; endTime: string; slotDurationMinutes: number }> = [];
    for (const day of DAY_NAMES) {
      for (const s of weeklyMap[day.idx] || []) {
        if (s.endTime <= s.startTime) {
          onFeedback(`${day.label}: End time (${formatTime12h(s.endTime)}) must be after start time (${formatTime12h(s.startTime)}).`, true);
          return;
        }
        sessions.push({
          dayOfWeek: day.idx,
          startTime: s.startTime,
          endTime: s.endTime,
          slotDurationMinutes: slotDuration,
        });
      }
    }

    setSavingWeekly(true);
    try {
      await apiRequest('/api/clinic/availability/weekly', {
        method: 'PUT',
        body: {
          doctorId: selectedDoctorId,
          slotDurationMinutes: slotDuration,
          sessions,
        },
      });
      onFeedback('Doctor weekly availability saved. Patients can now book ONLY during these timings.');
      await loadAvailability(selectedDoctorId);
      await loadCalendar(selectedDoctorId, month);
    } catch (err: any) {
      onFeedback(err.message, true);
    } finally {
      setSavingWeekly(false);
    }
  };

  const toggleCalendarDate = (dateStr: string) => {
    setSelectedDates((prev) =>
      prev.includes(dateStr) ? prev.filter((d) => d !== dateStr) : [...prev, dateStr].sort()
    );
  };

  const selectAlternateDatesInMonth = () => {
    const todayIso = new Date().toISOString().slice(0, 10);
    const futureDays = calendarDays.filter((d) => d.date >= todayIso);
    const alt = futureDays.filter((_, i) => i % 2 === 0).map((d) => d.date);
    setSelectedDates(alt);
  };

  const handleSaveCustomDates = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedDoctorId || selectedDates.length === 0) {
      onFeedback('Click one or more dates on the calendar first.', true);
      return;
    }
    for (const s of customSessions) {
      if (s.endTime <= s.startTime) {
        onFeedback(`End time (${formatTime12h(s.endTime)}) must be after start time (${formatTime12h(s.startTime)}).`, true);
        return;
      }
    }

    setSavingCustom(true);
    try {
      await apiRequest('/api/clinic/availability/date-schedule', {
        method: 'POST',
        body: {
          doctorId: selectedDoctorId,
          dates: selectedDates,
          sessions: customSessions.map((s) => ({
            startTime: s.startTime,
            endTime: s.endTime,
            slotDurationMinutes: customDuration,
          })),
          note: customNote.trim() || 'Custom doctor availability',
        },
      });
      onFeedback(`Custom timings saved for ${selectedDates.length} date(s).`);
      setSelectedDates([]);
      await loadAvailability(selectedDoctorId);
      await loadCalendar(selectedDoctorId, month);
    } catch (err: any) {
      onFeedback(err.message, true);
    } finally {
      setSavingCustom(false);
    }
  };

  const handleEmergencyCancel = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedDoctorId) return;
    if (emergReason.trim().length < 4) {
      onFeedback('Please enter a clear cancellation note (at least 4 characters).', true);
      return;
    }
    if (!emergFullDay && emergEnd <= emergStart) {
      onFeedback('End time must be after start time for partial-day unavailability.', true);
      return;
    }

    setSavingEmerg(true);
    try {
      const res = await apiRequest<{ cancelledCount: number }>('/api/clinic/availability/emergency-cancel', {
        method: 'POST',
        body: {
          doctorId: selectedDoctorId,
          date: emergDate,
          fullDay: emergFullDay,
          startTime: emergFullDay ? undefined : emergStart,
          endTime: emergFullDay ? undefined : emergEnd,
          reason: emergReason.trim(),
          cancelAffectedAppointments: emergCancelAppts,
        },
      });
      onFeedback(
        res.cancelledCount > 0
          ? `Doctor marked unavailable on ${emergDate}. ${res.cancelledCount} appointment(s) cancelled and patients notified with your note.`
          : `Doctor marked unavailable on ${emergDate}. No booked appointments were affected.`
      );
      setEmergReason('');
      await loadAvailability(selectedDoctorId);
      await loadCalendar(selectedDoctorId, month);
      await loadAffectedAppointments();
    } catch (err: any) {
      onFeedback(err.message, true);
    } finally {
      setSavingEmerg(false);
    }
  };

  const handleDeleteException = async (exId: string) => {
    try {
      await apiRequest(`/api/clinic/availability/exceptions/${exId}`, { method: 'DELETE' });
      onFeedback('Schedule override / leave record removed.');
      await loadAvailability(selectedDoctorId);
      await loadCalendar(selectedDoctorId, month);
    } catch (err: any) {
      onFeedback(err.message, true);
    }
  };

  const leadingEmptyDays = useMemo(() => {
    if (calendarDays.length === 0) return 0;
    return calendarDays[0].dayOfWeek;
  }, [calendarDays]);

  const activeDoctor = doctors.find((d) => d.id === selectedDoctorId);
  const doctorExceptions = exceptions.filter((ex) => !ex.doctor_id || ex.doctor_id === selectedDoctorId);

  return (
    <div className="space-y-6">
      {/* Header & Doctor Selector */}
      <div className="no-print flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-display font-bold flex items-center gap-2">
            <CalendarClock className="w-5 h-5 clinic-brand-text" />
            Doctor Availability Calendar &amp; Emergency Leave
          </h1>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            Set exact weekly hours, alternate dates, weekend timings, or emergency cancellations. Patients see and book ONLY the timings published here.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <label className="text-xs font-medium text-slate-500">Doctor:</label>
          <select
            value={selectedDoctorId}
            disabled={!isManager && Boolean(ownDoctorId)}
            onChange={(e) => {
              setSelectedDoctorId(e.target.value);
              setSelectedDates([]);
            }}
            className="px-3 py-2 text-xs font-medium rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 disabled:opacity-75"
          >
            {doctors.map((d) => (
              <option key={d.id} value={d.id}>
                {d.display_name} ({d.qualifications})
              </option>
            ))}
          </select>
        </div>
      </div>

      {/* Mode Tabs */}
      <div className="no-print inline-flex flex-wrap p-1 bg-slate-200/70 dark:bg-slate-900 rounded-xl text-xs gap-1">
        <button
          type="button"
          onClick={() => setTab('weekly')}
          className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg font-medium transition-colors ${
            tab === 'weekly'
              ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-xs'
              : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
          }`}
        >
          <Clock className="w-3.5 h-3.5" />
          Weekly Recurring Timings
        </button>
        <button
          type="button"
          onClick={() => setTab('calendar')}
          className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg font-medium transition-colors ${
            tab === 'calendar'
              ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-xs'
              : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
          }`}
        >
          <CalendarPlus className="w-3.5 h-3.5" />
          Custom Dates &amp; Alternate Calendar
        </button>
        <button
          type="button"
          onClick={() => setTab('emergency')}
          className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg font-medium transition-colors ${
            tab === 'emergency'
              ? 'bg-red-600 text-white shadow-xs'
              : 'text-red-700 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/30'
          }`}
        >
          <AlertTriangle className="w-3.5 h-3.5" />
          Emergency Unavailable &amp; Cancel
        </button>
      </div>

      {/* TAB 1: WEEKLY RECURRING SCHEDULE */}
      {tab === 'weekly' && (
        <section className="clinic-card-surface border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-4 pb-4 border-b border-slate-200 dark:border-slate-800">
            <div>
              <h2 className="text-sm font-semibold">
                Weekly OPD Timings — {activeDoctor?.display_name || 'Selected Doctor'}
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Configure multiple sessions per day (e.g., Morning + Evening). Unchecked days will NOT be shown to patients.
              </p>
            </div>
            <div className="flex items-center gap-2 text-xs">
              <label className="text-slate-500">Slot Duration:</label>
              <select
                disabled={!canEditSelectedDoctor}
                value={slotDuration}
                onChange={(e) => setSlotDuration(Number(e.target.value))}
                className="px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono-num"
              >
                {[10, 15, 20, 30, 45, 60].map((mins) => (
                  <option key={mins} value={mins}>
                    {mins} mins / patient
                  </option>
                ))}
              </select>
            </div>
          </div>

          {canEditSelectedDoctor && (
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <span className="text-slate-500 font-medium">Quick Presets:</span>
              <button type="button" onClick={() => applyWeeklyPreset('mon_fri')} className="px-2.5 py-1 rounded-md border border-slate-300 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800">
                Mon–Fri (Morning + Eve)
              </button>
              <button type="button" onClick={() => applyWeeklyPreset('mon_sat')} className="px-2.5 py-1 rounded-md border border-slate-300 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800">
                Mon–Sat Standard
              </button>
              <button type="button" onClick={() => applyWeeklyPreset('weekends')} className="px-2.5 py-1 rounded-md border border-slate-300 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800">
                Weekends Only (Sat–Sun)
              </button>
              <button type="button" onClick={() => applyWeeklyPreset('mwf')} className="px-2.5 py-1 rounded-md border border-slate-300 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800">
                Alternate (Mon/Wed/Fri)
              </button>
              <button type="button" onClick={() => applyWeeklyPreset('tts')} className="px-2.5 py-1 rounded-md border border-slate-300 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800">
                Alternate (Tue/Thu/Sat)
              </button>
              <button type="button" onClick={() => applyWeeklyPreset('clear')} className="px-2.5 py-1 rounded-md border border-red-200 dark:border-red-900/60 text-red-600 hover:bg-red-50 dark:hover:bg-red-950/30">
                Clear All
              </button>
            </div>
          )}

          <div className="divide-y divide-slate-100 dark:divide-slate-800">
            {DAY_NAMES.map((day) => {
              const daySessions = weeklyMap[day.idx] || [];
              const isAvailable = daySessions.length > 0;
              return (
                <div key={day.idx} className="py-3.5 flex flex-col md:flex-row md:items-start gap-3">
                  <div className="w-40 flex items-center gap-2.5 shrink-0 pt-1">
                    <input
                      type="checkbox"
                      disabled={!canEditSelectedDoctor}
                      checked={isAvailable}
                      onChange={(e) => {
                        setWeeklyMap((prev) => ({
                          ...prev,
                          [day.idx]: e.target.checked ? [{ startTime: '09:30', endTime: '13:00' }] : [],
                        }));
                      }}
                    />
                    <span className={`text-sm font-semibold ${isAvailable ? '' : 'text-slate-400'}`}>
                      {day.label}
                    </span>
                  </div>

                  <div className="flex-1 space-y-2">
                    {!isAvailable ? (
                      <p className="text-xs text-slate-400 pt-1">Not available (hidden from patient booking)</p>
                    ) : (
                      daySessions.map((sess, sIdx) => (
                        <div key={sIdx} className="flex flex-wrap items-center gap-2">
                          <span className="text-[11px] font-medium text-slate-500 w-16">
                            Session {sIdx + 1}
                          </span>
                          <input
                            type="time"
                            disabled={!canEditSelectedDoctor}
                            value={sess.startTime}
                            onChange={(e) => {
                              const next = [...daySessions];
                              next[sIdx] = { ...next[sIdx], startTime: e.target.value };
                              setWeeklyMap((prev) => ({ ...prev, [day.idx]: next }));
                            }}
                            className="px-2.5 py-1.5 text-xs font-mono-num rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                          />
                          <span className="text-xs text-slate-400">to</span>
                          <input
                            type="time"
                            disabled={!canEditSelectedDoctor}
                            value={sess.endTime}
                            onChange={(e) => {
                              const next = [...daySessions];
                              next[sIdx] = { ...next[sIdx], endTime: e.target.value };
                              setWeeklyMap((prev) => ({ ...prev, [day.idx]: next }));
                            }}
                            className="px-2.5 py-1.5 text-xs font-mono-num rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                          />
                          {canEditSelectedDoctor && (
                            <button
                              type="button"
                              onClick={() => {
                                const next = daySessions.filter((_, idx) => idx !== sIdx);
                                setWeeklyMap((prev) => ({ ...prev, [day.idx]: next }));
                              }}
                              className="p-1.5 text-slate-400 hover:text-red-600"
                              title="Remove session"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </div>
                      ))
                    )}
                    {canEditSelectedDoctor && isAvailable && daySessions.length < 4 && (
                      <button
                        type="button"
                        onClick={() => {
                          setWeeklyMap((prev) => ({
                            ...prev,
                            [day.idx]: [...(prev[day.idx] || []), { startTime: '16:30', endTime: '19:30' }],
                          }));
                        }}
                        className="inline-flex items-center gap-1 text-xs font-medium clinic-brand-text hover:underline"
                      >
                        <Plus className="w-3.5 h-3.5" />
                        Add Evening / Extra Session
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>

          {canEditSelectedDoctor && (
            <div className="pt-3 flex items-center justify-between gap-3 border-t border-slate-200 dark:border-slate-800">
              <p className="text-xs text-slate-500">
                Active weekly sessions: <strong className="font-mono-num">{Object.values(weeklyMap).reduce((s, arr) => s + arr.length, 0)}</strong>
              </p>
              <button
                type="button"
                disabled={savingWeekly}
                onClick={handleSaveWeekly}
                className="clinic-btn-primary inline-flex items-center gap-1.5 px-5 py-2.5 text-xs font-semibold rounded-lg disabled:opacity-50"
              >
                <Save className="w-3.5 h-3.5" />
                {savingWeekly ? 'Saving Weekly Schedule...' : 'Save Weekly Availability'}
              </button>
            </div>
          )}
        </section>
      )}

      {/* TAB 2: INTERACTIVE MONTHLY CALENDAR & CUSTOM DATES */}
      {tab === 'calendar' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          <div className="lg:col-span-7 clinic-card-surface border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setMonth((m) => shiftMonth(m, -1))}
                  className="p-1.5 rounded-lg border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800"
                  aria-label="Previous month"
                >
                  <ChevronLeft className="w-4 h-4" />
                </button>
                <h2 className="text-sm font-display font-bold min-w-[140px] text-center">
                  {formatMonthLabel(month)}
                </h2>
                <button
                  type="button"
                  onClick={() => setMonth((m) => shiftMonth(m, 1))}
                  className="p-1.5 rounded-lg border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800"
                  aria-label="Next month"
                >
                  <ChevronRight className="w-4 h-4" />
                </button>
              </div>
              {canEditSelectedDoctor && (
                <div className="flex items-center gap-1.5 text-[11px]">
                  <button
                    type="button"
                    onClick={selectAlternateDatesInMonth}
                    className="px-2.5 py-1 rounded-md border border-slate-300 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800"
                  >
                    Select Alternate Dates
                  </button>
                  {selectedDates.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setSelectedDates([])}
                      className="px-2 py-1 rounded-md text-slate-500 hover:text-red-600"
                    >
                      Clear ({selectedDates.length})
                    </button>
                  )}
                </div>
              )}
            </div>

            <div className="grid grid-cols-7 gap-1.5 text-center text-[11px] font-semibold text-slate-500">
              {CALENDAR_HEADERS.map((h) => (
                <div key={h} className="py-1">{h}</div>
              ))}
            </div>

            {loadingCal ? (
              <div className="py-16 text-center text-xs text-slate-500">Loading doctor calendar...</div>
            ) : (
              <div className="grid grid-cols-7 gap-1.5">
                {Array.from({ length: leadingEmptyDays }).map((_, i) => (
                  <div key={`empty-${i}`} className="h-16" />
                ))}
                {calendarDays.map((day) => {
                  const isSelected = selectedDates.includes(day.date);
                  const dayNum = Number(day.date.slice(8, 10));
                  const statusTone =
                    day.status === 'available'
                      ? 'border-emerald-300 dark:border-emerald-800 bg-emerald-50/70 dark:bg-emerald-950/30 text-emerald-950 dark:text-emerald-200'
                      : day.status === 'full'
                        ? 'border-amber-300 dark:border-amber-800 bg-amber-50/70 dark:bg-amber-950/30 text-amber-900 dark:text-amber-200'
                        : day.status === 'closed'
                          ? 'border-red-300 dark:border-red-800 bg-red-50/70 dark:bg-red-950/30 text-red-800 dark:text-red-300'
                          : 'border-slate-200 dark:border-slate-800 bg-slate-50/40 dark:bg-slate-950/40 text-slate-400';
                  return (
                    <button
                      key={day.date}
                      type="button"
                      disabled={!canEditSelectedDoctor}
                      onClick={() => toggleCalendarDate(day.date)}
                      title={
                        day.status === 'closed'
                          ? `Unavailable: ${day.note || 'Closed'}`
                          : day.windows.length > 0
                            ? `${day.availableCount}/${day.totalCount} slots (${day.windows.map((w) => formatTimeRange12h(w.startTime, w.endTime)).join(', ')})`
                            : 'Not scheduled'
                      }
                      className={`h-16 p-1.5 rounded-lg border text-left flex flex-col justify-between transition-all ${statusTone} ${
                        isSelected ? 'ring-2 ring-slate-900 dark:ring-white scale-[1.02]' : ''
                      }`}
                    >
                      <div className="flex items-center justify-between w-full">
                        <span className="text-xs font-mono-num font-bold">{dayNum}</span>
                        {day.source === 'custom_date' && (
                          <span className="w-1.5 h-1.5 rounded-full bg-sky-500" title="Custom date override" />
                        )}
                      </div>
                      <span className="text-[10px] font-mono-num leading-tight truncate">
                        {day.status === 'available'
                          ? `${day.availableCount} open`
                          : day.status === 'full'
                            ? 'Full'
                            : day.status === 'closed'
                              ? 'Closed'
                              : 'Off'}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}

            <div className="flex flex-wrap items-center gap-4 pt-2 border-t border-slate-200 dark:border-slate-800 text-[11px] text-slate-500">
              <span className="inline-flex items-center gap-1.5"><span className="w-2.5 h-2.5 rounded-xs bg-emerald-500" /> Available</span>
              <span className="inline-flex items-center gap-1.5"><span className="w-2.5 h-2.5 rounded-xs bg-amber-500" /> Fully Booked</span>
              <span className="inline-flex items-center gap-1.5"><span className="w-2.5 h-2.5 rounded-xs bg-red-500" /> Emergency / Closed</span>
              <span className="inline-flex items-center gap-1.5"><span className="w-2.5 h-2.5 rounded-xs bg-slate-300 dark:bg-slate-700" /> Not Scheduled</span>
              <span className="inline-flex items-center gap-1.5"><span className="w-2 h-2 rounded-full bg-sky-500" /> Custom Date</span>
            </div>
          </div>

          <form
            onSubmit={handleSaveCustomDates}
            className="lg:col-span-5 clinic-card-surface border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-4 self-start"
          >
            <div>
              <h3 className="text-sm font-semibold flex items-center gap-2">
                <Calendar className="w-4 h-4 clinic-brand-text" />
                Set Timings for Selected Dates
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                Click dates on the calendar to schedule alternate days, weekend clinics, or special extended OPD hours.
              </p>
            </div>

            <div className="p-3 rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 mb-1.5">
                Selected Dates ({selectedDates.length})
              </p>
              {selectedDates.length === 0 ? (
                <p className="text-xs text-slate-400">No dates selected yet. Click dates on the calendar.</p>
              ) : (
                <div className="flex flex-wrap gap-1.5">
                  {selectedDates.map((d) => (
                    <span
                      key={d}
                      className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 font-mono-num text-[11px]"
                    >
                      {formatDate(d, dateFormat)}
                      <button type="button" onClick={() => toggleCalendarDate(d)} className="text-slate-400 hover:text-red-600">
                        ×
                      </button>
                    </span>
                  ))}
                </div>
              )}
            </div>

            <div className="space-y-2">
              <label className="block text-xs font-medium">Available Time Windows</label>
              {customSessions.map((sess, idx) => (
                <div key={idx} className="flex items-center gap-2">
                  <input
                    type="time"
                    value={sess.startTime}
                    onChange={(e) => {
                      const next = [...customSessions];
                      next[idx] = { ...next[idx], startTime: e.target.value };
                      setCustomSessions(next);
                    }}
                    className="flex-1 px-2.5 py-1.5 text-xs font-mono-num rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                  />
                  <span className="text-xs text-slate-400">to</span>
                  <input
                    type="time"
                    value={sess.endTime}
                    onChange={(e) => {
                      const next = [...customSessions];
                      next[idx] = { ...next[idx], endTime: e.target.value };
                      setCustomSessions(next);
                    }}
                    className="flex-1 px-2.5 py-1.5 text-xs font-mono-num rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                  />
                  {customSessions.length > 1 && (
                    <button
                      type="button"
                      onClick={() => setCustomSessions((prev) => prev.filter((_, i) => i !== idx))}
                      className="p-1 text-slate-400 hover:text-red-600"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              ))}
              {customSessions.length < 4 && (
                <button
                  type="button"
                  onClick={() => setCustomSessions((prev) => [...prev, { startTime: '16:30', endTime: '19:00' }])}
                  className="inline-flex items-center gap-1 text-xs font-medium clinic-brand-text hover:underline"
                >
                  <Plus className="w-3.5 h-3.5" />
                  Add another session
                </button>
              )}
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium mb-1">Slot Duration</label>
                <select
                  value={customDuration}
                  onChange={(e) => setCustomDuration(Number(e.target.value))}
                  className="w-full px-2.5 py-2 text-xs font-mono-num rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                >
                  {[10, 15, 20, 30, 45, 60].map((m) => (
                    <option key={m} value={m}>{m} mins</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium mb-1">Schedule Label</label>
                <input
                  value={customNote}
                  onChange={(e) => setCustomNote(e.target.value)}
                  placeholder="e.g. Weekend OPD"
                  className="w-full px-2.5 py-2 text-xs rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                />
              </div>
            </div>

            {canEditSelectedDoctor && (
              <button
                type="submit"
                disabled={savingCustom || selectedDates.length === 0}
                className="clinic-btn-primary w-full py-2.5 text-xs font-semibold rounded-lg disabled:opacity-40"
              >
                {savingCustom ? 'Saving Custom Dates...' : `Publish Availability for ${selectedDates.length} Date(s)`}
              </button>
            )}
          </form>
        </div>
      )}

      {/* TAB 3: EMERGENCY UNAVAILABILITY & CANCELLATION WITH NOTE */}
      {tab === 'emergency' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          <form
            onSubmit={handleEmergencyCancel}
            className="lg:col-span-7 clinic-card-surface border border-red-200 dark:border-red-900/60 rounded-xl p-6 space-y-4"
          >
            <div className="flex items-start gap-2.5">
              <AlertTriangle className="w-5 h-5 text-red-600 shrink-0 mt-0.5" />
              <div>
                <h2 className="text-sm font-bold text-red-800 dark:text-red-300">
                  Emergency Unavailability &amp; Appointment Cancellation
                </h2>
                <p className="text-xs text-slate-600 dark:text-slate-400 mt-0.5">
                  Block a full day or specific hours immediately. Affected booked patients will be cancelled and notified with your cancellation note.
                </p>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-medium mb-1">Unavailable Date ({dateFormat}) *</label>
                <DateInput
                  required
                  value={emergDate}
                  onChange={setEmergDate}
                  format={dateFormat}
                  ariaLabel="Unavailable Date"
                />
              </div>
              <div>
                <label className="block text-xs font-medium mb-1">Unavailability Scope</label>
                <div className="inline-flex w-full p-1 bg-slate-100 dark:bg-slate-800 rounded-lg text-xs">
                  <button
                    type="button"
                    onClick={() => setEmergFullDay(true)}
                    className={`flex-1 py-1.5 rounded-md font-medium ${
                      emergFullDay ? 'bg-white dark:bg-slate-950 text-slate-900 dark:text-white shadow-xs' : 'text-slate-500'
                    }`}
                  >
                    Full Day
                  </button>
                  <button
                    type="button"
                    onClick={() => setEmergFullDay(false)}
                    className={`flex-1 py-1.5 rounded-md font-medium ${
                      !emergFullDay ? 'bg-white dark:bg-slate-950 text-slate-900 dark:text-white shadow-xs' : 'text-slate-500'
                    }`}
                  >
                    Specific Time
                  </button>
                </div>
              </div>
            </div>

            {!emergFullDay && (
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-medium mb-1">Unavailable From *</label>
                  <input
                    type="time"
                    required
                    value={emergStart}
                    onChange={(e) => setEmergStart(e.target.value)}
                    className="w-full px-3 py-2 text-sm font-mono-num rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium mb-1">Unavailable Until *</label>
                  <input
                    type="time"
                    required
                    value={emergEnd}
                    onChange={(e) => setEmergEnd(e.target.value)}
                    className="w-full px-3 py-2 text-sm font-mono-num rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                  />
                </div>
              </div>
            )}

            <div>
              <label className="block text-xs font-medium mb-1">
                Cancellation Note / Emergency Reason * <span className="text-slate-400 font-normal">(Shown to affected patients)</span>
              </label>
              <textarea
                required
                minLength={4}
                maxLength={240}
                rows={3}
                value={emergReason}
                onChange={(e) => setEmergReason(e.target.value)}
                placeholder="Explain why the doctor is unavailable so patients and reception staff have clear guidance..."
                className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
              />
              <div className="flex flex-wrap gap-1.5 mt-2">
                {EMERGENCY_PRESETS.map((txt) => (
                  <button
                    key={txt}
                    type="button"
                    onClick={() => setEmergReason(txt)}
                    className="px-2 py-1 text-[11px] rounded border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 text-left"
                  >
                    {txt.slice(0, 44)}...
                  </button>
                ))}
              </div>
            </div>

            <label className="flex items-start gap-2 text-xs text-slate-700 dark:text-slate-300">
              <input
                type="checkbox"
                checked={emergCancelAppts}
                onChange={(e) => setEmergCancelAppts(e.target.checked)}
                className="mt-0.5"
              />
              <span>
                Automatically cancel all affected active appointments ({affectedAppts.length}) and send the cancellation note to patients.
              </span>
            </label>

            {canEditSelectedDoctor && (
              <button
                type="submit"
                disabled={savingEmerg || emergReason.trim().length < 4}
                className="inline-flex items-center justify-center gap-2 w-full py-2.5 text-sm font-semibold rounded-lg bg-red-600 hover:bg-red-700 text-white disabled:opacity-40"
              >
                <XCircle className="w-4 h-4" />
                {savingEmerg
                  ? 'Blocking Schedule & Notifying Patients...'
                  : emergCancelAppts && affectedAppts.length > 0
                    ? `Mark Unavailable & Cancel ${affectedAppts.length} Appointment(s)`
                    : 'Mark Doctor Unavailable'}
              </button>
            )}
          </form>

          {/* Live Affected Appointments Preview */}
          <div className="lg:col-span-5 clinic-card-surface border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-3 self-start">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold">Affected Booked Appointments</h3>
              <span className="font-mono-num text-xs font-bold px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800">
                {affectedAppts.length}
              </span>
            </div>
            <p className="text-xs text-slate-500">
              Active appointments for <strong>{activeDoctor?.display_name}</strong> on <span className="font-mono-num">{formatDate(emergDate, dateFormat)}</span>
              {!emergFullDay ? ` (${formatTimeRange12h(emergStart, emergEnd)})` : ' (Full Day)'}:
            </p>

            {loadingAffected ? (
              <p className="text-xs text-slate-400 py-4">Checking booked patients...</p>
            ) : affectedAppts.length === 0 ? (
              <div className="p-4 rounded-lg bg-emerald-50/60 dark:bg-emerald-950/20 border border-emerald-200 dark:border-emerald-900/50 text-xs text-emerald-800 dark:text-emerald-300">
                No active booked appointments overlap this window. Blocking this time will prevent new bookings cleanly.
              </div>
            ) : (
              <div className="divide-y divide-slate-100 dark:divide-slate-800 max-h-72 overflow-y-auto">
                {affectedAppts.map((a) => (
                  <div key={a.id} className="py-2.5 flex items-center justify-between gap-2 text-xs">
                    <div>
                      <p className="font-semibold">{a.patient_name}</p>
                      <p className="font-mono-num text-[11px] text-slate-500">
                        {a.patient_code} · {formatTenDigitPhone(a.patient_phone)}
                      </p>
                    </div>
                    <div className="text-right font-mono-num">
                      <p className="font-semibold text-red-700 dark:text-red-400">
                        {formatTimeRange12h(a.start_time, a.end_time)}
                      </p>
                      <p className="text-[11px] text-slate-500">{a.status}</p>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Exceptions & Custom Schedule History DataTable */}
      <DataTable
        title="Custom Date Schedules & Emergency Unavailability Log"
        subtitle={`Overrides for ${activeDoctor?.display_name || 'all doctors'}`}
        exportFileName="doctor-availability-overrides"
        data={doctorExceptions}
        getRowKey={(ex) => ex.id}
        searchPlaceholder="Search date, doctor, type, timing, or cancellation note..."
        emptyMessage="No custom date schedules or emergency leaves recorded yet."
        branding={branding}
        compact
        columns={[
          {
            key: 'exception_date',
            header: 'Date',
            exportValue: (ex) => formatDate(ex.exception_date, dateFormat),
            render: (ex) => <span className="font-mono-num text-xs font-semibold">{formatDate(ex.exception_date, dateFormat)}</span>,
          },
          {
            key: 'type',
            header: 'Type',
            exportValue: (ex) => (ex.is_closed === 1 ? 'Emergency / Unavailable' : 'Custom Available'),
            render: (ex) => (
              <span
                className={`text-xs font-semibold ${
                  ex.is_closed === 1 ? 'text-red-600 dark:text-red-400' : 'text-emerald-700 dark:text-emerald-400'
                }`}
              >
                {ex.is_closed === 1 ? 'Emergency / Unavailable' : 'Custom Available'}
              </span>
            ),
          },
          {
            key: 'timing',
            header: 'Time Window',
            exportValue: (ex) => (ex.start_time && ex.end_time ? formatTimeRange12h(ex.start_time, ex.end_time, ' - ') : 'Full Day'),
            render: (ex) => (
              <span className="font-mono-num text-xs">
                {ex.start_time && ex.end_time ? formatTimeRange12h(ex.start_time, ex.end_time) : 'Full Day'}
              </span>
            ),
          },
          {
            key: 'reason',
            header: 'Note / Cancellation Reason',
            exportValue: (ex) => ex.reason || '—',
            render: (ex) => (
              <div className="text-xs max-w-md">
                <p>{ex.reason || '—'}</p>
                {Number(ex.emergency_cancelled_count || 0) > 0 && (
                  <p className="text-[11px] text-red-600 font-mono-num mt-0.5">
                    Cancelled {ex.emergency_cancelled_count} booked appointment(s)
                  </p>
                )}
              </div>
            ),
          },
          {
            key: 'actions',
            header: 'Action',
            isAction: true,
            align: 'right',
            render: (ex) =>
              canEditSelectedDoctor ? (
                <button
                  type="button"
                  onClick={() => handleDeleteException(ex.id)}
                  className="text-xs text-red-600 hover:underline"
                >
                  Remove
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
