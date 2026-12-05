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
let tenant: string;
let warehouse: string;
let supplier: string;
let flakes: string; // tracks expiry
let pump: string;

const T = () => asTenant(owner, tenant);
const api = (path: string) => `/api/v1${path}`;

beforeAll(async () => {
  h = await startHarness();
  owner = await signUp(h, 'owner');
  tenant = await createTenant(h, owner, 'Buy Shop');
  const ws = await h.http().get(api('/warehouses')).set(T()).expect(200);
  warehouse = ws.body.items[0].id;
  const p1 = await h
    .http()
    .post(api('/products'))
    .set(T())
    .send({ name: 'Flakes', trackExpiry: true, variants: [{ sku: 'P-FLK', price: 20000 }] })
    .expect(201);
  flakes = p1.body.variants[0].id;
  const p2 = await h
    .http()
    .post(api('/products'))
    .set(T())
    .send({ name: 'Pump', variants: [{ sku: 'P-PMP', price: 150000 }] })
    .expect(201);
  pump = p2.body.variants[0].id;
  const s = await h
    .http()
    .post(api('/suppliers'))
    .set(T())
    .send({ code: 'aqua-ph', name: 'Aqua Supply PH', paymentTermsDays: 30 })
    .expect(201);
  supplier = s.body.id;
});
afterAll(async () => {
  await h.close();
});

async function stock(variantId: string) {
  const res = await h
    .http()
    .get(api('/inventory/stock'))
    .query({ warehouseId: warehouse })
    .set(T())
    .expect(200);
  return res.body.items.find((i: { variantId: string }) => i.variantId === variantId);
}

describe('suppliers', () => {
  it('normalizes codes, refuses duplicates, and keeps one preferred supplier per variant', async () => {
    const got = await h
      .http()
      .get(api(`/suppliers/${supplier}`))
      .set(T())
      .expect(200);
    expect(got.body.code).toBe('AQUA-PH');
    const dup = await h
      .http()
      .post(api('/suppliers'))
      .set(T())
      .send({ code: 'AQUA-PH', name: 'Again' })
      .expect(409);
    expect(dup.body.error.code).toBe('code_taken');

    const other = await h
      .http()
      .post(api('/suppliers'))
      .set(T())
      .send({ code: 'REEF', name: 'Reef Imports' })
      .expect(201);
    await h
      .http()
      .post(api(`/suppliers/${supplier}/products`))
      .set(T())
      .send({ variantId: flakes, unitCost: 12000, preferred: true, supplierSku: 'AS-1' })
      .expect(201);
    await h
      .http()
      .post(api(`/suppliers/${supplier}/products`))
      .set(T())
      .send({ variantId: pump, unitCost: 90000 })
      .expect(201);
    await h
      .http()
      .post(api(`/suppliers/${other.body.id}/products`))
      .set(T())
      .send({ variantId: flakes, unitCost: 11000, preferred: true })
      .expect(201);
    const list = await h
      .http()
      .get(api('/supplier-products'))
      .query({ variantId: flakes })
      .set(T())
      .expect(200);
    expect(list.body.items.filter((i: { preferred: boolean }) => i.preferred)).toHaveLength(1);
    expect(list.body.items[0]).toMatchObject({ supplierCode: 'REEF', preferred: true });
    // Back to the first supplier as preferred.
    await h
      .http()
      .post(api(`/suppliers/${supplier}/products`))
      .set(T())
      .send({ variantId: flakes, unitCost: 12000, preferred: true, supplierSku: 'AS-1' })
      .expect(201);
  });
});

