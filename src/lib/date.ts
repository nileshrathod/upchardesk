export type DateFormatOption = 'DD/MM/YYYY' | 'DD-MM-YYYY' | 'MM/DD/YYYY' | 'YYYY-MM-DD';

export const DEFAULT_DATE_FORMAT: DateFormatOption = 'DD/MM/YYYY';

export const DATE_FORMAT_OPTIONS: Array<{
  value: DateFormatOption;
  label: string;
  regionHint: string;
}> = [
  { value: 'DD/MM/YYYY', label: 'DD/MM/YYYY', regionHint: 'India, UK, Australia, Europe (Default)' },
  { value: 'DD-MM-YYYY', label: 'DD-MM-YYYY', regionHint: 'India / Hyphenated Day-Month-Year' },
  { value: 'MM/DD/YYYY', label: 'MM/DD/YYYY', regionHint: 'United States / North America' },
  { value: 'YYYY-MM-DD', label: 'YYYY-MM-DD', regionHint: 'ISO 8601 International' },
];

export function normalizeDateFormat(value?: string | null): DateFormatOption {
  if (
    value === 'DD/MM/YYYY' ||
    value === 'DD-MM-YYYY' ||
    value === 'MM/DD/YYYY' ||
    value === 'YYYY-MM-DD'
  ) {
    return value;
  }
  return DEFAULT_DATE_FORMAT;
}

export function getDateSeparator(format: DateFormatOption): '/' | '-' {
  return format.includes('-') ? '-' : '/';
}

export function extractIsoDatePart(raw?: string | null): string {
  if (!raw) return '';
  const match = String(raw).trim().match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!match) return '';
  return `${match[1]}-${match[2]}-${match[3]}`;
}

export function isValidCalendarDate(year: number, month: number, day: number): boolean {
  if (year < 1900 || year > 2150 || month < 1 || month > 12 || day < 1 || day > 31) {
    return false;
  }
  const dt = new Date(Date.UTC(year, month - 1, day));
  return (
    dt.getUTCFullYear() === year &&
    dt.getUTCMonth() + 1 === month &&
    dt.getUTCDate() === day
  );
}

/**
 * Formats an ISO date ("YYYY-MM-DD" or ISO timestamp) into the clinic's configured format.
 * Defaults to Indian DD/MM/YYYY format.
 */
export function formatDate(
  isoInput?: string | null,
  format: DateFormatOption = DEFAULT_DATE_FORMAT
): string {
  if (!isoInput) return '';
  const iso = extractIsoDatePart(isoInput);
  if (!iso) return String(isoInput).trim();
  const [yyyy, mm, dd] = iso.split('-');
  switch (format) {
    case 'DD-MM-YYYY':
      return `${dd}-${mm}-${yyyy}`;
    case 'MM/DD/YYYY':
      return `${mm}/${dd}/${yyyy}`;
    case 'YYYY-MM-DD':
      return `${yyyy}-${mm}-${dd}`;
    case 'DD/MM/YYYY':
    default:
      return `${dd}/${mm}/${yyyy}`;
  }
}

/**
 * Formats an ISO timestamp ("YYYY-MM-DDTHH:MM:SS...") into formatted date + 12-hour AM/PM time.
 */
export function formatDateTime(
  isoTimestamp?: string | null,
  format: DateFormatOption = DEFAULT_DATE_FORMAT
): string {
  if (!isoTimestamp) return '';
  const trimmed = String(isoTimestamp).trim();
  const datePart = formatDate(trimmed, format);
  const timeMatch = trimmed.match(/[T ](\d{2}):(\d{2})/);
  if (!timeMatch) return datePart;
  const h24 = Number.parseInt(timeMatch[1], 10);
  const min = timeMatch[2];
  if (Number.isNaN(h24) || h24 < 0 || h24 > 23) return datePart;
  const period = h24 >= 12 ? 'PM' : 'AM';
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
  return `${datePart} ${h12}:${min} ${period}`;
}

/**
 * Auto-masks keyboard digit entry cleanly for the chosen DateFormatOption
 * (e.g. typing "12051995" -> "12/05/1995" for DD/MM/YYYY).
 */
