import { Body, Controller, Get, HttpCode, Inject, Injectable, Param, Post, Query, Req } from '@nestjs/common';
import {
  createAdjustmentRequest,
  exceptionQuery,
  formatDocNo,
  type PosException,
  resolveExceptionRequest,
  uuid,
} from '@abos/contracts';
import { appendAudit, emitEvent, type Tx } from '@abos/database';
import { sql } from 'drizzle-orm';
import type { z } from 'zod';
import { RequireIdempotency } from '../common/decorators.js';
import { AppError } from '../common/errors.js';
import type { AppRequest } from '../common/request.js';
import { type TenantCtx, TenantScope } from '../common/tenant-scope.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { AdjustmentsService } from '../inventory/adjustments.js';
import { postShortfallResolved } from '../finance/posting.js';
import { idCursor, LedgerService, qtyText, toMilli } from '../inventory/ledger.js';
import { loadListings } from '../livestock/common.js';
import { iso, lockKey, POS } from './common.js';
import { SalesService } from './sales.js';

type ExceptionQuery = z.infer<typeof exceptionQuery>;
type ResolveException = z.infer<typeof resolveExceptionRequest>;

const READ = ['pos.reconcile', 'pos.read'] as const;

export interface NewException {
  kind: PosException['kind'];
  saleId: string;
  terminalId: string;
  branchId: string;
  saleLineId?: string | null;
  variantId?: string | null;
  listingId?: string | null;
  batchId?: string | null;
  warehouseId?: string | null;
  milli?: number | null;
  amount?: number | null;
  expectedAmount?: number | null;
}

/** Opens an exception for the branch manager, with its audit row and event. */
export async function openException(tx: Tx, ctx: TenantCtx, e: NewException): Promise<string> {
  const rows = await tx.execute<{ id: string }>(sql`
    insert into pos_exceptions (tenant_id, kind, sale_id, sale_line_id, terminal_id, branch_id, variant_id,
      listing_id, batch_id, warehouse_id, quantity, amount, expected_amount)
    values (${ctx.tenantId}::uuid, ${e.kind}, ${e.saleId}::uuid, ${e.saleLineId ?? null}::uuid,
      ${e.terminalId}::uuid, ${e.branchId}::uuid, ${e.variantId ?? null}::uuid, ${e.listingId ?? null}::uuid,
      ${e.batchId ?? null}::uuid, ${e.warehouseId ?? null}::uuid,
      ${e.milli == null ? null : qtyText(e.milli)}::numeric, ${e.amount ?? null}, ${e.expectedAmount ?? null})
    returning id`);
  const id = rows[0]!.id;
  await appendAudit(tx, {
    tenantId: ctx.tenantId,
    actorUserId: ctx.userId,
    action: 'pos_exception.opened',
    entityType: 'pos_exception',
    entityId: id,
    metadata: { kind: e.kind, saleId: e.saleId },
    ip: ctx.ip,
  });
  await emitEvent(tx, ctx.tenantId, 'pos_exception.opened', {
    exceptionId: id,
    kind: e.kind,
    saleId: e.saleId,
    terminalId: e.terminalId,
    branchId: e.branchId,
  });
  return id;
}

/**
 * The reconciliation queue for offline sales (ADR-023). A stock shortfall is the part of an
 * offline sale that stock did not cover when it synced; it is settled by taking the stock now
 * (after a transfer or receipt) or by recording it as found and taking it. Late sales and price
 * differences change no stock and are acknowledged after review.
 */
@Injectable()
export class ExceptionsService {
  constructor(
    @Inject(TenantScope) private readonly scope: TenantScope,
    @Inject(LedgerService) private readonly ledger: LedgerService,
    @Inject(AdjustmentsService) private readonly adjustments: AdjustmentsService,
    @Inject(SalesService) private readonly sales: SalesService,
  ) {}

  list(req: AppRequest, q: ExceptionQuery) {
    const cursor = idCursor(q.cursor);
    return this.scope.run(
      req,
      READ,
      async (tx, ctx) => {
        const rows = await tx.execute<Row>(sql`${select}
          where e.tenant_id = ${ctx.tenantId}::uuid and app_pos_visible(e.branch_id)
            ${q.status ? sql`and e.status = ${q.status}` : sql``}
            ${q.kind ? sql`and e.kind = ${q.kind}` : sql``}
            ${q.terminalId ? sql`and e.terminal_id = ${q.terminalId}::uuid` : sql``}
            ${cursor ? sql`and e.id < ${cursor}::uuid` : sql``}
          order by e.id desc limit ${q.limit + 1}`);
        const page = rows.slice(0, q.limit);
        return {
          items: page.map(toException),
          nextCursor: rows.length > q.limit ? (page.at(-1)?.id ?? null) : null,
        };
      },
      POS,
    );
  }

  get(req: AppRequest, id: string): Promise<PosException> {
    return this.scope.run(req, READ, (tx, ctx) => this.load(tx, ctx, id), POS);
  }

