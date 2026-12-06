import { randomUUID } from 'node:crypto';
import { createDatabase, type DatabaseHandle, withUser } from '@abos/database';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { purgeConversationsOnce } from '../src/conversations.js';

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
    values (${user}, ${`u-${user}@example.test`}, 'Thread user', 'x', now())`);
  tenant = await withUser(app.db, user, async (tx) => {
    const rows = await tx.execute<{ id: string }>(
      sql`select app_create_tenant('Thread Shop', ${`t-${randomUUID().slice(0, 8)}`}, 'PH', 'PHP', 'Asia/Manila', 'MAIN', 'Main') as id`,
    );
    return rows[0]!.id;
  });
});
afterAll(async () => {
  await app.close();
  await owner.close();
});

async function thread(lastMessage: string): Promise<{ id: string; photo: string }> {
  const id = (
    await owner.db.execute<{ id: string }>(sql`
      insert into ai_conversations (tenant_id, user_id, assistant, title, last_message_at, expires_at)
      values (${tenant}, ${user}, 'health', 'Spots', now() - ${lastMessage}::interval, now())
      returning id`)
  )[0]!.id;
  const message = (
    await owner.db.execute<{ id: string }>(sql`
      insert into ai_messages (tenant_id, conversation_id, role, text)
      values (${tenant}, ${id}, 'user', 'White spots') returning id`)
  )[0]!.id;
  const photo = (
    await owner.db.execute<{ id: string }>(sql`
      insert into ai_photos (tenant_id, uploaded_by, storage_key, content_type, size_bytes, width, height, sha256,
                             message_id, expires_at)
      values (${tenant}, ${user}, ${`tenants/${tenant}/ai-photos/${randomUUID()}.jpg`}, 'image/jpeg', 100, 400, 300, 'x',
              ${message}, now() + interval '80 days')
      returning id`)
  )[0]!.id;
  return { id, photo };
}

describe('assistant thread clean-up', () => {
  it('deletes threads 180 days after their last message, with their messages, and expires their photos', async () => {
    while ((await purgeConversationsOnce(app.db)) > 0);
    const old = await thread('181 days');
    const recent = await thread('179 days');
    expect(await purgeConversationsOnce(app.db)).toBe(1);
    const left = await owner.db.execute<{ id: string }>(
      sql`select id from ai_conversations where id in (${old.id}, ${recent.id})`,
    );
    expect(left.map((r) => r.id)).toEqual([recent.id]);
    expect(
      (await owner.db.execute(sql`select 1 from ai_messages where conversation_id = ${old.id}`)).length,
    ).toBe(0);
    const photos = await owner.db.execute<{ id: string; due: boolean }>(
      sql`select id, expires_at <= now() as due from ai_photos where id in (${old.photo}, ${recent.photo})`,
    );
    expect(Object.fromEntries(photos.map((p) => [p.id, p.due]))).toEqual({
      [old.photo]: true,
      [recent.photo]: false,
    });
  });
});

describe('customer care thread clean-up (ADR-037)', () => {
  it('deletes customers’ threads 180 days after their last message, with their messages', async () => {
    while ((await purgeConversationsOnce(app.db)) > 0);
    const make = async (lastMessage: string) => {
      const id = (
        await owner.db.execute<{ id: string }>(sql`
          insert into customer_ai_conversations (owner_user_id, shop_tenant_id, title, last_message_at, expires_at)
          values (${user}, ${tenant}, 'Feeding', now() - ${lastMessage}::interval, now()) returning id`)
      )[0]!.id;
      await owner.db.execute(sql`
        insert into customer_ai_messages (owner_user_id, conversation_id, role, text)
        values (${user}, ${id}, 'user', 'How often?')`);
      return id;
    };
    const old = await make('181 days');
    const recent = await make('179 days');
    expect(await purgeConversationsOnce(app.db)).toBe(1);
    const left = await owner.db.execute<{ id: string }>(
      sql`select id from customer_ai_conversations where id in (${old}, ${recent})`,
    );
    expect(left.map((r) => r.id)).toEqual([recent]);
    expect(
      (await owner.db.execute(sql`select 1 from customer_ai_messages where conversation_id = ${old}`)).length,
    ).toBe(0);
  });
});