describe('purchase order to stock', () => {
  let po: { id: string; lines: { id: string; variantId: string }[] };

  it('drafts an order at the supplier price and needs approval by permission', async () => {
    const res = await h
      .http()
      .post(api('/purchase-orders'))
      .set(T())
      .send({
        supplierId: supplier,
        warehouseId: warehouse,
        expectedDate: '2099-01-01',
        lines: [
          { variantId: flakes, quantity: 10 },
          { variantId: pump, quantity: 2, unitCost: 95000 },
        ],
      })
      .expect(201);
    po = res.body;
    expect(res.body).toMatchObject({ status: 'draft', total: 10 * 12000 + 2 * 95000 });
    expect(res.body.number).toMatch(/^PO-\d{6}$/);
    expect(res.body.lines[0].supplierSku).toBe('AS-1');

    const clerk = await addMember(h, owner, tenant, {
      roleIds: [await roleIdByKey(h, owner, tenant, 'inventory_manager')],
      allBranches: true,
    });
    await h
      .http()
      .post(api(`/purchase-orders/${po.id}/approve`))
      .set(asTenant(clerk, tenant))
      .expect(403);
    await h
      .http()
      .post(api(`/purchase-orders/${po.id}/order`))
      .set(T())
      .expect(409);
    const ok = await h
      .http()
      .post(api(`/purchase-orders/${po.id}/approve`))
      .set(T())
      .expect(200);
    expect(ok.body.status).toBe('approved');
    await h
      .http()
      .patch(api(`/purchase-orders/${po.id}`))
      .set(T())
      .send({ note: 'too late' })
      .expect(409);
    await h
      .http()
      .post(api(`/purchase-orders/${po.id}/order`))
      .set(T())
      .expect(200);
  });

  it('shows ordered stock in reorder suggestions', async () => {
    await h
      .http()
      .post(api('/inventory/reorder-levels'))
      .set(T())
      .send({ variantId: pump, warehouseId: warehouse, reorderLevel: 5 })
      .expect(204);
    const sug = await h.http().get(api('/inventory/reorder-suggestions')).set(T()).expect(200);
    const item = sug.body.items.find((i: { variantId: string }) => i.variantId === pump);
    expect(item).toMatchObject({ onHand: 0, onOrder: 2, suggestedQuantity: 8 });
    expect(item.supplier).toMatchObject({ id: supplier, unitCost: 90000 });
  });

  let receiptId: string;

  it('receives with inspection, lots and landed costs', async () => {
    const draft = await h
      .http()
      .post(api('/goods-receipts'))
      .set(T())
      .send({ purchaseOrderId: po.id, supplierReference: 'DR-77' })
      .expect(201);
    receiptId = draft.body.id;
    expect(draft.body.number).toMatch(/^GRN-/);
    expect(draft.body.lines).toHaveLength(2);
    const [fl, pm] = [
      draft.body.lines.find((l: { variantId: string }) => l.variantId === flakes),
      draft.body.lines.find((l: { variantId: string }) => l.variantId === pump),
    ];
    expect(fl).toMatchObject({ receivedQuantity: 10, unitCost: 12000, outstandingQuantity: 10 });

    // Posting a lot-tracked line without a lot is refused.
    const noLot = await h
      .http()
      .post(api(`/goods-receipts/${receiptId}/post`))
      .set(T())
      .expect(400);
    expect(noLot.body.error.code).toBe('lot_required');

    await h
      .http()
      .patch(api(`/goods-receipts/${receiptId}`))
      .set(T())
      .send({
        lines: [
          {
            purchaseOrderLineId: fl.purchaseOrderLineId,
            variantId: flakes,
            receivedQuantity: 8,
            rejectedQuantity: 2,
            condition: 'mixed',
            inspectionNotes: 'Two cans dented',
            unitCost: 12000,
            lot: { code: 'L2405', expiryDate: '2027-06-30' },
          },
          {
            purchaseOrderLineId: pm.purchaseOrderLineId,
            variantId: pump,
            receivedQuantity: 2,
            unitCost: 95000,
          },
        ],
        charges: [
          { kind: 'freight', amount: 10001, allocation: 'value' },
          { kind: 'duties', amount: 999, allocation: 'quantity' },
        ],
      })
      .expect(200);
    const posted = await h
      .http()
      .post(api(`/goods-receipts/${receiptId}/post`))
      .set(T())
      .expect(200);
    expect(posted.body).toMatchObject({
      status: 'posted',
      goodsTotal: 8 * 12000 + 2 * 95000,
      chargesTotal: 11000,
    });
    const landed = posted.body.lines.reduce((a: number, l: { landedCost: number }) => a + l.landedCost, 0);
    expect(landed).toBe(11000);

    const f = await stock(flakes);
    const p = await stock(pump);
    expect(f.onHand).toBe(8);
    expect(p.onHand).toBe(2);
    expect(f.value + p.value).toBe(96000 + 190000 + 11000);
    expect(f.nearestExpiry).toBe('2027-06-30');

    const order = await h
      .http()
      .get(api(`/purchase-orders/${po.id}`))
      .set(T())
      .expect(200);
    expect(order.body.status).toBe('partially_received');
    const flLine = order.body.lines.find((l: { variantId: string }) => l.variantId === flakes);
    expect(flLine).toMatchObject({ receivedQuantity: 8, rejectedQuantity: 2 });

    await h
      .http()
      .post(api(`/goods-receipts/${receiptId}/post`))
      .set(T())
      .expect(409);
    const ev = await h.owner.db.execute(
      sql`select 1 from outbox_events where type = 'goods_receipt.posted' and payload->>'receiptId' = ${receiptId}`,
    );
    expect(ev).toHaveLength(1);
  });

  it('refuses to receive more than was ordered, then completes the order', async () => {
    const line = po.lines.find((l) => l.variantId === flakes)!;
    const over = await h
      .http()
      .post(api('/goods-receipts'))
      .set(T())
      .send({
        purchaseOrderId: po.id,
        lines: [
          {
            purchaseOrderLineId: line.id,
            variantId: flakes,
            receivedQuantity: 3,
            unitCost: 12000,
            lot: { code: 'L2406', expiryDate: '2027-09-30' },
          },
        ],
      })
      .expect(201);
    const res = await h
      .http()
      .post(api(`/goods-receipts/${over.body.id}/post`))
      .set(T())
      .expect(409);
    expect(res.body.error.code).toBe('quantity_exceeded');
    await h
      .http()
      .patch(api(`/goods-receipts/${over.body.id}`))
      .set(T())
      .send({
        lines: [
          {
            purchaseOrderLineId: line.id,
            variantId: flakes,
            receivedQuantity: 2,
            unitCost: 12000,
            lot: { code: 'L2406', expiryDate: '2027-09-30' },
          },
        ],
      })
      .expect(200);
    await h
      .http()
      .post(api(`/goods-receipts/${over.body.id}/post`))
      .set(T())
      .expect(200);
    const order = await h
      .http()
      .get(api(`/purchase-orders/${po.id}`))
      .set(T())
      .expect(200);
    expect(order.body.status).toBe('received');
    expect(order.body.receivedShare ?? 1).toBe(1);
    const cancel = await h
      .http()
      .post(api(`/purchase-orders/${po.id}/cancel`))
      .set(T())
      .send({ reason: 'test' })
      .expect(409);
    expect(cancel.body.error.code).toBe('invalid_status');
  });

  it('records a supplier invoice against receipts and shows the difference', async () => {
    const rec = await h
      .http()
      .get(api(`/goods-receipts/${receiptId}`))
      .set(T())
      .expect(200);
    const inv = await h
      .http()
      .post(api('/supplier-invoices'))
      .set(T())
      .send({
        supplierId: supplier,
        number: 'INV-1001',
        invoiceDate: '2026-12-01',
        subtotal: rec.body.total + 500,
        taxAmount: 1200,
        receiptIds: [receiptId],
      })
      .expect(201);
    expect(inv.body).toMatchObject({ dueDate: '2026-12-31', receiptsTotal: rec.body.total, difference: 500 });
    expect(inv.body.total).toBe(rec.body.total + 500 + 1200);
    const dup = await h
      .http()
      .post(api('/supplier-invoices'))
      .set(T())
      .send({ supplierId: supplier, number: 'INV-1001', invoiceDate: '2026-12-01', subtotal: 1 })
      .expect(409);
    expect(dup.body.error.code).toBe('invoice_number_taken');
    // A receipt is on one invoice at a time.
    await h
      .http()
      .post(api('/supplier-invoices'))
      .set(T())
      .send({
        supplierId: supplier,
        number: 'INV-1002',
        invoiceDate: '2026-12-01',
        subtotal: 1,
        receiptIds: [receiptId],
      })
      .expect(400);
    const uninvoiced = await h
      .http()
      .get(api('/goods-receipts'))
      .query({ uninvoiced: 'true' })
      .set(T())
      .expect(200);
    expect(uninvoiced.body.items.some((r: { id: string }) => r.id === receiptId)).toBe(false);
    const voided = await h
      .http()
      .post(api(`/supplier-invoices/${inv.body.id}/void`))
      .set(T())
      .send({ reason: 'Wrong amount' })
      .expect(200);
    expect(voided.body).toMatchObject({ status: 'void', receipts: [] });
    // The number can be used again once the first invoice is void.
    await h
      .http()
      .post(api('/supplier-invoices'))
      .set(T())
      .send({
        supplierId: supplier,
        number: 'INV-1001',
        invoiceDate: '2026-12-01',
        subtotal: 1,
        receiptIds: [receiptId],
      })
      .expect(201);
  });

  it('returns goods to the supplier from the same lot', async () => {
    const rec = await h
      .http()
      .get(api(`/goods-receipts/${receiptId}`))
      .set(T())
      .expect(200);
    const fl = rec.body.lines.find((l: { variantId: string }) => l.variantId === flakes);
    const before = await stock(flakes);
    const ret = await h
      .http()
      .post(api('/purchase-returns'))
      .set(T())
      .send({
        goodsReceiptId: receiptId,
        reason: 'Dented',
        lines: [{ goodsReceiptLineId: fl.id, quantity: 3 }],
      })
      .expect(201);
    expect(ret.body.number).toMatch(/^RTN-/);
    expect(ret.body).toMatchObject({ creditTotal: 36000 });
    expect(ret.body.lines[0].lotCode).toBe('L2405');
    const after = await stock(flakes);
    expect(after.onHand).toBe(before.onHand - 3);
    expect(before.value - after.value).toBe(ret.body.stockValue);
    const over = await h
      .http()
      .post(api('/purchase-returns'))
      .set(T())
      .send({
        goodsReceiptId: receiptId,
        reason: 'More',
        lines: [{ goodsReceiptLineId: fl.id, quantity: 6 }],
      })
      .expect(409);
    expect(over.body.error.code).toBe('quantity_exceeded');
    const rec2 = await h
      .http()
      .get(api(`/goods-receipts/${receiptId}`))
      .set(T())
      .expect(200);
    expect(rec2.body.lines.find((l: { id: string }) => l.id === fl.id).returnedQuantity).toBe(3);
  });

  it('reports supplier performance', async () => {
    const perf = await h
      .http()
      .get(api(`/suppliers/${supplier}/performance`))
      .set(T())
      .expect(200);
    expect(perf.body).toMatchObject({ receipts: 2, purchaseOrders: 1, onTimeRate: 1, fillRate: 1 });
    expect(perf.body.rejectRate).toBeCloseTo(2 / 14, 4);
    expect(perf.body.returnRate).toBeCloseTo(3 / 12, 4);
  });
});

