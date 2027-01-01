import React from 'react';
import { sanitizeTenDigits } from '../lib/phone.ts';

interface IndianPhoneInputProps {
  /** 10-digit value (without +91) */
  value: string;
  onChange: (tenDigits: string) => void;
  onBlur?: () => void;
  required?: boolean;
  disabled?: boolean;
  placeholder?: string;
  id?: string;
  autoFocus?: boolean;
}

/**
 * Split Indian mobile number input with a locked, non-editable `+91` box
 * so patients never accidentally erase the country code and only type 10 digits.
 */
export const IndianPhoneInput: React.FC<IndianPhoneInputProps> = ({
  value,
  onChange,
  onBlur,
  required = true,
  disabled = false,
  placeholder = '9825012345',
  id,
  autoFocus = false,
}) => {
  const digits = sanitizeTenDigits(value);
  const isComplete = digits.length === 10;

  return (
    <div className="flex items-stretch rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 overflow-hidden focus-within:ring-2 focus-within:ring-emerald-600/30 focus-within:border-emerald-700 dark:focus-within:border-emerald-500">
      <span
        aria-label="India country code +91"
        className="inline-flex items-center px-3 py-2 text-sm font-mono-num font-semibold text-slate-700 dark:text-slate-200 bg-slate-100 dark:bg-slate-800/90 border-r border-slate-300 dark:border-slate-700 select-none shrink-0"
      >
        +91
      </span>
      <input
        id={id}
        type="tel"
        inputMode="numeric"
        autoComplete="tel-national"
        autoFocus={autoFocus}
        required={required}
        disabled={disabled}
        maxLength={10}
        pattern="[0-9]{10}"
        title="Enter a 10-digit mobile number"
        value={digits}
        onChange={(e) => onChange(sanitizeTenDigits(e.target.value))}
        onBlur={onBlur}
        placeholder={placeholder}
        className="flex-1 min-w-0 px-3 py-2 text-sm font-mono-num tracking-wider bg-transparent text-slate-900 dark:text-white outline-none placeholder:text-slate-400"
      />
      <span
        className={`inline-flex items-center px-2.5 text-[11px] font-mono-num select-none shrink-0 ${
          isComplete ? 'text-emerald-700 dark:text-emerald-400 font-semibold' : 'text-slate-400'
        }`}
      >
        {digits.length}/10
      </span>
    </div>
  );
};
