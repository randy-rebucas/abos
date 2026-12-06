import { z } from 'zod';
import { minorAmount } from './billing.js';
import { isoDateTime, uuid } from './common.js';
import { isoDate } from './inventory.js';

/**
 * Finance: the books (spec §3.11, Milestone 5b; ADR-025). Accrual accounting with a chart of
 * accounts per tenant, seeded from a Philippine SME template and editable. Business documents
 * (sales, returns, receipts, payments, stock documents) post their journal entries in the same
 * transaction through one database function; journal entries and lines are insert-only and a
 * correction is a reversing entry. Money is integer minor units of the tenant's base currency.
 *
 * Plan feature: `finance` (every plan). Journals are kept for every tenant; the feature switches
 * the finance screens and routes.
 */

const text = (max: number) => z.string().trim().min(1).max(max);
const optionalText = (max: number) => z.string().trim().max(max).nullable().default(null);
const patchText = (max: number) => z.string().trim().max(max).nullable();
const positive = minorAmount.refine((v) => v > 0, 'Must be more than zero');

// Chart of accounts -------------------------------------------------------------------------------

export const ACCOUNT_TYPES = ['asset', 'liability', 'equity', 'revenue', 'expense'] as const;
export const accountType = z.enum(ACCOUNT_TYPES);
export type AccountType = z.infer<typeof accountType>;

/**
 * Report groups. `cash` accounts (cash on hand, bank, e-wallets) are the ones money is paid from
 * and into; the reports (Milestone 5c) group the balance sheet, P&L and cash flow by subtype.
 */
export const ACCOUNT_SUBTYPES = {
  cash: { type: 'asset', label: 'Cash and cash equivalents' },
  receivable: { type: 'asset', label: 'Receivables' },
  inventory: { type: 'asset', label: 'Inventory' },
  other_current_asset: { type: 'asset', label: 'Other current assets' },
  fixed_asset: { type: 'asset', label: 'Property and equipment' },
  other_asset: { type: 'asset', label: 'Other assets' },
  current_liability: { type: 'liability', label: 'Current liabilities' },
  long_term_liability: { type: 'liability', label: 'Long-term liabilities' },
  equity: { type: 'equity', label: 'Equity' },
  revenue: { type: 'revenue', label: 'Revenue' },
  other_income: { type: 'revenue', label: 'Other income' },
  cogs: { type: 'expense', label: 'Cost of sales' },
  operating_expense: { type: 'expense', label: 'Operating expenses' },
  other_expense: { type: 'expense', label: 'Other expenses' },
} as const satisfies Record<string, { type: AccountType; label: string }>;
export type AccountSubtype = keyof typeof ACCOUNT_SUBTYPES;
export const accountSubtype = z.enum(Object.keys(ACCOUNT_SUBTYPES) as [AccountSubtype]);

/** Debit-normal types; the others are credit-normal. */
export const DEBIT_NORMAL: readonly AccountType[] = ['asset', 'expense'];

/**
 * Accounts the automatic postings use, found by key. They are seeded with every tenant, can be
 * renamed and renumbered, and are never archived.
 */
export const SYSTEM_ACCOUNT_KEYS = [
  'cash_on_hand',
  'cash_in_bank',
  'ewallets',
  'card_receivables',
  'accounts_receivable',
  'inventory',
  'inventory_in_transit',
  'input_vat',
  'accounts_payable',
  'goods_received_not_invoiced',
  'accrued_landed_costs',
  'bills_payable',
  'output_vat',
  'loyalty_liability',
  'opening_balance_equity',
  'retained_earnings',
  'sales',
  'sales_returns',
  'other_income',
  'loyalty_expired',
  'inventory_gains',
  'cost_of_sales',
  'purchase_price_variance',
  'inventory_losses',
  'samples_internal_use',
  'loyalty_cost',
  'bad_debts',
  'cash_short_over',
  'livestock_inventory',
  'livestock_mortality_loss',
  'livestock_write_down',
  'breeding_wip',
  'breeding_loss',
  'online_receivables',
] as const;
export type SystemAccountKey = (typeof SYSTEM_ACCOUNT_KEYS)[number];

