import { Body, Controller, Get, Inject, Injectable, Param, Patch, Post, Query, Req } from '@nestjs/common';
import {
  type Batch,
  type BreedingPair,
  createPairRequest,
  pairQuery,
  retirePairRequest,
  setAsideBroodstockRequest,
  updatePairRequest,
  uuid,
} from '@abos/contracts';
import { appendAudit, emitEvent, type Tx } from '@abos/database';
import { type SQL, sql } from 'drizzle-orm';
import type { z } from 'zod';
import { RequireIdempotency } from '../common/decorators.js';
import { AppError } from '../common/errors.js';
import type { AppRequest } from '../common/request.js';
import { type TenantCtx, TenantScope } from '../common/tenant-scope.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { BatchesService } from '../livestock/batches.js';
import { LivestockLedger, loadListings } from '../livestock/common.js';
import { tankRef } from '../tanks/common.js';
import { BREEDING, BREEDING_READ, iso, poolShare } from './common.js';
import { fryStats, summarize } from './stats.js';

type CreatePair = z.infer<typeof createPairRequest>;
type UpdatePair = z.infer<typeof updatePairRequest>;
type SetAside = z.infer<typeof setAsideBroodstockRequest>;

/**
 * Breeding pairs and broodstock (spec §3.6 breeding pair registration, parent identification;
 * Milestone 7b, ADR-031). Parents are livestock in broodstock batches, which the POS never offers.
 * A pair names tagged animals (sire, dam) or whole broodstock batches (a spawning group); its
 * parents are fixed once registered, and a pair is retired rather than deleted.
 */
@Injectable()
export class PairsService {
  constructor(
    @Inject(TenantScope) private readonly scope: TenantScope,
    @Inject(LivestockLedger) private readonly livestock: LivestockLedger,
  ) {}

  create(req: AppRequest, input: CreatePair): Promise<BreedingPair> {
    return this.scope.run(
      req,
      'breeding.manage',
      async (tx, ctx) => {
        const batchIds = [...new Set(input.parents.map((p) => p.batchId))];
        const batches = await tx.execute<{
          id: string;
          number: string;
          status: string;
          warehouse_id: string;
          listing_id: string;
          individual_tracking: boolean;
        }>(sql`
          select b.id, b.number, b.status, b.warehouse_id, b.listing_id, l.individual_tracking
          from livestock_batches b join species_listings l on l.id = b.listing_id
          where b.tenant_id = ${ctx.tenantId}::uuid and b.id in (${sql.join(
            batchIds.map((i) => sql`${i}::uuid`),
            sql`, `,
          )})`);
        if (batches.length !== batchIds.length)
          throw new AppError('not_found', 'A parent batch was not found.');
        const byId = new Map(batches.map((b) => [b.id, b]));
        const warehouseId = batches[0]!.warehouse_id;
        for (const b of batches) {
          if (b.status !== 'broodstock')
            throw new AppError(
              'invalid_status',
              `${b.number} is not broodstock. Set it aside as broodstock first.`,
            );
          if (b.warehouse_id !== warehouseId)
            throw new AppError('validation_failed', 'Every parent must be in one warehouse.');
        }
        const seen = new Set<string>();
        for (const p of input.parents) {
          const b = byId.get(p.batchId)!;
          const k = `${p.batchId}:${p.itemId ?? ''}`;
          if (seen.has(k)) throw new AppError('validation_failed', 'A parent is listed twice.');
          seen.add(k);
          if (p.itemId) {
            const it = await tx.execute<{ status: string }>(sql`
              select status from livestock_items
              where tenant_id = ${ctx.tenantId}::uuid and id = ${p.itemId}::uuid and batch_id = ${p.batchId}::uuid`);
            if (!it[0]) throw new AppError('not_found', `That animal is not in ${b.number}.`);
            if (it[0].status !== 'alive') throw new AppError('invalid_status', 'That animal is not alive.');
          } else if (b.individual_tracking && p.role !== 'group') {
            throw new AppError(
              'validation_failed',
              `Name the animal in ${b.number} (its listing tracks individuals).`,
            );
          }
        }
        const listingId = input.listingId ?? byId.get(input.parents[0]!.batchId)!.listing_id;
        const listing = (await loadListings(tx, ctx, [listingId])).get(listingId)!;
        if (!listing.active) throw new AppError('validation_failed', 'That listing is archived.');
        if (input.tankId) await this.checkTank(tx, ctx, input.tankId, warehouseId);

        const number = await this.livestock.nextNumber(tx, 'breeding_pair', 'BP');
        const rows = await tx.execute<{ id: string }>(sql`
          insert into breeding_pairs (tenant_id, number, name, kind, listing_id, warehouse_id, tank_id, notes, created_by)
          values (${ctx.tenantId}::uuid, ${number}, ${input.name}, ${input.kind}, ${listingId}::uuid,
                  ${warehouseId}::uuid, ${input.tankId}::uuid, ${input.notes}, ${ctx.userId}::uuid)
          returning id`);
        const id = rows[0]!.id;
        for (const p of input.parents)
          await tx.execute(sql`
            insert into breeding_pair_parents (tenant_id, pair_id, role, batch_id, item_id)
            values (${ctx.tenantId}::uuid, ${id}::uuid, ${p.role}, ${p.batchId}::uuid, ${p.itemId}::uuid)`);
        await appendAudit(tx, {
          tenantId: ctx.tenantId,
          actorUserId: ctx.userId,
          action: 'breeding_pair.created',
          entityType: 'breeding_pair',
          entityId: id,
          metadata: { number, kind: input.kind, listingId, parents: input.parents },
          ip: ctx.ip,
        });
        await emitEvent(tx, ctx.tenantId, 'breeding.pair_registered', {
          pairId: id,
          kind: input.kind,
          parentBatchIds: batchIds,
        });
        return this.load(tx, ctx, id);
      },
      BREEDING,
    );
  }

