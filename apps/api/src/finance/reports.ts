import { Controller, Get, Inject, Injectable, Query, Req } from '@nestjs/common';
import {
  ACCOUNT_SUBTYPES,
  type AccountSubtype,
  type AccountType,
  type BalanceSheet,
  balanceSheetQuery,
  type BranchProfitability,
  branchProfitabilityQuery,
  CASH_FLOW_ACTIVITIES,
  CASH_FLOW_LINES,
  type CashFlow,
  type CashFlowLine,
  cashFlowQuery,
  type Feature,
  type ProfitLoss,
  profitLossQuery,
  type ReportColumn,
  type ReportCompare,
  type SalesSummary,
  salesSummaryQuery,
  type StatementSection,
  type VatSummary,
  vatSummaryQuery,
} from '@abos/contracts';
import type { Tx } from '@abos/database';
import { type SQL, sql } from 'drizzle-orm';
import type { z } from 'zod';
import { AppError } from '../common/errors.js';
import type { AppRequest } from '../common/request.js';
import { type TenantCtx, TenantScope } from '../common/tenant-scope.js';
import { ZodPipe } from '../common/zod.pipe.js';

/**
 * Finance reports (Milestone 5c, ADR-026): read-only views of the books and the POS documents.
 * Basic reports need `reports.basic`; cash flow, branch profitability and comparison columns need
 * `reports.advanced`. Amounts are integer minor units.
 */
const BASIC = { feature: 'reports.basic' } as const;
const ADVANCED = { feature: 'reports.advanced' } as const;
const MAX_DAYS = 3 * 366;

const n = (v: string | number | null | undefined) => Number(v ?? 0);

// Dates --------------------------------------------------------------------------------------------

const parse = (d: string) => {
  const [y, m, day] = d.split('-').map(Number) as [number, number, number];
  return { y, m, d: day };
};
const fmt = (y: number, m: number, d: number) => {
  const t = new Date(Date.UTC(y, m - 1, d));
  return t.toISOString().slice(0, 10);
};
const monthEnd = (y: number, m: number) => fmt(y, m + 1, 0);
const isMonthEnd = (d: string) => {
  const p = parse(d);
  return monthEnd(p.y, p.m) === d;
};
const addDays = (d: string, k: number) => {
  const p = parse(d);
  return fmt(p.y, p.m, p.d + k);
};
/** The same day `k` months away, clamped to the month's end (a month end stays a month end). */
const addMonths = (d: string, k: number) => {
  const p = parse(d);
  const last = monthEnd(p.y, p.m + k);
  if (isMonthEnd(d)) return last;
  const target = fmt(p.y, p.m + k, p.d);
  return target > last ? last : target;
};
const daysBetween = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / 86_400_000);

/** The columns of a period report: the period, and the one compared with. */
export function periodColumns(from: string, to: string, compare: ReportCompare): ReportColumn[] {
  const cols: ReportColumn[] = [{ key: 'current', from, to }];
  if (compare === 'last_year')
    cols.push({ key: 'last_year', from: addMonths(from, -12), to: addMonths(to, -12) });
  if (compare === 'previous') {
    const f = parse(from);
    if (f.d === 1 && isMonthEnd(to)) {
      const t = parse(to);
      const months = (t.y - f.y) * 12 + (t.m - f.m) + 1;
      cols.push({ key: 'previous', from: addMonths(from, -months), to: addDays(from, -1) });
    } else {
      const len = daysBetween(from, to);
      const pTo = addDays(from, -1);
      cols.push({ key: 'previous', from: addDays(pTo, -len), to: pTo });
    }
  }
  return cols;
}

/** The columns of the balance sheet: the date, and the month end before it or a year before. */
export function dateColumns(asOf: string, compare: ReportCompare): ReportColumn[] {
  const cols: ReportColumn[] = [{ key: 'current', from: null, to: asOf }];
  if (compare === 'last_year') cols.push({ key: 'last_year', from: null, to: addMonths(asOf, -12) });
  if (compare === 'previous') {
    const p = parse(asOf);
    cols.push({
      key: 'previous',
      from: null,
      to: isMonthEnd(asOf) ? monthEnd(p.y, p.m - 1) : addMonths(asOf, -1),
    });
  }
  return cols;
}

function checkPeriod(from: string, to: string) {
  if (from > to) throw new AppError('validation_failed', 'The start date is after the end date.');
  if (daysBetween(from, to) > MAX_DAYS)
    throw new AppError('validation_failed', 'Choose a period of three years or less.');
}

