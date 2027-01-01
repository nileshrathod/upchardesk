import type { D1Database } from '../types.ts';
import { generateId } from './crypto.ts';

export interface AuditEntry {
  clinicId?: string | null;
  actorUserId?: string | null;
  actorRole: string;
  action: string;
  entityType: string;
  entityId?: string;
  outcome?: 'success' | 'denied' | 'error';
  metadata?: Record<string, unknown>;
}

// Strip any accidentally passed sensitive clinical text fields before logging
const BLOCKED_KEYS = new Set([
  'password',
  'password_hash',
  'chief_complaint',
  'present_illness',
  'examination_findings',
  'clinical_assessment',
  'medicines',
  'items',
  'token',
  'secret',
  'access_token',
]);

function sanitizeMetadata(meta?: Record<string, unknown>): string {
  if (!meta) return '{}';
  const safe: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(meta)) {
    if (!BLOCKED_KEYS.has(key.toLowerCase())) {
      safe[key] = value;
    }
  }
  return JSON.stringify(safe);
}

export async function writeAuditLog(db: D1Database, entry: AuditEntry): Promise<void> {
  try {
    await db
      .prepare(
        `INSERT INTO audit_logs (id, clinic_id, actor_user_id, actor_role, action, entity_type, entity_id, outcome, metadata_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .bind(
        generateId('aud'),
        entry.clinicId ?? null,
        entry.actorUserId ?? null,
        entry.actorRole,
        entry.action,
        entry.entityType,
        entry.entityId ?? '',
        entry.outcome ?? 'success',
        sanitizeMetadata(entry.metadata)
      )
      .run();
  } catch {
    // Audit logging should never crash request flow if called inside a failing error handler
  }
}