  update(req: AppRequest, id: string, input: UpdatePair): Promise<BreedingPair> {
    return this.scope.run(
      req,
      'breeding.manage',
      async (tx, ctx) => {
        const p = (
          await tx.execute<{ status: string; warehouse_id: string }>(sql`
            select status, warehouse_id from breeding_pairs
            where tenant_id = ${ctx.tenantId}::uuid and id = ${id}::uuid for update`)
        )[0];
        if (!p) throw new AppError('not_found');
        if (p.status !== 'active') throw new AppError('invalid_status', 'This pair is retired.');
        if (input.listingId) {
          const l = (await loadListings(tx, ctx, [input.listingId])).get(input.listingId)!;
          if (!l.active) throw new AppError('validation_failed', 'That listing is archived.');
        }
        if (input.tankId) await this.checkTank(tx, ctx, input.tankId, p.warehouse_id);
        const sets: SQL[] = [];
        if (input.name !== undefined) sets.push(sql`name = ${input.name}`);
        if (input.listingId !== undefined) sets.push(sql`listing_id = ${input.listingId}::uuid`);
        if (input.tankId !== undefined) sets.push(sql`tank_id = ${input.tankId}::uuid`);
        if (input.notes !== undefined) sets.push(sql`notes = ${input.notes}`);
        if (sets.length > 0) {
          await tx.execute(sql`
            update breeding_pairs set ${sql.join(sets, sql`, `)}
            where tenant_id = ${ctx.tenantId}::uuid and id = ${id}::uuid`);
          await appendAudit(tx, {
            tenantId: ctx.tenantId,
            actorUserId: ctx.userId,
            action: 'breeding_pair.updated',
            entityType: 'breeding_pair',
            entityId: id,
            metadata: { changes: input },
            ip: ctx.ip,
          });
        }
        return this.load(tx, ctx, id);
      },
      BREEDING,
    );
  }

