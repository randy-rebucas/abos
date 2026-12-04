import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Inject,
  Injectable,
  Param,
  Patch,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import {
  createInvitationRequest,
  type Invitation,
  invitationTokenRequest,
  type Member,
  updateMemberRequest,
  uuid,
} from '@abos/contracts';
import {
  appendAudit,
  branches,
  type Database,
  emitEvent,
  invitations,
  membershipBranches,
  membershipRoles,
  memberships,
  tenants,
  type Tx,
  users,
  withAnonymous,
  withUser,
} from '@abos/database';
import { deriveToken, hashToken } from '@abos/security';
import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';
import type { z } from 'zod';
import type { AppConfig } from '../config.js';
import { assertWithinOwnPermissions, permissionsOfRoles, roleIdsOfMembership } from '../access/grants.js';
import { Public, RateLimit } from '../common/decorators.js';
import { AppError } from '../common/errors.js';
import { type AppRequest, clientIp, requireAuth } from '../common/request.js';
import { type TenantCtx, TenantScope } from '../common/tenant-scope.js';
import { CONFIG, DB } from '../common/tokens.js';
import { ZodPipe } from '../common/zod.pipe.js';

const INVITATION_DAYS = 7;

@Injectable()
export class MembersService {
  constructor(
    @Inject(DB) private readonly db: Database,
    @Inject(CONFIG) private readonly config: AppConfig,
    @Inject(TenantScope) private readonly scope: TenantScope,
  ) {}

  // Members ----------------------------------------------------------------------------------------

  list(req: AppRequest) {
    return this.scope.run(req, ['members.read', 'members.manage'], async (tx) => ({
      items: await this.loadMembers(tx),
    }));
  }

  update(req: AppRequest, membershipId: string, input: z.infer<typeof updateMemberRequest>): Promise<Member> {
    return this.scope.run(req, 'members.manage', async (tx, ctx) => {
      await this.assertManageable(tx, ctx, membershipId);
      if (input.roleIds !== undefined) {
        await assertWithinOwnPermissions(tx, this.scope, ctx, await permissionsOfRoles(tx, input.roleIds));
        await tx.delete(membershipRoles).where(eq(membershipRoles.membershipId, membershipId));
        if (input.roleIds.length > 0) {
          await tx
            .insert(membershipRoles)
            .values(
              [...new Set(input.roleIds)].map((roleId) => ({ tenantId: ctx.tenantId, membershipId, roleId })),
            );
        }
      }
      if (input.branchIds !== undefined) {
        await assertBranches(tx, input.branchIds);
        await tx.delete(membershipBranches).where(eq(membershipBranches.membershipId, membershipId));
        if (input.branchIds.length > 0) {
          await tx
            .insert(membershipBranches)
            .values(
              [...new Set(input.branchIds)].map((branchId) => ({
                tenantId: ctx.tenantId,
                membershipId,
                branchId,
              })),
            );
        }
      }
      if (input.status !== undefined || input.allBranches !== undefined) {
        await tx
          .update(memberships)
          .set({
            ...(input.status !== undefined && { status: input.status }),
            ...(input.allBranches !== undefined && { allBranches: input.allBranches }),
          })
          .where(eq(memberships.id, membershipId));
      }
      await appendAudit(tx, {
        tenantId: ctx.tenantId,
        actorUserId: ctx.userId,
        action: 'member.updated',
        entityType: 'membership',
        entityId: membershipId,
        metadata: {
          fields: Object.keys(input),
          roleIds: input.roleIds,
          branchIds: input.branchIds,
          status: input.status,
        },
        ip: ctx.ip,
      });
      const all = await this.loadMembers(tx, membershipId);
      return all[0]!;
    });
  }

  remove(req: AppRequest, membershipId: string): Promise<void> {
    return this.scope.run(req, 'members.manage', async (tx, ctx) => {
      await this.assertManageable(tx, ctx, membershipId);
      await tx.delete(memberships).where(eq(memberships.id, membershipId));
      await appendAudit(tx, {
        tenantId: ctx.tenantId,
        actorUserId: ctx.userId,
        action: 'member.removed',
        entityType: 'membership',
        entityId: membershipId,
        ip: ctx.ip,
      });
    });
  }

  // Invitations ------------------------------------------------------------------------------------

  listInvitations(req: AppRequest) {
    return this.scope.run(req, 'members.manage', async (tx) => {
      const rows = await tx.select().from(invitations).orderBy(desc(invitations.id));
      return { items: rows.map(toInvitation) };
    });
  }

