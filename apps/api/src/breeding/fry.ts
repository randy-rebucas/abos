import { Body, Controller, Get, Inject, Injectable, Param, Post, Query, Req } from '@nestjs/common';
import {
  advanceStageRequest,
  closeFryBatchRequest,
  createSpawnRequest,
  type FryBatch,
  type FryBatchSummary,
  feedingRequest,
  fryBatchQuery,
  fryCostRequest,
  growthRecordRequest,
  moveFryRequest,
  recordFryLossRequest,
  recountFryRequest,
  releaseFryRequest,
  uuid,
  voidFryCostRequest,
} from '@abos/contracts';
import { appendAudit, emitEvent, type Tx } from '@abos/database';
import { type SQL, sql } from 'drizzle-orm';
import type { z } from 'zod';
import { RequireIdempotency } from '../common/decorators.js';
import { AppError } from '../common/errors.js';
import type { AppRequest } from '../common/request.js';
import { type TenantCtx, TenantScope } from '../common/tenant-scope.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { cashAccount } from '../finance/common.js';
import {
  postFryCost,
  postFryCostVoid,
  postFryFeeding,
  postFryRelease,
  postFryWriteOff,
} from '../finance/posting.js';
import { LedgerService, toMilli } from '../inventory/ledger.js';
import { LivestockLedger, loadListings } from '../livestock/common.js';
import { tankRef } from '../tanks/common.js';
import {
  addDays,
  BREEDING,
  BREEDING_READ,
  FryLedger,
  idCursor,
  iso,
  localDate,
  pastMoment,
  poolShare,
} from './common.js';
import { fryStats, summarize } from './stats.js';

type Spawn = z.infer<typeof createSpawnRequest>;
type Stage = z.infer<typeof advanceStageRequest>;
type Loss = z.infer<typeof recordFryLossRequest>;
type Recount = z.infer<typeof recountFryRequest>;
type Move = z.infer<typeof moveFryRequest>;
type Growth = z.infer<typeof growthRecordRequest>;
type Feeding = z.infer<typeof feedingRequest>;
type Cost = z.infer<typeof fryCostRequest>;
type Release = z.infer<typeof releaseFryRequest>;

interface Locked {
  id: string;
  number: string;
  status: string;
  stage: FryBatch['stage'];
  count: number;
  value: number;
  warehouseId: string;
  tankId: string | null;
  listingId: string;
  pairId: string;
  spawnedOn: string;
}

/**
 * Spawns and fry batches (spec §3.6 breeding events, egg and fry records, hatch and survival rates,
 * growth stages, feeding, transfers, saleable quantity, breeding cost; workflow E; ADR-031).
 *
 * A spawn starts a fry batch whose heads and cost pool move only through its ledger. Losses lower
 * the count and stay in the pool; feed from stock, direct costs and treatment doses add to it; a
 * release moves heads into a new livestock batch (origin bred) with their share of the pool. When
 * the last head leaves, or the batch is closed, the pool left is booked as a breeding loss.
 */
@Injectable()
export class FryService {
  constructor(
    @Inject(TenantScope) private readonly scope: TenantScope,
    @Inject(FryLedger) private readonly fry: FryLedger,
    @Inject(LivestockLedger) private readonly livestock: LivestockLedger,
    @Inject(LedgerService) private readonly stock: LedgerService,
  ) {}

  // Spawns ------------------------------------------------------------------------------------------

  spawn(req: AppRequest, input: Spawn): Promise<FryBatch> {
    return this.scope.run(
      req,
      'breeding.manage',
      async (tx, ctx) => {
        const p = (
          await tx.execute<{
            number: string;
            status: string;
            warehouse_id: string;
            tank_id: string | null;
            listing_id: string;
          }>(sql`
            select number, status, warehouse_id, tank_id, listing_id from breeding_pairs
            where tenant_id = ${ctx.tenantId}::uuid and id = ${input.pairId}::uuid for update`)
        )[0];
        if (!p) throw new AppError('not_found', 'Breeding pair not found.');
        if (p.status !== 'active') throw new AppError('invalid_status', 'This pair is retired.');
        const tankId = input.tankId === undefined ? p.tank_id : input.tankId;
        if (tankId) await this.checkTank(tx, ctx, tankId, p.warehouse_id);
        const listingId = input.listingId ?? p.listing_id;
        const listing = (await loadListings(tx, ctx, [listingId])).get(listingId)!;
        if (!listing.active) throw new AppError('validation_failed', 'That listing is archived.');
        const today = await localDate(tx, ctx, p.warehouse_id);
        const spawnedOn = input.spawnedOn ?? today;
        if (spawnedOn > today) throw new AppError('validation_failed', 'The spawn date is in the future.');

        const eNumber = await this.livestock.nextNumber(tx, 'breeding_event', 'SP');
        const ev = await tx.execute<{ id: string }>(sql`
          insert into breeding_events (tenant_id, number, pair_id, spawned_on, kind, count, tank_id, notes, created_by)
          values (${ctx.tenantId}::uuid, ${eNumber}, ${input.pairId}::uuid, ${spawnedOn}::date, ${input.kind},
                  ${input.count}, ${tankId}::uuid, ${input.notes}, ${ctx.userId}::uuid)
          returning id`);
        const eventId = ev[0]!.id;
        const number = await this.livestock.nextNumber(tx, 'fry_batch', 'FB');
        const fb = await tx.execute<{ id: string }>(sql`
          insert into fry_batches (tenant_id, number, event_id, pair_id, listing_id, warehouse_id, tank_id, stage,
                                   notes, created_by)
          values (${ctx.tenantId}::uuid, ${number}, ${eventId}::uuid, ${input.pairId}::uuid, ${listingId}::uuid,
                  ${p.warehouse_id}::uuid, ${tankId}::uuid, ${input.kind === 'eggs' ? 'eggs' : 'fry'}, ${input.notes},
                  ${ctx.userId}::uuid)
          returning id`);
        const id = fb[0]!.id;
        await this.fry.post(tx, ctx, {
          fryBatchId: id,
          type: 'start',
          quantity: input.count,
          value: 0,
          occurredOn: spawnedOn,
          note: input.kind === 'eggs' ? 'Eggs counted at spawning' : 'Fry born alive',
        });
        await appendAudit(tx, {
          tenantId: ctx.tenantId,
          actorUserId: ctx.userId,
          action: 'breeding_event.recorded',
          entityType: 'breeding_event',
          entityId: eventId,
          metadata: {
            number: eNumber,
            fryBatch: number,
            pairId: input.pairId,
            kind: input.kind,
            count: input.count,
          },
          ip: ctx.ip,
        });
        await emitEvent(tx, ctx.tenantId, 'breeding.spawn_recorded', {
          eventId,
          fryBatchId: id,
          pairId: input.pairId,
          kind: input.kind,
          count: input.count,
        });
        return this.load(tx, ctx, id);
      },
      BREEDING,
    );
  }

