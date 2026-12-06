import {
  Controller,
  Get,
  Header,
  HttpCode,
  Inject,
  Injectable,
  Param,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import {
  createAdjustmentRequest,
  createCustomerRequest,
  createListingRequest,
  createProductRequest,
  createSupplierRequest,
  type Feature,
  IMPORT_COLUMNS,
  IMPORT_MAX_BYTES,
  IMPORT_MAX_ROWS,
  importKind,
  type ImportKind,
  importQuery,
  type ImportResult,
  importTemplate,
  isValidBarcode,
  type Permission,
  parseStockUnit,
  sku as skuSchema,
  SPECIES_GROUPS,
  STOCK_UNITS,
} from '@abos/contracts';
import type { Tx } from '@abos/database';
import { sql } from 'drizzle-orm';
import type { z } from 'zod';
import { ProductsService } from '../catalog/products.js';
import { AppError } from '../common/errors.js';
import type { AppRequest } from '../common/request.js';
import { type TenantCtx, TenantScope } from '../common/tenant-scope.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { AccountsService } from '../crm/accounts.js';
import { hasFeature } from '../crm/common.js';
import { CustomersService } from '../crm/customers.js';
import { LoyaltyService } from '../crm/loyalty.js';
import { AdjustmentsService } from '../inventory/adjustments.js';
import { ListingsService } from '../livestock/listings.js';
import { SuppliersService } from '../procurement/suppliers.js';
import { excelSerialDate, readSheet, SpreadsheetError } from './spreadsheet.js';

const ACCESS: Record<ImportKind, { permission: Permission; feature: Feature }> = {
  products: { permission: 'catalog.manage', feature: 'inventory' },
  opening_stock: { permission: 'inventory.adjust', feature: 'inventory' },
  suppliers: { permission: 'suppliers.manage', feature: 'procurement' },
  supplier_prices: { permission: 'suppliers.manage', feature: 'procurement' },
  customers: { permission: 'customers.manage', feature: 'crm' },
  species_listings: { permission: 'livestock.manage', feature: 'livestock.basic' },
};
const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const MAX_ERRORS = 200;

type Row = { row: number; get: (column: string) => string };
type RowError = ImportResult['errors'][number];

/** Thrown to roll back a preview (or a failed apply) while keeping its result. */
class Rollback extends Error {
  constructor(readonly result: ImportResult) {
    super('rollback');
  }
}

const norm = (h: string) =>
  h
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, '_');

/** "1,234.50" → 123450 (2-decimal currencies); null if not a non-negative amount. */
function money(text: string): number | null {
  const t = text.replace(/,/g, '').trim();
  if (!/^\d+(\.\d+)?$/.test(t)) return null;
  const v = Number(t) * 100;
  const r = Math.round(v);
  return Math.abs(v - r) < 1e-6 && r <= 1_000_000_000_00 ? r : null;
}
/** A quantity with at most 3 decimal places; null if not one. */
function quantity(text: string, allowZero = false): number | null {
  const t = text.replace(/,/g, '').trim();
  if (!/^\d+(\.\d+)?$/.test(t)) return null;
  const v = Number(t);
  const m = Math.round(v * 1000);
  if (Math.abs(v * 1000 - m) > 1e-6 || (!allowZero && m === 0) || v > 1_000_000_000) return null;
  return m / 1000;
}
function yesNo(text: string): boolean | null {
  const t = text.trim().toLowerCase();
  if (t === '' || ['no', 'n', 'false', '0'].includes(t)) return t === '' ? null : false;
  if (['yes', 'y', 'true', '1'].includes(t)) return true;
  return null;
}
function isoDate(text: string): string | null {
  const t = text.trim();
  const serial = excelSerialDate(t);
  const d = serial ?? (/^\d{4}-\d{2}-\d{2}$/.test(t) ? t : null);
  if (!d) return null;
  const parsed = new Date(`${d}T00:00:00Z`);
  return Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== d ? null : d;
}
function barcodeKind(code: string): 'ean13' | 'upc_a' | 'code128' {
  return /^\d{13}$/.test(code) ? 'ean13' : /^\d{12}$/.test(code) ? 'upc_a' : 'code128';
}

