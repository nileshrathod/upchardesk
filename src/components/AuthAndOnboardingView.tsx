import React, { useEffect, useState } from 'react';
import { ArrowLeft, CheckCircle2, AlertCircle, QrCode, Smartphone, Mail } from 'lucide-react';
import { apiRequest, setSessionToken } from '../lib/api.ts';
import type { Language } from '../i18n/translations.ts';
import { resolveClinicLogoUrl } from '../lib/clinicTheme.ts';
import { toCanonicalIndianPhone } from '../lib/phone.ts';
import { calculateAgeLabel, getTodayIsoLocal, normalizeDateFormat } from '../lib/date.ts';
import { UpcharDeskLogo } from './UpcharDeskLogo.tsx';
import { IndianPhoneInput } from './IndianPhoneInput.tsx';
import { DateInput } from './DateInput.tsx';

interface Props {
  initialMode: 'login' | 'register-clinic' | 'register-patient' | 'resume-onboarding';
  initialClinicSlug?: string;
  initialClinicCode?: string;
  resolvedClinic?: Record<string, any> | null;
  lang: Language;
  theme: 'light' | 'dark' | 'system';
  resolvedTheme?: 'light' | 'dark';
  setTheme: (th: 'light' | 'dark' | 'system') => void;
  appEnv: string;
  plans: Array<Record<string, any>>;
  clinics: Array<Record<string, any>>;
  resumeClinic?: Record<string, any> | null;
  onAuthenticated: () => Promise<void>;
  onBackHome: () => void;
}

const DEV_ACCOUNTS = [
  { label: 'Clinic A Owner / Doctor (Ahmedabad)', email: 'dr.mehta@arogyavaidya.example' },
  { label: 'Clinic A Receptionist (Gujarati)', email: 'reception@arogyavaidya.example' },
  { label: 'Clinic A Patient Portal (Aarav Shah · 9825033001)', email: 'patient.aarav@example.test' },
  { label: 'Clinic B Owner / Doctor (Vadodara — Isolated)', email: 'dr.joshi@prakritikendra.example' },
  { label: 'Platform Super Admin (SaaS Control Panel)', email: 'superadmin@upchardesk.example' },
];

