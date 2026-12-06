import { describe, expect, it } from 'vitest';
import {
  canMoveOrder,
  cartLine,
  confirmableQuantities,
  confirmOrderRequest,
  connectGatewayRequest,
  creditAvailable,
  placeOrderRequest,
  quoteCartRequest,
  createZoneRequest,
  deliveryFee,
  orderLineTotal,
  saleLineInput,
  updateStorefrontSettingsRequest,
  wholesaleUnitPrice,
  zoneCovers,
} from '../src/index.js';

const ID = '00000000-0000-7000-8000-000000000001';

describe('commerce rules (ADR-039)', () => {
  it('matches postal codes and ranges; no codes covers everywhere', () => {
    expect(zoneCovers(['1600-1612', '1800'], '1605')).toBe(true);
    expect(zoneCovers(['1600-1612', '1800'], '1800')).toBe(true);
    expect(zoneCovers(['1600-1612', '1800'], '1613')).toBe(false);
    expect(zoneCovers([], '9000')).toBe(true);
  });

  it('waives the fee from the free-over amount', () => {
    expect(deliveryFee({ fee: 15000, freeOver: 200000 }, 199999)).toBe(15000);
    expect(deliveryFee({ fee: 15000, freeOver: 200000 }, 200000)).toBe(0);
    expect(deliveryFee({ fee: 15000, freeOver: null }, 9_999_999)).toBe(15000);
  });

  it('prices lines in centavos as the till does', () => {
    expect(orderLineTotal(3, 25000)).toBe(75000);
    expect(orderLineTotal(0.25, 33333)).toBe(8333);
  });

  it('lets staff move orders only along the allowed steps', () => {
    expect(canMoveOrder('placed', 'preparing')).toBe(true);
    expect(canMoveOrder('ready', 'cancelled')).toBe(true);
    expect(canMoveOrder('dispatched', 'delivered')).toBe(true);
    // Handing over happens at the till; paid and expired are the system's.
    expect(canMoveOrder('ready', 'completed')).toBe(false);
    expect(canMoveOrder('awaiting_payment', 'placed')).toBe(false);
    expect(canMoveOrder('completed', 'cancelled')).toBe(false);
  });

  it('never sends live animals by courier', () => {
    const base = { branchId: ID, name: 'Nationwide', method: 'courier', fee: 20000 };
    expect(createZoneRequest.safeParse({ ...base, livestockAllowed: true }).success).toBe(false);
    expect(createZoneRequest.safeParse(base).success).toBe(true);
    expect(createZoneRequest.safeParse({ ...base, method: 'delivery', livestockAllowed: true }).success).toBe(
      true,
    );
    expect(createZoneRequest.safeParse({ ...base, postalCodes: ['1612-1600'] }).success).toBe(false);
  });

  it('sells livestock in whole heads, and one kind of item per cart line', () => {
    expect(cartLine.safeParse({ listingId: ID, quantity: 1.5 }).success).toBe(false);
    expect(cartLine.safeParse({ variantId: ID, listingId: ID, quantity: 1 }).success).toBe(false);
    expect(cartLine.safeParse({ variantId: ID, quantity: 1.5 }).success).toBe(true);
  });

  it('takes only PayMongo-shaped keys', () => {
    const ok = { publicKey: 'pk_test_abcdefgh1', secretKey: 'sk_live_abcdefgh1', methods: ['gcash'] };
    expect(connectGatewayRequest.safeParse(ok).success).toBe(true);
    expect(connectGatewayRequest.safeParse({ ...ok, secretKey: 'pk_test_abcdefgh1' }).success).toBe(false);
    expect(connectGatewayRequest.safeParse({ ...ok, methods: ['gcash', 'gcash'] }).success).toBe(false);
  });

  it('changes only the settings sent', () => {
    expect(updateStorefrontSettingsRequest.parse({ enabled: true })).toEqual({ enabled: true });
  });

  it('keeps a till line to one source: an order line or a service bill line', () => {
    const line = { variantId: ID, quantity: 1 };
    expect(saleLineInput.safeParse({ ...line, orderItemId: ID }).success).toBe(true);
    expect(saleLineInput.safeParse({ ...line, orderItemId: ID, serviceBillLineId: ID }).success).toBe(false);
  });
});

