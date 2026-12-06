'use client';

import type {
  AccountType,
  ExpenseCategory,
  FinanceSettings,
  GlAccount,
  JournalEntry,
  JournalSourceType,
  SUPPLIER_PAYMENT_METHODS,
} from '@abos/contracts';
import { ACCOUNT_SUBTYPES, METHOD_ACCOUNTS } from '@abos/contracts';
import { useQuery } from '@tanstack/react-query';
import { api } from './api';
import { useAuth } from './auth';
import { formatMoney } from './format';
import { useReportsAccess } from './reports';

export type SupplierPaymentMethod = (typeof SUPPLIER_PAYMENT_METHODS)[number];

export const ACCOUNT_TYPE_LABELS: Record<AccountType, string> = {
  asset: 'Assets',
  liability: 'Liabilities',
  equity: 'Equity',
  revenue: 'Revenue',
  expense: 'Expenses',
};

export const SOURCE_LABELS: Record<JournalSourceType, string> = {
  manual: 'Manual entry',
  sale: 'Sale',
  sale_return: 'Sale return',
  cash_session: 'Cash session',
  pos_exception: 'POS exception',
  customer_payment: 'Customer payment',
  customer_account_entry: 'Customer account',
  loyalty_transaction: 'Loyalty',
  stock_adjustment: 'Stock adjustment',
  stock_count: 'Stock count',
  stock_transfer: 'Stock transfer',
  goods_receipt: 'Goods receipt',
  purchase_return: 'Purchase return',
  supplier_invoice: 'Supplier invoice',
  supplier_payment: 'Supplier payment',
  expense: 'Expense',
  livestock_batch: 'Opening livestock',
  livestock_mortality: 'Livestock mortality',
  livestock_write_down: 'Livestock write-down',
  treatment_dose: 'Treatment medication',
  fry_feeding: 'Fry feeding',
  fry_cost: 'Breeding cost',
  fry_release: 'Fry release',
  fry_batch: 'Fry batch closed',
  service_material: 'Service materials',
};

export const SUPPLIER_METHOD_LABELS: Record<SupplierPaymentMethod, string> = {
  cash: 'Cash',
  bank_transfer: 'Bank transfer',
  check: 'Check',
  gcash: 'GCash',
  maya: 'Maya',
  other: 'Other',
};

export const PAYABLE_BUCKETS = ['current', 'd1_30', 'd31_60', 'd61_90', 'over_90'] as const;
export const PAYABLE_BUCKET_LABELS: Record<(typeof PAYABLE_BUCKETS)[number], string> = {
  current: 'Current',
  d1_30: '1–30 days',
  d31_60: '31–60 days',
  d61_90: '61–90 days',
  over_90: 'Over 90 days',
};

export const MONTH_NAMES = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

/** What the member may do in finance. The API checks the same permissions and the plan feature. */
export function useFinanceAccess() {
  const auth = useAuth();
  const on = auth.has('finance');
  const read = on && auth.can('finance.read');
  const accounts = on && auth.can('accounts.manage');
  const journals = on && auth.can('journals.post');
  const lock = on && auth.can('periods.lock');
  const expenses = on && auth.can('expenses.manage');
  const pay = on && auth.can('payables.pay');
  return {
    on,
    read,
    accounts,
    journals,
    lock,
    expenses,
    pay,
    /** GET /gl-accounts and /expense-categories. */
    chart: read || accounts || expenses || pay,
    expensesRead: read || expenses,
    payablesRead: read || pay || (on && auth.can('procurement.read')),
    any: read || accounts || journals || lock || expenses || pay,
  };
}

/** The chart of accounts (status '' means all). */
export function useGlAccounts(status: 'active' | 'archived' | '' = 'active', enabled = true) {
  const tenantId = useAuth().tenant?.tenant.id;
  const access = useFinanceAccess();
  return useQuery({
    queryKey: ['gl-accounts', tenantId, status],
    queryFn: () => api<{ items: GlAccount[] }>('/gl-accounts', { query: { status: status || undefined } }),
    enabled: enabled && access.chart,
  });
}

export function useExpenseCategories(enabled = true) {
  const tenantId = useAuth().tenant?.tenant.id;
  const access = useFinanceAccess();
  return useQuery({
    queryKey: ['expense-categories', tenantId],
    queryFn: () => api<{ items: ExpenseCategory[] }>('/expense-categories'),
    enabled: enabled && access.chart,
  });
}

export function useFinanceSettings(enabled = true) {
  const tenantId = useAuth().tenant?.tenant.id;
  const access = useFinanceAccess();
  return useQuery({
    queryKey: ['finance-settings', tenantId],
    queryFn: () => api<FinanceSettings>('/finance/settings'),
    enabled: enabled && access.on,
  });
}

/** Cash, bank and e-wallet accounts: the ones money is paid from. */
export function cashAccounts(accounts: GlAccount[] | undefined): GlAccount[] {
  return (accounts ?? []).filter((a) => a.subtype === 'cash' && a.status === 'active');
}

