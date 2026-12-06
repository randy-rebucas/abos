import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  branches,
  createDatabase,
  type DatabaseHandle,
  membershipRoles,
  memberships,
  rolePermissions,
  roles,
  withTenant,
  withUser,
} from '../src/index.js';

/**
 * Row-level security is the second wall around tenant data (ADR-003). These tests talk to the
 * database as abos_app, the role the API uses, with no application code in between.
 */
let app: DatabaseHandle;
let owner: DatabaseHandle;

const NON_RLS_TABLES = [
  // Identity: global, no tenant_id, touched only by the identity module (ADR-015).
  'users',
  'sessions',
  'refresh_tokens',
  'user_tokens',
  'mfa_recovery_codes',
  'idempotency_keys',
  // Global catalog, read-only for the app role.
  'permissions',
  'system_roles',
  'system_role_permissions',
  'entitlement_keys',
  'platform_role_permissions',
];

async function makeUser(verified = true): Promise<string> {
  const id = randomUUID();
  await owner.db.execute(sql`
    insert into users (id, email, name, password_hash, email_verified_at)
    values (${id}, ${`u-${id}@example.test`}, 'Test user', 'x', ${verified ? sql`now()` : null})`);
  return id;
}

async function createTenant(userId: string, slug = `t-${randomUUID().slice(0, 8)}`): Promise<string> {
  return withUser(app.db, userId, async (tx) => {
    const rows = await tx.execute<{ id: string }>(
      sql`select app_create_tenant('Shop', ${slug}, 'PH', 'PHP', 'Asia/Manila', 'MAIN', 'Main branch') as id`,
    );
    return rows[0]!.id;
  });
}

/** Adds a member directly as the owner role, the way an accepted invitation does. */
async function addMember(tenantId: string, userId: string, allBranches = false): Promise<string> {
  const rows = await owner.db
    .insert(memberships)
    .values({ tenantId, userId, allBranches })
    .returning({ id: memberships.id });
  return rows[0]!.id;
}

async function roleId(tenantId: string, key: string): Promise<string> {
  const rows = await owner.db.execute<{ id: string }>(
    sql`select id from roles where tenant_id = ${tenantId} and key = ${key}`,
  );
  return rows[0]!.id;
}

