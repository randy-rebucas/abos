import { z } from 'zod';
import { minorAmount } from './billing.js';
import { taxClass } from './catalog.js';
import { code, isoDateTime, uuid } from './common.js';
import { isoDate, quantity } from './inventory.js';

/**
 * Point of sale (spec §3.1, Milestone 4a). Money is integer minor units of the tenant's base
 * currency; quantities have at most 3 decimal places. Prices are tax-inclusive. The API prices
 * every sale itself; the client's figures are never trusted.
 *
 * BIR (ADR-012, ADR-022): each terminal has its own invoice and return numbers that never reset,
 * and an accumulated grand total carried from one Z reading to the next. Each tenant registers its
 * terminals with BIR; the details are confirmed with a tax adviser (decision D-4).
 */

const text = (max: number) => z.string().trim().min(1).max(max);
const optionalText = (max: number) => z.string().trim().max(max).nullable().default(null);
/** Basis points: 1200 = 12%. */
const basisPoints = z.number().int().min(0).max(10000);

// Payment methods ---------------------------------------------------------------------------------

/** Payments are recorded, not taken (decision D-3): the card terminal or wallet app is the shop's own. */
export const PAYMENT_METHODS = ['cash', 'card', 'gcash', 'maya', 'qrph', 'bank_transfer', 'other'] as const;
export const paymentMethod = z.enum(PAYMENT_METHODS);
/** Methods that need the reference number from the card slip, wallet or bank. */
export const REFERENCE_REQUIRED: readonly (typeof PAYMENT_METHODS)[number][] = [
  'card',
  'gcash',
  'maya',
  'qrph',
  'bank_transfer',
];

// Settings ----------------------------------------------------------------------------------------

/** Philippine TIN: 9 digits plus a 3–5 digit branch code, e.g. 123-456-789-00000. */
export const tin = z
  .string()
  .trim()
  .regex(/^\d{3}-\d{3}-\d{3}(-\d{3,5})?$/, 'Use the format 123-456-789-00000');

export const posSettings = z.object({
  /** The registered business name printed on invoices. */
  registeredName: z.string().nullable(),
  tin: z.string().nullable(),
  businessAddress: z.string().nullable(),
  vatRegistered: z.boolean(),
  vatRateBp: z.number().int(),
  /** Senior citizen and PWD discounts are offered on lines the cashier marks as eligible. */
  scPwdEnabled: z.boolean(),
  scPwdRateBp: z.number().int(),
  paymentMethods: z.array(paymentMethod),
  receiptFooter: z.string().nullable(),
  currency: z.string(),
});
export type PosSettings = z.infer<typeof posSettings>;

export const updatePosSettingsRequest = z.object({
  registeredName: optionalText(200),
  tin: tin.nullable().default(null),
  businessAddress: optionalText(500),
  vatRegistered: z.boolean(),
  vatRateBp: basisPoints.default(1200),
  scPwdEnabled: z.boolean(),
  scPwdRateBp: basisPoints.default(2000),
  paymentMethods: z
    .array(paymentMethod)
    .min(1)
    .refine((m) => m.includes('cash'), 'Cash cannot be turned off')
    .refine((m) => new Set(m).size === m.length, 'Each method once'),
  receiptFooter: optionalText(500),
});

// Terminals ---------------------------------------------------------------------------------------

export const terminalStatus = z.enum(['active', 'retired']);

export const terminal = z.object({
  id: uuid,
  code: z.string(),
  name: z.string(),
  branchId: uuid,
  branchName: z.string(),
  warehouseId: uuid,
  warehouseCode: z.string(),
  /** BIR machine identification number. */
  machineId: z.string().nullable(),
  serialNumber: z.string().nullable(),
  /** BIR permit to use. */
  ptuNumber: z.string().nullable(),
  ptuDate: isoDate.nullable(),
  status: terminalStatus,
  lastInvoiceNo: z.number().int(),
  lastReturnNo: z.number().int(),
  lastZNo: z.number().int(),
  /** The open cash session, if any. */
  openSessionId: uuid.nullable(),
  createdAt: isoDateTime,
});
export type Terminal = z.infer<typeof terminal>;

