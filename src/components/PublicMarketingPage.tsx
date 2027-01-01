import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowRight,
  Bell,
  Building2,
  Calendar,
  Check,
  FileText,
  Globe,
  Languages,
  LogIn,
  Monitor,
  Moon,
  Search,
  Shield,
  Sun,
} from 'lucide-react';
import type { Language } from '../i18n/translations.ts';
import { TRANSLATIONS } from '../i18n/translations.ts';
import { resolveClinicLogoUrl } from '../lib/clinicTheme.ts';
import { formatTenDigitPhone } from '../lib/phone.ts';
import { UpcharDeskLogo } from './UpcharDeskLogo.tsx';

interface Props {
  lang: Language;
  setLang: (l: Language) => void;
  theme: 'light' | 'dark' | 'system';
  resolvedTheme?: 'light' | 'dark';
  setTheme: (th: 'light' | 'dark' | 'system') => void;
  bootstrap: {
    plans: Array<Record<string, any>>;
    clinics: Array<Record<string, any>>;
    announcements: Array<Record<string, any>>;
    appEnv: string;
  } | null;
  onNavigateAuth: (mode: 'login' | 'register-clinic' | 'register-patient', clinicSlug?: string) => void;
}

type OpenMenu = 'language' | 'theme' | null;

export const PublicMarketingPage: React.FC<Props> = ({
  lang,
  setLang,
  theme,
  resolvedTheme = 'light',
  setTheme,
  bootstrap,
  onNavigateAuth,
}) => {
  const t = TRANSLATIONS[lang];
  const isGu = lang === 'gu';

  const [openMenu, setOpenMenu] = useState<OpenMenu>(null);
  const [clinicQuery, setClinicQuery] = useState('');
  const menuContainerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!openMenu) return;
    const handlePointerDown = (event: MouseEvent) => {
      if (menuContainerRef.current && !menuContainerRef.current.contains(event.target as Node)) {
        setOpenMenu(null);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpenMenu(null);
    };
    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [openMenu]);

  const clinics = bootstrap?.clinics ?? [];
  const filteredClinics = useMemo(() => {
    const q = clinicQuery.trim().toLowerCase();
    if (!q) return clinics;
    return clinics.filter((cl) => {
      const haystack = [cl.name, cl.city, cl.state, cl.slug, cl.clinic_code, cl.phone]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      return haystack.includes(q);
    });
  }, [clinics, clinicQuery]);

  const ActiveThemeIcon = theme === 'dark' ? Moon : theme === 'system' ? Monitor : Sun;

  const themeOptions: Array<{
    value: 'light' | 'dark' | 'system';
    label: string;
    Icon: React.ComponentType<{ className?: string }>;
  }> = [
    { value: 'light', label: t.common.light, Icon: Sun },
    { value: 'dark', label: t.common.dark, Icon: Moon },
    { value: 'system', label: t.common.system, Icon: Monitor },
  ];

  const languageOptions: Array<{ value: Language; label: string; badge: string }> = [
    { value: 'en', label: 'English', badge: 'EN' },
    { value: 'gu', label: 'ગુજરાતી', badge: 'ગુ' },
  ];

  return (
    <div className="min-h-screen bg-stone-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100">
      {/* Clean Single-Row Top Header */}
      <header className="sticky top-0 z-30 bg-stone-50/95 dark:bg-slate-950/95 backdrop-blur border-b border-slate-200 dark:border-slate-800">
        <div className="max-w-7xl mx-auto px-6 h-16 flex items-center justify-between gap-6">
          <a
            href="#top"
            className="inline-flex items-center shrink-0 focus-visible:rounded-md"
            aria-label="UpcharDesk home"
          >
            <UpcharDeskLogo variant="horizontal" className="hidden sm:block h-10 w-auto" />
            <UpcharDeskLogo variant="icon" className="block sm:hidden h-9 w-9" />
          </a>

          <nav className="hidden sm:flex items-center gap-8 text-sm font-medium text-slate-600 dark:text-slate-300">
            <a
              href="#capabilities"
              className="hover:text-slate-900 dark:hover:text-white transition-colors whitespace-nowrap shrink-0"
            >
              {t.nav.features}
            </a>
            <a
              href="#clinics"
              className="hover:text-slate-900 dark:hover:text-white transition-colors whitespace-nowrap shrink-0"
            >
              {t.nav.clinics}
            </a>
          </nav>

          <div ref={menuContainerRef} className="flex items-center gap-2 shrink-0">
            {/* Language Icon Dropdown */}
            <div className="relative">
              <button
                type="button"
                onClick={() => setOpenMenu((prev) => (prev === 'language' ? null : 'language'))}
                aria-label={isGu ? 'ભાષા પસંદ કરો' : 'Select language'}
                title={isGu ? 'ભાષા (Language)' : 'Language'}
                aria-haspopup="menu"
                aria-expanded={openMenu === 'language'}
                className={`w-9 h-9 inline-flex items-center justify-center rounded-lg transition-colors ${
                  openMenu === 'language'
                    ? 'bg-emerald-100/80 text-emerald-800 dark:bg-emerald-950/70 dark:text-emerald-300'
                    : 'text-slate-600 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-800/80 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                <Languages className="w-[18px] h-[18px]" />
              </button>

              {openMenu === 'language' && (
                <div
                  role="menu"
                  aria-label={isGu ? 'ભાષા' : 'Language'}
                  className="absolute right-0 mt-2 w-48 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-lg py-2 z-50"
                >
                  <p className="px-3.5 pt-1 pb-2 text-[11px] font-semibold tracking-wider uppercase text-slate-500 dark:text-slate-400">
                    {isGu ? 'ભાષા' : 'Language'}
                  </p>
                  <div className="space-y-0.5 px-1.5">
                    {languageOptions.map((option) => {
                      const active = lang === option.value;
                      return (
                        <button
                          key={option.value}
                          type="button"
                          role="menuitemradio"
                          aria-checked={active}
                          onClick={() => {
                            setLang(option.value);
                            setOpenMenu(null);
                          }}
                          className={`w-full flex items-center justify-between gap-3 px-2.5 py-2 rounded-lg text-sm transition-colors ${
                            active
                              ? 'bg-slate-100 dark:bg-slate-800 text-slate-900 dark:text-white font-medium'
                              : 'text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800/60'
                          }`}
                        >
                          <span className="flex items-center gap-2.5">
                            <span className="w-5 text-center text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                              {option.badge}
                            </span>
                            <span>{option.label}</span>
                          </span>
                          {active && <Check className="w-4 h-4 text-slate-800 dark:text-slate-100 shrink-0" />}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>

            {/* Theme Icon Dropdown */}
            <div className="relative">
              <button
                type="button"
                onClick={() => setOpenMenu((prev) => (prev === 'theme' ? null : 'theme'))}
                aria-label={isGu ? 'થીમ પસંદ કરો' : 'Select theme'}
                title={isGu ? 'થીમ (Theme)' : 'Theme'}
                aria-haspopup="menu"
                aria-expanded={openMenu === 'theme'}
                className={`w-9 h-9 inline-flex items-center justify-center rounded-lg transition-colors ${
                  openMenu === 'theme'
                    ? 'bg-emerald-100/80 text-emerald-800 dark:bg-emerald-950/70 dark:text-emerald-300'
                    : 'text-slate-600 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-800/80 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                <ActiveThemeIcon className="w-[18px] h-[18px]" />
              </button>

              {openMenu === 'theme' && (
                <div
                  role="menu"
                  aria-label={isGu ? 'થીમ' : 'Theme'}
                  className="absolute right-0 mt-2 w-48 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-lg py-2 z-50"
                >
                  <p className="px-3.5 pt-1 pb-2 text-[11px] font-semibold tracking-wider uppercase text-slate-500 dark:text-slate-400">
                    {isGu ? 'થીમ' : 'Theme'}
                  </p>
                  <div className="space-y-0.5 px-1.5">
                    {themeOptions.map(({ value, label, Icon }) => {
                      const active = theme === value;
                      return (
                        <button
                          key={value}
                          type="button"
                          role="menuitemradio"
                          aria-checked={active}
                          onClick={() => {
                            setTheme(value);
                            setOpenMenu(null);
                          }}
                          className={`w-full flex items-center justify-between gap-3 px-2.5 py-2 rounded-lg text-sm transition-colors ${
                            active
                              ? 'bg-slate-100 dark:bg-slate-800 text-slate-900 dark:text-white font-medium'
                              : 'text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800/60'
                          }`}
                        >
                          <span className="flex items-center gap-2.5">
                            <Icon className="w-4 h-4 text-slate-600 dark:text-slate-300 shrink-0" />
                            <span>{label}</span>
                          </span>
                          {active && <Check className="w-4 h-4 text-slate-800 dark:text-slate-100 shrink-0" />}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>

            <div className="w-px h-5 bg-slate-200 dark:bg-slate-800 mx-0.5" aria-hidden="true" />

            <button
              type="button"
              onClick={() => onNavigateAuth('login')}
              className="px-4 py-2 text-sm font-medium rounded-lg bg-emerald-800 hover:bg-emerald-900 dark:bg-emerald-700 dark:hover:bg-emerald-600 text-white transition-colors whitespace-nowrap shrink-0"
            >
              {t.nav.signIn}
            </button>
          </div>
        </div>
      </header>

      <main id="top">
        {/* Hero Section */}
        <section className="max-w-7xl mx-auto px-6 pt-14 pb-20">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-12 items-stretch">
            <div className="lg:col-span-7 flex flex-col justify-between">
              <div>
                <p className="text-xs font-semibold tracking-wide text-emerald-800 dark:text-emerald-400 mb-4">
                  {t.hero.kicker}
                </p>
                <h1
                  className="font-display font-bold tracking-tight text-slate-900 dark:text-white leading-[1.12] max-w-2xl"
                  style={{ fontSize: 'clamp(2.25rem, 4vw, 3.5rem)', textWrap: 'balance' }}
                >
                  {t.hero.title}
                </h1>
                <p className="mt-6 text-base md:text-lg text-slate-600 dark:text-slate-300 leading-relaxed max-w-2xl">
                  {t.hero.subtitle}
                </p>
              </div>

              <div className="mt-10 flex flex-wrap items-center gap-4">
                <a
                  href="#clinics"
                  className="inline-flex items-center gap-2 px-6 py-3 text-sm font-semibold rounded-lg bg-emerald-800 hover:bg-emerald-900 dark:bg-emerald-700 dark:hover:bg-emerald-600 text-white transition-colors whitespace-nowrap"
                >
                  {isGu ? 'તમારું ક્લિનિક શોધો' : 'Find Your Clinic'}
                  <ArrowRight className="w-4 h-4" />
                </a>
                <button
                  type="button"
                  onClick={() => onNavigateAuth('register-clinic')}
                  className="inline-flex items-center gap-2 px-5 py-3 text-sm font-medium rounded-lg border border-slate-300 dark:border-slate-700 text-slate-800 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-900 transition-colors whitespace-nowrap"
                >
                  {t.hero.primaryCta}
                </button>
              </div>
            </div>

            {/* Right Clinical Highlights Panel */}
            <div className="lg:col-span-5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-7 flex flex-col justify-between">
              <div>
                <p className="text-xs font-medium text-emerald-800 dark:text-emerald-400">
                  {isGu ? 'દરેક ક્લિનિક માટે અલગ વર્કસ્પેસ' : 'Dedicated Clinic Workspace'}
                </p>
                <h2 className="mt-2 text-xl font-display font-bold text-slate-900 dark:text-white">
                  {isGu
                    ? 'એક પ્લેટફોર્મ, દરેક ક્લિનિકનો અલગ સુરક્ષિત ડેટા'
                    : 'Private, role-based practice management for every clinic'}
                </h2>
                <dl className="mt-6 divide-y divide-slate-200 dark:divide-slate-800 text-sm">
                  <div className="py-3 flex items-center justify-between gap-4">
                    <dt className="text-slate-600 dark:text-slate-400">
                      {isGu ? 'ક્લિનિક સુરક્ષા' : 'Clinic Privacy'}
                    </dt>
                    <dd className="font-medium text-slate-900 dark:text-slate-100 text-right">
                      {isGu ? 'દરેક ક્લિનિકનો અલગ ડેટા' : 'Isolated per-clinic workspace'}
                    </dd>
                  </div>
                  <div className="py-3 flex items-center justify-between gap-4">
                    <dt className="text-slate-600 dark:text-slate-400">
                      {isGu ? 'પ્રિસ્ક્રિપ્શન' : 'Prescriptions'}
                    </dt>
                    <dd className="font-medium text-slate-900 dark:text-slate-100 text-right">
                      {isGu ? 'અંગ્રેજી અને ગુજરાતી A4 PDF' : 'Bilingual A4 Print & PDF'}
                    </dd>
                  </div>
                  <div className="py-3 flex items-center justify-between gap-4">
                    <dt className="text-slate-600 dark:text-slate-400">
                      {isGu ? 'સ્ટાફ અને ઍક્સેસ' : 'Role-Based Access'}
                    </dt>
                    <dd className="font-medium text-slate-900 dark:text-slate-100 text-right">
                      {isGu ? 'ડોક્ટર, રિસેપ્શન અને દર્દી' : 'Doctor, Reception & Patient'}
                    </dd>
                  </div>
                  <div className="py-3 flex items-center justify-between gap-4">
                    <dt className="text-slate-600 dark:text-slate-400">
                      {isGu ? 'દર્દી વ્યવસ્થાપન' : 'Patient Flow'}
                    </dt>
                    <dd className="font-medium text-slate-900 dark:text-slate-100 text-right">
                      {isGu ? 'એપોઇન્ટમેન્ટ, કતાર અને પોર્ટલ' : 'Appointments, Queue & Portal'}
                    </dd>
                  </div>
                </dl>
              </div>
              <p className="mt-6 pt-4 border-t border-slate-200 dark:border-slate-800 text-xs text-slate-500 dark:text-slate-400">
                {isGu
                  ? 'સ્વતંત્ર ડોક્ટરો, નિષ્ણાત ક્લિનિક્સ અને રિસેપ્શન ટીમ માટે અંગ્રેજી અને ગુજરાતી ભાષા સાથે સરળ સંચાલન.'
                  : 'Designed for independent doctors, specialist practices, and front-desk teams with seamless English and Gujarati workflows.'}
              </p>
            </div>
          </div>

          {/* 4-column clinical highlights strip */}
          <div className="mt-12 pt-8 border-t border-slate-200 dark:border-slate-800 grid grid-cols-2 lg:grid-cols-4 gap-6">
            <div>
              <p className="font-mono-num text-2xl font-bold text-slate-900 dark:text-white">EN / ગુજરાતી</p>
              <p className="text-xs text-slate-600 dark:text-slate-400 mt-1">
                {isGu
                  ? 'સંપૂર્ણ દ્વિભાષી ઇન્ટરફેસ, ટેમ્પલેટ્સ અને A4 પ્રિસ્ક્રિપ્શન'
                  : 'Full bilingual UI, clinical templates, and A4 prescriptions'}
              </p>
            </div>
            <div>
              <p className="font-mono-num text-2xl font-bold text-slate-900 dark:text-white">100%</p>
              <p className="text-xs text-slate-600 dark:text-slate-400 mt-1">
                {isGu
                  ? 'દરેક નોંધાયેલ ક્લિનિક માટે અલગ સુરક્ષિત વર્કસ્પેસ'
                  : 'Dedicated, private workspace for every registered clinic'}
              </p>
            </div>
            <div>
              <p className="font-mono-num text-2xl font-bold text-slate-900 dark:text-white">A4 PDF</p>
              <p className="text-xs text-slate-600 dark:text-slate-400 mt-1">
                {isGu
                  ? 'ક્લિનિક બ્રાન્ડિંગ સાથે પ્રિન્ટ અને શેર માટે તૈયાર પ્રિસ્ક્રિપ્શન'
                  : 'Signed clinic-branded prescriptions ready to print or share'}
              </p>
            </div>
            <div>
              <p className="font-mono-num text-2xl font-bold text-slate-900 dark:text-white">24×7</p>
              <p className="text-xs text-slate-600 dark:text-slate-400 mt-1">
                {isGu
                  ? 'QR બુકિંગ, એપોઇન્ટમેન્ટ અને દર્દી પોર્ટલ સુવિધા'
                  : 'QR appointment booking, follow-up reminders, and patient portal'}
              </p>
            </div>
          </div>
        </section>

        {/* Capabilities Bento Grid */}
        <section id="capabilities" className="border-t border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/50 py-20">
          <div className="max-w-7xl mx-auto px-6">
            <div className="max-w-2xl">
              <h2 className="text-2xl md:text-3xl font-display font-bold text-slate-900 dark:text-white">
                {isGu
                  ? 'રોજિંદા ક્લિનિક અને ડોક્ટરો માટે સંપૂર્ણ વર્કફ્લો'
                  : 'Purpose-built workflows for independent doctors and clinics'}
              </h2>
              <p className="mt-3 text-slate-600 dark:text-slate-300">
                {isGu
                  ? 'દર્દી નોંધણીથી લઈને પરામર્શ, પ્રિસ્ક્રિપ્શન સહી, અને દવા રિમાઇન્ડર સુધી.'
                  : 'From front-desk check-in and slot conflict protection to finalized clinical notes, signed prescriptions, and patient medicine adherence.'}
              </p>
            </div>

            <div className="mt-10 grid grid-cols-1 md:grid-cols-6 gap-6">
              <div className="md:col-span-4 p-7 bg-stone-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl">
                <div className="flex items-center gap-2 text-emerald-800 dark:text-emerald-400 text-sm font-semibold">
                  <FileText className="w-4 h-4 shrink-0" />
                  <span>
                    {isGu
                      ? '01. ક્લિનિકલ પરામર્શ અને સહી કરેલ A4 પ્રિસ્ક્રિપ્શન'
                      : '01. Clinical Consultations & Signed A4 Prescriptions'}
                  </span>
                </div>
                <p className="mt-3 text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
                  {isGu
                    ? 'મુખ્ય ફરિયાદ, તપાસ, વાઇટલ્સ, નિદાન, ખોરાકની સલાહ અને ફોલો-અપ પ્લાન સરળતાથી નોંધો. ફાઇનલ કરેલ પ્રિસ્ક્રિપ્શન સુરક્ષિત રહે છે અને જરૂર મુજબ નવું વર્ઝન બનાવી શકાય છે.'
                    : 'Record Chief Complaint, examination findings, vitals, diagnosis, dietary advice, and follow-up plans using configurable clinic templates. Finalized prescriptions remain safely locked while audited amendments preserve the original signed copy.'}
                </p>
              </div>

              <div className="md:col-span-2 p-7 bg-stone-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl">
                <div className="flex items-center gap-2 text-emerald-800 dark:text-emerald-400 text-sm font-semibold">
                  <Calendar className="w-4 h-4 shrink-0" />
                  <span>{isGu ? '02. એપોઇન્ટમેન્ટ અને કતાર વ્યવસ્થાપન' : '02. Conflict-Safe Scheduling'}</span>
                </div>
                <p className="mt-3 text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
                  {isGu
                    ? 'દિવસ, અઠવાડિયા અને મહિનાનું કેલેન્ડર, રજાનું સેટિંગ, રિસેપ્શન ચેક-ઇન કતાર અને ડબલ-બુકિંગ અટકાવતી ઓનલાઇન એપોઇન્ટમેન્ટ સિસ્ટમ.'
                    : 'Day, week, and month calendars, holiday exceptions, receptionist check-in queue, QR patient self-booking, and automatic double-booking prevention.'}
                </p>
              </div>

              <div className="md:col-span-2 p-7 bg-stone-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl">
                <div className="flex items-center gap-2 text-emerald-800 dark:text-emerald-400 text-sm font-semibold">
                  <Shield className="w-4 h-4 shrink-0" />
                  <span>{isGu ? '03. સુરક્ષિત ક્લિનિક પ્રાઇવસી' : '03. Strict Clinic Isolation'}</span>
                </div>
                <p className="mt-3 text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
                  {isGu
                    ? 'દરેક ક્લિનિકના દર્દીઓ, નોંધો અને પ્રિસ્ક્રિપ્શન સંપૂર્ણપણે અલગ અને સુરક્ષિત રહે છે. ડોક્ટર, રિસેપ્શનિસ્ટ અને દર્દી માટે અલગ અધિકારો.'
                    : 'Every clinic operates in its own isolated workspace with strict role boundaries so patient charts and signed prescriptions stay accessible only to authorized clinic staff.'}
                </p>
              </div>

              <div className="md:col-span-2 p-7 bg-stone-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl">
                <div className="flex items-center gap-2 text-emerald-800 dark:text-emerald-400 text-sm font-semibold">
                  <Bell className="w-4 h-4 shrink-0" />
                  <span>{isGu ? '04. દવા રિમાઇન્ડર અને WhatsApp' : '04. Medicine Reminders & WhatsApp'}</span>
                </div>
                <p className="mt-3 text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
                  {isGu
                    ? 'ડોક્ટર દ્વારા મંજૂર પ્રિસ્ક્રિપ્શન સાથે જોડાયેલા દવા રિમાઇન્ડર, ફોલો-અપ સૂચનાઓ અને દર્દીની સંમતિ સાથે WhatsApp મેસેજ સપોર્ટ.'
                    : 'Link medicine schedules directly to doctor-approved prescriptions with in-app reminders and consent-based WhatsApp notifications.'}
                </p>
              </div>

              <div className="md:col-span-2 p-7 bg-stone-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl">
                <div className="flex items-center gap-2 text-emerald-800 dark:text-emerald-400 text-sm font-semibold">
                  <Globe className="w-4 h-4 shrink-0" />
                  <span>{isGu ? '05. અંગ્રેજી અને ગુજરાતી સપોર્ટ' : '05. English & Gujarati Ready'}</span>
                </div>
                <p className="mt-3 text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
                  {isGu
                    ? 'આખું પ્લેટફોર્મ, દર્દી ફોર્મ, સૂચનાઓ અને A4 પ્રિસ્ક્રિપ્શન સ્પષ્ટ ગુજરાતી અને અંગ્રેજી બંને ભાષામાં ઉપલબ્ધ.'
                    : 'Localized interface, clinic forms, notifications, and Gujarati Unicode A4 prescriptions rendered cleanly for print and PDF.'}
                </p>
              </div>
            </div>
          </div>
        </section>

        {/* Registered Clinics Directory — Find Clinic & Direct Login */}
        <section id="clinics" className="border-t border-slate-200 dark:border-slate-800 py-20">
          <div className="max-w-7xl mx-auto px-6">
            <div className="flex flex-col md:flex-row md:items-end justify-between gap-6">
              <div className="max-w-2xl">
                <h2 className="text-2xl md:text-3xl font-display font-bold text-slate-900 dark:text-white">
                  {isGu ? 'નોંધાયેલા ક્લિનિક્સ' : 'Find your clinic'}
                </h2>
                <p className="mt-2 text-sm text-slate-600 dark:text-slate-400">
                  {isGu
                    ? 'તમારું ક્લિનિક શોધો અને સીધા તમારા ક્લિનિક પોર્ટલમાં લૉગ ઇન કરો.'
                    : 'Locate your registered clinic below and click to sign in directly to your clinic workspace or patient portal.'}
                </p>
              </div>

              {clinics.length > 0 && (
                <div className="relative w-full md:w-80 shrink-0">
                  <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="search"
                    value={clinicQuery}
                    onChange={(e) => setClinicQuery(e.target.value)}
                    placeholder={isGu ? 'ક્લિનિકનું નામ, શહેર અથવા કોડ શોધો...' : 'Search by clinic name, city, or code...'}
                    aria-label={isGu ? 'ક્લિનિક શોધો' : 'Search registered clinics'}
                    className="w-full pl-10 pr-4 py-2.5 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-emerald-700/30 focus:border-emerald-700"
                  />
                </div>
              )}
            </div>

            {filteredClinics.length === 0 ? (
              <div className="mt-8 p-10 text-center bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl">
                <Building2 className="w-8 h-8 text-slate-400 mx-auto mb-3" />
                <p className="text-sm font-medium text-slate-700 dark:text-slate-200">
                  {clinicQuery.trim()
                    ? isGu
                      ? `"${clinicQuery}" માટે કોઈ ક્લિનિક મળ્યું નથી.`
                      : `No registered clinics matched "${clinicQuery}".`
                    : isGu
                      ? 'હાલમાં કોઈ સક્રિય ક્લિનિક ઉપલબ્ધ નથી.'
                      : 'No active clinics are listed yet.'}
                </p>
              </div>
            ) : (
              <div className="mt-8 grid grid-cols-1 md:grid-cols-2 gap-6">
                {filteredClinics.map((cl) => {
                  const logoUrl = resolveClinicLogoUrl(cl, resolvedTheme);
                  return (
                    <div
                      key={cl.id}
                      className="p-6 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 hover:border-emerald-700/50 dark:hover:border-emerald-600/50 rounded-xl flex flex-col sm:flex-row sm:items-center justify-between gap-5 transition-colors"
                    >
                      <div className="flex items-start gap-4 min-w-0">
                        {logoUrl ? (
                          <img
                            src={logoUrl}
                            alt={`${cl.name} logo`}
                            className="w-12 h-12 rounded-lg object-contain bg-stone-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 p-1 shrink-0"
                          />
                        ) : (
                          <div
                            className="w-12 h-12 rounded-lg flex items-center justify-center shrink-0 border border-slate-200 dark:border-slate-700 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-400"
                            style={cl.primary_color ? { color: cl.primary_color } : undefined}
                          >
                            <Building2 className="w-5 h-5" />
                          </div>
                        )}
                        <div className="min-w-0">
                          <h3 className="font-display font-semibold text-base text-slate-900 dark:text-white truncate">
                            {cl.name}
                          </h3>
                          <p className="mt-1 text-xs text-slate-600 dark:text-slate-400">
                            {[cl.city, cl.state].filter(Boolean).join(', ')}
                            {cl.phone ? (
                              <>
                                {' · '}
                                <span className="font-mono-num">{formatTenDigitPhone(cl.phone)}</span>
                              </>
                            ) : null}
                          </p>
                          {cl.clinic_code && (
                            <p className="mt-1 text-[11px] font-mono-num text-slate-500 dark:text-slate-400">
                              {isGu ? 'ક્લિનિક કોડ:' : 'Clinic Code:'} {cl.clinic_code}
                            </p>
                          )}
                        </div>
                      </div>

                      <div className="flex items-center gap-2.5 shrink-0 sm:self-center">
                        <button
                          type="button"
                          onClick={() => onNavigateAuth('login', cl.slug)}
                          className="inline-flex items-center justify-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-lg bg-emerald-800 hover:bg-emerald-900 dark:bg-emerald-700 dark:hover:bg-emerald-600 text-white transition-colors whitespace-nowrap"
                        >
                          <LogIn className="w-3.5 h-3.5" />
                          {isGu ? 'ક્લિનિક લૉગ ઇન' : 'Clinic Login'}
                        </button>
                        <button
                          type="button"
                          onClick={() => onNavigateAuth('register-patient', cl.slug)}
                          className="px-3.5 py-2 text-xs font-medium rounded-lg border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors whitespace-nowrap"
                        >
                          {isGu ? 'દર્દી નોંધણી' : 'Patient Sign Up'}
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </section>
      </main>

      <footer className="border-t border-slate-200 dark:border-slate-800 py-8">
        <div className="max-w-7xl mx-auto px-6 flex flex-col sm:flex-row items-center justify-between gap-4 text-xs text-slate-500 dark:text-slate-400">
          <div className="flex items-center gap-3">
            <UpcharDeskLogo variant="horizontal" className="h-8 w-auto" decorative />
            <span className="hidden md:inline text-slate-300 dark:text-slate-700" aria-hidden="true">|</span>
            <p className="hidden md:block">
              {isGu ? 'મલ્ટી-ક્લિનિક પ્રેક્ટિસ મેનેજમેન્ટ પ્લેટફોર્મ' : 'Multi-Clinic Practice Management Platform'}
            </p>
          </div>
          <div className="flex items-center gap-6">
            <a href="#capabilities" className="hover:text-slate-800 dark:hover:text-slate-200 transition-colors">
              {t.nav.features}
            </a>
            <a href="#clinics" className="hover:text-slate-800 dark:hover:text-slate-200 transition-colors">
              {t.nav.clinics}
            </a>
          </div>
        </div>
      </footer>
    </div>
  );
};
