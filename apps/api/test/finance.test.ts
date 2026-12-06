import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  addMember,
  asTenant,
  createTenant,
  type Harness,
  roleIdByKey,
  type SignedIn,
  signUp,
  startHarness,
} from './helpers.js';

/** A 1×1 PNG. */
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
);

let h: Harness;
let owner: SignedIn;
let cashier: SignedIn;
let manager: SignedIn;
let tenant: string;
let branch: string;
let store: string;
let terminal: string;
let session: string;
let supplier: string;
const accounts = new Map<string, string>();

const api = (path: string) => `/api/v1${path}`;
const T = (u: SignedIn = owner) => asTenant(u, tenant);
const key = () => ({ 'Idempotency-Key': randomUUID() });
const acct = (systemKey: string) => {
  const id = accounts.get(systemKey);
  if (!id) throw new Error(`No account ${systemKey}`);
  return id;
};

interface Line {
  accountId: string;
  debit: number;
  credit: number;
}
interface Entry {
  id: string;
  number: string;
  entryDate: string;
  originalDate: string | null;
  sourceType: string;
  sourceEvent: string;
  reversesEntryId: string | null;
  reversedByEntryId: string | null;
  total: number;
  lines: Line[];
}

/** The journal entries posted for one document, oldest first. */
async function entries(sourceId: string): Promise<Entry[]> {
  const res = await h.http().get(api('/journals')).query({ sourceId, limit: 100 }).set(T()).expect(200);
  return (res.body.items as Entry[]).reverse();
}

/** Debit minus credit on one system account, over the given entries. */
function net(list: Entry[], systemKey: string): number {
  const id = acct(systemKey);
  return list.flatMap((e) => e.lines).reduce((a, l) => (l.accountId === id ? a + l.debit - l.credit : a), 0);
}

function balanced(e: Entry) {
  const d = e.lines.reduce((a, l) => a + l.debit, 0);
  const c = e.lines.reduce((a, l) => a + l.credit, 0);
  expect(d).toBe(c);
  expect(d).toBe(e.total);
}

/** The last day of the month before today in Manila (the tenant's default time zone). */
function lastMonthEnd(): { end: string; firstOpen: string; mid: string } {
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Manila' }).format(new Date());
  const [y, m] = today.split('-').map(Number) as [number, number];
  const end = new Date(Date.UTC(y, m - 1, 0));
  const mid = new Date(Date.UTC(end.getUTCFullYear(), end.getUTCMonth(), 15));
  return {
    end: end.toISOString().slice(0, 10),
    firstOpen: `${y}-${String(m).padStart(2, '0')}-01`,
    mid: mid.toISOString().slice(0, 10),
  };
}

beforeAll(async () => {
  h = await startHarness();
  owner = await signUp(h, 'owner');
  tenant = await createTenant(h, owner, 'Books Shop');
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
  await h
    .http()
    .put(api('/pos/settings'))
    .set(T())
    .send({
      registeredName: 'Books Shop Inc.',
      tin: '123-456-789-00000',
      businessAddress: null,
      vatRegistered: true,
      vatRateBp: 1200,
      scPwdEnabled: false,
      scPwdRateBp: 2000,
      paymentMethods: ['cash', 'card', 'gcash'],
      receiptFooter: null,
    })
    .expect(200);
  terminal = (
    await h
      .http()
      .post(api('/pos/terminals'))
      .set(T())
      .send({ code: 'F1', name: 'Front', branchId: branch, warehouseId: store })
      .expect(201)
  ).body.id;
  session = (
    await h
      .http()
      .post(api('/cash-sessions'))
      .set(T())
      .set(key())
      .send({ terminalId: terminal, openingFloat: 100000 })
      .expect(201)
  ).body.id;
  await h
    .http()
    .put(api('/loyalty/settings'))
    .set(T())
    .send({ enabled: true, earnAmount: 10000, pointValue: 100, expiryMonths: null, minRedeemPoints: 10 })
    .expect(200);
  supplier = (
    await h
      .http()
      .post(api('/suppliers'))
      .set(T())
      .send({ code: 'reef-ph', name: 'Reef Supply PH', paymentTermsDays: 30 })
      .expect(201)
  ).body.id;
  const list = await h.http().get(api('/gl-accounts')).set(T()).expect(200);
  for (const a of list.body.items as { id: string; systemKey: string | null }[])
    if (a.systemKey) accounts.set(a.systemKey, a.id);
});
afterAll(async () => {
  await h.close();
});