/** Where each POS tender and collection method lands. Points and account are not money in. */
export const METHOD_ACCOUNTS = {
  cash: 'cash_on_hand',
  card: 'card_receivables',
  gcash: 'ewallets',
  maya: 'ewallets',
  qrph: 'ewallets',
  bank_transfer: 'cash_in_bank',
  check: 'cash_in_bank',
  other: 'cash_on_hand',
  points: 'loyalty_liability',
  account: 'accounts_receivable',
  /** Paid through the shop's gateway (PayMongo) until it pays out to the bank (ADR-039). */
  online: 'online_receivables',
} as const satisfies Record<string, SystemAccountKey>;

export const accountStatus = z.enum(['active', 'archived']);
export const accountCode = z
  .string()
  .trim()
  .regex(/^[0-9A-Za-z][0-9A-Za-z.-]{0,19}$/, 'Use letters, digits, dots or dashes (up to 20)');

export const glAccount = z.object({
  id: uuid,
  code: z.string(),
  name: z.string(),
  type: accountType,
  subtype: accountSubtype,
  systemKey: z.string().nullable(),
  description: z.string().nullable(),
  status: accountStatus,
  /** Balance today in the account's normal direction (debit for assets and expenses). */
  balance: z.number().int(),
  /** Whether lines were ever posted to it (then its type cannot change). */
  used: z.boolean(),
  createdAt: isoDateTime,
  updatedAt: isoDateTime,
});
export type GlAccount = z.infer<typeof glAccount>;

export const glAccountQuery = z.object({
  status: accountStatus.optional(),
  type: accountType.optional(),
  subtype: accountSubtype.optional(),
});

export const createGlAccountRequest = z.object({
  code: accountCode,
  name: text(120),
  subtype: accountSubtype,
  description: optionalText(500),
});
export const updateGlAccountRequest = z
  .object({
    code: accountCode,
    name: text(120),
    subtype: accountSubtype,
    description: patchText(500),
    status: accountStatus,
  })
  .partial();

// Journal entries ---------------------------------------------------------------------------------

export const JOURNAL_SOURCE_TYPES = [
  'manual',
  'sale',
  'sale_return',
  'cash_session',
  'pos_exception',
  'customer_payment',
  'customer_account_entry',
  'loyalty_transaction',
  'stock_adjustment',
  'stock_count',
  'stock_transfer',
  'goods_receipt',
  'purchase_return',
  'supplier_invoice',
  'supplier_payment',
  'expense',
  'livestock_batch',
  'livestock_mortality',
  'livestock_write_down',
  'treatment_dose',
  'fry_feeding',
  'fry_cost',
  'fry_release',
  'fry_batch',
  'service_material',
] as const;
export const journalSourceType = z.enum(JOURNAL_SOURCE_TYPES);
export type JournalSourceType = z.infer<typeof journalSourceType>;

export const journalLine = z.object({
  id: uuid,
  accountId: uuid,
  accountCode: z.string(),
  accountName: z.string(),
  branchId: uuid.nullable(),
  branchName: z.string().nullable(),
  debit: z.number().int(),
  credit: z.number().int(),
  memo: z.string().nullable(),
  customerId: uuid.nullable(),
  supplierId: uuid.nullable(),
});
export type JournalLine = z.infer<typeof journalLine>;

export const journalEntry = z.object({
  id: uuid,
  number: z.string(),
  entryDate: isoDate,
  /** Set when the document's own date was in a locked month: the entry moved to the first open day. */
  originalDate: isoDate.nullable(),
  sourceType: journalSourceType,
  sourceId: uuid.nullable(),
  /** What happened to the source: post, void, dispatch, receive, pay, close, resolve, reverse. */
  sourceEvent: z.string(),
  /** The source document's number, e.g. the invoice or EXP number, when it has one. */
  sourceNumber: z.string().nullable(),
  memo: z.string().nullable(),
  reversesEntryId: uuid.nullable(),
  reversedByEntryId: uuid.nullable(),
  total: z.number().int(),
  lines: z.array(journalLine),
  createdAt: isoDateTime,
  createdByName: z.string().nullable(),
});
export type JournalEntry = z.infer<typeof journalEntry>;

