import { randomUUID } from 'node:crypto';
import { createDatabase, type DatabaseHandle, withUser } from '@abos/database';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  ExpoPushSender,
  fireRemindersOnce,
  purgeNotificationsOnce,
  pushNotificationsOnce,
  type PushMessage,
  type PushResult,
  type PushSender,
} from '../src/reminders.js';

/** Milestone 10a: customer reminders become notifications once, then go to the owner's devices. */
let app: DatabaseHandle;
let owner: DatabaseHandle;
let user: string;
let aquarium: string;

class FakePush implements PushSender {
  sent: PushMessage[] = [];
  constructor(private readonly results: (m: PushMessage) => PushResult = () => ({ ok: true })) {}
  async send(messages: PushMessage[]): Promise<PushResult[]> {
    this.sent.push(...messages);
    return messages.map(this.results);
  }
}

beforeAll(async () => {
  app = createDatabase(process.env.TEST_DATABASE_URL!, { max: 2 });
  owner = createDatabase(process.env.TEST_DATABASE_OWNER_URL!, { max: 2 });
  user = randomUUID();
  await owner.db.execute(sql`
    insert into users (id, email, name, password_hash, email_verified_at)
    values (${user}, ${`u-${user}@example.test`}, 'Reminder user', 'x', now())`);
  aquarium = (
    await owner.db.execute<{ id: string }>(sql`
      insert into customer_aquariums (owner_user_id, name, water_type) values (${user}, 'Nano reef', 'marine') returning id`)
  )[0]!.id;
});
afterAll(async () => {
  await app.close();
  await owner.close();
});

async function reminder(dueAgo: string, kind = 'feeding', task: string | null = null): Promise<string> {
  return (
    await owner.db.execute<{ id: string }>(sql`
      insert into customer_reminders (owner_user_id, aquarium_id, kind, title, task, every_days, times, starts_on, time_zone,
                                      next_due_at)
      values (${user}, ${aquarium}, ${kind}, 'Reminder', ${task}, 1, array['08:00','20:00'], '2026-01-01', 'Asia/Manila',
              now() - ${dueAgo}::interval)
      returning id`)
  )[0]!.id;
}

describe('customer reminders', () => {
  it('sends a due reminder once, as a notification and a push, and moves it to its next local time', async () => {
    while ((await fireRemindersOnce(app.db, null)) > 0);
    const token = `ExponentPushToken[${randomUUID().replace(/-/g, '').slice(0, 22)}]`;
    await owner.db.execute(
      sql`insert into push_devices (user_id, token, platform) values (${user}, ${token}, 'ios')`,
    );
    const id = await reminder('5 minutes', 'maintenance', 'water_change');
    const later = await reminder('-1 hour');

    const push = new FakePush();
    expect(await fireRemindersOnce(app.db, push)).toBe(1);
    expect(push.sent).toEqual([
      expect.objectContaining({
        to: token,
        title: 'Reminder',
        body: 'Water change for Nano reef',
        data: expect.objectContaining({ reminderId: id, aquariumId: aquarium }),
      }),
    ]);
    const r = await owner.db.execute<{ next: string; fired: string | null }>(sql`
      select next_due_at as next, last_fired_at as fired from customer_reminders where id = ${id}`);
    const next = new Date(r[0]!.next);
    expect(next.getTime()).toBeGreaterThan(Date.now());
    expect(['00:00', '12:00']).toContain(next.toISOString().slice(11, 16));
    expect(r[0]!.fired).not.toBeNull();
    const n = await owner.db.execute<{ kind: string; data: Record<string, string> }>(sql`
      select kind, data from user_notifications where user_id = ${user} order by id desc limit 1`);
    expect(n[0]).toMatchObject({ kind: 'reminder', data: { reminderId: id } });

    // Nothing more is due; the future reminder waits.
    expect(await fireRemindersOnce(app.db, push)).toBe(0);
    const waiting = await owner.db.execute<{ fired: string | null }>(
      sql`select last_fired_at as fired from customer_reminders where id = ${later}`,
    );
    expect(waiting[0]!.fired).toBeNull();
  });

  it('fires a reminder only once when two rounds race, and skips switched-off ones', async () => {
    const id = await reminder('1 minute');
    const due = await owner.db.execute<{ next: string }>(
      sql`select next_due_at as next from customer_reminders where id = ${id}`,
    );
    const at = new Date(due[0]!.next).toISOString();
    const fire = () =>
      app.db.execute<{ id: string | null }>(sql`
        select app_customer_reminder_fire(${id}::uuid, ${at}::timestamptz, now() + interval '1 day', 'T', 'B', '{}'::jsonb) as id`);
    expect((await fire())[0]!.id).not.toBeNull();
    expect((await fire())[0]!.id).toBeNull();

    const off = await reminder('1 minute');
    await owner.db.execute(
      sql`update customer_reminders set active = false, next_due_at = null where id = ${off}`,
    );
    expect(await fireRemindersOnce(app.db, null)).toBe(0);
  });

  it('switches off devices Expo no longer knows', async () => {
    const token = `ExponentPushToken[${randomUUID().replace(/-/g, '').slice(0, 22)}]`;
    await owner.db.execute(sql`delete from push_devices where user_id = ${user}`);
    await owner.db.execute(
      sql`insert into push_devices (user_id, token, platform) values (${user}, ${token}, 'android')`,
    );
    await reminder('1 minute');
    const push = new FakePush(() => ({ ok: false, error: 'DeviceNotRegistered' }));
    expect(await fireRemindersOnce(app.db, push)).toBe(1);
    const d = await owner.db.execute<{ off: string | null }>(
      sql`select disabled_at as off from push_devices where token = ${token}`,
    );
    expect(d[0]!.off).not.toBeNull();
  });

  it('refuses the worker functions to a signed-in user', async () => {
    await expect(
      withUser(app.db, user, (tx) => tx.execute(sql`select * from app_customer_reminders_due(10)`)),
    ).rejects.toThrow();
    await expect(
      withUser(app.db, user, (tx) => tx.execute(sql`select app_user_notifications_purge(10)`)),
    ).rejects.toThrow();
  });

  it('deletes notifications after 90 days', async () => {
    await owner.db.execute(sql`
      insert into user_notifications (user_id, kind, title, body, created_at)
      values (${user}, 'system', 'Old', 'Old', now() - interval '91 days'), (${user}, 'system', 'New', 'New', now())`);
    expect(await purgeNotificationsOnce(app.db)).toBeGreaterThanOrEqual(1);
    const left = await owner.db.execute<{ title: string }>(
      sql`select title from user_notifications where user_id = ${user} and kind = 'system'`,
    );
    expect(left.map((r) => r.title)).toEqual(['New']);
  });
});