/** Splits `total` over `weights` in proportion, so the parts add up exactly (largest remainder). */
export function spread(total: number, weights: number[]): number[] {
  const sum = weights.reduce((a, w) => a + w, 0);
  if (sum <= 0) return weights.map(() => 0);
  const raw = weights.map((w) => (total * w) / sum);
  const parts = raw.map((r) => Math.trunc(r));
  let left = total - parts.reduce((a, p) => a + p, 0);
  const order = raw
    .map((r, i) => ({ i, frac: Math.abs(r - Math.trunc(r)) }))
    .sort((a, b) => b.frac - a.frac || a.i - b.i);
  for (const { i } of order) {
    if (left === 0) break;
    const step = left > 0 ? 1 : -1;
    parts[i]! += step;
    left -= step;
  }
  return parts;
}

// Account sums -------------------------------------------------------------------------------------

interface AccountSum {
  id: string;
  code: string;
  name: string;
  type: AccountType;
  subtype: AccountSubtype;
  system_key: string | null;
  /** debit − credit */
  net: number;
}

async function accountSums(
  tx: Tx,
  ctx: TenantCtx,
  range: { from: string | null; to: string },
  where: SQL = sql`true`,
): Promise<AccountSum[]> {
  const rows = await tx.execute<Omit<AccountSum, 'net'> & { net: string }>(sql`
    select a.id, a.code, a.name, a.type, a.subtype, a.system_key, sum(l.debit - l.credit) as net
    from journal_entry_lines l join gl_accounts a on a.id = l.account_id
    where l.tenant_id = ${ctx.tenantId}::uuid and l.entry_date <= ${range.to}::date
      ${range.from ? sql`and l.entry_date >= ${range.from}::date` : sql``}
      and ${where}
    group by a.id, a.code, a.name, a.type, a.subtype, a.system_key`);
  return rows.map((r) => ({ ...r, net: n(r.net) }));
}

/** Builds statement sections from per-column account sums; `sign` turns debit − credit into the shown amount. */
function sections(
  perColumn: AccountSum[][],
  groups: { key: AccountSubtype; label?: string }[],
  sign: (a: AccountSum) => number,
  extra: (key: AccountSubtype, col: number) => { id: string; amount: number }[] = () => [],
): StatementSection[] {
  const cols = perColumn.length;
  return groups.map((g) => {
    const rows = new Map<string, StatementSection['rows'][number]>();
    perColumn.forEach((list, c) => {
      for (const a of list) {
        if (a.subtype !== g.key) continue;
        const row = rows.get(a.id) ?? {
          accountId: a.id,
          code: a.code,
          name: a.name,
          subtype: a.subtype,
          amounts: Array<number>(cols).fill(0),
        };
        row.amounts[c]! += a.net * sign(a);
        rows.set(a.id, row);
      }
      for (const x of extra(g.key, c)) {
        const row = rows.get(x.id);
        if (row) row.amounts[c]! += x.amount;
      }
    });
    const list = [...rows.values()]
      .filter((r) => r.amounts.some((v) => v !== 0))
      .sort((a, b) => a.code.localeCompare(b.code));
    const total = Array.from({ length: cols }, (_, c) => list.reduce((s, r) => s + r.amounts[c]!, 0));
    return { key: g.key, label: g.label ?? ACCOUNT_SUBTYPES[g.key].label, rows: list, total };
  });
}

const pick = (s: StatementSection[], key: string) => s.find((x) => x.key === key)!.total;
const zip = <T = number>(cols: number, f: (c: number) => T): T[] =>
  Array.from({ length: cols }, (_, c) => f(c));

// Cash flow classification -------------------------------------------------------------------------

const CUSTOMER_SOURCES = new Set([
  'sale',
  'sale_return',
  'customer_payment',
  'customer_account_entry',
  'loyalty_transaction',
  'pos_exception',
]);
const SUPPLIER_SOURCES = new Set([
  'supplier_payment',
  'supplier_invoice',
  'goods_receipt',
  'purchase_return',
]);

/** Why money moved, from the entry's source and (for manual entries) the other side's account. */
export function cashFlowLine(
  sourceType: string,
  subtype: AccountSubtype,
  systemKey: string | null,
): CashFlowLine {
  if (sourceType !== 'manual') {
    if (CUSTOMER_SOURCES.has(sourceType)) return 'customers';
    if (SUPPLIER_SOURCES.has(sourceType)) return 'suppliers';
    if (sourceType === 'expense') return 'expenses';
    return 'other_operating';
  }
  if (systemKey === 'output_vat' || systemKey === 'input_vat') return 'taxes';
  if (systemKey === 'accounts_payable' || systemKey === 'goods_received_not_invoiced') return 'suppliers';
  switch (subtype) {
    case 'fixed_asset':
      return 'fixed_assets';
    case 'other_asset':
      return 'other_assets';
    case 'long_term_liability':
      return 'loans';
    case 'equity':
      return 'equity';
    case 'receivable':
    case 'revenue':
      return 'customers';
    case 'operating_expense':
    case 'cogs':
      return 'expenses';
    default:
      return 'other_operating';
  }
}

