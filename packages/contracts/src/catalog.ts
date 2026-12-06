import { z } from 'zod';
import { minorAmount } from './billing.js';
import { isoDateTime, uuid } from './common.js';

const name = z.string().trim().min(1).max(160);
const recordStatus = z.enum(['active', 'archived']);

/** How a product is counted and sold. Livestock is not a product; it has its own ledger (ADR-004). */
export const STOCK_UNITS = [
  'piece',
  'pack',
  'box',
  'bottle',
  'bag',
  'can',
  'jar',
  'set',
  'roll',
  'kg',
  'g',
  'l',
  'ml',
  'm',
  'cm',
] as const;
export const stockUnit = z.enum(STOCK_UNITS);
export type StockUnit = (typeof STOCK_UNITS)[number];

/** Common spellings people use in spreadsheets, mapped to a stock unit. */
const STOCK_UNIT_ALIASES: Record<string, StockUnit> = {
  pc: 'piece',
  pcs: 'piece',
  pce: 'piece',
  pieces: 'piece',
  ea: 'piece',
  each: 'piece',
  unit: 'piece',
  units: 'piece',
  pk: 'pack',
  pkt: 'pack',
  packs: 'pack',
  packet: 'pack',
  packets: 'pack',
  bx: 'box',
  boxes: 'box',
  btl: 'bottle',
  bottles: 'bottle',
  bags: 'bag',
  cans: 'can',
  jars: 'jar',
  sets: 'set',
  rolls: 'roll',
  kgs: 'kg',
  kilo: 'kg',
  kilos: 'kg',
  kilogram: 'kg',
  kilograms: 'kg',
  gr: 'g',
  gram: 'g',
  grams: 'g',
  ltr: 'l',
  liter: 'l',
  liters: 'l',
  litre: 'l',
  litres: 'l',
  milliliter: 'ml',
  milliliters: 'ml',
  millilitre: 'ml',
  millilitres: 'ml',
  meter: 'm',
  meters: 'm',
  metre: 'm',
  metres: 'm',
  centimeter: 'cm',
  centimeters: 'cm',
  centimetre: 'cm',
  centimetres: 'cm',
};

/** A stock unit from spreadsheet text ("pcs", "Piece", "litres."); null if not recognised. */
export function parseStockUnit(text: string): StockUnit | null {
  const t = text.trim().toLowerCase().replace(/\.$/, '');
  if ((STOCK_UNITS as readonly string[]).includes(t)) return t as StockUnit;
  return STOCK_UNIT_ALIASES[t] ?? null;
}
export const productKind = z.enum(['product', 'service']);
/** Philippine VAT treatment (ADR-012); tax rules per jurisdiction come with the POS. */
export const taxClass = z.enum(['vat', 'vat_exempt', 'zero_rated']);
export const barcodeKind = z.enum(['ean13', 'upc_a', 'code128']);

/** Upper-case letters, digits and . _ - /, up to 40 characters. */
export const sku = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z0-9][A-Z0-9._\-/]{0,39}$/, 'Use up to 40 letters, digits or . _ - /');

/** GS1 check digit for EAN-13 and UPC-A (the digits before the check digit). */
export function gs1CheckDigit(body: string): number {
  let sum = 0;
  for (let i = 0; i < body.length; i++) {
    const d = body.charCodeAt(body.length - 1 - i) - 48;
    sum += i % 2 === 0 ? d * 3 : d;
  }
  return (10 - (sum % 10)) % 10;
}

export function isValidBarcode(kind: z.infer<typeof barcodeKind>, code: string): boolean {
  if (kind === 'code128') return /^[\x20-\x7E]{1,48}$/.test(code);
  const len = kind === 'ean13' ? 13 : 12;
  if (!new RegExp(`^\\d{${len}}$`).test(code)) return false;
  return gs1CheckDigit(code.slice(0, -1)) === Number(code.at(-1));
}

/**
 * An in-store EAN-13 in the GS1 restricted-circulation range (prefix 20–29), for products that
 * arrive without a barcode. `digits` are the 10 digits after the "20" prefix.
 */
export function internalEan13(digits: string): string {
  if (!/^\d{10}$/.test(digits)) throw new Error('internalEan13 needs 10 digits');
  const body = `20${digits}`;
  return `${body}${gs1CheckDigit(body)}`;
}

export const barcodeInput = z
  .object({ code: z.string().trim().min(1).max(48), kind: barcodeKind })
  .refine((b) => isValidBarcode(b.kind, b.code), {
    message: 'This barcode is not valid for its type (check the digits).',
    path: ['code'],
  });

// Categories -------------------------------------------------------------------------------------

