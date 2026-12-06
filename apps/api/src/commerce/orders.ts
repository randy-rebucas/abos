import { Body, Controller, Get, HttpCode, Inject, Injectable, Param, Post, Query, Req } from '@nestjs/common';
import {
  cancelOrderRequest,
  confirmableQuantities,
  confirmOrderRequest,
  formatDocNo,
  canMoveOrder,
  type DeliveryAddress,
  moveOrderRequest,
  type Order,
  orderQuery,
  type OrderStatus,
  type OrderSummary,
  trackingRequest,
  uuid,
} from '@abos/contracts';
import { emitEvent, type Tx } from '@abos/database';
import { sql } from 'drizzle-orm';
import type { z } from 'zod';
import { RequireIdempotency } from '../common/decorators.js';
import { AppError } from '../common/errors.js';
import type { AppRequest } from '../common/request.js';
import { type TenantCtx, TenantScope } from '../common/tenant-scope.js';
import { ZodPipe } from '../common/zod.pipe.js';
import {
  COMMERCE,
  commerceAudit,
  GatewayKeys,
  iso,
  isoOrNull,
  ORDERS_READ,
  tenantGateway,
} from './common.js';
import { OrderPayments } from './payments.js';

type OrderQuery = z.infer<typeof orderQuery>;
type MoveInput = z.infer<typeof moveOrderRequest>;

const OPEN = ['submitted', 'awaiting_payment', 'placed', 'preparing', 'ready'];

type OrderRow = {
  id: string;
  number: string;
  status: OrderStatus;
  fulfilment: Order['fulfilment'];
  payment_mode: Order['paymentMode'];
  payment_status: Order['paymentStatus'];
  branch_id: string;
  branch_name: string;
  warehouse_id: string;
  warehouse_name: string;
  zone_id: string | null;
  zone_name: string | null;
  customer_id: string | null;
  customer_code: string | null;
  customer_name: string | null;
  contact_name: string;
  contact_phone: string;
  contact_email: string;
  address: DeliveryAddress | null;
  note: string | null;
  tracking_note: string | null;
  currency: string;
  items_total: string;
  fee: string;
  total: string;
  hold_until: string | null;
  created_at: string;
  sale_id: string | null;
  invoice_no: string | number | null;
  cancelled_reason: string | null;
  refund_due: boolean;
  wholesale: boolean;
  channel: 'web' | 'app';
};

/**
 * Online orders for the shop's staff (ADR-039): preparing them, cancelling (with a refund through the
 * shop's PayMongo account when paid), and recording delivery. Handing over happens at the till.
 */
@Injectable()
export class OrdersService {
  constructor(
    @Inject(TenantScope) private readonly scope: TenantScope,
    @Inject(OrderPayments) private readonly payments: OrderPayments,
    @Inject(GatewayKeys) private readonly keys: GatewayKeys,
  ) {}

  private select(tx: Tx, ctx: TenantCtx, where: ReturnType<typeof sql>, limit = 1) {
    return tx.execute<OrderRow>(sql`
      select o.id, o.number, o.status, o.fulfilment, o.payment_mode, o.payment_status, o.branch_id, b.name as branch_name,
             o.warehouse_id, w.name as warehouse_name, o.zone_id, z.name as zone_name, o.customer_id, c.code as customer_code,
             c.name as customer_name, o.contact_name, o.contact_phone, o.contact_email, o.address, o.note, o.tracking_note,
             o.currency, o.items_total, o.fee, o.total, o.hold_until, o.created_at, o.sale_id,
             s.invoice_no,
             o.cancelled_reason,
             exists (select 1 from order_payments op where op.order_id = o.id and op.refund_due) as refund_due,
             o.wholesale_buyer_id is not null as wholesale, o.channel
      from orders o
      join branches b on b.id = o.branch_id
      join warehouses w on w.id = o.warehouse_id
      left join delivery_zones z on z.id = o.zone_id
      left join customers c on c.id = o.customer_id
      left join sales s on s.id = o.sale_id
      where o.tenant_id = ${ctx.tenantId}::uuid ${where}
      order by o.id desc
      limit ${limit}`);
  }

