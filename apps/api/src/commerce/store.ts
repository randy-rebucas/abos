import { Body, Controller, Get, HttpCode, Inject, Injectable, Param, Post, Query, Req } from '@nestjs/common';
import {
  type CartQuote,
  cartQuote,
  catalogQuery,
  type MyOrder,
  myOrder,
  myOrderSummary,
  myOrdersQuery,
  myStoreList,
  type MyStore,
  placeOrderRequest,
  type PlaceOrderResponse,
  quoteCartRequest,
  storeInfo,
  type StoreInfo,
  storeItemDetail,
  type StoreItemDetail,
  storefrontItemKind,
  storeCatalogEntry,
  storeViewer,
  type StoreViewer,
  uuid,
} from '@abos/contracts';
import type { Tx } from '@abos/database';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { Public, RateLimit, RequireIdempotency } from '../common/decorators.js';
import { AppError } from '../common/errors.js';
import type { AppRequest } from '../common/request.js';
import { StorageService } from '../common/storage.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { StoreScope } from './common.js';
import { OrderPayments } from './payments.js';
import { decodeCursor, encodeCursor } from './settings.js';

type CatalogQuery = z.infer<typeof catalogQuery>;
type QuoteInput = z.infer<typeof quoteCartRequest>;
type PlaceInput = z.infer<typeof placeOrderRequest>;
type MyOrdersQuery = z.infer<typeof myOrdersQuery>;

const slugParam = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z0-9-]{2,60}$/);

const catalogRow = storeCatalogEntry.omit({ imageUrl: true }).extend({ imageKey: z.string().nullable() });
const itemRow = z.union([
  storeItemDetail.options[0].omit({ imageUrls: true }).extend({ imageKeys: z.array(z.string()) }),
  storeItemDetail.options[1].omit({ imageUrls: true }).extend({ imageKeys: z.array(z.string()) }),
]);

/** The first problem decides the error code; every problem goes in the details. */
function problemError(quote: CartQuote): AppError {
  const codes = quote.problems.map((p) => p.code);
  const code = codes.includes('insufficient_stock')
    ? 'insufficient_stock'
    : codes.includes('not_sold_online')
      ? 'not_sold_online'
      : codes.includes('wholesale_unavailable')
        ? 'wholesale_unavailable'
        : codes.includes('credit_unavailable')
          ? 'credit_unavailable'
          : codes.some(
                (c) => c.startsWith('zone') || c.startsWith('livestock') || c === 'delivery_unavailable',
              )
            ? 'delivery_unavailable'
            : 'validation_failed';
  return new AppError(code, quote.problems[0]!.message, { problems: quote.problems });
}

/**
 * The public storefront and the buyer's orders (ADR-039). Browsing and pricing a cart need no
 * account; placing and following orders needs a signed-in person with a confirmed email.
 */
@Injectable()
export class StoreService {
  constructor(
    @Inject(StoreScope) private readonly scope: StoreScope,
    @Inject(StorageService) private readonly storage: StorageService,
    @Inject(OrderPayments) private readonly payments: OrderPayments,
  ) {}

  info(slug: string): Promise<StoreInfo> {
    return this.scope.anonymous(async (tx) => {
      const rows = await tx.execute<{ v: unknown }>(sql`select app_store_info(${slug}) as v`);
      return storeInfo.parse(rows[0]!.v);
    });
  }

  /** Whether the signed-in person may order for a business here, with its credit (ADR-040). */
  viewerOf(req: AppRequest, slug: string): Promise<StoreViewer> {
    return this.scope.viewer(req, async (tx) => {
      const rows = await tx.execute<{ v: unknown }>(sql`select app_store_viewer(${slug}) as v`);
      return storeViewer.parse(rows[0]!.v);
    });
  }

