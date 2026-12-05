import { Body, Controller, Get, Inject, Injectable, Param, Post, Query, Req } from '@nestjs/common';
import {
  addDoseRequest,
  closeTreatmentRequest,
  startTreatmentRequest,
  TREATMENT_OUTCOMES,
  type Treatment,
  treatmentQuery,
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
import { postTreatmentDose } from '../finance/posting.js';
import { allocate, LedgerService, toMilli } from '../inventory/ledger.js';
import { FryLedger } from '../breeding/common.js';
import { LivestockLedger } from '../livestock/common.js';
import { localDate } from '../tanks/common.js';
import { HEALTH, HEALTH_READ, idCursor, iso, pastMoment } from './common.js';

type Start = z.infer<typeof startTreatmentRequest>;
type Dose = z.infer<typeof addDoseRequest>;
type Close = z.infer<typeof closeTreatmentRequest>;

/**
 * Treatments (spec §3.5 treatment history, medication records, recovery tracking; Milestone 7a).
 *
 * Starting a treatment puts its batches in `sick`, so they are never sold while treated (a
 * quarantined batch keeps its quarantine end date). Each dose records what a person gave, in their
 * words: ABOS suggests no medication and no dose (ADR-010). A dose taken from stock moves the product
 * out of the treatment's warehouse and adds its cost to the treated batches' cost pools, split by
 * live heads, with a journal from inventory to livestock inventory. Closing records the outcome and,
 * by default, returns batches still sick to the status they had before.
 */
@Injectable()
export class TreatmentsService {
  constructor(
    @Inject(TenantScope) private readonly scope: TenantScope,
    @Inject(LivestockLedger) private readonly livestock: LivestockLedger,
    @Inject(LedgerService) private readonly stock: LedgerService,
    @Inject(FryLedger) private readonly fry: FryLedger,
  ) {}

  start(req: AppRequest, input: Start): Promise<Treatment> {
    return this.scope.run(
      req,
      'health.treat',
      async (tx, ctx) => {
        let batchIds = input.batchIds ?? [];
        let fryIds = input.fryBatchIds ?? [];
        let tankId: string | null = null;
        if (input.tankId) {
          const t = (
            await tx.execute<{ status: string }>(sql`
              select status from tanks where tenant_id = ${ctx.tenantId}::uuid and id = ${input.tankId}::uuid`)
          )[0];
          if (!t) throw new AppError('not_found', 'Tank not found.');
          tankId = input.tankId;
          batchIds = (
            await tx.execute<{ batch_id: string }>(sql`
              select distinct batch_id from livestock_positions
              where tenant_id = ${ctx.tenantId}::uuid and tank_id = ${input.tankId}::uuid and on_hand > 0
              order by batch_id`)
          ).map((r) => r.batch_id);
          // Fry batches (breeding) in the tank are treated with it.
          const breeding = await tx.execute<{ ok: boolean }>(sql`select app_has_feature('breeding') as ok`);
          fryIds = breeding[0]?.ok ? await this.fry.inTank(tx, ctx, input.tankId) : [];
          if (batchIds.length === 0 && fryIds.length === 0)
            throw new AppError('validation_failed', 'There are no animals in that tank.');
        }
        const batches =
          batchIds.length === 0
            ? []
            : await tx.execute<{
                id: string;
                number: string;
                status: string;
                on_hand: number;
                warehouse_id: string;
              }>(sql`
                select id, number, status, on_hand, warehouse_id from livestock_batches
                where tenant_id = ${ctx.tenantId}::uuid and id in (${sql.join(
                  batchIds.map((i) => sql`${i}::uuid`),
                  sql`, `,
                )})
                order by id for update`);
        if (batches.length !== batchIds.length) throw new AppError('not_found', 'A batch was not found.');
        const fry = await this.fry.forTreatment(tx, ctx, fryIds);
        const warehouseId = batches[0]?.warehouse_id ?? fry[0]!.warehouseId;
        for (const b of batches) {
          if (b.status === 'depleted')
            throw new AppError('invalid_status', `${b.number} has no animals left.`);
          if (b.warehouse_id !== warehouseId)
            throw new AppError('validation_failed', 'Every batch of a treatment must be in one warehouse.');
        }
        if (fry.some((f) => f.warehouseId !== warehouseId))
          throw new AppError('validation_failed', 'Every batch of a treatment must be in one warehouse.');
        const busyFry = await tx.execute<{ number: string }>(sql`
          select f.number from treatment_fry_batches tf
          join livestock_treatments t on t.id = tf.treatment_id
          join fry_batches f on f.id = tf.fry_batch_id
          where tf.tenant_id = ${ctx.tenantId}::uuid and t.status = 'active'
            and tf.fry_batch_id = any(${sql.raw(`'{${fryIds.join(',')}}'::uuid[]`)})`);
        if (busyFry.length > 0)
          throw new AppError(
            'invalid_status',
            `${busyFry.map((b) => b.number).join(', ')} is already being treated.`,
          );
        const busy = await tx.execute<{ number: string }>(sql`
          select b.number from treatment_batches tb
          join livestock_treatments t on t.id = tb.treatment_id
          join livestock_batches b on b.id = tb.batch_id
          where tb.tenant_id = ${ctx.tenantId}::uuid and t.status = 'active'
            and tb.batch_id = any(${sql.raw(`'{${batchIds.join(',')}}'::uuid[]`)})`);
        if (busy.length > 0)
          throw new AppError(
            'invalid_status',
            `${busy.map((b) => b.number).join(', ')} is already being treated.`,
          );
        if (input.observationId) {
          const o = await tx.execute(sql`
            select 1 from health_observations
            where tenant_id = ${ctx.tenantId}::uuid and id = ${input.observationId}::uuid`);
          if (o.length === 0) throw new AppError('not_found', 'Observation not found.');
        }

        const number = await this.livestock.nextNumber(tx, 'livestock_treatment', 'TR');
        const rows = await tx.execute<{ id: string }>(sql`
          insert into livestock_treatments (tenant_id, number, warehouse_id, tank_id, reason, observation_id, started_at,
                                            started_by, notes)
          values (${ctx.tenantId}::uuid, ${number}, ${warehouseId}::uuid, ${tankId}::uuid, ${input.reason},
                  ${input.observationId ?? null}::uuid, ${pastMoment(input.startedAt)}::timestamptz,
                  ${ctx.userId}::uuid, ${input.notes})
          returning id`);
        const id = rows[0]!.id;
        for (const b of batches) {
          await tx.execute(sql`
            insert into treatment_batches (tenant_id, treatment_id, batch_id, heads_at_start, previous_status)
            values (${ctx.tenantId}::uuid, ${id}::uuid, ${b.id}::uuid, ${b.on_hand}, ${b.status})`);
          if (b.status !== 'sick')
            await this.setStatus(tx, ctx, b.id, b.status, 'sick', `Treatment ${number}: ${input.reason}`);
        }
        for (const f of fry)
          await tx.execute(sql`
            insert into treatment_fry_batches (tenant_id, treatment_id, fry_batch_id, count_at_start)
            values (${ctx.tenantId}::uuid, ${id}::uuid, ${f.id}::uuid, ${f.count})`);
        await appendAudit(tx, {
          tenantId: ctx.tenantId,
          actorUserId: ctx.userId,
          action: 'treatment.started',
          entityType: 'livestock_treatment',
          entityId: id,
          metadata: { number, batchIds, fryBatchIds: fryIds, tankId, reason: input.reason },
          ip: ctx.ip,
        });
        await emitEvent(tx, ctx.tenantId, 'health.treatment_started', { treatmentId: id, batchIds, tankId });
        return this.load(tx, ctx, id);
      },
      HEALTH,
    );
  }

  addDose(req: AppRequest, id: string, input: Dose): Promise<Treatment> {
    return this.scope.run(
      req,
      'health.treat',
      async (tx, ctx) => {
        const t = (
          await tx.execute<{ status: string; started_at: string; warehouse_id: string; number: string }>(sql`
            select status, started_at, warehouse_id, number from livestock_treatments
            where tenant_id = ${ctx.tenantId}::uuid and id = ${id}::uuid for update`)
        )[0];
        if (!t) throw new AppError('not_found');
        if (t.status !== 'active') throw new AppError('invalid_status', 'This treatment is closed.');
        const givenAt = pastMoment(input.givenAt);
        if (new Date(givenAt) < new Date(t.started_at))
          throw new AppError('validation_failed', 'The dose is before the treatment started.');

        // Where the cost goes: the treatment's batches with live animals, by head count.
        const live = await tx.execute<{ batch_id: string; on_hand: number }>(sql`
          select b.id as batch_id, b.on_hand from treatment_batches tb
          join livestock_batches b on b.id = tb.batch_id
          where tb.tenant_id = ${ctx.tenantId}::uuid and tb.treatment_id = ${id}::uuid and b.on_hand > 0
          order by b.id`);
        // Fry batches treated with the course carry their share by head count too (Milestone 7b).
        const fryLive = await tx.execute<{ fry_batch_id: string; count: number }>(sql`
          select f.id as fry_batch_id, f.count from treatment_fry_batches tf
          join fry_batches f on f.id = tf.fry_batch_id
          where tf.tenant_id = ${ctx.tenantId}::uuid and tf.treatment_id = ${id}::uuid and f.status = 'active'
            and f.count > 0
          order by f.id for update of f`);
        const variant = input.stock
          ? (await this.stock.variants(tx, ctx, [input.stock.variantId])).get(input.stock.variantId)!
          : null;
        if (input.stock && live.length === 0 && fryLive.length === 0)
          throw new AppError('validation_failed', 'No animals of this treatment are left to carry the cost.');

        const rows = await tx.execute<{ id: string }>(sql`
          insert into treatment_doses (tenant_id, treatment_id, given_at, medication, amount, variant_id, quantity, notes,
                                       recorded_by)
          values (${ctx.tenantId}::uuid, ${id}::uuid, ${givenAt}::timestamptz, ${input.medication}, ${input.amount},
                  ${input.stock?.variantId ?? null}::uuid, ${input.stock?.quantity ?? null}, ${input.notes},
                  ${ctx.userId}::uuid)
          returning id`);
        const doseId = rows[0]!.id;

        let cost = 0;
        if (input.stock && variant) {
          const moved = await this.stock.remove(tx, ctx, {
            variantId: variant.id,
            warehouseId: t.warehouse_id,
            lotId: input.stock.lotId ?? null,
            trackExpiry: variant.trackExpiry,
            milli: toMilli(input.stock.quantity),
            type: 'treatment_use',
            sourceType: 'livestock_treatment',
            sourceId: id,
            sourceLineId: doseId,
          });
          cost = -moved.reduce((a, m) => a + m.value, 0);
          if (cost > 0) {
            const shares = allocate(cost, [...live.map((l) => l.on_hand), ...fryLive.map((f) => f.count)]);
            const givenOn = await localDate(tx, ctx, t.warehouse_id, givenAt);
            for (const [i, f] of fryLive.entries()) {
              const share = shares[live.length + i]!;
              if (share <= 0) continue;
              await this.fry.post(tx, ctx, {
                fryBatchId: f.fry_batch_id,
                type: 'treatment_cost',
                quantity: 0,
                value: share,
                occurredOn: givenOn,
                sourceType: 'treatment_dose',
                sourceId: doseId,
                note: `${t.number}: ${input.medication}`.slice(0, 300),
              });
            }
            for (const [i, l] of live.entries()) {
              if (shares[i]! <= 0) continue;
              await this.livestock.post(tx, {
                batchId: l.batch_id,
                tankId: null,
                type: 'treatment_cost',
                quantity: 0,
                inValue: shares[i]!,
                sourceType: 'livestock_treatment',
                sourceId: id,
                sourceLineId: doseId,
              });
            }
            await tx.execute(sql`
              update treatment_doses set cost = ${cost} where tenant_id = ${ctx.tenantId}::uuid and id = ${doseId}::uuid`);
            await postTreatmentDose(tx, ctx, doseId);
          }
        }
        await appendAudit(tx, {
          tenantId: ctx.tenantId,
          actorUserId: ctx.userId,
          action: 'treatment.dose_recorded',
          entityType: 'livestock_treatment',
          entityId: id,
          metadata: {
            doseId,
            medication: input.medication,
            amount: input.amount,
            variantId: input.stock?.variantId ?? null,
            quantity: input.stock?.quantity ?? null,
            cost,
          },
          ip: ctx.ip,
        });
        await emitEvent(tx, ctx.tenantId, 'health.dose_recorded', { treatmentId: id, doseId, cost });
        return this.load(tx, ctx, id);
      },
      HEALTH,
    );
  }

  close(req: AppRequest, id: string, input: Close): Promise<Treatment> {
    return this.scope.run(
      req,
      'health.treat',
      async (tx, ctx) => {
        const t = (
          await tx.execute<{ status: string; number: string }>(sql`
            select status, number from livestock_treatments
            where tenant_id = ${ctx.tenantId}::uuid and id = ${id}::uuid for update`)
        )[0];
        if (!t) throw new AppError('not_found');
        if (t.status !== 'active') throw new AppError('invalid_status', 'This treatment is already closed.');
        if (input.batches === 'previous') {
          const batches = await tx.execute<{
            batch_id: string;
            previous_status: string;
            status: string;
            quarantine_until: string | null;
          }>(sql`
            select tb.batch_id, tb.previous_status, b.status, b.quarantine_until::text as quarantine_until
            from treatment_batches tb join livestock_batches b on b.id = tb.batch_id
            where tb.tenant_id = ${ctx.tenantId}::uuid and tb.treatment_id = ${id}::uuid
            order by tb.batch_id for update of b`);
          for (const b of batches) {
            if (b.status !== 'sick' || b.previous_status === 'sick') continue;
            // Quarantine resumes with its end date; without one the batch waits on hold for a person.
            const to =
              b.previous_status === 'quarantine' && b.quarantine_until === null
                ? 'on_hold'
                : b.previous_status;
            await this.setStatus(
              tx,
              ctx,
              b.batch_id,
              'sick',
              to,
              `Treatment ${t.number} closed: ${TREATMENT_OUTCOMES[input.outcome]}`,
            );
          }
        }
        await tx.execute(sql`
          update livestock_treatments
          set status = 'closed', closed_at = now(), closed_by = ${ctx.userId}::uuid, outcome = ${input.outcome},
              closing_notes = ${input.notes}
          where tenant_id = ${ctx.tenantId}::uuid and id = ${id}::uuid`);
        await appendAudit(tx, {
          tenantId: ctx.tenantId,
          actorUserId: ctx.userId,
          action: 'treatment.closed',
          entityType: 'livestock_treatment',
          entityId: id,
          metadata: { number: t.number, outcome: input.outcome, batches: input.batches },
          ip: ctx.ip,
        });
        await emitEvent(tx, ctx.tenantId, 'health.treatment_closed', {
          treatmentId: id,
          outcome: input.outcome,
        });
        return this.load(tx, ctx, id);
      },
      HEALTH,
    );
  }

  get(req: AppRequest, id: string): Promise<Treatment> {
    return this.scope.run(req, HEALTH_READ, (tx, ctx) => this.load(tx, ctx, id), HEALTH);
  }

  list(req: AppRequest, q: z.infer<typeof treatmentQuery>) {
    const cursor = idCursor(q.cursor);
    return this.scope.run(
      req,
      HEALTH_READ,
      async (tx, ctx) => {
        const rows = await tx.execute<{
          id: string;
          number: string;
          status: Treatment['status'];
          warehouse_id: string;
          tank_code: string | null;
          reason: string;
          batch_numbers: string[];
          fry_numbers: string[] | null;
          started_at: string;
          closed_at: string | null;
          outcome: Treatment['outcome'];
          dose_count: string;
          total_cost: string;
        }>(sql`
          select t.id, t.number, t.status, t.warehouse_id, tk.code as tank_code, t.reason, t.started_at, t.closed_at,
                 t.outcome,
                 (select array_agg(b.number order by b.number) from treatment_batches tb
                    join livestock_batches b on b.id = tb.batch_id where tb.treatment_id = t.id) as batch_numbers,
                 (select array_agg(f.number order by f.number) from treatment_fry_batches tf
                    join fry_batches f on f.id = tf.fry_batch_id where tf.treatment_id = t.id) as fry_numbers,
                 (select count(*) from treatment_doses d where d.treatment_id = t.id) as dose_count,
                 (select coalesce(sum(d.cost), 0) from treatment_doses d where d.treatment_id = t.id) as total_cost
          from livestock_treatments t
          left join tanks tk on tk.id = t.tank_id
          where t.tenant_id = ${ctx.tenantId}::uuid
            ${q.status ? sql`and t.status = ${q.status}` : sql``}
            ${q.warehouseId ? sql`and t.warehouse_id = ${q.warehouseId}::uuid` : sql``}
            ${q.batchId ? sql`and exists (select 1 from treatment_batches tb where tb.treatment_id = t.id and tb.batch_id = ${q.batchId}::uuid)` : sql``}
            ${
              q.tankId
                ? sql`and (t.tank_id = ${q.tankId}::uuid or exists (
                    select 1 from treatment_batches tb join livestock_positions ps on ps.batch_id = tb.batch_id
                    where tb.treatment_id = t.id and ps.tank_id = ${q.tankId}::uuid and ps.on_hand > 0))`
                : sql``
            }
            ${cursor ? sql`and t.id < ${cursor}::uuid` : sql``}
          order by t.id desc
          limit ${q.limit + 1}`);
        const page = rows.slice(0, q.limit);
        return {
          items: page.map((r) => ({
            id: r.id,
            number: r.number,
            status: r.status,
            warehouseId: r.warehouse_id,
            tankCode: r.tank_code,
            reason: r.reason,
            batchNumbers: r.batch_numbers ?? [],
            fryBatchNumbers: r.fry_numbers ?? [],
            startedAt: iso(r.started_at),
            closedAt: r.closed_at ? iso(r.closed_at) : null,
            outcome: r.outcome,
            doseCount: Number(r.dose_count),
            totalCost: Number(r.total_cost),
          })),
          nextCursor: rows.length > q.limit ? (page.at(-1)?.id ?? null) : null,
        };
      },
      HEALTH,
    );
  }

  /** A status change made by a treatment, recorded like any other (livestock_status_events). */
  private async setStatus(tx: Tx, ctx: TenantCtx, batchId: string, from: string, to: string, reason: string) {
    await tx.execute(sql`
      update livestock_batches set status = ${to}
      where tenant_id = ${ctx.tenantId}::uuid and id = ${batchId}::uuid`);
    await tx.execute(sql`
      insert into livestock_status_events (tenant_id, batch_id, from_status, to_status, reason, quarantine_until,
                                           actor_user_id)
      select ${ctx.tenantId}::uuid, ${batchId}::uuid, ${from}, ${to}, ${reason.slice(0, 500)},
             case when ${to} = 'quarantine' then b.quarantine_until end, ${ctx.userId}::uuid
      from livestock_batches b where b.id = ${batchId}::uuid`);
    await emitEvent(tx, ctx.tenantId, 'livestock.status_changed', {
      batchId,
      fromStatus: from,
      toStatus: to,
      earlyRelease: false,
    });
  }

  private async load(tx: Tx, ctx: TenantCtx, id: string): Promise<Treatment> {
    const t = (
      await tx.execute<{
        id: string;
        number: string;
        status: Treatment['status'];
        warehouse_id: string;
        tank_id: string | null;
        tank_code: string | null;
        reason: string;
        observation_id: string | null;
        started_at: string;
        started_by_name: string | null;
        closed_at: string | null;
        closed_by_name: string | null;
        outcome: Treatment['outcome'];
        closing_notes: string | null;
        notes: string | null;
      }>(sql`
        select t.*, tk.code as tank_code, su.name as started_by_name, cu.name as closed_by_name
        from livestock_treatments t
        left join tanks tk on tk.id = t.tank_id
        left join users su on su.id = t.started_by
        left join users cu on cu.id = t.closed_by
        where t.tenant_id = ${ctx.tenantId}::uuid and t.id = ${id}::uuid`)
    )[0];
    if (!t) throw new AppError('not_found');
    const batches = await tx.execute<{
      batch_id: string;
      number: string;
      listing_name: string;
      heads_at_start: number;
      on_hand: number;
      previous_status: string;
      status: string;
      deaths: string;
      cost: string;
    }>(sql`
      select tb.batch_id, b.number, l.name as listing_name, tb.heads_at_start, b.on_hand, tb.previous_status, b.status,
             (select coalesce(sum(m.quantity), 0) from livestock_mortalities m
               where m.batch_id = b.id and m.voided_at is null
                 and m.created_at >= ${t.started_at}::timestamptz) as deaths,
             (select coalesce(sum(mv.value), 0) from livestock_movements mv
               where mv.batch_id = b.id and mv.source_type = 'livestock_treatment' and mv.source_id = ${id}::uuid) as cost
      from treatment_batches tb
      join livestock_batches b on b.id = tb.batch_id
      join species_listings l on l.id = b.listing_id
      where tb.tenant_id = ${ctx.tenantId}::uuid and tb.treatment_id = ${id}::uuid
      order by b.number`);
    const fryBatches = await tx.execute<{
      fry_batch_id: string;
      number: string;
      listing_name: string;
      count_at_start: number;
      count: number;
      cost: string;
    }>(sql`
      select tf.fry_batch_id, f.number, l.name as listing_name, tf.count_at_start, f.count,
             (select coalesce(sum(e.value), 0) from fry_batch_entries e
               where e.fry_batch_id = f.id and e.type = 'treatment_cost' and e.source_type = 'treatment_dose'
                 and e.source_id in (select d.id from treatment_doses d where d.treatment_id = ${id}::uuid)) as cost
      from treatment_fry_batches tf
      join fry_batches f on f.id = tf.fry_batch_id
      join species_listings l on l.id = f.listing_id
      where tf.tenant_id = ${ctx.tenantId}::uuid and tf.treatment_id = ${id}::uuid
      order by f.number`);
    const doses = await tx.execute<{
      id: string;
      given_at: string;
      medication: string;
      amount: string | null;
      variant_id: string | null;
      sku: string | null;
      product_name: string | null;
      quantity: string | null;
      cost: string;
      notes: string | null;
      recorded_by_name: string | null;
      created_at: string;
    }>(sql`
      select d.*, v.sku, p.name as product_name, u.name as recorded_by_name
      from treatment_doses d
      left join product_variants v on v.id = d.variant_id
      left join products p on p.id = v.product_id
      left join users u on u.id = d.recorded_by
      where d.tenant_id = ${ctx.tenantId}::uuid and d.treatment_id = ${id}::uuid
      order by d.given_at, d.id`);
    const currency = await this.livestock.currency(tx, ctx);
    return {
      id: t.id,
      number: t.number,
      status: t.status,
      warehouseId: t.warehouse_id,
      tankId: t.tank_id,
      tankCode: t.tank_code,
      reason: t.reason,
      observationId: t.observation_id,
      startedAt: iso(t.started_at),
      startedByName: t.started_by_name,
      closedAt: t.closed_at ? iso(t.closed_at) : null,
      closedByName: t.closed_by_name,
      outcome: t.outcome,
      closingNotes: t.closing_notes,
      notes: t.notes,
      currency,
      totalCost: doses.reduce((a, d) => a + Number(d.cost), 0),
      batches: batches.map((b) => ({
        batchId: b.batch_id,
        number: b.number,
        listingName: b.listing_name,
        headsAtStart: b.heads_at_start,
        headsNow: b.on_hand,
        deathsSince: Number(b.deaths),
        previousStatus: b.previous_status,
        statusNow: b.status,
        costAdded: Number(b.cost),
      })),
      fryBatches: fryBatches.map((f) => ({
        fryBatchId: f.fry_batch_id,
        number: f.number,
        listingName: f.listing_name,
        countAtStart: f.count_at_start,
        countNow: f.count,
        costAdded: Number(f.cost),
      })),
      doses: doses.map((d) => ({
        id: d.id,
        givenAt: iso(d.given_at),
        medication: d.medication,
        amount: d.amount,
        variantId: d.variant_id,
        sku: d.sku,
        productName: d.product_name,
        quantity: d.quantity === null ? null : Number(d.quantity),
        cost: Number(d.cost),
        notes: d.notes,
        recordedByName: d.recorded_by_name,
        createdAt: iso(d.created_at),
      })),
    };
  }
}

@Controller('health/treatments')
export class TreatmentsController {
  constructor(@Inject(TreatmentsService) private readonly svc: TreatmentsService) {}

  @Post()
  @RequireIdempotency()
  start(@Body(new ZodPipe(startTreatmentRequest)) body: Start, @Req() req: AppRequest) {
    return this.svc.start(req, body);
  }

  @Get()
  list(@Query(new ZodPipe(treatmentQuery)) q: z.infer<typeof treatmentQuery>, @Req() req: AppRequest) {
    return this.svc.list(req, q);
  }

  @Get(':id')
  get(@Param('id', new ZodPipe(uuid)) id: string, @Req() req: AppRequest) {
    return this.svc.get(req, id);
  }

  @Post(':id/doses')
  @RequireIdempotency()
  addDose(
    @Param('id', new ZodPipe(uuid)) id: string,
    @Body(new ZodPipe(addDoseRequest)) body: Dose,
    @Req() req: AppRequest,
  ) {
    return this.svc.addDose(req, id, body);
  }

  @Post(':id/close')
  @RequireIdempotency()
  close(
    @Param('id', new ZodPipe(uuid)) id: string,
    @Body(new ZodPipe(closeTreatmentRequest)) body: Close,
    @Req() req: AppRequest,
  ) {
    return this.svc.close(req, id, body);
  }
}
