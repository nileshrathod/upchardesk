import React, { useEffect, useMemo, useState } from 'react';
import {
  Calendar,
  CheckCircle2,
  Clock,
  MapPin,
  Phone,
  Stethoscope,
  AlertTriangle,
  ChevronLeft,
  ChevronRight,
  MessageSquare,
  Users,
  Sun,
  Moon,
} from 'lucide-react';
import { applyClinicThemeVars, parseClinicThemeConfig, resetClinicThemeVars } from '../lib/clinicTheme.ts';
import { formatTenDigitPhone, sanitizeTenDigits } from '../lib/phone.ts';
import { formatTime12h, formatTimeRange12h } from '../lib/time.ts';
import { formatDate, normalizeDateFormat } from '../lib/date.ts';

interface PublicQrBookingPageProps {
  publicBookingId: string;
  theme: 'light' | 'dark' | 'system';
  resolvedTheme: 'light' | 'dark';
  setTheme: (th: 'light' | 'dark' | 'system') => void;
}

interface ClinicPublicData {
  clinic: {
    publicBookingId: string;
    name: string;
    city: string;
    state: string;
    address: string;
    phone: string;
    timezone: string;
    dateFormat?: string;
    defaultLanguage: 'en' | 'gu';
    bookingConfirmationMode: 'auto_confirm' | 'manual_approval';
    bookingInstructions: string;
    branding: {
      primaryColor: string;
      secondaryColor: string;
      logoUrl: string;
      darkLogoUrl: string;
      themeConfigJson: string;
    };
    whatsapp: {
      automatedAvailable: boolean;
      mode: string;
      displayPhoneNumber: string;
      manualClickToChatUrl: string;
    };
  };
  doctors: Array<{
    id: string;
    display_name: string;
    qualifications: string;
    specialization: string;
    consultation_fee_inr: number;
    slot_duration_minutes: number;
  }>;
}

interface CalendarDay {
  date: string;
  status: string;
  availableSlots: number;
  totalSlots: number;
  reason?: string;
}

interface SlotItem {
  startTime: string;
  endTime: string;
  available: boolean;
}

interface BookingResult {
  id: string;
  deduplicated?: boolean;
  bookingReference: string;
  status: 'confirmed' | 'requested' | string;
  bookingStateLabel: string;
  appointmentDate: string;
  startTime: string;
  endTime: string;
  queueNumber: number;
  doctorName: string;
  doctorQualifications?: string;
  clinicName: string;
  clinicAddress: string;
  clinicPhone: string;
  whatsapp?: {
    consented: boolean;
    deliveryStatus: string;
    detail?: string;
    reminderScheduled?: boolean;
  };
}

function makeClientIdempotencyKey(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `qr_${crypto.randomUUID()}`;
  }
  return `qr_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

function getTodayIso(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function addMonths(monthStr: string, delta: number): string {
  const [y, m] = monthStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1 + delta, 1));
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}`;
}

