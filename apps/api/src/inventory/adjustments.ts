import { Body, Controller, Get, Inject, Injectable, Param, Post, Query, Req } from '@nestjs/common';
import {
  type Adjustment,
  type AdjustmentSummary,
  createAdjustmentRequest,
  documentQuery,
  uuid,
} from '@abos/contracts';
import { appendAudit, emitEvent, type Tx } from '@abos/database';
import { sql } from 'drizzle-orm';
import type { z } from 'zod';
import { AppError } from '../common/errors.js';
import type { AppRequest } from '../common/request.js';
import { type TenantCtx, TenantScope } from '../common/tenant-scope.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { postStockAdjustment } from '../finance/posting.js';
import { idCursor, LedgerService, toMilli } from './ledger.js';

const INVENTORY = { feature: 'inventory' } as const;
type CreateAdjustment = z.infer<typeof createAdjustmentRequest>;

/**
 * Stock adjustments and opening stock (spec §3.2). An adjustment is posted at once and never
 * changes; its lines are its ledger movements. A mistake is corrected by another adjustment.
 */
@Injectable()
export class AdjustmentsService {
  constructor(
    @Inject(TenantScope) private readonly scope: TenantScope,
    @Inject(LedgerService) private readonly ledger: LedgerService,
  ) {}

  create(req: AppRequest, input: CreateAdjustment): Promise<Adjustment> {
    return this.scope.run(req, 'inventory.adjust', (tx, ctx) => this.post(tx, ctx, input), INVENTORY);
  }

  /** Also used by the spreadsheet import for opening stock, inside its own transaction. */
  async post(tx: Tx, ctx: TenantCtx, input: CreateAdjustment): Promise<Adjustment> {
    await this.ledger.warehouse(tx, ctx, input.warehouseId);
    const variants = await this.ledger.variants(
      tx,
      ctx,
      input.lines.map((l) => l.variantId),
    );
    const number = await this.ledger.nextNumber(tx, 'stock_adjustment', 'ADJ');
    const rows = await tx.execute<{ id: string }>(sql`
      insert into stock_adjustments (tenant_id, number, warehouse_id, reason, note, created_by)
      values (${ctx.tenantId}::uuid, ${number}, ${input.warehouseId}::uuid, ${input.reason}, ${input.note},
              ${ctx.userId}::uuid)
      returning id`);
    const id = rows[0]!.id;
    const type = input.reason === 'opening' ? 'opening' : 'adjustment';
    let total = 0;
    for (const line of input.lines) {
      const v = variants.get(line.variantId)!;
      const milli = toMilli(line.quantity);
      const source = { sourceType: 'stock_adjustment' as const, sourceId: id };
      if (milli > 0) {
        let lotId = line.lotId ?? null;
        if (v.trackExpiry && !lotId) {
          if (!line.lot) throw new AppError('lot_required', undefined, { sku: v.sku });
          lotId = await this.ledger.lot(tx, ctx, v.id, line.lot.code, line.lot.expiryDate);
        }
        const m = await this.ledger.post(tx, {
          variantId: v.id,
          warehouseId: input.warehouseId,
          lotId: v.trackExpiry ? lotId : null,
          type,
          milli,
          unitCost: line.unitCost ?? null,
          ...source,
        });
        total += m.value;
      } else {
        const ms = await this.ledger.remove(tx, ctx, {
          variantId: v.id,
          warehouseId: input.warehouseId,
          lotId: v.trackExpiry ? (line.lotId ?? null) : null,
          trackExpiry: v.trackExpiry,
          type,
          milli: -milli,
          ...source,
        });
        total += ms.reduce((a, m) => a + m.value, 0);
      }
    }
    await appendAudit(tx, {
      tenantId: ctx.tenantId,
      actorUserId: ctx.userId,
      action: 'stock_adjustment.posted',
      entityType: 'stock_adjustment',
      entityId: id,
      metadata: {
        number,
        warehouseId: input.warehouseId,
        reason: input.reason,
        lines: input.lines.length,
        value: total,
      },
      ip: ctx.ip,
    });
    await emitEvent(tx, ctx.tenantId, 'stock_adjustment.posted', {
      adjustmentId: id,
      warehouseId: input.warehouseId,
      reason: input.reason,
      value: total,
    });
    await postStockAdjustment(tx, ctx, id);
    return this.load(tx, ctx, id);
  }

  get(req: AppRequest, id: string): Promise<Adjustment> {
    return this.scope.run(req, 'inventory.read', (tx, ctx) => this.load(tx, ctx, id), INVENTORY);
  }

