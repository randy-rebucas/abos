import { z } from 'zod';
import { minorAmount } from './billing.js';
import { email, isoDateTime, uuid } from './common.js';
import { isoDate, quantity } from './inventory.js';
import { tin } from './pos.js';

/**
 * Customers (spec §3.8, Milestone 5a; ADR-024). Customer records are tenant data. Loyalty points
 * and customer accounts (credit) are insert-only ledgers written only by database functions, which
 * keep each customer's balance in the same transaction. Money is integer minor units of the
 * tenant's base currency; prices include VAT.
 *
 * Plan features: customers and loyalty need `crm`; credit accounts and price lists need `wholesale`
 * (spec §2 B: B2B customer accounts, wholesale pricing, volume discounts).
 */

const text = (max: number) => z.string().trim().min(1).max(max);
const optionalText = (max: number) => z.string().trim().max(max).nullable().default(null);
/** For PATCH bodies: no defaults, so a field left out stays unchanged (Zod 4 keeps defaults in .partial()). */
const patchText = (max: number) => z.string().trim().max(max).nullable();

export const customerKind = z.enum(['individual', 'business']);
export const customerClassification = z.enum(['retail', 'wholesale', 'vip', 'breeder', 'reseller', 'other']);
export const contactChannel = z.enum(['none', 'email', 'sms', 'phone', 'messenger']);
export const customerStatus = z.enum(['active', 'archived']);
/** Digits, spaces and + ( ) - only; stored as entered. */
export const phone = z
  .string()
  .trim()
  .regex(/^\+?[0-9 ()-]{7,20}$/, 'Use digits, spaces, + ( ) or -');

// Customers ---------------------------------------------------------------------------------------

export const customerAddress = z.object({
  id: uuid,
  label: z.string().nullable(),
  line1: z.string(),
  line2: z.string().nullable(),
  city: z.string().nullable(),
  province: z.string().nullable(),
  postalCode: z.string().nullable(),
  country: z.string(),
  isDefault: z.boolean(),
});
export type CustomerAddress = z.infer<typeof customerAddress>;

const addressFields = {
  label: optionalText(40),
  line1: text(200),
  line2: optionalText(200),
  city: optionalText(80),
  province: optionalText(80),
  postalCode: optionalText(12),
  country: z.string().trim().toUpperCase().length(2).default('PH'),
  isDefault: z.boolean().default(false),
};
export const addressRequest = z.object(addressFields);
export const updateAddressRequest = z
  .object({
    label: patchText(40),
    line1: text(200),
    line2: patchText(200),
    city: patchText(80),
    province: patchText(80),
    postalCode: patchText(12),
    country: z.string().trim().toUpperCase().length(2),
    isDefault: z.boolean(),
  })
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'Nothing to change');

/** One line for receipts and lists: "line1, line2, city, province postal". */
export function formatAddress(
  a: Pick<CustomerAddress, 'line1' | 'line2' | 'city' | 'province' | 'postalCode'>,
) {
  const tail = [a.province, a.postalCode].filter(Boolean).join(' ');
  return [a.line1, a.line2, a.city, tail].filter((p) => p && p.length > 0).join(', ');
}

export const customerCredit = z.object({
  /** Null: no credit; the customer cannot buy on account. */
  creditLimit: z.number().int().nullable(),
  paymentTermsDays: z.number().int(),
  creditHold: z.boolean(),
  /** What the customer owes now. */
  balance: z.number().int(),
  /** creditLimit − balance, never below zero; null without credit. */
  available: z.number().int().nullable(),
  /** Owed on charges past their due date. */
  overdue: z.number().int(),
});

export const customerSummary = z.object({
  id: uuid,
  code: z.string(),
  name: z.string(),
  kind: customerKind,
  email: z.string().nullable(),
  phone: z.string().nullable(),
  tin: z.string().nullable(),
  classification: customerClassification,
  status: customerStatus,
  priceListId: uuid.nullable(),
  priceListName: z.string().nullable(),
  /** Loyalty points available (after any that have expired). */
  points: z.number().int(),
  /** Amount owed on account. */
  accountBalance: z.number().int(),
  creditLimit: z.number().int().nullable(),
  createdAt: isoDateTime,
});
export type CustomerSummary = z.infer<typeof customerSummary>;

