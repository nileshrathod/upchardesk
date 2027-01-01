import React from 'react';
import { ArrowRight, Check, Building2, Shield, FileText, Calendar, Bell, Globe } from 'lucide-react';
import type { Language } from '../i18n/translations.ts';
import { TRANSLATIONS, formatCurrencyInr } from '../i18n/translations.ts';
import { formatTenDigitPhone } from '../lib/phone.ts';
import { UpcharDeskLogo } from './UpcharDeskLogo.tsx';

interface Props {
  lang: Language;
  setLang: (l: Language) => void;
  theme: 'light' | 'dark' | 'system';
  setTheme: (th: 'light' | 'dark' | 'system') => void;
  bootstrap: {
    plans: Array<Record<string, any>>;
    clinics: Array<Record<string, any>>;
    announcements: Array<Record<string, any>>;
    appEnv: string;
  } | null;
  onNavigateAuth: (mode: 'login' | 'register-clinic' | 'register-patient', clinicSlug?: string) => void;
}

export const PublicMarketingPage: React.FC<Props> = ({
  lang,
  setLang,
  theme,
  setTheme,
  bootstrap,
  onNavigateAuth,
}) => {
  const t = TRANSLATIONS[lang];

  return (
    <div className="min-h-screen bg-stone-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100">
      {/* Strict 3-Zone Top Bar Contract */}
      <header className="sticky top-0 z-30 bg-stone-50/95 dark:bg-slate-950/95 backdrop-blur border-b border-slate-200 dark:border-slate-800">
        <div className="max-w-7xl mx-auto px-6 h-16 flex items-center justify-between gap-8">
          <a
            href="#top"
            className="inline-flex items-center shrink-0 focus-visible:rounded-md"
            aria-label="UpcharDesk home"
          >
            <UpcharDeskLogo variant="horizontal" className="hidden sm:block h-10 w-auto" />
            <UpcharDeskLogo variant="icon" className="block sm:hidden h-9 w-9" />
          </a>

          <nav className="hidden md:flex items-center gap-7 text-sm font-medium text-slate-600 dark:text-slate-300">
            <a href="#capabilities" className="hover:text-slate-900 dark:hover:text-white transition-colors whitespace-nowrap shrink-0">
              {t.nav.features}
            </a>
            <a href="#plans" className="hover:text-slate-900 dark:hover:text-white transition-colors whitespace-nowrap shrink-0">
              {t.nav.pricing}
            </a>
            <a href="#clinics" className="hover:text-slate-900 dark:hover:text-white transition-colors whitespace-nowrap shrink-0">
              {t.nav.clinics}
            </a>
            <a href="#architecture" className="hover:text-slate-900 dark:hover:text-white transition-colors whitespace-nowrap shrink-0">
              {t.nav.architecture}
            </a>
          </nav>

          <div className="flex items-center shrink-0">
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
          {/* Quiet Utility Controls Strip (Language & Theme placed cleanly inside page canvas) */}
          <div className="flex flex-wrap items-center justify-between gap-4 pb-10 mb-10 border-b border-slate-200 dark:border-slate-800 text-xs text-slate-600 dark:text-slate-400">
            <p className="font-medium text-emerald-800 dark:text-emerald-400">{t.hero.kicker}</p>
            <div className="flex items-center gap-4">
              <div className="inline-flex items-center gap-1 p-1 bg-slate-200/70 dark:bg-slate-900 rounded-lg">
                <button
                  type="button"
                  onClick={() => setLang('en')}
                  className={`px-2.5 py-1 rounded-md font-medium transition-colors whitespace-nowrap ${
                    lang === 'en'
                      ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white'
                      : 'text-slate-600 dark:text-slate-400'
                  }`}
                >
                  English
                </button>
                <button
                  type="button"
                  onClick={() => setLang('gu')}
                  className={`px-2.5 py-1 rounded-md font-medium transition-colors whitespace-nowrap ${
                    lang === 'gu'
                      ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white'
                      : 'text-slate-600 dark:text-slate-400'
                  }`}
                >
                  ગુજરાતી
                </button>
              </div>
              <div className="inline-flex items-center gap-1 p-1 bg-slate-200/70 dark:bg-slate-900 rounded-lg">
                {(['light', 'dark', 'system'] as const).map((m) => (
                  <button
                    key={m}
                    type="button"
                    onClick={() => setTheme(m)}
                    className={`px-2.5 py-1 rounded-md font-medium transition-colors whitespace-nowrap ${
                      theme === m
                        ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white'
                        : 'text-slate-600 dark:text-slate-400'
                    }`}
                  >
                    {t.common[m]}
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-12 items-stretch">
            <div className="lg:col-span-7 flex flex-col justify-between">
              <div>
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
                <button
                  type="button"
                  onClick={() => onNavigateAuth('register-clinic')}
                  className="inline-flex items-center gap-2 px-6 py-3 text-sm font-semibold rounded-lg bg-emerald-800 hover:bg-emerald-900 dark:bg-emerald-700 dark:hover:bg-emerald-600 text-white transition-colors whitespace-nowrap"
                >
                  {t.hero.primaryCta}
                  <ArrowRight className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={() => onNavigateAuth('register-patient')}
                  className="inline-flex items-center gap-2 px-5 py-3 text-sm font-medium rounded-lg border border-slate-300 dark:border-slate-700 text-slate-800 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-900 transition-colors whitespace-nowrap"
                >
                  {t.hero.patientCta}
                </button>
              </div>
            </div>

            {/* Right Architectural Panel: Live Clinical Architecture Summary */}
            <div className="lg:col-span-5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-7 flex flex-col justify-between">
              <div>
                <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
                  {lang === 'gu' ? 'મલ્ટી-ટેનન્ટ આર્કિટેક્ચર · ક્લાઉડફ્લેર D1' : 'Multi-Tenant Clinical Architecture · Cloudflare D1'}
                </p>
                <h2 className="mt-2 text-xl font-display font-bold text-slate-900 dark:text-white">
                  {lang === 'gu' ? 'એક પ્લેટફોર્મ, દરેક ક્લિનિકનો અલગ સુરક્ષિત ડેટા' : 'One shared SaaS codebase, strictly isolated clinic workspaces'}
                </h2>
                <dl className="mt-6 divide-y divide-slate-200 dark:divide-slate-800 text-sm">
                  <div className="py-3 flex items-center justify-between gap-4">
                    <dt className="text-slate-600 dark:text-slate-400">Database Engine</dt>
                    <dd className="font-mono-num font-medium text-slate-900 dark:text-slate-100">Cloudflare D1 (SQLite)</dd>
                  </div>
                  <div className="py-3 flex items-center justify-between gap-4">
                    <dt className="text-slate-600 dark:text-slate-400">Tenant Isolation</dt>
                    <dd className="font-mono-num font-medium text-slate-900 dark:text-slate-100">32+ Scoped Tables + FKs</dd>
                  </div>
                  <div className="py-3 flex items-center justify-between gap-4">
                    <dt className="text-slate-600 dark:text-slate-400">Prescription Output</dt>
                    <dd className="font-mono-num font-medium text-slate-900 dark:text-slate-100">A4 Print + Gujarati PDF</dd>
                  </div>
                  <div className="py-3 flex items-center justify-between gap-4">
                    <dt className="text-slate-600 dark:text-slate-400">Role Separation</dt>
                    <dd className="font-mono-num font-medium text-slate-900 dark:text-slate-100">6 Server-Enforced Roles</dd>
                  </div>
                </dl>
              </div>
              <p className="mt-6 pt-4 border-t border-slate-200 dark:border-slate-800 text-xs text-slate-500 dark:text-slate-400">
                {lang === 'gu'
                  ? 'ડેવલપમેન્ટ અને પ્રારંભિક ઉપયોગ માટે ક્લાઉડફ્લેર ફ્રી-ટિયર સુસંગત. WhatsApp અને ઇમેઇલ વૈકલ્પિક છે.'
                  : 'Designed for Cloudflare Free Tier (Workers, Static Assets, D1). Optional Meta WhatsApp Business API and custom domains clearly separated.'}
              </p>
            </div>
          </div>

          {/* 4-column proof strip below hero split */}
          <div className="mt-12 pt-8 border-t border-slate-200 dark:border-slate-800 grid grid-cols-2 lg:grid-cols-4 gap-6">
            <div>
              <p className="font-mono-num text-2xl font-bold text-slate-900 dark:text-white">36</p>
              <p className="text-xs text-slate-600 dark:text-slate-400 mt-1">Normalized D1 SQLite tables across migrations</p>
            </div>
            <div>
              <p className="font-mono-num text-2xl font-bold text-slate-900 dark:text-white">EN / ગુજરાતી</p>
              <p className="text-xs text-slate-600 dark:text-slate-400 mt-1">Full bilingual UI, templates, and A4 prescriptions</p>
            </div>
            <div>
              <p className="font-mono-num text-2xl font-bold text-slate-900 dark:text-white">100%</p>
              <p className="text-xs text-slate-600 dark:text-slate-400 mt-1">Server-verified tenant scope on every API query</p>
            </div>
            <div>
              <p className="font-mono-num text-2xl font-bold text-slate-900 dark:text-white">Zero</p>
              <p className="text-xs text-slate-600 dark:text-slate-400 mt-1">Clinical records stored in browser localStorage</p>
            </div>
          </div>
        </section>

        {/* Capabilities Bento Grid */}
        <section id="capabilities" className="border-t border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/50 py-20">
          <div className="max-w-7xl mx-auto px-6">
            <div className="max-w-2xl">
              <h2 className="text-2xl md:text-3xl font-display font-bold text-slate-900 dark:text-white">
                {lang === 'gu' ? 'રોજિંદા ક્લિનિક અને ડોક્ટરો માટે સંપૂર્ણ વર્કફ્લો' : 'Purpose-built workflows for independent doctors and small clinics'}
              </h2>
              <p className="mt-3 text-slate-600 dark:text-slate-300">
                {lang === 'gu'
                  ? 'દર્દી નોંધણીથી લઈને પરામર્શ, પ્રિસ્ક્રિપ્શન સહી, અને દવા રિમાઇન્ડર સુધી.'
                  : 'From front-desk check-in and slot conflict protection to finalized clinical notes, signed prescriptions, and patient medicine adherence.'}
              </p>
            </div>

            <div className="mt-10 grid grid-cols-1 md:grid-cols-6 gap-6">
              <div className="md:col-span-4 p-7 bg-stone-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl">
                <div className="flex items-center gap-2 text-emerald-800 dark:text-emerald-400 text-sm font-semibold">
                  <FileText className="w-4 h-4" />
                  <span>01. Clinical Consultations & Signed A4 Prescriptions</span>
                </div>
                <p className="mt-3 text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
                  Record Chief Complaint, examination findings, vitals, diagnosis, dietary advice, and follow-up plans using configurable clinic templates. Finalized records lock with an HMAC clinician approval hash; corrections create audited amendments or new prescription versions while preserving the original signed copy.
                </p>
              </div>

              <div className="md:col-span-2 p-7 bg-stone-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl">
                <div className="flex items-center gap-2 text-emerald-800 dark:text-emerald-400 text-sm font-semibold">
                  <Calendar className="w-4 h-4" />
                  <span>02. Conflict-Safe Scheduling</span>
                </div>
                <p className="mt-3 text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
                  Day, week, and month calendars, holiday exceptions, receptionist check-in queue, patient self-booking, and D1 unique-index double-booking prevention.
                </p>
              </div>

              <div className="md:col-span-2 p-7 bg-stone-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl">
                <div className="flex items-center gap-2 text-emerald-800 dark:text-emerald-400 text-sm font-semibold">
                  <Shield className="w-4 h-4" />
                  <span>03. Strict Tenant Isolation</span>
                </div>
                <p className="mt-3 text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
                  Every clinic record is scoped by tenant ID with composite foreign keys. Receptionists cannot sign prescriptions, and super-admins cannot view clinical notes without a clinic-owner time-limited support grant.
                </p>
              </div>

              <div className="md:col-span-2 p-7 bg-stone-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl">
                <div className="flex items-center gap-2 text-emerald-800 dark:text-emerald-400 text-sm font-semibold">
                  <Bell className="w-4 h-4" />
                  <span>04. Medicine Reminders & WhatsApp</span>
                </div>
                <p className="mt-3 text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
                  Link medicine schedules strictly to doctor-approved prescriptions. Support in-app notifications and optional official Meta WhatsApp Business Cloud API with patient consent enforcement and duplicate prevention.
                </p>
              </div>

              <div className="md:col-span-2 p-7 bg-stone-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl">
                <div className="flex items-center gap-2 text-emerald-800 dark:text-emerald-400 text-sm font-semibold">
                  <Globe className="w-4 h-4" />
                  <span>05. English & Gujarati Ready</span>
                </div>
                <p className="mt-3 text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
                  Localized UI, forms, notifications, and Gujarati Unicode A4 prescriptions rendered cleanly with Noto Sans Gujarati fonts.
                </p>
              </div>
            </div>
          </div>
        </section>

        {/* Configurable Subscription Plans (Loaded from D1) */}
        <section id="plans" className="py-20 max-w-7xl mx-auto px-6">
          <div className="max-w-2xl">
            <h2 className="text-2xl md:text-3xl font-display font-bold text-slate-900 dark:text-white">
              {lang === 'gu' ? 'ક્લિનિક સબ્સ્ક્રિપ્શન પ્લાન' : 'Transparent, admin-configurable clinic plans'}
            </h2>
            <p className="mt-3 text-slate-600 dark:text-slate-300 text-sm">
              Prices and entitlements below are loaded directly from the Cloudflare D1 database and can be adjusted by the platform administrator. Development environments run in manual/test subscription mode without requiring a paid gateway.
            </p>
          </div>

          <div className="mt-10 grid grid-cols-1 md:grid-cols-3 gap-6">
            {(bootstrap?.plans ?? []).map((plan) => (
              <div
                key={plan.id}
                className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-7 flex flex-col justify-between"
              >
                <div>
                  <p className="text-xs font-medium text-emerald-800 dark:text-emerald-400">{plan.target_audience}</p>
                  <h3 className="mt-1 text-xl font-display font-bold text-slate-900 dark:text-white">{plan.name}</h3>
                  <p className="mt-4 font-mono-num text-3xl font-bold text-slate-900 dark:text-white">
                    {formatCurrencyInr(plan.price_monthly, lang, plan.currency)}
                    <span className="text-xs font-normal text-slate-500 dark:text-slate-400"> / month</span>
                  </p>
                  <p className="mt-2 text-xs text-slate-600 dark:text-slate-400">{plan.description}</p>

                  <ul className="mt-6 space-y-2.5 text-sm text-slate-700 dark:text-slate-300 border-t border-slate-200 dark:border-slate-800 pt-5">
                    {(plan.entitlements ?? []).map((ent: any) => (
                      <li key={ent.feature_key} className="flex items-center justify-between gap-2">
                        <span className="flex items-center gap-2">
                          <Check className={`w-4 h-4 ${ent.is_enabled ? 'text-emerald-700 dark:text-emerald-400' : 'text-slate-300 dark:text-slate-700'}`} />
                          <span className={ent.is_enabled ? '' : 'text-slate-400 line-through'}>
                            {ent.feature_key.replace(/_/g, ' ')}
                          </span>
                        </span>
                        <span className="font-mono-num text-xs text-slate-500 dark:text-slate-400">
                          {!ent.is_enabled ? 'Off' : ent.limit_value !== null ? ent.limit_value : 'Included'}
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>

                <button
                  type="button"
                  onClick={() => onNavigateAuth('register-clinic')}
                  className="mt-8 w-full py-2.5 px-4 text-sm font-semibold rounded-lg border border-slate-300 dark:border-slate-700 hover:bg-emerald-800 hover:text-white hover:border-emerald-800 dark:hover:bg-emerald-700 transition-colors"
                >
                  Start {plan.trial_days}-Day Trial
                </button>
              </div>
            ))}
          </div>
        </section>

        {/* Active Public Clinic Directory for Patient Registration */}
        <section id="clinics" className="border-t border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/50 py-16">
          <div className="max-w-7xl mx-auto px-6">
            <h2 className="text-2xl font-display font-bold text-slate-900 dark:text-white">
              {lang === 'gu' ? 'સક્રિય ક્લિનિક્સ (દર્દી પોર્ટલ)' : 'Registered clinics accepting patient portal access'}
            </h2>
            <p className="mt-2 text-sm text-slate-600 dark:text-slate-400">
              Each clinic operates inside its own isolated tenant workspace with shared-domain URLs by default.
            </p>
            <div className="mt-8 grid grid-cols-1 md:grid-cols-2 gap-6">
              {(bootstrap?.clinics ?? []).map((cl) => (
                <div
                  key={cl.id}
                  className="p-6 bg-stone-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl flex items-center justify-between gap-4"
                >
                  <div>
                    <div className="flex items-center gap-2">
                      <Building2 className="w-4 h-4 text-emerald-700 dark:text-emerald-400" />
                      <h3 className="font-display font-semibold text-slate-900 dark:text-white">{cl.name}</h3>
                    </div>
                    <p className="mt-1 text-xs text-slate-600 dark:text-slate-400">
                      {cl.city}, {cl.state} · <span className="font-mono-num">{formatTenDigitPhone(cl.phone)}</span> · /{cl.slug}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => onNavigateAuth('register-patient', cl.slug)}
                    className="px-4 py-2 text-xs font-medium rounded-lg border border-slate-300 dark:border-slate-700 text-slate-800 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 whitespace-nowrap shrink-0"
                  >
                    Patient Sign Up
                  </button>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* Free-Tier & Optional Cost Transparency */}
        <section id="architecture" className="py-16 max-w-7xl mx-auto px-6">
          <div className="p-7 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl">
            <h2 className="text-xl font-display font-bold text-slate-900 dark:text-white">
              Cloudflare Free-Tier Architecture & Optional Cost Disclosure
            </h2>
            <div className="mt-5 grid grid-cols-1 md:grid-cols-2 gap-8 text-sm text-slate-600 dark:text-slate-300">
              <div>
                <h3 className="font-semibold text-slate-900 dark:text-white">Included on Cloudflare Free Plan (Subject to Quotas)</h3>
                <ul className="mt-2 space-y-1.5 list-disc list-inside">
                  <li>Cloudflare Workers + Static Assets hosting for React SPA & Hono API</li>
                  <li>Cloudflare D1 SQLite database (free daily read/write & 500 MB storage quotas)</li>
                  <li>Cron Triggers (15-minute batch dispatch for scheduled reminders)</li>
                  <li>On-demand bilingual A4 prescription printing & PDF download (no R2 needed for prescriptions)</li>
                </ul>
              </div>
              <div>
                <h3 className="font-semibold text-slate-900 dark:text-white">Optional Services That May Incur Third-Party Charges</h3>
                <ul className="mt-2 space-y-1.5 list-disc list-inside">
                  <li>Meta WhatsApp Business Cloud API conversation fees (core clinic app works without it)</li>
                  <li>External transactional email providers (SMTP/API) & custom domain registration</li>
                  <li>Live payment gateway transaction fees (manual/test subscription mode works out of the box)</li>
                  <li>Cloudflare paid tiers if a growing SaaS exceeds free D1 or Worker request quotas</li>
                </ul>
              </div>
            </div>
          </div>
        </section>
      </main>

      <footer className="border-t border-slate-200 dark:border-slate-800 py-8">
        <div className="max-w-7xl mx-auto px-6 flex flex-col sm:flex-row items-center justify-between gap-4 text-xs text-slate-500 dark:text-slate-400">
          <div className="flex items-center gap-3">
            <UpcharDeskLogo variant="horizontal" className="h-8 w-auto" decorative />
            <span className="hidden md:inline text-slate-300 dark:text-slate-700" aria-hidden="true">|</span>
            <p className="hidden md:block">Multi-Clinic Healthcare &amp; Doctor Practice SaaS · Cloudflare Workers &amp; D1</p>
          </div>
          <p>Designed with DPDP consent workflows; obtain qualified legal review before clinical production launch.</p>
        </div>
      </footer>
    </div>
  );
};