const terminalFields = {
  name: text(80),
  warehouseId: uuid,
  machineId: optionalText(40),
  serialNumber: optionalText(60),
  ptuNumber: optionalText(60),
  ptuDate: isoDate.nullable().default(null),
};
export const createTerminalRequest = z.object({ code, branchId: uuid, ...terminalFields });
export const updateTerminalRequest = z.object({ ...terminalFields, status: terminalStatus });

// Cash sessions -----------------------------------------------------------------------------------

export const sessionStatus = z.enum(['open', 'closed']);

export const cashMovement = z.object({
  id: uuid,
  kind: z.enum(['pay_in', 'pay_out']),
  amount: z.number().int(),
  reason: z.string(),
  createdAt: isoDateTime,
  createdByName: z.string().nullable(),
});

export const cashSessionSummary = z.object({
  id: uuid,
  number: z.string(),
  terminalId: uuid,
  terminalCode: z.string(),
  branchId: uuid,
  status: sessionStatus,
  currency: z.string(),
  openingFloat: z.number().int(),
  openedAt: isoDateTime,
  openedBy: uuid.nullable(),
  openedByName: z.string().nullable(),
  closedAt: isoDateTime.nullable(),
  closedByName: z.string().nullable(),
  /** Set when closed. */
  expectedCash: z.number().int().nullable(),
  countedCash: z.number().int().nullable(),
  note: z.string().nullable(),
});

export const cashSession = cashSessionSummary.extend({
  movements: z.array(cashMovement),
  /** Live while open: float + cash sales − cash refunds + pay-ins − pay-outs. */
  expectedCashNow: z.number().int(),
});
export type CashSession = z.infer<typeof cashSession>;

export const openSessionRequest = z.object({ terminalId: uuid, openingFloat: minorAmount });
export const cashMovementRequest = z.object({
  kind: z.enum(['pay_in', 'pay_out']),
  amount: minorAmount.refine((v) => v > 0, 'Must be more than zero'),
  reason: text(200),
});
export const closeSessionRequest = z.object({ countedCash: minorAmount, note: optionalText(500) });

