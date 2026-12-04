import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Inject,
  Injectable,
  Param,
  Patch,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import {
  type AuditEntry,
  auditQuery,
  createOverrideRequest,
  type EntitlementOverride,
  FEATURE_KEYS,
  PLATFORM_ROLES,
  type PlatformRole,
  type PlatformTenant,
  type PlatformTenantDetail,
  platformTenantQuery,
  suspendTenantRequest,
  updateSubscriptionRequest,
  uuid,
} from '@abos/contracts';
import {
  appendAudit,
  auditLogs,
  emitEvent,
  subscriptionPlans,
  tenantEntitlementOverrides,
  tenants,
  tenantSubscriptions,
  type Tx,
  users,
} from '@abos/database';
import { and, desc, eq, like, lt, sql } from 'drizzle-orm';
import type { z } from 'zod';
import { entitlementKind, usageFor } from '../billing/entitlements.js';
import { AppError } from '../common/errors.js';
import type { AppRequest } from '../common/request.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { type PlatformCtx, PlatformScope } from './platform-scope.js';

const iso = (d: Date | null) => (d ? d.toISOString() : null);

interface TenantRow extends Record<string, unknown> {
  id: string;
  name: string;
  slug: string;
  status: 'active' | 'suspended';
  country: string;
  created_at: string | Date;
  owner_name: string | null;
  owner_email: string | null;
  plan_code: string | null;
  plan_name: string | null;
  state: PlatformTenant['subscriptionState'];
  member_count: string;
}

const toPlatformTenant = (r: TenantRow): PlatformTenant => ({
  id: r.id,
  name: r.name,
  slug: r.slug,
  status: r.status,
  country: r.country,
  createdAt: new Date(r.created_at).toISOString(),
  owner: r.owner_name !== null ? { name: r.owner_name, email: r.owner_email ?? '' } : null,
  plan: r.plan_code !== null ? { code: r.plan_code, name: r.plan_name ?? r.plan_code } : null,
  subscriptionState: r.state,
  memberCount: Number(r.member_count),
});

function tenantQuery(where: ReturnType<typeof sql>, limit: number) {
  return sql<TenantRow>`
    select t.id, t.name, t.slug, t.status, t.country, t.created_at,
           u.name as owner_name, u.email as owner_email, p.code as plan_code, p.name as plan_name,
           app_subscription_state(t.id) as state,
           (select count(*) from memberships m2 where m2.tenant_id = t.id) as member_count
    from tenants t
    left join memberships m on m.tenant_id = t.id and m.is_owner
    left join users u on u.id = m.user_id
    left join tenant_subscriptions s on s.tenant_id = t.id
    left join subscription_plans p on p.id = s.plan_id
    where ${where}
    order by t.id desc
    limit ${limit}`;
}

/** Control plane: tenants, their subscriptions and overrides, and the platform audit log (spec §15). */
@Injectable()
export class PlatformTenantsService {
  constructor(@Inject(PlatformScope) private readonly scope: PlatformScope) {}

  me(req: AppRequest) {
    return this.scope.run(req, null, async (_tx, ctx) => ({
      role: ctx.role,
      permissions: [...(PLATFORM_ROLES[ctx.role as PlatformRole]?.permissions ?? [])],
    }));
  }

  list(req: AppRequest, query: z.infer<typeof platformTenantQuery>) {
    if (query.cursor !== undefined && !uuid.safeParse(query.cursor).success)
      throw new AppError('validation_failed');
    return this.scope.run(req, 'platform.tenants.read', async (tx) => {
      const pattern = query.q ? `%${query.q.replace(/[\\%_]/g, (c) => `\\${c}`)}%` : null;
      const where = sql.join(
        [
          sql`true`,
          pattern ? sql`(t.name ilike ${pattern} or t.slug ilike ${pattern})` : undefined,
          query.cursor ? sql`t.id < ${query.cursor}::uuid` : undefined,
        ].filter((x) => x !== undefined),
        sql` and `,
      );
      const rows = await tx.execute<TenantRow>(tenantQuery(where, query.limit + 1));
      const page = rows.slice(0, query.limit);
      return {
        items: page.map(toPlatformTenant),
        nextCursor: rows.length > query.limit ? (page.at(-1)?.id ?? null) : null,
      };
    });
  }

  detail(req: AppRequest, tenantId: string): Promise<PlatformTenantDetail> {
    return this.scope.run(req, 'platform.tenants.read', (tx) => this.loadDetail(tx, tenantId));
  }

