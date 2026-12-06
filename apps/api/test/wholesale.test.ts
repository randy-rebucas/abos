import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buyerInvitationToken } from '../src/commerce/wholesale.js';
import { FakePayments } from './fake-payments.js';
import {
  addMember,
  asTenant,
  createTenant,
  type Harness,
  lastEvent,
  roleIdByKey,
  type SignedIn,
  signUp,
  startHarness,
} from './helpers.js';

/**
 * Milestone 11c, wholesale and app ordering (ADR-040): buyers invited by email from a wholesale
 * customer's record, price-list prices on the storefront, orders that wait for the shop to confirm
 * (holding stock), quantities lowered at confirmation, orders on account within the credit limit and
 * charged at the till, and online payment from the customer app returning through the storefront.
 */
let h: Harness;
const payments = new FakePayments();
let owner: SignedIn;
let cashier: SignedIn;
let buyer: SignedIn;
let stranger: SignedIn;
let tenant: string;
let slug: string;
let branch: string;
let store: string;
let terminal: string;
let sponge: string;
let spongeProduct: string;
let feeItem: string;
let business: string;
let priceList: string;
let buyerId: string;
let token: string;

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
    .send({ name, kind, variants: [{ sku: `WH-${letters()}`, price }] })
    .expect(201);
  return { productId: res.body.id as string, variantId: res.body.variants[0].id as string };
}

async function stock(variantId: string): Promise<{ onHand: number; available: number }> {
  const res = await h
    .http()
    .get(api(`/store/${slug}/items/product/${spongeProduct}`))
    .query({ branchId: branch })
    .expect(200);
  const v = res.body.variants.find((x: { variantId: string }) => x.variantId === variantId);
  const inv = await h.http().get(api('/inventory/stock')).query({ warehouseId: store }).set(T()).expect(200);
  return {
    onHand: inv.body.items.find((i: { variantId: string }) => i.variantId === variantId)?.onHand ?? 0,
    available: v.available,
  };
}

function place(body: Record<string, unknown>, user: SignedIn = buyer) {
  return h
    .http()
    .post(api(`/store/${slug}/orders`))
    .set(user.auth)
    .send({
      branchId: branch,
      contactName: 'Ben Cruz',
      contactPhone: '+63 917 555 0100',
      clientUuid: randomUUID(),
      ...body,
    });
}

