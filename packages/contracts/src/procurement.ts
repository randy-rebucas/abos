import { z } from 'zod';
import { minorAmount } from './billing.js';
import { stockUnit } from './catalog.js';
import { code, isoDateTime, uuid } from './common.js';
import { isoDate, lotInput, quantity, quantityOrZero } from './inventory.js';

/**
 * Suppliers and procurement (spec §3.7): supplier directory and prices, purchase orders with
 * approval, shipments with import documents, goods receipts with inspection and landed costs,
 * supplier invoices and purchase returns. Amounts are minor units of the tenant's base currency;
 * costs exclude VAT (input tax is handled with finance in Milestone 5).
 */

const name = z.string().trim().min(1).max(160);
const optText = (max: number) => z.string().trim().max(max).nullable();
const recordStatus = z.enum(['active', 'archived']);

// Suppliers ---------------------------------------------------------------------------------------

const supplierFields = z.object({
  code,
  name,
  contactName: optText(120),
  email: z.string().trim().toLowerCase().pipe(z.email().max(254)).nullable(),
  phone: optText(40),
  address: optText(500),
  /** Philippine TIN or the supplier's tax number. */
  taxId: optText(40),
  /** Days after the invoice date that payment is due; 0 is cash on delivery. */
  paymentTermsDays: z.number().int().min(0).max(365),
  leadTimeDays: z.number().int().min(0).max(365).nullable(),
  notes: optText(2000),
});

export const createSupplierRequest = supplierFields
  .partial()
  .required({ code: true, name: true })
  .extend({
    paymentTermsDays: z.number().int().min(0).max(365).default(0),
  });
export const updateSupplierRequest = supplierFields
  .omit({ code: true })
  .extend({ status: recordStatus })
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'Nothing to change');

export const supplier = z.object({
  id: uuid,
  code: z.string(),
  name: z.string(),
  contactName: z.string().nullable(),
  email: z.string().nullable(),
  phone: z.string().nullable(),
  address: z.string().nullable(),
  taxId: z.string().nullable(),
  paymentTermsDays: z.number().int(),
  leadTimeDays: z.number().int().nullable(),
  notes: z.string().nullable(),
  status: recordStatus,
  productCount: z.number().int(),
  createdAt: isoDateTime,
  updatedAt: isoDateTime,
});
export const supplierList = z.object({ items: z.array(supplier) });
export const supplierQuery = z.object({
  q: z.string().trim().max(120).optional(),
  status: recordStatus.optional(),
});

/** A supplier's price for a variant (its catalog line). */
export const supplierProduct = z.object({
  id: uuid,
  supplierId: uuid,
  supplierCode: z.string(),
  supplierName: z.string(),
  variantId: uuid,
  sku: z.string(),
  productName: z.string(),
  variantName: z.string().nullable(),
  supplierSku: z.string().nullable(),
  unitCost: z.number().int(),
  minOrderQuantity: z.number().nullable(),
  leadTimeDays: z.number().int().nullable(),
  preferred: z.boolean(),
  /** Cost per unit on this supplier's last posted receipt of the variant. */
  lastReceivedCost: z.number().int().nullable(),
  lastReceivedAt: isoDateTime.nullable(),
  updatedAt: isoDateTime,
});
export const supplierProductList = z.object({ items: z.array(supplierProduct) });

export const setSupplierProductRequest = z.object({
  variantId: uuid,
  supplierSku: optText(60).default(null),
  unitCost: minorAmount,
  minOrderQuantity: quantity.nullable().default(null),
  leadTimeDays: z.number().int().min(0).max(365).nullable().default(null),
  /** The supplier a reorder suggestion uses for this variant. One per variant. */
  preferred: z.boolean().default(false),
});

export const supplierProductQuery = z.object({ variantId: uuid });
export const supplierPerformanceQuery = z.object({
  days: z.coerce.number().int().min(7).max(730).default(90),
});

export const supplierPerformance = z.object({
  supplierId: uuid,
  /** Over the last `days` days. */
  days: z.number().int(),
  purchaseOrders: z.number().int(),
  receipts: z.number().int(),
  /** Share of receipts on or before the order's expected date (orders with one). */
  onTimeRate: z.number().nullable(),
  /** Received ÷ ordered, on orders that are fully received or closed. */
  fillRate: z.number().nullable(),
  /** Rejected at inspection ÷ (received + rejected). */
  rejectRate: z.number().nullable(),
  /** Returned ÷ received. */
  returnRate: z.number().nullable(),
  /** Livestock heads dead on arrival, and their share of heads delivered (live + rejected + dead). */
  deadOnArrival: z.number().int(),
  deadOnArrivalRate: z.number().nullable(),
  /** Supplier claim value of the dead heads at the line cost. */
  deadOnArrivalValue: z.number().int(),
  averageLeadTimeDays: z.number().nullable(),
  purchasedValue: z.number().int(),
  currency: z.string(),
  lastReceiptAt: isoDateTime.nullable(),
});

