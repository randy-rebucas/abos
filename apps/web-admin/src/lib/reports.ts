'use client';

import type { ReportColumn, ReportCompare } from '@abos/contracts';
import { useQuery } from '@tanstack/react-query';
import { ApiError, api } from './api';
import { useAuth } from './auth';
import { formatDate, formatMoney, todayIso } from './format';

/**
 * Who may open which finance report (Milestone 5c). The API checks the same: `finance.read` for the
 * statements, `finance.read` or `pos.read` for the sales summary; `reports.basic` for every report,
 * `reports.advanced` for cash flow, branch profitability and comparison columns.
 */
export function useReportsAccess() {
  const auth = useAuth();
  const on = auth.has('reports.basic');
  const advanced = on && auth.has('reports.advanced');
  const statements = on && auth.can('finance.read');
  const sales = on && (auth.can('finance.read') || auth.can('pos.read'));
  return { on, advanced, statements, sales, any: statements || sales };
}

export type ReportKey =
  'profit-loss' | 'balance-sheet' | 'cash-flow' | 'branch-profitability' | 'sales-summary' | 'vat-summary';

export interface ReportInfo {
  key: ReportKey;
  title: string;
  description: string;
  /** Needs the reports.advanced plan feature. */
  advanced: boolean;
  /** Open to pos.read as well as finance.read. */
  sales: boolean;
}

export const REPORTS: ReportInfo[] = [
  {
    key: 'profit-loss',
    title: 'Profit and loss',
    description: 'Revenue, cost of sales and expenses for a period, down to net profit.',
    advanced: false,
    sales: false,
  },
  {
    key: 'balance-sheet',
    title: 'Balance sheet',
    description: "What the business owns and owes, and the owner's equity, on a date.",
    advanced: false,
    sales: false,
  },
  {
    key: 'cash-flow',
    title: 'Cash flow',
    description: 'Money in and out of cash, bank and e-wallet accounts, by cause (direct method).',
    advanced: true,
    sales: false,
  },
  {
    key: 'branch-profitability',
    title: 'Branch profitability',
    description: 'Revenue, gross margin and net profit per branch, with overheads unassigned or spread.',
    advanced: true,
    sales: false,
  },
  {
    key: 'sales-summary',
    title: 'Sales summary',
    description: 'POS sales by day, month, branch, category or product, with voids and payments.',
    advanced: false,
    sales: true,
  },
  {
    key: 'vat-summary',
    title: 'VAT summary',
    description: 'Output and input VAT by month, reconciled with the VAT accounts in the books.',
    advanced: false,
    sales: false,
  },
];

export function reportInfo(key: ReportKey): ReportInfo {
  return REPORTS.find((r) => r.key === key)!;
}

export const COMPARE_LABELS: Record<ReportCompare, string> = {
  none: 'No comparison',
  previous: 'Previous period',
  last_year: 'Same period last year',
};

const COLUMN_LABELS: Record<ReportColumn['key'], string> = {
  current: 'This period',
  previous: 'Previous period',
  last_year: 'Last year',
};

/** A statement column's heading and its dates (a balance sheet column has a date only). */
export function columnHeading(c: ReportColumn, asOf = false): { label: string; sub: string } {
  const label = asOf ? (c.key === 'current' ? 'As of' : COLUMN_LABELS[c.key]) : COLUMN_LABELS[c.key];
  const sub = c.from ? `${formatDate(c.from)} – ${formatDate(c.to)}` : formatDate(c.to);
  return { label, sub };
}

/** Statement amounts: negatives in parentheses, zero as a dash. */
export function formatStatement(n: number, currency: string, zero = '–'): string {
  if (n === 0) return zero;
  const text = formatMoney(Math.abs(n), currency);
  return n < 0 ? `(${text})` : text;
}

// Periods -----------------------------------------------------------------------------------------

const iso = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

export const PERIOD_PRESETS = ['this_month', 'last_month', 'this_quarter', 'this_year', 'last_year'] as const;
export type PeriodPreset = (typeof PERIOD_PRESETS)[number];

export const PRESET_LABELS: Record<PeriodPreset, string> = {
  this_month: 'This month',
  last_month: 'Last month',
  this_quarter: 'This quarter',
  this_year: 'This year',
  last_year: 'Last year',
};

/** A preset's dates in the browser's time zone; current periods run to today. */
export function presetRange(preset: PeriodPreset, now = new Date()): { from: string; to: string } {
  const y = now.getFullYear();
  const m = now.getMonth();
  const today = todayIso();
  switch (preset) {
    case 'this_month':
      return { from: iso(new Date(y, m, 1)), to: today };
    case 'last_month':
      return { from: iso(new Date(y, m - 1, 1)), to: iso(new Date(y, m, 0)) };
    case 'this_quarter':
      return { from: iso(new Date(y, m - (m % 3), 1)), to: today };
    case 'this_year':
      return { from: iso(new Date(y, 0, 1)), to: today };
    case 'last_year':
      return { from: iso(new Date(y - 1, 0, 1)), to: iso(new Date(y - 1, 11, 31)) };
  }
}

/** The preset whose dates match, if any. */
export function matchingPreset(from: string, to: string): PeriodPreset | '' {
  return (
    PERIOD_PRESETS.find((p) => {
      const r = presetRange(p);
      return r.from === from && r.to === to;
    }) ?? ''
  );
}

export function periodText(from: string, to: string): string {
  return `${formatDate(from)} to ${formatDate(to)}`;
}

/** Plain words for the errors a report can return. */
export function reportErrorMessage(e: unknown): string {
  if (e instanceof ApiError) {
    if (e.code === 'feature_not_in_plan')
      return "This report, or the comparison chosen, is not in this business's plan. Advanced reports and comparisons are in the Professional plan and up.";
    if (e.code === 'forbidden') return 'Your role does not include this report.';
    return e.message;
  }
  return 'Something went wrong.';
}

/** Fetches a report; the query values left undefined are not sent. */
export function useReport<T>(key: ReportKey, query: Record<string, string | undefined>, enabled: boolean) {
  const tenantId = useAuth().tenant?.tenant.id;
  return useQuery({
    queryKey: ['finance-report', key, tenantId, query],
    queryFn: () => api<T>(`/finance/reports/${key}`, { query }),
    enabled,
  });
}
