import { Body, Controller, Get, HttpCode, Inject, Injectable, Param, Post, Query, Req } from '@nestjs/common';
import {
  confirmProposalRequest,
  PROPOSAL_EXPIRY_DAYS,
  PROPOSAL_KINDS,
  type ProposalKind,
  type ProposalStatus,
  type ProposalView,
  proposalQuery,
  rejectProposalRequest,
  uuid,
} from '@abos/contracts';
import { appendAudit, emitEvent, type Tx } from '@abos/database';
import { sql } from 'drizzle-orm';
import type { z } from 'zod';
import { AppError } from '../common/errors.js';
import type { AppRequest } from '../common/request.js';
import { type TenantCtx, TenantScope } from '../common/tenant-scope.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { ObservationsService } from '../aquatic-health/observations.js';
import { PurchaseOrdersService } from '../procurement/purchase-orders.js';

export interface NewProposal {
  kind: ProposalKind;
  payload: unknown;
  summary: string;
  rationale?: string | null;
  aiRequestId?: string | null;
}

type ProposalRow = {
  id: string;
  number: string;
  kind: ProposalKind;
  status: ProposalStatus;
  expired: boolean;
  summary: string;
  rationale: string | null;
  payload: Record<string, unknown>;
  ai_request_id: string | null;
  expires_at: string;
  created_at: string;
  created_by_name: string | null;
  decided_at: string | null;
  decided_by_name: string | null;
  decision_note: string | null;
  result_type: string | null;
  result_id: string | null;
};

/**
 * AI proposals (ADR-010): AI never writes business data. A feature stores what it suggests as a
 * proposal; a person with the permission of that action confirms it, possibly after correcting it,
 * and the owning module's own service then does the work, with its own checks, audit and events.
 */
@Injectable()
export class ProposalsService {
  constructor(
    @Inject(TenantScope) private readonly scope: TenantScope,
    @Inject(PurchaseOrdersService) private readonly purchaseOrders: PurchaseOrdersService,
    @Inject(ObservationsService) private readonly observations: ObservationsService,
  ) {}

  /**
   * Stores a proposal in the caller's transaction. The payload must pass the action's own schema.
   * Features that propose (the health assistant, Milestone 9a) call this; they never do the action.
   */
  async createIn(tx: Tx, ctx: TenantCtx, p: NewProposal): Promise<ProposalView> {
    const def = PROPOSAL_KINDS[p.kind];
    const parsed = def.payload.safeParse(p.payload);
    if (!parsed.success) {
      throw new AppError('validation_failed', 'The proposal is not a valid request.', {
        issues: parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
      });
    }
    const number = (
      await tx.execute<{ n: string }>(sql`select app_next_number('ai_proposal', 'AP') as n`)
    )[0]!.n;
    const rows = await tx.execute<{ id: string }>(sql`
      insert into ai_proposals (tenant_id, number, kind, summary, rationale, payload, ai_request_id, expires_at, created_by)
      values (${ctx.tenantId}::uuid, ${number}, ${p.kind}, ${p.summary}, ${p.rationale ?? null},
              ${JSON.stringify(parsed.data)}::jsonb, ${p.aiRequestId ?? null}::uuid,
              now() + make_interval(days => ${PROPOSAL_EXPIRY_DAYS}), ${ctx.userId}::uuid)
      returning id`);
    const id = rows[0]!.id;
    await appendAudit(tx, {
      tenantId: ctx.tenantId,
      actorUserId: ctx.userId,
      action: 'ai.proposal_created',
      entityType: 'ai_proposal',
      entityId: id,
      metadata: { kind: p.kind, number, aiRequestId: p.aiRequestId ?? null },
      ip: ctx.ip,
    });
    await emitEvent(tx, ctx.tenantId, 'ai.proposal_created', { proposalId: id, kind: p.kind, number });
    return (await this.load(tx, ctx, sql`and p.id = ${id}::uuid`, 1))[0]!;
  }

