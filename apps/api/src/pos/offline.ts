import {
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  Injectable,
  Logger,
  Param,
  Post,
  Req,
} from '@nestjs/common';
import {
  cancelNumbersRequest,
  formatDocNo,
  type InvoiceBlocks,
  offlineSale,
  type OfflinePack,
  type SyncResult,
  syncSalesRequest,
  uuid,
} from '@abos/contracts';
import { appendAudit, emitEvent, type Tx } from '@abos/database';
import { sql } from 'drizzle-orm';
import type { z } from 'zod';
import { RequireIdempotency } from '../common/decorators.js';
import { AppError, fromDatabaseError } from '../common/errors.js';
import type { AppRequest } from '../common/request.js';
import { type TenantCtx, TenantScope } from '../common/tenant-scope.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { hasFeature } from '../crm/common.js';
import { toMilli } from '../inventory/ledger.js';
import { loadListings } from '../livestock/common.js';
import { blockState, ensureBlocks } from './blocks.js';
import { businessDate, loadSettings, loadTerminal, lockKey, POS } from './common.js';
import { openException } from './exceptions.js';
import { priceGiven, type TaxClass, totals } from './pricing.js';
import { activePromotions } from './promotions.js';
import {
  checkPayments,
  receiptHeader,
  listingMatches,
  type LivestockPick,
  type RecordLine,
  saleableBatchesAt,
  SalesService,
  type SellableVariant,
} from './sales.js';
import { TerminalsService } from './terminals.js';

type OfflineSale = z.infer<typeof offlineSale>;
type CancelNumbers = z.infer<typeof cancelNumbersRequest>;

/** How far a till's clock may run ahead of the server's. */
const CLOCK_SKEW_MS = 5 * 60_000;

/**
 * Offline selling (ADR-023). A terminal with offline selling on numbers its sales from invoice
 * blocks issued in advance. While online, the till keeps an offline pack (prices, promotions,
 * blocks, the cashier's permissions); offline, it queues sales and sends them here when it is back.
 * Each queued sale is recorded in its own transaction: the sale already happened, so it is
 * accepted even when stock does not cover it, its session has closed or a price changed; each of
 * those opens an exception for the branch manager instead.
 */
@Injectable()
export class OfflineService {
  private readonly logger = new Logger('PosOffline');

  constructor(
    @Inject(TenantScope) private readonly scope: TenantScope,
    @Inject(SalesService) private readonly sales: SalesService,
    @Inject(TerminalsService) private readonly terminals: TerminalsService,
  ) {}

  blocks(req: AppRequest, terminalId: string): Promise<InvoiceBlocks> {
    return this.scope.run(
      req,
      ['pos.sell', 'pos.read'],
      async (tx, ctx) => {
        await loadTerminal(tx, ctx, terminalId);
        return blockState(tx, terminalId);
      },
      POS,
    );
  }

  /** Issues a new block when fewer than OFFLINE_BLOCK_THRESHOLD numbers are left. */
  ensureBlocks(req: AppRequest, terminalId: string): Promise<InvoiceBlocks> {
    return this.scope.run(
      req,
      'pos.sell',
      async (tx, ctx) => {
        await this.offlineTerminal(tx, ctx, terminalId);
        await lockKey(tx, terminalId);
        await ensureBlocks(tx, ctx, terminalId);
        return blockState(tx, terminalId);
      },
      POS,
    );
  }

  /** Cancels numbers that will never be used (a lost till, a sale that could not be recorded). */
  cancelNumbers(req: AppRequest, terminalId: string, input: CancelNumbers) {
    return this.scope.run(
      req,
      'pos.manage',
      async (tx, ctx) => {
        await loadTerminal(tx, ctx, terminalId, { lock: true });
        const rows = await tx.execute<{ id: string; created_at: string }>(sql`
          insert into pos_number_cancellations (tenant_id, terminal_id, from_no, to_no, reason, created_by)
          values (${ctx.tenantId}::uuid, ${terminalId}::uuid, ${input.fromNo}, ${input.toNo}, ${input.reason},
                  ${ctx.userId}::uuid)
          returning id, created_at`);
        await appendAudit(tx, {
          tenantId: ctx.tenantId,
          actorUserId: ctx.userId,
          action: 'pos.invoice_numbers_cancelled',
          entityType: 'pos_terminal',
          entityId: terminalId,
          metadata: {
            fromNo: input.fromNo,
            toNo: input.toNo,
            count: input.toNo - input.fromNo + 1,
            reason: input.reason,
          },
          ip: ctx.ip,
        });
        return { cancellationId: rows[0]!.id, blocks: await blockState(tx, terminalId) };
      },
      POS,
    );
  }