  retire(req: AppRequest, id: string, input: z.infer<typeof retirePairRequest>): Promise<BreedingPair> {
    return this.scope.run(
      req,
      'breeding.manage',
      async (tx, ctx) => {
        const p = (
          await tx.execute<{ status: string; number: string }>(sql`
            select status, number from breeding_pairs
            where tenant_id = ${ctx.tenantId}::uuid and id = ${id}::uuid for update`)
        )[0];
        if (!p) throw new AppError('not_found');
        if (p.status !== 'active') throw new AppError('invalid_status', 'This pair is already retired.');
        await tx.execute(sql`
          update breeding_pairs
          set status = 'retired', retired_at = now(), retired_by = ${ctx.userId}::uuid, retire_reason = ${input.reason}
          where tenant_id = ${ctx.tenantId}::uuid and id = ${id}::uuid`);
        await appendAudit(tx, {
          tenantId: ctx.tenantId,
          actorUserId: ctx.userId,
          action: 'breeding_pair.retired',
          entityType: 'breeding_pair',
          entityId: id,
          metadata: { number: p.number, reason: input.reason },
          ip: ctx.ip,
        });
        await emitEvent(tx, ctx.tenantId, 'breeding.pair_retired', { pairId: id });
        return this.load(tx, ctx, id);
      },
      BREEDING,
    );
  }

  get(req: AppRequest, id: string): Promise<BreedingPair> {
    return this.scope.run(req, BREEDING_READ, (tx, ctx) => this.load(tx, ctx, id), BREEDING);
  }

  list(req: AppRequest, q: z.infer<typeof pairQuery>) {
    return this.scope.run(
      req,
      BREEDING_READ,
      async (tx, ctx) => {
        const term = q.q ? `%${q.q.replace(/[\\%_]/g, (c) => `\\${c}`)}%` : null;
        const ids = await tx.execute<{ id: string }>(sql`
          select p.id from breeding_pairs p
          where p.tenant_id = ${ctx.tenantId}::uuid
            ${q.status ? sql`and p.status = ${q.status}` : sql``}
            ${q.warehouseId ? sql`and p.warehouse_id = ${q.warehouseId}::uuid` : sql``}
            ${term ? sql`and (p.number ilike ${term} or p.name ilike ${term})` : sql``}
          order by p.status, p.id desc
          limit 200`);
        const items: BreedingPair[] = [];
        for (const r of ids) items.push(await this.load(tx, ctx, r.id));
        return { items };
      },
      BREEDING,
    );
  }