function errorCode(e: unknown): string {
  const err = e as { message?: string; cause?: { message?: string; code?: string } };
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

describe('row-level security coverage', () => {
  it('enables RLS on every table except the listed global ones', async () => {
    const rows = await owner.db.execute<{ table_name: string; rls: boolean; has_tenant: boolean }>(sql`
      select c.relname as table_name, c.relrowsecurity as rls,
        exists (select 1 from information_schema.columns col
                where col.table_schema = 'public' and col.table_name = c.relname and col.column_name = 'tenant_id') as has_tenant
      from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and c.relkind in ('r', 'p')`);
    const withoutRls = rows
      .filter((r) => !r.rls)
      .map((r) => r.table_name)
      .sort();
    expect(withoutRls).toEqual([...NON_RLS_TABLES].sort());
    for (const r of rows)
      if (r.has_tenant) expect(r.rls, `${r.table_name} has tenant_id but no RLS`).toBe(true);
  });

  it('connects the app as a role that cannot bypass RLS', async () => {
    const rows = await app.db.execute<{ super: boolean; bypass: boolean }>(
      sql`select rolsuper as super, rolbypassrls as bypass from pg_roles where rolname = current_user`,
    );
    expect(rows[0]).toEqual({ super: false, bypass: false });
  });
});

describe('tenant isolation', () => {
  let alice: string;
  let bob: string;
  let tenantA: string;
  let tenantB: string;

  beforeAll(async () => {
    alice = await makeUser();
    bob = await makeUser();
    tenantA = await createTenant(alice);
    tenantB = await createTenant(bob);
  });

  it('creates a tenant with owner, system roles, a branch and a store', async () => {
    await withTenant(app.db, { userId: alice, tenantId: tenantA }, async (tx) => {
      const b = await tx.select().from(branches);
      expect(b).toHaveLength(1);
      const r = await tx.select().from(roles);
      expect(r.length).toBeGreaterThanOrEqual(8);
      const perms = await tx.execute<{ k: string }>(sql`select k from app_my_permissions() k`);
      expect(perms.map((p) => p.k)).toContain('members.manage');
    });
  });

  it('refuses tenant creation for an unverified email', async () => {
    const carol = await makeUser(false);
    await expect(createTenant(carol)).rejects.toSatisfy((e) => errorCode(e).includes('email_not_verified'));
  });

  it("hides another tenant's rows even when its id is set as the context", async () => {
    await withTenant(app.db, { userId: alice, tenantId: tenantB }, async (tx) => {
      expect(await tx.select().from(branches)).toHaveLength(0);
      expect(await tx.select().from(roles)).toHaveLength(0);
      const t = await tx.execute(sql`select id from tenants where id = ${tenantB}`);
      expect(t).toHaveLength(0);
    });
  });

  it("refuses writes into another tenant's data", async () => {
    await expect(
      withTenant(app.db, { userId: alice, tenantId: tenantB }, (tx) =>
        tx.insert(branches).values({ tenantId: tenantB, code: 'X', name: 'X', timezone: 'Asia/Manila' }),
      ),
    ).rejects.toSatisfy((e) => errorCode(e).includes('row-level security'));
    // The context is tenant A, but the row claims tenant B.
    await expect(
      withTenant(app.db, { userId: alice, tenantId: tenantA }, (tx) =>
        tx.insert(branches).values({ tenantId: tenantB, code: 'Y', name: 'Y', timezone: 'Asia/Manila' }),
      ),
    ).rejects.toSatisfy((e) => errorCode(e).includes('row-level security'));
  });

  it('lists only the tenants a user belongs to', async () => {
    await withUser(app.db, alice, async (tx) => {
      const rows = await tx.execute<{ id: string }>(sql`select id from tenants`);
      expect(rows.map((r) => r.id)).toEqual([tenantA]);
    });
  });
});

describe('permissions, branch scope and escalation', () => {
  let ownerId: string;
  let tenant: string;
  let cashierUser: string;
  let cashierMembership: string;
  let mainBranch: string;
  let secondBranch: string;

  beforeAll(async () => {
    ownerId = await makeUser();
    tenant = await createTenant(ownerId);
    cashierUser = await makeUser();
    cashierMembership = await addMember(tenant, cashierUser);
    await owner.db
      .insert(membershipRoles)
      .values({ tenantId: tenant, membershipId: cashierMembership, roleId: await roleId(tenant, 'cashier') });
    await withTenant(app.db, { userId: ownerId, tenantId: tenant }, async (tx) => {
      const b = await tx.select({ id: branches.id }).from(branches);
      mainBranch = b[0]!.id;
      const second = await tx
        .insert(branches)
        .values({ tenantId: tenant, code: 'TWO', name: 'Second', timezone: 'Asia/Manila' })
        .returning({ id: branches.id });
      secondBranch = second[0]!.id;
    });
  });

  it('shows a member only the branches assigned to them', async () => {
    const asCashier = { userId: cashierUser, tenantId: tenant };
    expect(await withTenant(app.db, asCashier, (tx) => tx.select().from(branches))).toHaveLength(0);
    await owner.db.execute(
      sql`insert into membership_branches (tenant_id, membership_id, branch_id) values (${tenant}, ${cashierMembership}, ${mainBranch})`,
    );
    const visible = await withTenant(app.db, asCashier, (tx) =>
      tx.select({ id: branches.id }).from(branches),
    );
    expect(visible.map((b) => b.id)).toEqual([mainBranch]);
    expect(visible.map((b) => b.id)).not.toContain(secondBranch);
  });

  it("never reports another tenant's branch as visible, even to an owner", async () => {
    const otherOwner = await makeUser();
    const otherTenant = await createTenant(otherOwner);
    const foreign = await withTenant(app.db, { userId: otherOwner, tenantId: otherTenant }, (tx) =>
      tx.select({ id: branches.id }).from(branches),
    );
    const visible = await withTenant(app.db, { userId: ownerId, tenantId: tenant }, (tx) =>
      tx.execute<{ v: boolean }>(sql`select app_branch_visible(${foreign[0]!.id}::uuid) as v`),
    );
    expect(visible[0]!.v).toBe(false);
  });

  it('refuses writes without the permission', async () => {
    await expect(
      withTenant(app.db, { userId: cashierUser, tenantId: tenant }, (tx) =>
        tx.insert(branches).values({ tenantId: tenant, code: 'NOPE', name: 'Nope', timezone: 'Asia/Manila' }),
      ),
    ).rejects.toSatisfy((e) => errorCode(e).includes('row-level security'));
  });

  it('hides other members and the audit log from a member without the permission', async () => {
    await withTenant(app.db, { userId: cashierUser, tenantId: tenant }, async (tx) => {
      const m = await tx.select().from(memberships);
      expect(m.map((x) => x.userId)).toEqual([cashierUser]);
      expect(await tx.execute(sql`select * from audit_logs`)).toHaveLength(0);
    });
  });

  it('refuses to grant a role with permissions the granter lacks', async () => {
    // Custom roles are a plan feature (Enterprise); this tenant gets it as an override.
    await owner.db.execute(
      sql`insert into tenant_entitlement_overrides (tenant_id, key, enabled, note)
          values (${tenant}, 'access.custom_roles', true, 'test') on conflict do nothing`,
    );
    // A custom role holding only members.manage, given to the cashier.
    const custom = await withTenant(app.db, { userId: ownerId, tenantId: tenant }, async (tx) => {
      const r = await tx
        .insert(roles)
        .values({ tenantId: tenant, name: 'People manager' })
        .returning({ id: roles.id });
      await tx
        .insert(rolePermissions)
        .values({ tenantId: tenant, roleId: r[0]!.id, permissionKey: 'members.manage' });
      await tx
        .insert(membershipRoles)
        .values({ tenantId: tenant, membershipId: cashierMembership, roleId: r[0]!.id });
      return r[0]!.id;
    });
    expect(custom).toBeTruthy();
    const admin = await roleId(tenant, 'admin');
    await expect(
      withTenant(app.db, { userId: cashierUser, tenantId: tenant }, (tx) =>
        tx
          .insert(membershipRoles)
          .values({ tenantId: tenant, membershipId: cashierMembership, roleId: admin }),
      ),
    ).rejects.toSatisfy((e) => errorCode(e).includes('role_escalation'));
  });

  it('keeps system roles read-only', async () => {
    const admin = await roleId(tenant, 'admin');
    await withTenant(app.db, { userId: ownerId, tenantId: tenant }, async (tx) => {
      const updated = await tx.execute(
        sql`update roles set name = 'Renamed' where id = ${admin} returning id`,
      );
      expect(updated).toHaveLength(0);
    });
    await expect(
      withTenant(app.db, { userId: ownerId, tenantId: tenant }, (tx) =>
        tx.insert(rolePermissions).values({ tenantId: tenant, roleId: admin, permissionKey: 'audit.read' }),
      ),
    ).rejects.toSatisfy((e) => /row-level security|duplicate key/.test(errorCode(e)));
  });

  it('protects the owner membership', async () => {
    const ownerMembership = await owner.db.execute<{ id: string }>(
      sql`select id from memberships where tenant_id = ${tenant} and is_owner`,
    );
    await expect(
      withTenant(app.db, { userId: ownerId, tenantId: tenant }, (tx) =>
        tx.execute(sql`update memberships set status = 'suspended' where id = ${ownerMembership[0]!.id}`),
      ),
    ).rejects.toSatisfy((e) => errorCode(e).includes('cannot_change_owner'));
  });
});

describe('append-only records', () => {
  it('lets the app write outbox events but never read them', async () => {
    const u = await makeUser();
    const t = await createTenant(u);
    await withTenant(app.db, { userId: u, tenantId: t }, async (tx) => {
      await tx.execute(
        sql`insert into outbox_events (tenant_id, type, payload) values (${t}, 'test.event', '{}')`,
      );
    });
    await expect(app.db.execute(sql`select * from outbox_events`)).rejects.toSatisfy((e) =>
      errorCode(e).includes('permission denied'),
    );
  });

  it('refuses updates to audit rows, even by the owner role', async () => {
    const u = await makeUser();
    const t = await createTenant(u);
    await withTenant(app.db, { userId: u, tenantId: t }, async (tx) => {
      await tx.execute(
        sql`insert into audit_logs (tenant_id, actor_user_id, action, entity_type) values (${t}, ${u}, 'x', 'y')`,
      );
    });
    await expect(
      owner.db.execute(sql`update audit_logs set action = 'z' where tenant_id = ${t}`),
    ).rejects.toSatisfy((e) => errorCode(e).includes('append-only'));
  });

  it('lets journals be written only through app_post_journal, and keeps system accounts', async () => {
    const u = await makeUser();
    const t = await createTenant(u);
    await expect(
      withTenant(app.db, { userId: u, tenantId: t }, (tx) =>
        tx.execute(sql`
          insert into journal_entries (tenant_id, number, entry_date, source_type, source_event)
          values (${t}, 'JE-X', current_date, 'manual', 'post')`),
      ),
    ).rejects.toSatisfy((e) => errorCode(e).includes('permission denied'));
    // Clearing a system key is refused by the guard (or filtered out by the policy); the key stays.
    await withTenant(app.db, { userId: u, tenantId: t }, (tx) =>
      tx.execute(
        sql`update gl_accounts set system_key = null where tenant_id = ${t} and system_key = 'sales'`,
      ),
    ).catch((e: unknown) => expect(errorCode(e)).toContain('forbidden'));
    const seeded = await owner.db.execute<{ n: string; sales: string }>(sql`
      select count(*)::text as n, count(*) filter (where system_key = 'sales')::text as sales
      from gl_accounts where tenant_id = ${t}`);
    expect(seeded[0]).toEqual({ n: '71', sales: '1' });
  });

  it('lets the livestock ledger and head counts be written only through app_post_livestock', async () => {
    const u = await makeUser();
    const t = await createTenant(u);
    const { batch } = await withTenant(app.db, { userId: u, tenantId: t }, async (tx) => {
      const w = await tx.execute<{ id: string }>(sql`select id from warehouses limit 1`);
      const l = await tx.execute<{ id: string }>(sql`
        insert into species_listings (tenant_id, code, name, species_group, price)
        values (${t}, 'GUPPY', 'Guppy', 'freshwater_fish', 1000) returning id`);
      const b = await tx.execute<{ id: string }>(sql`
        insert into livestock_batches (tenant_id, number, listing_id, warehouse_id, origin, acquired_on,
                                       quantity_received, acquisition_cost, status)
        values (${t}, 'LB-X', ${l[0]!.id}, ${w[0]!.id}, 'opening', current_date, 10, 1000, 'saleable')
        returning id`);
      await tx.execute(sql`
        select * from app_post_livestock(${b[0]!.id}::uuid, null, null, 'opening', 10, 1000,
          'livestock_batch', ${b[0]!.id}::uuid, null, null)`);
      return { batch: b[0]!.id };
    });
    const direct = [
      sql`update livestock_batches set on_hand = 50 where id = ${batch}`,
      sql`update livestock_batches set status = 'depleted' where id = ${batch}`,
      sql`insert into livestock_movements (tenant_id, batch_id, type, quantity, value, unit_cost, on_hand_after,
            value_after, source_type, source_id)
          values (${t}, ${batch}, 'opening', 1, 0, 0, 11, 1000, 'livestock_batch', ${batch})`,
      sql`update livestock_positions set on_hand = 50 where batch_id = ${batch}`,
    ];
    for (const q of direct)
      await expect(withTenant(app.db, { userId: u, tenantId: t }, (tx) => tx.execute(q))).rejects.toSatisfy(
        (e) => /permission denied|invalid_status/.test(errorCode(e)),
      );
    // A member of another tenant cannot post to this batch.
    const v = await makeUser();
    const t2 = await createTenant(v);
    await expect(
      withTenant(app.db, { userId: v, tenantId: t2 }, (tx) =>
        tx.execute(sql`
          select * from app_post_livestock(${batch}::uuid, null, null, 'opening', 1, 0, 'livestock_batch',
            ${batch}::uuid, null, null)`),
      ),
    ).rejects.toSatisfy((e) => errorCode(e).includes('not_found'));
    const rows = await owner.db.execute<{ on_hand: number; value: string }>(
      sql`select on_hand, value from livestock_batches where id = ${batch}`,
    );
    expect(rows[0]).toEqual({ on_hand: 10, value: '1000' });
  });
});

describe('customer-owned aquariums (ADR-036)', () => {
  it('stay private to their owner; a shop reads one only through an active share, and never writes', async () => {
    const customer = await makeUser();
    const shopOwner = await makeUser();
    const shop = await createTenant(shopOwner);
    const aquarium = await withUser(app.db, customer, async (tx) => {
      const rows = await tx.execute<{ id: string }>(sql`
        insert into customer_aquariums (owner_user_id, name, water_type) values (${customer}, 'Tank', 'freshwater')
        returning id`);
      return rows[0]!.id;
    });
    const asShop = <T>(q: ReturnType<typeof sql>) =>
      withTenant(app.db, { userId: shopOwner, tenantId: shop }, (tx) =>
        tx.execute<T & Record<string, unknown>>(q),
      );
    const seen = () => asShop<{ id: string }>(sql`select id from customer_aquariums where id = ${aquarium}`);

    // Someone else, and the shop, see nothing; nobody can file a row under another person's aquarium.
    const stranger = await makeUser();
    expect(
      await withUser(app.db, stranger, (tx) =>
        tx.execute(sql`select id from customer_aquariums where id = ${aquarium}`),
      ),
    ).toHaveLength(0);
    await expect(
      withUser(app.db, stranger, (tx) =>
        tx.execute(sql`
          insert into customer_aquarium_equipment (owner_user_id, aquarium_id, kind, name)
          values (${stranger}, ${aquarium}, 'filter', 'Mine')`),
      ),
    ).rejects.toThrow();
    expect(await seen()).toHaveLength(0);

    // Link and share, as the customer.
    await owner.db.execute(
      sql`insert into customer_app_settings (tenant_id, link_code) values (${shop}, ${`R${randomUUID().slice(0, 7).toUpperCase()}`})`,
    );
    const link = await withUser(app.db, customer, async (tx) => {
      const l = await tx.execute<{ id: string }>(sql`
        insert into customer_shop_links (tenant_id, user_id) values (${shop}, ${customer}) returning id`);
      await tx.execute(sql`
        insert into aquarium_share_grants (tenant_id, user_id, aquarium_id, link_id)
        values (${shop}, ${customer}, ${aquarium}, ${l[0]!.id})`);
      return l[0]!.id;
    });
    // A share can only be made by the aquarium's owner, on their own link.
    await expect(
      withUser(app.db, stranger, (tx) =>
        tx.execute(sql`
          insert into aquarium_share_grants (tenant_id, user_id, aquarium_id, link_id)
          values (${shop}, ${stranger}, ${aquarium}, ${link})`),
      ),
    ).rejects.toThrow();

    expect(await seen()).toHaveLength(1);
    // Platform support with a live grant on the shop still sees nothing: the customer shared with the
    // shop, not with ABOS.
    const support = await makeUser();
    await owner.db.execute(sql`insert into platform_staff (user_id, role) values (${support}, 'support')`);
    await owner.db.execute(sql`
      insert into support_access_grants (tenant_id, staff_user_id, reason, expires_at)
      values (${shop}, ${support}, 'Customer asked for help', now() + interval '30 minutes')`);
    const asSupport = (q: ReturnType<typeof sql>) =>
      withTenant(app.db, { userId: support, tenantId: shop }, (tx) => tx.execute(q));
    expect(await asSupport(sql`select id from customer_aquariums where id = ${aquarium}`)).toHaveLength(0);
    expect(await asSupport(sql`select id from customer_shop_links where id = ${link}`)).toHaveLength(0);
    expect(await asSupport(sql`select id from aquarium_share_grants where link_id = ${link}`)).toHaveLength(
      0,
    );
    const updated = await asShop(
      sql`update customer_aquariums set name = 'Taken' where id = ${aquarium} returning id`,
    );
    expect(updated).toHaveLength(0);
    await expect(
      asShop(sql`
        insert into customer_water_tests (owner_user_id, aquarium_id, measured_at, method)
        values (${customer}, ${aquarium}, now(), 'meter')`),
    ).rejects.toThrow();

    // Ending the link ends the share.
    await withUser(app.db, customer, (tx) =>
      tx.execute(
        sql`update customer_shop_links set status = 'ended', ended_by = 'customer' where id = ${link}`,
      ),
    );
    expect(await seen()).toHaveLength(0);
    const grants = await owner.db.execute<{ status: string }>(
      sql`select status from aquarium_share_grants where link_id = ${link}`,
    );
    expect(grants.map((g) => g.status)).toEqual(['revoked']);
  });
});

/** Rejects with a database error whose message (the AB000 code) contains `code`. */
async function failsWith(p: Promise<unknown>, code: string): Promise<void> {
  const e = (await p.then(
    () => null,
    (x: unknown) => x,
  )) as { message?: string; cause?: { message?: string } } | null;
  expect(e, `expected ${code}`).not.toBeNull();
  expect(String(e?.cause?.message ?? e?.message)).toContain(code);
}

describe('customer records and customer AI (ADR-037)', () => {
  it('changes record links only through their functions, each side only its own steps', async () => {
    const customer = await makeUser();
    const stranger = await makeUser();
    const shopOwner = await makeUser();
    const shop = await createTenant(shopOwner);
    await owner.db.execute(
      sql`insert into customer_app_settings (tenant_id, link_code) values (${shop}, ${`Q${randomUUID().slice(0, 7).toUpperCase()}`})`,
    );
    const link = await withUser(app.db, customer, async (tx) => {
      const l = await tx.execute<{ id: string }>(sql`
        insert into customer_shop_links (tenant_id, user_id) values (${shop}, ${customer}) returning id`);
      return l[0]!.id;
    });
    const record = (
      await owner.db.execute<{ id: string }>(sql`
        insert into customers (tenant_id, code, name, notes) values (${shop}, 'C-9001', 'Record', 'Internal note')
        returning id`)
    )[0]!.id;
    const asShop = <T>(q: ReturnType<typeof sql>) =>
      withTenant(app.db, { userId: shopOwner, tenantId: shop }, (tx) =>
        tx.execute<T & Record<string, unknown>>(q),
      );

    // No direct writes for anyone.
    await expect(
      asShop(
        sql`insert into customer_crm_links (tenant_id, link_id, user_id, customer_id) values (${shop}, ${link}, ${customer}, ${record})`,
      ),
    ).rejects.toThrow();
    const proposed = (
      await asShop<{ id: string }>(sql`select app_crm_link_propose(${link}, ${record}) as id`)
    )[0]!.id;
    await expect(
      withUser(app.db, customer, (tx) =>
        tx.execute(
          sql`update customer_crm_links set status = 'linked', member_code = 'MXXXX' where id = ${proposed}`,
        ),
      ),
    ).rejects.toThrow();

    // Only the customer it was proposed to answers; the record's sales stay closed until then.
    await failsWith(
      withUser(app.db, stranger, (tx) =>
        tx.execute(sql`select app_crm_link_decide(${proposed}, true, 'MSTRANGER0000')`),
      ),
      'not_found',
    );
    await failsWith(
      withUser(app.db, customer, (tx) => tx.execute(sql`select * from app_my_purchases(${link}, null, 10)`)),
      'not_found',
    );
    await withUser(app.db, customer, (tx) =>
      tx.execute(sql`select app_crm_link_decide(${proposed}, true, 'MABCDEFGHJKMN')`),
    );

    // Linked: the customer reads through the functions only, never the shop's tables or notes.
    const label = await withUser(app.db, customer, (tx) =>
      tx.execute<{ code: string; name: string }>(sql`select * from app_crm_record_label(${proposed})`),
    );
    expect(label[0]).toMatchObject({ code: 'C-9001', name: 'Record' });
    expect(
      await withUser(app.db, customer, (tx) =>
        tx.execute(sql`select id from customers where id = ${record}`),
      ),
    ).toHaveLength(0);
    const loyalty = await withUser(app.db, customer, (tx) =>
      tx.execute<{ l: Record<string, unknown> }>(sql`select app_my_loyalty(${link}, null, 10) as l`),
    );
    expect(loyalty[0]!.l).toMatchObject({ points: 0, items: [] });
    expect(JSON.stringify(loyalty[0]!.l)).not.toContain('Internal note');
    await failsWith(
      withUser(app.db, stranger, (tx) => tx.execute(sql`select app_my_loyalty(${link}, null, 10)`)),
      'not_found',
    );

    // The till finds the record by its member code only inside the shop.
    const found = await asShop<{ id: string | null }>(
      sql`select app_customer_by_member_code('MABCDEFGHJKMN') as id`,
    );
    expect(found[0]!.id).toBe(record);
    const rival = await makeUser();
    const rivalShop = await createTenant(rival);
    const elsewhere = await withTenant(app.db, { userId: rival, tenantId: rivalShop }, (tx) =>
      tx.execute<{ id: string | null }>(sql`select app_customer_by_member_code('MABCDEFGHJKMN') as id`),
    );
    expect(elsewhere[0]!.id).toBeNull();

    // A member without customer_app.manage cannot end it; the customer can.
    const clerk = await makeUser();
    await addMember(shop, clerk);
    await failsWith(
      withTenant(app.db, { userId: clerk, tenantId: shop }, (tx) =>
        tx.execute(sql`select app_crm_link_end(${proposed}, 'shop')`),
      ),
      'forbidden',
    );
    await withUser(app.db, customer, (tx) =>
      tx.execute(sql`select app_crm_link_end(${proposed}, 'customer')`),
    );
    const after = await owner.db.execute<{ status: string; member_code: string | null }>(
      sql`select status, member_code from customer_crm_links where id = ${proposed}`,
    );
    expect(after[0]).toMatchObject({ status: 'ended', member_code: null });
  });

  it('keeps customers’ AI rows private, and bills a shop only through a link of the caller’s own', async () => {
    const customer = await makeUser();
    const stranger = await makeUser();
    const shopOwner = await makeUser();
    const shop = await createTenant(shopOwner);
    await owner.db.execute(
      sql`insert into customer_app_settings (tenant_id, link_code) values (${shop}, ${`P${randomUUID().slice(0, 7).toUpperCase()}`})`,
    );
    const link = await withUser(app.db, customer, async (tx) => {
      const l = await tx.execute<{ id: string }>(sql`
        insert into customer_shop_links (tenant_id, user_id) values (${shop}, ${customer}) returning id`);
      return l[0]!.id;
    });
    const asShop = <T>(q: ReturnType<typeof sql>) =>
      withTenant(app.db, { userId: shopOwner, tenantId: shop }, (tx) =>
        tx.execute<T & Record<string, unknown>>(q),
      );

    // Off by default; the shop's switch turns it on.
    const access = () =>
      withUser(app.db, customer, (tx) =>
        tx.execute<{ reason: string | null }>(sql`select reason from app_customer_ai_access(${link}, null)`),
      );
    expect((await access())[0]!.reason).toBe('customer_ai_off');
    await asShop(sql`update customer_app_settings set ai_enabled = true where tenant_id = ${shop}`);
    expect((await access())[0]!.reason).toBeNull();
    expect(
      (
        await withUser(app.db, stranger, (tx) =>
          tx.execute<{ reason: string }>(sql`select reason from app_customer_ai_access(${link}, null)`),
        )
      )[0]!.reason,
    ).toBe('link_not_active');

    // The request log: only through the function, only on one's own link, always channel customer_app.
    await expect(
      withUser(app.db, customer, (tx) =>
        tx.execute(sql`
          insert into ai_requests (tenant_id, user_id, feature, provider, model, status)
          values (${shop}, ${customer}, 'identification', 'anthropic', 'claude-opus-5-5', 'succeeded')`),
      ),
    ).rejects.toThrow();
    const entry = JSON.stringify({
      feature: 'identification',
      provider: 'anthropic',
      model: 'claude-opus-5-5',
      status: 'succeeded',
      costMicros: 20000,
    });
    await failsWith(
      withUser(app.db, stranger, (tx) =>
        tx.execute(sql`select app_customer_ai_record(${link}, ${entry}::jsonb)`),
      ),
      'not_found',
    );
    await failsWith(
      withUser(app.db, customer, (tx) =>
        tx.execute(
          sql`select app_customer_ai_record(${link}, ${JSON.stringify({ feature: 'business_assistant', provider: 'x', model: 'y', status: 'succeeded' })}::jsonb)`,
        ),
      ),
      'validation_failed',
    );
    await withUser(app.db, customer, (tx) =>
      tx.execute(sql`select app_customer_ai_record(${link}, ${entry}::jsonb)`),
    );
    const billed = await owner.db.execute<{ channel: string; user_id: string }>(
      sql`select channel, user_id from ai_requests where tenant_id = ${shop}`,
    );
    expect(billed).toEqual([{ channel: 'customer_app', user_id: customer }]);
    // A cap of 1 credit (10 000 micros) is now used up for this customer.
    await asShop(sql`update customer_app_settings set ai_monthly_cap_credits = 1 where tenant_id = ${shop}`);
    expect((await access())[0]!.reason).toBe('customer_ai_cap_reached');

    // Photos, identifications and threads are the customer's alone.
    const { photo, ident, thread } = await withUser(app.db, customer, async (tx) => {
      const p = await tx.execute<{ id: string }>(sql`
        insert into customer_ai_photos (owner_user_id, storage_key, size_bytes, width, height, sha256, expires_at)
        values (${customer}, ${`users/${customer}/ai-photos/a.jpg`}, 10, 400, 300, 'x', now() + interval '1 day') returning id`);
      const i = await tx.execute<{ id: string }>(sql`
        insert into customer_identifications (owner_user_id, shop_tenant_id, status, photo_count, model, prompt_version, result)
        values (${customer}, ${shop}, 'likely', 1, 'claude-opus-5-5', 'identify-customer-v1', '{}') returning id`);
      await tx.execute(
        sql`update customer_ai_photos set identification_id = ${i[0]!.id} where id = ${p[0]!.id}`,
      );
      const c = await tx.execute<{ id: string }>(sql`
        insert into customer_ai_conversations (owner_user_id, shop_tenant_id, link_id, title, expires_at)
        values (${customer}, ${shop}, ${link}, 'Feeding', now()) returning id`);
      return { photo: p[0]!.id, ident: i[0]!.id, thread: c[0]!.id };
    });
    // A photo's file must live under its owner's key; a used photo cannot move to another result.
    await expect(
      withUser(app.db, customer, (tx) =>
        tx.execute(sql`
          insert into customer_ai_photos (owner_user_id, storage_key, size_bytes, width, height, sha256, expires_at)
          values (${customer}, ${`users/${stranger}/ai-photos/b.jpg`}, 10, 400, 300, 'x', now())`),
      ),
    ).rejects.toThrow();
    await failsWith(
      withUser(app.db, customer, (tx) =>
        tx.execute(
          sql`update customer_ai_photos set identification_id = ${randomUUID()} where id = ${photo}`,
        ),
      ),
      'photo_unavailable',
    );
    for (const [table, id] of [
      ['customer_ai_photos', photo],
      ['customer_identifications', ident],
      ['customer_ai_conversations', thread],
    ] as const) {
      expect(await asShop(sql`select id from ${sql.raw(table)} where id = ${id}`)).toHaveLength(0);
      expect(
        await withUser(app.db, stranger, (tx) =>
          tx.execute(sql`select id from ${sql.raw(table)} where id = ${id}`),
        ),
      ).toHaveLength(0);
    }
    // Deleting the identification expires its photo for the worker.
    await withUser(app.db, customer, (tx) =>
      tx.execute(sql`delete from customer_identifications where id = ${ident}`),
    );
    const claimed = await owner.db.execute<{ id: string }>(sql`select id from app_ai_photos_claim(500)`);
    expect(claimed.map((c) => c.id)).toContain(photo);
  });
});