  async view(tx: Tx, ctx: TenantCtx, id: string): Promise<Order> {
    const r = (await this.select(tx, ctx, sql`and o.id = ${id}::uuid`))[0];
    if (!r) throw new AppError('not_found');
    const lines = await tx.execute<{
      id: string;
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
    }>(sql`select id, line_no, kind, variant_id, listing_id, sku, description, quantity, ordered_quantity, unit_price,
                  line_total
           from order_items where order_id = ${id}::uuid order by line_no`);
    const events = await tx.execute<{
      status: OrderStatus;
      note: string | null;
      at: string;
      by: string | null;
    }>(sql`
      select e.status, e.note, e.created_at as at, u.name as by from order_events e
      left join users u on u.id = e.actor_user_id where e.order_id = ${id}::uuid order by e.created_at, e.id`);
    const pays = await tx.execute<{
      id: string;
      status: 'pending' | 'paid' | 'expired' | 'refunded';
      amount: string;
      method: string | null;
      payment_id: string | null;
      paid_at: string | null;
      refund_due: boolean;
    }>(sql`select id, status, amount, method, payment_id, paid_at, refund_due from order_payments
           where order_id = ${id}::uuid order by created_at`);
    return {
      id: r.id,
      number: r.number,
      status: r.status,
      fulfilment: r.fulfilment,
      paymentMode: r.payment_mode,
      paymentStatus: r.payment_status,
      branch: { id: r.branch_id, name: r.branch_name },
      warehouse: { id: r.warehouse_id, name: r.warehouse_name },
      zone: r.zone_id ? { id: r.zone_id, name: r.zone_name! } : null,
      customer: r.customer_id ? { id: r.customer_id, code: r.customer_code!, name: r.customer_name! } : null,
      contactName: r.contact_name,
      contactPhone: r.contact_phone,
      contactEmail: r.contact_email,
      address: r.address,
      note: r.note,
      trackingNote: r.tracking_note,
      currency: r.currency,
      itemsTotal: Number(r.items_total),
      fee: Number(r.fee),
      total: Number(r.total),
      holdUntil: isoOrNull(r.hold_until),
      createdAt: iso(r.created_at),
      wholesale: r.wholesale,
      channel: r.channel,
      lines: lines.map((l) => ({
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
      events: events.map((e) => ({ status: e.status, note: e.note, at: iso(e.at), by: e.by })),
      payments: pays.map((p) => ({
        id: p.id,
        provider: 'paymongo' as const,
        status: p.status,
        amount: Number(p.amount),
        method: p.method,
        reference: p.payment_id,
        paidAt: isoOrNull(p.paid_at),
        refundDue: p.refund_due,
      })),
      sale: r.sale_id ? { id: r.sale_id, invoiceNo: formatDocNo(Number(r.invoice_no)) } : null,
      cancelledReason: r.cancelled_reason,
      refundDue: r.refund_due,
    };
  }

  list(req: AppRequest, q: OrderQuery): Promise<{ items: OrderSummary[]; nextCursor: string | null }> {
    return this.scope.run(
      req,
      ORDERS_READ,
      async (tx, ctx) => {
        const before = q.cursor ? uuid.parse(q.cursor) : null;
        const term = q.q ? `%${q.q.replace(/[%_\\]/g, (c) => `\\${c}`)}%` : null;
        const rows = await this.select(
          tx,
          ctx,
          sql`
            ${
              q.status === 'open'
                ? sql`and o.status in (${sql.join(
                    OPEN.map((s) => sql`${s}`),
                    sql`, `,
                  )})`
                : sql``
            }
            ${q.status && q.status !== 'open' ? sql`and o.status = ${q.status}` : sql``}
            ${q.branchId ? sql`and o.branch_id = ${q.branchId}::uuid` : sql``}
            ${q.fulfilment ? sql`and o.fulfilment = ${q.fulfilment}` : sql``}
            ${q.wholesale ? sql`and (o.wholesale_buyer_id is not null) = ${q.wholesale === 'true'}` : sql``}
            ${term ? sql`and (o.number ilike ${term} or o.contact_name ilike ${term} or o.contact_phone ilike ${term})` : sql``}
            ${before ? sql`and o.id < ${before}::uuid` : sql``}`,
          q.limit + 1,
        );
        const page = rows.slice(0, q.limit);
        return {
          items: page.map((r) => ({
            id: r.id,
            number: r.number,
            status: r.status,
            fulfilment: r.fulfilment,
            paymentMode: r.payment_mode,
            paymentStatus: r.payment_status,
            branch: { id: r.branch_id, name: r.branch_name },
            contactName: r.contact_name,
            total: Number(r.total),
            currency: r.currency,
            holdUntil: isoOrNull(r.hold_until),
            createdAt: iso(r.created_at),
            refundDue: r.refund_due,
            wholesale: r.wholesale,
            customer: r.customer_id
              ? { id: r.customer_id, code: r.customer_code!, name: r.customer_name! }
              : null,
          })),
          nextCursor: rows.length > q.limit ? page[page.length - 1]!.id : null,
        };
      },
      COMMERCE,
    );
  }

  get(req: AppRequest, id: string): Promise<Order> {
    return this.scope.run(req, ORDERS_READ, (tx, ctx) => this.view(tx, ctx, id), COMMERCE);
  }

  move(req: AppRequest, id: string, input: MoveInput): Promise<Order> {
    return this.scope.run(
      req,
      'orders.manage',
      async (tx, ctx) => {
        const cur = await tx.execute<{ status: OrderStatus; fulfilment: string }>(sql`
          select status, fulfilment from orders where tenant_id = ${ctx.tenantId}::uuid and id = ${id}::uuid for update`);
        if (!cur[0]) throw new AppError('not_found');
        if (!canMoveOrder(cur[0].status, input.status)) throw new AppError('invalid_status');
        await tx.execute(sql`update orders set status = ${input.status} where id = ${id}::uuid`);
        if (input.note)
          await tx.execute(sql`insert into order_events (tenant_id, order_id, status, note, actor_user_id)
            values (${ctx.tenantId}::uuid, ${id}::uuid, ${input.status}, ${input.note}, ${ctx.userId}::uuid)`);
        await commerceAudit(tx, ctx, `order.${input.status}`, 'order', id, {
          from: cur[0].status,
          note: input.note,
        });
        return this.view(tx, ctx, id);
      },
      COMMERCE,
    );
  }

  /**
   * Confirms a submitted wholesale order (ADR-040): the lines the shop can supply, at most what was
   * asked. The database recomputes the fee and totals, checks the credit for orders on account, and
   * moves the order to awaiting payment (online) or placed.
   */
  confirm(req: AppRequest, id: string, input: z.infer<typeof confirmOrderRequest>): Promise<Order> {
    return this.scope.run(
      req,
      'orders.manage',
      async (tx, ctx) => {
        const cur = await this.view(tx, ctx, id);
        if (cur.status !== 'submitted')
          throw new AppError('invalid_status', 'Only submitted orders are confirmed.');
        const problem = confirmableQuantities(cur.lines, input.lines);
        if (problem) throw new AppError('validation_failed', problem);
        await tx.execute(sql`select app_order_confirm(${id}::uuid, ${JSON.stringify(input.lines)}::jsonb,
          ${input.note})`);
        return this.view(tx, ctx, id);
      },
      COMMERCE,
    );
  }

  tracking(req: AppRequest, id: string, note: string): Promise<Order> {
    return this.scope.run(
      req,
      'orders.manage',
      async (tx, ctx) => {
        const rows = await tx.execute<{ status: OrderStatus }>(sql`
          update orders set tracking_note = ${note} where tenant_id = ${ctx.tenantId}::uuid and id = ${id}::uuid
          returning status`);
        if (!rows[0]) throw new AppError('not_found');
        await tx.execute(sql`insert into order_events (tenant_id, order_id, status, note, actor_user_id)
          values (${ctx.tenantId}::uuid, ${id}::uuid, ${rows[0].status}, ${note}, ${ctx.userId}::uuid)`);
        await commerceAudit(tx, ctx, 'order.tracking_noted', 'order', id, { note });
        return this.view(tx, ctx, id);
      },
      COMMERCE,
    );
  }

  /**
   * Cancels an open order. A paid one is refunded in full through PayMongo first (outside the
   * transaction); if PayMongo refuses, nothing changes.
   */
  async cancel(req: AppRequest, id: string, reason: string): Promise<Order> {
    const pre = await this.scope.run(
      req,
      'orders.manage',
      async (tx, ctx) => {
        const rows = await tx.execute<{ status: OrderStatus; payment_status: string; total: string }>(sql`
          select status, payment_status, total from orders where tenant_id = ${ctx.tenantId}::uuid and id = ${id}::uuid`);
        const o = rows[0];
        if (!o) throw new AppError('not_found');
        if (!OPEN.includes(o.status)) throw new AppError('invalid_status');
        const pays = await tx.execute<{
          id: string;
          status: string;
          payment_id: string | null;
          checkout_id: string;
          amount: string;
        }>(
          sql`select id, status, payment_id, checkout_id, amount from order_payments where order_id = ${id}::uuid
              and status in ('pending', 'paid')`,
        );
        const g = pays.length > 0 ? await tenantGateway(tx, this.keys, ctx.tenantId) : null;
        return {
          tenantId: ctx.tenantId,
          paid: o.payment_status === 'paid',
          pays,
          secret: g?.secretKey ?? null,
        };
      },
      COMMERCE,
    );
    const paid = pre.pays.find((p) => p.status === 'paid');
    let refundId: string | null = null;
    if (pre.paid) {
      if (!paid?.payment_id || !pre.secret)
        throw new AppError(
          'payment_gateway_error',
          'The payment cannot be refunded: PayMongo is not connected.',
        );
      refundId = await this.payments.refund(
        pre.secret,
        paid.payment_id,
        Number(paid.amount),
        `Order cancelled: ${reason}`,
      );
    }
    const pending = pre.pays.filter((p) => p.status === 'pending').map((p) => p.checkout_id);
    if (pre.secret && pending.length > 0) await this.payments.expire(pre.secret, pending);
    return this.scope.run(
      req,
      'orders.manage',
      async (tx, ctx) => {
        if (refundId && paid)
          await tx.execute(sql`update order_payments set status = 'refunded', refund_id = ${refundId},
            refunded_at = now() where id = ${paid.id}::uuid`);
        if (pending.length > 0)
          await tx.execute(
            sql`update order_payments set status = 'expired' where order_id = ${id}::uuid and status = 'pending'`,
          );
        await tx.execute(sql`update orders set status = 'cancelled', cancelled_reason = ${reason},
          payment_status = ${refundId ? 'refunded' : sql`payment_status`}
          where tenant_id = ${ctx.tenantId}::uuid and id = ${id}::uuid`);
        await commerceAudit(tx, ctx, 'order.cancelled', 'order', id, { reason, refundId });
        if (refundId)
          await emitEvent(tx, ctx.tenantId, 'order.refunded', {
            orderId: id,
            refundId,
            amount: Number(paid!.amount),
          });
        return this.view(tx, ctx, id);
      },
      COMMERCE,
    );
  }

  /** Refunds a payment that arrived after its order expired or was cancelled. */
  async refundLate(req: AppRequest, orderId: string, paymentId: string): Promise<Order> {
    const pre = await this.scope.run(
      req,
      'orders.manage',
      async (tx, ctx) => {
        const rows = await tx.execute<{ payment_id: string; amount: string }>(sql`
          select payment_id, amount from order_payments where tenant_id = ${ctx.tenantId}::uuid
            and id = ${paymentId}::uuid and order_id = ${orderId}::uuid and refund_due`);
        if (!rows[0]) throw new AppError('not_found', 'No payment waiting for a refund.');
        const g = await tenantGateway(tx, this.keys, ctx.tenantId);
        if (!g) throw new AppError('payment_gateway_error', 'Connect PayMongo again to refund this payment.');
        return { ...rows[0], secret: g.secretKey };
      },
      COMMERCE,
    );
    const refundId = await this.payments.refund(
      pre.secret,
      pre.payment_id,
      Number(pre.amount),
      'Order closed before payment',
    );
    return this.scope.run(
      req,
      'orders.manage',
      async (tx, ctx) => {
        await tx.execute(sql`update order_payments set status = 'refunded', refund_id = ${refundId}, refunded_at = now(),
          refund_due = false where id = ${paymentId}::uuid`);
        await commerceAudit(tx, ctx, 'order.late_payment_refunded', 'order', orderId, {
          paymentId,
          refundId,
        });
        await emitEvent(tx, ctx.tenantId, 'order.refunded', {
          orderId,
          refundId,
          amount: Number(pre.amount),
        });
        return this.view(tx, ctx, orderId);
      },
      COMMERCE,
    );
  }
}

@Controller('orders')
export class OrdersController {
  constructor(@Inject(OrdersService) private readonly svc: OrdersService) {}

  @Get()
  list(@Query(new ZodPipe(orderQuery)) q: OrderQuery, @Req() req: AppRequest) {
    return this.svc.list(req, q);
  }

  @Get(':id')
  get(@Param('id', new ZodPipe(uuid)) id: string, @Req() req: AppRequest) {
    return this.svc.get(req, id);
  }

  @Post(':id/status')
  @HttpCode(200)
  move(
    @Param('id', new ZodPipe(uuid)) id: string,
    @Body(new ZodPipe(moveOrderRequest)) body: MoveInput,
    @Req() req: AppRequest,
  ) {
    return this.svc.move(req, id, body);
  }

  @Post(':id/confirm')
  @HttpCode(200)
  @RequireIdempotency()
  confirm(
    @Param('id', new ZodPipe(uuid)) id: string,
    @Body(new ZodPipe(confirmOrderRequest)) body: z.infer<typeof confirmOrderRequest>,
    @Req() req: AppRequest,
  ) {
    return this.svc.confirm(req, id, body);
  }

  @Post(':id/tracking')
  @HttpCode(200)
  tracking(
    @Param('id', new ZodPipe(uuid)) id: string,
    @Body(new ZodPipe(trackingRequest)) body: z.infer<typeof trackingRequest>,
    @Req() req: AppRequest,
  ) {
    return this.svc.tracking(req, id, body.note);
  }

  @Post(':id/cancel')
  @HttpCode(200)
  @RequireIdempotency()
  cancel(
    @Param('id', new ZodPipe(uuid)) id: string,
    @Body(new ZodPipe(cancelOrderRequest)) body: z.infer<typeof cancelOrderRequest>,
    @Req() req: AppRequest,
  ) {
    return this.svc.cancel(req, id, body.reason);
  }

  @Post(':id/payments/:paymentId/refund')
  @HttpCode(200)
  @RequireIdempotency()
  refundLate(
    @Param('id', new ZodPipe(uuid)) id: string,
    @Param('paymentId', new ZodPipe(uuid)) paymentId: string,
    @Req() req: AppRequest,
  ) {
    return this.svc.refundLate(req, id, paymentId);
  }
}
