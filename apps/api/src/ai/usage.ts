import {
  Body,
  Controller,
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
import type { ModelGateway } from '@abos/ai-sdk';
import {
  AI_FEATURES,
  type AiRequestView,
  type AiUsage,
  aiFeedbackRequest,
  aiRequestQuery,
  creditsFor,
  updateAiSettingsRequest,
  uuid,
} from '@abos/contracts';
import { appendAudit, type Tx } from '@abos/database';
import { sql } from 'drizzle-orm';
import type { z } from 'zod';
import { AppError } from '../common/errors.js';
import type { AppRequest } from '../common/request.js';
import { type TenantCtx, TenantScope } from '../common/tenant-scope.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { AI_GATEWAY, allowance, tenantAiEnabled } from './runner.js';

const featureName = (k: string) => (AI_FEATURES as Record<string, { name: string }>)[k]?.name ?? k;

/** AI credits, the tenant switch, the request log and feedback (Milestone 8a, ADR-032). */
@Injectable()
export class AiUsageService {
  constructor(
    @Inject(TenantScope) private readonly scope: TenantScope,
    @Inject(AI_GATEWAY) private readonly gateway: ModelGateway,
  ) {}

  usage(req: AppRequest): Promise<AiUsage> {
    return this.scope.run(req, ['ai.usage.read', 'ai.settings.manage', 'billing.read'], async (tx, ctx) => {
      const a = await allowance(tx, ctx.tenantId);
      const period = await tx.execute<{ start: string; end: string }>(sql`
        select to_char((app_ai_month_start(t.id) at time zone t.timezone)::date, 'YYYY-MM-DD') as start,
               to_char(((app_ai_month_start(t.id) at time zone t.timezone) + interval '1 month - 1 day')::date, 'YYYY-MM-DD') as "end"
        from tenants t where t.id = ${ctx.tenantId}::uuid`);
      const rows = await tx.execute<{ feature: string; requests: number; cost: string }>(sql`
        select feature, count(*)::int as requests, sum(cost_micros) as cost
        from ai_requests
        where tenant_id = ${ctx.tenantId}::uuid and created_at >= app_ai_month_start(${ctx.tenantId}::uuid)
        group by feature order by feature`);
      const disabled = await tx.execute<{ feature: string }>(
        sql`select feature from ai_feature_settings where not enabled order by feature`,
      );
      const used = creditsFor(a.spentMicros);
      return {
        enabled: await tenantAiEnabled(tx, ctx.tenantId),
        periodStart: period[0]!.start,
        periodEnd: period[0]!.end,
        creditsUsed: used,
        creditLimit: a.limitCredits,
        creditsLeft:
          a.limitCredits === null ? null : Math.max(0, Math.round((a.limitCredits - used) * 100) / 100),
        providers: { language: this.gateway.status.language, embeddings: this.gateway.status.embeddings },
        byFeature: rows.map((r) => ({
          feature: r.feature,
          name: featureName(r.feature),
          requests: r.requests,
          credits: creditsFor(Number(r.cost)),
        })),
        disabledFeatures: disabled.map((d) => d.feature),
      };
    });
  }

  settings(req: AppRequest) {
    return this.scope.run(req, null, async (tx, ctx) => ({
      enabled: await tenantAiEnabled(tx, ctx.tenantId),
    }));
  }

  updateSettings(req: AppRequest, input: z.infer<typeof updateAiSettingsRequest>) {
    return this.scope.run(req, 'ai.settings.manage', async (tx, ctx) => {
      await tx.execute(sql`
        insert into ai_settings (tenant_id, enabled, updated_by) values (${ctx.tenantId}::uuid, ${input.enabled}, ${ctx.userId}::uuid)
        on conflict (tenant_id) do update set enabled = excluded.enabled, updated_by = excluded.updated_by`);
      await appendAudit(tx, {
        tenantId: ctx.tenantId,
        actorUserId: ctx.userId,
        action: 'ai.settings_updated',
        entityType: 'ai_settings',
        entityId: ctx.tenantId,
        metadata: { enabled: input.enabled },
        ip: ctx.ip,
      });
      return { enabled: input.enabled };
    });
  }

  /** The log: everything with ai.usage.read, otherwise the caller's own requests (RLS decides). */
  requests(req: AppRequest, q: z.infer<typeof aiRequestQuery>) {
    return this.scope.run(req, null, async (tx, ctx) => {
      if (q.cursor !== undefined && !uuid.safeParse(q.cursor).success)
        throw new AppError('validation_failed', 'Invalid cursor.');
      const rows = await this.load(
        tx,
        ctx,
        sql`${q.feature ? sql`and r.feature = ${q.feature}` : sql``}
            ${q.status ? sql`and r.status = ${q.status}` : sql``}
            ${q.cursor ? sql`and r.id < ${q.cursor}::uuid` : sql``}`,
        q.limit + 1,
      );
      const page = rows.slice(0, q.limit);
      return { items: page, nextCursor: rows.length > q.limit ? (page.at(-1)?.id ?? null) : null };
    });
  }

  feedback(req: AppRequest, id: string, input: z.infer<typeof aiFeedbackRequest>): Promise<AiRequestView> {
    return this.scope.run(req, null, async (tx, ctx) => {
      const found = await this.load(tx, ctx, sql`and r.id = ${id}::uuid`, 1);
      if (!found[0]) throw new AppError('not_found');
      const dup = await tx.execute(
        sql`select 1 from ai_feedback where request_id = ${id}::uuid and user_id = ${ctx.userId}::uuid`,
      );
      if (dup.length > 0) throw new AppError('invalid_status', 'You have already rated this answer.');
      await tx.execute(sql`
        insert into ai_feedback (tenant_id, request_id, user_id, rating, comment)
        values (${ctx.tenantId}::uuid, ${id}::uuid, ${ctx.userId}::uuid, ${input.rating}, ${input.comment})`);
      await appendAudit(tx, {
        tenantId: ctx.tenantId,
        actorUserId: ctx.userId,
        action: 'ai.feedback_given',
        entityType: 'ai_request',
        entityId: id,
        metadata: { rating: input.rating },
        ip: ctx.ip,
      });
      return (await this.load(tx, ctx, sql`and r.id = ${id}::uuid`, 1))[0]!;
    });
  }

  private async load(
    tx: Tx,
    ctx: TenantCtx,
    where: ReturnType<typeof sql>,
    limit: number,
  ): Promise<AiRequestView[]> {
    const rows = await tx.execute<{
      id: string;
      feature: string;
      model: string;
      status: AiRequestView['status'];
      input_tokens: number;
      output_tokens: number;
      images: number;
      cost_micros: string;
      latency_ms: number;
      error_code: string | null;
      subject_type: string | null;
      subject_id: string | null;
      user_name: string | null;
      created_at: string;
      rating: 'helpful' | 'not_helpful' | null;
      comment: string | null;
      rated_by: string | null;
    }>(sql`
      select r.id, r.feature, r.model, r.status, r.input_tokens, r.output_tokens, r.images, r.cost_micros,
             r.latency_ms, r.error_code, r.subject_type, r.subject_id, u.name as user_name, r.created_at,
             f.rating, f.comment, fu.name as rated_by
      from ai_requests r
      left join users u on u.id = r.user_id
      left join lateral (
        select fb.rating, fb.comment, fb.user_id from ai_feedback fb where fb.request_id = r.id
        order by (fb.user_id = ${ctx.userId}::uuid) desc, fb.created_at desc limit 1) f on true
      left join users fu on fu.id = f.user_id
      where r.tenant_id = ${ctx.tenantId}::uuid ${where}
      order by r.id desc
      limit ${limit}`);
    return rows.map((r) => ({
      id: r.id,
      feature: r.feature,
      featureName: featureName(r.feature),
      model: r.model,
      status: r.status,
      inputTokens: r.input_tokens,
      outputTokens: r.output_tokens,
      images: r.images,
      credits: creditsFor(Number(r.cost_micros)),
      latencyMs: r.latency_ms,
      errorCode: r.error_code,
      subjectType: r.subject_type,
      subjectId: r.subject_id,
      userName: r.user_name,
      createdAt: new Date(r.created_at).toISOString(),
      feedback: r.rating ? { rating: r.rating, comment: r.comment, userName: r.rated_by } : null,
    }));
  }
}

@Controller('ai')
export class AiUsageController {
  constructor(@Inject(AiUsageService) private readonly svc: AiUsageService) {}

  @Get('usage')
  usage(@Req() req: AppRequest) {
    return this.svc.usage(req);
  }

  @Get('settings')
  settings(@Req() req: AppRequest) {
    return this.svc.settings(req);
  }

  @Patch('settings')
  updateSettings(
    @Body(new ZodPipe(updateAiSettingsRequest)) body: z.infer<typeof updateAiSettingsRequest>,
    @Req() req: AppRequest,
  ) {
    return this.svc.updateSettings(req, body);
  }

  @Get('requests')
  requests(@Query(new ZodPipe(aiRequestQuery)) q: z.infer<typeof aiRequestQuery>, @Req() req: AppRequest) {
    return this.svc.requests(req, q);
  }

  @Post('requests/:id/feedback')
  @HttpCode(201)
  feedback(
    @Param('id', new ZodPipe(uuid)) id: string,
    @Body(new ZodPipe(aiFeedbackRequest)) body: z.infer<typeof aiFeedbackRequest>,
    @Req() req: AppRequest,
  ) {
    return this.svc.feedback(req, id, body);
  }
}
