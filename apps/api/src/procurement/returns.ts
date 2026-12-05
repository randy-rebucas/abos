import { Body, Controller, Get, Inject, Injectable, Param, Post, Query, Req } from '@nestjs/common';
import {
  createPurchaseReturnRequest,
  type PurchaseReturn,
  type PurchaseReturnSummary,
  purchaseReturnQuery,
  uuid,
} from '@abos/contracts';
import { appendAudit, emitEvent, type Tx } from '@abos/database';
import { sql } from 'drizzle-orm';
import type { z } from 'zod';
import { AppError } from '../common/errors.js';
import type { AppRequest } from '../common/request.js';
import { type TenantCtx, TenantScope } from '../common/tenant-scope.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { postPurchaseReturn } from '../finance/posting.js';
import { idCursor, LedgerService, lineValue, qtyText, toMilli } from '../inventory/ledger.js';
import { PROCUREMENT } from './suppliers.js';

/**
 * Returns to a supplier from a posted goods receipt. The goods leave the receipt's warehouse (the
 * same lot) at average cost; the supplier owes the receipt's unit cost back. Posted at once and
 * never changed.
 */
@Injectable()
export class PurchaseReturnsService {
  constructor(
    @Inject(TenantScope) private readonly scope: TenantScope,
    @Inject(LedgerService) private readonly ledger: LedgerService,
  ) {}

  list(req: AppRequest, query: z.infer<typeof purchaseReturnQuery>) {
    const cursor = idCursor(query.cursor);
    return this.scope.run(
      req,
      'procurement.read',
      async (tx, ctx) => {
        const rows = await tx.execute<HeadRow>(sql`
          ${headSelect}
          where r.tenant_id = ${ctx.tenantId}::uuid
            ${query.supplierId ? sql`and r.supplier_id = ${query.supplierId}::uuid` : sql``}
            ${query.goodsReceiptId ? sql`and r.goods_receipt_id = ${query.goodsReceiptId}::uuid` : sql``}
            ${cursor ? sql`and r.id < ${cursor}::uuid` : sql``}
          order by r.id desc limit ${query.limit + 1}`);
        const page = rows.slice(0, query.limit);
        return {
          items: page.map(head),
          nextCursor: rows.length > query.limit ? (page.at(-1)?.id ?? null) : null,
        };
      },
      PROCUREMENT,
    );
  }

  get(req: AppRequest, id: string): Promise<PurchaseReturn> {
    return this.scope.run(req, 'procurement.read', (tx, ctx) => this.load(tx, ctx, id), PROCUREMENT);
  }

  create(req: AppRequest, input: z.infer<typeof createPurchaseReturnRequest>): Promise<PurchaseReturn> {
    return this.scope.run(
      req,
      'procurement.receive',
      async (tx, ctx) => {
        const rec = await tx.execute<{
          status: string;
          supplier_id: string;
          warehouse_id: string;
          currency: string;
        }>(sql`
          select status, supplier_id, warehouse_id, currency from goods_receipts
          where tenant_id = ${ctx.tenantId}::uuid and id = ${input.goodsReceiptId}::uuid for update`);
        const r = rec[0];
        if (!r) throw new AppError('not_found', 'Goods receipt not found.');
        if (r.status !== 'posted')
          throw new AppError('invalid_status', 'Only posted receipts can be returned.');
        const lines = await tx.execute<{
          id: string;
          variant_id: string;
          listing_id: string | null;
          lot_id: string | null;
          received_quantity: string;
          returned_quantity: string;
          unit_cost: string;
        }>(sql`
          select id, variant_id, listing_id, lot_id, received_quantity, returned_quantity, unit_cost from goods_receipt_lines
          where receipt_id = ${input.goodsReceiptId}::uuid for update`);
        const byId = new Map(lines.map((l) => [l.id, l]));
        const want = new Map<string, number>();
        for (const l of input.lines) {
          if (!byId.has(l.goodsReceiptLineId))
            throw new AppError('not_found', 'A receipt line was not found.');
          // Live animals are refused at inspection or recorded dead on arrival, never returned later.
          if (byId.get(l.goodsReceiptLineId)!.listing_id)
            throw new AppError(
              'validation_failed',
              'Livestock is not returned to the supplier after receiving.',
            );
          want.set(l.goodsReceiptLineId, (want.get(l.goodsReceiptLineId) ?? 0) + toMilli(l.quantity));
        }
        let credit = 0;
        for (const [lineId, milli] of want) {
          const l = byId.get(lineId)!;
          if (milli > toMilli(l.received_quantity) - toMilli(l.returned_quantity))
            throw new AppError('quantity_exceeded', undefined, { goodsReceiptLineId: lineId });
          credit += lineValue(milli, Number(l.unit_cost));
        }
        const number = await this.ledger.nextNumber(tx, 'purchase_return', 'RTN');
        const ins = await tx.execute<{ id: string }>(sql`
          insert into purchase_returns (tenant_id, number, supplier_id, goods_receipt_id, warehouse_id, reason, note,
                                        currency, credit_total, created_by)
          values (${ctx.tenantId}::uuid, ${number}, ${r.supplier_id}::uuid, ${input.goodsReceiptId}::uuid,
                  ${r.warehouse_id}::uuid, ${input.reason}, ${input.note}, ${r.currency}, ${credit}, ${ctx.userId}::uuid)
          returning id`);
        const id = ins[0]!.id;
        let stockValue = 0;
        for (const [lineId, milli] of want) {
          const l = byId.get(lineId)!;
          const m = await this.ledger.post(tx, {
            variantId: l.variant_id,
            warehouseId: r.warehouse_id,
            lotId: l.lot_id,
            type: 'purchase_return',
            milli: -milli,
            sourceType: 'purchase_return',
            sourceId: id,
            sourceLineId: lineId,
          });
          stockValue += -m.value;
          await tx.execute(sql`
            insert into purchase_return_lines (tenant_id, return_id, goods_receipt_line_id, variant_id, lot_id, quantity,
                                               credit_value, stock_value)
            values (${ctx.tenantId}::uuid, ${id}::uuid, ${lineId}::uuid, ${l.variant_id}::uuid, ${l.lot_id}::uuid,
                    ${qtyText(milli)}::numeric, ${lineValue(milli, Number(l.unit_cost))}, ${-m.value})`);
          await tx.execute(sql`
            update goods_receipt_lines set returned_quantity = returned_quantity + ${qtyText(milli)}::numeric
            where id = ${lineId}::uuid`);
        }
        await postPurchaseReturn(tx, ctx, id);
        await appendAudit(tx, {
          tenantId: ctx.tenantId,
          actorUserId: ctx.userId,
          action: 'purchase_return.posted',
          entityType: 'purchase_return',
          entityId: id,
          metadata: { number, goodsReceiptId: input.goodsReceiptId, creditTotal: credit, stockValue },
          ip: ctx.ip,
        });
        await emitEvent(tx, ctx.tenantId, 'purchase_return.posted', {
          returnId: id,
          supplierId: r.supplier_id,
          creditTotal: credit,
          stockValue,
        });
        return this.load(tx, ctx, id);
      },
      PROCUREMENT,
    );
  }

