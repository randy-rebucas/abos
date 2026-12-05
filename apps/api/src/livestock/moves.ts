import { Body, Controller, Get, Inject, Injectable, Param, Post, Query, Req } from '@nestjs/common';
import {
  createTankTransferRequest,
  createWriteDownRequest,
  type LivestockTransfer,
  type LivestockWriteDown,
  tankTransferQuery,
  uuid,
  writeDownQuery,
} from '@abos/contracts';
import { appendAudit, emitEvent, type Tx } from '@abos/database';
import { sql } from 'drizzle-orm';
import type { z } from 'zod';
import { RequireIdempotency } from '../common/decorators.js';
import { AppError } from '../common/errors.js';
import type { AppRequest } from '../common/request.js';
import { type TenantCtx, TenantScope } from '../common/tenant-scope.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { postLivestockWriteDown } from '../finance/posting.js';
import { idCursor, iso, LIVESTOCK, LIVESTOCK_READ, LivestockLedger } from './common.js';

type CreateTransfer = z.infer<typeof createTankTransferRequest>;
type CreateWriteDown = z.infer<typeof createWriteDownRequest>;

async function lockBatch(tx: Tx, ctx: TenantCtx, batchId: string) {
  const rows = await tx.execute<{ status: string; on_hand: number; value: string; listing_id: string }>(sql`
    select status, on_hand, value, listing_id from livestock_batches
    where tenant_id = ${ctx.tenantId}::uuid and id = ${batchId}::uuid`);
  const b = rows[0];
  if (!b) throw new AppError('not_found', 'Batch not found.');
  if (b.status === 'depleted' || b.on_hand === 0)
    throw new AppError('invalid_status', 'This batch has no animals left.');
  return { ...b, value: Number(b.value) };
}

/**
 * Tank transfers (ADR-029): heads of one batch move between tanks of its warehouse, with their
 * share of the batch's value. The batch's head count, value and status do not change; quarantine
 * status travels with the batch, not the tank. Transfers are never edited; a mistake is moved back.
 */
@Injectable()
export class TankTransfersService {
  constructor(
    @Inject(TenantScope) private readonly scope: TenantScope,
    @Inject(LivestockLedger) private readonly ledger: LivestockLedger,
  ) {}

  create(req: AppRequest, input: CreateTransfer): Promise<LivestockTransfer> {
    return this.scope.run(
      req,
      'livestock.transfer',
      async (tx, ctx) => {
        await lockBatch(tx, ctx, input.batchId);
        if (input.fromTankId === input.toTankId)
          throw new AppError('validation_failed', 'Choose a different tank to move to.');
        if (input.itemId && input.quantity !== 1)
          throw new AppError('validation_failed', 'Move one animal at a time.');
        const number = await this.ledger.nextNumber(tx, 'livestock_transfer', 'LT');
        const rows = await tx.execute<{ id: string }>(sql`
          insert into livestock_transfers (tenant_id, number, batch_id, from_tank_id, to_tank_id, item_id, quantity,
                                           note, created_by)
          values (${ctx.tenantId}::uuid, ${number}, ${input.batchId}::uuid, ${input.fromTankId}::uuid,
                  ${input.toTankId}::uuid, ${input.itemId}::uuid, ${input.quantity}, ${input.note},
                  ${ctx.userId}::uuid)
          returning id`);
        const id = rows[0]!.id;
        await this.ledger.post(tx, {
          batchId: input.batchId,
          tankId: input.fromTankId,
          toTankId: input.toTankId,
          itemId: input.itemId,
          type: 'transfer',
          quantity: input.quantity,
          sourceType: 'livestock_transfer',
          sourceId: id,
        });
        await appendAudit(tx, {
          tenantId: ctx.tenantId,
          actorUserId: ctx.userId,
          action: 'livestock_transfer.created',
          entityType: 'livestock_transfer',
          entityId: id,
          metadata: {
            number,
            batchId: input.batchId,
            fromTankId: input.fromTankId,
            toTankId: input.toTankId,
            itemId: input.itemId,
            quantity: input.quantity,
          },
          ip: ctx.ip,
        });
        await emitEvent(tx, ctx.tenantId, 'livestock.transferred', {
          transferId: id,
          batchId: input.batchId,
          fromTankId: input.fromTankId,
          toTankId: input.toTankId,
          quantity: input.quantity,
        });
        return this.one(tx, ctx, id);
      },
      LIVESTOCK,
    );
  }

