import { z } from 'zod';
import { minorAmount } from './billing.js';
import { cursorQuery, email, isoDateTime, uuid } from './common.js';
import { quantity } from './inventory.js';
import { lineValue } from './pos-pricing.js';

/**
 * Online storefront and orders (spec §3.10; Milestone 11b, ADR-039). A shop publishes products and
 * livestock listings on its public storefront; a signed-in customer checks out a cart for pickup at
 * a branch, local delivery within the branch's zones, or courier shipping (dry goods only), paying
 * online through the shop's own PayMongo account or at pickup. The order reserves the stock; it is
 * handed over at the till, whose sale makes the invoice, moves the stock and posts the journals.
 */

const text = (max: number) => z.string().trim().min(1).max(max);
const optText = (max: number) => z.string().trim().max(max).nullable().default(null);
const named = z.object({ id: uuid, name: z.string() });

type NoDefaults<S extends z.ZodRawShape> = {
  [K in keyof S]: S[K] extends z.ZodDefault<infer I extends z.ZodType> ? I : S[K];
};
/** The fields without their defaults, for PATCH schemas (zod 4 applies defaults inside `.partial()`). */
function withoutDefaults<S extends z.ZodRawShape>(o: z.ZodObject<S>): z.ZodObject<NoDefaults<S>> {
  const shape: Record<string, z.ZodType> = {};
  for (const [k, v] of Object.entries(o.shape))
    shape[k] = v instanceof z.ZodDefault ? (v.unwrap() as z.ZodType) : (v as z.ZodType);
  return z.object(shape) as unknown as z.ZodObject<NoDefaults<S>>;
}

export const CART_LINES_MAX = 50;
/** The most of one item a single order line may ask for. */
export const ORDER_LINE_MAX_QTY = 999;
/**
 * The smallest total PayMongo is asked to collect, in centavos. PayMongo refunds need at least
 * ₱1.00; card checkouts are refused below about ₱20, so online payment starts at ₱20.
 */
export const ONLINE_PAYMENT_MIN = 2000;

// Statuses ------------------------------------------------------------------------------------------

export const FULFILMENTS = {
  pickup: 'Pickup at the shop',
  delivery: 'Delivery by the shop',
  courier: 'Courier shipping',
} as const;
export const fulfilment = z.enum(['pickup', 'delivery', 'courier']);
export type Fulfilment = z.infer<typeof fulfilment>;

export const PAYMENT_MODES = { online: 'Pay online now', at_pickup: 'Pay at pickup' } as const;
export const paymentMode = z.enum(['online', 'at_pickup']);
export type PaymentMode = z.infer<typeof paymentMode>;

/**
 * awaiting_payment → placed (paid online, or to pay at pickup) → preparing → ready → completed
 * (picked up at the till) or dispatched (handed to the rider or courier at the till) → delivered.
 * Unpaid orders past their hold expire; open orders may be cancelled.
 */
export const ORDER_STATUSES = {
  awaiting_payment: 'Awaiting payment',
  placed: 'Placed',
  preparing: 'Preparing',
  ready: 'Ready',
  completed: 'Picked up',
  dispatched: 'Out for delivery',
  delivered: 'Delivered',
  cancelled: 'Cancelled',
  expired: 'Expired',
} as const;
export const orderStatus = z.enum([
  'awaiting_payment',
  'placed',
  'preparing',
  'ready',
  'completed',
  'dispatched',
  'delivered',
  'cancelled',
  'expired',
]);
export type OrderStatus = z.infer<typeof orderStatus>;
/** Orders that still hold their stock. */
export const OPEN_ORDER_STATUSES: readonly OrderStatus[] = [
  'awaiting_payment',
  'placed',
  'preparing',
  'ready',
];

export const paymentStatus = z.enum(['unpaid', 'paid', 'refunded']);
export type PaymentStatus = z.infer<typeof paymentStatus>;

