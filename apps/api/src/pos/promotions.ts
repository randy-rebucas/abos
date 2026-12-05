import { Body, Controller, Get, Inject, Injectable, Param, Patch, Post, Req } from '@nestjs/common';
import { type Promotion, promotionRequest, uuid } from '@abos/contracts';
import { appendAudit, type Tx } from '@abos/database';
import { sql } from 'drizzle-orm';
import type { z } from 'zod';
import { AppError } from '../common/errors.js';
import type { AppRequest } from '../common/request.js';
import { type TenantCtx, TenantScope } from '../common/tenant-scope.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { qtyText, toMilli } from '../inventory/ledger.js';
import { iso, POS } from './common.js';
import type { PromotionCandidate } from './pricing.js';

type PromotionInput = z.infer<typeof promotionRequest>;

/**
 * Promotions (spec §3.1 discounts and promotions; §1 volume-based discounts): percent or amount
 * off each unit, for everything, a category, a product or a variant, optionally from a minimum
 * quantity, between dates and at one branch. The POS applies the best one per line.
 */
@Injectable()
export class PromotionsService {
  constructor(@Inject(TenantScope) private readonly scope: TenantScope) {}

  list(req: AppRequest): Promise<{ items: Promotion[] }> {
    return this.scope.run(
      req,
      null,
      async (tx, ctx) => {
        const rows = await tx.execute<Row>(sql`${select}
          where pr.tenant_id = ${ctx.tenantId}::uuid order by pr.status, pr.id desc`);
        return { items: rows.map(toPromotion) };
      },
      POS,
    );
  }

  create(req: AppRequest, input: PromotionInput): Promise<Promotion> {
    return this.scope.run(
      req,
      'pos.manage',
      async (tx, ctx) => {
        await this.checkTarget(tx, ctx, input);
        const rows = await tx.execute<{ id: string }>(sql`
          insert into promotions (tenant_id, name, kind, value, scope, target_id, min_quantity, starts_on, ends_on,
            branch_id, status)
          values (${ctx.tenantId}::uuid, ${input.name}, ${input.kind}, ${input.value}, ${input.scope},
            ${input.targetId}::uuid, ${qtyText(toMilli(input.minQuantity))}::numeric, ${input.startsOn}::date,
            ${input.endsOn}::date, ${input.branchId}::uuid, ${input.status})
          returning id`);
        const id = rows[0]!.id;
        await this.audit(tx, ctx, 'pos.promotion_created', id, input);
        return this.load(tx, ctx, id);
      },
      POS,
    );
  }

  update(req: AppRequest, id: string, input: PromotionInput): Promise<Promotion> {
    return this.scope.run(
      req,
      'pos.manage',
      async (tx, ctx) => {
        await this.load(tx, ctx, id);
        await this.checkTarget(tx, ctx, input);
        await tx.execute(sql`
          update promotions set name = ${input.name}, kind = ${input.kind}, value = ${input.value},
            scope = ${input.scope}, target_id = ${input.targetId}::uuid,
            min_quantity = ${qtyText(toMilli(input.minQuantity))}::numeric, starts_on = ${input.startsOn}::date,
            ends_on = ${input.endsOn}::date, branch_id = ${input.branchId}::uuid, status = ${input.status}
          where tenant_id = ${ctx.tenantId}::uuid and id = ${id}::uuid`);
        await this.audit(tx, ctx, 'pos.promotion_updated', id, input);
        return this.load(tx, ctx, id);
      },
      POS,
    );
  }

  private async audit(tx: Tx, ctx: TenantCtx, action: string, id: string, input: PromotionInput) {
    await appendAudit(tx, {
      tenantId: ctx.tenantId,
      actorUserId: ctx.userId,
      action,
      entityType: 'promotion',
      entityId: id,
      metadata: { kind: input.kind, value: input.value, scope: input.scope, status: input.status },
      ip: ctx.ip,
    });
  }

  private async checkTarget(tx: Tx, ctx: TenantCtx, input: PromotionInput) {
    const table =
      input.scope === 'category'
        ? sql`product_categories`
        : input.scope === 'product'
          ? sql`products`
          : input.scope === 'variant'
            ? sql`product_variants`
            : null;
    if (table && input.targetId) {
      const rows = await tx.execute(
        sql`select 1 from ${table} where tenant_id = ${ctx.tenantId}::uuid and id = ${input.targetId}::uuid`,
      );
      if (rows.length === 0) throw new AppError('not_found', 'The promotion target was not found.');
    }
    if (input.branchId) {
      const rows = await tx.execute(
        sql`select 1 from branches where tenant_id = ${ctx.tenantId}::uuid and id = ${input.branchId}::uuid`,
      );
      if (rows.length === 0) throw new AppError('not_found', 'Branch not found.');
    }
  }