  list(req: AppRequest, q: z.infer<typeof tankTransferQuery>) {
    const cursor = idCursor(q.cursor);
    return this.scope.run(
      req,
      [...LIVESTOCK_READ, 'tanks.read'],
      async (tx, ctx) => {
        const rows = await tx.execute<TransferRow>(sql`${transferSelect}
          where x.tenant_id = ${ctx.tenantId}::uuid
            ${q.batchId ? sql`and x.batch_id = ${q.batchId}::uuid` : sql``}
            ${q.tankId ? sql`and (x.from_tank_id = ${q.tankId}::uuid or x.to_tank_id = ${q.tankId}::uuid)` : sql``}
            ${cursor ? sql`and x.id < ${cursor}::uuid` : sql``}
          order by x.id desc limit ${q.limit + 1}`);
        const page = rows.slice(0, q.limit);
        return {
          items: page.map(toTransfer),
          nextCursor: rows.length > q.limit ? (page.at(-1)?.id ?? null) : null,
        };
      },
      LIVESTOCK,
    );
  }

  get(req: AppRequest, id: string): Promise<LivestockTransfer> {
    return this.scope.run(
      req,
      [...LIVESTOCK_READ, 'tanks.read'],
      (tx, ctx) => this.one(tx, ctx, id),
      LIVESTOCK,
    );
  }

  private async one(tx: Tx, ctx: TenantCtx, id: string): Promise<LivestockTransfer> {
    const rows = await tx.execute<TransferRow>(
      sql`${transferSelect} where x.tenant_id = ${ctx.tenantId}::uuid and x.id = ${id}::uuid`,
    );
    if (!rows[0]) throw new AppError('not_found');
    return toTransfer(rows[0]);
  }
}

interface TransferRow extends Record<string, unknown> {
  id: string;
  number: string;
  batch_id: string;
  batch_number: string;
  listing_name: string;
  from_tank_id: string | null;
  from_tank_code: string | null;
  to_tank_id: string | null;
  to_tank_code: string | null;
  quantity: number;
  item_id: string | null;
  item_tag: string | null;
  value: string | null;
  note: string | null;
  created_by_name: string | null;
  created_at: string;
}

const transferSelect = sql`
  select x.id, x.number, x.batch_id, b.number as batch_number, l.name as listing_name, x.from_tank_id,
         ft.code as from_tank_code, x.to_tank_id, tt.code as to_tank_code, x.quantity, x.item_id, i.tag as item_tag,
         (select m.value from livestock_movements m
           where m.source_type = 'livestock_transfer' and m.source_id = x.id and m.type = 'transfer_in') as value,
         x.note, u.name as created_by_name, x.created_at
  from livestock_transfers x
  join livestock_batches b on b.id = x.batch_id
  join species_listings l on l.id = b.listing_id
  left join tanks ft on ft.id = x.from_tank_id
  left join tanks tt on tt.id = x.to_tank_id
  left join livestock_items i on i.id = x.item_id
  left join users u on u.id = x.created_by`;

function toTransfer(r: TransferRow): LivestockTransfer {
  return {
    id: r.id,
    number: r.number,
    batchId: r.batch_id,
    batchNumber: r.batch_number,
    listingName: r.listing_name,
    fromTankId: r.from_tank_id,
    fromTankCode: r.from_tank_code,
    toTankId: r.to_tank_id,
    toTankCode: r.to_tank_code,
    quantity: Number(r.quantity),
    itemId: r.item_id,
    itemTag: r.item_tag,
    value: Number(r.value ?? 0),
    note: r.note,
    createdByName: r.created_by_name,
    createdAt: iso(r.created_at),
  };
}

/**
 * Write-downs (domain model §5, ADR-029): a batch not worth its carrying cost (stunted, damaged,
 * marked down for clearance) loses value without losing animals. The amount goes to livestock
 * write-downs (5040) against livestock inventory. Never edited; there is no write-up.
 */
@Injectable()
export class WriteDownsService {
  constructor(
    @Inject(TenantScope) private readonly scope: TenantScope,
    @Inject(LivestockLedger) private readonly ledger: LivestockLedger,
  ) {}

  create(req: AppRequest, input: CreateWriteDown): Promise<LivestockWriteDown> {
    return this.scope.run(
      req,
      'livestock.adjust',
      async (tx, ctx) => {
        const b = await lockBatch(tx, ctx, input.batchId);
        if (input.amount > b.value)
          throw new AppError('validation_failed', 'The write-down is more than the batch is carried at.', {
            value: b.value,
          });
        const number = await this.ledger.nextNumber(tx, 'livestock_write_down', 'LW');
        const rows = await tx.execute<{ id: string }>(sql`
          insert into livestock_write_downs (tenant_id, number, batch_id, amount, reason, created_by)
          values (${ctx.tenantId}::uuid, ${number}, ${input.batchId}::uuid, ${input.amount}, ${input.reason},
                  ${ctx.userId}::uuid)
          returning id`);
        const id = rows[0]!.id;
        await this.ledger.post(tx, {
          batchId: input.batchId,
          tankId: null,
          type: 'write_down',
          quantity: 0,
          inValue: input.amount,
          sourceType: 'livestock_write_down',
          sourceId: id,
        });
        await appendAudit(tx, {
          tenantId: ctx.tenantId,
          actorUserId: ctx.userId,
          action: 'livestock_write_down.created',
          entityType: 'livestock_write_down',
          entityId: id,
          metadata: { number, batchId: input.batchId, amount: input.amount, reason: input.reason },
          ip: ctx.ip,
        });
        await emitEvent(tx, ctx.tenantId, 'livestock.written_down', {
          writeDownId: id,
          batchId: input.batchId,
          amount: input.amount,
        });
        await postLivestockWriteDown(tx, ctx, id);
        return this.one(tx, ctx, id);
      },
      LIVESTOCK,
    );
  }

