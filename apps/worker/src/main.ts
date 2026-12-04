import { createDatabase } from '@abos/database';
import { Queue, Worker } from 'bullmq';
import { Redis } from 'ioredis';
import nodemailer from 'nodemailer';
import { loadWorkerConfig } from './config.js';
import { emailFor } from './emails.js';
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

console.log('ABOS worker started: outbox relay and domain-event consumers.');
void relayLoop();