/**
 * Spreadsheet import for onboarding (spec gap 8): products, opening stock, suppliers, supplier
 * prices, customers and species listings from CSV or XLSX. Every row is checked first; if any fails, nothing is written and the
 * errors are returned with their row numbers. A preview runs the same writes and rolls them back,
 * so it checks exactly what applying would. Applying writes everything in one transaction.
 */
@Injectable()
export class ImportsService {
  constructor(
    @Inject(TenantScope) private readonly scope: TenantScope,
    @Inject(ProductsService) private readonly products: ProductsService,
    @Inject(AdjustmentsService) private readonly adjustments: AdjustmentsService,
    @Inject(SuppliersService) private readonly suppliers: SuppliersService,
    @Inject(CustomersService) private readonly customers: CustomersService,
    @Inject(LoyaltyService) private readonly loyalty: LoyaltyService,
    @Inject(AccountsService) private readonly accounts: AccountsService,
    @Inject(ListingsService) private readonly listings: ListingsService,
  ) {}

  async run(
    req: AppRequest,
    kind: ImportKind,
    mode: 'preview' | 'apply',
    body: unknown,
  ): Promise<ImportResult> {
    const declared = String(req.headers['content-type'] ?? '')
      .split(';')[0]!
      .trim();
    if (!Buffer.isBuffer(body) || body.length === 0 || body.length > IMPORT_MAX_BYTES)
      throw new AppError('file_invalid', 'Upload a CSV or XLSX file of at most 2 MB.');
    const isZip = body.length > 4 && body[0] === 0x50 && body[1] === 0x4b;
    if ((declared === XLSX) !== isZip)
      throw new AppError('file_invalid', 'The file type does not match its contents.');
    let sheet: string[][];
    try {
      sheet = readSheet(body, isZip ? 'xlsx' : 'csv');
    } catch (e) {
      if (e instanceof SpreadsheetError) throw new AppError('file_invalid', e.message);
      throw e;
    }
    const { rows, errors } = this.rowsOf(kind, sheet);
    const access = ACCESS[kind];
    try {
      return await this.scope.run(
        req,
        access.permission,
        async (tx, ctx) => {
          const result: ImportResult = { kind, rows: rows.length, errors, applied: false, created: {} };
          if (errors.length === 0) await this.check(tx, ctx, kind, rows, result);
          if (result.errors.length > 0) throw new Rollback(result);
          await this.write(tx, ctx, kind, rows, result);
          if (result.errors.length > 0 || mode === 'preview') throw new Rollback(result);
          result.applied = true;
          return result;
        },
        { feature: access.feature },
      );
    } catch (e) {
      if (e instanceof Rollback) return e.result;
      throw e;
    }
  }

  template(kind: ImportKind): string {
    return importTemplate(kind);
  }

  /** Maps the header and drops blank rows; missing required columns are errors on row 1. */
  private rowsOf(kind: ImportKind, sheet: string[][]): { rows: Row[]; errors: RowError[] } {
    const header = (sheet[0] ?? []).map(norm);
    const errors: RowError[] = [];
    const index = new Map<string, number>();
    header.forEach((h, i) => {
      if (h && !index.has(h)) index.set(h, i);
    });
    for (const c of IMPORT_COLUMNS[kind])
      if (c.required && !index.has(c.name))
        errors.push({ row: 1, column: c.name, message: 'This column is missing from the header row.' });
    const rows: Row[] = [];
    sheet.slice(1).forEach((cells, i) => {
      if (cells.every((c) => c.trim() === '')) return;
      rows.push({ row: i + 2, get: (col) => (cells[index.get(col) ?? -1] ?? '').trim() });
    });
    if (rows.length === 0 && errors.length === 0)
      errors.push({ row: 1, column: null, message: 'The file has no data rows.' });
    if (rows.length > IMPORT_MAX_ROWS)
      errors.push({ row: 1, column: null, message: `At most ${IMPORT_MAX_ROWS} rows per file.` });
    return { rows, errors };
  }

