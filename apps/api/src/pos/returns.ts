import { Body, Controller, Get, Inject, Injectable, Param, Post, Req } from '@nestjs/common';
import {
  refundRequest,
  formatDocNo,
  REFERENCE_REQUIRED,
  type Receipt,
  type SaleReturn,
  uuid,
} from '@abos/contracts';
import { appendAudit, emitEvent, type Tx } from '@abos/database';
import { sql } from 'drizzle-orm';
import type { z } from 'zod';
import { RequireIdempotency } from '../common/decorators.js';
import { AppError } from '../common/errors.js';
import type { AppRequest } from '../common/request.js';
import { type TenantCtx, TenantScope } from '../common/tenant-scope.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { LedgerService, qtyText, toMilli } from '../inventory/ledger.js';
import { postAccount, postPoints } from '../crm/common.js';
import { postSaleReturn } from '../finance/posting.js';
import { createBatch, LivestockLedger, loadListings } from '../livestock/common.js';
import {
  businessDate,
  iso,
  loadSettings,
  loadTerminal,
  lockKey,
  openShortfalls,
  nextPosNumber,
  openSessionOf,
  POS,
} from './common.js';
import { mulDiv, refundShare } from './pricing.js';
import { receiptHeader } from './sales.js';

type CreateReturn = z.infer<typeof refundRequest> & { saleId: string };

const READ = ['pos.read', 'pos.sell', 'pos.refund'] as const;

/**
 * Sales returns and refunds (spec §3.1). A return has its own per-terminal number, refunds each
 * line's share of what was paid (VAT included, so the VAT breakdown is reversed too) and, unless the
 * goods are damaged, puts them back into the returning terminal's warehouse at the cost they left at.
 */
@Injectable()
export class ReturnsService {
  constructor(
    @Inject(TenantScope) private readonly scope: TenantScope,
    @Inject(LedgerService) private readonly ledger: LedgerService,
    @Inject(LivestockLedger) private readonly livestock: LivestockLedger,
  ) {}

