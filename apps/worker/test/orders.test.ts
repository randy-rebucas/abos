import { randomBytes, randomUUID } from 'node:crypto';
import { createDatabase, type DatabaseHandle, withUser } from '@abos/database';
import { type CheckoutState, GatewayError, type PaymentGateway } from '@abos/payments';
import { deriveToken, encryptSecret } from '@abos/security';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadWorkerConfig } from '../src/config.js';
import { emailFor } from '../src/emails.js';
import { expireOrdersOnce } from '../src/orders.js';

/**
 * Milestone 11b: the worker expires unpaid orders past their hold, after asking PayMongo (with the
 * shop's own key) whether an open checkout was paid after all; and it emails buyers as orders move.
 */
const KEY = randomBytes(32).toString('base64');
let app: DatabaseHandle;
let owner: DatabaseHandle;
let buyer: string;
let tenant: string;
let branch: string;
let warehouse: string;

/** A PayMongo stand-in: checkouts are whatever the test says they are. */
class Gateway implements PaymentGateway {
  readonly name = 'paymongo' as const;
  readonly states = new Map<string, CheckoutState>();
  readonly expired: string[] = [];
  readonly keys: string[] = [];
  down = false;
  async getCheckout(key: string, id: string): Promise<CheckoutState> {
    this.keys.push(key);
    if (this.down) throw new GatewayError(0, 'unreachable');
    return this.states.get(id) ?? { id, url: 'https://x.test', status: 'active', payment: null };
  }
  async expireCheckout(_key: string, id: string): Promise<void> {
    this.expired.push(id);
  }
  createCheckout(): Promise<CheckoutState> {
    throw new Error('not used');
  }
  refund(): Promise<{ id: string }> {
    throw new Error('not used');
  }
  async verifyKey(): Promise<void> {}
  createWebhook(): Promise<{ id: string; secret: string }> {
    throw new Error('not used');
  }
  async disableWebhook(): Promise<void> {}
}

beforeAll(async () => {
  app = createDatabase(process.env.TEST_DATABASE_URL!, { max: 2 });
  owner = createDatabase(process.env.TEST_DATABASE_OWNER_URL!, { max: 2 });
  buyer = randomUUID();
  const shopOwner = randomUUID();
  await owner.db.execute(sql`
    insert into users (id, email, name, password_hash, email_verified_at) values
      (${buyer}, ${`b-${buyer}@example.test`}, 'Mia Santos', 'x', now()),
      (${shopOwner}, ${`o-${shopOwner}@example.test`}, 'Shop owner', 'x', now())`);
  tenant = await withUser(app.db, shopOwner, async (tx) => {
    const rows = await tx.execute<{ id: string }>(
      sql`select app_create_tenant('Web Shop', ${`w-${randomUUID().slice(0, 8)}`}, 'PH', 'PHP', 'Asia/Manila', 'MAIN', 'Main') as id`,
    );
    return rows[0]!.id;
  });
  branch = (
    await owner.db.execute<{ id: string }>(sql`select id from branches where tenant_id = ${tenant}`)
  )[0]!.id;
  warehouse = (
    await owner.db.execute<{ id: string }>(sql`select id from warehouses where tenant_id = ${tenant}`)
  )[0]!.id;
  await owner.db.execute(sql`
    insert into storefront_settings (tenant_id, enabled, display_name, gateway_public_key, gateway_secret_enc,
      gateway_live, gateway_methods)
    values (${tenant}, true, 'Web Shop', 'pk_test_abcdefgh1', ${encryptSecret(KEY, 'sk_test_shopkey01')}, false,
      array['gcash'])`);
});
afterAll(async () => {
  await app.close();
  await owner.close();
});

