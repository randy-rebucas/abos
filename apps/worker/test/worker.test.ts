import { randomUUID } from 'node:crypto';
import { createDatabase, type DatabaseHandle } from '@abos/database';
import { deriveToken } from '@abos/security';
import { Queue, QueueEvents, Worker } from 'bullmq';
import { sql } from 'drizzle-orm';
import { Redis } from 'ioredis';
import nodemailer from 'nodemailer';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadWorkerConfig } from '../src/config.js';
import { emailFor } from '../src/emails.js';
import { type DomainEventJob, relayOnce } from '../src/relay.js';

const MAILPIT = process.env.MAILPIT_API_URL ?? 'http://127.0.0.1:57126';
const config = loadWorkerConfig({
  ...process.env,
  DATABASE_URL: process.env.TEST_DATABASE_URL,
  REDIS_URL: process.env.TEST_REDIS_URL,
});

let app: DatabaseHandle;
let owner: DatabaseHandle;
let connection: Redis;
let queue: Queue;
const queueName = `events-test-${randomUUID().slice(0, 8)}`;

beforeAll(() => {
  app = createDatabase(process.env.TEST_DATABASE_URL!, { max: 2 });
  owner = createDatabase(process.env.TEST_DATABASE_OWNER_URL!, { max: 2 });
  connection = new Redis(process.env.TEST_REDIS_URL!, { maxRetriesPerRequest: null });
  queue = new Queue(queueName, { connection });
});

afterAll(async () => {
  await queue.obliterate({ force: true });
  await queue.close();
  connection.disconnect();
  await app.close();
  await owner.close();
});

async function insertEvent(type: string, payload: Record<string, unknown>): Promise<string> {
  const rows = await owner.db.execute<{ id: string }>(
    sql`insert into outbox_events (type, payload) values (${type}, ${JSON.stringify(payload)}::jsonb) returning id`,
  );
  return rows[0]!.id;
}

async function waitForMail(to: string): Promise<{ Text: string; Subject: string }> {
  for (let i = 0; i < 50; i++) {
    const res = await fetch(`${MAILPIT}/api/v1/search?query=${encodeURIComponent(`to:"${to}"`)}`);
    const body = (await res.json()) as { messages: { ID: string }[] };
    if (body.messages.length > 0) {
      const msg = await fetch(`${MAILPIT}/api/v1/message/${body.messages[0]!.ID}`);
      return (await msg.json()) as { Text: string; Subject: string };
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`No email to ${to}`);
}

describe('outbox relay', () => {
  it('publishes each committed event once, as a job keyed by the event id', async () => {
    const id = await insertEvent('test.something', { n: 1 });
    expect(await relayOnce(app.db, queue)).toBeGreaterThanOrEqual(1);
    const job = await queue.getJob(id);
    expect(job?.data).toMatchObject({ id, type: 'test.something', payload: { n: 1 } });
    const rows = await owner.db.execute<{ published_at: Date | null }>(
      sql`select published_at from outbox_events where id = ${id}`,
    );
    expect(rows[0]!.published_at).not.toBeNull();
    expect(await relayOnce(app.db, queue)).toBe(0);
  });

  it('offers a claimed event again once its lease expires', async () => {
    const id = await insertEvent('test.lease', {});
    // A relay that claimed the event and died before publishing.
    await app.db.execute(sql`select * from app_outbox_claim(100, 30)`);
    expect(await relayOnce(app.db, queue)).toBe(0);
    await owner.db.execute(
      sql`update outbox_events set available_at = now() - interval '1 second' where id = ${id}`,
    );
    expect(await relayOnce(app.db, queue)).toBe(1);
  });

  it('cannot be read or altered directly by the app role', async () => {
    await expect(app.db.execute(sql`select * from outbox_events`)).rejects.toThrow();
    await expect(app.db.execute(sql`update outbox_events set published_at = null`)).rejects.toThrow();
  });
});

describe('emails', () => {
  it('sends a verification email whose link carries the derived token', async () => {
    const email = `verify-${randomUUID().slice(0, 8)}@example.test`;
    const tokenId = randomUUID();
    await insertEvent('user.registered', { userId: randomUUID(), email, name: 'Rina', tokenId });
    await relayOnce(app.db, queue);

    const mailer = nodemailer.createTransport(config.SMTP_URL);
    const worker = new Worker<DomainEventJob>(
      queueName,
      async (job) => {
        const message = emailFor(job.data, config);
        if (message) await mailer.sendMail({ from: config.MAIL_FROM, ...message });
      },
      { connection: connection.duplicate() },
    );
    const events = new QueueEvents(queueName, { connection: connection.duplicate() });
    try {
      const mail = await waitForMail(email);
      expect(mail.Subject).toBe('Confirm your email address');
      const token = deriveToken(config.TOKEN_SECRET, 'email_verification', tokenId);
      expect(mail.Text).toContain(`/verify-email?token=${token}`);
    } finally {
      await worker.close();
      await events.close();
    }
  });

  it('escapes names in HTML and has a template for every event the API emits', () => {
    const base = { id: '1', tenantId: null };
    const xss = emailFor(
      {
        ...base,
        type: 'invitation.created',
        payload: {
          invitationId: 'x',
          email: 'a@b.c',
          tenantName: '<script>',
          inviterName: 'A',
          expiresAt: new Date().toISOString(),
        },
      },
      config,
    );
    expect(xss!.html).not.toContain('<script>');
    expect(xss!.html).toContain('&lt;script&gt;');
    for (const type of [
      'user.registered',
      'user.verification_requested',
      'user.registration_existing',
      'user.password_reset_requested',
      'user.password_changed',
      'invitation.created',
    ]) {
      expect(
        emailFor(
          {
            ...base,
            type,
            payload: {
              email: 'a@b.c',
              name: 'A',
              tokenId: 'x',
              invitationId: 'x',
              tenantName: 'T',
              inviterName: 'I',
              expiresAt: new Date().toISOString(),
            },
          },
          config,
        ),
        type,
      ).not.toBeNull();
    }
  });
});
