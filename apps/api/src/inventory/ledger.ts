import { Injectable } from '@nestjs/common';
import { type MOVEMENT_TYPES, type SOURCE_TYPES, uuid } from '@abos/contracts';
import type { Tx } from '@abos/database';
import { sql } from 'drizzle-orm';
import { AppError } from '../common/errors.js';
import type { TenantCtx } from '../common/tenant-scope.js';

/**
 * Quantities travel as JavaScript numbers with at most 3 decimal places (checked by the contracts)
 * and are compared and summed as integer thousandths ("milli"), never as floats. Values are integer
 * minor units; products of a quantity and a cost are computed with BigInt and rounded half up.
 */
export const toMilli = (q: number | string): number => Math.round(Number(q) * 1000);
export const fromMilli = (m: number): number => m / 1000;
/** Numeric text for SQL, e.g. 1.5 → '1.500'. */
export const qtyText = (m: number): string => {
  const neg = m < 0;
  const a = Math.abs(m);
  return `${neg ? '-' : ''}${Math.floor(a / 1000)}.${String(a % 1000).padStart(3, '0')}`;
};
export const num = (v: string | number | null | undefined): number | null =>
  v === null || v === undefined ? null : Number(v);

/** round(milli × unitCost / 1000), half up, exact for any size. */
export function lineValue(milli: number, unitCost: number): number {
  const p = BigInt(milli) * BigInt(unitCost);
  const neg = p < 0n;
  const a = neg ? -p : p;
  const r = (a + 500n) / 1000n;
  return Number(neg ? -r : r);
}

/** Splits `total` over `weights` in proportion, so the parts add up exactly (largest remainder). */
export function allocate(total: number, weights: number[]): number[] {
  const sum = weights.reduce((a, b) => a + b, 0);
  if (sum <= 0) return weights.map(() => 0);
  const T = BigInt(total);
  const S = BigInt(sum);
  const raw = weights.map((w) => {
    const p = T * BigInt(w);
    return { base: p / S, rem: p % S };
  });
  let left = Number(T - raw.reduce((a, r) => a + r.base, 0n));
  const order = raw
    .map((r, i) => ({ i, rem: r.rem }))
    .sort((a, b) => (b.rem > a.rem ? 1 : b.rem < a.rem ? -1 : a.i - b.i));
  const out = raw.map((r) => Number(r.base));
  for (const o of order) {
    if (left <= 0) break;
    out[o.i]! += 1;
    left -= 1;
  }
  return out;
}

/** Cursor for lists ordered newest first by UUID v7 id. */
export function idCursor(cursor: string | undefined): string | null {
  if (cursor === undefined) return null;
  if (!uuid.safeParse(cursor).success) throw new AppError('validation_failed', 'Invalid cursor.');
  return cursor;
}

export interface VariantInfo {
  id: string;
  productId: string;
  sku: string;
  productName: string;
  variantName: string | null;
  stockUnit: string;
  trackExpiry: boolean;
  kind: 'product' | 'service';
  status: string;
}

export interface PostedMovement {
  id: string;
  lotId: string | null;
  quantity: number;
  value: number;
  unitCost: number;
}

type MovementType = (typeof MOVEMENT_TYPES)[number];
type SourceType = (typeof SOURCE_TYPES)[number];

export interface MovementInput {
  variantId: string;
  warehouseId: string;
  lotId: string | null;
  type: MovementType;
  /** Signed, in thousandths. */
  milli: number;
  unitCost?: number | null;
  /** Exact value of stock added (receipts with landed costs). */
  inValue?: number | null;
  sourceType: SourceType;
  sourceId: string;
  sourceLineId?: string | null;
}

/**
 * The inventory module's ledger service (ADR-004, ADR-021). Every stock change in ABOS, from any
 * module, goes through `post`, which calls app_post_movement() in the caller's transaction: the
 * database locks the balance, values the movement at weighted average cost, refuses negative stock
 * and writes the insert-only movement.
 */