  create(req: AppRequest, input: CreateReturn): Promise<SaleReturn> {
    return this.scope.run(
      req,
      'pos.refund',
      async (tx, ctx) => {
        const settings = await loadSettings(tx, ctx);
        if (!settings.paymentMethods.includes(input.refundMethod))
          throw new AppError('payment_invalid', `${input.refundMethod} is not accepted here.`);
        if (new Set(input.lines.map((l) => l.saleLineId)).size !== input.lines.length)
          throw new AppError('validation_failed', 'List each sale line once.');

        const terminal = await loadTerminal(tx, ctx, input.terminalId, { active: true });
        const session = await openSessionOf(tx, ctx, terminal.id);
        await lockKey(tx, input.saleId);
        const sales = await tx.execute<{ status: string; terminal_id: string }>(sql`
          select status, terminal_id from sales
          where tenant_id = ${ctx.tenantId}::uuid and id = ${input.saleId}::uuid and app_pos_visible(branch_id)`);
        const sale = sales[0];
        if (!sale) throw new AppError('not_found', 'Sale not found.');
        if (sale.status !== 'completed')
          throw new AppError('validation_failed', 'A voided sale cannot be returned.');
        if ((await openShortfalls(tx, ctx, input.saleId)) > 0)
          throw new AppError('validation_failed', 'Settle the stock shortfall on this sale first.');

        const lines = await tx.execute<LineRow>(sql`
          select l.id, l.variant_id, l.listing_id, l.item_id, l.quantity, l.net, l.vatable, l.vat, l.vat_exempt,
                 l.zero_rated,
                 -- A service bill line moved no stock (materials left stock at the job, ADR-038): never restocked.
                 case when l.service_bill_line_id is not null then 'service' else coalesce(p.kind, 'livestock') end as kind,
                 case when l.listing_id is not null then coalesce((select -sum(m.value) from livestock_movements m
                   where m.source_line_id = l.id and m.type = 'sale'), 0) end as livestock_cost,
                 coalesce(r.quantity, 0) as r_quantity, coalesce(r.net, 0) as r_net,
                 coalesce(r.vatable, 0) as r_vatable, coalesce(r.vat, 0) as r_vat,
                 coalesce(r.vat_exempt, 0) as r_vat_exempt, coalesce(r.zero_rated, 0) as r_zero_rated
          from sale_lines l
          left join product_variants v on v.id = l.variant_id
          left join products p on p.id = v.product_id
          left join lateral (
            select sum(rl.quantity) as quantity, sum(rl.amount) as net, sum(rl.vatable) as vatable, sum(rl.vat) as vat,
                   sum(rl.vat_exempt) as vat_exempt, sum(rl.zero_rated) as zero_rated
            from sale_return_lines rl where rl.sale_line_id = l.id) r on true
          where l.tenant_id = ${ctx.tenantId}::uuid and l.sale_id = ${input.saleId}::uuid`);
        const byId = new Map(lines.map((l) => [l.id, l]));

        const planned = input.lines.map((i) => {
          const l = byId.get(i.saleLineId);
          if (!l)
            throw new AppError('not_found', 'That line is not on this sale.', { saleLineId: i.saleLineId });
          const milli = toMilli(i.quantity);
          const left = toMilli(l.quantity) - toMilli(l.r_quantity);
          if (milli > left)
            throw new AppError('return_exceeds_sale', undefined, { saleLineId: l.id, left: left / 1000 });
          if (l.kind !== 'livestock' && (i.requarantine || i.tankId))
            throw new AppError('validation_failed', 'Only animals go back into quarantine.', {
              saleLineId: l.id,
            });
          if (l.kind === 'livestock' && milli % 1000 !== 0)
            throw new AppError('validation_failed', 'Return whole animals.', { saleLineId: l.id });
          const share = refundShare(
            {
              milli: toMilli(l.quantity),
              net: Number(l.net),
              vatable: Number(l.vatable),
              vat: Number(l.vat),
              vatExempt: Number(l.vat_exempt),
              zeroRated: Number(l.zero_rated),
            },
            {
              milli: toMilli(l.r_quantity),
              net: Number(l.r_net),
              vatable: Number(l.r_vatable),
              vat: Number(l.r_vat),
              vatExempt: Number(l.r_vat_exempt),
              zeroRated: Number(l.r_zero_rated),
            },
            milli,
          );
          return { input: i, line: l, milli, share };
        });
        const sum = (f: (p: (typeof planned)[number]) => number) => planned.reduce((a, p) => a + f(p), 0);
        const refundTotal = sum((p) => p.share.net);
        const split = await refundSplit(tx, ctx, input.saleId, refundTotal);
        const byMethod = refundTotal - split.pointsRefund - split.accountRefund;
        if (byMethod > 0 && REFERENCE_REQUIRED.includes(input.refundMethod) && !input.refundReference)
          throw new AppError('payment_invalid', 'Enter the reference number for this refund.');

        const returnNo = await nextPosNumber(tx, terminal.id, 'return');
        const rows = await tx.execute<{ id: string }>(sql`
          insert into sale_returns (tenant_id, sale_id, terminal_id, session_id, branch_id, warehouse_id, return_no,
            reason, refund_method, refund_reference, refund_total, points_refund, points_returned, account_refund,
            points_reversed, vatable_sales, vat_amount, vat_exempt_sales,
            zero_rated_sales, created_by)
          values (${ctx.tenantId}::uuid, ${input.saleId}::uuid, ${terminal.id}::uuid, ${session.id}::uuid,
            ${terminal.branch_id}::uuid, ${terminal.warehouse_id}::uuid, ${returnNo}, ${input.reason},
            ${input.refundMethod}, ${input.refundReference}, ${refundTotal}, ${split.pointsRefund},
            ${split.pointsReturned}, ${split.accountRefund}, ${split.pointsReversed}, ${sum((p) => p.share.vatable)}, ${sum((p) => p.share.vat)}, ${sum((p) => p.share.vatExempt)},
            ${sum((p) => p.share.zeroRated)}, ${ctx.userId}::uuid)
          returning id`);
        const returnId = rows[0]!.id;

        let restockValue = 0;
        const listings = await loadListings(
          tx,
          ctx,
          planned.flatMap((p) => (p.input.requarantine && p.line.listing_id ? [p.line.listing_id] : [])),
        );
        for (const p of planned) {
          const livestock = p.line.kind === 'livestock';
          // Livestock never goes back to saleable stock (ADR-029): it is a loss, or a new quarantine batch.
          let batch: { id: string; number: string } | null = null;
          let inValue = 0;
          if (livestock && p.input.requarantine) {
            const heads = p.milli / 1000;
            inValue = mulDiv(Number(p.line.livestock_cost), p.milli, toMilli(p.line.quantity));
            batch = await createBatch(tx, ctx, this.livestock, {
              listing: listings.get(p.line.listing_id!)!,
              warehouseId: terminal.warehouse_id,
              origin: 'return',
              supplierId: null,
              sourceNote: `Return ${formatDocNo(Number(returnNo))}`,
              acquiredOn: await businessDate(tx, terminal.branch_id),
              quantity: heads,
              cost: inValue,
            });
          }
          const lr = await tx.execute<{ id: string }>(sql`
            insert into sale_return_lines (tenant_id, return_id, sale_line_id, quantity, amount, vatable, vat,
              vat_exempt, zero_rated, restock, requarantine_batch_id)
            values (${ctx.tenantId}::uuid, ${returnId}::uuid, ${p.line.id}::uuid, ${qtyText(p.milli)}::numeric,
              ${p.share.net}, ${p.share.vatable}, ${p.share.vat}, ${p.share.vatExempt}, ${p.share.zeroRated},
              ${livestock ? false : p.input.restock}, ${batch?.id ?? null}::uuid)
            returning id`);
          if (batch) {
            await this.livestock.post(tx, {
              batchId: batch.id,
              tankId: p.input.tankId,
              itemId: p.line.item_id,
              type: 'return_in',
              quantity: p.milli / 1000,
              inValue,
              sourceType: 'sale_return',
              sourceId: returnId,
              sourceLineId: lr[0]!.id,
            });
            await emitEvent(tx, ctx.tenantId, 'livestock.batch_created', {
              batchId: batch.id,
              listingId: p.line.listing_id!,
              warehouseId: terminal.warehouse_id,
              origin: 'return',
              quantity: p.milli / 1000,
              value: inValue,
              status: 'quarantine',
            });
          }
          if (!p.input.restock || p.line.kind !== 'product') continue;
          restockValue += await this.restock(tx, ctx, {
            saleId: input.saleId,
            saleLineId: p.line.id,
            variantId: p.line.variant_id!,
            warehouseId: terminal.warehouse_id,
            returnId,
            returnLineId: lr[0]!.id,
            milli: p.milli,
          });
        }

        // Give points back, take back points earned, and credit the account charge (ADR-024).
        if (split.customerId) {
          if (split.pointsReturned > 0)
            await postPoints(tx, {
              customerId: split.customerId,
              kind: 'redeem_refund',
              points: split.pointsReturned,
              saleId: input.saleId,
              returnId,
            });
          if (split.pointsReversed > 0)
            await postPoints(tx, {
              customerId: split.customerId,
              kind: 'earn_reversal',
              points: -split.pointsReversed,
              saleId: input.saleId,
              returnId,
            });
          if (split.accountRefund > 0)
            await postAccount(tx, {
              customerId: split.customerId,
              kind: 'return_credit',
              amount: -split.accountRefund,
              returnId,
              appliesTo: split.chargeId,
            });
        }
        await postSaleReturn(tx, ctx, returnId);

        await appendAudit(tx, {
          tenantId: ctx.tenantId,
          actorUserId: ctx.userId,
          action: 'sale.returned',
          entityType: 'sale_return',
          entityId: returnId,
          metadata: {
            returnNo,
            saleId: input.saleId,
            refundTotal,
            refundMethod: input.refundMethod,
            pointsRefund: split.pointsRefund,
            accountRefund: split.accountRefund,
            pointsReversed: split.pointsReversed,
            lines: planned.length,
          },
          ip: ctx.ip,
        });
        await emitEvent(tx, ctx.tenantId, 'sale.returned', {
          returnId,
          saleId: input.saleId,
          terminalId: terminal.id,
          refundTotal,
          vatAmount: sum((p) => p.share.vat),
          refundMethod: input.refundMethod,
          restockValue,
          pointsRefund: split.pointsRefund,
          accountRefund: split.accountRefund,
          pointsReversed: split.pointsReversed,
        });
        return this.load(tx, ctx, returnId);
      },
      POS,
    );
  }

