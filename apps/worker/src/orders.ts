import type { Database } from '@abos/database';
import type { PaymentGateway } from '@abos/payments';
import { decryptSecret } from '@abos/security';
import { sql } from 'drizzle-orm';

/** Orders handled per round. */
const BATCH = 50;

export interface OrderExpiryDeps {
  gateway: PaymentGateway;
  /** GATEWAY_ENCRYPTION_KEY (or MFA_ENCRYPTION_KEY), to open the shops' PayMongo keys. */
  encryptionKey: string | null;
  log?: (message: string) => void;
}

/**
 * Unpaid orders past their hold (ADR-039). An online order's open checkouts are read from PayMongo with
 * the shop's own key first: a checkout that was paid places the order instead of expiring it. Any other
 * checkout is expired at PayMongo (best effort), then app_order_expire closes the order, which frees the
 * stock it held. When PayMongo cannot be reached the order waits for the next round; a payment that
 * still lands after expiry is marked for refund when it is recorded.
 *
 * Runs with no user: app_orders_due and app_order_expire refuse user contexts.
 */
export async function expireOrdersOnce(db: Database, deps: OrderExpiryDeps): Promise<number> {
  const due = await db.execute<{
    order_id: string;
    tenant_id: string;
    payment_mode: string;
    checkouts: string[];
  }>(sql`select * from app_orders_due(${BATCH})`);
  let n = 0;
  for (const o of due) {
    try {
      if (o.payment_mode === 'online' && o.checkouts.length > 0) {
        const placed = await settleCheckouts(db, deps, o.tenant_id, o.checkouts);
        if (placed) {
          n++;
          continue;
        }
      }
      const rows = await db.execute<{ ok: boolean }>(sql`select app_order_expire(${o.order_id}::uuid) as ok`);
      if (rows[0]?.ok) n++;
    } catch (err) {
      deps.log?.(`Order ${o.order_id} not expired this round: ${err instanceof Error ? err.message : err}`);
    }
  }
  return n;
}

/** Reads each open checkout; records a paid one (true) or expires the rest at PayMongo (false). */
async function settleCheckouts(
  db: Database,
  deps: OrderExpiryDeps,
  tenantId: string,
  checkouts: readonly string[],
): Promise<boolean> {
  const g = await db.execute<{ secret_enc: string }>(
    sql`select secret_enc from app_store_gateway(${tenantId}::uuid)`,
  );
  // No key to read with (the shop disconnected PayMongo, or the worker has no encryption key): expire.
  if (!g[0] || !deps.encryptionKey) return false;
  const secret = decryptSecret(deps.encryptionKey, g[0].secret_enc);
  for (const id of checkouts) {
    const state = await deps.gateway.getCheckout(secret, id);
    if (state.status === 'paid' && state.payment) {
      const p = state.payment;
      await db.execute(sql`
        select app_order_payment_result(${tenantId}::uuid, ${state.id}, true, ${p.id}, ${p.method}, ${p.amount}, ${p.fee})`);
      return true;
    }
  }
  for (const id of checkouts) {
    try {
      await deps.gateway.expireCheckout(secret, id);
    } catch (err) {
      deps.log?.(`Could not expire checkout ${id}: ${err instanceof Error ? err.message : err}`);
    }
  }
  return false;
}