  list(req: AppRequest, query: z.infer<typeof documentQuery>) {
    const cursor = idCursor(query.cursor);
    return this.scope.run(
      req,
      'inventory.read',
      async (tx, ctx) => {
        const rows = await tx.execute<SummaryRow>(sql`
          ${summarySelect}
          where a.tenant_id = ${ctx.tenantId}::uuid
            ${query.warehouseId ? sql`and a.warehouse_id = ${query.warehouseId}::uuid` : sql``}
            ${query.status ? sql`and a.reason = ${query.status}` : sql``}
            ${cursor ? sql`and a.id < ${cursor}::uuid` : sql``}
          order by a.id desc limit ${query.limit + 1}`);
        const currency = await this.ledger.currency(tx, ctx);
        const page = rows.slice(0, query.limit);
        return {
          items: page.map((r) => summary(r, currency)),
          nextCursor: rows.length > query.limit ? (page.at(-1)?.id ?? null) : null,
        };
      },
      INVENTORY,
    );
  }

  private async load(tx: Tx, ctx: TenantCtx, id: string): Promise<Adjustment> {
    const rows = await tx.execute<SummaryRow>(sql`
      ${summarySelect} where a.tenant_id = ${ctx.tenantId}::uuid and a.id = ${id}::uuid`);
    const r = rows[0];
    if (!r) throw new AppError('not_found');
    const lines = await tx.execute<{
      id: string;
      variant_id: string;
      sku: string;
      product_name: string;
      variant_name: string | null;
      stock_unit: Adjustment['lines'][number]['stockUnit'];
      lot_id: string | null;
      lot_code: string | null;
      expiry: string | null;
      quantity: string;
      value: string;
    }>(sql`
      select m.id, m.variant_id, v.sku, p.name as product_name, v.name as variant_name, p.stock_unit,
             m.lot_id, l.code as lot_code, l.expiry_date::text as expiry, m.quantity, m.value
      from inventory_movements m
      join product_variants v on v.id = m.variant_id
      join products p on p.id = v.product_id
      left join stock_lots l on l.id = m.lot_id
      where m.tenant_id = ${ctx.tenantId}::uuid and m.source_type = 'stock_adjustment' and m.source_id = ${id}::uuid
      order by m.id`);
    const currency = await this.ledger.currency(tx, ctx);
    const { lineCount: _n, ...head } = summary(r, currency);
    return {
      ...head,
      lines: lines.map((l) => ({
        id: l.id,
        variantId: l.variant_id,
        sku: l.sku,
        productName: l.product_name,
        variantName: l.variant_name,
        stockUnit: l.stock_unit,
        lotId: l.lot_id,
        lotCode: l.lot_code,
        expiryDate: l.expiry,
        quantity: Number(l.quantity),
        value: Number(l.value),
      })),
    };
  }
}

interface SummaryRow extends Record<string, unknown> {
  id: string;
  number: string;
  warehouse_id: string;
  warehouse_code: string;
  reason: Adjustment['reason'];
  note: string | null;
  total_value: string;
  line_count: string;
  created_at: string;
  created_by: string | null;
  created_by_name: string | null;
}

const summarySelect = sql`
  select a.id, a.number, a.warehouse_id, w.code as warehouse_code, a.reason, a.note, a.created_at, a.created_by,
         u.name as created_by_name,
         (select coalesce(sum(m.value), 0) from inventory_movements m
           where m.source_type = 'stock_adjustment' and m.source_id = a.id) as total_value,
         (select count(*) from inventory_movements m
           where m.source_type = 'stock_adjustment' and m.source_id = a.id) as line_count
  from stock_adjustments a
  join warehouses w on w.id = a.warehouse_id
  left join users u on u.id = a.created_by`;

function summary(r: SummaryRow, currency: string): AdjustmentSummary {
  return {
    id: r.id,
    number: r.number,
    warehouseId: r.warehouse_id,
    warehouseCode: r.warehouse_code,
    reason: r.reason,
    note: r.note,
    currency,
    totalValue: Number(r.total_value),
    createdAt: new Date(r.created_at).toISOString(),
    createdBy: r.created_by,
    createdByName: r.created_by_name,
    lineCount: Number(r.line_count),
  };
}

@Controller('inventory/adjustments')
export class AdjustmentsController {
  constructor(@Inject(AdjustmentsService) private readonly svc: AdjustmentsService) {}

  @Get()
  list(@Query(new ZodPipe(documentQuery)) q: z.infer<typeof documentQuery>, @Req() req: AppRequest) {
    return this.svc.list(req, q);
  }

  @Post()
  create(@Body(new ZodPipe(createAdjustmentRequest)) body: CreateAdjustment, @Req() req: AppRequest) {
    return this.svc.create(req, body);
  }

  @Get(':id')
  get(@Param('id', new ZodPipe(uuid)) id: string, @Req() req: AppRequest) {
    return this.svc.get(req, id);
  }
}
