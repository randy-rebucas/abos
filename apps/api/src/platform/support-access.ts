import { Body, Controller, Get, HttpCode, Inject, Injectable, Param, Post, Req } from '@nestjs/common';
import { createSupportAccessRequest, type SupportAccess, uuid } from '@abos/contracts';
import { appendAudit, emitEvent, supportAccessGrants, tenants, type Tx, users } from '@abos/database';
import { and, desc, eq, gt, isNull, or, sql } from 'drizzle-orm';
import type { z } from 'zod';
import { AppError } from '../common/errors.js';
import type { AppRequest } from '../common/request.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { PlatformScope } from './platform-scope.js';

/**
 * Support access (ADR-006): a support person opens one tenant read-only for at most four hours,
 * with a reason. The grant is written to the tenant's own audit log, so the business sees who
 * looked and why. Write routes refuse support access in TenantScope and in RLS.
 */
@Injectable()
export class SupportAccessService {
  constructor(@Inject(PlatformScope) private readonly scope: PlatformScope) {}

  grant(
    req: AppRequest,
    tenantId: string,
    input: z.infer<typeof createSupportAccessRequest>,
  ): Promise<SupportAccess> {
    return this.scope.run(req, 'platform.support.access', async (tx, ctx) => {
      const t = await tx.select({ id: tenants.id }).from(tenants).where(eq(tenants.id, tenantId));
      if (!t[0]) throw new AppError('not_found');
      const rows = await tx
        .insert(supportAccessGrants)
        .values({
          tenantId,
          staffUserId: ctx.userId,
          reason: input.reason,
          expiresAt: sql`now() + make_interval(mins => ${input.minutes})`,
        })
        .returning();
      const g = rows[0]!;
      await appendAudit(tx, {
        tenantId,
        actorUserId: ctx.userId,
        action: 'platform.support_access_granted',
        entityType: 'support_access',
        entityId: g.id,
        metadata: { reason: input.reason, minutes: input.minutes, expiresAt: g.expiresAt.toISOString() },
        ip: ctx.ip,
      });
      await emitEvent(tx, tenantId, 'support_access.granted', {
        tenantId,
        grantId: g.id,
        staffUserId: ctx.userId,
        expiresAt: g.expiresAt.toISOString(),
      });
      return (await this.load(tx, eq(supportAccessGrants.id, g.id)))[0]!;
    });
  }

  /** The caller's grants that are live or ended in the last day. */
  mine(req: AppRequest) {
    return this.scope.run(req, 'platform.support.access', async (tx, ctx) => ({
      items: await this.load(
        tx,
        and(
          eq(supportAccessGrants.staffUserId, ctx.userId),
          gt(supportAccessGrants.expiresAt, sql`now() - interval '1 day'`),
        ),
      ),
    }));
  }

  revoke(req: AppRequest, id: string) {
    return this.scope.run(req, null, async (tx, ctx) => {
      const rows = await tx
        .update(supportAccessGrants)
        .set({ revokedAt: sql`now()`, revokedBy: ctx.userId })
        .where(and(eq(supportAccessGrants.id, id), isNull(supportAccessGrants.revokedAt)))
        .returning();
      const g = rows[0];
      if (!g) throw new AppError('not_found');
      await appendAudit(tx, {
        tenantId: g.tenantId,
        actorUserId: ctx.userId,
        action: 'platform.support_access_revoked',
        entityType: 'support_access',
        entityId: g.id,
        ip: ctx.ip,
      });
    });
  }

  private async load(tx: Tx, where: ReturnType<typeof or>): Promise<SupportAccess[]> {
    const rows = await tx
      .select({
        g: supportAccessGrants,
        tenantName: tenants.name,
        staffName: users.name,
        staffEmail: users.email,
      })
      .from(supportAccessGrants)
      .innerJoin(tenants, eq(tenants.id, supportAccessGrants.tenantId))
      .innerJoin(users, eq(users.id, supportAccessGrants.staffUserId))
      .where(where)
      .orderBy(desc(supportAccessGrants.id))
      .limit(100);
    return rows.map((r) => ({
      id: r.g.id,
      tenantId: r.g.tenantId,
      tenantName: r.tenantName,
      staff: { id: r.g.staffUserId, name: r.staffName, email: r.staffEmail },
      reason: r.g.reason,
      expiresAt: r.g.expiresAt.toISOString(),
      revokedAt: r.g.revokedAt?.toISOString() ?? null,
      createdAt: r.g.createdAt.toISOString(),
    }));
  }
}

@Controller('platform')
export class SupportAccessController {
  constructor(@Inject(SupportAccessService) private readonly svc: SupportAccessService) {}

  @Post('tenants/:id/support-access')
  grant(
    @Param('id', new ZodPipe(uuid)) id: string,
    @Body(new ZodPipe(createSupportAccessRequest)) body: z.infer<typeof createSupportAccessRequest>,
    @Req() req: AppRequest,
  ) {
    return this.svc.grant(req, id, body);
  }

  @Get('support-access')
  mine(@Req() req: AppRequest) {
    return this.svc.mine(req);
  }

  @HttpCode(204)
  @Post('support-access/:id/revoke')
  revoke(@Param('id', new ZodPipe(uuid)) id: string, @Req() req: AppRequest) {
    return this.svc.revoke(req, id);
  }
}