  cancellations(req: AppRequest, terminalId: string) {
    return this.scope.run(
      req,
      ['pos.read', 'pos.manage'],
      async (tx, ctx) => {
        await loadTerminal(tx, ctx, terminalId);
        const rows = await tx.execute<{
          id: string;
          from_no: string;
          to_no: string;
          reason: string;
          created_at: string;
          created_by_name: string | null;
        }>(sql`
          select c.id, c.from_no, c.to_no, c.reason, c.created_at, u.name as created_by_name
          from pos_number_cancellations c left join users u on u.id = c.created_by
          where c.tenant_id = ${ctx.tenantId}::uuid and c.terminal_id = ${terminalId}::uuid
          order by c.from_no`);
        return {
          items: rows.map((r) => ({
            id: r.id,
            terminalId,
            fromNo: Number(r.from_no),
            toNo: Number(r.to_no),
            reason: r.reason,
            createdAt: new Date(r.created_at).toISOString(),
            createdByName: r.created_by_name,
          })),
        };
      },
      POS,
    );
  }

  /** What a till needs to keep selling offline. */
  pack(req: AppRequest, terminalId: string): Promise<OfflinePack> {
    return this.scope.run(
      req,
      'pos.sell',
      async (tx, ctx) => {
        await this.offlineTerminal(tx, ctx, terminalId);
        const terminal = await this.terminals.load(tx, ctx, terminalId);
        const settings = await loadSettings(tx, ctx);
        const header = await receiptHeader(tx, ctx, terminalId, settings);
        const tenant = await tx.execute<{ name: string }>(
          sql`select name from tenants where id = ${ctx.tenantId}::uuid`,
        );
        const rows = await tx.execute<{
          id: string;
          product_id: string;
          category_id: string | null;
          sku: string;
          product_name: string;
          variant_name: string | null;
          price: string;
          tax_class: TaxClass;
          kind: 'product' | 'service';
          stock_unit: string;
          track_expiry: boolean;
          on_hand: string | null;
          barcodes: string[] | null;
        }>(sql`
          select v.id, p.id as product_id, p.category_id, v.sku, p.name as product_name, v.name as variant_name,
                 coalesce(bp.price, v.price) as price, p.tax_class, p.kind, p.stock_unit, p.track_expiry, b.on_hand,
                 (select array_agg(c.code order by c.code) from product_barcodes c where c.variant_id = v.id) as barcodes
          from product_variants v
          join products p on p.id = v.product_id
          left join variant_branch_prices bp on bp.variant_id = v.id and bp.branch_id = ${terminal.branchId}::uuid
          left join inventory_balances b on b.variant_id = v.id and b.warehouse_id = ${terminal.warehouseId}::uuid
          where v.tenant_id = ${ctx.tenantId}::uuid and v.status = 'active' and p.status = 'active'
          order by p.name, v.sku`);
        // Livestock (ADR-029): listings and their saleable batches here, oldest first. The till sells
        // from these; on sync a batch no longer saleable or short of heads goes to reconciliation.
        const livestock = await hasFeature(tx, 'livestock.basic');
        const listings = livestock
          ? await listingMatches(tx, ctx, terminal.warehouseId, null, null, 5000)
          : [];
        const batches = livestock ? await saleableBatchesAt(tx, ctx, terminal.warehouseId, null) : [];
        return {
          issuedAt: new Date().toISOString(),
          settings,
          terminal,
          tenantName: tenant[0]!.name,
          branchAddress: header.branchAddress,
          items: [
            ...rows.map((r) => ({
              variantId: r.id,
              listingId: null,
              productId: r.product_id,
              categoryId: r.category_id,
              sku: r.sku,
              productName: r.product_name,
              variantName: r.variant_name,
              price: Number(r.price),
              taxClass: r.tax_class,
              kind: r.kind,
              stockUnit: r.stock_unit,
              trackExpiry: r.track_expiry,
              individualTracking: false,
              onHand: r.kind === 'product' ? Number(r.on_hand ?? 0) : null,
              barcodes: r.barcodes ?? [],
            })),
            ...listings.map(({ exact: _e, ...l }) => ({ ...l, categoryId: null, barcodes: [] })),
          ],
          livestockBatches: batches.map((b) => ({
            batchId: b.batchId,
            listingId: b.listingId,
            number: b.number,
            acquiredOn: b.acquiredOn,
            onHand: b.onHand,
            items: b.items.map((i) => ({ itemId: i.itemId, tag: i.tag, name: i.name })),
          })),
          promotions: await activePromotions(
            tx,
            ctx,
            terminal.branchId,
            await businessDate(tx, terminal.branchId),
          ),
          blocks: await blockState(tx, terminalId),
          permissions: [...(await this.scope.permissions(tx))].sort(),
        };
      },
      POS,
    );
  }