@Injectable()
export class LedgerService {
  async post(tx: Tx, m: MovementInput): Promise<PostedMovement> {
    const rows = await tx.execute<{ m_id: string; m_value: string; m_unit_cost: string }>(sql`
      select m_id, m_value, m_unit_cost from app_post_movement(
        ${m.variantId}::uuid, ${m.warehouseId}::uuid, ${m.lotId}::uuid, ${m.type}, ${qtyText(m.milli)}::numeric,
        ${m.unitCost ?? null}::bigint, ${m.inValue ?? null}::bigint,
        ${m.sourceType}, ${m.sourceId}::uuid, ${m.sourceLineId ?? null}::uuid)`);
    const r = rows[0]!;
    return {
      id: r.m_id,
      lotId: m.lotId,
      quantity: fromMilli(m.milli),
      value: Number(r.m_value),
      unitCost: Number(r.m_unit_cost),
    };
  }

  /**
   * Removes stock. A lot-tracked variant without a named lot takes from the lots that expire first
   * (first expired, first out), posting one movement per lot.
   */
  async remove(
    tx: Tx,
    ctx: TenantCtx,
    m: Omit<MovementInput, 'milli' | 'lotId'> & { milli: number; lotId: string | null; trackExpiry: boolean },
  ): Promise<PostedMovement[]> {
    if (m.milli <= 0) throw new Error('remove() takes a positive quantity');
    const parts =
      m.trackExpiry && m.lotId === null
        ? await this.fefo(tx, ctx, m.variantId, m.warehouseId, m.milli)
        : [{ lotId: m.lotId, milli: m.milli }];
    const out: PostedMovement[] = [];
    for (const p of parts) out.push(await this.post(tx, { ...m, lotId: p.lotId, milli: -p.milli }));
    return out;
  }

  /** Lots to take `milli` from, earliest expiry first; insufficient_stock if they do not cover it. */
  async fefo(
    tx: Tx,
    ctx: TenantCtx,
    variantId: string,
    warehouseId: string,
    milli: number,
  ): Promise<{ lotId: string; milli: number }[]> {
    const rows = await tx.execute<{ lot_id: string; on_hand: string; sku: string }>(sql`
      select lb.lot_id, lb.on_hand, v.sku
      from inventory_lot_balances lb
      join stock_lots l on l.id = lb.lot_id
      join product_variants v on v.id = lb.variant_id
      where lb.tenant_id = ${ctx.tenantId}::uuid and lb.variant_id = ${variantId}::uuid
        and lb.warehouse_id = ${warehouseId}::uuid and lb.on_hand > 0
      order by l.expiry_date, l.id`);
    const out: { lotId: string; milli: number }[] = [];
    let left = milli;
    for (const r of rows) {
      if (left <= 0) break;
      const take = Math.min(left, toMilli(r.on_hand));
      out.push({ lotId: r.lot_id, milli: take });
      left -= take;
    }
    if (left > 0) throw new AppError('insufficient_stock', undefined, { variantId, warehouseId });
    return out;
  }

  /** Finds or records a lot. The same code with another expiry date is refused (lot_mismatch). */
  async lot(tx: Tx, ctx: TenantCtx, variantId: string, code: string, expiryDate: string): Promise<string> {
    await tx.execute(sql`
      insert into stock_lots (tenant_id, variant_id, code, expiry_date)
      values (${ctx.tenantId}::uuid, ${variantId}::uuid, ${code}, ${expiryDate}::date)
      on conflict (tenant_id, variant_id, code) do nothing`);
    const rows = await tx.execute<{ id: string; expiry: string }>(sql`
      select id, expiry_date::text as expiry from stock_lots
      where tenant_id = ${ctx.tenantId}::uuid and variant_id = ${variantId}::uuid and code = ${code}`);
    const r = rows[0]!;
    if (r.expiry !== expiryDate)
      throw new AppError('lot_mismatch', undefined, { code, expiryDate: r.expiry });
    return r.id;
  }