let skuN = 0;
/** A product at ₱112.00 (VAT included) with `stock` units at ₱50.00 each. */
async function item(stock = 20): Promise<{ variantId: string; adjustmentId: string }> {
  skuN += 1;
  const res = await h
    .http()
    .post(api('/products'))
    .set(T())
    .send({ name: `Book item ${skuN}`, variants: [{ sku: `FIN-${skuN}`, price: 11200 }] })
    .expect(201);
  const variantId = res.body.variants[0].id as string;
  if (stock === 0) return { variantId, adjustmentId: '' };
  const adj = await h
    .http()
    .post(api('/inventory/adjustments'))
    .set(T())
    .send({ warehouseId: store, reason: 'opening', lines: [{ variantId, quantity: stock, unitCost: 5000 }] })
    .expect(201);
  return { variantId, adjustmentId: adj.body.id as string };
}

async function sell(body: Record<string, unknown>, status = 201) {
  const res = await h
    .http()
    .post(api('/sales'))
    .set(T())
    .set(key())
    .send({ terminalId: terminal, ...body });
  if (res.status !== status) throw new Error(`sale: ${res.status} ${JSON.stringify(res.body)}`);
  return res;
}

describe('chart of accounts', () => {
  it('is seeded for a new tenant, with expense categories', async () => {
    const list = await h.http().get(api('/gl-accounts')).set(T()).expect(200);
    expect(list.body.items.length).toBe(71);
    for (const k of [
      'cash_on_hand',
      'accounts_payable',
      'output_vat',
      'sales',
      'cost_of_sales',
      'retained_earnings',
      'accounts_receivable',
      'online_receivables',
    ])
      expect(accounts.has(k)).toBe(true);
    const cats = await h.http().get(api('/expense-categories')).set(T()).expect(200);
    expect(cats.body.items.length).toBe(16);
  });

  it('adds an account, refuses a duplicate code, and keeps the type of a used account', async () => {
    const made = await h
      .http()
      .post(api('/gl-accounts'))
      .set(T())
      .send({ code: '6990', name: 'Aquascaping supplies', subtype: 'operating_expense' })
      .expect(201);
    expect(made.body).toMatchObject({ type: 'expense', systemKey: null, balance: 0, used: false });
    const dup = await h
      .http()
      .post(api('/gl-accounts'))
      .set(T())
      .send({ code: '6990', name: 'Again', subtype: 'operating_expense' })
      .expect(409);
    expect(dup.body.error.code).toBe('code_taken');
    const renamed = await h
      .http()
      .patch(api(`/gl-accounts/${made.body.id}`))
      .set(T())
      .send({ name: 'Aquascape supplies' })
      .expect(200);
    expect(renamed.body.name).toBe('Aquascape supplies');
  });
});

