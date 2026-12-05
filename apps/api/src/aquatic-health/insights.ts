import { Controller, Get, Inject, Injectable, Query, Req } from '@nestjs/common';
import {
  type CareOverview,
  careOverviewQuery,
  MORTALITY_CAUSES,
  type MortalityAnalysis,
  mortalityAnalysisQuery,
  type ReadingEvaluation,
  type WaterParameter,
} from '@abos/contracts';
import { sql } from 'drizzle-orm';
import type { z } from 'zod';
import { AppError } from '../common/errors.js';
import type { AppRequest } from '../common/request.js';
import { TenantScope } from '../common/tenant-scope.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { LivestockLedger } from '../livestock/common.js';
import { TANKS } from '../tanks/common.js';
import { HEALTH, HEALTH_READ, iso } from './common.js';

/**
 * Mortality analysis (spec §3.5) and the care overview: tanks whose latest values were out of range,
 * maintenance due, treatments running, sick batches and severe observations (spec §3.5 health
 * alerts). Both read recorded facts only.
 */
@Injectable()
export class CareInsightsService {
  constructor(
    @Inject(TenantScope) private readonly scope: TenantScope,
    @Inject(LivestockLedger) private readonly ledger: LivestockLedger,
  ) {}

  mortality(req: AppRequest, q: z.infer<typeof mortalityAnalysisQuery>): Promise<MortalityAnalysis> {
    if (q.from > q.to) throw new AppError('validation_failed', 'The start is after the end.');
    return this.scope.run(
      req,
      [...HEALTH_READ, 'livestock.read'],
      async (tx, ctx) => {
        const rows = await tx.execute<{
          cause: string;
          listing_id: string;
          listing_name: string;
          tank_id: string | null;
          tank_code: string | null;
          heads: string;
          head_cost: string;
          booked: string;
        }>(sql`
          select m.cause, b.listing_id, l.name as listing_name, m.tank_id, t.code as tank_code,
                 sum(m.quantity) as heads,
                 sum(case when mv.value < 0 then -mv.value else mv.unit_cost * m.quantity end) as head_cost,
                 sum(-mv.value) as booked
          from livestock_mortalities m
          join livestock_batches b on b.id = m.batch_id
          join species_listings l on l.id = b.listing_id
          left join tanks t on t.id = m.tank_id
          join livestock_movements mv on mv.source_type = 'livestock_mortality' and mv.source_id = m.id
            and mv.type = 'mortality'
          where m.tenant_id = ${ctx.tenantId}::uuid and m.voided_at is null
            and m.occurred_on between ${q.from}::date and ${q.to}::date
            ${q.warehouseId ? sql`and b.warehouse_id = ${q.warehouseId}::uuid` : sql``}
          group by m.cause, b.listing_id, l.name, m.tank_id, t.code`);
        const incoming = await tx.execute<{ listing_id: string; heads: string }>(sql`
          select b.listing_id, sum(mv.quantity) as heads
          from livestock_movements mv join livestock_batches b on b.id = mv.batch_id
          where mv.tenant_id = ${ctx.tenantId}::uuid and mv.type in ('opening', 'receipt', 'return_in')
            and mv.created_at >= ${q.from}::date and mv.created_at < ${q.to}::date + 1
            ${q.warehouseId ? sql`and b.warehouse_id = ${q.warehouseId}::uuid` : sql``}
          group by b.listing_id`);
        const headsIn = new Map(incoming.map((r) => [r.listing_id, Number(r.heads)]));

        type Acc = { heads: number; headCost: number; bookedLoss: number };
        const add = (a: Acc, r: (typeof rows)[number]) => {
          a.heads += Number(r.heads);
          a.headCost += Number(r.head_cost);
          a.bookedLoss += Number(r.booked);
        };
        const zero = (): Acc => ({ heads: 0, headCost: 0, bookedLoss: 0 });
        const totals = zero();
        const byCause = new Map<string, Acc>();
        const byListing = new Map<string, Acc & { name: string }>();
        const byTank = new Map<string, Acc & { tankId: string | null; code: string | null }>();
        for (const r of rows) {
          add(totals, r);
          add(byCause.get(r.cause) ?? byCause.set(r.cause, zero()).get(r.cause)!, r);
          add(
            byListing.get(r.listing_id) ??
              byListing.set(r.listing_id, { ...zero(), name: r.listing_name }).get(r.listing_id)!,
            r,
          );
          const tk = r.tank_id ?? '';
          add(
            byTank.get(tk) ?? byTank.set(tk, { ...zero(), tankId: r.tank_id, code: r.tank_code }).get(tk)!,
            r,
          );
        }
        const desc = <T extends Acc>(a: T, b: T) => b.heads - a.heads || b.headCost - a.headCost;
        return {
          from: q.from,
          to: q.to,
          currency: await this.ledger.currency(tx, ctx),
          totals,
          byCause: [...byCause.entries()]
            .map(([cause, a]) => ({
              cause,
              label: MORTALITY_CAUSES[cause as keyof typeof MORTALITY_CAUSES] ?? cause,
              ...a,
            }))
            .sort(desc),
          byListing: [...byListing.entries()]
            .map(([listingId, a]) => ({ listingId, ...a, headsIn: headsIn.get(listingId) ?? 0 }))
            .sort(desc),
          byTank: [...byTank.values()].sort(desc),
        };
      },
      HEALTH,
    );
  }

