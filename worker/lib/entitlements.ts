import type { D1Database } from '../types.ts';
import { generateId } from './crypto.ts';

export interface EntitlementCheckResult {
  allowed: boolean;
  planCode: string;
  planName: string;
  subscriptionStatus: string;
  limit: number | null;
  currentUsage: number;
  reason?: string;
}

export function currentPeriodYm(): string {
  const now = new Date();
  const y = now.getUTCFullYear();
  const m = String(now.getUTCMonth() + 1).padStart(2, '0');
  return `${y}-${m}`;
}

export async function checkClinicEntitlement(
  db: D1Database,
  clinicId: string,
  featureKey: string,
  currentCountOverride?: number
): Promise<EntitlementCheckResult> {
  const sub = await db
    .prepare(
      `SELECT ts.status, ts.plan_id, sp.code AS plan_code, sp.name AS plan_name
       FROM tenant_subscriptions ts
       JOIN subscription_plans sp ON sp.id = ts.plan_id
       WHERE ts.clinic_id = ?`
    )
    .bind(clinicId)
    .first<{ status: string; plan_id: string; plan_code: string; plan_name: string }>();

  if (!sub) {
    return {
      allowed: false,
      planCode: 'none',
      planName: 'Unassigned',
      subscriptionStatus: 'expired',
      limit: 0,
      currentUsage: 0,
      reason: 'No active subscription plan assigned to this clinic.',
    };
  }

  if (sub.status === 'cancelled' || sub.status === 'expired') {
    return {
      allowed: false,
      planCode: sub.plan_code,
      planName: sub.plan_name,
      subscriptionStatus: sub.status,
      limit: 0,
      currentUsage: 0,
      reason: `Subscription is ${sub.status}. Renew or upgrade to continue using this feature.`,
    };
  }

  const ent = await db
    .prepare(
      `SELECT limit_value, is_enabled FROM plan_entitlements WHERE plan_id = ? AND feature_key = ?`
    )
    .bind(sub.plan_id, featureKey)
    .first<{ limit_value: number | null; is_enabled: number }>();

  if (!ent || ent.is_enabled === 0) {
    return {
      allowed: false,
      planCode: sub.plan_code,
      planName: sub.plan_name,
      subscriptionStatus: sub.status,
      limit: 0,
      currentUsage: currentCountOverride ?? 0,
      reason: `Feature "${featureKey}" is not included in the ${sub.plan_name} plan. Upgrade your subscription to enable it.`,
    };
  }

  let currentUsage = currentCountOverride ?? 0;
  if (currentCountOverride === undefined && ent.limit_value !== null) {
    const usage = await db
      .prepare(
        `SELECT quantity FROM usage_records WHERE clinic_id = ? AND metric_key = ? AND period_ym = ?`
      )
      .bind(clinicId, featureKey, currentPeriodYm())
      .first<{ quantity: number }>();
    currentUsage = usage?.quantity ?? 0;
  }

  if (ent.limit_value !== null && currentUsage >= ent.limit_value) {
    return {
      allowed: false,
      planCode: sub.plan_code,
      planName: sub.plan_name,
      subscriptionStatus: sub.status,
      limit: ent.limit_value,
      currentUsage,
      reason: `Monthly/plan limit reached for "${featureKey}" (${currentUsage}/${ent.limit_value}) on ${sub.plan_name} plan.`,
    };
  }

  return {
    allowed: true,
    planCode: sub.plan_code,
    planName: sub.plan_name,
    subscriptionStatus: sub.status,
    limit: ent.limit_value,
    currentUsage,
  };
}

export async function incrementUsageMetric(
  db: D1Database,
  clinicId: string,
  metricKey: string,
  delta = 1
): Promise<void> {
  const ym = currentPeriodYm();
  const existing = await db
    .prepare(`SELECT id, quantity FROM usage_records WHERE clinic_id = ? AND metric_key = ? AND period_ym = ?`)
    .bind(clinicId, metricKey, ym)
    .first<{ id: string; quantity: number }>();

  if (existing) {
    await db
      .prepare(`UPDATE usage_records SET quantity = quantity + ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?`)
      .bind(delta, existing.id)
      .run();
  } else {
    await db
      .prepare(`INSERT INTO usage_records (id, clinic_id, metric_key, period_ym, quantity) VALUES (?, ?, ?, ?, ?)`)
      .bind(generateId('usg'), clinicId, metricKey, ym, delta)
      .run();
  }
}
