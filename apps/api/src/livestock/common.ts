import { Injectable } from '@nestjs/common';
import {
  DEFAULT_QUARANTINE_DAYS,
  type LIVESTOCK_MOVEMENT_TYPES,
  type LIVESTOCK_SOURCE_TYPES,
  type MortalityPolicy,
  type SpeciesGroup,
  uuid,
} from '@abos/contracts';
import type { Tx } from '@abos/database';
import { sql } from 'drizzle-orm';
import { AppError } from '../common/errors.js';
import type { TenantCtx } from '../common/tenant-scope.js';

export const LIVESTOCK = { feature: 'livestock.basic' } as const;
export const LIVESTOCK_READ = ['livestock.read', 'livestock.manage'] as const;

export interface LivestockMovementInput {
  batchId: string;
  tankId: string | null;
  itemId?: string | null;
  type: (typeof LIVESTOCK_MOVEMENT_TYPES)[number];
  /** Signed heads. */
  quantity: number;
  /** Value of animals added. */
  inValue?: number | null;
  sourceType: (typeof LIVESTOCK_SOURCE_TYPES)[number];
  sourceId: string;
}

export interface PostedLivestockMovement {
  id: string;
  value: number;
  unitCost: number;
  onHandAfter: number;
  valueAfter: number;
}

/**
 * The livestock module's ledger service (ADR-004, ADR-027). Every change to a batch's head count,
 * from any module, goes through `post`, which calls app_post_livestock() in the caller's
 * transaction. The database locks the batch, values the movement by the mortality policy, refuses
 * negative head counts and writes the insert-only movement.
 */
@Injectable()
export class LivestockLedger {
  async post(tx: Tx, m: LivestockMovementInput): Promise<PostedLivestockMovement> {
    const rows = await tx.execute<{
      m_id: string;
      m_value: string;
      m_unit_cost: string;
      m_on_hand_after: number;
      m_value_after: string;
    }>(sql`
      select * from app_post_livestock(${m.batchId}::uuid, ${m.tankId}::uuid, ${m.itemId ?? null}::uuid, ${m.type},
        ${m.quantity}::integer, ${m.inValue ?? null}::bigint, ${m.sourceType}, ${m.sourceId}::uuid)`);
    const r = rows[0]!;
    return {
      id: r.m_id,
      value: Number(r.m_value),
      unitCost: Number(r.m_unit_cost),
      onHandAfter: Number(r.m_on_hand_after),
      valueAfter: Number(r.m_value_after),
    };
  }

  async nextNumber(tx: Tx, kind: string, prefix: string): Promise<string> {
    const rows = await tx.execute<{ n: string }>(sql`select app_next_number(${kind}, ${prefix}) as n`);
    return rows[0]!.n;
  }

  async currency(tx: Tx, ctx: Pick<TenantCtx, 'tenantId'>): Promise<string> {
    const rows = await tx.execute<{ c: string }>(
      sql`select base_currency as c from tenants where id = ${ctx.tenantId}::uuid`,
    );
    return rows[0]!.c;
  }

  /** Today in a warehouse's branch time zone (the tenant's without a branch). */
  async today(tx: Tx, ctx: Pick<TenantCtx, 'tenantId'>, warehouseId: string): Promise<string> {
    const rows = await tx.execute<{ d: string }>(sql`
      select (now() at time zone coalesce(
        (select b.timezone from warehouses w join branches b on b.id = w.branch_id
          where w.id = ${warehouseId}::uuid and w.tenant_id = ${ctx.tenantId}::uuid),
        (select t.timezone from tenants t where t.id = ${ctx.tenantId}::uuid)))::date::text as d`);
    return rows[0]!.d;
  }

  async settings(
    tx: Tx,
    ctx: Pick<TenantCtx, 'tenantId'>,
  ): Promise<{ mortalityPolicy: MortalityPolicy; defaultQuarantineDays: number }> {
    const rows = await tx.execute<{ mortality_policy: MortalityPolicy; default_quarantine_days: number }>(
      sql`select mortality_policy, default_quarantine_days from livestock_settings where tenant_id = ${ctx.tenantId}::uuid`,
    );
    return {
      mortalityPolicy: rows[0]?.mortality_policy ?? 'expense',
      defaultQuarantineDays: rows[0]?.default_quarantine_days ?? DEFAULT_QUARANTINE_DAYS,
    };
  }

  /** The quarantine rule for a species group: waived, or the number of days. */
  async quarantineRule(
    tx: Tx,
    ctx: Pick<TenantCtx, 'tenantId'>,
    group: SpeciesGroup,
  ): Promise<{ waived: boolean; days: number }> {
    const s = await this.settings(tx, ctx);
    const rows = await tx.execute<{ quarantine_days: number | null; waived: boolean }>(sql`
      select quarantine_days, waived from quarantine_policies
      where tenant_id = ${ctx.tenantId}::uuid and species_group = ${group}`);
    return {
      waived: rows[0]?.waived ?? false,
      days: rows[0]?.quarantine_days ?? s.defaultQuarantineDays,
    };
  }
}

/** Cursor for lists ordered newest first by UUID v7 id. */
export function idCursor(cursor: string | undefined): string | null {
  if (cursor === undefined) return null;
  if (!uuid.safeParse(cursor).success) throw new AppError('validation_failed', 'Invalid cursor.');
  return cursor;
}

/** YYYY-MM-DD plus whole days. */
export function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export const iso = (v: string | Date) => new Date(v).toISOString();
