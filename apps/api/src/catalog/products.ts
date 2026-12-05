import { randomInt } from 'node:crypto';
import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Inject,
  Injectable,
  Param,
  Patch,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import {
  addBarcodeRequest,
  type Barcode,
  createProductRequest,
  createVariantRequest,
  internalEan13,
  type Product,
  PRODUCT_IMAGE_MAX_BYTES,
  PRODUCT_IMAGE_TYPES,
  PRODUCT_IMAGES_MAX,
  type ProductSummary,
  productQuery,
  setBranchPriceRequest,
  updateProductRequest,
  updateVariantRequest,
  uuid,
} from '@abos/contracts';
import {
  appendAudit,
  branches,
  productBarcodes,
  productImages,
  products,
  productVariants,
  tenants,
  type Tx,
  variantBranchPrices,
} from '@abos/database';
import { and, asc, count, eq, inArray } from 'drizzle-orm';
import { sql } from 'drizzle-orm';
import type { z } from 'zod';
import { AppError } from '../common/errors.js';
import type { AppRequest } from '../common/request.js';
import { StorageService } from '../common/storage.js';
import { type TenantCtx, TenantScope } from '../common/tenant-scope.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { assertCategory } from './categories.js';

const INVENTORY = { feature: 'inventory' } as const;

type CreateVariant = z.infer<typeof createVariantRequest>;

/** Detects the image type from its first bytes; the Content-Type header alone is not trusted. */
export function sniffImage(buf: Buffer): (typeof PRODUCT_IMAGE_TYPES)[number] | null {
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (
    buf.length >= 8 &&
    buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
  )
    return 'image/png';
  if (buf.length >= 12 && buf.toString('latin1', 0, 4) === 'RIFF' && buf.toString('latin1', 8, 12) === 'WEBP')
    return 'image/webp';
  return null;
}

function encodeCursor(name: string, id: string) {
  return Buffer.from(JSON.stringify([name, id])).toString('base64url');
}
function decodeCursor(cursor: string): [string, string] {
  try {
    const v = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as unknown;
    if (Array.isArray(v) && typeof v[0] === 'string' && uuid.safeParse(v[1]).success)
      return [v[0], v[1] as string];
  } catch {
    // fall through
  }
  throw new AppError('validation_failed', 'Invalid cursor.');
}

/**
 * The product catalog (spec §3.2): products, their sellable variants (each with one SKU and a
 * price in the tenant's base currency), barcodes, per-branch prices and images. Stock quantities
 * are not here; they come with the inventory ledger in Milestone 3. Products and variants are
 * archived, never deleted, because sales and stock movements will reference them.
 */
@Injectable()
export class ProductsService {
  constructor(
    @Inject(TenantScope) private readonly scope: TenantScope,
    @Inject(StorageService) private readonly storage: StorageService,
  ) {}

