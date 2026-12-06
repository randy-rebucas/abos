import { randomUUID } from 'node:crypto';
import type { StructuredRequest } from '@abos/ai-sdk';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FakeEmbeddings, FakeLanguage, fakeGateway } from './fake-ai.js';
import {
  addMember,
  asTenant,
  createTenant,
  type Harness,
  platformStaff,
  roleIdByKey,
  type SignedIn,
  signUp,
  startHarness,
} from './helpers.js';

/**
 * Milestone 9b: the aquarium consultant and the business assistant. The consultant may only list the
 * business's own catalog entries; prices, totals, the budget, stock and compatibility come from code.
 * The business assistant chooses fixed read-only reports the person may use, and a statement is shown
 * only when its figures are in the results it cites.
 */
const language = new FakeLanguage();
const embeddings = new FakeEmbeddings();
const { gateway } = fakeGateway(embeddings, language);

let h: Harness;
let owner: SignedIn;
let tenant: string;
let cashier: SignedIn; // no ai.assist
let tech: SignedIn; // technician: ai.assist, livestock.read, no finance.read
let other: SignedIn;
let otherTenant: string;
let branch: string;
let store: string;
let till: string;
let rubraListing: string;
let marinaListing: string;
let batchId: string;
let glass: string;
let filter: string;
let consultThread: string;

const api = (path: string) => `/api/v1${path}`;
const T = (u: SignedIn = owner, t = tenant) => asTenant(u, t);
const key = () => ({ 'Idempotency-Key': randomUUID() });
const PRICE = 10000;

/** The prompt text of a scripted request. */
const promptOf = (req: StructuredRequest<unknown>) =>
  req.content.flatMap((c) => (c.type === 'text' ? [c.text] : [])).join('\n');
/** The source id the prompt gave a product (by SKU) or a listing (by code). */
function sourceId(req: StructuredRequest<unknown>, kind: 'SKU' | 'Listing', code: string): string {
  const m = promptOf(req).match(new RegExp(`\\[([CL]\\d+)\\] ${kind} ${code}:`));
  if (!m) throw new Error(`${kind} ${code} not in the prompt`);
  return m[1]!;
}
/** A line of a report result as the prompt wrote it, e.g. "Gross profit: PHP 1,234.00". */
function factLine(req: StructuredRequest<unknown>, label: string): string {
  const m = promptOf(req).match(new RegExp(`^${label}: .*$`, 'm'));
  if (!m) throw new Error(`${label} not in the prompt`);
  return m[0];
}

async function species(curator: SignedIn, src: string, scientificName: string, waterType: string) {
  const created = await h
    .http()
    .post(api('/platform/species'))
    .set(curator.auth)
    .send({
      scientificName,
      commonNames: [scientificName.split(' ')[1]!],
      group: waterType === 'marine' ? 'marine_fish' : 'freshwater_fish',
      waterType,
      temperament: 'peaceful',
      minTankLiters: 40,
      citations: ['water_type', 'temperament', 'min_tank'].map((fact) => ({ fact, sourceId: src })),
    })
    .expect(201);
  await h
    .http()
    .post(api(`/platform/species/${created.body.id}/publish`))
    .set(curator.auth)
    .send({})
    .expect(201);
  return created.body.id as string;
}

async function product(name: string, sku: string, price: number, kind: 'product' | 'service' = 'product') {
  return (
    await h
      .http()
      .post(api('/products'))
      .set(T())
      .send({ name, kind, variants: [{ sku, price }] })
      .expect(201)
  ).body.variants[0].id as string;
}