// Purchase orders ---------------------------------------------------------------------------------

export const PURCHASE_ORDER_STATUSES = [
  'draft',
  'approved',
  'ordered',
  'partially_received',
  'received',
  'closed',
  'cancelled',
] as const;
export const purchaseOrderStatus = z.enum(PURCHASE_ORDER_STATUSES);

/** Exactly one of a product variant or a livestock species listing (whole heads). */
const poLineInput = z
  .object({
    variantId: uuid.nullable().default(null),
    listingId: uuid.nullable().default(null),
    quantity,
    /** Omit to use the supplier's price for the variant (required for livestock). */
    unitCost: minorAmount.optional(),
  })
  .refine((l) => (l.variantId === null) !== (l.listingId === null), {
    message: 'Choose a product or a livestock listing.',
    path: ['variantId'],
  })
  .refine((l) => l.listingId === null || Number.isInteger(l.quantity), {
    message: 'Livestock is ordered in whole heads.',
    path: ['quantity'],
  })
  .refine((l) => l.listingId === null || l.unitCost !== undefined, {
    message: 'Enter the cost per head.',
    path: ['unitCost'],
  });

export const createPurchaseOrderRequest = z.object({
  supplierId: uuid,
  warehouseId: uuid,
  expectedDate: isoDate.nullable().default(null),
  note: optText(1000).default(null),
  lines: z.array(poLineInput).min(1).max(500),
});
export const updatePurchaseOrderRequest = z
  .object({
    supplierId: uuid,
    warehouseId: uuid,
    expectedDate: isoDate.nullable(),
    note: optText(1000),
    lines: z.array(poLineInput).min(1).max(500),
  })
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'Nothing to change');
export const reasonRequest = z.object({ reason: z.string().trim().min(1).max(500) });

export const purchaseOrder = z.object({
  id: uuid,
  number: z.string(),
  supplierId: uuid,
  supplierName: z.string(),
  warehouseId: uuid,
  warehouseCode: z.string(),
  status: purchaseOrderStatus,
  expectedDate: isoDate.nullable(),
  note: z.string().nullable(),
  currency: z.string(),
  total: z.number().int(),
  createdAt: isoDateTime,
  createdBy: uuid.nullable(),
  approvedAt: isoDateTime.nullable(),
  approvedBy: uuid.nullable(),
  orderedAt: isoDateTime.nullable(),
  closedAt: isoDateTime.nullable(),
  /** Why it was closed short or cancelled. */
  statusReason: z.string().nullable(),
  lines: z.array(
    z.object({
      id: uuid,
      /** Products have a variant; livestock lines have a species listing (sku is its code). */
      variantId: uuid.nullable(),
      listingId: uuid.nullable(),
      sku: z.string(),
      productName: z.string(),
      variantName: z.string().nullable(),
      stockUnit,
      trackExpiry: z.boolean(),
      supplierSku: z.string().nullable(),
      quantity: z.number(),
      unitCost: z.number().int(),
      lineTotal: z.number().int(),
      receivedQuantity: z.number(),
      rejectedQuantity: z.number(),
    }),
  ),
});
export const purchaseOrderSummary = purchaseOrder
  .omit({ lines: true })
  .extend({ lineCount: z.number().int(), receivedShare: z.number() });
