import { z } from 'zod';
import { uuid } from './common.js';
import { accountSubtype } from './finance.js';
import { isoDate } from './inventory.js';

/**
 * Finance reports (Milestone 5c, ADR-026). Every report is read-only and computed from the books
 * (journal lines) or, for the sales and VAT summaries, from the POS documents. Amounts are integer
 * minor units in the tenant's currency. Basic reports need the `reports.basic` plan feature;
 * cash flow, branch profitability and comparison columns need `reports.advanced`.
 */

/** Extra columns beside the period: the period just before it, or the same period a year earlier. */
export const REPORT_COMPARISONS = ['none', 'previous', 'last_year'] as const;
export const reportCompare = z.enum(REPORT_COMPARISONS);
export type ReportCompare = z.infer<typeof reportCompare>;

/** One column of a statement: a period (P&L, cash flow) or a date (balance sheet: from is null). */
export const reportColumn = z.object({
  key: z.enum(['current', 'previous', 'last_year']),
  from: isoDate.nullable(),
  to: isoDate,
});
export type ReportColumn = z.infer<typeof reportColumn>;

/** An account's amounts, one per column, in the statement's direction (see each report). */
export const statementRow = z.object({
  accountId: uuid,
  code: z.string(),
  name: z.string(),
  subtype: accountSubtype,
  amounts: z.array(z.number().int()),
});
export type StatementRow = z.infer<typeof statementRow>;

export const statementSection = z.object({
  key: z.string(),
  label: z.string(),
  rows: z.array(statementRow),
  total: z.array(z.number().int()),
});
export type StatementSection = z.infer<typeof statementSection>;

const period = {
  from: isoDate,
  to: isoDate,
};

// Profit and loss ---------------------------------------------------------------------------------

export const profitLossQuery = z.object({
  ...period,
  branchId: uuid.optional(),
  compare: reportCompare.default('none'),
});
/**
 * Revenue and other income are shown as credit minus debit (sales returns are negative revenue);
 * cost of sales and expenses as debit minus credit. Accounts with nothing in any column are left out.
 */
export const profitLoss = z.object({
  branchId: uuid.nullable(),
  columns: z.array(reportColumn),
  /** revenue, cogs, operating_expense, other_income, other_expense, in that order. */
  sections: z.array(statementSection),
  grossProfit: z.array(z.number().int()),
  operatingProfit: z.array(z.number().int()),
  netProfit: z.array(z.number().int()),
});
export type ProfitLoss = z.infer<typeof profitLoss>;

// Balance sheet -----------------------------------------------------------------------------------

export const balanceSheetQuery = z.object({
  asOf: isoDate,
  compare: reportCompare.default('none'),
});
/**
 * Assets as debit minus credit; liabilities and equity as credit minus debit. Profit since the start
 * of the fiscal year is the "Profit for the year" line; profit from earlier years is added to the
 * retained earnings row (the books have no closing entries).
 */
export const balanceSheet = z.object({
  columns: z.array(reportColumn),
  fiscalYearStart: z.array(isoDate),
  /** Assets: cash, receivable, inventory, other_current_asset, fixed_asset, other_asset. */
  assets: z.array(statementSection),
  /** Liabilities: current_liability, long_term_liability. */
  liabilities: z.array(statementSection),
  equity: statementSection,
  profitForYear: z.array(z.number().int()),
  totalAssets: z.array(z.number().int()),
  totalLiabilities: z.array(z.number().int()),
  totalEquity: z.array(z.number().int()),
  /** Assets − (liabilities + equity); zero when the books balance. */
  difference: z.array(z.number().int()),
});
export type BalanceSheet = z.infer<typeof balanceSheet>;

// Cash flow (direct method) -----------------------------------------------------------------------

export const CASH_FLOW_LINES = {
  customers: { activity: 'operating', label: 'Received from customers' },
  suppliers: { activity: 'operating', label: 'Paid to suppliers' },
  expenses: { activity: 'operating', label: 'Operating expenses paid' },
  taxes: { activity: 'operating', label: 'Taxes paid' },
  other_operating: { activity: 'operating', label: 'Other operating' },
  fixed_assets: { activity: 'investing', label: 'Property and equipment' },
  other_assets: { activity: 'investing', label: 'Other investments' },
  loans: { activity: 'financing', label: 'Loans' },
  equity: { activity: 'financing', label: "Owner's capital and drawings" },
} as const;
export type CashFlowLine = keyof typeof CASH_FLOW_LINES;
export const CASH_FLOW_ACTIVITIES = ['operating', 'investing', 'financing'] as const;

export const cashFlowQuery = z.object({
  ...period,
  compare: reportCompare.default('none'),
});
/**
 * Money in (positive) and out (negative) of the cash, bank and e-wallet accounts, by cause. Moves
 * between those accounts cancel out. closing = opening + netChange in every column.
 */
