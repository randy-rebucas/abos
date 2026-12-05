import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { dateColumns, periodColumns, spread } from '../src/finance/reports.js';
import {
  addMember,
  asTenant,
  createTenant,
  type Harness,
  roleIdByKey,
  setPlan,
  type SignedIn,
  signUp,
  startHarness,
} from './helpers.js';

let h: Harness;
let owner: SignedIn;
let cashier: SignedIn;
let manager: SignedIn;
let tenant: string;
let branch: string;
let store: string;
let terminal: string;
const accounts = new Map<string, string>();
let today: string;
let monthStart: string;

const api = (path: string) => `/api/v1${path}`;
const T = (u: SignedIn = owner) => asTenant(u, tenant);
const key = () => ({ 'Idempotency-Key': randomUUID() });
const acct = (k: string) => accounts.get(k)!;

async function get(path: string, query: Record<string, string>, user = owner, status = 200) {
  const res = await h.http().get(api(path)).query(query).set(T(user));
  if (res.status !== status) throw new Error(`${path}: ${res.status} ${JSON.stringify(res.body)}`);
  return res.body;
}

beforeAll(async () => {
  h = await startHarness();
  owner = await signUp(h, 'owner');
  tenant = await createTenant(h, owner, 'Report Shop');
  branch = (await h.http().get(api('/branches')).set(T()).expect(200)).body.items[0].id;
  store = (await h.http().get(api('/warehouses')).set(T()).expect(200)).body.items[0].id;
  cashier = await addMember(h, owner, tenant, {
    roleIds: [await roleIdByKey(h, owner, tenant, 'cashier')],
    allBranches: true,
  });
  manager = await addMember(h, owner, tenant, {
    roleIds: [await roleIdByKey(h, owner, tenant, 'branch_manager')],
    allBranches: true,
  });
  today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Manila' }).format(new Date());
  monthStart = `${today.slice(0, 8)}01`;
  const list = await h.http().get(api('/gl-accounts')).set(T()).expect(200);
  const all = list.body.items as { id: string; systemKey: string | null; subtype: string; code: string }[];
  for (const a of all) if (a.systemKey) accounts.set(a.systemKey, a.id);
  accounts.set('capital', all.find((a) => a.subtype === 'equity' && !a.systemKey)!.id);
  accounts.set('loan', all.find((a) => a.subtype === 'long_term_liability')!.id);
  accounts.set('equipment', all.find((a) => a.subtype === 'fixed_asset')!.id);

  await h
    .http()
    .put(api('/pos/settings'))
    .set(T())
    .send({
      registeredName: 'Report Shop Inc.',
      tin: '123-456-789-00000',
      businessAddress: null,
      vatRegistered: true,
      vatRateBp: 1200,
      scPwdEnabled: false,
      scPwdRateBp: 2000,
      paymentMethods: ['cash'],
      receiptFooter: null,
    })
    .expect(200);
  terminal = (
    await h
      .http()
      .post(api('/pos/terminals'))
      .set(T())
      .send({ code: 'R1', name: 'Front', branchId: branch, warehouseId: store })
      .expect(201)
  ).body.id;
  await h
    .http()
    .post(api('/cash-sessions'))
    .set(T())
    .set(key())
    .send({ terminalId: terminal, openingFloat: 100000 })
    .expect(201);

  // Opening stock: 10 at ₱50.00 (inventory against opening balance equity).
  const p = await h
    .http()
    .post(api('/products'))
    .set(T())
    .send({ name: 'Guppy food', variants: [{ sku: 'RPT-1', price: 11200 }] })
    .expect(201);
  const variantId = p.body.variants[0].id as string;
  await h
    .http()
    .post(api('/inventory/adjustments'))
    .set(T())
    .send({ warehouseId: store, reason: 'opening', lines: [{ variantId, quantity: 10, unitCost: 5000 }] })
    .expect(201);

  // A sale of 2 for ₱224.00 cash; 1 returned and restocked, refunded in cash.
  const sale = await h
    .http()
    .post(api('/sales'))
    .set(T())
    .set(key())
    .send({
      terminalId: terminal,
      lines: [{ variantId, quantity: 2 }],
      payments: [{ method: 'cash', amount: 22400 }],
    })
    .expect(201);
  await h
    .http()
    .post(api(`/sales/${sale.body.id}/refund`))
    .set(T())
    .set(key())
    .send({
      terminalId: terminal,
      reason: 'Changed mind',
      refundMethod: 'cash',
      lines: [{ saleLineId: sale.body.lines[0].id, quantity: 1, restock: true }],
    })
    .expect(201);

  // Expenses: ₱112.00 with ₱12.00 VAT at the branch, and ₱20.00 without a branch.
  const cats = await h.http().get(api('/expense-categories')).set(T()).expect(200);
  const category = cats.body.items[0].id;
  for (const e of [
    { branchId: branch, amount: 11200, vatAmount: 1200, paidFromAccountId: acct('cash_on_hand') },
    { branchId: null, amount: 2000, vatAmount: 0, paidFromAccountId: acct('cash_in_bank') },
  ])
    await h
      .http()
      .post(api('/expenses'))
      .set(T())
      .set(key())
      .send({ expenseDate: today, categoryId: category, description: 'Running costs', ...e })
      .expect(201);

  // The owner puts in ₱1,000, borrows ₱500 and buys equipment for ₱300, all through the bank.
  for (const [debit, credit, amount] of [
    ['cash_in_bank', 'capital', 100000],
    ['cash_in_bank', 'loan', 50000],
    ['equipment', 'cash_in_bank', 30000],
  ] as const)
    await h
      .http()
      .post(api('/journals'))
      .set(T())
      .set(key())
      .send({
        entryDate: today,
        memo: 'Financing',
        lines: [
          { accountId: acct(debit), debit: amount },
          { accountId: acct(credit), credit: amount },
        ],
      })
      .expect(201);

  // A supplier invoice for services: ₱50.00 plus ₱6.00 VAT.
  const s = await h
    .http()
    .post(api('/suppliers'))
    .set(T())
    .send({ code: 'svc', name: 'Service Co', paymentTermsDays: 0 })
    .expect(201);
  await h
    .http()
    .post(api('/supplier-invoices'))
    .set(T())
    .send({ supplierId: s.body.id, number: 'S-1', invoiceDate: today, subtotal: 5000, taxAmount: 600 })
    .expect(201);
});
afterAll(async () => {
  await h.close();
});

