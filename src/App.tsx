import { useEffect, useState } from 'react';
import { apiRequest, setSessionToken } from './lib/api.ts';
import type { Language } from './i18n/translations.ts';
import { PublicMarketingPage } from './components/PublicMarketingPage.tsx';
import { AuthAndOnboardingView } from './components/AuthAndOnboardingView.tsx';
import { ClinicWorkspace } from './components/ClinicWorkspace.tsx';
import { PatientPortalView } from './components/PatientPortalView.tsx';
import { SuperAdminPortalView } from './components/SuperAdminPortalView.tsx';
import { PublicQrBookingPage } from './components/PublicQrBookingPage.tsx';
import { UpcharDeskLogo } from './components/UpcharDeskLogo.tsx';
import {
  applyClinicThemeVars,
  parseClinicThemeConfig,
  resetClinicThemeVars,
} from './lib/clinicTheme.ts';

type ViewMode = 'marketing' | 'auth' | 'workspace';
export type ThemeMode = 'light' | 'dark' | 'system';

const THEME_STORAGE_KEY = 'upchardesk_theme';
const LANG_STORAGE_KEY = 'upchardesk_lang';
const DEFAULT_DOCUMENT_TITLE = 'UpcharDesk — Clinic Management Simplified';

function extractPublicBookingIdFromPath(): string | null {
  if (typeof window === 'undefined') return null;
  const match = window.location.pathname.match(/^\/book\/([a-z0-9-]+)\/?$/i);
  return match ? decodeURIComponent(match[1]) : null;
}

function readInitialTheme(): ThemeMode {
  try {
    const saved = window.localStorage.getItem(THEME_STORAGE_KEY);
    if (saved === 'light' || saved === 'dark' || saved === 'system') {
      return saved;
    }
  } catch {
    // ignore storage restriction
  }
  return 'light';
}

function readInitialLang(): Language {
  try {
    const saved = window.localStorage.getItem(LANG_STORAGE_KEY);
    if (saved === 'en' || saved === 'gu') {
      return saved;
    }
  } catch {
    // ignore storage restriction
  }
  return 'en';
}

