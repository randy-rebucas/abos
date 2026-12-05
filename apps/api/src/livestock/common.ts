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
  /** 'transfer' writes a transfer_out from tankId and a transfer_in to toTankId. */
  type: (typeof LIVESTOCK_MOVEMENT_TYPES)[number] | 'transfer';
  /** Signed heads (positive for a transfer, 0 for a write-down). */
  quantity: number;
  /** Value of animals added; for a write-down, the amount taken off. */
  inValue?: number | null;
  sourceType: (typeof LIVESTOCK_SOURCE_TYPES)[number];
  sourceId: string;
  /** The document line: receipt line, sale line or return line. */
  sourceLineId?: string | null;
  /** Transfers: the destination tank (null: not in a tank). */
  toTankId?: string | null;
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
        ${m.quantity}::integer, ${m.inValue ?? null}::bigint, ${m.sourceType}, ${m.sourceId}::uuid,
        ${m.sourceLineId ?? null}::uuid, ${m.toTankId ?? null}::uuid)`);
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

export interface ListingRef {
  id: string;
  code: string;
  name: string;
  group: SpeciesGroup;
  speciesId: string | null;
  price: number;
  taxClass: 'vat' | 'vat_exempt' | 'zero_rated';
  individualTracking: boolean;
  active: boolean;
}

/**
 * Species listings by id, for documents in other modules (purchase orders, receipts, the POS).
 * Refuses unknown ones, and livestock lines when the plan has no livestock.
 */
export async function loadListings(
  tx: Tx,
  ctx: Pick<TenantCtx, 'tenantId'>,
  ids: string[],
): Promise<Map<string, ListingRef>> {
  const unique = [...new Set(ids)];
  const out = new Map<string, ListingRef>();
  if (unique.length === 0) return out;
  const ok = await tx.execute<{ ok: boolean }>(sql`select app_has_feature(${LIVESTOCK.feature}) as ok`);
  if (!ok[0]?.ok) throw new AppError('feature_not_in_plan', undefined, { feature: LIVESTOCK.feature });
  const rows = await tx.execute<{
    id: string;
    code: string;
    name: string;
    species_group: SpeciesGroup;
    species_id: string | null;
    price: string;
    tax_class: ListingRef['taxClass'];
    individual_tracking: boolean;
    status: string;
  }>(sql`
    select id, code, name, species_group, species_id, price, tax_class, individual_tracking, status
    from species_listings
    where tenant_id = ${ctx.tenantId}::uuid and id in (${sql.join(
      unique.map((i) => sql`${i}::uuid`),
      sql`, `,
    )})`);
  for (const r of rows)
    out.set(r.id, {
      id: r.id,
      code: r.code,
      name: r.name,
      group: r.species_group,
      speciesId: r.species_id,
      price: Number(r.price),
      taxClass: r.tax_class,
      individualTracking: r.individual_tracking,
      active: r.status === 'active',
    });
  for (const i of unique)
    if (!out.has(i)) throw new AppError('not_found', 'A livestock listing was not found.', { listingId: i });
  return out;
}

/**
 * A new, empty batch in quarantine (or saleable when the species group waives it), with its first
 * status event. The caller posts the animals into it through the ledger.
 */
export async function createBatch(
  tx: Tx,
  ctx: Pick<TenantCtx, 'tenantId' | 'userId'>,
  ledger: LivestockLedger,
  b: {
    listing: ListingRef;
    warehouseId: string;
    origin: 'purchase' | 'return';
    supplierId: string | null;
    sourceNote: string | null;
    acquiredOn: string;
    quantity: number;
    cost: number;
  },
): Promise<{
  id: string;
  number: string;
  status: 'quarantine' | 'saleable';
  quarantineUntil: string | null;
}> {
  const rule = await ledger.quarantineRule(tx, ctx, b.listing.group);
  // Returned animals always go back into quarantine, even where the group waives it on arrival.
  const waived = rule.waived && b.origin !== 'return';
  const status = waived ? ('saleable' as const) : ('quarantine' as const);
  const quarantineUntil = waived ? null : addDays(b.acquiredOn, rule.days);
  const number = await ledger.nextNumber(tx, 'livestock_batch', 'LB');
  const rows = await tx.execute<{ id: string }>(sql`
    insert into livestock_batches (tenant_id, number, listing_id, species_id, warehouse_id, origin, supplier_id,
                                   source_note, acquired_on, quantity_received, acquisition_cost, status,
                                   quarantine_until, created_by)
    values (${ctx.tenantId}::uuid, ${number}, ${b.listing.id}::uuid, ${b.listing.speciesId}::uuid,
            ${b.warehouseId}::uuid, ${b.origin}, ${b.supplierId}::uuid, ${b.sourceNote}, ${b.acquiredOn}::date,
            ${b.quantity}, ${b.cost}, ${status}, ${quarantineUntil}::date, ${ctx.userId}::uuid)
    returning id`);
  const id = rows[0]!.id;
  await tx.execute(sql`
    insert into livestock_status_events (tenant_id, batch_id, from_status, to_status, reason, quarantine_until,
                                         actor_user_id)
    values (${ctx.tenantId}::uuid, ${id}::uuid, null, ${status},
            ${b.origin === 'return' ? 'Returned by a customer' : status === 'quarantine' ? 'Quarantine on arrival' : 'Quarantine waived for this group'},
            ${quarantineUntil}::date,
            ${ctx.userId}::uuid)`);
  return { id, number, status, quarantineUntil };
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
