import type { Database } from '@abos/database';
import { sql } from 'drizzle-orm';

/** Devices checked per round. */
const BATCH = 200;

/**
 * Device freshness (spec §12, ADR-041): an active device on a tank that sent nothing within its
 * interval opens a "no data" alert through app_iot_freshness (a definer function that refuses user
 * contexts and writes the audit row and the alert emails). Returns the alerts opened or reopened.
 */
export async function checkFreshnessOnce(db: Database): Promise<number> {
  const rows = await db.execute<{ n: number }>(sql`select app_iot_freshness(${BATCH}) as n`);
  return Number(rows[0]?.n ?? 0);
}

/**
 * Telemetry housekeeping: monthly partitions three months ahead, raw partitions dropped after
 * `rawDays`, hourly rollups deleted after `hourlyDays` (daily rollups are kept).
 */
export async function telemetryHousekeepingOnce(
  db: Database,
  rawDays: number,
  hourlyDays: number,
): Promise<{ created: number; removed: number }> {
  const created = await db.execute<{ n: number }>(sql`select app_telemetry_partitions(3) as n`);
  const removed = await db.execute<{ n: number }>(
    sql`select app_telemetry_retention(${rawDays}, ${hourlyDays}) as n`,
  );
  return { created: Number(created[0]?.n ?? 0), removed: Number(removed[0]?.n ?? 0) };
}
