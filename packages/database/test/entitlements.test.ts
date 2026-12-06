import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createDatabase,
  type DatabaseHandle,
  products,
  productVariants,
  withTenant,
  withUser,
} from '../src/index.js';

/**
 * Milestone 2 security in the database itself (ADR-006, ADR-019): plan limits under concurrency,
 * plan features on writes, platform staff separation, read-only support access and catalog isolation.
 * Everything runs as abos_app, the API's role.
 */
let app: DatabaseHandle;
let owner: DatabaseHandle;

async function makeUser(): Promise<string> {
  const id = randomUUID();
  await owner.db.execute(sql`
    insert into users (id, email, name, password_hash, email_verified_at)
    values (${id}, ${`u-${id}@example.test`}, 'Test user', 'x', now())`);
  return id;
}

async function createTenant(userId: string): Promise<string> {
  return withUser(app.db, userId, async (tx) => {
    const rows = await tx.execute<{ id: string }>(
      sql`select app_create_tenant('Shop', ${`t-${randomUUID().slice(0, 8)}`}, 'PH', 'PHP', 'Asia/Manila', 'MAIN', 'Main') as id`,
    );
    return rows[0]!.id;
  });
}

async function setOverride(
  tenantId: string,
  key: string,
  value: { enabled?: boolean; limit?: number | null },
) {
  await owner.db.execute(sql`
    insert into tenant_entitlement_overrides (tenant_id, key, enabled, limit_value, note)
    values (${tenantId}, ${key}, ${value.enabled ?? null}, ${value.limit ?? null}, 'test')
    on conflict (tenant_id, key) do update set enabled = excluded.enabled, limit_value = excluded.limit_value`);
}

async function staff(role: 'platform_admin' | 'support' | 'billing'): Promise<string> {
  const id = await makeUser();
  await owner.db.execute(sql`insert into platform_staff (user_id, role) values (${id}, ${role})`);
  return id;
}

function errorText(e: unknown): string {
  const err = e as { message?: string; cause?: { message?: string } };
  return `${err.cause?.message ?? ''} ${err.message ?? ''}`;
}

const insertWarehouse = (userId: string, tenantId: string, code: string) =>
  withTenant(app.db, { userId, tenantId }, (tx) =>
    tx.execute(sql`insert into warehouses (tenant_id, code, name) values (${tenantId}, ${code}, ${code})`),
  );

beforeAll(() => {
  app = createDatabase(process.env.TEST_DATABASE_URL!, { max: 10 });
  owner = createDatabase(process.env.TEST_DATABASE_OWNER_URL!, { max: 2 });
});

afterAll(async () => {
  await app.close();
  await owner.close();
});

describe('subscriptions', () => {
  it('starts a new tenant on a trial of the trial plan, with the starting categories', async () => {
    const u = await makeUser();
    const t = await createTenant(u);
    const rows = await owner.db.execute<{ code: string; status: string; days: number; cats: string }>(sql`
      select p.code, s.status, round(extract(epoch from s.trial_ends_at - now()) / 86400)::int as days,
             (select count(*) from product_categories c where c.tenant_id = ${t}) as cats
      from tenant_subscriptions s join subscription_plans p on p.id = s.plan_id where s.tenant_id = ${t}`);
    expect(rows[0]).toMatchObject({ code: 'business', status: 'trialing', days: 14 });
    expect(Number(rows[0]!.cats)).toBe(11);
  });

  it('turns features off when the trial has ended, and back on when active', async () => {
    const u = await makeUser();
    const t = await createTenant(u);
    const feature = () =>
      withTenant(app.db, { userId: u, tenantId: t }, async (tx) => {
        const r = await tx.execute<{ on: boolean; state: string }>(
          sql`select app_has_feature('inventory') as on, app_subscription_state(${t}::uuid) as state`,
        );
        return r[0]!;
      });
    expect(await feature()).toEqual({ on: true, state: 'trialing' });
    await owner.db.execute(
      sql`update tenant_subscriptions set trial_ends_at = now() - interval '1 minute' where tenant_id = ${t}`,
    );
    expect(await feature()).toEqual({ on: false, state: 'expired' });
    await expect(
      withTenant(app.db, { userId: u, tenantId: t }, (tx) =>
        tx.insert(products).values({ tenantId: t, name: 'Flakes' }),
      ),
    ).rejects.toSatisfy((e) => errorText(e).includes('row-level security'));
    await owner.db.execute(
      sql`update tenant_subscriptions set status = 'active', current_period_end = now() - interval '2 days' where tenant_id = ${t}`,
    );
    expect(await feature()).toEqual({ on: true, state: 'past_due' });
    await owner.db.execute(
      sql`update tenant_subscriptions set current_period_end = now() - interval '8 days' where tenant_id = ${t}`,
    );
    expect(await feature()).toEqual({ on: false, state: 'expired' });
  });
});

