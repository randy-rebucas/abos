import { describe, expect, it } from 'vitest';
import {
  canMoveOrder,
  cartLine,
  connectGatewayRequest,
  createZoneRequest,
  deliveryFee,
  orderLineTotal,
  saleLineInput,
  updateStorefrontSettingsRequest,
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