  list(req: AppRequest, q: z.infer<typeof proposalQuery>) {
    return this.scope.run(req, null, async (tx, ctx) => {
      if (q.cursor !== undefined && !uuid.safeParse(q.cursor).success)
        throw new AppError('validation_failed', 'Invalid cursor.');
      const status =
        q.status === 'expired'
          ? sql`and (p.status = 'expired' or (p.status = 'pending' and p.expires_at <= now()))`
          : q.status === 'pending'
            ? sql`and p.status = 'pending' and p.expires_at > now()`
            : q.status
              ? sql`and p.status = ${q.status}`
              : sql``;
      const rows = await this.load(
        tx,
        ctx,
        sql`${status} ${q.kind ? sql`and p.kind = ${q.kind}` : sql``}
            ${q.cursor ? sql`and p.id < ${q.cursor}::uuid` : sql``}`,
        q.limit + 1,
      );
      const page = rows.slice(0, q.limit);
      return { items: page, nextCursor: rows.length > q.limit ? (page.at(-1)?.id ?? null) : null };
    });
  }

  get(req: AppRequest, id: string): Promise<ProposalView> {
    return this.scope.run(req, null, async (tx, ctx) => {
      const p = (await this.load(tx, ctx, sql`and p.id = ${id}::uuid`, 1))[0];
      if (!p) throw new AppError('not_found');
      return p;
    });
  }

  confirm(req: AppRequest, id: string, input: z.infer<typeof confirmProposalRequest>): Promise<ProposalView> {
    return this.scope.run(req, null, async (tx, ctx) => {
      const p = await this.lockPending(tx, ctx, id);
      const def = PROPOSAL_KINDS[p.kind];
      const rights = await tx.execute<{ feature_ok: boolean; allowed: boolean }>(sql`
        select app_has_feature(${def.feature}) as feature_ok, app_has_permission(${def.permission}) as allowed`);
      if (!rights[0]!.feature_ok)
        throw new AppError('feature_not_in_plan', undefined, { feature: def.feature });
      if (!rights[0]!.allowed) throw new AppError('forbidden');
      const parsed = def.payload.safeParse(input.payload ?? p.payload);
      if (!parsed.success) {
        throw new AppError('validation_failed', 'The proposal is not a valid request.', {
          issues: parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
        });
      }
      let result: { type: string; id: string };
      switch (p.kind) {
        case 'purchase_order.draft': {
          const po = await this.purchaseOrders.createIn(
            tx,
            ctx,
            parsed.data as z.infer<(typeof PROPOSAL_KINDS)['purchase_order.draft']['payload']>,
          );
          result = { type: 'purchase_order', id: po.id };
          break;
        }
        case 'health_observation.record': {
          const o = await this.observations.recordIn(
            tx,
            ctx,
            parsed.data as z.infer<(typeof PROPOSAL_KINDS)['health_observation.record']['payload']>,
          );
          result = { type: 'health_observation', id: o.id };
          break;
        }
      }
      const edited = input.payload !== undefined;
      await tx.execute(sql`
        update ai_proposals set status = 'confirmed', decided_at = now(), decided_by = ${ctx.userId}::uuid,
          decision_note = ${input.note}, result_type = ${result.type}, result_id = ${result.id}::uuid
        where id = ${id}::uuid`);
      await appendAudit(tx, {
        tenantId: ctx.tenantId,
        actorUserId: ctx.userId,
        action: 'ai.proposal_confirmed',
        entityType: 'ai_proposal',
        entityId: id,
        metadata: { kind: p.kind, number: p.number, edited, resultType: result.type, resultId: result.id },
        ip: ctx.ip,
      });
      await emitEvent(tx, ctx.tenantId, 'ai.proposal_confirmed', {
        proposalId: id,
        kind: p.kind,
        resultType: result.type,
        resultId: result.id,
        edited,
      });
      return (await this.load(tx, ctx, sql`and p.id = ${id}::uuid`, 1))[0]!;
    });
  }

  reject(req: AppRequest, id: string, input: z.infer<typeof rejectProposalRequest>): Promise<ProposalView> {
    return this.scope.run(req, null, async (tx, ctx) => {
      const p = await this.lockPending(tx, ctx, id);
      await tx.execute(sql`
        update ai_proposals set status = 'rejected', decided_at = now(), decided_by = ${ctx.userId}::uuid,
          decision_note = ${input.reason}
        where id = ${id}::uuid`);
      await appendAudit(tx, {
        tenantId: ctx.tenantId,
        actorUserId: ctx.userId,
        action: 'ai.proposal_rejected',
        entityType: 'ai_proposal',
        entityId: id,
        metadata: { kind: p.kind, number: p.number },
        ip: ctx.ip,
      });
      await emitEvent(tx, ctx.tenantId, 'ai.proposal_rejected', { proposalId: id, kind: p.kind });
      return (await this.load(tx, ctx, sql`and p.id = ${id}::uuid`, 1))[0]!;
    });
  }