describe('period arithmetic', () => {
  it('compares whole months with the months before and with last year', () => {
    expect(periodColumns('2026-04-01', '2026-06-30', 'previous')).toEqual([
      { key: 'current', from: '2026-04-01', to: '2026-06-30' },
      { key: 'previous', from: '2026-01-01', to: '2026-03-31' },
    ]);
    expect(periodColumns('2024-02-01', '2024-02-29', 'last_year')[1]).toEqual({
      key: 'last_year',
      from: '2023-02-01',
      to: '2023-02-28',
    });
    expect(periodColumns('2026-12-01', '2026-12-05', 'previous')[1]).toEqual({
      key: 'previous',
      from: '2026-11-26',
      to: '2026-11-30',
    });
    expect(dateColumns('2026-03-31', 'previous')[1]!.to).toBe('2026-02-28');
    expect(dateColumns('2026-03-15', 'last_year')[1]!.to).toBe('2025-03-15');
  });

  it('spreads an amount by weights without losing a centavo', () => {
    expect(spread(-1000, [1, 1, 1])).toEqual([-334, -333, -333]);
    expect(spread(1001, [2, 1, 0])).toEqual([667, 334, 0]);
    expect(spread(500, [0, 0])).toEqual([0, 0]);
  });
});

describe('statements', () => {
  it('builds the profit and loss from the books', async () => {
    const pl = await get('/finance/reports/profit-loss', { from: monthStart, to: today });
    const total = (k: string) => pl.sections.find((s: { key: string }) => s.key === k).total[0];
    expect(total('revenue')).toBe(10000); // ₱200.00 sales less ₱100.00 returned
    expect(total('cogs')).toBe(5000);
    expect(total('operating_expense')).toBe(12000);
    expect(pl.grossProfit).toEqual([5000]);
    expect(pl.operatingProfit).toEqual([-7000]);
    expect(pl.netProfit).toEqual([-7000]);
    const revenue = pl.sections.find((s: { key: string }) => s.key === 'revenue').rows;
    expect(revenue.find((r: { accountId: string }) => r.accountId === acct('sales_returns')).amounts).toEqual(
      [-10000],
    );

    const byBranch = await get('/finance/reports/profit-loss', {
      from: monthStart,
      to: today,
      branchId: branch,
    });
    expect(byBranch.netProfit).toEqual([-5000]);

    const compared = await get('/finance/reports/profit-loss', {
      from: monthStart,
      to: today,
      compare: 'last_year',
    });
    expect(compared.columns.map((c: { key: string }) => c.key)).toEqual(['current', 'last_year']);
    expect(compared.netProfit).toEqual([-7000, 0]);
  });

  it('balances the balance sheet with the profit for the year', async () => {
    const bs = await get('/finance/reports/balance-sheet', { asOf: today, compare: 'previous' });
    expect(bs.difference).toEqual([0, 0]);
    expect(bs.profitForYear[0]).toBe(-7000);
    expect(bs.totalAssets[1]).toBe(0);
    const cash = bs.assets.find((s: { key: string }) => s.key === 'cash').total[0];
    expect(cash).toBe(118000); // ₱1,000 + ₱500 − ₱300 − ₱20 in the bank; the drawer nets to 0
    const inventory = bs.assets.find((s: { key: string }) => s.key === 'inventory').total[0];
    expect(inventory).toBe(45000);
    expect(bs.totalEquity[0]).toBe(100000 + 50000 - 7000);
    expect(bs.liabilities.find((s: { key: string }) => s.key === 'long_term_liability').total[0]).toBe(50000);
  });

  it('explains the change in cash by cause (direct method)', async () => {
    const cf = await get('/finance/reports/cash-flow', { from: monthStart, to: today });
    const line = (k: string) =>
      cf.activities
        .flatMap((a: { lines: { key: string; amounts: number[] }[] }) => a.lines)
        .find((l: { key: string }) => l.key === k).amounts[0];
    expect(line('customers')).toBe(11200);
    expect(line('expenses')).toBe(-13200);
    expect(line('fixed_assets')).toBe(-30000);
    expect(line('loans')).toBe(50000);
    expect(line('equity')).toBe(100000);
    expect(cf.opening).toEqual([0]);
    expect(cf.netChange).toEqual([118000]);
    expect(cf.closing).toEqual([118000]);
    const bank = cf.accounts.find((a: { accountId: string }) => a.accountId === acct('cash_in_bank'));
    expect(bank.closing).toBe(118000);
  });

  it('shows profit per branch, with overheads unassigned or spread by revenue', async () => {
    const plain = await get('/finance/reports/branch-profitability', { from: monthStart, to: today });
    const names = plain.columns.map((c: { name: string }) => c.name);
    const b = plain.columns.findIndex((c: { branchId: string | null }) => c.branchId === branch);
    const u = names.indexOf('Unassigned');
    const t = names.indexOf('Total');
    expect(plain.allocated).toBe(false);
    expect(plain.revenue[b]).toBe(10000);
    expect(plain.grossMarginBp[b]).toBe(5000);
    expect(plain.netProfit[b]).toBe(-5000);
    expect(plain.netProfit[u]).toBe(-2000);
    expect(plain.netProfit[t]).toBe(-7000);

    const spreadOut = await get('/finance/reports/branch-profitability', {
      from: monthStart,
      to: today,
      allocate: 'true',
    });
    expect(spreadOut.allocated).toBe(true);
    expect(spreadOut.allocatedOverheads[b]).toBe(-2000);
    expect(spreadOut.netProfit[b]).toBe(-7000);
    expect(spreadOut.netProfit[u]).toBe(0);
    expect(spreadOut.netProfit[t]).toBe(-7000);
  });
});