describe('limits', () => {
  it('refuses a branch past the limit, and an override raises it', async () => {
    const u = await makeUser();
    const t = await createTenant(u);
    await setOverride(t, 'branches', { limit: 2 });
    const add = (code: string) =>
      withTenant(app.db, { userId: u, tenantId: t }, (tx) =>
        tx.execute(
          sql`insert into branches (tenant_id, code, name, timezone) values (${t}, ${code}, ${code}, 'Asia/Manila')`,
        ),
      );
    await add('B2');
    await expect(add('B3')).rejects.toSatisfy((e) => errorText(e).includes('plan_limit_reached'));
    // Archiving frees the place; reactivating past the limit is refused.
    await withTenant(app.db, { userId: u, tenantId: t }, (tx) =>
      tx.execute(sql`update branches set status = 'archived' where tenant_id = ${t} and code = 'B2'`),
    );
    await add('B3');
    await expect(
      withTenant(app.db, { userId: u, tenantId: t }, (tx) =>
        tx.execute(sql`update branches set status = 'active' where tenant_id = ${t} and code = 'B2'`),
      ),
    ).rejects.toSatisfy((e) => errorText(e).includes('plan_limit_reached'));
    await setOverride(t, 'branches', { limit: null });
    await add('B4');
  });

  it('gives the last place to exactly one of many concurrent requests', async () => {
    const u = await makeUser();
    const t = await createTenant(u);
    await setOverride(t, 'warehouses', { limit: 2 }); // one exists already
    const results = await Promise.allSettled(
      Array.from({ length: 8 }, (_, i) => insertWarehouse(u, t, `W${i}`)),
    );
    const ok = results.filter((r) => r.status === 'fulfilled').length;
    expect(ok).toBe(1);
    for (const r of results) {
      if (r.status === 'rejected') expect(errorText(r.reason)).toContain('plan_limit_reached');
    }
    const count = await owner.db.execute<{ n: string }>(
      sql`select count(*) as n from warehouses where tenant_id = ${t} and status = 'active'`,
    );
    expect(Number(count[0]!.n)).toBe(2);
  });

  it('counts pending invitations against the user limit', async () => {
    const u = await makeUser();
    const t = await createTenant(u);
    await setOverride(t, 'members', { limit: 2 }); // the owner is one
    const invite = (email: string) =>
      withTenant(app.db, { userId: u, tenantId: t }, (tx) =>
        tx.execute(sql`insert into invitations (tenant_id, email, token_hash, expires_at)
                       values (${t}, ${email}, ${randomUUID()}, now() + interval '1 day')`),
      );
    await invite('a@example.test');
    await expect(invite('b@example.test')).rejects.toSatisfy((e) =>
      errorText(e).includes('plan_limit_reached'),
    );
  });
});

describe('catalog isolation', () => {
  it('hides one tenant’s products from another and blocks cross-tenant references', async () => {
    const ua = await makeUser();
    const ub = await makeUser();
    const ta = await createTenant(ua);
    const tb = await createTenant(ub);
    const pa = await withTenant(app.db, { userId: ua, tenantId: ta }, async (tx) => {
      const r = await tx
        .insert(products)
        .values({ tenantId: ta, name: 'Pellets' })
        .returning({ id: products.id });
      await tx
        .insert(productVariants)
        .values({ tenantId: ta, productId: r[0]!.id, sku: 'P-1', price: 15000, currency: 'PHP' });
      return r[0]!.id;
    });
    const seen = await withTenant(app.db, { userId: ub, tenantId: tb }, (tx) => tx.select().from(products));
    expect(seen.find((p) => p.id === pa)).toBeUndefined();
    // B cannot hang a variant on A's product, even by guessing its id.
    await expect(
      withTenant(app.db, { userId: ub, tenantId: tb }, (tx) =>
        tx
          .insert(productVariants)
          .values({ tenantId: tb, productId: pa, sku: 'X-1', price: 1, currency: 'PHP' }),
      ),
    ).rejects.toSatisfy((e) => errorText(e).includes('product_variants_product_fk'));
    // The same SKU is fine in another tenant.
    await withTenant(app.db, { userId: ub, tenantId: tb }, async (tx) => {
      const r = await tx
        .insert(products)
        .values({ tenantId: tb, name: 'Pellets' })
        .returning({ id: products.id });
      await tx
        .insert(productVariants)
        .values({ tenantId: tb, productId: r[0]!.id, sku: 'P-1', price: 1, currency: 'PHP' });
    });
  });

  it('keeps image files under the tenant’s own storage prefix', async () => {
    const u = await makeUser();
    const t = await createTenant(u);
    await expect(
      withTenant(app.db, { userId: u, tenantId: t }, async (tx) => {
        const r = await tx
          .insert(products)
          .values({ tenantId: t, name: 'Net' })
          .returning({ id: products.id });
        await tx.execute(sql`insert into product_images (tenant_id, product_id, storage_key, content_type, size_bytes)
          values (${t}, ${r[0]!.id}, ${`tenants/${randomUUID()}/x.png`}, 'image/png', 10)`);
      }),
    ).rejects.toSatisfy((e) => errorText(e).includes('product_images_storage_key_tenant'));
  });
});