/** Methods the shop may offer on the PayMongo checkout page. */
export const ONLINE_METHODS = {
  card: 'Card',
  gcash: 'GCash',
  paymaya: 'Maya',
  qrph: 'QR Ph',
  grab_pay: 'GrabPay',
  shopee_pay: 'ShopeePay',
  dob: 'Online banking',
  billease: 'BillEase',
} as const;
export const onlineMethod = z.enum([
  'card',
  'gcash',
  'paymaya',
  'qrph',
  'grab_pay',
  'shopee_pay',
  'dob',
  'billease',
]);
export type OnlineMethod = z.infer<typeof onlineMethod>;

/** What staff may move an order to by hand; completed and dispatched happen at the till. */
export const STAFF_TRANSITIONS: Readonly<Partial<Record<OrderStatus, readonly OrderStatus[]>>> = {
  placed: ['preparing', 'ready', 'cancelled'],
  preparing: ['ready', 'cancelled'],
  ready: ['preparing', 'cancelled'],
  dispatched: ['delivered'],
};

export function canMoveOrder(from: OrderStatus, to: OrderStatus): boolean {
  return STAFF_TRANSITIONS[from]?.includes(to) ?? false;
}

// Pure rules shared with the SQL (app_store_check) ----------------------------------------------------

/** A Philippine postal code: four digits. */
export const postalCode = z
  .string()
  .trim()
  .regex(/^\d{4}$/, 'Use the 4-digit postal code');

/**
 * Whether a zone covers a postal code. A zone lists codes or ranges ("1000-1099"); a zone with no
 * codes covers everywhere (a catch-all, for courier shipping).
 */
export function zoneCovers(codes: readonly string[], code: string): boolean {
  if (codes.length === 0) return true;
  const n = Number(code);
  return codes.some((c) => {
    const [a, b] = c.split('-');
    return b === undefined ? c === code : n >= Number(a) && n <= Number(b);
  });
}

/** The zone's fee for an order of these items: free at or above freeOver when set. */
export function deliveryFee(zone: { fee: number; freeOver: number | null }, itemsTotal: number): number {
  return zone.freeOver !== null && itemsTotal >= zone.freeOver ? 0 : zone.fee;
}

/** A line's total at the shelf price (prices include VAT; no discounts online). */
export function orderLineTotal(qty: number, unitPrice: number): number {
  return lineValue(Math.round(qty * 1000), unitPrice);
}

// Settings --------------------------------------------------------------------------------------------

export const storefrontSettings = z.object({
  enabled: z.boolean(),
  /** The storefront's address: /{slug} on the storefront site (the business slug). */
  slug: z.string(),
  displayName: z.string(),
  tagline: z.string().nullable(),
  about: z.string().nullable(),
  contactEmail: z.string().nullable(),
  contactPhone: z.string().nullable(),
  payAtPickup: z.boolean(),
  /** Minutes an unpaid online checkout holds its stock. */
  checkoutHoldMinutes: z.number().int(),
  /** Days a pay-at-pickup order holds its stock before it expires. */
  pickupHoldDays: z.number().int(),
  /** The service item that charges delivery and shipping fees on the invoice. */
  feeItem: z.object({ variantId: uuid, sku: z.string(), name: z.string() }).nullable(),
  gateway: z.object({
    connected: z.boolean(),
    live: z.boolean(),
    publicKey: z.string().nullable(),
    methods: z.array(onlineMethod),
    /** Whether PayMongo sends payment events here (needs the API's public address). */
    webhook: z.boolean(),
  }),
});
export type StorefrontSettings = z.infer<typeof storefrontSettings>;

const settingsFields = z.object({
  enabled: z.boolean().default(false),
  displayName: text(120),
  tagline: optText(160),
  about: optText(2000),
  contactEmail: email.nullable().default(null),
  contactPhone: optText(40),
  payAtPickup: z.boolean().default(true),
  checkoutHoldMinutes: z.number().int().min(10).max(120).default(30),
  pickupHoldDays: z.number().int().min(1).max(14).default(3),
  feeVariantId: uuid.nullable().default(null),
});
export const updateStorefrontSettingsRequest = withoutDefaults(settingsFields).partial();