  async load(tx: Tx, ctx: TenantCtx, id: string): Promise<BreedingPair> {
    const p = (
      await tx.execute<{
        id: string;
        number: string;
        name: string | null;
        kind: BreedingPair['kind'];
        status: BreedingPair['status'];
        listing_id: string;
        listing_name: string;
        warehouse_id: string;
        warehouse_code: string;
        tank_id: string | null;
        tank_code: string | null;
        notes: string | null;
        retired_at: string | null;
        retire_reason: string | null;
        created_by_name: string | null;
        created_at: string;
        last_spawned_on: string | null;
        active_fry: string;
      }>(sql`
        select p.id, p.number, p.name, p.kind, p.status, p.listing_id, l.name as listing_name, p.warehouse_id,
               w.code as warehouse_code, p.tank_id, t.code as tank_code, p.notes, p.retired_at, p.retire_reason,
               u.name as created_by_name, p.created_at,
               (select max(e.spawned_on)::text from breeding_events e where e.pair_id = p.id) as last_spawned_on,
               (select count(*) from fry_batches f where f.pair_id = p.id and f.status = 'active') as active_fry
        from breeding_pairs p
        join species_listings l on l.id = p.listing_id
        join warehouses w on w.id = p.warehouse_id
        left join tanks t on t.id = p.tank_id
        left join users u on u.id = p.created_by
        where p.tenant_id = ${ctx.tenantId}::uuid and p.id = ${id}::uuid`)
    )[0];
    if (!p) throw new AppError('not_found');
    const parents = await tx.execute<{
      role: BreedingPair['parents'][number]['role'];
      batch_id: string;
      batch_number: string;
      batch_status: BreedingPair['parents'][number]['batchStatus'];
      listing_name: string;
      on_hand: number;
      item_id: string | null;
      tag: string | null;
      item_name: string | null;
      sex: BreedingPair['parents'][number]['itemSex'];
      item_status: string | null;
    }>(sql`
      select pp.role, pp.batch_id, b.number as batch_number, b.status as batch_status, l.name as listing_name,
             b.on_hand, pp.item_id, i.tag, i.name as item_name, i.sex, i.status as item_status
      from breeding_pair_parents pp
      join livestock_batches b on b.id = pp.batch_id
      join species_listings l on l.id = b.listing_id
      left join livestock_items i on i.id = pp.item_id
      where pp.tenant_id = ${ctx.tenantId}::uuid and pp.pair_id = ${id}::uuid
      order by case pp.role when 'sire' then 0 when 'dam' then 1 else 2 end, b.number, i.tag`);
    const stats = summarize(await fryStats(tx, ctx, sql`and fb.pair_id = ${id}::uuid`));
    return {
      id: p.id,
      number: p.number,
      name: p.name,
      kind: p.kind,
      status: p.status,
      listingId: p.listing_id,
      listingName: p.listing_name,
      warehouseId: p.warehouse_id,
      warehouseCode: p.warehouse_code,
      tankId: p.tank_id,
      tankCode: p.tank_code,
      notes: p.notes,
      parents: parents.map((r) => ({
        role: r.role,
        batchId: r.batch_id,
        batchNumber: r.batch_number,
        batchStatus: r.batch_status,
        listingName: r.listing_name,
        headsNow: r.item_id ? (r.item_status === 'alive' ? 1 : 0) : r.on_hand,
        itemId: r.item_id,
        itemTag: r.tag,
        itemName: r.item_name,
        itemSex: r.item_id ? r.sex : null,
        itemStatus: r.item_status,
      })),
      activeFryBatches: Number(p.active_fry),
      lastSpawnedOn: p.last_spawned_on,
      spawns: stats.spawns,
      eggs: stats.eggs,
      hatched: stats.hatched,
      released: stats.released,
      losses: stats.losses,
      hatchRate: stats.hatchRate,
      survivalRate: stats.survivalRate,
      costIn: stats.costIn,
      releasedValue: stats.releasedValue,
      costPerReleased: stats.costPerReleased,
      currency: await this.livestock.currency(tx, ctx),
      retiredAt: p.retired_at ? iso(p.retired_at) : null,
      retireReason: p.retire_reason,
      createdByName: p.created_by_name,
      createdAt: iso(p.created_at),
    };
  }

  private async checkTank(tx: Tx, ctx: TenantCtx, tankId: string, warehouseId: string) {
    const t = await tankRef(tx, ctx, tankId);
    if (t.warehouseId !== warehouseId)
      throw new AppError('validation_failed', 'That tank is in another warehouse.');
    if (t.status !== 'active') throw new AppError('validation_failed', 'That tank is retired.');
  }
}

/**
 * Setting broodstock aside: heads (or tagged animals) leave a batch for a new broodstock batch with
 * their share of its cost pool, through the livestock ledger. No journal: the value stays in
 * livestock inventory.
 */
@Injectable()
export class BroodstockService {
  constructor(
    @Inject(TenantScope) private readonly scope: TenantScope,
    @Inject(LivestockLedger) private readonly livestock: LivestockLedger,
    @Inject(BatchesService) private readonly batches: BatchesService,
  ) {}

