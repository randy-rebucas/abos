import type { Tx } from '@abos/database';
import { type SQL, sql } from 'drizzle-orm';
import type { TenantCtx } from '../common/tenant-scope.js';
import { rate } from './common.js';

/** What came of one fry batch, from its ledger and from the sales of what it released. */
export interface FryStats {
  fryBatchId: string;
  pairId: string;
  spawns: number;
  eggs: number;
  hatched: number;
  released: number;
  losses: number;
  count: number;
  costIn: number;
  releasedValue: number;
  soldHeads: number;
  revenue: number;
  costOfSales: number;
}

/**
 * Per fry batch: eggs at spawning (egg layers), fry after hatching (or born alive), heads released,
 * fry lost after hatching, cost added to the pool, value released, and the sales of the released
 * batches (net of VAT, voided sales excluded; their cost from the livestock ledger).
 */
export async function fryStats(tx: Tx, ctx: Pick<TenantCtx, 'tenantId'>, where: SQL): Promise<FryStats[]> {
  const rows = await tx.execute<{
    id: string;
    pair_id: string;
    kind: string;
    start_count: number;
    hatch_after: number | null;
    count: number;
    released: string;
    losses: string;
    cost_in: string;
    released_value: string;
    sold: string;
    revenue: string;
    cost_of_sales: string;
  }>(sql`
    select fb.id, fb.pair_id, ev.kind, ev.count as start_count, fb.count,
           (select h.count_after from fry_batch_entries h where h.fry_batch_id = fb.id and h.type = 'hatch') as hatch_after,
           x.released, x.losses, x.cost_in, x.released_value,
           coalesce(s.sold, 0) as sold, coalesce(s.revenue, 0) as revenue,
           coalesce(c.cost, 0) as cost_of_sales
    from fry_batches fb
    join breeding_events ev on ev.id = fb.event_id
    cross join lateral (
      select coalesce(-sum(e.quantity) filter (where e.type = 'release'), 0) as released,
             coalesce(-sum(e.quantity) filter (where e.type = 'loss' and e.stage_after <> 'eggs'), 0) as losses,
             coalesce(sum(e.value) filter (where e.type in ('feed_cost','direct_cost','direct_cost_void','treatment_cost')), 0)
               as cost_in,
             coalesce(-sum(e.value) filter (where e.type = 'release'), 0) as released_value
      from fry_batch_entries e where e.fry_batch_id = fb.id) x
    left join lateral (
      select sum(sl.quantity) as sold, sum(sl.net - sl.vat) as revenue
      from sale_lines sl join sales sa on sa.id = sl.sale_id join livestock_batches lb on lb.id = sl.batch_id
      where lb.source_fry_batch_id = fb.id and sa.status = 'completed') s on true
    left join lateral (
      select -sum(m.value) as cost
      from livestock_movements m join livestock_batches lb on lb.id = m.batch_id
      where lb.source_fry_batch_id = fb.id and m.type in ('sale', 'sale_void')) c on true
    where fb.tenant_id = ${ctx.tenantId}::uuid ${where}
    order by fb.id`);
  return rows.map((r) => ({
    fryBatchId: r.id,
    pairId: r.pair_id,
    spawns: 1,
    eggs: r.kind === 'eggs' ? r.start_count : 0,
    hatched: r.kind === 'live_birth' ? r.start_count : (r.hatch_after ?? 0),
    released: Number(r.released),
    losses: Number(r.losses),
    count: r.count,
    costIn: Number(r.cost_in),
    releasedValue: Number(r.released_value),
    soldHeads: Math.round(Number(r.sold)),
    revenue: Number(r.revenue),
    costOfSales: Number(r.cost_of_sales),
  }));
}

/** Totals over several fry batches, with the rates the contracts describe. */
export function summarize(rows: FryStats[]) {
  const t = {
    spawns: 0,
    eggs: 0,
    hatched: 0,
    released: 0,
    losses: 0,
    costIn: 0,
    releasedValue: 0,
    soldHeads: 0,
    revenue: 0,
    costOfSales: 0,
  };
  let eggsOfLayers = 0;
  let hatchedOfLayers = 0;
  let alive = 0;
  for (const r of rows) {
    t.spawns += r.spawns;
    t.eggs += r.eggs;
    t.hatched += r.hatched;
    t.released += r.released;
    t.losses += r.losses;
    t.costIn += r.costIn;
    t.releasedValue += r.releasedValue;
    t.soldHeads += r.soldHeads;
    t.revenue += r.revenue;
    t.costOfSales += r.costOfSales;
    // Eggs not yet hatched are not fry: they count toward neither side of survival.
    if (r.hatched > 0) alive += r.count;
    if (r.eggs > 0) {
      eggsOfLayers += r.eggs;
      hatchedOfLayers += r.hatched;
    }
  }
  return {
    ...t,
    hatchRate: rate(hatchedOfLayers, eggsOfLayers),
    survivalRate: rate(t.released + alive, t.hatched),
    costPerReleased: t.released > 0 ? Math.round(t.releasedValue / t.released) : null,
    grossProfit: t.revenue - t.costOfSales,
  };
}