@Injectable()
export class ReportsService {
  constructor(@Inject(TenantScope) private readonly scope: TenantScope) {}

  private async requireFeature(tx: Tx, feature: Feature) {
    const rows = await tx.execute<{ ok: boolean }>(sql`select app_has_feature(${feature}) as ok`);
    if (!rows[0]?.ok) throw new AppError('feature_not_in_plan', undefined, { feature });
  }

  profitLoss(req: AppRequest, q: z.infer<typeof profitLossQuery>): Promise<ProfitLoss> {
    return this.scope.run(
      req,
      'finance.read',
      async (tx, ctx) => {
        checkPeriod(q.from, q.to);
        if (q.compare !== 'none') await this.requireFeature(tx, 'reports.advanced');
        const columns = periodColumns(q.from, q.to, q.compare);
        const branch = q.branchId ? sql`l.branch_id = ${q.branchId}::uuid` : sql`true`;
        const perColumn: AccountSum[][] = [];
        for (const c of columns) {
          const sums = await accountSums(tx, ctx, { from: c.from, to: c.to }, branch);
          perColumn.push(sums.filter((a) => a.type === 'revenue' || a.type === 'expense'));
        }
        const s = sections(
          perColumn,
          [
            { key: 'revenue' },
            { key: 'cogs' },
            { key: 'operating_expense' },
            { key: 'other_income' },
            { key: 'other_expense' },
          ],
          (a) => (a.type === 'revenue' ? -1 : 1),
        );
        const k = columns.length;
        const gross = zip(k, (c) => pick(s, 'revenue')[c]! - pick(s, 'cogs')[c]!);
        const operating = zip(k, (c) => gross[c]! - pick(s, 'operating_expense')[c]!);
        const net = zip(k, (c) => operating[c]! + pick(s, 'other_income')[c]! - pick(s, 'other_expense')[c]!);
        return {
          branchId: q.branchId ?? null,
          columns,
          sections: s,
          grossProfit: gross,
          operatingProfit: operating,
          netProfit: net,
        };
      },
      BASIC,
    );
  }

  balanceSheet(req: AppRequest, q: z.infer<typeof balanceSheetQuery>): Promise<BalanceSheet> {
    return this.scope.run(
      req,
      'finance.read',
      async (tx, ctx) => {
        if (q.compare !== 'none') await this.requireFeature(tx, 'reports.advanced');
        const columns = dateColumns(q.asOf, q.compare);
        const fyMonth = n(
          (
            await tx.execute<{ m: number }>(
              sql`select fiscal_year_start_month as m from finance_settings where tenant_id = ${ctx.tenantId}::uuid`,
            )
          )[0]?.m ?? 1,
        );
        const retained = (
          await tx.execute<{ id: string }>(
            sql`select id from gl_accounts where tenant_id = ${ctx.tenantId}::uuid and system_key = 'retained_earnings'`,
          )
        )[0]?.id;
        const fyStarts: string[] = [];
        const perColumn: AccountSum[][] = [];
        const profitForYear: number[] = [];
        const priorProfit: number[] = [];
        for (const c of columns) {
          const p = parse(c.to);
          const fyStart = fmt(p.m >= fyMonth ? p.y : p.y - 1, fyMonth, 1);
          fyStarts.push(fyStart);
          const sums = await accountSums(tx, ctx, { from: null, to: c.to });
          const pl = sums.filter((a) => a.type === 'revenue' || a.type === 'expense');
          const allProfit = -pl.reduce((s, a) => s + a.net, 0);
          const yearSums = await accountSums(
            tx,
            ctx,
            { from: fyStart, to: c.to },
            sql`a.type in ('revenue', 'expense')`,
          );
          const year = -yearSums.reduce((s, a) => s + a.net, 0);
          profitForYear.push(year);
          priorProfit.push(allProfit - year);
          perColumn.push(sums.filter((a) => a.type !== 'revenue' && a.type !== 'expense'));
        }
        // The retained earnings row must exist in every column to take the earlier years' profit.
        const retainedAccount = retained
          ? (
              await tx.execute<{ id: string; code: string; name: string }>(
                sql`select id, code, name from gl_accounts where id = ${retained}::uuid`,
              )
            )[0]
          : undefined;
        if (retainedAccount)
          perColumn.forEach((list) => {
            if (!list.some((a) => a.id === retainedAccount.id))
              list.push({
                ...retainedAccount,
                type: 'equity',
                subtype: 'equity',
                system_key: 'retained_earnings',
                net: 0,
              });
          });
        const k = columns.length;
        const assets = sections(
          perColumn,
          (
            ['cash', 'receivable', 'inventory', 'other_current_asset', 'fixed_asset', 'other_asset'] as const
          ).map((key) => ({ key })),
          () => 1,
        ).filter((s) => s.rows.length > 0);
        const liabilities = sections(
          perColumn,
          (['current_liability', 'long_term_liability'] as const).map((key) => ({ key })),
          () => -1,
        ).filter((s) => s.rows.length > 0);
        const [equity] = sections(
          perColumn,
          [{ key: 'equity' }],
          () => -1,
          (_key, c) => (retained ? [{ id: retained, amount: priorProfit[c]! }] : []),
        );
        const totalAssets = zip(k, (c) => assets.reduce((s, x) => s + x.total[c]!, 0));
        const totalLiabilities = zip(k, (c) => liabilities.reduce((s, x) => s + x.total[c]!, 0));
        const totalEquity = zip(k, (c) => equity!.total[c]! + profitForYear[c]!);
        return {
          columns,
          fiscalYearStart: fyStarts,
          assets,
          liabilities,
          equity: equity!,
          profitForYear,
          totalAssets,
          totalLiabilities,
          totalEquity,
          difference: zip(k, (c) => totalAssets[c]! - totalLiabilities[c]! - totalEquity[c]!),
        };
      },
      BASIC,
    );
  }

