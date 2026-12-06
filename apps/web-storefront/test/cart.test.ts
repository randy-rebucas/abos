import { CART_LINES_MAX } from '@abos/contracts';
import { describe, expect, it } from 'vitest';
import { addToCart, cartLines, emptyCart, parseCart, setQuantity, type CartItem } from '../src/lib/cart';

const B1 = '00000000-0000-7000-8000-000000000001';
const B2 = '00000000-0000-7000-8000-000000000002';
const item = (id: string, kind: CartItem['kind'] = 'product', quantity = 1): CartItem => ({
  kind,
  id,
  itemId: `p-${id}`,
  name: `Item ${id}`,
  unitPrice: 25000,
  quantity,
});

describe('the browser cart', () => {
  it('adds up the same item and keeps one branch', () => {
    let c = addToCart(emptyCart(), B1, item('a'));
    c = addToCart(c, B1, item('a', 'product', 2));
    expect(c).toEqual({ branchId: B1, items: [{ ...item('a'), quantity: 3 }] });
    // Another branch starts again.
    expect(addToCart(c, B2, item('b')).items.map((i) => i.id)).toEqual(['b']);
  });

  it('sells livestock in whole heads and caps quantities', () => {
    const c = addToCart(emptyCart(), B1, item('f', 'livestock', 2.6));
    expect(c.items[0]!.quantity).toBe(3);
    expect(setQuantity(c, 'livestock', 'f', 5000).items[0]!.quantity).toBe(999);
    expect(setQuantity(c, 'livestock', 'f', 0).items).toEqual([]);
  });

  it('stops at the most lines a cart may have', () => {
    let c = emptyCart();
    for (let n = 0; n < CART_LINES_MAX + 3; n++) c = addToCart(c, B1, item(`x${n}`));
    expect(c.items.length).toBe(CART_LINES_MAX);
  });

  it('reads back only well-formed carts', () => {
    expect(parseCart('not json')).toEqual(emptyCart());
    expect(
      parseCart(
        JSON.stringify({
          branchId: B1,
          items: [item('a'), { kind: 'gift', id: 1 }, { ...item('b'), quantity: -1 }],
        }),
      ),
    ).toEqual({ branchId: B1, items: [item('a')] });
  });

  it('turns into API lines', () => {
    let c = addToCart(emptyCart(), B1, item('a'));
    c = addToCart(c, B1, item('f', 'livestock', 2));
    expect(cartLines(c)).toEqual([
      { variantId: 'a', listingId: null, quantity: 1 },
      { variantId: null, listingId: 'f', quantity: 2 },
    ]);
  });
});
