import { Body, Controller, Get, Inject, Injectable, Param, Patch, Post, Req } from '@nestjs/common';
import {
  type Branch,
  createBranchRequest,
  createWarehouseRequest,
  updateBranchRequest,
  updateWarehouseRequest,
  uuid,
  type Warehouse,
} from '@abos/contracts';
import { appendAudit, branches, tenants, type Tx, warehouses } from '@abos/database';
import { asc, eq } from 'drizzle-orm';
import type { z } from 'zod';
import { AppError } from '../common/errors.js';
import type { AppRequest } from '../common/request.js';
import { TenantScope } from '../common/tenant-scope.js';
import { ZodPipe } from '../common/zod.pipe.js';

const toBranch = (b: typeof branches.$inferSelect): Branch => ({
  id: b.id,
  code: b.code,
  name: b.name,
  timezone: b.timezone,
  address: b.address,
  tinBranchCode: b.tinBranchCode,
  status: b.status as Branch['status'],
  createdAt: b.createdAt.toISOString(),
});

const toWarehouse = (w: typeof warehouses.$inferSelect): Warehouse => ({
  id: w.id,
  branchId: w.branchId,
  code: w.code,
  name: w.name,
  kind: w.kind as Warehouse['kind'],
  status: w.status as Warehouse['status'],
  createdAt: w.createdAt.toISOString(),
});

/** Branches and warehouses. Members see what RLS shows them: their branches, or all with the manage permission. */
@Injectable()
export class LocationsService {
  constructor(@Inject(TenantScope) private readonly scope: TenantScope) {}

  listBranches(req: AppRequest) {
    return this.scope.run(req, null, async (tx) => ({
      items: (await tx.select().from(branches).orderBy(asc(branches.code))).map(toBranch),
    }));
  }

  createBranch(req: AppRequest, input: z.infer<typeof createBranchRequest>) {
    return this.scope.run(req, 'branches.manage', async (tx, ctx) => {
      const t = await tx
        .select({ timezone: tenants.timezone })
        .from(tenants)
        .where(eq(tenants.id, ctx.tenantId));
      const rows = await tx
        .insert(branches)
        .values({
          tenantId: ctx.tenantId,
          code: input.code,
          name: input.name,
          timezone: input.timezone ?? t[0]!.timezone,
          address: input.address ?? null,
          tinBranchCode: input.tinBranchCode ?? null,
        })
        .returning();
      const b = rows[0]!;
      await appendAudit(tx, {
        tenantId: ctx.tenantId,
        actorUserId: ctx.userId,
        action: 'branch.created',
        entityType: 'branch',
        entityId: b.id,
        metadata: { code: b.code },
        ip: ctx.ip,
      });
      return toBranch(b);
    });
  }

  updateBranch(req: AppRequest, id: string, input: z.infer<typeof updateBranchRequest>) {
    return this.scope.run(req, 'branches.manage', async (tx, ctx) => {
      const rows = await tx.update(branches).set(input).where(eq(branches.id, id)).returning();
      if (!rows[0]) throw new AppError('not_found');
      await appendAudit(tx, {
        tenantId: ctx.tenantId,
        actorUserId: ctx.userId,
        action: 'branch.updated',
        entityType: 'branch',
        entityId: id,
        metadata: { fields: Object.keys(input) },
        ip: ctx.ip,
      });
      return toBranch(rows[0]);
    });
  }

  listWarehouses(req: AppRequest) {
    return this.scope.run(req, null, async (tx) => ({
      items: (await tx.select().from(warehouses).orderBy(asc(warehouses.code))).map(toWarehouse),
    }));
  }

  createWarehouse(req: AppRequest, input: z.infer<typeof createWarehouseRequest>) {
    return this.scope.run(req, 'warehouses.manage', async (tx, ctx) => {
      await this.assertBranch(tx, input.branchId);
      const rows = await tx
        .insert(warehouses)
        .values({
          tenantId: ctx.tenantId,
          branchId: input.branchId,
          code: input.code,
          name: input.name,
          kind: input.kind,
        })
        .returning();
      const w = rows[0]!;
      await appendAudit(tx, {
        tenantId: ctx.tenantId,
        actorUserId: ctx.userId,
        action: 'warehouse.created',
        entityType: 'warehouse',
        entityId: w.id,
        metadata: { code: w.code, branchId: w.branchId },
        ip: ctx.ip,
      });
      return toWarehouse(w);
    });
  }

  updateWarehouse(req: AppRequest, id: string, input: z.infer<typeof updateWarehouseRequest>) {
    return this.scope.run(req, 'warehouses.manage', async (tx, ctx) => {
      if (input.branchId !== undefined) await this.assertBranch(tx, input.branchId);
      const rows = await tx.update(warehouses).set(input).where(eq(warehouses.id, id)).returning();
      if (!rows[0]) throw new AppError('not_found');
      await appendAudit(tx, {
        tenantId: ctx.tenantId,
        actorUserId: ctx.userId,
        action: 'warehouse.updated',
        entityType: 'warehouse',
        entityId: id,
        metadata: { fields: Object.keys(input) },
        ip: ctx.ip,
      });
      return toWarehouse(rows[0]);
    });
  }

  /** The branch must exist in this tenant and be visible to the caller. */
  private async assertBranch(tx: Tx, branchId: string | null) {
    if (branchId === null) return;
    const rows = await tx.select({ id: branches.id }).from(branches).where(eq(branches.id, branchId));
    if (!rows[0]) throw new AppError('validation_failed', 'That branch does not exist.');
  }
}

@Controller()
export class LocationsController {
  constructor(@Inject(LocationsService) private readonly locations: LocationsService) {}

  @Get('branches')
  listBranches(@Req() req: AppRequest) {
    return this.locations.listBranches(req);
  }

  @Post('branches')
  createBranch(
    @Body(new ZodPipe(createBranchRequest)) body: z.infer<typeof createBranchRequest>,
    @Req() req: AppRequest,
  ) {
    return this.locations.createBranch(req, body);
  }

  @Patch('branches/:id')
  updateBranch(
    @Param('id', new ZodPipe(uuid)) id: string,
    @Body(new ZodPipe(updateBranchRequest)) body: z.infer<typeof updateBranchRequest>,
    @Req() req: AppRequest,
  ) {
    return this.locations.updateBranch(req, id, body);
  }

  @Get('warehouses')
  listWarehouses(@Req() req: AppRequest) {
    return this.locations.listWarehouses(req);
  }

  @Post('warehouses')
  createWarehouse(
    @Body(new ZodPipe(createWarehouseRequest)) body: z.infer<typeof createWarehouseRequest>,
    @Req() req: AppRequest,
  ) {
    return this.locations.createWarehouse(req, body);
  }

  @Patch('warehouses/:id')
  updateWarehouse(
    @Param('id', new ZodPipe(uuid)) id: string,
    @Body(new ZodPipe(updateWarehouseRequest)) body: z.infer<typeof updateWarehouseRequest>,
    @Req() req: AppRequest,
  ) {
    return this.locations.updateWarehouse(req, id, body);
  }
}
