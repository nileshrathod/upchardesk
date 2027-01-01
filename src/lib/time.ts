/**
 * Converts 24-hour "HH:MM" (or "HH:MM:SS") time strings to 12-hour "h:MM AM/PM" format.
 * Preserves canonical 24-hour values in API payloads and database storage while
 * presenting human-friendly AM/PM times across all clinic and patient views.
 */
export function formatTime12h(value?: string | null): string {
  if (!value) return '';
  const trimmed = String(value).trim();
  const match = trimmed.match(/^(\d{1,2}):(\d{2})(?::\d{2})?$/);
  if (!match) return trimmed;
  const hour24 = Number.parseInt(match[1], 10);
  const minute = match[2];
  if (Number.isNaN(hour24) || hour24 < 0 || hour24 > 23) return trimmed;
  const period = hour24 >= 12 ? 'PM' : 'AM';
  const hour12 = hour24 % 12 === 0 ? 12 : hour24 % 12;
  return `${hour12}:${minute} ${period}`;
}

export function formatTimeRange12h(
  start?: string | null,
  end?: string | null,
  separator = '–'
): string {
  const s = formatTime12h(start);
  const e = formatTime12h(end);
  if (s && e) return `${s}${separator}${e}`;
  return s || e || '';
}