export default function App() {
  const [publicBookingId, setPublicBookingId] = useState<string | null>(() => extractPublicBookingIdFromPath());
  const [lang, setLangState] = useState<Language>(readInitialLang);
  const [theme, setThemeState] = useState<ThemeMode>(readInitialTheme);
  const [resolvedTheme, setResolvedTheme] = useState<'light' | 'dark'>('light');
  const [view, setView] = useState<ViewMode>('marketing');
  const [authMode, setAuthMode] = useState<'login' | 'register-clinic' | 'register-patient' | 'resume-onboarding'>('login');
  const [selectedClinicSlug, setSelectedClinicSlug] = useState<string | undefined>(undefined);
  const [scannedClinicCode, setScannedClinicCode] = useState<string | undefined>(undefined);

  const [bootstrap, setBootstrap] = useState<any>(null);
  const [session, setSession] = useState<any>(null);

  useEffect(() => {
    const onPopState = () => setPublicBookingId(extractPublicBookingIdFromPath());
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  const setTheme = (next: ThemeMode) => {
    setThemeState(next);
    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, next);
    } catch {
      // ignore storage restriction
    }
  };

  // Apply light / dark / system theme to <html>
  useEffect(() => {
    const root = document.documentElement;
    const apply = () => {
      const prefersDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
      const isDark = theme === 'dark' || (theme === 'system' && prefersDark);
      root.classList.toggle('dark', isDark);
      setResolvedTheme(isDark ? 'dark' : 'light');
    };
    apply();
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    mq.addEventListener('change', apply);
    return () => mq.removeEventListener('change', apply);
  }, [theme]);

  // Apply active clinic white-label theme CSS variables inside clinic/patient workspace OR scanned QR clinic registration
  useEffect(() => {
    if (publicBookingId) return;
    const isClinicTenantSession =
      view === 'workspace' &&
      Boolean(session?.activeClinic) &&
      !session?.user?.is_platform_super_admin &&
      session?.activeClinicStatus !== 'suspended' &&
      session?.activeClinicStatus !== 'deactivated';

    const qrClinic =
      view === 'auth' && authMode === 'register-patient' && bootstrap?.resolvedClinic
        ? bootstrap.resolvedClinic
        : null;

    const activeBrandClinic = isClinicTenantSession ? session.activeClinic : qrClinic;

    if (activeBrandClinic) {
      const cfg = parseClinicThemeConfig(
        activeBrandClinic.theme_config_json,
        activeBrandClinic.primary_color,
        activeBrandClinic.secondary_color
      );
      applyClinicThemeVars(cfg, resolvedTheme);
      document.title = `${activeBrandClinic.name} — Patient & Clinic Portal`;
    } else {
      resetClinicThemeVars();
      document.title = DEFAULT_DOCUMENT_TITLE;
    }
  }, [
    view,
    authMode,
    resolvedTheme,
    bootstrap?.resolvedClinic?.id,
    bootstrap?.resolvedClinic?.name,
    bootstrap?.resolvedClinic?.theme_config_json,
    bootstrap?.resolvedClinic?.primary_color,
    bootstrap?.resolvedClinic?.secondary_color,
    session?.activeClinic?.id,
    session?.activeClinic?.name,
    session?.activeClinic?.theme_config_json,
    session?.activeClinic?.primary_color,
    session?.activeClinic?.secondary_color,
    session?.activeClinicStatus,
    session?.user?.is_platform_super_admin,
  ]);

  const loadBootstrap = async (clinicCodeParam?: string) => {
    try {
      const qs = clinicCodeParam ? `?clinicCode=${encodeURIComponent(clinicCodeParam)}` : '';
      const res = await apiRequest(`/api/public/bootstrap${qs}`);
      setBootstrap(res);
      if (clinicCodeParam && res?.resolvedClinic) {
        setSelectedClinicSlug(res.resolvedClinic.slug);
        setScannedClinicCode(res.resolvedClinic.clinic_code);
        setAuthMode('register-patient');
        setView('auth');
      }
    } catch {
      // ignore transient boot error
    }
  };

  useEffect(() => {
    if (publicBookingId) return;
    const params = new URLSearchParams(window.location.search);
    const code = (params.get('clinicCode') || params.get('code') || '').trim().toUpperCase();
    const modeParam = params.get('mode');
    if (code) {
      setScannedClinicCode(code);
      setAuthMode(modeParam === 'login' ? 'login' : 'register-patient');
      setView('auth');
      loadBootstrap(code);
    } else {
      loadBootstrap();
    }
  }, [publicBookingId]);

  const setLang = (next: Language) => {
    setLangState(next);
    try {
      window.localStorage.setItem(LANG_STORAGE_KEY, next);
    } catch {
      // ignore storage restriction
    }
    if (session) {
      apiRequest('/api/auth/language', { method: 'PATCH', body: { language: next } }).catch(() => {});
    }
  };

  const refreshSession = async () => {
    const me = await apiRequest('/api/auth/me');
    setSession(me);
    if (me.user?.preferred_language === 'gu' || me.user?.preferred_language === 'en') {
      setLangState(me.user.preferred_language);
      try {
        window.localStorage.setItem(LANG_STORAGE_KEY, me.user.preferred_language);
      } catch {
        // ignore
      }
    }
    if (me.activeClinic && me.activeClinic.status === 'onboarding' && me.roleCode === 'clinic_owner') {
      setAuthMode('resume-onboarding');
      setView('auth');
    } else {
      setView('workspace');
    }
  };

  const handleLogout = async () => {
    try {
      await apiRequest('/api/auth/logout', { method: 'POST' });
    } catch {
      // ignore
    }
    resetClinicThemeVars();
    setSessionToken(null);
    setSession(null);
    setView('marketing');
    loadBootstrap();
  };

  if (publicBookingId) {
    return (
      <PublicQrBookingPage
        publicBookingId={publicBookingId}
        theme={theme}
        resolvedTheme={resolvedTheme}
        setTheme={setTheme}
      />
    );
  }

  if (view === 'marketing') {
    return (
      <PublicMarketingPage
        lang={lang}
        setLang={setLang}
        theme={theme}
        resolvedTheme={resolvedTheme}
        setTheme={setTheme}
        bootstrap={bootstrap}
        onNavigateAuth={(mode, clinicSlug) => {
          setAuthMode(mode);
          setSelectedClinicSlug(clinicSlug);
          setView('auth');
        }}
      />
    );
  }

  if (view === 'auth') {
    return (
      <AuthAndOnboardingView
        initialMode={authMode}
        initialClinicSlug={selectedClinicSlug}
        initialClinicCode={scannedClinicCode}
        resolvedClinic={bootstrap?.resolvedClinic || null}
        lang={lang}
        setLang={setLang}
        theme={theme}
        resolvedTheme={resolvedTheme}
        setTheme={setTheme}
        appEnv={bootstrap?.appEnv || 'development'}
        plans={bootstrap?.plans || []}
        clinics={bootstrap?.clinics || []}
        resumeClinic={session?.activeClinic || null}
        onAuthenticated={refreshSession}
        onBackHome={() => {
          setSelectedClinicSlug(undefined);
          setScannedClinicCode(undefined);
          if (window.location.search.includes('clinicCode')) {
            window.history.replaceState({}, '', window.location.pathname);
          }
          setView('marketing');
        }}
      />
    );
  }

  // Workspace Routing by Server-Verified Role
  if (session?.user?.is_platform_super_admin) {
    return (
      <SuperAdminPortalView
        session={session}
        lang={lang}
        setLang={setLang}
        theme={theme}
        setTheme={setTheme}
        onLogout={handleLogout}
      />
    );
  }

  // Suspended Tenant Notice (Clinical data safely preserved)
  if (session?.activeClinicStatus === 'suspended' || session?.activeClinicStatus === 'deactivated') {
    return (
      <div className="min-h-screen bg-stone-50 dark:bg-slate-950 flex flex-col items-center justify-center p-6 gap-6">
        <UpcharDeskLogo variant="stacked" className="h-24 w-auto" />
        <div className="max-w-lg w-full bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-7 space-y-4">
          <h1 className="text-xl font-display font-bold text-red-700 dark:text-red-400">
            Clinic Workspace Suspended
          </h1>
          <p className="text-sm text-slate-600 dark:text-slate-300">
            Access to <strong>{session.activeClinic?.name}</strong> is currently paused ({session.activeClinic?.suspended_reason || 'Administrative hold'}). All patient records, consultations, and prescriptions are safely preserved under the data retention policy.
          </p>
          <button
            type="button"
            onClick={handleLogout}
            className="px-4 py-2 text-sm font-semibold rounded-lg bg-slate-900 dark:bg-slate-700 text-white"
          >
            Sign Out
          </button>
        </div>
      </div>
    );
  }

  if (session?.roleCode === 'patient') {
    return (
      <PatientPortalView
        session={session}
        lang={lang}
        setLang={setLang}
        theme={theme}
        resolvedTheme={resolvedTheme}
        setTheme={setTheme}
        onLogout={handleLogout}
      />
    );
  }

  return (
    <ClinicWorkspace
      session={session}
      lang={lang}
      setLang={setLang}
      theme={theme}
      resolvedTheme={resolvedTheme}
      setTheme={setTheme}
      onLogout={handleLogout}
      onRefreshSession={refreshSession}
    />
  );
}