const COPY = {
  en: {
    noLoginNote: 'Book directly with this clinic — no account or OTP required.',
    chooseDoctor: '1. Choose Doctor',
    chooseDate: '2. Choose Date',
    chooseTime: '3. Choose Available Slot',
    patientDetails: '4. Patient Details',
    fullName: 'Patient Full Name',
    fullNamePlaceholder: 'Enter full name',
    mobileLabel: 'Mobile Number',
    mobilePlaceholder: '10-digit mobile number',
    reasonLabel: 'Short Reason for Visit (Optional)',
    reasonPlaceholder: 'e.g. Fever, Follow-up, Joint pain, Consultation',
    behalfToggle: 'Booking on behalf of a family member?',
    bookerName: 'Your Name (Booker)',
    bookerRelation: 'Relationship (e.g. Son, Mother, Spouse)',
    whatsappConsentTitle: 'Receive appointment updates on WhatsApp',
    whatsappConsentDesc:
      'I agree to receive appointment confirmation, reminder, and arrival check-in messages from this clinic on WhatsApp. I can reply STOP anytime to opt out.',
    submitConfirm: 'Confirm Appointment',
    submitRequest: 'Request Appointment',
    submitting: 'Saving your appointment...',
    noSlots: 'No open slots on this date. Please pick another highlighted date.',
    loadingClinic: 'Loading clinic appointment schedule...',
    callClinic: 'Call Clinic',
    chatWhatsapp: 'Message Clinic on WhatsApp',
    bookAnother: 'Book Another Appointment',
    bookingRef: 'Booking Reference',
    tokenNo: 'Queue Token',
  },
  gu: {
    noLoginNote: 'સીધા આ ક્લિનિકમાં એપોઇન્ટમેન્ટ બુક કરો — કોઈ લોગિન કે OTP ની જરૂર નથી.',
    chooseDoctor: '૧. ડૉક્ટર પસંદ કરો',
    chooseDate: '૨. તારીખ પસંદ કરો',
    chooseTime: '૩. ઉપલબ્ધ સમય પસંદ કરો',
    patientDetails: '૪. દર્દીની માહિતી',
    fullName: 'દર્દીનું પૂરું નામ',
    fullNamePlaceholder: 'પૂરું નામ લખો',
    mobileLabel: 'મોબાઈલ નંબર',
    mobilePlaceholder: '૧૦ અંકનો મોબાઈલ નંબર',
    reasonLabel: 'મુલાકાતનું કારણ (વૈકલ્પિક)',
    reasonPlaceholder: 'દા.ત. તાવ, ફોલો-અપ, સાંધાનો દુખાવો',
    behalfToggle: 'પરિવારના સભ્ય માટે બુક કરી રહ્યા છો?',
    bookerName: 'તમારું નામ',
    bookerRelation: 'સંબંધ (દા.ત. પુત્ર, માતા, પત્ની)',
    whatsappConsentTitle: 'WhatsApp પર એપોઇન્ટમેન્ટ અપડેટ્સ મેળવો',
    whatsappConsentDesc:
      'હું આ ક્લિનિક તરફથી WhatsApp પર એપોઇન્ટમેન્ટ કન્ફર્મેશન, રિમાઇન્ડર અને ચેક-ઇન મેસેજ મેળવવા સંમત છું. હું ગમે ત્યારે STOP લખીને બંધ કરી શકું છું.',
    submitConfirm: 'એપોઇન્ટમેન્ટ કન્ફર્મ કરો',
    submitRequest: 'એપોઇન્ટમેન્ટ વિનંતી મોકલો',
    submitting: 'એપોઇન્ટમેન્ટ સેવ થઈ રહી છે...',
    noSlots: 'આ તારીખે કોઈ ખાલી સ્લોટ નથી. કૃપા કરીને બીજી તારીખ પસંદ કરો.',
    loadingClinic: 'ક્લિનિકનું શેડ્યૂલ લોડ થઈ રહ્યું છે...',
    callClinic: 'ક્લિનિકને કૉલ કરો',
    chatWhatsapp: 'WhatsApp પર ક્લિનિકને મેસેજ કરો',
    bookAnother: 'બીજી એપોઇન્ટમેન્ટ બુક કરો',
    bookingRef: 'બુકિંગ રેફરન્સ',
    tokenNo: 'ટોકન નંબર',
  },
};