/** The usual account for a payment method (cash on hand, bank, e-wallets), if it is in the list. */
export function accountForMethod(method: SupplierPaymentMethod, accounts: GlAccount[]): string | null {
  const key = METHOD_ACCOUNTS[method];
  return accounts.find((a) => a.systemKey === key)?.id ?? null;
}

export function accountLabel(a: { code: string; name: string }): string {
  return `${a.code} · ${a.name}`;
}

export function subtypeLabel(subtype: string): string {
  return (ACCOUNT_SUBTYPES as Record<string, { label: string }>)[subtype]?.label ?? subtype;
}

/** A debit-positive balance as "₱1,000.00 Dr" or "₱1,000.00 Cr". */
export function formatDrCr(n: number, currency: string): string {
  if (n === 0) return formatMoney(0, currency);
  return `${formatMoney(Math.abs(n), currency)} ${n > 0 ? 'Dr' : 'Cr'}`;
}

/** The last day of a "YYYY-MM" month, as YYYY-MM-DD. */
export function monthEnd(month: string): string {
  const [y, m] = month.split('-').map(Number) as [number, number];
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return `${month}-${String(last).padStart(2, '0')}`;
}

/** "2026-11-30" → "November 2026". */
export function monthName(iso: string): string {
  const [y, m] = iso.split('-').map(Number) as [number, number];
  return `${MONTH_NAMES[m - 1]} ${y}`;
}

/** The first day of the current month in the browser's time zone. */
export function monthStartIso(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-01`;
}

/**
 * The web page of the document behind a journal entry, where one exists. Customer documents have
 * no page of their own, so they open the customer (found on the entry's lines).
 */
export function journalSourceHref(
  e: Pick<JournalEntry, 'sourceType' | 'sourceId'> & { lines?: JournalEntry['lines'] },
): string | null {
  const id = e.sourceId;
  const customerId = e.lines?.find((l) => l.customerId)?.customerId;
  switch (e.sourceType) {
    case 'sale':
      return id && `/pos/sales/${id}`;
    case 'sale_return':
      return id && `/pos/returns/${id}`;
    case 'cash_session':
      return id && `/pos/sessions/${id}`;
    case 'pos_exception':
      return '/pos/exceptions';
    case 'customer_payment':
    case 'customer_account_entry':
    case 'loyalty_transaction':
      return customerId ? `/customers/${customerId}` : null;
    case 'stock_adjustment':
      return id && `/inventory/adjustments/${id}`;
    case 'stock_count':
      return id && `/inventory/counts/${id}`;
    case 'stock_transfer':
      return id && `/inventory/transfers/${id}`;
    case 'goods_receipt':
      return id && `/procurement/receipts/${id}`;
    case 'purchase_return':
      return id && `/procurement/returns/${id}`;
    case 'supplier_invoice':
      return id && `/procurement/invoices/${id}`;
    case 'supplier_payment':
      return id && `/finance/payables/payments/${id}`;
    case 'expense':
      return id && `/finance/expenses/${id}`;
    case 'livestock_batch':
      return id && `/livestock/batches/${id}`;
    case 'livestock_mortality':
      return id && `/livestock/mortality/${id}`;
    case 'livestock_write_down':
      return id && `/livestock/write-downs/${id}`;
    // A dose has no page of its own (the treatment is not on the entry).
    case 'treatment_dose':
      return null;
    // Feedings, costs and releases are shown on their fry batch, named in the memo.
    case 'fry_feeding':
    case 'fry_cost':
    case 'fry_release':
      return null;
    case 'fry_batch':
      return id && `/breeding/batches/${id}`;
    // Materials are shown on their service job, named in the memo.
    case 'service_material':
      return null;
    case 'manual':
      return null;
  }
}

/** Saves rows as a CSV file in the browser. */
export function downloadCsv(fileName: string, rows: (string | number)[][]): void {
  const text = rows
    .map((r) =>
      r
        .map((v) => {
          const s = String(v);
          return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
        })
        .join(','),
    )
    .join('\r\n');
  const url = URL.createObjectURL(new Blob([`﻿${text}`], { type: 'text/csv;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Minor units as a plain decimal for CSV ("1234.50", "-20.00"). */
export function csvMoney(minor: number): string {
  return (minor / 100).toFixed(2);
}

/** The finance tabs a member may open; the first is where /finance lands. */
export function useFinanceTabs() {
  const access = useFinanceAccess();
  const reports = useReportsAccess();
  return [
    { label: 'Journals', href: '/finance/journals', show: access.read },
    { label: 'Accounts', href: '/finance/accounts', show: access.chart },
    { label: 'Trial balance', href: '/finance/trial-balance', show: access.read },
    { label: 'Expenses', href: '/finance/expenses', show: access.expensesRead },
    { label: 'Payables', href: '/finance/payables', show: access.read || access.pay },
    { label: 'Reports', href: '/finance/reports', show: reports.any },
  ].filter((t) => t.show);
}
