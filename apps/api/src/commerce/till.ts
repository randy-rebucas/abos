import { Controller, Get, Inject, Injectable, Query, Req } from '@nestjs/common';
import { type TillOrder, tillOrderQuery } from '@abos/contracts';
import type { Tx } from '@abos/database';
import { sql } from 'drizzle-orm';
import type { z } from 'zod';
import { AppError } from '../common/errors.js';
import type { AppRequest } from '../common/request.js';
import { type TenantCtx, TenantScope } from '../common/tenant-scope.js';
import { ZodPipe } from '../common/zod.pipe.js';

/**
 * Online orders at the till (ADR-039). The POS imports only this file from commerce: it prices an
 * order's lines at the ordered prices, takes the stock as for any sale, and then hands the order over.
 */

export interface TillOrderLine {
  orderId: string;
  orderNumber: string;
  kind: 'product' | 'livestock' | 'fee';
  variantId: string | null;
  listingId: string | null;
  /** Thousandths, as the till counts quantities. */
  milli: number;
  unitPrice: number;
  customerId: string | null;
  warehouseId: string;
  /** What the till must take as an "online" payment for the whole order (0 if paid at pickup). */
  paidOnline: number;
  /** What the till must charge to the customer's account for the whole order (wholesale, ADR-040). */
  onAccount: number;
}

/** The order lines a till cart refers to; every one must belong to an order waiting at the till. */
export async function orderLinesForTill(
  tx: Tx,
  ctx: TenantCtx,
  ids: readonly string[],
): Promise<Map<string, TillOrderLine>> {
  const out = new Map<string, TillOrderLine>();
  const unique = [...new Set(ids)];
  if (unique.length === 0) return out;
  const rows = await tx.execute<{
    id: string;
    order_id: string;
    number: string;
    status: string;
    kind: TillOrderLine['kind'];
    variant_id: string | null;
    listing_id: string | null;
    quantity: string;
    unit_price: string;
    customer_id: string | null;
    warehouse_id: string;
    payment_mode: string;
    payment_status: string;
    total: string;
  }>(sql`
    select i.id, i.order_id, o.number, o.status, i.kind, i.variant_id, i.listing_id, i.quantity, i.unit_price,
           o.customer_id, o.warehouse_id, o.payment_mode, o.payment_status, o.total
    from order_items i join orders o on o.id = i.order_id
    where i.tenant_id = ${ctx.tenantId}::uuid and i.id in (${sql.join(
      unique.map((i) => sql`${i}::uuid`),
      sql`, `,
    )})`);
  for (const r of rows) {
    if (!['placed', 'preparing', 'ready'].includes(r.status))
      throw new AppError('invalid_status', `Order ${r.number} is not waiting at the till.`, {
        orderId: r.order_id,
      });
    out.set(r.id, {
      orderId: r.order_id,
      orderNumber: r.number,
      kind: r.kind,
      variantId: r.variant_id,
      listingId: r.listing_id,
      milli: Math.round(Number(r.quantity) * 1000),
      unitPrice: Number(r.unit_price),
      customerId: r.customer_id,
      warehouseId: r.warehouse_id,
      paidOnline: r.payment_mode === 'online' && r.payment_status === 'paid' ? Number(r.total) : 0,
      onAccount: r.payment_mode === 'account' ? Number(r.total) : 0,
    });
  }
  for (const i of unique)
    if (!out.has(i)) throw new AppError('not_found', 'An online order line was not found.', { lineId: i });
  if (new Set([...out.values()].map((l) => l.orderId)).size > 1)
    throw new AppError('order_mismatch', 'Hand over one online order per sale.');
  return out;
}

/** After the sale is written: the order is handed over (the database checks it was carried whole). */
export async function handOverOrder(tx: Tx, saleId: string, orderId: string): Promise<void> {
  await tx.execute(sql`select app_order_handover(${orderId}::uuid, ${saleId}::uuid)`);
}

@Injectable()
export class TillOrdersService {
  constructor(@Inject(TenantScope) private readonly scope: TenantScope) {}

