import type { PosSettings } from '@abos/contracts';
import type { Tx } from '@abos/database';
import { sql } from 'drizzle-orm';
import { AppError } from '../common/errors.js';
import type { TenantCtx } from '../common/tenant-scope.js';

export const POS = { feature: 'pos' } as const;

export const iso = (v: string | Date | null): string | null =>
  v === null ? null : new Date(v).toISOString();

/** The tenant's tax and receipt settings, with the defaults when none are saved. */
export async function loadSettings(tx: Tx, ctx: TenantCtx): Promise<PosSettings> {
  const rows = await tx.execute<{
    registered_name: string | null;
    tin: string | null;
    business_address: string | null;
    vat_registered: boolean | null;
    vat_rate_bp: number | null;
    sc_pwd_enabled: boolean | null;
    sc_pwd_rate_bp: number | null;
    payment_methods: PosSettings['paymentMethods'] | null;
    receipt_footer: string | null;
    currency: string;
    tenant_name: string;
  }>(sql`
    select s.registered_name, s.tin, s.business_address, s.vat_registered, s.vat_rate_bp, s.sc_pwd_enabled,
           s.sc_pwd_rate_bp, s.payment_methods, s.receipt_footer, t.base_currency as currency, t.name as tenant_name
    from tenants t left join pos_settings s on s.tenant_id = t.id
    where t.id = ${ctx.tenantId}::uuid`);
  const r = rows[0]!;
  return {
    registeredName: r.registered_name,
    tin: r.tin,
    businessAddress: r.business_address,
    vatRegistered: r.vat_registered ?? false,
    vatRateBp: r.vat_rate_bp ?? 1200,
    scPwdEnabled: r.sc_pwd_enabled ?? false,
    scPwdRateBp: r.sc_pwd_rate_bp ?? 2000,
    paymentMethods: r.payment_methods ?? ['cash', 'card', 'gcash', 'maya', 'qrph', 'bank_transfer'],
    receiptFooter: r.receipt_footer,
    currency: r.currency,
  };
}

export interface TerminalRow extends Record<string, unknown> {
  id: string;
  code: string;
  name: string;
  branch_id: string;
  warehouse_id: string;
  status: 'active' | 'retired';
}

/**
 * Serializes work on one record for the rest of the transaction. Used instead of SELECT … FOR UPDATE
 * where the caller may lack the table's UPDATE policy (RLS applies it to locking reads too).
 */
export async function lockKey(tx: Tx, id: string): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${id}, 0))`);
}

/**
 * A terminal the caller's branch access covers. `lock` serializes session opening and Z readings
 * on one terminal.
 */
export async function loadTerminal(
  tx: Tx,
  ctx: TenantCtx,
  id: string,
  opts: { lock?: boolean; active?: boolean } = {},
): Promise<TerminalRow> {
  const rows = await tx.execute<TerminalRow>(sql`
    select id, code, name, branch_id, warehouse_id, status from pos_terminals
    where tenant_id = ${ctx.tenantId}::uuid and id = ${id}::uuid and app_pos_visible(branch_id)`);
  const t = rows[0];
  if (!t) throw new AppError('not_found', 'Terminal not found.');
  if (opts.lock) await lockKey(tx, t.id);
  if (opts.active && t.status !== 'active')
    throw new AppError('validation_failed', 'That terminal is retired.');
  return t;
}

/**
 * The open cash session on a terminal; session_required if there is none. Takes a shared lock on
 * the session, so closing it (which takes the exclusive lock) waits for sales in flight; a session
 * closed meanwhile is caught by the sale and return insert triggers.
 */
export async function openSessionOf(tx: Tx, ctx: TenantCtx, terminalId: string): Promise<{ id: string }> {
  const rows = await tx.execute<{ id: string }>(sql`
    select id from cash_sessions
    where tenant_id = ${ctx.tenantId}::uuid and terminal_id = ${terminalId}::uuid and status = 'open'`);
  if (!rows[0]) throw new AppError('session_required');
  await tx.execute(sql`select pg_advisory_xact_lock_shared(hashtextextended(${rows[0].id}, 0))`);
  return rows[0];
}

/** Issues the next per-terminal number (never reset; ADR-022). */
export async function nextPosNumber(
  tx: Tx,
  terminalId: string,
  kind: 'invoice' | 'return' | 'z',
): Promise<number> {
  const rows = await tx.execute<{ n: string }>(sql`select app_pos_next(${terminalId}::uuid, ${kind}) as n`);
  return Number(rows[0]!.n);
}

/** Today's date in the branch's time zone, for business dates. */
export async function businessDate(tx: Tx, branchId: string): Promise<string> {
  const rows = await tx.execute<{ d: string }>(
    sql`select (now() at time zone b.timezone)::date::text as d from branches b where b.id = ${branchId}::uuid`,
  );
  return rows[0]!.d;
}

/** Open shortfalls on a sale block voids and returns until they are settled. */
export async function openShortfalls(tx: Tx, ctx: TenantCtx, saleId: string): Promise<number> {
  const rows = await tx.execute<{ n: string }>(sql`
    select count(*) as n from pos_exceptions
    where tenant_id = ${ctx.tenantId}::uuid and sale_id = ${saleId}::uuid and kind = 'stock_shortfall'
      and status = 'open'`);
  return Number(rows[0]!.n);
}