describe('automatic journals from the shop', () => {
  it('posts the opening stock against opening balance equity', async () => {
    const { adjustmentId } = await item(10);
    const [e] = await entries(adjustmentId);
    balanced(e!);
    expect(e!.sourceType).toBe('stock_adjustment');
    expect(net([e!], 'inventory')).toBe(50000);
    expect(net([e!], 'opening_balance_equity')).toBe(-50000);
  });

  it('posts a sale with VAT, cost of sales and loyalty points, and reverses it on void', async () => {
    const { variantId } = await item();
    const c = (await h.http().post(api('/customers')).set(T()).send({ name: 'Ana' }).expect(201)).body;
    const sale = await sell({
      customerId: c.id,
      lines: [{ variantId, quantity: 2 }],
      payments: [
        { method: 'cash', amount: 12400 },
        { method: 'card', amount: 10000, reference: 'AUTH-1' },
      ],
    });
    const [e] = await entries(sale.body.id);
    balanced(e!);
    expect(e!).toMatchObject({ sourceType: 'sale', sourceEvent: 'post' });
    expect(net([e!], 'cash_on_hand')).toBe(12400);
    expect(net([e!], 'card_receivables')).toBe(10000);
    expect(net([e!], 'sales')).toBe(-20000);
    expect(net([e!], 'output_vat')).toBe(-2400);
    expect(net([e!], 'cost_of_sales')).toBe(10000);
    expect(net([e!], 'inventory')).toBe(-10000);
    const earned = sale.body.pointsEarned as number;
    expect(earned).toBeGreaterThan(0);
    expect(net([e!], 'loyalty_cost')).toBe(earned * 100);
    expect(net([e!], 'loyalty_liability')).toBe(-earned * 100);

    await h
      .http()
      .post(api(`/sales/${sale.body.id}/void`))
      .set(T())
      .set(key())
      .send({ reason: 'Rang twice' })
      .expect(200);
    const both = await entries(sale.body.id);
    expect(both).toHaveLength(2);
    const reversal = both.find((x) => x.reversesEntryId === e!.id)!;
    balanced(reversal);
    for (const k of [
      'cash_on_hand',
      'card_receivables',
      'sales',
      'output_vat',
      'cost_of_sales',
      'inventory',
      'loyalty_liability',
    ])
      expect(net(both, k)).toBe(0);
    const original = await h
      .http()
      .get(api(`/journals/${e!.id}`))
      .set(T())
      .expect(200);
    expect(original.body.reversedByEntryId).toBe(reversal.id);
  });

  it('posts a return as sales returns, VAT and refund, and puts restocked cost back', async () => {
    const { variantId } = await item();
    const sale = await sell({
      lines: [{ variantId, quantity: 1 }],
      payments: [{ method: 'gcash', amount: 11200, reference: 'GC-1' }],
    });
    const ret = await h
      .http()
      .post(api(`/sales/${sale.body.id}/refund`))
      .set(T())
      .set(key())
      .send({
        terminalId: terminal,
        reason: 'Wrong size',
        refundMethod: 'cash',
        lines: [{ saleLineId: sale.body.lines[0].id, quantity: 1, restock: true }],
      })
      .expect(201);
    const [e] = await entries(ret.body.id);
    balanced(e!);
    expect(e!.sourceType).toBe('sale_return');
    expect(net([e!], 'sales_returns')).toBe(10000);
    expect(net([e!], 'output_vat')).toBe(1200);
    expect(net([e!], 'cash_on_hand')).toBe(-11200);
    expect(net([e!], 'inventory')).toBe(5000);
    expect(net([e!], 'cost_of_sales')).toBe(-5000);
  });

  it('posts a charge to the customer account and the payment that settles it, and reverses a voided payment', async () => {
    const { variantId } = await item();
    const c = (await h.http().post(api('/customers')).set(T()).send({ name: 'Ben' }).expect(201)).body;
    await h
      .http()
      .put(api(`/customers/${c.id}/credit`))
      .set(T())
      .send({ creditLimit: 100000, paymentTermsDays: 30, creditHold: false })
      .expect(200);
    const sale = await sell({
      customerId: c.id,
      lines: [{ variantId, quantity: 1 }],
      payments: [{ method: 'account', amount: 11200 }],
    });
    const [s] = await entries(sale.body.id);
    expect(net([s!], 'accounts_receivable')).toBe(11200);

    const pay = await h
      .http()
      .post(api('/customer-payments'))
      .set(T())
      .set(key())
      .send({ customerId: c.id, amount: 11200, method: 'bank_transfer', reference: 'BDO-9' })
      .expect(201);
    const [p] = await entries(pay.body.id);
    balanced(p!);
    expect(p!.sourceType).toBe('customer_payment');
    expect(net([p!], 'cash_in_bank')).toBe(11200);
    expect(net([p!], 'accounts_receivable')).toBe(-11200);
    await h
      .http()
      .post(api(`/customer-payments/${pay.body.id}/void`))
      .set(T())
      .set(key())
      .send({ reason: 'Bounced' })
      .expect(200);
    const both = await entries(pay.body.id);
    expect(both).toHaveLength(2);
    expect(net(both, 'cash_in_bank')).toBe(0);
    expect(net(both, 'accounts_receivable')).toBe(0);
  });

  it('posts damaged stock to inventory losses', async () => {
    const { variantId } = await item();
    const adj = await h
      .http()
      .post(api('/inventory/adjustments'))
      .set(T())
      .send({ warehouseId: store, reason: 'damaged', lines: [{ variantId, quantity: -2 }] })
      .expect(201);
    const [e] = await entries(adj.body.id);
    balanced(e!);
    expect(net([e!], 'inventory_losses')).toBe(10000);
    expect(net([e!], 'inventory')).toBe(-10000);
  });

  it('posts a short till against cash short and over when the session closes', async () => {
    const closed = await h
      .http()
      .post(api(`/cash-sessions/${session}/close`))
      .set(T())
      .set(key())
      .send({ countedCash: 99000, note: 'Counted' })
      .expect(200);
    const body = closed.body as { expectedCash: number; countedCash: number };
    expect(body.expectedCash).not.toBe(body.countedCash);
    const [e] = await entries(session);
    balanced(e!);
    expect(e!.sourceType).toBe('cash_session');
    expect(net([e!], 'cash_short_over')).toBe(body.expectedCash - body.countedCash);
    expect(net([e!], 'cash_on_hand')).toBe(body.countedCash - body.expectedCash);
  });
});

