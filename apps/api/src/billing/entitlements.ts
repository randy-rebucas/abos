import { Controller, Get, Inject, Injectable, Req } from '@nestjs/common';
import {
  FEATURES,
  isFeature,
  LIMITS,
  type Plan,
  type SubscriptionState,
  type SubscriptionView,
  type UsageLine,
} from '@abos/contracts';
import {
  type Database,
  planEntitlements,
  subscriptionPlans,
  tenantSubscriptions,
  type Tx,
  withUser,
} from '@abos/database';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import { type AppRequest, requireAuth } from '../common/request.js';
import { TenantScope } from '../common/tenant-scope.js';
import { DB } from '../common/tokens.js';

const iso = (d: Date | null) => (d ? d.toISOString() : null);

/**
 * Entitlements (ADR-019): what a tenant's plan, subscription state and overrides allow right now.
 * The same SQL functions back TenantScope's feature check and the limit triggers, so the answer
 * shown to people is the answer the API enforces.
 */
export async function enabledFeatures(tx: Tx, tenantId: string): Promise<string[]> {
  const rows = await tx.execute<{ key: string }>(sql`
    select key from entitlement_keys where kind = 'feature' and app_feature_enabled(${tenantId}::uuid, key)
    order by key`);
  return rows.map((r) => r.key);
}

export async function usageFor(tx: Tx, tenantId: string): Promise<UsageLine[]> {
  const rows = await tx.execute<{ key: string; name: string; used: string; lim: string | null }>(sql`
    select key, name, app_usage(${tenantId}::uuid, key) as used, app_tenant_limit(${tenantId}::uuid, key) as lim
    from entitlement_keys where kind = 'limit' order by key`);
  return rows.map((r) => ({
    key: r.key,
    name: r.name,
    used: Number(r.used),
    limit: r.lim === null ? null : Number(r.lim),
  }));
}

export async function subscriptionState(tx: Tx, tenantId: string): Promise<SubscriptionState> {
  const rows = await tx.execute<{ s: SubscriptionState }>(
    sql`select app_subscription_state(${tenantId}::uuid) as s`,
  );
  return rows[0]!.s;
}

export async function loadPlans(tx: Tx, where?: 'public'): Promise<Plan[]> {
  const plans = await tx
    .select()
    .from(subscriptionPlans)
    .where(
      where === 'public'
        ? and(eq(subscriptionPlans.isPublic, true), eq(subscriptionPlans.status, 'active'))
        : undefined,
    )
    .orderBy(asc(subscriptionPlans.sortOrder), asc(subscriptionPlans.code));
  if (plans.length === 0) return [];
  const ents = await tx
    .select()
    .from(planEntitlements)
    .where(
      inArray(
        planEntitlements.planId,
        plans.map((p) => p.id),
      ),
    );
  return plans.map((p) => ({
    id: p.id,
    code: p.code,
    name: p.name,
    description: p.description,
    monthlyPrice: p.monthlyPrice,
    annualPrice: p.annualPrice,
    currency: p.currency,
    trialDays: p.trialDays,
    trialDefault: p.trialDefault,
    isPublic: p.isPublic,
    status: p.status as Plan['status'],
    sortOrder: p.sortOrder,
    entitlements: ents
      .filter((e) => e.planId === p.id)
      .map((e) => ({ key: e.key, enabled: e.enabled, limitValue: e.limitValue }))
      .sort((a, b) => a.key.localeCompare(b.key)),
  }));
}

@Injectable()
export class BillingService {
  constructor(
    @Inject(DB) private readonly db: Database,
    @Inject(TenantScope) private readonly scope: TenantScope,
  ) {}

  subscription(req: AppRequest): Promise<SubscriptionView> {
    return this.scope.run(req, 'billing.read', async (tx, ctx) => {
      const rows = await tx
        .select({ sub: tenantSubscriptions, plan: subscriptionPlans })
        .from(tenantSubscriptions)
        .innerJoin(subscriptionPlans, eq(subscriptionPlans.id, tenantSubscriptions.planId))
        .where(eq(tenantSubscriptions.tenantId, ctx.tenantId));
      const row = rows[0];
      const enabled = new Set(await enabledFeatures(tx, ctx.tenantId));
      return {
        plan: row ? { id: row.plan.id, code: row.plan.code, name: row.plan.name } : null,
        status: (row?.sub.status ?? null) as SubscriptionView['status'],
        state: await subscriptionState(tx, ctx.tenantId),
        billingCycle: (row?.sub.billingCycle ?? null) as SubscriptionView['billingCycle'],
        trialEndsAt: iso(row?.sub.trialEndsAt ?? null),
        currentPeriodEnd: iso(row?.sub.currentPeriodEnd ?? null),
        features: Object.entries(FEATURES).map(([key, f]) => ({
          key,
          name: f.name,
          enabled: enabled.has(key),
        })),
        usage: await usageFor(tx, ctx.tenantId),
      };
    });
  }

  /** Plans a business can choose from, for comparison. */
  async plans(req: AppRequest) {
    const auth = requireAuth(req);
    return { items: await withUser(this.db, auth.userId, (tx) => loadPlans(tx, 'public')) };
  }
}

/** Keeps the feature and limit registries honest: a plan row may only name known keys. */
export function entitlementKind(key: string): 'feature' | 'limit' | null {
  if (isFeature(key)) return 'feature';
  return Object.hasOwn(LIMITS, key) ? 'limit' : null;
}

@Controller()
export class BillingController {
  constructor(@Inject(BillingService) private readonly billing: BillingService) {}

  @Get('subscription')
  subscription(@Req() req: AppRequest) {
    return this.billing.subscription(req);
  }

  @Get('plans')
  plans(@Req() req: AppRequest) {
    return this.billing.plans(req);
  }
}