  /** Row checks that need the database; adds to result.errors. Writes nothing. */
  private async check(tx: Tx, ctx: TenantCtx, kind: ImportKind, rows: Row[], result: ImportResult) {
    const err = (row: number, column: string | null, message: string) => {
      if (result.errors.length < MAX_ERRORS) result.errors.push({ row, column, message });
    };
    const required = (r: Row, col: string) => {
      if (r.get(col) === '') {
        err(r.row, col, 'Required.');
        return false;
      }
      return true;
    };

    if (kind === 'products') {
      const cats = await tx.execute<{ id: string; name: string }>(sql`
        select id, name from product_categories where tenant_id = ${ctx.tenantId}::uuid and status = 'active'`);
      const catByName = new Map(cats.map((c) => [c.name.toLowerCase(), c.id]));
      const skus = new Set<string>();
      const codes = new Set<string>();
      for (const r of rows) {
        required(r, 'product_name');
        if (required(r, 'sku')) {
          const s = skuSchema.safeParse(r.get('sku'));
          if (!s.success) err(r.row, 'sku', 'Use up to 40 letters, digits or . _ - /');
          else if (skus.has(s.data)) err(r.row, 'sku', 'This SKU appears twice in the file.');
          else skus.add(s.data);
        }
        if (required(r, 'price') && money(r.get('price')) === null)
          err(r.row, 'price', 'Not an amount, e.g. 185.00');
        const cat = r.get('category');
        if (cat && !catByName.has(cat.toLowerCase())) err(r.row, 'category', `No category named "${cat}".`);
        const unit = r.get('stock_unit');
        if (unit && parseStockUnit(unit) === null)
          err(
            r.row,
            'stock_unit',
            `"${unit}" is not a known unit. Use one of: ${STOCK_UNITS.join(', ')} (pcs, ea and plurals also work).`,
          );
        if (r.get('track_expiry') && yesNo(r.get('track_expiry')) === null)
          err(r.row, 'track_expiry', 'Use yes or no.');
        const tax = r.get('tax_class').toLowerCase();
        if (tax && !['vat', 'vat_exempt', 'zero_rated'].includes(tax))
          err(r.row, 'tax_class', 'Use vat, vat_exempt or zero_rated.');
        const bc = r.get('barcode');
        if (bc) {
          if (!isValidBarcode(barcodeKind(bc), bc)) err(r.row, 'barcode', 'Not a valid barcode.');
          else if (codes.has(bc)) err(r.row, 'barcode', 'This barcode appears twice in the file.');
          codes.add(bc);
        }
      }
      if (skus.size > 0) {
        const taken = await tx.execute<{ sku: string }>(sql`
          select sku from product_variants where tenant_id = ${ctx.tenantId}::uuid
            and sku in (${sql.join(
              [...skus].map((s) => sql`${s}`),
              sql`, `,
            )})`);
        const takenSet = new Set(taken.map((t) => t.sku));
        for (const r of rows)
          if (takenSet.has(r.get('sku').toUpperCase()))
            err(r.row, 'sku', 'A product with this SKU already exists.');
      }
      if (codes.size > 0) {
        const taken = await tx.execute<{ code: string }>(sql`
          select code from product_barcodes where tenant_id = ${ctx.tenantId}::uuid
            and code in (${sql.join(
              [...codes].map((c) => sql`${c}`),
              sql`, `,
            )})`);
        const takenSet = new Set(taken.map((t) => t.code));
        for (const r of rows)
          if (takenSet.has(r.get('barcode')))
            err(r.row, 'barcode', 'This barcode is already on another product.');
      }
      result.created = {
        products: new Set(rows.map((r) => r.get('product_name'))).size,
        variants: rows.length,
      };
      return;
    }

    if (kind === 'opening_stock') {
      const variants = await this.variantsBySku(tx, ctx);
      const warehouses = await tx.execute<{ id: string; code: string }>(sql`
        select id, code from warehouses where tenant_id = ${ctx.tenantId}::uuid and status = 'active'`);
      const whByCode = new Map(warehouses.map((w) => [w.code, w.id]));
      for (const r of rows) {
        const v = required(r, 'sku') ? variants.get(r.get('sku').toUpperCase()) : undefined;
        if (r.get('sku') && !v) err(r.row, 'sku', 'No product with this SKU.');
        if (v && v.kind !== 'product') err(r.row, 'sku', 'Services do not hold stock.');
        if (required(r, 'warehouse_code') && !whByCode.has(r.get('warehouse_code').toUpperCase()))
          err(r.row, 'warehouse_code', 'No active warehouse with this code.');
        if (required(r, 'quantity') && quantity(r.get('quantity')) === null)
          err(r.row, 'quantity', 'A positive number with at most 3 decimal places.');
        if (required(r, 'unit_cost') && money(r.get('unit_cost')) === null)
          err(r.row, 'unit_cost', 'Not an amount.');
        const lot = r.get('lot_code');
        const exp = r.get('expiry_date');
        if (v?.trackExpiry) {
          if (!lot) err(r.row, 'lot_code', 'This product tracks expiry: give its lot code.');
          if (!exp) err(r.row, 'expiry_date', 'This product tracks expiry: give the expiry date.');
        } else if (v && (lot || exp)) {
          err(r.row, 'lot_code', 'This product does not track lots or expiry.');
        }
        if (exp && isoDate(exp) === null) err(r.row, 'expiry_date', 'Use YYYY-MM-DD.');
        if (lot && (lot.length > 40 || !/^[\x20-\x7E]+$/.test(lot)))
          err(r.row, 'lot_code', 'Up to 40 plain characters.');
      }
      result.created = {
        adjustments: new Set(rows.map((r) => r.get('warehouse_code').toUpperCase())).size,
        lines: rows.length,
      };
      return;
    }

    if (kind === 'suppliers') {
      const seen = new Set<string>();
      for (const r of rows) {
        const parsed = createSupplierRequest.safeParse(this.supplierInput(r));
        if (!parsed.success) {
          for (const issue of parsed.error.issues) {
            const field = String(issue.path[0] ?? '');
            err(r.row, SUPPLIER_COLUMNS[field] ?? null, issue.message);
          }
          continue;
        }
        if (seen.has(parsed.data.code)) err(r.row, 'code', 'This code appears twice in the file.');
        seen.add(parsed.data.code);
      }
      if (seen.size > 0) {
        const taken = await tx.execute<{ code: string }>(sql`
          select code from suppliers where tenant_id = ${ctx.tenantId}::uuid
            and code in (${sql.join(
              [...seen].map((c) => sql`${c}`),
              sql`, `,
            )})`);
        const takenSet = new Set(taken.map((t) => t.code));
        for (const r of rows)
          if (takenSet.has(r.get('code').toUpperCase()))
            err(r.row, 'code', 'A supplier with this code already exists.');
      }
      result.created = { suppliers: rows.length };
      return;
    }

    if (kind === 'customers') {
      const perms = await this.scope.permissions(tx);
      const wholesale = await hasFeature(tx, 'wholesale');
      const emails = new Set<string>();
      for (const r of rows) {
        const parsed = createCustomerRequest.safeParse(this.customerInput(r));
        if (!parsed.success) {
          for (const issue of parsed.error.issues) {
            const field = issue.path.map(String).join('.');
            err(r.row, CUSTOMER_COLUMNS[field] ?? null, issue.message);
          }
        } else if (parsed.data.email) {
          if (emails.has(parsed.data.email)) err(r.row, 'email', 'This email appears twice in the file.');
          emails.add(parsed.data.email);
        }
        const kindText = r.get('kind').toLowerCase();
        if (kindText && !['individual', 'business'].includes(kindText))
          err(r.row, 'kind', 'Use individual or business.');
        if (r.get('marketing_opt_in') && yesNo(r.get('marketing_opt_in')) === null)
          err(r.row, 'marketing_opt_in', 'Use yes or no.');
        const points = r.get('opening_points');
        if (points) {
          if (!/^\d{1,9}$/.test(points) || Number(points) === 0)
            err(r.row, 'opening_points', 'A whole number of points above zero.');
          else if (!perms.has('loyalty.manage'))
            err(r.row, 'opening_points', 'Needs the loyalty.manage permission.');
        }
        const terms = r.get('payment_terms_days');
        if (terms && !(/^\d+$/.test(terms) && Number(terms) <= 365))
          err(r.row, 'payment_terms_days', 'Whole days, 0 to 365.');
        for (const col of ['credit_limit', 'opening_balance'] as const) {
          const v = r.get(col);
          if (!v) continue;
          if (money(v) === null) err(r.row, col, 'Not an amount.');
          else if (!perms.has('customers.credit') || !wholesale)
            err(r.row, col, 'Needs the customers.credit permission and the wholesale feature.');
        }
        if (terms && !r.get('credit_limit'))
          err(r.row, 'payment_terms_days', 'Give a credit limit with terms.');
        if (r.get('opening_balance') && money(r.get('opening_balance')) === 0)
          err(r.row, 'opening_balance', 'Leave it blank when nothing is owed.');
      }
      if (emails.size > 0) {
        const taken = await tx.execute<{ email: string }>(sql`
          select email from customers where tenant_id = ${ctx.tenantId}::uuid
            and email in (${sql.join(
              [...emails].map((e) => sql`${e}`),
              sql`, `,
            )})`);
        const takenSet = new Set(taken.map((t) => t.email));
        for (const r of rows)
          if (takenSet.has(r.get('email').toLowerCase()))
            err(r.row, 'email', 'A customer with this email already exists.');
      }
      result.created = { customers: rows.length };
      return;
    }

    if (kind === 'species_listings') {
      const species = await this.publishedSpeciesByName(tx);
      const codes = new Set<string>();
      let linked = 0;
      for (const r of rows) {
        const input = this.listingInput(r, species);
        if (input.speciesId) linked += 1;
        // Columns with a fixed vocabulary get a plain message here; the schema checks the rest.
        const plain = new Set<string>();
        const groupText = r.get('group');
        if (groupText && listingGroup(groupText) === null) {
          err(r.row, 'group', 'Not a species group; see the column description.');
          plain.add('group');
        } else if (!groupText && !input.speciesId) {
          err(
            r.row,
            'group',
            r.get('scientific_name')
              ? 'Not a published species: give its group.'
              : 'Required unless the scientific name is a published species.',
          );
          plain.add('group');
        }
        if (r.get('individual_tracking') && yesNo(r.get('individual_tracking')) === null) {
          err(r.row, 'individual_tracking', 'Use yes or no.');
          plain.add('individual_tracking');
        }
        if (r.get('price') && money(r.get('price')) === null) {
          err(r.row, 'price', 'Not an amount, e.g. 45.00');
          plain.add('price');
        }
        const tax = r.get('tax_class').toLowerCase();
        if (tax && !['vat', 'vat_exempt', 'zero_rated'].includes(tax)) {
          err(r.row, 'tax_class', 'Use vat, vat_exempt or zero_rated.');
          plain.add('tax_class');
        }
        const code = skuSchema.safeParse(r.get('code'));
        if (code.success) {
          if (codes.has(code.data)) err(r.row, 'code', 'This code appears twice in the file.');
          codes.add(code.data);
        }
        const parsed = createListingRequest.safeParse(input);
        if (!parsed.success)
          for (const issue of parsed.error.issues) {
            const column = LISTING_COLUMNS[String(issue.path[0] ?? '')] ?? null;
            if (column && plain.has(column)) continue;
            err(r.row, column, column && r.get(column) === '' ? 'Required.' : issue.message);
          }
      }
      if (codes.size > 0) {
        const taken = await tx.execute<{ code: string }>(sql`
          select code from species_listings where tenant_id = ${ctx.tenantId}::uuid
            and code in (${sql.join(
              [...codes].map((c) => sql`${c}`),
              sql`, `,
            )})`);
        const takenSet = new Set(taken.map((t) => t.code));
        for (const r of rows)
          if (takenSet.has(r.get('code').toUpperCase()))
            err(r.row, 'code', 'A listing with this code already exists.');
      }
      result.created = { listings: rows.length, linked_to_published_species: linked };
      return;
    }

    // supplier_prices
    const variants = await this.variantsBySku(tx, ctx);
    const sups = await tx.execute<{ id: string; code: string }>(sql`
      select id, code from suppliers where tenant_id = ${ctx.tenantId}::uuid and status = 'active'`);
    const supByCode = new Map(sups.map((s) => [s.code, s.id]));
    const pairs = new Set<string>();
    const preferred = new Set<string>();
    for (const r of rows) {
      const sc = r.get('supplier_code').toUpperCase();
      const sk = r.get('sku').toUpperCase();
      if (required(r, 'supplier_code') && !supByCode.has(sc))
        err(r.row, 'supplier_code', 'No active supplier with this code.');
      const v = required(r, 'sku') ? variants.get(sk) : undefined;
      if (r.get('sku') && !v) err(r.row, 'sku', 'No product with this SKU.');
      if (required(r, 'unit_cost') && money(r.get('unit_cost')) === null)
        err(r.row, 'unit_cost', 'Not an amount.');
      const moq = r.get('min_order_quantity');
      if (moq && quantity(moq) === null) err(r.row, 'min_order_quantity', 'A positive number.');
      const lead = r.get('lead_time_days');
      if (lead && !(/^\d+$/.test(lead) && Number(lead) <= 365))
        err(r.row, 'lead_time_days', 'Whole days, 0 to 365.');
      const pref = r.get('preferred');
      if (pref && yesNo(pref) === null) err(r.row, 'preferred', 'Use yes or no.');
      if (r.get('supplier_sku').length > 60) err(r.row, 'supplier_sku', 'At most 60 characters.');
      const key = `${sc}|${sk}`;
      if (pairs.has(key)) err(r.row, 'sku', 'This supplier and SKU appear twice in the file.');
      pairs.add(key);
      if (yesNo(pref)) {
        if (preferred.has(sk)) err(r.row, 'preferred', 'Only one preferred supplier per SKU.');
        preferred.add(sk);
      }
    }
    result.created = { prices: rows.length };
  }

