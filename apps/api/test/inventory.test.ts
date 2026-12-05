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
let tenant: string;
let main: string; // the store created with the tenant
let back: string; // a second warehouse

const T = () => asTenant(owner, tenant);
const api = (path: string) => `/api/v1${path}`;

beforeAll(async () => {
  h = await startHarness();
  owner = await signUp(h, 'owner');
  tenant = await createTenant(h, owner, 'Stock Shop');
  const ws = await h.http().get(api('/warehouses')).set(T()).expect(200);
  main = ws.body.items[0].id;
  const created = await h
    .http()
    .post(api('/warehouses'))
    .set(T())
    .send({ code: 'BACK', name: 'Back room', kind: 'warehouse' })
    .expect(201);
  back = created.body.id;
});
afterAll(async () => {
  await h.close();
});

let skuN = 0;
async function product(opts: { trackExpiry?: boolean; kind?: 'product' | 'service' } = {}) {
  skuN += 1;
  const res = await h
    .http()
    .post(api('/products'))
    .set(T())
    .send({
      name: `Item ${skuN}`,
      kind: opts.kind ?? 'product',
      trackExpiry: opts.trackExpiry ?? false,
      variants: [{ sku: `INV-${skuN}`, price: 10000 }],
    })
    .expect(201);
  return res.body.variants[0].id as string;
}

async function adjust(body: Record<string, unknown>, status = 201, user = owner) {
  return h.http().post(api('/inventory/adjustments')).set(asTenant(user, tenant)).send(body).expect(status);
}

async function level(variantId: string, warehouseId: string) {
  const res = await h.http().get(api('/inventory/stock')).query({ warehouseId }).set(T()).expect(200);
  return res.body.items.find((i: { variantId: string }) => i.variantId === variantId);
}

/** Balances equal the sum of their movements, for every variant and warehouse of the tenant (ADR-004). */
async function ledgerBalances() {
  const rows = await h.owner.db.execute<{ bad: string }>(sql`
    select count(*) as bad from inventory_balances b
    left join (select variant_id, warehouse_id, sum(quantity) q, sum(value) v from inventory_movements
               where tenant_id = ${tenant} group by 1, 2) m
      on m.variant_id = b.variant_id and m.warehouse_id = b.warehouse_id
    where b.tenant_id = ${tenant} and (b.on_hand <> coalesce(m.q, 0) or b.value <> coalesce(m.v, 0))`);
  const lots = await h.owner.db.execute<{ bad: string }>(sql`
    select count(*) as bad from inventory_lot_balances lb
    left join (select lot_id, warehouse_id, sum(quantity) q from inventory_movements
               where tenant_id = ${tenant} and lot_id is not null group by 1, 2) m
      on m.lot_id = lb.lot_id and m.warehouse_id = lb.warehouse_id
    where lb.tenant_id = ${tenant} and lb.on_hand <> coalesce(m.q, 0)`);
  return Number(rows[0]!.bad) + Number(lots[0]!.bad);
}