describe('procurement and payables', () => {
  let variantId: string;
  let receipt: { id: string; total: number; lines: { id: string }[] };
  let invoice: { id: string; total: number };
  let creditReturn: { id: string; creditTotal: number };

  it('posts a receipt to inventory against goods received not invoiced and landed costs', async () => {
    variantId = (await item(0)).variantId;
    const draft = await h
      .http()
      .post(api('/goods-receipts'))
      .set(T())
      .send({
        supplierId: supplier,
        warehouseId: store,
        lines: [{ variantId, receivedQuantity: 10, unitCost: 5000 }],
      })
      .expect(201);
    await h
      .http()
      .patch(api(`/goods-receipts/${draft.body.id}`))
      .set(T())
      .send({ charges: [{ kind: 'freight', amount: 1000 }] })
      .expect(200);
    const posted = await h
      .http()
      .post(api(`/goods-receipts/${draft.body.id}/post`))
      .set(T())
      .expect(200);
    receipt = posted.body;
    const [e] = await entries(receipt.id);
    balanced(e!);
    expect(e!.sourceType).toBe('goods_receipt');
    expect(net([e!], 'inventory')).toBe(51000);
    expect(net([e!], 'goods_received_not_invoiced')).toBe(-50000);
    expect(net([e!], 'accrued_landed_costs')).toBe(-1000);
  });

  it('posts a return before the invoice against goods received not invoiced', async () => {
    const ret = await h
      .http()
      .post(api('/purchase-returns'))
      .set(T())
      .send({
        goodsReceiptId: receipt.id,
        reason: 'Cracked',
        lines: [{ goodsReceiptLineId: receipt.lines[0]!.id, quantity: 2 }],
      })
      .expect(201);
    expect(ret.body.creditTotal).toBe(10000);
    const [e] = await entries(ret.body.id);
    balanced(e!);
    expect(net([e!], 'goods_received_not_invoiced')).toBe(10000);
    expect(net([e!], 'inventory')).toBe(-ret.body.stockValue);
    expect(net([e!], 'purchase_price_variance')).toBe(ret.body.stockValue - 10000);
    expect(net([e!], 'accounts_payable')).toBe(0);
  });

  it('posts the supplier invoice: clears what was received, the price difference and input VAT', async () => {
    const inv = await h
      .http()
      .post(api('/supplier-invoices'))
      .set(T())
      .send({
        supplierId: supplier,
        number: 'SI-500',
        invoiceDate: new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Manila' }).format(new Date()),
        subtotal: 40500,
        taxAmount: 4860,
        receiptIds: [receipt.id],
      })
      .expect(201);
    invoice = inv.body;
    expect(invoice.total).toBe(45360);
    const [e] = await entries(invoice.id);
    balanced(e!);
    expect(net([e!], 'goods_received_not_invoiced')).toBe(40000);
    expect(net([e!], 'purchase_price_variance')).toBe(500);
    expect(net([e!], 'input_vat')).toBe(4860);
    expect(net([e!], 'accounts_payable')).toBe(-45360);
  });

  it('turns a return after the invoice into a supplier credit against payables', async () => {
    const ret = await h
      .http()
      .post(api('/purchase-returns'))
      .set(T())
      .send({
        goodsReceiptId: receipt.id,
        reason: 'Dead on arrival',
        lines: [{ goodsReceiptLineId: receipt.lines[0]!.id, quantity: 1 }],
      })
      .expect(201);
    creditReturn = ret.body;
    const [e] = await entries(ret.body.id);
    balanced(e!);
    expect(net([e!], 'accounts_payable')).toBe(creditReturn.creditTotal);
    expect(net([e!], 'goods_received_not_invoiced')).toBe(0);
    const owed = await h
      .http()
      .get(api(`/suppliers/${supplier}/payables`))
      .set(T())
      .expect(200);
    expect(owed.body.openInvoices).toHaveLength(1);
    expect(owed.body.openInvoices[0]).toMatchObject({ invoiceId: invoice.id, open: 45360 });
    expect(owed.body.credits).toEqual([
      expect.objectContaining({ returnId: creditReturn.id, open: creditReturn.creditTotal }),
    ]);
    expect(owed.body.balance).toBe(45360 - creditReturn.creditTotal);
  });

  it('pays the supplier with money and the credit, refuses overpaying, and keeps a paid invoice from being voided', async () => {
    const over = await h
      .http()
      .post(api('/supplier-payments'))
      .set(T())
      .set(key())
      .send({ supplierId: supplier, amount: 45361, paidFromAccountId: acct('cash_in_bank') });
    expect(over.status).toBe(422);
    expect(over.body.error.code).toBe('allocation_invalid');

    const pay = await h
      .http()
      .post(api('/supplier-payments'))
      .set(T())
      .set(key())
      .send({
        supplierId: supplier,
        amount: 20000,
        method: 'bank_transfer',
        paidFromAccountId: acct('cash_in_bank'),
        reference: 'BPI-77',
        credits: [{ returnId: creditReturn.id, amount: creditReturn.creditTotal }],
      })
      .expect(201);
    expect(pay.body.number).toMatch(/^PV-/);
    expect(pay.body).toMatchObject({
      amount: 20000,
      creditsUsed: creditReturn.creditTotal,
      status: 'posted',
    });
    expect(pay.body.allocations).toEqual([
      expect.objectContaining({ invoiceId: invoice.id, amount: 20000 + creditReturn.creditTotal }),
    ]);
    const [e] = await entries(pay.body.id);
    balanced(e!);
    expect(net([e!], 'cash_in_bank')).toBe(-20000);
    expect(net([e!], 'accounts_payable')).toBe(20000);
    const owed = await h
      .http()
      .get(api(`/suppliers/${supplier}/payables`))
      .set(T())
      .expect(200);
    expect(owed.body.openInvoices[0].open).toBe(45360 - 20000 - creditReturn.creditTotal);
    expect(owed.body.credits).toEqual([]);

    const aging = await h.http().get(api('/payables/aging')).set(T()).expect(200);
    const row = aging.body.suppliers.find((s: { supplierId: string }) => s.supplierId === supplier);
    expect(row.total).toBe(45360 - 20000 - creditReturn.creditTotal);

    const blocked = await h
      .http()
      .post(api(`/supplier-invoices/${invoice.id}/void`))
      .set(T())
      .send({ reason: 'Wrong' });
    expect(blocked.status).toBe(409);
    expect(blocked.body.error.code).toBe('invoice_has_payments');

    const voided = await h
      .http()
      .post(api(`/supplier-payments/${pay.body.id}/void`))
      .set(T())
      .set(key())
      .send({ reason: 'Sent to the wrong account' })
      .expect(200);
    expect(voided.body.status).toBe('voided');
    const both = await entries(pay.body.id);
    expect(both).toHaveLength(2);
    expect(net(both, 'cash_in_bank')).toBe(0);
    expect(net(both, 'accounts_payable')).toBe(0);
    const after = await h
      .http()
      .get(api(`/suppliers/${supplier}/payables`))
      .set(T())
      .expect(200);
    expect(after.body.openInvoices[0].open).toBe(45360);
    expect(after.body.credits[0].open).toBe(creditReturn.creditTotal);
  });
});