describe('other notifications', () => {
  it('pushes order and shop notifications once, never reminders, and marks those with no device', async () => {
    while ((await pushNotificationsOnce(app.db, new FakePush())) > 0);
    await owner.db.execute(sql`delete from push_devices where user_id = ${user}`);
    const token = `ExponentPushToken[${randomUUID().replace(/-/g, '').slice(0, 22)}]`;
    await owner.db.execute(
      sql`insert into push_devices (user_id, token, platform) values (${user}, ${token}, 'ios')`,
    );
    const ids = await owner.db.execute<{ id: string }>(sql`
      insert into user_notifications (user_id, kind, title, body, data) values
        (${user}, 'order', 'Order confirmed', 'Reef Shop confirmed WEB-000001.', '{"orderId":"o1","n":1}'),
        (${user}, 'reminder', 'Feeding', 'Feeding is due', '{}')
      returning id`);
    const push = new FakePush();
    expect(await pushNotificationsOnce(app.db, push)).toBe(1);
    expect(push.sent).toEqual([
      {
        to: token,
        title: 'Order confirmed',
        body: 'Reef Shop confirmed WEB-000001.',
        data: { notificationId: ids[0]!.id, orderId: 'o1' },
      },
    ]);
    expect(await pushNotificationsOnce(app.db, push)).toBe(0);

    await owner.db.execute(sql`delete from push_devices where user_id = ${user}`);
    await owner.db.execute(sql`
      insert into user_notifications (user_id, kind, title, body) values (${user}, 'order', 'Ready', 'Ready for pickup')`);
    const none = new FakePush();
    expect(await pushNotificationsOnce(app.db, none)).toBe(1);
    expect(none.sent).toEqual([]);
    await expect(
      withUser(app.db, user, (tx) => tx.execute(sql`select * from app_notifications_push_claim(10)`)),
    ).rejects.toThrow();
  });
});

describe('Expo push sender', () => {
  it('posts messages in chunks of 100 with the access token and reads each ticket', async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const fake = (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      const body = JSON.parse(init.body as string) as unknown[];
      return new Response(
        JSON.stringify({
          data: body.map((_, i) =>
            i === 0 ? { status: 'error', details: { error: 'DeviceNotRegistered' } } : { status: 'ok' },
          ),
        }),
        { status: 200 },
      );
    }) as unknown as typeof fetch;
    const sender = new ExpoPushSender('secret', fake);
    const messages = Array.from({ length: 150 }, (_, i) => ({
      to: `t${i}`,
      title: 'T',
      body: 'B',
      data: {},
    }));
    const results = await sender.send(messages);
    expect(calls).toHaveLength(2);
    expect(calls[0]!.url).toBe('https://exp.host/--/api/v2/push/send');
    expect((calls[0]!.init.headers as Record<string, string>).Authorization).toBe('Bearer secret');
    expect(results).toHaveLength(150);
    expect(results[0]).toEqual({ ok: false, error: 'DeviceNotRegistered' });
    expect(results[1]).toEqual({ ok: true });
    expect(results[100]).toEqual({ ok: false, error: 'DeviceNotRegistered' });
  });
});