  /**
   * Puts returned units back, lot by lot, at the cost they left at. Lots are taken in the order
   * the sale took them, less what earlier returns of the line already put back.
   */
  private async restock(
    tx: Tx,
    ctx: TenantCtx,
    r: {
      saleId: string;
      saleLineId: string;
      variantId: string;
      warehouseId: string;
      returnId: string;
      returnLineId: string;
      milli: number;
    },
  ): Promise<number> {
    const lots = await tx.execute<{
      lot_id: string | null;
      taken: string;
      value: string;
      back: string;
      back_value: string;
    }>(sql`
      select m.lot_id, -sum(m.quantity) as taken, -sum(m.value) as value,
             coalesce((select sum(b.quantity) from inventory_movements b
               join sale_return_lines rl on rl.id = b.source_line_id
               where b.source_type = 'sale_return' and rl.sale_line_id = ${r.saleLineId}::uuid
                 and b.lot_id is not distinct from m.lot_id), 0) as back,
             coalesce((select sum(b.value) from inventory_movements b
               join sale_return_lines rl on rl.id = b.source_line_id
               where b.source_type = 'sale_return' and rl.sale_line_id = ${r.saleLineId}::uuid
                 and b.lot_id is not distinct from m.lot_id), 0) as back_value
      from inventory_movements m
      where m.tenant_id = ${ctx.tenantId}::uuid and m.source_type = 'sale' and m.source_id = ${r.saleId}::uuid
        and m.source_line_id = ${r.saleLineId}::uuid and m.type = 'sale'
      group by m.lot_id
      order by min(m.created_at), m.lot_id`);
    let left = r.milli;
    let total = 0;
    for (const lot of lots) {
      if (left <= 0) break;
      const taken = toMilli(lot.taken);
      const room = taken - toMilli(lot.back);
      if (room <= 0) continue;
      const take = Math.min(left, room);
      const value =
        take === room ? Number(lot.value) - Number(lot.back_value) : mulDiv(Number(lot.value), take, taken);
      await this.ledger.post(tx, {
        variantId: r.variantId,
        warehouseId: r.warehouseId,
        lotId: lot.lot_id,
        type: 'sale_return',
        milli: take,
        inValue: value,
        sourceType: 'sale_return',
        sourceId: r.returnId,
        sourceLineId: r.returnLineId,
      });
      total += value;
      left -= take;
    }
    return total;
  }