let seq = 0;
async function order(mode: 'online' | 'at_pickup', holdMinutes: number, checkout?: string): Promise<string> {
  seq++;
  const id = (
    await owner.db.execute<{ id: string }>(sql`
      insert into orders (tenant_id, number, branch_id, warehouse_id, buyer_user_id, client_uuid, status, fulfilment,
        contact_name, contact_phone, contact_email, payment_mode, payment_status, currency, items_total, fee, total,
        hold_until)
      values (${tenant}, ${`WEB-T${seq}-${randomUUID().slice(0, 4)}`}, ${branch}, ${warehouse}, ${buyer}, ${randomUUID()},
        ${mode === 'online' ? 'awaiting_payment' : 'placed'}, 'pickup', 'Mia Santos', '+63 917 555 0199',
        ${`b-${buyer}@example.test`}, ${mode}, 'unpaid', 'PHP', 50000, 0, 50000,
        now() + make_interval(mins => ${holdMinutes}))
      returning id`)
  )[0]!.id;
  if (checkout)
    await owner.db.execute(sql`
      insert into order_payments (tenant_id, order_id, provider, checkout_id, checkout_url, amount, status)
      values (${tenant}, ${id}, 'paymongo', ${checkout}, 'https://x.test', 50000, 'pending')`);
  return id;
}

async function status(id: string) {
  return (
    await owner.db.execute<{ status: string; payment_status: string }>(
      sql`select status, payment_status from orders where id = ${id}`,
    )
  )[0]!;
}

describe('order expiry', () => {
  it('expires unpaid orders past their hold and closes their checkouts', async () => {
    const gw = new Gateway();
    const online = await order('online', -5, `cs_${randomUUID().slice(0, 8)}`);
    const pickup = await order('at_pickup', -5);
    const fresh = await order('online', 20, `cs_${randomUUID().slice(0, 8)}`);
    const n = await expireOrdersOnce(app.db, { gateway: gw, encryptionKey: KEY });
    expect(n).toBeGreaterThanOrEqual(2);
    expect((await status(online)).status).toBe('expired');
    expect((await status(pickup)).status).toBe('expired');
    expect((await status(fresh)).status).toBe('awaiting_payment');
    expect(gw.keys).toContain('sk_test_shopkey01');
    expect(gw.expired.length).toBe(1);
    const payment = await owner.db.execute<{ status: string }>(
      sql`select status from order_payments where order_id = ${online}`,
    );
    expect(payment[0]!.status).toBe('expired');
    const audit = await owner.db.execute(
      sql`select 1 from audit_logs where entity_id = ${online} and action = 'order.expired'`,
    );
    expect(audit.length).toBe(1);
  });

  it('places an order whose checkout was paid instead of expiring it', async () => {
    const gw = new Gateway();
    const checkout = `cs_${randomUUID().slice(0, 8)}`;
    const id = await order('online', -5, checkout);
    gw.states.set(checkout, {
      id: checkout,
      url: 'https://x.test',
      status: 'paid',
      payment: { id: 'pay_late1', amount: 50000, fee: 1250, method: 'gcash' },
    });
    await expireOrdersOnce(app.db, { gateway: gw, encryptionKey: KEY });
    expect(await status(id)).toMatchObject({ status: 'placed', payment_status: 'paid' });
    expect(gw.expired).toEqual([]);
  });

  it('waits for the next round when PayMongo cannot be reached', async () => {
    const gw = new Gateway();
    gw.down = true;
    const id = await order('online', -5, `cs_${randomUUID().slice(0, 8)}`);
    const logs: string[] = [];
    await expireOrdersOnce(app.db, { gateway: gw, encryptionKey: KEY, log: (m) => logs.push(m) });
    expect((await status(id)).status).toBe('awaiting_payment');
    expect(logs.some((l) => l.includes(id))).toBe(true);
    gw.down = false;
    await expireOrdersOnce(app.db, { gateway: gw, encryptionKey: KEY });
    expect((await status(id)).status).toBe('expired');
  });

  it('refuses to run as a user', async () => {
    await expect(
      withUser(app.db, buyer, (tx) => tx.execute(sql`select * from app_orders_due(10)`)),
    ).rejects.toThrow();
  });
});

