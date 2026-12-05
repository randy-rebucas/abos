import {
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  Injectable,
  Param,
  Post,
  Put,
  Query,
  Req,
} from '@nestjs/common';
import {
  cursorQuery,
  formatDocNo,
  type LoyaltyAccount,
  loyaltyAdjustmentRequest,
  type LoyaltySettings,
  updateLoyaltySettingsRequest,
  uuid,
} from '@abos/contracts';
import { appendAudit, emitEvent, type Tx } from '@abos/database';
import { sql } from 'drizzle-orm';
import type { z } from 'zod';
import { RequireIdempotency } from '../common/decorators.js';
import type { AppRequest } from '../common/request.js';
import { type TenantCtx, TenantScope } from '../common/tenant-scope.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { postLoyaltyTransaction } from '../finance/posting.js';
import { CRM, iso, loadCustomerRow, loadLoyalty, postPoints } from './common.js';

/**
 * Loyalty points (spec §3.1, §3.8; ADR-024). The shop sets how much is spent per point earned, what
 * a point is worth when redeemed, and optionally how many months points last. Points are earned and
 * redeemed at the POS; this service holds the rules, each customer's history and manual adjustments.
 */
@Injectable()
export class LoyaltyService {
  constructor(@Inject(TenantScope) private readonly scope: TenantScope) {}

  settings(req: AppRequest): Promise<LoyaltySettings> {
    return this.scope.run(req, null, (tx, ctx) => loadLoyalty(tx, ctx), CRM);
  }

  updateSettings(
    req: AppRequest,
    input: z.infer<typeof updateLoyaltySettingsRequest>,
  ): Promise<LoyaltySettings> {
    return this.scope.run(
      req,
      'loyalty.manage',
      async (tx, ctx) => {
        const before = await loadLoyalty(tx, ctx);
        await tx.execute(sql`
          insert into loyalty_settings (tenant_id, enabled, earn_amount, point_value, expiry_months, min_redeem_points)
          values (${ctx.tenantId}::uuid, ${input.enabled}, ${input.earnAmount}, ${input.pointValue},
                  ${input.expiryMonths}, ${input.minRedeemPoints})
          on conflict (tenant_id) do update set enabled = excluded.enabled, earn_amount = excluded.earn_amount,
            point_value = excluded.point_value, expiry_months = excluded.expiry_months,
            min_redeem_points = excluded.min_redeem_points`);
        await appendAudit(tx, {
          tenantId: ctx.tenantId,
          actorUserId: ctx.userId,
          action: 'loyalty.settings_updated',
          entityType: 'tenant',
          entityId: ctx.tenantId,
          metadata: { from: before, to: input },
          ip: ctx.ip,
        });
        return loadLoyalty(tx, ctx);
      },
      CRM,
    );
  }

  account(req: AppRequest, customerId: string, q: z.infer<typeof cursorQuery>): Promise<LoyaltyAccount> {
    return this.scope.run(req, 'customers.read', (tx, ctx) => this.load(tx, ctx, customerId, q), CRM);
  }

  adjust(
    req: AppRequest,
    customerId: string,
    input: z.infer<typeof loyaltyAdjustmentRequest>,
  ): Promise<LoyaltyAccount> {
    return this.scope.run(
      req,
      'loyalty.manage',
      async (tx, ctx) => {
        await loadCustomerRow(tx, ctx, customerId);
        await this.adjustIn(tx, ctx, customerId, 'adjustment', input.points, input.reason);
        return this.load(tx, ctx, customerId, { limit: 50 });
      },
      CRM,
    );
  }

  /** A manual or opening posting, audited (also used by the customer import). */
  async adjustIn(
    tx: Tx,
    ctx: TenantCtx,
    customerId: string,
    kind: 'adjustment' | 'opening',
    points: number,
    reason: string,
  ) {
    const posted = await postPoints(tx, { customerId, kind, points, reason });
    await postLoyaltyTransaction(tx, ctx, posted.id);
    await appendAudit(tx, {
      tenantId: ctx.tenantId,
      actorUserId: ctx.userId,
      action: 'loyalty.points_adjusted',
      entityType: 'customer',
      entityId: customerId,
      metadata: { kind, points, reason, balance: posted.balance },
      ip: ctx.ip,
    });
    await emitEvent(tx, ctx.tenantId, 'loyalty.points_adjusted', { customerId, kind, points });
  }