  private async write(tx: Tx, ctx: TenantCtx, kind: ImportKind, rows: Row[], result: ImportResult) {
    const attempt = async (row: number, fn: () => Promise<unknown>) => {
      try {
        await fn();
        return true;
      } catch (e) {
        if (e instanceof AppError) {
          result.errors.push({ row, column: null, message: e.message });
          return false;
        }
        throw e;
      }
    };

    if (kind === 'products') {
      const cats = await tx.execute<{ id: string; name: string }>(sql`
        select id, name from product_categories where tenant_id = ${ctx.tenantId}::uuid and status = 'active'`);
      const catByName = new Map(cats.map((c) => [c.name.toLowerCase(), c.id]));
      const groups = new Map<string, Row[]>();
      for (const r of rows)
        groups.set(r.get('product_name'), [...(groups.get(r.get('product_name')) ?? []), r]);
      for (const [name, group] of groups) {
        const first = group[0]!;
        const input = createProductRequest.safeParse({
          name,
          brand: first.get('brand') || null,
          categoryId: first.get('category')
            ? (catByName.get(first.get('category').toLowerCase()) ?? null)
            : null,
          stockUnit: parseStockUnit(first.get('stock_unit')) ?? 'piece',
          trackExpiry: yesNo(first.get('track_expiry')) ?? false,
          taxClass: first.get('tax_class').toLowerCase() || 'vat',
          variants: group.map((r) => ({
            sku: r.get('sku'),
            name: r.get('variant_name') || null,
            price: money(r.get('price')),
            barcodes: r.get('barcode')
              ? [{ code: r.get('barcode'), kind: barcodeKind(r.get('barcode')) }]
              : [],
          })),
        });
        if (!input.success) {
          result.errors.push({
            row: first.row,
            column: null,
            message: input.error.issues[0]?.message ?? 'Invalid',
          });
          return;
        }
        if (!(await attempt(first.row, () => this.products.createIn(tx, ctx, input.data)))) return;
      }
      return;
    }

    if (kind === 'opening_stock') {
      const variants = await this.variantsBySku(tx, ctx);
      const warehouses = await tx.execute<{ id: string; code: string }>(sql`
        select id, code from warehouses where tenant_id = ${ctx.tenantId}::uuid and status = 'active'`);
      const whByCode = new Map(warehouses.map((w) => [w.code, w.id]));
      const groups = new Map<string, Row[]>();
      for (const r of rows) {
        const wh = whByCode.get(r.get('warehouse_code').toUpperCase())!;
        groups.set(wh, [...(groups.get(wh) ?? []), r]);
      }
      for (const [warehouseId, group] of groups) {
        for (let i = 0; i < group.length; i += 500) {
          const chunk = group.slice(i, i + 500);
          const input = createAdjustmentRequest.parse({
            warehouseId,
            reason: 'opening',
            note: 'Spreadsheet import',
            lines: chunk.map((r) => {
              const v = variants.get(r.get('sku').toUpperCase())!;
              return {
                variantId: v.id,
                quantity: quantity(r.get('quantity')),
                unitCost: money(r.get('unit_cost')),
                lot: v.trackExpiry
                  ? { code: r.get('lot_code'), expiryDate: isoDate(r.get('expiry_date')) }
                  : undefined,
              };
            }),
          });
          if (!(await attempt(chunk[0]!.row, () => this.adjustments.post(tx, ctx, input)))) return;
        }
      }
      return;
    }

    if (kind === 'suppliers') {
      for (const r of rows) {
        const input = createSupplierRequest.parse(this.supplierInput(r));
        if (!(await attempt(r.row, () => this.suppliers.createIn(tx, ctx, input)))) return;
      }
      return;
    }

    if (kind === 'customers') {
      for (const r of rows) {
        const input = createCustomerRequest.parse(this.customerInput(r));
        const ok = await attempt(r.row, async () => {
          const id = await this.customers.createIn(tx, ctx, input);
          const limit = r.get('credit_limit');
          if (limit) {
            const terms = r.get('payment_terms_days');
            await tx.execute(sql`
              update customers set credit_limit = ${money(limit)}, payment_terms_days = ${terms ? Number(terms) : 0}
              where tenant_id = ${ctx.tenantId}::uuid and id = ${id}::uuid`);
          }
          const points = r.get('opening_points');
          if (points)
            await this.loyalty.adjustIn(tx, ctx, id, 'opening', Number(points), 'Opening points (import)');
          const balance = r.get('opening_balance');
          if (balance)
            await this.accounts.adjustIn(tx, ctx, id, {
              kind: 'opening',
              amount: money(balance)!,
              reason: 'Opening balance (import)',
              dueDate: null,
              appliesToEntryId: null,
            });
        });
        if (!ok) return;
      }
      return;
    }

    if (kind === 'species_listings') {
      const species = await this.publishedSpeciesByName(tx);
      for (const r of rows) {
        const input = createListingRequest.parse(this.listingInput(r, species));
        if (!(await attempt(r.row, () => this.listings.createIn(tx, ctx, input)))) return;
      }
      return;
    }

    const variants = await this.variantsBySku(tx, ctx);
    const sups = await tx.execute<{ id: string; code: string }>(sql`
      select id, code from suppliers where tenant_id = ${ctx.tenantId}::uuid and status = 'active'`);
    const supByCode = new Map(sups.map((s) => [s.code, s.id]));
    for (const r of rows) {
      const supplierId = supByCode.get(r.get('supplier_code').toUpperCase())!;
      const v = variants.get(r.get('sku').toUpperCase())!;
      const ok = await attempt(r.row, () =>
        this.suppliers.upsertProduct(tx, ctx, supplierId, {
          variantId: v.id,
          supplierSku: r.get('supplier_sku') || null,
          unitCost: money(r.get('unit_cost'))!,
          minOrderQuantity: r.get('min_order_quantity') ? quantity(r.get('min_order_quantity')) : null,
          leadTimeDays: r.get('lead_time_days') ? Number(r.get('lead_time_days')) : null,
          preferred: yesNo(r.get('preferred')) ?? false,
        }),
      );
      if (!ok) return;
    }
  }

