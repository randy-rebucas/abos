import { z } from 'zod';
import { type CitedStatement, citedStatement, modelCitedStatement, validCitations } from './assistants.js';
import { uuid } from './common.js';
import type { Feature } from './entitlements.js';
import type { Permission } from './permissions.js';

/**
 * The business assistant (Milestone 9b; spec §4.6; ai-and-safety §3; ADR-035).
 *
 * A controlled analytics layer, never free-form SQL: the model first chooses among the fixed,
 * read-only tools below (only those the person's permissions and plan allow), the API runs them under
 * the person's row-level security, and the model then words an answer from their results. What people
 * see is decided by the pure code here: each statement must cite a result (T1, T2, ...), and every
 * figure in it must appear in the results it cites, so a number the model made up is never shown.
 * The result tables themselves come from the queries, not from the model.
 */

export const businessTool = z.enum([
  'species_profitability',
  'batch_mortality',
  'restock_candidates',
  'supplier_prices',
  'receivables_aging',
  'cash_after_expenses',
]);
export type BusinessTool = z.infer<typeof businessTool>;

interface ToolDef {
  name: string;
  /** For the model: what the tool answers and which parameters it reads. */
  description: string;
  /** Any one of these permissions lets the person use the tool. */
  permissions: readonly Permission[];
  /** Every one of these plan features is needed. */
  features: readonly Feature[];
  /** Parameters the tool reads (the rest are ignored). */
  params: readonly ('period' | 'branch' | 'product')[];
  /** The web page with the full report. */
  href: string;
}

export const BUSINESS_TOOLS: Record<BusinessTool, ToolDef> = {
  species_profitability: {
    name: 'Most profitable species',
    description:
      'Livestock sold in a period by species listing: heads sold, sales without VAT, cost of the animals sold and gross profit, highest gross profit first. Reads from, to and branchId.',
    permissions: ['finance.read'],
    features: ['reports.basic', 'livestock.basic'],
    params: ['period', 'branch'],
    href: '/finance/reports/sales-summary',
  },
  batch_mortality: {
    name: 'Batches by mortality',
    description:
      'Livestock batches with deaths recorded in a period: heads received, deaths in the period, deaths as a share of heads received, and the value lost, highest rate first. Reads from, to and branchId.',
    permissions: ['livestock.read'],
    features: ['livestock.basic'],
    params: ['period', 'branch'],
    href: '/livestock/mortality',
  },
  restock_candidates: {
    name: 'Products to restock',
    description:
      'Products at or below their reorder level now, per stock location: on hand, reorder level, suggested quantity and the preferred supplier with its cost. Reads branchId and product (a name or SKU filter).',
    permissions: ['inventory.read'],
    features: ['inventory'],
    params: ['branch', 'product'],
    href: '/inventory/reorder',
  },
  supplier_prices: {
    name: 'Supplier purchase prices',
    description:
      "What each supplier charged per unit for the same products on posted goods receipts in a period (average and latest), and the supplier's listed cost, cheapest first per product. Reads from, to and product (a name or SKU filter).",
    permissions: ['procurement.read'],
    features: ['procurement'],
    params: ['period', 'product'],
    href: '/suppliers',
  },
  receivables_aging: {
    name: 'Outstanding customer payments',
    description:
      'What customers owe on account now, by days past due (current, 1–30, 31–60, 61–90, over 90), with the customers who owe most. Reads no parameters.',
    permissions: ['customers.read'],
    features: ['wholesale'],
    params: [],
    href: '/customers/receivables',
  },
  cash_after_expenses: {
    name: 'Money after operating expenses',
    description:
      'Two views side by side: operating profit for a period from the books (sales, cost of sales, operating expenses), and the cash position now (cash, bank and e-wallet balances less supplier invoices and unpaid expense bills due within 30 days). Reads from, to and branchId (the profit only).',
    permissions: ['finance.read'],
    features: ['reports.basic'],
    params: ['period', 'branch'],
    href: '/finance/reports/profit-loss',
  },
};

/** Tool calls per question, rows per result, and the longest period a tool reads. */
export const BUSINESS_MAX_CALLS = 3;
export const BUSINESS_MAX_ROWS = 25;
export const BUSINESS_MAX_DAYS = 3 * 366;
/** Bills and invoices due within this many days count against the cash position. */
export const CASH_DUE_DAYS = 30;

// The planning call -------------------------------------------------------------------------------

const date = z.iso.date();

export const modelBusinessPlan = z.object({
  calls: z
    .array(
      z.object({
        tool: z.string().trim().max(40),
        /** Every parameter is given; null means "the default" (this month so far, all branches, all products). */
        from: date.nullable(),
        to: date.nullable(),
        branchId: z.string().trim().max(40).nullable(),
        product: z.string().trim().max(100).nullable(),
      }),
    )
    .max(BUSINESS_MAX_CALLS),
  /** Why the question cannot be answered with the tools given, when it cannot. */
  unanswerable: z.string().trim().max(400).nullable(),
});
export type ModelBusinessPlan = z.infer<typeof modelBusinessPlan>;