  private async load(
    tx: Tx,
    ctx: TenantCtx,
    customerId: string,
    q: { cursor?: string; limit: number },
  ): Promise<LoyaltyAccount> {
    const c = await loadCustomerRow(tx, ctx, customerId);
    const settings = await loadLoyalty(tx, ctx);
    // Points expiring within 30 days: those earned before then, less everything taken out and what
    // is already past due (debits use up the oldest points first).
    const soon = await tx.execute<{ n: string }>(sql`
      select greatest(0, least(
        coalesce((select sum(points) from loyalty_transactions where tenant_id = ${ctx.tenantId}::uuid and customer_id = ${customerId}::uuid
                  and points > 0 and expires_at <= now() + interval '30 days'), 0)
        - coalesce((select -sum(points) from loyalty_transactions where tenant_id = ${ctx.tenantId}::uuid and customer_id = ${customerId}::uuid
                    and points < 0), 0)
        - app_loyalty_due(${customerId}::uuid),
        ${Number(c.points)})) as n`);
    const rows = await tx.execute<{
      id: string;
      kind: LoyaltyAccount['items'][number]['kind'];
      points: string;
      sale_id: string | null;
      invoice_no: string | null;
      return_id: string | null;
      reason: string | null;
      expires_at: string | null;
      created_at: string;
      created_by_name: string | null;
    }>(sql`
      select t.id, t.kind, t.points, t.sale_id, s.invoice_no, t.return_id, t.reason, t.expires_at, t.created_at,
             u.name as created_by_name
      from loyalty_transactions t
      left join sales s on s.id = t.sale_id
      left join users u on u.id = t.created_by
      where t.tenant_id = ${ctx.tenantId}::uuid and t.customer_id = ${customerId}::uuid
        ${q.cursor ? sql`and t.id < ${q.cursor}::uuid` : sql``}
      order by t.id desc limit ${q.limit + 1}`);
    const page = rows.slice(0, q.limit);
    const points = Number(c.points);
    return {
      customerId,
      points,
      expiringSoon: Number(soon[0]!.n),
      value: points * settings.pointValue,
      items: page.map((r) => ({
        id: r.id,
        kind: r.kind,
        points: Number(r.points),
        saleId: r.sale_id,
        invoiceNumber: r.invoice_no ? formatDocNo(Number(r.invoice_no)) : null,
        returnId: r.return_id,
        reason: r.reason,
        expiresAt: iso(r.expires_at),
        createdAt: iso(r.created_at)!,
        createdByName: r.created_by_name,
      })),
      nextCursor: rows.length > q.limit ? (page.at(-1)?.id ?? null) : null,
    };
  }
}

@Controller()
export class LoyaltyController {
  constructor(@Inject(LoyaltyService) private readonly svc: LoyaltyService) {}

  @Get('loyalty/settings')
  settings(@Req() req: AppRequest) {
    return this.svc.settings(req);
  }

  @Put('loyalty/settings')
  update(
    @Body(new ZodPipe(updateLoyaltySettingsRequest)) body: z.infer<typeof updateLoyaltySettingsRequest>,
    @Req() req: AppRequest,
  ) {
    return this.svc.updateSettings(req, body);
  }

  @Get('customers/:id/loyalty')
  account(
    @Param('id', new ZodPipe(uuid)) id: string,
    @Query(new ZodPipe(cursorQuery)) q: z.infer<typeof cursorQuery>,
    @Req() req: AppRequest,
  ) {
    return this.svc.account(req, id, q);
  }

  @Post('customers/:id/loyalty/adjustments')
  @HttpCode(200)
  @RequireIdempotency()
  adjust(
    @Param('id', new ZodPipe(uuid)) id: string,
    @Body(new ZodPipe(loyaltyAdjustmentRequest)) body: z.infer<typeof loyaltyAdjustmentRequest>,
    @Req() req: AppRequest,
  ) {
    return this.svc.adjust(req, id, body);
  }
}