  // Nursery records -----------------------------------------------------------------------------------

  stage(req: AppRequest, id: string, input: Stage): Promise<FryBatch> {
    return this.write(req, 'breeding.manage', id, async (tx, ctx, b) => {
      const on = await this.occurred(tx, ctx, b, input.occurredOn);
      if (b.stage === 'eggs') {
        if (input.stage !== 'fry') throw new AppError('invalid_status', 'Eggs hatch into fry first.');
        if (input.count === undefined)
          throw new AppError('validation_failed', 'Give the number of fry that hatched.');
        if (input.count > b.count)
          throw new AppError(
            'validation_failed',
            `More fry than eggs: there are ${b.count} eggs. Recount the eggs first.`,
          );
        const e = await this.fry.post(tx, ctx, {
          fryBatchId: id,
          type: 'hatch',
          quantity: input.count - b.count,
          value: 0,
          stage: 'fry',
          occurredOn: on,
          note: input.note,
        });
        await this.audit(tx, ctx, id, 'fry_batch.hatched', { hatched: input.count, eggs: b.count });
        await emitEvent(tx, ctx.tenantId, 'breeding.fry_stage_changed', {
          fryBatchId: id,
          stage: 'fry',
          count: e.countAfter,
        });
        if (e.countAfter === 0) await this.closeEmpty(tx, ctx, b, on, 'No eggs hatched');
        return;
      }
      if (input.count !== undefined)
        throw new AppError(
          'validation_failed',
          'Record losses or a recount separately; a stage change keeps the count.',
        );
      await this.fry.post(tx, ctx, {
        fryBatchId: id,
        type: 'stage',
        quantity: 0,
        value: 0,
        stage: input.stage,
        occurredOn: on,
        note: input.note,
      });
      await this.audit(tx, ctx, id, 'fry_batch.stage_changed', { from: b.stage, to: input.stage });
      await emitEvent(tx, ctx.tenantId, 'breeding.fry_stage_changed', {
        fryBatchId: id,
        stage: input.stage,
        count: b.count,
      });
    });
  }

  loss(req: AppRequest, id: string, input: Loss): Promise<FryBatch> {
    return this.write(req, 'breeding.manage', id, async (tx, ctx, b) => {
      const on = await this.occurred(tx, ctx, b, input.occurredOn);
      if (input.quantity > b.count)
        throw new AppError('insufficient_stock', `Only ${b.count} are left in ${b.number}.`);
      const note = [input.cause, input.note].filter(Boolean).join(': ') || null;
      const e = await this.fry.post(tx, ctx, {
        fryBatchId: id,
        type: 'loss',
        quantity: -input.quantity,
        value: 0,
        occurredOn: on,
        note,
      });
      await this.audit(tx, ctx, id, 'fry_batch.loss_recorded', {
        quantity: input.quantity,
        cause: input.cause,
      });
      await emitEvent(tx, ctx.tenantId, 'breeding.fry_loss_recorded', {
        fryBatchId: id,
        quantity: input.quantity,
        countAfter: e.countAfter,
      });
      if (e.countAfter === 0) await this.closeEmpty(tx, ctx, b, on, 'Every fish was lost');
    });
  }

  recount(req: AppRequest, id: string, input: Recount): Promise<FryBatch> {
    return this.write(req, 'breeding.manage', id, async (tx, ctx, b) => {
      const on = await this.occurred(tx, ctx, b, input.occurredOn);
      if (input.count === b.count) throw new AppError('validation_failed', 'The count is the same.');
      await this.fry.post(tx, ctx, {
        fryBatchId: id,
        type: 'recount',
        quantity: input.count - b.count,
        value: 0,
        occurredOn: on,
        note: input.note,
      });
      await this.audit(tx, ctx, id, 'fry_batch.recounted', {
        from: b.count,
        to: input.count,
        note: input.note,
      });
    });
  }

  move(req: AppRequest, id: string, input: Move): Promise<FryBatch> {
    return this.write(req, 'breeding.manage', id, async (tx, ctx, b) => {
      const on = await this.occurred(tx, ctx, b, input.occurredOn);
      if (input.tankId === b.tankId)
        throw new AppError('validation_failed', 'The fry are already in that tank.');
      await this.checkTank(tx, ctx, input.tankId, b.warehouseId);
      await this.fry.post(tx, ctx, {
        fryBatchId: id,
        type: 'transfer',
        quantity: 0,
        value: 0,
        tankId: input.tankId,
        occurredOn: on,
        note: input.note,
      });
      await this.audit(tx, ctx, id, 'fry_batch.moved', { fromTankId: b.tankId, toTankId: input.tankId });
    });
  }

