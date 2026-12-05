import { Body, Controller, Get, Inject, Injectable, Param, Post, Put, Query, Req } from '@nestjs/common';
import {
  evaluateReading,
  type ReadingEvaluation,
  recordWaterTestRequest,
  setTankRangesRequest,
  type TankParameterView,
  type TankWater,
  type TestMethod,
  uuid,
  voidRequest,
  WATER_PARAMETER_KEYS,
  WATER_PARAMETERS,
  type WaterParameter,
  type WaterTest,
  waterTestQuery,
} from '@abos/contracts';
import { appendAudit, emitEvent, type Tx } from '@abos/database';
import { sql } from 'drizzle-orm';
import type { z } from 'zod';
import { AppError } from '../common/errors.js';
import type { AppRequest } from '../common/request.js';
import { type TenantCtx, TenantScope } from '../common/tenant-scope.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { publishedSpecies } from '../knowledge/species.js';
import { publishedProfiles } from '../knowledge/water-profiles.js';
import { idCursor, iso, pastMoment, TANK_READ, type TankRef, TANKS, tankRef } from './common.js';

/**
 * Water quality (spec §3.4, domain model §8; Milestone 7a). Thresholds are never global: a tank's
 * effective safe range for a parameter is the intersection of the ranges of the species stocked in
 * it and of its aquarium-type profile, unless the shop overrides it for the tank. When the known
 * ranges do not overlap, the tank is an incompatible mix and the parameter has no range. Without
 * knowledge there is no reference range: ABOS never invents one.
 *
 * A water test is entered by a person, so an out-of-range value raises an event at once (sensor
 * readings arrive in Milestone 12 and are confirmed before they alert).
 */

type Range = { min: number; max: number };
type Source = TankParameterView['sources'][number];

/** Species facts that hold a range for a water parameter. */
const SPECIES_RANGE = {
  temperature: 'temperature',
  ph: 'ph',
  gh: 'hardness',
  salinity: 'salinity',
} as const satisfies Partial<Record<WaterParameter, 'temperature' | 'ph' | 'hardness' | 'salinity'>>;

/** Pure: the effective range of one parameter from its sources. */
export function combineRanges(sources: Source[]): {
  range: Range | null;
  basis: TankParameterView['basis'];
  conflict: boolean;
} {
  const knowledge = sources.filter((s) => s.kind !== 'override');
  let conflict = false;
  let range: Range | null = null;
  if (knowledge.length > 0) {
    const min = Math.max(...knowledge.map((s) => s.min));
    const max = Math.min(...knowledge.map((s) => s.max));
    if (min <= max) range = { min, max };
    else conflict = true;
  }
  const override = sources.find((s) => s.kind === 'override');
  if (override) return { range: { min: override.min, max: override.max }, basis: 'override', conflict };
  return { range, basis: range ? 'knowledge' : 'none', conflict };
}

