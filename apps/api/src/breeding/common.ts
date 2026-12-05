import { Injectable } from '@nestjs/common';
import type { FRY_ENTRY_TYPES, FryStage } from '@abos/contracts';
import type { Tx } from '@abos/database';
import { sql } from 'drizzle-orm';
import { AppError } from '../common/errors.js';
import type { TenantCtx } from '../common/tenant-scope.js';

export { addDays, idCursor, iso, localDate, pastMoment } from '../tanks/common.js';

/** Breeding (spec §3.6) is the `breeding` plan feature (Business and up). */
export const BREEDING = { feature: 'breeding' } as const;
export const BREEDING_READ = [
  'breeding.read',
  'breeding.manage',
  'breeding.costs',
  'breeding.release',
] as const;

export interface FryEntryInput {
  fryBatchId: string;
  type: (typeof FRY_ENTRY_TYPES)[number];
  /** Signed heads. */
  quantity: number;
  /** Signed value. */
  value: number;
  occurredOn: string;
  /** Hatch and stage entries: the new stage. */
  stage?: FryStage;
  /** Transfers: the destination tank. */
  tankId?: string | null;
  sourceType?: 'fry_release' | 'fry_batch' | 'fry_feeding' | 'fry_cost' | 'treatment_dose' | null;
  sourceId?: string | null;
  note?: string | null;
}

export interface PostedFryEntry {
  id: string;
  countAfter: number;
  valueAfter: number;
}

/**
 * The fry batch ledger (ADR-031). Every change to a fry batch's heads, cost pool, stage or tank is
 * an insert into fry_batch_entries; the database trigger checks the entry against its source and
 * permission, locks the batch, refuses negative heads and keeps the batch equal to its entries.
 * Health (treatment doses) posts through here too.
 */
@Injectable()
export class FryLedger {
  async post(tx: Tx, ctx: Pick<TenantCtx, 'tenantId'>, e: FryEntryInput): Promise<PostedFryEntry> {
    const rows = await tx.execute<{ id: string; count_after: number; value_after: string }>(sql`
      insert into fry_batch_entries (tenant_id, fry_batch_id, type, quantity, value, stage_after, tank_id, source_type,
                                     source_id, note, occurred_on)
      values (${ctx.tenantId}::uuid, ${e.fryBatchId}::uuid, ${e.type}, ${e.quantity}, ${e.value}, ${e.stage ?? null},
              ${e.tankId ?? null}::uuid, ${e.sourceType ?? null}, ${e.sourceId ?? null}::uuid, ${e.note ?? null},
              ${e.occurredOn}::date)
      returning id, count_after, value_after`);
    const r = rows[0]!;
    return { id: r.id, countAfter: Number(r.count_after), valueAfter: Number(r.value_after) };
  }

  /** Active fry batches in a tank (a treatment of the tank covers them). */
  async inTank(tx: Tx, ctx: Pick<TenantCtx, 'tenantId'>, tankId: string): Promise<string[]> {
    const rows = await tx.execute<{ id: string }>(sql`
      select id from fry_batches
      where tenant_id = ${ctx.tenantId}::uuid and tank_id = ${tankId}::uuid and status = 'active' and count > 0
      order by id`);
    return rows.map((r) => r.id);
  }

  /** Fry batches by id, locked, for a treatment: each must be active with fry in it. */
  async forTreatment(
    tx: Tx,
    ctx: Pick<TenantCtx, 'tenantId'>,
    ids: string[],
  ): Promise<{ id: string; number: string; count: number; warehouseId: string }[]> {
    if (ids.length === 0) return [];
    const ok = await tx.execute<{ ok: boolean }>(sql`select app_has_feature('breeding') as ok`);
    if (!ok[0]?.ok) throw new AppError('feature_not_in_plan', undefined, { feature: 'breeding' });
    const rows = await tx.execute<{
      id: string;
      number: string;
      count: number;
      warehouse_id: string;
      status: string;
    }>(sql`
      select id, number, count, warehouse_id, status from fry_batches
      where tenant_id = ${ctx.tenantId}::uuid and id in (${sql.join(
        ids.map((i) => sql`${i}::uuid`),
        sql`, `,
      )})
      order by id for update`);
    if (rows.length !== ids.length) throw new AppError('not_found', 'A fry batch was not found.');
    for (const r of rows)
      if (r.status !== 'active' || r.count === 0)
        throw new AppError('invalid_status', `${r.number} has no fry left.`);
    return rows.map((r) => ({ id: r.id, number: r.number, count: r.count, warehouseId: r.warehouse_id }));
  }
}

/** Rounded share of a pool for `heads` of `count` (all of it when every head is taken). */
export function poolShare(value: number, count: number, heads: number): number {
  if (heads === count) return value;
  // round(value × heads ÷ count), half up, exactly as the database computes it (values are ≥ 0).
  const n = BigInt(value) * BigInt(heads) * 2n + BigInt(count);
  return Number(n / (BigInt(count) * 2n));
}

export const rate = (num: number, den: number): number | null =>
  den > 0 ? Math.round((num / den) * 10000) / 10000 : null;
