import {
  Body,
  Controller,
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
  createCountRequest,
  documentQuery,
  type StockCount,
  type StockCountSummary,
  updateCountLinesRequest,
  uuid,
} from '@abos/contracts';
import { appendAudit, emitEvent, type Tx } from '@abos/database';
import { sql } from 'drizzle-orm';
import type { z } from 'zod';
import { AppError } from '../common/errors.js';
import type { AppRequest } from '../common/request.js';
import { type TenantCtx, TenantScope } from '../common/tenant-scope.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { postStockCount } from '../finance/posting.js';
import { idCursor, LedgerService, num, qtyText, toMilli } from './ledger.js';

const INVENTORY = { feature: 'inventory' } as const;

/**
 * Stock counts (cycle counts and full stocktakes). While open, a count shows what the system holds
 * now; posting records that as the expected quantity and posts each difference as a count movement.
 * Lines left uncounted are not changed. A lot-tracked variant is counted lot by lot.
 */
@Injectable()
export class CountsService {
  constructor(
    @Inject(TenantScope) private readonly scope: TenantScope,
    @Inject(LedgerService) private readonly ledger: LedgerService,
  ) {}

  create(req: AppRequest, input: z.infer<typeof createCountRequest>): Promise<StockCount> {
    return this.scope.run(
      req,
      'inventory.adjust',
      async (tx, ctx) => {
        await this.ledger.warehouse(tx, ctx, input.warehouseId);
        const number = await this.ledger.nextNumber(tx, 'stock_count', 'CNT');
        const rows = await tx.execute<{ id: string }>(sql`
          insert into stock_counts (tenant_id, number, warehouse_id, scope, note, created_by)
          values (${ctx.tenantId}::uuid, ${number}, ${input.warehouseId}::uuid, ${input.scope}, ${input.note},
                  ${ctx.userId}::uuid)
          returning id`);
        const id = rows[0]!.id;
        if (input.scope === 'full') {
          // Every variant with stock here: untracked ones once, tracked ones per lot with stock.
          await tx.execute(sql`
            insert into stock_count_lines (tenant_id, count_id, variant_id, lot_id)
            select ${ctx.tenantId}::uuid, ${id}::uuid, b.variant_id, null
            from inventory_balances b join product_variants v on v.id = b.variant_id join products p on p.id = v.product_id
            where b.tenant_id = ${ctx.tenantId}::uuid and b.warehouse_id = ${input.warehouseId}::uuid
              and b.on_hand > 0 and not p.track_expiry
            union all
            select ${ctx.tenantId}::uuid, ${id}::uuid, lb.variant_id, lb.lot_id
            from inventory_lot_balances lb
            where lb.tenant_id = ${ctx.tenantId}::uuid and lb.warehouse_id = ${input.warehouseId}::uuid and lb.on_hand > 0`);
        }
        await this.addVariants(tx, ctx, id, input.warehouseId, input.variantIds);
        await this.audit(tx, ctx, 'stock_count.created', id, { number, scope: input.scope });
        return this.load(tx, ctx, id);
      },
      INVENTORY,
    );
  }

  updateLines(
    req: AppRequest,
    id: string,
    input: z.infer<typeof updateCountLinesRequest>,
  ): Promise<StockCount> {
    return this.scope.run(
      req,
      'inventory.adjust',
      async (tx, ctx) => {
        const c = await this.lock(tx, ctx, id, ['open']);
        await this.addVariants(tx, ctx, id, c.warehouseId, input.addVariantIds);
        for (const lineId of input.removeLineIds)
          await tx.execute(
            sql`delete from stock_count_lines where count_id = ${id}::uuid and id = ${lineId}::uuid`,
          );
        for (const entry of input.counts) {
          const res = await tx.execute(sql`
            update stock_count_lines
            set counted_quantity = ${entry.countedQuantity === null ? null : qtyText(toMilli(entry.countedQuantity))}::numeric
            where count_id = ${id}::uuid and id = ${entry.lineId}::uuid returning id`);
          if (res.length === 0) throw new AppError('not_found', 'A count line was not found.');
        }
        await tx.execute(sql`update stock_counts set updated_at = now() where id = ${id}::uuid`);
        await this.audit(tx, ctx, 'stock_count.lines_updated', id, {
          added: input.addVariantIds.length,
          removed: input.removeLineIds.length,
          counted: input.counts.length,
        });
        return this.load(tx, ctx, id);
      },
      INVENTORY,
    );
  }