  growth(req: AppRequest, id: string, input: Growth): Promise<FryBatch> {
    return this.write(req, 'breeding.manage', id, async (tx, ctx, b) => {
      const on = await this.occurred(tx, ctx, b, input.measuredOn);
      if (b.stage === 'eggs')
        throw new AppError('invalid_status', 'Measure growth once the eggs have hatched.');
      const rows = await tx.execute<{ id: string }>(sql`
        insert into fry_growth_records (tenant_id, fry_batch_id, measured_on, sample_size, avg_length_mm, avg_weight_g,
                                        notes, recorded_by)
        values (${ctx.tenantId}::uuid, ${id}::uuid, ${on}::date, ${input.sampleSize}, ${input.avgLengthMm},
                ${input.avgWeightG}, ${input.notes}, ${ctx.userId}::uuid)
        returning id`);
      await this.audit(tx, ctx, id, 'fry_batch.growth_recorded', {
        recordId: rows[0]!.id,
        sampleSize: input.sampleSize,
        avgLengthMm: input.avgLengthMm,
        avgWeightG: input.avgWeightG,
      });
    });
  }

  // Cost pool -------------------------------------------------------------------------------------------

  feeding(req: AppRequest, id: string, input: Feeding): Promise<FryBatch> {
    return this.write(req, 'breeding.manage', id, async (tx, ctx, b) => {
      const fedAt = pastMoment(input.fedAt);
      if ((await localDate(tx, ctx, b.warehouseId, fedAt)) < b.spawnedOn)
        throw new AppError('validation_failed', 'The feeding is before the spawn.');
      const variant = input.stock
        ? (await this.stock.variants(tx, ctx, [input.stock.variantId])).get(input.stock.variantId)!
        : null;
      if (input.stock && b.count === 0)
        throw new AppError('validation_failed', 'No fry are left to carry the cost.');
      const rows = await tx.execute<{ id: string }>(sql`
        insert into fry_feedings (tenant_id, fry_batch_id, fed_at, food, amount, variant_id, quantity, notes, recorded_by)
        values (${ctx.tenantId}::uuid, ${id}::uuid, ${fedAt}::timestamptz, ${input.food}, ${input.amount},
                ${input.stock?.variantId ?? null}::uuid, ${input.stock?.quantity ?? null}, ${input.notes},
                ${ctx.userId}::uuid)
        returning id`);
      const feedingId = rows[0]!.id;
      let cost = 0;
      if (input.stock && variant) {
        const moved = await this.stock.remove(tx, ctx, {
          variantId: variant.id,
          warehouseId: b.warehouseId,
          lotId: input.stock.lotId ?? null,
          trackExpiry: variant.trackExpiry,
          milli: toMilli(input.stock.quantity),
          type: 'breeding_use',
          sourceType: 'fry_feeding',
          sourceId: id,
          sourceLineId: feedingId,
        });
        cost = -moved.reduce((a, m) => a + m.value, 0);
        if (cost > 0) {
          await tx.execute(sql`
            update fry_feedings set cost = ${cost} where tenant_id = ${ctx.tenantId}::uuid and id = ${feedingId}::uuid`);
          await this.fry.post(tx, ctx, {
            fryBatchId: id,
            type: 'feed_cost',
            quantity: 0,
            value: cost,
            occurredOn: await localDate(tx, ctx, b.warehouseId, fedAt),
            sourceType: 'fry_feeding',
            sourceId: feedingId,
            note: input.food,
          });
          await postFryFeeding(tx, ctx, feedingId);
          await emitEvent(tx, ctx.tenantId, 'breeding.cost_added', {
            fryBatchId: id,
            source: 'feed',
            sourceId: feedingId,
            amount: cost,
          });
        }
      }
      await this.audit(tx, ctx, id, 'fry_batch.fed', {
        feedingId,
        food: input.food,
        amount: input.amount,
        variantId: input.stock?.variantId ?? null,
        quantity: input.stock?.quantity ?? null,
        cost,
      });
    });
  }

  addCost(req: AppRequest, id: string, input: Cost): Promise<FryBatch> {
    return this.write(req, 'breeding.costs', id, async (tx, ctx, b) => {
      const on = await this.occurred(tx, ctx, b, input.incurredOn);
      if (b.count === 0) throw new AppError('validation_failed', 'No fry are left to carry the cost.');
      if (input.mode === 'paid') {
        await cashAccount(tx, ctx, input.accountId);
      } else {
        const a = await tx.execute(sql`
          select 1 from gl_accounts
          where tenant_id = ${ctx.tenantId}::uuid and id = ${input.accountId}::uuid and type = 'expense'
            and status = 'active'`);
        if (a.length === 0)
          throw new AppError(
            'validation_failed',
            'Choose an active expense account to allocate the cost from.',
            {
              accountId: input.accountId,
            },
          );
      }
      const rows = await tx.execute<{ id: string }>(sql`
        insert into fry_costs (tenant_id, fry_batch_id, incurred_on, description, amount, mode, account_id, created_by)
        values (${ctx.tenantId}::uuid, ${id}::uuid, ${on}::date, ${input.description}, ${input.amount}, ${input.mode},
                ${input.accountId}::uuid, ${ctx.userId}::uuid)
        returning id`);
      const costId = rows[0]!.id;
      await this.fry.post(tx, ctx, {
        fryBatchId: id,
        type: 'direct_cost',
        quantity: 0,
        value: input.amount,
        occurredOn: on,
        sourceType: 'fry_cost',
        sourceId: costId,
        note: input.description,
      });
      await postFryCost(tx, ctx, costId);
      await this.audit(tx, ctx, id, 'fry_batch.cost_added', {
        costId,
        amount: input.amount,
        mode: input.mode,
        accountId: input.accountId,
        description: input.description,
      });
      await emitEvent(tx, ctx.tenantId, 'breeding.cost_added', {
        fryBatchId: id,
        source: 'direct',
        sourceId: costId,
        amount: input.amount,
      });
    });
  }

