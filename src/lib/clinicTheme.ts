export interface PaletteColors {
  primary: string;
  secondary: string;
  accent: string;
  surface: string;
  card: string;
  sidebar: string;
  text: string;
}

export interface ClinicThemeConfig {
  presetId: string;
  light: PaletteColors;
  dark: PaletteColors;
}

export interface ClinicThemePreset {
  id: string;
  name: string;
  subtitle: string;
  light: PaletteColors;
  dark: PaletteColors;
}

export const CLINIC_THEME_PRESETS: ClinicThemePreset[] = [
  {
    id: 'upchardesk-default',
    name: 'UpcharDesk Clinical Navy',
    subtitle: 'Default crisp healthcare navy & medical blue',
    light: {
      primary: '#0B2C66',
      secondary: '#0C8CE9',
      accent: '#ED1C24',
      surface: '#F8FAFC',
      card: '#FFFFFF',
      sidebar: '#FFFFFF',
      text: '#0F172A',
    },
    dark: {
      primary: '#38BDF8',
      secondary: '#41C8F5',
      accent: '#F87171',
      surface: '#000000',
      card: '#0A0A0A',
      sidebar: '#050505',
      text: '#F5F5F5',
    },
  },
  {
    id: 'ayurveda-sage',
    name: 'Ayurvedic Herbal Sage',
    subtitle: 'Deep botanical emerald & warm clinic stone',
    light: {
      primary: '#155E4B',
      secondary: '#0F766E',
      accent: '#B45309',
      surface: '#F7F8F5',
      card: '#FFFFFF',
      sidebar: '#FFFFFF',
      text: '#0F172A',
    },
    dark: {
      primary: '#34D399',
      secondary: '#2DD4BF',
      accent: '#FBBF24',
      surface: '#000000',
      card: '#0A0A0A',
      sidebar: '#050505',
      text: '#F5F5F5',
    },
  },
  {
    id: 'hospital-royal',
    name: 'Hospital Royal Blue',
    subtitle: 'Multi-specialty hospital blue & clean slate',
    light: {
      primary: '#1D4ED8',
      secondary: '#0284C7',
      accent: '#DC2626',
      surface: '#F1F5F9',
      card: '#FFFFFF',
      sidebar: '#FFFFFF',
      text: '#0F172A',
    },
    dark: {
      primary: '#60A5FA',
      secondary: '#38BDF8',
      accent: '#F87171',
      surface: '#000000',
      card: '#0A0A0A',
      sidebar: '#050505',
      text: '#F5F5F5',
    },
  },
  {
    id: 'modern-teal',
    name: 'Modern Surgical Teal',
    subtitle: 'Diagnostic center teal & soft cyan surfaces',
    light: {
      primary: '#0F766E',
      secondary: '#0891B2',
      accent: '#0D9488',
      surface: '#F4FAFA',
      card: '#FFFFFF',
      sidebar: '#FFFFFF',
      text: '#0F172A',
    },
    dark: {
      primary: '#2DD4BF',
      secondary: '#22D3EE',
      accent: '#5EEAD4',
      surface: '#000000',
      card: '#0A0A0A',
      sidebar: '#050505',
      text: '#F5F5F5',
    },
  },
  {
    id: 'wellness-terracotta',
    name: 'Holistic Wellness Terracotta',
    subtitle: 'Warm Panchakarma earth tones & ivory paper',
    light: {
      primary: '#9A3412',
      secondary: '#C2410C',
      accent: '#15803D',
      surface: '#FAF7F5',
      card: '#FFFFFF',
      sidebar: '#FFFDFB',
      text: '#1C1917',
    },
    dark: {
      primary: '#FB923C',
      secondary: '#F59E0B',
      accent: '#4ADE80',
      surface: '#000000',
      card: '#0A0A0A',
      sidebar: '#050505',
      text: '#F5F5F5',
    },
  },
  {
    id: 'executive-indigo',
    name: 'Specialty Care Indigo',
    subtitle: 'Refined clinical indigo & violet accent',
    light: {
      primary: '#3730A3',
      secondary: '#4F46E5',
      accent: '#0EA5E9',
      surface: '#F8F7FC',
      card: '#FFFFFF',
      sidebar: '#FFFFFF',
      text: '#0F172A',
    },
    dark: {
      primary: '#818CF8',
      secondary: '#A78BFA',
      accent: '#38BDF8',
      surface: '#000000',
      card: '#0A0A0A',
      sidebar: '#050505',
      text: '#F5F5F5',
    },
  },
];

export const DEFAULT_CLINIC_THEME: ClinicThemeConfig = {
  presetId: CLINIC_THEME_PRESETS[0].id,
  light: { ...CLINIC_THEME_PRESETS[0].light },
  dark: { ...CLINIC_THEME_PRESETS[0].dark },
};

const HEX_RE = /^#[0-9a-fA-F]{6}$/;

function validHex(val: unknown, fallback: string): string {
  return typeof val === 'string' && HEX_RE.test(val) ? val : fallback;
}

const LEGACY_TINTED_DARK_SURFACES = new Set([
  '#020617',
  '#071310',
  '#091124',
  '#061517',
  '#160F0C',
  '#0C0D1D',
]);
const LEGACY_TINTED_DARK_CARDS = new Set([
  '#0F172A',
  '#0D1F1B',
  '#111C35',
  '#0C2124',
  '#241814',
  '#161830',
]);
const LEGACY_TINTED_DARK_SIDEBARS = new Set([
  '#0B1324',
  '#0A1916',
  '#0D162B',
  '#091B1E',
  '#1D1310',
  '#111326',
]);

