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

/**
 * Offline selling (ADR-023): invoice blocks, the sync of queued sales, the reconciliation queue,
 * the Z reading's check that no number is missing, and the electronic journal.
 */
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
const today = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Manila' });

beforeAll(async () => {
  h = await startHarness();
  owner = await signUp(h, 'owner');
  tenant = await createTenant(h, owner, 'Offline Shop');
  branch = (await h.http().get(api('/branches')).set(T()).expect(200)).body.items[0].id;
  store = (await h.http().get(api('/warehouses')).set(T()).expect(200)).body.items[0].id;
  cashier = await addMember(h, owner, tenant, {
    roleIds: [await roleIdByKey(h, owner, tenant, 'cashier')],
    allBranches: true,
  });
  await h
    .http()
    .put(api('/pos/settings'))
    .set(T())
    .send({
      registeredName: 'Offline Shop Corp.',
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
      .send({
        code: 'OFF1',
        name: 'Market stall',
        branchId: branch,
        warehouseId: store,
        offlineEnabled: true,
      })
      .expect(201)
  ).body.id;
});
afterAll(async () => {
  await h.close();
});

let skuN = 0;
async function item(stock: number, price = 11200) {
  skuN += 1;
  const res = await h
    .http()
    .post(api('/products'))
    .set(T())
    .send({ name: `Stall item ${skuN}`, kind: 'product', variants: [{ sku: `STALL-${skuN}`, price }] })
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
  return variantId;
}

async function onHand(variantId: string): Promise<number> {
  const res = await h.http().get(api('/inventory/stock')).query({ warehouseId: store }).set(T()).expect(200);
  return res.body.items.find((i: { variantId: string }) => i.variantId === variantId)?.onHand ?? 0;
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

function offlineSale(over: Record<string, unknown>) {
  return {
    clientUuid: randomUUID(),
    terminalId: terminal,
    soldAt: new Date().toISOString(),
    cashierUserId: cashier.userId,
    payments: [],
    ...over,
  };
}

function sync(sales: unknown[], user = cashier) {
  return h.http().post(api('/pos/offline-sales')).set(T(user)).set(key()).send({ sales }).expect(200);
}

describe('POS offline', () => {
  let session: string;
  let short: string;
  let cheap: string;
  const exceptions: Record<string, string> = {};

  it('issues invoice blocks only when the till runs low', async () => {
    const first = await h
      .http()
      .post(api(`/pos/terminals/${terminal}/invoice-blocks`))
      .set(T(cashier))
      .expect(200);
    expect(first.body).toMatchObject({
      highestUsed: 0,
      available: 500,
      blocks: [{ startNo: 1, endNo: 500 }],
    });
    const again = await h
      .http()
      .post(api(`/pos/terminals/${terminal}/invoice-blocks`))
      .set(T(cashier))
      .expect(200);
    expect(again.body.blocks).toHaveLength(1);

    const pack = await h
      .http()
      .get(api(`/pos/terminals/${terminal}/offline-pack`))
      .set(T(cashier))
      .expect(200);
    expect(pack.body.terminal).toMatchObject({ code: 'OFF1', offlineEnabled: true });
    expect(pack.body.permissions).toContain('pos.sell');
    expect(pack.body.permissions).not.toContain('pos.discount');
    expect(pack.body.blocks.available).toBe(500);
  });

  it('numbers online sales from the block on an offline terminal', async () => {
    short = await item(1);
    cheap = await item(5);
    session = (
      await h
        .http()
        .post(api('/cash-sessions'))
        .set(T(cashier))
        .set(key())
        .send({ terminalId: terminal, openingFloat: 0 })
        .expect(201)
    ).body.id;
    const pack = await h
      .http()
      .get(api(`/pos/terminals/${terminal}/offline-pack`))
      .set(T(cashier))
      .expect(200);
    expect(pack.body.items.map((i: { variantId: string }) => i.variantId)).toEqual(
      expect.arrayContaining([short, cheap]),
    );
    const sale = (body: Record<string, unknown>, status: number) =>
      h
        .http()
        .post(api('/sales'))
        .set(T(cashier))
        .set(key())
        .send({
          terminalId: terminal,
          lines: [{ variantId: cheap, quantity: 1 }],
          payments: [{ method: 'cash', amount: 11200 }],
          ...body,
        })
        .expect(status);
    expect((await sale({}, 400)).body.error.code).toBe('validation_failed');
    expect((await sale({ invoiceNo: 1 }, 201)).body).toMatchObject({
      invoiceNumber: '0000000001',
      offline: false,
    });
    expect((await sale({ invoiceNo: 1 }, 409)).body.error.code).toBe('number_unavailable');
    expect((await sale({ invoiceNo: 501 }, 409)).body.error.code).toBe('number_unavailable');
  });

  it('accepts offline sales stock cannot cover, and opens exceptions for the manager', async () => {
    const shortfall = offlineSale({
      sessionId: session,
      invoiceNo: 2,
      lines: [{ variantId: short, quantity: 3, unitPrice: 11200, discountKind: 'none' }],
      payments: [{ method: 'cash', amount: 40000 }],
      total: 33600,
    });
    const repriced = offlineSale({
      sessionId: session,
      invoiceNo: 3,
      lines: [{ variantId: cheap, quantity: 1, unitPrice: 10000, discountKind: 'none' }],
      payments: [{ method: 'gcash', amount: 10000, reference: 'G-1' }],
      total: 10000,
    });
    const wrongTotal = offlineSale({
      sessionId: session,
      invoiceNo: 4,
      lines: [{ variantId: cheap, quantity: 1, unitPrice: 11200, discountKind: 'none' }],
      payments: [{ method: 'cash', amount: 11200 }],
      total: 11000,
    });
    const res = await sync([shortfall, repriced, wrongTotal, shortfall]);
    expect(res.body.results.map((r: { status: string }) => r.status)).toEqual([
      'created',
      'created',
      'rejected',
      'duplicate',
    ]);
    expect(res.body.results[0]).toMatchObject({ invoiceNumber: '0000000002', exceptions: 1 });
    expect(res.body.results[1]).toMatchObject({ exceptions: 1 });
    expect(res.body.results[2].error.code).toBe('validation_failed');
    expect(res.body.results[3].saleId).toBe(res.body.results[0].saleId);

    // The one unit on hand went out; two are owed to stock. The ledger never goes negative.
    expect(await onHand(short)).toBe(0);
    expect(await ledgerMatches()).toBe(true);
    const sale = await h
      .http()
      .get(api(`/sales/${res.body.results[0].saleId}`))
      .set(T())
      .expect(200);
    expect(sale.body).toMatchObject({
      offline: true,
      total: 33600,
      change: 6400,
      lines: [{ quantity: 3, cost: 5000 }],
    });

    // A cashier without pos.discount cannot have given a manual discount offline.
    const discounted = await sync([
      offlineSale({
        sessionId: session,
        invoiceNo: 4,
        lines: [{ variantId: cheap, quantity: 1, unitPrice: 11200, discountKind: 'manual', discount: 1200 }],
        payments: [{ method: 'cash', amount: 10000 }],
        total: 10000,
      }),
    ]);
    expect(discounted.body.results[0]).toMatchObject({ status: 'rejected', error: { code: 'forbidden' } });

    // Voiding a sale with stock still owed is refused until the shortfall is settled.
    const v = await h
      .http()
      .post(api(`/sales/${res.body.results[0].saleId}/void`))
      .set(T())
      .set(key())
      .send({ reason: 'test' })
      .expect(409);
    expect(v.body.error.code).toBe('sale_not_voidable');
  });

  it('records a sale that arrives after its session closed, as a late sale', async () => {
    await h
      .http()
      .post(api(`/cash-sessions/${session}/close`))
      .set(T(cashier))
      .set(key())
      .send({ countedCash: 11200 + 33600 })
      .expect(200);
    const late = await sync([
      offlineSale({
        sessionId: session,
        invoiceNo: 5,
        lines: [{ variantId: cheap, quantity: 1, unitPrice: 11200, discountKind: 'none' }],
        payments: [{ method: 'cash', amount: 11200 }],
        total: 11200,
      }),
    ]);
    expect(late.body.results[0]).toMatchObject({ status: 'created', exceptions: 1 });

    const list = await h.http().get(api('/pos/exceptions')).query({ status: 'open' }).set(T()).expect(200);
    for (const e of list.body.items) exceptions[e.kind] = e.id;
    expect(Object.keys(exceptions).sort()).toEqual(['late_sale', 'price_difference', 'stock_shortfall']);
    const shortfall = list.body.items.find((e: { kind: string }) => e.kind === 'stock_shortfall');
    expect(shortfall).toMatchObject({ quantity: 2, onHandNow: 0, invoiceNumber: '0000000002' });
    const price = list.body.items.find((e: { kind: string }) => e.kind === 'price_difference');
    expect(price).toMatchObject({ amount: 10000, expectedAmount: 11200 });
  });

  it('holds the Z reading until every number is on a sale or cancelled', async () => {
    const pending = await h
      .http()
      .post(api('/pos/z-readings'))
      .set(T())
      .set(key())
      .send({ terminalId: terminal })
      .expect(409);
    expect(pending.body.error.code).toBe('sync_pending');

    const used = await h
      .http()
      .post(api(`/pos/terminals/${terminal}/number-cancellations`))
      .set(T())
      .set(key())
      .send({ fromNo: 2, toNo: 4, reason: 'test' })
      .expect(409);
    expect(used.body.error.code).toBe('number_unavailable');
    await h
      .http()
      .post(api(`/pos/terminals/${terminal}/number-cancellations`))
      .set(T(cashier))
      .set(key())
      .send({ fromNo: 4, toNo: 4, reason: 'Sale refused at sync' })
      .expect(403);
    const cancelled = await h
      .http()
      .post(api(`/pos/terminals/${terminal}/number-cancellations`))
      .set(T())
      .set(key())
      .send({ fromNo: 4, toNo: 4, reason: 'Sale refused at sync' })
      .expect(201);
    expect(cancelled.body.blocks).toMatchObject({ highestUsed: 5, available: 495 });

    const z = await h
      .http()
      .post(api('/pos/z-readings'))
      .set(T())
      .set(key())
      .send({ terminalId: terminal })
      .expect(201);
    expect(z.body).toMatchObject({
      firstInvoiceNumber: '0000000001',
      lastInvoiceNumber: '0000000005',
      salesCount: 4,
    });
  });

  it('keeps the electronic journal of the day, archived after the Z reading', async () => {
    const txt = await h
      .http()
      .get(api(`/pos/terminals/${terminal}/e-journal`))
      .query({ date: today(), format: 'txt' })
      .set(T())
      .buffer(true)
      .parse((res, cb) => {
        let data = '';
        res.on('data', (c: Buffer) => (data += c.toString('utf8')));
        res.on('end', () => cb(null, data));
      })
      .expect(200);
    expect(txt.headers['content-type']).toContain('text/plain');
    expect(txt.headers['x-ejournal-source']).toBe('archive');
    const body = txt.body as string;
    expect(body).toContain('ELECTRONIC JOURNAL  Terminal OFF1');
    expect(body).toContain('0000000005');
    expect(body).toContain('Z READING');
    expect(body.indexOf('0000000002')).toBeLessThan(body.indexOf('Z READING'));

    const csv = await h
      .http()
      .get(api(`/pos/terminals/${terminal}/e-journal`))
      .query({ date: today(), format: 'csv' })
      .set(T())
      .buffer(true)
      .parse((res, cb) => {
        let data = '';
        res.on('data', (c: Buffer) => (data += c.toString('utf8')));
        res.on('end', () => cb(null, data));
      })
      .expect(200);
    const rows = (csv.body as string).trim().split('\r\n');
    expect(rows[0]).toMatch(/^document,number,/);
    expect(rows.filter((r) => r.startsWith('invoice,')).length).toBe(4);
    expect(rows.at(-1)).toMatch(/^z_reading,1,/);

    const files = await h
      .http()
      .get(api(`/pos/terminals/${terminal}/e-journal-files`))
      .set(T())
      .expect(200);
    expect(files.body.items.map((f: { format: string }) => f.format).sort()).toEqual(['csv', 'txt']);
  });

  it('settles exceptions: acknowledged, or taken from stock found or received', async () => {
    const resolve = (id: string, body: Record<string, unknown>, status: number, user = owner) =>
      h
        .http()
        .post(api(`/pos/exceptions/${id}/resolve`))
        .set(T(user))
        .set(key())
        .send(body)
        .expect(status);

    expect(
      (await resolve(exceptions.price_difference!, { resolution: 'posted_from_stock' }, 400)).body.error.code,
    ).toBe('validation_failed');
    expect(
      (await resolve(exceptions.price_difference!, { resolution: 'acknowledged' }, 403, cashier)).body.error
        .code,
    ).toBe('forbidden');
    await resolve(exceptions.price_difference!, { resolution: 'acknowledged', note: 'Old shelf label' }, 200);
    expect(
      (await resolve(exceptions.price_difference!, { resolution: 'acknowledged' }, 409)).body.error.code,
    ).toBe('invalid_status');
    await resolve(exceptions.late_sale!, { resolution: 'acknowledged' }, 200);

    // No stock yet: taking it from stock fails, nothing changes.
    expect(
      (await resolve(exceptions.stock_shortfall!, { resolution: 'posted_from_stock' }, 409)).body.error.code,
    ).toBe('insufficient_stock');
    const done = await resolve(exceptions.stock_shortfall!, { resolution: 'stock_found' }, 200);
    expect(done.body).toMatchObject({ status: 'resolved', resolution: 'stock_found', onHandNow: 0 });
    expect(await onHand(short)).toBe(0);
    expect(await ledgerMatches()).toBe(true);
    const events = await h.owner.db.execute<{ payload: { cost: number; resolution: string } }>(sql`
      select payload from outbox_events where tenant_id = ${tenant} and type = 'pos_exception.resolved'
      order by id`);
    expect(events.map((e) => e.payload.resolution)).toEqual(['acknowledged', 'acknowledged', 'stock_found']);
    expect(events[2]!.payload.cost).toBe(10000);
  });

  it('cancels the unused numbers when offline selling is turned off', async () => {
    const t = await h
      .http()
      .get(api(`/pos/terminals/${terminal}`))
      .set(T())
      .expect(200);
    await h
      .http()
      .patch(api(`/pos/terminals/${terminal}`))
      .set(T())
      .send({
        name: t.body.name,
        warehouseId: store,
        machineId: null,
        serialNumber: null,
        ptuNumber: null,
        ptuDate: null,
        status: 'active',
        offlineEnabled: false,
      })
      .expect(200);
    const blocks = await h
      .http()
      .get(api(`/pos/terminals/${terminal}/invoice-blocks`))
      .set(T())
      .expect(200);
    expect(blocks.body).toMatchObject({ available: 0, blocks: [{ cancelledCount: 496 }] });

    await h
      .http()
      .post(api('/cash-sessions'))
      .set(T(cashier))
      .set(key())
      .send({ terminalId: terminal, openingFloat: 0 })
      .expect(201);
    const online = await h
      .http()
      .post(api('/sales'))
      .set(T(cashier))
      .set(key())
      .send({
        terminalId: terminal,
        lines: [{ variantId: cheap, quantity: 1 }],
        payments: [{ method: 'cash', amount: 11200 }],
      })
      .expect(201);
    expect(online.body.invoiceNumber).toBe('0000000501');
    const refused = await sync([
      offlineSale({
        sessionId: online.body.sessionId,
        invoiceNo: 6,
        lines: [{ variantId: cheap, quantity: 1, unitPrice: 11200, discountKind: 'none' }],
        payments: [{ method: 'cash', amount: 11200 }],
        total: 11200,
      }),
    ]);
    expect(refused.body.results[0]).toMatchObject({
      status: 'rejected',
      error: { code: 'validation_failed' },
    });
  });
});
