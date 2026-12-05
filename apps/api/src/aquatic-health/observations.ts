import { Body, Controller, Get, Inject, Injectable, Param, Post, Query, Req } from '@nestjs/common';
import { type Observation, observationQuery, recordObservationRequest, uuid } from '@abos/contracts';
import { appendAudit, emitEvent, type Tx } from '@abos/database';
import { sql } from 'drizzle-orm';
import type { z } from 'zod';
import { AppError } from '../common/errors.js';
import type { AppRequest } from '../common/request.js';
import { type TenantCtx, TenantScope } from '../common/tenant-scope.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { LivestockLedger } from '../livestock/common.js';
import { HEALTH, HEALTH_READ, idCursor, iso, pastMoment } from './common.js';

/**
 * Health observations (spec §3.5 health assessments and symptom records; Milestone 7a). A person
 * records the signs they see on a batch, an animal or a tank's batch. These are observations, not a
 * diagnosis; they never change stock or status by themselves.
 */
@Injectable()
export class ObservationsService {
  constructor(
    @Inject(TenantScope) private readonly scope: TenantScope,
    @Inject(LivestockLedger) private readonly ledger: LivestockLedger,
  ) {}

  record(req: AppRequest, input: z.infer<typeof recordObservationRequest>): Promise<Observation> {
    return this.scope.run(req, 'health.record', (tx, ctx) => this.recordIn(tx, ctx, input), HEALTH);
  }

  /**
   * Records an observation in the caller's transaction. Also used when a person confirms an
   * observation the health assistant proposed (ADR-034); the caller has checked health.record.
   */
  async recordIn(tx: Tx, ctx: TenantCtx, input: z.infer<typeof recordObservationRequest>): Promise<Observation> {
    const b = (
      await tx.execute<{ status: string; on_hand: number; warehouse_id: string }>(sql`
        select status, on_hand, warehouse_id from livestock_batches
        where tenant_id = ${ctx.tenantId}::uuid and id = ${input.batchId}::uuid`)
    )[0];
    if (!b) throw new AppError('not_found', 'Batch not found.');
    if (b.status === 'depleted') throw new AppError('invalid_status', 'This batch has no animals left.');
    if (input.affectedCount !== null && input.affectedCount > b.on_hand)
      throw new AppError('validation_failed', 'More animals affected than the batch has.');

    let tankId = input.tankId ?? null;
    if (input.itemId) {
      const it = (
        await tx.execute<{ batch_id: string; tank_id: string | null; status: string }>(sql`
          select batch_id, tank_id, status from livestock_items
          where tenant_id = ${ctx.tenantId}::uuid and id = ${input.itemId}::uuid`)
      )[0];
      if (!it || it.batch_id !== input.batchId)
        throw new AppError('not_found', 'Animal not found in this batch.');
      if (it.status !== 'alive')
        throw new AppError('invalid_status', 'That animal is not alive in stock.');
      if (tankId !== null && tankId !== it.tank_id)
        throw new AppError('validation_failed', 'That animal is in another tank.');
      tankId = it.tank_id;
    } else if (tankId) {
      const at = await tx.execute(sql`
        select 1 from livestock_positions
        where tenant_id = ${ctx.tenantId}::uuid and batch_id = ${input.batchId}::uuid and tank_id = ${tankId}::uuid
          and on_hand > 0`);
      if (at.length === 0)
        throw new AppError('validation_failed', 'The batch has no animals in that tank.');
    } else {
      const places = await tx.execute<{ tank_id: string | null }>(sql`
        select tank_id from livestock_positions
        where tenant_id = ${ctx.tenantId}::uuid and batch_id = ${input.batchId}::uuid and on_hand > 0`);
      if (places.length === 1) tankId = places[0]!.tank_id;
    }

    const number = await this.ledger.nextNumber(tx, 'health_observation', 'HO');
    const rows = await tx.execute<{ id: string }>(sql`
      insert into health_observations (tenant_id, number, batch_id, tank_id, item_id, observed_at, symptoms, severity,
                                       affected_count, notes, recorded_by)
      values (${ctx.tenantId}::uuid, ${number}, ${input.batchId}::uuid, ${tankId}::uuid, ${input.itemId ?? null}::uuid,
              ${pastMoment(input.observedAt)}::timestamptz,
              ${sql.raw(`array[${input.symptoms.map((s) => `'${s}'`).join(',')}]::text[]`)},
              ${input.severity}, ${input.affectedCount}, ${input.notes}, ${ctx.userId}::uuid)
      returning id`);
    const id = rows[0]!.id;
    await appendAudit(tx, {
      tenantId: ctx.tenantId,
      actorUserId: ctx.userId,
      action: 'health_observation.recorded',
      entityType: 'health_observation',
      entityId: id,
      metadata: {
        number,
        batchId: input.batchId,
        tankId,
        severity: input.severity,
        symptoms: input.symptoms,
      },
      ip: ctx.ip,
    });
    await emitEvent(tx, ctx.tenantId, 'health.observation_recorded', {
      observationId: id,
      batchId: input.batchId,
      severity: input.severity,
      symptoms: input.symptoms,
    });
    return this.one(tx, ctx, id);
  }