  suspend(req: AppRequest, tenantId: string, input: z.infer<typeof suspendTenantRequest>) {
    return this.scope.run(req, 'platform.tenants.manage', async (tx, ctx) => {
      await this.setStatus(tx, ctx, tenantId, 'suspended', input.reason);
      return this.loadDetail(tx, tenantId);
    });
  }

  reactivate(req: AppRequest, tenantId: string) {
    return this.scope.run(req, 'platform.tenants.manage', async (tx, ctx) => {
      await this.setStatus(tx, ctx, tenantId, 'active', null);
      return this.loadDetail(tx, tenantId);
    });
  }

  updateSubscription(req: AppRequest, tenantId: string, input: z.infer<typeof updateSubscriptionRequest>) {
    return this.scope.run(req, 'platform.subscriptions.manage', async (tx, ctx) => {
      await this.assertTenant(tx, tenantId);
      const current = await tx
        .select({ sub: tenantSubscriptions, plan: subscriptionPlans })
        .from(tenantSubscriptions)
        .innerJoin(subscriptionPlans, eq(subscriptionPlans.id, tenantSubscriptions.planId))
        .where(eq(tenantSubscriptions.tenantId, tenantId));
      const before = current[0];
      if (!before) throw new AppError('not_found', 'This tenant has no subscription.');

      let toPlan = before.plan;
      if (input.planId && input.planId !== before.plan.id) {
        const p = await tx.select().from(subscriptionPlans).where(eq(subscriptionPlans.id, input.planId));
        if (!p[0] || p[0].status !== 'active')
          throw new AppError('validation_failed', 'That plan is not available.');
        toPlan = p[0];
      }
      const { note, ...fields } = input;
      const status = fields.status ?? before.sub.status;
      const changes: Partial<typeof tenantSubscriptions.$inferInsert> = {
        ...(fields.planId !== undefined && { planId: toPlan.id }),
        ...(fields.status !== undefined && { status: fields.status }),
        ...(fields.billingCycle !== undefined && { billingCycle: fields.billingCycle }),
        ...(fields.trialEndsAt !== undefined && {
          trialEndsAt: fields.trialEndsAt === null ? null : new Date(fields.trialEndsAt),
        }),
        ...(fields.currentPeriodEnd !== undefined && {
          currentPeriodEnd: fields.currentPeriodEnd === null ? null : new Date(fields.currentPeriodEnd),
        }),
        ...(fields.status !== undefined && {
          canceledAt: status === 'canceled' ? (before.sub.canceledAt ?? new Date()) : null,
        }),
      };
      await tx.update(tenantSubscriptions).set(changes).where(eq(tenantSubscriptions.tenantId, tenantId));

      const change =
        status === 'canceled' && before.sub.status !== 'canceled'
          ? 'canceled'
          : status === 'past_due' && before.sub.status !== 'past_due'
            ? 'past_due'
            : status === 'active' && before.sub.status !== 'active'
              ? 'activated'
              : toPlan.id !== before.plan.id
                ? toPlan.sortOrder > before.plan.sortOrder
                  ? 'upgraded'
                  : toPlan.sortOrder < before.plan.sortOrder
                    ? 'downgraded'
                    : 'plan_changed'
                : 'updated';
      await appendAudit(tx, {
        tenantId,
        actorUserId: ctx.userId,
        action: 'platform.subscription_changed',
        entityType: 'subscription',
        entityId: before.sub.id,
        metadata: {
          change,
          fields: Object.keys(fields),
          fromPlan: before.plan.code,
          toPlan: toPlan.code,
          note,
        },
        ip: ctx.ip,
      });
      await emitEvent(tx, tenantId, 'subscription.changed', {
        tenantId,
        change,
        fromPlanCode: before.plan.code,
        toPlanCode: toPlan.code,
        status,
      });
      return this.loadDetail(tx, tenantId);
    });
  }

