import type { Database } from '@abos/database';
import { sql } from 'drizzle-orm';

/** Contracts handled per round. */
const BATCH = 50;

/**
 * Aquarium service contracts (ADR-038): creates each active contract's visits 14 days ahead and its
 * monthly fee bill when due, through app_service_contracts_run (a definer function that refuses
 * user contexts and writes the audit rows and outbox events). Returns the jobs and bills made.
 */
export async function runServiceContractsOnce(db: Database): Promise<number> {
  const rows = await db.execute<{ n: number }>(sql`select app_service_contracts_run(${BATCH}) as n`);
  return Number(rows[0]?.n ?? 0);
}