describe('expenses', () => {
  let category: { id: string; accountId: string };

  beforeAll(async () => {
    const cats = await h.http().get(api('/expense-categories')).set(T()).expect(200);
    category = cats.body.items[0];
  });

  it('records a paid expense with input VAT, and attaches a receipt photo', async () => {
    const e = await h
      .http()
      .post(api('/expenses'))
      .set(T())
      .set(key())
      .send({
        expenseDate: new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Manila' }).format(new Date()),
        branchId: branch,
        categoryId: category.id,
        payee: 'Meralco',
        description: 'Electricity',
        amount: 11200,
        vatAmount: 1200,
        paidFromAccountId: acct('cash_on_hand'),
      })
      .expect(201);
    expect(e.body).toMatchObject({ status: 'paid' });
    expect(e.body.number).toMatch(/^EXP-/);
    const [j] = await entries(e.body.id);
    balanced(j!);
    expect(j!.lines.find((l) => l.accountId === category.accountId)!.debit).toBe(10000);
    expect(net([j!], 'input_vat')).toBe(1200);
    expect(net([j!], 'cash_on_hand')).toBe(-11200);

    const bad = await h
      .http()
      .post(api(`/expenses/${e.body.id}/receipt`))
      .set(T())
      .set('Content-Type', 'image/jpeg')
      .send(PNG);
    expect(bad.status).toBe(400);
    const withPhoto = await h
      .http()
      .post(api(`/expenses/${e.body.id}/receipt`))
      .set(T())
      .set('Content-Type', 'image/png')
      .send(PNG);
    expect(withPhoto.status).toBe(201);
    expect(withPhoto.body.receiptUrl).toBeTruthy();
  });

  it('keeps a bill unpaid, pays it later, and reverses everything on void', async () => {
    const bill = await h
      .http()
      .post(api('/expenses'))
      .set(T(manager))
      .set(key())
      .send({
        expenseDate: new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Manila' }).format(new Date()),
        branchId: branch,
        categoryId: category.id,
        supplierId: supplier,
        description: 'Tank cleaning service',
        amount: 5000,
        dueDate: '2099-01-31',
      })
      .expect(201);
    expect(bill.body.status).toBe('unpaid');
    let list = await entries(bill.body.id);
    expect(net(list, 'bills_payable')).toBe(-5000);

    const aging = await h.http().get(api('/payables/aging')).set(T()).expect(200);
    expect(aging.body.bills.items.some((b: { expenseId: string }) => b.expenseId === bill.body.id)).toBe(
      true,
    );

    const paid = await h
      .http()
      .post(api(`/expenses/${bill.body.id}/pay`))
      .set(T())
      .set(key())
      .send({ paidFromAccountId: acct('cash_in_bank') })
      .expect(200);
    expect(paid.body.status).toBe('paid');
    list = await entries(bill.body.id);
    expect(net(list, 'bills_payable')).toBe(0);
    expect(net(list, 'cash_in_bank')).toBe(-5000);

    const voided = await h
      .http()
      .post(api(`/expenses/${bill.body.id}/void`))
      .set(T())
      .set(key())
      .send({ reason: 'Duplicate' })
      .expect(200);
    expect(voided.body.status).toBe('voided');
    list = await entries(bill.body.id);
    expect(list).toHaveLength(4);
    for (const k of ['bills_payable', 'cash_in_bank', 'input_vat']) expect(net(list, k)).toBe(0);
    expect(
      list
        .flatMap((x) => x.lines)
        .filter((l) => l.accountId === category.accountId)
        .reduce((a, l) => a + l.debit - l.credit, 0),
    ).toBe(0);
  });
});

