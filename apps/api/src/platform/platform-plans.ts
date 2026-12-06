import { Body, Controller, Get, Inject, Injectable, Param, Patch, Post, Req } from '@nestjs/common';
import { createPlanRequest, LIMIT_KEYS, type Plan, updatePlanRequest, uuid } from '@abos/contracts';
import { appendAudit, planEntitlements, subscriptionPlans, type Tx } from '@abos/database';
import { eq } from 'drizzle-orm';
import type { z } from 'zod';
import { entitlementKind, loadPlans } from '../billing/entitlements.js';
import { AppError } from '../common/errors.js';
import type { AppRequest } from '../common/request.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { PlatformScope } from './platform-scope.js';

type EntitlementInput = z.infer<typeof createPlanRequest>['entitlements'][number];

/** Plans are data (open decision D-10): the control plane creates and edits them. */
@Injectable()
export class PlatformPlansService {
  constructor(@Inject(PlatformScope) private readonly scope: PlatformScope) {}

  list(req: AppRequest) {
    return this.scope.run(req, 'platform.tenants.read', async (tx) => ({ items: await loadPlans(tx) }));
  }

  create(req: AppRequest, input: z.infer<typeof createPlanRequest>): Promise<Plan> {
    return this.scope.run(req, 'platform.plans.manage', async (tx, ctx) => {
      const { entitlements, ...fields } = input;
      const rows = await tx.insert(subscriptionPlans).values(fields).returning({ id: subscriptionPlans.id });
      const id = rows[0]!.id;
      await this.replaceEntitlements(tx, id, entitlements);
      await appendAudit(tx, {
        tenantId: null,
        actorUserId: ctx.userId,
        action: 'platform.plan_created',
        entityType: 'plan',
        entityId: id,
        metadata: { code: input.code },
        ip: ctx.ip,
      });
      return this.one(tx, id);
    });
  }

  update(req: AppRequest, id: string, input: z.infer<typeof updatePlanRequest>): Promise<Plan> {
    return this.scope.run(req, 'platform.plans.manage', async (tx, ctx) => {
      const { entitlements, trialDefault, ...fields } = input;
      const existing = await tx.select().from(subscriptionPlans).where(eq(subscriptionPlans.id, id));
      const plan = existing[0];
      if (!plan) throw new AppError('not_found');
      if (plan.trialDefault && fields.status === 'archived')
        throw new AppError('validation_failed', 'Choose another trial plan before archiving this one.');
      if (trialDefault) {
        if ((fields.status ?? plan.status) !== 'active')
          throw new AppError('validation_failed', 'The trial plan must be active.');
        // A new business gets one branch, one warehouse and one member (the owner) at once. It starts
        // with no devices, so a trial plan without IoT (devices 0) is allowed.
        const limits = entitlements
          ? new Map(entitlements.map((e) => [e.key, e.limitValue]))
          : new Map(
              (await tx.select().from(planEntitlements).where(eq(planEntitlements.planId, id))).map((e) => [
                e.key,
                e.limitValue,
              ]),
            );
        for (const key of LIMIT_KEYS.filter((k) => k !== 'devices')) {
          const v = limits.get(key);
          if (v !== null && (v === undefined || v < 1))
            throw new AppError('validation_failed', `The trial plan must allow at least one of: ${key}.`);
        }
        await tx
          .update(subscriptionPlans)
          .set({ trialDefault: false })
          .where(eq(subscriptionPlans.trialDefault, true));
      }
      const set = { ...fields, ...(trialDefault && { trialDefault: true }) };
      if (Object.keys(set).length > 0)
        await tx.update(subscriptionPlans).set(set).where(eq(subscriptionPlans.id, id));
      if (entitlements) await this.replaceEntitlements(tx, id, entitlements);
      await appendAudit(tx, {
        tenantId: null,
        actorUserId: ctx.userId,
        action: 'platform.plan_updated',
        entityType: 'plan',
        entityId: id,
        metadata: { code: plan.code, fields: Object.keys(input) },
        ip: ctx.ip,
      });
      return this.one(tx, id);
    });
  }

  private async replaceEntitlements(tx: Tx, planId: string, list: EntitlementInput[]) {
    const seen = new Set<string>();
    for (const e of list) {
      const kind = entitlementKind(e.key);
      if (!kind) throw new AppError('validation_failed', `Unknown feature or limit: ${e.key}`);
      if (seen.has(e.key)) throw new AppError('validation_failed', `Listed twice: ${e.key}`);
      seen.add(e.key);
    }
    // Every limit is explicit (null is unlimited): a forgotten limit would otherwise be 0.
    const missing = LIMIT_KEYS.filter((k) => !seen.has(k));
    if (missing.length > 0)
      throw new AppError(
        'validation_failed',
        `Set every limit (null for unlimited). Missing: ${missing.join(', ')}`,
      );
    await tx.delete(planEntitlements).where(eq(planEntitlements.planId, planId));
    if (list.length > 0) {
      await tx.insert(planEntitlements).values(
        list.map((e) => ({
          planId,
          key: e.key,
          enabled: entitlementKind(e.key) === 'limit' ? true : e.enabled,
          limitValue: entitlementKind(e.key) === 'limit' ? e.limitValue : null,
        })),
      );
    }
  }

  private async one(tx: Tx, id: string): Promise<Plan> {
    return (await loadPlans(tx)).find((p) => p.id === id)!;
  }
}

@Controller('platform/plans')
export class PlatformPlansController {
  constructor(@Inject(PlatformPlansService) private readonly svc: PlatformPlansService) {}

  @Get()
  list(@Req() req: AppRequest) {
    return this.svc.list(req);
  }

  @Post()
  create(
    @Body(new ZodPipe(createPlanRequest)) body: z.infer<typeof createPlanRequest>,
    @Req() req: AppRequest,
  ) {
    return this.svc.create(req, body);
  }

  @Patch(':id')
  update(
    @Param('id', new ZodPipe(uuid)) id: string,
    @Body(new ZodPipe(updatePlanRequest)) body: z.infer<typeof updatePlanRequest>,
    @Req() req: AppRequest,
  ) {
    return this.svc.update(req, id, body);
  }
}
