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

let h: Harness;
let owner: SignedIn;
let cashier: SignedIn;
let tenant: string;
let branch: string;
let store: string;
let terminal: string;

const api = (path: string) => `/api/v1${path}`;
const T = (u: SignedIn = owner) => asTenant(u, tenant);
const key = () => ({ 'Idempotency-Key': randomUUID() });

beforeAll(async () => {
  h = await startHarness();
  owner = await signUp(h, 'owner');
  tenant = await createTenant(h, owner, 'Till Shop');
  branch = (await h.http().get(api('/branches')).set(T()).expect(200)).body.items[0].id;
  store = (await h.http().get(api('/warehouses')).set(T()).expect(200)).body.items[0].id;
  const cashierRole = await roleIdByKey(h, owner, tenant, 'cashier');
  cashier = await addMember(h, owner, tenant, { roleIds: [cashierRole], allBranches: true });
  await h
    .http()
    .put(api('/pos/settings'))
    .set(T())
    .send({
      registeredName: 'Till Shop Corp.',
      tin: '123-456-789-00000',
      businessAddress: '1 Reef Road, Manila',
      vatRegistered: true,
      vatRateBp: 1200,
      scPwdEnabled: true,
      scPwdRateBp: 2000,
      paymentMethods: ['cash', 'card', 'gcash'],
      receiptFooter: 'Thank you',
    })
    .expect(200);
  terminal = (
    await h
      .http()
      .post(api('/pos/terminals'))
      .set(T())
      .send({ code: 'T1', name: 'Front till', branchId: branch, warehouseId: store, machineId: 'MIN-1' })
      .expect(201)
  ).body.id;
});
afterAll(async () => {
  await h.close();
});

let skuN = 0;
/** A product at ₱112.00 (VAT included) with `stock` units in the store at ₱50.00 each. */
async function item(stock: number, opts: { kind?: 'product' | 'service'; price?: number } = {}) {
  skuN += 1;
  const res = await h
    .http()
    .post(api('/products'))
    .set(T())
    .send({
      name: `Till item ${skuN}`,
      kind: opts.kind ?? 'product',
      variants: [{ sku: `TILL-${skuN}`, price: opts.price ?? 11200 }],
    })
    .expect(201);
  const variantId = res.body.variants[0].id as string;
  if (stock > 0)
    await h
      .http()
      .post(api('/inventory/adjustments'))
      .set(T())
      .send({
        warehouseId: store,
        reason: 'opening',
        lines: [{ variantId, quantity: stock, unitCost: 5000 }],
      })
      .expect(201);
  return { variantId, productId: res.body.id as string, sku: `TILL-${skuN}` };
}

async function onHand(variantId: string): Promise<number> {
  const res = await h.http().get(api('/inventory/stock')).query({ warehouseId: store }).set(T()).expect(200);
  return res.body.items.find((i: { variantId: string }) => i.variantId === variantId)?.onHand ?? 0;
}

async function openSession(user = owner, float = 100000) {
  return (
    await h
      .http()
      .post(api('/cash-sessions'))
      .set(T(user))
      .set(key())
      .send({ terminalId: terminal, openingFloat: float })
      .expect(201)
  ).body;
}

function sell(body: Record<string, unknown>, user = owner, status = 201, headers = key()) {
  return h
    .http()
    .post(api('/sales'))
    .set(T(user))
    .set(headers)
    .send({ terminalId: terminal, ...body })
    .expect(status);
}

async function ledgerMatches() {
  const rows = await h.owner.db.execute<{ bad: string }>(sql`
    select count(*) as bad from inventory_balances b
    left join (select variant_id, warehouse_id, sum(quantity) q, sum(value) v from inventory_movements
               where tenant_id = ${tenant} group by 1, 2) m
      on m.variant_id = b.variant_id and m.warehouse_id = b.warehouse_id
    where b.tenant_id = ${tenant} and (b.on_hand <> coalesce(m.q, 0) or b.value <> coalesce(m.v, 0))`);
  return Number(rows[0]!.bad) === 0;
}