  cashFlow(req: AppRequest, q: z.infer<typeof cashFlowQuery>): Promise<CashFlow> {
    return this.scope.run(
      req,
      'finance.read',
      async (tx, ctx) => {
        checkPeriod(q.from, q.to);
        const columns = periodColumns(q.from, q.to, q.compare);
        const k = columns.length;
        const lines = new Map<CashFlowLine, number[]>(
          (Object.keys(CASH_FLOW_LINES) as CashFlowLine[]).map((key) => [key, Array<number>(k).fill(0)]),
        );
        const opening: number[] = [];
        const closing: number[] = [];
        for (const [c, col] of columns.entries()) {
          const bal = (
            await tx.execute<{ opening: string; closing: string }>(sql`
              select coalesce(sum(l.debit - l.credit) filter (where l.entry_date < ${col.from}::date), 0) as opening,
                     coalesce(sum(l.debit - l.credit), 0) as closing
              from journal_entry_lines l join gl_accounts a on a.id = l.account_id
              where l.tenant_id = ${ctx.tenantId}::uuid and a.subtype = 'cash' and l.entry_date <= ${col.to}::date`)
          )[0]!;
          opening.push(n(bal.opening));
          closing.push(n(bal.closing));
          const flows = await tx.execute<{
            source_type: string;
            subtype: AccountSubtype;
            system_key: string | null;
            amount: string;
          }>(sql`
            with moved as (
              select distinct l.entry_id from journal_entry_lines l join gl_accounts a on a.id = l.account_id
              where l.tenant_id = ${ctx.tenantId}::uuid and a.subtype = 'cash'
                and l.entry_date between ${col.from}::date and ${col.to}::date)
            select e.source_type, a.subtype, a.system_key, sum(l.credit - l.debit) as amount
            from moved m
            join journal_entries e on e.id = m.entry_id
            join journal_entry_lines l on l.entry_id = m.entry_id
            join gl_accounts a on a.id = l.account_id
            where a.subtype <> 'cash'
            group by e.source_type, a.subtype, a.system_key`);
          for (const f of flows)
            lines.get(cashFlowLine(f.source_type, f.subtype, f.system_key))![c]! += n(f.amount);
        }
        const activities = CASH_FLOW_ACTIVITIES.map((key) => {
          const own = (Object.keys(CASH_FLOW_LINES) as CashFlowLine[]).filter(
            (l) => CASH_FLOW_LINES[l].activity === key,
          );
          const rows = own.map((l) => ({ key: l, label: CASH_FLOW_LINES[l].label, amounts: lines.get(l)! }));
          return {
            key,
            label: {
              operating: 'Operating activities',
              investing: 'Investing activities',
              financing: 'Financing activities',
            }[key],
            lines: rows,
            total: zip(k, (c) => rows.reduce((s, r) => s + r.amounts[c]!, 0)),
          };
        });
        const accounts = await tx.execute<{ id: string; code: string; name: string; closing: string }>(sql`
          select a.id, a.code, a.name, coalesce(sum(l.debit - l.credit), 0) as closing
          from gl_accounts a
          left join journal_entry_lines l on l.account_id = a.id and l.entry_date <= ${q.to}::date
          where a.tenant_id = ${ctx.tenantId}::uuid and a.subtype = 'cash'
          group by a.id, a.code, a.name, a.status
          having a.status = 'active' or coalesce(sum(l.debit - l.credit), 0) <> 0
          order by a.code`);
        return {
          columns,
          activities,
          opening,
          netChange: zip(k, (c) => activities.reduce((s, a) => s + a.total[c]!, 0)),
          closing,
          accounts: accounts.map((a) => ({
            accountId: a.id,
            code: a.code,
            name: a.name,
            closing: n(a.closing),
          })),
        };
      },
      ADVANCED,
    );
  }

