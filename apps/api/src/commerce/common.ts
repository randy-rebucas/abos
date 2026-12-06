import { Inject, Injectable, Logger } from '@nestjs/common';
import { GatewayError, type PaymentGateway } from '@abos/payments';
import { decryptSecret, encryptSecret } from '@abos/security';
import { appendAudit, type Database, type Tx, withAnonymous, withUser } from '@abos/database';
import { sql } from 'drizzle-orm';
import type { AppConfig } from '../config.js';
import { AppError } from '../common/errors.js';
import { type AppRequest, clientIp, requireAuth } from '../common/request.js';
import type { TenantCtx } from '../common/tenant-scope.js';
import { CONFIG, DB } from '../common/tokens.js';

/**
 * Online storefront and orders (spec §3.10; Milestone 11b, ADR-039): the `ecommerce` plan feature.
 * Shop staff work in tenant scope with row-level security; the public storefront and buyers reach the
 * shop's data only through the definer functions of migration 0042.
 */
export const COMMERCE = { feature: 'ecommerce' } as const;
export const ORDERS_READ = ['orders.read', 'orders.manage'] as const;

/** The PayMongo client (tests inject a fake; it is the shop's own key on every call). */
export const PAYMENT_GATEWAY = Symbol('PAYMENT_GATEWAY');
export type { PaymentGateway };

export const iso = (v: string | Date) => new Date(v).toISOString();
export const isoOrNull = (v: string | Date | null) => (v === null ? null : iso(v));

export async function commerceAudit(
  tx: Tx,
  ctx: TenantCtx,
  action: string,
  entityType: string,
  entityId: string,
  metadata: Record<string, unknown> = {},
): Promise<void> {
  await appendAudit(tx, {
    tenantId: ctx.tenantId,
    actorUserId: ctx.userId,
    action,
    entityType,
    entityId,
    metadata,
    ip: ctx.ip,
  });
}

/** A gateway failure as the API reports it; the provider's words are kept in the details. */
export function gatewayFailure(err: unknown): AppError {
  if (err instanceof GatewayError) {
    if (err.status === 401 || err.status === 403)
      return new AppError(
        'payment_gateway_error',
        'PayMongo refused the shop’s keys. Check them in Settings.',
        {
          provider: err.message,
        },
      );
    return new AppError('payment_gateway_error', undefined, { provider: err.message, status: err.status });
  }
  return err instanceof AppError ? err : new AppError('payment_gateway_error');
}

/** Gateway keys at rest: AES-GCM with GATEWAY_ENCRYPTION_KEY (or MFA_ENCRYPTION_KEY). */
@Injectable()
export class GatewayKeys {
  private readonly key: string;

  constructor(@Inject(CONFIG) config: AppConfig) {
    this.key = config.GATEWAY_ENCRYPTION_KEY ?? config.MFA_ENCRYPTION_KEY;
  }

  seal(plain: string): string {
    return encryptSecret(this.key, plain);
  }

  open(sealed: string): string {
    return decryptSecret(this.key, sealed);
  }
}

/** The tenant's gateway, or null when the shop has not connected one. */
export async function tenantGateway(
  tx: Tx,
  keys: GatewayKeys,
  tenantId: string,
): Promise<{ secretKey: string; webhookSecret: string | null; live: boolean; methods: string[] } | null> {
  const rows = await tx.execute<{
    secret_enc: string;
    webhook_secret_enc: string | null;
    live: boolean;
    methods: string[];
  }>(sql`select * from app_store_gateway(${tenantId}::uuid)`);
  const r = rows[0];
  if (!r) return null;
  return {
    secretKey: keys.open(r.secret_enc),
    webhookSecret: r.webhook_secret_enc ? keys.open(r.webhook_secret_enc) : null,
    live: r.live,
    methods: r.methods,
  };
}

/**
 * Buyers and the public. A buyer is any signed-in user with no tenant (like the customer app): the
 * definer functions check that each order is theirs. The public storefront runs with no user at all.
 */
@Injectable()
export class StoreScope {
  readonly logger = new Logger('Store');

  constructor(@Inject(DB) private readonly db: Database) {}

  anonymous<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
    return withAnonymous(this.db, fn);
  }

  /**
   * The public storefront as the person browsing sees it: signed in (a wholesale buyer sees their
   * business's prices), or anonymous. Public routes still read a valid access token when one is sent.
   */
  viewer<T>(req: AppRequest, fn: (tx: Tx) => Promise<T>): Promise<T> {
    return req.auth ? withUser(this.db, req.auth.userId, fn) : withAnonymous(this.db, fn);
  }

  buyer<T>(
    req: AppRequest,
    fn: (tx: Tx, buyer: { userId: string; ip: string | null }) => Promise<T>,
    options: { verified?: boolean } = {},
  ): Promise<T> {
    const auth = requireAuth(req);
    return withUser(this.db, auth.userId, async (tx) => {
      const rows = await tx.execute<{ status: string; verified: boolean }>(sql`
        select status, email_verified_at is not null as verified from users where id = ${auth.userId}::uuid`);
      const u = rows[0];
      if (!u || u.status !== 'active') throw new AppError('unauthenticated');
      if (options.verified && !u.verified) throw new AppError('email_not_verified');
      return fn(tx, { userId: auth.userId, ip: clientIp(req) });
    });
  }
}

/** Parses a definer function's jsonb answer with a contract schema (never trust shapes blindly). */
export function parsed<T>(schema: { parse(v: unknown): T }, value: unknown): T {
  return schema.parse(value);
}