  async catalog(req: AppRequest, slug: string, q: CatalogQuery) {
    const after = q.cursor ? decodeCursor(q.cursor) : null;
    const rows = await this.scope.viewer(req, async (tx) => {
      const r = await tx.execute<{ v: unknown }>(sql`
        select app_store_catalog(${slug}, ${q.branchId}::uuid, ${q.kind ?? null}, ${q.categoryId ?? null}::uuid,
          ${q.q ? q.q.replace(/[%_\\]/g, (c) => `\\${c}`) : null},
          ${q.featured === undefined ? null : q.featured === 'true'}, ${after?.n ?? null}, ${after?.i ?? null}::uuid,
          ${q.limit + 1}, ${q.wholesale === 'true'}) as v`);
      return z.array(catalogRow).parse(r[0]!.v);
    });
    const page = rows.slice(0, q.limit);
    const last = page[page.length - 1];
    return {
      items: await Promise.all(
        page.map(async ({ imageKey, ...e }) => ({
          ...e,
          imageUrl: imageKey ? await this.storage.signedUrl(imageKey) : null,
        })),
      ),
      nextCursor: rows.length > q.limit && last ? encodeCursor(last.name, last.id) : null,
    };
  }

  async item(
    req: AppRequest,
    slug: string,
    branchId: string,
    kind: 'product' | 'livestock',
    id: string,
    wholesale: boolean,
  ): Promise<StoreItemDetail> {
    const row = await this.scope.viewer(req, async (tx) => {
      const r = await tx.execute<{ v: unknown }>(
        sql`select app_store_item(${slug}, ${branchId}::uuid, ${kind}, ${id}::uuid, ${wholesale}) as v`,
      );
      return itemRow.parse(r[0]!.v);
    });
    const { imageKeys, ...rest } = row;
    const urls = (await Promise.all(imageKeys.map((k) => this.storage.signedUrl(k)))).filter(
      (u): u is string => u !== null,
    );
    return storeItemDetail.parse({ ...rest, imageUrls: urls });
  }

  quote(req: AppRequest, slug: string, input: QuoteInput): Promise<CartQuote> {
    return this.scope.viewer(req, async (tx) => {
      const rows = await tx.execute<{ v: unknown }>(
        sql`select app_store_check(${slug}, ${JSON.stringify(input)}::jsonb, false) as v`,
      );
      return cartQuote.parse(rows[0]!.v);
    });
  }

  private async myOrder(tx: Tx, orderId: string): Promise<MyOrder> {
    const rows = await tx.execute<{ v: unknown }>(sql`select app_my_order(${orderId}::uuid) as v`);
    return myOrder.parse(rows[0]!.v);
  }

  /**
   * Places the order (stock is held from now), then opens the PayMongo checkout when it is paid
   * online. If PayMongo cannot be reached the order stays awaiting payment: the buyer can try again
   * from the order until its hold runs out.
   */
  async place(req: AppRequest, slug: string, input: PlaceInput): Promise<PlaceOrderResponse> {
    const placed = await this.scope.buyer(
      req,
      async (tx) => {
        const rows = await tx.execute<{ v: Record<string, unknown> }>(
          sql`select app_store_check(${slug}, ${JSON.stringify(input)}::jsonb, true) as v`,
        );
        const v = rows[0]!.v;
        if (typeof v.orderId !== 'string') throw problemError(cartQuote.parse(v));
        const order = await this.myOrder(tx, v.orderId);
        if (order.status !== 'awaiting_payment') return { order, open: null };
        const ctx = await this.payments.context(tx, order.id);
        return {
          order,
          open: ctx.pending
            ? { ctx, existing: ctx.pending.checkoutUrl, secret: '', methods: [] as string[] }
            : {
                ctx,
                existing: null,
                secret: await this.payments.secretFor(tx, ctx.tenantId),
                methods: await this.payments.methodsFor(tx, ctx.tenantId),
              },
        };
      },
      { verified: true },
    );
    if (!placed.open) return { order: placed.order, checkoutUrl: null, paymentError: null };
    if (placed.open.existing)
      return { order: placed.order, checkoutUrl: placed.open.existing, paymentError: null };
    try {
      const url = await this.openCheckout(req, placed.open.ctx, placed.open.secret, placed.open.methods);
      return { order: placed.order, checkoutUrl: url, paymentError: null };
    } catch (err) {
      return {
        order: placed.order,
        checkoutUrl: null,
        paymentError: err instanceof AppError ? err.message : 'The payment page could not be opened.',
      };
    }
  }

  private async openCheckout(
    req: AppRequest,
    ctx: Awaited<ReturnType<OrderPayments['context']>>,
    secret: string,
    methods: string[],
  ): Promise<string> {
    const session = await this.payments.open(ctx, secret, methods);
    await this.scope.buyer(req, async (tx) => {
      await tx.execute(sql`select app_order_payment_open(${ctx.orderId}::uuid, ${session.id}, ${session.url},
        ${ctx.total})`);
    });
    return session.url;
  }