export const connectGatewayRequest = z.object({
  publicKey: z
    .string()
    .trim()
    .regex(/^pk_(test|live)_[A-Za-z0-9]{8,}$/, 'A PayMongo public key starts with pk_test_ or pk_live_'),
  secretKey: z
    .string()
    .trim()
    .regex(/^sk_(test|live)_[A-Za-z0-9]{8,}$/, 'A PayMongo secret key starts with sk_test_ or sk_live_'),
  methods: z
    .array(onlineMethod)
    .min(1)
    .refine((m) => new Set(m).size === m.length, 'Each method once'),
});
export const gatewayMethodsRequest = connectGatewayRequest.pick({ methods: true });

export const storefrontBranch = z.object({
  branch: named,
  warehouse: named,
  pickup: z.boolean(),
  delivery: z.boolean(),
  pickupNote: z.string().nullable(),
  active: z.boolean(),
});
export type StorefrontBranch = z.infer<typeof storefrontBranch>;

export const upsertStorefrontBranchRequest = z.object({
  /** Where online orders of this branch take their stock from. */
  warehouseId: uuid,
  pickup: z.boolean().default(true),
  delivery: z.boolean().default(false),
  pickupNote: optText(300),
  active: z.boolean().default(true),
});

// Delivery zones ------------------------------------------------------------------------------------

export const zoneMethod = z.enum(['delivery', 'courier']);
export const zoneStatus = z.enum(['active', 'archived']);
const postalRange = z
  .string()
  .trim()
  .regex(/^\d{4}(-\d{4})?$/, 'A postal code (1000) or a range (1000-1099)')
  .refine((s) => {
    const [a, b] = s.split('-');
    return b === undefined || Number(a) <= Number(b);
  }, 'The range runs backwards');

export const deliveryZone = z.object({
  id: uuid,
  branch: named,
  name: z.string(),
  method: zoneMethod,
  postalCodes: z.array(z.string()),
  fee: z.number().int(),
  freeOver: z.number().int().nullable(),
  minOrder: z.number().int().nullable(),
  /** Live animals may go by the shop's own delivery to this zone (never by courier). */
  livestockAllowed: z.boolean(),
  /** Listings never delivered here (for example where a species may not be moved). */
  blockedListings: z.array(z.object({ id: uuid, code: z.string(), name: z.string() })),
  etaNote: z.string().nullable(),
  status: zoneStatus,
});
export type DeliveryZone = z.infer<typeof deliveryZone>;

const zoneFields = z.object({
  branchId: uuid,
  name: text(80),
  method: zoneMethod,
  postalCodes: z.array(postalRange).max(300).default([]),
  fee: minorAmount,
  freeOver: minorAmount.nullable().default(null),
  minOrder: minorAmount.nullable().default(null),
  livestockAllowed: z.boolean().default(false),
  blockedListingIds: z.array(uuid).max(200).default([]),
  etaNote: optText(160),
});
export const createZoneRequest = zoneFields.refine((z) => z.method === 'delivery' || !z.livestockAllowed, {
  message: 'Live animals never go by courier.',
  path: ['livestockAllowed'],
});
export const updateZoneRequest = withoutDefaults(zoneFields.omit({ branchId: true, method: true }))
  .extend({ status: zoneStatus })
  .partial();

// Published items -----------------------------------------------------------------------------------

export const livestockOnline = z.enum(['pickup_only', 'pickup_and_delivery']);
export const storefrontItemKind = z.enum(['product', 'livestock']);

export const storefrontItem = z.object({
  kind: storefrontItemKind,
  /** The product id or the species listing id. */
  id: uuid,
  code: z.string(),
  name: z.string(),
  category: z.string().nullable(),
  published: z.boolean(),
  featured: z.boolean(),
  onlineNote: z.string().nullable(),
  /** Livestock only. */
  livestockMode: livestockOnline.nullable(),
  active: z.boolean(),
});
export type StorefrontItem = z.infer<typeof storefrontItem>;