describe('wholesale rules (ADR-040)', () => {
  const tiers = [
    { minQuantity: 1, price: 20000 },
    { minQuantity: 10, price: 18000 },
    { minQuantity: 2.5, price: 19000 },
  ];

  it('takes the highest tier the quantity reaches, else the branch price', () => {
    expect(wholesaleUnitPrice(tiers, 1, 25000)).toBe(20000);
    expect(wholesaleUnitPrice(tiers, 2.5, 25000)).toBe(19000);
    expect(wholesaleUnitPrice(tiers, 9.999, 25000)).toBe(19000);
    expect(wholesaleUnitPrice(tiers, 10, 25000)).toBe(18000);
    expect(wholesaleUnitPrice([{ minQuantity: 5, price: 1 }], 4, 25000)).toBe(25000);
    expect(wholesaleUnitPrice([], 4, 25000)).toBe(25000);
  });

  it('leaves credit as the limit less what is owed and held, never below zero', () => {
    expect(
      creditAvailable({ creditLimit: 300000, creditHold: false, owed: 100000, heldByOrders: 50000 }),
    ).toBe(150000);
    expect(creditAvailable({ creditLimit: 300000, creditHold: false, owed: 400000, heldByOrders: 0 })).toBe(
      0,
    );
    expect(creditAvailable({ creditLimit: 300000, creditHold: true, owed: 0, heldByOrders: 0 })).toBeNull();
    expect(creditAvailable({ creditLimit: null, creditHold: false, owed: 0, heldByOrders: 0 })).toBeNull();
    expect(creditAvailable({ creditLimit: 0, creditHold: false, owed: 0, heldByOrders: 0 })).toBeNull();
  });

  it('confirms at most what was ordered, whole heads, and at least one item', () => {
    const lines = [
      { id: 'a', kind: 'product' as const, quantity: 12 },
      { id: 'b', kind: 'livestock' as const, quantity: 6 },
      { id: 'f', kind: 'fee' as const, quantity: 1 },
    ];
    expect(confirmableQuantities(lines, [])).toBeNull();
    expect(
      confirmableQuantities(lines, [
        { id: 'a', quantity: 8 },
        { id: 'b', quantity: 0 },
      ]),
    ).toBeNull();
    expect(confirmableQuantities(lines, [{ id: 'a', quantity: 13 }])).toMatch(/at most/);
    expect(confirmableQuantities(lines, [{ id: 'b', quantity: 2.5 }])).toMatch(/whole heads/);
    expect(confirmableQuantities(lines, [{ id: 'f', quantity: 0 }])).toMatch(/not on this order/);
    expect(confirmableQuantities(lines, [{ id: 'x', quantity: 1 }])).toMatch(/not on this order/);
    expect(
      confirmableQuantities(lines, [
        { id: 'a', quantity: 0 },
        { id: 'b', quantity: 0 },
      ]),
    ).toMatch(/at least one/);
    expect(confirmOrderRequest.parse({})).toEqual({ lines: [], note: null });
  });

  it('allows paying on account only for wholesale orders, and records the channel', () => {
    const base = { branchId: ID, lines: [{ variantId: ID, quantity: 1 }] };
    expect(quoteCartRequest.safeParse({ ...base, paymentMode: 'account' }).success).toBe(false);
    expect(quoteCartRequest.safeParse({ ...base, paymentMode: 'account', wholesale: true }).success).toBe(
      true,
    );
    const order = { ...base, contactName: 'Ben', contactPhone: '+63 917 555 0100', clientUuid: ID };
    expect(placeOrderRequest.parse(order).channel).toBe('web');
    expect(placeOrderRequest.parse({ ...order, channel: 'app' }).channel).toBe('app');
    expect(placeOrderRequest.safeParse({ ...order, paymentMode: 'account' }).success).toBe(false);
  });
});