  /** A checkout link for an order awaiting payment: the open one, or a new one. */
  async pay(req: AppRequest, orderId: string): Promise<{ checkoutUrl: string }> {
    const c = await this.scope.buyer(req, async (tx) => {
      const ctx = await this.payments.context(tx, orderId);
      return {
        ctx,
        secret: await this.payments.secretFor(tx, ctx.tenantId),
        methods: await this.payments.methodsFor(tx, ctx.tenantId),
      };
    });
    if (c.ctx.pending) {
      // Still open at PayMongo? Then send the buyer back to it; if it was paid meanwhile, record that.
      const state = await this.payments.read(c.secret, c.ctx.pending.checkoutId);
      if (state.status === 'active') return { checkoutUrl: c.ctx.pending.checkoutUrl };
      const outcome = await this.scope.buyer(req, (tx) => this.payments.record(tx, c.ctx.tenantId, state));
      if (outcome === 'placed' || outcome === 'already')
        throw new AppError('order_not_payable', 'This order is paid.');
    }
    return { checkoutUrl: await this.openCheckout(req, c.ctx, c.secret, c.methods) };
  }

  /** Asks PayMongo about the order's open checkout (the buyer is back from the payment page). */
  async refresh(req: AppRequest, orderId: string): Promise<MyOrder> {
    const open = await this.scope
      .buyer(req, async (tx) => {
        const ctx = await this.payments.context(tx, orderId);
        if (!ctx.pending) return null;
        return {
          tenantId: ctx.tenantId,
          checkoutId: ctx.pending.checkoutId,
          secret: await this.payments.secretFor(tx, ctx.tenantId),
        };
      })
      .catch((err: unknown) => {
        // An order past its hold can no longer be paid; there is nothing to ask PayMongo.
        if (err instanceof AppError && err.code === 'order_not_payable') return null;
        throw err;
      });
    if (open) {
      const state = await this.payments.read(open.secret, open.checkoutId);
      await this.scope.buyer(req, (tx) => this.payments.record(tx, open.tenantId, state));
    }
    return this.scope.buyer(req, (tx) => this.myOrder(tx, orderId));
  }

  async cancel(req: AppRequest, orderId: string): Promise<MyOrder> {
    const out = await this.scope.buyer(req, async (tx) => {
      const rows = await tx.execute<{ v: { tenantId: string; checkouts: string[] } }>(
        sql`select app_my_order_cancel(${orderId}::uuid) as v`,
      );
      const v = rows[0]!.v;
      const g =
        v.checkouts.length > 0 ? await this.payments.secretFor(tx, v.tenantId).catch(() => null) : null;
      return { checkouts: v.checkouts, secret: g };
    });
    if (out.secret) await this.payments.expire(out.secret, out.checkouts);
    return this.scope.buyer(req, (tx) => this.myOrder(tx, orderId));
  }

  mine(req: AppRequest, q: MyOrdersQuery) {
    return this.scope.buyer(req, async (tx) => {
      const before = q.cursor ? uuid.parse(q.cursor) : null;
      const rows = await tx.execute<{ v: unknown }>(
        sql`select app_my_orders(${q.shop ?? null}, ${before}::uuid, ${q.limit + 1}) as v`,
      );
      const all = z.array(myOrderSummary).parse(rows[0]!.v);
      const items = all.slice(0, q.limit);
      return { items, nextCursor: all.length > q.limit ? items[items.length - 1]!.id : null };
    });
  }

  one(req: AppRequest, orderId: string): Promise<MyOrder> {
    return this.scope.buyer(req, (tx) => this.myOrder(tx, orderId));
  }

  /** The customer app's linked shops that sell online. */
  stores(req: AppRequest): Promise<{ items: MyStore[] }> {
    return this.scope.buyer(req, async (tx) => {
      const rows = await tx.execute<{ v: unknown }>(sql`select app_my_stores() as v`);
      return myStoreList.parse({ items: rows[0]!.v });
    });
  }
}

const itemQuery = z.object({ branchId: uuid, wholesale: z.enum(['true', 'false']).optional() });