export function maskDateInput(raw: string, format: DateFormatOption = DEFAULT_DATE_FORMAT): string {
  const sep = getDateSeparator(format);
  const digits = raw.replace(/\D/g, '').slice(0, 8);
  if (format === 'YYYY-MM-DD') {
    if (digits.length <= 4) return digits;
    if (digits.length <= 6) return `${digits.slice(0, 4)}${sep}${digits.slice(4)}`;
    return `${digits.slice(0, 4)}${sep}${digits.slice(4, 6)}${sep}${digits.slice(6)}`;
  }
  if (digits.length <= 2) return digits;
  if (digits.length <= 4) return `${digits.slice(0, 2)}${sep}${digits.slice(2)}`;
  return `${digits.slice(0, 2)}${sep}${digits.slice(2, 4)}${sep}${digits.slice(4)}`;
}

/**
 * Parses a user-entered date string according to `format` into canonical "YYYY-MM-DD".
 * Also accepts explicit separators ("/", "-", ".") or 8 raw digits ("12051995").
 * Returns null if incomplete or not a real calendar date.
 */
export function parseFormattedDate(
  input: string,
  format: DateFormatOption = DEFAULT_DATE_FORMAT
): string | null {
  const cleaned = input.trim();
  if (!cleaned) return null;

  let p1: number;
  let p2: number;
  let p3: number;

  const sepParts = cleaned.split(/[\/\-\.\s]+/).filter(Boolean);
  if (sepParts.length === 3) {
    if (sepParts.some((p) => !/^\d+$/.test(p))) return null;
    p1 = Number.parseInt(sepParts[0], 10);
    p2 = Number.parseInt(sepParts[1], 10);
    p3 = Number.parseInt(sepParts[2], 10);
  } else {
    const digits = cleaned.replace(/\D/g, '');
    if (digits.length !== 8) return null;
    if (format === 'YYYY-MM-DD') {
      p1 = Number.parseInt(digits.slice(0, 4), 10);
      p2 = Number.parseInt(digits.slice(4, 6), 10);
      p3 = Number.parseInt(digits.slice(6, 8), 10);
    } else {
      p1 = Number.parseInt(digits.slice(0, 2), 10);
      p2 = Number.parseInt(digits.slice(2, 4), 10);
      p3 = Number.parseInt(digits.slice(4, 8), 10);
    }
  }

  let year: number;
  let month: number;
  let day: number;

  if (format === 'YYYY-MM-DD') {
    year = p1;
    month = p2;
    day = p3;
  } else if (format === 'MM/DD/YYYY') {
    month = p1;
    day = p2;
    year = p3;
  } else {
    // DD/MM/YYYY or DD-MM-YYYY
    day = p1;
    month = p2;
    year = p3;
  }

  if (year < 1000 || !isValidCalendarDate(year, month, day)) {
    return null;
  }

  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

/**
 * Calculates human-readable patient age from an ISO birth date ("YYYY-MM-DD").
 * Returns empty string if DOB is missing, invalid, or in the future.
 */
export function calculateAgeLabel(dobIso?: string | null, referenceDate = new Date()): string {
  const iso = extractIsoDatePart(dobIso);
  if (!iso) return '';
  const [y, m, d] = iso.split('-').map(Number);
  if (!isValidCalendarDate(y, m, d)) return '';

  const refYear = referenceDate.getFullYear();
  const refMonth = referenceDate.getMonth() + 1;
  const refDay = referenceDate.getDate();

  let years = refYear - y;
  let months = refMonth - m;
  let days = refDay - d;

  if (days < 0) {
    months -= 1;
    const prevMonthDays = new Date(refYear, refMonth - 1, 0).getDate();
    days += prevMonthDays;
  }
  if (months < 0) {
    years -= 1;
    months += 12;
  }

  if (years < 0) return '';
  if (years === 0) {
    if (months === 0) return `${days} day${days === 1 ? '' : 's'}`;
    return `${months} mo${months === 1 ? '' : 's'}`;
  }
  if (years < 2 && months > 0) {
    return `${years} yr ${months} mo${months === 1 ? '' : 's'}`;
  }
  return `${years} yr${years === 1 ? '' : 's'}`;
}

export function getTodayIsoLocal(): string {
  const now = new Date();
  const yyyy = now.getFullYear();
  const mm = String(now.getMonth() + 1).padStart(2, '0');
  const dd = String(now.getDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

export interface LastVisitSummary {
  hasVisited: boolean;
  isoDate: string;
  totalDays: number;
  totalMonths: number;
  remainingDays: number;
  elapsedLabel: string;
  caseType: 'new_patient' | 'follow_up' | 'new_case_due';
  caseLabel: string;
}

/**
 * Calculates calendar-accurate elapsed time since a patient's last visit ("YYYY-MM-DD")
 * and classifies whether a Follow-Up or a New Case (6+ months elapsed) applies.
 */
export function getLastVisitSummary(
  lastVisitedIso?: string | null,
  referenceDate = new Date(),
  newCaseMonthsThreshold = 6
): LastVisitSummary {
  const iso = extractIsoDatePart(lastVisitedIso);
  if (!iso) {
    return {
      hasVisited: false,
      isoDate: '',
      totalDays: -1,
      totalMonths: -1,
      remainingDays: 0,
      elapsedLabel: 'No visits yet',
      caseType: 'new_patient',
      caseLabel: 'New Case',
    };
  }

  const [y, m, d] = iso.split('-').map(Number);
  if (!isValidCalendarDate(y, m, d)) {
    return {
      hasVisited: false,
      isoDate: '',
      totalDays: -1,
      totalMonths: -1,
      remainingDays: 0,
      elapsedLabel: 'No visits yet',
      caseType: 'new_patient',
      caseLabel: 'New Case',
    };
  }

  const refYear = referenceDate.getFullYear();
  const refMonth = referenceDate.getMonth() + 1;
  const refDay = referenceDate.getDate();

  const utcStart = Date.UTC(y, m - 1, d);
  const utcRef = Date.UTC(refYear, refMonth - 1, refDay);
  const totalDays = Math.floor((utcRef - utcStart) / 86_400_000);

  if (totalDays < 0) {
    return {
      hasVisited: true,
      isoDate: iso,
      totalDays,
      totalMonths: 0,
      remainingDays: 0,
      elapsedLabel: 'Upcoming',
      caseType: 'follow_up',
      caseLabel: 'Follow-Up',
    };
  }

  if (totalDays === 0) {
    return {
      hasVisited: true,
      isoDate: iso,
      totalDays: 0,
      totalMonths: 0,
      remainingDays: 0,
      elapsedLabel: 'Today',
      caseType: 'follow_up',
      caseLabel: 'Follow-Up',
    };
  }

  if (totalDays === 1) {
    return {
      hasVisited: true,
      isoDate: iso,
      totalDays: 1,
      totalMonths: 0,
      remainingDays: 1,
      elapsedLabel: 'Yesterday',
      caseType: 'follow_up',
      caseLabel: 'Follow-Up',
    };
  }

  let years = refYear - y;
  let months = refMonth - m;
  let days = refDay - d;

  if (days < 0) {
    months -= 1;
    const prevMonthDays = new Date(refYear, refMonth - 1, 0).getDate();
    days += prevMonthDays;
  }
  if (months < 0) {
    years -= 1;
    months += 12;
  }

  const totalMonths = Math.max(0, years * 12 + months);
  let elapsedLabel: string;
  if (totalMonths === 0) {
    elapsedLabel = `${days} day${days === 1 ? '' : 's'} ago`;
  } else if (years === 0) {
    elapsedLabel =
      days > 0
        ? `${months} month${months === 1 ? '' : 's'} ${days} day${days === 1 ? '' : 's'} ago`
        : `${months} month${months === 1 ? '' : 's'} ago`;
  } else {
    elapsedLabel =
      months > 0
        ? `${years} yr${years === 1 ? '' : 's'} ${months} month${months === 1 ? '' : 's'} ago`
        : `${years} yr${years === 1 ? '' : 's'} ago`;
  }

  const isNewCaseDue = totalMonths >= newCaseMonthsThreshold;
  return {
    hasVisited: true,
    isoDate: iso,
    totalDays,
    totalMonths,
    remainingDays: days,
    elapsedLabel,
    caseType: isNewCaseDue ? 'new_case_due' : 'follow_up',
    caseLabel: isNewCaseDue ? `New Case (${newCaseMonthsThreshold}+ mos)` : 'Follow-Up',
  };
}