describe('POS', () => {
  let session: string;
  let a: Awaited<ReturnType<typeof item>>;
  let firstSale: { id: string; invoiceNumber: string; lines: { id: string }[] };

  it('needs an open session and an idempotency key to sell', async () => {
    a = await item(10);
    const noKey = await h
      .http()
      .post(api('/sales'))
      .set(T())
      .send({ terminalId: terminal, lines: [{ variantId: a.variantId, quantity: 1 }] })
      .expect(400);
    expect(noKey.body.error.code).toBe('idempotency_required');
    const none = await sell({ lines: [{ variantId: a.variantId, quantity: 1 }] }, owner, 409);
    expect(none.body.error.code).toBe('session_required');
    session = (await openSession(cashier)).id;
    const again = await h
      .http()
      .post(api('/cash-sessions'))
      .set(T(cashier))
      .set(key())
      .send({ terminalId: terminal, openingFloat: 0 })
      .expect(409);
    expect(again.body.error.code).toBe('session_open');
  });

  it('prices, sells, numbers the invoice, takes stock out at cost and gives change', async () => {
    const quote = await h
      .http()
      .post(api('/sales/quote'))
      .set(T(cashier))
      .send({ terminalId: terminal, lines: [{ variantId: a.variantId, quantity: 2 }] })
      .expect(200);
    expect(quote.body).toMatchObject({ total: 22400, vatableSales: 20000, vatAmount: 2400 });

    const res = await sell(
      { lines: [{ variantId: a.variantId, quantity: 2 }], payments: [{ method: 'cash', amount: 50000 }] },
      cashier,
    );
    firstSale = res.body;
    expect(res.body).toMatchObject({
      invoiceNumber: '0000000001',
      status: 'completed',
      total: 22400,
      vatAmount: 2400,
      change: 27600,
      payments: [{ method: 'cash', amount: 22400, tendered: 50000 }],
      lines: [{ quantity: 2, gross: 22400, cost: 10000 }],
    });
    expect(await onHand(a.variantId)).toBe(8);
    expect(await ledgerMatches()).toBe(true);
    const events = await h.owner.db.execute<{ payload: { cost: number; total: number } }>(sql`
      select payload from outbox_events where tenant_id = ${tenant} and type = 'sale.completed'`);
    expect(events[0]!.payload).toMatchObject({ total: 22400, cost: 10000 });
  });

  it('replays a retried sale instead of selling twice', async () => {
    const headers = key();
    const body = {
      lines: [{ variantId: a.variantId, quantity: 1 }],
      payments: [{ method: 'cash', amount: 11200 }],
    };
    const one = await sell(body, cashier, 201, headers);
    const two = await sell(body, cashier, 201, headers);
    expect(two.body.id).toBe(one.body.id);
    expect(one.body.invoiceNumber).toBe('0000000002');
    expect(await onHand(a.variantId)).toBe(7);
  });

  it('refuses bad payments, missing stock and unpermitted discounts without using an invoice number', async () => {
    const lines = [{ variantId: a.variantId, quantity: 1 }];
    expect(
      (await sell({ lines, payments: [{ method: 'gcash', amount: 11200 }] }, cashier, 422)).body.error.code,
    ).toBe('payment_invalid');
    expect(
      (await sell({ lines, payments: [{ method: 'maya', amount: 11200, reference: 'M1' }] }, cashier, 422))
        .body.error.code,
    ).toBe('payment_invalid');
    expect(
      (await sell({ lines, payments: [{ method: 'cash', amount: 100 }] }, cashier, 422)).body.error.code,
    ).toBe('payment_short');
    expect(
      (
        await sell(
          {
            lines: [{ variantId: a.variantId, quantity: 100 }],
            payments: [{ method: 'cash', amount: 2_000_000 }],
          },
          cashier,
          409,
        )
      ).body.error.code,
    ).toBe('insufficient_stock');
    const discounted = [{ variantId: a.variantId, quantity: 1, discount: { kind: 'percent', value: 1000 } }];
    expect(
      (await sell({ lines: discounted, payments: [{ method: 'cash', amount: 11200 }] }, cashier, 403)).body
        .error.code,
    ).toBe('forbidden');
    const ok = await sell({
      lines: discounted,
      payments: [{ method: 'card', amount: 10080, reference: 'AUTH77' }],
    });
    expect(ok.body).toMatchObject({ invoiceNumber: '0000000003', total: 10080, discountTotal: 1120 });
  });

  it('applies promotions and the senior citizen discount', async () => {
    const b = await item(10);
    await h
      .http()
      .post(api('/pos/promotions'))
      .set(T())
      .send({
        name: 'Buy 3, ₱10 off each',
        kind: 'amount',
        value: 1000,
        scope: 'product',
        targetId: b.productId,
        minQuantity: 3,
      })
      .expect(201);
    const promo = await h
      .http()
      .post(api('/sales/quote'))
      .set(T(cashier))
      .send({ terminalId: terminal, lines: [{ variantId: b.variantId, quantity: 3 }] })
      .expect(200);
    expect(promo.body.lines[0]).toMatchObject({ discountKind: 'promotion', discount: 3000, net: 30600 });

    const senior = await sell(
      {
        lines: [{ variantId: b.variantId, quantity: 1, scPwd: true }],
        scPwd: { kind: 'senior', idNumber: 'OSCA-123', name: 'Lola Ana' },
        payments: [{ method: 'cash', amount: 8000 }],
      },
      cashier,
    );
    expect(senior.body).toMatchObject({
      total: 8000,
      scPwdDiscount: 2000,
      vatExemption: 1200,
      vatExemptSales: 8000,
      vatAmount: 0,
      scPwd: { kind: 'senior', idNumber: 'OSCA-123' },
    });
    const receipt = await h
      .http()
      .get(api(`/sales/${senior.body.id}/receipt`))
      .set(T(cashier))
      .expect(200);
    expect(receipt.body).toMatchObject({
      registeredName: 'Till Shop Corp.',
      tin: '123-456-789-00000',
      machineId: 'MIN-1',
      number: senior.body.invoiceNumber,
      totals: { total: 8000 },
    });
  });

  it('sells services without touching stock', async () => {
    const svc = await item(0, { kind: 'service', price: 50000 });
    const res = await sell(
      { lines: [{ variantId: svc.variantId, quantity: 1 }], payments: [{ method: 'cash', amount: 50000 }] },
      cashier,
    );
    expect(res.body.lines[0].cost).toBe(0);
  });

  it('refunds part of a line, then the rest, and puts the goods back at their cost', async () => {
    const refund = (lines: unknown[], status = 201) =>
      h
        .http()
        .post(api(`/sales/${firstSale.id}/refund`))
        .set(T())
        .set(key())
        .send({ terminalId: terminal, reason: 'Wrong size', refundMethod: 'cash', lines })
        .expect(status);
    const before = await onHand(a.variantId);
    const one = await refund([{ saleLineId: firstSale.lines[0]!.id, quantity: 1 }]);
    expect(one.body).toMatchObject({ returnNumber: '0000000001', refundTotal: 11200, vatAmount: 1200 });
    expect(await onHand(a.variantId)).toBe(before + 1);
    const over = await refund([{ saleLineId: firstSale.lines[0]!.id, quantity: 2 }], 422);
    expect(over.body.error.code).toBe('return_exceeds_sale');
    const damaged = await refund([{ saleLineId: firstSale.lines[0]!.id, quantity: 1, restock: false }]);
    expect(damaged.body.refundTotal).toBe(11200);
    expect(await onHand(a.variantId)).toBe(before + 1);
    const sale = await h
      .http()
      .get(api(`/sales/${firstSale.id}`))
      .set(T())
      .expect(200);
    expect(sale.body).toMatchObject({ returnedTotal: 22400, lines: [{ returnedQuantity: 2 }] });
    expect(await ledgerMatches()).toBe(true);
    // The restocked unit came back at the ₱50.00 it left at.
    const moves = await h.owner.db.execute<{ value: string }>(sql`
      select value from inventory_movements where tenant_id = ${tenant} and type = 'sale_return'`);
    expect(moves.map((m) => Number(m.value))).toEqual([5000]);
  });

  it('voids a sale while the session is open, once', async () => {
    const sale = await sell(
      { lines: [{ variantId: a.variantId, quantity: 2 }], payments: [{ method: 'cash', amount: 22400 }] },
      cashier,
    );
    const before = await onHand(a.variantId);
    const forbidden = await h
      .http()
      .post(api(`/sales/${sale.body.id}/void`))
      .set(T(cashier))
      .set(key())
      .send({ reason: 'x' })
      .expect(403);
    expect(forbidden.body.error.code).toBe('forbidden');
    const voided = await h
      .http()
      .post(api(`/sales/${sale.body.id}/void`))
      .set(T())
      .set(key())
      .send({ reason: 'Rang up twice' })
      .expect(200);
    expect(voided.body).toMatchObject({ status: 'voided', voidReason: 'Rang up twice' });
    expect(await onHand(a.variantId)).toBe(before + 2);
    const twice = await h
      .http()
      .post(api(`/sales/${sale.body.id}/void`))
      .set(T())
      .set(key())
      .send({ reason: 'again' })
      .expect(409);
    expect(twice.body.error.code).toBe('sale_not_voidable');
    expect(await ledgerMatches()).toBe(true);
  });

  it('keeps the cash drawer: pay-outs, X reading and close', async () => {
    await h
      .http()
      .post(api(`/cash-sessions/${session}/cash-movements`))
      .set(T(cashier))
      .set(key())
      .send({ kind: 'pay_out', amount: 5000, reason: 'Ice for fish bags' })
      .expect(201);
    const x = await h
      .http()
      .get(api(`/cash-sessions/${session}/x-reading`))
      .set(T(cashier))
      .expect(200);
    // Cash: 22400 + 11200 + 8000 + 50000 + 22400 (voided, excluded) ; refunds 22400 ; pay-out 5000.
    expect(x.body).toMatchObject({
      openingFloat: 100000,
      cashSales: 91600,
      cashRefunds: 22400,
      payOuts: 5000,
      expectedCash: 164200,
      voidCount: 1,
      voidTotal: 22400,
      returnCount: 2,
      seniorDiscount: 2000,
    });
    expect(x.body.netSales).toBe(
      x.body.grossSales - x.body.discountTotal - x.body.vatExemption - x.body.returnTotal,
    );
    const closed = await h
      .http()
      .post(api(`/cash-sessions/${session}/close`))
      .set(T(cashier))
      .set(key())
      .send({ countedCash: 164000, note: 'Short ₱2' })
      .expect(200);
    expect(closed.body).toMatchObject({ status: 'closed', expectedCash: 164200, countedCash: 164000 });
    const late = await sell(
      { lines: [{ variantId: a.variantId, quantity: 1 }], payments: [{ method: 'cash', amount: 11200 }] },
      cashier,
      409,
    );
    expect(late.body.error.code).toBe('session_required');
  });

  it('posts Z readings that carry the grand total and never repeat a sale', async () => {
    const z1 = await h
      .http()
      .post(api('/pos/z-readings'))
      .set(T())
      .set(key())
      .send({ terminalId: terminal })
      .expect(201);
    expect(z1.body).toMatchObject({
      zNumber: 1,
      firstInvoiceNumber: '0000000001',
      openingGrandTotal: 0,
      lastReturnNumber: '0000000002',
    });
    expect(z1.body.closingGrandTotal).toBe(z1.body.netSales);

    await openSession(owner, 0);
    const blocked = await h
      .http()
      .post(api('/pos/z-readings'))
      .set(T())
      .set(key())
      .send({ terminalId: terminal })
      .expect(409);
    expect(blocked.body.error.code).toBe('session_open');
    await sell({
      lines: [{ variantId: a.variantId, quantity: 1 }],
      payments: [{ method: 'cash', amount: 11200 }],
    });
    const t = await h
      .http()
      .get(api(`/pos/terminals/${terminal}`))
      .set(T())
      .expect(200);
    await h
      .http()
      .post(api(`/cash-sessions/${t.body.openSessionId}/close`))
      .set(T())
      .set(key())
      .send({ countedCash: 11200 })
      .expect(200);
    const z2 = await h
      .http()
      .post(api('/pos/z-readings'))
      .set(T())
      .set(key())
      .send({ terminalId: terminal })
      .expect(201);
    expect(z2.body).toMatchObject({
      zNumber: 2,
      salesCount: 1,
      netSales: 11200,
      returnCount: 0,
      openingGrandTotal: z1.body.closingGrandTotal,
      closingGrandTotal: z1.body.closingGrandTotal + 11200,
    });
  });

  it('keeps POS records unchangeable in the database', async () => {
    await expect(
      h.owner.db.execute(sql`update sales set total = 1 where tenant_id = ${tenant}`),
    ).rejects.toThrow();
    await expect(
      h.owner.db.execute(sql`delete from sale_lines where tenant_id = ${tenant}`),
    ).rejects.toThrow();
    await expect(
      h.owner.db.execute(sql`update z_readings set net_sales = 0 where tenant_id = ${tenant}`),
    ).rejects.toThrow();
    // A sale cannot take an invoice number the terminal has not issued.
    const s = await h.owner.db.execute<Record<string, unknown>>(sql`
      select * from sales where tenant_id = ${tenant} and status = 'completed' limit 1`);
    const r = s[0]!;
    await expect(
      h.owner.db.execute(sql`
        insert into sales (tenant_id, terminal_id, session_id, branch_id, warehouse_id, invoice_no, currency, subtotal,
          discount_total, sc_pwd_discount, vat_exemption, vatable_sales, vat_amount, vat_exempt_sales, zero_rated_sales,
          total, tendered, change)
        values (${tenant}, ${r.terminal_id as string}, ${r.session_id as string}, ${r.branch_id as string},
          ${r.warehouse_id as string}, 999, 'PHP', 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0)`),
    ).rejects.toThrow();
  });

  it('hides terminals and sales from members of other branches', async () => {
    const other = await h
      .http()
      .post(api('/branches'))
      .set(T())
      .send({ code: 'NORTH', name: 'North', timezone: 'Asia/Manila' })
      .expect(201);
    const role = await roleIdByKey(h, owner, tenant, 'branch_manager');
    const north = await addMember(h, owner, tenant, {
      roleIds: [role],
      allBranches: false,
      branchIds: [other.body.id],
    });
    expect(
      (
        await h
          .http()
          .get(api(`/pos/terminals/${terminal}`))
          .set(T(north))
          .expect(404)
      ).body.error.code,
    ).toBe('not_found');
    expect(
      (
        await h
          .http()
          .get(api(`/sales/${firstSale.id}`))
          .set(T(north))
          .expect(404)
      ).body.error.code,
    ).toBe('not_found');
    expect((await h.http().get(api('/sales')).set(T(north)).expect(200)).body.items).toHaveLength(0);
  });

  it('numbers parallel sales without gaps and never oversells', async () => {
    const c = await item(3);
    const opened = await openSession(owner, 0);
    const before = (
      await h
        .http()
        .get(api(`/pos/terminals/${terminal}`))
        .set(T())
        .expect(200)
    ).body.lastInvoiceNo;
    const results = await Promise.all(
      Array.from({ length: 5 }, () =>
        h
          .http()
          .post(api('/sales'))
          .set(T())
          .set(key())
          .send({
            terminalId: terminal,
            lines: [{ variantId: c.variantId, quantity: 1 }],
            payments: [{ method: 'cash', amount: 11200 }],
          }),
      ),
    );
    const ok = results.filter((r) => r.status === 201);
    expect(ok).toHaveLength(3);
    expect(
      results.filter((r) => r.status === 409).every((r) => r.body.error.code === 'insufficient_stock'),
    ).toBe(true);
    const numbers = ok.map((r) => Number(r.body.invoiceNumber)).sort((x, y) => x - y);
    expect(numbers).toEqual([before + 1, before + 2, before + 3]);
    expect(await onHand(c.variantId)).toBe(0);
    await h
      .http()
      .post(api(`/cash-sessions/${opened.id}/close`))
      .set(T())
      .set(key())
      .send({ countedCash: 33600 })
      .expect(200);
  });

  it('answers provider_not_configured for gateway payments', async () => {
    const res = await h
      .http()
      .post(api('/pos/payment-intents'))
      .set(T())
      .set(key())
      .send({ terminalId: terminal, method: 'gcash', amount: 1000 })
      .expect(503);
    expect(res.body.error.code).toBe('provider_not_configured');
  });
});