  resolve(req: AppRequest, id: string, input: ResolveException): Promise<PosException> {
    return this.scope.run(
      req,
      'pos.reconcile',
      async (tx, ctx) => {
        await lockKey(tx, id);
        const e = await this.load(tx, ctx, id);
        if (e.status !== 'open') throw new AppError('invalid_status', 'This exception is already resolved.');
        const shortfall = e.kind === 'stock_shortfall';
        if (shortfall && e.listingId) {
          // Livestock (ADR-029): the animals already left with the customer. Take them from a batch
          // of the listing here (whatever its status), or acknowledge that they cannot be traced.
          if (input.resolution === 'stock_found')
            throw new AppError(
              'validation_failed',
              'Livestock is settled from a batch, or acknowledged when the animals cannot be traced.',
            );
          if (input.resolution === 'acknowledged' && !input.note)
            throw new AppError('validation_failed', 'Say why the animals cannot be traced.');
        } else if (input.batchId) {
          throw new AppError('validation_failed', 'A batch applies to livestock shortfalls only.');
        }
        if (shortfall && e.listingId) {
          const status = await tx.execute<{ status: string }>(
            sql`select status from sales where tenant_id = ${ctx.tenantId}::uuid and id = ${e.saleId}::uuid`,
          );
          if (status[0]?.status !== 'completed') throw new AppError('invalid_status', 'The sale was voided.');
          let cost = 0;
          if (input.resolution === 'posted_from_stock') {
            const batchId = input.batchId ?? e.batchId!;
            const b = (
              await tx.execute<{ number: string; listing_id: string; warehouse_id: string }>(sql`
                select number, listing_id, warehouse_id from livestock_batches
                where tenant_id = ${ctx.tenantId}::uuid and id = ${batchId}::uuid`)
            )[0];
            if (!b || b.listing_id !== e.listingId || b.warehouse_id !== e.warehouseId)
              throw new AppError('not_found', 'Choose a batch of the same listing in this warehouse.');
            const listing = (await loadListings(tx, ctx, [e.listingId])).get(e.listingId)!;
            const line = (
              await tx.execute<{ item_id: string | null }>(
                sql`select item_id from sale_lines where id = ${e.saleLineId}::uuid`,
              )
            )[0];
            let tankId: string | null = null;
            if (line?.item_id) {
              const it = await tx.execute<{ tank_id: string | null }>(
                sql`select tank_id from livestock_items where id = ${line.item_id}::uuid`,
              );
              tankId = it[0]?.tank_id ?? null;
            }
            cost = await this.sales.takeLivestock(
              tx,
              ctx,
              {
                listing,
                batchId,
                batchNumber: b.number,
                tankId,
                tankGiven: line?.item_id != null,
                itemId: line?.item_id ?? null,
                heads: e.quantity!,
              },
              e.saleId,
              e.saleLineId!,
              { type: 'pos_exception', id },
            );
            await postShortfallResolved(tx, ctx, id, cost, e.branchId, 'livestock_inventory');
          }
          return this.close(tx, ctx, e, input, cost);
        }
        if (shortfall === (input.resolution === 'acknowledged'))
          throw new AppError(
            'validation_failed',
            shortfall
              ? 'A stock shortfall is settled from stock: take it from stock, or record it as found.'
              : 'This exception changes no stock: acknowledge it.',
          );

        let cost = 0;
        if (shortfall) {
          const status = await tx.execute<{ status: string }>(
            sql`select status from sales where tenant_id = ${ctx.tenantId}::uuid and id = ${e.saleId}::uuid`,
          );
          if (status[0]?.status !== 'completed') throw new AppError('invalid_status', 'The sale was voided.');
          const variant = (await this.ledger.variants(tx, ctx, [e.variantId!])).get(e.variantId!)!;
          const milli = toMilli(e.quantity!);
          if (input.resolution === 'stock_found') {
            const perms = await this.scope.permissions(tx);
            if (!perms.has('inventory.adjust'))
              throw new AppError('forbidden', 'Recording found stock needs inventory.adjust.');
            await this.adjustments.post(
              tx,
              ctx,
              createAdjustmentRequest.parse({
                warehouseId: e.warehouseId,
                reason: 'found',
                note: `Stock sold offline on invoice ${e.invoiceNumber}`,
                lines: [
                  { variantId: e.variantId, quantity: e.quantity, ...(input.lot ? { lot: input.lot } : {}) },
                ],
              }),
            );
          }
          const moved = await this.ledger.remove(tx, ctx, {
            variantId: e.variantId!,
            warehouseId: e.warehouseId!,
            lotId: null,
            trackExpiry: variant.trackExpiry,
            type: 'sale',
            milli,
            sourceType: 'sale',
            sourceId: e.saleId,
            sourceLineId: e.saleLineId,
          });
          cost = -moved.reduce((a, m) => a + m.value, 0);
          await postShortfallResolved(tx, ctx, id, cost, e.branchId);
        }

        return this.close(tx, ctx, e, input, cost);
      },
      POS,
    );
  }