  voidCost(req: AppRequest, id: string, costId: string, input: z.infer<typeof voidFryCostRequest>) {
    return this.write(req, 'breeding.costs', id, async (tx, ctx, b) => {
      const c = (
        await tx.execute<{ amount: string; voided_at: string | null }>(sql`
          select amount, voided_at from fry_costs
          where tenant_id = ${ctx.tenantId}::uuid and id = ${costId}::uuid and fry_batch_id = ${id}::uuid for update`)
      )[0];
      if (!c) throw new AppError('not_found', 'Cost not found.');
      if (c.voided_at) throw new AppError('invalid_status', 'This cost is already voided.');
      const amount = Number(c.amount);
      if (amount > b.value)
        throw new AppError('validation_failed', 'Part of this cost has already left with released fish.');
      await tx.execute(sql`
        update fry_costs set voided_at = now(), voided_by = ${ctx.userId}::uuid, void_reason = ${input.reason}
        where tenant_id = ${ctx.tenantId}::uuid and id = ${costId}::uuid`);
      await this.fry.post(tx, ctx, {
        fryBatchId: id,
        type: 'direct_cost_void',
        quantity: 0,
        value: -amount,
        occurredOn: await localDate(tx, ctx, b.warehouseId),
        sourceType: 'fry_cost',
        sourceId: costId,
        note: input.reason,
      });
      await postFryCostVoid(tx, ctx, costId);
      await this.audit(tx, ctx, id, 'fry_batch.cost_voided', { costId, amount, reason: input.reason });
      await emitEvent(tx, ctx.tenantId, 'breeding.cost_voided', { fryBatchId: id, costId, amount });
    });
  }

  // Release and close -------------------------------------------------------------------------------------

  release(req: AppRequest, id: string, input: Release): Promise<FryBatch> {
    return this.write(req, 'breeding.release', id, async (tx, ctx, b) => {
      const on = await this.occurred(tx, ctx, b, input.releasedOn);
      if (b.stage === 'eggs')
        throw new AppError('invalid_status', 'Eggs are released once they have hatched.');
      if (input.quantity > b.count)
        throw new AppError('insufficient_stock', `Only ${b.count} are left in ${b.number}.`);
      const listingId = input.listingId ?? b.listingId;
      const listings = await loadListings(tx, ctx, [...new Set([listingId, b.listingId])]);
      const listing = listings.get(listingId)!;
      if (!listing.active) throw new AppError('validation_failed', 'That listing is archived.');
      if (listing.group !== listings.get(b.listingId)!.group)
        throw new AppError('validation_failed', 'Release into a listing of the same species group.');
      if (input.tankId) await this.checkTank(tx, ctx, input.tankId, b.warehouseId);
      const items = input.items ?? [];
      if (listing.individualTracking) {
        if (input.quantity > 500)
          throw new AppError(
            'validation_failed',
            'Release at most 500 individually tracked animals at a time.',
          );
        if (items.length !== 0 && items.length !== input.quantity)
          throw new AppError('validation_failed', 'Give one entry per animal, or none.');
      } else if (items.length > 0) {
        throw new AppError('validation_failed', 'This listing does not track individual animals.');
      }

      const value = poolShare(b.value, b.count, input.quantity);
      const settings = await this.bredQuarantine(tx, ctx);
      const rule = settings ? await this.livestock.quarantineRule(tx, ctx, listing.group) : null;
      const status = rule ? ('quarantine' as const) : ('saleable' as const);
      const until = rule ? addDays(on, rule.days) : null;
      const pair = (
        await tx.execute<{ number: string }>(
          sql`select number from breeding_pairs where id = ${b.pairId}::uuid`,
        )
      )[0]!;

      const lbNumber = await this.livestock.nextNumber(tx, 'livestock_batch', 'LB');
      const created = await tx.execute<{ id: string }>(sql`
        insert into livestock_batches (tenant_id, number, listing_id, species_id, warehouse_id, origin, source_note,
                                       acquired_on, quantity_received, acquisition_cost, status, quarantine_until,
                                       notes, source_fry_batch_id, created_by)
        values (${ctx.tenantId}::uuid, ${lbNumber}, ${listingId}::uuid, ${listing.speciesId}::uuid,
                ${b.warehouseId}::uuid, 'bred', ${`Bred: ${b.number} (pair ${pair.number})`}, ${on}::date,
                ${input.quantity}, ${value}, ${status}, ${until}::date, ${input.notes}, ${id}::uuid,
                ${ctx.userId}::uuid)
        returning id`);
      const batchId = created[0]!.id;
      await tx.execute(sql`
        insert into livestock_status_events (tenant_id, batch_id, from_status, to_status, reason, quarantine_until,
                                             actor_user_id)
        values (${ctx.tenantId}::uuid, ${batchId}::uuid, null, ${status},
                ${status === 'quarantine' ? 'Bred offspring start in quarantine (business setting)' : `Released from ${b.number}`},
                ${until}::date, ${ctx.userId}::uuid)`);
      if (listing.individualTracking) {
        // Parentage (spec: traceability between parent stock and offspring): one tagged sire and dam.
        const parents = await tx.execute<{ role: string; item_id: string }>(sql`
          select role, item_id from breeding_pair_parents
          where tenant_id = ${ctx.tenantId}::uuid and pair_id = ${b.pairId}::uuid and item_id is not null
            and role in ('sire', 'dam')`);
        const sires = parents.filter((p) => p.role === 'sire');
        const dams = parents.filter((p) => p.role === 'dam');
        const sireId = sires.length === 1 ? sires[0]!.item_id : null;
        const damId = dams.length === 1 ? dams[0]!.item_id : null;
        for (let i = 0; i < input.quantity; i++) {
          const it = items[i];
          await tx.execute(sql`
            insert into livestock_items (tenant_id, batch_id, tag, name, sex, hatched_on, sire_id, dam_id, tank_id, notes)
            values (${ctx.tenantId}::uuid, ${batchId}::uuid, ${it?.tag ?? `${lbNumber}-${i + 1}`}, ${it?.name ?? null},
                    ${it?.sex ?? 'unknown'}, ${it?.hatchedOn ?? b.spawnedOn}::date, ${sireId}::uuid, ${damId}::uuid,
                    ${input.tankId}::uuid, ${it?.notes ?? null})`);
        }
      }
      const rNumber = await this.livestock.nextNumber(tx, 'fry_release', 'FR');
      const rel = await tx.execute<{ id: string }>(sql`
        insert into fry_releases (tenant_id, number, fry_batch_id, released_on, quantity, value, listing_id, tank_id,
                                  batch_id, status, notes, created_by)
        values (${ctx.tenantId}::uuid, ${rNumber}, ${id}::uuid, ${on}::date, ${input.quantity}, ${value},
                ${listingId}::uuid, ${input.tankId}::uuid, ${batchId}::uuid, ${status}, ${input.notes},
                ${ctx.userId}::uuid)
        returning id`);
      const releaseId = rel[0]!.id;
      const e = await this.fry.post(tx, ctx, {
        fryBatchId: id,
        type: 'release',
        quantity: -input.quantity,
        value: -value,
        occurredOn: on,
        sourceType: 'fry_release',
        sourceId: releaseId,
        note: `${rNumber} into ${lbNumber}`,
      });
      await this.livestock.post(tx, {
        batchId,
        tankId: input.tankId,
        type: 'bred_in',
        quantity: input.quantity,
        inValue: value,
        sourceType: 'fry_release',
        sourceId: releaseId,
      });
      await postFryRelease(tx, ctx, releaseId);
      await appendAudit(tx, {
        tenantId: ctx.tenantId,
        actorUserId: ctx.userId,
        action: 'fry_batch.released',
        entityType: 'fry_batch',
        entityId: id,
        metadata: { release: rNumber, batch: lbNumber, quantity: input.quantity, value, status, listingId },
        ip: ctx.ip,
      });
      await emitEvent(tx, ctx.tenantId, 'livestock.batch_created', {
        batchId,
        listingId,
        warehouseId: b.warehouseId,
        origin: 'bred',
        quantity: input.quantity,
        value,
        status,
      });
      await emitEvent(tx, ctx.tenantId, 'breeding.fry_released', {
        releaseId,
        fryBatchId: id,
        batchId,
        quantity: input.quantity,
        value,
        status,
      });
      if (e.countAfter === 0) await this.closeEmpty(tx, ctx, b, on, 'All released');
    });
  }