describe('manual journals and the month lock', () => {
  it('posts a balanced entry, refuses an unbalanced one, and reverses it once', async () => {
    const date = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Manila' }).format(new Date());
    const unbalanced = await h
      .http()
      .post(api('/journals'))
      .set(T())
      .set(key())
      .send({
        entryDate: date,
        memo: 'Wrong',
        lines: [
          { accountId: acct('card_receivables'), credit: 1000 },
          { accountId: acct('cash_in_bank'), debit: 900 },
        ],
      });
    expect(unbalanced.status).toBe(400);

    const made = await h
      .http()
      .post(api('/journals'))
      .set(T())
      .set(key())
      .send({
        entryDate: date,
        memo: 'Card settlement',
        lines: [
          { accountId: acct('cash_in_bank'), debit: 9800, branchId: branch },
          { accountId: acct('card_receivables'), credit: 10000 },
          { accountId: acct('cash_short_over'), debit: 200, memo: 'Bank fee' },
        ],
      })
      .expect(201);
    expect(made.body).toMatchObject({ sourceType: 'manual', total: 10000 });
    expect(made.body.number).toMatch(/^JE-/);

    const rev = await h
      .http()
      .post(api(`/journals/${made.body.id}/reverse`))
      .set(T())
      .set(key())
      .send({ memo: 'Posted twice' })
      .expect(201);
    expect(rev.body.reversesEntryId).toBe(made.body.id);
    expect(rev.body.lines.find((l: Line) => l.accountId === acct('cash_in_bank')).credit).toBe(9800);
    const again = await h
      .http()
      .post(api(`/journals/${made.body.id}/reverse`))
      .set(T())
      .set(key())
      .send({ memo: 'Again' });
    expect(again.status).toBe(409);

    // Entries from documents are corrected through the document.
    const auto = (await h.http().get(api('/journals')).query({ sourceType: 'sale' }).set(T()).expect(200))
      .body.items[0];
    const refused = await h
      .http()
      .post(api(`/journals/${auto.id}/reverse`))
      .set(T())
      .set(key())
      .send({ memo: 'No' });
    expect(refused.body.error.code).toBe('validation_failed');
  });

  it('locks only through a past month end; refuses manual entries and expenses there; moves automatic entries to the first open day', async () => {
    const { end, firstOpen, mid } = lastMonthEnd();
    const notEnd = await h
      .http()
      .put(api('/finance/lock'))
      .set(T())
      .send({ lockedThrough: mid, reason: null });
    expect(notEnd.body.error.code).toBe('validation_failed');
    const locked = await h
      .http()
      .put(api('/finance/lock'))
      .set(T())
      .send({ lockedThrough: end, reason: 'Month closed' })
      .expect(200);
    expect(locked.body.lockedThrough).toBe(end);

    const manual = await h
      .http()
      .post(api('/journals'))
      .set(T())
      .set(key())
      .send({
        entryDate: mid,
        memo: 'Late',
        lines: [
          { accountId: acct('cash_in_bank'), debit: 100 },
          { accountId: acct('other_income'), credit: 100 },
        ],
      });
    expect(manual.status).toBe(409);
    expect(manual.body.error.code).toBe('period_locked');

    const cats = await h.http().get(api('/expense-categories')).set(T()).expect(200);
    const exp = await h
      .http()
      .post(api('/expenses'))
      .set(T())
      .set(key())
      .send({
        expenseDate: mid,
        categoryId: cats.body.items[0].id,
        description: 'Late receipt',
        amount: 1000,
        paidFromAccountId: acct('cash_on_hand'),
      });
    expect(exp.status).toBe(409);
    expect(exp.body.error.code).toBe('period_locked');

    const inv = await h
      .http()
      .post(api('/supplier-invoices'))
      .set(T())
      .send({ supplierId: supplier, number: 'SI-LATE', invoiceDate: mid, subtotal: 1000, taxAmount: 0 })
      .expect(201);
    const [e] = await entries(inv.body.id);
    expect(e).toMatchObject({ entryDate: firstOpen, originalDate: mid });

    const cashierTry = await h
      .http()
      .put(api('/finance/lock'))
      .set(T(cashier))
      .send({ lockedThrough: null, reason: null });
    expect(cashierTry.status).toBe(403);
    const reopened = await h
      .http()
      .put(api('/finance/lock'))
      .set(T())
      .send({ lockedThrough: null, reason: 'Adjustment found' })
      .expect(200);
    expect(reopened.body.lockedThrough).toBeNull();
  });
});

