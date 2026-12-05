import { Body, Controller, Get, Inject, Injectable, Param, Post, Query, Req } from '@nestjs/common';
import {
  type Mortality,
  mortalityQuery,
  recordMortalityRequest,
  uuid,
  voidMortalityRequest,
} from '@abos/contracts';
import { appendAudit, emitEvent, type Tx } from '@abos/database';
import { sql } from 'drizzle-orm';
import type { z } from 'zod';
import { RequireIdempotency } from '../common/decorators.js';
import { AppError } from '../common/errors.js';
import type { AppRequest } from '../common/request.js';
import { type TenantCtx, TenantScope } from '../common/tenant-scope.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { postLivestockMortality, postLivestockMortalityVoid } from '../finance/posting.js';
import { idCursor, iso, LIVESTOCK, LIVESTOCK_READ, LivestockLedger } from './common.js';

type RecordMortality = z.infer<typeof recordMortalityRequest>;

/**
 * Mortality (spec §3.3, domain model §4). Recording it lowers the batch's head count in the same
 * transaction, so dead animals are never available, and books its cost by the tenant's policy (D-5).
 * A record entered by mistake is voided: the animals and their value come back by a reversing
 * movement and the journal entry is reversed; the record itself never changes otherwise.
 */
@Injectable()
export class MortalityService {
  constructor(
    @Inject(TenantScope) private readonly scope: TenantScope,
    @Inject(LivestockLedger) private readonly ledger: LivestockLedger,
  ) {}

  record(req: AppRequest, input: RecordMortality): Promise<Mortality> {
    return this.scope.run(
      req,
      'livestock.mortality.record',
      async (tx, ctx) => {
        const b = (
          await tx.execute<{
            status: string;
            warehouse_id: string;
            acquired_on: string;
            listing_id: string;
          }>(sql`
            select status, warehouse_id, acquired_on::text as acquired_on, listing_id from livestock_batches
            where tenant_id = ${ctx.tenantId}::uuid and id = ${input.batchId}::uuid`)
        )[0];
        if (!b) throw new AppError('not_found', 'Batch not found.');
        if (b.status === 'depleted') throw new AppError('invalid_status', 'This batch has no animals left.');

        let tankId: string | null;
        if (input.itemId) {
          const it = (
            await tx.execute<{ tank_id: string | null; batch_id: string }>(sql`
              select tank_id, batch_id from livestock_items
              where tenant_id = ${ctx.tenantId}::uuid and id = ${input.itemId}::uuid`)
          )[0];
          if (!it || it.batch_id !== input.batchId)
            throw new AppError('not_found', 'Animal not found in this batch.');
          if (input.tankId !== undefined && input.tankId !== it.tank_id)
            throw new AppError('validation_failed', 'That animal is in another tank.');
          tankId = it.tank_id;
        } else if (input.tankId !== undefined) {
          tankId = input.tankId;
        } else {
          const places = await tx.execute<{ tank_id: string | null }>(sql`
            select tank_id from livestock_positions
            where tenant_id = ${ctx.tenantId}::uuid and batch_id = ${input.batchId}::uuid and on_hand > 0`);
          if (places.length !== 1)
            throw new AppError('validation_failed', 'This batch is in more than one tank: name the tank.');
          tankId = places[0]!.tank_id;
        }

        const today = await this.ledger.today(tx, ctx, b.warehouse_id);
        const occurredOn = input.occurredOn ?? today;
        if (occurredOn > today) throw new AppError('validation_failed', 'The date is in the future.');
        if (occurredOn < b.acquired_on)
          throw new AppError('validation_failed', 'The date is before the batch was acquired.');
        const { mortalityPolicy } = await this.ledger.settings(tx, ctx);
        const number = await this.ledger.nextNumber(tx, 'livestock_mortality', 'MOR');
        const rows = await tx.execute<{ id: string }>(sql`
          insert into livestock_mortalities (tenant_id, number, batch_id, tank_id, item_id, quantity, occurred_on, cause,
                                             observations, policy, recorded_by)
          values (${ctx.tenantId}::uuid, ${number}, ${input.batchId}::uuid, ${tankId}::uuid, ${input.itemId}::uuid,
                  ${input.quantity}, ${occurredOn}::date, ${input.cause}, ${input.observations}, ${mortalityPolicy},
                  ${ctx.userId}::uuid)
          returning id`);
        const id = rows[0]!.id;
        await this.ledger.post(tx, {
          batchId: input.batchId,
          tankId,
          itemId: input.itemId,
          type: 'mortality',
          quantity: -input.quantity,
          sourceType: 'livestock_mortality',
          sourceId: id,
        });
        const m = await this.one(tx, ctx, id);
        await appendAudit(tx, {
          tenantId: ctx.tenantId,
          actorUserId: ctx.userId,
          action: 'livestock_mortality.recorded',
          entityType: 'livestock_mortality',
          entityId: id,
          metadata: {
            number,
            batchId: input.batchId,
            tankId,
            itemId: input.itemId,
            quantity: input.quantity,
            cause: input.cause,
            policy: mortalityPolicy,
            headCost: m.headCost,
            bookedLoss: m.bookedLoss,
          },
          ip: ctx.ip,
        });
        await emitEvent(tx, ctx.tenantId, 'livestock.mortality_recorded', {
          mortalityId: id,
          batchId: input.batchId,
          listingId: b.listing_id,
          tankId,
          quantity: input.quantity,
          cause: input.cause,
          headCost: m.headCost,
          bookedLoss: m.bookedLoss,
        });
        await postLivestockMortality(tx, ctx, id);
        return m;
      },
      LIVESTOCK,
    );
  }