  list(req: AppRequest, query: z.infer<typeof productQuery>) {
    const after = query.cursor ? decodeCursor(query.cursor) : null;
    return this.scope.run(
      req,
      null,
      async (tx, ctx) => {
        const like = query.q ? `%${query.q.replace(/[\\%_]/g, (c) => `\\${c}`)}%` : null;
        const conds = [
          sql`p.tenant_id = ${ctx.tenantId}::uuid`,
          query.status ? sql`p.status = ${query.status}` : null,
          query.categoryId ? sql`p.category_id = ${query.categoryId}::uuid` : null,
          like
            ? sql`(p.name ilike ${like} or p.brand ilike ${like} or exists (
                select 1 from product_variants v where v.product_id = p.id and v.sku ilike ${like}))`
            : null,
          query.code
            ? sql`exists (
                select 1 from product_variants v
                left join product_barcodes b on b.variant_id = v.id
                where v.product_id = p.id and v.tenant_id = p.tenant_id
                  and (v.sku = ${query.code.toUpperCase()} or b.code = ${query.code}))`
            : null,
          after ? sql`(p.name, p.id) > (${after[0]}, ${after[1]}::uuid)` : null,
        ].filter((c) => c !== null);
        const rows = await tx.execute<{
          id: string;
          name: string;
          brand: string | null;
          category_id: string | null;
          kind: ProductSummary['kind'];
          status: ProductSummary['status'];
          variant_count: string;
          skus: string[] | null;
          price_min: string | null;
          price_max: string | null;
          image_key: string | null;
        }>(sql`
          select p.id, p.name, p.brand, p.category_id, p.kind, p.status,
                 (select count(*) from product_variants v where v.product_id = p.id) as variant_count,
                 (select array_agg(v.sku order by v.sku) from product_variants v where v.product_id = p.id) as skus,
                 (select min(v.price) from product_variants v where v.product_id = p.id and v.status = 'active') as price_min,
                 (select max(v.price) from product_variants v where v.product_id = p.id and v.status = 'active') as price_max,
                 (select i.storage_key from product_images i where i.product_id = p.id order by i.sort_order, i.id limit 1) as image_key
          from products p
          where ${sql.join(conds, sql` and `)}
          order by p.name, p.id
          limit ${query.limit + 1}`);
        const currency = await this.currency(tx, ctx);
        const page = rows.slice(0, query.limit);
        const items: ProductSummary[] = await Promise.all(
          page.map(async (r) => ({
            id: r.id,
            name: r.name,
            brand: r.brand,
            categoryId: r.category_id,
            kind: r.kind,
            status: r.status,
            variantCount: Number(r.variant_count),
            skus: r.skus ?? [],
            priceMin: r.price_min === null ? null : Number(r.price_min),
            priceMax: r.price_max === null ? null : Number(r.price_max),
            currency,
            thumbnailUrl: r.image_key ? await this.storage.signedUrl(r.image_key) : null,
          })),
        );
        const last = page.at(-1);
        return {
          items,
          nextCursor: rows.length > query.limit && last ? encodeCursor(last.name, last.id) : null,
        };
      },
      INVENTORY,
    );
  }

  get(req: AppRequest, id: string): Promise<Product> {
    return this.scope.run(req, null, (tx, ctx) => this.load(tx, ctx, id), INVENTORY);
  }

  create(req: AppRequest, input: z.infer<typeof createProductRequest>): Promise<Product> {
    return this.scope.run(req, 'catalog.manage', (tx, ctx) => this.createIn(tx, ctx, input), INVENTORY);
  }

  /** Creates a product inside the caller's transaction (also used by the spreadsheet import). */
  async createIn(tx: Tx, ctx: TenantCtx, input: z.infer<typeof createProductRequest>): Promise<Product> {
    if (input.categoryId) await assertCategory(tx, ctx, input.categoryId);
    const { variants, ...fields } = input;
    const rows = await tx
      .insert(products)
      .values({ ...fields, tenantId: ctx.tenantId })
      .returning({ id: products.id });
    const id = rows[0]!.id;
    const currency = await this.currency(tx, ctx);
    for (const v of variants) await this.insertVariant(tx, ctx, id, currency, v);
    await appendAudit(tx, {
      tenantId: ctx.tenantId,
      actorUserId: ctx.userId,
      action: 'product.created',
      entityType: 'product',
      entityId: id,
      metadata: { name: input.name, skus: variants.map((v) => v.sku) },
      ip: ctx.ip,
    });
    return this.load(tx, ctx, id);
  }

  update(req: AppRequest, id: string, input: z.infer<typeof updateProductRequest>): Promise<Product> {
    return this.scope.run(
      req,
      'catalog.manage',
      async (tx, ctx) => {
        if (input.categoryId) await assertCategory(tx, ctx, input.categoryId);
        const rows = await tx
          .update(products)
          .set(input)
          .where(and(eq(products.id, id), eq(products.tenantId, ctx.tenantId)))
          .returning({ id: products.id });
        if (!rows[0]) throw new AppError('not_found');
        await this.audit(tx, ctx, 'product.updated', 'product', id, { fields: Object.keys(input) });
        return this.load(tx, ctx, id);
      },
      INVENTORY,
    );
  }