export const cashFlow = z.object({
  columns: z.array(reportColumn),
  activities: z.array(
    z.object({
      key: z.enum(CASH_FLOW_ACTIVITIES),
      label: z.string(),
      lines: z.array(z.object({ key: z.string(), label: z.string(), amounts: z.array(z.number().int()) })),
      total: z.array(z.number().int()),
    }),
  ),
  opening: z.array(z.number().int()),
  netChange: z.array(z.number().int()),
  closing: z.array(z.number().int()),
  /** Closing balance per cash account (current column only). */
  accounts: z.array(
    z.object({ accountId: uuid, code: z.string(), name: z.string(), closing: z.number().int() }),
  ),
});
export type CashFlow = z.infer<typeof cashFlow>;

// Branch profitability ----------------------------------------------------------------------------

export const branchProfitabilityQuery = z.object({
  ...period,
  /** Spread what has no branch over the branches by their share of revenue. */
  allocate: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),
});
/** One column per branch with activity, then "Unassigned" (branch null), then the total. */
export const branchProfitability = z.object({
  from: isoDate,
  to: isoDate,
  allocated: z.boolean(),
  columns: z.array(z.object({ branchId: uuid.nullable(), name: z.string() })),
  revenue: z.array(z.number().int()),
  costOfSales: z.array(z.number().int()),
  grossProfit: z.array(z.number().int()),
  /** Gross profit ÷ revenue in basis points; null without revenue. */
  grossMarginBp: z.array(z.number().int().nullable()),
  operatingExpenses: z.array(z.number().int()),
  otherIncome: z.array(z.number().int()),
  otherExpenses: z.array(z.number().int()),
  /** Net of what has no branch, spread by revenue share (zeros unless allocated). */
  allocatedOverheads: z.array(z.number().int()),
  netProfit: z.array(z.number().int()),
});
export type BranchProfitability = z.infer<typeof branchProfitability>;

// Sales summary -----------------------------------------------------------------------------------

export const SALES_GROUPINGS = ['day', 'month', 'branch', 'category', 'product'] as const;
export const salesGrouping = z.enum(SALES_GROUPINGS);

export const salesSummaryQuery = z.object({
  ...period,
  branchId: uuid.optional(),
  groupBy: salesGrouping.default('day'),
});
const salesFigures = {
  /** Completed sales (by day, month or branch); sale lines (by category or product). */
  transactions: z.number().int(),
  /** Quantity sold less returned (by category or product; 0 otherwise). */
  quantity: z.number(),
  grossSales: z.number().int(),
  /** Promotions, manual and senior/PWD discounts. */
  discounts: z.number().int(),
  vatExemption: z.number().int(),
  returns: z.number().int(),
  /** grossSales − discounts − vatExemption − returns, VAT included. */
  netSales: z.number().int(),
  vat: z.number().int(),
};
/**
 * From the POS: completed sales on their business date, returns on theirs. Voided sales are left
 * out. The figures match the X and Z readings for the same days.
 */
export const salesSummary = z.object({
  from: isoDate,
  to: isoDate,
  branchId: uuid.nullable(),
  groupBy: salesGrouping,
  rows: z.array(z.object({ key: z.string().nullable(), label: z.string(), ...salesFigures })),
  totals: z.object(salesFigures),
  voids: z.object({ count: z.number().int(), total: z.number().int() }),
  /** Collected less refunded, per tender. */
  payments: z.array(
    z.object({
      method: z.string(),
      collected: z.number().int(),
      refunded: z.number().int(),
      net: z.number().int(),
    }),
  ),
});
export type SalesSummary = z.infer<typeof salesSummary>;

// VAT summary -------------------------------------------------------------------------------------

export const vatSummaryQuery = z.object(period);
const vatFigures = {
  /** Sales less returns, without VAT. */
  vatableSales: z.number().int(),
  vatExemptSales: z.number().int(),
  zeroRatedSales: z.number().int(),
  outputVat: z.number().int(),
  /** Supplier invoices recorded (not void), by invoice date. */
  purchasesVat: z.number().int(),
  /** Expenses not voided, by expense date. */
  expensesVat: z.number().int(),
  inputVat: z.number().int(),
  /** outputVat − inputVat; negative is excess input VAT. */
  netVat: z.number().int(),
};
/** Per calendar month in the period, for the whole business (one TIN). */
export const vatSummary = z.object({
  from: isoDate,
  to: isoDate,
  months: z.array(z.object({ month: z.string().regex(/^\d{4}-\d{2}$/), ...vatFigures })),
  totals: z.object(vatFigures),
  /** Movement on the output and input VAT accounts in the period, to reconcile with the books. */
  ledger: z.object({ outputVat: z.number().int(), inputVat: z.number().int() }),
});
export type VatSummary = z.infer<typeof vatSummary>;