  /** On hand per lot (or the whole variant when lotId is null) in a warehouse, in thousandths. */
  async onHand(tx: Tx, ctx: TenantCtx, variantId: string, warehouseId: string, lotId: string | null) {
    const rows = lotId
      ? await tx.execute<{ q: string }>(sql`
          select on_hand as q from inventory_lot_balances
          where tenant_id = ${ctx.tenantId}::uuid and lot_id = ${lotId}::uuid and warehouse_id = ${warehouseId}::uuid`)
      : await tx.execute<{ q: string }>(sql`
          select on_hand as q from inventory_balances
          where tenant_id = ${ctx.tenantId}::uuid and variant_id = ${variantId}::uuid and warehouse_id = ${warehouseId}::uuid`);
    return rows[0] ? toMilli(rows[0].q) : 0;
  }

  async nextNumber(tx: Tx, kind: string, prefix: string): Promise<string> {
    const rows = await tx.execute<{ n: string }>(sql`select app_next_number(${kind}, ${prefix}) as n`);
    return rows[0]!.n;
  }

  async currency(tx: Tx, ctx: TenantCtx): Promise<string> {
    const rows = await tx.execute<{ c: string }>(
      sql`select base_currency as c from tenants where id = ${ctx.tenantId}::uuid`,
    );
    return rows[0]!.c;
  }

  /** Variants by id; not_found if any is missing. Services are refused unless allowServices. */
  async variants(
    tx: Tx,
    ctx: TenantCtx,
    ids: readonly string[],
    opts: { allowServices?: boolean } = {},
  ): Promise<Map<string, VariantInfo>> {
    const unique = [...new Set(ids)];
    const map = new Map<string, VariantInfo>();
    if (unique.length === 0) return map;
    const rows = await tx.execute<{
      id: string;
      product_id: string;
      sku: string;
      product_name: string;
      variant_name: string | null;
      stock_unit: string;
      track_expiry: boolean;
      kind: 'product' | 'service';
      status: string;
    }>(sql`
      select v.id, v.product_id, v.sku, p.name as product_name, v.name as variant_name, p.stock_unit,
             p.track_expiry, p.kind, v.status
      from product_variants v join products p on p.id = v.product_id and p.tenant_id = v.tenant_id
      where v.tenant_id = ${ctx.tenantId}::uuid and v.id in (${sql.join(
        unique.map((i) => sql`${i}::uuid`),
        sql`, `,
      )})`);
    for (const r of rows)
      map.set(r.id, {
        id: r.id,
        productId: r.product_id,
        sku: r.sku,
        productName: r.product_name,
        variantName: r.variant_name,
        stockUnit: r.stock_unit,
        trackExpiry: r.track_expiry,
        kind: r.kind,
        status: r.status,
      });
    for (const i of unique) {
      const v = map.get(i);
      if (!v) throw new AppError('not_found', 'A product variant was not found.', { variantId: i });
      if (v.kind !== 'product' && !opts.allowServices)
        throw new AppError('not_stockable', undefined, { sku: v.sku });
    }
    return map;
  }

  /** The warehouse, which must belong to the tenant (and be active unless allowArchived). */
  async warehouse(
    tx: Tx,
    ctx: TenantCtx,
    id: string,
    opts: { allowArchived?: boolean } = {},
  ): Promise<{ id: string; code: string; name: string; branchId: string | null }> {
    const rows = await tx.execute<{
      id: string;
      code: string;
      name: string;
      branch_id: string | null;
      status: string;
    }>(
      sql`select id, code, name, branch_id, status from warehouses where tenant_id = ${ctx.tenantId}::uuid and id = ${id}::uuid`,
    );
    const w = rows[0];
    if (!w) throw new AppError('not_found', 'Warehouse not found.');
    if (w.status !== 'active' && !opts.allowArchived)
      throw new AppError('validation_failed', 'That warehouse is archived.');
    return { id: w.id, code: w.code, name: w.name, branchId: w.branch_id };
  }
}