  addVariant(req: AppRequest, productId: string, input: CreateVariant): Promise<Product> {
    return this.scope.run(
      req,
      'catalog.manage',
      async (tx, ctx) => {
        await this.productOf(tx, ctx, productId);
        const variantId = await this.insertVariant(tx, ctx, productId, await this.currency(tx, ctx), input);
        await this.audit(tx, ctx, 'variant.created', 'variant', variantId, { productId, sku: input.sku });
        return this.load(tx, ctx, productId);
      },
      INVENTORY,
    );
  }

  updateVariant(
    req: AppRequest,
    variantId: string,
    input: z.infer<typeof updateVariantRequest>,
  ): Promise<Product> {
    return this.scope.run(
      req,
      'catalog.manage',
      async (tx, ctx) => {
        const rows = await tx
          .update(productVariants)
          .set(input)
          .where(and(eq(productVariants.id, variantId), eq(productVariants.tenantId, ctx.tenantId)))
          .returning({ productId: productVariants.productId });
        if (!rows[0]) throw new AppError('not_found');
        await this.audit(tx, ctx, 'variant.updated', 'variant', variantId, {
          fields: Object.keys(input),
          ...(input.price !== undefined && { price: input.price }),
        });
        return this.load(tx, ctx, rows[0].productId);
      },
      INVENTORY,
    );
  }

  addBarcode(req: AppRequest, variantId: string, input: z.infer<typeof addBarcodeRequest>): Promise<Product> {
    return this.scope.run(
      req,
      'catalog.manage',
      async (tx, ctx) => {
        const productId = await this.variantProduct(tx, ctx, variantId);
        const code = 'generate' in input ? await this.generateBarcode(tx, ctx, variantId) : input.code;
        if (!('generate' in input)) {
          await tx
            .insert(productBarcodes)
            .values({ tenantId: ctx.tenantId, variantId, code, kind: input.kind });
        }
        await this.audit(tx, ctx, 'barcode.added', 'variant', variantId, {
          code,
          generated: 'generate' in input,
        });
        return this.load(tx, ctx, productId);
      },
      INVENTORY,
    );
  }

  removeBarcode(req: AppRequest, barcodeId: string): Promise<Product> {
    return this.scope.run(
      req,
      'catalog.manage',
      async (tx, ctx) => {
        const rows = await tx
          .delete(productBarcodes)
          .where(and(eq(productBarcodes.id, barcodeId), eq(productBarcodes.tenantId, ctx.tenantId)))
          .returning();
        const b = rows[0];
        if (!b) throw new AppError('not_found');
        await this.audit(tx, ctx, 'barcode.removed', 'variant', b.variantId, { code: b.code });
        return this.load(tx, ctx, await this.variantProduct(tx, ctx, b.variantId));
      },
      INVENTORY,
    );
  }

  setBranchPrice(
    req: AppRequest,
    variantId: string,
    input: z.infer<typeof setBranchPriceRequest>,
  ): Promise<Product> {
    return this.scope.run(
      req,
      'catalog.manage',
      async (tx, ctx) => {
        const productId = await this.variantProduct(tx, ctx, variantId);
        const b = await tx
          .select({ id: branches.id })
          .from(branches)
          .where(and(eq(branches.id, input.branchId), eq(branches.tenantId, ctx.tenantId)));
        if (!b[0]) throw new AppError('validation_failed', 'That branch does not exist.');
        const visible = await tx.execute<{ ok: boolean }>(
          sql`select app_branch_visible(${input.branchId}::uuid) as ok`,
        );
        if (!visible[0]?.ok) throw new AppError('branch_not_visible');
        if (input.price === null) {
          await tx
            .delete(variantBranchPrices)
            .where(
              and(
                eq(variantBranchPrices.variantId, variantId),
                eq(variantBranchPrices.branchId, input.branchId),
              ),
            );
        } else {
          await tx
            .insert(variantBranchPrices)
            .values({ tenantId: ctx.tenantId, variantId, branchId: input.branchId, price: input.price })
            .onConflictDoUpdate({
              target: [variantBranchPrices.variantId, variantBranchPrices.branchId],
              set: { price: input.price },
            });
        }
        await this.audit(tx, ctx, 'variant.branch_price_set', 'variant', variantId, {
          branchId: input.branchId,
          price: input.price,
        });
        return this.load(tx, ctx, productId);
      },
      INVENTORY,
    );
  }

