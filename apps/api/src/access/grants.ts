import { membershipRoles, rolePermissions, roles, type Tx } from '@abos/database';
import { eq, inArray } from 'drizzle-orm';
import { AppError } from '../common/errors.js';
import type { TenantCtx, TenantScope } from '../common/tenant-scope.js';

/**
 * The no-escalation rule (also enforced by a database trigger): apart from the owner, nobody can
 * grant, through a role or an invitation, a permission they do not hold, and nobody can change a
 * member or a role that holds permissions they lack.
 */
export async function assertWithinOwnPermissions(
  tx: Tx,
  scope: TenantScope,
  ctx: TenantCtx,
  permissions: Iterable<string>,
): Promise<void> {
  if (ctx.isOwner) return;
  const mine = await scope.permissions(tx);
  for (const p of permissions) if (!mine.has(p)) throw new AppError('role_escalation');
}

/** The roles must all exist in this tenant; returns their permissions. */
export async function permissionsOfRoles(tx: Tx, roleIds: readonly string[]): Promise<Set<string>> {
  if (roleIds.length === 0) return new Set();
  const found = await tx
    .select({ id: roles.id })
    .from(roles)
    .where(inArray(roles.id, [...roleIds]));
  if (found.length !== new Set(roleIds).size)
    throw new AppError('validation_failed', 'A role does not exist.');
  const rows = await tx
    .select({ key: rolePermissions.permissionKey })
    .from(rolePermissions)
    .where(inArray(rolePermissions.roleId, [...roleIds]));
  return new Set(rows.map((r) => r.key));
}

export async function roleIdsOfMembership(tx: Tx, membershipId: string): Promise<string[]> {
  const rows = await tx
    .select({ roleId: membershipRoles.roleId })
    .from(membershipRoles)
    .where(eq(membershipRoles.membershipId, membershipId));
  return rows.map((r) => r.roleId);
}