export const storefrontItemQuery = cursorQuery.extend({
  kind: storefrontItemKind.optional(),
  q: z.string().trim().max(100).optional(),
  published: z.enum(['true', 'false']).optional(),
});

export const publishItemRequest = z.object({
  published: z.boolean(),
  featured: z.boolean().default(false),
  onlineNote: optText(500),
  livestockMode: livestockOnline.default('pickup_only'),
});

// The public storefront -----------------------------------------------------------------------------

export const storeBranch = z.object({
  id: uuid,
  name: z.string(),
  address: z.string().nullable(),
  pickup: z.boolean(),
  delivery: z.boolean(),
  pickupNote: z.string().nullable(),
  zones: z.array(
    z.object({
      id: uuid,
      name: z.string(),
      method: zoneMethod,
      fee: z.number().int(),
      freeOver: z.number().int().nullable(),
      minOrder: z.number().int().nullable(),
      livestockAllowed: z.boolean(),
      etaNote: z.string().nullable(),
    }),
  ),
});

export const storeInfo = z.object({
  slug: z.string(),
  name: z.string(),
  tagline: z.string().nullable(),
  about: z.string().nullable(),
  contactEmail: z.string().nullable(),
  contactPhone: z.string().nullable(),
  currency: z.string(),
  payAtPickup: z.boolean(),
  onlinePayment: z.boolean(),
  onlineMethods: z.array(onlineMethod),
  branches: z.array(storeBranch),
  categories: z.array(named),
});
export type StoreInfo = z.infer<typeof storeInfo>;

export const catalogQuery = z.object({
  branchId: uuid,
  kind: storefrontItemKind.optional(),
  categoryId: uuid.optional(),
  q: z.string().trim().max(100).optional(),
  featured: z.enum(['true', 'false']).optional(),
  cursor: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(60).default(24),
});

export const storeCatalogEntry = z.object({
  kind: storefrontItemKind,
  id: uuid,
  name: z.string(),
  category: z.string().nullable(),
  /** The lowest price among its variants, at the branch. */
  priceFrom: z.number().int(),
  available: z.boolean(),
  imageUrl: z.string().nullable(),
  featured: z.boolean(),
});
export type StoreCatalogEntry = z.infer<typeof storeCatalogEntry>;

export const catalogPage = z.object({ items: z.array(storeCatalogEntry), nextCursor: z.string().nullable() });

export const storeVariant = z.object({
  variantId: uuid,
  sku: z.string(),
  name: z.string(),
  price: z.number().int(),
  /** Units that can be ordered now: on hand less what open orders hold. */
  available: z.number(),
});

export const storeProduct = z.object({
  kind: z.literal('product'),
  id: uuid,
  name: z.string(),
  description: z.string().nullable(),
  onlineNote: z.string().nullable(),
  category: z.string().nullable(),
  imageUrls: z.array(z.string()),
  /** Courier shipping is possible for products. */
  variants: z.array(storeVariant),
});

export const storeLivestock = z.object({
  kind: z.literal('livestock'),
  id: uuid,
  name: z.string(),
  scientificName: z.string().nullable(),
  onlineNote: z.string().nullable(),
  price: z.number().int(),
  /** Saleable heads (out of quarantine, healthy) less what open orders hold. */
  available: z.number().int(),
  /** Heads still in quarantine or on hold here: not for sale yet. */
  notYetForSale: z.number().int(),
  livestockMode: livestockOnline,
  /** Published species knowledge, when there is some (ADR-028); never invented. */
  species: z
    .object({
      commonName: z.string(),
      scientificName: z.string(),
      legalNotes: z.string().nullable(),
      careLevel: z.string().nullable(),
    })
    .nullable(),
  imageUrls: z.array(z.string()),
});

export const storeItemDetail = z.discriminatedUnion('kind', [storeProduct, storeLivestock]);
export type StoreItemDetail = z.infer<typeof storeItemDetail>;

