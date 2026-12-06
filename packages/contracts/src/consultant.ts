import { z } from 'zod';
import {
  type CitedStatement,
  citedStatement,
  mentionsMedication,
  modelCitedStatement,
  soundsDefinitive,
  type SourceSets,
  validCitations,
} from './assistants.js';
import { isoDateTime, uuid } from './common.js';
import { COMPATIBILITY_VERDICTS, type CompatibilityResult, compatibilityVerdict } from './compatibility.js';
import { type SpeciesGroup, waterType } from './knowledge.js';

/**
 * The aquarium consultant (Milestone 9b; spec §4.4; ai-and-safety §3; ADR-035).
 *
 * The model reads numbered sources (published knowledge K, the business's catalog products C and
 * species listings L, the question Q1) and drafts a plan. It may only put catalog entries it was
 * given on the shopping list, by their source id. Everything with a number in it is then worked out
 * by the pure code in this file, never taken from the model: unit prices, line amounts, totals by
 * section, the comparison with a stated budget, and stock status. Species the business does not list
 * cannot be suggested, items out of stock are marked rather than hidden, and the compatibility rules
 * (not the model) judge the stocking.
 */

/** Catalog entries the model sees with each question. */
export const CONSULTANT_MAX_PRODUCTS = 60;
export const CONSULTANT_MAX_LISTINGS = 40;
export const CONSULTANT_MAX_LINES = 30;

export const consultantSection = z.enum(['tank', 'equipment', 'livestock', 'plants', 'supplies']);
export type ConsultantSection = z.infer<typeof consultantSection>;
export const CONSULTANT_SECTIONS: Record<ConsultantSection, string> = {
  tank: 'Tank and stand',
  equipment: 'Equipment',
  livestock: 'Livestock',
  plants: 'Plants',
  supplies: 'Supplies',
};
const SECTION_ORDER: ConsultantSection[] = ['tank', 'equipment', 'plants', 'livestock', 'supplies'];

export const stockStatus = z.enum(['in_stock', 'short', 'out_of_stock', 'service']);
export type StockStatus = z.infer<typeof stockStatus>;
export const STOCK_STATUSES: Record<StockStatus, string> = {
  in_stock: 'In stock',
  short: 'Not enough in stock',
  out_of_stock: 'Out of stock',
  service: 'Service',
};

// What the model answers --------------------------------------------------------------------------

export const modelConsultantPlan = z.object({
  summary: z.string().trim().min(1).max(600),
  /** The aquarium planned: water type and volume. */
  tank: z.object({ waterType, volumeLiters: z.number().min(1).max(20_000).nullable() }).nullable(),
  /** The configuration: size, layout, water, cycling and the like. */
  setup: z.array(modelCitedStatement).max(8),
  /** The shopping list: catalog entries by source id (C or L). */
  lines: z
    .array(
      z.object({
        source: z.string().trim().max(10),
        quantity: z.number().int().min(1).max(999),
        section: consultantSection,
        reason: z.string().trim().min(1).max(300),
      }),
    )
    .max(CONSULTANT_MAX_LINES),
  maintenance: z.array(modelCitedStatement).max(8),
  /** The budget the person stated, in major units of the business's currency (pesos), if any. */
  statedBudget: z.number().min(0).max(100_000_000).nullable(),
  missingKnowledge: z.array(z.string().trim().min(1).max(300)).max(6),
  suggestedQuestions: z.array(z.string().trim().min(1).max(200)).max(3),
});
export type ModelConsultantPlan = z.infer<typeof modelConsultantPlan>;

// What the code knows about each catalog source ---------------------------------------------------

/** One catalog source (C: a product variant, L: a species listing) as the business has it now. */
export interface CatalogEntry {
  id: string;
  kind: 'product' | 'listing';
  variantId: string | null;
  listingId: string | null;
  /** A listing's published species, for the compatibility rules. */
  speciesId: string | null;
  sku: string;
  name: string;
  /** VAT included, integer minor units: the branch price if there is one. */
  price: number;
  /** Products: 'product' or 'service'. Listings: 'livestock'. */
  productKind: 'product' | 'service' | 'livestock';
  /** Products: on hand at the branch's stock locations; listings: saleable heads. Null for services. */
  onHand: number | null;
  group: SpeciesGroup | null;
}