  setAside(req: AppRequest, input: SetAside): Promise<Batch> {
    return this.scope.run(
      req,
      'breeding.manage',
      async (tx, ctx) => {
        const b = (
          await tx.execute<{
            number: string;
            status: string;
            listing_id: string;
            species_id: string | null;
            warehouse_id: string;
            origin: string;
            supplier_id: string | null;
            acquired_on: string;
            on_hand: number;
            value: string;
            individual_tracking: boolean;
          }>(sql`
            select b.number, b.status, b.listing_id, b.species_id, b.warehouse_id, b.origin, b.supplier_id,
                   b.acquired_on::text as acquired_on, b.on_hand, b.value, l.individual_tracking
            from livestock_batches b join species_listings l on l.id = b.listing_id
            where b.tenant_id = ${ctx.tenantId}::uuid and b.id = ${input.batchId}::uuid for update of b`)
        )[0];
        if (!b) throw new AppError('not_found', 'Batch not found.');
        if (!['saleable', 'on_hold', 'broodstock'].includes(b.status))
          throw new AppError(
            'invalid_status',
            `${b.number} is ${b.status.replace('_', ' ')}. Broodstock comes from animals out of quarantine and not under treatment.`,
          );
        if (input.toTankId) {
          const t = await tankRef(tx, ctx, input.toTankId);
          if (t.warehouseId !== b.warehouse_id)
            throw new AppError('validation_failed', 'That tank is in another warehouse.');
          if (t.status !== 'active') throw new AppError('validation_failed', 'That tank is retired.');
        }

        // What leaves: tagged animals one by one, or heads from one tank position.
        let fromTankId = input.fromTankId;
        let quantity: number;
        const itemIds = input.itemIds ?? [];
        if (b.individual_tracking) {
          if (itemIds.length === 0)
            throw new AppError('validation_failed', 'Choose the animals: this listing tracks individuals.');
          const items = await tx.execute<{ id: string; status: string; tank_id: string | null }>(sql`
            select id, status, tank_id from livestock_items
            where tenant_id = ${ctx.tenantId}::uuid and batch_id = ${input.batchId}::uuid and id in (${sql.join(
              itemIds.map((i) => sql`${i}::uuid`),
              sql`, `,
            )})`);
          if (items.length !== itemIds.length)
            throw new AppError('not_found', `An animal is not in ${b.number}.`);
          if (items.some((i) => i.status !== 'alive'))
            throw new AppError('invalid_status', 'An animal is not alive.');
          const tanks = new Set(items.map((i) => i.tank_id ?? ''));
          if (tanks.size > 1)
            throw new AppError('validation_failed', 'Set aside animals from one tank at a time.');
          fromTankId = items[0]!.tank_id;
          quantity = itemIds.length;
        } else {
          if (itemIds.length > 0)
            throw new AppError('validation_failed', 'This listing does not track individuals.');
          quantity = input.quantity!;
        }
        if (quantity > b.on_hand)
          throw new AppError('insufficient_stock', undefined, { batchId: input.batchId });

        // The value that will leave, worked out exactly as the ledger does, head by head for tagged animals.
        let value = 0;
        if (b.individual_tracking) {
          let v = Number(b.value);
          let n = b.on_hand;
          for (let i = 0; i < quantity; i++) {
            const s = poolShare(v, n, 1);
            value += s;
            v -= s;
            n -= 1;
          }
        } else {
          value = poolShare(Number(b.value), b.on_hand, quantity);
        }

        const today = await this.livestock.today(tx, ctx, b.warehouse_id);
        const number = await this.livestock.nextNumber(tx, 'livestock_batch', 'LB');
        const created = await tx.execute<{ id: string }>(sql`
          insert into livestock_batches (tenant_id, number, listing_id, species_id, warehouse_id, origin, supplier_id,
                                         source_note, acquired_on, quantity_received, acquisition_cost, status,
                                         source_batch_id, created_by)
          values (${ctx.tenantId}::uuid, ${number}, ${b.listing_id}::uuid, ${b.species_id}::uuid,
                  ${b.warehouse_id}::uuid, ${b.origin}, ${b.supplier_id}::uuid, ${`Set aside from ${b.number}`},
                  ${b.acquired_on}::date, ${quantity}, ${value}, 'broodstock', ${input.batchId}::uuid,
                  ${ctx.userId}::uuid)
          returning id`);
        const toBatchId = created[0]!.id;
        await tx.execute(sql`
          insert into livestock_status_events (tenant_id, batch_id, from_status, to_status, reason, actor_user_id)
          values (${ctx.tenantId}::uuid, ${toBatchId}::uuid, null, 'broodstock',
                  ${(input.reason ?? `Set aside as broodstock from ${b.number}`).slice(0, 500)}, ${ctx.userId}::uuid)`);
        const aNumber = await this.livestock.nextNumber(tx, 'broodstock_assignment', 'BA');
        const a = await tx.execute<{ id: string }>(sql`
          insert into broodstock_assignments (tenant_id, number, from_batch_id, to_batch_id, from_tank_id, to_tank_id,
                                              quantity, item_ids, reason, created_by)
          values (${ctx.tenantId}::uuid, ${aNumber}, ${input.batchId}::uuid, ${toBatchId}::uuid, ${fromTankId}::uuid,
                  ${input.toTankId}::uuid, ${quantity},
                  ${sql.raw(`'{${itemIds.join(',')}}'::uuid[]`)}, ${input.reason}, ${ctx.userId}::uuid)
          returning id`);
        const assignmentId = a[0]!.id;
        const moves = b.individual_tracking
          ? itemIds.map((i) => ({ item: i, q: 1 }))
          : [{ item: null, q: quantity }];
        let moved = 0;
        for (const m of moves) {
          const out = await this.livestock.post(tx, {
            batchId: input.batchId,
            tankId: fromTankId,
            itemId: m.item,
            type: 'broodstock_out',
            quantity: -m.q,
            sourceType: 'broodstock_assignment',
            sourceId: assignmentId,
          });
          moved += -out.value;
          await this.livestock.post(tx, {
            batchId: toBatchId,
            tankId: input.toTankId,
            itemId: m.item,
            type: 'broodstock_in',
            quantity: m.q,
            inValue: -out.value,
            sourceType: 'broodstock_assignment',
            sourceId: assignmentId,
          });
        }
        if (moved !== value) throw new Error(`broodstock value ${moved} differs from the expected ${value}`);
        await appendAudit(tx, {
          tenantId: ctx.tenantId,
          actorUserId: ctx.userId,
          action: 'livestock_batch.broodstock_set_aside',
          entityType: 'livestock_batch',
          entityId: toBatchId,
          metadata: {
            number,
            assignment: aNumber,
            fromBatchId: input.batchId,
            quantity,
            value,
            itemIds,
            today,
          },
          ip: ctx.ip,
        });
        await emitEvent(tx, ctx.tenantId, 'livestock.batch_created', {
          batchId: toBatchId,
          listingId: b.listing_id,
          warehouseId: b.warehouse_id,
          origin: b.origin,
          quantity,
          value,
          status: 'broodstock',
        });
        await emitEvent(tx, ctx.tenantId, 'breeding.broodstock_set_aside', {
          assignmentId,
          fromBatchId: input.batchId,
          toBatchId,
          quantity,
          value,
        });
        return this.batches.load(tx, ctx, toBatchId);
      },
      BREEDING,
    );
  }
}