describe('POS for a seller not registered for VAT', () => {
  it('posts balanced journals: revenue is the total, with no VAT', async () => {
    await h
      .http()
      .put(api('/pos/settings'))
      .set(T())
      .send({
        registeredName: 'Till Shop Corp.',
        tin: '123-456-789-00000',
        businessAddress: '1 Reef Road, Manila',
        vatRegistered: false,
        vatRateBp: 1200,
        scPwdEnabled: true,
        scPwdRateBp: 2000,
        paymentMethods: ['cash', 'card', 'gcash'],
        receiptFooter: 'Thank you',
      })
      .expect(200);
    const x = await item(2);
    const opened = await openSession();
    const sale = await sell({
      lines: [{ variantId: x.variantId, quantity: 1 }],
      payments: [{ method: 'cash', amount: 20000 }],
    });
    expect(sale.body).toMatchObject({ total: 11200, vatAmount: 0, change: 8800 });
    await h
      .http()
      .post(api(`/sales/${sale.body.id}/refund`))
      .set(T())
      .set(key())
      .send({
        terminalId: terminal,
        reason: 'Changed mind',
        refundMethod: 'cash',
        lines: [{ saleLineId: sale.body.lines[0].id, quantity: 1 }],
      })
      .expect(201);
    const rows = await h.owner.db.execute<{ source_type: string; key: string; debit: string; credit: string }>(sql`
      select e.source_type, g.system_key as key, sum(l.debit) as debit, sum(l.credit) as credit
      from journal_entries e join journal_entry_lines l on l.entry_id = e.id join gl_accounts g on g.id = l.account_id
      where e.tenant_id = ${tenant} and (e.source_id = ${sale.body.id}::uuid
        or e.source_id in (select id from sale_returns where sale_id = ${sale.body.id}::uuid))
        and g.system_key in ('sales', 'sales_returns', 'output_vat')
      group by 1, 2 order by 1, 2`);
    // Zero lines are not stored, so no output VAT appears.
    expect(rows.map((r) => [r.source_type, r.key, Number(r.debit), Number(r.credit)])).toEqual([
      ['sale', 'sales', 0, 11200],
      ['sale_return', 'sales_returns', 11200, 0],
    ]);
    await h
      .http()
      .post(api(`/cash-sessions/${opened.id}/close`))
      .set(T())
      .set(key())
      .send({ countedCash: 100000 })
      .expect(200);
  });
});