  /** Orders waiting at this till's warehouse, oldest first. */
  list(req: AppRequest, q: z.infer<typeof tillOrderQuery>): Promise<TillOrder[]> {
    return this.scope.run(
      req,
      'pos.sell',
      async (tx, ctx) => {
        const t = await tx.execute<{ warehouse_id: string }>(sql`
          select warehouse_id from pos_terminals where tenant_id = ${ctx.tenantId}::uuid and id = ${q.terminalId}::uuid`);
        if (!t[0]) throw new AppError('not_found', 'Terminal not found.');
        const term = q.q ? `%${q.q.replace(/[%_\\]/g, (c) => `\\${c}`)}%` : null;
        const orders = await tx.execute<{
          id: string;
          number: string;
          status: TillOrder['status'];
          fulfilment: TillOrder['fulfilment'];
          payment_mode: TillOrder['paymentMode'];
          payment_status: TillOrder['paymentStatus'];
          contact_name: string;
          customer_id: string | null;
          customer_code: string | null;
          customer_name: string | null;
          total: string;
          reference: string | null;
        }>(sql`
          select o.id, o.number, o.status, o.fulfilment, o.payment_mode, o.payment_status, o.contact_name,
                 o.customer_id, c.code as customer_code, c.name as customer_name, o.total,
                 (select op.payment_id from order_payments op where op.order_id = o.id and op.status = 'paid'
                  and not op.refund_due order by op.paid_at desc limit 1) as reference
          from orders o left join customers c on c.id = o.customer_id
          where o.tenant_id = ${ctx.tenantId}::uuid and o.warehouse_id = ${t[0].warehouse_id}::uuid
            and o.status in ('placed', 'preparing', 'ready')
            ${term ? sql`and (o.number ilike ${term} or o.contact_name ilike ${term} or o.contact_phone ilike ${term})` : sql``}
          order by o.created_at
          limit 50`);
        if (orders.length === 0) return [];
        const lines = await tx.execute<{
          id: string;
          order_id: string;
          line_no: number;
          kind: 'product' | 'livestock' | 'fee';
          variant_id: string | null;
          listing_id: string | null;
          sku: string;
          description: string;
          quantity: string;
          ordered_quantity: string | null;
          unit_price: string;
          line_total: string;
        }>(sql`
          select id, order_id, line_no, kind, variant_id, listing_id, sku, description, quantity, ordered_quantity,
                 unit_price, line_total
          from order_items where order_id in (${sql.join(
            orders.map((o) => sql`${o.id}::uuid`),
            sql`, `,
          )}) order by order_id, line_no`);
        return orders.map((o) => ({
          id: o.id,
          number: o.number,
          status: o.status,
          fulfilment: o.fulfilment,
          paymentMode: o.payment_mode,
          paymentStatus: o.payment_status,
          contactName: o.contact_name,
          customer: o.customer_id
            ? { id: o.customer_id, code: o.customer_code!, name: o.customer_name! }
            : null,
          total: Number(o.total),
          paidOnline: o.payment_mode === 'online' && o.payment_status === 'paid' ? Number(o.total) : 0,
          onAccount: o.payment_mode === 'account' ? Number(o.total) : 0,
          paymentReference: o.reference,
          lines: lines
            .filter((l) => l.order_id === o.id)
            .map((l) => ({
              id: l.id,
              lineNo: l.line_no,
              kind: l.kind,
              variantId: l.variant_id,
              listingId: l.listing_id,
              sku: l.sku,
              description: l.description,
              quantity: Number(l.quantity),
              orderedQuantity: Number(l.ordered_quantity ?? l.quantity),
              unitPrice: Number(l.unit_price),
              lineTotal: Number(l.line_total),
            })),
        }));
      },
      { feature: 'ecommerce' },
    );
  }
}

@Controller('pos/orders')
export class TillOrdersController {
  constructor(@Inject(TillOrdersService) private readonly svc: TillOrdersService) {}

  @Get()
  list(@Query(new ZodPipe(tillOrderQuery)) q: z.infer<typeof tillOrderQuery>, @Req() req: AppRequest) {
    return this.svc.list(req, q);
  }
}
