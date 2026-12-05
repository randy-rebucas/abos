import type { Aging, LoyaltySettings, OpenItem } from '@abos/contracts';
import { formatAddress, formatDocNo } from '@abos/contracts';
import type { Tx } from '@abos/database';
import { sql } from 'drizzle-orm';
import { AppError } from '../common/errors.js';
import { postLoyaltyExpiries } from '../finance/posting.js';
import type { TenantCtx } from '../common/tenant-scope.js';

export const CRM = { feature: 'crm' } as const;
export const WHOLESALE = { feature: 'wholesale' } as const;

export const iso = (v: string | Date | null): string | null =>
  v === null ? null : new Date(v).toISOString();
export const likeOf = (q: string) => `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

/** Whether the tenant's plan includes a feature, in the current transaction. */
export async function hasFeature(tx: Tx, key: string): Promise<boolean> {
  const rows = await tx.execute<{ ok: boolean }>(sql`select app_has_feature(${key}) as ok`);
  return rows[0]?.ok ?? false;
}

/** Today in the tenant's time zone. */
export async function tenantToday(tx: Tx, ctx: TenantCtx): Promise<string> {
  const rows = await tx.execute<{ d: string }>(
    sql`select (now() at time zone t.timezone)::date::text as d from tenants t where t.id = ${ctx.tenantId}::uuid`,
  );
  return rows[0]!.d;
}

export function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}

export const DEFAULT_LOYALTY: LoyaltySettings = {
  enabled: false,
  earnAmount: 10000,
  pointValue: 100,
  expiryMonths: null,
  minRedeemPoints: 0,
};

export async function loadLoyalty(tx: Tx, ctx: TenantCtx): Promise<LoyaltySettings> {
  const rows = await tx.execute<{
    enabled: boolean;
    earn_amount: string;
    point_value: string;
    expiry_months: number | null;
    min_redeem_points: number;
  }>(sql`
    select enabled, earn_amount, point_value, expiry_months, min_redeem_points
    from loyalty_settings where tenant_id = ${ctx.tenantId}::uuid`);
  const r = rows[0];
  if (!r) return DEFAULT_LOYALTY;
  return {
    enabled: r.enabled,
    earnAmount: Number(r.earn_amount),
    pointValue: Number(r.point_value),
    expiryMonths: r.expiry_months,
    minRedeemPoints: r.min_redeem_points,
  };
}

export type PointsKind = 'earn' | 'redeem' | 'earn_reversal' | 'redeem_refund' | 'adjustment' | 'opening';

/** Posts to the loyalty ledger through app_post_points() (ADR-024). */
export async function postPoints(
  tx: Tx,
  p: {
    customerId: string;
    kind: PointsKind;
    points: number;
    saleId?: string | null;
    returnId?: string | null;
    reason?: string | null;
  },
): Promise<{ id: string; balance: number }> {
  const rows = await tx.execute<{ t_id: string; t_balance: string }>(sql`
    select * from app_post_points(${p.customerId}::uuid, ${p.kind}, ${p.points}::bigint, ${p.saleId ?? null}::uuid,
      ${p.returnId ?? null}::uuid, ${p.reason ?? null})`);
  // Points that expired on the way were written by the function; book them too (ADR-025).
  const t = await tx.execute<{ id: string }>(sql`select app_tenant_id() as id`);
  await postLoyaltyExpiries(tx, { tenantId: t[0]!.id }, p.customerId);
  return { id: rows[0]!.t_id, balance: Number(rows[0]!.t_balance) };
}

export type AccountKind =
  'charge' | 'void' | 'return_credit' | 'payment' | 'payment_void' | 'adjustment' | 'opening';

/** Posts to a customer's account through app_post_account() (ADR-024). */
export async function postAccount(
  tx: Tx,
  p: {
    customerId: string;
    kind: AccountKind;
    amount: number;
    saleId?: string | null;
    returnId?: string | null;
    paymentId?: string | null;
    appliesTo?: string | null;
    dueDate?: string | null;
    reason?: string | null;
  },
): Promise<{ id: string; balance: number }> {
  const rows = await tx.execute<{ e_id: string; e_balance: string }>(sql`
    select * from app_post_account(${p.customerId}::uuid, ${p.kind}, ${p.amount}::bigint, ${p.saleId ?? null}::uuid,
      ${p.returnId ?? null}::uuid, ${p.paymentId ?? null}::uuid, ${p.appliesTo ?? null}::uuid,
      ${p.dueDate ?? null}::date, ${p.reason ?? null})`);
  return { id: rows[0]!.e_id, balance: Number(rows[0]!.e_balance) };
}

type CustomerBase = {
  id: string;
  code: string;
  name: string;
  tin: string | null;
  status: 'active' | 'archived';
  price_list_id: string | null;
  credit_limit: string | null;
  credit_hold: boolean;
  payment_terms_days: number;
  points: string;
  account: string;
};
export type CustomerRow = CustomerBase & { address: string | null };

/** A customer of the tenant, with balances and the default address formatted for invoices. */
export async function loadCustomerRow(
  tx: Tx,
  ctx: TenantCtx,
  id: string,
  opts: { active?: boolean } = {},
): Promise<CustomerRow> {
  const rows = await tx.execute<
    CustomerBase & {
      line1: string | null;
      line2: string | null;
      city: string | null;
      province: string | null;
      postal_code: string | null;
    }
  >(sql`
    select c.id, c.code, c.name, c.tin, c.status, c.price_list_id, c.credit_limit, c.credit_hold, c.payment_terms_days,
           coalesce(b.points, 0) - app_loyalty_due(c.id) as points, coalesce(b.account, 0) as account,
           a.line1, a.line2, a.city, a.province, a.postal_code
    from customers c
    left join customer_balances b on b.customer_id = c.id
    left join customer_addresses a on a.customer_id = c.id and a.is_default
    where c.tenant_id = ${ctx.tenantId}::uuid and c.id = ${id}::uuid`);
  const r = rows[0];
  if (!r) throw new AppError('not_found', 'Customer not found.');
  if (opts.active && r.status !== 'active')
    throw new AppError('validation_failed', 'That customer is archived.');
  return {
    ...r,
    address: r.line1
      ? formatAddress({
          line1: r.line1,
          line2: r.line2,
          city: r.city,
          province: r.province,
          postalCode: r.postal_code,
        })
      : null,
  };
}

/** What the customer may still charge to account; null without credit or on hold. */
export function creditAvailable(r: Pick<CustomerRow, 'credit_limit' | 'credit_hold' | 'account' | 'status'>) {
  if (r.credit_limit === null || r.credit_hold || r.status !== 'active') return null;
  return Math.max(0, Number(r.credit_limit) - Number(r.account));
}

/** Debit entries (charges, opening balances, debit adjustments) of a customer with something still open. */
export async function openItems(
  tx: Tx,
  ctx: TenantCtx,
  customerId: string,
  asOf: string,
): Promise<OpenItem[]> {
  const rows = await tx.execute<{
    id: string;
    kind: OpenItem['kind'];
    sale_id: string | null;
    invoice_no: string | null;
    reason: string | null;
    amount: string;
    open: string;
    due_date: string | null;
    created_at: string;
  }>(sql`
    select * from (
      select e.id, e.kind, e.sale_id, s.invoice_no, e.reason, e.amount, app_account_open(e.id) as open,
             e.due_date::text as due_date, e.created_at
      from customer_account_entries e left join sales s on s.id = e.sale_id
      where e.tenant_id = ${ctx.tenantId}::uuid and e.customer_id = ${customerId}::uuid and e.amount > 0
        and e.kind in ('charge', 'opening', 'adjustment')) x
    where x.open > 0
    order by x.due_date nulls last, x.created_at, x.id`);
  return rows.map((r) => ({
    entryId: r.id,
    kind: r.kind,
    saleId: r.sale_id,
    invoiceNumber: r.invoice_no ? formatDocNo(Number(r.invoice_no)) : null,
    reason: r.reason,
    amount: Number(r.amount),
    open: Number(r.open),
    dueDate: r.due_date,
    daysOverdue: r.due_date ? Math.max(0, daysBetween(r.due_date, asOf)) : 0,
    createdAt: iso(r.created_at)!,
  }));
}

export function emptyAging(): Aging {
  return { current: 0, d1_30: 0, d31_60: 0, d61_90: 0, over_90: 0, total: 0 };
}

/** Adds an open amount to its aging bucket by days past due. */
export function addToAging(a: Aging, open: number, daysOverdue: number): void {
  if (daysOverdue <= 0) a.current += open;
  else if (daysOverdue <= 30) a.d1_30 += open;
  else if (daysOverdue <= 60) a.d31_60 += open;
  else if (daysOverdue <= 90) a.d61_90 += open;
  else a.over_90 += open;
  a.total += open;
}