  private async close(
    tx: Tx,
    ctx: TenantCtx,
    e: PosException,
    input: ResolveException,
    cost: number,
  ): Promise<PosException> {
    await tx.execute(sql`
      update pos_exceptions set status = 'resolved', resolution = ${input.resolution}, note = ${input.note},
        resolved_by = ${ctx.userId}::uuid, resolved_at = now()
      where tenant_id = ${ctx.tenantId}::uuid and id = ${e.id}::uuid`);
    await appendAudit(tx, {
      tenantId: ctx.tenantId,
      actorUserId: ctx.userId,
      action: 'pos_exception.resolved',
      entityType: 'pos_exception',
      entityId: e.id,
      metadata: {
        kind: e.kind,
        resolution: input.resolution,
        saleId: e.saleId,
        cost,
        batchId: input.batchId,
      },
      ip: ctx.ip,
    });
    await emitEvent(tx, ctx.tenantId, 'pos_exception.resolved', {
      exceptionId: e.id,
      kind: e.kind,
      resolution: input.resolution,
      saleId: e.saleId,
      terminalId: e.terminalId,
      cost,
    });
    return this.load(tx, ctx, e.id);
  }

  private async load(tx: Tx, ctx: TenantCtx, id: string): Promise<PosException> {
    const rows = await tx.execute<Row>(sql`${select}
      where e.tenant_id = ${ctx.tenantId}::uuid and e.id = ${id}::uuid and app_pos_visible(e.branch_id)`);
    if (!rows[0]) throw new AppError('not_found');
    return toException(rows[0]);
  }
}

interface Row extends Record<string, unknown> {
  id: string;
  kind: PosException['kind'];
  status: PosException['status'];
  sale_id: string;
  invoice_no: string;
  terminal_id: string;
  terminal_code: string;
  branch_id: string;
  sale_line_id: string | null;
  variant_id: string | null;
  listing_id: string | null;
  batch_id: string | null;
  batch_number: string | null;
  sku: string | null;
  description: string | null;
  warehouse_id: string | null;
  quantity: string | null;
  amount: string | null;
  expected_amount: string | null;
  on_hand: string | null;
  resolution: PosException['resolution'];
  note: string | null;
  created_at: string;
  resolved_at: string | null;
  resolved_by_name: string | null;
}

const select = sql`
  select e.id, e.kind, e.status, e.sale_id, s.invoice_no, e.terminal_id, t.code as terminal_code, e.branch_id,
         e.sale_line_id, e.variant_id, e.listing_id, e.batch_id, lb.number as batch_number, l.sku, l.description,
         e.warehouse_id, e.quantity, e.amount, e.expected_amount,
         case when e.variant_id is not null then coalesce((select b.on_hand from inventory_balances b
           where b.variant_id = e.variant_id and b.warehouse_id = e.warehouse_id), 0)
              when e.listing_id is not null then coalesce((select sum(b.on_hand) from livestock_batches b
           where b.listing_id = e.listing_id and b.warehouse_id = e.warehouse_id), 0) end as on_hand,
         e.resolution, e.note, e.created_at, e.resolved_at, u.name as resolved_by_name
  from pos_exceptions e
  join sales s on s.id = e.sale_id
  join pos_terminals t on t.id = e.terminal_id
  left join sale_lines l on l.id = e.sale_line_id
  left join livestock_batches lb on lb.id = e.batch_id
  left join users u on u.id = e.resolved_by`;

function toException(r: Row): PosException {
  const num = (v: string | null) => (v === null ? null : Number(v));
  return {
    id: r.id,
    kind: r.kind,
    status: r.status,
    saleId: r.sale_id,
    invoiceNumber: formatDocNo(Number(r.invoice_no)),
    terminalId: r.terminal_id,
    terminalCode: r.terminal_code,
    branchId: r.branch_id,
    saleLineId: r.sale_line_id,
    variantId: r.variant_id,
    listingId: r.listing_id,
    batchId: r.batch_id,
    batchNumber: r.batch_number,
    sku: r.sku,
    description: r.description,
    warehouseId: r.warehouse_id,
    quantity: num(r.quantity),
    amount: num(r.amount),
    expectedAmount: num(r.expected_amount),
    onHandNow: num(r.on_hand),
    resolution: r.resolution,
    note: r.note,
    createdAt: iso(r.created_at)!,
    resolvedAt: iso(r.resolved_at),
    resolvedByName: r.resolved_by_name,
  };
}

@Controller('pos/exceptions')
export class ExceptionsController {
  constructor(@Inject(ExceptionsService) private readonly svc: ExceptionsService) {}

  @Get()
  list(@Query(new ZodPipe(exceptionQuery)) q: ExceptionQuery, @Req() req: AppRequest) {
    return this.svc.list(req, q);
  }

  @Get(':id')
  get(@Param('id', new ZodPipe(uuid)) id: string, @Req() req: AppRequest) {
    return this.svc.get(req, id);
  }

  @Post(':id/resolve')
  @HttpCode(200)
  @RequireIdempotency()
  resolve(
    @Param('id', new ZodPipe(uuid)) id: string,
    @Body(new ZodPipe(resolveExceptionRequest)) body: ResolveException,
    @Req() req: AppRequest,
  ) {
    return this.svc.resolve(req, id, body);
  }
}