  branchProfitability(
    req: AppRequest,
    q: z.infer<typeof branchProfitabilityQuery>,
  ): Promise<BranchProfitability> {
    return this.scope.run(
      req,
      'finance.read',
      async (tx, ctx) => {
        checkPeriod(q.from, q.to);
        const rows = await tx.execute<{ branch_id: string | null; subtype: AccountSubtype; net: string }>(sql`
          select l.branch_id, a.subtype, sum(l.debit - l.credit) as net
          from journal_entry_lines l join gl_accounts a on a.id = l.account_id
          where l.tenant_id = ${ctx.tenantId}::uuid and a.type in ('revenue', 'expense')
            and l.entry_date between ${q.from}::date and ${q.to}::date
          group by l.branch_id, a.subtype`);
        const branches = await tx.execute<{ id: string; name: string }>(sql`
          select b.id, b.name from branches b
          where b.tenant_id = ${ctx.tenantId}::uuid
            and (b.status = 'active' or b.id in (
              select l.branch_id from journal_entry_lines l
              where l.tenant_id = ${ctx.tenantId}::uuid and l.branch_id is not null
                and l.entry_date between ${q.from}::date and ${q.to}::date))
          order by b.name`);
        const columns = [
          ...branches.map((b) => ({ branchId: b.id as string | null, name: b.name })),
          { branchId: null, name: 'Unassigned' },
          { branchId: null, name: 'Total' },
        ];
        const k = columns.length;
        const unassigned = k - 2;
        const total = k - 1;
        const index = new Map(branches.map((b, i) => [b.id, i]));
        const fig = {
          revenue: Array<number>(k).fill(0),
          cogs: Array<number>(k).fill(0),
          opex: Array<number>(k).fill(0),
          otherIncome: Array<number>(k).fill(0),
          otherExpense: Array<number>(k).fill(0),
        };
        for (const r of rows) {
          const c = r.branch_id === null ? unassigned : (index.get(r.branch_id) ?? unassigned);
          const v = n(r.net);
          const target =
            r.subtype === 'revenue'
              ? { arr: fig.revenue, amount: -v }
              : r.subtype === 'other_income'
                ? { arr: fig.otherIncome, amount: -v }
                : r.subtype === 'cogs'
                  ? { arr: fig.cogs, amount: v }
                  : r.subtype === 'operating_expense'
                    ? { arr: fig.opex, amount: v }
                    : { arr: fig.otherExpense, amount: v };
          target.arr[c]! += target.amount;
          target.arr[total]! += target.amount;
        }
        const gross = zip(k, (c) => fig.revenue[c]! - fig.cogs[c]!);
        const own = zip(k, (c) => gross[c]! - fig.opex[c]! + fig.otherIncome[c]! - fig.otherExpense[c]!);
        const allocated = Array<number>(k).fill(0);
        const branchRevenue = fig.revenue.slice(0, unassigned).map((v) => Math.max(v, 0));
        const canAllocate = q.allocate && branchRevenue.some((v) => v > 0);
        if (canAllocate) {
          const parts = spread(own[unassigned]!, branchRevenue);
          parts.forEach((p, i) => (allocated[i] = p));
          allocated[unassigned] = -own[unassigned]!;
        }
        return {
          from: q.from,
          to: q.to,
          allocated: canAllocate,
          columns,
          revenue: fig.revenue,
          costOfSales: fig.cogs,
          grossProfit: gross,
          grossMarginBp: zip(k, (c) =>
            fig.revenue[c]! > 0 ? Math.round((gross[c]! * 10_000) / fig.revenue[c]!) : null,
          ),
          operatingExpenses: fig.opex,
          otherIncome: fig.otherIncome,
          otherExpenses: fig.otherExpense,
          allocatedOverheads: allocated,
          netProfit: zip(k, (c) => own[c]! + allocated[c]!),
        };
      },
      ADVANCED,
    );
  }

