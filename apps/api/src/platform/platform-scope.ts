import { Inject, Injectable } from '@nestjs/common';
import type { PlatformPermission } from '@abos/contracts';
import { type Database, type Tx, withUser } from '@abos/database';
import { sql } from 'drizzle-orm';
import { AppError } from '../common/errors.js';
import { type AppRequest, clientIp, requireAuth } from '../common/request.js';
import { DB } from '../common/tokens.js';

export interface PlatformCtx {
  userId: string;
  role: string;
  ip: string | null;
}

/**
 * The single way control-plane routes reach the database (ADR-006). The caller must be platform
 * staff with the permission and a confirmed email, signed in with two-step verification. Tenant administrators never
 * pass: tenant roles and platform roles are separate tables. RLS checks the permission again.
 */
@Injectable()
export class PlatformScope {
  constructor(@Inject(DB) private readonly db: Database) {}

  run<T>(
    req: AppRequest,
    permission: PlatformPermission | null,
    fn: (tx: Tx, ctx: PlatformCtx) => Promise<T>,
  ): Promise<T> {
    const auth = requireAuth(req);
    return withUser(this.db, auth.userId, async (tx) => {
      const rows = await tx.execute<{ role: string | null; verified: boolean; allowed: boolean }>(sql`
        select (select s.role from platform_staff s join users u on u.id = s.user_id and u.status = 'active'
                where s.user_id = app_user_id()) as role,
               exists (select 1 from users u where u.id = app_user_id() and u.email_verified_at is not null) as verified,
               ${permission === null ? sql`true` : sql`app_platform_has(${permission})`} as allowed`);
      const row = rows[0]!;
      if (!row.role) throw new AppError('forbidden');
      if (!row.verified)
        throw new AppError(
          'email_not_verified',
          'Confirm your email address before using the control plane.',
        );
      if (!auth.mfaVerified)
        throw new AppError('mfa_required', 'Sign in with two-step verification to use the control plane.');
      if (!row.allowed) throw new AppError('forbidden');
      return fn(tx, { userId: auth.userId, role: row.role, ip: clientIp(req) });
    });
  }
}