  void(req: AppRequest, id: string, input: z.infer<typeof voidMortalityRequest>): Promise<Mortality> {
    return this.scope.run(
      req,
      'livestock.adjust',
      async (tx, ctx) => {
        const cur = await this.one(tx, ctx, id);
        if (cur.voidedAt) throw new AppError('invalid_status', 'This record is already voided.');
        await tx.execute(sql`
          update livestock_mortalities set voided_at = now(), voided_by = ${ctx.userId}::uuid, void_reason = ${input.reason}
          where tenant_id = ${ctx.tenantId}::uuid and id = ${id}::uuid`);
        await this.ledger.post(tx, {
          batchId: cur.batchId,
          tankId: cur.tankId,
          itemId: cur.itemId,
          type: 'mortality_void',
          quantity: cur.quantity,
          inValue: cur.bookedLoss,
          sourceType: 'livestock_mortality',
          sourceId: id,
        });
        await appendAudit(tx, {
          tenantId: ctx.tenantId,
          actorUserId: ctx.userId,
          action: 'livestock_mortality.voided',
          entityType: 'livestock_mortality',
          entityId: id,
          metadata: {
            number: cur.number,
            batchId: cur.batchId,
            quantity: cur.quantity,
            reason: input.reason,
          },
          ip: ctx.ip,
        });
        await emitEvent(tx, ctx.tenantId, 'livestock.mortality_voided', {
          mortalityId: id,
          batchId: cur.batchId,
          quantity: cur.quantity,
        });
        await postLivestockMortalityVoid(tx, ctx, id);
        return this.one(tx, ctx, id);
      },
      LIVESTOCK,
    );
  }

  get(req: AppRequest, id: string): Promise<Mortality> {
    return this.scope.run(req, LIVESTOCK_READ, (tx, ctx) => this.one(tx, ctx, id), LIVESTOCK);
  }

  list(req: AppRequest, q: z.infer<typeof mortalityQuery>) {
    const cursor = idCursor(q.cursor);
    return this.scope.run(
      req,
      LIVESTOCK_READ,
      async (tx, ctx) => {
        const filter = sql`
          ${q.batchId ? sql`and r.batch_id = ${q.batchId}::uuid` : sql``}
          ${q.listingId ? sql`and b.listing_id = ${q.listingId}::uuid` : sql``}
          ${q.warehouseId ? sql`and b.warehouse_id = ${q.warehouseId}::uuid` : sql``}
          ${q.cause ? sql`and r.cause = ${q.cause}` : sql``}
          ${q.from ? sql`and r.occurred_on >= ${q.from}::date` : sql``}
          ${q.to ? sql`and r.occurred_on <= ${q.to}::date` : sql``}
          ${q.includeVoided ? sql`` : sql`and r.voided_at is null`}`;
        const rows = await load(
          tx,
          ctx,
          sql`${filter} ${cursor ? sql`and r.id < ${cursor}::uuid` : sql``}`,
          q.limit + 1,
        );
        const totals = await load(tx, ctx, sql`${filter} and r.voided_at is null`, 100_000);
        const currency = await this.ledger.currency(tx, ctx);
        const page = rows.slice(0, q.limit).map((r) => toMortality(r, currency));
        const all = totals.map((r) => toMortality(r, currency));
        return {
          items: page,
          nextCursor: rows.length > q.limit ? (page.at(-1)?.id ?? null) : null,
          totals: {
            quantity: all.reduce((a, m) => a + m.quantity, 0),
            headCost: all.reduce((a, m) => a + m.headCost, 0),
            bookedLoss: all.reduce((a, m) => a + m.bookedLoss, 0),
          },
        };
      },
      LIVESTOCK,
    );
  }

  private async one(tx: Tx, ctx: TenantCtx, id: string): Promise<Mortality> {
    const r = (await load(tx, ctx, sql`and r.id = ${id}::uuid`, 1))[0];
    if (!r) throw new AppError('not_found');
    return toMortality(r, await this.ledger.currency(tx, ctx));
  }
}