const consultantPlan =
  (extra: Record<string, unknown> = {}) =>
  (req: StructuredRequest<unknown>) => ({
    summary: 'A 60 litre freshwater community tank.',
    tank: { waterType: 'freshwater', volumeLiters: 60 },
    setup: [
      { text: 'Start with the 60 litre glass tank.', sources: [sourceId(req, 'SKU', 'GLASS-60')] },
      { text: 'You asked for something small.', sources: ['Q1'] },
    ],
    lines: [
      { source: sourceId(req, 'SKU', 'GLASS-60'), quantity: 1, section: 'tank', reason: 'The tank.' },
      {
        source: sourceId(req, 'SKU', 'HOB-FILTER'),
        quantity: 1,
        section: 'equipment',
        reason: 'Filtration.',
      },
      {
        source: sourceId(req, 'SKU', 'SETUP-SVC'),
        quantity: 1,
        section: 'supplies',
        reason: 'We set it up.',
      },
      {
        source: sourceId(req, 'Listing', 'RUBRA'),
        quantity: 6,
        section: 'equipment',
        reason: 'A peaceful school.',
      },
      { source: sourceId(req, 'Listing', 'RUBRA'), quantity: 2, section: 'livestock', reason: 'Two more.' },
      { source: sourceId(req, 'Listing', 'MARINA'), quantity: 2, section: 'livestock', reason: 'Colour.' },
      { source: 'C99', quantity: 1, section: 'equipment', reason: 'Not in the catalog.' },
    ],
    maintenance: [{ text: 'Change part of the water weekly.', sources: ['K99'] }],
    statedBudget: 5000,
    missingKnowledge: [],
    suggestedQuestions: ['Can it hold shrimp too?'],
    ...extra,
  });

beforeAll(async () => {
  h = await startHarness({}, { aiGateway: gateway });
  owner = await signUp(h, 'owner');
  tenant = await createTenant(h, owner, 'Consult Shop');
  cashier = await addMember(h, owner, tenant, { roleIds: [await roleIdByKey(h, owner, tenant, 'cashier')] });
  tech = await addMember(h, owner, tenant, {
    roleIds: [await roleIdByKey(h, owner, tenant, 'technician')],
    allBranches: true,
  });
  other = await signUp(h, 'other');
  otherTenant = await createTenant(h, other, 'Other Consult Shop');
  const curator = await platformStaff(h, 'knowledge');
  branch = (await h.http().get(api('/branches')).set(T()).expect(200)).body.items[0].id;
  store = (await h.http().get(api('/warehouses')).set(T()).expect(200)).body.items[0].id;

  const src = (
    await h
      .http()
      .post(api('/platform/knowledge-sources'))
      .set(curator.auth)
      .send({ title: 'Consult guide', publisher: 'Test press', url: 'https://example.test/consult' })
      .expect(201)
  ).body.id;
  const rubra = await species(curator, src, 'Consulta rubra', 'freshwater');
  const marina = await species(curator, src, 'Consulta marina', 'marine');

  glass = await product('Glass aquarium 60 L', 'GLASS-60', 350000);
  filter = await product('Hang-on filter', 'HOB-FILTER', 120000);
  await product('Tank setup service', 'SETUP-SVC', 50000, 'service');
  await product('Methylene blue remedy', 'MB-REMEDY', 25000);
  await h
    .http()
    .post(api('/inventory/adjustments'))
    .set(T())
    .send({
      warehouseId: store,
      reason: 'opening',
      lines: [{ variantId: glass, quantity: 3, unitCost: 200000 }],
    })
    .expect(201);

  rubraListing = (
    await h
      .http()
      .post(api('/livestock/listings'))
      .set(T())
      .send({ code: 'RUBRA', name: 'Red consulta', price: PRICE, speciesId: rubra })
      .expect(201)
  ).body.id;
  marinaListing = (
    await h
      .http()
      .post(api('/livestock/listings'))
      .set(T())
      .send({ code: 'MARINA', name: 'Marine consulta', price: 15000, speciesId: marina })
      .expect(201)
  ).body.id;
  batchId = (
    await h
      .http()
      .post(api('/livestock/batches'))
      .set({ ...T(), ...key() })
      .send({ listingId: rubraListing, warehouseId: store, quantity: 20, totalCost: 20000 })
      .expect(201)
  ).body.id;
  await h
    .http()
    .post(api(`/livestock/batches/${batchId}/status`))
    .set(T())
    .send({ status: 'saleable', reason: 'Supplier quarantined them' })
    .expect(201);
});

afterAll(async () => {
  await h?.close();
});