  post(req: AppRequest, id: string): Promise<StockCount> {
    return this.scope.run(
      req,
      'inventory.adjust',
      async (tx, ctx) => {
        const c = await this.lock(tx, ctx, id, ['open']);
        const lines = await tx.execute<{
          id: string;
          variant_id: string;
          lot_id: string | null;
          counted_quantity: string | null;
        }>(
          sql`select id, variant_id, lot_id, counted_quantity from stock_count_lines where count_id = ${id}::uuid order by id`,
        );
        let total = 0;
        for (const line of lines) {
          const expected = await this.ledger.onHand(tx, ctx, line.variant_id, c.warehouseId, line.lot_id);
          if (line.counted_quantity === null) {
            await tx.execute(
              sql`update stock_count_lines set expected_quantity = ${qtyText(expected)}::numeric where id = ${line.id}::uuid`,
            );
            continue;
          }
          const diff = toMilli(line.counted_quantity) - expected;
          let value = 0;
          if (diff !== 0) {
            const m = await this.ledger.post(tx, {
              variantId: line.variant_id,
              warehouseId: c.warehouseId,
              lotId: line.lot_id,
              type: 'count',
              milli: diff,
              sourceType: 'stock_count',
              sourceId: id,
              sourceLineId: line.id,
            });
            value = m.value;
          }
          total += value;
          await tx.execute(sql`
            update stock_count_lines set expected_quantity = ${qtyText(expected)}::numeric,
                   difference = ${qtyText(diff)}::numeric, value = ${value}
            where id = ${line.id}::uuid`);
        }
        await tx.execute(sql`
          update stock_counts set status = 'posted', posted_at = now(), posted_by = ${ctx.userId}::uuid,
                 difference_value = ${total} where id = ${id}::uuid`);
        await postStockCount(tx, ctx, id);
        await this.audit(tx, ctx, 'stock_count.posted', id, { differenceValue: total });
        await emitEvent(tx, ctx.tenantId, 'stock_count.posted', {
          countId: id,
          warehouseId: c.warehouseId,
          differenceValue: total,
        });
        return this.load(tx, ctx, id);
      },
      INVENTORY,
    );
  }

  cancel(req: AppRequest, id: string): Promise<StockCount> {
    return this.scope.run(
      req,
      'inventory.adjust',
      async (tx, ctx) => {
        await this.lock(tx, ctx, id, ['open']);
        await tx.execute(sql`update stock_counts set status = 'cancelled' where id = ${id}::uuid`);
        await this.audit(tx, ctx, 'stock_count.cancelled', id, {});
        return this.load(tx, ctx, id);
      },
      INVENTORY,
    );
  }

  get(req: AppRequest, id: string): Promise<StockCount> {
    return this.scope.run(req, 'inventory.read', (tx, ctx) => this.load(tx, ctx, id), INVENTORY);
  }

  list(req: AppRequest, query: z.infer<typeof documentQuery>) {
    const cursor = idCursor(query.cursor);
    return this.scope.run(
      req,
      'inventory.read',
      async (tx, ctx) => {
        const rows = await tx.execute<HeadRow>(sql`
          ${headSelect}
          where c.tenant_id = ${ctx.tenantId}::uuid
            ${query.warehouseId ? sql`and c.warehouse_id = ${query.warehouseId}::uuid` : sql``}
            ${query.status ? sql`and c.status = ${query.status}` : sql``}
            ${cursor ? sql`and c.id < ${cursor}::uuid` : sql``}
          order by c.id desc limit ${query.limit + 1}`);
        const currency = await this.ledger.currency(tx, ctx);
        const page = rows.slice(0, query.limit);
        return {
          items: page.map((r) => head(r, currency)),
          nextCursor: rows.length > query.limit ? (page.at(-1)?.id ?? null) : null,
        };
      },
      INVENTORY,
    );
  }

