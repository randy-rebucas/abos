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
  createTransferRequest,
  documentQuery,
  receiveTransferRequest,
  type Transfer,
  type TransferSummary,
  updateTransferRequest,
  uuid,
} from '@abos/contracts';
import { appendAudit, emitEvent, type Tx } from '@abos/database';
import { sql } from 'drizzle-orm';
import type { z } from 'zod';
import { AppError } from '../common/errors.js';
import type { AppRequest } from '../common/request.js';
import { type TenantCtx, TenantScope } from '../common/tenant-scope.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { postTransferDispatch, postTransferReceive } from '../finance/posting.js';
import { idCursor, LedgerService, num, qtyText, toMilli } from './ledger.js';

const INVENTORY = { feature: 'inventory' } as const;
type LineInput = z.infer<typeof createTransferRequest>['lines'][number];

/**
 * Stock transfers between warehouses, in two steps (confirmed scope, 2026-12-05). Dispatch takes
 * the stock out of the sending warehouse at its average cost; the stock is then in transit. Receive
 * puts it into the receiving warehouse at the same value, and records anything that did not arrive
 * as a shortage there.
 */
@Injectable()
export class TransfersService {
  constructor(
    @Inject(TenantScope) private readonly scope: TenantScope,
    @Inject(LedgerService) private readonly ledger: LedgerService,
  ) {}

  create(req: AppRequest, input: z.infer<typeof createTransferRequest>): Promise<Transfer> {
    return this.scope.run(
      req,
      'inventory.transfer',
      async (tx, ctx) => {
        await this.ledger.warehouse(tx, ctx, input.fromWarehouseId);
        await this.ledger.warehouse(tx, ctx, input.toWarehouseId);
        const number = await this.ledger.nextNumber(tx, 'stock_transfer', 'TRF');
        const rows = await tx.execute<{ id: string }>(sql`
          insert into stock_transfers (tenant_id, number, from_warehouse_id, to_warehouse_id, note, created_by)
          values (${ctx.tenantId}::uuid, ${number}, ${input.fromWarehouseId}::uuid, ${input.toWarehouseId}::uuid,
                  ${input.note}, ${ctx.userId}::uuid)
          returning id`);
        const id = rows[0]!.id;
        await this.writeLines(tx, ctx, id, input.lines);
        await this.audit(tx, ctx, 'stock_transfer.created', id, { number, lines: input.lines.length });
        return this.load(tx, ctx, id);
      },
      INVENTORY,
    );
  }

  update(req: AppRequest, id: string, input: z.infer<typeof updateTransferRequest>): Promise<Transfer> {
    return this.scope.run(
      req,
      'inventory.transfer',
      async (tx, ctx) => {
        await this.lock(tx, ctx, id, ['draft']);
        if (input.note !== undefined)
          await tx.execute(sql`update stock_transfers set note = ${input.note} where id = ${id}::uuid`);
        if (input.lines) {
          await tx.execute(sql`delete from stock_transfer_lines where transfer_id = ${id}::uuid`);
          await this.writeLines(tx, ctx, id, input.lines);
        }
        await this.audit(tx, ctx, 'stock_transfer.updated', id, { fields: Object.keys(input) });
        return this.load(tx, ctx, id);
      },
      INVENTORY,
    );
  }