  /** Records queued offline sales, each in its own transaction, in the order given. */
  async sync(req: AppRequest, sales: OfflineSale[]): Promise<{ results: SyncResult[] }> {
    const results: SyncResult[] = [];
    for (const s of sales) {
      try {
        results.push(await this.scope.run(req, 'pos.sell', (tx, ctx) => this.syncOne(tx, ctx, s), POS));
      } catch (e) {
        const err = e instanceof AppError ? e : fromDatabaseError(e);
        if (!err) throw e;
        // A concurrent retry of the same sale may have won the unique key.
        const seen = await this.scope
          .run(req, 'pos.sell', (tx, ctx) => this.sales.byClientUuid(tx, ctx, s.clientUuid), POS)
          .catch(() => null);
        if (seen) {
          results.push({
            clientUuid: s.clientUuid,
            status: 'duplicate',
            saleId: seen,
            invoiceNumber: formatDocNo(s.invoiceNo),
            exceptions: 0,
            error: null,
          });
          continue;
        }
        this.logger.warn(`Offline sale ${s.clientUuid} refused: ${err.code}`);
        results.push({
          clientUuid: s.clientUuid,
          status: 'rejected',
          saleId: null,
          invoiceNumber: null,
          exceptions: 0,
          error: { code: err.code, message: err.message },
        });
      }
    }
    return { results };
  }