/** The effective ranges of a tank, with what they come from (no readings). */
export async function tankRanges(
  tx: Tx,
  ctx: Pick<TenantCtx, 'tenantId'>,
  tank: TankRef,
): Promise<Omit<TankWater, 'parameters'> & { parameters: Omit<TankParameterView, 'latest'>[] }> {
  const sources = new Map<WaterParameter, Source[]>(WATER_PARAMETER_KEYS.map((p) => [p, []]));

  let profile: TankWater['profile'] = null;
  if (tank.profileId) {
    const p = (await publishedProfiles(tx, tank.profileId))[0];
    if (p) {
      profile = { id: p.id, name: p.name, version: p.version, archived: p.archived };
      for (const r of p.ranges)
        sources
          .get(r.parameter)!
          .push({ kind: 'profile', label: p.name, min: r.min, max: r.max, note: null });
    }
  }

  const listings = await tx.execute<{ id: string; name: string; species_id: string | null }>(sql`
    select distinct l.id, l.name, l.species_id
    from livestock_positions ps
    join livestock_batches b on b.id = ps.batch_id
    join species_listings l on l.id = b.listing_id
    where ps.tenant_id = ${ctx.tenantId}::uuid and ps.tank_id = ${tank.id}::uuid and ps.on_hand > 0
    order by l.name`);
  const species: TankWater['species'] = [];
  const withoutKnowledge: TankWater['listingsWithoutKnowledge'] = [];
  const seen = new Set<string>();
  for (const l of listings) {
    const s = l.species_id ? await publishedSpecies(tx, l.species_id) : null;
    if (!s) {
      withoutKnowledge.push({ id: l.id, name: l.name });
      continue;
    }
    if (seen.has(s.id)) continue;
    seen.add(s.id);
    species.push({ id: s.id, scientificName: s.scientificName, version: s.version });
    for (const [param, fact] of Object.entries(SPECIES_RANGE) as [WaterParameter, keyof typeof s][]) {
      const r = s[fact] as Range | null;
      if (r)
        sources
          .get(param)!
          .push({ kind: 'species', label: s.scientificName, min: r.min, max: r.max, note: null });
    }
  }

  const overrides = await tx.execute<{
    parameter: WaterParameter;
    min_value: string;
    max_value: string;
    note: string | null;
  }>(sql`
    select parameter, min_value, max_value, note from tank_parameter_ranges
    where tenant_id = ${ctx.tenantId}::uuid and tank_id = ${tank.id}::uuid`);
  for (const o of overrides)
    sources.get(o.parameter)!.push({
      kind: 'override',
      label: 'Tank override',
      min: Number(o.min_value),
      max: Number(o.max_value),
      note: o.note,
    });

  return {
    tankId: tank.id,
    profile,
    species,
    listingsWithoutKnowledge: withoutKnowledge,
    parameters: WATER_PARAMETER_KEYS.map((p) => {
      const list = sources.get(p)!;
      return {
        parameter: p,
        name: WATER_PARAMETERS[p].name,
        unit: WATER_PARAMETERS[p].unit,
        ...combineRanges(list),
        sources: list,
      };
    }),
  };
}

export interface TestInput {
  measuredAt: string;
  method: TestMethod;
  values: { parameter: WaterParameter; value: number }[];
  notes: string | null;
}

/**
 * Records one water test on a tank, judging each value against the tank's effective range now.
 * Raises `water.out_of_range` when any value is outside it.
 */
export async function insertWaterTest(
  tx: Tx,
  ctx: Pick<TenantCtx, 'tenantId' | 'userId' | 'ip'>,
  tank: TankRef,
  input: TestInput,
  maintenanceId: string | null = null,
): Promise<string> {
  if (tank.status !== 'active') throw new AppError('validation_failed', 'That tank is retired.');
  const ranges = await tankRanges(tx, ctx, tank);
  const byParam = new Map(ranges.parameters.map((p) => [p.parameter, p.range]));
  const rows = await tx.execute<{ id: string }>(sql`
    insert into water_tests (tenant_id, tank_id, measured_at, method, source, maintenance_id, notes, recorded_by)
    values (${ctx.tenantId}::uuid, ${tank.id}::uuid, ${input.measuredAt}::timestamptz, ${input.method},
            ${maintenanceId ? 'maintenance' : 'manual'}, ${maintenanceId}::uuid, ${input.notes}, ${ctx.userId}::uuid)
    returning id`);
  const id = rows[0]!.id;
  const out: { parameter: string; value: number; evaluation: ReadingEvaluation }[] = [];
  for (const v of input.values) {
    const range = byParam.get(v.parameter) ?? null;
    const evaluation = evaluateReading(v.value, range);
    await tx.execute(sql`
      insert into water_readings (tenant_id, test_id, tank_id, parameter, value, range_min, range_max, evaluation,
                                  measured_at)
      values (${ctx.tenantId}::uuid, ${id}::uuid, ${tank.id}::uuid, ${v.parameter}, ${v.value},
              ${range?.min ?? null}, ${range?.max ?? null}, ${evaluation}, ${input.measuredAt}::timestamptz)`);
    if (evaluation === 'low' || evaluation === 'high')
      out.push({ parameter: v.parameter, value: v.value, evaluation });
  }
  await appendAudit(tx, {
    tenantId: ctx.tenantId,
    actorUserId: ctx.userId,
    action: 'water_test.recorded',
    entityType: 'water_test',
    entityId: id,
    metadata: {
      tankId: tank.id,
      method: input.method,
      parameters: input.values.map((v) => v.parameter),
      maintenanceId,
    },
    ip: ctx.ip,
  });
  if (out.length > 0)
    await emitEvent(tx, ctx.tenantId, 'water.out_of_range', { tankId: tank.id, testId: id, values: out });
  return id;
}