  uploadImage(req: AppRequest, productId: string, body: unknown): Promise<Product> {
    if (!this.storage.configured)
      throw new AppError('provider_not_configured', 'File storage is not set up on the server.');
    const declared = String(req.headers['content-type'] ?? '')
      .split(';')[0]!
      .trim();
    if (!Buffer.isBuffer(body) || body.length === 0 || body.length > PRODUCT_IMAGE_MAX_BYTES)
      throw new AppError('image_invalid');
    const type = sniffImage(body);
    if (!type || type !== declared) throw new AppError('image_invalid');
    return this.scope.run(
      req,
      'catalog.manage',
      async (tx, ctx) => {
        await this.productOf(tx, ctx, productId);
        const existing = await tx
          .select({ n: count() })
          .from(productImages)
          .where(and(eq(productImages.productId, productId), eq(productImages.tenantId, ctx.tenantId)));
        const n = existing[0]?.n ?? 0;
        if (n >= PRODUCT_IMAGES_MAX)
          throw new AppError('validation_failed', `A product can have at most ${PRODUCT_IMAGES_MAX} images.`);
        const ext = type.split('/')[1]!;
        const key = StorageService.tenantKey(
          ctx.tenantId,
          'products',
          productId,
          `${crypto.randomUUID()}.${ext}`,
        );
        await this.storage.put(key, body, type);
        try {
          const rows = await tx
            .insert(productImages)
            .values({
              tenantId: ctx.tenantId,
              productId,
              storageKey: key,
              contentType: type,
              sizeBytes: body.length,
              sortOrder: n,
            })
            .returning({ id: productImages.id });
          await this.audit(tx, ctx, 'product.image_added', 'product', productId, {
            imageId: rows[0]!.id,
            sizeBytes: body.length,
          });
          return await this.load(tx, ctx, productId);
        } catch (e) {
          await this.storage.remove(key);
          throw e;
        }
      },
      INVENTORY,
    );
  }

  async removeImage(req: AppRequest, imageId: string): Promise<Product> {
    let key: string | null = null;
    const result = await this.scope.run(
      req,
      'catalog.manage',
      async (tx, ctx) => {
        const rows = await tx
          .delete(productImages)
          .where(and(eq(productImages.id, imageId), eq(productImages.tenantId, ctx.tenantId)))
          .returning();
        const img = rows[0];
        if (!img) throw new AppError('not_found');
        key = img.storageKey;
        await this.audit(tx, ctx, 'product.image_removed', 'product', img.productId, { imageId });
        return this.load(tx, ctx, img.productId);
      },
      INVENTORY,
    );
    // After commit: a failed delete leaves an orphan file, never a row without its file.
    if (key) await this.storage.remove(key);
    return result;
  }

  // Internals ----------------------------------------------------------------------------------

  private async insertVariant(tx: Tx, ctx: TenantCtx, productId: string, currency: string, v: CreateVariant) {
    const rows = await tx
      .insert(productVariants)
      .values({ tenantId: ctx.tenantId, productId, sku: v.sku, name: v.name, price: v.price, currency })
      .returning({ id: productVariants.id });
    const variantId = rows[0]!.id;
    if (v.barcodes.length > 0) {
      await tx
        .insert(productBarcodes)
        .values(v.barcodes.map((b) => ({ tenantId: ctx.tenantId, variantId, code: b.code, kind: b.kind })));
    }
    return variantId;
  }