export const purchaseOrderPage = z.object({
  items: z.array(purchaseOrderSummary),
  nextCursor: z.string().nullable(),
});
export const purchaseOrderQuery = z.object({
  status: purchaseOrderStatus.optional(),
  supplierId: uuid.optional(),
  q: z.string().trim().max(60).optional(),
  cursor: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

// Shipments ---------------------------------------------------------------------------------------

export const shipmentStatus = z.enum(['expected', 'arrived', 'cancelled']);
export const SHIPMENT_DOCUMENT_KINDS = [
  'supplier_invoice',
  'packing_list',
  'bill_of_lading',
  'import_permit',
  'health_certificate',
  'customs',
  'other',
] as const;
export const shipmentDocumentKind = z.enum(SHIPMENT_DOCUMENT_KINDS);
export const SHIPMENT_DOCUMENT_TYPES = ['application/pdf', 'image/jpeg', 'image/png'] as const;
export const SHIPMENT_DOCUMENT_MAX_BYTES = 10 * 1024 * 1024;

export const createShipmentRequest = z.object({
  supplierId: uuid,
  purchaseOrderId: uuid.nullable().default(null),
  /** Airway bill, bill of lading or courier tracking number. */
  reference: optText(80).default(null),
  carrier: optText(80).default(null),
  expectedArrival: isoDate.nullable().default(null),
  note: optText(1000).default(null),
});
export const updateShipmentRequest = z
  .object({
    reference: optText(80),
    carrier: optText(80),
    expectedArrival: isoDate.nullable(),
    note: optText(1000),
    status: shipmentStatus,
  })
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'Nothing to change');
export const shipmentDocumentQuery = z.object({
  kind: shipmentDocumentKind,
  fileName: z.string().trim().min(1).max(160),
});

export const shipment = z.object({
  id: uuid,
  number: z.string(),
  supplierId: uuid,
  supplierName: z.string(),
  purchaseOrderId: uuid.nullable(),
  purchaseOrderNumber: z.string().nullable(),
  reference: z.string().nullable(),
  carrier: z.string().nullable(),
  expectedArrival: isoDate.nullable(),
  arrivedAt: isoDateTime.nullable(),
  status: shipmentStatus,
  note: z.string().nullable(),
  createdAt: isoDateTime,
  documents: z.array(
    z.object({
      id: uuid,
      kind: shipmentDocumentKind,
      fileName: z.string(),
      contentType: z.string(),
      sizeBytes: z.number().int(),
      url: z.string(),
      createdAt: isoDateTime,
    }),
  ),
});
export const shipmentSummary = shipment.omit({ documents: true }).extend({ documentCount: z.number().int() });
export const shipmentPage = z.object({ items: z.array(shipmentSummary), nextCursor: z.string().nullable() });
export const shipmentQuery = z.object({
  status: shipmentStatus.optional(),
  supplierId: uuid.optional(),
  purchaseOrderId: uuid.optional(),
  cursor: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

// Goods receipts ----------------------------------------------------------------------------------

export const receiptStatus = z.enum(['draft', 'posted', 'cancelled']);
export const itemCondition = z.enum(['good', 'damaged', 'mixed']);
export const CHARGE_KINDS = ['freight', 'duties', 'brokerage', 'insurance', 'handling', 'other'] as const;
export const chargeKind = z.enum(CHARGE_KINDS);
export const chargeAllocation = z.enum(['value', 'quantity']);

export const receiptLineInput = z
  .object({
    purchaseOrderLineId: uuid.nullable().default(null),
    /** Exactly one of a product variant or a livestock species listing. */
    variantId: uuid.nullable().default(null),
    listingId: uuid.nullable().default(null),
    /** Accepted into stock (livestock: live heads accepted). */
    receivedQuantity: quantityOrZero,
    /** Refused at inspection (damaged, wrong item); not stocked, counts against the supplier. */
    rejectedQuantity: quantityOrZero.default(0),
    /** Livestock only: heads that arrived dead. Never stocked; a claim against the supplier. */
    deadOnArrival: z.number().int().min(0).max(1_000_000).default(0),
    /** Livestock only: the tank the accepted heads go into (null: not in a tank yet). */
    tankId: uuid.nullable().default(null),
    condition: itemCondition.default('good'),
    inspectionNotes: optText(1000).default(null),
    unitCost: minorAmount,
    /** Required for lot-tracked products when anything is accepted. */
    lot: lotInput.nullable().default(null),
  })
  .refine((l) => (l.variantId === null) !== (l.listingId === null), {
    message: 'Choose a product or a livestock listing.',
    path: ['variantId'],
  })
  .refine((l) => l.listingId !== null || (l.deadOnArrival === 0 && l.tankId === null), {
    message: 'Dead on arrival and tanks are for livestock lines.',
    path: ['deadOnArrival'],
  })
  .refine(
    (l) =>
      l.listingId === null ||
      (Number.isInteger(l.receivedQuantity) && Number.isInteger(l.rejectedQuantity) && l.lot === null),
    { message: 'Livestock is received in whole heads, without lots.', path: ['receivedQuantity'] },
  );
export const receiptChargeInput = z.object({
  kind: chargeKind,
  description: optText(200).default(null),
  amount: minorAmount.refine((v) => v > 0, 'Must be more than zero'),
  /** How the charge is spread over the accepted lines: by their value or by quantity. */
  allocation: chargeAllocation.default('value'),
});

export const createReceiptRequest = z
  .object({
    purchaseOrderId: uuid.nullable().default(null),
    /** Required without a purchase order. */
    supplierId: uuid.nullable().default(null),
    /** Defaults to the purchase order's warehouse. */
    warehouseId: uuid.nullable().default(null),
    shipmentId: uuid.nullable().default(null),
    /** The supplier's delivery note or invoice number. */
    supplierReference: optText(80).default(null),
    note: optText(1000).default(null),
    /** Omit with a purchase order to start from what is still to be received. */
    lines: z.array(receiptLineInput).max(500).optional(),
  })
  .refine((v) => v.purchaseOrderId !== null || (v.supplierId !== null && v.warehouseId !== null), {
    message: 'Choose a purchase order, or a supplier and a warehouse.',
    path: ['purchaseOrderId'],
  });
export const updateReceiptRequest = z
  .object({
    shipmentId: uuid.nullable(),
    supplierReference: optText(80),
    note: optText(1000),
    lines: z.array(receiptLineInput).max(500),
    charges: z.array(receiptChargeInput).max(20),
  })
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'Nothing to change');

export const goodsReceipt = z.object({
  id: uuid,
  number: z.string(),
  supplierId: uuid,
  supplierName: z.string(),
  purchaseOrderId: uuid.nullable(),
  purchaseOrderNumber: z.string().nullable(),
  shipmentId: uuid.nullable(),
  warehouseId: uuid,
  warehouseCode: z.string(),
  status: receiptStatus,
  supplierReference: z.string().nullable(),
  note: z.string().nullable(),
  currency: z.string(),
  goodsTotal: z.number().int(),
  chargesTotal: z.number().int(),
  total: z.number().int(),
  createdAt: isoDateTime,
  createdBy: uuid.nullable(),
  postedAt: isoDateTime.nullable(),
  postedBy: uuid.nullable(),
  /** The supplier invoice this receipt is on, if any. */
  invoiceId: uuid.nullable(),
  lines: z.array(
    z.object({
      id: uuid,
      purchaseOrderLineId: uuid.nullable(),
      variantId: uuid.nullable(),
      listingId: uuid.nullable(),
      sku: z.string(),
      productName: z.string(),
      variantName: z.string().nullable(),
      stockUnit,
      trackExpiry: z.boolean(),
      /** Still to receive on the purchase order line (excluding this receipt). */
      outstandingQuantity: z.number().nullable(),
      receivedQuantity: z.number(),
      rejectedQuantity: z.number(),
      condition: itemCondition,
      inspectionNotes: z.string().nullable(),
      unitCost: z.number().int(),
      lotCode: z.string().nullable(),
      expiryDate: isoDate.nullable(),
      lotId: uuid.nullable(),
      /** Share of the charges, known once posted. */
      landedCost: z.number().int().nullable(),
      /** received × unit cost, plus landed cost once posted. */
      totalCost: z.number().int(),
      /** Already returned to the supplier. */
      returnedQuantity: z.number(),
      /** Livestock: heads dead on arrival (a supplier claim), the tank, and the batch made on posting. */
      deadOnArrival: z.number().int(),
      tankId: uuid.nullable(),
      tankCode: z.string().nullable(),
      batchId: uuid.nullable(),
      batchNumber: z.string().nullable(),
    }),
  ),
  charges: z.array(
    z.object({
      id: uuid,
      kind: chargeKind,
      description: z.string().nullable(),
      amount: z.number().int(),
      allocation: chargeAllocation,
    }),
  ),
});
export const goodsReceiptSummary = goodsReceipt
  .omit({ lines: true, charges: true })
  .extend({ lineCount: z.number().int() });
export const goodsReceiptPage = z.object({
  items: z.array(goodsReceiptSummary),
  nextCursor: z.string().nullable(),
});
export const receiptQuery = z.object({
  status: receiptStatus.optional(),
  supplierId: uuid.optional(),
  purchaseOrderId: uuid.optional(),
  /** Posted receipts not linked to a supplier invoice. */
  uninvoiced: z.enum(['true', 'false']).optional(),
  cursor: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

// Supplier invoices -------------------------------------------------------------------------------

export const supplierInvoiceStatus = z.enum(['recorded', 'void']);

export const createSupplierInvoiceRequest = z.object({
  supplierId: uuid,
  /** The supplier's invoice number. */
  number: z.string().trim().min(1).max(60),
  invoiceDate: isoDate,
  /** Defaults to the invoice date plus the supplier's payment terms. */
  dueDate: isoDate.nullable().default(null),
  /** Before tax. */
  subtotal: minorAmount,
  taxAmount: minorAmount.default(0),
  receiptIds: z.array(uuid).max(100).default([]),
  note: optText(1000).default(null),
});

export const supplierInvoice = z.object({
  id: uuid,
  supplierId: uuid,
  supplierName: z.string(),
  number: z.string(),
  invoiceDate: isoDate,
  dueDate: isoDate,
  currency: z.string(),
  subtotal: z.number().int(),
  taxAmount: z.number().int(),
  total: z.number().int(),
  status: supplierInvoiceStatus,
  note: z.string().nullable(),
  voidReason: z.string().nullable(),
  receipts: z.array(z.object({ id: uuid, number: z.string(), total: z.number().int() })),
  /** Sum of the linked receipts' totals. */
  receiptsTotal: z.number().int(),
  /** subtotal − receiptsTotal: a non-zero value means the invoice and the goods received differ. */
  difference: z.number().int(),
  createdAt: isoDateTime,
});
export const supplierInvoicePage = z.object({
  items: z.array(supplierInvoice),
  nextCursor: z.string().nullable(),
});
export const supplierInvoiceQuery = z.object({
  supplierId: uuid.optional(),
  status: supplierInvoiceStatus.optional(),
  cursor: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

// Purchase returns --------------------------------------------------------------------------------

export const createPurchaseReturnRequest = z.object({
  goodsReceiptId: uuid,
  reason: z.string().trim().min(1).max(500),
  note: optText(1000).default(null),
  lines: z
    .array(z.object({ goodsReceiptLineId: uuid, quantity }))
    .min(1)
    .max(500),
});

export const purchaseReturn = z.object({
  id: uuid,
  number: z.string(),
  supplierId: uuid,
  supplierName: z.string(),
  goodsReceiptId: uuid,
  goodsReceiptNumber: z.string(),
  warehouseId: uuid,
  warehouseCode: z.string(),
  reason: z.string(),
  note: z.string().nullable(),
  currency: z.string(),
  /** What the supplier owes back, at the receipt's cost. */
  creditTotal: z.number().int(),
  /** Stock value removed, at average cost. */
  stockValue: z.number().int(),
  createdAt: isoDateTime,
  createdBy: uuid.nullable(),
  lines: z.array(
    z.object({
      id: uuid,
      goodsReceiptLineId: uuid,
      variantId: uuid,
      sku: z.string(),
      productName: z.string(),
      variantName: z.string().nullable(),
      lotId: uuid.nullable(),
      lotCode: z.string().nullable(),
      quantity: z.number(),
      creditValue: z.number().int(),
      stockValue: z.number().int(),
    }),
  ),
});
export const purchaseReturnSummary = purchaseReturn
  .omit({ lines: true })
  .extend({ lineCount: z.number().int() });
export const purchaseReturnPage = z.object({
  items: z.array(purchaseReturnSummary),
  nextCursor: z.string().nullable(),
});
export const purchaseReturnQuery = z.object({
  supplierId: uuid.optional(),
  goodsReceiptId: uuid.optional(),
  cursor: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

export type Supplier = z.infer<typeof supplier>;
export type SupplierProduct = z.infer<typeof supplierProduct>;
export type SupplierPerformance = z.infer<typeof supplierPerformance>;
export type PurchaseOrder = z.infer<typeof purchaseOrder>;
export type PurchaseOrderSummary = z.infer<typeof purchaseOrderSummary>;
export type Shipment = z.infer<typeof shipment>;
export type ShipmentSummary = z.infer<typeof shipmentSummary>;
export type GoodsReceipt = z.infer<typeof goodsReceipt>;
export type GoodsReceiptSummary = z.infer<typeof goodsReceiptSummary>;
export type SupplierInvoice = z.infer<typeof supplierInvoice>;
export type PurchaseReturn = z.infer<typeof purchaseReturn>;
export type PurchaseReturnSummary = z.infer<typeof purchaseReturnSummary>;