  dispatch(req: AppRequest, id: string): Promise<Transfer> {
    return this.scope.run(
      req,
      'inventory.transfer',
      async (tx, ctx) => {
        const t = await this.lock(tx, ctx, id, ['draft']);
        const lines = await tx.execute<{
          id: string;
          variant_id: string;
          lot_id: string | null;
          quantity: string;
        }>(
          sql`select id, variant_id, lot_id, quantity from stock_transfer_lines where transfer_id = ${id}::uuid order by sort_order, id`,
        );
        const variants = await this.ledger.variants(
          tx,
          ctx,
          lines.map((l) => l.variant_id),
        );
        let total = 0;
        let sort = 0;
        for (const line of lines) {
          const v = variants.get(line.variant_id)!;
          const milli = toMilli(line.quantity);
          // A lot-tracked line without a lot becomes one line per lot taken, earliest expiry first.
          const parts =
            v.trackExpiry && line.lot_id === null
              ? await this.ledger.fefo(tx, ctx, v.id, t.from, milli)
              : [{ lotId: line.lot_id, milli }];
          if (parts.length > 1 || parts[0]!.lotId !== line.lot_id)
            await tx.execute(sql`delete from stock_transfer_lines where id = ${line.id}::uuid`);
          for (const p of parts) {
            let lineId = line.id;
            if (parts.length > 1 || p.lotId !== line.lot_id) {
              const ins = await tx.execute<{ id: string }>(sql`
                insert into stock_transfer_lines (tenant_id, transfer_id, variant_id, lot_id, quantity, sort_order)
                values (${ctx.tenantId}::uuid, ${id}::uuid, ${v.id}::uuid, ${p.lotId}::uuid, ${qtyText(p.milli)}::numeric, ${sort})
                returning id`);
              lineId = ins[0]!.id;
            }
            const m = await this.ledger.post(tx, {
              variantId: v.id,
              warehouseId: t.from,
              lotId: p.lotId,
              type: 'transfer_out',
              milli: -p.milli,
              sourceType: 'stock_transfer',
              sourceId: id,
              sourceLineId: lineId,
            });
            await tx.execute(
              sql`update stock_transfer_lines set value = ${-m.value}, sort_order = ${sort} where id = ${lineId}::uuid`,
            );
            total += -m.value;
            sort += 1;
          }
        }
        await tx.execute(sql`
          update stock_transfers set status = 'in_transit', value = ${total}, dispatched_at = now(),
                 dispatched_by = ${ctx.userId}::uuid where id = ${id}::uuid`);
        await postTransferDispatch(tx, ctx, id);
        await this.audit(tx, ctx, 'stock_transfer.dispatched', id, { value: total });
        await emitEvent(tx, ctx.tenantId, 'stock_transfer.dispatched', {
          transferId: id,
          fromWarehouseId: t.from,
          toWarehouseId: t.to,
          value: total,
        });
        return this.load(tx, ctx, id);
      },
      INVENTORY,
    );
  }

  receive(req: AppRequest, id: string, input: z.infer<typeof receiveTransferRequest>): Promise<Transfer> {
    return this.scope.run(
      req,
      'inventory.transfer',
      async (tx, ctx) => {
        const t = await this.lock(tx, ctx, id, ['in_transit']);
        await this.ledger.warehouse(tx, ctx, t.to);
        const lines = await tx.execute<{
          id: string;
          variant_id: string;
          lot_id: string | null;
          quantity: string;
          value: string;
        }>(
          sql`select id, variant_id, lot_id, quantity, value from stock_transfer_lines where transfer_id = ${id}::uuid order by sort_order, id`,
        );
        const given = new Map(input.lines.map((l) => [l.lineId, toMilli(l.receivedQuantity)]));
        for (const k of given.keys())
          if (!lines.some((l) => l.id === k))
            throw new AppError('not_found', 'A transfer line was not found.');
        let received = 0;
        let shortage = 0;
        for (const line of lines) {
          const sent = toMilli(line.quantity);
          const got = given.get(line.id) ?? sent;
          if (got > sent) throw new AppError('quantity_exceeded', 'More arrived than was sent on a line.');
          const source = { sourceType: 'stock_transfer' as const, sourceId: id, sourceLineId: line.id };
          // In at the full value sent, then out with what did not arrive: the ledger shows both.
          const inMv = await this.ledger.post(tx, {
            variantId: line.variant_id,
            warehouseId: t.to,
            lotId: line.lot_id,
            type: 'transfer_in',
            milli: sent,
            inValue: Number(line.value),
            ...source,
          });
          received += inMv.value;
          if (got < sent) {
            const out = await this.ledger.post(tx, {
              variantId: line.variant_id,
              warehouseId: t.to,
              lotId: line.lot_id,
              type: 'transfer_shortage',
              milli: got - sent,
              ...source,
            });
            shortage += -out.value;
          }
          await tx.execute(
            sql`update stock_transfer_lines set received_quantity = ${qtyText(got)}::numeric where id = ${line.id}::uuid`,
          );
        }
        await tx.execute(sql`
          update stock_transfers set status = 'received', received_at = now(), received_by = ${ctx.userId}::uuid
            ${input.note !== undefined ? sql`, note = ${input.note}` : sql``}
          where id = ${id}::uuid`);
        await postTransferReceive(tx, ctx, id);
        await this.audit(tx, ctx, 'stock_transfer.received', id, {
          value: received,
          shortageValue: shortage,
        });
        await emitEvent(tx, ctx.tenantId, 'stock_transfer.received', {
          transferId: id,
          toWarehouseId: t.to,
          value: received - shortage,
          shortageValue: shortage,
        });
        return this.load(tx, ctx, id);
      },
      INVENTORY,
    );
  }

