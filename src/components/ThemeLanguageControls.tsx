import React, { useEffect, useRef, useState } from 'react';
import { Check, ChevronDown, Globe, Monitor, Moon, Sun } from 'lucide-react';
import type { Language } from '../i18n/translations.ts';
import { TRANSLATIONS } from '../i18n/translations.ts';

export type ThemeMode = 'light' | 'dark' | 'system';

interface ThemeLanguageControlsProps {
  lang: Language;
  setLang: (lang: Language) => void;
  theme: ThemeMode;
  setTheme: (theme: ThemeMode) => void;
  align?: 'left' | 'right';
  className?: string;
}

type OpenMenu = 'language' | 'theme' | null;

export const ThemeLanguageControls: React.FC<ThemeLanguageControlsProps> = ({
  lang,
  setLang,
  theme,
  setTheme,
  align = 'right',
  className = '',
}) => {
  const [openMenu, setOpenMenu] = useState<OpenMenu>(null);
  const containerRef = useRef<HTMLDivElement>(null);

  const t = TRANSLATIONS[lang];
  const isGu = lang === 'gu';

  useEffect(() => {
    if (!openMenu) return;
    const handlePointerDown = (event: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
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

  const ActiveThemeIcon = theme === 'dark' ? Moon : theme === 'system' ? Monitor : Sun;
  const menuAlignClass = align === 'left' ? 'left-0' : 'right-0';

  const languageOptions: Array<{ value: Language; label: string }> = [
    { value: 'en', label: 'English' },
    { value: 'gu', label: 'ગુજરાતી' },
  ];

  const themeOptions: Array<{
    value: ThemeMode;
    label: string;
    Icon: React.ComponentType<{ className?: string }>;
  }> = [
    { value: 'light', label: t.common.light, Icon: Sun },
    { value: 'dark', label: t.common.dark, Icon: Moon },
    { value: 'system', label: t.common.system, Icon: Monitor },
  ];

  return (
    <div ref={containerRef} className={`inline-flex items-center gap-2 shrink-0 ${className}`}>
      {/* Consistent Language Selector: Globe + Active Language + Down Chevron */}
      <div className="relative">
        <button
          type="button"
          onClick={() => setOpenMenu((prev) => (prev === 'language' ? null : 'language'))}
          aria-label={isGu ? 'ભાષા પસંદ કરો' : 'Select language'}
          title={isGu ? 'ભાષા (Language)' : 'Language'}
          aria-haspopup="menu"
          aria-expanded={openMenu === 'language'}
          className={`h-9 px-2.5 sm:px-3 inline-flex items-center gap-1.5 sm:gap-2 rounded-lg border text-xs sm:text-sm font-medium transition-colors whitespace-nowrap ${
            openMenu === 'language'
              ? 'bg-emerald-50 border-emerald-300 text-emerald-900 dark:bg-emerald-950/70 dark:border-emerald-700 dark:text-emerald-200'
              : 'bg-white dark:bg-slate-900 border-slate-300 dark:border-slate-700 text-slate-800 dark:text-slate-100 hover:bg-slate-50 dark:hover:bg-slate-800'
          }`}
        >
          <Globe className="w-4 h-4 text-slate-700 dark:text-slate-200 shrink-0" />
          <span>{isGu ? 'ગુજરાતી' : 'English'}</span>
          <ChevronDown
            className={`w-3.5 h-3.5 text-slate-500 dark:text-slate-400 shrink-0 transition-transform ${
              openMenu === 'language' ? 'rotate-180' : ''
            }`}
          />
        </button>

        {openMenu === 'language' && (
          <div
            role="menu"
            aria-label={isGu ? 'ભાષા' : 'Language'}
            className={`absolute ${menuAlignClass} mt-2 w-44 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-lg py-2 z-50`}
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
                      <Globe className="w-4 h-4 text-slate-500 dark:text-slate-400 shrink-0" />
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

      {/* Consistent Theme Icon Dropdown: Sun / Moon / Monitor */}
      <div className="relative">
        <button
          type="button"
          onClick={() => setOpenMenu((prev) => (prev === 'theme' ? null : 'theme'))}
          aria-label={isGu ? 'થીમ પસંદ કરો' : 'Select theme'}
          title={isGu ? 'થીમ (Theme)' : 'Theme'}
          aria-haspopup="menu"
          aria-expanded={openMenu === 'theme'}
          className={`w-9 h-9 inline-flex items-center justify-center rounded-lg border transition-colors ${
            openMenu === 'theme'
              ? 'bg-emerald-100/80 border-emerald-300 text-emerald-800 dark:bg-emerald-950/70 dark:border-emerald-700 dark:text-emerald-300'
              : 'bg-white dark:bg-slate-900 border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800'
          }`}
        >
          <ActiveThemeIcon className="w-[18px] h-[18px]" />
        </button>

        {openMenu === 'theme' && (
          <div
            role="menu"
            aria-label={isGu ? 'થીમ' : 'Theme'}
            className={`absolute ${menuAlignClass} mt-2 w-44 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-lg py-2 z-50`}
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
    </div>
  );
};
