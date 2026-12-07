import { randomUUID } from 'node:crypto';
import { signWebhook } from '@abos/payments';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FakePayments } from './fake-payments.js';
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
 * Milestone 11b, commerce (ADR-039): the shop's storefront settings and its own PayMongo account, the
 * public catalog and cart quotes, orders placed by verified buyers, payment confirmed only by reading
 * the checkout with the shop's key (webhook or refresh), stock held by open orders, staff order
 * handling, the handover at the till (one sale, the "online" tender exactly what was paid), refunds,
 * expiry and late payments.
 */
let h: Harness;
const payments = new FakePayments();
let owner: SignedIn;
let cashier: SignedIn;
let buyer: SignedIn;
let unverified: SignedIn;
let other: SignedIn;
let tenant: string;
let otherTenant: string;
let slug: string;
let branch: string;
let store: string;
let terminal: string;
let sponge: string; // product variant, published
let sponge2: string; // product id of sponge
let heater: string; // product variant, not published
let feeItem: string; // service variant for delivery fees
let zone: string;
let webhookSecret: string;

const api = (path: string) => `/api/v1${path}`;
const T = (u: SignedIn = owner) => asTenant(u, tenant);
const key = () => ({ 'Idempotency-Key': randomUUID() });
const letters = () =>
  randomUUID()
    .replace(/[^a-f]/g, '')
    .slice(0, 6)
    .padEnd(6, 'a');

async function product(name: string, kind: 'product' | 'service', price: number) {
  const res = await h
    .http()
    .post(api('/products'))
    .set(T())
    .send({ name, kind, variants: [{ sku: `WB-${letters()}`, price }] })
    .expect(201);
  return { productId: res.body.id as string, variantId: res.body.variants[0].id as string };
}

async function onHand(variantId: string): Promise<number> {
  const res = await h.http().get(api('/inventory/stock')).query({ warehouseId: store }).set(T()).expect(200);
  return res.body.items.find((i: { variantId: string }) => i.variantId === variantId)?.onHand ?? 0;
}

function place(body: Record<string, unknown>, user: SignedIn = buyer) {
  return h
    .http()
    .post(api(`/store/${slug}/orders`))
    .set(user.auth)
    .send({
      branchId: branch,
      contactName: 'Mia Santos',
      contactPhone: '+63 917 555 0199',
      clientUuid: randomUUID(),
      ...body,
    });
}

function webhook(checkoutId: string, secret = webhookSecret) {
  const body = JSON.stringify({
    data: {
      attributes: {
        type: 'checkout_session.payment.paid',
        data: {
          id: checkoutId,
          attributes: { checkout_url: 'https://x.test', status: 'active', payments: [] },
        },
      },
    },
  });
  return h
    .http()
    .post(api(`/webhooks/paymongo/${tenant}`))
    .set('Content-Type', 'application/json')
    .set('Paymongo-Signature', signWebhook(body, secret, false))
    .send(body);
}

async function journal(sourceType: string, sourceId: string) {
  const rows = await h.owner.db.execute<{ key: string | null; amount: string }>(sql`
    select g.system_key as key, sum(l.debit - l.credit) as amount
    from journal_entries e join journal_entry_lines l on l.entry_id = e.id join gl_accounts g on g.id = l.account_id
    where e.tenant_id = ${tenant} and e.source_type = ${sourceType} and e.source_id = ${sourceId}
    group by g.system_key`);
  return Object.fromEntries(rows.map((r) => [r.key, Number(r.amount)]));
}