describe('order emails', () => {
  const config = loadWorkerConfig({
    ...process.env,
    DATABASE_URL: process.env.TEST_DATABASE_URL,
    REDIS_URL: process.env.TEST_REDIS_URL,
    STOREFRONT_URL: 'https://shop.example.test/',
  });
  const event = (payload: Record<string, unknown>) => ({
    id: '1',
    tenantId: tenant,
    type: 'order.updated',
    payload: {
      orderId: 'o1',
      number: 'WEB-000001',
      status: 'placed',
      fulfilment: 'pickup',
      paymentStatus: 'paid',
      email: 'mia@example.test',
      name: 'Mia <Santos>',
      shopName: 'Web Shop',
      slug: 'web-shop',
      total: 125000,
      currency: 'PHP',
      reason: null,
      ...payload,
    },
    createdAt: new Date().toISOString(),
  });

  it('tells the buyer what happened, with a link to the order', () => {
    const placed = emailFor(event({}), config)!;
    expect(placed.subject).toBe('Web Shop: order WEB-000001 received');
    expect(placed.text).toContain('PHP 1,250.00, paid');
    expect(placed.text).toContain('https://shop.example.test/web-shop/orders/o1');
    expect(placed.html).toContain('Mia &lt;Santos&gt;');

    const ready = emailFor(event({ status: 'ready', paymentStatus: 'unpaid' }), config)!;
    expect(ready.text).toContain('Please pay PHP 1,250.00 at pickup.');
    expect(emailFor(event({ status: 'ready', fulfilment: 'delivery' }), config)).toBeNull();
    expect(emailFor(event({ status: 'preparing' }), config)).toBeNull();

    const cancelled = emailFor(
      event({ status: 'cancelled', paymentStatus: 'refunded', reason: 'Sold out' }),
      config,
    )!;
    expect(cancelled.text).toContain('cancelled: Sold out');
    expect(cancelled.text).toContain('is being refunded');
  });

  it('tells a wholesale buyer when the order is sent and when the shop confirms it (ADR-040)', () => {
    const sent = emailFor(
      event({ status: 'submitted', paymentMode: 'account', paymentStatus: 'unpaid' }),
      config,
    )!;
    expect(sent.subject).toBe('Web Shop: order WEB-000001 sent');
    expect(sent.text).toContain('confirms the order');
    const confirmed = emailFor(
      event({ status: 'placed', paymentMode: 'account', paymentStatus: 'unpaid', confirmed: true }),
      config,
    )!;
    expect(confirmed.subject).toBe('Web Shop: order WEB-000001 confirmed');
    expect(confirmed.text).toContain('to be charged to your account');
    const pay = emailFor(
      event({ status: 'awaiting_payment', paymentMode: 'online', confirmed: true }),
      config,
    )!;
    expect(pay.subject).toContain('ready to pay');
    // A retail order awaiting payment has its checkout open already: no email.
    expect(emailFor(event({ status: 'awaiting_payment', paymentMode: 'online' }), config)).toBeNull();
    const ready = emailFor(
      event({ status: 'ready', paymentMode: 'account', paymentStatus: 'unpaid' }),
      config,
    )!;
    expect(ready.text).toContain('charged to your account');
  });

  it('invites a wholesale buyer with a link that carries a re-derived token', () => {
    const expiresAt = '2026-12-20T00:00:00.000Z';
    const mail = emailFor(
      {
        id: '2',
        tenantId: tenant,
        type: 'wholesale_buyer.invited',
        payload: {
          buyerId: 'b1',
          email: 'ben@example.test',
          shopName: 'Web Shop',
          business: 'Fishy Business Co.',
          inviterName: 'Ana',
          expiresAt,
        },
      },
      config,
    )!;
    expect(mail.to).toBe('ben@example.test');
    expect(mail.subject).toBe('Web Shop: order online for Fishy Business Co.');
    const token = deriveToken(config.TOKEN_SECRET, 'buyer_invitation', `b1:${expiresAt}`);
    expect(mail.text).toContain(`https://shop.example.test/invite/${token}`);
  });
});