export const journalQuery = z.object({
  from: isoDate.optional(),
  to: isoDate.optional(),
  sourceType: journalSourceType.optional(),
  sourceId: uuid.optional(),
  accountId: uuid.optional(),
  branchId: uuid.optional(),
  q: z.string().trim().max(40).optional(),
  cursor: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

const journalLineInput = z
  .object({
    accountId: uuid,
    debit: minorAmount.default(0),
    credit: minorAmount.default(0),
    branchId: uuid.nullable().default(null),
    memo: optionalText(200),
  })
  .refine((l) => l.debit > 0 !== l.credit > 0, {
    message: 'A line has either a debit or a credit',
    path: ['debit'],
  });

/** POST /journals (journals.post, Idempotency-Key): a manual entry in an open month. */
export const manualJournalRequest = z
  .object({
    entryDate: isoDate,
    memo: text(300),
    lines: z.array(journalLineInput).min(2).max(200),
  })
  .refine((v) => sum(v.lines, 'debit') === sum(v.lines, 'credit'), {
    message: 'Debits and credits must be equal',
    path: ['lines'],
  });

function sum(lines: { debit: number; credit: number }[], k: 'debit' | 'credit') {
  return lines.reduce((a, l) => a + l[k], 0);
}

/** POST /journals/:id/reverse (journals.post): a manual entry reversed on a date in an open month. */
export const reverseJournalRequest = z.object({
  entryDate: isoDate.nullable().default(null),
  memo: text(300),
});

// Ledgers and trial balance -----------------------------------------------------------------------

export const trialBalanceQuery = z.object({
  from: isoDate.optional(),
  to: isoDate.optional(),
  branchId: uuid.optional(),
});
export const trialBalanceRow = z.object({
  accountId: uuid,
  code: z.string(),
  name: z.string(),
  type: accountType,
  subtype: accountSubtype,
  /** Debit-positive balance before `from`. */
  opening: z.number().int(),
  debit: z.number().int(),
  credit: z.number().int(),
  /** Debit-positive balance at the end of `to`. */
  closing: z.number().int(),
});
export const trialBalance = z.object({
  from: isoDate.nullable(),
  to: isoDate,
  branchId: uuid.nullable(),
  rows: z.array(trialBalanceRow),
  totals: z.object({
    opening: z.number().int(),
    debit: z.number().int(),
    credit: z.number().int(),
    closing: z.number().int(),
  }),
});
export type TrialBalance = z.infer<typeof trialBalance>;

export const accountLedgerQuery = z.object({
  from: isoDate.optional(),
  to: isoDate.optional(),
  branchId: uuid.optional(),
});
export const accountLedger = z.object({
  account: glAccount,
  from: isoDate.nullable(),
  to: isoDate,
  /** Balances in the account's normal direction. */
  opening: z.number().int(),
  closing: z.number().int(),
  lines: z.array(
    z.object({
      entryId: uuid,
      number: z.string(),
      entryDate: isoDate,
      sourceType: journalSourceType,
      sourceId: uuid.nullable(),
      sourceNumber: z.string().nullable(),
      memo: z.string().nullable(),
      branchName: z.string().nullable(),
      debit: z.number().int(),
      credit: z.number().int(),
      balance: z.number().int(),
    }),
  ),
  /** True when more than 1,000 lines fall in the period and only the first 1,000 are listed. */
  truncated: z.boolean(),
});
export type AccountLedger = z.infer<typeof accountLedger>;

// Settings and the month lock ---------------------------------------------------------------------

export const financeSettings = z.object({
  /** The last day of the last locked month; nothing is posted on or before it. */
  lockedThrough: isoDate.nullable(),
  fiscalYearStartMonth: z.number().int().min(1).max(12),
  updatedAt: isoDateTime.nullable(),
});
export type FinanceSettings = z.infer<typeof financeSettings>;
export const updateFinanceSettingsRequest = z.object({
  fiscalYearStartMonth: z.number().int().min(1).max(12),
});
/** PUT /finance/lock (periods.lock): lock through a month end, or move the lock back (null: none). */
export const lockPeriodRequest = z.object({
  lockedThrough: isoDate.nullable(),
  reason: optionalText(300),
});

// Expenses ----------------------------------------------------------------------------------------

export const expenseCategory = z.object({
  id: uuid,
  name: z.string(),
  accountId: uuid,
  accountCode: z.string(),
  accountName: z.string(),
  status: accountStatus,
});
export type ExpenseCategory = z.infer<typeof expenseCategory>;
export const createExpenseCategoryRequest = z.object({ name: text(80), accountId: uuid });
export const updateExpenseCategoryRequest = z
  .object({ name: text(80), accountId: uuid, status: accountStatus })
  .partial();

export const EXPENSE_STATUSES = ['unpaid', 'paid', 'voided'] as const;
export const expenseStatus = z.enum(EXPENSE_STATUSES);

export const expense = z.object({
  id: uuid,
  number: z.string(),
  expenseDate: isoDate,
  branchId: uuid.nullable(),
  branchName: z.string().nullable(),
  categoryId: uuid,
  categoryName: z.string(),
  accountId: uuid,
  accountName: z.string(),
  supplierId: uuid.nullable(),
  supplierName: z.string().nullable(),
  payee: z.string().nullable(),
  description: z.string(),
  /** The OR or invoice number on the receipt. */
  reference: z.string().nullable(),
  /** What was paid or is owed, VAT included. */
  amount: z.number().int(),
  /** Input VAT inside the amount. */
  vatAmount: z.number().int(),
  status: expenseStatus,
  dueDate: isoDate.nullable(),
  paidOn: isoDate.nullable(),
  paidFromAccountId: uuid.nullable(),
  paidFromAccountName: z.string().nullable(),
  receiptUrl: z.string().nullable(),
  voidReason: z.string().nullable(),
  voidedAt: isoDateTime.nullable(),
  createdAt: isoDateTime,
  createdByName: z.string().nullable(),
});
export type Expense = z.infer<typeof expense>;

/**
 * POST /expenses (expenses.manage, Idempotency-Key). With `paidFromAccountId` the expense is paid
 * now from that cash, bank or e-wallet account; without it, it is a bill to pay later.
 */
export const createExpenseRequest = z
  .object({
    expenseDate: isoDate,
    branchId: uuid.nullable().default(null),
    categoryId: uuid,
    supplierId: uuid.nullable().default(null),
    payee: optionalText(120),
    description: text(300),
    reference: optionalText(60),
    amount: positive,
    vatAmount: minorAmount.default(0),
    paidFromAccountId: uuid.nullable().default(null),
    dueDate: isoDate.nullable().default(null),
  })
  .refine((v) => v.vatAmount < v.amount, { path: ['vatAmount'], message: 'VAT must be less than the amount' })
  .refine((v) => v.paidFromAccountId === null || v.dueDate === null, {
    path: ['dueDate'],
    message: 'A paid expense has no due date',
  })
  .refine((v) => v.dueDate === null || v.dueDate >= v.expenseDate, {
    path: ['dueDate'],
    message: 'The due date is before the expense date',
  });

export const payExpenseRequest = z.object({
  paidFromAccountId: uuid,
  paidOn: isoDate.nullable().default(null),
});
export const voidExpenseRequest = z.object({ reason: text(300) });

export const expenseQuery = z.object({
  from: isoDate.optional(),
  to: isoDate.optional(),
  branchId: uuid.optional(),
  categoryId: uuid.optional(),
  supplierId: uuid.optional(),
  status: expenseStatus.optional(),
  q: z.string().trim().max(100).optional(),
  cursor: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

export const EXPENSE_RECEIPT_TYPES = ['image/jpeg', 'image/png', 'image/webp'] as const;
export const EXPENSE_RECEIPT_MAX_BYTES = 5 * 1024 * 1024;

// Payables ----------------------------------------------------------------------------------------

export const SUPPLIER_PAYMENT_METHODS = ['cash', 'bank_transfer', 'check', 'gcash', 'maya', 'other'] as const;
export const supplierPaymentMethod = z.enum(SUPPLIER_PAYMENT_METHODS);

export const supplierPayment = z.object({
  id: uuid,
  number: z.string(),
  supplierId: uuid,
  supplierName: z.string(),
  paidOn: isoDate,
  method: supplierPaymentMethod,
  paidFromAccountId: uuid.nullable(),
  paidFromAccountName: z.string().nullable(),
  reference: z.string().nullable(),
  /** Money paid out. */
  amount: z.number().int(),
  /** Supplier credits (from purchase returns) used in this payment. */
  creditsUsed: z.number().int(),
  note: z.string().nullable(),
  status: z.enum(['posted', 'voided']),
  allocations: z.array(z.object({ invoiceId: uuid, invoiceNumber: z.string(), amount: z.number().int() })),
  credits: z.array(z.object({ returnId: uuid, returnNumber: z.string(), amount: z.number().int() })),
  voidedAt: isoDateTime.nullable(),
  voidReason: z.string().nullable(),
  createdAt: isoDateTime,
  createdByName: z.string().nullable(),
});
export type SupplierPayment = z.infer<typeof supplierPayment>;

/**
 * POST /supplier-payments (payables.pay, Idempotency-Key). Money paid plus credits used must equal
 * what is allocated to invoices; without allocations the oldest invoices due are paid first.
 * A payment may use credits only (amount 0) to settle invoices against a return.
 */
export const supplierPaymentRequest = z
  .object({
    supplierId: uuid,
    amount: minorAmount,
    method: supplierPaymentMethod.default('bank_transfer'),
    paidFromAccountId: uuid.nullable().default(null),
    reference: optionalText(80),
    paidOn: isoDate.nullable().default(null),
    note: optionalText(500),
    allocations: z
      .array(z.object({ invoiceId: uuid, amount: positive }))
      .max(500)
      .nullable()
      .default(null),
    credits: z
      .array(z.object({ returnId: uuid, amount: positive }))
      .max(100)
      .default([]),
  })
  .refine((v) => v.amount > 0 || v.credits.length > 0, {
    path: ['amount'],
    message: 'Pay an amount or use a credit',
  })
  .refine((v) => v.amount === 0 || v.paidFromAccountId !== null, {
    path: ['paidFromAccountId'],
    message: 'Choose the account the money is paid from',
  });
export const voidSupplierPaymentRequest = z.object({ reason: text(300) });

export const supplierPaymentQuery = z.object({
  supplierId: uuid.optional(),
  status: z.enum(['posted', 'voided']).optional(),
  from: isoDate.optional(),
  to: isoDate.optional(),
  cursor: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

const payablesAging = z.object({
  current: z.number().int(),
  d1_30: z.number().int(),
  d31_60: z.number().int(),
  d61_90: z.number().int(),
  over_90: z.number().int(),
  total: z.number().int(),
});

export const openPayable = z.object({
  invoiceId: uuid,
  number: z.string(),
  invoiceDate: isoDate,
  dueDate: isoDate,
  total: z.number().int(),
  open: z.number().int(),
  daysOverdue: z.number().int(),
});
export type OpenPayable = z.infer<typeof openPayable>;

export const supplierCredit = z.object({
  returnId: uuid,
  number: z.string(),
  createdAt: isoDateTime,
  amount: z.number().int(),
  open: z.number().int(),
});
export type SupplierCredit = z.infer<typeof supplierCredit>;

/** GET /suppliers/:id/payables: what is owed to one supplier. */
export const supplierPayables = z.object({
  supplierId: uuid,
  asOf: isoDate,
  aging: payablesAging,
  openInvoices: z.array(openPayable),
  credits: z.array(supplierCredit),
  /** Open invoices less open credits. */
  balance: z.number().int(),
});
export type SupplierPayables = z.infer<typeof supplierPayables>;

export const payablesAgingQuery = z.object({ asOf: isoDate.optional() });
/** GET /payables/aging: suppliers with open invoices or credits, and unpaid expense bills. */
export const payablesAgingReport = z.object({
  asOf: isoDate,
  totals: payablesAging,
  suppliers: z.array(
    payablesAging.extend({ supplierId: uuid, code: z.string(), name: z.string(), credits: z.number().int() }),
  ),
  bills: z.object({
    aging: payablesAging,
    items: z.array(
      z.object({
        expenseId: uuid,
        number: z.string(),
        payee: z.string().nullable(),
        supplierName: z.string().nullable(),
        dueDate: isoDate.nullable(),
        amount: z.number().int(),
        daysOverdue: z.number().int(),
      }),
    ),
  }),
});
export type PayablesAgingReport = z.infer<typeof payablesAgingReport>;
