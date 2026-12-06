import { CART_LINES_MAX, ORDER_LINE_MAX_QTY, type StoreInfo } from '@abos/contracts';
import { describe, expect, it } from 'vitest';
import { createApiClient } from '../src/lib/client';
import {
  addToCart,
  cartLines,
  clampQuantity,
  emptyCart,
  fulfilmentOptions,
  newId,
  orderHint,
  orderRoute,
  orderStatusText,
  orderTone,
  parseQuantity,
  parseReturnUrl,
  paymentOptions,
  paymentText,
  returnUrl,
  setQuantity,
} from '../src/lib/store';

const B1 = '00000000-0000-7000-8000-000000000001';
const B2 = '00000000-0000-7000-8000-000000000002';
const ORDER = '01a24a57-4090-740f-a783-fc562fcfe743';
const item = (id: string, quantity = 1, kind: 'product' | 'livestock' = 'product') => ({
  kind,
  id,
  itemId: `p-${id}`,
  name: `Item ${id}`,
  unitPrice: 25000,
  quantity,
});

describe('the app cart (Milestone 11c)', () => {
  it('adds, merges and starts a new cart for another branch', () => {
    let cart = addToCart(emptyCart(), B1, item('a', 2));
    cart = addToCart(cart, B1, item('a', 1.5));
    cart = addToCart(cart, B1, item('fish', 2.4, 'livestock'));
    expect(cart.items.map((i) => [i.id, i.quantity])).toEqual([
      ['a', 3.5],
      ['fish', 2],
    ]);
    const other = addToCart(cart, B2, item('b'));
    expect(other).toEqual({ branchId: B2, items: [item('b')] });
    expect(cartLines(cart)).toEqual([
      { variantId: 'a', listingId: null, quantity: 3.5 },
      { variantId: null, listingId: 'fish', quantity: 2 },
    ]);
  });

  it('keeps a full cart unchanged and clamps quantities', () => {
    let cart = emptyCart();
    for (let i = 0; i < CART_LINES_MAX; i++) cart = addToCart(cart, B1, item(`v${i}`));
    expect(addToCart(cart, B1, item('extra'))).toBe(cart);
    expect(clampQuantity('product', 1.23456)).toBe(1.235);
    expect(clampQuantity('product', ORDER_LINE_MAX_QTY + 5)).toBe(ORDER_LINE_MAX_QTY);
    expect(clampQuantity('livestock', Number.NaN)).toBe(0);
    expect(addToCart(emptyCart(), B1, item('zero', 0)).items).toEqual([]);
  });

  it('sets and removes lines', () => {
    const cart = addToCart(emptyCart(), B1, item('a', 3));
    expect(setQuantity(cart, 'product', 'a', 1).items[0]!.quantity).toBe(1);
    expect(setQuantity(cart, 'product', 'a', 0).items).toEqual([]);
  });

  it('reads typed quantities, whole heads for livestock', () => {
    expect(parseQuantity('product', '2,5')).toBe(2.5);
    expect(parseQuantity('livestock', '3')).toBe(3);
    expect(parseQuantity('livestock', '2.5')).toBeNull();
    expect(parseQuantity('product', '')).toBeNull();
    expect(parseQuantity('product', '-1')).toBeNull();
  });
});