  close(req: AppRequest, id: string, input: z.infer<typeof closeFryBatchRequest>): Promise<FryBatch> {
    return this.write(req, 'breeding.manage', id, async (tx, ctx, b) => {
      const on = await localDate(tx, ctx, b.warehouseId);
      if (b.count > 0)
        await this.fry.post(tx, ctx, {
          fryBatchId: id,
          type: 'loss',
          quantity: -b.count,
          value: 0,
          occurredOn: on,
          note: `Closed: ${input.reason}`.slice(0, 300),
        });
      await this.closeEmpty(tx, ctx, b, on, input.reason, b.count);
    });
  }

  // Reads ---------------------------------------------------------------------------------------------------

  get(req: AppRequest, id: string): Promise<FryBatch> {
    return this.scope.run(req, BREEDING_READ, (tx, ctx) => this.load(tx, ctx, id), BREEDING);
  }

  list(req: AppRequest, q: z.infer<typeof fryBatchQuery>) {
    const cursor = idCursor(q.cursor);
    return this.scope.run(
      req,
      BREEDING_READ,
      async (tx, ctx) => {
        const term = q.q ? `%${q.q.replace(/[\\%_]/g, (c) => `\\${c}`)}%` : null;
        const rows = await summaries(
          tx,
          ctx,
          sql`
            ${q.status ? sql`and fb.status = ${q.status}` : sql``}
            ${q.stage ? sql`and fb.stage = ${q.stage}` : sql``}
            ${q.pairId ? sql`and fb.pair_id = ${q.pairId}::uuid` : sql``}
            ${q.warehouseId ? sql`and fb.warehouse_id = ${q.warehouseId}::uuid` : sql``}
            ${q.tankId ? sql`and fb.tank_id = ${q.tankId}::uuid` : sql``}
            ${term ? sql`and (fb.number ilike ${term} or p.number ilike ${term} or l.name ilike ${term})` : sql``}
            ${cursor ? sql`and fb.id < ${cursor}::uuid` : sql``}`,
          q.limit + 1,
        );
        const page = rows.slice(0, q.limit);
        return { items: page, nextCursor: rows.length > q.limit ? (page.at(-1)?.id ?? null) : null };
      },
      BREEDING,
    );
  }