  private supplierInput(r: Row) {
    const terms = r.get('payment_terms_days');
    const lead = r.get('lead_time_days');
    return {
      code: r.get('code'),
      name: r.get('name'),
      contactName: r.get('contact_name') || null,
      email: r.get('email') || null,
      phone: r.get('phone') || null,
      address: r.get('address') || null,
      taxId: r.get('tax_id') || null,
      paymentTermsDays: terms === '' ? 0 : /^\d+$/.test(terms) ? Number(terms) : -1,
      leadTimeDays: lead === '' ? null : /^\d+$/.test(lead) ? Number(lead) : -1,
      notes: r.get('notes') || null,
    };
  }

  private customerInput(r: Row) {
    const address = r.get('address');
    return {
      name: r.get('name'),
      kind: r.get('kind').toLowerCase() || 'individual',
      contactName: r.get('contact_name') || null,
      email: r.get('email') || null,
      phone: r.get('phone') || null,
      tin: r.get('tin') || null,
      classification: r.get('classification').toLowerCase() || 'retail',
      marketingOptIn: yesNo(r.get('marketing_opt_in')) ?? false,
      notes: r.get('notes') || null,
      address: address
        ? {
            line1: address,
            city: r.get('city') || null,
            province: r.get('province') || null,
            postalCode: r.get('postal_code') || null,
          }
        : null,
    };
  }

