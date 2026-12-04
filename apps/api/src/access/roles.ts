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
  Req,
} from '@nestjs/common';
import { createRoleRequest, PERMISSIONS, type Role, updateRoleRequest, uuid } from '@abos/contracts';
import { appendAudit, membershipRoles, rolePermissions, roles, type Tx } from '@abos/database';
import { asc, count, eq } from 'drizzle-orm';
import type { z } from 'zod';
import { AppError } from '../common/errors.js';
import type { AppRequest } from '../common/request.js';
import { TenantScope } from '../common/tenant-scope.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { assertWithinOwnPermissions, permissionsOfRoles } from './grants.js';

/** Custom roles are a plan feature (spec §14: Enterprise "custom permissions"). Removing one is always allowed. */
const CUSTOM_ROLES = { feature: 'access.custom_roles' } as const;

@Injectable()
export class RolesService {
  constructor(@Inject(TenantScope) private readonly scope: TenantScope) {}

  list(req: AppRequest) {
    return this.scope.run(req, null, async (tx) => ({ items: await this.load(tx) }));
  }

  create(req: AppRequest, input: z.infer<typeof createRoleRequest>): Promise<Role> {
    return this.scope.run(
      req,
      'roles.manage',
      async (tx, ctx) => {
        await assertWithinOwnPermissions(tx, this.scope, ctx, input.permissions);
        const rows = await tx
          .insert(roles)
          .values({ tenantId: ctx.tenantId, name: input.name, description: input.description ?? null })
          .returning({ id: roles.id });
        const id = rows[0]!.id;
        await this.setPermissions(tx, ctx.tenantId, id, input.permissions);
        await appendAudit(tx, {
          tenantId: ctx.tenantId,
          actorUserId: ctx.userId,
          action: 'role.created',
          entityType: 'role',
          entityId: id,
          metadata: { permissions: input.permissions },
          ip: ctx.ip,
        });
        return (await this.load(tx, id))[0]!;
      },
      CUSTOM_ROLES,
    );
  }

  update(req: AppRequest, id: string, input: z.infer<typeof updateRoleRequest>): Promise<Role> {
    return this.scope.run(
      req,
      'roles.manage',
      async (tx, ctx) => {
        const role = await this.editable(tx, id);
        // A role holding permissions the editor lacks cannot be edited by them, nor given new ones they lack.
        await assertWithinOwnPermissions(tx, this.scope, ctx, await permissionsOfRoles(tx, [role.id]));
        if (input.permissions) await assertWithinOwnPermissions(tx, this.scope, ctx, input.permissions);
        if (input.name !== undefined || input.description !== undefined) {
          await tx
            .update(roles)
            .set({
              ...(input.name !== undefined && { name: input.name }),
              ...(input.description !== undefined && { description: input.description }),
            })
            .where(eq(roles.id, id));
        }
        if (input.permissions) await this.setPermissions(tx, ctx.tenantId, id, input.permissions);
        await appendAudit(tx, {
          tenantId: ctx.tenantId,
          actorUserId: ctx.userId,
          action: 'role.updated',
          entityType: 'role',
          entityId: id,
          metadata: { fields: Object.keys(input), permissions: input.permissions },
          ip: ctx.ip,
        });
        return (await this.load(tx, id))[0]!;
      },
      CUSTOM_ROLES,
    );
  }

  remove(req: AppRequest, id: string): Promise<void> {
    return this.scope.run(req, 'roles.manage', async (tx, ctx) => {
      const role = await this.editable(tx, id);
      await assertWithinOwnPermissions(tx, this.scope, ctx, await permissionsOfRoles(tx, [role.id]));
      await tx.delete(roles).where(eq(roles.id, id));
      await appendAudit(tx, {
        tenantId: ctx.tenantId,
        actorUserId: ctx.userId,
        action: 'role.deleted',
        entityType: 'role',
        entityId: id,
        metadata: { name: role.name },
        ip: ctx.ip,
      });
    });
  }

  private async editable(tx: Tx, id: string) {
    const rows = await tx.select().from(roles).where(eq(roles.id, id));
    const role = rows[0];
    if (!role) throw new AppError('not_found');
    if (role.isSystem) throw new AppError('system_role_readonly');
    return role;
  }

  private async setPermissions(tx: Tx, tenantId: string, roleId: string, permissions: readonly string[]) {
    await tx.delete(rolePermissions).where(eq(rolePermissions.roleId, roleId));
    const unique = [...new Set(permissions)];
    if (unique.length > 0) {
      await tx
        .insert(rolePermissions)
        .values(unique.map((permissionKey) => ({ tenantId, roleId, permissionKey })));
    }
  }

  private async load(tx: Tx, only?: string): Promise<Role[]> {
    const rows = await tx
      .select()
      .from(roles)
      .where(only ? eq(roles.id, only) : undefined)
      .orderBy(asc(roles.isSystem), asc(roles.name));
    const perms = await tx.select().from(rolePermissions);
    // Counts only what RLS shows the caller: everyone with members.read or members.manage sees them all.
    const counts = await tx
      .select({ roleId: membershipRoles.roleId, n: count() })
      .from(membershipRoles)
      .groupBy(membershipRoles.roleId);
    return rows.map((r) => ({
      id: r.id,
      key: r.key,
      name: r.name,
      description: r.description,
      isSystem: r.isSystem,
      permissions: perms
        .filter((p) => p.roleId === r.id)
        .map((p) => p.permissionKey)
        .sort(),
      memberCount: counts.find((c) => c.roleId === r.id)?.n ?? 0,
    }));
  }
}

@Controller()
export class RolesController {
  constructor(@Inject(RolesService) private readonly roles: RolesService) {}

  @Get('permissions')
  permissions() {
    return {
      items: Object.entries(PERMISSIONS).map(([key, p]) => ({
        key,
        module: p.module,
        description: p.description,
      })),
    };
  }

  @Get('roles')
  list(@Req() req: AppRequest) {
    return this.roles.list(req);
  }

  @Post('roles')
  create(
    @Body(new ZodPipe(createRoleRequest)) body: z.infer<typeof createRoleRequest>,
    @Req() req: AppRequest,
  ) {
    return this.roles.create(req, body);
  }

  @Patch('roles/:id')
  update(
    @Param('id', new ZodPipe(uuid)) id: string,
    @Body(new ZodPipe(updateRoleRequest)) body: z.infer<typeof updateRoleRequest>,
    @Req() req: AppRequest,
  ) {
    return this.roles.update(req, id, body);
  }

  @Delete('roles/:id')
  @HttpCode(204)
  async remove(@Param('id', new ZodPipe(uuid)) id: string, @Req() req: AppRequest) {
    await this.roles.remove(req, id);
  }
}
