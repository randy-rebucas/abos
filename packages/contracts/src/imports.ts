import { z } from 'zod';

/**
 * Spreadsheet import for onboarding (spec gap 8): products, opening stock, suppliers, supplier
 * prices, customers and livestock species listings, from CSV or XLSX. The first row holds the column names below (any order, case and
 * spaces ignored). A preview checks every row and writes nothing; applying checks again and writes
 * all rows in one transaction, or none.
 */
export const IMPORT_KINDS = [
  'products',
  'opening_stock',
  'suppliers',
  'supplier_prices',
  'customers',
  'species_listings',
] as const;
export const importKind = z.enum(IMPORT_KINDS);
export type ImportKind = (typeof IMPORT_KINDS)[number];

export interface ImportColumn {
  name: string;
  required: boolean;
  description: string;
  example: string;
}

export const IMPORT_COLUMNS: Record<ImportKind, readonly ImportColumn[]> = {
  products: [
    {
      name: 'product_name',
      required: true,
      description: 'Rows with the same name become variants of one product',
      example: 'Tropical flakes',
    },
    { name: 'sku', required: true, description: 'Unique per business', example: 'FLK-50' },
    { name: 'variant_name', required: false, description: 'Size or option', example: '50 g' },
    { name: 'price', required: true, description: 'Selling price, e.g. 185.00', example: '185.00' },
    { name: 'category', required: false, description: 'An existing category name', example: 'Fish food' },
    { name: 'brand', required: false, description: '', example: 'ReefCo' },
    {
      name: 'stock_unit',
      required: false,
      description:
        'piece (default), pack, box, bottle, bag, can, jar, set, roll, kg, g, l, ml, m, cm; pcs, ea, ltr and plurals are also accepted',
      example: 'can',
    },
    { name: 'track_expiry', required: false, description: 'yes or no (default no)', example: 'yes' },
    {
      name: 'tax_class',
      required: false,
      description: 'vat (default), vat_exempt or zero_rated',
      example: 'vat',
    },
    {
      name: 'barcode',
      required: false,
      description: 'EAN-13, UPC-A or other code',
      example: '4006381333931',
    },
  ],
  opening_stock: [
    { name: 'sku', required: true, description: 'An existing SKU', example: 'FLK-50' },
    { name: 'warehouse_code', required: true, description: 'An existing warehouse code', example: 'MAIN' },
    { name: 'quantity', required: true, description: 'Up to 3 decimal places', example: '24' },
    { name: 'unit_cost', required: true, description: 'Cost per unit, e.g. 120.50', example: '120.50' },
    {
      name: 'lot_code',
      required: false,
      description: 'Required for products that track expiry',
      example: 'L2405',
    },
    {
      name: 'expiry_date',
      required: false,
      description: 'YYYY-MM-DD; required with a lot',
      example: '2027-06-30',
    },
  ],
  suppliers: [
    { name: 'code', required: true, description: 'Up to 20 letters, digits or hyphens', example: 'AQUA-PH' },
    { name: 'name', required: true, description: '', example: 'Aqua Supply PH' },
    { name: 'contact_name', required: false, description: '', example: 'Ana Cruz' },
    { name: 'email', required: false, description: '', example: 'orders@aquasupply.ph' },
    { name: 'phone', required: false, description: '', example: '+63 917 555 0100' },
    { name: 'address', required: false, description: '', example: 'Quezon City' },
    { name: 'tax_id', required: false, description: 'TIN', example: '123-456-789-000' },
    { name: 'payment_terms_days', required: false, description: 'Default 0', example: '30' },
    { name: 'lead_time_days', required: false, description: '', example: '7' },
    { name: 'notes', required: false, description: '', example: '' },
  ],
  supplier_prices: [
    { name: 'supplier_code', required: true, description: 'An existing supplier code', example: 'AQUA-PH' },
    { name: 'sku', required: true, description: 'An existing SKU', example: 'FLK-50' },
    { name: 'unit_cost', required: true, description: 'e.g. 120.50', example: '120.50' },
    { name: 'supplier_sku', required: false, description: "The supplier's own code", example: 'AS-1001' },
    { name: 'min_order_quantity', required: false, description: '', example: '12' },
    { name: 'lead_time_days', required: false, description: '', example: '5' },
    { name: 'preferred', required: false, description: 'yes or no', example: 'yes' },
  ],
  customers: [
    { name: 'name', required: true, description: 'Person or business name', example: 'Liza Ramos' },
    { name: 'kind', required: false, description: 'individual (default) or business', example: 'individual' },
    { name: 'email', required: false, description: 'Unique per business', example: 'liza@example.ph' },
    { name: 'phone', required: false, description: '', example: '+63 917 555 0142' },
    { name: 'tin', required: false, description: 'Format 123-456-789-00000', example: '' },
    {
      name: 'classification',
      required: false,
      description: 'retail (default), wholesale, vip, breeder, reseller or other',
      example: 'retail',
    },
    { name: 'contact_name', required: false, description: 'For businesses', example: '' },
    { name: 'address', required: false, description: 'Street and number', example: '12 Mabini St.' },
    { name: 'city', required: false, description: '', example: 'Quezon City' },
    { name: 'province', required: false, description: '', example: 'Metro Manila' },
    { name: 'postal_code', required: false, description: '', example: '1100' },
    {
      name: 'marketing_opt_in',
      required: false,
      description: 'yes only with the customer’s consent (default no)',
      example: 'no',
    },
    { name: 'notes', required: false, description: '', example: '' },
    {
      name: 'opening_points',
      required: false,
      description: 'Loyalty points carried over; needs loyalty.manage',
      example: '120',
    },
    {
      name: 'credit_limit',
      required: false,
      description: 'e.g. 20000.00; needs customers.credit and the wholesale feature',
      example: '',
    },
    {
      name: 'payment_terms_days',
      required: false,
      description: 'Default 0; with a credit limit',
      example: '',
    },
    {
      name: 'opening_balance',
      required: false,
      description: 'Amount owed carried over, e.g. 1500.00; needs customers.credit and the wholesale feature',
      example: '',
    },
  ],
  species_listings: [
    {
      name: 'code',
      required: true,
      description: 'Unique per business; up to 40 letters, digits or . _ - /',
      example: 'NEON-S',
    },
    { name: 'name', required: true, description: 'What customers see', example: 'Neon tetra, small' },
    {
      name: 'scientific_name',
      required: false,
      description:
        'Links the listing to the published species with this name; otherwise kept as the shop’s own name',
      example: 'Paracheirodon innesi',
    },
    {
      name: 'group',
      required: false,
      description:
        'Required unless the scientific name is a published species: freshwater_fish, brackish_fish, marine_fish, shrimp, snail, crab, other_invertebrate, aquatic_plant, coral or other',
      example: 'freshwater_fish',
    },
    { name: 'size_grade', required: false, description: 'e.g. small, 2–3 cm', example: '2–3 cm' },
    {
      name: 'price',
      required: true,
      description: 'Shelf price per head, VAT included, e.g. 45.00',
      example: '45.00',
    },
    {
      name: 'tax_class',
      required: false,
      description: 'vat (default), vat_exempt or zero_rated',
      example: 'vat',
    },
    {
      name: 'individual_tracking',
      required: false,
      description: 'yes for animals sold one by one with their own record (default no)',
      example: 'no',
    },
    { name: 'description', required: false, description: 'Up to 1000 characters', example: '' },
  ],
};

export const IMPORT_TYPES = [
  'text/csv',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
] as const;
export const IMPORT_MAX_BYTES = 2 * 1024 * 1024;
export const IMPORT_MAX_ROWS = 5000;

/** preview checks every row and writes nothing; apply writes all rows or none. */
export const importQuery = z.object({ mode: z.enum(['preview', 'apply']).default('preview') });

export const importResult = z.object({
  kind: importKind,
  /** Data rows read (header excluded). */
  rows: z.number().int(),
  /** Spreadsheet row numbers, counting the header as row 1. */
  errors: z.array(z.object({ row: z.number().int(), column: z.string().nullable(), message: z.string() })),
  applied: z.boolean(),
  /** What was (or would be) created, e.g. { products: 3, variants: 5 }. */
  created: z.record(z.string(), z.number().int()),
});
export type ImportResult = z.infer<typeof importResult>;

/** CSV text of a template with the header and one example row. */
export function importTemplate(kind: ImportKind): string {
  const cols = IMPORT_COLUMNS[kind];
  const esc = (v: string) => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
  return `${cols.map((c) => c.name).join(',')}\n${cols.map((c) => esc(c.example)).join(',')}\n`;
}
