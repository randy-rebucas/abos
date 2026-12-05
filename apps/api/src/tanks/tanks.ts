import { Body, Controller, Get, Inject, Injectable, Param, Patch, Post, Query, Req } from '@nestjs/common';
import { createTankRequest, type Tank, tankQuery, updateTankRequest, uuid } from '@abos/contracts';
import { appendAudit, type Tx } from '@abos/database';
import { sql } from 'drizzle-orm';
import type { z } from 'zod';
import { AppError } from '../common/errors.js';
import type { AppRequest } from '../common/request.js';
import { type TenantCtx, TenantScope } from '../common/tenant-scope.js';
import { ZodPipe } from '../common/zod.pipe.js';

const TANKS = { feature: 'tanks' } as const;
const READ = ['tanks.read', 'tanks.manage', 'tanks.maintain'] as const;

/**
 * Tanks (spec §3.4; Milestone 6a builds the register, Milestone 7 adds water readings and
 * maintenance). A tank sits in a warehouse or store; livestock positions point at it.
 */
@Injectable()
export class TanksService {
  constructor(@Inject(TenantScope) private readonly scope: TenantScope) {}

  list(req: AppRequest, q: z.infer<typeof tankQuery>) {
    return this.scope.run(req, READ, async (tx, ctx) => ({ items: await loadTanks(tx, ctx, q) }), TANKS);
  }

  get(req: AppRequest, id: string): Promise<Tank> {
    return this.scope.run(req, READ, (tx, ctx) => this.one(tx, ctx, id), TANKS);
  }

  create(req: AppRequest, input: z.infer<typeof createTankRequest>): Promise<Tank> {
    return this.scope.run(
      req,
      'tanks.manage',
      async (tx, ctx) => {
        const w = await tx.execute<{ status: string }>(
          sql`select status from warehouses where tenant_id = ${ctx.tenantId}::uuid and id = ${input.warehouseId}::uuid`,
        );
        if (!w[0]) throw new AppError('not_found', 'Warehouse not found.');
        if (w[0].status !== 'active') throw new AppError('validation_failed', 'That warehouse is archived.');
        const rows = await tx.execute<{ id: string }>(sql`
          insert into tanks (tenant_id, warehouse_id, code, name, purpose, water_type, volume_liters, length_cm,
                             width_cm, height_cm, system_group, profile_id, notes)
          values (${ctx.tenantId}::uuid, ${input.warehouseId}::uuid, ${input.code}, ${input.name}, ${input.purpose},
                  ${input.waterType}, ${input.volumeLiters}, ${input.lengthCm}, ${input.widthCm}, ${input.heightCm},
                  ${input.systemGroup}, ${input.profileId}::uuid, ${input.notes})
          returning id`);
        const id = rows[0]!.id;
        await appendAudit(tx, {
          tenantId: ctx.tenantId,
          actorUserId: ctx.userId,
          action: 'tank.created',
          entityType: 'tank',
          entityId: id,
          metadata: {
            code: input.code,
            warehouseId: input.warehouseId,
            purpose: input.purpose,
            profileId: input.profileId,
          },
          ip: ctx.ip,
        });
        return this.one(tx, ctx, id);
      },
      TANKS,
    );
  }

  update(req: AppRequest, id: string, input: z.infer<typeof updateTankRequest>): Promise<Tank> {
    return this.scope.run(
      req,
      'tanks.manage',
      async (tx, ctx) => {
        const cur = await this.one(tx, ctx, id);
        if (input.status === 'retired' && cur.status === 'active' && cur.headCount > 0)
          throw new AppError('tank_not_empty');
        const cols: Record<keyof typeof input, string> = {
          code: 'code',
          name: 'name',
          purpose: 'purpose',
          waterType: 'water_type',
          volumeLiters: 'volume_liters',
          lengthCm: 'length_cm',
          widthCm: 'width_cm',
          heightCm: 'height_cm',
          systemGroup: 'system_group',
          profileId: 'profile_id',
          notes: 'notes',
          status: 'status',
        };
        const sets = (Object.keys(input) as (keyof typeof input)[])
          .filter((k) => input[k] !== undefined)
          .map((k) => sql`${sql.identifier(cols[k])} = ${input[k]}`);
        if (sets.length > 0)
          await tx.execute(sql`
            update tanks set ${sql.join(sets, sql`, `)}
            where tenant_id = ${ctx.tenantId}::uuid and id = ${id}::uuid`);
        await appendAudit(tx, {
          tenantId: ctx.tenantId,
          actorUserId: ctx.userId,
          action: 'tank.updated',
          entityType: 'tank',
          entityId: id,
          metadata: { fields: Object.keys(input) },
          ip: ctx.ip,
        });
        return this.one(tx, ctx, id);
      },
      TANKS,
    );
  }

