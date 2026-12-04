import { Inject, Injectable } from '@nestjs/common';
import { BRANCH_HEADER, type Feature, type Permission, TENANT_HEADER, uuid } from '@abos/contracts';
import { type Database, type Tx, withTenant } from '@abos/database';
import { sql } from 'drizzle-orm';
import { AppError } from './errors.js';
import { type AppRequest, clientIp, requireAuth } from './request.js';
import { DB } from './tokens.js';

export interface TenantCtx {
  tenantId: string;
  userId: string;
  /** member: a membership. support: platform support with a live, read-only grant (ADR-006). */
  access: 'member' | 'support';
  /** Null only for support access, which never reaches a write. */
  membershipId: string | null;
  isOwner: boolean;
  /** The working branch from the X-Branch-Id header, checked as visible to the caller. */
  branchId: string | null;
  ip: string | null;
}

/** Live subscription states (ADR-019). */
const LIVE = new Set(['trialing', 'active', 'past_due']);

/**
 * The single way tenant routes reach the database (ADR-003). It opens a transaction with the RLS
 * settings, confirms the caller is an active member of an active tenant (or support staff with a
 * live grant, read-only and MFA-verified), checks the plan feature and the permission, and only
 * then runs the route's work. RLS checks the same things again on every row.
 */
@Injectable()
export class TenantScope {
  constructor(@Inject(DB) private readonly db: Database) {}

  async run<T>(
    req: AppRequest,
    /** null: any member; an array: any one of them. */
    permission: Permission | readonly Permission[] | null,
    fn: (tx: Tx, ctx: TenantCtx) => Promise<T>,
    options: { tenantId?: string; feature?: Feature } = {},
  ): Promise<T> {
    const auth = requireAuth(req);
    const tenantId = options.tenantId ?? headerValue(req, TENANT_HEADER);
    if (!tenantId || !uuid.safeParse(tenantId).success) throw new AppError('tenant_required');
    const branchHeader = headerValue(req, BRANCH_HEADER);
    if (branchHeader !== undefined && !uuid.safeParse(branchHeader).success)
      throw new AppError('validation_failed');

    return withTenant(this.db, { userId: auth.userId, tenantId }, async (tx) => {
      const rows = await tx.execute<{
        status: string;
        membership_id: string | null;
        is_owner: boolean;
        support: boolean;
        sub_state: string;
        feature_ok: boolean;
        allowed: boolean;
        branch_ok: boolean;
      }>(sql`
        select t.status,
               app_membership_id() as membership_id,
               app_is_owner() as is_owner,
               app_support_active() as support,
               app_subscription_state(t.id) as sub_state,
               ${options.feature ? sql`app_has_feature(${options.feature})` : sql`true`} as feature_ok,
               ${permissionCheck(permission)} as allowed,
               ${branchHeader === undefined ? sql`true` : sql`app_branch_visible(${branchHeader}::uuid)`} as branch_ok
        from tenants t where t.id = app_tenant_id()`);
      const row = rows[0];
      if (!row || (!row.membership_id && !row.support)) throw new AppError('tenant_not_member');
      if (row.status !== 'active') throw new AppError('tenant_suspended');
      const support = !row.membership_id;
      if (support) {
        if (!auth.mfaVerified) throw new AppError('mfa_required');
        if (req.method !== 'GET') throw new AppError('support_read_only');
      }
      if (!row.feature_ok) {
        throw new AppError(
          LIVE.has(row.sub_state) ? 'feature_not_in_plan' : 'subscription_inactive',
          undefined,
          {
            feature: options.feature,
          },
        );
      }
      if (!row.allowed) throw new AppError(support ? 'support_read_only' : 'forbidden');
      if (!row.branch_ok) throw new AppError('branch_not_visible');
      return fn(tx, {
        tenantId,
        userId: auth.userId,
        access: support ? 'support' : 'member',
        membershipId: row.membership_id,
        isOwner: row.is_owner,
        branchId: branchHeader ?? null,
        ip: clientIp(req),
      });
    });
  }

  /** The caller's permissions in the current transaction's tenant. */
  async permissions(tx: Tx): Promise<Set<string>> {
    const rows = await tx.execute<{ k: string }>(sql`select k from app_my_permissions() k`);
    return new Set(rows.map((r) => r.k));
  }
}

function permissionCheck(permission: Permission | readonly Permission[] | null) {
  if (permission === null) return sql`true`;
  const list = typeof permission === 'string' ? [permission] : permission;
  return sql`exists (select 1 from app_my_permissions() k where k in (${sql.join(
    list.map((p) => sql`${p}`),
    sql`, `,
  )}))`;
}

function headerValue(req: AppRequest, name: string): string | undefined {
  const v = req.headers[name];
  return typeof v === 'string' && v.length > 0 ? v : undefined;
}
