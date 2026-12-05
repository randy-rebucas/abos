import { Body, Controller, Get, HttpCode, Inject, Injectable, Param, Post, Query, Req } from '@nestjs/common';
import {
  lotQuery,
  type LotStock,
  type Movement,
  movementQuery,
  type ProductStock,
  reorderQuery,
  type ReorderSuggestion,
  setReorderLevelRequest,
  type StockLevel,
  stockQuery,
  uuid,
  type Valuation,
  valuationQuery,
} from '@abos/contracts';
import { appendAudit } from '@abos/database';
import { sql } from 'drizzle-orm';
import type { z } from 'zod';
import { AppError } from '../common/errors.js';
import type { AppRequest } from '../common/request.js';
import { TenantScope } from '../common/tenant-scope.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { fromMilli, idCursor, LedgerService, num, qtyText, toMilli } from './ledger.js';

const INVENTORY = { feature: 'inventory' } as const;

function encode(parts: string[]) {
  return Buffer.from(JSON.stringify(parts)).toString('base64url');
}
function decode(cursor: string, n: number): string[] {
  try {
    const v = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as unknown;
    if (Array.isArray(v) && v.length === n && v.every((x) => typeof x === 'string')) return v as string[];
  } catch {
    // fall through
  }
  throw new AppError('validation_failed', 'Invalid cursor.');
}