  private async one(tx: Tx, ctx: TenantCtx, id: string): Promise<Tank> {
    const t = (await loadTanks(tx, ctx, {}, id))[0];
    if (!t) throw new AppError('not_found');
    return t;
  }
}

/** Tanks with their current head count (shared with the livestock module). */
export async function loadTanks(
  tx: Tx,
  ctx: Pick<TenantCtx, 'tenantId'>,
  q: z.infer<typeof tankQuery>,
  id?: string,
): Promise<Tank[]> {
  const rows = await tx.execute<{
    id: string;
    code: string;
    name: string;
    warehouse_id: string;
    warehouse_code: string;
    branch_id: string | null;
    purpose: Tank['purpose'];
    water_type: Tank['waterType'];
    volume_liters: string | null;
    length_cm: string | null;
    width_cm: string | null;
    height_cm: string | null;
    system_group: string | null;
    profile_id: string | null;
    profile_name: string | null;
    status: Tank['status'];
    notes: string | null;
    heads: string;
    batches: string;
    created_at: string;
    updated_at: string;
  }>(sql`
    select t.*, w.code as warehouse_code, w.branch_id, wp.name as profile_name,
           coalesce(p.heads, 0) as heads, coalesce(p.batches, 0) as batches
    from tanks t
    join warehouses w on w.id = t.warehouse_id and w.tenant_id = t.tenant_id
    left join water_profiles wp on wp.id = t.profile_id
    left join (select ps.tank_id, sum(ps.on_hand) as heads, count(*) filter (where ps.on_hand > 0) as batches
               from livestock_positions ps where ps.tenant_id = ${ctx.tenantId}::uuid and ps.tank_id is not null
               group by ps.tank_id) p on p.tank_id = t.id
    where t.tenant_id = ${ctx.tenantId}::uuid
      ${id ? sql`and t.id = ${id}::uuid` : sql``}
      ${q.warehouseId ? sql`and t.warehouse_id = ${q.warehouseId}::uuid` : sql``}
      ${q.status ? sql`and t.status = ${q.status}` : sql``}
      ${q.purpose ? sql`and t.purpose = ${q.purpose}` : sql``}
    order by t.status, t.code`);
  const n = (v: string | null) => (v === null ? null : Number(v));
  return rows.map((r) => ({
    id: r.id,
    code: r.code,
    name: r.name,
    warehouseId: r.warehouse_id,
    warehouseCode: r.warehouse_code,
    branchId: r.branch_id,
    purpose: r.purpose,
    waterType: r.water_type,
    volumeLiters: n(r.volume_liters),
    lengthCm: n(r.length_cm),
    widthCm: n(r.width_cm),
    heightCm: n(r.height_cm),
    systemGroup: r.system_group,
    profileId: r.profile_id,
    profileName: r.profile_name,
    status: r.status,
    notes: r.notes,
    headCount: Number(r.heads),
    batchCount: Number(r.batches),
    createdAt: new Date(r.created_at).toISOString(),
    updatedAt: new Date(r.updated_at).toISOString(),
  }));
}

@Controller('tanks')
export class TanksController {
  constructor(@Inject(TanksService) private readonly svc: TanksService) {}

  @Get()
  list(@Query(new ZodPipe(tankQuery)) q: z.infer<typeof tankQuery>, @Req() req: AppRequest) {
    return this.svc.list(req, q);
  }

  @Post()
  create(
    @Body(new ZodPipe(createTankRequest)) body: z.infer<typeof createTankRequest>,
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
    @Body(new ZodPipe(updateTankRequest)) body: z.infer<typeof updateTankRequest>,
    @Req() req: AppRequest,
  ) {
    return this.svc.update(req, id, body);
  }
}