export const customer = customerSummary.extend({
  contactName: z.string().nullable(),
  notes: z.string().nullable(),
  preferredChannel: contactChannel,
  /** Agreed to marketing messages (Data Privacy Act consent), and when. */
  marketingOptIn: z.boolean(),
  marketingOptInAt: isoDateTime.nullable(),
  addresses: z.array(customerAddress),
  credit: customerCredit,
  stats: z.object({
    salesCount: z.number().int(),
    /** Completed sales less refunds. */
    totalSpent: z.number().int(),
    lastPurchaseAt: isoDateTime.nullable(),
  }),
  updatedAt: isoDateTime,
});
export type Customer = z.infer<typeof customer>;

const customerFields = {
  name: text(200),
  kind: customerKind.default('individual'),
  contactName: optionalText(120),
  email: email.nullable().default(null),
  phone: phone.nullable().default(null),
  tin: tin.nullable().default(null),
  classification: customerClassification.default('retail'),
  preferredChannel: contactChannel.default('none'),
  marketingOptIn: z.boolean().default(false),
  notes: optionalText(2000),
};

export const createCustomerRequest = z.object({
  ...customerFields,
  address: addressRequest.omit({ isDefault: true }).nullable().default(null),
  /** Needs price_lists.manage and the wholesale feature. */
  priceListId: uuid.nullable().default(null),
});

/** PATCH /customers/:id. priceListId needs price_lists.manage; credit has its own route. */
export const updateCustomerRequest = z
  .object({
    name: text(200),
    kind: customerKind,
    contactName: patchText(120),
    email: email.nullable(),
    phone: phone.nullable(),
    tin: tin.nullable(),
    classification: customerClassification,
    preferredChannel: contactChannel,
    marketingOptIn: z.boolean(),
    notes: patchText(2000),
    status: customerStatus,
    priceListId: uuid.nullable(),
  })
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'Nothing to change');

/** PUT /customers/:id/credit (customers.credit). */
export const setCreditRequest = z.object({
  creditLimit: minorAmount.nullable(),
  paymentTermsDays: z.number().int().min(0).max(365),
  creditHold: z.boolean(),
});

