import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDatabase, type DatabaseHandle, memberships, withTenant, withUser } from '../src/index.js';

/**
 * POS numbering's second wall (ADR-022), tested as abos_app with no API in between: invoice
 * numbers come only from app_pos_next(), which checks the permission, and the counters cannot be
 * written directly.
 */
let app: DatabaseHandle;
let owner: DatabaseHandle;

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

async function makeUser(): Promise<string> {
  const id = randomUUID();
  await owner.db.execute(sql`
    insert into users (id, email, name, password_hash, email_verified_at)
    values (${id}, ${`u-${id}@example.test`}, 'Test user', 'x', now())`);
  return id;
}

describe('POS numbering', () => {
  it('issues gap-free numbers per terminal only through app_pos_next, with the permission', async () => {
    const user = await makeUser();
    const tenant = await withUser(app.db, user, async (tx) => {
      const rows = await tx.execute<{ id: string }>(
        sql`select app_create_tenant('Shop', ${`t-${randomUUID().slice(0, 8)}`}, 'PH', 'PHP', 'Asia/Manila', 'MAIN', 'Main') as id`,
      );
      return rows[0]!.id;
    });
    const as = { userId: user, tenantId: tenant };
    const terminal = await withTenant(app.db, as, async (tx) => {
      const w = await tx.execute<{ id: string; branch_id: string }>(
        sql`select id, branch_id from warehouses where tenant_id = ${tenant}`,
      );
      const t = await tx.execute<{ id: string }>(sql`
        insert into pos_terminals (tenant_id, branch_id, warehouse_id, code, name)
        values (${tenant}, ${w[0]!.branch_id}, ${w[0]!.id}, 'T1', 'Till') returning id`);
      return t[0]!.id;
    });
    const next = (who: typeof as) =>
      withTenant(app.db, who, async (tx) => {
        const r = await tx.execute<{ n: string }>(
          sql`select app_pos_next(${terminal}::uuid, 'invoice') as n`,
        );
        return Number(r[0]!.n);
      });
    expect(await next(as)).toBe(1);
    expect(await next(as)).toBe(2);
    // A rolled-back sale gives its number back.
    await expect(
      withTenant(app.db, as, async (tx) => {
        await tx.execute(sql`select app_pos_next(${terminal}::uuid, 'invoice')`);
        throw new Error('rollback');
      }),
    ).rejects.toThrow('rollback');
    expect(await next(as)).toBe(3);

    await expect(
      withTenant(app.db, as, (tx) => tx.execute(sql`update pos_terminal_sequences set last_value = 0`)),
    ).rejects.toThrow();

    const plain = await makeUser();
    await owner.db.insert(memberships).values({ tenantId: tenant, userId: plain, allBranches: true });
    await expect(next({ userId: plain, tenantId: tenant })).rejects.toSatisfy(
      (e) => errorText(e) === 'forbidden',
    );
  });
});