  salesSummary(req: AppRequest, q: z.infer<typeof salesSummaryQuery>): Promise<SalesSummary> {
    return this.scope.run(
      req,
      ['finance.read', 'pos.read'],
      async (tx, ctx) => {
        checkPeriod(q.from, q.to);
        const tz = (alias: string) =>
          sql.raw(`coalesce((select b.timezone from branches b where b.id = ${alias}.branch_id),
                            (select t.timezone from tenants t where t.id = ${alias}.tenant_id))`);
        const saleDay = sql`(s.sold_at at time zone ${tz('s')})::date`;
        const returnDay = sql`(r.created_at at time zone ${tz('r')})::date`;
        const saleScope = sql`s.tenant_id = ${ctx.tenantId}::uuid and app_pos_visible(s.branch_id)
          and ${saleDay} between ${q.from}::date and ${q.to}::date
          ${q.branchId ? sql`and s.branch_id = ${q.branchId}::uuid` : sql``}`;
        const returnScope = sql`r.tenant_id = ${ctx.tenantId}::uuid and app_pos_visible(r.branch_id)
          and ${returnDay} between ${q.from}::date and ${q.to}::date
          ${q.branchId ? sql`and r.branch_id = ${q.branchId}::uuid` : sql``}`;

        type Row = SalesSummary['rows'][number];
        const rows = new Map<string, Row>();
        const row = (key: string | null, label: string): Row => {
          const id = key ?? '';
          let r = rows.get(id);
          if (!r) {
            r = {
              key,
              label,
              transactions: 0,
              quantity: 0,
              grossSales: 0,
              discounts: 0,
              vatExemption: 0,
              returns: 0,
              netSales: 0,
              vat: 0,
            };
            rows.set(id, r);
          }
          return r;
        };

        if (q.groupBy === 'category' || q.groupBy === 'product') {
          const byCategory = q.groupBy === 'category';
          // Livestock lines have no product: they group under their listing, or one Livestock category.
          const keyExpr = byCategory
            ? sql`coalesce(p.category_id::text, case when l.listing_id is not null then 'livestock' end)`
            : sql`coalesce(l.variant_id, l.listing_id)`;
          const labelExpr = byCategory
            ? sql`min(case when l.listing_id is not null and p.id is null then 'Livestock' else coalesce(c.name, 'No category') end)`
            : sql`min(l.sku) || ' ' || min(l.description)`;
          const sold = await tx.execute<Record<string, string | null>>(sql`
            select ${keyExpr}::text as key, ${labelExpr} as label, count(*) as transactions,
                   sum(l.quantity) as quantity, sum(l.gross) as gross, sum(l.discount) as discounts,
                   sum(l.vat_exemption) as vat_exemption, sum(l.net) as net, sum(l.vat) as vat
            from sale_lines l join sales s on s.id = l.sale_id
            left join product_variants v on v.id = l.variant_id left join products p on p.id = v.product_id
            left join product_categories c on c.id = p.category_id
            where s.status = 'completed' and ${saleScope}
            group by 1`);
          for (const s of sold) {
            const r = row(s.key ?? null, s.label ?? '');
            r.transactions += n(s.transactions);
            r.quantity += n(s.quantity);
            r.grossSales += n(s.gross);
            r.discounts += n(s.discounts);
            r.vatExemption += n(s.vat_exemption);
            r.netSales += n(s.net);
            r.vat += n(s.vat);
          }
          const back = await tx.execute<Record<string, string | null>>(sql`
            select ${keyExpr}::text as key, ${labelExpr} as label, sum(rl.quantity) as quantity,
                   sum(rl.amount) as amount, sum(rl.vat) as vat
            from sale_return_lines rl join sale_returns r on r.id = rl.return_id
            join sale_lines l on l.id = rl.sale_line_id
            left join product_variants v on v.id = l.variant_id left join products p on p.id = v.product_id
            left join product_categories c on c.id = p.category_id
            where ${returnScope}
            group by 1`);
          for (const b of back) {
            const r = row(b.key ?? null, b.label ?? '');
            r.quantity -= n(b.quantity);
            r.returns += n(b.amount);
            r.netSales -= n(b.amount);
            r.vat -= n(b.vat);
          }
        } else {
          const keyOf = (alias: 's' | 'r') =>
            q.groupBy === 'branch'
              ? sql.raw(`${alias}.branch_id::text`)
              : q.groupBy === 'month'
                ? sql`to_char(${alias === 's' ? saleDay : returnDay}, 'YYYY-MM')`
                : sql`(${alias === 's' ? saleDay : returnDay})::text`;
          const sold = await tx.execute<Record<string, string | null>>(sql`
            select ${keyOf('s')} as key, count(*) as transactions, sum(s.subtotal) as gross,
                   sum(s.discount_total) as discounts, sum(s.vat_exemption) as vat_exemption,
                   sum(s.total) as total, sum(s.vat_amount) as vat
            from sales s where s.status = 'completed' and ${saleScope}
            group by 1`);
          const back = await tx.execute<Record<string, string | null>>(sql`
            select ${keyOf('r')} as key, sum(r.refund_total) as amount, sum(r.vat_amount) as vat
            from sale_returns r where ${returnScope}
            group by 1`);
          const names =
            q.groupBy === 'branch'
              ? new Map(
                  (
                    await tx.execute<{ id: string; name: string }>(
                      sql`select id, name from branches where tenant_id = ${ctx.tenantId}::uuid`,
                    )
                  ).map((b) => [b.id, b.name]),
                )
              : null;
          const label = (key: string | null) => (names ? (names.get(key ?? '') ?? '') : (key ?? ''));
          for (const s of sold) {
            const r = row(s.key ?? null, label(s.key ?? null));
            r.transactions += n(s.transactions);
            r.grossSales += n(s.gross);
            r.discounts += n(s.discounts);
            r.vatExemption += n(s.vat_exemption);
            r.netSales += n(s.total);
            r.vat += n(s.vat);
          }
          for (const b of back) {
            const r = row(b.key ?? null, label(b.key ?? null));
            r.returns += n(b.amount);
            r.netSales -= n(b.amount);
            r.vat -= n(b.vat);
          }
        }

        const list = [...rows.values()].sort((a, b) =>
          q.groupBy === 'day' || q.groupBy === 'month'
            ? (a.key ?? '').localeCompare(b.key ?? '')
            : b.netSales - a.netSales || a.label.localeCompare(b.label),
        );
        const totals = list.reduce(
          (t, r) => ({
            transactions: t.transactions + r.transactions,
            quantity: t.quantity + r.quantity,
            grossSales: t.grossSales + r.grossSales,
            discounts: t.discounts + r.discounts,
            vatExemption: t.vatExemption + r.vatExemption,
            returns: t.returns + r.returns,
            netSales: t.netSales + r.netSales,
            vat: t.vat + r.vat,
          }),
          {
            transactions: 0,
            quantity: 0,
            grossSales: 0,
            discounts: 0,
            vatExemption: 0,
            returns: 0,
            netSales: 0,
            vat: 0,
          },
        );
        const voids = (
          await tx.execute<{ count: string; total: string }>(sql`
            select count(*) as count, coalesce(sum(s.total), 0) as total
            from sales s where s.status = 'voided' and ${saleScope}`)
        )[0]!;
        const pays = await tx.execute<{ method: string; collected: string; refunded: string }>(sql`
          select method, sum(collected) as collected, sum(refunded) as refunded from (
            select p.method, p.amount as collected, 0 as refunded
            from sale_payments p join sales s on s.id = p.sale_id
            where s.status = 'completed' and ${saleScope}
            union all
            select r.refund_method, 0, r.refund_total - r.points_refund - r.account_refund
            from sale_returns r where ${returnScope} and r.refund_total > r.points_refund + r.account_refund
            union all
            select 'points', 0, r.points_refund from sale_returns r where ${returnScope} and r.points_refund > 0
            union all
            select 'account', 0, r.account_refund from sale_returns r where ${returnScope} and r.account_refund > 0
          ) x group by method order by method`);
        return {
          from: q.from,
          to: q.to,
          branchId: q.branchId ?? null,
          groupBy: q.groupBy,
          rows: list,
          totals,
          voids: { count: n(voids.count), total: n(voids.total) },
          payments: pays.map((p) => ({
            method: p.method,
            collected: n(p.collected),
            refunded: n(p.refunded),
            net: n(p.collected) - n(p.refunded),
          })),
        };
      },
      BASIC,
    );
  }