  overview(req: AppRequest, q: z.infer<typeof careOverviewQuery>): Promise<CareOverview> {
    return this.scope.run(
      req,
      ['tanks.read', 'tanks.manage', 'tanks.maintain', ...HEALTH_READ],
      async (tx, ctx) => {
        const wh = q.warehouseId ? sql`and t.warehouse_id = ${q.warehouseId}::uuid` : sql``;
        const tanks = await tx.execute<{
          id: string;
          code: string;
          name: string;
          warehouse_id: string;
          last_test_at: string | null;
          overdue: string;
          due: string;
          treatments: string;
        }>(sql`
          select t.id, t.code, t.name, t.warehouse_id,
                 (select max(w.measured_at) from water_tests w where w.tank_id = t.id and w.voided_at is null)
                   as last_test_at,
                 (select count(*) from tank_maintenance_schedules s
                   where s.tank_id = t.id and s.active
                     and s.next_due_on < (now() at time zone coalesce(br.timezone, tn.timezone))::date) as overdue,
                 (select count(*) from tank_maintenance_schedules s
                   where s.tank_id = t.id and s.active
                     and s.next_due_on = (now() at time zone coalesce(br.timezone, tn.timezone))::date) as due,
                 (select count(distinct tr.id) from livestock_treatments tr
                   where tr.status = 'active' and (tr.tank_id = t.id or exists (
                     select 1 from treatment_batches tb join livestock_positions ps on ps.batch_id = tb.batch_id
                     where tb.treatment_id = tr.id and ps.tank_id = t.id and ps.on_hand > 0))) as treatments
          from tanks t
          join warehouses w on w.id = t.warehouse_id
          left join branches br on br.id = w.branch_id
          join tenants tn on tn.id = t.tenant_id
          where t.tenant_id = ${ctx.tenantId}::uuid and t.status = 'active' ${wh}
          order by t.code`);
        const latest = await tx.execute<{
          tank_id: string;
          parameter: WaterParameter;
          value: string;
          evaluation: ReadingEvaluation;
          measured_at: string;
        }>(sql`
          select * from (
            select distinct on (r.tank_id, r.parameter) r.tank_id, r.parameter, r.value, r.evaluation, r.measured_at
            from water_readings r
            join water_tests w on w.id = r.test_id
            join tanks t on t.id = r.tank_id
            where r.tenant_id = ${ctx.tenantId}::uuid and w.voided_at is null and t.status = 'active' ${wh}
            order by r.tank_id, r.parameter, r.measured_at desc, r.id desc) x
          where x.evaluation in ('low', 'high')`);
        const counts = (
          await tx.execute<{ sick: string; severe: string }>(sql`
            select
              (select count(*) from livestock_batches b where b.tenant_id = ${ctx.tenantId}::uuid and b.status = 'sick'
                 ${q.warehouseId ? sql`and b.warehouse_id = ${q.warehouseId}::uuid` : sql``}) as sick,
              (select count(*) from health_observations o join livestock_batches b on b.id = o.batch_id
                where o.tenant_id = ${ctx.tenantId}::uuid and o.severity = 'severe'
                  and o.observed_at >= now() - interval '7 days'
                  ${q.warehouseId ? sql`and b.warehouse_id = ${q.warehouseId}::uuid` : sql``}) as severe`)
        )[0]!;
        const activeTreatments = (
          await tx.execute<{ n: string }>(sql`
            select count(*) as n from livestock_treatments t
            where t.tenant_id = ${ctx.tenantId}::uuid and t.status = 'active' ${wh}`)
        )[0]!;
        const out = tanks.map((t) => ({
          tankId: t.id,
          code: t.code,
          name: t.name,
          warehouseId: t.warehouse_id,
          lastTestAt: t.last_test_at ? iso(t.last_test_at) : null,
          outOfRange: latest
            .filter((l) => l.tank_id === t.id)
            .map((l) => ({
              parameter: l.parameter,
              value: Number(l.value),
              evaluation: l.evaluation,
              measuredAt: iso(l.measured_at),
            })),
          overdueTasks: Number(t.overdue),
          dueTasks: Number(t.due),
          activeTreatments: Number(t.treatments),
        }));
        return {
          tanks: out,
          counts: {
            tanksOutOfRange: out.filter((t) => t.outOfRange.length > 0).length,
            overdueTasks: out.reduce((a, t) => a + t.overdueTasks, 0),
            activeTreatments: Number(activeTreatments.n),
            sickBatches: Number(counts.sick),
            severeObservations7d: Number(counts.severe),
          },
        };
      },
      TANKS,
    );
  }
}

@Controller()
export class CareInsightsController {
  constructor(@Inject(CareInsightsService) private readonly svc: CareInsightsService) {}

  @Get('health/mortality-analysis')
  mortality(
    @Query(new ZodPipe(mortalityAnalysisQuery)) q: z.infer<typeof mortalityAnalysisQuery>,
    @Req() req: AppRequest,
  ) {
    return this.svc.mortality(req, q);
  }

  @Get('care/overview')
  overview(
    @Query(new ZodPipe(careOverviewQuery)) q: z.infer<typeof careOverviewQuery>,
    @Req() req: AppRequest,
  ) {
    return this.svc.overview(req, q);
  }
}