  cancel(req: AppRequest, id: string): Promise<Transfer> {
    return this.scope.run(
      req,
      'inventory.transfer',
      async (tx, ctx) => {
        await this.lock(tx, ctx, id, ['draft']);
        await tx.execute(
          sql`update stock_transfers set status = 'cancelled', cancelled_at = now() where id = ${id}::uuid`,
        );
        await this.audit(tx, ctx, 'stock_transfer.cancelled', id, {});
        return this.load(tx, ctx, id);
      },
      INVENTORY,
    );
  }

  get(req: AppRequest, id: string): Promise<Transfer> {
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
          where t.tenant_id = ${ctx.tenantId}::uuid
            ${query.warehouseId ? sql`and (t.from_warehouse_id = ${query.warehouseId}::uuid or t.to_warehouse_id = ${query.warehouseId}::uuid)` : sql``}
            ${query.status ? sql`and t.status = ${query.status}` : sql``}
            ${cursor ? sql`and t.id < ${cursor}::uuid` : sql``}
          order by t.id desc limit ${query.limit + 1}`);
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

  private async writeLines(tx: Tx, ctx: TenantCtx, id: string, lines: LineInput[]) {
    const variants = await this.ledger.variants(
      tx,
      ctx,
      lines.map((l) => l.variantId),
    );
    let sort = 0;
    for (const l of lines) {
      const v = variants.get(l.variantId)!;
      if (l.lotId) {
        if (!v.trackExpiry) throw new AppError('validation_failed', `${v.sku} does not track lots.`);
        const lot = await tx.execute(
          sql`select 1 from stock_lots where tenant_id = ${ctx.tenantId}::uuid and id = ${l.lotId}::uuid and variant_id = ${v.id}::uuid`,
        );
        if (lot.length === 0) throw new AppError('not_found', 'Lot not found.');
      }
      await tx.execute(sql`
        insert into stock_transfer_lines (tenant_id, transfer_id, variant_id, lot_id, quantity, sort_order)
        values (${ctx.tenantId}::uuid, ${id}::uuid, ${v.id}::uuid, ${l.lotId}::uuid,
                ${qtyText(toMilli(l.quantity))}::numeric, ${sort++})`);
    }
  }

  /** Locks the transfer row and checks its status. */
  private async lock(tx: Tx, ctx: TenantCtx, id: string, statuses: string[]) {
    const rows = await tx.execute<{ status: string; from_warehouse_id: string; to_warehouse_id: string }>(sql`
      select status, from_warehouse_id, to_warehouse_id from stock_transfers
      where tenant_id = ${ctx.tenantId}::uuid and id = ${id}::uuid for update`);
    const r = rows[0];
    if (!r) throw new AppError('not_found');
    if (!statuses.includes(r.status)) throw new AppError('invalid_status', undefined, { status: r.status });
    return { from: r.from_warehouse_id, to: r.to_warehouse_id };
  }

  private audit(tx: Tx, ctx: TenantCtx, action: string, id: string, metadata: Record<string, unknown>) {
    return appendAudit(tx, {
      tenantId: ctx.tenantId,
      actorUserId: ctx.userId,
      action,
      entityType: 'stock_transfer',
      entityId: id,
      metadata,
      ip: ctx.ip,
    });
  }

  private async load(tx: Tx, ctx: TenantCtx, id: string): Promise<Transfer> {
    const rows = await tx.execute<HeadRow>(
      sql`${headSelect} where t.tenant_id = ${ctx.tenantId}::uuid and t.id = ${id}::uuid`,
    );
    const r = rows[0];
    if (!r) throw new AppError('not_found');
    const lines = await tx.execute<{
      id: string;
      variant_id: string;
      sku: string;
      product_name: string;
      variant_name: string | null;
      stock_unit: Transfer['lines'][number]['stockUnit'];
      lot_id: string | null;
      lot_code: string | null;
      expiry: string | null;
      quantity: string;
      received_quantity: string | null;
      value: string | null;
    }>(sql`
      select tl.id, tl.variant_id, v.sku, p.name as product_name, v.name as variant_name, p.stock_unit,
             tl.lot_id, l.code as lot_code, l.expiry_date::text as expiry, tl.quantity, tl.received_quantity, tl.value
      from stock_transfer_lines tl
      join product_variants v on v.id = tl.variant_id
      join products p on p.id = v.product_id
      left join stock_lots l on l.id = tl.lot_id
      where tl.transfer_id = ${id}::uuid order by tl.sort_order, tl.id`);
    const { lineCount: _n, ...rest } = head(r, await this.ledger.currency(tx, ctx));
    return {
      ...rest,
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
        receivedQuantity: num(l.received_quantity),
        value: num(l.value),
      })),
    };
  }
}

interface HeadRow extends Record<string, unknown> {
  id: string;
  number: string;
  from_warehouse_id: string;
  from_code: string;
  to_warehouse_id: string;
  to_code: string;
  status: Transfer['status'];
  note: string | null;
  value: string | null;
  created_at: string;
  created_by: string | null;
  dispatched_at: string | null;
  dispatched_by: string | null;
  received_at: string | null;
  received_by: string | null;
  line_count: string;
}

const headSelect = sql`
  select t.id, t.number, t.from_warehouse_id, fw.code as from_code, t.to_warehouse_id, tw.code as to_code, t.status,
         t.note, t.value, t.created_at, t.created_by, t.dispatched_at, t.dispatched_by, t.received_at, t.received_by,
         (select count(*) from stock_transfer_lines tl where tl.transfer_id = t.id) as line_count
  from stock_transfers t
  join warehouses fw on fw.id = t.from_warehouse_id
  join warehouses tw on tw.id = t.to_warehouse_id`;

const iso = (v: string | null) => (v === null ? null : new Date(v).toISOString());

function head(r: HeadRow, currency: string): TransferSummary {
  return {
    id: r.id,
    number: r.number,
    fromWarehouseId: r.from_warehouse_id,
    fromWarehouseCode: r.from_code,
    toWarehouseId: r.to_warehouse_id,
    toWarehouseCode: r.to_code,
    status: r.status,
    note: r.note,
    currency,
    value: num(r.value),
    createdAt: new Date(r.created_at).toISOString(),
    createdBy: r.created_by,
    dispatchedAt: iso(r.dispatched_at),
    dispatchedBy: r.dispatched_by,
    receivedAt: iso(r.received_at),
    receivedBy: r.received_by,
    lineCount: Number(r.line_count),
  };
}

@Controller('inventory/transfers')
export class TransfersController {
  constructor(@Inject(TransfersService) private readonly svc: TransfersService) {}

  @Get()
  list(@Query(new ZodPipe(documentQuery)) q: z.infer<typeof documentQuery>, @Req() req: AppRequest) {
    return this.svc.list(req, q);
  }

  @Post()
  create(
    @Body(new ZodPipe(createTransferRequest)) body: z.infer<typeof createTransferRequest>,
    @Req() req: AppRequest,
  ) {
    return this.svc.create(req, body);
  }

  @Get(':id')
  get(@Param('id', new ZodPipe(uuid)) id: string, @Req() req: AppRequest) {
    return this.svc.get(req, id);
  }

  @Patch(':id')
  update(
    @Param('id', new ZodPipe(uuid)) id: string,
    @Body(new ZodPipe(updateTransferRequest)) body: z.infer<typeof updateTransferRequest>,
    @Req() req: AppRequest,
  ) {
    return this.svc.update(req, id, body);
  }

  @Post(':id/dispatch')
  @HttpCode(200)
  dispatch(@Param('id', new ZodPipe(uuid)) id: string, @Req() req: AppRequest) {
    return this.svc.dispatch(req, id);
  }

  @Post(':id/receive')
  @HttpCode(200)
  receive(
    @Param('id', new ZodPipe(uuid)) id: string,
    @Body(new ZodPipe(receiveTransferRequest)) body: z.infer<typeof receiveTransferRequest>,
    @Req() req: AppRequest,
  ) {
    return this.svc.receive(req, id, body);
  }

  @Post(':id/cancel')
  @HttpCode(200)
  cancel(@Param('id', new ZodPipe(uuid)) id: string, @Req() req: AppRequest) {
    return this.svc.cancel(req, id);
  }
}
