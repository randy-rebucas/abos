import { CART_LINES_MAX, ORDER_LINE_MAX_QTY } from '@abos/contracts';

/**
 * The buyer's cart (ADR-039): kept in this browser, one per shop, for the branch it was filled at.
 * It is never trusted: the API prices it again (quote) and checks stock and zones when the order is
 * placed. The names and prices kept here are only for showing the cart before the quote arrives.
 */
export interface CartItem {
  kind: 'product' | 'livestock';
  /** variantId for products, listingId for livestock. */
  id: string;
  /** The product or listing page it came from. */
  itemId: string;
  name: string;
  unitPrice: number;
  quantity: number;
}

export interface Cart {
  branchId: string | null;
  items: CartItem[];
}

export const emptyCart = (): Cart => ({ branchId: null, items: [] });

/** Reads a stored cart, dropping anything malformed. */
export function parseCart(raw: string | null): Cart {
  if (!raw) return emptyCart();
  try {
    const v = JSON.parse(raw) as Partial<Cart>;
    const items = Array.isArray(v.items)
      ? v.items.filter(
          (i): i is CartItem =>
            !!i &&
            (i.kind === 'product' || i.kind === 'livestock') &&
            typeof i.id === 'string' &&
            typeof i.itemId === 'string' &&
            typeof i.name === 'string' &&
            Number.isInteger(i.unitPrice) &&
            typeof i.quantity === 'number' &&
            i.quantity > 0,
        )
      : [];
    return {
      branchId: typeof v.branchId === 'string' ? v.branchId : null,
      items: items.slice(0, CART_LINES_MAX),
    };
  } catch {
    return emptyCart();
  }
}

const clampQty = (kind: CartItem['kind'], q: number) => {
  const n = kind === 'livestock' ? Math.round(q) : Math.round(q * 1000) / 1000;
  return Math.min(Math.max(n, 0), ORDER_LINE_MAX_QTY);
};

/**
 * Adds an item. A cart belongs to one branch: adding from another branch starts a new cart (the
 * caller asks the buyer first). Returns the cart unchanged when it is full.
 */
export function addToCart(cart: Cart, branchId: string, item: CartItem): Cart {
  const base = cart.branchId === branchId ? cart : { branchId, items: [] };
  const at = base.items.findIndex((i) => i.kind === item.kind && i.id === item.id);
  if (at >= 0)
    return {
      branchId,
      items: base.items.map((i, n) =>
        n === at
          ? { ...i, unitPrice: item.unitPrice, quantity: clampQty(i.kind, i.quantity + item.quantity) }
          : i,
      ),
    };
  if (base.items.length >= CART_LINES_MAX) return base;
  return { branchId, items: [...base.items, { ...item, quantity: clampQty(item.kind, item.quantity) }] };
}

/** Sets a line's quantity; zero or less removes it. */
export function setQuantity(cart: Cart, kind: CartItem['kind'], id: string, quantity: number): Cart {
  const items = cart.items
    .map((i) => (i.kind === kind && i.id === id ? { ...i, quantity: clampQty(kind, quantity) } : i))
    .filter((i) => i.quantity > 0);
  return { ...cart, items };
}

/** The cart as the API's quote and order lines. */
export function cartLines(cart: Cart) {
  return cart.items.map((i) => ({
    variantId: i.kind === 'product' ? i.id : null,
    listingId: i.kind === 'livestock' ? i.id : null,
    quantity: i.quantity,
  }));
}

export const cartCount = (cart: Cart) => cart.items.length;

const key = (slug: string) => `abos.store.cart.${slug}`;

export function loadCart(slug: string): Cart {
  return typeof window === 'undefined' ? emptyCart() : parseCart(localStorage.getItem(key(slug)));
}

export function saveCart(slug: string, cart: Cart): void {
  if (cart.items.length === 0) localStorage.removeItem(key(slug));
  else localStorage.setItem(key(slug), JSON.stringify(cart));
  window.dispatchEvent(new Event('abos-cart'));
}
