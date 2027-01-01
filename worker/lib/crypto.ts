const PBKDF2_ITERATIONS = 100_000;
const SALT_BYTES = 16;
const HASH_BITS = 256;

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function hexToBytes(hex: string): Uint8Array | null {
  if (!hex || hex.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(hex)) {
    return null;
  }
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < hex.length; i += 2) {
    bytes[i / 2] = parseInt(hex.slice(i, i + 2), 16);
  }
  return bytes;
}

function timingSafeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
}

export async function hashPassword(password: string): Promise<string> {
  const salt = crypto.getRandomValues(new Uint8Array(SALT_BYTES));
  const keyMaterial = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(password),
    'PBKDF2',
    false,
    ['deriveBits']
  );
  const derived = await crypto.subtle.deriveBits(
    {
      name: 'PBKDF2',
      salt: salt.buffer as ArrayBuffer,
      iterations: PBKDF2_ITERATIONS,
      hash: 'SHA-256',
    },
    keyMaterial,
    HASH_BITS
  );
  return `pbkdf2_sha256$${PBKDF2_ITERATIONS}$${bytesToHex(salt)}$${bytesToHex(new Uint8Array(derived))}`;
}

export async function verifyPassword(password: string, storedHash: string): Promise<boolean> {
  const parts = storedHash.split('$');
  if (parts.length !== 4 || parts[0] !== 'pbkdf2_sha256') {
    return false;
  }
  const iterations = Number(parts[1]);
  if (!Number.isFinite(iterations) || iterations < 10_000) {
    return false;
  }
  const salt = hexToBytes(parts[2]);
  const expected = hexToBytes(parts[3]);
  if (!salt || !expected) {
    return false;
  }
  const keyMaterial = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(password),
    'PBKDF2',
    false,
    ['deriveBits']
  );
  const derived = await crypto.subtle.deriveBits(
    {
      name: 'PBKDF2',
      salt: salt.buffer as ArrayBuffer,
      iterations,
      hash: 'SHA-256',
    },
    keyMaterial,
    HASH_BITS
  );
  return timingSafeEqual(new Uint8Array(derived), expected);
}

export function generateToken(numBytes = 32): string {
  const bytes = crypto.getRandomValues(new Uint8Array(numBytes));
  return bytesToHex(bytes);
}

export async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return bytesToHex(new Uint8Array(digest));
}

export async function hmacSha256Hex(payload: string, secret: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(payload));
  return bytesToHex(new Uint8Array(sig));
}

export function generateId(prefix: string): string {
  return `${prefix}_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
}

export function generateVerificationCode(): string {
  const buf = crypto.getRandomValues(new Uint32Array(1));
  return String((buf[0] % 900000) + 100000);
}

export function timingSafeEqualHex(a: string, b: string): boolean {
  if (!a || !b || a.length !== b.length) return false;
  const enc = new TextEncoder();
  return timingSafeEqual(enc.encode(a), enc.encode(b));
}

async function deriveAesKey(secretMaterial: string): Promise<CryptoKey> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(secretMaterial));
  return crypto.subtle.importKey('raw', digest, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
}

export async function encryptSecret(plaintext: string, masterKey: string): Promise<string> {
  if (!plaintext) return '';
  if (!masterKey || masterKey.trim().length < 16) {
    throw new Error('Encryption master key must be at least 16 characters.');
  }
  const key = await deriveAesKey(masterKey);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const encrypted = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: iv.buffer as ArrayBuffer, tagLength: 128 },
    key,
    new TextEncoder().encode(plaintext)
  );
  return `aes256gcm$${bytesToHex(iv)}$${bytesToHex(new Uint8Array(encrypted))}`;
}

export async function decryptSecret(ciphertext: string, masterKey: string): Promise<string | null> {
  if (!ciphertext || !masterKey || masterKey.trim().length < 16) return null;
  const parts = ciphertext.split('$');
  if (parts.length !== 3 || parts[0] !== 'aes256gcm') return null;
  try {
    const iv = hexToBytes(parts[1]);
    const data = hexToBytes(parts[2]);
    // AES-GCM requires a 12-byte IV and at least a 16-byte authentication tag
    if (!iv || iv.length !== 12 || !data || data.length < 16) {
      return null;
    }
    const key = await deriveAesKey(masterKey);
    const decrypted = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: iv.buffer as ArrayBuffer, tagLength: 128 },
      key,
      data.buffer as ArrayBuffer
    );
    return new TextDecoder().decode(decrypted);
  } catch {
    return null;
  }
}

export function generatePublicBookingId(clinicName: string): string {
  const slugPart = clinicName
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 18) || 'clinic';
  const randBytes = crypto.getRandomValues(new Uint8Array(5));
  const alphabet = 'abcdefghjkmnpqrstuvwxyz23456789';
  let suffix = '';
  for (const b of randBytes) {
    suffix += alphabet[b % alphabet.length];
  }
  return `${slugPart}-${suffix}`;
}

export function generateBookingReference(appointmentDate: string): string {
  const datePart = appointmentDate.replace(/[^0-9]/g, '').slice(2, 8) || '000000';
  const randBytes = crypto.getRandomValues(new Uint8Array(4));
  const alphabet = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  let code = '';
  for (const b of randBytes) {
    code += alphabet[b % alphabet.length];
  }
  return `UD-${datePart}-${code}`;
}

