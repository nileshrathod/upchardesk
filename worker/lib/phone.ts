/**
 * Indian mobile phone normalization and Clinic Code helpers.
 * Display format is a clean 10-digit number with no spaces and no "+91" prefix
 * so Indian clinics can search and scan patient mobile numbers effortlessly.
 */

export function extractIndianTenDigits(input: string): string {
  const digits = String(input ?? '').replace(/\D/g, '');
  if (digits.length === 10) return digits;
  if (digits.length === 12 && digits.startsWith('91')) return digits.slice(2);
  if (digits.length === 11 && digits.startsWith('0')) return digits.slice(1);
  return '';
}

export function normalizeIndianPhone(input: string): string | null {
  const ten = extractIndianTenDigits(input);
  if (!ten) return null;
  return `+91${ten}`;
}

export function formatIndianPhoneDisplay(input: string): string {
  const ten = extractIndianTenDigits(input);
  if (!ten) return String(input ?? '').replace(/^\+?91[\s-]*/, '').replace(/\s+/g, '');
  return ten;
}

export function generateClinicCode(clinicName: string, uniqueId: string): string {
  const prefix = clinicName
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, 5) || 'CLINIC';
  const suffix = uniqueId.replace(/[^A-Za-z0-9]/g, '').toUpperCase().slice(-4);
  return `${prefix}-${suffix}`;
}