  private async syncOne(tx: Tx, ctx: TenantCtx, s: OfflineSale): Promise<SyncResult> {
    const seen = await this.sales.byClientUuid(tx, ctx, s.clientUuid);
    if (seen)
      return {
        clientUuid: s.clientUuid,
        status: 'duplicate',
        saleId: seen,
        invoiceNumber: formatDocNo(s.invoiceNo),
        exceptions: 0,
        error: null,
      };

    const terminal = await this.offlineTerminal(tx, ctx, s.terminalId);
    const settings = await loadSettings(tx, ctx);

    // The session the till sold in; it may have closed since (a late sale).
    const sessions = await tx.execute<{ status: string; opened_at: string }>(sql`
      select status, opened_at from cash_sessions
      where tenant_id = ${ctx.tenantId}::uuid and id = ${s.sessionId}::uuid and terminal_id = ${terminal.id}::uuid`);
    const session = sessions[0];
    if (!session) throw new AppError('session_required', 'That cash session is not on this terminal.');
    await tx.execute(sql`select pg_advisory_xact_lock_shared(hashtextextended(${s.sessionId}, 0))`);
    const soldAt = new Date(s.soldAt).getTime();
    if (soldAt > Date.now() + CLOCK_SKEW_MS || soldAt < new Date(session.opened_at).getTime() - CLOCK_SKEW_MS)
      throw new AppError('validation_failed', "The sale's time is outside its cash session.");

    // The cashier who rang it up must be a member who may sell, and give the discounts given.
    const manual = s.lines.some((l) => l.discountKind === 'manual' && l.discount > 0);
    const cashier = await tx.execute<{ sell: boolean; discount: boolean }>(sql`
      select ${userHas(ctx, s.cashierUserId, 'pos.sell')} as sell, ${userHas(ctx, s.cashierUserId, 'pos.discount')} as discount`);
    if (!cashier[0]?.sell) throw new AppError('forbidden', 'The cashier may not sell here.');
    if (manual && !cashier[0].discount)
      throw new AppError('forbidden', 'The cashier may not give manual discounts.');

    for (const l of s.lines)
      if (
        (l.variantId === null) === (l.listingId === null) ||
        (l.listingId !== null && (l.batchId === null || !Number.isInteger(l.quantity) || l.lotId !== null)) ||
        (l.listingId === null && (l.batchId !== null || l.itemId !== null))
      )
        throw new AppError(
          'validation_failed',
          'Each line sells a product, or livestock from a batch in whole heads.',
        );
    const variants = await this.variants(
      tx,
      ctx,
      terminal.branch_id,
      s.lines.flatMap((l) => (l.variantId ? [l.variantId] : [])),
    );
    const listings = await loadListings(
      tx,
      ctx,
      s.lines.flatMap((l) => (l.listingId ? [l.listingId] : [])),
    );
    const batchIds = [...new Set(s.lines.flatMap((l) => (l.batchId ? [l.batchId] : [])))];
    const batches = new Map<string, { number: string; listing_id: string; warehouse_id: string }>();
    if (batchIds.length > 0)
      for (const b of await tx.execute<{
        id: string;
        number: string;
        listing_id: string;
        warehouse_id: string;
      }>(sql`
        select id, number, listing_id, warehouse_id from livestock_batches
        where tenant_id = ${ctx.tenantId}::uuid and id in (${sql.join(
          batchIds.map((i) => sql`${i}::uuid`),
          sql`, `,
        )})`))
        batches.set(b.id, b);
    const itemTanks = new Map<string, string | null>();
    for (const l of s.lines)
      if (l.itemId) {
        const it = await tx.execute<{ tank_id: string | null; batch_id: string }>(sql`
          select tank_id, batch_id from livestock_items where tenant_id = ${ctx.tenantId}::uuid and id = ${l.itemId}::uuid`);
        if (!it[0] || it[0].batch_id !== l.batchId)
          throw new AppError('not_found', 'An animal on the sale was not found.');
        itemTanks.set(l.itemId, it[0].tank_id);
      }
    if (s.lines.some((l) => l.discountKind === 'sc_pwd')) {
      if (!settings.scPwdEnabled)
        throw new AppError('validation_failed', 'Senior citizen and PWD discounts are not turned on.');
      if (!s.scPwd)
        throw new AppError('validation_failed', 'Enter the senior citizen or PWD ID for the discount.');
    }
    const promoIds = [
      ...new Set(
        s.lines.flatMap((l) => (l.discountKind === 'promotion' && l.promotionId ? [l.promotionId] : [])),
      ),
    ];
    const promoNames = new Map<string, string>();
    if (promoIds.length > 0) {
      const rows = await tx.execute<{ id: string; name: string }>(sql`
        select id, name from promotions where tenant_id = ${ctx.tenantId}::uuid
          and id in (${sql.join(
            promoIds.map((i) => sql`${i}::uuid`),
            sql`, `,
          )})`);
      for (const r of rows) promoNames.set(r.id, r.name);
    }
    const tax = {
      vatRegistered: settings.vatRegistered,
      vatRateBp: settings.vatRateBp,
      scPwdRateBp: settings.scPwdRateBp,
    };
    const lines: RecordLine[] = s.lines.map((l) => {
      if (l.discountKind === 'promotion' && (!l.promotionId || !promoNames.has(l.promotionId)))
        throw new AppError('validation_failed', 'A promotion on the sale was not found.');
      const milli = toMilli(l.quantity);
      let variant: SellableVariant | null = null;
      let livestock: LivestockPick | null = null;
      if (l.listingId) {
        const listing = listings.get(l.listingId)!;
        const b = batches.get(l.batchId!);
        if (!b || b.listing_id !== listing.id || b.warehouse_id !== terminal.warehouse_id)
          throw new AppError('not_found', 'A livestock batch on the sale was not found here.');
        if (listing.individualTracking !== (l.itemId !== null) || (l.itemId !== null && l.quantity !== 1))
          throw new AppError('validation_failed', `${listing.name} is sold one named animal at a time.`);
        livestock = {
          listing,
          batchId: l.batchId!,
          batchNumber: b.number,
          tankId: l.itemId ? (itemTanks.get(l.itemId) ?? null) : null,
          tankGiven: l.itemId !== null,
          itemId: l.itemId,
          heads: l.quantity,
        };
      } else {
        variant = variants.get(l.variantId!)!;
        if (l.lotId && !variant.trackExpiry)
          throw new AppError('validation_failed', 'This product does not track lots.');
      }
      return {
        variant,
        livestock,
        milli,
        lotId: l.lotId,
        unitPrice: l.unitPrice,
        priceListId: null,
        result: priceGiven(
          {
            milli,
            unitPrice: l.unitPrice,
            taxClass: livestock ? livestock.listing.taxClass : variant!.taxClass,
            discountKind: l.discountKind,
            promotionId: l.promotionId,
            promotionName: l.promotionId ? (promoNames.get(l.promotionId) ?? null) : null,
            discount: l.discount,
          },
          tax,
        ),
      };
    });
    // Customers, points and account need the server: the till offers them only while online (ADR-024).
    if (s.payments.some((p) => p.method === 'points' || p.method === 'account'))
      throw new AppError('payment_invalid', 'Points and account payments need the till to be online.');
    // Online orders are handed over only by an online till (ADR-039).
    if (s.payments.some((p) => p.method === 'online'))
      throw new AppError('payment_invalid', 'Online order payments need the till to be online.');
    const sum = totals(lines.map((l) => l.result));
    if (sum.total !== s.total)
      throw new AppError('validation_failed', 'The total does not match the lines.', {
        total: sum.total,
        till: s.total,
      });
    const paid = checkPayments(settings, sum.total, s.payments);

    await lockKey(tx, terminal.id);
    const recorded = await this.sales.record(tx, ctx, {
      terminal,
      sessionId: s.sessionId,
      invoiceNo: s.invoiceNo,
      currency: settings.currency,
      customer: s.customer,
      customerId: null,
      pointsEarned: 0,
      pointsRedeemed: 0,
      scPwd: s.scPwd,
      lines,
      sum,
      paid,
      offline: true,
      soldAt: s.soldAt,
      clientUuid: s.clientUuid,
      createdBy: s.cashierUserId,
      allowShortfall: true,
    });

    let exceptions = 0;
    const base = { saleId: recorded.saleId, terminalId: terminal.id, branchId: terminal.branch_id };
    for (const f of recorded.shortfalls) {
      await openException(tx, ctx, {
        ...base,
        kind: 'stock_shortfall',
        saleLineId: f.saleLineId,
        variantId: f.variantId,
        listingId: f.listingId,
        batchId: f.batchId,
        warehouseId: terminal.warehouse_id,
        milli: f.milli,
      });
      exceptions++;
    }
    if (session.status !== 'open') {
      const cash = paid.applied.filter((p) => p.method === 'cash').reduce((a, p) => a + p.amount, 0);
      await openException(tx, ctx, { ...base, kind: 'late_sale', amount: cash, expectedAmount: sum.total });
      exceptions++;
    }
    const saleLines = await tx.execute<{ id: string; line_no: number }>(
      sql`select id, line_no from sale_lines where sale_id = ${recorded.saleId}::uuid order by line_no`,
    );
    for (const [i, l] of lines.entries()) {
      const shelf = l.livestock ? l.livestock.listing.price : l.variant!.price;
      if (l.unitPrice === shelf) continue;
      await openException(tx, ctx, {
        ...base,
        kind: 'price_difference',
        saleLineId: saleLines[i]!.id,
        variantId: l.variant?.id ?? null,
        listingId: l.livestock?.listing.id ?? null,
        batchId: l.livestock?.batchId ?? null,
        warehouseId: terminal.warehouse_id,
        amount: l.unitPrice,
        expectedAmount: shelf,
      });
      exceptions++;
    }

    await appendAudit(tx, {
      tenantId: ctx.tenantId,
      actorUserId: ctx.userId,
      action: 'sale.completed',
      entityType: 'sale',
      entityId: recorded.saleId,
      metadata: {
        invoiceNo: s.invoiceNo,
        terminalId: terminal.id,
        total: sum.total,
        lines: lines.length,
        manualDiscounts: lines.filter((l) => l.result.discountKind === 'manual').length,
        scPwd: s.scPwd?.kind ?? null,
        offline: true,
        soldAt: s.soldAt,
        cashierUserId: s.cashierUserId,
        exceptions,
      },
      ip: ctx.ip,
    });
    await emitEvent(tx, ctx.tenantId, 'sale.completed', {
      saleId: recorded.saleId,
      terminalId: terminal.id,
      branchId: terminal.branch_id,
      total: sum.total,
      vatAmount: sum.vatAmount,
      discountTotal: sum.discountTotal,
      cost: recorded.cost,
      payments: paid.applied.map((p) => ({ method: p.method, amount: p.amount })),
      customerId: null,
      pointsEarned: 0,
      pointsRedeemed: 0,
    });
    return {
      clientUuid: s.clientUuid,
      status: 'created',
      saleId: recorded.saleId,
      invoiceNumber: formatDocNo(s.invoiceNo),
      exceptions,
      error: null,
    };
  }