/** Water tests with their values, by id or by a filter. */
export async function loadWaterTests(
  tx: Tx,
  ctx: Pick<TenantCtx, 'tenantId'>,
  where: ReturnType<typeof sql>,
  limit = 100,
): Promise<WaterTest[]> {
  const tests = await tx.execute<{
    id: string;
    tank_id: string;
    tank_code: string;
    measured_at: string;
    method: WaterTest['method'];
    source: WaterTest['source'];
    maintenance_id: string | null;
    notes: string | null;
    recorded_by_name: string | null;
    voided_at: string | null;
    void_reason: string | null;
    created_at: string;
  }>(sql`
    select w.*, t.code as tank_code, u.name as recorded_by_name
    from water_tests w join tanks t on t.id = w.tank_id
    left join users u on u.id = w.recorded_by
    where w.tenant_id = ${ctx.tenantId}::uuid ${where}
    order by w.measured_at desc, w.id desc
    limit ${limit}`);
  if (tests.length === 0) return [];
  const values = await tx.execute<{
    test_id: string;
    parameter: WaterParameter;
    value: string;
    range_min: string | null;
    range_max: string | null;
    evaluation: ReadingEvaluation;
  }>(sql`
    select test_id, parameter, value, range_min, range_max, evaluation from water_readings
    where tenant_id = ${ctx.tenantId}::uuid and test_id in (${sql.join(
      tests.map((t) => sql`${t.id}::uuid`),
      sql`, `,
    )})`);
  const order = new Map(WATER_PARAMETER_KEYS.map((p, i) => [p, i]));
  return tests.map((t) => {
    const vs = values
      .filter((v) => v.test_id === t.id)
      .sort((a, b) => order.get(a.parameter)! - order.get(b.parameter)!)
      .map((v) => ({
        parameter: v.parameter,
        value: Number(v.value),
        unit: WATER_PARAMETERS[v.parameter].unit,
        rangeMin: v.range_min === null ? null : Number(v.range_min),
        rangeMax: v.range_max === null ? null : Number(v.range_max),
        evaluation: v.evaluation,
      }));
    return {
      id: t.id,
      tankId: t.tank_id,
      tankCode: t.tank_code,
      measuredAt: iso(t.measured_at),
      method: t.method,
      source: t.source,
      maintenanceId: t.maintenance_id,
      notes: t.notes,
      recordedByName: t.recorded_by_name,
      values: vs,
      outOfRange: vs.filter((v) => v.evaluation === 'low' || v.evaluation === 'high').length,
      voidedAt: t.voided_at ? iso(t.voided_at) : null,
      voidReason: t.void_reason,
      createdAt: iso(t.created_at),
    };
  });
}

@Injectable()
export class WaterService {
  constructor(@Inject(TenantScope) private readonly scope: TenantScope) {}

  /** A tank's effective ranges, where they come from, and the latest value of each parameter. */
  water(req: AppRequest, tankId: string): Promise<TankWater> {
    return this.scope.run(req, TANK_READ, (tx, ctx) => this.view(tx, ctx, tankId), TANKS);
  }

