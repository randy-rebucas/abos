import { Body, Controller, Get, Inject, Injectable, Param, Post, Query, Req } from '@nestjs/common';
import {
  type Batch,
  batchQuery,
  type BatchSummary,
  changeBatchStatusRequest,
  createBatchRequest,
  type LivestockItem,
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
import { postLivestockOpening } from '../finance/posting.js';
import { addDays, idCursor, iso, LIVESTOCK, LIVESTOCK_READ, LivestockLedger } from './common.js';
import { loadItems } from './items.js';

type CreateBatch = z.infer<typeof createBatchRequest>;

/**
 * Livestock batches (spec §3.3, domain model §3). A batch is one acquisition of one listing: its
 * head count and cost pool change only through the livestock ledger. Milestone 6a records opening
 * livestock; goods receipts (6b) and breeding releases (7) create batches through the same ledger.
 */
@Injectable()
export class BatchesService {
  constructor(
    @Inject(TenantScope) private readonly scope: TenantScope,
    @Inject(LivestockLedger) private readonly ledger: LivestockLedger,
  ) {}

  create(req: AppRequest, input: CreateBatch): Promise<Batch> {
    return this.scope.run(req, 'livestock.adjust', (tx, ctx) => this.open(tx, ctx, input), LIVESTOCK);
  }

  private async open(tx: Tx, ctx: TenantCtx, input: CreateBatch): Promise<Batch> {
    const listing = (
      await tx.execute<{
        status: string;
        species_id: string | null;
        species_group: string;
        tracked: boolean;
      }>(sql`
        select status, species_id, species_group, individual_tracking as tracked from species_listings
        where tenant_id = ${ctx.tenantId}::uuid and id = ${input.listingId}::uuid`)
    )[0];
    if (!listing) throw new AppError('not_found', 'Listing not found.');
    if (listing.status !== 'active') throw new AppError('validation_failed', 'That listing is archived.');
    const w = (
      await tx.execute<{ status: string }>(
        sql`select status from warehouses where tenant_id = ${ctx.tenantId}::uuid and id = ${input.warehouseId}::uuid`,
      )
    )[0];
    if (!w) throw new AppError('not_found', 'Warehouse not found.');
    if (w.status !== 'active') throw new AppError('validation_failed', 'That warehouse is archived.');
    if (input.tankId) {
      const t = (
        await tx.execute<{ warehouse_id: string; status: string }>(
          sql`select warehouse_id, status from tanks where tenant_id = ${ctx.tenantId}::uuid and id = ${input.tankId}::uuid`,
        )
      )[0];
      if (!t) throw new AppError('not_found', 'Tank not found.');
      if (t.warehouse_id !== input.warehouseId)
        throw new AppError('validation_failed', 'That tank is in another warehouse.');
      if (t.status !== 'active') throw new AppError('validation_failed', 'That tank is retired.');
    }
    if (input.supplierId) {
      const s = await tx.execute(
        sql`select 1 from suppliers where tenant_id = ${ctx.tenantId}::uuid and id = ${input.supplierId}::uuid`,
      );
      if (s.length === 0) throw new AppError('not_found', 'Supplier not found.');
    }
    const items = input.items ?? [];
    if (listing.tracked) {
      if (input.quantity > 500)
        throw new AppError('validation_failed', 'Record at most 500 individually tracked animals at a time.');
      if (items.length !== 0 && items.length !== input.quantity)
        throw new AppError('validation_failed', 'Give one entry per animal, or none.');
    } else if (items.length > 0) {
      throw new AppError('validation_failed', 'This listing does not track individual animals.');
    }

    const today = await this.ledger.today(tx, ctx, input.warehouseId);
    const acquiredOn = input.acquiredOn ?? today;
    if (acquiredOn > today) throw new AppError('validation_failed', 'The acquisition date is in the future.');
    const rule = await this.ledger.quarantineRule(tx, ctx, listing.species_group as never);
    const status = input.status ?? (rule.waived ? 'saleable' : 'quarantine');
    const until = status === 'quarantine' ? addDays(today, input.quarantineDays ?? rule.days) : null;

    const number = await this.ledger.nextNumber(tx, 'livestock_batch', 'LB');
    const rows = await tx.execute<{ id: string }>(sql`
      insert into livestock_batches (tenant_id, number, listing_id, species_id, warehouse_id, origin, supplier_id,
                                     source_note, acquired_on, quantity_received, acquisition_cost, status,
                                     quarantine_until, notes, created_by)
      values (${ctx.tenantId}::uuid, ${number}, ${input.listingId}::uuid, ${listing.species_id}::uuid,
              ${input.warehouseId}::uuid, 'opening', ${input.supplierId}::uuid, ${input.sourceNote}, ${acquiredOn}::date,
              ${input.quantity}, ${input.totalCost}, ${status}, ${until}::date, ${input.notes}, ${ctx.userId}::uuid)
      returning id`);
    const id = rows[0]!.id;
    await tx.execute(sql`
      insert into livestock_status_events (tenant_id, batch_id, from_status, to_status, reason, quarantine_until,
                                           actor_user_id)
      values (${ctx.tenantId}::uuid, ${id}::uuid, null, ${status},
              ${status === 'quarantine' ? 'Quarantine on arrival' : rule.waived && !input.status ? 'Quarantine waived for this group' : 'Opening stock'},
              ${until}::date, ${ctx.userId}::uuid)`);
    if (listing.tracked) {
      for (let i = 0; i < input.quantity; i++) {
        const it = items[i];
        await tx.execute(sql`
          insert into livestock_items (tenant_id, batch_id, tag, name, sex, hatched_on, tank_id, notes)
          values (${ctx.tenantId}::uuid, ${id}::uuid, ${it?.tag ?? `${number}-${i + 1}`}, ${it?.name ?? null},
                  ${it?.sex ?? 'unknown'}, ${it?.hatchedOn ?? null}::date, ${input.tankId}::uuid, ${it?.notes ?? null})`);
      }
    }
    const m = await this.ledger.post(tx, {
      batchId: id,
      tankId: input.tankId,
      type: 'opening',
      quantity: input.quantity,
      inValue: input.totalCost,
      sourceType: 'livestock_batch',
      sourceId: id,
    });
    await appendAudit(tx, {
      tenantId: ctx.tenantId,
      actorUserId: ctx.userId,
      action: 'livestock_batch.created',
      entityType: 'livestock_batch',
      entityId: id,
      metadata: {
        number,
        listingId: input.listingId,
        warehouseId: input.warehouseId,
        tankId: input.tankId,
        origin: 'opening',
        quantity: input.quantity,
        value: m.value,
        status,
      },
      ip: ctx.ip,
    });
    await emitEvent(tx, ctx.tenantId, 'livestock.batch_created', {
      batchId: id,
      listingId: input.listingId,
      warehouseId: input.warehouseId,
      origin: 'opening',
      quantity: input.quantity,
      value: m.value,
      status,
    });
    await postLivestockOpening(tx, ctx, id);
    return this.load(tx, ctx, id);
  }

  list(req: AppRequest, q: z.infer<typeof batchQuery>) {
    const cursor = idCursor(q.cursor);
    return this.scope.run(
      req,
      LIVESTOCK_READ,
      async (tx, ctx) => {
        const term = q.q ? `%${q.q.replace(/[\\%_]/g, (c) => `\\${c}`)}%` : null;
        const rows = await summaries(
          tx,
          ctx,
          sql`
            ${q.listingId ? sql`and b.listing_id = ${q.listingId}::uuid` : sql``}
            ${q.warehouseId ? sql`and b.warehouse_id = ${q.warehouseId}::uuid` : sql``}
            ${q.tankId ? sql`and exists (select 1 from livestock_positions p where p.batch_id = b.id and p.tank_id = ${q.tankId}::uuid and p.on_hand > 0)` : sql``}
            ${q.status === 'live' ? sql`and b.status <> 'depleted'` : q.status ? sql`and b.status = ${q.status}` : sql``}
            ${term ? sql`and (b.number ilike ${term} or l.name ilike ${term} or l.code ilike ${term})` : sql``}
            ${cursor ? sql`and b.id < ${cursor}::uuid` : sql``}`,
          q.limit + 1,
        );
        const currency = await this.ledger.currency(tx, ctx);
        const page = rows.slice(0, q.limit);
        return {
          items: page.map((r) => toSummary(r, currency)),
          nextCursor: rows.length > q.limit ? (page.at(-1)?.id ?? null) : null,
        };
      },
      LIVESTOCK,
    );
  }

  get(req: AppRequest, id: string): Promise<Batch> {
    return this.scope.run(req, LIVESTOCK_READ, (tx, ctx) => this.load(tx, ctx, id), LIVESTOCK);
  }

  /**
   * Moves a batch between quarantine, saleable, on hold and sick (domain model §3). Leaving
   * quarantine before its end needs livestock.quarantine.release_early and a reason; putting a batch
   * on hold or sick, and clearing it again, needs a reason.
   */
  changeStatus(req: AppRequest, id: string, input: z.infer<typeof changeBatchStatusRequest>): Promise<Batch> {
    return this.scope.run(
      req,
      'livestock.status',
      async (tx, ctx) => {
        const b = (
          await tx.execute<{
            status: string;
            quarantine_until: string | null;
            warehouse_id: string;
            species_group: string;
          }>(sql`
            select b.status, b.quarantine_until::text as quarantine_until, b.warehouse_id, l.species_group
            from livestock_batches b join species_listings l on l.id = b.listing_id
            where b.tenant_id = ${ctx.tenantId}::uuid and b.id = ${id}::uuid for update of b`)
        )[0];
        if (!b) throw new AppError('not_found');
        if (b.status === 'depleted') throw new AppError('invalid_status', 'This batch has no animals left.');
        if (b.status === input.status)
          throw new AppError('invalid_status', 'The batch already has this status.');
        const reason = input.reason;
        const today = await this.ledger.today(tx, ctx, b.warehouse_id);
        let early = false;
        // Leaving quarantine for sale or for breeding follows the same rule (broodstock: Milestone 7b).
        const release = input.status === 'saleable' || input.status === 'broodstock';
        if (
          input.status === 'on_hold' ||
          input.status === 'sick' ||
          b.status === 'broodstock' ||
          (release && b.status !== 'quarantine')
        )
          if (!reason) throw new AppError('validation_failed', 'Give a reason.');
        if (b.status === 'quarantine' && release && b.quarantine_until! > today) {
          const perms = await this.scope.permissions(tx);
          if (!perms.has('livestock.quarantine.release_early')) throw new AppError('quarantine_not_complete');
          if (!reason) throw new AppError('validation_failed', 'Give a reason for releasing early.');
          early = true;
        }
        let until: string | null = null;
        if (input.status === 'quarantine') {
          const rule = await this.ledger.quarantineRule(tx, ctx, b.species_group as never);
          until = addDays(today, input.quarantineDays ?? rule.days);
        }
        await tx.execute(sql`
          update livestock_batches set status = ${input.status}, quarantine_until = ${until}::date
          where tenant_id = ${ctx.tenantId}::uuid and id = ${id}::uuid`);
        await tx.execute(sql`
          insert into livestock_status_events (tenant_id, batch_id, from_status, to_status, reason, early_release,
                                               quarantine_until, actor_user_id)
          values (${ctx.tenantId}::uuid, ${id}::uuid, ${b.status}, ${input.status}, ${reason}, ${early},
                  ${until}::date, ${ctx.userId}::uuid)`);
        await appendAudit(tx, {
          tenantId: ctx.tenantId,
          actorUserId: ctx.userId,
          action: 'livestock_batch.status_changed',
          entityType: 'livestock_batch',
          entityId: id,
          metadata: { from: b.status, to: input.status, earlyRelease: early, quarantineUntil: until },
          ip: ctx.ip,
        });
        await emitEvent(tx, ctx.tenantId, 'livestock.status_changed', {
          batchId: id,
          fromStatus: b.status,
          toStatus: input.status,
          earlyRelease: early,
        });
        return this.load(tx, ctx, id);
      },
      LIVESTOCK,
    );
  }

  async load(tx: Tx, ctx: TenantCtx, id: string): Promise<Batch> {
    const rows = await summaries(tx, ctx, sql`and b.id = ${id}::uuid`, 1);
    const r = rows[0];
    if (!r) throw new AppError('not_found');
    const currency = await this.ledger.currency(tx, ctx);
    const movements = await tx.execute<{
      id: string;
      type: Batch['movements'][number]['type'];
      quantity: number;
      value: string;
      unit_cost: string;
      on_hand_after: number;
      value_after: string;
      tank_id: string | null;
      tank_code: string | null;
      item_id: string | null;
      source_type: Batch['movements'][number]['sourceType'];
      source_id: string;
      source_line_id: string | null;
      actor_name: string | null;
      created_at: string;
    }>(sql`
      select m.*, t.code as tank_code, u.name as actor_name
      from livestock_movements m
      left join tanks t on t.id = m.tank_id
      left join users u on u.id = m.actor_user_id
      where m.tenant_id = ${ctx.tenantId}::uuid and m.batch_id = ${id}::uuid
      order by m.id`);
    const events = await tx.execute<{
      id: string;
      from_status: Batch['status'] | null;
      to_status: Batch['status'];
      reason: string | null;
      early_release: boolean;
      quarantine_until: string | null;
      actor_name: string | null;
      created_at: string;
    }>(sql`
      select e.id, e.from_status, e.to_status, e.reason, e.early_release, e.quarantine_until::text as quarantine_until,
             u.name as actor_name, e.created_at
      from livestock_status_events e left join users u on u.id = e.actor_user_id
      where e.tenant_id = ${ctx.tenantId}::uuid and e.batch_id = ${id}::uuid
      order by e.id`);
    const items: LivestockItem[] = r.individual_tracking ? await loadItems(tx, ctx, { batchId: id }) : [];
    const today = await this.ledger.today(tx, ctx, r.warehouse_id);
    const origin = await tx.execute<{
      source_batch_id: string | null;
      source_batch_number: string | null;
      source_fry_batch_id: string | null;
      source_fry_batch_number: string | null;
    }>(sql`
      select b.source_batch_id, sb.number as source_batch_number, b.source_fry_batch_id, fb.number as source_fry_batch_number
      from livestock_batches b
      left join livestock_batches sb on sb.id = b.source_batch_id
      left join fry_batches fb on fb.id = b.source_fry_batch_id
      where b.tenant_id = ${ctx.tenantId}::uuid and b.id = ${id}::uuid`);
    const o = origin[0]!;
    return {
      ...toSummary(r, currency),
      sourceNote: r.source_note,
      setAsideFrom:
        o.source_batch_id && o.source_batch_number
          ? { batchId: o.source_batch_id, number: o.source_batch_number }
          : null,
      bredFrom:
        o.source_fry_batch_id && o.source_fry_batch_number
          ? { fryBatchId: o.source_fry_batch_id, number: o.source_fry_batch_number }
          : null,
      notes: r.notes,
      quarantineComplete:
        r.status === 'quarantine' && r.quarantine_until !== null && r.quarantine_until <= today,
      movements: movements.map((m) => ({
        id: m.id,
        type: m.type,
        quantity: Number(m.quantity),
        value: Number(m.value),
        unitCost: Number(m.unit_cost),
        onHandAfter: Number(m.on_hand_after),
        valueAfter: Number(m.value_after),
        tankId: m.tank_id,
        tankCode: m.tank_code,
        itemId: m.item_id,
        sourceType: m.source_type,
        sourceId: m.source_id,
        sourceLineId: m.source_line_id,
        actorName: m.actor_name,
        createdAt: iso(m.created_at),
      })),
      statusEvents: events.map((e) => ({
        id: e.id,
        fromStatus: e.from_status,
        toStatus: e.to_status,
        reason: e.reason,
        earlyRelease: e.early_release,
        quarantineUntil: e.quarantine_until,
        actorName: e.actor_name,
        createdAt: iso(e.created_at),
      })),
      items,
    };
  }
}

interface SummaryRow extends Record<string, unknown> {
  id: string;
  number: string;
  listing_id: string;
  listing_code: string;
  listing_name: string;
  species_id: string | null;
  species_group: BatchSummary['group'];
  individual_tracking: boolean;
  warehouse_id: string;
  warehouse_code: string;
  branch_id: string | null;
  origin: BatchSummary['origin'];
  status: BatchSummary['status'];
  quarantine_until: string | null;
  acquired_on: string;
  quantity_received: number;
  on_hand: number;
  mortality: string;
  acquisition_cost: string;
  value: string;
  supplier_id: string | null;
  supplier_name: string | null;
  tanks: { tankId: string | null; tankCode: string | null; onHand: number }[];
  source_note: string | null;
  notes: string | null;
  created_at: string;
}

function summaries(tx: Tx, ctx: TenantCtx, where: ReturnType<typeof sql>, limit: number) {
  return tx.execute<SummaryRow>(sql`
    select b.id, b.number, b.listing_id, l.code as listing_code, l.name as listing_name, b.species_id,
           l.species_group, l.individual_tracking, b.warehouse_id, w.code as warehouse_code, w.branch_id, b.origin,
           b.status, b.quarantine_until::text as quarantine_until, b.acquired_on::text as acquired_on,
           b.quantity_received, b.on_hand, b.acquisition_cost, b.value, b.supplier_id, s.name as supplier_name,
           b.source_note, b.notes, b.created_at,
           (select coalesce(sum(-m.quantity), 0) from livestock_movements m
             where m.batch_id = b.id and m.type in ('mortality', 'mortality_void')) as mortality,
           (select coalesce(json_agg(json_build_object('tankId', p.tank_id, 'tankCode', t.code, 'onHand', p.on_hand)
                                     order by t.code nulls first), '[]'::json)
              from livestock_positions p left join tanks t on t.id = p.tank_id
             where p.batch_id = b.id and p.on_hand > 0) as tanks
    from livestock_batches b
    join species_listings l on l.id = b.listing_id
    join warehouses w on w.id = b.warehouse_id
    left join suppliers s on s.id = b.supplier_id
    where b.tenant_id = ${ctx.tenantId}::uuid ${where}
    order by b.id desc
    limit ${limit}`);
}

function toSummary(r: SummaryRow, currency: string): BatchSummary {
  const onHand = Number(r.on_hand);
  const value = Number(r.value);
  return {
    id: r.id,
    number: r.number,
    listingId: r.listing_id,
    listingCode: r.listing_code,
    listingName: r.listing_name,
    speciesId: r.species_id,
    group: r.species_group,
    individualTracking: r.individual_tracking,
    warehouseId: r.warehouse_id,
    warehouseCode: r.warehouse_code,
    branchId: r.branch_id,
    origin: r.origin,
    status: r.status,
    quarantineUntil: r.quarantine_until,
    acquiredOn: r.acquired_on,
    quantityReceived: Number(r.quantity_received),
    onHand,
    mortality: Number(r.mortality),
    acquisitionCost: Number(r.acquisition_cost),
    value,
    unitCost: onHand > 0 ? Math.round(value / onHand) : 0,
    currency,
    supplierId: r.supplier_id,
    supplierName: r.supplier_name,
    tanks: r.tanks.map((t) => ({ tankId: t.tankId, tankCode: t.tankCode, onHand: Number(t.onHand) })),
    createdAt: iso(r.created_at),
  };
}

@Controller('livestock/batches')
export class BatchesController {
  constructor(@Inject(BatchesService) private readonly svc: BatchesService) {}

  @Get()
  list(@Query(new ZodPipe(batchQuery)) q: z.infer<typeof batchQuery>, @Req() req: AppRequest) {
    return this.svc.list(req, q);
  }

  /** Opening livestock. */
  @Post()
  @RequireIdempotency()
  create(@Body(new ZodPipe(createBatchRequest)) body: CreateBatch, @Req() req: AppRequest) {
    return this.svc.create(req, body);
  }

  @Get(':id')
  get(@Param('id', new ZodPipe(uuid)) id: string, @Req() req: AppRequest) {
    return this.svc.get(req, id);
  }

  @Post(':id/status')
  status(
    @Param('id', new ZodPipe(uuid)) id: string,
    @Body(new ZodPipe(changeBatchStatusRequest)) body: z.infer<typeof changeBatchStatusRequest>,
    @Req() req: AppRequest,
  ) {
    return this.svc.changeStatus(req, id, body);
  }
}