  /** An in-store EAN-13 (GS1 prefix 20), retried on the rare collision with an existing code. */
  private async generateBarcode(tx: Tx, ctx: TenantCtx, variantId: string): Promise<string> {
    for (let attempt = 0; attempt < 8; attempt++) {
      const code = internalEan13(String(randomInt(0, 10_000_000_000)).padStart(10, '0'));
      const rows = await tx
        .insert(productBarcodes)
        .values({ tenantId: ctx.tenantId, variantId, code, kind: 'ean13', generated: true })
        .onConflictDoNothing()
        .returning({ id: productBarcodes.id });
      if (rows[0]) return code;
    }
    throw new AppError('internal_error', 'Could not generate a unique barcode.');
  }

  private async currency(tx: Tx, ctx: TenantCtx): Promise<string> {
    const t = await tx.select({ c: tenants.baseCurrency }).from(tenants).where(eq(tenants.id, ctx.tenantId));
    return t[0]!.c;
  }

  private async productOf(tx: Tx, ctx: TenantCtx, productId: string) {
    const rows = await tx
      .select({ id: products.id })
      .from(products)
      .where(and(eq(products.id, productId), eq(products.tenantId, ctx.tenantId)));
    if (!rows[0]) throw new AppError('not_found');
  }

  private async variantProduct(tx: Tx, ctx: TenantCtx, variantId: string): Promise<string> {
    const rows = await tx
      .select({ productId: productVariants.productId })
      .from(productVariants)
      .where(and(eq(productVariants.id, variantId), eq(productVariants.tenantId, ctx.tenantId)));
    if (!rows[0]) throw new AppError('not_found');
    return rows[0].productId;
  }

  private audit(
    tx: Tx,
    ctx: TenantCtx,
    action: string,
    entityType: string,
    entityId: string,
    metadata: Record<string, unknown>,
  ) {
    return appendAudit(tx, {
      tenantId: ctx.tenantId,
      actorUserId: ctx.userId,
      action,
      entityType,
      entityId,
      metadata,
      ip: ctx.ip,
    });
  }

  private async load(tx: Tx, ctx: TenantCtx, id: string): Promise<Product> {
    const p = (
      await tx
        .select()
        .from(products)
        .where(and(eq(products.id, id), eq(products.tenantId, ctx.tenantId)))
    )[0];
    if (!p) throw new AppError('not_found');
    const variants = await tx
      .select()
      .from(productVariants)
      .where(and(eq(productVariants.productId, id), eq(productVariants.tenantId, ctx.tenantId)))
      .orderBy(asc(productVariants.sku));
    const ids = variants.map((v) => v.id);
    const codes = ids.length
      ? await tx
          .select()
          .from(productBarcodes)
          .where(and(inArray(productBarcodes.variantId, ids), eq(productBarcodes.tenantId, ctx.tenantId)))
          .orderBy(asc(productBarcodes.code))
      : [];
    const prices = ids.length
      ? await tx
          .select()
          .from(variantBranchPrices)
          .where(
            and(inArray(variantBranchPrices.variantId, ids), eq(variantBranchPrices.tenantId, ctx.tenantId)),
          )
      : [];
    const images = await tx
      .select()
      .from(productImages)
      .where(and(eq(productImages.productId, id), eq(productImages.tenantId, ctx.tenantId)))
      .orderBy(asc(productImages.sortOrder), asc(productImages.id));
    return {
      id: p.id,
      name: p.name,
      description: p.description,
      brand: p.brand,
      categoryId: p.categoryId,
      kind: p.kind as Product['kind'],
      stockUnit: p.stockUnit as Product['stockUnit'],
      trackExpiry: p.trackExpiry,
      taxClass: p.taxClass as Product['taxClass'],
      status: p.status as Product['status'],
      variants: variants.map((v) => ({
        id: v.id,
        productId: v.productId,
        sku: v.sku,
        name: v.name,
        price: v.price,
        currency: v.currency,
        status: v.status as 'active' | 'archived',
        barcodes: codes
          .filter((b) => b.variantId === v.id)
          .map((b): Barcode => ({
            id: b.id,
            code: b.code,
            kind: b.kind as Barcode['kind'],
            generated: b.generated,
          })),
        branchPrices: prices
          .filter((x) => x.variantId === v.id)
          .map((x) => ({ branchId: x.branchId, price: x.price })),
      })),
      images: await Promise.all(
        images.map(async (i) => ({
          id: i.id,
          url: (await this.storage.signedUrl(i.storageKey)) ?? '',
          contentType: i.contentType,
          sizeBytes: i.sizeBytes,
          sortOrder: i.sortOrder,
        })),
      ),
      createdAt: p.createdAt.toISOString(),
      updatedAt: p.updatedAt.toISOString(),
    };
  }
}