  private async offlineTerminal(tx: Tx, ctx: TenantCtx, id: string) {
    const terminal = await loadTerminal(tx, ctx, id, { active: true });
    const rows = await tx.execute<{ o: boolean }>(
      sql`select offline_enabled as o from pos_terminals where id = ${id}::uuid`,
    );
    if (!rows[0]?.o) throw new AppError('validation_failed', 'This terminal does not sell offline.');
    return terminal;
  }

  /** The variants on an offline sale, archived ones included: the sale already happened. */
  private async variants(
    tx: Tx,
    ctx: TenantCtx,
    branchId: string,
    ids: string[],
  ): Promise<Map<string, SellableVariant>> {
    const unique = [...new Set(ids)];
    if (unique.length === 0) return new Map(); // a sale of livestock only
    const rows = await tx.execute<{
      id: string;
      sku: string;
      product_name: string;
      variant_name: string | null;
      price: string;
      tax_class: TaxClass;
      kind: 'product' | 'service';
      track_expiry: boolean;
    }>(sql`
      select v.id, v.sku, p.name as product_name, v.name as variant_name, coalesce(bp.price, v.price) as price,
             p.tax_class, p.kind, p.track_expiry
      from product_variants v
      join products p on p.id = v.product_id
      left join variant_branch_prices bp on bp.variant_id = v.id and bp.branch_id = ${branchId}::uuid
      where v.tenant_id = ${ctx.tenantId}::uuid and v.id in (${sql.join(
        unique.map((i) => sql`${i}::uuid`),
        sql`, `,
      )})`);
    const map = new Map<string, SellableVariant>();
    for (const r of rows)
      map.set(r.id, {
        id: r.id,
        sku: r.sku,
        description: r.variant_name ? `${r.product_name} ${r.variant_name}` : r.product_name,
        price: Number(r.price),
        taxClass: r.tax_class,
        kind: r.kind,
        trackExpiry: r.track_expiry,
      });
    for (const i of unique)
      if (!map.has(i)) throw new AppError('not_found', 'A product was not found.', { variantId: i });
    return map;
  }
}

