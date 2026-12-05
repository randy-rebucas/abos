import { Body, Controller, Get, Inject, Injectable, Param, Patch, Query, Req } from '@nestjs/common';
import { itemQuery, type LivestockItem, updateItemRequest, uuid } from '@abos/contracts';
import { appendAudit, type Tx } from '@abos/database';
import { sql } from 'drizzle-orm';
import type { z } from 'zod';
import { AppError } from '../common/errors.js';
import type { AppRequest } from '../common/request.js';
import { type TenantCtx, TenantScope } from '../common/tenant-scope.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { iso, LIVESTOCK, LIVESTOCK_READ } from './common.js';

/**
 * Individual animals of individually tracked listings (spec §3.3 "Individual Livestock Records"):
 * a tag, parentage and notes. Whether an animal is alive changes only through the ledger (a
 * mortality, and in 6b a sale); health, growth and photo history come with Milestone 7.
 */
@Injectable()
export class ItemsService {
  constructor(@Inject(TenantScope) private readonly scope: TenantScope) {}

  list(req: AppRequest, q: z.infer<typeof itemQuery>) {
    return this.scope.run(
      req,
      LIVESTOCK_READ,
      async (tx, ctx) => ({ items: await loadItems(tx, ctx, q) }),
      LIVESTOCK,
    );
  }

  get(req: AppRequest, id: string): Promise<LivestockItem> {
    return this.scope.run(req, LIVESTOCK_READ, (tx, ctx) => this.one(tx, ctx, id), LIVESTOCK);
  }

  update(req: AppRequest, id: string, input: z.infer<typeof updateItemRequest>): Promise<LivestockItem> {
    return this.scope.run(
      req,
      'livestock.manage',
      async (tx, ctx) => {
        await this.one(tx, ctx, id);
        for (const parent of [input.sireId, input.damId]) {
          if (!parent) continue;
          if (parent === id) throw new AppError('validation_failed', 'An animal cannot be its own parent.');
          const p = await tx.execute(
            sql`select 1 from livestock_items where tenant_id = ${ctx.tenantId}::uuid and id = ${parent}::uuid`,
          );
          if (p.length === 0) throw new AppError('not_found', 'Parent animal not found.');
        }
        const cols: Record<keyof typeof input, string> = {
          tag: 'tag',
          name: 'name',
          sex: 'sex',
          hatchedOn: 'hatched_on',
          sireId: 'sire_id',
          damId: 'dam_id',
          notes: 'notes',
        };
        const sets = (Object.keys(input) as (keyof typeof input)[])
          .filter((k) => input[k] !== undefined)
          .map((k) =>
            k === 'hatchedOn'
              ? sql`hatched_on = ${input[k]}::date`
              : k === 'sireId' || k === 'damId'
                ? sql`${sql.identifier(cols[k])} = ${input[k]}::uuid`
                : sql`${sql.identifier(cols[k])} = ${input[k]}`,
          );
        if (sets.length > 0)
          await tx.execute(sql`
            update livestock_items set ${sql.join(sets, sql`, `)}
            where tenant_id = ${ctx.tenantId}::uuid and id = ${id}::uuid`);
        await appendAudit(tx, {
          tenantId: ctx.tenantId,
          actorUserId: ctx.userId,
          action: 'livestock_item.updated',
          entityType: 'livestock_item',
          entityId: id,
          metadata: { fields: Object.keys(input) },
          ip: ctx.ip,
        });
        return this.one(tx, ctx, id);
      },
      LIVESTOCK,
    );
  }

  private async one(tx: Tx, ctx: TenantCtx, id: string): Promise<LivestockItem> {
    const r = (await loadItems(tx, ctx, {}, id))[0];
    if (!r) throw new AppError('not_found');
    return r;
  }
}

export async function loadItems(
  tx: Tx,
  ctx: Pick<TenantCtx, 'tenantId'>,
  q: z.infer<typeof itemQuery>,
  id?: string,
): Promise<LivestockItem[]> {
  const term = q.q ? `%${q.q.replace(/[\\%_]/g, (c) => `\\${c}`)}%` : null;
  const rows = await tx.execute<{
    id: string;
    batch_id: string;
    batch_number: string;
    listing_name: string;
    tag: string;
    name: string | null;
    sex: LivestockItem['sex'];
    hatched_on: string | null;
    sire_id: string | null;
    sire_tag: string | null;
    dam_id: string | null;
    dam_tag: string | null;
    tank_id: string | null;
    tank_code: string | null;
    status: LivestockItem['status'];
    notes: string | null;
    created_at: string;
    updated_at: string;
  }>(sql`
    select i.id, i.batch_id, b.number as batch_number, l.name as listing_name, i.tag, i.name, i.sex,
           i.hatched_on::text as hatched_on, i.sire_id, si.tag as sire_tag, i.dam_id, da.tag as dam_tag, i.tank_id,
           t.code as tank_code, i.status, i.notes, i.created_at, i.updated_at
    from livestock_items i
    join livestock_batches b on b.id = i.batch_id
    join species_listings l on l.id = b.listing_id
    left join livestock_items si on si.id = i.sire_id
    left join livestock_items da on da.id = i.dam_id
    left join tanks t on t.id = i.tank_id
    where i.tenant_id = ${ctx.tenantId}::uuid
      ${id ? sql`and i.id = ${id}::uuid` : sql``}
      ${q.batchId ? sql`and i.batch_id = ${q.batchId}::uuid` : sql``}
      ${q.listingId ? sql`and b.listing_id = ${q.listingId}::uuid` : sql``}
      ${q.status ? sql`and i.status = ${q.status}` : sql``}
      ${term ? sql`and (i.tag ilike ${term} or i.name ilike ${term})` : sql``}
    order by i.tag
    limit 500`);
  return rows.map((r) => ({
    id: r.id,
    batchId: r.batch_id,
    batchNumber: r.batch_number,
    listingName: r.listing_name,
    tag: r.tag,
    name: r.name,
    sex: r.sex,
    hatchedOn: r.hatched_on,
    sireId: r.sire_id,
    sireTag: r.sire_tag,
    damId: r.dam_id,
    damTag: r.dam_tag,
    tankId: r.tank_id,
    tankCode: r.tank_code,
    status: r.status,
    notes: r.notes,
    createdAt: iso(r.created_at),
    updatedAt: iso(r.updated_at),
  }));
}

@Controller('livestock/items')
export class ItemsController {
  constructor(@Inject(ItemsService) private readonly svc: ItemsService) {}

  @Get()
  list(@Query(new ZodPipe(itemQuery)) q: z.infer<typeof itemQuery>, @Req() req: AppRequest) {
    return this.svc.list(req, q);
  }

  @Get(':id')
  get(@Param('id', new ZodPipe(uuid)) id: string, @Req() req: AppRequest) {
    return this.svc.get(req, id);
  }

  @Patch(':id')
  update(
    @Param('id', new ZodPipe(uuid)) id: string,
    @Body(new ZodPipe(updateItemRequest)) body: z.infer<typeof updateItemRequest>,
    @Req() req: AppRequest,
  ) {
    return this.svc.update(req, id, body);
  }
}