describe('ledgers, permissions and isolation', () => {
  it('has a trial balance that nets to zero and an account ledger that runs to its balance', async () => {
    const tb = await h.http().get(api('/finance/trial-balance')).set(T()).expect(200);
    expect(tb.body.totals.debit).toBe(tb.body.totals.credit);
    expect(tb.body.totals.closing).toBe(0);
    expect(tb.body.rows.length).toBeGreaterThan(5);

    const ledger = await h
      .http()
      .get(api(`/gl-accounts/${acct('cash_in_bank')}/ledger`))
      .set(T())
      .expect(200);
    const last = ledger.body.lines.at(-1);
    expect(last.balance).toBe(ledger.body.closing);
    expect(ledger.body.account.balance).toBe(ledger.body.closing);
  });

  it('keeps system accounts and the type of a used account', async () => {
    const archive = await h
      .http()
      .patch(api(`/gl-accounts/${acct('sales')}`))
      .set(T())
      .send({ status: 'archived' });
    expect(archive.status).toBe(400);
    expect(archive.body.error.code).toBe('validation_failed');
    const retype = await h
      .http()
      .patch(api(`/gl-accounts/${acct('inventory')}`))
      .set(T())
      .send({ subtype: 'operating_expense' });
    expect(retype.status).toBe(409);
    expect(retype.body.error.code).toBe('account_in_use');
    const same = await h.http().get(api('/gl-accounts')).set(T()).expect(200);
    expect(same.body.items.find((a: { id: string }) => a.id === acct('inventory'))).toMatchObject({
      type: 'asset',
      status: 'active',
      used: true,
    });
  });

  it('has every entry balanced in the database', async () => {
    const rows = await h.owner.db.execute<{ entry_id: string }>(sql`
      select l.entry_id from journal_entry_lines l
      join journal_entries e on e.id = l.entry_id
      where e.tenant_id = ${tenant}::uuid
      group by l.entry_id having sum(l.debit) <> sum(l.credit)`);
    expect(rows).toEqual([]);
    const audit = await h.owner.db.execute<{ n: string }>(sql`
      select count(*)::text as n from audit_logs where tenant_id = ${tenant}::uuid and action like 'journal.%'`);
    expect(Number(audit[0]!.n)).toBeGreaterThan(0);
  });

  it('keeps the books from cashiers, lets a branch manager record expenses, and hides them from other shops', async () => {
    const res = await h.http().get(api('/journals')).set(T(cashier));
    expect(res.status).toBe(403);
    const tb = await h.http().get(api('/finance/trial-balance')).set(T(cashier));
    expect(tb.status).toBe(403);
    await h.http().get(api('/expenses')).set(T(manager)).expect(200);

    const some = (await h.http().get(api('/journals')).set(T()).expect(200)).body.items[0];
    const other = await signUp(h, 'other');
    const otherTenant = await createTenant(h, other, 'Other Books');
    const theirs = await h.http().get(api('/gl-accounts')).set(asTenant(other, otherTenant)).expect(200);
    expect(theirs.body.items.some((a: { id: string }) => a.id === acct('cash_on_hand'))).toBe(false);
    await h
      .http()
      .get(api(`/journals/${some.id}`))
      .set(asTenant(other, otherTenant))
      .expect(404);
    const list = await h.http().get(api('/journals')).set(asTenant(other, otherTenant)).expect(200);
    expect(list.body.items.some((e: { id: string }) => e.id === some.id)).toBe(false);
  });
});