  private async addVariants(tx: Tx, ctx: TenantCtx, id: string, warehouseId: string, ids: string[]) {
    if (ids.length === 0) return;
    const variants = await this.ledger.variants(tx, ctx, ids);
    for (const v of variants.values()) {
      if (v.trackExpiry) {
        await tx.execute(sql`
          insert into stock_count_lines (tenant_id, count_id, variant_id, lot_id)
          select ${ctx.tenantId}::uuid, ${id}::uuid, lb.variant_id, lb.lot_id from inventory_lot_balances lb
          where lb.tenant_id = ${ctx.tenantId}::uuid and lb.warehouse_id = ${warehouseId}::uuid
            and lb.variant_id = ${v.id}::uuid and lb.on_hand > 0
          on conflict do nothing`);
      } else {
        await tx.execute(sql`
          insert into stock_count_lines (tenant_id, count_id, variant_id, lot_id)
          values (${ctx.tenantId}::uuid, ${id}::uuid, ${v.id}::uuid, null) on conflict do nothing`);
      }
    }
  }

  private async lock(tx: Tx, ctx: TenantCtx, id: string, statuses: string[]) {
    const rows = await tx.execute<{ status: string; warehouse_id: string }>(sql`
      select status, warehouse_id from stock_counts where tenant_id = ${ctx.tenantId}::uuid and id = ${id}::uuid for update`);
    const r = rows[0];
    if (!r) throw new AppError('not_found');
    if (!statuses.includes(r.status)) throw new AppError('invalid_status', undefined, { status: r.status });
    return { warehouseId: r.warehouse_id };
  }

  private audit(tx: Tx, ctx: TenantCtx, action: string, id: string, metadata: Record<string, unknown>) {
    return appendAudit(tx, {
      tenantId: ctx.tenantId,
      actorUserId: ctx.userId,
      action,
      entityType: 'stock_count',
      entityId: id,
      metadata,
      ip: ctx.ip,
    });
  }

  private async load(tx: Tx, ctx: TenantCtx, id: string): Promise<StockCount> {
    const rows = await tx.execute<HeadRow>(
      sql`${headSelect} where c.tenant_id = ${ctx.tenantId}::uuid and c.id = ${id}::uuid`,
    );
    const r = rows[0];
    if (!r) throw new AppError('not_found');
    const lines = await tx.execute<{
      id: string;
      variant_id: string;
      sku: string;
      product_name: string;
      variant_name: string | null;
      stock_unit: StockCount['lines'][number]['stockUnit'];
      lot_id: string | null;
      lot_code: string | null;
      expiry: string | null;
      expected_quantity: string | null;
      live: string | null;
      counted_quantity: string | null;
      difference: string | null;
      value: string | null;
    }>(sql`
      select cl.id, cl.variant_id, v.sku, p.name as product_name, v.name as variant_name, p.stock_unit,
             cl.lot_id, l.code as lot_code, l.expiry_date::text as expiry, cl.expected_quantity,
             case when cl.lot_id is null
               then (select b.on_hand from inventory_balances b where b.variant_id = cl.variant_id and b.warehouse_id = c.warehouse_id)
               else (select lb.on_hand from inventory_lot_balances lb where lb.lot_id = cl.lot_id and lb.warehouse_id = c.warehouse_id)
             end as live,
             cl.counted_quantity, cl.difference, cl.value
      from stock_count_lines cl
      join stock_counts c on c.id = cl.count_id
      join product_variants v on v.id = cl.variant_id
      join products p on p.id = v.product_id
      left join stock_lots l on l.id = cl.lot_id
      where cl.count_id = ${id}::uuid
      order by p.name, v.sku, l.expiry_date nulls first, cl.id`);
    const { lineCount: _a, countedLines: _b, ...rest } = head(r, await this.ledger.currency(tx, ctx));
    const open = r.status === 'open';
    return {
      ...rest,
      lines: lines.map((l) => {
        const expected = open ? Number(l.live ?? 0) : Number(l.expected_quantity ?? 0);
        const counted = num(l.counted_quantity);
        return {
          id: l.id,
          variantId: l.variant_id,
          sku: l.sku,
          productName: l.product_name,
          variantName: l.variant_name,
          stockUnit: l.stock_unit,
          lotId: l.lot_id,
          lotCode: l.lot_code,
          expiryDate: l.expiry,
          expectedQuantity: expected,
          countedQuantity: counted,
          difference: open
            ? counted === null
              ? null
              : (toMilli(counted) - toMilli(expected)) / 1000
            : num(l.difference),
          value: num(l.value),
        };
      }),
    };
  }
}