export const customerQuery = z.object({
  q: z.string().trim().max(120).optional(),
  classification: customerClassification.optional(),
  status: customerStatus.optional(),
  /** Only customers with a credit limit. */
  credit: z
    .enum(['true', 'false'])
    .transform((v) => v === 'true')
    .optional(),
  priceListId: uuid.optional(),
  cursor: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

// Loyalty -----------------------------------------------------------------------------------------

export const loyaltySettings = z.object({
  enabled: z.boolean(),
  /** Minor units spent for each point, e.g. 10000 = one point per ₱100. */
  earnAmount: z.number().int(),
  /** What one point is worth when redeemed, in minor units, e.g. 100 = ₱1. */
  pointValue: z.number().int(),
  /** Points expire this many months after they are earned; null: never. */
  expiryMonths: z.number().int().nullable(),
  /** The fewest points a customer may redeem at once. */
  minRedeemPoints: z.number().int(),
});
export type LoyaltySettings = z.infer<typeof loyaltySettings>;

export const updateLoyaltySettingsRequest = z.object({
  enabled: z.boolean(),
  earnAmount: z.number().int().min(1).max(100_000_000),
  pointValue: z.number().int().min(1).max(100_000_000),
  expiryMonths: z.number().int().min(1).max(120).nullable(),
  minRedeemPoints: z.number().int().min(0).max(1_000_000),
});

export const LOYALTY_KINDS = [
  'earn',
  'redeem',
  'earn_reversal',
  'redeem_refund',
  'adjustment',
  'opening',
  'expiry',
] as const;
export const loyaltyKind = z.enum(LOYALTY_KINDS);

export const loyaltyTransaction = z.object({
  id: uuid,
  kind: loyaltyKind,
  /** Positive adds points, negative takes them. */
  points: z.number().int(),
  saleId: uuid.nullable(),
  invoiceNumber: z.string().nullable(),
  returnId: uuid.nullable(),
  reason: z.string().nullable(),
  expiresAt: isoDateTime.nullable(),
  createdAt: isoDateTime,
  createdByName: z.string().nullable(),
});

export const loyaltyAccount = z.object({
  customerId: uuid,
  /** Available now: recorded balance less points already past their expiry. */
  points: z.number().int(),
  /** Points that will expire within 30 days. */
  expiringSoon: z.number().int(),
  /** points × the current point value. */
  value: z.number().int(),
  items: z.array(loyaltyTransaction),
  nextCursor: z.string().nullable(),
});
export type LoyaltyAccount = z.infer<typeof loyaltyAccount>;

/** POST /customers/:id/loyalty/adjustments (loyalty.manage). */
export const loyaltyAdjustmentRequest = z.object({
  points: z
    .number()
    .int()
    .min(-10_000_000)
    .max(10_000_000)
    .refine((v) => v !== 0, 'Must not be zero'),
  reason: text(300),
});

// Price lists -------------------------------------------------------------------------------------

export const priceListItem = z.object({
  id: uuid,
  variantId: uuid,
  sku: z.string(),
  description: z.string(),
  /** The variant's normal price, for comparison. */
  basePrice: z.number().int(),
  /** Applies when a sale line has at least this quantity (volume tiers). */
  minQuantity: z.number(),
  price: z.number().int(),
});

export const priceList = z.object({
  id: uuid,
  name: z.string(),
  description: z.string().nullable(),
  status: customerStatus,
  itemCount: z.number().int(),
  customerCount: z.number().int(),
  createdAt: isoDateTime,
  updatedAt: isoDateTime,
});
export type PriceList = z.infer<typeof priceList>;
export const priceListDetail = priceList.extend({ items: z.array(priceListItem) });
export type PriceListDetail = z.infer<typeof priceListDetail>;

export const createPriceListRequest = z.object({ name: text(120), description: optionalText(500) });
export const updatePriceListRequest = z
  .object({ name: text(120), description: patchText(500), status: customerStatus })
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'Nothing to change');
/** Adds a tier, or changes its price when the variant already has one at that quantity. */
export const setPriceListItemRequest = z.object({
  variantId: uuid,
  minQuantity: quantity.default(1),
  price: minorAmount,
});

// Customer accounts (receivables) -----------------------------------------------------------------

export const ACCOUNT_ENTRY_KINDS = [
  'charge',
  'void',
  'return_credit',
  'payment',
  'payment_void',
  'adjustment',
  'opening',
] as const;
export const accountEntryKind = z.enum(ACCOUNT_ENTRY_KINDS);

export const accountEntry = z.object({
  id: uuid,
  kind: accountEntryKind,
  /** Positive: the customer owes more; negative: owes less. */
  amount: z.number().int(),
  /** Running balance after this entry (statements only; 0 elsewhere). */
  balanceAfter: z.number().int(),
  saleId: uuid.nullable(),
  invoiceNumber: z.string().nullable(),
  returnId: uuid.nullable(),
  paymentId: uuid.nullable(),
  paymentNumber: z.string().nullable(),
  /** For credits: the charge they reduce. */
  appliesToEntryId: uuid.nullable(),
  dueDate: isoDate.nullable(),
  reason: z.string().nullable(),
  createdAt: isoDateTime,
  createdByName: z.string().nullable(),
});
export type AccountEntry = z.infer<typeof accountEntry>;

export const AGING_BUCKETS = ['current', 'd1_30', 'd31_60', 'd61_90', 'over_90'] as const;
export const aging = z.object({
  current: z.number().int(),
  d1_30: z.number().int(),
  d31_60: z.number().int(),
  d61_90: z.number().int(),
  over_90: z.number().int(),
  total: z.number().int(),
});
export type Aging = z.infer<typeof aging>;

/** A charge (or opening balance or debit adjustment) with what is still owed on it. */
export const openItem = z.object({
  entryId: uuid,
  kind: accountEntryKind,
  saleId: uuid.nullable(),
  invoiceNumber: z.string().nullable(),
  reason: z.string().nullable(),
  amount: z.number().int(),
  open: z.number().int(),
  dueDate: isoDate.nullable(),
  /** Days past due on the as-of date; 0 when not yet due. */
  daysOverdue: z.number().int(),
  createdAt: isoDateTime,
});
export type OpenItem = z.infer<typeof openItem>;

export const customerAccount = z.object({
  customerId: uuid,
  asOf: isoDate,
  credit: customerCredit,
  aging,
  openItems: z.array(openItem),
});
export type CustomerAccount = z.infer<typeof customerAccount>;

export const statementQuery = z.object({ from: isoDate.optional(), to: isoDate.optional() });
export const statement = z.object({
  customerId: uuid,
  from: isoDate.nullable(),
  to: isoDate.nullable(),
  openingBalance: z.number().int(),
  closingBalance: z.number().int(),
  entries: z.array(accountEntry),
});
export type Statement = z.infer<typeof statement>;

/**
 * POST /customers/:id/account/adjustments (customers.credit). A positive amount is a debit (for
 * example an opening balance or a charge outside the POS) with a due date; a negative amount is a
 * credit or write-off and must name the open item it reduces.
 */
export const accountAdjustmentRequest = z
  .object({
    kind: z.enum(['adjustment', 'opening']).default('adjustment'),
    amount: z
      .number()
      .int()
      .min(-1_000_000_000_00)
      .max(1_000_000_000_00)
      .refine((v) => v !== 0, 'Must not be zero'),
    reason: text(300),
    dueDate: isoDate.nullable().default(null),
    appliesToEntryId: uuid.nullable().default(null),
  })
  .refine((v) => v.amount < 0 || v.appliesToEntryId === null, {
    path: ['appliesToEntryId'],
    message: 'Only a credit reduces an open item',
  })
  .refine((v) => v.amount > 0 || v.appliesToEntryId !== null, {
    path: ['appliesToEntryId'],
    message: 'Choose the open item this credit reduces',
  })
  .refine((v) => v.kind === 'adjustment' || v.amount > 0, {
    path: ['amount'],
    message: 'An opening balance is an amount owed',
  });

/** How a customer pays what they owe; points and account are not collection methods. */
export const COLLECTION_METHODS = [
  'cash',
  'card',
  'gcash',
  'maya',
  'qrph',
  'bank_transfer',
  'check',
  'other',
] as const;
export const collectionMethod = z.enum(COLLECTION_METHODS);

export const customerPayment = z.object({
  id: uuid,
  number: z.string(),
  customerId: uuid,
  customerName: z.string(),
  branchId: uuid.nullable(),
  receivedOn: isoDate,
  method: collectionMethod,
  reference: z.string().nullable(),
  amount: z.number().int(),
  note: z.string().nullable(),
  status: z.enum(['posted', 'voided']),
  allocations: z.array(
    z.object({
      entryId: uuid,
      invoiceNumber: z.string().nullable(),
      kind: accountEntryKind,
      amount: z.number().int(),
    }),
  ),
  voidedAt: isoDateTime.nullable(),
  voidReason: z.string().nullable(),
  createdAt: isoDateTime,
  createdByName: z.string().nullable(),
});
export type CustomerPayment = z.infer<typeof customerPayment>;

/**
 * POST /customer-payments (customers.collect, Idempotency-Key). Without allocations the payment
 * settles the oldest open items first. It cannot be more than the customer owes.
 */
export const customerPaymentRequest = z.object({
  customerId: uuid,
  amount: minorAmount.refine((v) => v > 0, 'Must be more than zero'),
  method: collectionMethod,
  reference: optionalText(80),
  receivedOn: isoDate.nullable().default(null),
  branchId: uuid.nullable().default(null),
  note: optionalText(500),
  allocations: z
    .array(z.object({ entryId: uuid, amount: minorAmount.refine((v) => v > 0, 'Must be more than zero') }))
    .max(500)
    .nullable()
    .default(null),
});

export const voidCustomerPaymentRequest = z.object({ reason: text(300) });

export const customerPaymentQuery = z.object({
  customerId: uuid.optional(),
  status: z.enum(['posted', 'voided']).optional(),
  from: isoDate.optional(),
  to: isoDate.optional(),
  cursor: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

/** GET /receivables/aging: every customer with a balance. */
export const agingQuery = z.object({ asOf: isoDate.optional() });
export const agingReport = z.object({
  asOf: isoDate,
  totals: aging,
  customers: z.array(
    aging.extend({
      customerId: uuid,
      code: z.string(),
      name: z.string(),
      creditLimit: z.number().int().nullable(),
      creditHold: z.boolean(),
    }),
  ),
});
export type AgingReport = z.infer<typeof agingReport>;

// POS ---------------------------------------------------------------------------------------------

/** GET /pos/customers: what the till shows when a customer is attached to a sale. */
export const posCustomerQuery = z.object({
  q: z.string().trim().min(1).max(100),
  limit: z.coerce.number().int().min(1).max(20).default(10),
});
export const posCustomer = z.object({
  id: uuid,
  code: z.string(),
  name: z.string(),
  phone: z.string().nullable(),
  email: z.string().nullable(),
  tin: z.string().nullable(),
  /** The default address, formatted for the invoice. */
  address: z.string().nullable(),
  classification: customerClassification,
  priceListName: z.string().nullable(),
  points: z.number().int(),
  /** What the customer may still charge to account; null without credit or when on hold. */
  creditAvailable: z.number().int().nullable(),
});
export type PosCustomer = z.infer<typeof posCustomer>;

/** POST /pos/customers: quick add at the till (pos.sell). */
export const quickCustomerRequest = z.object({
  name: text(200),
  phone: phone.nullable().default(null),
  email: email.nullable().default(null),
  marketingOptIn: z.boolean().default(false),
});
