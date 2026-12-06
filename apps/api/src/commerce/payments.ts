import { Inject, Injectable, Logger } from '@nestjs/common';
import type { CheckoutLine, CheckoutState } from '@abos/payments';
import type { Tx } from '@abos/database';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import type { AppConfig } from '../config.js';
import { AppError } from '../common/errors.js';
import { CONFIG } from '../common/tokens.js';
import {
  GatewayKeys,
  gatewayFailure,
  PAYMENT_GATEWAY,
  type PaymentGateway,
  tenantGateway,
} from './common.js';

const checkoutContext = z.object({
  tenantId: z.string(),
  orderId: z.string(),
  number: z.string(),
  total: z.number().int(),
  currency: z.string(),
  channel: z.enum(['web', 'app']),
  contactName: z.string(),
  contactEmail: z.string(),
  contactPhone: z.string(),
  slug: z.string(),
  shopName: z.string(),
  lines: z.array(
    z.object({
      description: z.string(),
      quantity: z.coerce.number(),
      unitPrice: z.number().int(),
      lineTotal: z.number().int(),
    }),
  ),
  pending: z.object({ checkoutId: z.string(), checkoutUrl: z.string() }).nullable(),
});
export type CheckoutContext = z.infer<typeof checkoutContext>;

export type PaymentOutcome = 'placed' | 'refund_due' | 'already' | 'not_paid' | 'unknown';

/** PayMongo line items: whole units at the unit price, or the line's total as one item. */
export function checkoutLines(lines: CheckoutContext['lines']): CheckoutLine[] {
  return lines.map((l) =>
    Number.isInteger(l.quantity) && l.quantity * l.unitPrice === l.lineTotal
      ? { name: l.description, amount: l.unitPrice, quantity: l.quantity }
      : { name: `${l.description} × ${l.quantity}`, amount: l.lineTotal, quantity: 1 },
  );
}

/**
 * Online payment of orders through the shop's own PayMongo account (ADR-039). Calls to PayMongo run
 * outside database transactions; what PayMongo says is recorded by app_order_payment_result, and
 * only from a session read with the shop's own key.
 */
@Injectable()
export class OrderPayments {
  private readonly logger = new Logger('OrderPayments');

  constructor(
    @Inject(PAYMENT_GATEWAY) private readonly gateway: PaymentGateway,
    @Inject(GatewayKeys) private readonly keys: GatewayKeys,
    @Inject(CONFIG) private readonly config: AppConfig,
  ) {}

  /** The buyer's order as checkout needs it (theirs, awaiting payment, still held). */
  async context(tx: Tx, orderId: string): Promise<CheckoutContext> {
    const rows = await tx.execute<{ v: unknown }>(sql`select app_order_checkout(${orderId}::uuid) as v`);
    return checkoutContext.parse(rows[0]!.v);
  }

  async secretFor(tx: Tx, tenantId: string): Promise<string> {
    const g = await tenantGateway(tx, this.keys, tenantId);
    if (!g) throw new AppError('payment_gateway_error', 'This shop does not take online payment any more.');
    return g.secretKey;
  }

  async methodsFor(tx: Tx, tenantId: string): Promise<string[]> {
    const g = await tenantGateway(tx, this.keys, tenantId);
    return g?.methods ?? [];
  }

  /** Opens a PayMongo checkout for the order (no transaction open while it runs). */
  async open(c: CheckoutContext, secretKey: string, methods: string[]): Promise<CheckoutState> {
    const site = this.config.STOREFRONT_URL.replace(/\/$/, '');
    // The customer app opens PayMongo in its browser; the storefront's return page sends it back to the app.
    const back =
      c.channel === 'app' ? `${site}/app-return/${c.orderId}` : `${site}/${c.slug}/orders/${c.orderId}`;
    try {
      return await this.gateway.createCheckout(secretKey, {
        lines: checkoutLines(c.lines),
        methods: methods.length > 0 ? methods : ['gcash', 'card'],
        reference: c.number,
        description: `${c.shopName} order ${c.number}`,
        successUrl: `${back}?paid=1`,
        cancelUrl: back,
        billing: { name: c.contactName, email: c.contactEmail, phone: c.contactPhone },
        metadata: { orderId: c.orderId, tenantId: c.tenantId, number: c.number },
      });
    } catch (err) {
      throw gatewayFailure(err);
    }
  }

  /** Reads a checkout with the shop's key (outside any transaction). */
  async read(secretKey: string, checkoutId: string): Promise<CheckoutState> {
    try {
      return await this.gateway.getCheckout(secretKey, checkoutId);
    } catch (err) {
      throw gatewayFailure(err);
    }
  }

  /** Best effort: closes checkouts nobody should pay any more. */
  async expire(secretKey: string, checkoutIds: readonly string[]): Promise<void> {
    for (const id of checkoutIds) {
      try {
        await this.gateway.expireCheckout(secretKey, id);
      } catch (err) {
        this.logger.warn(`Could not expire checkout ${id}: ${err instanceof Error ? err.message : err}`);
      }
    }
  }

  /** Records what a session read says. Paid sessions place the order (or mark the payment for refund). */
  async record(tx: Tx, tenantId: string, state: CheckoutState): Promise<PaymentOutcome> {
    if (state.status === 'active') return 'not_paid';
    const p = state.payment;
    const rows = await tx.execute<{ v: { outcome: PaymentOutcome } }>(sql`
      select app_order_payment_result(${tenantId}::uuid, ${state.id}, ${state.status === 'paid'},
        ${p?.id ?? null}, ${p?.method ?? null}, ${p?.amount ?? null}, ${p?.fee ?? null}) as v`);
    return rows[0]!.v.outcome;
  }

  async refund(secretKey: string, paymentId: string, amount: number, notes: string): Promise<string> {
    try {
      return (await this.gateway.refund(secretKey, paymentId, amount, notes)).id;
    } catch (err) {
      throw gatewayFailure(err);
    }
  }
}