// What people see ---------------------------------------------------------------------------------

export const consultantLine = z.object({
  source: z.string(),
  section: consultantSection,
  variantId: uuid.nullable(),
  listingId: uuid.nullable(),
  sku: z.string(),
  name: z.string(),
  quantity: z.number().int(),
  unitPrice: z.number().int(),
  amount: z.number().int(),
  stock: stockStatus,
  onHand: z.number().nullable(),
  reason: z.string(),
});
export type ConsultantLine = z.infer<typeof consultantLine>;

export const consultantCompatibility = z.object({
  verdict: compatibilityVerdict,
  /** Messages of the checks in conflict, then those with conditions, then the unknown ones (fixed text). */
  conflicts: z.array(z.string()),
  cautions: z.array(z.string()),
  unknown: z.array(z.string()),
});
export type ConsultantCompatibility = z.infer<typeof consultantCompatibility>;

export const consultantPlan = z.object({
  kind: z.literal('consultant'),
  summary: z.string().nullable(),
  tank: z.object({ waterType, volumeLiters: z.number().nullable() }).nullable(),
  setup: z.array(citedStatement),
  lines: z.array(consultantLine),
  currency: z.string(),
  totals: z.object({
    bySection: z.array(z.object({ section: consultantSection, amount: z.number().int() })),
    total: z.number().int(),
    /** What the lines out of stock or short add up to (all of their amount). */
    notInStock: z.number().int(),
  }),
  budget: z
    .object({
      /** In minor units. */
      stated: z.number().int(),
      /** stated − total: negative when the plan is over budget. */
      difference: z.number().int(),
    })
    .nullable(),
  /** The compatibility rules on the suggested livestock; null when there is nothing to check. */
  compatibility: consultantCompatibility.nullable(),
  maintenance: z.array(citedStatement),
  missingKnowledge: z.array(z.string()),
  suggestedQuestions: z.array(z.string()),
  removed: z.object({
    unsupported: z.number().int(),
    medication: z.number().int(),
    definitive: z.number().int(),
  }),
  notices: z.array(z.string()),
  /** When the prices were read from the catalog. */
  pricedAt: isoDateTime,
});
export type ConsultantPlan = z.infer<typeof consultantPlan>;

export const CONSULTANT_NOTICES = {
  unsupported: 'Items and statements that did not use the catalog and knowledge given were left out.',
  medication:
    'Medication and treatment products were left out. ABOS never recommends medication or doses; an aquatic veterinarian decides treatment.',
  definitive: 'Statements that sounded certain about health were left out.',
  stock: 'Some items are not in stock in the quantity planned. They are marked, not left out.',
  overBudget: 'The plan costs more than the budget given.',
  prices:
    'Prices are the catalog prices when the plan was made. The POS prices the cart again when it is loaded.',
  empty: 'No catalog items could be suggested from what the business sells. See what is missing below.',
  notRecommended:
    'The compatibility rules advise against part of this stocking: see the conflicts before selling it.',
  noLivestockKnowledge:
    'Some suggested livestock has no published species knowledge, so the compatibility rules cannot judge it.',
} as const;

/** Minor units from a stated budget in major units (2-decimal currencies such as PHP). */
export function budgetMinor(major: number): number {
  return Math.round(major * 100);
}

function stockFor(entry: CatalogEntry, quantity: number): StockStatus {
  if (entry.productKind === 'service' || entry.onHand === null) return 'service';
  if (entry.onHand >= quantity) return 'in_stock';
  return entry.onHand > 0 ? 'short' : 'out_of_stock';
}

