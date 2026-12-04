import type { Database } from '@abos/database';
import type { Queue } from 'bullmq';
import { sql } from 'drizzle-orm';

export const EVENTS_QUEUE = 'domain-events';

export interface DomainEventJob {
  id: string;
  tenantId: string | null;
  type: string;
  payload: Record<string, unknown>;
}

/** Events whose publishing failed are retried after the lease, this many times in total. */
const LEASE_SECONDS = 30;

/**
 * Moves committed outbox events onto the queue (ADR-005). An event is claimed with a lease, added
 * with its id as the job id (so a repeat after a crash is ignored by BullMQ), then marked published.
 * If the process dies between the two, the lease expires and the event is offered again.
 */
export async function relayOnce(db: Database, queue: Queue, batchSize = 50): Promise<number> {
  const events = await db.execute<{
    id: string;
    tenant_id: string | null;
    type: string;
    payload: Record<string, unknown>;
    attempts: number;
  }>(sql`select * from app_outbox_claim(${batchSize}, ${LEASE_SECONDS})`);
  const published: string[] = [];
  for (const e of events) {
    try {
      const job: DomainEventJob = { id: e.id, tenantId: e.tenant_id, type: e.type, payload: e.payload };
      await queue.add(e.type, job, {
        jobId: e.id,
        attempts: 8,
        backoff: { type: 'exponential', delay: 5_000 },
        removeOnComplete: { age: 24 * 3600, count: 10_000 },
        removeOnFail: { age: 14 * 24 * 3600 },
      });
      published.push(e.id);
    } catch (err) {
      await db.execute(sql`select app_outbox_mark_failed(${e.id}::uuid, ${String(err)})`);
    }
  }
  if (published.length > 0) {
    await db.execute(sql`select app_outbox_mark_published(${`{${published.join(',')}}`}::uuid[])`);
  }
  return published.length;
}
