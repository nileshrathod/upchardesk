import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Calendar, ChevronLeft, ChevronRight, X } from 'lucide-react';
import type { DateFormatOption } from '../lib/date.ts';
import {
  DEFAULT_DATE_FORMAT,
  extractIsoDatePart,
  formatDate,
  getTodayIsoLocal,
  maskDateInput,
  parseFormattedDate,
} from '../lib/date.ts';

interface DateInputProps {
  /** Canonical ISO date string "YYYY-MM-DD" (or empty string) */
  value: string;
  /** Emits canonical ISO date string "YYYY-MM-DD" (or empty string when cleared) */
  onChange: (isoDate: string) => void;
  format?: DateFormatOption;
  placeholder?: string;
  min?: string;
  max?: string;
  disabled?: boolean;
  required?: boolean;
  compact?: boolean;
  className?: string;
  ariaLabel?: string;
  /** For birth date pickers, default calendar dropdown range up to current year */
  isBirthDate?: boolean;
}

const WEEKDAY_LABELS = ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'];
const MONTH_NAMES = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

export const DateInput: React.FC<DateInputProps> = ({
  value,
  onChange,
  format = DEFAULT_DATE_FORMAT,
  placeholder,
  min,
  max,
  disabled = false,
  required = false,
  compact = false,
  className = '',
  ariaLabel,
  isBirthDate = false,
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const [text, setText] = useState(() => (value ? formatDate(value, format) : ''));
  const [invalidHint, setInvalidHint] = useState('');
  const [open, setOpen] = useState(false);

  const todayIso = useMemo(() => getTodayIsoLocal(), []);
  const effectiveMax = max ?? (isBirthDate ? todayIso : undefined);

  const parsedInitial = extractIsoDatePart(value) || todayIso;
  const [viewYear, setViewYear] = useState(() => Number.parseInt(parsedInitial.slice(0, 4), 10));
  const [viewMonth, setViewMonth] = useState(() => Number.parseInt(parsedInitial.slice(5, 7), 10) - 1);

  // Sync displayed text whenever external value or clinic date format changes
  useEffect(() => {
    const cleanIso = extractIsoDatePart(value);
    setText(cleanIso ? formatDate(cleanIso, format) : '');
    setInvalidHint('');
    if (cleanIso) {
      setViewYear(Number.parseInt(cleanIso.slice(0, 4), 10));
      setViewMonth(Number.parseInt(cleanIso.slice(5, 7), 10) - 1);
    }
  }, [value, format]);

  // Close popover on outside click or Escape
  useEffect(() => {
    if (!open) return;
    const handleOutside = (ev: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(ev.target as Node)) {
        setOpen(false);
      }
    };
    const handleKey = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('keydown', handleKey);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('keydown', handleKey);
    };
  }, [open]);

  const currentYear = new Date().getFullYear();
  const minYear = min ? Math.max(1900, Number.parseInt(min.slice(0, 4), 10)) : 1900;
  const maxYear = effectiveMax
    ? Math.min(2100, Number.parseInt(effectiveMax.slice(0, 4), 10))
    : currentYear + 10;

  const yearOptions = useMemo(() => {
    const list: number[] = [];
    for (let y = maxYear; y >= minYear; y--) {
      list.push(y);
    }
    return list;
  }, [minYear, maxYear]);

  const calendarCells = useMemo(() => {
    const firstWeekday = new Date(Date.UTC(viewYear, viewMonth, 1)).getUTCDay();
    const daysInMonth = new Date(Date.UTC(viewYear, viewMonth + 1, 0)).getUTCDate();
    const cells: Array<{ iso: string; day: number } | null> = [];
    for (let i = 0; i < firstWeekday; i++) cells.push(null);
    for (let d = 1; d <= daysInMonth; d++) {
      const iso = `${String(viewYear).padStart(4, '0')}-${String(viewMonth + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
      cells.push({ iso, day: d });
    }
    return cells;
  }, [viewYear, viewMonth]);

  const isDateOutOfRange = (iso: string): boolean => {
    if (min && iso < min) return true;
    if (effectiveMax && iso > effectiveMax) return true;
    return false;
  };

  const commitIso = (iso: string) => {
    if (isDateOutOfRange(iso)) {
      if (effectiveMax && iso > effectiveMax) {
        setInvalidHint(`Date cannot be after ${formatDate(effectiveMax, format)}`);
      } else if (min && iso < min) {
        setInvalidHint(`Date cannot be before ${formatDate(min, format)}`);
      }
      return;
    }
    setInvalidHint('');
    setText(formatDate(iso, format));
    onChange(iso);
    setViewYear(Number.parseInt(iso.slice(0, 4), 10));
    setViewMonth(Number.parseInt(iso.slice(5, 7), 10) - 1);
  };

  const handleTextChange = (rawInput: string) => {
    // Allow clearing cleanly
    if (!rawInput.trim()) {
      setText('');
      setInvalidHint('');
      onChange('');
      return;
    }

    // If user is backspacing over a separator, don't force the separator right back
    const isDeleting = rawInput.length < text.length;
    const nextText = isDeleting ? rawInput.replace(/[^\d/\-.]/g, '').slice(0, 10) : maskDateInput(rawInput, format);
    setText(nextText);

    const digitsCount = nextText.replace(/\D/g, '').length;
    if (digitsCount === 8) {
      const parsed = parseFormattedDate(nextText, format);
      if (parsed) {
        if (isDateOutOfRange(parsed)) {
          setInvalidHint(
            effectiveMax && parsed > effectiveMax
              ? `Must be on or before ${formatDate(effectiveMax, format)}`
              : `Must be on or after ${formatDate(min, format)}`
          );
        } else {
          setInvalidHint('');
          onChange(parsed);
          setViewYear(Number.parseInt(parsed.slice(0, 4), 10));
          setViewMonth(Number.parseInt(parsed.slice(5, 7), 10) - 1);
        }
      } else {
        setInvalidHint(`Enter a valid date (${format})`);
      }
    } else {
      setInvalidHint('');
    }
  };

  const handleBlur = () => {
    const trimmed = text.trim();
    if (!trimmed) {
      if (value) onChange('');
      setInvalidHint('');
      return;
    }
    const parsed = parseFormattedDate(trimmed, format);
    if (!parsed) {
      setInvalidHint(`Use ${format} (e.g. ${formatDate(todayIso, format)})`);
      return;
    }
    commitIso(parsed);
  };

  const shiftMonth = (delta: number) => {
    const next = new Date(Date.UTC(viewYear, viewMonth + delta, 1));
    setViewYear(next.getUTCFullYear());
    setViewMonth(next.getUTCMonth());
  };

  const selectedIso = extractIsoDatePart(value);
  const inputSizing = compact ? 'px-2.5 py-1.5 text-xs' : 'px-3 py-2 text-sm';

  return (
    <div ref={containerRef} className={`relative ${className}`}>
      <div
        className={`flex items-center rounded-lg border bg-white dark:bg-slate-950 transition-colors focus-within:ring-2 focus-within:ring-emerald-500/30 ${
          invalidHint
            ? 'border-red-400 dark:border-red-600'
            : 'border-slate-300 dark:border-slate-700 focus-within:border-emerald-600 dark:focus-within:border-emerald-500'
        } ${disabled ? 'opacity-60 cursor-not-allowed' : ''}`}
      >
        <input
          type="text"
          inputMode="numeric"
          autoComplete="off"
          required={required}
          disabled={disabled}
          aria-label={ariaLabel || `Date (${format})`}
          value={text}
          placeholder={placeholder || format}
          onChange={(e) => handleTextChange(e.target.value)}
          onBlur={handleBlur}
          className={`w-full min-w-0 bg-transparent font-mono-num outline-none text-slate-900 dark:text-slate-100 placeholder:text-slate-400 ${inputSizing}`}
        />
        {text && !disabled && !required && (
          <button
            type="button"
            tabIndex={-1}
            aria-label="Clear date"
            onClick={() => {
              setText('');
              setInvalidHint('');
              onChange('');
            }}
            className="p-1 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 shrink-0"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        )}
        <button
          type="button"
          disabled={disabled}
          aria-label="Open calendar"
          onClick={() => setOpen((o) => !o)}
          className={`shrink-0 text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-100 border-l border-slate-200 dark:border-slate-800 ${
            compact ? 'px-2 py-1.5' : 'px-2.5 py-2'
          }`}
        >
          <Calendar className={compact ? 'w-3.5 h-3.5' : 'w-4 h-4'} />
        </button>
      </div>

      {invalidHint && (
        <p className="text-[11px] text-red-600 dark:text-red-400 mt-1">{invalidHint}</p>
      )}

      {open && !disabled && (
        <div className="absolute left-0 z-50 mt-1.5 w-72 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-neutral-950 shadow-xl p-3 space-y-2.5">
          {/* Month & Year Navigation */}
          <div className="flex items-center justify-between gap-1.5">
            <button
              type="button"
              onClick={() => shiftMonth(-1)}
              className="p-1.5 rounded-lg border border-slate-200 dark:border-slate-800 hover:bg-slate-100 dark:hover:bg-slate-900 text-slate-600 dark:text-slate-300"
              aria-label="Previous month"
            >
              <ChevronLeft className="w-3.5 h-3.5" />
            </button>

            <div className="flex items-center gap-1 flex-1 justify-center">
              <select
                aria-label="Select month"
                value={viewMonth}
                onChange={(e) => setViewMonth(Number(e.target.value))}
                className="px-1.5 py-1 text-xs font-medium rounded-md border border-slate-200 dark:border-slate-800 bg-white dark:bg-neutral-900 text-slate-900 dark:text-slate-100"
              >
                {MONTH_NAMES.map((mName, idx) => (
                  <option key={mName} value={idx}>
                    {mName}
                  </option>
                ))}
              </select>
              <select
                aria-label="Select year"
                value={viewYear}
                onChange={(e) => setViewYear(Number(e.target.value))}
                className="px-1.5 py-1 text-xs font-mono-num font-medium rounded-md border border-slate-200 dark:border-slate-800 bg-white dark:bg-neutral-900 text-slate-900 dark:text-slate-100"
              >
                {yearOptions.map((y) => (
                  <option key={y} value={y}>
                    {y}
                  </option>
                ))}
              </select>
            </div>

            <button
              type="button"
              onClick={() => shiftMonth(1)}
              className="p-1.5 rounded-lg border border-slate-200 dark:border-slate-800 hover:bg-slate-100 dark:hover:bg-slate-900 text-slate-600 dark:text-slate-300"
              aria-label="Next month"
            >
              <ChevronRight className="w-3.5 h-3.5" />
            </button>
          </div>

          {/* Weekday Headers */}
          <div className="grid grid-cols-7 gap-1 text-center text-[10px] font-semibold text-slate-500">
            {WEEKDAY_LABELS.map((w) => (
              <span key={w}>{w}</span>
            ))}
          </div>

          {/* Day Grid */}
          <div className="grid grid-cols-7 gap-1">
            {calendarCells.map((cell, idx) => {
              if (!cell) return <div key={`empty-${idx}`} className="h-8" />;
              const disabledDay = isDateOutOfRange(cell.iso);
              const isSelected = cell.iso === selectedIso;
              const isToday = cell.iso === todayIso;
              return (
                <button
                  key={cell.iso}
                  type="button"
                  disabled={disabledDay}
                  onClick={() => {
                    commitIso(cell.iso);
                    setOpen(false);
                  }}
                  className={`h-8 rounded-lg text-xs font-mono-num transition-colors ${
                    isSelected
                      ? 'clinic-btn-primary font-bold'
                      : disabledDay
                        ? 'text-slate-300 dark:text-slate-700 cursor-not-allowed'
                        : isToday
                          ? 'border border-emerald-500 text-emerald-700 dark:text-emerald-300 font-semibold hover:bg-emerald-50 dark:hover:bg-emerald-950/40'
                          : 'text-slate-800 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800'
                  }`}
                >
                  {cell.day}
                </button>
              );
            })}
          </div>

          {/* Footer Shortcuts */}
          <div className="flex items-center justify-between pt-2 border-t border-slate-200 dark:border-slate-800 text-xs">
            <button
              type="button"
              disabled={isDateOutOfRange(todayIso)}
              onClick={() => {
                commitIso(todayIso);
                setOpen(false);
              }}
              className="font-medium clinic-brand-text hover:underline disabled:opacity-40"
            >
              Today ({formatDate(todayIso, format)})
            </button>
            <button
              type="button"
              onClick={() => setOpen(false)}
              className="text-slate-500 hover:text-slate-800 dark:hover:text-slate-200"
            >
              Close
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
