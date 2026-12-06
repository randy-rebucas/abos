import {
  CART_LINES_MAX,
  type Fulfilment,
  ORDER_LINE_MAX_QTY,
  ORDER_STATUSES,
  type MyOrder,
  type OrderStatus,
  type PaymentMode,
  type StoreInfo,
  type StoreViewer,
} from '@abos/contracts';
import type { Tone } from './services';

/**
 * Pure helpers for ordering from a shop's online store in the app (Milestone 11c, ADR-039/040): the
 * cart, the choices at checkout, order status words and the link PayMongo returns through. The cart
 * is never trusted: the API prices it again (quote) and checks stock when the order is placed. Tested
 * without a device.
 */

/** The app's link scheme (app.json). */
export const APP_SCHEME = 'abos-customer';

export interface CartItem {
  kind: 'product' | 'livestock';
  /** variantId for products, listingId for livestock. */
  id: string;
  /** The product or listing it came from. */
  itemId: string;
  name: string;
  /** Only for showing the cart before the quote arrives. */
  unitPrice: number;
  quantity: number;
}

export interface Cart {
  branchId: string | null;
  items: CartItem[];
}

export const emptyCart = (): Cart => ({ branchId: null, items: [] });

/** Whole heads for livestock; products to three decimals; never below 0 or above the line maximum. */
export function clampQuantity(kind: CartItem['kind'], q: number): number {
  if (!Number.isFinite(q)) return 0;
  const n = kind === 'livestock' ? Math.round(q) : Math.round(q * 1000) / 1000;
  return Math.min(Math.max(n, 0), ORDER_LINE_MAX_QTY);
}

/**
 * Adds an item. A cart belongs to one branch: adding from another branch starts a new cart (the
 * screen asks first). A full cart comes back unchanged.
 */
export function addToCart(cart: Cart, branchId: string, item: CartItem): Cart {
  const base = cart.branchId === branchId ? cart : { branchId, items: [] };
  const at = base.items.findIndex((i) => i.kind === item.kind && i.id === item.id);
  if (at >= 0)
    return {
      branchId,
      items: base.items.map((i, n) =>
        n === at
          ? { ...i, unitPrice: item.unitPrice, quantity: clampQuantity(i.kind, i.quantity + item.quantity) }
          : i,
      ),
    };
  if (base.items.length >= CART_LINES_MAX) return base;
  const quantity = clampQuantity(item.kind, item.quantity);
  return quantity > 0 ? { branchId, items: [...base.items, { ...item, quantity }] } : base;
}

/** Sets a line's quantity; zero or less removes it. */
export function setQuantity(cart: Cart, kind: CartItem['kind'], id: string, quantity: number): Cart {
  return {
    ...cart,
    items: cart.items
      .map((i) => (i.kind === kind && i.id === id ? { ...i, quantity: clampQuantity(kind, quantity) } : i))
      .filter((i) => i.quantity > 0),
  };
}

/** The cart as the API's quote and order lines. */
export function cartLines(cart: Cart) {
  return cart.items.map((i) => ({
    variantId: i.kind === 'product' ? i.id : null,
    listingId: i.kind === 'livestock' ? i.id : null,
    quantity: i.quantity,
  }));
}

/** How the order can reach the person from this branch. */
export function fulfilmentOptions(branch: StoreInfo['branches'][number] | undefined): Fulfilment[] {
  if (!branch) return [];
  const zones = branch.delivery ? branch.zones : [];
  return [
    ...(branch.pickup ? (['pickup'] as const) : []),
    ...(zones.some((z) => z.method === 'delivery') ? (['delivery'] as const) : []),
    ...(zones.some((z) => z.method === 'courier') ? (['courier'] as const) : []),
  ];
}

/**
 * How the person may pay: on the business's account when ordering for it with credit (ADR-040),
 * online when the shop takes online payment, at pickup when the shop allows it for pickups.
 */