  invite(req: AppRequest, input: z.infer<typeof createInvitationRequest>): Promise<Invitation> {
    return this.scope.run(req, 'members.manage', async (tx, ctx) => {
      await assertWithinOwnPermissions(tx, this.scope, ctx, await permissionsOfRoles(tx, input.roleIds));
      await assertBranches(tx, input.branchIds);
      const existing = await tx
        .select({ id: memberships.id })
        .from(memberships)
        .innerJoin(users, eq(users.id, memberships.userId))
        .where(and(eq(memberships.tenantId, ctx.tenantId), eq(users.email, input.email)));
      if (existing[0]) throw new AppError('already_member');

      const idRows = await tx.execute<{ id: string }>(sql`select app_uuid_v7() as id`);
      const id = idRows[0]!.id;
      const expiresAt = new Date(Date.now() + INVITATION_DAYS * 86_400_000);
      const rows = await tx
        .insert(invitations)
        .values({
          id,
          tenantId: ctx.tenantId,
          email: input.email,
          roleIds: [...new Set(input.roleIds)],
          allBranches: input.allBranches,
          branchIds: [...new Set(input.branchIds)],
          tokenHash: hashToken(deriveToken(this.config.TOKEN_SECRET, 'invitation', id)),
          expiresAt,
          invitedBy: ctx.userId,
        })
        .returning();
      const tenant = await tx
        .select({ name: tenants.name })
        .from(tenants)
        .where(eq(tenants.id, ctx.tenantId));
      const inviter = await tx.select({ name: users.name }).from(users).where(eq(users.id, ctx.userId));
      await emitEvent(tx, ctx.tenantId, 'invitation.created', {
        invitationId: id,
        email: input.email,
        tenantName: tenant[0]!.name,
        inviterName: inviter[0]!.name,
        expiresAt: expiresAt.toISOString(),
      });
      await appendAudit(tx, {
        tenantId: ctx.tenantId,
        actorUserId: ctx.userId,
        action: 'invitation.created',
        entityType: 'invitation',
        entityId: id,
        metadata: { roleIds: input.roleIds, allBranches: input.allBranches, branchIds: input.branchIds },
        ip: ctx.ip,
      });
      return toInvitation(rows[0]!);
    });
  }

  revokeInvitation(req: AppRequest, id: string): Promise<void> {
    return this.scope.run(req, 'members.manage', async (tx, ctx) => {
      const rows = await tx
        .update(invitations)
        .set({ status: 'revoked' })
        .where(and(eq(invitations.id, id), eq(invitations.status, 'pending')))
        .returning({ id: invitations.id });
      if (!rows[0]) throw new AppError('not_found');
      await appendAudit(tx, {
        tenantId: ctx.tenantId,
        actorUserId: ctx.userId,
        action: 'invitation.revoked',
        entityType: 'invitation',
        entityId: id,
        ip: ctx.ip,
      });
    });
  }

  async preview(token: string) {
    const rows = await withAnonymous(this.db, (tx) =>
      tx.execute<{ tenant_name: string; email: string; expires_at: string | Date }>(
        sql`select * from app_invitation_preview(${hashToken(token)})`,
      ),
    );
    const row = rows[0];
    if (!row) throw new AppError('token_invalid');
    return {
      tenantName: row.tenant_name,
      email: row.email,
      expiresAt: new Date(row.expires_at).toISOString(),
    };
  }

  async accept(req: AppRequest, token: string): Promise<{ tenantId: string }> {
    const auth = requireAuth(req);
    return withUser(this.db, auth.userId, async (tx) => {
      const rows = await tx.execute<{ tenant_id: string }>(
        sql`select app_accept_invitation(${hashToken(token)}) as tenant_id`,
      );
      const tenantId = rows[0]!.tenant_id;
      await tx.execute(sql`select set_config('app.tenant_id', ${tenantId}, true)`);
      const m = await tx.execute<{ id: string }>(sql`select app_membership_id() as id`);
      await appendAudit(tx, {
        tenantId,
        actorUserId: auth.userId,
        action: 'member.joined',
        entityType: 'membership',
        entityId: m[0]!.id,
        ip: clientIp(req),
      });
      return { tenantId };
    });
  }

  // Internals --------------------------------------------------------------------------------------

