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
 * Milestone 6b, livestock trade (ADR-029): receiving with dead-on-arrival claims, selling from
 * batches at the till (first in, first out, never quarantined, on-hold or sick stock), offline
 * sales and their reconciliation, returns, tank transfers and write-downs.
 */
let h: Harness;
let owner: SignedIn;
let cashier: SignedIn;
let tenant: string;
let branch: string;
let store: string;
let till: string;
let stall: string;
let supplier: string;
let quarantineTank: string;
let displayTank: string;
let other: SignedIn;
let otherTenant: string;

const api = (path: string) => `/api/v1${path}`;
const T = (u: SignedIn = owner) => asTenant(u, tenant);
const key = () => ({ 'Idempotency-Key': randomUUID() });
const PRICE = 11200; // a head, VAT included

beforeAll(async () => {
  h = await startHarness();
  owner = await signUp(h, 'owner');
  tenant = await createTenant(h, owner, 'Fish Trade');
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
      registeredName: 'Fish Trade Corp.',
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
  stall = (
    await h
      .http()
      .post(api('/pos/terminals'))
      .set(T())
      .send({ code: 'OFF1', name: 'Fish fair', branchId: branch, warehouseId: store, offlineEnabled: true })
      .expect(201)
  ).body.id;
  supplier = (
    await h
      .http()
      .post(api('/suppliers'))
      .set(T())
      .send({ code: 'fish-farm', name: 'Fish Farm PH', paymentTermsDays: 30 })
      .expect(201)
  ).body.id;
  const tank = async (code: string, purpose: string) =>
    (
      await h
        .http()
        .post(api('/tanks'))
        .set(T())
        .send({ code, name: code, warehouseId: store, purpose, waterType: 'freshwater' })
        .expect(201)
    ).body.id as string;
  quarantineTank = await tank('Q-1', 'quarantine');
  displayTank = await tank('D-1', 'display');
  other = await signUp(h, 'other');
  otherTenant = await createTenant(h, other, 'Other Trade');
});
afterAll(async () => {
  await h.close();
});