  get(req: AppRequest, id: string): Promise<SaleReturn> {
    return this.scope.run(req, READ, (tx, ctx) => this.load(tx, ctx, id), POS);
  }

  receipt(req: AppRequest, id: string): Promise<Receipt> {
    return this.scope.run(req, READ, (tx, ctx) => this.receiptOf(tx, ctx, id), POS);
  }

  /** The slip as printed, also used by the electronic journal. */
  async receiptOf(tx: Tx, ctx: TenantCtx, id: string): Promise<Receipt> {
    const r = await this.load(tx, ctx, id);
    const settings = await loadSettings(tx, ctx);
    const header = await receiptHeader(tx, ctx, r.terminalId, settings);
    const extra = await tx.execute<{
      customer_name: string | null;
      customer_tin: string | null;
      customer_address: string | null;
    }>(sql`select customer_name, customer_tin, customer_address from sales where id = ${r.saleId}::uuid`);
    const s = extra[0]!;
    return {
      kind: 'return',
      ...header,
      number: r.returnNumber,
      originalInvoiceNumber: r.saleInvoiceNumber,
      issuedAt: r.createdAt,
      cashierName: r.createdByName,
      customerName: s.customer_name,
      customerTin: s.customer_tin,
      customerAddress: s.customer_address,
      scPwd: null,
      lines: r.lines.map((l) => ({
        description: l.description,
        quantity: l.quantity,
        unitPrice: l.unitPrice,
        amount: l.amount,
        discount: 0,
        taxClass: l.taxClass,
      })),
      totals: {
        currency: r.currency,
        subtotal: r.refundTotal,
        discountTotal: 0,
        scPwdDiscount: 0,
        vatExemption: 0,
        vatableSales: r.vatableSales,
        vatAmount: r.vatAmount,
        vatExemptSales: r.vatExemptSales,
        zeroRatedSales: r.zeroRatedSales,
        total: r.refundTotal,
      },
      payments: [
        ...(r.pointsRefund > 0
          ? [{ method: 'points' as const, amount: r.pointsRefund, reference: null }]
          : []),
        ...(r.accountRefund > 0
          ? [{ method: 'account' as const, amount: r.accountRefund, reference: null }]
          : []),
        ...(r.refundTotal - r.pointsRefund - r.accountRefund > 0 || r.refundTotal === 0
          ? [
              {
                method: r.refundMethod,
                amount: r.refundTotal - r.pointsRefund - r.accountRefund,
                reference: r.refundReference,
              },
            ]
          : []),
      ],
      loyalty: null,
      tendered: r.refundTotal,
      change: 0,
      voided: false,
      footer: settings.receiptFooter,
    };
  }