export interface ToolCall {
  tool: BusinessTool;
  from: string;
  to: string;
  branchId: string | null;
  product: string | null;
}

const addDays = (d: string, k: number) => {
  const t = new Date(`${d}T00:00:00Z`);
  t.setUTCDate(t.getUTCDate() + k);
  return t.toISOString().slice(0, 10);
};

/**
 * The calls that may run (pure): known tools the person may use, a branch from the list given,
 * a period of at most three years ending no later than today (default: this month so far), and no
 * call twice. Returns the calls and how many were dropped.
 */
export function validateToolCalls(
  plan: ModelBusinessPlan,
  allowed: ReadonlySet<BusinessTool>,
  branches: ReadonlySet<string>,
  today: string,
): { calls: ToolCall[]; dropped: number } {
  const calls: ToolCall[] = [];
  let dropped = 0;
  const seen = new Set<string>();
  for (const c of plan.calls) {
    const tool = businessTool.safeParse(c.tool);
    if (!tool.success || !allowed.has(tool.data)) {
      dropped++;
      continue;
    }
    const def = BUSINESS_TOOLS[tool.data];
    let to = def.params.includes('period') && c.to ? c.to : today;
    if (to > today) to = today;
    let from = def.params.includes('period') && c.from ? c.from : `${today.slice(0, 8)}01`;
    if (from > to) from = to;
    if (Date.parse(to) - Date.parse(from) > BUSINESS_MAX_DAYS * 86_400_000)
      from = addDays(to, -BUSINESS_MAX_DAYS);
    const branchId =
      def.params.includes('branch') &&
      c.branchId &&
      uuid.safeParse(c.branchId).success &&
      branches.has(c.branchId)
        ? c.branchId
        : null;
    if (def.params.includes('branch') && c.branchId && branchId === null) {
      dropped++;
      continue;
    }
    const product = def.params.includes('product') && c.product ? c.product : null;
    const call: ToolCall = { tool: tool.data, from, to, branchId, product };
    const key = JSON.stringify(call);
    if (seen.has(key)) continue;
    seen.add(key);
    calls.push(call);
  }
  return { calls, dropped };
}

// Results -----------------------------------------------------------------------------------------

export const resultFormat = z.enum(['text', 'money', 'number', 'percent', 'date']);
export type ResultFormat = z.infer<typeof resultFormat>;

export const businessToolResult = z.object({
  /** T1, T2, ... */
  id: z.string(),
  tool: businessTool,
  title: z.string(),
  /** The parameters in words, e.g. "1–30 Nov 2026, all branches". */
  scope: z.string(),
  currency: z.string(),
  /** Headline figures. */
  facts: z.array(z.object({ label: z.string(), value: z.number().nullable(), format: resultFormat })),
  columns: z.array(z.object({ key: z.string(), label: z.string(), format: resultFormat })),
  rows: z.array(z.record(z.string(), z.union([z.string(), z.number(), z.null()]))),
  /** More rows matched than are shown. */
  truncated: z.boolean(),
  note: z.string().nullable(),
  /** The full report in web-admin. */
  href: z.string(),
});
export type BusinessToolResult = z.infer<typeof businessToolResult>;