async function today(): Promise<string> {
  const rows = await h.owner.db.execute<{ d: string }>(sql`
    select (now() at time zone t.timezone)::date::text as d from tenants t where t.id = ${tenant}`);
  return rows[0]!.d;
}
function plus(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

let codeN = 0;
async function listing(body: Record<string, unknown> = {}) {
  codeN += 1;
  return (
    await h
      .http()
      .post(api('/livestock/listings'))
      .set(T())
      .send({
        code: `TRADE-${codeN}`,
        name: `Trade fish ${codeN}`,
        group: 'freshwater_fish',
        price: PRICE,
        ...body,
      })
      .expect(201)
  ).body as { id: string };
}

async function openBatch(body: Record<string, unknown>) {
  return (
    await h
      .http()
      .post(api('/livestock/batches'))
      .set({ ...T(), ...key() })
      .send({ warehouseId: store, ...body })
      .expect(201)
  ).body as { id: string; number: string };
}

async function batch(id: string) {
  return (
    await h
      .http()
      .get(api(`/livestock/batches/${id}`))
      .set(T())
      .expect(200)
  ).body;
}

function sell(lines: unknown[], status = 201, user = owner, terminal = till) {
  const total = (lines as { quantity: number }[]).reduce((a, l) => a + l.quantity * PRICE, 0);
  return h
    .http()
    .post(api('/sales'))
    .set(T(user))
    .set(key())
    .send({ terminalId: terminal, lines, payments: [{ method: 'cash', amount: total }] })
    .expect(status);
}

/** Journal lines a document posted, by system account key (debit positive). */
async function journal(sourceType: string, sourceId: string, event = 'post') {
  const rows = await h.owner.db.execute<{ key: string; amount: string }>(sql`
    select g.system_key as key, sum(l.debit - l.credit) as amount
    from journal_entries e join journal_entry_lines l on l.entry_id = e.id join gl_accounts g on g.id = l.account_id
    where e.tenant_id = ${tenant} and e.source_type = ${sourceType} and e.source_id = ${sourceId}
      and e.source_event = ${event}
    group by g.system_key`);
  return Object.fromEntries(rows.map((r) => [r.key, Number(r.amount)]));
}

/** Batch head counts, values and tank positions equal the sum of their movements (ADR-004). */
async function ledgerMismatches() {
  const b = await h.owner.db.execute<{ bad: string }>(sql`
    select count(*) as bad from livestock_batches b
    left join (select batch_id, sum(quantity) q, sum(value) v from livestock_movements group by 1) m on m.batch_id = b.id
    where b.tenant_id = ${tenant} and (b.on_hand <> coalesce(m.q, 0) or b.value <> coalesce(m.v, 0))`);
  const p = await h.owner.db.execute<{ bad: string }>(sql`
    select count(*) as bad from livestock_positions p
    left join (select batch_id, tank_id, sum(quantity) q from livestock_movements group by 1, 2) m
      on m.batch_id = p.batch_id and m.tank_id is not distinct from p.tank_id
    where p.tenant_id = ${tenant} and p.on_hand <> coalesce(m.q, 0)`);
  return Number(b[0]!.bad) + Number(p[0]!.bad);
}

let fish: { id: string };
let received: { id: string; number: string }; // 17 heads at 1,100.00 each, in Q-1
let older: { id: string; number: string }; // 5 saleable heads at 1,000.00, acquired ten days ago
let sick: { id: string; number: string }; // 10 heads in quarantine, acquired twenty days ago

describe('receiving livestock', () => {
  it('stocks live heads at cost plus landed cost, and records the dead as a supplier claim', async () => {
    fish = await listing();
    const po = await h
      .http()
      .post(api('/purchase-orders'))
      .set(T())
      .send({
        supplierId: supplier,
        warehouseId: store,
        expectedDate: '2099-01-01',
        lines: [{ listingId: fish.id, quantity: 20, unitCost: 1000 }],
      })
      .expect(201);
    expect(po.body).toMatchObject({ total: 20000 });
    expect(po.body.lines[0]).toMatchObject({ listingId: fish.id, variantId: null });
    const half = await h
      .http()
      .post(api('/purchase-orders'))
      .set(T())
      .send({
        supplierId: supplier,
        warehouseId: store,
        lines: [{ listingId: fish.id, quantity: 2.5, unitCost: 1 }],
      })
      .expect(400);
    expect(half.body.error.code).toBe('validation_failed');
    await h
      .http()
      .post(api(`/purchase-orders/${po.body.id}/approve`))
      .set(T())
      .expect(200);
    await h
      .http()
      .post(api(`/purchase-orders/${po.body.id}/order`))
      .set(T())
      .expect(200);

    const draft = await h
      .http()
      .post(api('/goods-receipts'))
      .set(T())
      .send({ purchaseOrderId: po.body.id })
      .expect(201);
    const line = draft.body.lines[0];
    expect(line).toMatchObject({ listingId: fish.id, receivedQuantity: 20 });
    await h
      .http()
      .patch(api(`/goods-receipts/${draft.body.id}`))
      .set(T())
      .send({
        lines: [
          {
            purchaseOrderLineId: line.purchaseOrderLineId,
            listingId: fish.id,
            receivedQuantity: 17,
            rejectedQuantity: 1,
            deadOnArrival: 2,
            tankId: quarantineTank,
            condition: 'mixed',
            inspectionNotes: 'Two dead in the bag, one injured',
            unitCost: 1000,
          },
        ],
        charges: [{ kind: 'freight', amount: 1700, allocation: 'quantity' }],
      })
      .expect(200);
    const posted = await h
      .http()
      .post(api(`/goods-receipts/${draft.body.id}/post`))
      .set(T())
      .expect(200);
    const pl = posted.body.lines[0];
    expect(pl).toMatchObject({ deadOnArrival: 2, tankId: quarantineTank, tankCode: 'Q-1' });
    expect(pl.batchNumber).toMatch(/^LB-/);
    received = { id: pl.batchId, number: pl.batchNumber };

    const b = await batch(received.id);
    expect(b).toMatchObject({
      origin: 'purchase',
      status: 'quarantine',
      supplierId: supplier,
      quantityReceived: 17,
      onHand: 17,
      value: 18700,
      unitCost: 1100,
      tanks: [{ tankId: quarantineTank, onHand: 17 }],
    });
    expect(b.movements.map((m: { type: string }) => m.type)).toEqual(['receipt']);

    const j = await journal('goods_receipt', draft.body.id);
    expect(j.livestock_inventory).toBe(18700);
    expect(Object.values(j).reduce((a, v) => a + v, 0)).toBe(0);
    const doa = await h.owner.db.execute(
      sql`select 1 from outbox_events where type = 'livestock.dead_on_arrival' and tenant_id = ${tenant}`,
    );
    expect(doa).toHaveLength(1);

    const perf = await h
      .http()
      .get(api(`/suppliers/${supplier}/performance`))
      .set(T())
      .expect(200);
    expect(perf.body).toMatchObject({ deadOnArrival: 2, deadOnArrivalValue: 2000 });
    expect(perf.body.deadOnArrivalRate).toBeGreaterThan(0);
    expect(await ledgerMismatches()).toBe(0);
  });
});

describe('selling livestock at the till', () => {
  let sale: { id: string; lines: { id: string; batchId: string; quantity: number }[] };

  it('offers saleable batches only, oldest first', async () => {
    await h
      .http()
      .post(api(`/livestock/batches/${received.id}/status`))
      .set(T())
      .send({ status: 'saleable', reason: 'Supplier quarantined them' })
      .expect(201);
    const d = await today();
    older = await openBatch({
      listingId: fish.id,
      quantity: 5,
      totalCost: 5000,
      status: 'saleable',
      acquiredOn: plus(d, -10),
    });
    sick = await openBatch({ listingId: fish.id, quantity: 10, totalCost: 10000, acquiredOn: plus(d, -20) });
    const list = await h
      .http()
      .get(api('/pos/livestock-batches'))
      .query({ terminalId: till, listingId: fish.id })
      .set(T(cashier))
      .expect(200);
    expect(list.body.items.map((b: { number: string }) => b.number)).toEqual([older.number, received.number]);

    const found = await h
      .http()
      .get(api('/pos/items'))
      .query({ terminalId: till, q: 'Trade fish 1' })
      .set(T(cashier))
      .expect(200);
    expect(found.body.items.find((i: { listingId: string }) => i.listingId === fish.id)).toMatchObject({
      kind: 'livestock',
      variantId: null,
    });
  });

  it('takes heads first in, first out, one line per batch, and books their cost', async () => {
    await h
      .http()
      .post(api('/cash-sessions'))
      .set(T())
      .set(key())
      .send({ terminalId: till, openingFloat: 0 })
      .expect(201);
    const res = await sell([{ listingId: fish.id, quantity: 7 }]);
    sale = res.body;
    expect(res.body.total).toBe(7 * PRICE);
    expect(res.body.lines.map((l: { batchId: string; quantity: number }) => [l.batchId, l.quantity])).toEqual(
      [
        [older.id, 5],
        [received.id, 2],
      ],
    );
    expect((await batch(older.id)).onHand).toBe(0);
    expect((await batch(received.id)).onHand).toBe(15);
    const j = await journal('sale', sale.id);
    expect(j.cost_of_sales).toBe(5000 + 2 * 1100);
    expect(j.livestock_inventory).toBe(-(5000 + 2 * 1100));
    expect(await ledgerMismatches()).toBe(0);
  });

  it('never sells quarantined, on-hold or sick heads, and refuses what saleable stock cannot cover', async () => {
    const quarantined = await sell([{ listingId: fish.id, quantity: 1, batchId: sick.id }], 409);
    expect(quarantined.body.error.code).toBe('batch_not_saleable');
    const short = await sell([{ listingId: fish.id, quantity: 16 }], 409);
    expect(short.body.error.code).toBe('insufficient_stock');
    // Two lines of one cart cannot claim the same heads.
    const twice = await sell(
      [
        { listingId: fish.id, quantity: 10 },
        { listingId: fish.id, quantity: 6 },
      ],
      409,
    );
    expect(twice.body.error.code).toBe('insufficient_stock');
  });

  it('lets the cashier choose the batch and the tank', async () => {
    const res = await sell([
      { listingId: fish.id, quantity: 1, batchId: received.id, tankId: quarantineTank },
    ]);
    expect(res.body.lines[0]).toMatchObject({ batchId: received.id, quantity: 1 });
    const wrongTank = await sell(
      [{ listingId: fish.id, quantity: 1, batchId: received.id, tankId: displayTank }],
      404,
    );
    expect(wrongTank.body.error.code).toBe('not_found');
    expect((await batch(received.id)).onHand).toBe(14);
  });

  it('puts heads back into their batches when a sale is voided', async () => {
    await h
      .http()
      .post(api(`/sales/${sale.id}/void`))
      .set(T())
      .set(key())
      .send({ reason: 'Rang up twice' })
      .expect(200);
    expect((await batch(older.id)).onHand).toBe(5);
    expect((await batch(received.id)).onHand).toBe(16);
    const j = await journal('sale', sale.id, 'void');
    expect(j.livestock_inventory).toBe(5000 + 2 * 1100);
    expect(await ledgerMismatches()).toBe(0);
  });

  it('sells individually tracked animals by name only', async () => {
    const koi = await listing({ individualTracking: true, group: 'freshwater_fish' });
    const b = await openBatch({ listingId: koi.id, quantity: 2, totalCost: 40000, status: 'saleable' });
    const items = (await batch(b.id)).items as { id: string; status: string }[];
    expect(items).toHaveLength(2);
    const unnamed = await sell([{ listingId: koi.id, quantity: 1 }], 400);
    expect(unnamed.body.error.code).toBe('validation_failed');
    const res = await sell([{ listingId: koi.id, quantity: 1, itemId: items[0]!.id }]);
    expect(res.body.lines[0]).toMatchObject({ itemId: items[0]!.id, batchId: b.id });
    const after = await batch(b.id);
    expect(after.onHand).toBe(1);
    expect(after.items.find((i: { id: string }) => i.id === items[0]!.id).status).toBe('sold');
    const again = await sell([{ listingId: koi.id, quantity: 1, itemId: items[0]!.id }], 404);
    expect(again.body.error.code).toBe('not_found');
  });
});

describe('livestock returns', () => {
  it('refunds without restocking, or puts the animals into a new quarantine batch at their cost', async () => {
    const res = await sell([{ listingId: fish.id, quantity: 2, batchId: received.id }]);
    const lineId = res.body.lines[0].id;
    const refund = (lines: unknown[], status = 201) =>
      h
        .http()
        .post(api(`/sales/${res.body.id}/refund`))
        .set(T())
        .set(key())
        .send({ terminalId: till, reason: 'Not eating', refundMethod: 'cash', lines })
        .expect(status);
    const wrong = await refund([{ saleLineId: lineId, quantity: 0.5 }], 400);
    expect(wrong.body.error.code).toBe('validation_failed');

    const back = await refund([
      { saleLineId: lineId, quantity: 1, requarantine: true, tankId: quarantineTank },
    ]);
    expect(back.body.refundTotal).toBe(PRICE);
    const newBatch = back.body.lines[0].requarantineBatchId as string;
    expect(newBatch).toBeTruthy();
    expect(await batch(newBatch)).toMatchObject({
      origin: 'return',
      status: 'quarantine',
      onHand: 1,
      value: 1100,
      tanks: [{ tankId: quarantineTank, onHand: 1 }],
    });
    const j = await journal('sale_return', back.body.id);
    expect(j.livestock_inventory).toBe(1100);
    expect(j.cost_of_sales).toBe(-1100);

    const lost = await refund([{ saleLineId: lineId, quantity: 1, restock: true }]);
    expect(lost.body.lines[0]).toMatchObject({ restock: false, requarantineBatchId: null });
    expect((await journal('sale_return', lost.body.id)).livestock_inventory).toBeUndefined();
    // The batch it was sold from never gets the heads back.
    expect((await batch(received.id)).onHand).toBe(14);
    expect(await ledgerMismatches()).toBe(0);
  });
});

describe('tank transfers and write-downs', () => {
  it('moves heads between tanks of the batch, by permission', async () => {
    const forbidden = await h
      .http()
      .post(api('/livestock/transfers'))
      .set(T(cashier))
      .set(key())
      .send({ batchId: received.id, fromTankId: quarantineTank, toTankId: displayTank, quantity: 4 })
      .expect(403);
    expect(forbidden.body.error.code).toBe('forbidden');
    const moved = await h
      .http()
      .post(api('/livestock/transfers'))
      .set(T())
      .set(key())
      .send({ batchId: received.id, fromTankId: quarantineTank, toTankId: displayTank, quantity: 4 })
      .expect(201);
    expect(moved.body.number).toMatch(/^LT-/);
    const b = await batch(received.id);
    expect(b.onHand).toBe(14);
    expect(
      Object.fromEntries(b.tanks.map((t: { tankId: string; onHand: number }) => [t.tankId, t.onHand])),
    ).toEqual({ [quarantineTank]: 10, [displayTank]: 4 });
    const tooMany = await h
      .http()
      .post(api('/livestock/transfers'))
      .set(T())
      .set(key())
      .send({ batchId: received.id, fromTankId: displayTank, toTankId: quarantineTank, quantity: 5 })
      .expect(409);
    expect(tooMany.body.error.code).toBe('insufficient_stock');
    const list = await h.http().get(api('/livestock/transfers')).set(T()).expect(200);
    expect(list.body.items).toHaveLength(1);
    await h
      .http()
      .get(api(`/livestock/transfers/${moved.body.id}`))
      .set(asTenant(other, otherTenant))
      .expect(404);
    expect(await ledgerMismatches()).toBe(0);
  });

  it('writes value off a batch without changing its heads, and books the loss', async () => {
    const before = await batch(received.id);
    const wd = await h
      .http()
      .post(api('/livestock/write-downs'))
      .set(T())
      .set(key())
      .send({ batchId: received.id, amount: 4000, reason: 'Fin damage, sell at a discount' })
      .expect(201);
    expect(wd.body).toMatchObject({ valueBefore: before.value, valueAfter: before.value - 4000 });
    const after = await batch(received.id);
    expect(after).toMatchObject({ onHand: before.onHand, value: before.value - 4000 });
    const j = await journal('livestock_write_down', wd.body.id);
    expect(j).toEqual({ livestock_write_down: 4000, livestock_inventory: -4000 });
    const tooMuch = await h
      .http()
      .post(api('/livestock/write-downs'))
      .set(T())
      .set(key())
      .send({ batchId: received.id, amount: after.value + 1, reason: 'x' })
      .expect(400);
    expect(tooMuch.body.error.code).toBe('validation_failed');
    expect(await ledgerMismatches()).toBe(0);
  });
});

describe('offline livestock sales', () => {
  it('accepts heads the batch no longer has, and settles them from a batch the manager chooses', async () => {
    await h
      .http()
      .post(api(`/pos/terminals/${stall}/invoice-blocks`))
      .set(T(cashier))
      .expect(200);
    const session = (
      await h
        .http()
        .post(api('/cash-sessions'))
        .set(T(cashier))
        .set(key())
        .send({ terminalId: stall, openingFloat: 0 })
        .expect(201)
    ).body.id;
    const pack = await h
      .http()
      .get(api(`/pos/terminals/${stall}/offline-pack`))
      .set(T(cashier))
      .expect(200);
    expect(pack.body.livestockBatches.map((b: { batchId: string }) => b.batchId)).toEqual(
      expect.arrayContaining([older.id, received.id]),
    );
    expect(pack.body.livestockBatches.map((b: { batchId: string }) => b.batchId)).not.toContain(sick.id);

    const res = await h
      .http()
      .post(api('/pos/offline-sales'))
      .set(T(cashier))
      .set(key())
      .send({
        sales: [
          {
            clientUuid: randomUUID(),
            terminalId: stall,
            sessionId: session,
            invoiceNo: 1,
            soldAt: new Date().toISOString(),
            cashierUserId: cashier.userId,
            lines: [
              { listingId: fish.id, batchId: older.id, quantity: 7, unitPrice: PRICE, discountKind: 'none' },
            ],
            payments: [{ method: 'cash', amount: 7 * PRICE }],
            total: 7 * PRICE,
          },
        ],
      })
      .expect(200);
    expect(res.body.results[0]).toMatchObject({ status: 'created', exceptions: 1 });
    const list = await h.http().get(api('/pos/exceptions')).query({ status: 'open' }).set(T()).expect(200);
    const e = list.body.items.find((x: { listingId: string | null }) => x.listingId === fish.id);
    expect(e).toMatchObject({
      kind: 'stock_shortfall',
      batchId: older.id,
      batchNumber: older.number,
      quantity: 7,
    });

    const resolve = (body: Record<string, unknown>, status = 200) =>
      h
        .http()
        .post(api(`/pos/exceptions/${e.id}/resolve`))
        .set(T())
        .set(key())
        .send(body)
        .expect(status);
    expect((await resolve({ resolution: 'stock_found' }, 400)).body.error.code).toBe('validation_failed');
    // The animals already left: the manager may take them from any batch of the listing, even in quarantine.
    const done = await resolve({
      resolution: 'posted_from_stock',
      batchId: sick.id,
      note: 'Sold from the back',
    });
    expect(done.body).toMatchObject({ status: 'resolved', resolution: 'posted_from_stock' });
    expect((await batch(sick.id)).onHand).toBe(3);
    expect((await batch(older.id)).onHand).toBe(5);
    const j = await journal('pos_exception', e.id, 'resolve');
    expect(j.livestock_inventory).toBe(-7000);
    expect(await ledgerMismatches()).toBe(0);
  });
});
