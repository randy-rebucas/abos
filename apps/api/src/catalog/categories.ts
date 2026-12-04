import { Body, Controller, Get, Inject, Injectable, Param, Patch, Post, Req } from '@nestjs/common';
import { type Category, createCategoryRequest, updateCategoryRequest, uuid } from '@abos/contracts';
import { appendAudit, productCategories, type Tx } from '@abos/database';
import { and, eq, sql } from 'drizzle-orm';
import type { z } from 'zod';
import { AppError } from '../common/errors.js';
import type { AppRequest } from '../common/request.js';
import { type TenantCtx, TenantScope } from '../common/tenant-scope.js';
import { ZodPipe } from '../common/zod.pipe.js';

/** Product categories, one level of nesting or more (spec §3.2). New tenants start with the spec's list. */
@Injectable()
export class CategoriesService {
  constructor(@Inject(TenantScope) private readonly scope: TenantScope) {}

  list(req: AppRequest) {
    return this.scope.run(req, null, async (tx, ctx) => ({ items: await this.load(tx, ctx.tenantId) }), {
      feature: 'inventory',
    });
  }

  create(req: AppRequest, input: z.infer<typeof createCategoryRequest>): Promise<Category> {
    return this.scope.run(
      req,
      'catalog.manage',
      async (tx, ctx) => {
        if (input.parentId) await assertCategory(tx, ctx, input.parentId);
        const rows = await tx
          .insert(productCategories)
          .values({ tenantId: ctx.tenantId, name: input.name, parentId: input.parentId })
          .returning({ id: productCategories.id });
        const id = rows[0]!.id;
        await appendAudit(tx, {
          tenantId: ctx.tenantId,
          actorUserId: ctx.userId,
          action: 'category.created',
          entityType: 'category',
          entityId: id,
          metadata: { name: input.name },
          ip: ctx.ip,
        });
        return (await this.load(tx, ctx.tenantId, id))[0]!;
      },
      { feature: 'inventory' },
    );
  }

  update(req: AppRequest, id: string, input: z.infer<typeof updateCategoryRequest>): Promise<Category> {
    return this.scope.run(
      req,
      'catalog.manage',
      async (tx, ctx) => {
        if (input.parentId) {
          await assertCategory(tx, ctx, input.parentId);
          // No cycles: the new parent must not be this category or one of its descendants.
          const cycle = await tx.execute<{ hit: boolean }>(sql`
            with recursive up(id, parent_id) as (
              select id, parent_id from product_categories where id = ${input.parentId}::uuid and tenant_id = ${ctx.tenantId}::uuid
              union all
              select c.id, c.parent_id from product_categories c join up on c.id = up.parent_id
            )
            select exists (select 1 from up where id = ${id}::uuid) as hit`);
          if (cycle[0]?.hit) throw new AppError('validation_failed', 'A category cannot sit inside itself.');
        }
        const rows = await tx
          .update(productCategories)
          .set(input)
          .where(and(eq(productCategories.id, id), eq(productCategories.tenantId, ctx.tenantId)))
          .returning({ id: productCategories.id });
        if (!rows[0]) throw new AppError('not_found');
        await appendAudit(tx, {
          tenantId: ctx.tenantId,
          actorUserId: ctx.userId,
          action: 'category.updated',
          entityType: 'category',
          entityId: id,
          metadata: { fields: Object.keys(input) },
          ip: ctx.ip,
        });
        return (await this.load(tx, ctx.tenantId, id))[0]!;
      },
      { feature: 'inventory' },
    );
  }

  private async load(tx: Tx, tenantId: string, only?: string): Promise<Category[]> {
    const rows = await tx.execute<{
      id: string;
      parent_id: string | null;
      name: string;
      status: Category['status'];
      product_count: string;
    }>(sql`
      select c.id, c.parent_id, c.name, c.status,
             (select count(*) from products p where p.tenant_id = c.tenant_id and p.category_id = c.id) as product_count
      from product_categories c
      where c.tenant_id = ${tenantId}::uuid ${only ? sql`and c.id = ${only}::uuid` : sql``}
      order by c.name`);
    return rows.map((r) => ({
      id: r.id,
      parentId: r.parent_id,
      name: r.name,
      status: r.status,
      productCount: Number(r.product_count),
    }));
  }
}

export async function assertCategory(tx: Tx, ctx: TenantCtx, id: string): Promise<void> {
  const rows = await tx
    .select({ id: productCategories.id })
    .from(productCategories)
    .where(and(eq(productCategories.id, id), eq(productCategories.tenantId, ctx.tenantId)));
  if (!rows[0]) throw new AppError('validation_failed', 'That category does not exist.');
}

@Controller('product-categories')
export class CategoriesController {
  constructor(@Inject(CategoriesService) private readonly svc: CategoriesService) {}

  @Get()
  list(@Req() req: AppRequest) {
    return this.svc.list(req);
  }

  @Post()
  create(
    @Body(new ZodPipe(createCategoryRequest)) body: z.infer<typeof createCategoryRequest>,
    @Req() req: AppRequest,
  ) {
    return this.svc.create(req, body);
  }

  @Patch(':id')
  update(
    @Param('id', new ZodPipe(uuid)) id: string,
    @Body(new ZodPipe(updateCategoryRequest)) body: z.infer<typeof updateCategoryRequest>,
    @Req() req: AppRequest,
  ) {
    return this.svc.update(req, id, body);
  }
}