describe('sales and VAT', () => {
  it('summarises sales like the readings, by day and by product, with tenders', async () => {
    const day = await get('/finance/reports/sales-summary', { from: monthStart, to: today });
    expect(day.rows).toHaveLength(1);
    expect(day.rows[0]).toMatchObject({
      key: today,
      transactions: 1,
      grossSales: 22400,
      discounts: 0,
      returns: 11200,
      netSales: 11200,
      vat: 1200,
    });
    const t = day.totals;
    expect(t.grossSales - t.discounts - t.vatExemption - t.returns).toBe(t.netSales);
    expect(day.payments).toEqual([{ method: 'cash', collected: 22400, refunded: 11200, net: 11200 }]);

    const product = await get('/finance/reports/sales-summary', {
      from: monthStart,
      to: today,
      groupBy: 'product',
    });
    expect(product.rows[0]).toMatchObject({ quantity: 1, netSales: 11200, returns: 11200 });
    expect(product.rows[0].label).toContain('RPT-1');
    const cat = await get('/finance/reports/sales-summary', {
      from: monthStart,
      to: today,
      groupBy: 'category',
    });
    expect(cat.rows[0]).toMatchObject({ key: null, label: 'No category', netSales: 11200 });
  });

  it('sums output and input VAT per month and agrees with the ledger', async () => {
    const vat = await get('/finance/reports/vat-summary', { from: monthStart, to: today });
    expect(vat.months).toHaveLength(1);
    expect(vat.totals).toMatchObject({
      vatableSales: 10000,
      outputVat: 1200,
      purchasesVat: 600,
      expensesVat: 1200,
      inputVat: 1800,
      netVat: -600,
    });
    expect(vat.ledger).toEqual({ outputVat: 1200, inputVat: 1800 });
  });
});

