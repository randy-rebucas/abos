import { Controller, Get, Inject, Injectable, Query, Req } from '@nestjs/common';
import { type AuditEntry, auditQuery, uuid } from '@abos/contracts';
import { auditLogs, users } from '@abos/database';
import { and, desc, eq, lt } from 'drizzle-orm';
import type { z } from 'zod';
import { AppError } from '../common/errors.js';
import type { AppRequest } from '../common/request.js';
import { TenantScope } from '../common/tenant-scope.js';
import { ZodPipe } from '../common/zod.pipe.js';

@Injectable()
export class AuditService {
  constructor(@Inject(TenantScope) private readonly scope: TenantScope) {}

  /** Newest first. Ids are UUID v7, so the cursor is simply the last id seen. */
  list(req: AppRequest, query: z.infer<typeof auditQuery>) {
    if (query.cursor !== undefined && !uuid.safeParse(query.cursor).success)
      throw new AppError('validation_failed');
    return this.scope.run(req, 'audit.read', async (tx, ctx) => {
      const rows = await tx
        .select({ a: auditLogs, actorName: users.name, actorEmail: users.email })
        .from(auditLogs)
        .leftJoin(users, eq(users.id, auditLogs.actorUserId))
        .where(
          and(
            // Explicit, not only RLS: platform staff also match the platform audit policy (ADR-003).
            eq(auditLogs.tenantId, ctx.tenantId),
            query.cursor ? lt(auditLogs.id, query.cursor) : undefined,
            query.entityType ? eq(auditLogs.entityType, query.entityType) : undefined,
          ),
        )
        .orderBy(desc(auditLogs.id))
        .limit(query.limit + 1);
      const page = rows.slice(0, query.limit);
      const items: AuditEntry[] = page.map((r) => ({
        id: r.a.id,
        action: r.a.action,
        entityType: r.a.entityType,
        entityId: r.a.entityId,
        actor:
          r.a.actorUserId && r.actorName !== null
            ? { id: r.a.actorUserId, name: r.actorName, email: r.actorEmail ?? '' }
            : null,
        metadata: (r.a.metadata ?? {}) as Record<string, unknown>,
        createdAt: r.a.createdAt.toISOString(),
      }));
      return { items, nextCursor: rows.length > query.limit ? (page.at(-1)?.a.id ?? null) : null };
    });
  }
}

@Controller('audit-logs')
export class AuditController {
  constructor(@Inject(AuditService) private readonly audit: AuditService) {}

  @Get()
  list(@Query(new ZodPipe(auditQuery)) query: z.infer<typeof auditQuery>, @Req() req: AppRequest) {
    return this.audit.list(req, query);
  }
}