  get(req: AppRequest, id: string): Promise<Observation> {
    return this.scope.run(req, HEALTH_READ, (tx, ctx) => this.one(tx, ctx, id), HEALTH);
  }

  list(req: AppRequest, q: z.infer<typeof observationQuery>) {
    const cursor = idCursor(q.cursor);
    return this.scope.run(
      req,
      HEALTH_READ,
      async (tx, ctx) => {
        const items = await loadObservations(
          tx,
          ctx,
          sql`${q.batchId ? sql`and o.batch_id = ${q.batchId}::uuid` : sql``}
            ${q.tankId ? sql`and o.tank_id = ${q.tankId}::uuid` : sql``}
            ${q.warehouseId ? sql`and b.warehouse_id = ${q.warehouseId}::uuid` : sql``}
            ${q.severity ? sql`and o.severity = ${q.severity}` : sql``}
            ${q.from ? sql`and o.observed_at >= ${q.from}::date` : sql``}
            ${q.to ? sql`and o.observed_at < ${q.to}::date + 1` : sql``}
            ${cursor ? sql`and o.id < ${cursor}::uuid` : sql``}`,
          q.limit + 1,
        );
        const page = items.slice(0, q.limit);
        return { items: page, nextCursor: items.length > q.limit ? (page.at(-1)?.id ?? null) : null };
      },
      HEALTH,
    );
  }

  private async one(tx: Tx, ctx: TenantCtx, id: string): Promise<Observation> {
    const o = (await loadObservations(tx, ctx, sql`and o.id = ${id}::uuid`))[0];
    if (!o) throw new AppError('not_found');
    return o;
  }
}

async function loadObservations(
  tx: Tx,
  ctx: Pick<TenantCtx, 'tenantId'>,
  where: ReturnType<typeof sql>,
  limit = 100,
): Promise<Observation[]> {
  const rows = await tx.execute<{
    id: string;
    number: string;
    batch_id: string;
    batch_number: string;
    listing_name: string;
    warehouse_id: string;
    tank_id: string | null;
    tank_code: string | null;
    item_id: string | null;
    observed_at: string;
    symptoms: Observation['symptoms'];
    severity: Observation['severity'];
    affected_count: number | null;
    notes: string | null;
    recorded_by_name: string | null;
    created_at: string;
  }>(sql`
    select o.*, b.number as batch_number, l.name as listing_name, b.warehouse_id, t.code as tank_code,
           u.name as recorded_by_name
    from health_observations o
    join livestock_batches b on b.id = o.batch_id
    join species_listings l on l.id = b.listing_id
    left join tanks t on t.id = o.tank_id
    left join users u on u.id = o.recorded_by
    where o.tenant_id = ${ctx.tenantId}::uuid ${where}
    order by o.id desc
    limit ${limit}`);
  return rows.map((r) => ({
    id: r.id,
    number: r.number,
    batchId: r.batch_id,
    batchNumber: r.batch_number,
    listingName: r.listing_name,
    warehouseId: r.warehouse_id,
    tankId: r.tank_id,
    tankCode: r.tank_code,
    itemId: r.item_id,
    observedAt: iso(r.observed_at),
    symptoms: r.symptoms,
    severity: r.severity,
    affectedCount: r.affected_count,
    notes: r.notes,
    recordedByName: r.recorded_by_name,
    createdAt: iso(r.created_at),
  }));
}

@Controller('health/observations')
export class ObservationsController {
  constructor(@Inject(ObservationsService) private readonly svc: ObservationsService) {}

  @Post()
  record(
    @Body(new ZodPipe(recordObservationRequest)) body: z.infer<typeof recordObservationRequest>,
    @Req() req: AppRequest,
  ) {
    return this.svc.record(req, body);
  }

  @Get()
  list(@Query(new ZodPipe(observationQuery)) q: z.infer<typeof observationQuery>, @Req() req: AppRequest) {
    return this.svc.list(req, q);
  }

  @Get(':id')
  get(@Param('id', new ZodPipe(uuid)) id: string, @Req() req: AppRequest) {
    return this.svc.get(req, id);
  }
}