/** A figure as it is written for the model (and as the figure check reads it back). */
export function formatFigure(v: number | string | null, format: ResultFormat, currency: string): string {
  if (v === null) return '—';
  if (typeof v === 'string') return v;
  switch (format) {
    case 'money':
      return `${currency} ${(v / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
    case 'percent':
      return `${v.toLocaleString('en-US', { maximumFractionDigits: 1 })}%`;
    case 'number':
      return v.toLocaleString('en-US', { maximumFractionDigits: 3 });
    default:
      return String(v);
  }
}

/** A result as the model reads it (pure). */
export function resultText(r: BusinessToolResult): string {
  const facts = r.facts.map((f) => `${f.label}: ${formatFigure(f.value, f.format, r.currency)}`);
  const header = r.columns.map((c) => c.label).join(' | ');
  const rows = r.rows.map((row) =>
    r.columns.map((c) => formatFigure(row[c.key] ?? null, c.format, r.currency)).join(' | '),
  );
  return [
    `${r.title} (${r.scope})`,
    ...facts,
    r.rows.length > 0 ? `${header}\n${rows.join('\n')}` : 'No rows.',
    r.truncated ? `Only the first ${r.rows.length} rows are shown.` : null,
    r.note,
  ]
    .filter(Boolean)
    .join('\n');
}

/**
 * The numbers in a text, normalised: thousands separators removed, so "PHP 12,345.60", "₱12,345.6"
 * and "12345.60" are the same figure.
 */
export function figuresIn(text: string): number[] {
  return (text.match(/\d[\d,]*(?:\.\d+)?/g) ?? [])
    .map((t) => Number(t.replace(/,/g, '')))
    .filter((n) => Number.isFinite(n));
}

/**
 * Small whole numbers (counts, ranks, months, "top 3") need not appear in a result: anything larger,
 * and every decimal, must.
 */
export const FREE_FIGURE_MAX = 12;

/** The figures in a statement that none of the cited results contain (pure). */
export function unsupportedFigures(text: string, cited: string[]): number[] {
  const known = new Set(cited.flatMap(figuresIn));
  return figuresIn(text).filter(
    (n) => !(Number.isInteger(n) && n >= 0 && n <= FREE_FIGURE_MAX) && !known.has(n),
  );
}

// The answering call ------------------------------------------------------------------------------

export const modelBusinessAnswer = z.object({
  answer: z.array(modelCitedStatement).min(1).max(8),
  /** What the question needs that the results do not show. */
  missing: z.array(z.string().trim().min(1).max(300)).max(6),
  suggestedQuestions: z.array(z.string().trim().min(1).max(200)).max(3),
});
export type ModelBusinessAnswer = z.infer<typeof modelBusinessAnswer>;

export const businessAnswer = z.object({
  kind: z.literal('business'),
  statements: z.array(citedStatement),
  /** The tool results, as the queries returned them. */
  results: z.array(businessToolResult),
  missing: z.array(z.string()),
  suggestedQuestions: z.array(z.string()),
  removed: z.object({
    /** Statements without a result to cite. */
    unsupported: z.number().int(),
    /** Statements with a figure no cited result contains. */
    figures: z.number().int(),
    /** Tool calls that were not allowed or not valid. */
    tools: z.number().int(),
  }),
  notices: z.array(z.string()),
});
export type BusinessAnswer = z.infer<typeof businessAnswer>;

export const BUSINESS_NOTICES = {
  unsupported: 'Statements that did not cite a report result were left out.',
  figures:
    'Statements with figures that are not in the report results were left out. The tables show the figures as the reports give them.',
  tools:
    'Some reports the model asked for were not run: they are not in your role or plan, or the request was not valid.',
  nothingSupported:
    'No statement could be shown from the results. The tables below are the figures as the reports give them.',
  noTools: 'This question cannot be answered from the reports the business assistant may use.',
  readOnly: 'The business assistant only reads reports. It cannot change records, prices or stock.',
} as const;

/**
 * Turns a validated answer into what people see (pure): a statement is kept only when it cites at
 * least one result (T) and every source it cites was given (T or Q1), and every figure in it, apart
 * from small whole numbers, appears in the results it cites.
 */
export function finalizeBusinessAnswer(
  output: ModelBusinessAnswer,
  results: BusinessToolResult[],
  droppedTools: number,
): BusinessAnswer {
  const removed = { unsupported: 0, figures: 0, tools: droppedTools };
  const texts = new Map(results.map((r) => [r.id, `${resultText(r)}\n${r.scope}`]));
  const allowed = new Set([...texts.keys(), 'Q1']);
  const statements: CitedStatement[] = [];
  for (const s of output.answer) {
    const ids = validCitations(s.sources, allowed);
    if (!ids || !ids.some((i) => texts.has(i))) {
      removed.unsupported++;
      continue;
    }
    if (
      unsupportedFigures(
        s.text,
        ids.flatMap((i) => (texts.has(i) ? [texts.get(i)!] : [])),
      ).length > 0
    ) {
      removed.figures++;
      continue;
    }
    statements.push({ text: s.text, sources: ids });
  }
  const notices: string[] = [];
  if (statements.length === 0) notices.push(BUSINESS_NOTICES.nothingSupported);
  if (removed.unsupported > 0) notices.push(BUSINESS_NOTICES.unsupported);
  if (removed.figures > 0) notices.push(BUSINESS_NOTICES.figures);
  if (removed.tools > 0) notices.push(BUSINESS_NOTICES.tools);
  return {
    kind: 'business',
    statements,
    results,
    missing: output.missing,
    suggestedQuestions: output.suggestedQuestions,
    removed,
    notices,
  };
}

/** The answer when no tool may run: what the assistant can answer instead (pure, no second call). */
export function unanswerableBusinessAnswer(
  reason: string | null,
  allowed: readonly BusinessTool[],
  droppedTools: number,
): BusinessAnswer {
  return {
    kind: 'business',
    statements: [],
    results: [],
    missing: [reason?.trim() || BUSINESS_NOTICES.noTools],
    suggestedQuestions: [],
    removed: { unsupported: 0, figures: 0, tools: droppedTools },
    notices: [
      BUSINESS_NOTICES.noTools,
      ...(allowed.length > 0
        ? [`It can answer: ${allowed.map((t) => BUSINESS_TOOLS[t].name.toLowerCase()).join('; ')}.`]
        : []),
      ...(droppedTools > 0 ? [BUSINESS_NOTICES.tools] : []),
    ],
  };
}

/** A text summary of an answer for the model's history (pure). */
export function businessTurnText(a: BusinessAnswer): string {
  return [
    ...a.statements.map((s) => s.text),
    ...a.results.map((r) => `[Report run: ${r.title}, ${r.scope}]`),
    ...a.missing.map((m) => `Not answered: ${m}`),
  ].join(' ');
}