  /**
   * A row as a create-listing request. A scientific name that matches a published, unarchived species
   * (case ignored) links the listing to it; any other name stays the shop's own (D-8).
   */
  private listingInput(r: Row, species: Map<string, string>) {
    const scientific = r.get('scientific_name');
    const speciesId = scientific ? (species.get(scientific.toLowerCase()) ?? null) : null;
    const groupText = r.get('group');
    const price = r.get('price');
    const tracking = r.get('individual_tracking');
    return {
      code: r.get('code'),
      name: r.get('name'),
      speciesId,
      scientificName: speciesId ? null : scientific || null,
      group: groupText ? (listingGroup(groupText) ?? groupText) : undefined,
      sizeGrade: r.get('size_grade') || null,
      price: price === '' ? undefined : (money(price) ?? -1),
      taxClass: r.get('tax_class').toLowerCase() || 'vat',
      individualTracking: tracking === '' ? false : (yesNo(tracking) ?? 'invalid'),
      description: r.get('description') || null,
    };
  }

  /** Lower-cased published scientific name → species id (businesses never see drafts). */
  private async publishedSpeciesByName(tx: Tx): Promise<Map<string, string>> {
    const rows = await tx.execute<{ id: string; name: string }>(sql`
      select s.id, v.data->'fields'->>'scientificName' as name
      from species s
      join knowledge_versions v on v.entity_type = 'species' and v.entity_id = s.id and v.version = s.published_version
      where s.status <> 'archived'`);
    return new Map(rows.filter((r) => r.name).map((r) => [r.name.toLowerCase(), r.id]));
  }