describe('platform staff and support access', () => {
  it('lets only platform staff with the permission edit plans and subscriptions', async () => {
    const u = await makeUser();
    const t = await createTenant(u);
    // The tenant owner cannot change their own subscription or the plans.
    const ownerUpdate = await withTenant(app.db, { userId: u, tenantId: t }, (tx) =>
      tx.execute(sql`update tenant_subscriptions set status = 'active' where tenant_id = ${t} returning id`),
    );
    expect(ownerUpdate.length).toBe(0);
    const planUpdate = await withUser(app.db, u, (tx) =>
      tx.execute(sql`update subscription_plans set monthly_price = 1 where code = 'business' returning id`),
    );
    expect(planUpdate.length).toBe(0);
    // Support staff can read tenants but not change subscriptions; billing staff can.
    const support = await staff('support');
    const billing = await staff('billing');
    const supportUpdate = await withUser(app.db, support, (tx) =>
      tx.execute(sql`update tenant_subscriptions set status = 'active' where tenant_id = ${t} returning id`),
    );
    expect(supportUpdate.length).toBe(0);
    const seen = await withUser(app.db, support, (tx) =>
      tx.execute(sql`select id from tenants where id = ${t}`),
    );
    expect(seen.length).toBe(1);
    const billingUpdate = await withUser(app.db, billing, (tx) =>
      tx.execute(sql`update tenant_subscriptions set status = 'active' where tenant_id = ${t} returning id`),
    );
    expect(billingUpdate.length).toBe(1);
  });

  it('gives support read-only access to one tenant only while a grant is live', async () => {
    const u = await makeUser();
    const t = await createTenant(u);
    const other = await createTenant(await makeUser());
    await withTenant(app.db, { userId: u, tenantId: t }, (tx) =>
      tx.insert(products).values({ tenantId: t, name: 'Heater 100 W' }),
    );
    const s = await staff('support');
    const read = (tenantId: string) =>
      withTenant(app.db, { userId: s, tenantId }, (tx) => tx.execute(sql`select id from products`));
    expect((await read(t)).length).toBe(0); // no grant yet

    await withUser(app.db, s, (tx) =>
      tx.execute(sql`insert into support_access_grants (tenant_id, staff_user_id, reason, expires_at)
                     values (${t}, ${s}, 'Customer asked for help', now() + interval '30 minutes')`),
    );
    expect((await read(t)).length).toBe(1);
    expect((await read(other)).length).toBe(0);
    await expect(
      withTenant(app.db, { userId: s, tenantId: t }, (tx) =>
        tx.insert(products).values({ tenantId: t, name: 'X' }),
      ),
    ).rejects.toSatisfy((e) => errorText(e).includes('row-level security'));
    const perms = await withTenant(app.db, { userId: s, tenantId: t }, (tx) =>
      tx.execute<{ k: string }>(sql`select k from app_my_permissions() k order by k`),
    );
    expect(perms.map((p) => p.k)).toEqual([
      'ai.proposals.read',
      'ai.usage.read',
      'audit.read',
      'billing.read',
      'breeding.read',
      'customers.read',
      'finance.read',
      'health.read',
      'inventory.read',
      'iot.read',
      'knowledge.documents.read',
      'livestock.read',
      'members.read',
      'orders.read',
      'pos.read',
      'procurement.read',
      'services.read',
      'tanks.read',
    ]);

    // A grant cannot be extended, only ended; once ended, access is gone.
    await expect(
      withUser(app.db, s, (tx) =>
        tx.execute(
          sql`update support_access_grants set expires_at = now() + interval '3 hours' where tenant_id = ${t}`,
        ),
      ),
    ).rejects.toSatisfy((e) => errorText(e).includes('validation_failed'));
    await withUser(app.db, s, (tx) =>
      tx.execute(sql`update support_access_grants set revoked_at = now() where tenant_id = ${t}`),
    );
    expect((await read(t)).length).toBe(0);
  });

  it('refuses a support grant longer than four hours, or for someone without the role', async () => {
    const t = await createTenant(await makeUser());
    const s = await staff('support');
    await expect(
      withUser(app.db, s, (tx) =>
        tx.execute(sql`insert into support_access_grants (tenant_id, staff_user_id, reason, expires_at)
                       values (${t}, ${s}, 'Long look', now() + interval '5 hours')`),
      ),
    ).rejects.toSatisfy((e) => errorText(e).includes('support_access_grants_window_check'));
    const billing = await staff('billing');
    await expect(
      withUser(app.db, billing, (tx) =>
        tx.execute(sql`insert into support_access_grants (tenant_id, staff_user_id, reason, expires_at)
                       values (${t}, ${billing}, 'Peek', now() + interval '5 minutes')`),
      ),
    ).rejects.toSatisfy((e) => errorText(e).includes('row-level security'));
  });
});
