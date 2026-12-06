import { randomUUID } from 'node:crypto';
import {
  type CheckoutState,
  type CreateCheckoutInput,
  GatewayError,
  type PaymentGateway,
} from '@abos/payments';

/**
 * An in-memory PayMongo for tests: no network. A key works when it is a well-formed test key that is
 * not listed in `badKeys`; `pay` marks a checkout paid as PayMongo would after the buyer pays.
 */
export class FakePayments implements PaymentGateway {
  readonly name = 'paymongo' as const;
  readonly checkouts = new Map<string, CheckoutState & { key: string; input: CreateCheckoutInput }>();
  readonly refunds: { key: string; paymentId: string; amount: number }[] = [];
  readonly expired: string[] = [];
  readonly webhooks = new Map<string, { url: string; secret: string; key: string; disabled: boolean }>();
  readonly badKeys = new Set<string>();
  /** When set, the next call fails as if PayMongo were down. */
  down = false;

  private check(key: string) {
    if (this.down) throw new GatewayError(0, 'PayMongo could not be reached.');
    if (!/^sk_(test|live)_/.test(key) || this.badKeys.has(key))
      throw new GatewayError(401, 'Invalid API key.');
  }

  async createCheckout(key: string, input: CreateCheckoutInput): Promise<CheckoutState> {
    this.check(key);
    const id = `cs_${randomUUID().replace(/-/g, '')}`;
    const state = { id, url: `https://checkout.test/${id}`, status: 'active' as const, payment: null };
    this.checkouts.set(id, { ...state, key, input });
    return state;
  }

  async getCheckout(key: string, id: string): Promise<CheckoutState> {
    this.check(key);
    const c = this.checkouts.get(id);
    if (!c || c.key !== key) throw new GatewayError(404, 'No such checkout session.');
    return { id: c.id, url: c.url, status: c.status, payment: c.payment };
  }

  async expireCheckout(key: string, id: string): Promise<void> {
    this.check(key);
    const c = this.checkouts.get(id);
    if (!c || c.key !== key) throw new GatewayError(404, 'No such checkout session.');
    if (c.status === 'active') c.status = 'expired';
    this.expired.push(id);
  }

  async refund(key: string, paymentId: string, amount: number): Promise<{ id: string }> {
    this.check(key);
    this.refunds.push({ key, paymentId, amount });
    return { id: `ref_${randomUUID().slice(0, 8)}` };
  }

  async verifyKey(key: string): Promise<void> {
    this.check(key);
  }

  async createWebhook(key: string, url: string): Promise<{ id: string; secret: string }> {
    this.check(key);
    const id = `hook_${randomUUID().slice(0, 8)}`;
    const secret = `whsk_${randomUUID().replace(/-/g, '')}`;
    this.webhooks.set(id, { url, secret, key, disabled: false });
    return { id, secret };
  }

  async disableWebhook(key: string, id: string): Promise<void> {
    this.check(key);
    const w = this.webhooks.get(id);
    if (w) w.disabled = true;
  }

  /** The buyer pays a checkout (the whole amount unless told otherwise). */
  pay(id: string, opts: { method?: string; amount?: number; fee?: number } = {}): string {
    const c = this.checkouts.get(id);
    if (!c) throw new Error(`No checkout ${id}`);
    const amount = opts.amount ?? c.input.lines.reduce((a, l) => a + l.amount * l.quantity, 0);
    const paymentId = `pay_${randomUUID().slice(0, 8)}`;
    c.status = 'paid';
    c.payment = {
      id: paymentId,
      amount,
      fee: opts.fee ?? Math.round(amount * 0.025),
      method: opts.method ?? 'gcash',
    };
    return paymentId;
  }

  /** The last checkout opened. */
  last(): CheckoutState & { key: string; input: CreateCheckoutInput } {
    const all = [...this.checkouts.values()];
    if (all.length === 0) throw new Error('No checkout opened');
    return all[all.length - 1]!;
  }
}
