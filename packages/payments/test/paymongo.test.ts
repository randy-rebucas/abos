import { describe, expect, it } from 'vitest';
import {
  GatewayError,
  PayMongoGateway,
  readCheckout,
  readWebhookEvent,
  signWebhook,
  verifyWebhookSignature,
} from '../src/index.js';

const session = (status: string, payments: unknown[] = []) => ({
  id: 'cs_abc',
  type: 'checkout_session',
  attributes: { checkout_url: 'https://checkout.paymongo.com/cs_abc', status, payments },
});
const paidPayment = {
  id: 'pay_1',
  attributes: { amount: 150000, fee: 3750, status: 'paid', source: { type: 'gcash' } },
};

describe('reading checkout sessions', () => {
  it('reports an open session, a paid one and an expired one', () => {
    expect(readCheckout(session('active'))).toEqual({
      id: 'cs_abc',
      url: 'https://checkout.paymongo.com/cs_abc',
      status: 'active',
      payment: null,
    });
    expect(readCheckout(session('active', [paidPayment]))).toMatchObject({
      status: 'paid',
      payment: { id: 'pay_1', amount: 150000, fee: 3750, method: 'gcash' },
    });
    expect(readCheckout(session('expired')).status).toBe('expired');
    // A failed attempt is not a payment.
    expect(
      readCheckout(session('active', [{ id: 'pay_2', attributes: { amount: 1, status: 'failed' } }])).payment,
    ).toBeNull();
  });

  it('reads the paid checkout out of a webhook event, and ignores other events', () => {
    const paid = readWebhookEvent({
      data: { attributes: { type: 'checkout_session.payment.paid', data: session('active', [paidPayment]) } },
    });
    expect(paid.checkout?.payment?.id).toBe('pay_1');
    expect(
      readWebhookEvent({ data: { attributes: { type: 'payment.failed', data: {} } } }).checkout,
    ).toBeNull();
  });
});

describe('webhook signatures', () => {
  const body = '{"data":{"id":"evt_1"}}';
  const now = 1_800_000_000;

  it('accepts the right signature for test and live keys only', () => {
    const test = signWebhook(body, 'whsk_secret', false, now);
    expect(verifyWebhookSignature(test, body, 'whsk_secret', false, now)).toBe(true);
    expect(verifyWebhookSignature(test, body, 'whsk_secret', true, now)).toBe(false);
    const live = signWebhook(body, 'whsk_secret', true, now);
    expect(verifyWebhookSignature(live, Buffer.from(body), 'whsk_secret', true, now)).toBe(true);
  });

  it('refuses a changed body, another secret, a missing header and an old timestamp', () => {
    const sig = signWebhook(body, 'whsk_secret', false, now);
    expect(verifyWebhookSignature(sig, body + ' ', 'whsk_secret', false, now)).toBe(false);
    expect(verifyWebhookSignature(sig, body, 'whsk_other', false, now)).toBe(false);
    expect(verifyWebhookSignature(undefined, body, 'whsk_secret', false, now)).toBe(false);
    expect(verifyWebhookSignature(sig, body, 'whsk_secret', false, now + 301)).toBe(false);
  });
});

describe('the PayMongo client', () => {
  it('sends the secret key as Basic auth and line items in centavos', async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const fakeFetch = (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return new Response(JSON.stringify({ data: session('active') }), { status: 200 });
    }) as unknown as typeof fetch;
    const gw = new PayMongoGateway('https://example.test', fakeFetch);
    const out = await gw.createCheckout('sk_test_abc', {
      lines: [{ name: 'Neon tetra', amount: 4500, quantity: 10 }],
      methods: ['gcash', 'card'],
      reference: 'WEB-000001',
      description: 'Order WEB-000001',
      successUrl: 'https://shop.test/ok',
      cancelUrl: 'https://shop.test/cancel',
      billing: { name: 'Ana', email: 'ana@example.test', phone: '09170000000' },
      metadata: { orderId: 'o1' },
    });
    expect(out.url).toBe('https://checkout.paymongo.com/cs_abc');
    expect(calls[0]!.url).toBe('https://example.test/v1/checkout_sessions');
    expect((calls[0]!.init.headers as Record<string, string>).Authorization).toBe(
      `Basic ${Buffer.from('sk_test_abc:').toString('base64')}`,
    );
    const sent = JSON.parse(String(calls[0]!.init.body));
    expect(sent.data.attributes.line_items).toEqual([
      { name: 'Neon tetra', amount: 4500, quantity: 10, currency: 'PHP' },
    ]);
    expect(sent.data.attributes.reference_number).toBe('WEB-000001');
  });

  it("raises PayMongo's error detail with its status", async () => {
    const fakeFetch = (async () =>
      new Response(JSON.stringify({ errors: [{ detail: 'API key is invalid.' }] }), {
        status: 401,
      })) as unknown as typeof fetch;
    const gw = new PayMongoGateway('https://example.test', fakeFetch);
    await expect(gw.verifyKey('sk_test_bad')).rejects.toEqual(new GatewayError(401, 'API key is invalid.'));
  });
});
