import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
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
let tenant: string;
let branch: string;
let store: string;
let terminal: string;
let session: string;

const api = (path: string) => `/api/v1${path}`;
const T = (u: SignedIn = owner) => asTenant(u, tenant);
const key = () => ({ 'Idempotency-Key': randomUUID() });

beforeAll(async () => {
  h = await startHarness();
  owner = await signUp(h, 'owner');
  tenant = await createTenant(h, owner, 'Customer Shop');
  branch = (await h.http().get(api('/branches')).set(T()).expect(200)).body.items[0].id;
  store = (await h.http().get(api('/warehouses')).set(T()).expect(200)).body.items[0].id;
  const cashierRole = await roleIdByKey(h, owner, tenant, 'cashier');
  cashier = await addMember(h, owner, tenant, { roleIds: [cashierRole], allBranches: true });
  await h
    .http()
    .put(api('/pos/settings'))
    .set(T())
    .send({
      registeredName: 'Customer Shop Inc.',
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
      .send({ code: 'C1', name: 'Counter', branchId: branch, warehouseId: store })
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
});
afterAll(async () => {
  await h.close();
});

let skuN = 0;
/** A product at ₱500.00 (VAT included) with `stock` units at ₱200.00 each. */
async function item(stock = 50, price = 50000) {
  skuN += 1;
  const res = await h
    .http()
    .post(api('/products'))
    .set(T())
    .send({ name: `Customer item ${skuN}`, variants: [{ sku: `CRM-${skuN}`, price }] })
    .expect(201);
  const variantId = res.body.variants[0].id as string;
  await h
    .http()
    .post(api('/inventory/adjustments'))
    .set(T())
    .send({ warehouseId: store, reason: 'opening', lines: [{ variantId, quantity: stock, unitCost: 20000 }] })
    .expect(201);
  return { variantId, productId: res.body.id as string };
}

let customerN = 0;
async function customer(body: Record<string, unknown> = {}) {
  customerN += 1;
  return (
    await h
      .http()
      .post(api('/customers'))
      .set(T())
      .send({ name: `Customer ${customerN}`, ...body })
      .expect(201)
  ).body;
}

function sell(body: Record<string, unknown>, status = 201, user = owner) {
  return h
    .http()
    .post(api('/sales'))
    .set(T(user))
    .set(key())
    .send({ terminalId: terminal, ...body })
    .expect(status);
}

async function points(customerId: string): Promise<number> {
  return (
    await h
      .http()
      .get(api(`/customers/${customerId}/loyalty`))
      .set(T())
      .expect(200)
  ).body.points;
}

async function lastInvoiceNo(): Promise<number> {
  return (
    await h
      .http()
      .get(api(`/pos/terminals/${terminal}`))
      .set(T())
      .expect(200)
  ).body.lastInvoiceNo;
}

/** Customer balances equal the sums of their ledgers. */
async function balancesMatch() {
  const rows = await h.owner.db.execute<{ bad: string }>(sql`
    select count(*) as bad from customer_balances b
    where b.tenant_id = ${tenant}
      and (b.points <> (select coalesce(sum(points), 0) from loyalty_transactions t where t.customer_id = b.customer_id)
        or b.account <> (select coalesce(sum(amount), 0) from customer_account_entries e where e.customer_id = b.customer_id))`);
  return Number(rows[0]!.bad) === 0;
}

describe('Customers', () => {
  it('keeps customer records with addresses and consent', async () => {
    const c = await customer({
      name: 'Liza Ramos',
      email: 'Liza@Example.test',
      phone: '+63 917 555 0142',
      marketingOptIn: true,
      address: { line1: '12 Mabini St.', city: 'Quezon City', province: 'Metro Manila', postalCode: '1100' },
    });
    expect(c.code).toMatch(/^CUS-\d{6}$/);
    expect(c).toMatchObject({
      email: 'liza@example.test',
      points: 0,
      accountBalance: 0,
      classification: 'retail',
    });
    expect(c.marketingOptInAt).not.toBeNull();
    expect(c.addresses).toEqual([expect.objectContaining({ line1: '12 Mabini St.', isDefault: true })]);

    const dup = await h
      .http()
      .post(api('/customers'))
      .set(T())
      .send({ name: 'Other', email: 'liza@example.test' });
    expect(dup.status).toBe(409);
    expect(dup.body.error.code).toBe('customer_exists');

    const found = await h.http().get(api('/customers')).query({ q: 'liza' }).set(T()).expect(200);
    expect(found.body.items.map((i: { id: string }) => i.id)).toContain(c.id);

    const off = await h
      .http()
      .patch(api(`/customers/${c.id}`))
      .set(T())
      .send({ marketingOptIn: false, classification: 'vip' })
      .expect(200);
    expect(off.body).toMatchObject({ marketingOptIn: false, marketingOptInAt: null, classification: 'vip' });

    const second = await h
      .http()
      .post(api(`/customers/${c.id}/addresses`))
      .set(T())
      .send({ label: 'Shop', line1: '3 Rizal Ave.', isDefault: true })
      .expect(201);
    expect(second.body.addresses.filter((a: { isDefault: boolean }) => a.isDefault)).toHaveLength(1);
    expect(second.body.addresses[0]).toMatchObject({ line1: '3 Rizal Ave.', isDefault: true });

    const audit = await h.owner.db.execute<{ n: string }>(sql`
      select count(*) as n from audit_logs where tenant_id = ${tenant} and entity_id = ${c.id}
        and action in ('customer.created', 'customer.updated', 'customer.address_added')`);
    expect(Number(audit[0]!.n)).toBe(3);
  });

  it('lets a cashier find and quickly add customers at the till, and nothing more', async () => {
    expect((await h.http().post(api('/customers')).set(T(cashier)).send({ name: 'X' })).status).toBe(403);
    expect((await h.http().get(api('/customers')).set(T(cashier))).status).toBe(403);
    const quick = await h
      .http()
      .post(api('/pos/customers'))
      .set(T(cashier))
      .send({ name: 'Walk-in Ben', phone: '0917 555 0199' })
      .expect(201);
    expect(quick.body).toMatchObject({ name: 'Walk-in Ben', points: 0, creditAvailable: null });
    const look = await h
      .http()
      .get(api('/pos/customers'))
      .query({ q: '555 0199' })
      .set(T(cashier))
      .expect(200);
    expect(look.body.items[0].id).toBe(quick.body.id);
    const credit = await h
      .http()
      .put(api(`/customers/${quick.body.id}/credit`))
      .set(T(cashier))
      .send({ creditLimit: 100000, paymentTermsDays: 30, creditHold: false });
    expect(credit.status).toBe(403);
  });
});

describe('Loyalty', () => {
  it('earns points on a sale and prints them on the receipt', async () => {
    const a = await item();
    const c = await customer({ tin: '111-222-333-00000', address: { line1: '5 Luna St.', city: 'Pasig' } });
    const sale = await sell({
      customerId: c.id,
      lines: [{ variantId: a.variantId, quantity: 2 }],
      payments: [{ method: 'cash', amount: 100000 }],
    });
    expect(sale.body).toMatchObject({
      customerId: c.id,
      customerName: c.name,
      customerTin: '111-222-333-00000',
      customerAddress: '5 Luna St., Pasig',
      pointsEarned: 10,
      pointsRedeemed: 0,
    });
    const receipt = await h
      .http()
      .get(api(`/sales/${sale.body.id}/receipt`))
      .set(T())
      .expect(200);
    expect(receipt.body.loyalty).toEqual({ pointsEarned: 10, pointsRedeemed: 0 });
    expect(await points(c.id)).toBe(10);
    const listed = await h.http().get(api('/sales')).query({ customerId: c.id }).set(T()).expect(200);
    expect(listed.body.items.map((s: { id: string }) => s.id)).toEqual([sale.body.id]);
    const detail = await h
      .http()
      .get(api(`/customers/${c.id}`))
      .set(T())
      .expect(200);
    expect(detail.body.stats).toMatchObject({ salesCount: 1, totalSpent: 100000 });
  });

  it('redeems whole points as a payment, never more than the customer holds', async () => {
    const a = await item();
    const c = await customer();
    await sell({
      customerId: c.id,
      lines: [{ variantId: a.variantId, quantity: 2 }],
      payments: [{ method: 'cash', amount: 100000 }],
    });
    const line = [{ variantId: a.variantId, quantity: 1 }];
    const quote = await h
      .http()
      .post(api('/sales/quote'))
      .set(T())
      .send({ terminalId: terminal, customerId: c.id, lines: line })
      .expect(200);
    expect(quote.body.loyalty).toEqual({ earnAmount: 10000, pointValue: 100, minRedeemPoints: 10 });

    const before = await lastInvoiceNo();
    const partial = await sell(
      {
        customerId: c.id,
        lines: line,
        payments: [
          { method: 'points', amount: 1050 },
          { method: 'cash', amount: 48950 },
        ],
      },
      422,
    );
    expect(partial.body.error.code).toBe('payment_invalid');
    const few = await sell(
      {
        customerId: c.id,
        lines: line,
        payments: [
          { method: 'points', amount: 500 },
          { method: 'cash', amount: 49500 },
        ],
      },
      422,
    );
    expect(few.body.error.code).toBe('payment_invalid');
    const tooMany = await sell(
      {
        customerId: c.id,
        lines: line,
        payments: [
          { method: 'points', amount: 2000 },
          { method: 'cash', amount: 48000 },
        ],
      },
      409,
    );
    expect(tooMany.body.error.code).toBe('points_insufficient');
    const noCustomer = await sell({ lines: line, payments: [{ method: 'points', amount: 50000 }] }, 422);
    expect(noCustomer.body.error.code).toBe('payment_invalid');
    expect(await lastInvoiceNo()).toBe(before);

    const paid = await sell({
      customerId: c.id,
      lines: line,
      payments: [
        { method: 'points', amount: 1000 },
        { method: 'cash', amount: 49000 },
      ],
    });
    expect(paid.body).toMatchObject({ pointsRedeemed: 10, pointsEarned: 4 });
    expect(paid.body.payments.map((p: { method: string }) => p.method).sort()).toEqual(['cash', 'points']);
    expect(await points(c.id)).toBe(4);

    // Voiding gives the 10 points back and takes the 4 earned.
    await h
      .http()
      .post(api(`/sales/${paid.body.id}/void`))
      .set(T())
      .set(key())
      .send({ reason: 'Wrong customer' })
      .expect(200);
    expect(await points(c.id)).toBe(10);
    expect(await balancesMatch()).toBe(true);
  });

  it('gives points back first on a return and takes back points earned in proportion', async () => {
    const a = await item();
    const c = await customer();
    await h
      .http()
      .post(api(`/customers/${c.id}/loyalty/adjustments`))
      .set(T())
      .set(key())
      .send({ points: 10, reason: 'Welcome gift' })
      .expect(200);
    const sale = await sell({
      customerId: c.id,
      lines: [{ variantId: a.variantId, quantity: 2 }],
      payments: [
        { method: 'points', amount: 1000 },
        { method: 'cash', amount: 99000 },
      ],
    });
    expect(sale.body).toMatchObject({ pointsRedeemed: 10, pointsEarned: 9 });
    expect(await points(c.id)).toBe(9);

    const refund = (body: Record<string, unknown>) =>
      h
        .http()
        .post(api(`/sales/${sale.body.id}/refund`))
        .set(T())
        .set(key())
        .send({ terminalId: terminal, reason: 'Changed mind', refundMethod: 'cash', ...body })
        .expect(201);
    const first = await refund({ lines: [{ saleLineId: sale.body.lines[0].id, quantity: 1 }] });
    expect(first.body).toMatchObject({
      refundTotal: 50000,
      pointsRefund: 1000,
      pointsReturned: 10,
      accountRefund: 0,
      pointsReversed: 5,
    });
    expect(await points(c.id)).toBe(14);
    const slip = await h
      .http()
      .get(api(`/sale-returns/${first.body.id}/receipt`))
      .set(T())
      .expect(200);
    expect(slip.body.payments).toEqual([
      { method: 'points', amount: 1000, reference: null },
      { method: 'cash', amount: 49000, reference: null },
    ]);

    const second = await refund({ lines: [{ saleLineId: sale.body.lines[0].id, quantity: 1 }] });
    expect(second.body).toMatchObject({ pointsRefund: 0, pointsReturned: 0, pointsReversed: 4 });
    expect(await points(c.id)).toBe(10);

    const x = await h
      .http()
      .get(api(`/cash-sessions/${session}/x-reading`))
      .set(T())
      .expect(200);
    const pointsNet = x.body.payments.find((p: { method: string }) => p.method === 'points');
    expect(pointsNet?.amount ?? 0).toBe(0);
    expect(await balancesMatch()).toBe(true);
  });

  it('expires points past their date before the next posting', async () => {
    const c = await customer();
    await h.owner.db.execute(sql`
      insert into loyalty_transactions (tenant_id, customer_id, kind, points, expires_at)
      values (${tenant}, ${c.id}, 'opening', 7, now() - interval '1 day')`);
    await h.owner.db.execute(sql`
      insert into customer_balances (tenant_id, customer_id, points) values (${tenant}, ${c.id}, 7)
      on conflict (customer_id) do update set points = customer_balances.points + 7`);
    expect(await points(c.id)).toBe(0);
    const adj = await h
      .http()
      .post(api(`/customers/${c.id}/loyalty/adjustments`))
      .set(T())
      .set(key())
      .send({ points: 5, reason: 'Goodwill' })
      .expect(200);
    expect(adj.body.points).toBe(5);
    // The expiry and the adjustment are written in one transaction, so their order is not fixed.
    expect(adj.body.items.map((i: { kind: string; points: number }) => [i.kind, i.points])).toEqual(
      expect.arrayContaining([
        ['adjustment', 5],
        ['expiry', -7],
        ['opening', 7],
      ]),
    );
    expect(adj.body.items).toHaveLength(3);
    const events = await h.owner.db.execute<{ n: string }>(sql`
      select count(*) as n from outbox_events where tenant_id = ${tenant} and type = 'loyalty.points_expired'
        and payload->>'customerId' = ${c.id}`);
    expect(Number(events[0]!.n)).toBe(1);
    const negative = await h
      .http()
      .post(api(`/customers/${c.id}/loyalty/adjustments`))
      .set(T())
      .set(key())
      .send({ points: -6, reason: 'Too many' });
    expect(negative.status).toBe(409);
    expect(negative.body.error.code).toBe('points_insufficient');
  });

  it('does not archive a customer who holds points', async () => {
    const c = await customer();
    await h
      .http()
      .post(api(`/customers/${c.id}/loyalty/adjustments`))
      .set(T())
      .set(key())
      .send({ points: 3, reason: 'Test' })
      .expect(200);
    const res = await h
      .http()
      .patch(api(`/customers/${c.id}`))
      .set(T())
      .send({ status: 'archived' });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('balance_outstanding');
  });
});

describe('Customer accounts', () => {
  it('sells on account within the limit, collects oldest first, credits returns and voids', async () => {
    const a = await item();
    const c = await customer({ classification: 'wholesale' });
    const noCredit = await sell(
      {
        customerId: c.id,
        lines: [{ variantId: a.variantId, quantity: 1 }],
        payments: [{ method: 'account', amount: 50000 }],
      },
      409,
    );
    expect(noCredit.body.error.code).toBe('credit_unavailable');

    await h
      .http()
      .put(api(`/customers/${c.id}/credit`))
      .set(T())
      .send({ creditLimit: 100000, paymentTermsDays: 30, creditHold: false })
      .expect(200);
    const look = await h.http().get(api('/pos/customers')).query({ q: c.code }).set(T(cashier)).expect(200);
    expect(look.body.items[0]).toMatchObject({ id: c.id, creditAvailable: 100000 });

    const one = [{ variantId: a.variantId, quantity: 1 }];
    const two = [{ variantId: a.variantId, quantity: 2 }];
    const s1 = await sell(
      { customerId: c.id, lines: one, payments: [{ method: 'account', amount: 50000 }] },
      201,
      cashier,
    );
    const before = await lastInvoiceNo();
    const over = await sell(
      { customerId: c.id, lines: two, payments: [{ method: 'account', amount: 100000 }] },
      409,
    );
    expect(over.body.error.code).toBe('credit_limit_exceeded');
    expect(await lastInvoiceNo()).toBe(before);
    const s2 = await sell({
      customerId: c.id,
      lines: two,
      payments: [
        { method: 'account', amount: 50000 },
        { method: 'cash', amount: 50000 },
      ],
    });

    const account = await h
      .http()
      .get(api(`/customers/${c.id}/account`))
      .set(T())
      .expect(200);
    expect(account.body.credit).toMatchObject({
      creditLimit: 100000,
      balance: 100000,
      available: 0,
      overdue: 0,
    });
    expect(account.body.aging).toMatchObject({ current: 100000, total: 100000 });
    expect(account.body.openItems).toHaveLength(2);
    const due = new Date(Date.now() + 30 * 86_400_000).toISOString().slice(0, 10);
    expect([due, new Date(Date.now() + 29 * 86_400_000).toISOString().slice(0, 10)]).toContain(
      account.body.openItems[0].dueDate,
    );

    await h
      .http()
      .put(api(`/customers/${c.id}/credit`))
      .set(T())
      .send({ creditLimit: 200000, paymentTermsDays: 30, creditHold: true })
      .expect(200);
    const held = await sell(
      { customerId: c.id, lines: one, payments: [{ method: 'account', amount: 50000 }] },
      409,
    );
    expect(held.body.error.code).toBe('credit_unavailable');
    await h
      .http()
      .put(api(`/customers/${c.id}/credit`))
      .set(T())
      .send({ creditLimit: 100000, paymentTermsDays: 30, creditHold: false })
      .expect(200);

    const tooMuch = await h
      .http()
      .post(api('/customer-payments'))
      .set(T())
      .set(key())
      .send({ customerId: c.id, amount: 100001, method: 'cash' });
    expect(tooMuch.status).toBe(422);
    expect(tooMuch.body.error.code).toBe('allocation_invalid');
    const pay = await h
      .http()
      .post(api('/customer-payments'))
      .set(T())
      .set(key())
      .send({ customerId: c.id, amount: 60000, method: 'bank_transfer', reference: 'BDO-1' })
      .expect(201);
    expect(pay.body.number).toMatch(/^CR-\d{6}$/);
    expect(pay.body.allocations.map((x: { amount: number }) => x.amount)).toEqual([50000, 10000]);

    // The first sale's charge is paid, so it can no longer be voided.
    const v = await h
      .http()
      .post(api(`/sales/${s1.body.id}/void`))
      .set(T())
      .set(key())
      .send({ reason: 'Test' });
    expect(v.status).toBe(409);
    expect(v.body.error.code).toBe('sale_not_voidable');

    // Returning one of the second sale's units credits what is open on its charge, the rest in cash.
    const ret = await h
      .http()
      .post(api(`/sales/${s2.body.id}/refund`))
      .set(T())
      .set(key())
      .send({
        terminalId: terminal,
        reason: 'Damaged',
        refundMethod: 'cash',
        lines: [{ saleLineId: s2.body.lines[0].id, quantity: 1, restock: false }],
      })
      .expect(201);
    expect(ret.body).toMatchObject({ refundTotal: 50000, accountRefund: 40000, pointsRefund: 0 });
    let detail = await h
      .http()
      .get(api(`/customers/${c.id}`))
      .set(T())
      .expect(200);
    expect(detail.body.accountBalance).toBe(0);

    // Voiding the collection reopens both charges; the first sale can then be voided.
    await h
      .http()
      .post(api(`/customer-payments/${pay.body.id}/void`))
      .set(T())
      .set(key())
      .send({ reason: 'Bounced' })
      .expect(200);
    detail = await h
      .http()
      .get(api(`/customers/${c.id}`))
      .set(T())
      .expect(200);
    expect(detail.body.accountBalance).toBe(60000);
    await h
      .http()
      .post(api(`/sales/${s1.body.id}/void`))
      .set(T())
      .set(key())
      .send({ reason: 'Cancelled order' })
      .expect(200);

    const statement = await h
      .http()
      .get(api(`/customers/${c.id}/account/statement`))
      .set(T())
      .expect(200);
    expect(statement.body.entries.map((e: { kind: string }) => e.kind)).toEqual([
      'charge',
      'charge',
      'payment',
      'return_credit',
      'payment_void',
      'void',
    ]);
    expect(statement.body.closingBalance).toBe(10000);
    const aging = await h.http().get(api('/receivables/aging')).set(T()).expect(200);
    expect(aging.body.customers.find((x: { customerId: string }) => x.customerId === c.id)).toMatchObject({
      total: 10000,
      current: 10000,
    });

    const x = await h
      .http()
      .get(api(`/cash-sessions/${session}/x-reading`))
      .set(T())
      .expect(200);
    expect(x.body.payments.find((p: { method: string }) => p.method === 'account')).toBeDefined();
    expect(await balancesMatch()).toBe(true);
  });

  it('records opening balances and write-offs against open items', async () => {
    const c = await customer();
    await h
      .http()
      .put(api(`/customers/${c.id}/credit`))
      .set(T())
      .send({ creditLimit: 500000, paymentTermsDays: 15, creditHold: false })
      .expect(200);
    const opened = await h
      .http()
      .post(api(`/customers/${c.id}/account/adjustments`))
      .set(T())
      .set(key())
      .send({ kind: 'opening', amount: 25000, reason: 'Balance from the old system', dueDate: '2026-01-31' })
      .expect(200);
    expect(opened.body.credit.overdue).toBe(25000);
    expect(opened.body.aging.total).toBe(25000);
    const item0 = opened.body.openItems[0];
    const tooBig = await h
      .http()
      .post(api(`/customers/${c.id}/account/adjustments`))
      .set(T())
      .set(key())
      .send({ amount: -30000, reason: 'Write-off', appliesToEntryId: item0.entryId });
    expect(tooBig.status).toBe(422);
    const off = await h
      .http()
      .post(api(`/customers/${c.id}/account/adjustments`))
      .set(T())
      .set(key())
      .send({ amount: -5000, reason: 'Discount agreed', appliesToEntryId: item0.entryId })
      .expect(200);
    expect(off.body.credit.balance).toBe(20000);
    expect(off.body.openItems[0].open).toBe(20000);
  });

  it('never lets two sales at once take a customer over the limit', async () => {
    const a = await item();
    const c = await customer();
    await h
      .http()
      .put(api(`/customers/${c.id}/credit`))
      .set(T())
      .send({ creditLimit: 50000, paymentTermsDays: 0, creditHold: false })
      .expect(200);
    const body = {
      terminalId: terminal,
      customerId: c.id,
      lines: [{ variantId: a.variantId, quantity: 1 }],
      payments: [{ method: 'account', amount: 50000 }],
    };
    const results = await Promise.all(
      [0, 1].map(() => h.http().post(api('/sales')).set(T()).set(key()).send(body)),
    );
    expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
    expect(await balancesMatch()).toBe(true);
  });
});

describe('Price lists', () => {
  it('prices a customer’s lines from their list, by volume tier, without promotions', async () => {
    const a = await item();
    await h
      .http()
      .post(api('/pos/promotions'))
      .set(T())
      .send({ name: '10% off', kind: 'percent', value: 1000, scope: 'variant', targetId: a.variantId })
      .expect(201);
    const list = await h.http().post(api('/price-lists')).set(T()).send({ name: 'Wholesale A' }).expect(201);
    await h
      .http()
      .post(api(`/price-lists/${list.body.id}/items`))
      .set(T())
      .send({ variantId: a.variantId, price: 42000 })
      .expect(201);
    const tiered = await h
      .http()
      .post(api(`/price-lists/${list.body.id}/items`))
      .set(T())
      .send({ variantId: a.variantId, minQuantity: 10, price: 40000 })
      .expect(201);
    expect(
      tiered.body.items.map((i: { minQuantity: number; price: number }) => [i.minQuantity, i.price]),
    ).toEqual([
      [1, 42000],
      [10, 40000],
    ]);
    const c = await customer({ classification: 'wholesale', priceListId: list.body.id });
    expect(c.priceListName).toBe('Wholesale A');

    const quote = (customerId: string | null, quantity: number) =>
      h
        .http()
        .post(api('/sales/quote'))
        .set(T(cashier))
        .send({ terminalId: terminal, customerId, lines: [{ variantId: a.variantId, quantity }] })
        .expect(200);
    expect((await quote(c.id, 2)).body.lines[0]).toMatchObject({
      unitPrice: 42000,
      priceListId: list.body.id,
      discountKind: 'none',
      net: 84000,
    });
    expect((await quote(c.id, 12)).body.lines[0]).toMatchObject({ unitPrice: 40000, net: 480000 });
    expect((await quote(null, 2)).body.lines[0]).toMatchObject({
      unitPrice: 50000,
      priceListId: null,
      discountKind: 'promotion',
      net: 90000,
    });
    const sale = await sell({
      customerId: c.id,
      lines: [{ variantId: a.variantId, quantity: 2 }],
      payments: [{ method: 'cash', amount: 84000 }],
    });
    expect(sale.body.lines[0]).toMatchObject({ unitPrice: 42000, priceListId: list.body.id });

    expect((await h.http().post(api('/price-lists')).set(T(cashier)).send({ name: 'Nope' })).status).toBe(
      403,
    );
  });
});

describe('Plans', () => {
  it('keeps credit and price lists to plans with wholesale', async () => {
    const other = await signUp(h, 'starter');
    const t2 = await createTenant(h, other, 'Starter Shop');
    await setPlan(h, t2, 'starter');
    const c = await h
      .http()
      .post(api('/customers'))
      .set(asTenant(other, t2))
      .send({ name: 'Ana' })
      .expect(201);
    const credit = await h
      .http()
      .put(api(`/customers/${c.body.id}/credit`))
      .set(asTenant(other, t2))
      .send({ creditLimit: 1000, paymentTermsDays: 0, creditHold: false });
    expect(credit.body.error.code).toBe('feature_not_in_plan');
    const lists = await h.http().get(api('/price-lists')).set(asTenant(other, t2));
    expect(lists.body.error.code).toBe('feature_not_in_plan');
    // Another tenant's customer is invisible.
    expect(
      (
        await h
          .http()
          .get(api(`/customers/${c.body.id}`))
          .set(T())
      ).status,
    ).toBe(404);
  });
});

describe('Customer import', () => {
  it('previews and applies customers with opening points and balances', async () => {
    const csv = [
      'name,email,phone,classification,address,city,opening_points,credit_limit,payment_terms_days,opening_balance',
      'Reef Traders,buy@reeftraders.test,0917 000 1111,wholesale,1 Pier Rd,Cebu,,50000.00,30,1250.50',
      'Mila Cruz,mila@example.test,,retail,,,25,,,',
    ].join('\n');
    const preview = await h
      .http()
      .post(api('/imports/customers'))
      .query({ mode: 'preview' })
      .set(T())
      .set('Content-Type', 'text/csv')
      .send(Buffer.from(csv))
      .expect(200);
    expect(preview.body).toMatchObject({ applied: false, errors: [], created: { customers: 2 } });
    const apply = await h
      .http()
      .post(api('/imports/customers'))
      .query({ mode: 'apply' })
      .set(T())
      .set('Content-Type', 'text/csv')
      .send(Buffer.from(csv))
      .expect(200);
    expect(apply.body.applied).toBe(true);
    const traders = (await h.http().get(api('/customers')).query({ q: 'Reef Traders' }).set(T()).expect(200))
      .body.items[0];
    expect(traders).toMatchObject({
      creditLimit: 5000000,
      accountBalance: 125050,
      classification: 'wholesale',
    });
    const mila = (
      await h.http().get(api('/customers')).query({ q: 'mila@example.test' }).set(T()).expect(200)
    ).body.items[0];
    expect(mila.points).toBe(25);

    const bad = await h
      .http()
      .post(api('/imports/customers'))
      .query({ mode: 'preview' })
      .set(T())
      .set('Content-Type', 'text/csv')
      .send(Buffer.from('name,email,opening_points\n,x@example.test,abc\nDup,mila@example.test,\n'))
      .expect(200);
    expect(bad.body.applied).toBe(false);
    expect(bad.body.errors.map((e: { row: number; column: string }) => `${e.row}:${e.column}`)).toEqual(
      expect.arrayContaining(['2:name', '2:opening_points', '3:email']),
    );
  });
});

describe('Offline tills', () => {
  it('refuses points and account payments in queued offline sales', async () => {
    const a = await item();
    const off = (
      await h
        .http()
        .post(api('/pos/terminals'))
        .set(T())
        .send({
          code: 'C2',
          name: 'Offline till',
          branchId: branch,
          warehouseId: store,
          offlineEnabled: true,
        })
        .expect(201)
    ).body.id;
    const s = (
      await h
        .http()
        .post(api('/cash-sessions'))
        .set(T())
        .set(key())
        .send({ terminalId: off, openingFloat: 0 })
        .expect(201)
    ).body.id;
    await h
      .http()
      .post(api(`/pos/terminals/${off}/invoice-blocks`))
      .set(T())
      .expect(200);
    const res = await h
      .http()
      .post(api('/pos/offline-sales'))
      .set(T())
      .set(key())
      .send({
        sales: [
          {
            clientUuid: randomUUID(),
            terminalId: off,
            sessionId: s,
            invoiceNo: 1,
            soldAt: new Date().toISOString(),
            cashierUserId: owner.userId,
            lines: [{ variantId: a.variantId, quantity: 1, unitPrice: 50000, discountKind: 'none' }],
            payments: [{ method: 'points', amount: 50000 }],
            total: 50000,
          },
        ],
      })
      .expect(200);
    expect(res.body.results[0]).toMatchObject({ status: 'rejected', error: { code: 'payment_invalid' } });
  });
});
