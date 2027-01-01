export interface D1Meta {
  changed_db?: boolean;
  changes?: number;
  duration?: number;
  last_row_id?: number;
  rows_read?: number;
  rows_written?: number;
}

export interface D1Result<T = Record<string, unknown>> {
  results: T[];
  success: boolean;
  meta: D1Meta;
}

export interface D1PreparedStatement {
  bind(...values: unknown[]): D1PreparedStatement;
  first<T = Record<string, unknown>>(colName?: string): Promise<T | null>;
  run<T = Record<string, unknown>>(): Promise<D1Result<T>>;
  all<T = Record<string, unknown>>(): Promise<D1Result<T>>;
}

export interface D1Database {
  prepare(query: string): D1PreparedStatement;
  batch<T = unknown>(statements: D1PreparedStatement[]): Promise<D1Result<T>[]>;
  exec(query: string): Promise<{ count: number; duration: number }>;
}

export interface FetcherLike {
  fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response>;
}

export interface WorkerEnv {
  DB: D1Database;
  ASSETS?: FetcherLike;
  APP_ENV?: string;
  APP_URL?: string;
  PRIMARY_DOMAIN?: string;
  SESSION_SECRET?: string;
  SUPER_ADMIN_BOOTSTRAP_PASSWORD?: string;
  WHATSAPP_API_VERSION?: string;
  WHATSAPP_API_BASE_URL?: string;
  WHATSAPP_VERIFY_TOKEN?: string;
  WHATSAPP_APP_SECRET?: string;
  WHATSAPP_CREDENTIALS_KEY?: string;
  EMAIL_API_KEY?: string;
  EMAIL_FROM?: string;
  PAYMENT_PROVIDER?: string;
  PAYMENT_WEBHOOK_SECRET?: string;
}

export type RoleCode =
  | 'super_admin'
  | 'clinic_owner'
  | 'clinic_admin'
  | 'doctor'
  | 'receptionist'
  | 'patient';

export interface AuthUser {
  id: string;
  email: string;
  phone: string | null;
  full_name: string;
  preferred_language: 'en' | 'gu';
  is_platform_super_admin: number;
  email_verified: number;
  status: string;
}

export interface ClinicMembershipSummary {
  clinic_id: string;
  clinic_name: string;
  clinic_slug: string;
  clinic_status: string;
  role_code: RoleCode;
  doctor_id?: string | null;
  patient_id?: string | null;
}

export interface AuthContext {
  user: AuthUser;
  sessionId: string;
  activeClinicId: string | null;
  activeClinicStatus: string | null;
  roleCode: RoleCode;
  permissions: Set<string>;
  doctorId: string | null;
  patientId: string | null;
  memberships: ClinicMembershipSummary[];
}
