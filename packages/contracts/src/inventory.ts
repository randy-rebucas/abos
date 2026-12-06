import { z } from 'zod';
import { minorAmount } from './billing.js';
import { stockUnit } from './catalog.js';
import { isoDateTime, uuid } from './common.js';

/**
 * Product stock (spec §3.2, ADR-004). Quantities are decimals with at most 3 places (products
 * sold by kg, litre or metre); money is integer minor units of the tenant's base currency.
 * Stock is valued at weighted average cost per variant and warehouse.
 */

const MAX_QTY = 1_000_000_000;

function threePlaces(v: number) {
  return Math.abs(v * 1000 - Math.round(v * 1000)) < 1e-6;
}

/** A positive quantity, at most 3 decimal places. */
export const quantity = z
  .number()
  .positive()
  .max(MAX_QTY)
  .refine(threePlaces, 'Use at most 3 decimal places');
/** Zero or more. */
export const quantityOrZero = z
  .number()
  .min(0)
  .max(MAX_QTY)
  .refine(threePlaces, 'Use at most 3 decimal places');
/** A change in stock: positive adds, negative removes, never zero. */
export const signedQuantity = z
  .number()
  .min(-MAX_QTY)
  .max(MAX_QTY)
  .refine((v) => v !== 0, 'Cannot be zero')
  .refine(threePlaces, 'Use at most 3 decimal places');

export const isoDate = z.iso.date();

/** A lot for products that track expiry: the supplier's lot or batch code and its expiry date. */
export const lotInput = z.object({
  code: z
    .string()
    .trim()
    .min(1)
    .max(40)
    .regex(/^[\x20-\x7E]+$/, 'Use letters, digits and common symbols'),
  expiryDate: isoDate,
});

const note = z.string().trim().max(1000).nullable();

// Ledger ------------------------------------------------------------------------------------------

export const MOVEMENT_TYPES = [
  'opening',
  'adjustment',
  'count',
  'transfer_out',
  'transfer_in',
  'transfer_shortage',
  'receipt',
  'purchase_return',
  'sale',
  'sale_void',
  'sale_return',
  'treatment_use',
  'breeding_use',
  'service_use',
] as const;
export const movementType = z.enum(MOVEMENT_TYPES);

export const SOURCE_TYPES = [
  'stock_adjustment',
  'stock_count',
  'stock_transfer',
  'goods_receipt',
  'purchase_return',
  'sale',
  'sale_return',
  'livestock_treatment',
  'fry_feeding',
  'service_job',
] as const;
export const sourceType = z.enum(SOURCE_TYPES);