interface Row extends Record<string, unknown> {
  id: string;
  number: string;
  batch_id: string;
  batch_number: string;
  listing_id: string;
  listing_name: string;
  warehouse_id: string;
  tank_id: string | null;
  tank_code: string | null;
  item_id: string | null;
  item_tag: string | null;
  quantity: number;
  occurred_on: string;
  cause: Mortality['cause'];
  observations: string | null;
  policy: Mortality['policy'];
  recorded_by: string | null;
  recorded_by_name: string | null;
  created_at: string;
  voided_at: string | null;
  voided_by_name: string | null;
  void_reason: string | null;
  m_value: string;
  m_unit_cost: string;
  m_on_hand_after: number;
  m_value_after: string;
}

function load(tx: Tx, ctx: TenantCtx, where: ReturnType<typeof sql>, limit: number) {
  return tx.execute<Row>(sql`
    select r.id, r.number, r.batch_id, b.number as batch_number, b.listing_id, l.name as listing_name, b.warehouse_id,
           r.tank_id, t.code as tank_code, r.item_id, i.tag as item_tag, r.quantity, r.occurred_on::text as occurred_on,
           r.cause, r.observations, r.policy, r.recorded_by, ru.name as recorded_by_name, r.created_at, r.voided_at,
           vu.name as voided_by_name, r.void_reason,
           m.value as m_value, m.unit_cost as m_unit_cost, m.on_hand_after as m_on_hand_after,
           m.value_after as m_value_after
    from livestock_mortalities r
    join livestock_batches b on b.id = r.batch_id
    join species_listings l on l.id = b.listing_id
    join livestock_movements m on m.source_type = 'livestock_mortality' and m.source_id = r.id and m.type = 'mortality'
    left join tanks t on t.id = r.tank_id
    left join livestock_items i on i.id = r.item_id
    left join users ru on ru.id = r.recorded_by
    left join users vu on vu.id = r.voided_by
    where r.tenant_id = ${ctx.tenantId}::uuid ${where}
    order by r.id desc
    limit ${limit}`);
}

/** round(a × b / c), half up, exact. */
function mulDiv(a: number, b: number, c: number): number {
  if (c === 0) return 0;
  const p = BigInt(a) * BigInt(b);
  const C = BigInt(c);
  return Number((p * 2n + C) / (2n * C));
}

function toMortality(r: Row, currency: string): Mortality {
  const quantity = Number(r.quantity);
  const value = Number(r.m_value); // ≤ 0
  const onHandAfter = Number(r.m_on_hand_after);
  const valueAfter = Number(r.m_value_after);
  const onHandBefore = onHandAfter + quantity;
  const valueBefore = valueAfter - value;
  return {
    id: r.id,
    number: r.number,
    batchId: r.batch_id,
    batchNumber: r.batch_number,
    listingId: r.listing_id,
    listingName: r.listing_name,
    warehouseId: r.warehouse_id,
    tankId: r.tank_id,
    tankCode: r.tank_code,
    itemId: r.item_id,
    itemTag: r.item_tag,
    quantity,
    occurredOn: r.occurred_on,
    cause: r.cause,
    observations: r.observations,
    policy: r.policy,
    currency,
    unitCostBefore: Number(r.m_unit_cost),
    headCost: quantity === onHandBefore ? valueBefore : mulDiv(valueBefore, quantity, onHandBefore),
    bookedLoss: -value,
    unitCostAfter: onHandAfter > 0 ? Math.round(valueAfter / onHandAfter) : null,
    recordedBy: r.recorded_by,
    recordedByName: r.recorded_by_name,
    createdAt: iso(r.created_at),
    voidedAt: r.voided_at ? iso(r.voided_at) : null,
    voidedByName: r.voided_by_name,
    voidReason: r.void_reason,
  };
}

@Controller('livestock/mortality')
export class MortalityController {
  constructor(@Inject(MortalityService) private readonly svc: MortalityService) {}

  @Get()
  list(@Query(new ZodPipe(mortalityQuery)) q: z.infer<typeof mortalityQuery>, @Req() req: AppRequest) {
    return this.svc.list(req, q);
  }

  @Post()
  @RequireIdempotency()
  record(@Body(new ZodPipe(recordMortalityRequest)) body: RecordMortality, @Req() req: AppRequest) {
    return this.svc.record(req, body);
  }

  @Get(':id')
  get(@Param('id', new ZodPipe(uuid)) id: string, @Req() req: AppRequest) {
    return this.svc.get(req, id);
  }

  @Post(':id/void')
  @RequireIdempotency()
  void(
    @Param('id', new ZodPipe(uuid)) id: string,
    @Body(new ZodPipe(voidMortalityRequest)) body: z.infer<typeof voidMortalityRequest>,
    @Req() req: AppRequest,
  ) {
    return this.svc.void(req, id, body);
  }
}