export const category = z.object({
  id: uuid,
  parentId: uuid.nullable(),
  name: z.string(),
  status: recordStatus,
  productCount: z.number().int(),
});
export const categoryList = z.object({ items: z.array(category) });
export const createCategoryRequest = z.object({ name, parentId: uuid.nullable().default(null) });
export const updateCategoryRequest = z
  .object({ name, parentId: uuid.nullable(), status: recordStatus })
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'Nothing to change');

// Products and variants -------------------------------------------------------------------------

export const barcode = z.object({ id: uuid, code: z.string(), kind: barcodeKind, generated: z.boolean() });

export const variant = z.object({
  id: uuid,
  productId: uuid,
  sku: z.string(),
  name: z.string().nullable(),
  price: z.number().int(),
  currency: z.string(),
  status: recordStatus,
  barcodes: z.array(barcode),
  branchPrices: z.array(z.object({ branchId: uuid, price: z.number().int() })),
});

export const productImage = z.object({
  id: uuid,
  url: z.string(),
  contentType: z.string(),
  sizeBytes: z.number().int(),
  sortOrder: z.number().int(),
});

export const product = z.object({
  id: uuid,
  name: z.string(),
  description: z.string().nullable(),
  brand: z.string().nullable(),
  categoryId: uuid.nullable(),
  kind: productKind,
  stockUnit,
  trackExpiry: z.boolean(),
  taxClass,
  status: recordStatus,
  variants: z.array(variant),
  images: z.array(productImage),
  createdAt: isoDateTime,
  updatedAt: isoDateTime,
});

export const productSummary = z.object({
  id: uuid,
  name: z.string(),
  brand: z.string().nullable(),
  categoryId: uuid.nullable(),
  kind: productKind,
  status: recordStatus,
  variantCount: z.number().int(),
  skus: z.array(z.string()),
  priceMin: z.number().int().nullable(),
  priceMax: z.number().int().nullable(),
  currency: z.string(),
  thumbnailUrl: z.string().nullable(),
});
export const productPage = z.object({ items: z.array(productSummary), nextCursor: z.string().nullable() });

export const productQuery = z.object({
  q: z.string().trim().max(120).optional(),
  categoryId: uuid.optional(),
  status: recordStatus.optional(),
  /** Exact barcode or SKU match (scanner lookup). */
  code: z.string().trim().max(48).optional(),
  cursor: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

export const createVariantRequest = z.object({
  sku,
  name: z.string().trim().max(120).nullable().default(null),
  price: minorAmount,
  barcodes: z.array(barcodeInput).max(10).default([]),
});

const productFields = z.object({
  name,
  description: z.string().trim().max(5000).nullable(),
  brand: z.string().trim().max(120).nullable(),
  categoryId: uuid.nullable(),
  kind: productKind,
  stockUnit,
  trackExpiry: z.boolean(),
  taxClass,
});

export const createProductRequest = productFields
  .partial({ description: true, brand: true, categoryId: true })
  .extend({
    kind: productKind.default('product'),
    stockUnit: stockUnit.default('piece'),
    trackExpiry: z.boolean().default(false),
    taxClass: taxClass.default('vat'),
    variants: z.array(createVariantRequest).min(1).max(100),
  })
  .refine((p) => new Set(p.variants.map((v) => v.sku)).size === p.variants.length, {
    message: 'Each variant needs its own SKU.',
    path: ['variants'],
  });

export const updateProductRequest = productFields
  .extend({ status: recordStatus })
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'Nothing to change');

export const updateVariantRequest = z
  .object({ sku, name: z.string().trim().max(120).nullable(), price: minorAmount, status: recordStatus })
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'Nothing to change');

/** Omit `code` to generate an in-store EAN-13. */
export const addBarcodeRequest = z.union([barcodeInput, z.object({ generate: z.literal(true) })]);

export const setBranchPriceRequest = z.object({
  branchId: uuid,
  /** Null removes the branch price, so the variant's own price applies. */
  price: minorAmount.nullable(),
});

/** Image uploads: the body is the image itself, one of these types, at most this size. */
export const PRODUCT_IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp'] as const;
export const PRODUCT_IMAGE_MAX_BYTES = 5 * 1024 * 1024;
export const PRODUCT_IMAGES_MAX = 10;

export type Category = z.infer<typeof category>;
export type Product = z.infer<typeof product>;
export type ProductSummary = z.infer<typeof productSummary>;
export type Variant = z.infer<typeof variant>;
export type Barcode = z.infer<typeof barcode>;
export type ProductImage = z.infer<typeof productImage>;
export type CreateProductRequest = z.input<typeof createProductRequest>;