export const cartLine = z
  .object({
    /** variantId for products, listingId for livestock. */
    variantId: uuid.nullable().default(null),
    listingId: uuid.nullable().default(null),
    quantity: quantity.refine((q) => q <= ORDER_LINE_MAX_QTY, `At most ${ORDER_LINE_MAX_QTY}`),
  })
  .refine((l) => (l.variantId === null) !== (l.listingId === null), {
    message: 'A product or a livestock listing.',
    path: ['variantId'],
  })
  .refine((l) => l.listingId === null || Number.isInteger(l.quantity), {
    message: 'Livestock is sold in whole heads.',
    path: ['quantity'],
  });
export type CartLine = z.infer<typeof cartLine>;

export const deliveryAddress = z.object({
  line1: text(200),
  line2: optText(200),
  barangay: optText(120),
  city: text(120),
  province: text(120),
  postalCode,
});
export type DeliveryAddress = z.infer<typeof deliveryAddress>;

export const quoteCartRequest = z.object({
  branchId: uuid,
  fulfilment: fulfilment.default('pickup'),
  zoneId: uuid.nullable().default(null),
  postalCode: postalCode.nullable().default(null),
  paymentMode: paymentMode.default('online'),
  lines: z.array(cartLine).min(1).max(CART_LINES_MAX),
});

export const cartProblem = z.object({
  /** The cart line it is about (index), or null for the whole cart. */
  line: z.number().int().nullable(),
  code: z.enum([
    'not_sold_online',
    'insufficient_stock',
    'livestock_pickup_only',
    'livestock_not_by_courier',
    'zone_required',
    'zone_not_covered',
    'zone_blocked',
    'below_minimum',
    'pickup_unavailable',
    'delivery_unavailable',
    'payment_unavailable',
    'online_payment_required',
    'below_online_minimum',
  ]),
  message: z.string(),
});
export type CartProblem = z.infer<typeof cartProblem>;

export const cartQuote = z.object({
  lines: z.array(
    z.object({
      kind: storefrontItemKind,
      variantId: uuid.nullable(),
      listingId: uuid.nullable(),
      sku: z.string(),
      description: z.string(),
      quantity: z.number(),
      unitPrice: z.number().int(),
      lineTotal: z.number().int(),
      available: z.number(),
    }),
  ),
  itemsTotal: z.number().int(),
  fee: z.number().int(),
  total: z.number().int(),
  currency: z.string(),
  problems: z.array(cartProblem),
});
export type CartQuote = z.infer<typeof cartQuote>;

export const placeOrderRequest = quoteCartRequest.extend({
  contactName: text(120),
  contactPhone: z.string().trim().min(7).max(40),
  address: deliveryAddress.nullable().default(null),
  note: optText(500),
  /** The client's id for this checkout; a repeat answers with the same order. */
  clientUuid: uuid,
});

// Orders ----------------------------------------------------------------------------------------------

export const orderLine = z.object({
  id: uuid,
  lineNo: z.number().int(),
  kind: z.enum(['product', 'livestock', 'fee']),
  variantId: uuid.nullable(),
  listingId: uuid.nullable(),
  sku: z.string(),
  description: z.string(),
  quantity: z.number(),
  unitPrice: z.number().int(),
  lineTotal: z.number().int(),
});

export const orderEvent = z.object({
  status: orderStatus,
  note: z.string().nullable(),
  at: isoDateTime,
  by: z.string().nullable(),
});

export const orderPaymentView = z.object({
  id: uuid,
  provider: z.literal('paymongo'),
  status: z.enum(['pending', 'paid', 'expired', 'refunded']),
  amount: z.number().int(),
  method: z.string().nullable(),
  reference: z.string().nullable(),
  paidAt: isoDateTime.nullable(),
  /** Paid after the order expired or was cancelled: staff refund it. */
  refundDue: z.boolean(),
});