describe('weighted average cost', () => {
  it('values opening stock at its cost, averages stock added, and removes at the average', async () => {
    const v = await product();
    const opening = await adjust({
      warehouseId: main,
      reason: 'opening',
      lines: [{ variantId: v, quantity: 10, unitCost: 1000 }],
    });
    expect(opening.body.number).toMatch(/^ADJ-\d{6}$/);
    expect(opening.body.totalValue).toBe(10000);
    await adjust({
      warehouseId: main,
      reason: 'found',
      lines: [{ variantId: v, quantity: 5, unitCost: 1600 }],
    });
    let s = await level(v, main);
    expect(s).toMatchObject({ onHand: 15, value: 18000, averageCost: 1200 });

    const out = await adjust({
      warehouseId: main,
      reason: 'damaged',
      lines: [{ variantId: v, quantity: -4 }],
    });
    expect(out.body.totalValue).toBe(-4800);
    s = await level(v, main);
    expect(s).toMatchObject({ onHand: 11, value: 13200 });

    // Removing everything removes all the value, whatever the rounding.
    await adjust({ warehouseId: main, reason: 'lost', lines: [{ variantId: v, quantity: -11 }] });
    s = await level(v, main);
    expect(s).toMatchObject({ onHand: 0, value: 0 });
    expect(await ledgerBalances()).toBe(0);
  });

  it('handles fractional quantities exactly', async () => {
    const v = await product();
    await adjust({
      warehouseId: main,
      reason: 'opening',
      lines: [{ variantId: v, quantity: 2.5, unitCost: 333 }],
    });
    await adjust({ warehouseId: main, reason: 'internal_use', lines: [{ variantId: v, quantity: -0.125 }] });
    const s = await level(v, main);
    expect(s.onHand).toBe(2.375);
    expect(await ledgerBalances()).toBe(0);
  });

  it('refuses to take stock below zero, and rolls back the whole adjustment', async () => {
    const v = await product();
    const w = await product();
    await adjust({
      warehouseId: main,
      reason: 'opening',
      lines: [{ variantId: v, quantity: 2, unitCost: 500 }],
    });
    const res = await adjust(
      {
        warehouseId: main,
        reason: 'correction',
        lines: [
          { variantId: w, quantity: 3, unitCost: 100 },
          { variantId: v, quantity: -3 },
        ],
      },
      409,
    );
    expect(res.body.error.code).toBe('insufficient_stock');
    expect((await level(w, main)).onHand).toBe(0);
    expect((await level(v, main)).onHand).toBe(2);
  });

  it('checks reason directions, opening costs and services', async () => {
    const v = await product();
    const svc = await product({ kind: 'service' });
    await adjust({ warehouseId: main, reason: 'damaged', lines: [{ variantId: v, quantity: 2 }] }, 400);
    await adjust({ warehouseId: main, reason: 'opening', lines: [{ variantId: v, quantity: 2 }] }, 400);
    const res = await adjust(
      { warehouseId: main, reason: 'found', lines: [{ variantId: svc, quantity: 1, unitCost: 1 }] },
      400,
    );
    expect(res.body.error.code).toBe('not_stockable');
  });

  it('never lets two removals of the last units both succeed', async () => {
    const v = await product();
    await adjust({
      warehouseId: main,
      reason: 'opening',
      lines: [{ variantId: v, quantity: 1, unitCost: 100 }],
    });
    const body = { warehouseId: main, reason: 'sample', lines: [{ variantId: v, quantity: -1 }] };
    const results = await Promise.all([
      h.http().post(api('/inventory/adjustments')).set(T()).send(body),
      h.http().post(api('/inventory/adjustments')).set(T()).send(body),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
    expect((await level(v, main)).onHand).toBe(0);
  });
});

describe('lots and expiry', () => {
  it('requires a lot for products that track expiry and takes the earliest expiry first', async () => {
    const v = await product({ trackExpiry: true });
    const missing = await adjust(
      { warehouseId: main, reason: 'opening', lines: [{ variantId: v, quantity: 5, unitCost: 100 }] },
      400,
    );
    expect(missing.body.error.code).toBe('lot_required');
    await adjust({
      warehouseId: main,
      reason: 'opening',
      lines: [
        { variantId: v, quantity: 5, unitCost: 100, lot: { code: 'LATE', expiryDate: '2030-01-01' } },
        { variantId: v, quantity: 3, unitCost: 100, lot: { code: 'SOON', expiryDate: '2027-01-01' } },
      ],
    });
    const clash = await adjust(
      {
        warehouseId: main,
        reason: 'found',
        lines: [
          { variantId: v, quantity: 1, unitCost: 100, lot: { code: 'SOON', expiryDate: '2028-01-01' } },
        ],
      },
      409,
    );
    expect(clash.body.error.code).toBe('lot_mismatch');

    const out = await adjust({
      warehouseId: main,
      reason: 'expired',
      lines: [{ variantId: v, quantity: -4 }],
    });
    expect(out.body.lines.map((l: { lotCode: string; quantity: number }) => [l.lotCode, l.quantity])).toEqual(
      [
        ['SOON', -3],
        ['LATE', -1],
      ],
    );
    const lots = await h
      .http()
      .get(api('/inventory/lots'))
      .query({ variantId: v, withinDays: 3650 })
      .set(T())
      .expect(200);
    expect(lots.body.items).toHaveLength(1);
    expect(lots.body.items[0]).toMatchObject({ code: 'LATE', onHand: 4 });
    expect(await ledgerBalances()).toBe(0);
  });
});

describe('transfers', () => {
  it('dispatches, holds the value in transit, and receives with a shortage', async () => {
    const v = await product();
    await adjust({
      warehouseId: main,
      reason: 'opening',
      lines: [{ variantId: v, quantity: 10, unitCost: 250 }],
    });
    const created = await h
      .http()
      .post(api('/inventory/transfers'))
      .set(T())
      .send({ fromWarehouseId: main, toWarehouseId: back, lines: [{ variantId: v, quantity: 6 }] })
      .expect(201);
    const id = created.body.id;
    expect(created.body).toMatchObject({ status: 'draft', value: null });
    expect((await level(v, main)).onHand).toBe(10);

    const sent = await h
      .http()
      .post(api(`/inventory/transfers/${id}/dispatch`))
      .set(T())
      .expect(200);
    expect(sent.body).toMatchObject({ status: 'in_transit', value: 1500 });
    expect((await level(v, main)).onHand).toBe(4);
    const val = await h.http().get(api('/inventory/valuation')).set(T()).expect(200);
    expect(val.body.inTransitValue).toBeGreaterThanOrEqual(1500);
    await h
      .http()
      .post(api(`/inventory/transfers/${id}/dispatch`))
      .set(T())
      .expect(409);

    const lineId = sent.body.lines[0].id;
    const got = await h
      .http()
      .post(api(`/inventory/transfers/${id}/receive`))
      .set(T())
      .send({ lines: [{ lineId, receivedQuantity: 5 }] })
      .expect(200);
    expect(got.body.status).toBe('received');
    expect(got.body.lines[0].receivedQuantity).toBe(5);
    expect(await level(v, back)).toMatchObject({ onHand: 5, value: 1250 });
    const moves = await h
      .http()
      .get(api('/inventory/movements'))
      .query({ sourceId: id })
      .set(T())
      .expect(200);
    expect(moves.body.items.map((m: { type: string }) => m.type).sort()).toEqual([
      'transfer_in',
      'transfer_out',
      'transfer_shortage',
    ]);
    expect(moves.body.items[0].sourceNumber).toMatch(/^TRF-/);
    expect(await ledgerBalances()).toBe(0);
  });

  it('refuses to dispatch more than the sending warehouse holds', async () => {
    const v = await product();
    const created = await h
      .http()
      .post(api('/inventory/transfers'))
      .set(T())
      .send({ fromWarehouseId: main, toWarehouseId: back, lines: [{ variantId: v, quantity: 1 }] })
      .expect(201);
    const res = await h
      .http()
      .post(api(`/inventory/transfers/${created.body.id}/dispatch`))
      .set(T())
      .expect(409);
    expect(res.body.error.code).toBe('insufficient_stock');
    const again = await h
      .http()
      .get(api(`/inventory/transfers/${created.body.id}`))
      .set(T())
      .expect(200);
    expect(again.body.status).toBe('draft');
  });
});

describe('stock counts', () => {
  it('posts the differences of counted lines only', async () => {
    const a = await product();
    const b = await product();
    await adjust({
      warehouseId: back,
      reason: 'opening',
      lines: [
        { variantId: a, quantity: 10, unitCost: 100 },
        { variantId: b, quantity: 4, unitCost: 300 },
      ],
    });
    const count = await h
      .http()
      .post(api('/inventory/counts'))
      .set(T())
      .send({ warehouseId: back, scope: 'partial', variantIds: [a, b] })
      .expect(201);
    expect(count.body.number).toMatch(/^CNT-/);
    const lineA = count.body.lines.find((l: { variantId: string }) => l.variantId === a);
    const updated = await h
      .http()
      .patch(api(`/inventory/counts/${count.body.id}/lines`))
      .set(T())
      .send({ counts: [{ lineId: lineA.id, countedQuantity: 8 }] })
      .expect(200);
    expect(updated.body.lines.find((l: { id: string }) => l.id === lineA.id).difference).toBe(-2);
    const posted = await h
      .http()
      .post(api(`/inventory/counts/${count.body.id}/post`))
      .set(T())
      .expect(200);
    expect(posted.body).toMatchObject({ status: 'posted', differenceValue: -200 });
    expect((await level(a, back)).onHand).toBe(8);
    expect((await level(b, back)).onHand).toBe(4);
    await h
      .http()
      .post(api(`/inventory/counts/${count.body.id}/post`))
      .set(T())
      .expect(409);
  });
});

describe('reorder levels', () => {
  it('flags low stock, emits an event when crossing the level, and suggests a quantity', async () => {
    const v = await product();
    await adjust({
      warehouseId: main,
      reason: 'opening',
      lines: [{ variantId: v, quantity: 10, unitCost: 100 }],
    });
    await h
      .http()
      .post(api('/inventory/reorder-levels'))
      .set(T())
      .send({ variantId: v, warehouseId: main, reorderLevel: 4 })
      .expect(204);
    await adjust({ warehouseId: main, reason: 'sample', lines: [{ variantId: v, quantity: -7 }] });
    const s = await level(v, main);
    expect(s).toMatchObject({ onHand: 3, reorderLevel: 4, belowReorder: true });
    const events = await h.owner.db.execute<{ payload: { variantId: string } }>(
      sql`select payload from outbox_events where tenant_id = ${tenant} and type = 'inventory.low_stock'`,
    );
    expect(events.some((e) => e.payload.variantId === v)).toBe(true);
    const low = await h.http().get(api('/inventory/stock')).query({ state: 'low' }).set(T()).expect(200);
    expect(low.body.items.some((i: { variantId: string }) => i.variantId === v)).toBe(true);
    const sug = await h.http().get(api('/inventory/reorder-suggestions')).set(T()).expect(200);
    const item = sug.body.items.find((i: { variantId: string }) => i.variantId === v);
    expect(item).toMatchObject({ onHand: 3, suggestedQuantity: 5, supplier: null });
  });
});

describe('access and the ledger itself', () => {
  it('lets a cashier read nothing and change nothing', async () => {
    const cashier = await addMember(h, owner, tenant, {
      roleIds: [await roleIdByKey(h, owner, tenant, 'cashier')],
      allBranches: true,
    });
    await h.http().get(api('/inventory/stock')).set(asTenant(cashier, tenant)).expect(403);
    const v = await product();
    await adjust(
      { warehouseId: main, reason: 'opening', lines: [{ variantId: v, quantity: 1, unitCost: 1 }] },
      403,
      cashier,
    );
  });

  it('refuses direct writes to the ledger and balances, even by the schema owner', async () => {
    const v = await product();
    await adjust({
      warehouseId: main,
      reason: 'opening',
      lines: [{ variantId: v, quantity: 1, unitCost: 1 }],
    });
    await expect(
      h.owner.db.execute(sql`update inventory_movements set quantity = 99 where variant_id = ${v}`),
    ).rejects.toThrow();
    await expect(
      h.owner.db.execute(sql`delete from inventory_movements where variant_id = ${v}`),
    ).rejects.toThrow();
  });

  it('needs the inventory feature', async () => {
    const other = await signUp(h, 'owner2');
    const t2 = await createTenant(h, other, 'Planless');
    await h.owner.db.execute(sql`
      insert into tenant_entitlement_overrides (tenant_id, key, enabled, note) values (${t2}, 'inventory', false, 'test')`);
    const res = await h.http().get(api('/inventory/stock')).set(asTenant(other, t2)).expect(403);
    expect(res.body.error.code).toBe('feature_not_in_plan');
    void setPlan;
  });
});