  setOverride(req: AppRequest, tenantId: string, input: z.infer<typeof createOverrideRequest>) {
    return this.scope.run(req, 'platform.subscriptions.manage', async (tx, ctx) => {
      await this.assertTenant(tx, tenantId);
      const kind = entitlementKind(input.key);
      if (!kind) throw new AppError('validation_failed', 'Unknown feature or limit.');
      if (kind === 'feature' && (input.enabled === null || input.limitValue !== null))
        throw new AppError(
          'validation_failed',
          'A feature override sets enabled (true or false) and no limit.',
        );
      if (kind === 'limit' && input.enabled !== null)
        throw new AppError(
          'validation_failed',
          'A limit override sets limitValue (null for unlimited), not enabled.',
        );
      const values = {
        tenantId,
        key: input.key,
        enabled: input.enabled,
        limitValue: input.limitValue,
        expiresAt: input.expiresAt ? new Date(input.expiresAt) : null,
        note: input.note,
        createdBy: ctx.userId,
      };
      const rows = await tx
        .insert(tenantEntitlementOverrides)
        .values(values)
        .onConflictDoUpdate({
          target: [tenantEntitlementOverrides.tenantId, tenantEntitlementOverrides.key],
          set: { ...values, createdAt: sql`now()` },
        })
        .returning({ id: tenantEntitlementOverrides.id });
      await appendAudit(tx, {
        tenantId,
        actorUserId: ctx.userId,
        action: 'platform.entitlement_overridden',
        entityType: 'entitlement_override',
        entityId: rows[0]!.id,
        metadata: {
          key: input.key,
          enabled: input.enabled,
          limitValue: input.limitValue,
          expiresAt: input.expiresAt,
          note: input.note,
        },
        ip: ctx.ip,
      });
      return this.loadDetail(tx, tenantId);
    });
  }

  removeOverride(req: AppRequest, overrideId: string) {
    return this.scope.run(req, 'platform.subscriptions.manage', async (tx, ctx) => {
      const rows = await tx
        .delete(tenantEntitlementOverrides)
        .where(eq(tenantEntitlementOverrides.id, overrideId))
        .returning();
      const o = rows[0];
      if (!o) throw new AppError('not_found');
      await appendAudit(tx, {
        tenantId: o.tenantId,
        actorUserId: ctx.userId,
        action: 'platform.entitlement_override_removed',
        entityType: 'entitlement_override',
        entityId: o.id,
        metadata: { key: o.key },
        ip: ctx.ip,
      });
    });
  }

  audit(req: AppRequest, query: z.infer<typeof auditQuery>) {
    if (query.cursor !== undefined && !uuid.safeParse(query.cursor).success)
      throw new AppError('validation_failed');
    return this.scope.run(req, 'platform.audit.read', async (tx) => {
      const rows = await tx
        .select({ a: auditLogs, actorName: users.name, actorEmail: users.email, tenantName: tenants.name })
        .from(auditLogs)
        .leftJoin(users, eq(users.id, auditLogs.actorUserId))
        .leftJoin(tenants, eq(tenants.id, auditLogs.tenantId))
        .where(
          and(
            like(auditLogs.action, 'platform.%'),
            query.cursor ? lt(auditLogs.id, query.cursor) : undefined,
            query.entityType ? eq(auditLogs.entityType, query.entityType) : undefined,
          ),
        )
        .orderBy(desc(auditLogs.id))
        .limit(query.limit + 1);
      const page = rows.slice(0, query.limit);
      const items: AuditEntry[] = page.map((r) => ({
        id: r.a.id,
        action: r.a.action,
        entityType: r.a.entityType,
        entityId: r.a.entityId,
        actor:
          r.a.actorUserId && r.actorName !== null
            ? { id: r.a.actorUserId, name: r.actorName, email: r.actorEmail ?? '' }
            : null,
        metadata: {
          ...(r.a.metadata as Record<string, unknown>),
          tenantId: r.a.tenantId,
          tenantName: r.tenantName,
        },
        createdAt: r.a.createdAt.toISOString(),
      }));
      return { items, nextCursor: rows.length > query.limit ? (page.at(-1)?.a.id ?? null) : null };
    });
  }

  private async setStatus(
    tx: Tx,
    ctx: PlatformCtx,
    tenantId: string,
    status: 'active' | 'suspended',
    reason: string | null,
  ) {
    const rows = await tx
      .update(tenants)
      .set({ status })
      .where(eq(tenants.id, tenantId))
      .returning({ id: tenants.id });
    if (!rows[0]) throw new AppError('not_found');
    await appendAudit(tx, {
      tenantId,
      actorUserId: ctx.userId,
      action: status === 'suspended' ? 'platform.tenant_suspended' : 'platform.tenant_reactivated',
      entityType: 'tenant',
      entityId: tenantId,
      metadata: reason ? { reason } : {},
      ip: ctx.ip,
    });
    if (status === 'suspended')
      await emitEvent(tx, tenantId, 'tenant.suspended', { tenantId, reason: reason ?? '' });
    else await emitEvent(tx, tenantId, 'tenant.reactivated', { tenantId });
  }