const likeOf = (q: string) => `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

/**
 * Reading stock (spec §3.2): levels per variant and warehouse, lots and expiry, valuation at
 * weighted average cost, the movement ledger, and reorder levels with purchase suggestions. Members
 * see only warehouses of branches visible to them (RLS on warehouses).
 */
@Injectable()
export class StockService {
  constructor(
    @Inject(TenantScope) private readonly scope: TenantScope,
    @Inject(LedgerService) private readonly ledger: LedgerService,
  ) {}

  levels(req: AppRequest, query: z.infer<typeof stockQuery>) {
    const after = query.cursor ? decode(query.cursor, 3) : null;
    return this.scope.run(
      req,
      'inventory.read',
      async (tx, ctx) => {
        const conds = [
          sql`v.tenant_id = ${ctx.tenantId}::uuid`,
          sql`p.kind = 'product'`,
          sql`w.status = 'active'`,
          // Without a warehouse filter, list only variant × warehouse pairs that have a balance row.
          query.warehouseId
            ? sql`w.id = ${query.warehouseId}::uuid and v.status = 'active'`
            : sql`b.variant_id is not null`,
          query.categoryId ? sql`p.category_id = ${query.categoryId}::uuid` : null,
          query.q
            ? sql`(p.name ilike ${likeOf(query.q)} or v.sku ilike ${likeOf(query.q)} or v.name ilike ${likeOf(query.q)})`
            : null,
          query.state === 'low'
            ? sql`b.reorder_level is not null and coalesce(b.on_hand, 0) <= b.reorder_level`
            : null,
          query.state === 'out' ? sql`coalesce(b.on_hand, 0) = 0` : null,
          query.state === 'in_stock' ? sql`b.on_hand > 0` : null,
          after ? sql`(p.name, v.sku, w.code) > (${after[0]}, ${after[1]}, ${after[2]})` : null,
        ].filter((c) => c !== null);
        const rows = await tx.execute<{
          variant_id: string;
          product_id: string;
          product_name: string;
          variant_name: string | null;
          sku: string;
          stock_unit: StockLevel['stockUnit'];
          track_expiry: boolean;
          warehouse_id: string;
          warehouse_code: string;
          on_hand: string | null;
          value: string | null;
          reorder_level: string | null;
          reorder_quantity: string | null;
          nearest_expiry: string | null;
        }>(sql`
          select v.id as variant_id, p.id as product_id, p.name as product_name, v.name as variant_name, v.sku,
                 p.stock_unit, p.track_expiry, w.id as warehouse_id, w.code as warehouse_code,
                 b.on_hand, b.value, b.reorder_level, b.reorder_quantity,
                 (select min(l.expiry_date)::text from inventory_lot_balances lb join stock_lots l on l.id = lb.lot_id
                   where lb.variant_id = v.id and lb.warehouse_id = w.id and lb.on_hand > 0) as nearest_expiry
          from product_variants v
          join products p on p.id = v.product_id and p.tenant_id = v.tenant_id
          join warehouses w on w.tenant_id = v.tenant_id
          left join inventory_balances b on b.variant_id = v.id and b.warehouse_id = w.id
          where ${sql.join(conds, sql` and `)}
          order by p.name, v.sku, w.code
          limit ${query.limit + 1}`);
        const page = rows.slice(0, query.limit);
        const items: StockLevel[] = page.map((r) => {
          const onHand = num(r.on_hand) ?? 0;
          const value = num(r.value) ?? 0;
          const level = num(r.reorder_level);
          return {
            variantId: r.variant_id,
            productId: r.product_id,
            productName: r.product_name,
            variantName: r.variant_name,
            sku: r.sku,
            stockUnit: r.stock_unit,
            trackExpiry: r.track_expiry,
            warehouseId: r.warehouse_id,
            warehouseCode: r.warehouse_code,
            onHand,
            value,
            averageCost: onHand > 0 ? Math.round(value / onHand) : null,
            reorderLevel: level,
            reorderQuantity: num(r.reorder_quantity),
            belowReorder: level !== null && onHand <= level,
            nearestExpiry: r.nearest_expiry,
          };
        });
        const last = page.at(-1);
        return {
          items,
          nextCursor:
            rows.length > query.limit && last
              ? encode([last.product_name, last.sku, last.warehouse_code])
              : null,
        };
      },
      INVENTORY,
    );
  }

  productStock(req: AppRequest, productId: string): Promise<ProductStock> {
    return this.scope.run(
      req,
      'inventory.read',
      async (tx, ctx) => {
        const exists = await tx.execute(
          sql`select 1 from products where tenant_id = ${ctx.tenantId}::uuid and id = ${productId}::uuid`,
        );
        if (exists.length === 0) throw new AppError('not_found');
        const rows = await tx.execute<{
          variant_id: string;
          sku: string;
          variant_name: string | null;
          warehouse_id: string;
          warehouse_code: string;
          warehouse_name: string;
          on_hand: string;
          value: string;
          reorder_level: string | null;
          reorder_quantity: string | null;
        }>(sql`
          select v.id as variant_id, v.sku, v.name as variant_name, w.id as warehouse_id, w.code as warehouse_code,
                 w.name as warehouse_name, b.on_hand, b.value, b.reorder_level, b.reorder_quantity
          from inventory_balances b
          join product_variants v on v.id = b.variant_id
          join warehouses w on w.id = b.warehouse_id
          where b.tenant_id = ${ctx.tenantId}::uuid and v.product_id = ${productId}::uuid
          order by v.sku, w.code`);
        const lots = await tx.execute<{
          variant_id: string;
          warehouse_id: string;
          lot_id: string;
          code: string;
          expiry: string;
          on_hand: string;
        }>(sql`
          select lb.variant_id, lb.warehouse_id, l.id as lot_id, l.code, l.expiry_date::text as expiry, lb.on_hand
          from inventory_lot_balances lb
          join stock_lots l on l.id = lb.lot_id
          join product_variants v on v.id = lb.variant_id
          where lb.tenant_id = ${ctx.tenantId}::uuid and v.product_id = ${productId}::uuid and lb.on_hand > 0
          order by l.expiry_date, l.code`);
        return {
          productId,
          currency: await this.ledger.currency(tx, ctx),
          items: rows.map((r) => {
            const onHand = Number(r.on_hand);
            const value = Number(r.value);
            return {
              variantId: r.variant_id,
              sku: r.sku,
              variantName: r.variant_name,
              warehouseId: r.warehouse_id,
              warehouseCode: r.warehouse_code,
              warehouseName: r.warehouse_name,
              onHand,
              value,
              averageCost: onHand > 0 ? Math.round(value / onHand) : null,
              reorderLevel: num(r.reorder_level),
              reorderQuantity: num(r.reorder_quantity),
              lots: lots
                .filter((l) => l.variant_id === r.variant_id && l.warehouse_id === r.warehouse_id)
                .map((l) => ({
                  lotId: l.lot_id,
                  code: l.code,
                  expiryDate: l.expiry,
                  onHand: Number(l.on_hand),
                })),
            };
          }),
        };
      },
      INVENTORY,
    );
  }

  lots(req: AppRequest, query: z.infer<typeof lotQuery>) {
    return this.scope.run(
      req,
      'inventory.read',
      async (tx, ctx) => {
        const rows = await tx.execute<{
          lot_id: string;
          code: string;
          expiry: string;
          days: number;
          variant_id: string;
          sku: string;
          product_name: string;
          variant_name: string | null;
          warehouse_id: string;
          warehouse_code: string;
          on_hand: string;
        }>(sql`
          select l.id as lot_id, l.code, l.expiry_date::text as expiry,
                 (l.expiry_date - (now() at time zone t.timezone)::date) as days,
                 v.id as variant_id, v.sku, p.name as product_name, v.name as variant_name,
                 w.id as warehouse_id, w.code as warehouse_code, lb.on_hand
          from inventory_lot_balances lb
          join stock_lots l on l.id = lb.lot_id
          join product_variants v on v.id = lb.variant_id
          join products p on p.id = v.product_id
          join warehouses w on w.id = lb.warehouse_id
          join tenants t on t.id = lb.tenant_id
          where lb.tenant_id = ${ctx.tenantId}::uuid and lb.on_hand > 0
            and l.expiry_date <= (now() at time zone t.timezone)::date + ${query.withinDays}::int
            ${query.warehouseId ? sql`and lb.warehouse_id = ${query.warehouseId}::uuid` : sql``}
            ${query.variantId ? sql`and lb.variant_id = ${query.variantId}::uuid` : sql``}
          order by l.expiry_date, p.name, v.sku, w.code
          limit 1000`);
        const items: LotStock[] = rows.map((r) => ({
          lotId: r.lot_id,
          code: r.code,
          expiryDate: r.expiry,
          daysToExpiry: Number(r.days),
          variantId: r.variant_id,
          sku: r.sku,
          productName: r.product_name,
          variantName: r.variant_name,
          warehouseId: r.warehouse_id,
          warehouseCode: r.warehouse_code,
          onHand: Number(r.on_hand),
        }));
        return { items };
      },
      INVENTORY,
    );
  }

  valuation(req: AppRequest, query: z.infer<typeof valuationQuery>): Promise<Valuation> {
    return this.scope.run(
      req,
      'inventory.read',
      async (tx, ctx) => {
        const wh = query.warehouseId ? sql`and b.warehouse_id = ${query.warehouseId}::uuid` : sql``;
        const warehouses = await tx.execute<{
          id: string;
          code: string;
          name: string;
          value: string;
          variants: string;
        }>(sql`
          select w.id, w.code, w.name, coalesce(sum(b.value), 0) as value, count(*) filter (where b.on_hand > 0) as variants
          from warehouses w left join inventory_balances b on b.warehouse_id = w.id ${wh}
          where w.tenant_id = ${ctx.tenantId}::uuid
            ${query.warehouseId ? sql`and w.id = ${query.warehouseId}::uuid` : sql`and (w.status = 'active' or b.on_hand > 0)`}
          group by w.id, w.code, w.name order by w.code`);
        const categories = await tx.execute<{ id: string | null; name: string | null; value: string }>(sql`
          select c.id, c.name, sum(b.value) as value
          from inventory_balances b
          join warehouses w on w.id = b.warehouse_id
          join product_variants v on v.id = b.variant_id
          join products p on p.id = v.product_id
          left join product_categories c on c.id = p.category_id
          where b.tenant_id = ${ctx.tenantId}::uuid and b.on_hand > 0 ${wh}
          group by c.id, c.name order by sum(b.value) desc`);
        const transit = await tx.execute<{ v: string | null }>(sql`
          select sum(t.value) as v from stock_transfers t
          where t.tenant_id = ${ctx.tenantId}::uuid and t.status = 'in_transit'
            ${query.warehouseId ? sql`and (t.from_warehouse_id = ${query.warehouseId}::uuid or t.to_warehouse_id = ${query.warehouseId}::uuid)` : sql``}`);
        const ws = warehouses.map((w) => ({
          warehouseId: w.id,
          code: w.code,
          name: w.name,
          value: Number(w.value),
          variantsInStock: Number(w.variants),
        }));
        return {
          currency: await this.ledger.currency(tx, ctx),
          totalValue: ws.reduce((a, w) => a + w.value, 0),
          inTransitValue: Number(transit[0]?.v ?? 0),
          warehouses: ws,
          categories: categories.map((c) => ({
            categoryId: c.id,
            name: c.name ?? 'Uncategorized',
            value: Number(c.value),
          })),
        };
      },
      INVENTORY,
    );
  }

  movements(req: AppRequest, query: z.infer<typeof movementQuery>) {
    const cursor = idCursor(query.cursor);
    return this.scope.run(
      req,
      'inventory.read',
      async (tx, ctx) => {
        const conds = [
          sql`m.tenant_id = ${ctx.tenantId}::uuid`,
          query.variantId ? sql`m.variant_id = ${query.variantId}::uuid` : null,
          query.warehouseId ? sql`m.warehouse_id = ${query.warehouseId}::uuid` : null,
          query.type ? sql`m.type = ${query.type}` : null,
          query.sourceId ? sql`m.source_id = ${query.sourceId}::uuid` : null,
          query.from ? sql`m.created_at >= ${query.from}::date` : null,
          query.to ? sql`m.created_at < ${query.to}::date + 1` : null,
          cursor ? sql`m.id < ${cursor}::uuid` : null,
        ].filter((c) => c !== null);
        const rows = await tx.execute<{
          id: string;
          variant_id: string;
          sku: string;
          product_name: string;
          variant_name: string | null;
          warehouse_id: string;
          warehouse_code: string;
          lot_id: string | null;
          lot_code: string | null;
          expiry: string | null;
          type: Movement['type'];
          quantity: string;
          value: string;
          unit_cost: string;
          on_hand_after: string;
          source_type: Movement['sourceType'];
          source_id: string;
          source_number: string | null;
          actor_user_id: string | null;
          actor_name: string | null;
          created_at: string;
        }>(sql`
          select m.id, m.variant_id, v.sku, p.name as product_name, v.name as variant_name,
                 m.warehouse_id, w.code as warehouse_code, m.lot_id, l.code as lot_code, l.expiry_date::text as expiry,
                 m.type, m.quantity, m.value, m.unit_cost, m.on_hand_after, m.source_type, m.source_id,
                 coalesce(sa.number, sc.number, st.number, gr.number, pr.number) as source_number,
                 m.actor_user_id, u.name as actor_name, m.created_at
          from inventory_movements m
          join product_variants v on v.id = m.variant_id
          join products p on p.id = v.product_id
          join warehouses w on w.id = m.warehouse_id
          left join stock_lots l on l.id = m.lot_id
          left join users u on u.id = m.actor_user_id
          left join stock_adjustments sa on m.source_type = 'stock_adjustment' and sa.id = m.source_id
          left join stock_counts sc on m.source_type = 'stock_count' and sc.id = m.source_id
          left join stock_transfers st on m.source_type = 'stock_transfer' and st.id = m.source_id
          left join goods_receipts gr on m.source_type = 'goods_receipt' and gr.id = m.source_id
          left join purchase_returns pr on m.source_type = 'purchase_return' and pr.id = m.source_id
          where ${sql.join(conds, sql` and `)}
          order by m.id desc
          limit ${query.limit + 1}`);
        const page = rows.slice(0, query.limit);
        const items: Movement[] = page.map((r) => ({
          id: r.id,
          variantId: r.variant_id,
          sku: r.sku,
          productName: r.product_name,
          variantName: r.variant_name,
          warehouseId: r.warehouse_id,
          warehouseCode: r.warehouse_code,
          lotId: r.lot_id,
          lotCode: r.lot_code,
          expiryDate: r.expiry,
          type: r.type,
          quantity: Number(r.quantity),
          value: Number(r.value),
          unitCost: Number(r.unit_cost),
          onHandAfter: Number(r.on_hand_after),
          sourceType: r.source_type,
          sourceId: r.source_id,
          sourceNumber: r.source_number,
          actorUserId: r.actor_user_id,
          actorName: r.actor_name,
          createdAt: new Date(r.created_at).toISOString(),
        }));
        return { items, nextCursor: rows.length > query.limit ? (page.at(-1)?.id ?? null) : null };
      },
      INVENTORY,
    );
  }

  setReorderLevel(req: AppRequest, input: z.infer<typeof setReorderLevelRequest>) {
    return this.scope.run(
      req,
      'inventory.adjust',
      async (tx, ctx) => {
        await this.ledger.variants(tx, ctx, [input.variantId]);
        await this.ledger.warehouse(tx, ctx, input.warehouseId);
        const level = input.reorderLevel === null ? null : qtyText(toMilli(input.reorderLevel));
        const reorderQty =
          input.reorderLevel === null || input.reorderQuantity === null
            ? null
            : qtyText(toMilli(input.reorderQuantity));
        await tx.execute(sql`
          insert into inventory_balances (tenant_id, variant_id, warehouse_id, reorder_level, reorder_quantity)
          values (${ctx.tenantId}::uuid, ${input.variantId}::uuid, ${input.warehouseId}::uuid,
                  ${level}::numeric, ${reorderQty}::numeric)
          on conflict (variant_id, warehouse_id)
          do update set reorder_level = excluded.reorder_level, reorder_quantity = excluded.reorder_quantity`);
        await appendAudit(tx, {
          tenantId: ctx.tenantId,
          actorUserId: ctx.userId,
          action: 'inventory.reorder_level_set',
          entityType: 'product_variant',
          entityId: input.variantId,
          metadata: {
            warehouseId: input.warehouseId,
            reorderLevel: input.reorderLevel,
            reorderQuantity: input.reorderQuantity,
          },
          ip: ctx.ip,
        });
      },
      INVENTORY,
    );
  }

  reorderSuggestions(req: AppRequest, query: z.infer<typeof reorderQuery>) {
    return this.scope.run(
      req,
      'inventory.read',
      async (tx, ctx) => {
        const rows = await tx.execute<{
          variant_id: string;
          sku: string;
          product_name: string;
          variant_name: string | null;
          stock_unit: ReorderSuggestion['stockUnit'];
          warehouse_id: string;
          warehouse_code: string;
          on_hand: string;
          on_order: string;
          reorder_level: string;
          reorder_quantity: string | null;
          supplier_id: string | null;
          supplier_name: string | null;
          supplier_cost: string | null;
          supplier_sku: string | null;
          moq: string | null;
        }>(sql`
          select v.id as variant_id, v.sku, p.name as product_name, v.name as variant_name, p.stock_unit,
                 w.id as warehouse_id, w.code as warehouse_code, b.on_hand, b.reorder_level, b.reorder_quantity,
                 coalesce((select sum(greatest(pl.quantity - pl.received_quantity, 0))
                   from purchase_order_lines pl join purchase_orders po on po.id = pl.purchase_order_id
                   where pl.variant_id = v.id and po.warehouse_id = w.id
                     and po.status in ('approved', 'ordered', 'partially_received')), 0) as on_order,
                 sp.supplier_id, s.name as supplier_name, sp.unit_cost as supplier_cost, sp.supplier_sku,
                 sp.min_order_quantity as moq
          from inventory_balances b
          join product_variants v on v.id = b.variant_id
          join products p on p.id = v.product_id
          join warehouses w on w.id = b.warehouse_id
          left join lateral (
            select sp.* from supplier_products sp join suppliers s2 on s2.id = sp.supplier_id and s2.status = 'active'
            where sp.variant_id = v.id order by sp.preferred desc, sp.unit_cost, sp.id limit 1) sp on true
          left join suppliers s on s.id = sp.supplier_id
          where b.tenant_id = ${ctx.tenantId}::uuid and b.reorder_level is not null
            and v.status = 'active' and w.status = 'active'
            ${query.warehouseId ? sql`and b.warehouse_id = ${query.warehouseId}::uuid` : sql``}
          order by p.name, v.sku, w.code`);
        const items: ReorderSuggestion[] = [];
        for (const r of rows) {
          const onHand = toMilli(r.on_hand);
          const onOrder = toMilli(r.on_order);
          const level = toMilli(r.reorder_level);
          if (onHand + onOrder > level) continue;
          const fixed = r.reorder_quantity === null ? null : toMilli(r.reorder_quantity);
          let suggested = fixed ?? 2 * level - onHand - onOrder;
          if (suggested <= 0) suggested = 1000;
          if (r.moq !== null) suggested = Math.max(suggested, toMilli(r.moq));
          items.push({
            variantId: r.variant_id,
            sku: r.sku,
            productName: r.product_name,
            variantName: r.variant_name,
            stockUnit: r.stock_unit,
            warehouseId: r.warehouse_id,
            warehouseCode: r.warehouse_code,
            onHand: fromMilli(onHand),
            onOrder: fromMilli(onOrder),
            reorderLevel: fromMilli(level),
            reorderQuantity: fixed === null ? null : fromMilli(fixed),
            suggestedQuantity: fromMilli(suggested),
            supplier:
              r.supplier_id && r.supplier_name
                ? {
                    id: r.supplier_id,
                    name: r.supplier_name,
                    unitCost: Number(r.supplier_cost),
                    supplierSku: r.supplier_sku,
                  }
                : null,
          });
        }
        return { items };
      },
      INVENTORY,
    );
  }
}

@Controller('inventory')
export class StockController {
  constructor(@Inject(StockService) private readonly svc: StockService) {}

  @Get('stock')
  levels(@Query(new ZodPipe(stockQuery)) q: z.infer<typeof stockQuery>, @Req() req: AppRequest) {
    return this.svc.levels(req, q);
  }

  @Get('products/:id')
  productStock(@Param('id', new ZodPipe(uuid)) id: string, @Req() req: AppRequest) {
    return this.svc.productStock(req, id);
  }

  @Get('lots')
  lots(@Query(new ZodPipe(lotQuery)) q: z.infer<typeof lotQuery>, @Req() req: AppRequest) {
    return this.svc.lots(req, q);
  }

  @Get('valuation')
  valuation(@Query(new ZodPipe(valuationQuery)) q: z.infer<typeof valuationQuery>, @Req() req: AppRequest) {
    return this.svc.valuation(req, q);
  }

  @Get('movements')
  movements(@Query(new ZodPipe(movementQuery)) q: z.infer<typeof movementQuery>, @Req() req: AppRequest) {
    return this.svc.movements(req, q);
  }

  @Post('reorder-levels')
  @HttpCode(204)
  async setReorderLevel(
    @Body(new ZodPipe(setReorderLevelRequest)) body: z.infer<typeof setReorderLevelRequest>,
    @Req() req: AppRequest,
  ) {
    await this.svc.setReorderLevel(req, body);
  }

  @Get('reorder-suggestions')
  reorderSuggestions(
    @Query(new ZodPipe(reorderQuery)) q: z.infer<typeof reorderQuery>,
    @Req() req: AppRequest,
  ) {
    return this.svc.reorderSuggestions(req, q);
  }
}