export const sessionQuery = z.object({
  terminalId: uuid.optional(),
  status: sessionStatus.optional(),
  cursor: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

// Promotions --------------------------------------------------------------------------------------

export const promotionKind = z.enum(['percent', 'amount']);
export const promotionScope = z.enum(['all', 'category', 'product', 'variant']);

export const promotion = z.object({
  id: uuid,
  name: z.string(),
  /** percent: value in basis points; amount: minor units off each unit. */
  kind: promotionKind,
  value: z.number().int(),
  scope: promotionScope,
  targetId: uuid.nullable(),
  targetName: z.string().nullable(),
  /** Volume discount: applies when a line has at least this quantity. */
  minQuantity: z.number(),
  startsOn: isoDate.nullable(),
  endsOn: isoDate.nullable(),
  branchId: uuid.nullable(),
  status: z.enum(['active', 'archived']),
  createdAt: isoDateTime,
});
export type Promotion = z.infer<typeof promotion>;

export const promotionRequest = z
  .object({
    name: text(120),
    kind: promotionKind,
    value: z.number().int().positive(),
    scope: promotionScope,
    targetId: uuid.nullable().default(null),
    minQuantity: quantity.default(1),
    startsOn: isoDate.nullable().default(null),
    endsOn: isoDate.nullable().default(null),
    branchId: uuid.nullable().default(null),
    status: z.enum(['active', 'archived']).default('active'),
  })
  .refine((p) => p.kind !== 'percent' || p.value <= 10000, {
    path: ['value'],
    message: 'At most 100%',
  })
  .refine((p) => (p.scope === 'all') === (p.targetId === null), {
    path: ['targetId'],
    message: 'Choose what the promotion applies to',
  })
  .refine((p) => !p.startsOn || !p.endsOn || p.startsOn <= p.endsOn, {
    path: ['endsOn'],
    message: 'Ends before it starts',
  });

// Sales -------------------------------------------------------------------------------------------

export const discountInput = z
  .object({ kind: promotionKind, value: z.number().int().positive() })
  .refine((d) => d.kind !== 'percent' || d.value <= 10000, { message: 'At most 100%' });

export const saleLineInput = z.object({
  variantId: uuid,
  quantity,
  /** A specific lot; otherwise the lot that expires first. */
  lotId: uuid.nullable().default(null),
  /** A manual discount (needs pos.discount); replaces any promotion on the line. */
  discount: discountInput.nullable().default(null),
  /** The senior citizen or PWD discount applies to this line (needs scPwd on the sale). */
  scPwd: z.boolean().default(false),
});

export const scPwdInput = z.object({
  kind: z.enum(['senior', 'pwd']),
  idNumber: text(40),
  name: text(120),
  tin: tin.nullable().default(null),
});

export const customerInput = z.object({
  name: text(200),
  tin: tin.nullable().default(null),
  address: optionalText(300),
});

export const paymentInput = z.object({
  method: paymentMethod,
  /** For cash, what was handed over; change is given back. */
  amount: minorAmount.refine((v) => v > 0, 'Must be more than zero'),
  reference: optionalText(80),
});

export const quoteRequest = z.object({
  terminalId: uuid,
  lines: z.array(saleLineInput).min(1).max(200),
  scPwd: scPwdInput.nullable().default(null),
});

export const createSaleRequest = quoteRequest.extend({
  customer: customerInput.nullable().default(null),
  /** Empty only when the total is zero. */
  payments: z.array(paymentInput).max(10).default([]),
});

export const discountKind = z.enum(['none', 'promotion', 'manual', 'sc_pwd']);

export const pricedLine = z.object({
  variantId: uuid,
  sku: z.string(),
  description: z.string(),
  quantity: z.number(),
  unitPrice: z.number().int(),
  /** quantity × unit price. */
  gross: z.number().int(),
  discountKind,
  promotionId: uuid.nullable(),
  promotionName: z.string().nullable(),
  discount: z.number().int(),
  /** VAT removed for a senior citizen or PWD purchase (the sale is VAT-exempt). */
  vatExemption: z.number().int(),
  /** What the customer pays for the line, VAT included. */
  net: z.number().int(),
  taxClass,
  vatable: z.number().int(),
  vat: z.number().int(),
  vatExempt: z.number().int(),
  zeroRated: z.number().int(),
});

export const saleTotals = z.object({
  currency: z.string(),
  subtotal: z.number().int(),
  /** All discounts, the senior citizen / PWD discount included (scPwdDiscount is part of it). */
  discountTotal: z.number().int(),
  scPwdDiscount: z.number().int(),
  vatExemption: z.number().int(),
  vatableSales: z.number().int(),
  vatAmount: z.number().int(),
  vatExemptSales: z.number().int(),
  zeroRatedSales: z.number().int(),
  total: z.number().int(),
});

export const quote = saleTotals.extend({ lines: z.array(pricedLine) });
export type Quote = z.infer<typeof quote>;

export const saleStatus = z.enum(['completed', 'voided']);

export const salePayment = z.object({
  id: uuid,
  method: paymentMethod,
  amount: z.number().int(),
  tendered: z.number().int(),
  reference: z.string().nullable(),
});

export const saleSummary = saleTotals.extend({
  id: uuid,
  /** Per-terminal BIR invoice number, zero-padded. */
  invoiceNumber: z.string(),
  terminalId: uuid,
  terminalCode: z.string(),
  branchId: uuid,
  sessionId: uuid,
  status: saleStatus,
  customerName: z.string().nullable(),
  change: z.number().int(),
  /** Refunded so far. */
  returnedTotal: z.number().int(),
  createdAt: isoDateTime,
  createdByName: z.string().nullable(),
});

export const sale = saleSummary.extend({
  warehouseId: uuid,
  customerTin: z.string().nullable(),
  customerAddress: z.string().nullable(),
  scPwd: z
    .object({
      kind: z.enum(['senior', 'pwd']),
      idNumber: z.string(),
      name: z.string(),
      tin: z.string().nullable(),
    })
    .nullable(),
  lines: z.array(
    pricedLine.extend({
      id: uuid,
      lineNo: z.number().int(),
      returnedQuantity: z.number(),
      /** Cost of goods sold, from the ledger (0 for services). */
      cost: z.number().int(),
    }),
  ),
  payments: z.array(salePayment),
  voidedAt: isoDateTime.nullable(),
  voidedByName: z.string().nullable(),
  voidReason: z.string().nullable(),
  returnIds: z.array(uuid),
});
export type Sale = z.infer<typeof sale>;

export const saleQuery = z.object({
  q: z.string().trim().max(100).optional(),
  terminalId: uuid.optional(),
  sessionId: uuid.optional(),
  branchId: uuid.optional(),
  status: saleStatus.optional(),
  from: isoDate.optional(),
  to: isoDate.optional(),
  cursor: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

export const voidSaleRequest = z.object({ reason: text(300) });

// Returns -----------------------------------------------------------------------------------------

/** POST /sales/:id/refund. */
export const refundRequest = z.object({
  /** The terminal taking the goods back and paying out; it needs an open session. */
  terminalId: uuid,
  reason: text(300),
  refundMethod: paymentMethod,
  refundReference: optionalText(80),
  lines: z
    .array(
      z.object({
        saleLineId: uuid,
        quantity,
        /** Back into sellable stock; false for damaged goods that are thrown away. */
        restock: z.boolean().default(true),
      }),
    )
    .min(1)
    .max(200),
});

export const saleReturn = z.object({
  id: uuid,
  returnNumber: z.string(),
  saleId: uuid,
  saleInvoiceNumber: z.string(),
  terminalId: uuid,
  terminalCode: z.string(),
  sessionId: uuid,
  reason: z.string(),
  currency: z.string(),
  refundMethod: paymentMethod,
  refundReference: z.string().nullable(),
  refundTotal: z.number().int(),
  vatableSales: z.number().int(),
  vatAmount: z.number().int(),
  vatExemptSales: z.number().int(),
  zeroRatedSales: z.number().int(),
  lines: z.array(
    z.object({
      id: uuid,
      saleLineId: uuid,
      sku: z.string(),
      description: z.string(),
      quantity: z.number(),
      /** The sale line's unit price and tax class, for the return slip. */
      unitPrice: z.number().int(),
      taxClass,
      amount: z.number().int(),
      restock: z.boolean(),
    }),
  ),
  createdAt: isoDateTime,
  createdByName: z.string().nullable(),
});
export type SaleReturn = z.infer<typeof saleReturn>;

// Readings ----------------------------------------------------------------------------------------

export const readingTotals = z.object({
  currency: z.string(),
  salesCount: z.number().int(),
  firstInvoiceNumber: z.string().nullable(),
  lastInvoiceNumber: z.string().nullable(),
  grossSales: z.number().int(),
  /** All discounts; seniorDiscount and pwdDiscount are part of it. */
  discountTotal: z.number().int(),
  seniorDiscount: z.number().int(),
  pwdDiscount: z.number().int(),
  vatExemption: z.number().int(),
  voidCount: z.number().int(),
  voidTotal: z.number().int(),
  returnCount: z.number().int(),
  returnTotal: z.number().int(),
  /** Sales after discounts, voids and returns. */
  netSales: z.number().int(),
  vatableSales: z.number().int(),
  vatAmount: z.number().int(),
  vatExemptSales: z.number().int(),
  zeroRatedSales: z.number().int(),
  /** Net received per method: payments less refunds. */
  payments: z.array(z.object({ method: paymentMethod, amount: z.number().int() })),
});

/** X reading: one cash session, any time, nothing stored. */
export const xReading = readingTotals.extend({
  sessionId: uuid,
  sessionNumber: z.string(),
  terminalId: uuid,
  terminalCode: z.string(),
  openedAt: isoDateTime,
  closedAt: isoDateTime.nullable(),
  cashierName: z.string().nullable(),
  openingFloat: z.number().int(),
  cashSales: z.number().int(),
  cashRefunds: z.number().int(),
  payIns: z.number().int(),
  payOuts: z.number().int(),
  expectedCash: z.number().int(),
  countedCash: z.number().int().nullable(),
  generatedAt: isoDateTime,
});
export type XReading = z.infer<typeof xReading>;

/** Z reading: end of day for a terminal, stored and never changed. */
export const zReading = readingTotals.extend({
  id: uuid,
  zNumber: z.number().int(),
  terminalId: uuid,
  terminalCode: z.string(),
  businessDate: isoDate,
  firstReturnNumber: z.string().nullable(),
  lastReturnNumber: z.string().nullable(),
  openingGrandTotal: z.number().int(),
  closingGrandTotal: z.number().int(),
  createdAt: isoDateTime,
  createdByName: z.string().nullable(),
});
export type ZReading = z.infer<typeof zReading>;

export const zReadingRequest = z.object({ terminalId: uuid });
export const zReadingQuery = z.object({
  terminalId: uuid.optional(),
  cursor: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

// Receipt -----------------------------------------------------------------------------------------

/** Everything a printed invoice or return slip shows, so the client only lays it out. */
export const receipt = z.object({
  kind: z.enum(['sale', 'return']),
  registeredName: z.string(),
  tin: z.string().nullable(),
  vatRegistered: z.boolean(),
  businessAddress: z.string().nullable(),
  branchName: z.string(),
  branchAddress: z.string().nullable(),
  terminalCode: z.string(),
  machineId: z.string().nullable(),
  serialNumber: z.string().nullable(),
  ptuNumber: z.string().nullable(),
  ptuDate: isoDate.nullable(),
  number: z.string(),
  /** For a return, the invoice it refunds. */
  originalInvoiceNumber: z.string().nullable(),
  issuedAt: isoDateTime,
  cashierName: z.string().nullable(),
  customerName: z.string().nullable(),
  customerTin: z.string().nullable(),
  customerAddress: z.string().nullable(),
  scPwd: z
    .object({
      kind: z.enum(['senior', 'pwd']),
      idNumber: z.string(),
      name: z.string(),
      tin: z.string().nullable(),
    })
    .nullable(),
  lines: z.array(
    z.object({
      description: z.string(),
      quantity: z.number(),
      unitPrice: z.number().int(),
      amount: z.number().int(),
      discount: z.number().int(),
      taxClass,
    }),
  ),
  totals: saleTotals,
  payments: z.array(
    z.object({ method: paymentMethod, amount: z.number().int(), reference: z.string().nullable() }),
  ),
  tendered: z.number().int(),
  change: z.number().int(),
  voided: z.boolean(),
  footer: z.string().nullable(),
});
export type Receipt = z.infer<typeof receipt>;

/** Zero-padded invoice, return and Z numbers, as printed. */
export function formatDocNo(n: number): string {
  return String(n).padStart(10, '0');
}

// Item lookup -------------------------------------------------------------------------------------

/** Scanner or search box: an exact barcode or SKU first, then names containing the text. */
export const posItemQuery = z.object({
  terminalId: uuid,
  q: z.string().trim().min(1).max(100),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});

export const posItem = z.object({
  variantId: uuid,
  productId: uuid,
  sku: z.string(),
  productName: z.string(),
  variantName: z.string().nullable(),
  /** The terminal branch's price, else the variant's price; VAT included. */
  price: z.number().int(),
  taxClass,
  kind: z.enum(['product', 'service']),
  stockUnit: z.string(),
  trackExpiry: z.boolean(),
  /** In the terminal's warehouse; null for services. */
  onHand: z.number().nullable(),
  /** True when the code matched a barcode or SKU exactly. */
  exact: z.boolean(),
});
export type PosItem = z.infer<typeof posItem>;

// Payment gateway ---------------------------------------------------------------------------------

/**
 * Taking a card or e-wallet payment through a gateway (decision D-3, open). Until one is chosen the
 * API answers provider_not_configured and the cashier records the payment with its reference.
 */
export const paymentIntentRequest = z.object({
  terminalId: uuid,
  method: z.enum(['card', 'gcash', 'maya', 'qrph']),
  amount: minorAmount.refine((v) => v > 0, 'Must be more than zero'),
});