describe('aquarium consultant', () => {
  it('plans from the catalog only, prices and totals in code, marks stock and runs the compatibility rules', async () => {
    language.next(consultantPlan());
    const res = await h
      .http()
      .post(api('/assistant/conversations'))
      .set(T())
      .send({
        assistant: 'consultant',
        branchId: branch,
        message: 'A small freshwater tank for my desk, about 5k pesos.',
      })
      .expect(201);
    consultThread = res.body.id;
    expect(res.body.context.branch).toMatchObject({ id: branch });
    const prompt = promptOf(language.calls.at(-1)!);
    expect(prompt).toContain('SKU GLASS-60');
    expect(prompt).toContain('3 in stock');
    expect(prompt).not.toContain('MB-REMEDY');

    const answer = res.body.messages[1].answer;
    expect(answer.kind).toBe('consultant');
    expect(answer.currency).toBe('PHP');
    const lines = answer.lines.map((l: Record<string, unknown>) => [
      l.sku,
      l.section,
      l.quantity,
      l.amount,
      l.stock,
    ]);
    expect(lines).toEqual([
      ['GLASS-60', 'tank', 1, 350000, 'in_stock'],
      ['HOB-FILTER', 'equipment', 1, 120000, 'out_of_stock'],
      // A listing is always livestock, whatever the model said; the same listing twice is one line.
      ['RUBRA', 'livestock', 8, 80000, 'in_stock'],
      ['MARINA', 'livestock', 2, 30000, 'out_of_stock'],
      ['SETUP-SVC', 'supplies', 1, 50000, 'service'],
    ]);
    expect(answer.totals).toMatchObject({ total: 630000, notInStock: 150000 });
    expect(answer.budget).toEqual({ stated: 500000, difference: -130000 });
    expect(answer.removed).toMatchObject({ unsupported: 3 });
    expect(answer.setup).toHaveLength(1);
    expect(answer.maintenance).toHaveLength(0);
    expect(answer.compatibility.verdict).toBe('not_recommended');
    expect(answer.compatibility.conflicts.length).toBeGreaterThan(0);
    expect(answer.notices[0]).toMatch(/compatibility rules advise against/);
    expect(answer.notices.join(' ')).toMatch(/costs more than the budget/);
    expect(res.body.messages[1].sources.some((s: { kind: string }) => s.kind === 'catalog')).toBe(true);

    // Nothing is written but the thread: stock and proposals are untouched.
    const stock = await h
      .http()
      .get(api('/inventory/stock'))
      .query({ warehouseId: store })
      .set(T())
      .expect(200);
    expect(stock.body.items.find((i: { variantId: string }) => i.variantId === glass).onHand).toBe(3);
    const proposals = await h.owner.db.execute(sql`select 1 from ai_proposals where tenant_id = ${tenant}`);
    expect(proposals).toHaveLength(0);
    const logged = await h.owner.db.execute<{ feature: string; prompt_version: string }>(sql`
      select feature, prompt_version from ai_requests where tenant_id = ${tenant} and feature = 'aquarium_consultant'`);
    expect(logged).toEqual([{ feature: 'aquarium_consultant', prompt_version: 'consultant-v1' }]);
  });

  it('revises the plan in a follow-up with the earlier plan as context', async () => {
    language.next(
      consultantPlan({
        lines: [],
        statedBudget: null,
        setup: [],
        missingKnowledge: ['The shop lists no cheaper tank.'],
      }),
    );
    const res = await h
      .http()
      .post(api(`/assistant/conversations/${consultThread}/messages`))
      .set(T())
      .send({ message: 'Can it be cheaper?' })
      .expect(201);
    expect(promptOf(language.calls.at(-1)!)).toMatch(/Shopping list: 1 × Glass aquarium 60 L/);
    const answer = res.body.messages[3].answer;
    expect(answer.lines).toEqual([]);
    expect(answer.budget).toBeNull();
    expect(answer.compatibility).toBeNull();
    expect(answer.notices[0]).toMatch(/No catalog items/);
  });

  it('refuses a tank or batch, a branch the person cannot see, photos, and people without ai.assist', async () => {
    const base = { assistant: 'consultant', message: 'A reef tank' };
    await h
      .http()
      .post(api('/assistant/conversations'))
      .set(T())
      .send({ ...base, batchId })
      .expect(400);
    await h
      .http()
      .post(api('/assistant/conversations'))
      .set(T())
      .send({ ...base, branchId: randomUUID() })
      .expect(404);
    await h.http().post(api('/assistant/conversations')).set(T(cashier)).send(base).expect(403);
    await h
      .http()
      .post(api(`/assistant/conversations/${consultThread}/messages`))
      .set(T())
      .send({ message: 'With photos', photoIds: [randomUUID()] })
      .expect(400);
  });
});