  /** The owner is never managed here, and nobody manages a member with permissions they lack. */
  private async assertManageable(tx: Tx, ctx: TenantCtx, membershipId: string): Promise<void> {
    const rows = await tx.select().from(memberships).where(eq(memberships.id, membershipId));
    const target = rows[0];
    if (!target || target.tenantId !== ctx.tenantId) throw new AppError('not_found');
    if (target.isOwner) throw new AppError('cannot_change_owner');
    const targetPerms = await permissionsOfRoles(tx, await roleIdsOfMembership(tx, membershipId));
    await assertWithinOwnPermissions(tx, this.scope, ctx, targetPerms);
  }

  private async loadMembers(tx: Tx, only?: string): Promise<Member[]> {
    const rows = await tx
      .select({ m: memberships, name: users.name, email: users.email })
      .from(memberships)
      .innerJoin(users, eq(users.id, memberships.userId))
      .where(only ? eq(memberships.id, only) : sql`memberships.tenant_id = app_tenant_id()`)
      .orderBy(desc(memberships.isOwner), asc(users.name));
    const ids = rows.map((r) => r.m.id);
    const roleRows = ids.length
      ? await tx.select().from(membershipRoles).where(inArray(membershipRoles.membershipId, ids))
      : [];
    const branchRows = ids.length
      ? await tx.select().from(membershipBranches).where(inArray(membershipBranches.membershipId, ids))
      : [];
    return rows.map((r) => ({
      id: r.m.id,
      userId: r.m.userId,
      name: r.name,
      email: r.email,
      status: r.m.status as Member['status'],
      isOwner: r.m.isOwner,
      allBranches: r.m.allBranches,
      roleIds: roleRows.filter((x) => x.membershipId === r.m.id).map((x) => x.roleId),
      branchIds: branchRows.filter((x) => x.membershipId === r.m.id).map((x) => x.branchId),
      joinedAt: r.m.createdAt.toISOString(),
    }));
  }
}

async function assertBranches(tx: Tx, branchIds: readonly string[]): Promise<void> {
  if (branchIds.length === 0) return;
  const found = await tx
    .select({ id: branches.id })
    .from(branches)
    .where(inArray(branches.id, [...branchIds]));
  if (found.length !== new Set(branchIds).size)
    throw new AppError('validation_failed', 'A branch does not exist.');
}

function toInvitation(i: typeof invitations.$inferSelect): Invitation {
  return {
    id: i.id,
    email: i.email,
    status: i.status as Invitation['status'],
    roleIds: i.roleIds,
    allBranches: i.allBranches,
    branchIds: i.branchIds,
    expiresAt: i.expiresAt.toISOString(),
    createdAt: i.createdAt.toISOString(),
  };
}

@Controller()
export class MembersController {
  constructor(@Inject(MembersService) private readonly members: MembersService) {}

  @Get('members')
  list(@Req() req: AppRequest) {
    return this.members.list(req);
  }

  @Patch('members/:id')
  update(
    @Param('id', new ZodPipe(uuid)) id: string,
    @Body(new ZodPipe(updateMemberRequest)) body: z.infer<typeof updateMemberRequest>,
    @Req() req: AppRequest,
  ) {
    return this.members.update(req, id, body);
  }

  @Delete('members/:id')
  @HttpCode(204)
  async remove(@Param('id', new ZodPipe(uuid)) id: string, @Req() req: AppRequest) {
    await this.members.remove(req, id);
  }

  @Get('invitations')
  listInvitations(@Req() req: AppRequest) {
    return this.members.listInvitations(req);
  }

  @RateLimit({ name: 'invite', limit: 50, windowSeconds: 3600, by: 'user' })
  @Post('invitations')
  invite(
    @Body(new ZodPipe(createInvitationRequest)) body: z.infer<typeof createInvitationRequest>,
    @Req() req: AppRequest,
  ) {
    return this.members.invite(req, body);
  }

  @Post('invitations/:id/revoke')
  @HttpCode(204)
  async revoke(@Param('id', new ZodPipe(uuid)) id: string, @Req() req: AppRequest) {
    await this.members.revokeInvitation(req, id);
  }

  @Public()
  @RateLimit({ name: 'invitation-preview', limit: 60, windowSeconds: 600, by: 'ip' })
  @Get('invitations/preview')
  preview(@Query(new ZodPipe(invitationTokenRequest)) query: z.infer<typeof invitationTokenRequest>) {
    return this.members.preview(query.token);
  }

  @RateLimit({ name: 'invitation-accept', limit: 20, windowSeconds: 600, by: 'user' })
  @Post('invitations/accept')
  @HttpCode(200)
  accept(
    @Body(new ZodPipe(invitationTokenRequest)) body: z.infer<typeof invitationTokenRequest>,
    @Req() req: AppRequest,
  ) {
    return this.members.accept(req, body.token);
  }
}