/** Whether another member of the caller's tenant holds a permission (owners hold all). */
function userHas(ctx: TenantCtx, userId: string, permission: string) {
  return sql`exists (select 1 from memberships m
    where m.tenant_id = ${ctx.tenantId}::uuid and m.user_id = ${userId}::uuid and m.status = 'active'
      and (m.is_owner or exists (select 1 from membership_roles mr join role_permissions rp on rp.role_id = mr.role_id
                                 where mr.membership_id = m.id and rp.permission_key = ${permission})))`;
}

@Controller()
export class OfflineController {
  constructor(@Inject(OfflineService) private readonly svc: OfflineService) {}

  @Get('pos/terminals/:id/invoice-blocks')
  blocks(@Param('id', new ZodPipe(uuid)) id: string, @Req() req: AppRequest) {
    return this.svc.blocks(req, id);
  }

  @Post('pos/terminals/:id/invoice-blocks')
  @HttpCode(200)
  ensure(@Param('id', new ZodPipe(uuid)) id: string, @Req() req: AppRequest) {
    return this.svc.ensureBlocks(req, id);
  }

  @Get('pos/terminals/:id/number-cancellations')
  cancellations(@Param('id', new ZodPipe(uuid)) id: string, @Req() req: AppRequest) {
    return this.svc.cancellations(req, id);
  }

  @Post('pos/terminals/:id/number-cancellations')
  @RequireIdempotency()
  cancel(
    @Param('id', new ZodPipe(uuid)) id: string,
    @Body(new ZodPipe(cancelNumbersRequest)) body: CancelNumbers,
    @Req() req: AppRequest,
  ) {
    return this.svc.cancelNumbers(req, id, body);
  }

  @Get('pos/terminals/:id/offline-pack')
  pack(@Param('id', new ZodPipe(uuid)) id: string, @Req() req: AppRequest) {
    return this.svc.pack(req, id);
  }

  @Post('pos/offline-sales')
  @HttpCode(200)
  @RequireIdempotency()
  sync(@Body(new ZodPipe(syncSalesRequest)) body: z.infer<typeof syncSalesRequest>, @Req() req: AppRequest) {
    return this.svc.sync(req, body.sales);
  }
}