export const movement = z.object({
  id: uuid,
  variantId: uuid,
  sku: z.string(),
  productName: z.string(),
  variantName: z.string().nullable(),
  warehouseId: uuid,
  warehouseCode: z.string(),
  lotId: uuid.nullable(),
  lotCode: z.string().nullable(),
  expiryDate: isoDate.nullable(),
  type: movementType,
  /** Signed: positive into the warehouse, negative out. */
  quantity: z.number(),
  /** Signed stock value in minor units. */
  value: z.number().int(),
  unitCost: z.number().int(),
  onHandAfter: z.number(),
  sourceType,
  sourceId: uuid,
  sourceNumber: z.string().nullable(),
  actorUserId: uuid.nullable(),
  actorName: z.string().nullable(),
  createdAt: isoDateTime,
});
export const movementPage = z.object({ items: z.array(movement), nextCursor: z.string().nullable() });
export const movementQuery = z.object({
  variantId: uuid.optional(),
  warehouseId: uuid.optional(),
  type: movementType.optional(),
  sourceId: uuid.optional(),
  from: isoDate.optional(),
  to: isoDate.optional(),
  cursor: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

// Stock levels ------------------------------------------------------------------------------------

export const stockLevel = z.object({
  variantId: uuid,
  productId: uuid,
  productName: z.string(),
  variantName: z.string().nullable(),
  sku: z.string(),
  stockUnit,
  trackExpiry: z.boolean(),
  warehouseId: uuid,
  warehouseCode: z.string(),
  onHand: z.number(),
  value: z.number().int(),
  /** Weighted average cost per unit, rounded; null with no stock. */
  averageCost: z.number().int().nullable(),
  reorderLevel: z.number().nullable(),
  reorderQuantity: z.number().nullable(),
  belowReorder: z.boolean(),
  nearestExpiry: isoDate.nullable(),
});
export const stockLevelPage = z.object({ items: z.array(stockLevel), nextCursor: z.string().nullable() });
export const stockQuery = z.object({
  warehouseId: uuid.optional(),
  categoryId: uuid.optional(),
  q: z.string().trim().max(120).optional(),
  /** low: at or below the reorder level; out: none on hand; in_stock: some on hand. */
  state: z.enum(['low', 'out', 'in_stock']).optional(),
  cursor: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

export const stockLot = z.object({
  lotId: uuid,
  code: z.string(),
  expiryDate: isoDate,
  onHand: z.number(),
});
export const productStock = z.object({
  productId: uuid,
  currency: z.string(),
  items: z.array(
    z.object({
      variantId: uuid,
      sku: z.string(),
      variantName: z.string().nullable(),
      warehouseId: uuid,
      warehouseCode: z.string(),
      warehouseName: z.string(),
      onHand: z.number(),
      value: z.number().int(),
      averageCost: z.number().int().nullable(),
      reorderLevel: z.number().nullable(),
      reorderQuantity: z.number().nullable(),
      lots: z.array(stockLot),
    }),
  ),
});

export const lotStock = z.object({
  lotId: uuid,
  code: z.string(),
  expiryDate: isoDate,
  /** Negative once expired. */
  daysToExpiry: z.number().int(),
  variantId: uuid,
  sku: z.string(),
  productName: z.string(),
  variantName: z.string().nullable(),
  warehouseId: uuid,
  warehouseCode: z.string(),
  onHand: z.number(),
});
export const lotStockList = z.object({ items: z.array(lotStock) });
export const lotQuery = z.object({
  warehouseId: uuid.optional(),
  variantId: uuid.optional(),
  /** Lots that expire within this many days (expired lots included). */
  withinDays: z.coerce.number().int().min(0).max(3650).default(60),
});

export const valuation = z.object({
  currency: z.string(),
  totalValue: z.number().int(),
  /** Dispatched transfers not yet received. */
  inTransitValue: z.number().int(),
  warehouses: z.array(
    z.object({
      warehouseId: uuid,
      code: z.string(),
      name: z.string(),
      value: z.number().int(),
      variantsInStock: z.number().int(),
    }),
  ),
  categories: z.array(z.object({ categoryId: uuid.nullable(), name: z.string(), value: z.number().int() })),
});
export const valuationQuery = z.object({ warehouseId: uuid.optional() });

// Reorder levels ----------------------------------------------------------------------------------

export const setReorderLevelRequest = z.object({
  variantId: uuid,
  warehouseId: uuid,
  /** At or below this, the variant is low on stock. Null removes the rule. */
  reorderLevel: quantityOrZero.nullable(),
  /** How much to order when low; null suggests filling back to twice the reorder level. */
  reorderQuantity: quantity.nullable().default(null),
});

export const reorderSuggestion = z.object({
  variantId: uuid,
  sku: z.string(),
  productName: z.string(),
  variantName: z.string().nullable(),
  stockUnit,
  warehouseId: uuid,
  warehouseCode: z.string(),
  onHand: z.number(),
  /** Still to arrive on approved or ordered purchase orders for this warehouse. */
  onOrder: z.number(),
  reorderLevel: z.number(),
  reorderQuantity: z.number().nullable(),
  suggestedQuantity: z.number(),
  supplier: z
    .object({ id: uuid, name: z.string(), unitCost: z.number().int(), supplierSku: z.string().nullable() })
    .nullable(),
});
export const reorderSuggestionList = z.object({ items: z.array(reorderSuggestion) });
export const reorderQuery = z.object({ warehouseId: uuid.optional() });

// Adjustments -------------------------------------------------------------------------------------

/** Why stock changed. Some reasons only add stock, some only remove it. */
export const ADJUSTMENT_REASONS = {
  opening: { direction: 'in', label: 'Opening stock' },
  found: { direction: 'in', label: 'Found' },
  correction: { direction: 'both', label: 'Correction' },
  damaged: { direction: 'out', label: 'Damaged' },
  expired: { direction: 'out', label: 'Expired' },
  lost: { direction: 'out', label: 'Lost' },
  theft: { direction: 'out', label: 'Theft' },
  internal_use: { direction: 'out', label: 'Internal use' },
  sample: { direction: 'out', label: 'Sample or display' },
  other: { direction: 'both', label: 'Other' },
} as const satisfies Record<string, { direction: 'in' | 'out' | 'both'; label: string }>;
export type AdjustmentReason = keyof typeof ADJUSTMENT_REASONS;
export const adjustmentReason = z.enum(Object.keys(ADJUSTMENT_REASONS) as [AdjustmentReason]);

export const adjustmentLineInput = z.object({
  variantId: uuid,
  quantity: signedQuantity,
  /**
   * Cost per unit (minor units) for stock added. Omit to use the current average cost (or the
   * last cost when none is on hand). Required for opening stock.
   */
  unitCost: minorAmount.optional(),
  /** Removing a lot-tracked product: the lot. Omitted, the earliest-expiring lots go first. */
  lotId: uuid.optional(),
  /** Adding a lot-tracked product: the lot it belongs to. */
  lot: lotInput.optional(),
});

export const createAdjustmentRequest = z
  .object({
    warehouseId: uuid,
    reason: adjustmentReason,
    note: note.default(null),
    lines: z.array(adjustmentLineInput).min(1).max(500),
  })
  .superRefine((v, ctx) => {
    const dir = ADJUSTMENT_REASONS[v.reason].direction;
    v.lines.forEach((l, i) => {
      if (dir === 'in' && l.quantity < 0)
        ctx.addIssue({
          code: 'custom',
          path: ['lines', i, 'quantity'],
          message: 'This reason only adds stock.',
        });
      if (dir === 'out' && l.quantity > 0)
        ctx.addIssue({
          code: 'custom',
          path: ['lines', i, 'quantity'],
          message: 'This reason only removes stock.',
        });
      if (v.reason === 'opening' && l.unitCost === undefined)
        ctx.addIssue({
          code: 'custom',
          path: ['lines', i, 'unitCost'],
          message: 'Opening stock needs a cost.',
        });
    });
  });

const docLine = {
  id: uuid,
  variantId: uuid,
  sku: z.string(),
  productName: z.string(),
  variantName: z.string().nullable(),
  stockUnit,
  lotId: uuid.nullable(),
  lotCode: z.string().nullable(),
  expiryDate: isoDate.nullable(),
};

export const adjustment = z.object({
  id: uuid,
  number: z.string(),
  warehouseId: uuid,
  warehouseCode: z.string(),
  reason: adjustmentReason,
  note: z.string().nullable(),
  currency: z.string(),
  totalValue: z.number().int(),
  createdAt: isoDateTime,
  createdBy: uuid.nullable(),
  createdByName: z.string().nullable(),
  lines: z.array(z.object({ ...docLine, quantity: z.number(), value: z.number().int() })),
});
export const adjustmentSummary = adjustment.omit({ lines: true }).extend({ lineCount: z.number().int() });
export const adjustmentPage = z.object({
  items: z.array(adjustmentSummary),
  nextCursor: z.string().nullable(),
});
export const documentQuery = z.object({
  warehouseId: uuid.optional(),
  status: z.string().max(40).optional(),
  cursor: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

// Transfers ---------------------------------------------------------------------------------------

export const transferStatus = z.enum(['draft', 'in_transit', 'received', 'cancelled']);

const transferLineInput = z.object({
  variantId: uuid,
  quantity,
  /** Lot-tracked products: the lot to send. Omitted, the earliest-expiring lots go at dispatch. */
  lotId: uuid.nullable().default(null),
});

export const createTransferRequest = z
  .object({
    fromWarehouseId: uuid,
    toWarehouseId: uuid,
    note: note.default(null),
    lines: z.array(transferLineInput).min(1).max(500),
  })
  .refine((v) => v.fromWarehouseId !== v.toWarehouseId, {
    message: 'Choose two different warehouses.',
    path: ['toWarehouseId'],
  });

export const updateTransferRequest = z
  .object({ note, lines: z.array(transferLineInput).min(1).max(500) })
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'Nothing to change');

export const receiveTransferRequest = z.object({
  /** What arrived per line. A line left out arrived in full. */
  lines: z
    .array(z.object({ lineId: uuid, receivedQuantity: quantityOrZero }))
    .max(500)
    .default([]),
  note: note.optional(),
});

export const transfer = z.object({
  id: uuid,
  number: z.string(),
  fromWarehouseId: uuid,
  fromWarehouseCode: z.string(),
  toWarehouseId: uuid,
  toWarehouseCode: z.string(),
  status: transferStatus,
  note: z.string().nullable(),
  currency: z.string(),
  /** Stock value sent, known once dispatched. */
  value: z.number().int().nullable(),
  createdAt: isoDateTime,
  createdBy: uuid.nullable(),
  dispatchedAt: isoDateTime.nullable(),
  dispatchedBy: uuid.nullable(),
  receivedAt: isoDateTime.nullable(),
  receivedBy: uuid.nullable(),
  lines: z.array(
    z.object({
      ...docLine,
      quantity: z.number(),
      receivedQuantity: z.number().nullable(),
      value: z.number().int().nullable(),
    }),
  ),
});
export const transferSummary = transfer.omit({ lines: true }).extend({ lineCount: z.number().int() });
export const transferPage = z.object({ items: z.array(transferSummary), nextCursor: z.string().nullable() });

// Stock counts ------------------------------------------------------------------------------------

export const countStatus = z.enum(['open', 'posted', 'cancelled']);
export const countScope = z.enum(['full', 'partial']);

export const createCountRequest = z.object({
  warehouseId: uuid,
  /** full: every variant with stock in the warehouse is listed; partial: only the ones you add. */
  scope: countScope,
  note: note.default(null),
  variantIds: z.array(uuid).max(500).default([]),
});

export const updateCountLinesRequest = z.object({
  /** Add variants to the count (each lot of a lot-tracked variant becomes a line). */
  addVariantIds: z.array(uuid).max(500).default([]),
  /** Counted quantities; null clears a count. */
  counts: z
    .array(z.object({ lineId: uuid, countedQuantity: quantityOrZero.nullable() }))
    .max(2000)
    .default([]),
  removeLineIds: z.array(uuid).max(500).default([]),
});

export const stockCount = z.object({
  id: uuid,
  number: z.string(),
  warehouseId: uuid,
  warehouseCode: z.string(),
  scope: countScope,
  status: countStatus,
  note: z.string().nullable(),
  currency: z.string(),
  createdAt: isoDateTime,
  createdBy: uuid.nullable(),
  postedAt: isoDateTime.nullable(),
  postedBy: uuid.nullable(),
  /** Value of the differences, once posted. */
  differenceValue: z.number().int().nullable(),
  lines: z.array(
    z.object({
      ...docLine,
      /** On hand now while the count is open; on hand when posted, after. */
      expectedQuantity: z.number(),
      countedQuantity: z.number().nullable(),
      difference: z.number().nullable(),
      value: z.number().int().nullable(),
    }),
  ),
});
export const stockCountSummary = stockCount
  .omit({ lines: true })
  .extend({ lineCount: z.number().int(), countedLines: z.number().int() });
export const stockCountPage = z.object({
  items: z.array(stockCountSummary),
  nextCursor: z.string().nullable(),
});

export type Movement = z.infer<typeof movement>;
export type StockLevel = z.infer<typeof stockLevel>;
export type ProductStock = z.infer<typeof productStock>;
export type LotStock = z.infer<typeof lotStock>;
export type Valuation = z.infer<typeof valuation>;
export type ReorderSuggestion = z.infer<typeof reorderSuggestion>;
export type Adjustment = z.infer<typeof adjustment>;
export type AdjustmentSummary = z.infer<typeof adjustmentSummary>;
export type Transfer = z.infer<typeof transfer>;
export type TransferSummary = z.infer<typeof transferSummary>;
export type StockCount = z.infer<typeof stockCount>;
export type StockCountSummary = z.infer<typeof stockCountSummary>;
