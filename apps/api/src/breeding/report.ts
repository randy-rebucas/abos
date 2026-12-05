import { Controller, Get, Inject, Injectable, Query, Req } from '@nestjs/common';
import { type BreedingReport, breedingReportQuery } from '@abos/contracts';
import { sql } from 'drizzle-orm';
import type { z } from 'zod';
import { AppError } from '../common/errors.js';
import type { AppRequest } from '../common/request.js';
import { TenantScope } from '../common/tenant-scope.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { BREEDING, BREEDING_READ } from './common.js';
import { type FryStats, fryStats, summarize } from './stats.js';

type Query_ = z.infer<typeof breedingReportQuery>;

/**
 * Breeding performance and cost analysis (spec §3.6 hatch rates, survival rates, breeding cost
 * analysis; §C breeding profitability). Spawns in the period, per pair and per fry batch: what
 * hatched, survived and was released, what went into the pools, and what the released offspring
 * sold for against their cost.
 */
@Injectable()
export class BreedingReportService {
  constructor(@Inject(TenantScope) private readonly scope: TenantScope) {}

  report(req: AppRequest, q: Query_): Promise<BreedingReport> {
    if (q.from > q.to) throw new AppError('validation_failed', 'The start date is after the end date.');
    return this.scope.run(
      req,
      BREEDING_READ,
      async (tx, ctx) => {
        const where = sql`and ev.spawned_on between ${q.from}::date and ${q.to}::date
          ${q.warehouseId ? sql`and fb.warehouse_id = ${q.warehouseId}::uuid` : sql``}`;
        const stats = await fryStats(tx, ctx, where);
        const batches = await tx.execute<{
          id: string;
          number: string;
          pair_id: string;
          pair_number: string;
          pair_name: string | null;
          listing_name: string;
          spawned_on: string;
          status: BreedingReport['batches'][number]['status'];
          stage: BreedingReport['batches'][number]['stage'];
          count: number;
          value: string;
        }>(sql`
          select fb.id, fb.number, fb.pair_id, p.number as pair_number, p.name as pair_name, l.name as listing_name,
                 ev.spawned_on::text as spawned_on, fb.status, fb.stage, fb.count, fb.value
          from fry_batches fb
          join breeding_events ev on ev.id = fb.event_id
          join breeding_pairs p on p.id = fb.pair_id
          join species_listings l on l.id = p.listing_id
          where fb.tenant_id = ${ctx.tenantId}::uuid ${where}
          order by ev.spawned_on, fb.number`);
        const byId = new Map(stats.map((s) => [s.fryBatchId, s]));
        const byPair = new Map<string, FryStats[]>();
        for (const s of stats) byPair.set(s.pairId, [...(byPair.get(s.pairId) ?? []), s]);
        const pairInfo = new Map<string, { number: string; name: string | null; listingName: string }>();
        for (const b of batches)
          pairInfo.set(b.pair_id, { number: b.pair_number, name: b.pair_name, listingName: b.listing_name });
        const currency = (
          await tx.execute<{ c: string }>(
            sql`select base_currency as c from tenants where id = ${ctx.tenantId}::uuid`,
          )
        )[0]!.c;
        const all = summarize(stats);
        return {
          from: q.from,
          to: q.to,
          currency,
          totals: { ...all, activeFryBatches: batches.filter((b) => b.status === 'active').length },
          pairs: [...byPair.entries()]
            .map(([pairId, rows]) => ({ pairId, ...pairInfo.get(pairId)!, ...summarize(rows) }))
            .sort((a, b) => a.number.localeCompare(b.number)),
          batches: batches.map((b) => ({
            fryBatchId: b.id,
            number: b.number,
            pairNumber: b.pair_number,
            spawnedOn: b.spawned_on,
            status: b.status,
            stage: b.stage,
            count: b.count,
            value: Number(b.value),
            ...summarize([byId.get(b.id)!]),
          })),
        };
      },
      BREEDING,
    );
  }
}

@Controller('breeding/report')
export class BreedingReportController {
  constructor(@Inject(BreedingReportService) private readonly svc: BreedingReportService) {}

  @Get()
  report(@Query(new ZodPipe(breedingReportQuery)) q: Query_, @Req() req: AppRequest) {
    return this.svc.report(req, q);
  }
}