  private async load(tx: Tx, ctx: TenantCtx, id: string): Promise<Promotion> {
    const rows = await tx.execute<Row>(sql`${select}
      where pr.tenant_id = ${ctx.tenantId}::uuid and pr.id = ${id}::uuid`);
    if (!rows[0]) throw new AppError('not_found');
    return toPromotion(rows[0]);
  }
}

/**
 * Active promotions that can apply to each variant at a branch on a date, keyed by variant id.
 * Used by pricing; the best discount per line wins.
 */
export async function promotionsFor(
  tx: Tx,
  ctx: TenantCtx,
  variantIds: readonly string[],
  branchId: string,
  date: string,
): Promise<Map<string, PromotionCandidate[]>> {
  const map = new Map<string, PromotionCandidate[]>();
  if (variantIds.length === 0) return map;
  const rows = await tx.execute<{
    variant_id: string;
    id: string;
    name: string;
    kind: 'percent' | 'amount';
    value: string;
    min_quantity: string;
  }>(sql`
    select v.id as variant_id, pr.id, pr.name, pr.kind, pr.value, pr.min_quantity
    from product_variants v
    join products p on p.id = v.product_id
    join promotions pr on pr.tenant_id = v.tenant_id and pr.status = 'active'
      and (pr.branch_id is null or pr.branch_id = ${branchId}::uuid)
      and (pr.starts_on is null or pr.starts_on <= ${date}::date)
      and (pr.ends_on is null or pr.ends_on >= ${date}::date)
      and (pr.scope = 'all'
        or (pr.scope = 'category' and pr.target_id = p.category_id)
        or (pr.scope = 'product' and pr.target_id = p.id)
        or (pr.scope = 'variant' and pr.target_id = v.id))
    where v.tenant_id = ${ctx.tenantId}::uuid and v.id in (${sql.join(
      variantIds.map((i) => sql`${i}::uuid`),
      sql`, `,
    )})`);
  for (const r of rows) {
    const list = map.get(r.variant_id) ?? [];
    list.push({
      id: r.id,
      name: r.name,
      kind: r.kind,
      value: Number(r.value),
      minMilli: toMilli(r.min_quantity),
    });
    map.set(r.variant_id, list);
  }
  return map;
}

interface Row extends Record<string, unknown> {
  id: string;
  name: string;
  kind: Promotion['kind'];
  value: string;
  scope: Promotion['scope'];
  target_id: string | null;
  target_name: string | null;
  min_quantity: string;
  starts_on: string | null;
  ends_on: string | null;
  branch_id: string | null;
  status: Promotion['status'];
  created_at: string;
}

const select = sql`
  select pr.id, pr.name, pr.kind, pr.value, pr.scope, pr.target_id, pr.min_quantity,
         pr.starts_on::text as starts_on, pr.ends_on::text as ends_on, pr.branch_id, pr.status, pr.created_at,
         case pr.scope
           when 'category' then (select c.name from product_categories c where c.id = pr.target_id)
           when 'product' then (select p.name from products p where p.id = pr.target_id)
           when 'variant' then (select v.sku from product_variants v where v.id = pr.target_id)
         end as target_name
  from promotions pr`;

function toPromotion(r: Row): Promotion {
  return {
    id: r.id,
    name: r.name,
    kind: r.kind,
    value: Number(r.value),
    scope: r.scope,
    targetId: r.target_id,
    targetName: r.target_name,
    minQuantity: Number(r.min_quantity),
    startsOn: r.starts_on,
    endsOn: r.ends_on,
    branchId: r.branch_id,
    status: r.status,
    createdAt: iso(r.created_at)!,
  };
}

@Controller('pos/promotions')
export class PromotionsController {
  constructor(@Inject(PromotionsService) private readonly svc: PromotionsService) {}

  @Get()
  list(@Req() req: AppRequest) {
    return this.svc.list(req);
  }

  @Post()
  create(@Body(new ZodPipe(promotionRequest)) body: PromotionInput, @Req() req: AppRequest) {
    return this.svc.create(req, body);
  }

  @Patch(':id')
  update(
    @Param('id', new ZodPipe(uuid)) id: string,
    @Body(new ZodPipe(promotionRequest)) body: PromotionInput,
    @Req() req: AppRequest,
  ) {
    return this.svc.update(req, id, body);
  }
}

/** Promotions a till at the branch may apply on the date, for the offline pack. */
export async function activePromotions(
  tx: Tx,
  ctx: TenantCtx,
  branchId: string,
  date: string,
): Promise<Promotion[]> {
  const rows = await tx.execute<Row>(sql`${select}
    where pr.tenant_id = ${ctx.tenantId}::uuid and pr.status = 'active'
      and (pr.branch_id is null or pr.branch_id = ${branchId}::uuid)
      and (pr.ends_on is null or pr.ends_on >= ${date}::date)
    order by pr.id`);
  return rows.map(toPromotion);
}