  vatSummary(req: AppRequest, q: z.infer<typeof vatSummaryQuery>): Promise<VatSummary> {
    return this.scope.run(
      req,
      'finance.read',
      async (tx, ctx) => {
        checkPeriod(q.from, q.to);
        const tz = (alias: string) =>
          sql.raw(`coalesce((select b.timezone from branches b where b.id = ${alias}.branch_id),
                            (select t.timezone from tenants t where t.id = ${alias}.tenant_id))`);
        const saleDay = sql`(s.sold_at at time zone ${tz('s')})::date`;
        const returnDay = sql`(r.created_at at time zone ${tz('r')})::date`;
        const rows = await tx.execute<{
          month: string;
          vatable: string;
          exempt: string;
          zero: string;
          output: string;
          purchases: string;
          expenses: string;
        }>(sql`
          select month, sum(vatable) as vatable, sum(exempt) as exempt, sum(zero) as zero, sum(output) as output,
                 sum(purchases) as purchases, sum(expenses) as expenses
          from (
            select to_char(${saleDay}, 'YYYY-MM') as month, s.vatable_sales as vatable, s.vat_exempt_sales as exempt,
                   s.zero_rated_sales as zero, s.vat_amount as output, 0 as purchases, 0 as expenses
            from sales s
            where s.tenant_id = ${ctx.tenantId}::uuid and s.status = 'completed'
              and ${saleDay} between ${q.from}::date and ${q.to}::date
            union all
            select to_char(${returnDay}, 'YYYY-MM'), -r.vatable_sales, -r.vat_exempt_sales, -r.zero_rated_sales,
                   -r.vat_amount, 0, 0
            from sale_returns r
            where r.tenant_id = ${ctx.tenantId}::uuid and ${returnDay} between ${q.from}::date and ${q.to}::date
            union all
            select to_char(i.invoice_date, 'YYYY-MM'), 0, 0, 0, 0, i.tax_amount, 0
            from supplier_invoices i
            where i.tenant_id = ${ctx.tenantId}::uuid and i.status = 'recorded'
              and i.invoice_date between ${q.from}::date and ${q.to}::date
            union all
            select to_char(e.expense_date, 'YYYY-MM'), 0, 0, 0, 0, 0, e.vat_amount
            from expenses e
            where e.tenant_id = ${ctx.tenantId}::uuid and e.status <> 'voided'
              and e.expense_date between ${q.from}::date and ${q.to}::date
          ) x group by month order by month`);
        const months = rows.map((r) => {
          const inputVat = n(r.purchases) + n(r.expenses);
          return {
            month: r.month,
            vatableSales: n(r.vatable),
            vatExemptSales: n(r.exempt),
            zeroRatedSales: n(r.zero),
            outputVat: n(r.output),
            purchasesVat: n(r.purchases),
            expensesVat: n(r.expenses),
            inputVat,
            netVat: n(r.output) - inputVat,
          };
        });
        const sum = (k: keyof (typeof months)[number]) => months.reduce((s, m) => s + (m[k] as number), 0);
        const ledger = (
          await tx.execute<{ output: string; input: string }>(sql`
            select coalesce(sum(l.credit - l.debit) filter (where a.system_key = 'output_vat'), 0) as output,
                   coalesce(sum(l.debit - l.credit) filter (where a.system_key = 'input_vat'), 0) as input
            from journal_entry_lines l join gl_accounts a on a.id = l.account_id
            where l.tenant_id = ${ctx.tenantId}::uuid and a.system_key in ('output_vat', 'input_vat')
              and l.entry_date between ${q.from}::date and ${q.to}::date`)
        )[0]!;
        return {
          from: q.from,
          to: q.to,
          months,
          totals: {
            vatableSales: sum('vatableSales'),
            vatExemptSales: sum('vatExemptSales'),
            zeroRatedSales: sum('zeroRatedSales'),
            outputVat: sum('outputVat'),
            purchasesVat: sum('purchasesVat'),
            expensesVat: sum('expensesVat'),
            inputVat: sum('inputVat'),
            netVat: sum('netVat'),
          },
          ledger: { outputVat: n(ledger.output), inputVat: n(ledger.input) },
        };
      },
      BASIC,
    );
  }
}