export function paymentOptions(
  info: Pick<StoreInfo, 'onlinePayment' | 'payAtPickup'>,
  fulfilment: Fulfilment,
  business: NonNullable<StoreViewer['wholesale']> | null,
): PaymentMode[] {
  return [
    ...(business && business.creditAvailable !== null ? (['account'] as const) : []),
    ...(info.onlinePayment ? (['online'] as const) : []),
    ...(info.payAtPickup && fulfilment === 'pickup' ? (['at_pickup'] as const) : []),
  ];
}

export function paymentText(mode: PaymentMode, business: string | null, wholesale: boolean): string {
  if (mode === 'account') return `Charge to ${business ?? 'the business'}'s account`;
  if (mode === 'online') return wholesale ? 'Pay online once the shop confirms' : 'Pay online now';
  return 'Pay at pickup';
}

export const orderStatusText = (s: OrderStatus) =>
  s === 'submitted' ? 'Waiting for the shop' : ORDER_STATUSES[s];

export function orderTone(s: OrderStatus): Tone {
  if (s === 'submitted' || s === 'awaiting_payment') return 'warn';
  if (s === 'completed' || s === 'delivered') return 'success';
  if (s === 'cancelled' || s === 'expired') return 'neutral';
  return 'brand';
}

/** One line under an order: what still needs the person, in plain words. */
export function orderHint(
  o: Pick<MyOrder, 'status' | 'paymentMode' | 'paymentStatus' | 'fulfilment'>,
): string | null {
  if (o.status === 'submitted') return 'The shop confirms what it can supply; you are told when it does.';
  if (o.status === 'awaiting_payment') return 'Pay to confirm the order.';
  if (o.status === 'ready' && o.fulfilment === 'pickup')
    return o.paymentStatus === 'paid' || o.paymentMode === 'account'
      ? 'Ready at the shop. Show your order number.'
      : 'Ready at the shop. Pay when you collect it.';
  return null;
}

/** The link PayMongo comes back through: abos-customer://shop-order/<id>[?paid=1]. */
export function returnUrl(orderId: string): string {
  return `${APP_SCHEME}://shop-order/${orderId}`;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The order and whether PayMongo said it was paid, from a return link; null for any other link. */
export function parseReturnUrl(url: string): { orderId: string; paid: boolean } | null {
  const m = /^abos-customer:\/\/+(?:--\/)?shop-order\/([^/?#]+)(?:\?([^#]*))?/i.exec(url);
  if (!m || !UUID.test(m[1]!)) return null;
  const params = new URLSearchParams(m[2] ?? '');
  return { orderId: m[1]!.toLowerCase(), paid: params.get('paid') === '1' };
}

/** Where an order notification opens. */
export function orderRoute(kind: string | null, data: Record<string, unknown> | undefined): string | null {
  const orderId = typeof data?.orderId === 'string' ? data.orderId : null;
  if (!orderId || (kind !== null && kind !== 'order')) return null;
  return `/shop-order/${orderId}`;
}

/** A quantity typed by the person, or null when it is not a usable number. */
export function parseQuantity(kind: CartItem['kind'], text: string): number | null {
  const n = Number(text.replace(',', '.').trim());
  if (!text.trim() || !Number.isFinite(n) || n <= 0) return null;
  if (kind === 'livestock' && !Number.isInteger(n)) return null;
  return clampQuantity(kind, n);
}

/**
 * A new UUID (v4) for an order's client id or a payment's idempotency key: only uniqueness matters,
 * so the runtime's generator is used when there is one, and Math.random otherwise.
 */
export function newId(): string {
  const c = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  if (c?.randomUUID) return c.randomUUID();
  const hex = (n: number) =>
    Array.from({ length: n }, () => Math.floor(Math.random() * 16).toString(16)).join('');
  return `${hex(8)}-${hex(4)}-4${hex(3)}-${'89ab'[Math.floor(Math.random() * 4)]}${hex(3)}-${hex(12)}`;
}