describe('checkout choices', () => {
  const branch = {
    id: B1,
    name: 'Main',
    address: null,
    pickup: true,
    delivery: true,
    pickupNote: null,
    zones: [{ id: B2, name: 'Pasig', method: 'delivery', fee: 15000, freeOver: null, minOrder: null }],
  } as unknown as StoreInfo['branches'][number];

  it('offers what the branch does', () => {
    expect(fulfilmentOptions(branch)).toEqual(['pickup', 'delivery']);
    expect(fulfilmentOptions({ ...branch, delivery: false })).toEqual(['pickup']);
    expect(fulfilmentOptions(undefined)).toEqual([]);
  });

  it('offers the account only to a buyer with credit, and pay at pickup only for pickups', () => {
    const info = { onlinePayment: true, payAtPickup: true };
    const business = { buyerId: B1, business: 'Fishy Co.', hasPriceList: true, creditAvailable: 100000 };
    expect(paymentOptions(info, 'pickup', null)).toEqual(['online', 'at_pickup']);
    expect(paymentOptions(info, 'delivery', null)).toEqual(['online']);
    expect(paymentOptions(info, 'pickup', business)).toEqual(['account', 'online', 'at_pickup']);
    expect(paymentOptions(info, 'pickup', { ...business, creditAvailable: null })).toEqual([
      'online',
      'at_pickup',
    ]);
    expect(paymentText('account', 'Fishy Co.', true)).toBe("Charge to Fishy Co.'s account");
    expect(paymentText('online', null, true)).toBe('Pay online once the shop confirms');
  });
});

describe('orders', () => {
  it('words statuses and what the person still has to do', () => {
    expect(orderStatusText('submitted')).toBe('Waiting for the shop');
    expect(orderStatusText('completed')).toBe('Picked up');
    expect(orderTone('awaiting_payment')).toBe('warn');
    expect(orderTone('delivered')).toBe('success');
    const base = { paymentMode: 'online', paymentStatus: 'unpaid', fulfilment: 'pickup' } as const;
    expect(orderHint({ ...base, status: 'awaiting_payment' })).toBe('Pay to confirm the order.');
    expect(orderHint({ ...base, status: 'ready', paymentMode: 'account' })).toContain(
      'Show your order number',
    );
    expect(orderHint({ ...base, status: 'ready', paymentMode: 'at_pickup' })).toContain(
      'Pay when you collect',
    );
    expect(orderHint({ ...base, status: 'preparing' })).toBeNull();
  });

  it('reads only its own return links', () => {
    expect(returnUrl(ORDER)).toBe(`abos-customer://shop-order/${ORDER}`);
    expect(parseReturnUrl(`abos-customer://shop-order/${ORDER}?paid=1`)).toEqual({
      orderId: ORDER,
      paid: true,
    });
    expect(parseReturnUrl(`abos-customer:///shop-order/${ORDER.toUpperCase()}`)).toEqual({
      orderId: ORDER,
      paid: false,
    });
    expect(parseReturnUrl(`abos-customer://shop-order/not-an-id?paid=1`)).toBeNull();
    expect(parseReturnUrl(`https://evil.example/shop-order/${ORDER}?paid=1`)).toBeNull();
  });

  it('opens an order notification at its order', () => {
    expect(orderRoute('order', { orderId: ORDER, slug: 'reef' })).toBe(`/shop-order/${ORDER}`);
    expect(orderRoute(null, { orderId: ORDER })).toBe(`/shop-order/${ORDER}`);
    expect(orderRoute('service_report', { orderId: ORDER })).toBeNull();
    expect(orderRoute('order', {})).toBeNull();
  });

  it('makes UUIDs and sends the idempotency key', async () => {
    expect(newId()).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    let headers: Record<string, string> = {};
    const client = createApiClient({
      baseUrl: 'https://api.test/api/v1',
      store: { get: async () => 'refresh', set: async () => undefined },
      fetchFn: (async (url: string, init: RequestInit) => {
        if (String(url).endsWith('/auth/refresh'))
          return new Response(JSON.stringify({ accessToken: 'a', refreshToken: 'r' }), { status: 200 });
        headers = init.headers as Record<string, string>;
        return new Response(JSON.stringify({ checkoutUrl: 'https://checkout.test/x' }), { status: 200 });
      }) as typeof fetch,
    });
    await client.request(`/me/orders/${ORDER}/pay`, { method: 'POST', idempotencyKey: 'k-1' });
    expect(headers['Idempotency-Key']).toBe('k-1');
  });
});