beforeAll(async () => {
  h = await startHarness({ PUBLIC_API_URL: 'https://api.example.test/api/v1' }, { payments });
  owner = await signUp(h, 'web-owner');
  tenant = await createTenant(h, owner, 'Reef Online');
  cashier = await addMember(h, owner, tenant, {
    roleIds: [await roleIdByKey(h, owner, tenant, 'cashier')],
    allBranches: true,
  });
  buyer = await signUp(h, 'web-buyer');
  unverified = await signUp(h, 'web-unverified', false);
  other = await signUp(h, 'web-other');
  otherTenant = await createTenant(h, other, 'Elsewhere Online');

  branch = (await h.http().get(api('/branches')).set(T()).expect(200)).body.items[0].id;
  store = (await h.http().get(api('/warehouses')).set(T()).expect(200)).body.items[0].id;
  await h
    .http()
    .put(api('/pos/settings'))
    .set(T())
    .send({
      registeredName: 'Reef Online Inc.',
      tin: '123-456-789-00000',
      businessAddress: '1 Reef Road, Manila',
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
      .send({ code: 'W1', name: 'Counter', branchId: branch, warehouseId: store })
      .expect(201)
  ).body.id;
  await h
    .http()
    .post(api('/cash-sessions'))
    .set(T(cashier))
    .set(key())
    .send({ terminalId: terminal, openingFloat: 0 })
    .expect(201);

  const s = await product('Filter sponge', 'product', 25000);
  sponge = s.variantId;
  sponge2 = s.productId;
  heater = (await product('Heater 100 W', 'product', 120000)).variantId;
  feeItem = (await product('Delivery fee', 'service', 0)).variantId;
  await h
    .http()
    .post(api('/inventory/adjustments'))
    .set(T())
    .send({
      warehouseId: store,
      reason: 'opening',
      lines: [
        { variantId: sponge, quantity: 10, unitCost: 10000 },
        { variantId: heater, quantity: 3, unitCost: 60000 },
      ],
    })
    .expect(201);
});

afterAll(async () => {
  await h?.close();
});

describe('storefront set-up', () => {
  it('keeps the store closed until it is enabled', async () => {
    const settings = await h.http().get(api('/storefront/settings')).set(T()).expect(200);
    slug = settings.body.slug;
    expect(settings.body).toMatchObject({ enabled: false, gateway: { connected: false } });
    await h
      .http()
      .get(api(`/store/${slug}`))
      .expect(404);
  });

  it('checks PayMongo keys and registers the webhook', async () => {
    payments.badKeys.add('sk_test_wrongwrong1');
    const bad = await h
      .http()
      .put(api('/storefront/gateway'))
      .set(T())
      .send({ publicKey: 'pk_test_abcdefgh1', secretKey: 'sk_test_wrongwrong1', methods: ['gcash'] })
      .expect(502);
    expect(bad.body.error.code).toBe('payment_gateway_error');

    const ok = await h
      .http()
      .put(api('/storefront/gateway'))
      .set(T())
      .send({ publicKey: 'pk_test_abcdefgh1', secretKey: 'sk_test_goodgood1', methods: ['gcash', 'card'] })
      .expect(200);
    expect(ok.body.gateway).toMatchObject({
      connected: true,
      live: false,
      webhook: true,
      methods: ['gcash', 'card'],
    });
    const hook = [...payments.webhooks.values()].find((w) => !w.disabled)!;
    expect(hook.url).toBe(`https://api.example.test/api/v1/webhooks/paymongo/${tenant}`);
    webhookSecret = hook.secret;

    // The secret key never comes back, and is stored encrypted.
    expect(JSON.stringify(ok.body)).not.toContain('sk_test_goodgood1');
    const raw = await h.owner.db.execute(sql`select * from storefront_settings where tenant_id = ${tenant}`);
    expect(JSON.stringify(raw[0])).not.toContain('sk_test_goodgood1');
  });

  it('enables the store, a branch, a zone and a product', async () => {
    await h
      .http()
      .patch(api('/storefront/settings'))
      .set(T())
      .send({ enabled: true, displayName: 'Reef Online', feeVariantId: feeItem, payAtPickup: true })
      .expect(200);
    await h
      .http()
      .put(api(`/storefront/branches/${branch}`))
      .set(T())
      .send({ warehouseId: store, pickup: true, delivery: true })
      .expect(200);

    const courierFish = await h
      .http()
      .post(api('/storefront/zones'))
      .set(T())
      .send({ branchId: branch, name: 'Nationwide', method: 'courier', fee: 20000, livestockAllowed: true })
      .expect(400);
    expect(courierFish.body.error.code).toBe('validation_failed');

    zone = (
      await h
        .http()
        .post(api('/storefront/zones'))
        .set(T())
        .send({ branchId: branch, name: 'Pasig', method: 'delivery', postalCodes: ['1600-1612'], fee: 15000 })
        .expect(201)
    ).body.id;

    // The zone list works with and without the optional branch filter.
    const all = await h.http().get(api('/storefront/zones')).set(T()).expect(200);
    expect(all.body.map((z: { id: string }) => z.id)).toContain(zone);
    const mine = await h
      .http()
      .get(api('/storefront/zones'))
      .query({ branchId: branch })
      .set(T())
      .expect(200);
    expect(mine.body.map((z: { id: string }) => z.id)).toContain(zone);

    await h
      .http()
      .put(api(`/storefront/items/product/${sponge2}`))
      .set(T())
      .send({ published: true, featured: true })
      .expect(200);

    // A cashier may not change the storefront.
    await h.http().patch(api('/storefront/settings')).set(T(cashier)).send({ enabled: false }).expect(403);
  });
});

describe('the public store', () => {
  it('lists only published items, with availability', async () => {
    const info = await h
      .http()
      .get(api(`/store/${slug}`))
      .expect(200);
    expect(info.body.branches[0]).toMatchObject({ id: branch, pickup: true, delivery: true });
    const page = await h
      .http()
      .get(api(`/store/${slug}/catalog`))
      .query({ branchId: branch })
      .expect(200);
    expect(page.body.items.map((i: { name: string }) => i.name)).toEqual(['Filter sponge']);
    const item = await h
      .http()
      .get(api(`/store/${slug}/items/product/${sponge2}`))
      .query({ branchId: branch })
      .expect(200);
    expect(item.body.variants[0]).toMatchObject({ variantId: sponge, price: 25000, available: 10 });
  });

  it('quotes a cart and names its problems', async () => {
    const q = await h
      .http()
      .post(api(`/store/${slug}/quote`))
      .send({
        branchId: branch,
        lines: [
          { variantId: sponge, quantity: 11 },
          { variantId: heater, quantity: 1 },
        ],
      })
      .expect(200);
    expect(q.body.problems.map((p: { line: number; code: string }) => [p.line, p.code])).toEqual(
      expect.arrayContaining([
        [0, 'insufficient_stock'],
        [1, 'not_sold_online'],
      ]),
    );

    const delivery = await h
      .http()
      .post(api(`/store/${slug}/quote`))
      .send({
        branchId: branch,
        fulfilment: 'delivery',
        zoneId: zone,
        postalCode: '1600',
        paymentMode: 'at_pickup',
        lines: [{ variantId: sponge, quantity: 2 }],
      })
      .expect(200);
    expect(delivery.body).toMatchObject({ itemsTotal: 50000, fee: 15000, total: 65000 });
    expect(delivery.body.problems.map((p: { code: string }) => p.code)).toContain('online_payment_required');

    const outside = await h
      .http()
      .post(api(`/store/${slug}/quote`))
      .send({
        branchId: branch,
        fulfilment: 'delivery',
        zoneId: zone,
        postalCode: '1000',
        lines: [{ variantId: sponge, quantity: 2 }],
      })
      .expect(200);
    expect(outside.body.problems.map((p: { code: string }) => p.code)).toContain('zone_not_covered');
  });
});

describe('orders, payment and the till', () => {
  let orderId: string;
  let checkoutId: string;
  let total: number;

  it('needs a verified email to order', async () => {
    const res = await place({ lines: [{ variantId: sponge, quantity: 1 }] }, unverified);
    expect(res.status).toBe(403);
  });

  it('places a delivery order paid online, and holds its stock', async () => {
    const clientUuid = randomUUID();
    const body = {
      fulfilment: 'delivery',
      zoneId: zone,
      postalCode: '1603',
      address: { line1: '8 Acacia St.', city: 'Pasig', province: 'Metro Manila', postalCode: '1603' },
      lines: [{ variantId: sponge, quantity: 3 }],
      clientUuid,
    };
    const res = await place(body).expect(201);
    orderId = res.body.order.id;
    total = res.body.order.total;
    expect(res.body.order).toMatchObject({
      status: 'awaiting_payment',
      itemsTotal: 75000,
      fee: 15000,
      total: 90000,
      paymentMode: 'online',
    });
    expect(res.body.order.number).toMatch(/^WEB-/);
    expect(res.body.checkoutUrl).toMatch(/^https:\/\/checkout\.test\//);
    checkoutId = payments.last().id;
    expect(payments.last().key).toBe('sk_test_goodgood1');
    expect(payments.last().input.lines.reduce((a, l) => a + l.amount * l.quantity, 0)).toBe(90000);

    // The same checkout again answers with the same order.
    const again = await place(body).expect(201);
    expect(again.body.order.id).toBe(orderId);

    const item = await h
      .http()
      .get(api(`/store/${slug}/items/product/${sponge2}`))
      .query({ branchId: branch })
      .expect(200);
    expect(item.body.variants[0].available).toBe(7);
  });

  it('records payment only from what PayMongo answers', async () => {
    const before = await h
      .http()
      .post(api(`/me/orders/${orderId}/refresh`))
      .set(buyer.auth)
      .expect(200);
    expect(before.body.status).toBe('awaiting_payment');

    payments.pay(checkoutId);
    await webhook(checkoutId, 'whsk_not_the_secret').expect(403);
    await webhook(checkoutId).expect(200);

    const mine = await h
      .http()
      .get(api(`/me/orders/${orderId}`))
      .set(buyer.auth)
      .expect(200);
    expect(mine.body).toMatchObject({ status: 'placed', paymentStatus: 'paid', cancellable: false });
    const notes = await h.owner.db.execute<{ kind: string }>(
      sql`select kind from user_notifications where user_id = ${buyer.userId} and kind = 'order'`,
    );
    expect(notes.length).toBeGreaterThan(0);

    // Others never see it.
    await h
      .http()
      .get(api(`/me/orders/${orderId}`))
      .set(other.auth)
      .expect(404);
    await h
      .http()
      .get(api(`/orders/${orderId}`))
      .set(asTenant(other, otherTenant))
      .expect(404);
  });

  it('moves along for staff, then is handed over at the till', async () => {
    const list = await h.http().get(api('/orders')).query({ status: 'open' }).set(T()).expect(200);
    expect(list.body.items.map((o: { id: string }) => o.id)).toContain(orderId);
    await h
      .http()
      .post(api(`/orders/${orderId}/status`))
      .set(T())
      .send({ status: 'delivered' })
      .expect(409);
    await h
      .http()
      .post(api(`/orders/${orderId}/status`))
      .set(T())
      .send({ status: 'preparing' })
      .expect(200);
    await h
      .http()
      .post(api(`/orders/${orderId}/status`))
      .set(T())
      .send({ status: 'ready' })
      .expect(200);

    const till = await h
      .http()
      .get(api('/pos/orders'))
      .query({ terminalId: terminal })
      .set(T(cashier))
      .expect(200);
    const o = till.body.find((x: { id: string }) => x.id === orderId);
    expect(o).toMatchObject({ paidOnline: 90000, status: 'ready' });
    const lines = o.lines.map((l: { id: string; variantId: string; quantity: number }) => ({
      variantId: l.variantId,
      quantity: l.quantity,
      orderItemId: l.id,
    }));

    const sale = (body: Record<string, unknown>) =>
      h
        .http()
        .post(api('/sales'))
        .set(T(cashier))
        .set(key())
        .send({ terminalId: terminal, ...body });

    const short = await sale({
      lines,
      payments: [
        { method: 'online', amount: 80000 },
        { method: 'cash', amount: 10000 },
      ],
    });
    expect(short.status).toBe(422);
    expect(short.body.error.code).toBe('order_mismatch');
    const partial = await sale({ lines: lines.slice(0, 1), payments: [{ method: 'online', amount: 90000 }] });
    expect(partial.status).toBe(422);
    const notOrdered = await sale({
      lines: [{ variantId: heater, quantity: 1 }],
      payments: [{ method: 'online', amount: 120000 }],
    });
    expect(notOrdered.status).toBe(422);

    const before = await onHand(sponge);
    const sold = await sale({ lines, payments: [{ method: 'online', amount: 90000 }] });
    expect(sold.status).toBe(201);
    expect(sold.body.total).toBe(total);
    expect(await onHand(sponge)).toBe(before - 3);
    expect(sold.body.lines.every((l: { orderItemId: string | null }) => l.orderItemId !== null)).toBe(true);

    const after = await h
      .http()
      .get(api(`/orders/${orderId}`))
      .set(T())
      .expect(200);
    expect(after.body).toMatchObject({ status: 'dispatched', sale: { id: sold.body.id } });
    const books = await journal('sale', sold.body.id);
    expect(books.online_receivables).toBe(90000);

    // Handed over once only.
    const twice = await sale({ lines, payments: [{ method: 'online', amount: 90000 }] });
    expect(twice.status).toBe(409);
    expect(twice.body.error.code).toBe('invalid_status');

    await h
      .http()
      .post(api(`/orders/${orderId}/status`))
      .set(T())
      .send({ status: 'delivered' })
      .expect(200);
  });

  it('refuses an online tender without its order', async () => {
    const res = await h
      .http()
      .post(api('/sales'))
      .set(T(cashier))
      .set(key())
      .send({
        terminalId: terminal,
        lines: [{ variantId: sponge, quantity: 1 }],
        payments: [{ method: 'online', amount: 25000 }],
      });
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('order_mismatch');
  });
});

describe('cancelling, refunds and expiry', () => {
  it('lets a buyer cancel an order paid at pickup', async () => {
    const res = await place({ paymentMode: 'at_pickup', lines: [{ variantId: sponge, quantity: 1 }] }).expect(
      201,
    );
    expect(res.body.order).toMatchObject({ status: 'placed', paymentStatus: 'unpaid', cancellable: true });
    expect(res.body.checkoutUrl).toBeNull();
    const cancelled = await h
      .http()
      .post(api(`/me/orders/${res.body.order.id}/cancel`))
      .set(buyer.auth)
      .expect(200);
    expect(cancelled.body.status).toBe('cancelled');
  });

  it('refunds a paid order through PayMongo when staff cancel it', async () => {
    const res = await place({ lines: [{ variantId: sponge, quantity: 1 }] }).expect(201);
    const id = res.body.order.id;
    payments.pay(payments.last().id);
    await h
      .http()
      .post(api(`/me/orders/${id}/refresh`))
      .set(buyer.auth)
      .expect(200);

    // The buyer can no longer cancel a paid order.
    await h
      .http()
      .post(api(`/me/orders/${id}/cancel`))
      .set(buyer.auth)
      .expect(409);

    const refunds = payments.refunds.length;
    const cancelled = await h
      .http()
      .post(api(`/orders/${id}/cancel`))
      .set(T())
      .set(key())
      .send({ reason: 'Out of stock after all' })
      .expect(200);
    expect(cancelled.body).toMatchObject({ status: 'cancelled', paymentStatus: 'refunded' });
    expect(payments.refunds.length).toBe(refunds + 1);
    expect(payments.refunds.at(-1)).toMatchObject({ amount: 25000, key: 'sk_test_goodgood1' });
  });

  it('expires unpaid orders, and marks a late payment for refund', async () => {
    const res = await place({ lines: [{ variantId: sponge, quantity: 2 }] }).expect(201);
    const id = res.body.order.id;
    const checkout = payments.last().id;
    await h.owner.db.execute(
      sql`update orders set hold_until = now() - interval '1 minute' where id = ${id}`,
    );
    const due = await h.owner.db.execute<{ v: unknown }>(sql`select app_orders_due(50) as v`);
    expect(JSON.stringify(due[0]!.v)).toContain(id);
    await h.owner.db.execute(sql`select app_order_expire(${id}::uuid)`);
    const expired = await h
      .http()
      .get(api(`/me/orders/${id}`))
      .set(buyer.auth)
      .expect(200);
    expect(expired.body.status).toBe('expired');

    // The buyer paid anyway, in a tab left open.
    payments.pay(checkout);
    await webhook(checkout).expect(200);
    const staff = await h
      .http()
      .get(api(`/orders/${id}`))
      .set(T())
      .expect(200);
    expect(staff.body).toMatchObject({ status: 'expired', refundDue: true });
    const payment = staff.body.payments.find((p: { refundDue: boolean }) => p.refundDue);

    await h
      .http()
      .post(api(`/orders/${id}/payments/${payment.id}/refund`))
      .set(T())
      .set(key())
      .expect(200);
    const after = await h
      .http()
      .get(api(`/orders/${id}`))
      .set(T())
      .expect(200);
    expect(after.body.refundDue).toBe(false);
    expect(after.body.payments.find((p: { id: string }) => p.id === payment.id).status).toBe('refunded');
  });
});

describe('live animals online', () => {
  let fish: string;
  let saleable: string;

  async function openBatch(body: Record<string, unknown>) {
    return (
      await h
        .http()
        .post(api('/livestock/batches'))
        .set({ ...T(), ...key() })
        .send({ warehouseId: store, ...body })
        .expect(201)
    ).body as { id: string };
  }
  const quote = (body: Record<string, unknown>) =>
    h
      .http()
      .post(api(`/store/${slug}/quote`))
      .send({ branchId: branch, ...body })
      .expect(200);
  const codes = (res: { body: { problems: { code: string }[] } }) => res.body.problems.map((p) => p.code);

  it('offers only saleable heads, for pickup unless the shop allows its own delivery', async () => {
    fish = (
      await h
        .http()
        .post(api('/livestock/listings'))
        .set(T())
        .send({ code: `WEB-F-${letters()}`, name: 'Neon tetra', group: 'freshwater_fish', price: 5000 })
        .expect(201)
    ).body.id;
    saleable = (await openBatch({ listingId: fish, quantity: 4, totalCost: 8000, status: 'saleable' })).id;
    await openBatch({ listingId: fish, quantity: 6, totalCost: 12000 }); // in quarantine
    await h
      .http()
      .put(api(`/storefront/items/livestock/${fish}`))
      .set(T())
      .send({ published: true })
      .expect(200);

    const item = await h
      .http()
      .get(api(`/store/${slug}/items/livestock/${fish}`))
      .query({ branchId: branch })
      .expect(200);
    expect(item.body).toMatchObject({ available: 4, notYetForSale: 6, livestockMode: 'pickup_only' });
    expect(item.body.imageUrls).toEqual([]);

    // A catalog picture of the listing shows on the store (the first one is the thumbnail).
    await h
      .http()
      .post(api(`/livestock/listings/${fish}/images`))
      .set(T())
      .set('Content-Type', 'image/png')
      .send(
        Buffer.from(
          'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
          'base64',
        ),
      )
      .expect(201);
    const pictured = await h
      .http()
      .get(api(`/store/${slug}/items/livestock/${fish}`))
      .query({ branchId: branch })
      .expect(200);
    expect(pictured.body.imageUrls).toHaveLength(1);
    expect(pictured.body.imageUrls[0]).toContain('X-Amz-Signature');
    const listed = await h
      .http()
      .get(api(`/store/${slug}/catalog`))
      .query({ branchId: branch, kind: 'livestock', q: 'Neon tetra' })
      .expect(200);
    expect(listed.body.items.find((i: { id: string }) => i.id === fish).imageUrl).toContain('X-Amz-Signature');

    expect(codes(await quote({ lines: [{ listingId: fish, quantity: 5 }] }))).toContain('insufficient_stock');
    const delivered = await quote({
      fulfilment: 'delivery',
      zoneId: zone,
      postalCode: '1600',
      lines: [{ listingId: fish, quantity: 2 }],
    });
    expect(codes(delivered)).toContain('livestock_pickup_only');

    // Even when the shop delivers fish, never by courier.
    await h
      .http()
      .put(api(`/storefront/items/livestock/${fish}`))
      .set(T())
      .send({ published: true, livestockMode: 'pickup_and_delivery' })
      .expect(200);
    const courier = (
      await h
        .http()
        .post(api('/storefront/zones'))
        .set(T())
        .send({ branchId: branch, name: 'Nationwide', method: 'courier', fee: 25000 })
        .expect(201)
    ).body.id;
    const shipped = await quote({
      fulfilment: 'courier',
      zoneId: courier,
      postalCode: '9000',
      lines: [{ listingId: fish, quantity: 2 }],
    });
    expect(codes(shipped)).toContain('livestock_not_by_courier');
    // A delivery zone that does not take live animals, and one that blocks this species.
    const noFish = await quote({
      fulfilment: 'delivery',
      zoneId: zone,
      postalCode: '1600',
      lines: [{ listingId: fish, quantity: 2 }],
    });
    expect(noFish.body.problems[0].message).toContain('Live animals are not delivered to Pasig');
    const blocked = (
      await h
        .http()
        .post(api('/storefront/zones'))
        .set(T())
        .send({
          branchId: branch,
          name: 'Marikina',
          method: 'delivery',
          postalCodes: ['1800'],
          fee: 10000,
          livestockAllowed: true,
          blockedListingIds: [fish],
        })
        .expect(201)
    ).body.id;
    expect(
      codes(
        await quote({
          fulfilment: 'delivery',
          zoneId: blocked,
          postalCode: '1800',
          lines: [{ listingId: fish, quantity: 2 }],
        }),
      ),
    ).toEqual(['zone_blocked']);
  });

  it('hands the heads over from the saleable batch at the till', async () => {
    const placed = await place({
      paymentMode: 'at_pickup',
      lines: [{ listingId: fish, quantity: 2 }],
    }).expect(201);
    expect(placed.body.order).toMatchObject({ status: 'placed', total: 10000 });
    const till = await h
      .http()
      .get(api('/pos/orders'))
      .query({ terminalId: terminal })
      .set(T(cashier))
      .expect(200);
    const o = till.body.find((x: { id: string }) => x.id === placed.body.order.id);
    const sold = await h
      .http()
      .post(api('/sales'))
      .set(T(cashier))
      .set(key())
      .send({
        terminalId: terminal,
        lines: [{ listingId: fish, quantity: 2, orderItemId: o.lines[0].id }],
        payments: [{ method: 'cash', amount: 10000 }],
      })
      .expect(201);
    expect(sold.body.lines[0]).toMatchObject({ batchId: saleable, quantity: 2 });
    const order = await h
      .http()
      .get(api(`/orders/${placed.body.order.id}`))
      .set(T())
      .expect(200);
    expect(order.body.status).toBe('completed');
    const batch = await h
      .http()
      .get(api(`/livestock/batches/${saleable}`))
      .set(T())
      .expect(200);
    expect(batch.body.onHand).toBe(2);
  });

  it('keeps animals sold one at a time off the store', async () => {
    const tracked = (
      await h
        .http()
        .post(api('/livestock/listings'))
        .set(T())
        .send({
          code: `WEB-K-${letters()}`,
          name: 'Koi',
          group: 'freshwater_fish',
          price: 500000,
          individualTracking: true,
        })
        .expect(201)
    ).body.id;
    await h
      .http()
      .put(api(`/storefront/items/livestock/${tracked}`))
      .set(T())
      .send({ published: true })
      .expect(400);
  });
});

describe('bulk publishing', () => {
  it('publishes the chosen items or all matching, skipping tracked animals, with an audit row each', async () => {
    const tag = letters();
    const a = await product(`Bulk ${tag} net`, 'product', 15000);
    const b = await product(`Bulk ${tag} scraper`, 'product', 25000);
    const svc = await product(`Bulk ${tag} cleaning`, 'service', 50000);
    const listing = async (name: string, individualTracking: boolean) =>
      (
        await h
          .http()
          .post(api('/livestock/listings'))
          .set(T())
          .send({ code: `BLK-${letters()}`, name, group: 'freshwater_fish', price: 4500, individualTracking })
          .expect(201)
      ).body.id as string;
    const guppy = await listing(`Bulk ${tag} guppy`, false);
    const arowana = await listing(`Bulk ${tag} arowana`, true);

    const bulk = (body: object, user = owner) =>
      h.http().post(api('/storefront/items/bulk')).set(T(user)).send(body);
    const state = async () => {
      const res = await h
        .http()
        .get(api('/storefront/items'))
        .query({ q: `Bulk ${tag}` })
        .set(T())
        .expect(200);
      return Object.fromEntries(
        res.body.items.map((i: { id: string; published: boolean; livestockMode: string | null }) => [
          i.id,
          { published: i.published, livestockMode: i.livestockMode },
        ]),
      );
    };

    await bulk({ published: true, items: [{ kind: 'product', id: a.productId }] }, cashier).expect(403);
    const refused = await bulk({ published: true }).expect(400);
    expect(refused.body.error.code).toBe('validation_failed');

    const chosen = await bulk({
      published: true,
      items: [
        { kind: 'product', id: a.productId },
        { kind: 'product', id: svc.productId },
      ],
    }).expect(200);
    expect(chosen.body).toEqual({
      changed: 1,
      unchanged: 0,
      skipped: { inactive: 0, individuallyTracked: 0, notFound: 1 },
    });

    const all = await bulk({ published: true, filter: { q: `Bulk ${tag}` } }).expect(200);
    expect(all.body).toEqual({
      changed: 2,
      unchanged: 1,
      skipped: { inactive: 0, individuallyTracked: 1, notFound: 0 },
    });
    expect(await state()).toMatchObject({
      [a.productId]: { published: true },
      [b.productId]: { published: true },
      [guppy]: { published: true, livestockMode: 'pickup_only' },
      [arowana]: { published: false },
    });

    const hidden = await bulk({ published: false, filter: { kind: 'livestock', q: `Bulk ${tag}` } }).expect(
      200,
    );
    expect(hidden.body.changed).toBe(1);
    expect((await state())[guppy].published).toBe(false);

    const audits = await h.owner.db.execute<{ n: string }>(sql`
      select count(*) as n from audit_logs
      where tenant_id = ${tenant} and action in ('storefront.item_published', 'storefront.item_hidden')
        and entity_id in (${a.productId}, ${b.productId}, ${guppy})`);
    expect(Number(audits[0]!.n)).toBe(4);
  });
});