  async load(tx: Tx, ctx: TenantCtx, id: string): Promise<FryBatch> {
    const s = (await summaries(tx, ctx, sql`and fb.id = ${id}::uuid`, 1))[0];
    if (!s) throw new AppError('not_found');
    const notes = await tx.execute<{ notes: string | null }>(
      sql`select notes from fry_batches where id = ${id}::uuid`,
    );
    const entries = await tx.execute<{
      id: string;
      type: FryBatch['entries'][number]['type'];
      quantity: number;
      value: string;
      count_after: number;
      value_after: string;
      stage_after: FryBatch['stage'];
      tank_id: string | null;
      tank_code: string | null;
      source_type: string | null;
      source_id: string | null;
      note: string | null;
      occurred_on: string;
      actor_name: string | null;
      created_at: string;
    }>(sql`
      select e.id, e.type, e.quantity, e.value, e.count_after, e.value_after, e.stage_after, e.tank_id,
             t.code as tank_code, e.source_type, e.source_id, e.note, e.occurred_on::text as occurred_on,
             u.name as actor_name, e.created_at
      from fry_batch_entries e
      left join tanks t on t.id = e.tank_id
      left join users u on u.id = e.actor_user_id
      where e.tenant_id = ${ctx.tenantId}::uuid and e.fry_batch_id = ${id}::uuid
      order by e.id`);
    const growth = await tx.execute<{
      id: string;
      measured_on: string;
      sample_size: number;
      avg_length_mm: string | null;
      avg_weight_g: string | null;
      notes: string | null;
      name: string | null;
      created_at: string;
    }>(sql`
      select g.id, g.measured_on::text as measured_on, g.sample_size, g.avg_length_mm, g.avg_weight_g, g.notes,
             u.name, g.created_at
      from fry_growth_records g left join users u on u.id = g.recorded_by
      where g.tenant_id = ${ctx.tenantId}::uuid and g.fry_batch_id = ${id}::uuid
      order by g.measured_on, g.id`);
    const feedings = await tx.execute<{
      id: string;
      fed_at: string;
      food: string;
      amount: string | null;
      variant_id: string | null;
      sku: string | null;
      product_name: string | null;
      quantity: string | null;
      cost: string;
      notes: string | null;
      name: string | null;
      created_at: string;
    }>(sql`
      select f.id, f.fed_at, f.food, f.amount, f.variant_id, v.sku, p.name as product_name, f.quantity, f.cost,
             f.notes, u.name, f.created_at
      from fry_feedings f
      left join product_variants v on v.id = f.variant_id
      left join products p on p.id = v.product_id
      left join users u on u.id = f.recorded_by
      where f.tenant_id = ${ctx.tenantId}::uuid and f.fry_batch_id = ${id}::uuid
      order by f.fed_at desc, f.id desc
      limit 200`);
    const costs = await tx.execute<{
      id: string;
      incurred_on: string;
      description: string;
      amount: string;
      mode: FryBatch['costs'][number]['mode'];
      account_id: string;
      account_name: string;
      voided_at: string | null;
      void_reason: string | null;
      name: string | null;
      created_at: string;
    }>(sql`
      select c.id, c.incurred_on::text as incurred_on, c.description, c.amount, c.mode, c.account_id,
             g.code || ' ' || g.name as account_name, c.voided_at, c.void_reason, u.name, c.created_at
      from fry_costs c
      join gl_accounts g on g.id = c.account_id
      left join users u on u.id = c.created_by
      where c.tenant_id = ${ctx.tenantId}::uuid and c.fry_batch_id = ${id}::uuid
      order by c.incurred_on, c.id`);
    const releases = await tx.execute<{
      id: string;
      number: string;
      released_on: string;
      quantity: number;
      value: string;
      listing_id: string;
      listing_name: string;
      batch_id: string;
      batch_number: string;
      status: 'saleable' | 'quarantine';
      tank_code: string | null;
      name: string | null;
      created_at: string;
    }>(sql`
      select r.id, r.number, r.released_on::text as released_on, r.quantity, r.value, r.listing_id,
             l.name as listing_name, r.batch_id, b.number as batch_number, r.status, t.code as tank_code, u.name,
             r.created_at
      from fry_releases r
      join species_listings l on l.id = r.listing_id
      join livestock_batches b on b.id = r.batch_id
      left join tanks t on t.id = r.tank_id
      left join users u on u.id = r.created_by
      where r.tenant_id = ${ctx.tenantId}::uuid and r.fry_batch_id = ${id}::uuid
      order by r.id`);
    return {
      ...s,
      notes: notes[0]?.notes ?? null,
      entries: entries.map((e) => ({
        id: e.id,
        type: e.type,
        quantity: e.quantity,
        value: Number(e.value),
        countAfter: e.count_after,
        valueAfter: Number(e.value_after),
        stageAfter: e.stage_after,
        tankId: e.tank_id,
        tankCode: e.tank_code,
        sourceType: e.source_type,
        sourceId: e.source_id,
        note: e.note,
        occurredOn: e.occurred_on,
        actorName: e.actor_name,
        createdAt: iso(e.created_at),
      })),
      growth: growth.map((g) => ({
        id: g.id,
        measuredOn: g.measured_on,
        sampleSize: g.sample_size,
        avgLengthMm: g.avg_length_mm === null ? null : Number(g.avg_length_mm),
        avgWeightG: g.avg_weight_g === null ? null : Number(g.avg_weight_g),
        notes: g.notes,
        recordedByName: g.name,
        createdAt: iso(g.created_at),
      })),
      feedings: feedings.map((f) => ({
        id: f.id,
        fedAt: iso(f.fed_at),
        food: f.food,
        amount: f.amount,
        variantId: f.variant_id,
        sku: f.sku,
        productName: f.product_name,
        quantity: f.quantity === null ? null : Number(f.quantity),
        cost: Number(f.cost),
        notes: f.notes,
        recordedByName: f.name,
        createdAt: iso(f.created_at),
      })),
      costs: costs.map((c) => ({
        id: c.id,
        incurredOn: c.incurred_on,
        description: c.description,
        amount: Number(c.amount),
        mode: c.mode,
        accountId: c.account_id,
        accountName: c.account_name,
        voidedAt: c.voided_at ? iso(c.voided_at) : null,
        voidReason: c.void_reason,
        createdByName: c.name,
        createdAt: iso(c.created_at),
      })),
      releases: releases.map((r) => ({
        id: r.id,
        number: r.number,
        releasedOn: r.released_on,
        quantity: r.quantity,
        value: Number(r.value),
        unitCost: Math.round(Number(r.value) / r.quantity),
        listingId: r.listing_id,
        listingName: r.listing_name,
        batchId: r.batch_id,
        batchNumber: r.batch_number,
        status: r.status,
        tankCode: r.tank_code,
        createdByName: r.name,
        createdAt: iso(r.created_at),
      })),
    };
  }

  // Helpers -------------------------------------------------------------------------------------------------