beforeAll(async () => {
  h = await startHarness({ PUBLIC_API_URL: 'https://api.example.test/api/v1' }, { payments });
  owner = await signUp(h, 'ws-owner');
  tenant = await createTenant(h, owner, 'Reef Wholesale');
  cashier = await addMember(h, owner, tenant, {
    roleIds: [await roleIdByKey(h, owner, tenant, 'cashier')],
    allBranches: true,
  });
  buyer = await signUp(h, 'ws-buyer');
  stranger = await signUp(h, 'ws-stranger');

  branch = (await h.http().get(api('/branches')).set(T()).expect(200)).body.items[0].id;
  store = (await h.http().get(api('/warehouses')).set(T()).expect(200)).body.items[0].id;
  await h
    .http()
    .put(api('/pos/settings'))
    .set(T())
    .send({
      registeredName: 'Reef Wholesale Inc.',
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
      .send({ code: 'H1', name: 'Counter', branchId: branch, warehouseId: store })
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
  spongeProduct = s.productId;
  feeItem = (await product('Delivery fee', 'service', 0)).variantId;
  await h
    .http()
    .post(api('/inventory/adjustments'))
    .set(T())
    .send({
      warehouseId: store,
      reason: 'opening',
      lines: [{ variantId: sponge, quantity: 40, unitCost: 10000 }],
    })
    .expect(201);

  // The store: open, one branch with pickup, the sponge published, PayMongo connected.
  slug = (await h.http().get(api('/storefront/settings')).set(T()).expect(200)).body.slug;
  await h
    .http()
    .put(api('/storefront/gateway'))
    .set(T())
    .send({ publicKey: 'pk_test_abcdefgh1', secretKey: 'sk_test_goodgood1', methods: ['gcash', 'card'] })
    .expect(200);
  await h
    .http()
    .patch(api('/storefront/settings'))
    .set(T())
    .send({ enabled: true, displayName: 'Reef Wholesale', feeVariantId: feeItem, payAtPickup: true })
    .expect(200);
  await h
    .http()
    .put(api(`/storefront/branches/${branch}`))
    .set(T())
    .send({ warehouseId: store, pickup: true, delivery: false })
    .expect(200);
  await h
    .http()
    .put(api(`/storefront/items/product/${spongeProduct}`))
    .set(T())
    .send({ published: true })
    .expect(200);

  // The business: a wholesale price list (20,000 each, 18,000 from 10) and credit of 300,000.
  priceList = (await h.http().post(api('/price-lists')).set(T()).send({ name: 'Trade' }).expect(201)).body.id;
  await h
    .http()
    .post(api(`/price-lists/${priceList}/items`))
    .set(T())
    .send({ variantId: sponge, price: 20000 })
    .expect(201);
  await h
    .http()
    .post(api(`/price-lists/${priceList}/items`))
    .set(T())
    .send({ variantId: sponge, minQuantity: 10, price: 18000 })
    .expect(201);
  business = (
    await h
      .http()
      .post(api('/customers'))
      .set(T())
      .send({ name: 'Fishy Business Co.', classification: 'wholesale', priceListId: priceList })
      .expect(201)
  ).body.id;
  await h
    .http()
    .put(api(`/customers/${business}/credit`))
    .set(T())
    .send({ creditLimit: 300000, paymentTermsDays: 30, creditHold: false })
    .expect(200);
});

afterAll(async () => {
  await h?.close();
});

describe('buyer invitations', () => {
  it('invites a buyer by email, once per open email', async () => {
    const cashierTry = await h
      .http()
      .post(api('/wholesale-buyers'))
      .set(T(cashier))
      .send({ customerId: business, email: buyer.email });
    expect(cashierTry.status).toBe(403);

    const res = await h
      .http()
      .post(api('/wholesale-buyers'))
      .set(T())
      .send({ customerId: business, email: buyer.email.toUpperCase() })
      .expect(201);
    expect(res.body).toMatchObject({
      customer: { id: business, name: 'Fishy Business Co.' },
      email: buyer.email,
      status: 'invited',
      user: null,
    });
    buyerId = res.body.id;
    const event = await lastEvent(h, 'wholesale_buyer.invited', buyer.email);
    expect(event).toMatchObject({ buyerId, shopName: 'Reef Wholesale', business: 'Fishy Business Co.' });
    expect(JSON.stringify(event)).not.toMatch(/token/i);
    token = buyerInvitationToken(process.env.TOKEN_SECRET!, buyerId, event.expiresAt!);

    const again = await h
      .http()
      .post(api('/wholesale-buyers'))
      .set(T())
      .send({ customerId: business, email: buyer.email });
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe('buyer_exists');

    const list = await h
      .http()
      .get(api('/wholesale-buyers'))
      .query({ customerId: business })
      .set(T())
      .expect(200);
    expect(list.body.items.map((b: { id: string }) => b.id)).toEqual([buyerId]);
  });

  it('shows the invitation to anyone with the link, and accepts only for its email', async () => {
    const info = await h
      .http()
      .get(api(`/buyer-invitations/${token}`))
      .expect(200);
    expect(info.body).toMatchObject({
      shop: { slug, name: 'Reef Wholesale' },
      business: 'Fishy Business Co.',
      email: buyer.email,
      status: 'invited',
    });
    await h
      .http()
      .get(api(`/buyer-invitations/${'x'.repeat(43)}`))
      .expect(410);

    const wrong = await h
      .http()
      .post(api(`/buyer-invitations/${token}/accept`))
      .set(stranger.auth);
    expect(wrong.status).toBe(403);
    await h
      .http()
      .post(api(`/buyer-invitations/${token}/accept`))
      .expect(401);

    const ok = await h
      .http()
      .post(api(`/buyer-invitations/${token}/accept`))
      .set(buyer.auth)
      .expect(200);
    expect(ok.body).toMatchObject({ status: 'active' });
    // Used once.
    await h
      .http()
      .post(api(`/buyer-invitations/${token}/accept`))
      .set(buyer.auth)
      .expect(410);

    const list = await h
      .http()
      .get(api('/wholesale-buyers'))
      .query({ customerId: business })
      .set(T())
      .expect(200);
    expect(list.body.items[0]).toMatchObject({ status: 'active', user: { id: buyer.userId } });
  });
});

describe('wholesale prices', () => {
  it('tells the signed-in buyer they order for the business', async () => {
    const anon = await h
      .http()
      .get(api(`/store/${slug}/viewer`))
      .expect(200);
    expect(anon.body).toEqual({ wholesale: null });
    const other = await h
      .http()
      .get(api(`/store/${slug}/viewer`))
      .set(stranger.auth)
      .expect(200);
    expect(other.body).toEqual({ wholesale: null });
    const me = await h
      .http()
      .get(api(`/store/${slug}/viewer`))
      .set(buyer.auth)
      .expect(200);
    expect(me.body.wholesale).toMatchObject({
      buyerId,
      business: 'Fishy Business Co.',
      hasPriceList: true,
      creditAvailable: 300000,
    });
  });

  it('shows price-list prices and tiers only to buyers', async () => {
    const retail = await h
      .http()
      .get(api(`/store/${slug}/catalog`))
      .query({ branchId: branch })
      .expect(200);
    expect(retail.body.items[0]).toMatchObject({ name: 'Filter sponge', priceFrom: 25000 });

    const refused = await h
      .http()
      .get(api(`/store/${slug}/catalog`))
      .query({ branchId: branch, wholesale: 'true' })
      .set(stranger.auth);
    expect(refused.status).toBe(403);
    expect(refused.body.error.code).toBe('wholesale_unavailable');

    const trade = await h
      .http()
      .get(api(`/store/${slug}/catalog`))
      .query({ branchId: branch, wholesale: 'true' })
      .set(buyer.auth)
      .expect(200);
    expect(trade.body.items[0]).toMatchObject({ priceFrom: 25000, wholesaleFrom: 18000 });

    const item = await h
      .http()
      .get(api(`/store/${slug}/items/product/${spongeProduct}`))
      .query({ branchId: branch, wholesale: 'true' })
      .set(buyer.auth)
      .expect(200);
    expect(item.body.variants[0]).toMatchObject({
      variantId: sponge,
      price: 25000,
      tiers: [
        { minQuantity: 1, price: 20000 },
        { minQuantity: 10, price: 18000 },
      ],
    });
  });

  it('quotes at the tier for the quantity, and on account only for buyers', async () => {
    const q = await h
      .http()
      .post(api(`/store/${slug}/quote`))
      .set(buyer.auth)
      .send({
        branchId: branch,
        wholesale: true,
        paymentMode: 'account',
        lines: [{ variantId: sponge, quantity: 12 }],
      })
      .expect(200);
    expect(q.body).toMatchObject({ wholesale: true, itemsTotal: 216000, total: 216000, problems: [] });

    const retailAccount = await h
      .http()
      .post(api(`/store/${slug}/quote`))
      .set(buyer.auth)
      .send({ branchId: branch, paymentMode: 'account', lines: [{ variantId: sponge, quantity: 1 }] });
    expect(retailAccount.status).toBe(400);

    const notBuyer = await h
      .http()
      .post(api(`/store/${slug}/quote`))
      .set(stranger.auth)
      .send({ branchId: branch, wholesale: true, lines: [{ variantId: sponge, quantity: 1 }] })
      .expect(200);
    expect(notBuyer.body.problems.map((p: { code: string }) => p.code)).toContain('wholesale_unavailable');
  });
});

describe('orders that wait for the shop', () => {
  let orderId: string;

  it('places a wholesale order as submitted, holding its stock', async () => {
    const before = await stock(sponge);
    const res = await place({
      wholesale: true,
      paymentMode: 'account',
      lines: [{ variantId: sponge, quantity: 12 }],
    }).expect(201);
    orderId = res.body.order.id;
    expect(res.body.order).toMatchObject({
      status: 'submitted',
      wholesale: true,
      business: 'Fishy Business Co.',
      paymentMode: 'account',
      total: 216000,
      cancellable: true,
    });
    const after = await stock(sponge);
    expect(after.onHand).toBe(before.onHand);
    expect(after.available).toBe(before.available - 12);

    const staff = await h.http().get(api('/orders')).query({ wholesale: 'true' }).set(T()).expect(200);
    expect(staff.body.items.find((o: { id: string }) => o.id === orderId)).toMatchObject({
      status: 'submitted',
      wholesale: true,
      customer: { id: business, name: 'Fishy Business Co.' },
    });
    const retailOnly = await h.http().get(api('/orders')).query({ wholesale: 'false' }).set(T()).expect(200);
    expect(retailOnly.body.items.some((o: { id: string }) => o.id === orderId)).toBe(false);

    const ev = await lastEvent(h, 'order.updated', buyer.email);
    expect(ev).toMatchObject({ orderId, status: 'submitted', paymentMode: 'account' });
  });

  it('is not handed over before it is confirmed', async () => {
    const till = await h
      .http()
      .get(api('/pos/orders'))
      .query({ terminalId: terminal })
      .set(T(cashier))
      .expect(200);
    expect(till.body.some((o: { id: string }) => o.id === orderId)).toBe(false);
    await h
      .http()
      .post(api(`/orders/${orderId}/status`))
      .set(T())
      .send({ status: 'preparing' })
      .expect(409);
  });

  it('confirms lowering a quantity, never raising it', async () => {
    const view = await h
      .http()
      .get(api(`/orders/${orderId}`))
      .set(T())
      .expect(200);
    const line = view.body.lines[0];

    const more = await h
      .http()
      .post(api(`/orders/${orderId}/confirm`))
      .set(T())
      .set(key())
      .send({ lines: [{ id: line.id, quantity: 13 }] });
    expect(more.status).toBe(400);
    await h
      .http()
      .post(api(`/orders/${orderId}/confirm`))
      .set(T(cashier))
      .set(key())
      .send({ lines: [] })
      .expect(403);

    const before = await stock(sponge);
    const ok = await h
      .http()
      .post(api(`/orders/${orderId}/confirm`))
      .set(T())
      .set(key())
      .send({ lines: [{ id: line.id, quantity: 8 }], note: 'Only 8 in this week.' })
      .expect(200);
    // Below 10 the tier no longer applies, but the price stays what the buyer was quoted per unit.
    expect(ok.body).toMatchObject({ status: 'placed', total: 8 * 18000 });
    expect(ok.body.lines[0]).toMatchObject({ quantity: 8, orderedQuantity: 12, unitPrice: 18000 });
    expect((await stock(sponge)).available).toBe(before.available + 4);

    const mine = await h
      .http()
      .get(api(`/me/orders/${orderId}`))
      .set(buyer.auth)
      .expect(200);
    expect(mine.body).toMatchObject({ status: 'placed', total: 144000 });
    expect(mine.body.lines[0]).toMatchObject({ quantity: 8, orderedQuantity: 12 });

    const ev = await lastEvent(h, 'order.updated', buyer.email);
    expect(ev).toMatchObject({ orderId, status: 'placed', confirmed: true });

    const twice = await h
      .http()
      .post(api(`/orders/${orderId}/confirm`))
      .set(T())
      .set(key())
      .send({ lines: [] });
    expect(twice.status).toBe(409);
  });

  it('refuses orders on account beyond the credit left', async () => {
    const viewer = await h
      .http()
      .get(api(`/store/${slug}/viewer`))
      .set(buyer.auth)
      .expect(200);
    expect(viewer.body.wholesale.creditAvailable).toBe(300000 - 144000);
    const q = await h
      .http()
      .post(api(`/store/${slug}/quote`))
      .set(buyer.auth)
      .send({
        branchId: branch,
        wholesale: true,
        paymentMode: 'account',
        lines: [{ variantId: sponge, quantity: 10 }],
      })
      .expect(200);
    expect(q.body.problems.map((p: { code: string }) => p.code)).toContain('credit_unavailable');
    const res = await place({
      wholesale: true,
      paymentMode: 'account',
      lines: [{ variantId: sponge, quantity: 10 }],
    });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('credit_unavailable');
  });

  it('charges the whole order to the account at the till', async () => {
    const till = await h
      .http()
      .get(api('/pos/orders'))
      .query({ terminalId: terminal })
      .set(T(cashier))
      .expect(200);
    const o = till.body.find((x: { id: string }) => x.id === orderId);
    expect(o).toMatchObject({ onAccount: 144000, paidOnline: 0, customer: { id: business } });
    const lines = o.lines.map((l: { id: string; variantId: string; quantity: number }) => ({
      variantId: l.variantId,
      quantity: l.quantity,
      orderItemId: l.id,
    }));
    const sale = (payments: { method: string; amount: number }[]) =>
      h
        .http()
        .post(api('/sales'))
        .set(T(cashier))
        .set(key())
        .send({ terminalId: terminal, customerId: business, lines, payments });

    const cash = await sale([{ method: 'cash', amount: 144000 }]);
    expect(cash.status).toBe(422);
    expect(cash.body.error.code).toBe('order_mismatch');

    const before = await stock(sponge);
    const sold = await sale([{ method: 'account', amount: 144000 }]);
    expect(sold.status).toBe(201);
    expect(sold.body.total).toBe(144000);
    expect(sold.body.lines[0]).toMatchObject({ unitPrice: 18000, orderItemId: lines[0].orderItemId });
    expect((await stock(sponge)).onHand).toBe(before.onHand - 8);

    const after = await h
      .http()
      .get(api(`/orders/${orderId}`))
      .set(T())
      .expect(200);
    expect(after.body).toMatchObject({ status: 'completed', sale: { id: sold.body.id } });
    const balance = await h
      .http()
      .get(api(`/customers/${business}`))
      .set(T())
      .expect(200);
    expect(balance.body.credit.balance).toBe(144000);
  });

  it('lets the buyer cancel while it waits, and the shop cancel it', async () => {
    const a = await place({
      wholesale: true,
      paymentMode: 'at_pickup',
      lines: [{ variantId: sponge, quantity: 2 }],
    }).expect(201);
    expect(a.body.order).toMatchObject({ status: 'submitted', total: 40000 });
    await h
      .http()
      .post(api(`/me/orders/${a.body.order.id}/cancel`))
      .set(buyer.auth)
      .send({})
      .expect(200);

    const b = await place({
      wholesale: true,
      paymentMode: 'at_pickup',
      lines: [{ variantId: sponge, quantity: 2 }],
    }).expect(201);
    const cancelled = await h
      .http()
      .post(api(`/orders/${b.body.order.id}/cancel`))
      .set(T())
      .set(key())
      .send({ reason: 'Out of trade stock' })
      .expect(200);
    expect(cancelled.body.status).toBe('cancelled');
  });

  it('asks for online payment once confirmed, when paying online', async () => {
    const res = await place({
      wholesale: true,
      paymentMode: 'online',
      lines: [{ variantId: sponge, quantity: 3 }],
    }).expect(201);
    expect(res.body).toMatchObject({ order: { status: 'submitted' }, checkoutUrl: null });
    const line = res.body.order.lines[0];
    const ok = await h
      .http()
      .post(api(`/orders/${res.body.order.id}/confirm`))
      .set(T())
      .set(key())
      .send({ lines: [{ id: line.id, quantity: 3 }] })
      .expect(200);
    expect(ok.body.status).toBe('awaiting_payment');
  });
});

describe('the customer app', () => {
  it('lists linked shops that sell online', async () => {
    const empty = await h.http().get(api('/me/stores')).set(buyer.auth).expect(200);
    expect(empty.body.items).toEqual([]);
    await h.http().post(api('/customer-app/settings/code')).set(T()).expect(201);
    const settings = await h.http().get(api('/customer-app/settings')).set(T()).expect(200);
    const link = await h
      .http()
      .post(api('/me/shops'))
      .set(buyer.auth)
      .send({ code: settings.body.code })
      .expect(201);
    const list = await h.http().get(api('/me/stores')).set(buyer.auth).expect(200);
    expect(list.body.items).toEqual([
      { linkId: link.body.id, slug, name: 'Reef Wholesale', wholesale: true },
    ]);
  });

  it('returns app payments through the storefront to the app', async () => {
    const res = await place({
      paymentMode: 'online',
      channel: 'app',
      lines: [{ variantId: sponge, quantity: 1 }],
    }).expect(201);
    expect(res.body.order).toMatchObject({ status: 'awaiting_payment', channel: 'app' });
    const checkout = [...payments.checkouts.values()].at(-1)!;
    expect(checkout.input.successUrl).toContain(`/app-return/${res.body.order.id}`);
    expect(checkout.input.cancelUrl).toContain(`/app-return/${res.body.order.id}`);
  });
});

describe('removing a buyer', () => {
  it('ends their wholesale access', async () => {
    await h
      .http()
      .post(api(`/wholesale-buyers/${buyerId}/revoke`))
      .set(T())
      .expect(200);
    const viewer = await h
      .http()
      .get(api(`/store/${slug}/viewer`))
      .set(buyer.auth)
      .expect(200);
    expect(viewer.body.wholesale).toBeNull();
    const refused = await h
      .http()
      .get(api(`/store/${slug}/catalog`))
      .query({ branchId: branch, wholesale: 'true' })
      .set(buyer.auth);
    expect(refused.status).toBe(403);
    const rows = await h.owner.db.execute<{ token_hash: string | null; ended_at: string | null }>(sql`
      select token_hash, ended_at from wholesale_buyers where id = ${buyerId}`);
    expect(rows[0]).toMatchObject({ token_hash: null });
    expect(rows[0]!.ended_at).not.toBeNull();
  });
});