  private async assertTenant(tx: Tx, tenantId: string) {
    const rows = await tx.select({ id: tenants.id }).from(tenants).where(eq(tenants.id, tenantId));
    if (!rows[0]) throw new AppError('not_found');
  }

  private async loadDetail(tx: Tx, tenantId: string): Promise<PlatformTenantDetail> {
    const rows = await tx.execute<TenantRow>(tenantQuery(sql`t.id = ${tenantId}::uuid`, 1));
    if (!rows[0]) throw new AppError('not_found');
    const sub = await tx.select().from(tenantSubscriptions).where(eq(tenantSubscriptions.tenantId, tenantId));
    const feats = await tx.execute<{ key: string; on: boolean }>(sql`
      select k as key, app_feature_enabled(${tenantId}::uuid, k) as on
      from unnest(${`{${FEATURE_KEYS.join(',')}}`}::text[]) as k order by k`);
    const overrides = await tx
      .select()
      .from(tenantEntitlementOverrides)
      .where(eq(tenantEntitlementOverrides.tenantId, tenantId))
      .orderBy(tenantEntitlementOverrides.key);
    const s = sub[0];
    return {
      tenant: toPlatformTenant(rows[0]),
      subscription: s
        ? {
            planId: s.planId,
            status: s.status as 'trialing',
            billingCycle: s.billingCycle as 'monthly',
            trialEndsAt: iso(s.trialEndsAt),
            currentPeriodEnd: iso(s.currentPeriodEnd),
            canceledAt: iso(s.canceledAt),
          }
        : null,
      features: feats.map((f) => ({ key: f.key, enabled: f.on })),
      usage: await usageFor(tx, tenantId),
      overrides: overrides.map((o): EntitlementOverride => ({
        id: o.id,
        key: o.key,
        enabled: o.enabled,
        limitValue: o.limitValue,
        expiresAt: iso(o.expiresAt),
        note: o.note,
        createdAt: o.createdAt.toISOString(),
      })),
    };
  }
}

@Controller('platform')
export class PlatformTenantsController {
  constructor(@Inject(PlatformTenantsService) private readonly svc: PlatformTenantsService) {}

  @Get('me')
  me(@Req() req: AppRequest) {
    return this.svc.me(req);
  }

  @Get('tenants')
  list(
    @Query(new ZodPipe(platformTenantQuery)) query: z.infer<typeof platformTenantQuery>,
    @Req() req: AppRequest,
  ) {
    return this.svc.list(req, query);
  }

  @Get('tenants/:id')
  detail(@Param('id', new ZodPipe(uuid)) id: string, @Req() req: AppRequest) {
    return this.svc.detail(req, id);
  }

  @HttpCode(200)
  @Post('tenants/:id/suspend')
  suspend(
    @Param('id', new ZodPipe(uuid)) id: string,
    @Body(new ZodPipe(suspendTenantRequest)) body: z.infer<typeof suspendTenantRequest>,
    @Req() req: AppRequest,
  ) {
    return this.svc.suspend(req, id, body);
  }

  @HttpCode(200)
  @Post('tenants/:id/reactivate')
  reactivate(@Param('id', new ZodPipe(uuid)) id: string, @Req() req: AppRequest) {
    return this.svc.reactivate(req, id);
  }

  @Patch('tenants/:id/subscription')
  updateSubscription(
    @Param('id', new ZodPipe(uuid)) id: string,
    @Body(new ZodPipe(updateSubscriptionRequest)) body: z.infer<typeof updateSubscriptionRequest>,
    @Req() req: AppRequest,
  ) {
    return this.svc.updateSubscription(req, id, body);
  }

  @HttpCode(200)
  @Post('tenants/:id/overrides')
  setOverride(
    @Param('id', new ZodPipe(uuid)) id: string,
    @Body(new ZodPipe(createOverrideRequest)) body: z.infer<typeof createOverrideRequest>,
    @Req() req: AppRequest,
  ) {
    return this.svc.setOverride(req, id, body);
  }

  @HttpCode(204)
  @Delete('overrides/:id')
  removeOverride(@Param('id', new ZodPipe(uuid)) id: string, @Req() req: AppRequest) {
    return this.svc.removeOverride(req, id);
  }

  @Get('audit-logs')
  audit(@Query(new ZodPipe(auditQuery)) query: z.infer<typeof auditQuery>, @Req() req: AppRequest) {
    return this.svc.audit(req, query);
  }
}