  /** Runs a write on one active fry batch, locked, and returns the batch as it is after. */
  private write(
    req: AppRequest,
    permission: 'breeding.manage' | 'breeding.costs' | 'breeding.release',
    id: string,
    fn: (tx: Tx, ctx: TenantCtx, b: Locked) => Promise<void>,
  ): Promise<FryBatch> {
    return this.scope.run(
      req,
      permission,
      async (tx, ctx) => {
        const r = (
          await tx.execute<{
            id: string;
            number: string;
            status: string;
            stage: Locked['stage'];
            count: number;
            value: string;
            warehouse_id: string;
            tank_id: string | null;
            listing_id: string;
            pair_id: string;
            spawned_on: string;
          }>(sql`
            select fb.id, fb.number, fb.status, fb.stage, fb.count, fb.value, fb.warehouse_id, fb.tank_id, fb.listing_id,
                   fb.pair_id, e.spawned_on::text as spawned_on
            from fry_batches fb join breeding_events e on e.id = fb.event_id
            where fb.tenant_id = ${ctx.tenantId}::uuid and fb.id = ${id}::uuid for update of fb`)
        )[0];
        if (!r) throw new AppError('not_found', 'Fry batch not found.');
        if (r.status !== 'active') throw new AppError('invalid_status', `${r.number} is closed.`);
        await fn(tx, ctx, {
          id: r.id,
          number: r.number,
          status: r.status,
          stage: r.stage,
          count: r.count,
          value: Number(r.value),
          warehouseId: r.warehouse_id,
          tankId: r.tank_id,
          listingId: r.listing_id,
          pairId: r.pair_id,
          spawnedOn: r.spawned_on,
        });
        return this.load(tx, ctx, id);
      },
      BREEDING,
    );
  }

  /**
   * Closes a batch with no heads left: the pool still in it is written off as a breeding loss
   * (with its journal), and the batch closes.
   */
  private async closeEmpty(tx: Tx, ctx: TenantCtx, b: Locked, on: string, reason: string, heads = 0) {
    const now = (
      await tx.execute<{ count: number; value: string }>(
        sql`select count, value from fry_batches where id = ${b.id}::uuid`,
      )
    )[0]!;
    if (now.count !== 0) throw new Error('closeEmpty on a batch with heads');
    const value = Number(now.value);
    if (value > 0) {
      await this.fry.post(tx, ctx, {
        fryBatchId: b.id,
        type: 'write_off',
        quantity: 0,
        value: -value,
        occurredOn: on,
        sourceType: 'fry_batch',
        sourceId: b.id,
        note: reason.slice(0, 300),
      });
      await postFryWriteOff(tx, ctx, b.id, on);
    }
    await tx.execute(sql`
      update fry_batches set status = 'closed', closed_at = now(), closed_by = ${ctx.userId}::uuid,
                             close_reason = ${reason.slice(0, 300)}
      where tenant_id = ${ctx.tenantId}::uuid and id = ${b.id}::uuid`);
    await this.audit(tx, ctx, b.id, 'fry_batch.closed', {
      reason,
      headsWrittenOff: heads,
      valueWrittenOff: value,
    });
    await emitEvent(tx, ctx.tenantId, 'breeding.fry_batch_closed', {
      fryBatchId: b.id,
      headsWrittenOff: heads,
      valueWrittenOff: value,
    });
  }

  /** A record's date: today at the batch's warehouse by default; never before the spawn or in the future. */
  private async occurred(tx: Tx, ctx: TenantCtx, b: Locked, on: string | undefined): Promise<string> {
    const today = await localDate(tx, ctx, b.warehouseId);
    const d = on ?? today;
    if (d > today) throw new AppError('validation_failed', 'The date is in the future.');
    if (d < b.spawnedOn) throw new AppError('validation_failed', 'The date is before the spawn.');
    return d;
  }

  private async checkTank(tx: Tx, ctx: TenantCtx, tankId: string, warehouseId: string) {
    const t = await tankRef(tx, ctx, tankId);
    if (t.warehouseId !== warehouseId)
      throw new AppError('validation_failed', 'That tank is in another warehouse.');
    if (t.status !== 'active') throw new AppError('validation_failed', 'That tank is retired.');
  }

  private async bredQuarantine(tx: Tx, ctx: TenantCtx): Promise<boolean> {
    const rows = await tx.execute<{ q: boolean }>(
      sql`select bred_quarantine as q from livestock_settings where tenant_id = ${ctx.tenantId}::uuid`,
    );
    return rows[0]?.q ?? false;
  }

  private audit(tx: Tx, ctx: TenantCtx, id: string, action: string, metadata: Record<string, unknown>) {
    return appendAudit(tx, {
      tenantId: ctx.tenantId,
      actorUserId: ctx.userId,
      action,
      entityType: 'fry_batch',
      entityId: id,
      metadata,
      ip: ctx.ip,
    });
  }
}