interface HeadRow extends Record<string, unknown> {
  id: string;
  number: string;
  warehouse_id: string;
  warehouse_code: string;
  scope: StockCount['scope'];
  status: StockCount['status'];
  note: string | null;
  created_at: string;
  created_by: string | null;
  posted_at: string | null;
  posted_by: string | null;
  difference_value: string | null;
  line_count: string;
  counted_lines: string;
}

const headSelect = sql`
  select c.id, c.number, c.warehouse_id, w.code as warehouse_code, c.scope, c.status, c.note, c.created_at,
         c.created_by, c.posted_at, c.posted_by, c.difference_value,
         (select count(*) from stock_count_lines cl where cl.count_id = c.id) as line_count,
         (select count(*) from stock_count_lines cl where cl.count_id = c.id and cl.counted_quantity is not null) as counted_lines
  from stock_counts c join warehouses w on w.id = c.warehouse_id`;

function head(r: HeadRow, currency: string): StockCountSummary {
  return {
    id: r.id,
    number: r.number,
    warehouseId: r.warehouse_id,
    warehouseCode: r.warehouse_code,
    scope: r.scope,
    status: r.status,
    note: r.note,
    currency,
    createdAt: new Date(r.created_at).toISOString(),
    createdBy: r.created_by,
    postedAt: r.posted_at === null ? null : new Date(r.posted_at).toISOString(),
    postedBy: r.posted_by,
    differenceValue: num(r.difference_value),
    lineCount: Number(r.line_count),
    countedLines: Number(r.counted_lines),
  };
}

@Controller('inventory/counts')
export class CountsController {
  constructor(@Inject(CountsService) private readonly svc: CountsService) {}

  @Get()
  list(@Query(new ZodPipe(documentQuery)) q: z.infer<typeof documentQuery>, @Req() req: AppRequest) {
    return this.svc.list(req, q);
  }

  @Post()
  create(
    @Body(new ZodPipe(createCountRequest)) body: z.infer<typeof createCountRequest>,
    @Req() req: AppRequest,
  ) {
    return this.svc.create(req, body);
  }

  @Get(':id')
  get(@Param('id', new ZodPipe(uuid)) id: string, @Req() req: AppRequest) {
    return this.svc.get(req, id);
  }

  @Patch(':id/lines')
  updateLines(
    @Param('id', new ZodPipe(uuid)) id: string,
    @Body(new ZodPipe(updateCountLinesRequest)) body: z.infer<typeof updateCountLinesRequest>,
    @Req() req: AppRequest,
  ) {
    return this.svc.updateLines(req, id, body);
  }

  @Post(':id/post')
  @HttpCode(200)
  post(@Param('id', new ZodPipe(uuid)) id: string, @Req() req: AppRequest) {
    return this.svc.post(req, id);
  }

  @Post(':id/cancel')
  @HttpCode(200)
  cancel(@Param('id', new ZodPipe(uuid)) id: string, @Req() req: AppRequest) {
    return this.svc.cancel(req, id);
  }
}