  setRanges(
    req: AppRequest,
    tankId: string,
    input: z.infer<typeof setTankRangesRequest>,
  ): Promise<TankWater> {
    return this.scope.run(
      req,
      'tanks.manage',
      async (tx, ctx) => {
        await tankRef(tx, ctx, tankId);
        await tx.execute(sql`
          delete from tank_parameter_ranges where tenant_id = ${ctx.tenantId}::uuid and tank_id = ${tankId}::uuid`);
        for (const o of input.overrides)
          await tx.execute(sql`
            insert into tank_parameter_ranges (tenant_id, tank_id, parameter, min_value, max_value, note, updated_by)
            values (${ctx.tenantId}::uuid, ${tankId}::uuid, ${o.parameter}, ${o.min}, ${o.max}, ${o.note},
                    ${ctx.userId}::uuid)`);
        await appendAudit(tx, {
          tenantId: ctx.tenantId,
          actorUserId: ctx.userId,
          action: 'tank.ranges_set',
          entityType: 'tank',
          entityId: tankId,
          metadata: { overrides: input.overrides },
          ip: ctx.ip,
        });
        return this.view(tx, ctx, tankId);
      },
      TANKS,
    );
  }

  /** Records a test; with `applyToSystem`, the same values on every active tank of its system group. */
  record(req: AppRequest, tankId: string, input: z.infer<typeof recordWaterTestRequest>) {
    return this.scope.run(
      req,
      'tanks.maintain',
      async (tx, ctx) => {
        const tank = await tankRef(tx, ctx, tankId);
        const targets = [tank];
        if (input.applyToSystem) {
          if (!tank.systemGroup)
            throw new AppError('validation_failed', 'This tank is not part of a system group.');
          const others = await tx.execute<{ id: string }>(sql`
            select id from tanks
            where tenant_id = ${ctx.tenantId}::uuid and warehouse_id = ${tank.warehouseId}::uuid
              and system_group = ${tank.systemGroup} and status = 'active' and id <> ${tank.id}::uuid
            order by code`);
          for (const o of others) targets.push(await tankRef(tx, ctx, o.id));
        }
        const test: TestInput = {
          measuredAt: pastMoment(input.measuredAt),
          method: input.method,
          values: input.values,
          notes: input.notes,
        };
        const ids: string[] = [];
        for (const t of targets) ids.push(await insertWaterTest(tx, ctx, t, test));
        const loaded = await loadWaterTests(
          tx,
          ctx,
          sql`and w.id in (${sql.join(
            ids.map((i) => sql`${i}::uuid`),
            sql`, `,
          )})`,
        );
        return { items: ids.map((i) => loaded.find((t) => t.id === i)!) };
      },
      TANKS,
    );
  }

  list(req: AppRequest, tankId: string, q: z.infer<typeof waterTestQuery>) {
    const cursor = idCursor(q.cursor);
    return this.scope.run(
      req,
      TANK_READ,
      async (tx, ctx) => {
        await tankRef(tx, ctx, tankId);
        const items = await loadWaterTests(
          tx,
          ctx,
          sql`and w.tank_id = ${tankId}::uuid
            ${q.includeVoided ? sql`` : sql`and w.voided_at is null`}
            ${q.parameter ? sql`and exists (select 1 from water_readings r where r.test_id = w.id and r.parameter = ${q.parameter})` : sql``}
            ${q.from ? sql`and w.measured_at >= ${q.from}::date` : sql``}
            ${q.to ? sql`and w.measured_at < ${q.to}::date + 1` : sql``}
            ${cursor ? sql`and (w.measured_at, w.id) < (select c.measured_at, c.id from water_tests c where c.id = ${cursor}::uuid)` : sql``}`,
          q.limit + 1,
        );
        const page = items.slice(0, q.limit);
        return { items: page, nextCursor: items.length > q.limit ? (page.at(-1)?.id ?? null) : null };
      },
      TANKS,
    );
  }

  get(req: AppRequest, id: string): Promise<WaterTest> {
    return this.scope.run(req, TANK_READ, (tx, ctx) => this.one(tx, ctx, id), TANKS);
  }