  private async lockPending(tx: Tx, ctx: TenantCtx, id: string) {
    const rows = await tx.execute<{
      id: string;
      number: string;
      kind: ProposalKind;
      status: ProposalStatus;
      expired: boolean;
      payload: Record<string, unknown>;
    }>(sql`
      select id, number, kind, status, expires_at <= now() as expired, payload
      from ai_proposals where tenant_id = ${ctx.tenantId}::uuid and id = ${id}::uuid for update`);
    const p = rows[0];
    if (!p) throw new AppError('not_found');
    if (p.status !== 'pending' || p.expired) throw new AppError('proposal_not_pending');
    return p;
  }

  private async load(
    tx: Tx,
    ctx: TenantCtx,
    where: ReturnType<typeof sql>,
    limit: number,
  ): Promise<ProposalView[]> {
    const rows = await tx.execute<ProposalRow>(sql`
      select p.id, p.number, p.kind, p.status, (p.status = 'pending' and p.expires_at <= now()) as expired,
             p.summary, p.rationale, p.payload, p.ai_request_id, p.expires_at, p.created_at, cu.name as created_by_name,
             p.decided_at, du.name as decided_by_name, p.decision_note, p.result_type, p.result_id
      from ai_proposals p
      left join users cu on cu.id = p.created_by
      left join users du on du.id = p.decided_by
      where p.tenant_id = ${ctx.tenantId}::uuid ${where}
      order by p.id desc
      limit ${limit}`);
    const kinds = [...new Set(rows.map((r) => r.kind))];
    const can = new Map<string, boolean>();
    for (const k of kinds) {
      const def = PROPOSAL_KINDS[k];
      const r = await tx.execute<{ ok: boolean }>(
        sql`select app_can(${def.permission}, ${def.feature}) as ok`,
      );
      can.set(k, ctx.access === 'member' && r[0]!.ok);
    }
    return rows.map((r) => {
      const status: ProposalStatus = r.expired ? 'expired' : r.status;
      return {
        id: r.id,
        number: r.number,
        kind: r.kind,
        kindName: PROPOSAL_KINDS[r.kind].name,
        status,
        summary: r.summary,
        rationale: r.rationale,
        payload: r.payload,
        aiRequestId: r.ai_request_id,
        expiresAt: new Date(r.expires_at).toISOString(),
        createdAt: new Date(r.created_at).toISOString(),
        createdByName: r.created_by_name,
        decidedAt: r.decided_at ? new Date(r.decided_at).toISOString() : null,
        decidedByName: r.decided_by_name,
        decisionNote: r.decision_note,
        resultType: r.result_type,
        resultId: r.result_id,
        canConfirm: status === 'pending' && (can.get(r.kind) ?? false),
      };
    });
  }
}

@Controller('ai/proposals')
export class ProposalsController {
  constructor(@Inject(ProposalsService) private readonly svc: ProposalsService) {}

  @Get()
  list(@Query(new ZodPipe(proposalQuery)) q: z.infer<typeof proposalQuery>, @Req() req: AppRequest) {
    return this.svc.list(req, q);
  }

  @Get(':id')
  get(@Param('id', new ZodPipe(uuid)) id: string, @Req() req: AppRequest) {
    return this.svc.get(req, id);
  }

  @Post(':id/confirm')
  @HttpCode(200)
  confirm(
    @Param('id', new ZodPipe(uuid)) id: string,
    @Body(new ZodPipe(confirmProposalRequest)) body: z.infer<typeof confirmProposalRequest>,
    @Req() req: AppRequest,
  ) {
    return this.svc.confirm(req, id, body);
  }

  @Post(':id/reject')
  @HttpCode(200)
  reject(
    @Param('id', new ZodPipe(uuid)) id: string,
    @Body(new ZodPipe(rejectProposalRequest)) body: z.infer<typeof rejectProposalRequest>,
    @Req() req: AppRequest,
  ) {
    return this.svc.reject(req, id, body);
  }
}
