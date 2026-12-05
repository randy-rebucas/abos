import { uuid } from '@abos/contracts';
import type { Tx } from '@abos/database';
import { sql } from 'drizzle-orm';
import { AppError } from '../common/errors.js';
import type { TenantCtx } from '../common/tenant-scope.js';

export const TANKS = { feature: 'tanks' } as const;
/** Anyone who works with tanks can read their water and maintenance records. */
export const TANK_READ = ['tanks.read', 'tanks.manage', 'tanks.maintain'] as const;

export interface TankRef {
  id: string;
  code: string;
  warehouseId: string;
  status: 'active' | 'retired';
  systemGroup: string | null;
  profileId: string | null;
}

export async function tankRef(tx: Tx, ctx: Pick<TenantCtx, 'tenantId'>, id: string): Promise<TankRef> {
  const rows = await tx.execute<{
    id: string;
    code: string;
    warehouse_id: string;
    status: TankRef['status'];
    system_group: string | null;
    profile_id: string | null;
  }>(sql`
    select id, code, warehouse_id, status, system_group, profile_id from tanks
    where tenant_id = ${ctx.tenantId}::uuid and id = ${id}::uuid`);
  const r = rows[0];
  if (!r) throw new AppError('not_found', 'Tank not found.');
  return {
    id: r.id,
    code: r.code,
    warehouseId: r.warehouse_id,
    status: r.status,
    systemGroup: r.system_group,
    profileId: r.profile_id,
  };
}

/** A moment's date in a warehouse's branch time zone (the tenant's without a branch). */
export async function localDate(
  tx: Tx,
  ctx: Pick<TenantCtx, 'tenantId'>,
  warehouseId: string,
  at: string | null = null,
): Promise<string> {
  const ts = at === null ? sql`now()` : sql`${at}::timestamptz`;
  const rows = await tx.execute<{ d: string }>(sql`
    select (${ts} at time zone coalesce(
      (select b.timezone from warehouses w join branches b on b.id = w.branch_id
        where w.id = ${warehouseId}::uuid and w.tenant_id = ${ctx.tenantId}::uuid),
      (select t.timezone from tenants t where t.id = ${ctx.tenantId}::uuid)))::date::text as d`);
  return rows[0]!.d;
}

/** A recorded moment: now by default, never in the future (a minute of clock skew is allowed). */
export function pastMoment(at: string | undefined): string {
  if (at === undefined) return new Date().toISOString();
  const t = new Date(at).getTime();
  if (t > Date.now() + 60_000) throw new AppError('validation_failed', 'The time is in the future.');
  return new Date(t).toISOString();
}

/** Cursor for lists ordered newest first. */
export function idCursor(cursor: string | undefined): string | null {
  if (cursor === undefined) return null;
  if (!uuid.safeParse(cursor).success) throw new AppError('validation_failed', 'Invalid cursor.');
  return cursor;
}

export const iso = (v: string | Date) => new Date(v).toISOString();

/** YYYY-MM-DD plus whole days. */
export function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}