  private async variantsBySku(tx: Tx, ctx: TenantCtx) {
    const rows = await tx.execute<{ id: string; sku: string; track_expiry: boolean; kind: string }>(sql`
      select v.id, v.sku, p.track_expiry, p.kind from product_variants v join products p on p.id = v.product_id
      where v.tenant_id = ${ctx.tenantId}::uuid and v.status = 'active'`);
    return new Map(rows.map((r) => [r.sku, { id: r.id, trackExpiry: r.track_expiry, kind: r.kind }]));
  }
}

const SUPPLIER_COLUMNS: Record<string, string> = {
  code: 'code',
  name: 'name',
  contactName: 'contact_name',
  email: 'email',
  phone: 'phone',
  address: 'address',
  taxId: 'tax_id',
  paymentTermsDays: 'payment_terms_days',
  leadTimeDays: 'lead_time_days',
  notes: 'notes',
};

/** A group key (freshwater_fish) or its label (Freshwater fish); null if neither. */
function listingGroup(text: string): keyof typeof SPECIES_GROUPS | null {
  const t = norm(text);
  for (const [key, label] of Object.entries(SPECIES_GROUPS))
    if (t === key || t === norm(label)) return key as keyof typeof SPECIES_GROUPS;
  return null;
}

const LISTING_COLUMNS: Record<string, string> = {
  code: 'code',
  name: 'name',
  scientificName: 'scientific_name',
  group: 'group',
  sizeGrade: 'size_grade',
  price: 'price',
  taxClass: 'tax_class',
  individualTracking: 'individual_tracking',
  description: 'description',
};

const CUSTOMER_COLUMNS: Record<string, string> = {
  name: 'name',
  kind: 'kind',
  contactName: 'contact_name',
  email: 'email',
  phone: 'phone',
  tin: 'tin',
  classification: 'classification',
  notes: 'notes',
  'address.line1': 'address',
  'address.city': 'city',
  'address.province': 'province',
  'address.postalCode': 'postal_code',
};

@Controller('imports')
export class ImportsController {
  constructor(@Inject(ImportsService) private readonly svc: ImportsService) {}

  @Get(':kind/template')
  @Header('Content-Type', 'text/csv; charset=utf-8')
  template(@Param('kind', new ZodPipe(importKind)) kind: ImportKind) {
    return this.svc.template(kind);
  }

  @Post(':kind')
  @HttpCode(200)
  run(
    @Param('kind', new ZodPipe(importKind)) kind: ImportKind,
    @Query(new ZodPipe(importQuery)) q: z.infer<typeof importQuery>,
    @Req() req: AppRequest,
  ) {
    return this.svc.run(req, kind, q.mode, req.body);
  }
}
