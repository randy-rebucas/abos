import { Body, Controller, Get, HttpCode, Inject, Injectable, Param, Post, Query, Req } from '@nestjs/common';
import {
  createSaleRequest,
  formatDocNo,
  type LoyaltySettings,
  type PosItem,
  posItemQuery,
  type PosSettings,
  type Quote,
  quoteRequest,
  REFERENCE_REQUIRED,
  type Receipt,
  type Sale,
  saleQuery,
  uuid,
  voidSaleRequest,
} from '@abos/contracts';
import { appendAudit, emitEvent, type Tx } from '@abos/database';
import { sql } from 'drizzle-orm';
import type { z } from 'zod';
import { RequireIdempotency } from '../common/decorators.js';
import { AppError } from '../common/errors.js';
import type { AppRequest } from '../common/request.js';
import { type TenantCtx, TenantScope } from '../common/tenant-scope.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { postSale, postSaleVoid } from '../finance/posting.js';
import { idCursor, LedgerService, qtyText, toMilli } from '../inventory/ledger.js';
import {
  businessDate,
  iso,
  loadSettings,
  loadTerminal,
  lockKey,
  nextPosNumber,
  openSessionOf,
  POS,
  type TerminalRow,
} from './common.js';
import {
  applyPayments,
  type LineResult,
  type PaymentsResult,
  priceLine,
  type TaxClass,
  totals,
} from './pricing.js';
import {
  addDays,
  type CustomerRow,
  hasFeature,
  loadCustomerRow,
  loadLoyalty,
  postAccount,
  postPoints,
} from '../crm/common.js';
import { priceListTiers, tierPrice } from '../crm/price-lists.js';
import { openShortfalls } from './exceptions.js';
import { promotionsFor } from './promotions.js';

type QuoteInput = z.infer<typeof quoteRequest>;
type CreateSale = z.infer<typeof createSaleRequest>;
type SaleQuery = z.infer<typeof saleQuery>;

const READ = ['pos.read', 'pos.sell'] as const;

export interface SellableVariant {
  id: string;
  sku: string;
  description: string;
  price: number;
  taxClass: TaxClass;
  kind: 'product' | 'service';
  trackExpiry: boolean;
}

interface Priced {
  settings: PosSettings;
  terminal: TerminalRow;
  variants: Map<string, SellableVariant>;
  /** The customer on the sale, and the loyalty rules when loyalty is on. */
  customer: CustomerRow | null;
  loyalty: LoyaltySettings | null;
  lines: {
    input: QuoteInput['lines'][number];
    variant: SellableVariant;
    unitPrice: number;
    priceListId: string | null;
    result: LineResult;
  }[];
}

/** How a sale with a customer is paid with points or on account, and the points it earns. */
interface Tenders {
  pointsPay: number;
  pointsRedeemed: number;
  accountPay: number;
  pointsEarned: number;
}

/**
 * Sales (spec §3.1). The API prices every sale itself (ADR-022): branch price, best promotion or
 * a permitted manual discount, senior citizen and PWD discount, VAT. Completing a sale issues the
 * terminal's next invoice number, takes the stock out through the ledger (first expiry first) and
 * records the payments, all in one transaction. Voiding puts the same stock back at the same cost.
 */
@Injectable()
export class SalesService {
  constructor(
    @Inject(TenantScope) private readonly scope: TenantScope,
    @Inject(LedgerService) private readonly ledger: LedgerService,
  ) {}

  quote(req: AppRequest, input: QuoteInput): Promise<Quote> {
    return this.scope.run(
      req,
      'pos.sell',
      async (tx, ctx) => {
        const priced = await this.price(tx, ctx, input);
        return quoteOf(priced);
      },
      POS,
    );
  }