describe('access', () => {
  it('checks permissions: cashiers see nothing, managers see the sales summary only', async () => {
    await get('/finance/reports/profit-loss', { from: monthStart, to: today }, cashier, 403);
    await get('/finance/reports/sales-summary', { from: monthStart, to: today }, cashier, 403);
    await get('/finance/reports/sales-summary', { from: monthStart, to: today }, manager);
    await get('/finance/reports/vat-summary', { from: monthStart, to: today }, manager, 403);
  });

  it('validates periods', async () => {
    const back = await get('/finance/reports/profit-loss', { from: today, to: '2020-01-01' }, owner, 400);
    expect(back.error.code).toBe('validation_failed');
    await get('/finance/reports/vat-summary', { from: '2020-01-01', to: today }, owner, 400);
  });

  it('keeps advanced reports and comparisons to plans that have them', async () => {
    await setPlan(h, tenant, 'starter');
    const cf = await get('/finance/reports/cash-flow', { from: monthStart, to: today }, owner, 403);
    expect(cf.error.code).toBe('feature_not_in_plan');
    await get('/finance/reports/branch-profitability', { from: monthStart, to: today }, owner, 403);
    const cmp = await get(
      '/finance/reports/profit-loss',
      { from: monthStart, to: today, compare: 'previous' },
      owner,
      403,
    );
    expect(cmp.error.code).toBe('feature_not_in_plan');
    await get('/finance/reports/profit-loss', { from: monthStart, to: today });
    await get('/finance/reports/balance-sheet', { asOf: today });
  });

  it('keeps one business out of another', async () => {
    const other = await signUp(h, 'other');
    const otherTenant = await createTenant(h, other, 'Elsewhere');
    const res = await h
      .http()
      .get(api('/finance/reports/profit-loss'))
      .query({ from: monthStart, to: today })
      .set(asTenant(other, otherTenant))
      .expect(200);
    expect(res.body.netProfit).toEqual([0]);
    expect(res.body.sections.every((s: { rows: unknown[] }) => s.rows.length === 0)).toBe(true);
  });
});