/**
 * Turns a validated plan into what people see (pure; spec §4.4):
 *
 * - a shopping-list line is kept only when its source is a catalog entry that was given (C or L);
 *   the same entry twice is one line with the quantities added;
 * - a listing is always livestock (or plants, for aquatic plants), and a product is never livestock;
 * - products and reasons that mention medication or doses are left out;
 * - prices, amounts, totals and the budget comparison come from the catalog, not the model;
 * - setup and maintenance statements must cite a source that was given other than the question.
 */
export function finalizeConsultantPlan(
  output: ModelConsultantPlan,
  catalog: ReadonlyMap<string, CatalogEntry>,
  sources: SourceSets,
  currency: string,
  pricedAt: string,
): ConsultantPlan {
  const removed = { unsupported: 0, medication: 0, definitive: 0 };
  const allowedText = (t: string) => {
    if (mentionsMedication(t)) {
      removed.medication++;
      return false;
    }
    if (soundsDefinitive(t)) {
      removed.definitive++;
      return false;
    }
    return true;
  };
  const statements = (list: ModelConsultantPlan['setup']): CitedStatement[] =>
    list.flatMap((s) => {
      if (!allowedText(s.text)) return [];
      const ids = validCitations(s.sources, sources.all);
      if (!ids || ids.every((i) => i.startsWith('Q'))) {
        removed.unsupported++;
        return [];
      }
      return [{ text: s.text, sources: ids }];
    });

  const bySource = new Map<string, ConsultantLine>();
  for (const l of output.lines) {
    const id = l.source.trim().toUpperCase();
    const entry = catalog.get(id);
    if (!entry) {
      removed.unsupported++;
      continue;
    }
    if (mentionsMedication(entry.name) || mentionsMedication(l.reason)) {
      removed.medication++;
      continue;
    }
    const existing = bySource.get(id);
    if (existing) {
      existing.quantity = Math.min(999, existing.quantity + l.quantity);
      continue;
    }
    const section: ConsultantSection =
      entry.kind === 'listing'
        ? entry.group === 'aquatic_plant'
          ? 'plants'
          : 'livestock'
        : l.section === 'livestock'
          ? 'supplies'
          : l.section;
    bySource.set(id, {
      source: id,
      section,
      variantId: entry.variantId,
      listingId: entry.listingId,
      sku: entry.sku,
      name: entry.name,
      quantity: l.quantity,
      unitPrice: entry.price,
      amount: 0,
      stock: 'service',
      onHand: entry.onHand,
      reason: soundsDefinitive(l.reason) ? '' : l.reason,
    });
  }
  const lines = [...bySource.values()]
    .map((l) => {
      const entry = catalog.get(l.source)!;
      return { ...l, amount: l.unitPrice * l.quantity, stock: stockFor(entry, l.quantity) };
    })
    .sort((a, b) => SECTION_ORDER.indexOf(a.section) - SECTION_ORDER.indexOf(b.section));

  const bySection = SECTION_ORDER.flatMap((section) => {
    const list = lines.filter((l) => l.section === section);
    return list.length > 0 ? [{ section, amount: list.reduce((s, l) => s + l.amount, 0) }] : [];
  });
  const total = lines.reduce((s, l) => s + l.amount, 0);
  const notInStock = lines
    .filter((l) => l.stock === 'short' || l.stock === 'out_of_stock')
    .reduce((s, l) => s + l.amount, 0);
  const budget =
    output.statedBudget !== null && output.statedBudget > 0
      ? { stated: budgetMinor(output.statedBudget), difference: budgetMinor(output.statedBudget) - total }
      : null;

  const setup = statements(output.setup);
  const maintenance = statements(output.maintenance);
  const keep = (list: string[]) => list.filter(allowedText);
  const missingKnowledge = keep(output.missingKnowledge);
  const suggestedQuestions = keep(output.suggestedQuestions);
  const summary = allowedText(output.summary) ? output.summary : null;

  const notices: string[] = [];
  if (lines.length === 0) notices.push(CONSULTANT_NOTICES.empty);
  if (lines.some((l) => l.stock === 'short' || l.stock === 'out_of_stock'))
    notices.push(CONSULTANT_NOTICES.stock);
  if (budget && budget.difference < 0) notices.push(CONSULTANT_NOTICES.overBudget);
  if (removed.unsupported > 0) notices.push(CONSULTANT_NOTICES.unsupported);
  if (removed.medication > 0) notices.push(CONSULTANT_NOTICES.medication);
  if (removed.definitive > 0) notices.push(CONSULTANT_NOTICES.definitive);
  if (lines.length > 0) notices.push(CONSULTANT_NOTICES.prices);

  return {
    kind: 'consultant',
    summary,
    tank: output.tank,
    setup,
    lines,
    currency,
    totals: { bySection, total, notInStock },
    budget,
    compatibility: null,
    maintenance,
    missingKnowledge,
    suggestedQuestions,
    removed,
    notices,
    pricedAt,
  };
}