  create(req: AppRequest, input: CreateSale): Promise<Sale> {
    return this.scope.run(
      req,
      'pos.sell',
      async (tx, ctx) => {
        if (input.clientUuid) {
          const seen = await this.byClientUuid(tx, ctx, input.clientUuid);
          if (seen) return this.load(tx, ctx, seen);
        }
        const priced = await this.price(tx, ctx, input);
        const { settings, terminal, customer } = priced;
        const session = await openSessionOf(tx, ctx, terminal.id);
        const sum = totals(priced.lines.map((l) => l.result));
        const paid = checkPayments(settings, sum.total, input.payments);
        const tenders = await this.tenders(tx, priced, sum.total, input.payments);

        // An offline terminal numbers every sale from its blocks, online or not (ADR-023).
        const offlineTerminal = await isOfflineTerminal(tx, terminal.id);
        if (offlineTerminal !== (input.invoiceNo !== undefined))
          throw new AppError(
            'validation_failed',
            offlineTerminal
              ? 'This terminal numbers its own sales: send invoiceNo from its block.'
              : 'This terminal does not take invoice numbers from the till.',
          );
        if (offlineTerminal) await lockKey(tx, terminal.id);
        const invoiceNo = input.invoiceNo ?? (await nextPosNumber(tx, terminal.id, 'invoice'));
        const recorded = await this.record(tx, ctx, {
          terminal,
          sessionId: session.id,
          invoiceNo,
          currency: settings.currency,
          customer:
            input.customer ??
            (customer ? { name: customer.name, tin: customer.tin, address: customer.address } : null),
          customerId: customer?.id ?? null,
          pointsEarned: tenders.pointsEarned,
          pointsRedeemed: tenders.pointsRedeemed,
          scPwd: input.scPwd,
          lines: priced.lines.map((l) => ({
            variant: l.variant,
            milli: toMilli(l.input.quantity),
            lotId: l.input.lotId,
            unitPrice: l.unitPrice,
            priceListId: l.priceListId,
            result: l.result,
          })),
          sum,
          paid,
          offline: false,
          soldAt: null,
          clientUuid: input.clientUuid ?? null,
          createdBy: ctx.userId,
          allowShortfall: false,
        });

        // Loyalty and the customer's account, in the same transaction (ADR-024). Redeeming first
        // checks the points the customer holds before this sale's points are added.
        if (customer) {
          if (tenders.pointsRedeemed > 0)
            await postPoints(tx, {
              customerId: customer.id,
              kind: 'redeem',
              points: -tenders.pointsRedeemed,
              saleId: recorded.saleId,
            });
          if (tenders.pointsEarned > 0)
            await postPoints(tx, {
              customerId: customer.id,
              kind: 'earn',
              points: tenders.pointsEarned,
              saleId: recorded.saleId,
            });
          if (tenders.accountPay > 0)
            await postAccount(tx, {
              customerId: customer.id,
              kind: 'charge',
              amount: tenders.accountPay,
              saleId: recorded.saleId,
              dueDate: addDays(await businessDate(tx, terminal.branch_id), customer.payment_terms_days),
            });
        }

        await appendAudit(tx, {
          tenantId: ctx.tenantId,
          actorUserId: ctx.userId,
          action: 'sale.completed',
          entityType: 'sale',
          entityId: recorded.saleId,
          metadata: {
            invoiceNo,
            terminalId: terminal.id,
            total: sum.total,
            lines: priced.lines.length,
            manualDiscounts: priced.lines.filter((l) => l.result.discountKind === 'manual').length,
            scPwd: input.scPwd?.kind ?? null,
            customerId: customer?.id ?? null,
            pointsEarned: tenders.pointsEarned,
            pointsRedeemed: tenders.pointsRedeemed,
            charged: tenders.accountPay,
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
          customerId: customer?.id ?? null,
          pointsEarned: tenders.pointsEarned,
          pointsRedeemed: tenders.pointsRedeemed,
        });
        return this.load(tx, ctx, recorded.saleId);
      },
      POS,
    );
  }

  /** The sale a till already sent with this id, if any. */
  async byClientUuid(tx: Tx, ctx: TenantCtx, clientUuid: string): Promise<string | null> {
    const rows = await tx.execute<{ id: string }>(sql`
      select id from sales where tenant_id = ${ctx.tenantId}::uuid and client_uuid = ${clientUuid}::uuid`);
    return rows[0]?.id ?? null;
  }

  /**
   * Writes a priced sale: header, lines, stock out through the ledger, payments. With
   * allowShortfall (offline sales), stock the warehouse cannot cover is left unposted and returned
   * as shortfalls for the reconciliation queue, because the sale already happened.
   */
  async record(tx: Tx, ctx: TenantCtx, r: RecordInput): Promise<Recorded> {
    const sc = r.scPwd;
    const { sum, paid } = r;
    const rows = await tx.execute<{ id: string }>(sql`
      insert into sales (tenant_id, terminal_id, session_id, branch_id, warehouse_id, invoice_no, currency,
        customer_id, points_earned, points_redeemed, customer_name, customer_tin, customer_address, sc_pwd_kind, sc_pwd_id_number, sc_pwd_name, sc_pwd_tin,
        subtotal, discount_total, sc_pwd_discount, vat_exemption, vatable_sales, vat_amount, vat_exempt_sales,
        zero_rated_sales, total, tendered, change, offline, sold_at, client_uuid, synced_by, created_by)
      values (${ctx.tenantId}::uuid, ${r.terminal.id}::uuid, ${r.sessionId}::uuid, ${r.terminal.branch_id}::uuid,
        ${r.terminal.warehouse_id}::uuid, ${r.invoiceNo}, ${r.currency},
        ${r.customerId}::uuid, ${r.pointsEarned}, ${r.pointsRedeemed}, ${r.customer?.name ?? null}, ${r.customer?.tin ?? null}, ${r.customer?.address ?? null},
        ${sc?.kind ?? null}, ${sc?.idNumber ?? null}, ${sc?.name ?? null}, ${sc?.tin ?? null},
        ${sum.subtotal}, ${sum.discountTotal}, ${sum.scPwdDiscount}, ${sum.vatExemption}, ${sum.vatableSales},
        ${sum.vatAmount}, ${sum.vatExemptSales}, ${sum.zeroRatedSales}, ${sum.total},
        ${paid.tendered}, ${paid.change}, ${r.offline}, coalesce(${r.soldAt}::timestamptz, now()),
        ${r.clientUuid}::uuid, ${r.offline ? ctx.userId : null}::uuid, ${r.createdBy}::uuid)
      returning id`);
    const saleId = rows[0]!.id;

    let cost = 0;
    const shortfalls: Recorded['shortfalls'] = [];
    for (const [i, l] of r.lines.entries()) {
      const x = l.result;
      const lineRows = await tx.execute<{ id: string }>(sql`
        insert into sale_lines (tenant_id, sale_id, line_no, variant_id, sku, description, quantity, unit_price,
          gross, discount_kind, promotion_id, price_list_id, discount, vat_exemption, net, tax_class, vatable, vat, vat_exempt,
          zero_rated)
        values (${ctx.tenantId}::uuid, ${saleId}::uuid, ${i + 1}, ${l.variant.id}::uuid, ${l.variant.sku},
          ${l.variant.description}, ${qtyText(l.milli)}::numeric, ${l.unitPrice}, ${x.gross},
          ${x.discountKind}, ${x.promotionId}::uuid, ${l.priceListId}::uuid, ${x.discount}, ${x.vatExemption}, ${x.net}, ${x.taxClass},
          ${x.vatable}, ${x.vat}, ${x.vatExempt}, ${x.zeroRated})
        returning id`);
      const saleLineId = lineRows[0]!.id;
      if (l.variant.kind !== 'product') continue;
      const lotId = l.variant.trackExpiry ? l.lotId : null;
      let take = l.milli;
      if (r.allowShortfall) {
        const onHand = await this.ledger.onHand(tx, ctx, l.variant.id, r.terminal.warehouse_id, lotId);
        take = Math.max(0, Math.min(l.milli, onHand));
        if (take < l.milli) shortfalls.push({ saleLineId, variantId: l.variant.id, milli: l.milli - take });
      }
      if (take === 0) continue;
      const moved = await this.ledger.remove(tx, ctx, {
        variantId: l.variant.id,
        warehouseId: r.terminal.warehouse_id,
        lotId,
        trackExpiry: l.variant.trackExpiry,
        type: 'sale',
        milli: take,
        sourceType: 'sale',
        sourceId: saleId,
        sourceLineId: saleLineId,
      });
      cost -= moved.reduce((a, m) => a + m.value, 0);
    }
    for (const p of paid.applied) {
      await tx.execute(sql`
        insert into sale_payments (tenant_id, sale_id, method, amount, tendered, reference)
        values (${ctx.tenantId}::uuid, ${saleId}::uuid, ${p.method}, ${p.amount}, ${p.tendered}, ${p.reference})`);
    }
    await postSale(tx, ctx, saleId);
    return { saleId, cost, shortfalls };
  }

  /** Voids a sale while its cash session is still open (before the X and Z readings). */
  void(req: AppRequest, id: string, reason: string): Promise<Sale> {
    return this.scope.run(
      req,
      'pos.void',
      async (tx, ctx) => {
        await lockKey(tx, id);
        // Hold the session open while voiding, so its close counts the drawer after the void.
        const sid = await tx.execute<{ session_id: string }>(
          sql`select session_id from sales where tenant_id = ${ctx.tenantId}::uuid and id = ${id}::uuid`,
        );
        if (sid[0])
          await tx.execute(
            sql`select pg_advisory_xact_lock_shared(hashtextextended(${sid[0].session_id}, 0))`,
          );
        const rows = await tx.execute<{
          status: string;
          session_status: string;
          terminal_id: string;
          total: string;
          returns: string;
        }>(sql`
          select s.status, cs.status as session_status, s.terminal_id, s.total,
                 (select count(*) from sale_returns r where r.sale_id = s.id) as returns
          from sales s join cash_sessions cs on cs.id = s.session_id
          where s.tenant_id = ${ctx.tenantId}::uuid and s.id = ${id}::uuid`);
        const s = rows[0];
        if (!s) throw new AppError('not_found');
        if (s.status !== 'completed' || s.session_status !== 'open' || Number(s.returns) > 0)
          throw new AppError('sale_not_voidable');
        if ((await openShortfalls(tx, ctx, id)) > 0)
          throw new AppError('sale_not_voidable', 'Settle the stock shortfall on this sale first.');

        const moves = await tx.execute<{
          variant_id: string;
          warehouse_id: string;
          lot_id: string | null;
          quantity: string;
          value: string;
          source_line_id: string | null;
        }>(sql`
          select variant_id, warehouse_id, lot_id, quantity, value, source_line_id from inventory_movements
          where tenant_id = ${ctx.tenantId}::uuid and source_type = 'sale' and source_id = ${id}::uuid and type = 'sale'
          order by id`);
        let cost = 0;
        for (const m of moves) {
          const value = -Number(m.value);
          cost += value;
          await this.ledger.post(tx, {
            variantId: m.variant_id,
            warehouseId: m.warehouse_id,
            lotId: m.lot_id,
            type: 'sale_void',
            milli: -toMilli(m.quantity),
            inValue: value,
            sourceType: 'sale',
            sourceId: id,
            sourceLineId: m.source_line_id,
          });
        }
        await tx.execute(sql`
          update sales set status = 'voided', voided_at = now(), voided_by = ${ctx.userId}::uuid, void_reason = ${reason}
          where tenant_id = ${ctx.tenantId}::uuid and id = ${id}::uuid`);
        await this.reverseCustomer(tx, ctx, id);
        await postSaleVoid(tx, ctx, id);
        await appendAudit(tx, {
          tenantId: ctx.tenantId,
          actorUserId: ctx.userId,
          action: 'sale.voided',
          entityType: 'sale',
          entityId: id,
          metadata: { reason, total: Number(s.total) },
          ip: ctx.ip,
        });
        await emitEvent(tx, ctx.tenantId, 'sale.voided', {
          saleId: id,
          terminalId: s.terminal_id,
          total: Number(s.total),
          cost,
        });
        return this.load(tx, ctx, id);
      },
      POS,
    );
  }

  get(req: AppRequest, id: string): Promise<Sale> {
    return this.scope.run(req, READ, (tx, ctx) => this.load(tx, ctx, id), POS);
  }

  list(req: AppRequest, q: SaleQuery) {
    const cursor = idCursor(q.cursor);
    return this.scope.run(
      req,
      READ,
      async (tx, ctx) => {
        const term = q.q ? `%${q.q.replace(/[\\%_]/g, (c) => `\\${c}`)}%` : null;
        const digits = q.q && /^\d{1,10}$/.test(q.q) ? Number(q.q) : null;
        const rows = await tx.execute<HeadRow>(sql`${headSelect}
          where s.tenant_id = ${ctx.tenantId}::uuid and app_pos_visible(s.branch_id)
            ${q.terminalId ? sql`and s.terminal_id = ${q.terminalId}::uuid` : sql``}
            ${q.customerId ? sql`and s.customer_id = ${q.customerId}::uuid` : sql``}
            ${q.sessionId ? sql`and s.session_id = ${q.sessionId}::uuid` : sql``}
            ${q.branchId ? sql`and s.branch_id = ${q.branchId}::uuid` : sql``}
            ${q.status ? sql`and s.status = ${q.status}` : sql``}
            ${q.from ? sql`and s.sold_at >= ${q.from}::date` : sql``}
            ${q.to ? sql`and s.sold_at < ${q.to}::date + 1` : sql``}
            ${
              term
                ? sql`and (s.customer_name ilike ${term} or ${digits}::bigint = s.invoice_no
                    or exists (select 1 from sale_lines l where l.sale_id = s.id and l.sku ilike ${term}))`
                : sql``
            }
            ${cursor ? sql`and s.id < ${cursor}::uuid` : sql``}
          order by s.id desc limit ${q.limit + 1}`);
        const page = rows.slice(0, q.limit);
        return {
          items: page.map(head),
          nextCursor: rows.length > q.limit ? (page.at(-1)?.id ?? null) : null,
        };
      },
      POS,
    );
  }

  receipt(req: AppRequest, id: string): Promise<Receipt> {
    return this.scope.run(req, READ, (tx, ctx) => this.receiptOf(tx, ctx, id), POS);
  }

  /** The slip as printed, also used by the electronic journal. */
  async receiptOf(tx: Tx, ctx: TenantCtx, id: string): Promise<Receipt> {
    const s = await this.load(tx, ctx, id);
    const settings = await loadSettings(tx, ctx);
    const header = await receiptHeader(tx, ctx, s.terminalId, settings);
    return {
      kind: 'sale',
      ...header,
      number: s.invoiceNumber,
      originalInvoiceNumber: null,
      issuedAt: s.soldAt,
      cashierName: s.createdByName,
      customerName: s.customerName,
      customerTin: s.customerTin,
      customerAddress: s.customerAddress,
      scPwd: s.scPwd,
      lines: s.lines.map((l) => ({
        description: l.description,
        quantity: l.quantity,
        unitPrice: l.unitPrice,
        amount: l.gross,
        discount: l.discount + l.vatExemption,
        taxClass: l.taxClass,
      })),
      totals: totalsOf(s),
      payments: s.payments.map((p) => ({ method: p.method, amount: p.amount, reference: p.reference })),
      loyalty: s.customerId ? { pointsEarned: s.pointsEarned, pointsRedeemed: s.pointsRedeemed } : null,
      tendered: s.payments.reduce((a, p) => a + p.tendered, 0),
      change: s.change,
      voided: s.status === 'voided',
      footer: settings.receiptFooter,
    };
  }

  /** Items for the sell screen: exact barcode or SKU first, then name matches, with stock on hand. */
  lookup(req: AppRequest, q: z.infer<typeof posItemQuery>): Promise<{ items: PosItem[] }> {
    return this.scope.run(
      req,
      'pos.sell',
      async (tx, ctx) => {
        const terminal = await loadTerminal(tx, ctx, q.terminalId);
        const term = `%${q.q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
        const rows = await tx.execute<{
          id: string;
          product_id: string;
          sku: string;
          product_name: string;
          variant_name: string | null;
          price: string;
          tax_class: TaxClass;
          kind: 'product' | 'service';
          stock_unit: string;
          track_expiry: boolean;
          on_hand: string | null;
          exact: boolean;
        }>(sql`
          select v.id, p.id as product_id, v.sku, p.name as product_name, v.name as variant_name,
                 coalesce(bp.price, v.price) as price, p.tax_class, p.kind, p.stock_unit, p.track_expiry,
                 b.on_hand,
                 (upper(v.sku) = upper(${q.q}) or exists (select 1 from product_barcodes c
                    where c.variant_id = v.id and c.code = ${q.q})) as exact
          from product_variants v
          join products p on p.id = v.product_id
          left join variant_branch_prices bp on bp.variant_id = v.id and bp.branch_id = ${terminal.branch_id}::uuid
          left join inventory_balances b on b.variant_id = v.id and b.warehouse_id = ${terminal.warehouse_id}::uuid
          where v.tenant_id = ${ctx.tenantId}::uuid and v.status = 'active' and p.status = 'active'
            and (upper(v.sku) = upper(${q.q})
              or exists (select 1 from product_barcodes c where c.variant_id = v.id and c.code = ${q.q})
              or p.name ilike ${term} or v.name ilike ${term} or v.sku ilike ${term})
          order by exact desc, p.name, v.sku
          limit ${q.limit}`);
        return {
          items: rows.map((r) => ({
            variantId: r.id,
            productId: r.product_id,
            sku: r.sku,
            productName: r.product_name,
            variantName: r.variant_name,
            price: Number(r.price),
            taxClass: r.tax_class,
            kind: r.kind,
            stockUnit: r.stock_unit,
            trackExpiry: r.track_expiry,
            onHand: r.kind === 'product' ? Number(r.on_hand ?? 0) : null,
            exact: r.exact,
          })),
        };
      },
      POS,
    );
  }

  /** Prices a cart at a terminal. Refuses what cannot be sold or discounted by this caller. */
  private async price(tx: Tx, ctx: TenantCtx, input: QuoteInput): Promise<Priced> {
    const settings = await loadSettings(tx, ctx);
    const terminal = await loadTerminal(tx, ctx, input.terminalId, { active: true });
    const ids = [...new Set(input.lines.map((l) => l.variantId))];
    const rows = await tx.execute<{
      id: string;
      sku: string;
      product_name: string;
      variant_name: string | null;
      price: string;
      tax_class: TaxClass;
      kind: 'product' | 'service';
      track_expiry: boolean;
      sellable: boolean;
    }>(sql`
      select v.id, v.sku, p.name as product_name, v.name as variant_name, coalesce(bp.price, v.price) as price,
             p.tax_class, p.kind, p.track_expiry, (v.status = 'active' and p.status = 'active') as sellable
      from product_variants v
      join products p on p.id = v.product_id
      left join variant_branch_prices bp on bp.variant_id = v.id and bp.branch_id = ${terminal.branch_id}::uuid
      where v.tenant_id = ${ctx.tenantId}::uuid and v.id in (${sql.join(
        ids.map((i) => sql`${i}::uuid`),
        sql`, `,
      )})`);
    const variants = new Map<string, SellableVariant>();
    for (const r of rows) {
      if (!r.sellable) throw new AppError('validation_failed', `${r.sku} is archived.`, { sku: r.sku });
      variants.set(r.id, {
        id: r.id,
        sku: r.sku,
        description: r.variant_name ? `${r.product_name} ${r.variant_name}` : r.product_name,
        price: Number(r.price),
        taxClass: r.tax_class,
        kind: r.kind,
        trackExpiry: r.track_expiry,
      });
    }
    for (const i of ids)
      if (!variants.has(i)) throw new AppError('not_found', 'A product was not found.', { variantId: i });

    if (input.lines.some((l) => l.scPwd)) {
      if (!settings.scPwdEnabled)
        throw new AppError('validation_failed', 'Senior citizen and PWD discounts are not turned on.');
      if (!input.scPwd)
        throw new AppError('validation_failed', 'Enter the senior citizen or PWD ID for the discount.');
    }
    if (input.lines.some((l) => l.discount && !l.scPwd)) {
      const perms = await this.scope.permissions(tx);
      if (!perms.has('pos.discount')) throw new AppError('forbidden', 'Manual discounts need pos.discount.');
    }
    for (const l of input.lines)
      if (l.lotId && !variants.get(l.variantId)!.trackExpiry)
        throw new AppError('validation_failed', 'This product does not track lots.');

    let customer: CustomerRow | null = null;
    if (input.customerId) {
      if (!(await hasFeature(tx, 'crm')))
        throw new AppError('feature_not_in_plan', undefined, { feature: 'crm' });
      customer = await loadCustomerRow(tx, ctx, input.customerId, { active: true });
    }
    const tiers =
      customer?.price_list_id && (await hasFeature(tx, 'wholesale'))
        ? await priceListTiers(tx, ctx, customer.price_list_id, ids)
        : new Map<string, { minMilli: number; price: number }[]>();
    const loyalty = customer ? await loadLoyalty(tx, ctx) : null;

    const promos = await promotionsFor(
      tx,
      ctx,
      ids,
      terminal.branch_id,
      await businessDate(tx, terminal.branch_id),
    );
    const tax = {
      vatRegistered: settings.vatRegistered,
      vatRateBp: settings.vatRateBp,
      scPwdRateBp: settings.scPwdRateBp,
    };
    const lines = input.lines.map((l) => {
      const variant = variants.get(l.variantId)!;
      const milli = toMilli(l.quantity);
      // A customer's price list replaces the branch price; promotions do not apply on top of it.
      const listPrice = tierPrice(tiers.get(l.variantId), milli);
      const result = priceLine(
        {
          milli,
          unitPrice: listPrice ?? variant.price,
          taxClass: variant.taxClass,
          manual: l.scPwd ? null : l.discount,
          scPwd: l.scPwd,
          promotions: listPrice === null ? (promos.get(l.variantId) ?? []) : [],
        },
        tax,
      );
      return {
        input: l,
        variant,
        unitPrice: listPrice ?? variant.price,
        priceListId: listPrice === null ? null : customer!.price_list_id,
        result,
      };
    });
    return { settings, terminal, variants, customer, loyalty: loyalty?.enabled ? loyalty : null, lines };
  }

  /** Checks points and account payments, and works out the points the sale earns. */
  private async tenders(
    tx: Tx,
    priced: Priced,
    total: number,
    payments: CreateSale['payments'],
  ): Promise<Tenders> {
    const { customer, loyalty } = priced;
    const pointsPay = payments.filter((p) => p.method === 'points').reduce((a, p) => a + p.amount, 0);
    const accountPay = payments.filter((p) => p.method === 'account').reduce((a, p) => a + p.amount, 0);
    if ((pointsPay > 0 || accountPay > 0) && !customer)
      throw new AppError('payment_invalid', 'Attach a customer to pay with points or on account.');
    let pointsRedeemed = 0;
    if (pointsPay > 0) {
      if (!loyalty) throw new AppError('payment_invalid', 'Loyalty points are not turned on.');
      if (pointsPay % loyalty.pointValue !== 0)
        throw new AppError('payment_invalid', 'Pay a whole number of points.', {
          pointValue: loyalty.pointValue,
        });
      pointsRedeemed = pointsPay / loyalty.pointValue;
      if (pointsRedeemed < loyalty.minRedeemPoints)
        throw new AppError('payment_invalid', `Redeem at least ${loyalty.minRedeemPoints} points at a time.`);
    }
    if (accountPay > 0 && !(await hasFeature(tx, 'wholesale')))
      throw new AppError('feature_not_in_plan', undefined, { feature: 'wholesale' });
    const pointsEarned = loyalty ? Math.floor((total - pointsPay) / loyalty.earnAmount) : 0;
    return { pointsPay, pointsRedeemed, accountPay, pointsEarned };
  }

  /** Voiding a sale gives back the points redeemed, takes back the points earned and cancels the charge. */
  private async reverseCustomer(tx: Tx, ctx: TenantCtx, saleId: string): Promise<void> {
    const rows = await tx.execute<{
      customer_id: string | null;
      points_earned: number;
      points_redeemed: number;
    }>(sql`
      select customer_id, points_earned, points_redeemed from sales
      where tenant_id = ${ctx.tenantId}::uuid and id = ${saleId}::uuid`);
    const s = rows[0];
    if (!s?.customer_id) return;
    const charges = await tx.execute<{ id: string; amount: string }>(sql`
      select id, amount from customer_account_entries
      where tenant_id = ${ctx.tenantId}::uuid and sale_id = ${saleId}::uuid and kind = 'charge'`);
    for (const c of charges)
      await postAccount(tx, {
        customerId: s.customer_id,
        kind: 'void',
        amount: -Number(c.amount),
        saleId,
        appliesTo: c.id,
      });
    if (s.points_earned > 0)
      await postPoints(tx, {
        customerId: s.customer_id,
        kind: 'earn_reversal',
        points: -s.points_earned,
        saleId,
      });
    if (s.points_redeemed > 0)
      await postPoints(tx, {
        customerId: s.customer_id,
        kind: 'redeem_refund',
        points: s.points_redeemed,
        saleId,
      });
  }

  private async load(tx: Tx, ctx: TenantCtx, id: string): Promise<Sale> {
    const rows = await tx.execute<HeadRow & DetailRow>(sql`${headSelect}
      where s.tenant_id = ${ctx.tenantId}::uuid and s.id = ${id}::uuid and app_pos_visible(s.branch_id)`);
    const r = rows[0];
    if (!r) throw new AppError('not_found');
    const lines = await tx.execute<{
      id: string;
      line_no: number;
      variant_id: string;
      sku: string;
      description: string;
      quantity: string;
      unit_price: string;
      gross: string;
      discount_kind: Sale['lines'][number]['discountKind'];
      promotion_id: string | null;
      promotion_name: string | null;
      price_list_id: string | null;
      discount: string;
      vat_exemption: string;
      net: string;
      tax_class: TaxClass;
      vatable: string;
      vat: string;
      vat_exempt: string;
      zero_rated: string;
      returned: string;
      cost: string;
    }>(sql`
      select l.id, l.line_no, l.variant_id, l.sku, l.description, l.quantity, l.unit_price, l.gross, l.discount_kind,
             l.promotion_id, pr.name as promotion_name, l.price_list_id, l.discount, l.vat_exemption, l.net, l.tax_class, l.vatable,
             l.vat, l.vat_exempt, l.zero_rated,
             (select coalesce(sum(rl.quantity), 0) from sale_return_lines rl where rl.sale_line_id = l.id) as returned,
             (select coalesce(-sum(m.value), 0) from inventory_movements m
               where m.source_type = 'sale' and m.source_id = l.sale_id and m.source_line_id = l.id
                 and m.type = 'sale') as cost
      from sale_lines l left join promotions pr on pr.id = l.promotion_id
      where l.tenant_id = ${ctx.tenantId}::uuid and l.sale_id = ${id}::uuid
      order by l.line_no`);
    const payments = await tx.execute<{
      id: string;
      method: Sale['payments'][number]['method'];
      amount: string;
      tendered: string;
      reference: string | null;
    }>(sql`
      select id, method, amount, tendered, reference from sale_payments
      where tenant_id = ${ctx.tenantId}::uuid and sale_id = ${id}::uuid order by id`);
    const returns = await tx.execute<{ id: string }>(sql`
      select id from sale_returns where tenant_id = ${ctx.tenantId}::uuid and sale_id = ${id}::uuid order by id`);
    return {
      ...head(r),
      warehouseId: r.warehouse_id,
      customerTin: r.customer_tin,
      customerAddress: r.customer_address,
      scPwd: r.sc_pwd_kind
        ? { kind: r.sc_pwd_kind, idNumber: r.sc_pwd_id_number!, name: r.sc_pwd_name!, tin: r.sc_pwd_tin }
        : null,
      lines: lines.map((l) => ({
        id: l.id,
        lineNo: l.line_no,
        variantId: l.variant_id,
        sku: l.sku,
        description: l.description,
        quantity: Number(l.quantity),
        unitPrice: Number(l.unit_price),
        gross: Number(l.gross),
        discountKind: l.discount_kind,
        promotionId: l.promotion_id,
        promotionName: l.promotion_name,
        priceListId: l.price_list_id,
        discount: Number(l.discount),
        vatExemption: Number(l.vat_exemption),
        net: Number(l.net),
        taxClass: l.tax_class,
        vatable: Number(l.vatable),
        vat: Number(l.vat),
        vatExempt: Number(l.vat_exempt),
        zeroRated: Number(l.zero_rated),
        returnedQuantity: Number(l.returned),
        cost: Number(l.cost),
      })),
      payments: payments.map((p) => ({
        id: p.id,
        method: p.method,
        amount: Number(p.amount),
        tendered: Number(p.tendered),
        reference: p.reference,
      })),
      pointsEarned: r.points_earned,
      pointsRedeemed: r.points_redeemed,
      voidedAt: iso(r.voided_at),
      voidedByName: r.voided_by_name,
      voidReason: r.void_reason,
      returnIds: returns.map((x) => x.id),
    };
  }
}

export interface RecordLine {
  variant: SellableVariant;
  milli: number;
  lotId: string | null;
  unitPrice: number;
  priceListId: string | null;
  result: LineResult;
}

export interface RecordInput {
  terminal: TerminalRow;
  sessionId: string;
  invoiceNo: number;
  currency: string;
  customer: CreateSale['customer'];
  customerId: string | null;
  pointsEarned: number;
  pointsRedeemed: number;
  scPwd: CreateSale['scPwd'];
  lines: RecordLine[];
  sum: ReturnType<typeof totals>;
  paid: PaymentsResult;
  offline: boolean;
  soldAt: string | null;
  clientUuid: string | null;
  createdBy: string;
  allowShortfall: boolean;
}

export interface Recorded {
  saleId: string;
  cost: number;
  shortfalls: { saleLineId: string; variantId: string; milli: number }[];
}

/** Checks payment methods and references, then applies the payments to the total. */
export function checkPayments(
  settings: PosSettings,
  total: number,
  payments: CreateSale['payments'],
): PaymentsResult {
  for (const p of payments) {
    // Points and account are checked against the customer (SalesService.tenders), not the settings.
    if (p.method === 'points' || p.method === 'account') continue;
    if (!settings.paymentMethods.includes(p.method))
      throw new AppError('payment_invalid', `${p.method} is not accepted here.`, { method: p.method });
    if ((REFERENCE_REQUIRED as readonly string[]).includes(p.method) && !p.reference)
      throw new AppError('payment_invalid', 'Enter the reference number for this payment.', {
        method: p.method,
      });
  }
  const paid = applyPayments(total, payments);
  if (!paid.ok)
    throw paid.reason === 'short'
      ? new AppError('payment_short', undefined, { total })
      : new AppError('payment_invalid', 'Card and e-wallet payments cannot exceed the amount due.');
  return paid.result;
}

export async function isOfflineTerminal(tx: Tx, terminalId: string): Promise<boolean> {
  const rows = await tx.execute<{ o: boolean }>(
    sql`select offline_enabled as o from pos_terminals where id = ${terminalId}::uuid`,
  );
  return rows[0]?.o ?? false;
}

/** Business name, TIN, branch and BIR machine details printed at the top of every slip. */
export async function receiptHeader(tx: Tx, ctx: TenantCtx, terminalId: string, settings: PosSettings) {
  const rows = await tx.execute<{
    tenant_name: string;
    branch_name: string;
    branch_address: string | null;
    code: string;
    machine_id: string | null;
    serial_number: string | null;
    ptu_number: string | null;
    ptu_date: string | null;
  }>(sql`
    select tn.name as tenant_name, b.name as branch_name, b.address as branch_address, t.code, t.machine_id,
           t.serial_number, t.ptu_number, t.ptu_date::text as ptu_date
    from pos_terminals t join branches b on b.id = t.branch_id join tenants tn on tn.id = t.tenant_id
    where t.tenant_id = ${ctx.tenantId}::uuid and t.id = ${terminalId}::uuid`);
  const r = rows[0]!;
  return {
    registeredName: settings.registeredName ?? r.tenant_name,
    tin: settings.tin,
    vatRegistered: settings.vatRegistered,
    businessAddress: settings.businessAddress,
    branchName: r.branch_name,
    branchAddress: r.branch_address,
    terminalCode: r.code,
    machineId: r.machine_id,
    serialNumber: r.serial_number,
    ptuNumber: r.ptu_number,
    ptuDate: r.ptu_date,
  };
}

function quoteOf(p: Priced): Quote {
  return {
    currency: p.settings.currency,
    ...totals(p.lines.map((l) => l.result)),
    lines: p.lines.map((l) => ({
      variantId: l.variant.id,
      sku: l.variant.sku,
      description: l.variant.description,
      quantity: l.input.quantity,
      unitPrice: l.unitPrice,
      priceListId: l.priceListId,
      ...l.result,
    })),
    customerId: p.customer?.id ?? null,
    loyalty: p.loyalty
      ? {
          earnAmount: p.loyalty.earnAmount,
          pointValue: p.loyalty.pointValue,
          minRedeemPoints: p.loyalty.minRedeemPoints,
        }
      : null,
  };
}

function totalsOf(s: Sale) {
  return {
    currency: s.currency,
    subtotal: s.subtotal,
    discountTotal: s.discountTotal,
    scPwdDiscount: s.scPwdDiscount,
    vatExemption: s.vatExemption,
    vatableSales: s.vatableSales,
    vatAmount: s.vatAmount,
    vatExemptSales: s.vatExemptSales,
    zeroRatedSales: s.zeroRatedSales,
    total: s.total,
  };
}

interface HeadRow extends Record<string, unknown> {
  id: string;
  invoice_no: string;
  terminal_id: string;
  terminal_code: string;
  branch_id: string;
  session_id: string;
  status: Sale['status'];
  currency: string;
  customer_id: string | null;
  customer_name: string | null;
  subtotal: string;
  discount_total: string;
  sc_pwd_discount: string;
  vat_exemption: string;
  vatable_sales: string;
  vat_amount: string;
  vat_exempt_sales: string;
  zero_rated_sales: string;
  total: string;
  change: string;
  returned_total: string;
  sold_at: string;
  offline: boolean;
  created_at: string;
  created_by_name: string | null;
}

interface DetailRow {
  warehouse_id: string;
  points_earned: number;
  points_redeemed: number;
  customer_tin: string | null;
  customer_address: string | null;
  sc_pwd_kind: 'senior' | 'pwd' | null;
  sc_pwd_id_number: string | null;
  sc_pwd_name: string | null;
  sc_pwd_tin: string | null;
  voided_at: string | null;
  voided_by_name: string | null;
  void_reason: string | null;
}

const headSelect = sql`
  select s.id, s.invoice_no, s.terminal_id, t.code as terminal_code, s.branch_id, s.session_id, s.status, s.currency,
         s.customer_id, s.points_earned, s.points_redeemed, s.customer_name, s.subtotal, s.discount_total, s.sc_pwd_discount, s.vat_exemption, s.vatable_sales,
         s.vat_amount, s.vat_exempt_sales, s.zero_rated_sales, s.total, s.change, s.created_at, s.sold_at, s.offline,
         u.name as created_by_name, s.warehouse_id, s.customer_tin, s.customer_address, s.sc_pwd_kind,
         s.sc_pwd_id_number, s.sc_pwd_name, s.sc_pwd_tin, s.voided_at, vu.name as voided_by_name, s.void_reason,
         (select coalesce(sum(r.refund_total), 0) from sale_returns r where r.sale_id = s.id) as returned_total
  from sales s
  join pos_terminals t on t.id = s.terminal_id
  left join users u on u.id = s.created_by
  left join users vu on vu.id = s.voided_by`;

function head(r: HeadRow) {
  return {
    id: r.id,
    invoiceNumber: formatDocNo(Number(r.invoice_no)),
    terminalId: r.terminal_id,
    terminalCode: r.terminal_code,
    branchId: r.branch_id,
    sessionId: r.session_id,
    status: r.status,
    currency: r.currency,
    customerId: r.customer_id,
    customerName: r.customer_name,
    subtotal: Number(r.subtotal),
    discountTotal: Number(r.discount_total),
    scPwdDiscount: Number(r.sc_pwd_discount),
    vatExemption: Number(r.vat_exemption),
    vatableSales: Number(r.vatable_sales),
    vatAmount: Number(r.vat_amount),
    vatExemptSales: Number(r.vat_exempt_sales),
    zeroRatedSales: Number(r.zero_rated_sales),
    total: Number(r.total),
    change: Number(r.change),
    returnedTotal: Number(r.returned_total),
    soldAt: iso(r.sold_at)!,
    offline: r.offline,
    createdAt: iso(r.created_at)!,
    createdByName: r.created_by_name,
  };
}

@Controller()
export class SalesController {
  constructor(@Inject(SalesService) private readonly svc: SalesService) {}

  @Get('pos/items')
  lookup(@Query(new ZodPipe(posItemQuery)) q: z.infer<typeof posItemQuery>, @Req() req: AppRequest) {
    return this.svc.lookup(req, q);
  }

  @Post('sales/quote')
  @HttpCode(200)
  quote(@Body(new ZodPipe(quoteRequest)) body: QuoteInput, @Req() req: AppRequest) {
    return this.svc.quote(req, body);
  }

  @Get('sales')
  list(@Query(new ZodPipe(saleQuery)) q: SaleQuery, @Req() req: AppRequest) {
    return this.svc.list(req, q);
  }

  @Post('sales')
  @RequireIdempotency()
  create(@Body(new ZodPipe(createSaleRequest)) body: CreateSale, @Req() req: AppRequest) {
    return this.svc.create(req, body);
  }

  @Get('sales/:id')
  get(@Param('id', new ZodPipe(uuid)) id: string, @Req() req: AppRequest) {
    return this.svc.get(req, id);
  }

  @Get('sales/:id/receipt')
  receipt(@Param('id', new ZodPipe(uuid)) id: string, @Req() req: AppRequest) {
    return this.svc.receipt(req, id);
  }

  @Post('sales/:id/void')
  @HttpCode(200)
  @RequireIdempotency()
  void(
    @Param('id', new ZodPipe(uuid)) id: string,
    @Body(new ZodPipe(voidSaleRequest)) body: z.infer<typeof voidSaleRequest>,
    @Req() req: AppRequest,
  ) {
    return this.svc.void(req, id, body.reason);
  }
}
