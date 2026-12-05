import {
  Body,
  Controller,
  Delete,
  Get,
  Inject,
  Injectable,
  Param,
  Patch,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import {
  createPriceListRequest,
  customerStatus,
  type PriceList,
  type PriceListDetail,
  setPriceListItemRequest,
  updatePriceListRequest,
  uuid,
} from '@abos/contracts';
import { appendAudit, type Tx } from '@abos/database';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { AppError } from '../common/errors.js';
import type { AppRequest } from '../common/request.js';
import { type TenantCtx, TenantScope } from '../common/tenant-scope.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { iso, WHOLESALE } from './common.js';

const READ = ['customers.read', 'price_lists.manage'] as const;
const listQuery = z.object({ status: customerStatus.optional() });

/** Quantities in thousandths, as the POS counts them. */
const milliOf = (q: string | number) => Math.round(Number(q) * 1000);

/**
 * Wholesale price lists (spec §2 B: wholesale pricing, volume-based discounts). A list holds prices
 * for variants, each with a minimum quantity, so a variant can have volume tiers. A customer on a
 * list pays the price of the highest tier their line reaches, instead of the branch price; no
 * promotion applies to such a line (ADR-024).
 */
@Injectable()
export class PriceListsService {
  constructor(@Inject(TenantScope) private readonly scope: TenantScope) {}

  list(req: AppRequest, q: z.infer<typeof listQuery>) {
    return this.scope.run(
      req,
      READ,
      async (tx, ctx) => {
        const rows = await tx.execute<ListRow>(sql`${listSelect}
          where l.tenant_id = ${ctx.tenantId}::uuid ${q.status ? sql`and l.status = ${q.status}` : sql``}
          order by l.name, l.id`);
        return { items: rows.map(toList) };
      },
      WHOLESALE,
    );
  }

  get(req: AppRequest, id: string): Promise<PriceListDetail> {
    return this.scope.run(req, READ, (tx, ctx) => this.load(tx, ctx, id), WHOLESALE);
  }

  create(req: AppRequest, input: z.infer<typeof createPriceListRequest>): Promise<PriceListDetail> {
    return this.scope.run(
      req,
      'price_lists.manage',
      async (tx, ctx) => {
        const rows = await tx.execute<{ id: string }>(sql`
          insert into price_lists (tenant_id, name, description) values (${ctx.tenantId}::uuid, ${input.name}, ${input.description})
          returning id`);
        await this.audit(tx, ctx, 'price_list.created', rows[0]!.id, { name: input.name });
        return this.load(tx, ctx, rows[0]!.id);
      },
      WHOLESALE,
    );
  }

  update(
    req: AppRequest,
    id: string,
    input: z.infer<typeof updatePriceListRequest>,
  ): Promise<PriceListDetail> {
    return this.scope.run(
      req,
      'price_lists.manage',
      async (tx, ctx) => {
        await this.load(tx, ctx, id);
        const cols: Record<string, string> = { name: 'name', description: 'description', status: 'status' };
        const sets = Object.entries(input)
          .filter(([k, v]) => v !== undefined && cols[k])
          .map(([k, v]) => sql`${sql.identifier(cols[k]!)} = ${v as string | null}`);
        await tx.execute(
          sql`update price_lists set ${sql.join(sets, sql`, `)} where tenant_id = ${ctx.tenantId}::uuid and id = ${id}::uuid`,
        );
        await this.audit(tx, ctx, 'price_list.updated', id, { fields: Object.keys(input) });
        return this.load(tx, ctx, id);
      },
      WHOLESALE,
    );
  }

  setItem(
    req: AppRequest,
    id: string,
    input: z.infer<typeof setPriceListItemRequest>,
  ): Promise<PriceListDetail> {
    return this.scope.run(
      req,
      'price_lists.manage',
      async (tx, ctx) => {
        await this.load(tx, ctx, id);
        const v = await tx.execute<{ id: string }>(
          sql`select id from product_variants where tenant_id = ${ctx.tenantId}::uuid and id = ${input.variantId}::uuid`,
        );
        if (!v[0]) throw new AppError('not_found', 'Product not found.');
        await tx.execute(sql`
          insert into price_list_items (tenant_id, price_list_id, variant_id, min_quantity, price)
          values (${ctx.tenantId}::uuid, ${id}::uuid, ${input.variantId}::uuid, ${input.minQuantity}::numeric, ${input.price})
          on conflict on constraint price_list_items_tier_key do update set price = excluded.price`);
        await this.audit(tx, ctx, 'price_list.item_set', id, {
          variantId: input.variantId,
          minQuantity: input.minQuantity,
          price: input.price,
        });
        return this.load(tx, ctx, id);
      },
      WHOLESALE,
    );
  }

  removeItem(req: AppRequest, id: string, itemId: string): Promise<PriceListDetail> {
    return this.scope.run(
      req,
      'price_lists.manage',
      async (tx, ctx) => {
        const rows = await tx.execute<{ id: string }>(sql`
          delete from price_list_items
          where tenant_id = ${ctx.tenantId}::uuid and price_list_id = ${id}::uuid and id = ${itemId}::uuid
          returning id`);
        if (!rows[0]) throw new AppError('not_found', 'That price is not on this list.');
        await this.audit(tx, ctx, 'price_list.item_removed', id, { itemId });
        return this.load(tx, ctx, id);
      },
      WHOLESALE,
    );
  }

  private async load(tx: Tx, ctx: TenantCtx, id: string): Promise<PriceListDetail> {
    const rows = await tx.execute<ListRow>(
      sql`${listSelect} where l.tenant_id = ${ctx.tenantId}::uuid and l.id = ${id}::uuid`,
    );
    if (!rows[0]) throw new AppError('not_found', 'Price list not found.');
    const items = await tx.execute<{
      id: string;
      variant_id: string;
      sku: string;
      product_name: string;
      variant_name: string | null;
      base_price: string;
      min_quantity: string;
      price: string;
    }>(sql`
      select i.id, i.variant_id, v.sku, p.name as product_name, v.name as variant_name, v.price as base_price,
             i.min_quantity, i.price
      from price_list_items i join product_variants v on v.id = i.variant_id join products p on p.id = v.product_id
      where i.tenant_id = ${ctx.tenantId}::uuid and i.price_list_id = ${id}::uuid
      order by p.name, v.sku, i.min_quantity`);
    return {
      ...toList(rows[0]),
      items: items.map((i) => ({
        id: i.id,
        variantId: i.variant_id,
        sku: i.sku,
        description: i.variant_name ? `${i.product_name} ${i.variant_name}` : i.product_name,
        basePrice: Number(i.base_price),
        minQuantity: Number(i.min_quantity),
        price: Number(i.price),
      })),
    };
  }

  private async audit(tx: Tx, ctx: TenantCtx, action: string, id: string, metadata: Record<string, unknown>) {
    await appendAudit(tx, {
      tenantId: ctx.tenantId,
      actorUserId: ctx.userId,
      action,
      entityType: 'price_list',
      entityId: id,
      metadata,
      ip: ctx.ip,
    });
  }
}

/**
 * The price-list tiers of the given variants on an active list, highest minimum quantity first.
 * Used by the POS to price a customer's lines.
 */
export async function priceListTiers(
  tx: Tx,
  ctx: TenantCtx,
  priceListId: string,
  variantIds: string[],
): Promise<Map<string, { minMilli: number; price: number }[]>> {
  const out = new Map<string, { minMilli: number; price: number }[]>();
  if (variantIds.length === 0) return out;
  const rows = await tx.execute<{ variant_id: string; min_quantity: string; price: string }>(sql`
    select i.variant_id, i.min_quantity, i.price
    from price_list_items i join price_lists l on l.id = i.price_list_id
    where i.tenant_id = ${ctx.tenantId}::uuid and i.price_list_id = ${priceListId}::uuid and l.status = 'active'
      and i.variant_id in (${sql.join(
        variantIds.map((v) => sql`${v}::uuid`),
        sql`, `,
      )})
    order by i.variant_id, i.min_quantity desc`);
  for (const r of rows) {
    const list = out.get(r.variant_id) ?? [];
    list.push({ minMilli: milliOf(r.min_quantity), price: Number(r.price) });
    out.set(r.variant_id, list);
  }
  return out;
}

/** The price of the highest tier a quantity reaches, if any. */
export function tierPrice(
  tiers: { minMilli: number; price: number }[] | undefined,
  milli: number,
): number | null {
  for (const t of tiers ?? []) if (milli >= t.minMilli) return t.price;
  return null;
}

interface ListRow extends Record<string, unknown> {
  id: string;
  name: string;
  description: string | null;
  status: PriceList['status'];
  item_count: string;
  customer_count: string;
  created_at: string;
  updated_at: string;
}

const listSelect = sql`
  select l.id, l.name, l.description, l.status, l.created_at, l.updated_at,
         (select count(*) from price_list_items i where i.price_list_id = l.id) as item_count,
         (select count(*) from customers c where c.price_list_id = l.id and c.status = 'active') as customer_count
  from price_lists l`;

function toList(r: ListRow): PriceList {
  return {
    id: r.id,
    name: r.name,
    description: r.description,
    status: r.status,
    itemCount: Number(r.item_count),
    customerCount: Number(r.customer_count),
    createdAt: iso(r.created_at)!,
    updatedAt: iso(r.updated_at)!,
  };
}

@Controller()
export class PriceListsController {
  constructor(@Inject(PriceListsService) private readonly svc: PriceListsService) {}

  @Get('price-lists')
  list(@Query(new ZodPipe(listQuery)) q: z.infer<typeof listQuery>, @Req() req: AppRequest) {
    return this.svc.list(req, q);
  }

  @Post('price-lists')
  create(
    @Body(new ZodPipe(createPriceListRequest)) body: z.infer<typeof createPriceListRequest>,
    @Req() req: AppRequest,
  ) {
    return this.svc.create(req, body);
  }

  @Get('price-lists/:id')
  get(@Param('id', new ZodPipe(uuid)) id: string, @Req() req: AppRequest) {
    return this.svc.get(req, id);
  }

  @Patch('price-lists/:id')
  update(
    @Param('id', new ZodPipe(uuid)) id: string,
    @Body(new ZodPipe(updatePriceListRequest)) body: z.infer<typeof updatePriceListRequest>,
    @Req() req: AppRequest,
  ) {
    return this.svc.update(req, id, body);
  }

  @Post('price-lists/:id/items')
  setItem(
    @Param('id', new ZodPipe(uuid)) id: string,
    @Body(new ZodPipe(setPriceListItemRequest)) body: z.infer<typeof setPriceListItemRequest>,
    @Req() req: AppRequest,
  ) {
    return this.svc.setItem(req, id, body);
  }

  @Delete('price-lists/:id/items/:itemId')
  removeItem(
    @Param('id', new ZodPipe(uuid)) id: string,
    @Param('itemId', new ZodPipe(uuid)) itemId: string,
    @Req() req: AppRequest,
  ) {
    return this.svc.removeItem(req, id, itemId);
  }
}