@Controller('store')
export class StoreController {
  constructor(@Inject(StoreService) private readonly svc: StoreService) {}

  @Public()
  @RateLimit({ name: 'store-read', limit: 600, windowSeconds: 60, by: 'ip' })
  @Get(':slug')
  info(@Param('slug', new ZodPipe(slugParam)) slug: string) {
    return this.svc.info(slug);
  }

  @Public()
  @RateLimit({ name: 'store-read', limit: 600, windowSeconds: 60, by: 'ip' })
  @Get(':slug/catalog')
  catalog(
    @Param('slug', new ZodPipe(slugParam)) slug: string,
    @Query(new ZodPipe(catalogQuery)) q: CatalogQuery,
    @Req() req: AppRequest,
  ) {
    return this.svc.catalog(req, slug, q);
  }

  @Public()
  @RateLimit({ name: 'store-read', limit: 600, windowSeconds: 60, by: 'ip' })
  @Get(':slug/viewer')
  viewer(@Param('slug', new ZodPipe(slugParam)) slug: string, @Req() req: AppRequest) {
    return this.svc.viewerOf(req, slug);
  }

  @Public()
  @RateLimit({ name: 'store-read', limit: 600, windowSeconds: 60, by: 'ip' })
  @Get(':slug/items/:kind/:id')
  item(
    @Param('slug', new ZodPipe(slugParam)) slug: string,
    @Param('kind', new ZodPipe(storefrontItemKind)) kind: 'product' | 'livestock',
    @Param('id', new ZodPipe(uuid)) id: string,
    @Query(new ZodPipe(itemQuery)) q: z.infer<typeof itemQuery>,
    @Req() req: AppRequest,
  ) {
    return this.svc.item(req, slug, q.branchId, kind, id, q.wholesale === 'true');
  }

  @Public()
  @RateLimit({ name: 'store-quote', limit: 120, windowSeconds: 60, by: 'ip' })
  @Post(':slug/quote')
  @HttpCode(200)
  quote(
    @Param('slug', new ZodPipe(slugParam)) slug: string,
    @Body(new ZodPipe(quoteCartRequest)) body: QuoteInput,
    @Req() req: AppRequest,
  ) {
    return this.svc.quote(req, slug, body);
  }

  @RateLimit({ name: 'store-order', limit: 20, windowSeconds: 600, by: 'user' })
  @Post(':slug/orders')
  place(
    @Param('slug', new ZodPipe(slugParam)) slug: string,
    @Body(new ZodPipe(placeOrderRequest)) body: PlaceInput,
    @Req() req: AppRequest,
  ) {
    return this.svc.place(req, slug, body);
  }
}

@Controller('me/stores')
export class MyStoresController {
  constructor(@Inject(StoreService) private readonly svc: StoreService) {}

  @Get()
  list(@Req() req: AppRequest) {
    return this.svc.stores(req);
  }
}

@Controller('me/orders')
export class MyOrdersController {
  constructor(@Inject(StoreService) private readonly svc: StoreService) {}

  @Get()
  list(@Query(new ZodPipe(myOrdersQuery)) q: MyOrdersQuery, @Req() req: AppRequest) {
    return this.svc.mine(req, q);
  }

  @Get(':id')
  one(@Param('id', new ZodPipe(uuid)) id: string, @Req() req: AppRequest) {
    return this.svc.one(req, id);
  }

  @RateLimit({ name: 'store-pay', limit: 20, windowSeconds: 600, by: 'user' })
  @Post(':id/pay')
  @HttpCode(200)
  @RequireIdempotency()
  pay(@Param('id', new ZodPipe(uuid)) id: string, @Req() req: AppRequest) {
    return this.svc.pay(req, id);
  }

  @RateLimit({ name: 'store-refresh', limit: 60, windowSeconds: 600, by: 'user' })
  @Post(':id/refresh')
  @HttpCode(200)
  refresh(@Param('id', new ZodPipe(uuid)) id: string, @Req() req: AppRequest) {
    return this.svc.refresh(req, id);
  }

  @Post(':id/cancel')
  @HttpCode(200)
  cancel(@Param('id', new ZodPipe(uuid)) id: string, @Req() req: AppRequest) {
    return this.svc.cancel(req, id);
  }
}
