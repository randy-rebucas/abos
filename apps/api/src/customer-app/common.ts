import { Inject, Injectable } from '@nestjs/common';
import { uuid } from '@abos/contracts';
import { appendAudit, type Database, type Tx, withUser } from '@abos/database';
import { sql } from 'drizzle-orm';
import { AppError } from '../common/errors.js';
import { type AppRequest, clientIp, requireAuth } from '../common/request.js';
import { DB } from '../common/tokens.js';

/**
 * The customer app's side of the API (Milestone 10a, ADR-036). A customer is any signed-in user:
 * routes under /me run with the user's id and no tenant, so row-level security shows only the rows
 * they own (and RLS hides every tenant's data). Nothing here takes a tenant header.
 */
export interface CustomerCtx {
  userId: string;
  name: string;
  emailVerified: boolean;
  ip: string | null;
}

@Injectable()
export class CustomerScope {
  constructor(@Inject(DB) private readonly db: Database) {}

  run<T>(
    req: AppRequest,
    fn: (tx: Tx, ctx: CustomerCtx) => Promise<T>,
    /** verified: the person must have confirmed their email (anything that reaches a shop). */
    options: { verified?: boolean } = {},
  ): Promise<T> {
    const auth = requireAuth(req);
    return withUser(this.db, auth.userId, async (tx) => {
      const rows = await tx.execute<{ name: string; status: string; verified: boolean }>(sql`
        select name, status, email_verified_at is not null as verified from users where id = ${auth.userId}::uuid`);
      const u = rows[0];
      if (!u || u.status !== 'active') throw new AppError('unauthenticated');
      if (options.verified && !u.verified) throw new AppError('email_not_verified');
      return fn(tx, { userId: auth.userId, name: u.name, emailVerified: u.verified, ip: clientIp(req) });
    });
  }
}

/** The customer's own action, audited without a tenant (customer data is not tenant data). */
export function customerAudit(
  tx: Tx,
  ctx: CustomerCtx,
  action: string,
  entityType: string,
  entityId: string | null,
  metadata: Record<string, unknown> = {},
): Promise<void> {
  return appendAudit(tx, {
    tenantId: null,
    actorUserId: ctx.userId,
    action,
    entityType,
    entityId,
    metadata,
    ip: ctx.ip,
  });
}

export const iso = (v: string | Date) => new Date(v).toISOString();
export const isoOrNull = (v: string | Date | null) => (v === null ? null : iso(v));
export const numOrNull = (v: string | number | null) => (v === null ? null : Number(v));

/** A time the person gives: defaults to now, never in the future. */
export function pastMoment(at: string | undefined): string {
  if (at === undefined) return new Date().toISOString();
  const t = new Date(at).getTime();
  if (t > Date.now() + 60_000) throw new AppError('validation_failed', 'The time is in the future.');
  return new Date(t).toISOString();
}

export function idCursor(cursor: string | undefined): string | null {
  if (cursor === undefined) return null;
  if (!uuid.safeParse(cursor).success) throw new AppError('validation_failed', 'Invalid cursor.');
  return cursor;
}

/** Throws not_found unless the caller can see the aquarium (as its owner, under RLS). */
export async function ownAquarium(
  tx: Tx,
  ctx: CustomerCtx,
  id: string,
): Promise<{ id: string; name: string }> {
  const rows = await tx.execute<{ id: string; name: string }>(sql`
    select id, name from customer_aquariums where id = ${id}::uuid and owner_user_id = ${ctx.userId}::uuid`);
  if (!rows[0]) throw new AppError('not_found');
  return rows[0];
}