@Controller('breeding')
export class PairsController {
  constructor(
    @Inject(PairsService) private readonly svc: PairsService,
    @Inject(BroodstockService) private readonly broodstock: BroodstockService,
  ) {}

  @Post('broodstock')
  @RequireIdempotency()
  setAside(@Body(new ZodPipe(setAsideBroodstockRequest)) body: SetAside, @Req() req: AppRequest) {
    return this.broodstock.setAside(req, body);
  }

  @Post('pairs')
  create(@Body(new ZodPipe(createPairRequest)) body: CreatePair, @Req() req: AppRequest) {
    return this.svc.create(req, body);
  }

  @Get('pairs')
  list(@Query(new ZodPipe(pairQuery)) q: z.infer<typeof pairQuery>, @Req() req: AppRequest) {
    return this.svc.list(req, q);
  }

  @Get('pairs/:id')
  get(@Param('id', new ZodPipe(uuid)) id: string, @Req() req: AppRequest) {
    return this.svc.get(req, id);
  }

  @Patch('pairs/:id')
  update(
    @Param('id', new ZodPipe(uuid)) id: string,
    @Body(new ZodPipe(updatePairRequest)) body: UpdatePair,
    @Req() req: AppRequest,
  ) {
    return this.svc.update(req, id, body);
  }

  @Post('pairs/:id/retire')
  retire(
    @Param('id', new ZodPipe(uuid)) id: string,
    @Body(new ZodPipe(retirePairRequest)) body: z.infer<typeof retirePairRequest>,
    @Req() req: AppRequest,
  ) {
    return this.svc.retire(req, id, body);
  }
}