@Controller()
export class ProductsController {
  constructor(@Inject(ProductsService) private readonly svc: ProductsService) {}

  @Get('products')
  list(@Query(new ZodPipe(productQuery)) query: z.infer<typeof productQuery>, @Req() req: AppRequest) {
    return this.svc.list(req, query);
  }

  @Post('products')
  create(
    @Body(new ZodPipe(createProductRequest)) body: z.infer<typeof createProductRequest>,
    @Req() req: AppRequest,
  ) {
    return this.svc.create(req, body);
  }

  @Get('products/:id')
  get(@Param('id', new ZodPipe(uuid)) id: string, @Req() req: AppRequest) {
    return this.svc.get(req, id);
  }

  @Patch('products/:id')
  update(
    @Param('id', new ZodPipe(uuid)) id: string,
    @Body(new ZodPipe(updateProductRequest)) body: z.infer<typeof updateProductRequest>,
    @Req() req: AppRequest,
  ) {
    return this.svc.update(req, id, body);
  }

  @Post('products/:id/variants')
  addVariant(
    @Param('id', new ZodPipe(uuid)) id: string,
    @Body(new ZodPipe(createVariantRequest)) body: CreateVariant,
    @Req() req: AppRequest,
  ) {
    return this.svc.addVariant(req, id, body);
  }

  @Post('products/:id/images')
  uploadImage(@Param('id', new ZodPipe(uuid)) id: string, @Req() req: AppRequest) {
    return this.svc.uploadImage(req, id, req.body);
  }

  @Delete('product-images/:id')
  removeImage(@Param('id', new ZodPipe(uuid)) id: string, @Req() req: AppRequest) {
    return this.svc.removeImage(req, id);
  }

  @Patch('product-variants/:id')
  updateVariant(
    @Param('id', new ZodPipe(uuid)) id: string,
    @Body(new ZodPipe(updateVariantRequest)) body: z.infer<typeof updateVariantRequest>,
    @Req() req: AppRequest,
  ) {
    return this.svc.updateVariant(req, id, body);
  }

  @Post('product-variants/:id/barcodes')
  addBarcode(
    @Param('id', new ZodPipe(uuid)) id: string,
    @Body(new ZodPipe(addBarcodeRequest)) body: z.infer<typeof addBarcodeRequest>,
    @Req() req: AppRequest,
  ) {
    return this.svc.addBarcode(req, id, body);
  }

  @HttpCode(200)
  @Post('product-variants/:id/branch-prices')
  setBranchPrice(
    @Param('id', new ZodPipe(uuid)) id: string,
    @Body(new ZodPipe(setBranchPriceRequest)) body: z.infer<typeof setBranchPriceRequest>,
    @Req() req: AppRequest,
  ) {
    return this.svc.setBranchPrice(req, id, body);
  }

  @Delete('product-barcodes/:id')
  removeBarcode(@Param('id', new ZodPipe(uuid)) id: string, @Req() req: AppRequest) {
    return this.svc.removeBarcode(req, id);
  }
}