  void(req: AppRequest, id: string, input: z.infer<typeof voidRequest>): Promise<WaterTest> {
    return this.scope.run(
      req,
      'tanks.maintain',
      async (tx, ctx) => {
        const cur = await this.one(tx, ctx, id);
        if (cur.voidedAt) throw new AppError('invalid_status', 'This test is already voided.');
        await tx.execute(sql`
          update water_tests set voided_at = now(), voided_by = ${ctx.userId}::uuid, void_reason = ${input.reason}
          where tenant_id = ${ctx.tenantId}::uuid and id = ${id}::uuid`);
        await appendAudit(tx, {
          tenantId: ctx.tenantId,
          actorUserId: ctx.userId,
          action: 'water_test.voided',
          entityType: 'water_test',
          entityId: id,
          metadata: { tankId: cur.tankId, reason: input.reason },
          ip: ctx.ip,
        });
        return this.one(tx, ctx, id);
      },
      TANKS,
    );
  }

  private async one(tx: Tx, ctx: TenantCtx, id: string): Promise<WaterTest> {
    const t = (await loadWaterTests(tx, ctx, sql`and w.id = ${id}::uuid`))[0];
    if (!t) throw new AppError('not_found');
    return t;
  }

  private view(tx: Tx, ctx: TenantCtx, tankId: string): Promise<TankWater> {
    return tankWaterView(tx, ctx, tankId);
  }
}

/** A tank's effective ranges, where they come from, and the latest value of each parameter. */
export async function tankWaterView(tx: Tx, ctx: TenantCtx, tankId: string): Promise<TankWater> {
  const tank = await tankRef(tx, ctx, tankId);
  const base = await tankRanges(tx, ctx, tank);
  const latest = await tx.execute<{
    parameter: WaterParameter;
    value: string;
    measured_at: string;
    test_id: string;
  }>(sql`
    select distinct on (r.parameter) r.parameter, r.value, r.measured_at, r.test_id
    from water_readings r join water_tests w on w.id = r.test_id
    where r.tenant_id = ${ctx.tenantId}::uuid and r.tank_id = ${tankId}::uuid and w.voided_at is null
    order by r.parameter, r.measured_at desc, r.id desc`);
  const byParam = new Map(latest.map((l) => [l.parameter, l]));
  return {
    ...base,
    parameters: base.parameters.map((p) => {
      const l = byParam.get(p.parameter);
      return {
        ...p,
        latest: l
          ? {
              value: Number(l.value),
              measuredAt: iso(l.measured_at),
              testId: l.test_id,
              evaluation: evaluateReading(Number(l.value), p.range),
            }
          : null,
      };
    }),
  };
}

@Controller()
export class WaterController {
  constructor(@Inject(WaterService) private readonly svc: WaterService) {}

  @Get('tanks/:id/water')
  water(@Param('id', new ZodPipe(uuid)) id: string, @Req() req: AppRequest) {
    return this.svc.water(req, id);
  }

  @Put('tanks/:id/water-ranges')
  setRanges(
    @Param('id', new ZodPipe(uuid)) id: string,
    @Body(new ZodPipe(setTankRangesRequest)) body: z.infer<typeof setTankRangesRequest>,
    @Req() req: AppRequest,
  ) {
    return this.svc.setRanges(req, id, body);
  }

  @Post('tanks/:id/water-tests')
  record(
    @Param('id', new ZodPipe(uuid)) id: string,
    @Body(new ZodPipe(recordWaterTestRequest)) body: z.infer<typeof recordWaterTestRequest>,
    @Req() req: AppRequest,
  ) {
    return this.svc.record(req, id, body);
  }

  @Get('tanks/:id/water-tests')
  list(
    @Param('id', new ZodPipe(uuid)) id: string,
    @Query(new ZodPipe(waterTestQuery)) q: z.infer<typeof waterTestQuery>,
    @Req() req: AppRequest,
  ) {
    return this.svc.list(req, id, q);
  }

  @Get('water-tests/:id')
  get(@Param('id', new ZodPipe(uuid)) id: string, @Req() req: AppRequest) {
    return this.svc.get(req, id);
  }

  @Post('water-tests/:id/void')
  void(
    @Param('id', new ZodPipe(uuid)) id: string,
    @Body(new ZodPipe(voidRequest)) body: z.infer<typeof voidRequest>,
    @Req() req: AppRequest,
  ) {
    return this.svc.void(req, id, body);
  }
}