export const AuthAndOnboardingView: React.FC<Props> = ({
  initialMode,
  initialClinicSlug,
  initialClinicCode,
  resolvedClinic,
  theme,
  resolvedTheme = 'light',
  setTheme,
  appEnv,
  plans,
  clinics,
  resumeClinic,
  onAuthenticated,
  onBackHome,
}) => {
  const [mode, setMode] = useState(initialMode);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [busy, setBusy] = useState(false);

  // Login state (supports Mobile +91 OR Email)
  const [loginMethod, setLoginMethod] = useState<'phone' | 'email'>('email');
  const [email, setEmail] = useState('');
  const [loginPhoneDigits, setLoginPhoneDigits] = useState('');
  const [password, setPassword] = useState('');

  // Onboarding wizard step (1..9)
  const [step, setStep] = useState<number>(
    initialMode === 'resume-onboarding' ? Number(resumeClinic?.onboarding_step || 3) : 1
  );
  const [devCode, setDevCode] = useState<string>('');
  const [verifyInput, setVerifyInput] = useState('');

  // Step 1-2: Owner & Clinic
  const [ownerName, setOwnerName] = useState('');
  const [regEmail, setRegEmail] = useState('');
  const [regPhoneDigits, setRegPhoneDigits] = useState('');
  const [regPassword, setRegPassword] = useState('');
  const [clinicName, setClinicName] = useState('');
  const [clinicType, setClinicType] = useState('medical_clinic');
  const [stateName, setStateName] = useState('Gujarat');
  const [city, setCity] = useState('');
  const [address, setAddress] = useState('');
  const [defaultLang, setDefaultLang] = useState<'en' | 'gu'>('en');
  const [planCode, setPlanCode] = useState('professional');
  const [legalAccepted, setLegalAccepted] = useState(false);

  // Step 4: Doctor details
  const [docName, setDocName] = useState('');
  const [docQual, setDocQual] = useState('MBBS');
  const [docRegNo, setDocRegNo] = useState('');
  const [docSpec, setDocSpec] = useState('General Medicine');
  const [docFee, setDocFee] = useState(400);

  // Step 5: Schedule
  const [slotDuration, setSlotDuration] = useState(20);
  const [openTime, setOpenTime] = useState('09:30');
  const [closeTime, setCloseTime] = useState('18:30');

  // Step 6: Branding
  const [primaryColor, setPrimaryColor] = useState('#155E4B');
  const [secondaryColor, setSecondaryColor] = useState('#0F766E');
  const [rxHeader, setRxHeader] = useState('Registered Medical Practice');
  const [rxFooter, setRxFooter] = useState('Bring this prescription on your follow-up visit.');

  // Step 7: Notifications
  const [waEnabled, setWaEnabled] = useState(false);
  const [emailEnabled, setEmailEnabled] = useState(false);

  // Patient Registration (Mobile +91 unique key, Email optional, QR / Clinic Code lookup)
  const [patClinicSlug, setPatClinicSlug] = useState(initialClinicSlug || resolvedClinic?.slug || clinics[0]?.slug || '');
  const [patClinicCode, setPatClinicCode] = useState(initialClinicCode || resolvedClinic?.clinic_code || '');
  const [matchedQrClinic, setMatchedQrClinic] = useState<Record<string, any> | null>(resolvedClinic || null);
  const [patName, setPatName] = useState('');
  const [patEmail, setPatEmail] = useState('');
  const [patPhoneDigits, setPatPhoneDigits] = useState('');
  const [patDob, setPatDob] = useState('');
  const [patPassword, setPatPassword] = useState('');
  const [patLang, setPatLang] = useState<'en' | 'gu'>('gu');
  const [patConsent, setPatConsent] = useState(true);
  const selectedRegClinic =
    matchedQrClinic ||
    resolvedClinic ||
    clinics.find((c) => c.slug === patClinicSlug) ||
    null;
  const patDateFormat = normalizeDateFormat(selectedRegClinic?.date_format);

  useEffect(() => {
    if (resolvedClinic) {
      setMatchedQrClinic(resolvedClinic);
      setPatClinicSlug(resolvedClinic.slug);
      setPatClinicCode(resolvedClinic.clinic_code || '');
    } else if (!patClinicSlug && clinics[0]?.slug) {
      setPatClinicSlug(clinics[0].slug);
    }
  }, [resolvedClinic?.id, clinics.length]);

  const handleLookupClinicCode = async () => {
    const code = patClinicCode.trim().toUpperCase();
    if (!code) return;
    setError('');
    setBusy(true);
    try {
      const res = await apiRequest<{ clinic: Record<string, any> }>(`/api/public/clinics/by-code/${encodeURIComponent(code)}`);
      setMatchedQrClinic(res.clinic);
      setPatClinicSlug(res.clinic.slug);
      setPatClinicCode(res.clinic.clinic_code);
      setSuccess(`Verified clinic: ${res.clinic.name} (${res.clinic.city})`);
    } catch (err: any) {
      setMatchedQrClinic(null);
      setError(err.message || 'Clinic code not found.');
    } finally {
      setBusy(false);
    }
  };

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      const identifier =
        loginMethod === 'phone' ? toCanonicalIndianPhone(loginPhoneDigits) : email.trim();
      if (!identifier) {
        setError('Please enter a valid 10-digit mobile number.');
        setBusy(false);
        return;
      }
      const res = await apiRequest<{ token: string }>('/api/auth/login', {
        method: 'POST',
        body: { identifier, password },
      });
      setSessionToken(res.token);
      await onAuthenticated();
    } catch (err: any) {
      setError(err.message || 'Sign in failed.');
    } finally {
      setBusy(false);
    }
  };

  const handleQuickDemoSignIn = async (demoEmail: string) => {
    setError('');
    setBusy(true);
    try {
      const res = await apiRequest<{ token: string }>('/api/auth/login', {
        method: 'POST',
        body: { email: demoEmail, password: 'ClinicDemo#2026' },
      });
      setSessionToken(res.token);
      await onAuthenticated();
    } catch (err: any) {
      setError(err.message || 'Demo sign in failed.');
    } finally {
      setBusy(false);
    }
  };

  const handleCreateClinicTenant = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    const canonicalPhone = toCanonicalIndianPhone(regPhoneDigits);
    if (!canonicalPhone) {
      setError('Please enter a valid 10-digit Indian mobile number.');
      return;
    }
    setBusy(true);
    try {
      const res = await apiRequest<{ token: string; clinicCode?: string; devVerificationCode?: string }>('/api/auth/register-clinic', {
        method: 'POST',
        body: {
          ownerName,
          email: regEmail,
          phone: canonicalPhone,
          password: regPassword,
          clinicName,
          clinicType,
          country: 'India',
          state: stateName,
          city,
          address,
          timezone: 'Asia/Kolkata',
          defaultLanguage: defaultLang,
          planCode,
          legalAccepted,
        },
      });
      setSessionToken(res.token);
      setDocName(ownerName);
      if (res.devVerificationCode) {
        setDevCode(res.devVerificationCode);
        setVerifyInput(res.devVerificationCode);
      }
      setStep(3);
      setSuccess(
        `Clinic workspace created${res.clinicCode ? ` (Unique Clinic Code: ${res.clinicCode})` : ''}! Complete verification and setup steps below.`
      );
    } catch (err: any) {
      setError(err.message || 'Clinic registration failed.');
    } finally {
      setBusy(false);
    }
  };

  const handleVerifyEmail = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      await apiRequest('/api/auth/verify-email', { method: 'POST', body: { code: verifyInput } });
      setStep(4);
      setSuccess('Account verified.');
    } catch (err: any) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  const handleOnboardingStep = async (nextPayload: Record<string, unknown>, targetNextStep: number) => {
    setError('');
    setBusy(true);
    try {
      await apiRequest('/api/onboarding/step', { method: 'POST', body: nextPayload });
      if (targetNextStep === 10) {
        await onAuthenticated();
      } else {
        setStep(targetNextStep);
      }
    } catch (err: any) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  const handlePatientRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    const canonicalPhone = toCanonicalIndianPhone(patPhoneDigits);
    if (!canonicalPhone) {
      setError('Please enter your 10-digit mobile number.');
      return;
    }
    setBusy(true);
    try {
      const res = await apiRequest<{ token: string }>('/api/auth/register-patient', {
        method: 'POST',
        body: {
          clinicSlug: patClinicSlug,
          clinicCode: matchedQrClinic?.clinic_code || patClinicCode.trim() || undefined,
          fullName: patName,
          email: patEmail.trim(),
          phone: canonicalPhone,
          dateOfBirth: patDob,
          password: patPassword,
          preferredLanguage: patLang,
          consentClinicalRecords: patConsent,
          consentReminders: true,
        },
      });
      setSessionToken(res.token);
      await onAuthenticated();
    } catch (err: any) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="min-h-screen bg-stone-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 py-10 px-6">
      <div className="max-w-3xl mx-auto">
        <div className="flex flex-wrap items-center justify-between gap-4 mb-8">
          <button
            type="button"
            onClick={onBackHome}
            className="inline-flex items-center gap-2 text-sm text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white"
          >
            <ArrowLeft className="w-4 h-4" />
            Back to UpcharDesk
          </button>

          <div className="flex flex-wrap items-center gap-3">
            <div className="inline-flex p-1 bg-slate-200/70 dark:bg-slate-900 rounded-lg text-xs" role="group" aria-label="Theme mode">
              {(['light', 'dark', 'system'] as const).map((m) => (
                <button
                  key={m}
                  type="button"
                  onClick={() => setTheme(m)}
                  className={`px-2 py-1 rounded-md font-medium capitalize transition-colors ${
                    theme === m ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white' : 'text-slate-600 dark:text-slate-400'
                  }`}
                >
                  {m}
                </button>
              ))}
            </div>

            {mode !== 'resume-onboarding' && (
              <div className="inline-flex p-1 bg-slate-200/70 dark:bg-slate-900 rounded-lg text-xs">
                <button
                  type="button"
                  onClick={() => {
                    setMode('login');
                    setError('');
                  }}
                  className={`px-3 py-1.5 rounded-md font-medium ${mode === 'login' ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white' : 'text-slate-600 dark:text-slate-400'}`}
                >
                  Doctor Login
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setMode('register-clinic');
                    setStep(1);
                    setError('');
                  }}
                  className={`px-3 py-1.5 rounded-md font-medium ${mode === 'register-clinic' ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white' : 'text-slate-600 dark:text-slate-400'}`}
                >
                  Register Clinic
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setMode('register-patient');
                    setError('');
                  }}
                  className={`px-3 py-1.5 rounded-md font-medium ${mode === 'register-patient' ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white' : 'text-slate-600 dark:text-slate-400'}`}
                >
                  Patient Sign Up
                </button>
              </div>
            )}
          </div>
        </div>

        {mode !== 'login' && (
          <div className="mb-6 flex justify-center">
            <UpcharDeskLogo variant="horizontal" className="h-12 w-auto" />
          </div>
        )}

        {error && (
          <div className="mb-6 p-4 rounded-lg border border-red-300 dark:border-red-900 bg-red-50 dark:bg-red-950/40 text-red-800 dark:text-red-300 text-sm flex items-start gap-2.5">
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
            <span>{error}</span>
          </div>
        )}
        {success && (
          <div className="mb-6 p-4 rounded-lg border border-emerald-300 dark:border-emerald-900 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-300 text-sm flex items-start gap-2.5">
            <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
            <span>{success}</span>
          </div>
        )}

        {/* LOGIN */}
        {mode === 'login' && (() => {
          const loginClinic = initialClinicSlug
            ? clinics.find((c) => c.slug === initialClinicSlug) || null
            : null;
          const loginClinicLogo = loginClinic ? resolveClinicLogoUrl(loginClinic, resolvedTheme) : null;
          return (
          <div className="grid grid-cols-1 md:grid-cols-12 gap-6">
            <form
              onSubmit={handleLogin}
              className={`${appEnv !== 'production' ? 'md:col-span-7' : 'md:col-span-8 md:col-start-3'} bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-7 space-y-4`}
            >
              <div className="pb-2 flex justify-center">
                {loginClinicLogo ? (
                  <img
                    src={loginClinicLogo}
                    alt={`${loginClinic?.name} logo`}
                    className="h-20 max-w-[220px] object-contain"
                  />
                ) : (
                  <UpcharDeskLogo variant="stacked" className="h-24 w-auto" />
                )}
              </div>
              <h1 className="text-xl font-display font-bold text-center">
                {loginClinic ? loginClinic.name : 'Doctor Login & Clinic Portal'}
              </h1>
              {loginClinic && (
                <p className="text-xs font-medium text-emerald-800 dark:text-emerald-400 text-center">
                  {[loginClinic.city, loginClinic.state].filter(Boolean).join(', ')}
                  {loginClinic.clinic_code ? ` · ${loginClinic.clinic_code}` : ''}
                </p>
              )}
              <p className="text-xs text-slate-500 dark:text-slate-400 text-center">
                Doctors, receptionists, and clinic staff can sign in with Email or Mobile. Patients can sign in with their 10-digit mobile number.
              </p>

              <div className="grid grid-cols-2 p-1 bg-slate-100 dark:bg-slate-800 rounded-lg text-xs">
                <button
                  type="button"
                  onClick={() => setLoginMethod('phone')}
                  className={`inline-flex items-center justify-center gap-1.5 py-2 rounded-md font-semibold transition-colors ${
                    loginMethod === 'phone'
                      ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs'
                      : 'text-slate-600 dark:text-slate-400'
                  }`}
                >
                  <Smartphone className="w-3.5 h-3.5" />
                  Mobile Number
                </button>
                <button
                  type="button"
                  onClick={() => setLoginMethod('email')}
                  className={`inline-flex items-center justify-center gap-1.5 py-2 rounded-md font-semibold transition-colors ${
                    loginMethod === 'email'
                      ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs'
                      : 'text-slate-600 dark:text-slate-400'
                  }`}
                >
                  <Mail className="w-3.5 h-3.5" />
                  Email Address
                </button>
              </div>

              {loginMethod === 'phone' ? (
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Mobile Number (10 Digits)
                  </label>
                  <IndianPhoneInput
                    value={loginPhoneDigits}
                    onChange={setLoginPhoneDigits}
                    required
                    placeholder="9825033001"
                  />
                </div>
              ) : (
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Email Address
                  </label>
                  <input
                    type="email"
                    required
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    className="w-full px-3.5 py-2.5 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                    placeholder="doctor@clinic.example"
                  />
                </div>
              )}

              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Password
                </label>
                <input
                  type="password"
                  required
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className="w-full px-3.5 py-2.5 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                  placeholder="••••••••"
                />
              </div>

              <button
                type="submit"
                disabled={busy}
                className="w-full py-2.5 px-4 text-sm font-semibold rounded-lg bg-emerald-800 hover:bg-emerald-900 text-white transition-colors"
              >
                {busy ? 'Signing in...' : 'Sign In'}
              </button>
            </form>

            {appEnv !== 'production' && (
              <div className="md:col-span-5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6">
                <h2 className="text-sm font-display font-bold text-slate-900 dark:text-white">
                  Development Test Workspaces
                </h2>
                <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                  Real PBKDF2 login against two isolated SQLite/D1 demo clinics (dev mode only).
                </p>
                <div className="mt-4 space-y-2">
                  {DEV_ACCOUNTS.map((acc) => (
                    <button
                      key={acc.email}
                      type="button"
                      disabled={busy}
                      onClick={() => handleQuickDemoSignIn(acc.email)}
                      className="w-full text-left px-3 py-2.5 rounded-lg border border-slate-200 dark:border-slate-800 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors"
                    >
                      <p className="text-xs font-semibold text-slate-900 dark:text-white">{acc.label}</p>
                      <p className="text-[11px] font-mono-num text-slate-500 dark:text-slate-400">{acc.email}</p>
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
          );
        })()}

        {/* CLINIC REGISTRATION & 9-STEP ONBOARDING WIZARD */}
        {(mode === 'register-clinic' || mode === 'resume-onboarding') && (
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-7">
            <div className="flex items-center justify-between gap-4 pb-5 mb-6 border-b border-slate-200 dark:border-slate-800">
              <div>
                <h1 className="text-xl font-display font-bold">Clinic Onboarding Wizard</h1>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  Your progress is saved automatically — you can safely resume anytime.
                </p>
              </div>
              <span className="font-mono-num text-xs font-semibold text-emerald-800 dark:text-emerald-400">
                Step {Math.min(step, 9)} / 9
              </span>
            </div>

            {step <= 2 && (
              <form onSubmit={handleCreateClinicTenant} className="space-y-4">
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div>
                    <label className="block text-xs font-medium mb-1">Owner / Lead Doctor Full Name</label>
                    <input required value={ownerName} onChange={(e) => setOwnerName(e.target.value)} className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950" placeholder="Dr. Rajesh Patel" />
                  </div>
                  <div>
                    <label className="block text-xs font-medium mb-1">Clinic Name</label>
                    <input required value={clinicName} onChange={(e) => setClinicName(e.target.value)} className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950" placeholder="Shreeji Family Medical Clinic" />
                  </div>
                  <div>
                    <label className="block text-xs font-medium mb-1">Work Email</label>
                    <input type="email" required value={regEmail} onChange={(e) => setRegEmail(e.target.value)} className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950" />
                  </div>
                  <div>
                    <label className="block text-xs font-medium mb-1">Mobile Number</label>
                    <IndianPhoneInput value={regPhoneDigits} onChange={setRegPhoneDigits} required />
                  </div>
                  <div>
                    <label className="block text-xs font-medium mb-1">Password (min 8 chars)</label>
                    <input type="password" required minLength={8} value={regPassword} onChange={(e) => setRegPassword(e.target.value)} className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950" />
                  </div>
                  <div>
                    <label className="block text-xs font-medium mb-1">Clinic Type</label>
                    <select value={clinicType} onChange={(e) => setClinicType(e.target.value)} className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950">
                      <option value="medical_clinic">General Medical Clinic</option>
                      <option value="independent_doctor">Independent Doctor Practice</option>
                      <option value="multi_specialty_clinic">Multi-Specialty / Polyclinic</option>
                      <option value="dental_eye_clinic">Specialty Clinic (Dental / Eye / Skin / ENT)</option>
                      <option value="wellness_ayush_clinic">Holistic &amp; Wellness Clinic</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs font-medium mb-1">City</label>
                    <input required value={city} onChange={(e) => setCity(e.target.value)} className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950" placeholder="Surat / Rajkot / Ahmedabad" />
                  </div>
                  <div>
                    <label className="block text-xs font-medium mb-1">State</label>
                    <input required value={stateName} onChange={(e) => setStateName(e.target.value)} className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950" />
                  </div>
                  <div className="md:col-span-2">
                    <label className="block text-xs font-medium mb-1">Clinic Street Address</label>
                    <input required value={address} onChange={(e) => setAddress(e.target.value)} className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950" />
                  </div>
                  <div>
                    <label className="block text-xs font-medium mb-1">Default Language</label>
                    <select value={defaultLang} onChange={(e) => setDefaultLang(e.target.value as 'en' | 'gu')} className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950">
                      <option value="en">English</option>
                      <option value="gu">ગુજરાતી (Gujarati)</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs font-medium mb-1">Subscription Plan (14-Day Free Trial)</label>
                    <select value={planCode} onChange={(e) => setPlanCode(e.target.value)} className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950">
                      {plans.map((p) => (
                        <option key={p.code} value={p.code}>
                          {p.name} — ₹{p.price_monthly}/mo
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                <label className="flex items-start gap-2.5 text-xs text-slate-600 dark:text-slate-300 pt-2">
                  <input type="checkbox" checked={legalAccepted} onChange={(e) => setLegalAccepted(e.target.checked)} className="mt-0.5" />
                  <span>
                    I acknowledge that my clinic is responsible for valid medical registration, patient informed consent, and applicable Indian healthcare privacy & DPDP obligations.
                  </span>
                </label>

                <button type="submit" disabled={busy} className="px-5 py-2.5 text-sm font-semibold rounded-lg bg-emerald-800 hover:bg-emerald-900 text-white">
                  {busy ? 'Creating Clinic Tenant...' : 'Create Clinic Workspace & Continue'}
                </button>
              </form>
            )}

            {step === 3 && (
              <form onSubmit={handleVerifyEmail} className="space-y-4">
                <h2 className="text-base font-semibold">Step 3: Verify Email / Contact</h2>
                <p className="text-sm text-slate-600 dark:text-slate-400">
                  Enter the 6-digit verification code sent to your account.
                  {devCode && (
                    <span className="block mt-2 font-mono-num text-emerald-800 dark:text-emerald-400">
                      Development Mode Code (no paid SMS/Email required locally): <strong>{devCode}</strong>
                    </span>
                  )}
                </p>
                <input
                  required
                  value={verifyInput}
                  onChange={(e) => setVerifyInput(e.target.value)}
                  placeholder="6-digit code"
                  className="w-48 px-3.5 py-2.5 text-sm font-mono-num rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                />
                <div className="flex gap-3">
                  <button type="submit" disabled={busy} className="px-5 py-2.5 text-sm font-semibold rounded-lg bg-emerald-800 text-white">
                    Verify & Continue
                  </button>
                  <button type="button" onClick={() => setStep(4)} className="px-4 py-2.5 text-sm rounded-lg border border-slate-300 dark:border-slate-700">
                    Skip for Now
                  </button>
                </div>
              </form>
            )}

            {step === 4 && (
              <div className="space-y-4">
                <h2 className="text-base font-semibold">Step 4: Primary Doctor Profile</h2>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div>
                    <label className="block text-xs font-medium mb-1">Doctor Display Name</label>
                    <input value={docName} onChange={(e) => setDocName(e.target.value)} className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950" placeholder="Dr. Rajesh Patel" />
                  </div>
                  <div>
                    <label className="block text-xs font-medium mb-1">Qualifications (e.g. MBBS, MD, MS, BDS)</label>
                    <input value={docQual} onChange={(e) => setDocQual(e.target.value)} className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950" />
                  </div>
                  <div>
                    <label className="block text-xs font-medium mb-1">Medical Council Registration No.</label>
                    <input value={docRegNo} onChange={(e) => setDocRegNo(e.target.value)} className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950" placeholder="G-MED-20411" />
                  </div>
                  <div>
                    <label className="block text-xs font-medium mb-1">Specialization</label>
                    <input value={docSpec} onChange={(e) => setDocSpec(e.target.value)} className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950" />
                  </div>
                  <div>
                    <label className="block text-xs font-medium mb-1">Consultation Fee (INR)</label>
                    <input type="number" value={docFee} onChange={(e) => setDocFee(Number(e.target.value))} className="w-full px-3 py-2 text-sm font-mono-num rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950" />
                  </div>
                </div>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() =>
                    handleOnboardingStep(
                      {
                        step: 4,
                        doctor: {
                          displayName: docName || 'Primary Doctor',
                          qualifications: docQual,
                          registrationNumber: docRegNo || 'MED-PENDING',
                          specialization: docSpec,
                          consultationFeeInr: docFee,
                          slotDurationMinutes: slotDuration,
                        },
                      },
                      5
                    )
                  }
                  className="px-5 py-2.5 text-sm font-semibold rounded-lg bg-emerald-800 text-white"
                >
                  Save Doctor & Continue
                </button>
              </div>
            )}

            {step === 5 && (
              <div className="space-y-4">
                <h2 className="text-base font-semibold">Step 5: Appointment Schedule & Working Hours</h2>
                <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                  <div>
                    <label className="block text-xs font-medium mb-1">Slot Duration (Minutes)</label>
                    <select value={slotDuration} onChange={(e) => setSlotDuration(Number(e.target.value))} className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950">
                      <option value={15}>15 min</option>
                      <option value={20}>20 min</option>
                      <option value={30}>30 min</option>
                      <option value={45}>45 min</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs font-medium mb-1">Opening Time</label>
                    <input type="time" value={openTime} onChange={(e) => setOpenTime(e.target.value)} className="w-full px-3 py-2 text-sm font-mono-num rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950" />
                  </div>
                  <div>
                    <label className="block text-xs font-medium mb-1">Closing Time</label>
                    <input type="time" value={closeTime} onChange={(e) => setCloseTime(e.target.value)} className="w-full px-3 py-2 text-sm font-mono-num rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950" />
                  </div>
                </div>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() =>
                    handleOnboardingStep(
                      {
                        step: 5,
                        appointmentDurationMinutes: slotDuration,
                        workingHours: {
                          mon: { open: openTime, close: closeTime, active: true },
                          tue: { open: openTime, close: closeTime, active: true },
                          wed: { open: openTime, close: closeTime, active: true },
                          thu: { open: openTime, close: closeTime, active: true },
                          fri: { open: openTime, close: closeTime, active: true },
                          sat: { open: openTime, close: '14:00', active: true },
                          sun: { open: openTime, close: '13:00', active: false },
                        },
                      },
                      6
                    )
                  }
                  className="px-5 py-2.5 text-sm font-semibold rounded-lg bg-emerald-800 text-white"
                >
                  Save Schedule & Continue
                </button>
              </div>
            )}

            {step === 6 && (
              <div className="space-y-4">
                <h2 className="text-base font-semibold">Step 6: Clinic Branding & Prescription Letterhead</h2>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div>
                    <label className="block text-xs font-medium mb-1">Primary Brand Color</label>
                    <input type="color" value={primaryColor} onChange={(e) => setPrimaryColor(e.target.value)} className="h-10 w-24 rounded border border-slate-300 dark:border-slate-700" />
                  </div>
                  <div>
                    <label className="block text-xs font-medium mb-1">Secondary Color</label>
                    <input type="color" value={secondaryColor} onChange={(e) => setSecondaryColor(e.target.value)} className="h-10 w-24 rounded border border-slate-300 dark:border-slate-700" />
                  </div>
                  <div className="md:col-span-2">
                    <label className="block text-xs font-medium mb-1">Prescription Header Subtitle</label>
                    <input value={rxHeader} onChange={(e) => setRxHeader(e.target.value)} className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950" />
                  </div>
                  <div className="md:col-span-2">
                    <label className="block text-xs font-medium mb-1">Prescription Footer Note</label>
                    <input value={rxFooter} onChange={(e) => setRxFooter(e.target.value)} className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950" />
                  </div>
                </div>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() =>
                    handleOnboardingStep(
                      {
                        step: 6,
                        primaryColor,
                        secondaryColor,
                        prescriptionHeaderNote: rxHeader,
                        prescriptionFooterNote: rxFooter,
                      },
                      7
                    )
                  }
                  className="px-5 py-2.5 text-sm font-semibold rounded-lg bg-emerald-800 text-white"
                >
                  Save Branding & Continue
                </button>
              </div>
            )}

            {step === 7 && (
              <div className="space-y-4">
                <h2 className="text-base font-semibold">Step 7: Notification Channels</h2>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  In-app notifications are enabled automatically. WhatsApp and email are optional and can be configured anytime in clinic settings.
                </p>
                <label className="flex items-center gap-2.5 text-sm">
                  <input type="checkbox" checked={waEnabled} onChange={(e) => setWaEnabled(e.target.checked)} />
                  <span>Enable WhatsApp Cloud API module (starts in safe development logging mode)</span>
                </label>
                <label className="flex items-center gap-2.5 text-sm">
                  <input type="checkbox" checked={emailEnabled} onChange={(e) => setEmailEnabled(e.target.checked)} />
                  <span>Enable optional email notifications</span>
                </label>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => handleOnboardingStep({ step: 7, whatsappEnabled: waEnabled, emailEnabled }, 8)}
                  className="px-5 py-2.5 text-sm font-semibold rounded-lg bg-emerald-800 text-white"
                >
                  Review & Launch
                </button>
              </div>
            )}

            {step >= 8 && (
              <div className="space-y-5">
                <h2 className="text-base font-semibold">Step 8 & 9: Review Settings & Activate Workspace</h2>
                <div className="p-4 rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-sm space-y-1.5">
                  <p>
                    <span className="text-slate-500">Doctor:</span> {docName || resumeClinic?.name} ({docQual})
                  </p>
                  <p>
                    <span className="text-slate-500">Appointment Slot:</span> {slotDuration} minutes ({openTime}–{closeTime})
                  </p>
                  <p>
                    <span className="text-slate-500">Brand Color:</span> {primaryColor}
                  </p>
                </div>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => handleOnboardingStep({ step: 9 }, 10)}
                  className="px-6 py-2.5 text-sm font-semibold rounded-lg bg-emerald-800 hover:bg-emerald-900 text-white"
                >
                  {busy ? 'Activating...' : 'Complete Onboarding & Enter Clinic Dashboard'}
                </button>
              </div>
            )}
          </div>
        )}

        {/* PATIENT PORTAL SELF-REGISTRATION */}
        {mode === 'register-patient' && (() => {
          const activeClinic =
            matchedQrClinic || clinics.find((cl) => cl.slug === patClinicSlug) || null;
          const activeClinicLogo = resolveClinicLogoUrl(activeClinic, resolvedTheme);

          return (
            <form
              onSubmit={handlePatientRegister}
              className="clinic-card-surface bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-7 space-y-5"
            >
              {matchedQrClinic && (
                <div className="p-4 rounded-xl border border-emerald-200 dark:border-emerald-900 bg-emerald-50/70 dark:bg-emerald-950/30 flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-3 min-w-0">
                    {activeClinicLogo ? (
                      <img
                        src={activeClinicLogo}
                        alt={matchedQrClinic.name}
                        className="h-10 max-w-[130px] rounded object-contain shrink-0"
                      />
                    ) : (
                      <div className="h-10 w-10 rounded-lg bg-emerald-800 text-white flex items-center justify-center shrink-0">
                        <QrCode className="w-5 h-5" />
                      </div>
                    )}
                    <div className="min-w-0">
                      <p className="text-sm font-display font-bold clinic-brand-text truncate">
                        {matchedQrClinic.name}
                      </p>
                      <p className="text-xs text-slate-600 dark:text-slate-300">
                        {matchedQrClinic.city}{matchedQrClinic.state ? `, ${matchedQrClinic.state}` : ''} · Clinic Code:{' '}
                        <strong className="font-mono-num">{matchedQrClinic.clinic_code}</strong>
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => setMatchedQrClinic(null)}
                    className="text-xs underline text-slate-600 dark:text-slate-400 hover:text-slate-900"
                  >
                    Change Clinic
                  </button>
                </div>
              )}

              <div>
                <h1 className="text-xl font-display font-bold">Patient Portal Registration</h1>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                  Register with your <strong>10-digit mobile number</strong> to book doctor appointments, view shared prescriptions, and track medicine reminders. Email is completely optional.
                </p>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {!matchedQrClinic && (
                  <>
                    <div>
                      <label className="block text-xs font-medium mb-1">Select Clinic / Hospital</label>
                      <select
                        required
                        value={patClinicSlug}
                        onChange={(e) => {
                          setPatClinicSlug(e.target.value);
                          const found = clinics.find((c) => c.slug === e.target.value);
                          if (found?.clinic_code) setPatClinicCode(found.clinic_code);
                        }}
                        className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                      >
                        {clinics.map((cl) => (
                          <option key={cl.slug} value={cl.slug}>
                            {cl.name} ({cl.city}, {cl.state}) {cl.clinic_code ? `[${cl.clinic_code}]` : ''}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="block text-xs font-medium mb-1">
                        Or Enter Unique Clinic Code (from QR Poster)
                      </label>
                      <div className="flex gap-2">
                        <input
                          value={patClinicCode}
                          onChange={(e) => setPatClinicCode(e.target.value.toUpperCase())}
                          placeholder="e.g. AROGYA-01"
                          className="flex-1 px-3 py-2 text-sm font-mono-num uppercase rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                        />
                        <button
                          type="button"
                          onClick={handleLookupClinicCode}
                          disabled={busy || !patClinicCode.trim()}
                          className="px-3 py-2 text-xs font-semibold rounded-lg border border-slate-300 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap"
                        >
                          Verify Code
                        </button>
                      </div>
                    </div>
                  </>
                )}

                <div>
                  <label className="block text-xs font-medium mb-1">Full Name *</label>
                  <input
                    required
                    value={patName}
                    onChange={(e) => setPatName(e.target.value)}
                    placeholder="Enter patient full name"
                    className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium mb-1">
                    Mobile Number (Unique Login ID) *
                  </label>
                  <IndianPhoneInput
                    value={patPhoneDigits}
                    onChange={setPatPhoneDigits}
                    required
                    placeholder="9825012345"
                  />
                  <p className="text-[11px] text-slate-500 mt-1">
                    +91 is fixed automatically — just type your 10-digit mobile number.
                  </p>
                </div>

                <div>
                  <label className="block text-xs font-medium mb-1">
                    Email Address <span className="text-slate-400 font-normal">(Optional — only for emailing reports)</span>
                  </label>
                  <input
                    type="email"
                    value={patEmail}
                    onChange={(e) => setPatEmail(e.target.value)}
                    placeholder="Optional (leave blank if you don't use email)"
                    className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                  />
                </div>

                <div>
                  <div className="flex items-center justify-between gap-2 mb-1">
                    <label className="block text-xs font-medium">
                      Date of Birth ({patDateFormat}) <span className="text-slate-400 font-normal">(Optional)</span>
                    </label>
                    {calculateAgeLabel(patDob) && (
                      <span className="px-2 py-0.5 rounded bg-emerald-50 dark:bg-emerald-950/60 border border-emerald-200 dark:border-emerald-800 text-[11px] font-mono-num font-semibold text-emerald-800 dark:text-emerald-300">
                        Age: {calculateAgeLabel(patDob)}
                      </span>
                    )}
                  </div>
                  <DateInput
                    value={patDob}
                    onChange={setPatDob}
                    format={patDateFormat}
                    isBirthDate
                    max={getTodayIsoLocal()}
                    ariaLabel="Date of Birth"
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium mb-1">Password (min 8 chars) *</label>
                  <input
                    type="password"
                    required
                    minLength={8}
                    value={patPassword}
                    onChange={(e) => setPatPassword(e.target.value)}
                    placeholder="Create a password"
                    className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium mb-1">Preferred Language</label>
                  <select
                    value={patLang}
                    onChange={(e) => setPatLang(e.target.value as 'en' | 'gu')}
                    className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                  >
                    <option value="gu">ગુજરાતી (Gujarati)</option>
                    <option value="en">English</option>
                  </select>
                </div>
              </div>

              <label className="flex items-start gap-2.5 text-xs text-slate-600 dark:text-slate-300">
                <input
                  type="checkbox"
                  checked={patConsent}
                  onChange={(e) => setPatConsent(e.target.checked)}
                  className="mt-0.5"
                />
                <span>I consent to this clinic maintaining my electronic health records and sending appointment reminders.</span>
              </label>

              <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                <button
                  type="submit"
                  disabled={busy}
                  className="clinic-btn-primary px-6 py-2.5 text-sm font-semibold rounded-lg bg-emerald-800 hover:bg-emerald-900 text-white"
                >
                  {busy ? 'Creating Account...' : 'Create Patient Account & Book Appointment'}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setLoginMethod('phone');
                    setMode('login');
                    setError('');
                  }}
                  className="text-xs font-medium clinic-brand-text hover:underline"
                >
                  Already registered? Sign in with Mobile Number
                </button>
              </div>
            </form>
          );
        })()}
      </div>
    </div>
  );
};