  private async load(tx: Tx, ctx: TenantCtx, id: string): Promise<PurchaseReturn> {
    const rows = await tx.execute<HeadRow>(
      sql`${headSelect} where r.tenant_id = ${ctx.tenantId}::uuid and r.id = ${id}::uuid`,
    );
    const r = rows[0];
    if (!r) throw new AppError('not_found');
    const lines = await tx.execute<{
      id: string;
      goods_receipt_line_id: string;
      variant_id: string;
      sku: string;
      product_name: string;
      variant_name: string | null;
      lot_id: string | null;
      lot_code: string | null;
      quantity: string;
      credit_value: string;
      stock_value: string;
    }>(sql`
      select rl.id, rl.goods_receipt_line_id, rl.variant_id, v.sku, p.name as product_name, v.name as variant_name,
             rl.lot_id, l.code as lot_code, rl.quantity, rl.credit_value, rl.stock_value
      from purchase_return_lines rl
      join product_variants v on v.id = rl.variant_id
      join products p on p.id = v.product_id
      left join stock_lots l on l.id = rl.lot_id
      where rl.return_id = ${id}::uuid order by rl.id`);
    const { lineCount: _n, ...rest } = head(r);
    return {
      ...rest,
      lines: lines.map((l) => ({
        id: l.id,
        goodsReceiptLineId: l.goods_receipt_line_id,
        variantId: l.variant_id,
        sku: l.sku,
        productName: l.product_name,
        variantName: l.variant_name,
        lotId: l.lot_id,
        lotCode: l.lot_code,
        quantity: Number(l.quantity),
        creditValue: Number(l.credit_value),
        stockValue: Number(l.stock_value),
      })),
    };
  }
}

interface HeadRow extends Record<string, unknown> {
  id: string;
  number: string;
  supplier_id: string;
  supplier_name: string;
  goods_receipt_id: string;
  goods_receipt_number: string;
  warehouse_id: string;
  warehouse_code: string;
  reason: string;
  note: string | null;
  currency: string;
  credit_total: string;
  stock_value: string;
  created_at: string;
  created_by: string | null;
  line_count: string;
}

const headSelect = sql`
  select r.id, r.number, r.supplier_id, s.name as supplier_name, r.goods_receipt_id, gr.number as goods_receipt_number,
         r.warehouse_id, w.code as warehouse_code, r.reason, r.note, r.currency, r.credit_total, r.created_at, r.created_by,
         (select coalesce(sum(rl.stock_value), 0) from purchase_return_lines rl where rl.return_id = r.id) as stock_value,
         (select count(*) from purchase_return_lines rl where rl.return_id = r.id) as line_count
  from purchase_returns r
  join suppliers s on s.id = r.supplier_id
  join goods_receipts gr on gr.id = r.goods_receipt_id
  join warehouses w on w.id = r.warehouse_id`;

function head(r: HeadRow): PurchaseReturnSummary {
  return {
    id: r.id,
    number: r.number,
    supplierId: r.supplier_id,
    supplierName: r.supplier_name,
    goodsReceiptId: r.goods_receipt_id,
    goodsReceiptNumber: r.goods_receipt_number,
    warehouseId: r.warehouse_id,
    warehouseCode: r.warehouse_code,
    reason: r.reason,
    note: r.note,
    currency: r.currency,
    creditTotal: Number(r.credit_total),
    stockValue: Number(r.stock_value),
    createdAt: new Date(r.created_at).toISOString(),
    createdBy: r.created_by,
    lineCount: Number(r.line_count),
  };
}

@Controller('purchase-returns')
export class PurchaseReturnsController {
  constructor(@Inject(PurchaseReturnsService) private readonly svc: PurchaseReturnsService) {}

  @Get()
  list(
    @Query(new ZodPipe(purchaseReturnQuery)) q: z.infer<typeof purchaseReturnQuery>,
    @Req() req: AppRequest,
  ) {
    return this.svc.list(req, q);
  }

  @Post()
  create(
    @Body(new ZodPipe(createPurchaseReturnRequest)) body: z.infer<typeof createPurchaseReturnRequest>,
    @Req() req: AppRequest,
  ) {
    return this.svc.create(req, body);
  }

  @Get(':id')
  get(@Param('id', new ZodPipe(uuid)) id: string, @Req() req: AppRequest) {
    return this.svc.get(req, id);
  }
}