function normalizeDarkHex(val: unknown, fallback: string, legacySet: Set<string>): string {
  const hex = validHex(val, fallback);
  return legacySet.has(hex.toUpperCase()) ? fallback : hex;
}

export function parseClinicThemeConfig(
  rawJson: unknown,
  fallbackPrimary?: string | null,
  fallbackSecondary?: string | null
): ClinicThemeConfig {
  let parsed: any = null;
  if (typeof rawJson === 'string' && rawJson.trim().startsWith('{')) {
    try {
      parsed = JSON.parse(rawJson);
    } catch {
      parsed = null;
    }
  } else if (rawJson && typeof rawJson === 'object') {
    parsed = rawJson;
  }

  const base = DEFAULT_CLINIC_THEME;
  const primaryFallback = validHex(fallbackPrimary, base.light.primary);
  const secondaryFallback = validHex(fallbackSecondary, base.light.secondary);

  return {
    presetId: typeof parsed?.presetId === 'string' && parsed.presetId ? parsed.presetId : base.presetId,
    light: {
      primary: validHex(parsed?.light?.primary, primaryFallback),
      secondary: validHex(parsed?.light?.secondary, secondaryFallback),
      accent: validHex(parsed?.light?.accent, base.light.accent),
      surface: validHex(parsed?.light?.surface, base.light.surface),
      card: validHex(parsed?.light?.card, base.light.card),
      sidebar: validHex(parsed?.light?.sidebar, base.light.sidebar),
      text: validHex(parsed?.light?.text, base.light.text),
    },
    dark: {
      primary: validHex(parsed?.dark?.primary, base.dark.primary),
      secondary: validHex(parsed?.dark?.secondary, base.dark.secondary),
      accent: validHex(parsed?.dark?.accent, base.dark.accent),
      surface: normalizeDarkHex(parsed?.dark?.surface, base.dark.surface, LEGACY_TINTED_DARK_SURFACES),
      card: normalizeDarkHex(parsed?.dark?.card, base.dark.card, LEGACY_TINTED_DARK_CARDS),
      sidebar: normalizeDarkHex(parsed?.dark?.sidebar, base.dark.sidebar, LEGACY_TINTED_DARK_SIDEBARS),
      text: validHex(parsed?.dark?.text, base.dark.text),
    },
  };
}

/**
 * Computes accessible foreground text color (#FFFFFF or #0F172A) for any custom brand color.
 */
export function getContrastTextColor(hex: string): '#FFFFFF' | '#0F172A' {
  if (!HEX_RE.test(hex)) return '#FFFFFF';
  const r = parseInt(hex.slice(1, 3), 16) / 255;
  const g = parseInt(hex.slice(3, 5), 16) / 255;
  const b = parseInt(hex.slice(5, 7), 16) / 255;
  const toLinear = (c: number) => (c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4));
  const luminance = 0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b);
  return luminance > 0.42 ? '#0F172A' : '#FFFFFF';
}

export function hexToRgba(hex: string, alpha: number): string {
  if (!HEX_RE.test(hex)) return `rgba(11, 44, 102, ${alpha})`;
  const r = parseInt(hex.slice(1, 3), 16);
  const g = parseInt(hex.slice(3, 5), 16);
  const b = parseInt(hex.slice(5, 7), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

export function applyClinicThemeVars(config: ClinicThemeConfig, resolvedMode: 'light' | 'dark'): void {
  if (typeof document === 'undefined') return;
  const palette = resolvedMode === 'dark' ? config.dark : config.light;
  const root = document.documentElement;
  root.style.setProperty('--clinic-primary', palette.primary);
  root.style.setProperty('--clinic-primary-fg', getContrastTextColor(palette.primary));
  root.style.setProperty('--clinic-primary-soft', hexToRgba(palette.primary, resolvedMode === 'dark' ? 0.2 : 0.12));
  root.style.setProperty('--clinic-secondary', palette.secondary);
  root.style.setProperty('--clinic-accent', palette.accent);
  root.style.setProperty('--clinic-surface', palette.surface);
  root.style.setProperty('--clinic-card', palette.card);
  root.style.setProperty('--clinic-sidebar', palette.sidebar);
  root.style.setProperty('--clinic-text', palette.text);
}

export function resetClinicThemeVars(): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  for (const prop of [
    '--clinic-primary',
    '--clinic-primary-fg',
    '--clinic-primary-soft',
    '--clinic-secondary',
    '--clinic-accent',
    '--clinic-surface',
    '--clinic-card',
    '--clinic-sidebar',
    '--clinic-text',
  ]) {
    root.style.removeProperty(prop);
  }
}

export function resolveClinicLogoUrl(
  clinic: Record<string, any> | null | undefined,
  resolvedMode: 'light' | 'dark'
): string | null {
  if (!clinic) return null;
  if (resolvedMode === 'dark' && clinic.dark_logo_url) {
    return String(clinic.dark_logo_url);
  }
  if (clinic.logo_url) {
    return String(clinic.logo_url);
  }
  if (clinic.dark_logo_url) {
    return String(clinic.dark_logo_url);
  }
  return null;
}
