import { sql } from 'drizzle-orm';
import type { Database, Tx } from './client.js';

/**
 * Every query against tenant data runs inside one of these helpers. They open a transaction and
 * set the transaction-local settings that the RLS policies read (ADR-003). The settings end with
 * the transaction, so a pooled connection never carries one request's identity into another.
 */
export interface TenantScope {
  userId: string;
  tenantId: string;
}

export async function withTenant<T>(
  db: Database,
  scope: TenantScope,
  fn: (tx: Tx) => Promise<T>,
): Promise<T> {
  return db.transaction(async (tx) => {
    await tx.execute(
      sql`select set_config('app.user_id', ${scope.userId}, true), set_config('app.tenant_id', ${scope.tenantId}, true)`,
    );
    return fn(tx);
  });
}

/** A signed-in user with no tenant selected: sees their own memberships and tenants only. */
export async function withUser<T>(db: Database, userId: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
  return db.transaction(async (tx) => {
    await tx.execute(
      sql`select set_config('app.user_id', ${userId}, true), set_config('app.tenant_id', '', true)`,
    );
    return fn(tx);
  });
}

/** No user (sign-up, sign-in, public token checks). RLS hides every tenant row. */
export async function withAnonymous<T>(db: Database, fn: (tx: Tx) => Promise<T>): Promise<T> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`select set_config('app.user_id', '', true), set_config('app.tenant_id', '', true)`);
    return fn(tx);
  });
}