export const PublicQrBookingPage: React.FC<PublicQrBookingPageProps> = ({
  publicBookingId,
  theme,
  resolvedTheme,
  setTheme,
}) => {
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<{
    code: string;
    message: string;
    clinicName?: string;
    clinicPhone?: string;
  } | null>(null);
  const [data, setData] = useState<ClinicPublicData | null>(null);
  const [lang, setLang] = useState<'en' | 'gu'>('en');

  // Booking selection state
  const todayIso = useMemo(() => getTodayIso(), []);
  const [selectedDoctorId, setSelectedDoctorId] = useState('');
  const [activeMonth, setActiveMonth] = useState(todayIso.slice(0, 7));
  const [calendarDays, setCalendarDays] = useState<CalendarDay[]>([]);
  const [loadingCalendar, setLoadingCalendar] = useState(false);
  const [selectedDate, setSelectedDate] = useState('');
  const [slots, setSlots] = useState<SlotItem[]>([]);
  const [slotNotice, setSlotNotice] = useState('');
  const [loadingSlots, setLoadingSlots] = useState(false);
  const [selectedStartTime, setSelectedStartTime] = useState('');

  // Form state (India-only: +91 country code is read-only)
  const COUNTRY_CODE = '+91';
  const [fullName, setFullName] = useState('');
  const [phoneDigits, setPhoneDigits] = useState('');
  const [reason, setReason] = useState('');
  const [bookedOnBehalf, setBookedOnBehalf] = useState(false);
  const [bookedByName, setBookedByName] = useState('');
  const [bookedByRelation, setBookedByRelation] = useState('');
  const [whatsappConsent, setWhatsappConsent] = useState(true);
  const [honeypot, setHoneypot] = useState('');
  const [idempotencyKey, setIdempotencyKey] = useState(() => makeClientIdempotencyKey());

  // Submission state
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState('');
  const [bookingResult, setBookingResult] = useState<BookingResult | null>(null);

  const copy = COPY[lang];

  // Fetch clinic public profile (strictly isolated to publicBookingId)
  useEffect(() => {
    let active = true;
    setLoading(true);
    setLoadError(null);

    fetch(`/api/public/book/${encodeURIComponent(publicBookingId)}`)
      .then(async (res) => {
        const json = await res.json().catch(() => ({}));
        if (!active) return;
        if (!res.ok) {
          setLoadError({
            code: json.code || (res.status === 410 ? 'QR_REGENERATED' : res.status === 403 ? 'BOOKING_DISABLED' : 'NOT_FOUND'),
            message: json.error || 'Unable to load this clinic booking page.',
            clinicName: json.clinicName,
            clinicPhone: json.clinicPhone,
          });
          setData(null);
          return;
        }
        const payload = json as ClinicPublicData;
        setData(payload);
        setLang(payload.clinic.defaultLanguage === 'gu' ? 'gu' : 'en');
        if (payload.doctors.length > 0) {
          setSelectedDoctorId(payload.doctors[0].id);
        }
      })
      .catch(() => {
        if (!active) return;
        setLoadError({
          code: 'NETWORK_ERROR',
          message: 'Network error loading the clinic schedule. Please check your internet connection and refresh.',
        });
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [publicBookingId]);

  // Apply this single clinic's theme & document title
  useEffect(() => {
    if (!data?.clinic) return;
    const cfg = parseClinicThemeConfig(
      data.clinic.branding.themeConfigJson,
      data.clinic.branding.primaryColor,
      data.clinic.branding.secondaryColor
    );
    applyClinicThemeVars(cfg, resolvedTheme);
    document.title = `Book Appointment — ${data.clinic.name}`;
    return () => {
      resetClinicThemeVars();
    };
  }, [data?.clinic, resolvedTheme]);

  // Fetch doctor's monthly availability calendar
  useEffect(() => {
    if (!data || !selectedDoctorId) return;
    let active = true;
    setLoadingCalendar(true);
    fetch(
      `/api/public/book/${encodeURIComponent(publicBookingId)}/calendar?doctorId=${encodeURIComponent(selectedDoctorId)}&month=${encodeURIComponent(activeMonth)}`
    )
      .then((r) => r.json())
      .then((json) => {
        if (!active) return;
        const days: CalendarDay[] = Array.isArray(json.days) ? json.days : [];
        setCalendarDays(days);
        // Auto-select the first open date >= today if none selected or selected is not in this month
        const stillValid = days.some((d) => d.date === selectedDate && d.availableSlots > 0 && d.date >= todayIso);
        if (!stillValid) {
          const firstOpen = days.find((d) => d.date >= todayIso && d.availableSlots > 0);
          if (firstOpen) {
            setSelectedDate(firstOpen.date);
          } else {
            setSelectedDate('');
            setSlots([]);
          }
        }
      })
      .catch(() => {
        if (active) setCalendarDays([]);
      })
      .finally(() => {
        if (active) setLoadingCalendar(false);
      });
    return () => {
      active = false;
    };
  }, [data, publicBookingId, selectedDoctorId, activeMonth, todayIso]);

  // Fetch available slots for chosen doctor + date
  useEffect(() => {
    if (!data || !selectedDoctorId || !selectedDate) return;
    let active = true;
    setLoadingSlots(true);
    setSelectedStartTime('');
    setSlotNotice('');
    fetch(
      `/api/public/book/${encodeURIComponent(publicBookingId)}/slots?doctorId=${encodeURIComponent(selectedDoctorId)}&date=${encodeURIComponent(selectedDate)}`
    )
      .then((r) => r.json())
      .then((json) => {
        if (!active) return;
        const list: SlotItem[] = Array.isArray(json.slots) ? json.slots : [];
        setSlots(list);
        setSlotNotice(json.closedReason || '');
      })
      .catch(() => {
        if (active) setSlots([]);
      })
      .finally(() => {
        if (active) setLoadingSlots(false);
      });
    return () => {
      active = false;
    };
  }, [data, publicBookingId, selectedDoctorId, selectedDate]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitError('');

    if (!selectedDoctorId || !selectedDate || !selectedStartTime) {
      setSubmitError('Please select a date and an available appointment slot.');
      return;
    }
    if (fullName.trim().length < 2) {
      setSubmitError('Please enter the patient’s full name.');
      return;
    }
    if (phoneDigits.length !== 10) {
      setSubmitError('Please enter a valid 10-digit Indian mobile number.');
      return;
    }

    setSubmitting(true);
    try {
      const res = await fetch(`/api/public/book/${encodeURIComponent(publicBookingId)}/appointments`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Idempotency-Key': idempotencyKey,
        },
        body: JSON.stringify({
          fullName: fullName.trim(),
          countryCode: COUNTRY_CODE,
          phone: phoneDigits,
          doctorId: selectedDoctorId,
          appointmentDate: selectedDate,
          startTime: selectedStartTime,
          reason: reason.trim(),
          bookedOnBehalf,
          bookedByName: bookedOnBehalf ? bookedByName.trim() : '',
          bookedByRelation: bookedOnBehalf ? bookedByRelation.trim() : '',
          preferredLanguage: lang,
          whatsappConsent,
          idempotencyKey,
          website: honeypot,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        setSubmitError(json.error || 'Booking could not be saved. Please try another slot or contact the clinic.');
        // Refresh slots immediately if conflict
        if (res.status === 409) {
          setIdempotencyKey(makeClientIdempotencyKey());
          fetch(
            `/api/public/book/${encodeURIComponent(publicBookingId)}/slots?doctorId=${encodeURIComponent(selectedDoctorId)}&date=${encodeURIComponent(selectedDate)}`
          )
            .then((r) => r.json())
            .then((sJson) => {
              if (Array.isArray(sJson.slots)) setSlots(sJson.slots);
              setSelectedStartTime('');
            })
            .catch(() => {});
        }
        return;
      }
      setBookingResult(json as BookingResult);
    } catch {
      setSubmitError('Connection lost before your booking could be confirmed. Please retry or call the clinic directly.');
    } finally {
      setSubmitting(false);
    }
  };

  const resetForAnotherBooking = () => {
    setBookingResult(null);
    setSubmitError('');
    setSelectedStartTime('');
    setReason('');
    setIdempotencyKey(makeClientIdempotencyKey());
    if (selectedDoctorId && selectedDate) {
      fetch(
        `/api/public/book/${encodeURIComponent(publicBookingId)}/slots?doctorId=${encodeURIComponent(selectedDoctorId)}&date=${encodeURIComponent(selectedDate)}`
      )
        .then((r) => r.json())
        .then((sJson) => {
          if (Array.isArray(sJson.slots)) setSlots(sJson.slots);
        })
        .catch(() => {});
    }
  };

  // Loading Screen
  if (loading) {
    return (
      <div className="min-h-screen bg-stone-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 flex items-center justify-center p-6">
        <div className="text-center space-y-3">
          <div className="w-10 h-10 mx-auto rounded-full border-2 border-slate-300 border-t-[#0B2C66] animate-spin" />
          <p className="text-sm text-slate-600 dark:text-slate-300">{copy.loadingClinic}</p>
        </div>
      </div>
    );
  }

  // Graceful Error State (410 Retired QR / 403 Booking Paused / 404 Not Found)
  if (loadError || !data) {
    const cleanPhone = formatTenDigitPhone(loadError?.clinicPhone);
    return (
      <div className="min-h-screen bg-stone-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 flex items-center justify-center p-5">
        <div className="w-full max-w-md bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-6 space-y-5 shadow-sm">
          <div className="w-12 h-12 rounded-full bg-amber-100 dark:bg-amber-950/60 text-amber-700 dark:text-amber-400 flex items-center justify-center">
            <AlertTriangle className="w-6 h-6" />
          </div>
          <div className="space-y-2">
            <h1 className="text-lg font-display font-bold">
              {loadError?.code === 'QR_REGENERATED'
                ? 'QR Code Updated by Clinic'
                : loadError?.code === 'BOOKING_DISABLED'
                  ? 'Online Booking Temporarily Paused'
                  : 'Booking Link Unavailable'}
            </h1>
            <p className="text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
              {loadError?.message}
            </p>
          </div>
          {cleanPhone && (
            <a
              href={`tel:+91${cleanPhone}`}
              className="w-full min-h-[48px] inline-flex items-center justify-center gap-2 px-4 py-3 rounded-xl bg-[#0B2C66] text-white text-sm font-semibold"
            >
              <Phone className="w-4 h-4" />
              Call {loadError?.clinicName || 'Clinic'} (+91 {cleanPhone})
            </a>
          )}
        </div>
      </div>
    );
  }

  const { clinic, doctors } = data;
  const dateFormat = normalizeDateFormat(clinic.dateFormat);
  const activeLogo =
    resolvedTheme === 'dark'
      ? clinic.branding.darkLogoUrl || clinic.branding.logoUrl
      : clinic.branding.logoUrl;
  const activeDoctor = doctors.find((d) => d.id === selectedDoctorId) || doctors[0];
  const monthLabel = new Date(`${activeMonth}-01T00:00:00Z`).toLocaleDateString(
    lang === 'gu' ? 'gu-IN' : 'en-IN',
    { month: 'long', year: 'numeric', timeZone: 'UTC' }
  );
  const firstWeekday = new Date(`${activeMonth}-01T00:00:00Z`).getUTCDay();
  const clinicCleanPhone = formatTenDigitPhone(clinic.phone);
  const openSlotsCount = slots.filter((s) => s.available).length;

  return (
    <div className="min-h-screen clinic-workspace-surface text-slate-900 dark:text-slate-100 pb-12">
      {/* Screen 1: Clinic-Isolated Header (No links to other clinics) */}
      <header className="sticky top-0 z-20 clinic-card-surface border-b border-slate-200 dark:border-slate-800">
        <div className="max-w-xl mx-auto px-4 py-3.5 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            {activeLogo ? (
              <img
                src={activeLogo}
                alt={clinic.name}
                className="h-10 max-w-[112px] object-contain shrink-0"
              />
            ) : (
              <div className="w-10 h-10 rounded-xl clinic-btn-primary flex items-center justify-center font-display font-bold text-base shrink-0">
                {clinic.name.slice(0, 1).toUpperCase()}
              </div>
            )}
            <div className="min-w-0">
              <h1 className="font-display font-bold text-base leading-tight truncate clinic-brand-text">
                {clinic.name}
              </h1>
              <p className="text-xs text-slate-500 dark:text-slate-400 truncate">
                {clinic.city}{clinic.state ? `, ${clinic.state}` : ''}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <div className="inline-flex p-0.5 bg-slate-100 dark:bg-slate-800 rounded-lg text-xs">
              <button
                type="button"
                onClick={() => setLang('en')}
                className={`px-2.5 py-1.5 rounded-md font-semibold ${lang === 'en' ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-white' : 'text-slate-500'}`}
              >
                EN
              </button>
              <button
                type="button"
                onClick={() => setLang('gu')}
                className={`px-2.5 py-1.5 rounded-md font-semibold ${lang === 'gu' ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-white' : 'text-slate-500'}`}
              >
                ગુ
              </button>
            </div>
            <button
              type="button"
              onClick={() => setTheme(resolvedTheme === 'dark' ? 'light' : 'dark')}
              aria-label="Toggle theme"
              className="p-2 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300"
            >
              {resolvedTheme === 'dark' ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
            </button>
          </div>
        </div>
      </header>

      <main className="max-w-xl mx-auto px-4 pt-5 space-y-5">
        {/* Clinic Address & Direct Contact Strip */}
        <section className="clinic-card-surface border border-slate-200 dark:border-slate-800 rounded-2xl p-4 space-y-3">
          <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
            {clinic.bookingInstructions || copy.noLoginNote}
          </p>
          <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-100 dark:border-slate-800 text-xs">
            <span className="inline-flex items-start gap-1.5 text-slate-600 dark:text-slate-400">
              <MapPin className="w-3.5 h-3.5 mt-0.5 shrink-0 clinic-brand-text" />
              <span>{[clinic.address, clinic.city].filter(Boolean).join(', ')}</span>
            </span>
            {clinicCleanPhone && (
              <a
                href={`tel:+91${clinicCleanPhone}`}
                className="inline-flex items-center gap-1.5 font-mono-num font-semibold clinic-brand-text hover:underline whitespace-nowrap"
              >
                <Phone className="w-3.5 h-3.5" />
                +91 {clinicCleanPhone}
              </a>
            )}
          </div>
        </section>

        {/* SCREEN 4: HONEST BOOKING RESULT CARD */}
        {bookingResult ? (
          <section className="clinic-card-surface border border-slate-200 dark:border-slate-800 rounded-2xl p-6 space-y-5">
            <div className="flex items-start gap-3.5">
              {bookingResult.status === 'confirmed' ? (
                <div className="w-12 h-12 rounded-full bg-emerald-100 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-400 flex items-center justify-center shrink-0">
                  <CheckCircle2 className="w-6 h-6" />
                </div>
              ) : (
                <div className="w-12 h-12 rounded-full bg-amber-100 dark:bg-amber-950/60 text-amber-700 dark:text-amber-400 flex items-center justify-center shrink-0">
                  <Clock className="w-6 h-6" />
                </div>
              )}
              <div>
                <h2 className="text-xl font-display font-bold">
                  {bookingResult.status === 'confirmed'
                    ? 'Appointment Confirmed'
                    : 'Pending Clinic Approval'}
                </h2>
                <p className="text-xs text-slate-600 dark:text-slate-300 mt-1">
                  {bookingResult.status === 'confirmed'
                    ? 'Your appointment slot is reserved directly in the clinic schedule.'
                    : 'Your appointment request has been saved and sent to the clinic desk for confirmation.'}
                </p>
              </div>
            </div>

            <div className="rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 p-4 space-y-2.5 text-sm">
              <div className="flex items-center justify-between gap-2 pb-2.5 border-b border-slate-200 dark:border-slate-800">
                <span className="text-xs text-slate-500">{copy.bookingRef}</span>
                <span className="font-mono-num font-bold text-base clinic-brand-text">
                  {bookingResult.bookingReference}
                </span>
              </div>
              <div className="flex items-center justify-between gap-2 text-xs">
                <span className="text-slate-500">Doctor</span>
                <span className="font-semibold text-right">{bookingResult.doctorName}</span>
              </div>
              <div className="flex items-center justify-between gap-2 text-xs">
                <span className="text-slate-500">Date &amp; Time</span>
                <span className="font-mono-num font-semibold">
                  {formatDate(bookingResult.appointmentDate, dateFormat)} · {formatTimeRange12h(bookingResult.startTime, bookingResult.endTime)}
                </span>
              </div>
              <div className="flex items-center justify-between gap-2 text-xs">
                <span className="text-slate-500">{copy.tokenNo}</span>
                <span className="font-mono-num font-semibold">#{bookingResult.queueNumber}</span>
              </div>
              <div className="flex items-start justify-between gap-2 text-xs pt-2 border-t border-slate-200 dark:border-slate-800">
                <span className="text-slate-500 shrink-0">Clinic</span>
                <span className="text-right">
                  <strong>{bookingResult.clinicName}</strong>
                  {bookingResult.clinicAddress ? ` · ${bookingResult.clinicAddress}` : ''}
                </span>
              </div>
            </div>

            {/* Honest WhatsApp Delivery Disclosure */}
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-4 text-xs space-y-2">
              <div className="flex items-center gap-2 font-semibold">
                <MessageSquare className="w-4 h-4 clinic-brand-text" />
                <span>WhatsApp Notification Status</span>
              </div>
              {!bookingResult.whatsapp?.consented ? (
                <p className="text-slate-600 dark:text-slate-400">
                  WhatsApp notifications were not enabled for this booking. Please save or screenshot your booking reference above.
                </p>
              ) : bookingResult.whatsapp.deliveryStatus === 'sent' ||
                bookingResult.whatsapp.deliveryStatus === 'delivered' ||
                bookingResult.whatsapp.deliveryStatus === 'read' ? (
                <p className="text-emerald-700 dark:text-emerald-400">
                  A WhatsApp update has been dispatched from this clinic’s verified WhatsApp Business number.
                  {bookingResult.whatsapp.reminderScheduled ? ' A visit reminder is also scheduled.' : ''}
                </p>
              ) : (
                <p className="text-amber-700 dark:text-amber-400">
                  Your appointment is saved at the clinic, but automated WhatsApp messaging is not currently active on this clinic’s line ({bookingResult.whatsapp.deliveryStatus}). Please keep your booking reference <strong>{bookingResult.bookingReference}</strong> handy.
                </p>
              )}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {clinicCleanPhone && (
                <a
                  href={`tel:+91${clinicCleanPhone}`}
                  className="min-h-[46px] inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl border border-slate-300 dark:border-slate-700 text-xs font-semibold hover:bg-slate-50 dark:hover:bg-slate-800"
                >
                  <Phone className="w-4 h-4" />
                  {copy.callClinic}
                </a>
              )}
              {clinic.whatsapp.manualClickToChatUrl && (
                <a
                  href={clinic.whatsapp.manualClickToChatUrl}
                  rel="noopener noreferrer"
                  className="min-h-[46px] inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl border border-emerald-600 text-emerald-700 dark:text-emerald-400 text-xs font-semibold hover:bg-emerald-50 dark:hover:bg-emerald-950/30"
                >
                  <MessageSquare className="w-4 h-4" />
                  {copy.chatWhatsapp}
                </a>
              )}
            </div>

            <button
              type="button"
              onClick={resetForAnotherBooking}
              className="w-full min-h-[46px] rounded-xl clinic-btn-primary text-sm font-semibold"
            >
              {copy.bookAnother}
            </button>
          </section>
        ) : (
          /* SCREENS 1–3: SEAMLESS MOBILE BOOKING FORM */
          <form onSubmit={handleSubmit} className="space-y-5">
            {/* Hidden anti-bot honeypot field */}
            <div className="sr-only" aria-hidden="true">
              <label>
                Leave this field blank
                <input
                  type="text"
                  tabIndex={-1}
                  autoComplete="off"
                  value={honeypot}
                  onChange={(e) => setHoneypot(e.target.value)}
                />
              </label>
            </div>

            {/* Step 1: Doctor Selection (auto-hidden when clinic has 1 doctor) */}
            {doctors.length > 1 ? (
              <section className="clinic-card-surface border border-slate-200 dark:border-slate-800 rounded-2xl p-4 space-y-3">
                <h2 className="text-sm font-display font-bold flex items-center gap-2">
                  <Stethoscope className="w-4 h-4 clinic-brand-text" />
                  {copy.chooseDoctor}
                </h2>
                <div className="grid grid-cols-1 gap-2.5">
                  {doctors.map((doc) => {
                    const selected = doc.id === selectedDoctorId;
                    return (
                      <button
                        key={doc.id}
                        type="button"
                        onClick={() => {
                          setSelectedDoctorId(doc.id);
                          setSelectedStartTime('');
                        }}
                        className={`w-full min-h-[54px] text-left p-3.5 rounded-xl border transition-colors ${
                          selected
                            ? 'clinic-btn-primary border-transparent'
                            : 'border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800/70'
                        }`}
                      >
                        <p className="text-sm font-semibold">{doc.display_name}</p>
                        <p className={`text-xs mt-0.5 ${selected ? 'opacity-85' : 'text-slate-500 dark:text-slate-400'}`}>
                          {[doc.qualifications, doc.specialization].filter(Boolean).join(' · ')}
                        </p>
                      </button>
                    );
                  })}
                </div>
              </section>
            ) : activeDoctor ? (
              <section className="clinic-card-surface border border-slate-200 dark:border-slate-800 rounded-2xl px-4 py-3 flex items-center gap-3">
                <div className="w-9 h-9 rounded-full bg-slate-100 dark:bg-slate-800 flex items-center justify-center shrink-0">
                  <Stethoscope className="w-4 h-4 clinic-brand-text" />
                </div>
                <div className="min-w-0">
                  <p className="text-sm font-semibold truncate">{activeDoctor.display_name}</p>
                  <p className="text-xs text-slate-500 dark:text-slate-400 truncate">
                    {[activeDoctor.qualifications, activeDoctor.specialization].filter(Boolean).join(' · ')}
                  </p>
                </div>
              </section>
            ) : null}

            {/* Step 2: Date Picker Calendar */}
            <section className="clinic-card-surface border border-slate-200 dark:border-slate-800 rounded-2xl p-4 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-sm font-display font-bold flex items-center gap-2">
                  <Calendar className="w-4 h-4 clinic-brand-text" />
                  {copy.chooseDate}
                </h2>
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => setActiveMonth((m) => addMonths(m, -1))}
                    disabled={activeMonth <= todayIso.slice(0, 7)}
                    aria-label="Previous month"
                    className="p-2 rounded-lg border border-slate-200 dark:border-slate-700 disabled:opacity-30"
                  >
                    <ChevronLeft className="w-4 h-4" />
                  </button>
                  <span className="text-xs font-semibold min-w-[110px] text-center">{monthLabel}</span>
                  <button
                    type="button"
                    onClick={() => setActiveMonth((m) => addMonths(m, 1))}
                    aria-label="Next month"
                    className="p-2 rounded-lg border border-slate-200 dark:border-slate-700"
                  >
                    <ChevronRight className="w-4 h-4" />
                  </button>
                </div>
              </div>

              {loadingCalendar ? (
                <p className="text-xs text-slate-500 py-6 text-center">Checking doctor availability...</p>
              ) : (
                <div className="space-y-2">
                  <div className="grid grid-cols-7 gap-1 text-center text-[11px] font-medium text-slate-500">
                    {['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'].map((d) => (
                      <span key={d} className="py-1">{d}</span>
                    ))}
                  </div>
                  <div className="grid grid-cols-7 gap-1.5">
                    {Array.from({ length: firstWeekday }).map((_, idx) => (
                      <div key={`pad-${idx}`} />
                    ))}
                    {calendarDays.map((day) => {
                      const isPast = day.date < todayIso;
                      const isOpen = !isPast && day.availableSlots > 0;
                      const isSelected = day.date === selectedDate;
                      const dayNum = Number(day.date.slice(8, 10));
                      return (
                        <button
                          key={day.date}
                          type="button"
                          disabled={!isOpen}
                          onClick={() => setSelectedDate(day.date)}
                          title={day.reason || (isOpen ? `${day.availableSlots} open slots` : 'Unavailable')}
                          className={`min-h-[44px] rounded-xl flex flex-col items-center justify-center font-mono-num text-xs transition-colors ${
                            isSelected
                              ? 'clinic-btn-primary font-bold'
                              : isOpen
                                ? 'border border-slate-200 dark:border-slate-700 hover:border-slate-400 dark:hover:border-slate-500 font-semibold'
                                : 'text-slate-300 dark:text-slate-700 cursor-not-allowed'
                          }`}
                        >
                          <span>{dayNum}</span>
                          {isOpen && (
                            <span className={`text-[9px] leading-none mt-0.5 ${isSelected ? 'opacity-85' : 'text-emerald-700 dark:text-emerald-400'}`}>
                              {day.availableSlots}
                            </span>
                          )}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </section>

            {/* Step 3: Available Time Slots */}
            <section className="clinic-card-surface border border-slate-200 dark:border-slate-800 rounded-2xl p-4 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-sm font-display font-bold flex items-center gap-2">
                  <Clock className="w-4 h-4 clinic-brand-text" />
                  {copy.chooseTime}
                </h2>
                {selectedDate && (
                  <span className="text-xs font-mono-num text-slate-500">
                    {formatDate(selectedDate, dateFormat)} ({openSlotsCount} open)
                  </span>
                )}
              </div>

              {loadingSlots ? (
                <p className="text-xs text-slate-500 py-4 text-center">Loading time slots...</p>
              ) : !selectedDate ? (
                <p className="text-xs text-slate-500 py-2">Select an open date above to view available slots.</p>
              ) : slotNotice || openSlotsCount === 0 ? (
                <p className="text-xs text-amber-700 dark:text-amber-400 py-2">
                  {slotNotice || copy.noSlots}
                </p>
              ) : (
                <div className="grid grid-cols-3 sm:grid-cols-4 gap-2">
                  {slots.map((sl) => {
                    const selected = selectedStartTime === sl.startTime;
                    return (
                      <button
                        key={sl.startTime}
                        type="button"
                        disabled={!sl.available}
                        onClick={() => setSelectedStartTime(sl.startTime)}
                        className={`min-h-[44px] px-2 py-2 rounded-xl text-xs font-mono-num font-semibold whitespace-nowrap border transition-colors ${
                          selected
                            ? 'clinic-btn-primary border-transparent'
                            : sl.available
                              ? 'border-slate-300 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800'
                              : 'border-slate-200 dark:border-slate-800 text-slate-400 line-through opacity-40 cursor-not-allowed'
                        }`}
                      >
                        {formatTime12h(sl.startTime)}
                      </button>
                    );
                  })}
                </div>
              )}
            </section>

            {/* Step 4: Minimal Patient Details & Explicit WhatsApp Consent */}
            <section className="clinic-card-surface border border-slate-200 dark:border-slate-800 rounded-2xl p-4 space-y-4">
              <h2 className="text-sm font-display font-bold">{copy.patientDetails}</h2>

              <div>
                <label className="block text-xs font-semibold mb-1.5">{copy.fullName} *</label>
                <input
                  required
                  type="text"
                  autoComplete="name"
                  value={fullName}
                  onChange={(e) => setFullName(e.target.value)}
                  placeholder={copy.fullNamePlaceholder}
                  className="w-full min-h-[46px] px-3.5 py-2.5 text-sm rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold mb-1.5">{copy.mobileLabel} *</label>
                <div className="flex items-stretch rounded-xl border border-slate-300 dark:border-slate-700 overflow-hidden bg-white dark:bg-slate-950 focus-within:ring-2 focus-within:ring-[var(--clinic-primary)]">
                  <span
                    aria-label="India country code +91 (read-only)"
                    className="min-h-[46px] px-3.5 inline-flex items-center bg-slate-100 dark:bg-slate-900 border-r border-slate-300 dark:border-slate-700 font-mono-num text-sm font-semibold text-slate-800 dark:text-slate-200 select-none shrink-0"
                  >
                    +91
                  </span>
                  <input
                    required
                    type="tel"
                    inputMode="numeric"
                    autoComplete="tel-national"
                    maxLength={10}
                    pattern="[0-9]{10}"
                    title="Enter a 10-digit Indian mobile number"
                    value={phoneDigits}
                    onChange={(e) => setPhoneDigits(sanitizeTenDigits(e.target.value))}
                    placeholder={copy.mobilePlaceholder}
                    className="flex-1 min-w-0 min-h-[46px] px-3.5 py-2.5 text-sm font-mono-num tracking-wider bg-transparent outline-none"
                  />
                  <span
                    className={`inline-flex items-center px-3 text-[11px] font-mono-num select-none shrink-0 ${
                      phoneDigits.length === 10
                        ? 'text-emerald-700 dark:text-emerald-400 font-semibold'
                        : 'text-slate-400'
                    }`}
                  >
                    {phoneDigits.length}/10
                  </span>
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold mb-1.5">{copy.reasonLabel}</label>
                <input
                  type="text"
                  maxLength={180}
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  placeholder={copy.reasonPlaceholder}
                  className="w-full min-h-[44px] px-3.5 py-2.5 text-sm rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                />
              </div>

              {/* Optional Family Member Booking */}
              <div className="pt-1 space-y-3">
                <label className="flex items-center gap-2.5 text-xs font-medium text-slate-700 dark:text-slate-300 cursor-pointer min-h-[36px]">
                  <input
                    type="checkbox"
                    checked={bookedOnBehalf}
                    onChange={(e) => setBookedOnBehalf(e.target.checked)}
                    className="w-4 h-4 rounded"
                  />
                  <span className="inline-flex items-center gap-1.5">
                    <Users className="w-3.5 h-3.5 text-slate-500" />
                    {copy.behalfToggle}
                  </span>
                </label>

                {bookedOnBehalf && (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pl-6">
                    <input
                      type="text"
                      value={bookedByName}
                      onChange={(e) => setBookedByName(e.target.value)}
                      placeholder={copy.bookerName}
                      className="min-h-[44px] px-3 py-2 text-xs rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                    />
                    <input
                      type="text"
                      value={bookedByRelation}
                      onChange={(e) => setBookedByRelation(e.target.value)}
                      placeholder={copy.bookerRelation}
                      className="min-h-[44px] px-3 py-2 text-xs rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                    />
                  </div>
                )}
              </div>

              {/* Explicit WhatsApp Communication Consent */}
              <label className="flex items-start gap-3 p-3.5 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 cursor-pointer">
                <input
                  type="checkbox"
                  checked={whatsappConsent}
                  onChange={(e) => setWhatsappConsent(e.target.checked)}
                  className="mt-1 w-4 h-4 rounded shrink-0"
                />
                <div className="space-y-1">
                  <span className="block text-xs font-semibold">{copy.whatsappConsentTitle}</span>
                  <span className="block text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed">
                    {copy.whatsappConsentDesc}
                  </span>
                </div>
              </label>

              {submitError && (
                <div className="p-3.5 rounded-xl border border-red-300 dark:border-red-800 bg-red-50 dark:bg-red-950/40 text-xs text-red-800 dark:text-red-300 space-y-2">
                  <p className="font-medium">{submitError}</p>
                  {clinicCleanPhone && (
                    <a
                      href={`tel:+91${clinicCleanPhone}`}
                      className="inline-flex items-center gap-1.5 font-semibold underline"
                    >
                      <Phone className="w-3.5 h-3.5" />
                      Call {clinic.name} (+91 {clinicCleanPhone})
                    </a>
                  )}
                </div>
              )}

              <button
                type="submit"
                disabled={submitting || !selectedStartTime}
                className="w-full min-h-[50px] px-5 py-3 rounded-xl clinic-btn-primary text-sm font-semibold disabled:opacity-40 transition-opacity"
              >
                {submitting
                  ? copy.submitting
                  : clinic.bookingConfirmationMode === 'manual_approval'
                    ? copy.submitRequest
                    : copy.submitConfirm}
              </button>
            </section>
          </form>
        )}
      </main>
    </div>
  );
};