  private async load(tx: Tx, ctx: TenantCtx, id: string): Promise<SaleReturn> {
    const rows = await tx.execute<{
      id: string;
      return_no: string;
      sale_id: string;
      invoice_no: string;
      terminal_id: string;
      terminal_code: string;
      session_id: string;
      reason: string;
      currency: string;
      refund_method: SaleReturn['refundMethod'];
      refund_reference: string | null;
      refund_total: string;
      points_refund: string;
      points_returned: number;
      account_refund: string;
      points_reversed: number;
      vatable_sales: string;
      vat_amount: string;
      vat_exempt_sales: string;
      zero_rated_sales: string;
      created_at: string;
      created_by_name: string | null;
    }>(sql`
      select r.id, r.return_no, r.sale_id, s.invoice_no, r.terminal_id, t.code as terminal_code, r.session_id,
             r.reason, s.currency, r.refund_method, r.refund_reference, r.refund_total, r.points_refund, r.points_returned,
             r.account_refund, r.points_reversed, r.vatable_sales,
             r.vat_amount, r.vat_exempt_sales, r.zero_rated_sales, r.created_at, u.name as created_by_name
      from sale_returns r
      join sales s on s.id = r.sale_id
      join pos_terminals t on t.id = r.terminal_id
      left join users u on u.id = r.created_by
      where r.tenant_id = ${ctx.tenantId}::uuid and r.id = ${id}::uuid and app_pos_visible(r.branch_id)`);
    const r = rows[0];
    if (!r) throw new AppError('not_found');
    const lines = await tx.execute<{
      id: string;
      sale_line_id: string;
      sku: string;
      description: string;
      quantity: string;
      unit_price: string;
      tax_class: 'vat' | 'vat_exempt' | 'zero_rated';
      amount: string;
      restock: boolean;
      requarantine_batch_id: string | null;
    }>(sql`
      select rl.id, rl.sale_line_id, l.sku, l.description, rl.quantity, l.unit_price, l.tax_class, rl.amount, rl.restock,
             rl.requarantine_batch_id
      from sale_return_lines rl join sale_lines l on l.id = rl.sale_line_id
      where rl.tenant_id = ${ctx.tenantId}::uuid and rl.return_id = ${id}::uuid
      order by l.line_no`);
    return {
      id: r.id,
      returnNumber: formatDocNo(Number(r.return_no)),
      saleId: r.sale_id,
      saleInvoiceNumber: formatDocNo(Number(r.invoice_no)),
      terminalId: r.terminal_id,
      terminalCode: r.terminal_code,
      sessionId: r.session_id,
      reason: r.reason,
      currency: r.currency,
      refundMethod: r.refund_method,
      refundReference: r.refund_reference,
      refundTotal: Number(r.refund_total),
      pointsRefund: Number(r.points_refund),
      pointsReturned: r.points_returned,
      accountRefund: Number(r.account_refund),
      pointsReversed: r.points_reversed,
      vatableSales: Number(r.vatable_sales),
      vatAmount: Number(r.vat_amount),
      vatExemptSales: Number(r.vat_exempt_sales),
      zeroRatedSales: Number(r.zero_rated_sales),
      lines: lines.map((l) => ({
        id: l.id,
        saleLineId: l.sale_line_id,
        sku: l.sku,
        description: l.description,
        quantity: Number(l.quantity),
        unitPrice: Number(l.unit_price),
        taxClass: l.tax_class,
        amount: Number(l.amount),
        restock: l.restock,
        requarantineBatchId: l.requarantine_batch_id,
      })),
      createdAt: iso(r.created_at)!,
      createdByName: r.created_by_name,
    };
  }
}