@Controller('finance/reports')
export class ReportsController {
  constructor(@Inject(ReportsService) private readonly svc: ReportsService) {}

  @Get('profit-loss')
  profitLoss(
    @Query(new ZodPipe(profitLossQuery)) q: z.infer<typeof profitLossQuery>,
    @Req() req: AppRequest,
  ) {
    return this.svc.profitLoss(req, q);
  }

  @Get('balance-sheet')
  balanceSheet(
    @Query(new ZodPipe(balanceSheetQuery)) q: z.infer<typeof balanceSheetQuery>,
    @Req() req: AppRequest,
  ) {
    return this.svc.balanceSheet(req, q);
  }

  @Get('cash-flow')
  cashFlow(@Query(new ZodPipe(cashFlowQuery)) q: z.infer<typeof cashFlowQuery>, @Req() req: AppRequest) {
    return this.svc.cashFlow(req, q);
  }

  @Get('branch-profitability')
  branchProfitability(
    @Query(new ZodPipe(branchProfitabilityQuery)) q: z.infer<typeof branchProfitabilityQuery>,
    @Req() req: AppRequest,
  ) {
    return this.svc.branchProfitability(req, q);
  }

  @Get('sales-summary')
  salesSummary(
    @Query(new ZodPipe(salesSummaryQuery)) q: z.infer<typeof salesSummaryQuery>,
    @Req() req: AppRequest,
  ) {
    return this.svc.salesSummary(req, q);
  }

  @Get('vat-summary')
  vatSummary(
    @Query(new ZodPipe(vatSummaryQuery)) q: z.infer<typeof vatSummaryQuery>,
    @Req() req: AppRequest,
  ) {
    return this.svc.vatSummary(req, q);
  }
}
