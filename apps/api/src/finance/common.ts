import { type AccountType, DEBIT_NORMAL } from '@abos/contracts';
import { appendAudit, type Tx } from '@abos/database';
import { sql } from 'drizzle-orm';
import { AppError } from '../common/errors.js';
import type { TenantCtx } from '../common/tenant-scope.js';

export const FINANCE = { feature: 'finance' } as const;

export const iso = (v: string | Date | null): string | null =>
  v === null ? null : new Date(v).toISOString();

/** Today in the tenant's time zone. */
export async function today(tx: Tx, ctx: TenantCtx): Promise<string> {
  const rows = await tx.execute<{ d: string }>(
    sql`select (now() at time zone t.timezone)::date::text as d from tenants t where t.id = ${ctx.tenantId}::uuid`,
  );
  return rows[0]!.d;
}

export function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}

export interface Buckets {
  current: number;
  d1_30: number;
  d31_60: number;
  d61_90: number;
  over_90: number;
  total: number;
}
export const emptyBuckets = (): Buckets => ({
  current: 0,
  d1_30: 0,
  d31_60: 0,
  d61_90: 0,
  over_90: 0,
  total: 0,
});
export function addToBuckets(a: Buckets, open: number, daysOverdue: number): void {
  if (daysOverdue <= 0) a.current += open;
  else if (daysOverdue <= 30) a.d1_30 += open;
  else if (daysOverdue <= 60) a.d31_60 += open;
  else if (daysOverdue <= 90) a.d61_90 += open;
  else a.over_90 += open;
  a.total += open;
}

/** A debit-positive amount in the account's normal direction. */
export const normal = (type: AccountType, debitPositive: number) =>
  DEBIT_NORMAL.includes(type) ? debitPositive : -debitPositive;

/** A cash, bank or e-wallet account of the tenant that money can be paid from. */
export async function cashAccount(tx: Tx, ctx: TenantCtx, id: string): Promise<{ id: string; name: string }> {
  const rows = await tx.execute<{ id: string; name: string }>(sql`
    select id, name from gl_accounts
    where tenant_id = ${ctx.tenantId}::uuid and id = ${id}::uuid and subtype = 'cash' and status = 'active'`);
  if (!rows[0])
    throw new AppError('validation_failed', 'Choose an active cash, bank or e-wallet account to pay from.', {
      accountId: id,
    });
  return rows[0];
}

export function audit(
  tx: Tx,
  ctx: TenantCtx,
  action: string,
  entityType: string,
  entityId: string,
  metadata: Record<string, unknown>,
) {
  return appendAudit(tx, {
    tenantId: ctx.tenantId,
    actorUserId: ctx.userId,
    action,
    entityType,
    entityId,
    metadata,
    ip: ctx.ip,
  });
}