/**
 * How a refund goes back when the sale had a customer (ADR-024): first as points, up to the points
 * paid on the sale and not yet given back (whole points only); then to the customer's account, up to
 * what is still open on the sale's charge; the rest by the refund method. Points earned on the sale
 * are taken back in proportion to everything refunded so far, so a full return takes them all back.
 */
async function refundSplit(tx: Tx, ctx: TenantCtx, saleId: string, refundTotal: number) {
  const rows = await tx.execute<{
    customer_id: string | null;
    total: string;
    points_earned: number;
    points_redeemed: number;
    points_paid: string;
    refunded: string;
    points_refunded: string;
    points_reversed: string;
    charge_id: string | null;
  }>(sql`
    select s.customer_id, s.total, s.points_earned, s.points_redeemed,
           (select coalesce(sum(p.amount), 0) from sale_payments p where p.sale_id = s.id and p.method = 'points') as points_paid,
           (select coalesce(sum(r.refund_total), 0) from sale_returns r where r.sale_id = s.id) as refunded,
           (select coalesce(sum(r.points_refund), 0) from sale_returns r where r.sale_id = s.id) as points_refunded,
           (select coalesce(sum(r.points_reversed), 0) from sale_returns r where r.sale_id = s.id) as points_reversed,
           (select e.id from customer_account_entries e where e.sale_id = s.id and e.kind = 'charge') as charge_id
    from sales s where s.tenant_id = ${ctx.tenantId}::uuid and s.id = ${saleId}::uuid`);
  const s = rows[0]!;
  const none = {
    customerId: null,
    chargeId: null,
    pointsRefund: 0,
    pointsReturned: 0,
    accountRefund: 0,
    pointsReversed: 0,
  };
  if (!s.customer_id) return none;

  let pointsReturned = 0;
  let pointsRefund = 0;
  if (s.points_redeemed > 0) {
    const unit = Number(s.points_paid) / s.points_redeemed;
    const left = Number(s.points_paid) - Number(s.points_refunded);
    pointsReturned = Math.floor(Math.min(refundTotal, left) / unit);
    pointsRefund = pointsReturned * unit;
  }
  let accountRefund = 0;
  if (s.charge_id) {
    const open = await tx.execute<{ o: string }>(sql`select app_account_open(${s.charge_id}::uuid) as o`);
    accountRefund = Math.max(0, Math.min(refundTotal - pointsRefund, Number(open[0]!.o)));
  }
  let pointsReversed = 0;
  const total = Number(s.total);
  if (s.points_earned > 0 && total > 0) {
    const cumulative = Math.min(
      s.points_earned,
      mulDiv(s.points_earned, Number(s.refunded) + refundTotal, total),
    );
    pointsReversed = Math.max(0, cumulative - Number(s.points_reversed));
  }
  return {
    customerId: s.customer_id,
    chargeId: s.charge_id,
    pointsRefund,
    pointsReturned,
    accountRefund,
    pointsReversed,
  };
}

interface LineRow extends Record<string, unknown> {
  id: string;
  variant_id: string | null;
  listing_id: string | null;
  item_id: string | null;
  livestock_cost: string | null;
  quantity: string;
  net: string;
  vatable: string;
  vat: string;
  vat_exempt: string;
  zero_rated: string;
  kind: 'product' | 'service' | 'livestock';
  r_quantity: string;
  r_net: string;
  r_vatable: string;
  r_vat: string;
  r_vat_exempt: string;
  r_zero_rated: string;
}

@Controller()
export class ReturnsController {
  constructor(@Inject(ReturnsService) private readonly svc: ReturnsService) {}

  /** Spec §9: POST /sales/:id/refund. */
  @Post('sales/:id/refund')
  @RequireIdempotency()
  create(
    @Param('id', new ZodPipe(uuid)) id: string,
    @Body(new ZodPipe(refundRequest)) body: z.infer<typeof refundRequest>,
    @Req() req: AppRequest,
  ) {
    return this.svc.create(req, { ...body, saleId: id });
  }

  @Get('sale-returns/:id')
  get(@Param('id', new ZodPipe(uuid)) id: string, @Req() req: AppRequest) {
    return this.svc.get(req, id);
  }

  @Get('sale-returns/:id/receipt')
  receipt(@Param('id', new ZodPipe(uuid)) id: string, @Req() req: AppRequest) {
    return this.svc.receipt(req, id);
  }
}
