/**
 * Client-side Indian mobile phone helpers and Clinic QR join URL builder.
 * Displays clean 10-digit numbers (no spaces, no +91) across all tables, grids, and exports.
 */

export function sanitizeTenDigits(value: string): string {
  const digits = String(value ?? '').replace(/\D/g, '');
  if (digits.length === 12 && digits.startsWith('91')) {
    return digits.slice(2, 12);
  }
  if (digits.length === 11 && digits.startsWith('0')) {
    return digits.slice(1, 11);
  }
  return digits.slice(0, 10);
}

/**
 * Formats any stored phone (e.g. "+91 98250 11001", "+919825011001", "98250 11001")
 * into a clean 10-digit Indian mobile number without "+91" or spaces ("9825011001").
 */
export function formatTenDigitPhone(raw: string | null | undefined): string {
  const s = String(raw ?? '').trim();
  if (!s) return '';
  const digits = s.replace(/\D/g, '');
  if (digits.length === 10) return digits;
  if (digits.length === 12 && digits.startsWith('91')) return digits.slice(2);
  if (digits.length === 11 && digits.startsWith('0')) return digits.slice(1);
  return s.replace(/^\+?91[\s-]*/, '').replace(/\s+/g, '');
}

export function toCanonicalIndianPhone(tenDigits: string): string {
  const clean = sanitizeTenDigits(tenDigits);
  return clean.length === 10 ? `+91${clean}` : '';
}

export function buildClinicJoinUrl(clinicCode: string): string {
  if (typeof window === 'undefined') return `/?clinicCode=${encodeURIComponent(clinicCode)}`;
  const url = new URL(window.location.origin + window.location.pathname);
  url.searchParams.set('clinicCode', clinicCode);
  url.searchParams.set('mode', 'register-patient');
  return url.toString();
}

export function buildPublicBookingUrl(publicBookingId: string): string {
  const cleanId = encodeURIComponent(String(publicBookingId ?? '').trim());
  if (typeof window === 'undefined') return `/book/${cleanId}`;
  return `${window.location.origin}/book/${cleanId}`;
}

export function buildWhatsAppClickToChatUrl(phone: string | null | undefined, message: string): string | null {
  const digits = String(phone ?? '').replace(/\D/g, '');
  if (!digits) return null;
  const normalized = digits.length === 10 ? `91${digits}` : digits;
  if (normalized.length < 10) return null;
  return `https://wa.me/${normalized}?text=${encodeURIComponent(message)}`;
}

