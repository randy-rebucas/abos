import type { Database } from '@abos/database';
import { sql } from 'drizzle-orm';

/** Threads deleted per round. */
const BATCH = 100;

/**
 * Deletes assistant threads 180 days after their last message, with their messages (ADR-034;
 * owner decision 2026-12-05). Their photos are expired in the same statement, so the photo clean-up
 * removes the files. The request log keeps each answer's cost and tokens, not its text. Returns the
 * number of threads deleted.
 */
export async function purgeConversationsOnce(db: Database): Promise<number> {
  const rows = await db.execute<{ n: number }>(sql`select app_ai_conversations_purge(${BATCH}) as n`);
  return Number(rows[0]?.n ?? 0);
}
