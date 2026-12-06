import { gatewayFromEnv } from '@abos/ai-sdk';
import { createDatabase } from '@abos/database';
import { Queue, Worker } from 'bullmq';
import { Redis } from 'ioredis';
import nodemailer from 'nodemailer';
import { loadWorkerConfig } from './config.js';
import { emailFor } from './emails.js';
import { embedOnce } from './embeddings.js';
import { purgeConversationsOnce } from './conversations.js';
import { ExpoPushSender, fireRemindersOnce, purgeNotificationsOnce } from './reminders.js';
import { runServiceContractsOnce } from './services.js';
import { photoStoreFromConfig, purgePhotosOnce } from './photos.js';
import { type DomainEventJob, EVENTS_QUEUE, relayOnce } from './relay.js';

const config = loadWorkerConfig();
const { db, close } = createDatabase(config.DATABASE_URL, { max: 4 });
const connection = new Redis(config.REDIS_URL, { maxRetriesPerRequest: null });
const queue = new Queue(EVENTS_QUEUE, { connection });
const mailer = nodemailer.createTransport(config.SMTP_URL);

const worker = new Worker<DomainEventJob>(
  EVENTS_QUEUE,
  async (job) => {
    const email = emailFor(job.data, config);
    if (email) await mailer.sendMail({ from: config.MAIL_FROM, ...email });
  },
  { connection, concurrency: 8 },
);
worker.on('failed', (job, err) => console.error(`Event ${job?.id} (${job?.name}) failed: ${err.message}`));

let stopping = false;
async function relayLoop() {
  while (!stopping) {
    try {
      const n = await relayOnce(db, queue);
      if (n === 0) await new Promise((r) => setTimeout(r, config.RELAY_INTERVAL_MS));
    } catch (err) {
      console.error('Outbox relay error:', err);
      await new Promise((r) => setTimeout(r, config.RELAY_INTERVAL_MS * 5));
    }
  }
}

const gateway = gatewayFromEnv(config);
async function embedLoop() {
  if (!gateway.embeddings) {
    console.log('Knowledge embeddings are off: VOYAGE_API_KEY is not set, so search works by words only.');
    return;
  }
  while (!stopping) {
    try {
      const n = await embedOnce(db, gateway);
      if (n === 0) await new Promise((r) => setTimeout(r, config.EMBED_INTERVAL_MS));
    } catch (err) {
      console.error('Embedding error:', err instanceof Error ? err.message : err);
      await new Promise((r) => setTimeout(r, config.EMBED_INTERVAL_MS * 6));
    }
  }
}

const photoStore = photoStoreFromConfig(config);
async function purgeLoop() {
  if (!photoStore) {
    console.log('AI photo clean-up is off: object storage (S3_*) is not configured.');
    return;
  }
  while (!stopping) {
    try {
      const n = await purgePhotosOnce(db, photoStore);
      if (n === 0) await new Promise((r) => setTimeout(r, config.PHOTO_PURGE_INTERVAL_MS));
    } catch (err) {
      console.error('Photo clean-up error:', err instanceof Error ? err.message : err);
      await new Promise((r) => setTimeout(r, config.PHOTO_PURGE_INTERVAL_MS));
    }
  }
}

async function conversationLoop() {
  while (!stopping) {
    try {
      const n = (await purgeConversationsOnce(db)) + (await purgeNotificationsOnce(db));
      if (n === 0) await new Promise((r) => setTimeout(r, config.PHOTO_PURGE_INTERVAL_MS));
    } catch (err) {
      console.error('Conversation clean-up error:', err instanceof Error ? err.message : err);
      await new Promise((r) => setTimeout(r, config.PHOTO_PURGE_INTERVAL_MS));
    }
  }
}

const push = config.PUSH_PROVIDER === 'expo' ? new ExpoPushSender(config.EXPO_ACCESS_TOKEN) : null;
async function reminderLoop() {
  if (!push)
    console.log(
      'Push notifications are off: PUSH_PROVIDER is not set, so reminders go to the in-app list only.',
    );
  while (!stopping) {
    try {
      const n = await fireRemindersOnce(db, push);
      if (n === 0) await new Promise((r) => setTimeout(r, config.REMINDER_INTERVAL_MS));
    } catch (err) {
      console.error('Reminder error:', err instanceof Error ? err.message : err);
      await new Promise((r) => setTimeout(r, config.REMINDER_INTERVAL_MS));
    }
  }
}

async function contractLoop() {
  while (!stopping) {
    try {
      const n = await runServiceContractsOnce(db);
      if (n === 0) await new Promise((r) => setTimeout(r, config.REMINDER_INTERVAL_MS));
    } catch (err) {
      console.error('Service contract error:', err instanceof Error ? err.message : err);
      await new Promise((r) => setTimeout(r, config.REMINDER_INTERVAL_MS));
    }
  }
}

async function shutdown() {
  stopping = true;
  await worker.close();
  await queue.close();
  connection.disconnect();
  await close();
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

console.log(
  'ABOS worker started: outbox relay, domain-event consumers, knowledge embedder, AI photo and assistant thread clean-up, customer reminders, service contract visits and bills.',
);
void relayLoop();
void embedLoop();
void purgeLoop();
void conversationLoop();
void reminderLoop();
void contractLoop();
