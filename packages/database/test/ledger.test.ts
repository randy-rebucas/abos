import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDatabase, type DatabaseHandle, memberships, withTenant, withUser } from '../src/index.js';

/**
 * The product stock ledger's second wall (ADR-004, ADR-021), tested as abos_app with no API in
 * between: only app_post_movement() writes movements and balances, and it checks the tenant,
 * membership, permission and plan itself.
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

interface Shop {
  user: string;
  tenant: string;
  warehouse: string;
  variant: string;
  adjustment: string;
}

/** A tenant with one product variant and one adjustment to post movements against. */
async function shop(): Promise<Shop> {
  const user = await makeUser();
  const tenant = await createTenant(user);
  return withTenant(app.db, { userId: user, tenantId: tenant }, async (tx) => {
    const w = await tx.execute<{ id: string }>(sql`select id from warehouses where tenant_id = ${tenant}`);
    const p = await tx.execute<{ id: string }>(
      sql`insert into products (tenant_id, name) values (${tenant}, 'Filter') returning id`,
    );
    const v = await tx.execute<{ id: string }>(sql`
      insert into product_variants (tenant_id, product_id, sku, price, currency)
      values (${tenant}, ${p[0]!.id}, ${`SKU-${randomUUID().slice(0, 6)}`}, 1000, 'PHP') returning id`);
    const a = await tx.execute<{ id: string }>(sql`
      insert into stock_adjustments (tenant_id, number, warehouse_id, reason)
      values (${tenant}, 'ADJ-T', ${w[0]!.id}, 'found') returning id`);
    return { user, tenant, warehouse: w[0]!.id, variant: v[0]!.id, adjustment: a[0]!.id };
  });
}

function post(
  s: Shop,
  as: { userId: string; tenantId: string },
  qty: string,
  opts: { variant?: string } = {},
) {
  return withTenant(app.db, as, (tx) =>
    tx.execute(sql`
      select * from app_post_movement(${opts.variant ?? s.variant}::uuid, ${s.warehouse}::uuid, null, 'adjustment',
        ${qty}::numeric, 100, null, 'stock_adjustment', ${s.adjustment}::uuid, null)`),
  );
}

function errorText(e: unknown): string {
  const err = e as { message?: string; cause?: { message?: string } };
  return err.cause?.message ?? err.message ?? '';
}

beforeAll(() => {
  app = createDatabase(process.env.TEST_DATABASE_URL!, { max: 4 });
  owner = createDatabase(process.env.TEST_DATABASE_OWNER_URL!, { max: 2 });
});
afterAll(async () => {
  await app.close();
  await owner.close();
});

describe('stock ledger', () => {
  it('posts through the function and keeps the balance equal to the movements', async () => {
    const s = await shop();
    const as = { userId: s.user, tenantId: s.tenant };
    await post(s, as, '5');
    await post(s, as, '-2');
    const rows = await withTenant(app.db, as, (tx) =>
      tx.execute<{ on_hand: string; value: string; q: string; v: string }>(sql`
        select b.on_hand, b.value, (select sum(quantity) from inventory_movements m where m.variant_id = b.variant_id) as q,
               (select sum(value) from inventory_movements m where m.variant_id = b.variant_id) as v
        from inventory_balances b where b.variant_id = ${s.variant}`),
    );
    expect(Number(rows[0]!.on_hand)).toBe(3);
    expect(rows[0]!.q).toBe(rows[0]!.on_hand);
    expect(rows[0]!.v).toBe(rows[0]!.value);
    await expect(post(s, as, '-4')).rejects.toSatisfy((e) => errorText(e) === 'insufficient_stock');
  });

  it('refuses direct writes to movements and to on-hand quantities', async () => {
    const s = await shop();
    const as = { userId: s.user, tenantId: s.tenant };
    await expect(
      withTenant(app.db, as, (tx) =>
        tx.execute(sql`
          insert into inventory_movements (tenant_id, variant_id, warehouse_id, type, quantity, value, unit_cost,
            on_hand_after, value_after, source_type, source_id)
          values (${s.tenant}, ${s.variant}, ${s.warehouse}, 'adjustment', 100, 0, 0, 100, 0, 'stock_adjustment', ${s.adjustment})`),
      ),
    ).rejects.toThrow();
    // Reorder settings may be written; quantities and values may not.
    await withTenant(app.db, as, (tx) =>
      tx.execute(sql`
        insert into inventory_balances (tenant_id, variant_id, warehouse_id, reorder_level)
        values (${s.tenant}, ${s.variant}, ${s.warehouse}, 3)`),
    );
    await expect(
      withTenant(app.db, as, (tx) =>
        tx.execute(sql`update inventory_balances set on_hand = 1000 where variant_id = ${s.variant}`),
      ),
    ).rejects.toThrow();
    await expect(
      withTenant(app.db, as, (tx) => tx.execute(sql`update document_sequences set last_value = 0`)),
    ).rejects.toThrow();
  });

  it("refuses to post another tenant's stock, or without the permission", async () => {
    const a = await shop();
    const b = await shop();
    // Tenant A's owner posting tenant B's variant from inside tenant A.
    await expect(
      post({ ...a, adjustment: a.adjustment }, { userId: a.user, tenantId: a.tenant }, '1', {
        variant: b.variant,
      }),
    ).rejects.toSatisfy((e) => errorText(e) === 'not_found');
    // Tenant A's owner claiming tenant B as the context.
    await expect(post(b, { userId: a.user, tenantId: b.tenant }, '1')).rejects.toSatisfy(
      (e) => errorText(e) === 'forbidden',
    );
    // A member of B with no role.
    const plain = await makeUser();
    await owner.db.insert(memberships).values({ tenantId: b.tenant, userId: plain, allBranches: true });
    await expect(post(b, { userId: plain, tenantId: b.tenant }, '1')).rejects.toSatisfy(
      (e) => errorText(e) === 'forbidden',
    );
  });
});
