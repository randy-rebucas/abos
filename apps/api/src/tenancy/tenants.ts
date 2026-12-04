import { Body, Controller, Get, Inject, Injectable, Param, Patch, Post, Req } from '@nestjs/common';
import {
  createTenantRequest,
  type Tenant,
  type TenantContext,
  updateTenantSettingsRequest,
  uuid,
} from '@abos/contracts';
import {
  appendAudit,
  branches,
  type Database,
  emitEvent,
  memberships,
  subscriptionPlans,
  supportAccessGrants,
  tenants,
  tenantSubscriptions,
  withUser,
} from '@abos/database';
import { and, asc, desc, eq, gt, isNull, sql } from 'drizzle-orm';
import { enabledFeatures } from '../billing/entitlements.js';
import type { z } from 'zod';
import { RateLimit } from '../common/decorators.js';
import { AppError } from '../common/errors.js';
import { type AppRequest, clientIp, requireAuth } from '../common/request.js';
import { TenantScope } from '../common/tenant-scope.js';
import { DB } from '../common/tokens.js';
import { ZodPipe } from '../common/zod.pipe.js';

export function toTenant(t: typeof tenants.$inferSelect): Tenant {
  return {
    id: t.id,
    name: t.name,
    slug: t.slug,
    status: t.status as Tenant['status'],
    country: t.country,
    baseCurrency: t.baseCurrency,
    timezone: t.timezone,
    createdAt: t.createdAt.toISOString(),
  };
}

@Injectable()
export class TenantsService {
  constructor(
    @Inject(DB) private readonly db: Database,
    @Inject(TenantScope) private readonly scope: TenantScope,
  ) {}

  async list(req: AppRequest) {
    const auth = requireAuth(req);
    const rows = await withUser(this.db, auth.userId, (tx) =>
      tx
        .select({ tenant: tenants, isOwner: memberships.isOwner })
        .from(memberships)
        .innerJoin(tenants, eq(tenants.id, memberships.tenantId))
        .where(and(eq(memberships.userId, auth.userId), eq(memberships.status, 'active')))
        .orderBy(asc(tenants.name)),
    );
    return { items: rows.map((r) => ({ ...toTenant(r.tenant), isOwner: r.isOwner })) };
  }

  async create(req: AppRequest, input: z.infer<typeof createTenantRequest>): Promise<Tenant> {
    const auth = requireAuth(req);
    return withUser(this.db, auth.userId, async (tx) => {
      const rows = await tx.execute<{ id: string }>(sql`
        select app_create_tenant(${input.name}, ${input.slug}, ${input.country}, ${input.baseCurrency},
          ${input.timezone}, ${input.branch.code}, ${input.branch.name}) as id`);
      const tenantId = rows[0]!.id;
      await tx.execute(sql`select set_config('app.tenant_id', ${tenantId}, true)`);
      await appendAudit(tx, {
        tenantId,
        actorUserId: auth.userId,
        action: 'tenant.created',
        entityType: 'tenant',
        entityId: tenantId,
        metadata: { slug: input.slug, country: input.country, baseCurrency: input.baseCurrency },
        ip: clientIp(req),
      });
      const sub = await tx
        .select({ planCode: subscriptionPlans.code, trialEndsAt: tenantSubscriptions.trialEndsAt })
        .from(tenantSubscriptions)
        .innerJoin(subscriptionPlans, eq(subscriptionPlans.id, tenantSubscriptions.planId))
        .where(eq(tenantSubscriptions.tenantId, tenantId));
      await emitEvent(tx, tenantId, 'subscription.trial_started', {
        tenantId,
        planCode: sub[0]!.planCode,
        trialEndsAt: sub[0]!.trialEndsAt!.toISOString(),
      });
      const t = await tx.select().from(tenants).where(eq(tenants.id, tenantId));
      return toTenant(t[0]!);
    });
  }

  context(req: AppRequest, tenantId: string): Promise<TenantContext> {
    return this.scope.run(
      req,
      null,
      async (tx, ctx) => {
        const t = await tx.select().from(tenants).where(eq(tenants.id, tenantId));
        const m = ctx.membershipId
          ? await tx.select().from(memberships).where(eq(memberships.id, ctx.membershipId))
          : [];
        const grant =
          ctx.access === 'support'
            ? await tx
                .select({ expiresAt: supportAccessGrants.expiresAt })
                .from(supportAccessGrants)
                .where(
                  and(
                    eq(supportAccessGrants.tenantId, tenantId),
                    eq(supportAccessGrants.staffUserId, ctx.userId),
                    isNull(supportAccessGrants.revokedAt),
                    gt(supportAccessGrants.expiresAt, sql`now()`),
                  ),
                )
                .orderBy(desc(supportAccessGrants.expiresAt))
                .limit(1)
            : [];
        const b = await tx
          .select({ id: branches.id, code: branches.code, name: branches.name })
          .from(branches)
          .where(eq(branches.status, 'active'))
          .orderBy(asc(branches.code));
        // Branch managers see every branch through branches.manage; the switcher shows only assigned ones.
        const visible = await tx.execute<{ id: string }>(
          sql`select id from branches where status = 'active' and app_branch_visible(id)`,
        );
        const visibleIds = new Set(visible.map((v) => v.id));
        return {
          tenant: toTenant(t[0]!),
          access: ctx.access,
          membership: m[0] ? { id: m[0].id, isOwner: ctx.isOwner, allBranches: m[0].allBranches } : null,
          supportAccessExpiresAt: grant[0]?.expiresAt.toISOString() ?? null,
          permissions: [...(await this.scope.permissions(tx))].sort(),
          features: await enabledFeatures(tx, tenantId),
          branches: b.filter((x) => visibleIds.has(x.id)),
        };
      },
      { tenantId },
    );
  }

  updateSettings(
    req: AppRequest,
    tenantId: string,
    input: z.infer<typeof updateTenantSettingsRequest>,
  ): Promise<Tenant> {
    return this.scope.run(
      req,
      'tenant.settings.manage',
      async (tx, ctx) => {
        const rows = await tx.update(tenants).set(input).where(eq(tenants.id, tenantId)).returning();
        if (!rows[0]) throw new AppError('not_found');
        await appendAudit(tx, {
          tenantId,
          actorUserId: ctx.userId,
          action: 'tenant.settings_updated',
          entityType: 'tenant',
          entityId: tenantId,
          metadata: { fields: Object.keys(input) },
          ip: ctx.ip,
        });
        return toTenant(rows[0]);
      },
      { tenantId },
    );
  }
}

@Controller('tenants')
export class TenantsController {
  constructor(@Inject(TenantsService) private readonly tenants: TenantsService) {}

  @Get()
  list(@Req() req: AppRequest) {
    return this.tenants.list(req);
  }

  @RateLimit({ name: 'create-tenant', limit: 10, windowSeconds: 3600, by: 'user' })
  @Post()
  create(
    @Body(new ZodPipe(createTenantRequest)) body: z.infer<typeof createTenantRequest>,
    @Req() req: AppRequest,
  ) {
    return this.tenants.create(req, body);
  }

  @Get(':id')
  context(@Param('id', new ZodPipe(uuid)) id: string, @Req() req: AppRequest) {
    return this.tenants.context(req, id);
  }

  @Patch(':id/settings')
  updateSettings(
    @Param('id', new ZodPipe(uuid)) id: string,
    @Body(new ZodPipe(updateTenantSettingsRequest)) body: z.infer<typeof updateTenantSettingsRequest>,
    @Req() req: AppRequest,
  ) {
    return this.tenants.updateSettings(req, id, body);
  }
}