describe('business assistant', () => {
  beforeAll(async () => {
    await h
      .http()
      .put(api('/pos/settings'))
      .set(T())
      .send({
        registeredName: 'Consult Shop Corp.',
        tin: '123-456-789-00000',
        businessAddress: '1 Reef Road, Manila',
        vatRegistered: true,
        vatRateBp: 1200,
        scPwdEnabled: false,
        scPwdRateBp: 2000,
        paymentMethods: ['cash', 'card'],
        receiptFooter: 'Thank you',
      })
      .expect(200);
    till = (
      await h
        .http()
        .post(api('/pos/terminals'))
        .set(T())
        .send({ code: 'T1', name: 'Front till', branchId: branch, warehouseId: store })
        .expect(201)
    ).body.id;
    await h
      .http()
      .post(api('/cash-sessions'))
      .set(T())
      .set(key())
      .send({ terminalId: till, openingFloat: 0 })
      .expect(201);
    await h
      .http()
      .post(api('/sales'))
      .set(T())
      .set(key())
      .send({
        terminalId: till,
        lines: [{ listingId: rubraListing, quantity: 5 }],
        payments: [{ method: 'cash', amount: 5 * PRICE }],
      })
      .expect(201);
    await h
      .http()
      .post(api('/livestock/mortality'))
      .set({ ...T(), ...key() })
      .send({ batchId, quantity: 2, cause: 'unknown' })
      .expect(201);
    await h
      .http()
      .post(api('/inventory/reorder-levels'))
      .set(T())
      .send({ variantId: glass, warehouseId: store, reorderLevel: 5, reorderQuantity: 4 })
      .expect(204);
    for (const [code, cost] of [
      ['cheap-co', 90000],
      ['dear-co', 110000],
    ] as const) {
      const supplier = (
        await h.http().post(api('/suppliers')).set(T()).send({ code, name: code }).expect(201)
      ).body.id;
      const receipt = await h
        .http()
        .post(api('/goods-receipts'))
        .set(T())
        .send({
          supplierId: supplier,
          warehouseId: store,
          lines: [{ variantId: filter, receivedQuantity: 2, unitCost: cost }],
        })
        .expect(201);
      await h
        .http()
        .post(api(`/goods-receipts/${receipt.body.id}/post`))
        .set(T())
        .expect(200);
    }
  });

  const call = (tool: string, extra: Record<string, unknown> = {}) => ({
    tool,
    from: null,
    to: null,
    branchId: null,
    product: null,
    ...extra,
  });

  it('runs the reports the person may use and shows only statements whose figures are in the results', async () => {
    language.next(
      {
        calls: [
          call('species_profitability'),
          call('batch_mortality', { branchId: randomUUID() }),
          call('drop_all_tables'),
        ],
        unanswerable: null,
      },
      (req: StructuredRequest<unknown>) => ({
        answer: [
          { text: `Red consulta led the period. ${factLine(req, 'Gross profit')}.`, sources: ['T1'] },
          { text: 'Gross profit was PHP 999,999.99.', sources: ['T1'] },
          { text: 'Fish sell well.', sources: ['Q1'] },
          { text: 'Top 3 listings were checked.', sources: ['T1', 'Q1'] },
        ],
        missing: [],
        suggestedQuestions: [],
      }),
    );
    const calls = language.calls.length;
    const res = await h
      .http()
      .post(api('/assistant/conversations'))
      .set(T())
      .send({ assistant: 'business', message: 'What are my most profitable fish species?' })
      .expect(201);
    expect(language.calls.length).toBe(calls + 2);
    const plannerPrompt = promptOf(language.calls[calls]!);
    expect(plannerPrompt).toContain('- species_profitability:');
    expect(plannerPrompt).toContain(branch);

    const answer = res.body.messages[1].answer;
    expect(answer.kind).toBe('business');
    expect(answer.results.map((r: { tool: string }) => r.tool)).toEqual(['species_profitability']);
    expect(answer.removed).toEqual({ unsupported: 1, figures: 1, tools: 2 });
    expect(answer.statements.map((s: { sources: string[] }) => s.sources)).toEqual([['T1'], ['T1', 'Q1']]);
    const t1 = answer.results[0];
    expect(t1.rows).toHaveLength(1);
    const row = t1.rows[0];
    expect(row).toMatchObject({ listing: 'RUBRA Red consulta', heads: 5, cost: 5000 });
    expect(row.profit).toBe(row.revenue - 5000);
    expect(row.revenue).toBeLessThan(5 * PRICE); // without VAT
    expect(t1.href).toBe('/finance/reports/sales-summary');

    const logged = await h.owner.db.execute<{ prompt_version: string }>(sql`
      select prompt_version from ai_requests where tenant_id = ${tenant} and feature = 'business_assistant'
      order by created_at`);
    expect(logged.map((r) => r.prompt_version)).toEqual(['business-plan-v1', 'business-v1']);
  });

  it('answers cash, restocking and supplier prices side by side from the fixed queries', async () => {
    language.next(
      {
        calls: [
          call('cash_after_expenses'),
          call('restock_candidates'),
          call('supplier_prices', { product: 'filter' }),
        ],
        unanswerable: null,
      },
      (req: StructuredRequest<unknown>) => ({
        answer: [{ text: factLine(req, 'Cash left after those bills'), sources: ['T1'] }],
        missing: [],
        suggestedQuestions: [],
      }),
    );
    const res = await h
      .http()
      .post(api('/assistant/conversations'))
      .set(T())
      .send({
        assistant: 'business',
        message:
          'How much money is available after operating expenses? What should I restock, and who sells filters cheapest?',
      })
      .expect(201);
    const [cash, restock, prices] = res.body.messages[1].answer.results;
    const fact = (r: { facts: { label: string; value: number }[] }, label: string) =>
      r.facts.find((f) => f.label === label)?.value;
    expect(fact(cash, 'Cash, bank and e-wallet now')).toBe(5 * PRICE);
    expect(fact(cash, 'Cash left after those bills')).toBe(
      5 * PRICE -
        fact(cash, `Supplier invoices due within 30 days (or overdue)`)! -
        fact(cash, `Expense bills due within 30 days (or overdue)`)!,
    );
    expect(fact(cash, 'Operating profit')).toBe(
      fact(cash, 'Sales (revenue)')! - fact(cash, 'Cost of sales')! - fact(cash, 'Operating expenses')!,
    );
    expect(restock.rows).toEqual([
      expect.objectContaining({ sku: 'GLASS-60', onHand: 3, reorderLevel: 5, suggested: 4 }),
    ]);
    expect(
      prices.rows.map((r: { supplier: string; avgCost: number; cheapest: string }) => [
        r.supplier,
        r.avgCost,
        r.cheapest,
      ]),
    ).toEqual([
      ['cheap-co', 90000, 'cheapest'],
      ['dear-co', 110000, ''],
    ]);
    expect(res.body.messages[1].answer.statements).toHaveLength(1);
  });

  it('offers a technician only the reports their role allows, and answers without a second call when none fits', async () => {
    language.next({ calls: [call('species_profitability')], unanswerable: null });
    const calls = language.calls.length;
    const res = await h
      .http()
      .post(api('/assistant/conversations'))
      .set(T(tech))
      .send({ assistant: 'business', message: 'What is my profit?' })
      .expect(201);
    expect(language.calls.length).toBe(calls + 1);
    const prompt = promptOf(language.calls[calls]!);
    expect(prompt).toContain('- batch_mortality:');
    expect(prompt).not.toContain('species_profitability');
    expect(prompt).not.toContain('cash_after_expenses');
    const answer = res.body.messages[1].answer;
    expect(answer.results).toEqual([]);
    expect(answer.removed.tools).toBe(1);
    expect(answer.notices[0]).toMatch(/cannot be answered/);
    // The thread is the technician's own.
    await h
      .http()
      .get(api(`/assistant/conversations/${res.body.id}`))
      .set(T())
      .expect(404);
  });

  it('keeps each business to its own figures, and a cashier out', async () => {
    language.next(
      { calls: [call('species_profitability'), call('receivables_aging')], unanswerable: null },
      { answer: [{ text: 'No sales yet.', sources: ['T1'] }], missing: [], suggestedQuestions: [] },
    );
    const res = await h
      .http()
      .post(api('/assistant/conversations'))
      .set(T(other, otherTenant))
      .send({ assistant: 'business', message: 'Most profitable species?' })
      .expect(201);
    const [profit, aging] = res.body.messages[1].answer.results;
    expect(profit.rows).toEqual([]);
    expect(aging.rows).toEqual([]);
    await h
      .http()
      .post(api('/assistant/conversations'))
      .set(T(cashier))
      .send({ assistant: 'business', message: 'Profit?' })
      .expect(403);
  });
});