/** The livestock on a plan, for the compatibility rules: listing and quantity. */
export function planLivestock(
  plan: Pick<ConsultantPlan, 'lines'>,
): { listingId: string; quantity: number }[] {
  return plan.lines
    .filter((l) => l.listingId !== null && l.section === 'livestock')
    .map((l) => ({ listingId: l.listingId!, quantity: l.quantity }));
}

/**
 * The rules' verdict on the plan's livestock, as fixed text (pure). The model never words or changes
 * it: the messages are the checks' own.
 */
export function withCompatibility(plan: ConsultantPlan, result: CompatibilityResult | null): ConsultantPlan {
  if (!result) return plan;
  const checks = [...result.pairs, ...result.subjectChecks].flatMap((r) => r.checks);
  const messages = (status: string) => [
    ...new Set(checks.filter((c) => c.status === status).map((c) => c.message)),
  ];
  const compatibility: ConsultantCompatibility = {
    verdict: result.verdict,
    conflicts: messages('conflict'),
    cautions: messages('caution'),
    unknown: messages('unknown'),
  };
  const notices = [...plan.notices];
  if (result.verdict === 'not_recommended') notices.unshift(CONSULTANT_NOTICES.notRecommended);
  if (result.subjects.some((s) => s.speciesId === null && !s.inTank))
    notices.push(CONSULTANT_NOTICES.noLivestockKnowledge);
  return { ...plan, compatibility, notices };
}

export const consultantVerdictLabel = (v: ConsultantCompatibility['verdict']) => COMPATIBILITY_VERDICTS[v];

/** The shopping list as CSV (pure; the web page downloads it). Amounts in major units. */
export function consultantCsv(plan: ConsultantPlan): string {
  const money = (v: number) => (v / 100).toFixed(2);
  const cell = (v: string) => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
  const rows = [
    [
      'Section',
      'SKU',
      'Item',
      'Quantity',
      `Unit price (${plan.currency})`,
      `Amount (${plan.currency})`,
      'Stock',
      'Why',
    ],
    ...plan.lines.map((l) => [
      CONSULTANT_SECTIONS[l.section],
      l.sku,
      l.name,
      String(l.quantity),
      money(l.unitPrice),
      money(l.amount),
      STOCK_STATUSES[l.stock],
      l.reason,
    ]),
    ['', '', 'Total', '', '', money(plan.totals.total), '', ''],
  ];
  return rows.map((r) => r.map(cell).join(',')).join('\n') + '\n';
}

/** A text summary of a plan for the model's history (pure). */
export function consultantTurnText(plan: ConsultantPlan): string {
  const items = plan.lines.map((l) => `${l.quantity} × ${l.name}`).join('; ');
  return [
    plan.summary ?? '',
    items ? `Shopping list: ${items}.` : 'No shopping list.',
    `Total ${(plan.totals.total / 100).toFixed(2)} ${plan.currency}.`,
    plan.compatibility ? `Compatibility: ${plan.compatibility.verdict}.` : '',
  ]
    .filter(Boolean)
    .join(' ');
}
