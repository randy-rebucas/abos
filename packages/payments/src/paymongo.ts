import { createHmac, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';

/**
 * PayMongo (decision D-3, ADR-039): each shop connects its own account, so every call carries that
 * shop's secret key. Amounts are integer centavos, as everywhere in ABOS.
 *
 * Only what online orders need: hosted Checkout sessions, reading and expiring them, refunds, and the
 * webhook that reports payments. A payment is never trusted from the browser: the API reads the
 * session from PayMongo with the shop's key, or accepts a webhook whose signature checks out.
 */

export const PAYMONGO_API = 'https://api.paymongo.com';

export class GatewayError extends Error {
  constructor(
    /** HTTP status from PayMongo, or 0 when it could not be reached. */
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'GatewayError';
  }
}

export interface CheckoutLine {
  name: string;
  /** Centavos per unit. */
  amount: number;
  quantity: number;
}

export interface CreateCheckoutInput {
  lines: CheckoutLine[];
  methods: string[];
  /** The order number, shown to the buyer and on PayMongo's records. */
  reference: string;
  description: string;
  successUrl: string;
  cancelUrl: string;
  billing: { name: string; email: string; phone: string };
  metadata: Record<string, string>;
}

export interface CheckoutPayment {
  id: string;
  amount: number;
  fee: number | null;
  /** gcash, card, paymaya, … */
  method: string | null;
}

export interface CheckoutState {
  id: string;
  url: string;
  /** paid: a payment succeeded; active: still open; expired: closed without one. */
  status: 'active' | 'paid' | 'expired';
  payment: CheckoutPayment | null;
}

/** What ABOS needs from a payment gateway. Tests replace it with a fake. */
export interface PaymentGateway {
  readonly name: 'paymongo';
  createCheckout(secretKey: string, input: CreateCheckoutInput): Promise<CheckoutState>;
  getCheckout(secretKey: string, id: string): Promise<CheckoutState>;
  expireCheckout(secretKey: string, id: string): Promise<void>;
  refund(secretKey: string, paymentId: string, amount: number, notes: string): Promise<{ id: string }>;
  /** Checks the key works (a cheap read). */
  verifyKey(secretKey: string): Promise<void>;
  /** Registers the webhook for paid checkouts; answers its id and signing secret. */
  createWebhook(secretKey: string, url: string): Promise<{ id: string; secret: string }>;
  disableWebhook(secretKey: string, id: string): Promise<void>;
}

const payment = z.object({
  id: z.string(),
  attributes: z.object({
    amount: z.number().int(),
    fee: z.number().int().nullish(),
    status: z.string(),
    source: z.object({ type: z.string().nullish() }).nullish(),
    payment_method_type: z.string().nullish(),
  }),
});

const checkoutSession = z.object({
  id: z.string(),
  attributes: z.object({
    checkout_url: z.string(),
    status: z.string(),
    payments: z.array(payment).nullish(),
    payment_intent: z
      .object({ id: z.string().nullish(), attributes: z.object({ status: z.string().nullish() }).nullish() })
      .nullish(),
  }),
});
type CheckoutSession = z.infer<typeof checkoutSession>;

/** A checkout session as ABOS sees it. Exported for the webhook, which carries the same resource. */
export function readCheckout(raw: unknown): CheckoutState {
  const s: CheckoutSession = checkoutSession.parse(raw);
  const paid = (s.attributes.payments ?? []).find((p) => p.attributes.status === 'paid') ?? null;
  return {
    id: s.id,
    url: s.attributes.checkout_url,
    status: paid ? 'paid' : s.attributes.status === 'active' ? 'active' : 'expired',
    payment: paid
      ? {
          id: paid.id,
          amount: paid.attributes.amount,
          fee: paid.attributes.fee ?? null,
          method: paid.attributes.source?.type ?? paid.attributes.payment_method_type ?? null,
        }
      : null,
  };
}

export class PayMongoGateway implements PaymentGateway {
  readonly name = 'paymongo' as const;

  constructor(
    private readonly base = PAYMONGO_API,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  private async call(
    secretKey: string,
    method: 'GET' | 'POST',
    path: string,
    body?: unknown,
  ): Promise<unknown> {
    let res: Response;
    try {
      res = await this.fetchImpl(`${this.base}${path}`, {
        method,
        headers: {
          Authorization: `Basic ${Buffer.from(`${secretKey}:`).toString('base64')}`,
          Accept: 'application/json',
          ...(body ? { 'Content-Type': 'application/json' } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(15_000),
      });
    } catch (err) {
      throw new GatewayError(0, `PayMongo could not be reached: ${err instanceof Error ? err.message : err}`);
    }
    const text = await res.text();
    let json: unknown = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      // A non-JSON answer is reported below with its status.
    }
    if (!res.ok) {
      const detail = (json as { errors?: { detail?: string }[] } | null)?.errors?.[0]?.detail;
      throw new GatewayError(res.status, detail ?? `PayMongo answered ${res.status}`);
    }
    return json;
  }

  private static data(json: unknown): unknown {
    return (json as { data?: unknown } | null)?.data;
  }

  async createCheckout(secretKey: string, input: CreateCheckoutInput): Promise<CheckoutState> {
    const json = await this.call(secretKey, 'POST', '/v1/checkout_sessions', {
      data: {
        attributes: {
          line_items: input.lines.map((l) => ({
            name: l.name.slice(0, 255),
            amount: l.amount,
            quantity: l.quantity,
            currency: 'PHP',
          })),
          payment_method_types: input.methods,
          reference_number: input.reference,
          description: input.description.slice(0, 255),
          success_url: input.successUrl,
          cancel_url: input.cancelUrl,
          billing: input.billing,
          send_email_receipt: true,
          show_line_items: true,
          show_description: true,
          metadata: input.metadata,
        },
      },
    });
    return readCheckout(PayMongoGateway.data(json));
  }

  async getCheckout(secretKey: string, id: string): Promise<CheckoutState> {
    const json = await this.call(secretKey, 'GET', `/v1/checkout_sessions/${encodeURIComponent(id)}`);
    return readCheckout(PayMongoGateway.data(json));
  }

  async expireCheckout(secretKey: string, id: string): Promise<void> {
    await this.call(secretKey, 'POST', `/v1/checkout_sessions/${encodeURIComponent(id)}/expire`);
  }

  async refund(secretKey: string, paymentId: string, amount: number, notes: string): Promise<{ id: string }> {
    const json = await this.call(secretKey, 'POST', '/v1/refunds', {
      data: {
        attributes: {
          amount,
          payment_id: paymentId,
          reason: 'requested_by_customer',
          notes: notes.slice(0, 255),
        },
      },
    });
    return z.object({ id: z.string() }).parse(PayMongoGateway.data(json));
  }

  async verifyKey(secretKey: string): Promise<void> {
    await this.call(secretKey, 'GET', '/v1/webhooks');
  }

  async createWebhook(secretKey: string, url: string): Promise<{ id: string; secret: string }> {
    const json = await this.call(secretKey, 'POST', '/v1/webhooks', {
      data: { attributes: { url, events: ['checkout_session.payment.paid'] } },
    });
    const d = z
      .object({ id: z.string(), attributes: z.object({ secret_key: z.string() }) })
      .parse(PayMongoGateway.data(json));
    return { id: d.id, secret: d.attributes.secret_key };
  }

  async disableWebhook(secretKey: string, id: string): Promise<void> {
    await this.call(secretKey, 'POST', `/v1/webhooks/${encodeURIComponent(id)}/disable`);
  }
}

// Webhooks -------------------------------------------------------------------------------------------------

/** Signatures older than this are refused, so a captured request cannot be replayed later. */
export const WEBHOOK_TOLERANCE_SECONDS = 300;

/**
 * Checks the Paymongo-Signature header ("t=<unix seconds>,te=<test hmac>,li=<live hmac>"): the HMAC is
 * SHA-256 over "<t>.<raw body>" with the webhook's secret key, compared with te for test keys and li for
 * live keys.
 */
export function verifyWebhookSignature(
  header: string | undefined,
  rawBody: Buffer | string,
  secret: string,
  live: boolean,
  nowSeconds = Math.floor(Date.now() / 1000),
): boolean {
  if (!header) return false;
  const parts = new Map(
    header.split(',').map((p) => {
      const i = p.indexOf('=');
      return [p.slice(0, i).trim(), p.slice(i + 1).trim()] as const;
    }),
  );
  const t = parts.get('t');
  const given = parts.get(live ? 'li' : 'te');
  if (!t || !given || !/^\d+$/.test(t)) return false;
  if (Math.abs(nowSeconds - Number(t)) > WEBHOOK_TOLERANCE_SECONDS) return false;
  const body = typeof rawBody === 'string' ? rawBody : rawBody.toString('utf8');
  const expected = createHmac('sha256', secret).update(`${t}.${body}`).digest('hex');
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(given, 'utf8');
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Signs a body as PayMongo does (for tests and for checking a set-up by hand). */
export function signWebhook(
  rawBody: string,
  secret: string,
  live: boolean,
  t = Math.floor(Date.now() / 1000),
) {
  const hmac = createHmac('sha256', secret).update(`${t}.${rawBody}`).digest('hex');
  return `t=${t},te=${live ? '' : hmac},li=${live ? hmac : ''}`;
}

/** The checkout a "checkout_session.payment.paid" event reports, or null for any other event. */
export function readWebhookEvent(body: unknown): { type: string; checkout: CheckoutState | null } {
  const e = z
    .object({ data: z.object({ attributes: z.object({ type: z.string(), data: z.unknown() }) }) })
    .parse(body);
  const type = e.data.attributes.type;
  return {
    type,
    checkout: type === 'checkout_session.payment.paid' ? readCheckout(e.data.attributes.data) : null,
  };
}