describe('shipments', () => {
  it('tracks a shipment and stores its documents privately', async () => {
    const sh = await h
      .http()
      .post(api('/shipments'))
      .set(T())
      .send({
        supplierId: supplier,
        reference: 'AWB 123',
        carrier: 'PAL Cargo',
        expectedArrival: '2026-12-20',
      })
      .expect(201);
    expect(sh.body.number).toMatch(/^SHP-/);
    const pdf = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n');
    const up = await h
      .http()
      .post(api(`/shipments/${sh.body.id}/documents`))
      .query({ kind: 'health_certificate', fileName: 'cert.pdf' })
      .set(T())
      .set('Content-Type', 'application/pdf')
      .send(pdf)
      .expect(201);
    expect(up.body.documents[0]).toMatchObject({ kind: 'health_certificate', fileName: 'cert.pdf' });
    expect(up.body.documents[0].url).toContain('X-Amz-Signature');
    await h
      .http()
      .post(api(`/shipments/${sh.body.id}/documents`))
      .query({ kind: 'other', fileName: 'fake.pdf' })
      .set(T())
      .set('Content-Type', 'application/pdf')
      .send(Buffer.from('not a pdf'))
      .expect(400);
    const arrived = await h
      .http()
      .patch(api(`/shipments/${sh.body.id}`))
      .set(T())
      .send({ status: 'arrived' })
      .expect(200);
    expect(arrived.body.arrivedAt).not.toBeNull();
    const removed = await h
      .http()
      .delete(api(`/shipments/${sh.body.id}/documents/${up.body.documents[0].id}`))
      .set(T())
      .expect(200);
    expect(removed.body.documents).toHaveLength(0);
  });
});

describe('plan and permissions', () => {
  it('needs the procurement feature and procurement.read', async () => {
    const cashier = await addMember(h, owner, tenant, {
      roleIds: [await roleIdByKey(h, owner, tenant, 'cashier')],
      allBranches: true,
    });
    await h.http().get(api('/suppliers')).set(asTenant(cashier, tenant)).expect(403);
    const other = await signUp(h, 'owner2');
    const t2 = await createTenant(h, other, 'Starter Shop');
    await h.owner.db.execute(sql`
      insert into tenant_entitlement_overrides (tenant_id, key, enabled, note) values (${t2}, 'procurement', false, 'test')`);
    const res = await h.http().get(api('/suppliers')).set(asTenant(other, t2)).expect(403);
    expect(res.body.error.code).toBe('feature_not_in_plan');
  });
});
