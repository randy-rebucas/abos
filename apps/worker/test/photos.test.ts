import { randomUUID } from 'node:crypto';
import { createDatabase, type DatabaseHandle, withUser } from '@abos/database';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { purgePhotosOnce } from '../src/photos.js';

let app: DatabaseHandle;
let owner: DatabaseHandle;
let tenant: string;
let user: string;

beforeAll(async () => {
  app = createDatabase(process.env.TEST_DATABASE_URL!, { max: 2 });
  owner = createDatabase(process.env.TEST_DATABASE_OWNER_URL!, { max: 2 });
  user = randomUUID();
  await owner.db.execute(sql`
    insert into users (id, email, name, password_hash, email_verified_at)
    values (${user}, ${`u-${user}@example.test`}, 'Photo user', 'x', now())`);
  tenant = await withUser(app.db, user, async (tx) => {
    const rows = await tx.execute<{ id: string }>(
      sql`select app_create_tenant('Photo Shop', ${`p-${randomUUID().slice(0, 8)}`}, 'PH', 'PHP', 'Asia/Manila', 'MAIN', 'Main') as id`,
    );
    return rows[0]!.id;
  });
});
afterAll(async () => {
  await app.close();
  await owner.close();
});

async function photo(expiresIn: string): Promise<{ id: string; key: string }> {
  const key = `tenants/${tenant}/ai-photos/${randomUUID()}.jpg`;
  const rows = await owner.db.execute<{ id: string }>(sql`
    insert into ai_photos (tenant_id, uploaded_by, storage_key, content_type, size_bytes, width, height, sha256, expires_at)
    values (${tenant}, ${user}, ${key}, 'image/jpeg', 100, 400, 300, 'x', now() + ${expiresIn}::interval)
    returning id`);
  return { id: rows[0]!.id, key };
}

describe('AI photo clean-up', () => {
  it('marks expired photos deleted, removes their files, and leaves the rest', async () => {
    // Earlier runs' expired photos first.
    while ((await purgePhotosOnce(app.db, { remove: async () => {} })) > 0);
    const old = await photo('-1 minute');
    const failing = await photo('-2 minutes');
    const fresh = await photo('1 day');
    const removed: string[] = [];
    const logged: string[] = [];
    const n = await purgePhotosOnce(
      app.db,
      {
        remove: async (key) => {
          if (key === failing.key) throw new Error('storage down');
          removed.push(key);
        },
      },
      (m) => logged.push(m),
    );
    expect(n).toBe(2);
    expect(removed).toEqual([old.key]);
    expect(logged[0]).toMatch(/storage down/);
    const rows = await owner.db.execute<{ id: string; deleted: boolean }>(sql`
      select id, deleted_at is not null as deleted from ai_photos where id in (${old.id}, ${failing.id}, ${fresh.id})`);
    const byId = Object.fromEntries(rows.map((r) => [r.id, r.deleted]));
    // The database decides: a failed file removal still never shows the photo again.
    expect(byId).toEqual({ [old.id]: true, [failing.id]: true, [fresh.id]: false });
    expect(await purgePhotosOnce(app.db, { remove: async () => {} })).toBe(0);
  });
});

describe('customer AI photo clean-up (ADR-037)', () => {
  it('claims customers’ expired photos too, under their owner’s key', async () => {
    while ((await purgePhotosOnce(app.db, { remove: async () => {} })) > 0);
    const key = `users/${user}/ai-photos/${randomUUID()}.jpg`;
    const rows = await owner.db.execute<{ id: string }>(sql`
      insert into customer_ai_photos (owner_user_id, storage_key, size_bytes, width, height, sha256, expires_at)
      values (${user}, ${key}, 100, 400, 300, 'x', now() - interval '1 minute') returning id`);
    const removed: string[] = [];
    expect(await purgePhotosOnce(app.db, { remove: async (k) => void removed.push(k) })).toBe(1);
    expect(removed).toEqual([key]);
    const left = await owner.db.execute<{ deleted: boolean }>(
      sql`select deleted_at is not null as deleted from customer_ai_photos where id = ${rows[0]!.id}`,
    );
    expect(left[0]!.deleted).toBe(true);
  });
});