  list(req: AppRequest, q: z.infer<typeof writeDownQuery>) {
    const cursor = idCursor(q.cursor);
    return this.scope.run(
      req,
      LIVESTOCK_READ,
      async (tx, ctx) => {
        const rows = await tx.execute<WriteDownRow>(sql`${writeDownSelect}
          where w.tenant_id = ${ctx.tenantId}::uuid
            ${q.batchId ? sql`and w.batch_id = ${q.batchId}::uuid` : sql``}
            ${cursor ? sql`and w.id < ${cursor}::uuid` : sql``}
          order by w.id desc limit ${q.limit + 1}`);
        const currency = await this.ledger.currency(tx, ctx);
        const page = rows.slice(0, q.limit);
        return {
          items: page.map((r) => toWriteDown(r, currency)),
          nextCursor: rows.length > q.limit ? (page.at(-1)?.id ?? null) : null,
        };
      },
      LIVESTOCK,
    );
  }

  get(req: AppRequest, id: string): Promise<LivestockWriteDown> {
    return this.scope.run(req, LIVESTOCK_READ, (tx, ctx) => this.one(tx, ctx, id), LIVESTOCK);
  }

  private async one(tx: Tx, ctx: TenantCtx, id: string): Promise<LivestockWriteDown> {
    const rows = await tx.execute<WriteDownRow>(
      sql`${writeDownSelect} where w.tenant_id = ${ctx.tenantId}::uuid and w.id = ${id}::uuid`,
    );
    if (!rows[0]) throw new AppError('not_found');
    return toWriteDown(rows[0], await this.ledger.currency(tx, ctx));
  }
}

interface WriteDownRow extends Record<string, unknown> {
  id: string;
  number: string;
  batch_id: string;
  batch_number: string;
  listing_name: string;
  amount: string;
  value_after: string | null;
  reason: string;
  created_by_name: string | null;
  created_at: string;
}

const writeDownSelect = sql`
  select w.id, w.number, w.batch_id, b.number as batch_number, l.name as listing_name, w.amount,
         (select m.value_after from livestock_movements m
           where m.source_type = 'livestock_write_down' and m.source_id = w.id) as value_after,
         w.reason, u.name as created_by_name, w.created_at
  from livestock_write_downs w
  join livestock_batches b on b.id = w.batch_id
  join species_listings l on l.id = b.listing_id
  left join users u on u.id = w.created_by`;

function toWriteDown(r: WriteDownRow, currency: string): LivestockWriteDown {
  const after = Number(r.value_after ?? 0);
  return {
    id: r.id,
    number: r.number,
    batchId: r.batch_id,
    batchNumber: r.batch_number,
    listingName: r.listing_name,
    amount: Number(r.amount),
    valueBefore: after + Number(r.amount),
    valueAfter: after,
    reason: r.reason,
    currency,
    createdByName: r.created_by_name,
    createdAt: iso(r.created_at),
  };
}

@Controller('livestock/transfers')
export class TankTransfersController {
  constructor(@Inject(TankTransfersService) private readonly svc: TankTransfersService) {}

  @Post()
  @RequireIdempotency()
  create(@Body(new ZodPipe(createTankTransferRequest)) body: CreateTransfer, @Req() req: AppRequest) {
    return this.svc.create(req, body);
  }

  @Get()
  list(@Query(new ZodPipe(tankTransferQuery)) q: z.infer<typeof tankTransferQuery>, @Req() req: AppRequest) {
    return this.svc.list(req, q);
  }

  @Get(':id')
  get(@Param('id', new ZodPipe(uuid)) id: string, @Req() req: AppRequest) {
    return this.svc.get(req, id);
  }
}

@Controller('livestock/write-downs')
export class WriteDownsController {
  constructor(@Inject(WriteDownsService) private readonly svc: WriteDownsService) {}

  @Post()
  @RequireIdempotency()
  create(@Body(new ZodPipe(createWriteDownRequest)) body: CreateWriteDown, @Req() req: AppRequest) {
    return this.svc.create(req, body);
  }

  @Get()
  list(@Query(new ZodPipe(writeDownQuery)) q: z.infer<typeof writeDownQuery>, @Req() req: AppRequest) {
    return this.svc.list(req, q);
  }

  @Get(':id')
  get(@Param('id', new ZodPipe(uuid)) id: string, @Req() req: AppRequest) {
    return this.svc.get(req, id);
  }
}