async function summaries(tx: Tx, ctx: TenantCtx, where: SQL, limit: number): Promise<FryBatchSummary[]> {
  const rows = await tx.execute<{
    id: string;
    number: string;
    status: FryBatchSummary['status'];
    stage: FryBatchSummary['stage'];
    count: number;
    value: string;
    pair_id: string;
    pair_number: string;
    pair_name: string | null;
    event_id: string;
    spawn_number: string;
    spawned_on: string;
    kind: FryBatchSummary['kind'];
    listing_id: string;
    listing_name: string;
    warehouse_id: string;
    warehouse_code: string;
    tank_id: string | null;
    tank_code: string | null;
    closed_at: string | null;
    close_reason: string | null;
    created_at: string;
  }>(sql`
    select fb.id, fb.number, fb.status, fb.stage, fb.count, fb.value, fb.pair_id, p.number as pair_number,
           p.name as pair_name, fb.event_id, e.number as spawn_number, e.spawned_on::text as spawned_on, e.kind,
           fb.listing_id, l.name as listing_name, fb.warehouse_id, w.code as warehouse_code, fb.tank_id,
           t.code as tank_code, fb.closed_at, fb.close_reason, fb.created_at
    from fry_batches fb
    join breeding_events e on e.id = fb.event_id
    join breeding_pairs p on p.id = fb.pair_id
    join species_listings l on l.id = fb.listing_id
    join warehouses w on w.id = fb.warehouse_id
    left join tanks t on t.id = fb.tank_id
    where fb.tenant_id = ${ctx.tenantId}::uuid ${where}
    order by fb.id desc
    limit ${limit}`);
  if (rows.length === 0) return [];
  const stats = new Map(
    (
      await fryStats(
        tx,
        ctx,
        sql`and fb.id in (${sql.join(
          rows.map((r) => sql`${r.id}::uuid`),
          sql`, `,
        )})`,
      )
    ).map((s) => [s.fryBatchId, summarize([s])]),
  );
  const currency = (
    await tx.execute<{ c: string }>(
      sql`select base_currency as c from tenants where id = ${ctx.tenantId}::uuid`,
    )
  )[0]!.c;
  return rows.map((r) => {
    const s = stats.get(r.id)!;
    const value = Number(r.value);
    return {
      id: r.id,
      number: r.number,
      status: r.status,
      stage: r.stage,
      count: r.count,
      value,
      unitCost: r.count > 0 ? Math.round(value / r.count) : 0,
      currency,
      pairId: r.pair_id,
      pairNumber: r.pair_number,
      pairName: r.pair_name,
      eventId: r.event_id,
      spawnNumber: r.spawn_number,
      spawnedOn: r.spawned_on,
      kind: r.kind,
      listingId: r.listing_id,
      listingName: r.listing_name,
      warehouseId: r.warehouse_id,
      warehouseCode: r.warehouse_code,
      tankId: r.tank_id,
      tankCode: r.tank_code,
      spawns: s.spawns,
      eggs: s.eggs,
      hatched: s.hatched,
      released: s.released,
      losses: s.losses,
      hatchRate: s.hatchRate,
      survivalRate: s.survivalRate,
      costIn: s.costIn,
      releasedValue: s.releasedValue,
      costPerReleased: s.costPerReleased,
      closedAt: r.closed_at ? iso(r.closed_at) : null,
      closeReason: r.close_reason,
      createdAt: iso(r.created_at),
    };
  });
}

@Controller('breeding')
export class FryController {
  constructor(@Inject(FryService) private readonly svc: FryService) {}

  @Post('events')
  @RequireIdempotency()
  spawn(@Body(new ZodPipe(createSpawnRequest)) body: Spawn, @Req() req: AppRequest) {
    return this.svc.spawn(req, body);
  }

  @Get('batches')
  list(@Query(new ZodPipe(fryBatchQuery)) q: z.infer<typeof fryBatchQuery>, @Req() req: AppRequest) {
    return this.svc.list(req, q);
  }

  @Get('batches/:id')
  get(@Param('id', new ZodPipe(uuid)) id: string, @Req() req: AppRequest) {
    return this.svc.get(req, id);
  }

  @Post('batches/:id/stage')
  stage(
    @Param('id', new ZodPipe(uuid)) id: string,
    @Body(new ZodPipe(advanceStageRequest)) body: Stage,
    @Req() req: AppRequest,
  ) {
    return this.svc.stage(req, id, body);
  }

  @Post('batches/:id/losses')
  @RequireIdempotency()
  loss(
    @Param('id', new ZodPipe(uuid)) id: string,
    @Body(new ZodPipe(recordFryLossRequest)) body: Loss,
    @Req() req: AppRequest,
  ) {
    return this.svc.loss(req, id, body);
  }

  @Post('batches/:id/recount')
  recount(
    @Param('id', new ZodPipe(uuid)) id: string,
    @Body(new ZodPipe(recountFryRequest)) body: Recount,
    @Req() req: AppRequest,
  ) {
    return this.svc.recount(req, id, body);
  }

  @Post('batches/:id/move')
  move(
    @Param('id', new ZodPipe(uuid)) id: string,
    @Body(new ZodPipe(moveFryRequest)) body: Move,
    @Req() req: AppRequest,
  ) {
    return this.svc.move(req, id, body);
  }

  @Post('batches/:id/growth-records')
  growth(
    @Param('id', new ZodPipe(uuid)) id: string,
    @Body(new ZodPipe(growthRecordRequest)) body: Growth,
    @Req() req: AppRequest,
  ) {
    return this.svc.growth(req, id, body);
  }

  @Post('batches/:id/feedings')
  @RequireIdempotency()
  feeding(
    @Param('id', new ZodPipe(uuid)) id: string,
    @Body(new ZodPipe(feedingRequest)) body: Feeding,
    @Req() req: AppRequest,
  ) {
    return this.svc.feeding(req, id, body);
  }

  @Post('batches/:id/costs')
  @RequireIdempotency()
  addCost(
    @Param('id', new ZodPipe(uuid)) id: string,
    @Body(new ZodPipe(fryCostRequest)) body: Cost,
    @Req() req: AppRequest,
  ) {
    return this.svc.addCost(req, id, body);
  }

  @Post('batches/:id/costs/:costId/void')
  voidCost(
    @Param('id', new ZodPipe(uuid)) id: string,
    @Param('costId', new ZodPipe(uuid)) costId: string,
    @Body(new ZodPipe(voidFryCostRequest)) body: z.infer<typeof voidFryCostRequest>,
    @Req() req: AppRequest,
  ) {
    return this.svc.voidCost(req, id, costId, body);
  }

  @Post('batches/:id/releases')
  @RequireIdempotency()
  release(
    @Param('id', new ZodPipe(uuid)) id: string,
    @Body(new ZodPipe(releaseFryRequest)) body: Release,
    @Req() req: AppRequest,
  ) {
    return this.svc.release(req, id, body);
  }

  @Post('batches/:id/close')
  close(
    @Param('id', new ZodPipe(uuid)) id: string,
    @Body(new ZodPipe(closeFryBatchRequest)) body: z.infer<typeof closeFryBatchRequest>,
    @Req() req: AppRequest,
  ) {
    return this.svc.close(req, id, body);
  }
}