const orderBase = z.object({
  id: uuid,
  number: z.string(),
  status: orderStatus,
  fulfilment,
  paymentMode,
  paymentStatus,
  branch: named,
  zone: z.object({ id: uuid, name: z.string() }).nullable(),
  contactName: z.string(),
  contactPhone: z.string(),
  contactEmail: z.string(),
  address: deliveryAddress.nullable(),
  note: z.string().nullable(),
  trackingNote: z.string().nullable(),
  currency: z.string(),
  itemsTotal: z.number().int(),
  fee: z.number().int(),
  total: z.number().int(),
  holdUntil: isoDateTime.nullable(),
  createdAt: isoDateTime,
  lines: z.array(orderLine),
  events: z.array(orderEvent),
});

/** What the buyer sees. */
export const myOrder = orderBase.extend({
  shop: z.object({ slug: z.string(), name: z.string() }),
  /** When the order is awaiting payment and a checkout is open. */
  checkoutUrl: z.string().nullable(),
  cancellable: z.boolean(),
});
export type MyOrder = z.infer<typeof myOrder>;

export const myOrderSummary = z.object({
  id: uuid,
  number: z.string(),
  shop: z.object({ slug: z.string(), name: z.string() }),
  status: orderStatus,
  fulfilment,
  total: z.number().int(),
  currency: z.string(),
  createdAt: isoDateTime,
});
export type MyOrderSummary = z.infer<typeof myOrderSummary>;

/** What the shop's staff see. */
export const order = orderBase.extend({
  customer: z.object({ id: uuid, code: z.string(), name: z.string() }).nullable(),
  warehouse: named,
  payments: z.array(orderPaymentView),
  sale: z.object({ id: uuid, invoiceNo: z.string() }).nullable(),
  cancelledReason: z.string().nullable(),
  refundDue: z.boolean(),
});
export type Order = z.infer<typeof order>;

export const orderSummary = z.object({
  id: uuid,
  number: z.string(),
  status: orderStatus,
  fulfilment,
  paymentMode,
  paymentStatus,
  branch: named,
  contactName: z.string(),
  total: z.number().int(),
  currency: z.string(),
  holdUntil: isoDateTime.nullable(),
  createdAt: isoDateTime,
  refundDue: z.boolean(),
});
export type OrderSummary = z.infer<typeof orderSummary>;

export const orderQuery = cursorQuery.extend({
  status: z.union([orderStatus, z.literal('open')]).optional(),
  branchId: uuid.optional(),
  fulfilment: fulfilment.optional(),
  q: z.string().trim().max(100).optional(),
});

export const moveOrderRequest = z.object({
  status: z.enum(['preparing', 'ready', 'delivered']),
  note: optText(300),
});

export const cancelOrderRequest = z.object({ reason: text(300) });

export const trackingRequest = z.object({ note: text(300) });

// The till ------------------------------------------------------------------------------------------

/** Orders waiting to be handed over at a till's warehouse. */
export const tillOrder = z.object({
  id: uuid,
  number: z.string(),
  status: orderStatus,
  fulfilment,
  paymentMode,
  paymentStatus,
  contactName: z.string(),
  customer: z.object({ id: uuid, code: z.string(), name: z.string() }).nullable(),
  total: z.number().int(),
  /** Paid online: charged at the till as an "online" payment of exactly this amount. */
  paidOnline: z.number().int(),
  paymentReference: z.string().nullable(),
  lines: z.array(orderLine),
});
export type TillOrder = z.infer<typeof tillOrder>;

export const tillOrderQuery = z.object({ terminalId: uuid, q: z.string().trim().max(60).optional() });

/** Placing an order: the order, and where to pay when it is paid online. */
export const placeOrderResponse = z.object({
  order: myOrder,
  /** PayMongo's checkout page; null when paying at pickup, or when PayMongo could not be reached. */
  checkoutUrl: z.string().nullable(),
  /** Why the checkout could not be opened (the buyer can try again from the order). */
  paymentError: z.string().nullable(),
});
export type PlaceOrderResponse = z.infer<typeof placeOrderResponse>;

export const myOrdersQuery = z.object({
  shop: z.string().trim().max(60).optional(),
  cursor: z.string().max(100).optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});

export const checkoutLinkResponse = z.object({ checkoutUrl: z.string() });
