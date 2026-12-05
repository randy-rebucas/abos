import { Body, Controller, Get, HttpCode, Inject, Injectable, Param, Patch, Post, Req } from '@nestjs/common';
import { isModelId, MODEL_PRICES, type ModelGateway } from '@abos/ai-sdk';
import {
  AI_FEATURES,
  type AiFeature,
  aiFeature,
  creditsFor,
  type PlatformAiFeature,
  type PlatformAiOverview,
  updatePlatformAiFeatureRequest,
} from '@abos/contracts';
import { appendAudit, type Tx } from '@abos/database';
import { sql } from 'drizzle-orm';
import type { z } from 'zod';
import { AI_GATEWAY, DEFAULT_LANGUAGE_MODEL } from '../ai/runner.js';
import { AppError } from '../common/errors.js';
import type { AppRequest } from '../common/request.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { refreshSpeciesDocument } from '../knowledge/documents.js';
import type { SpeciesSnapshot } from '../knowledge/species.js';
import { PlatformScope } from './platform-scope.js';

/**
 * The control plane's AI page (ai-and-safety §2 rule 8): provider status, a switch and a model
 * per feature, usage across businesses this month, evaluation runs, and rebuilding the global
 * knowledge index from published species.
 */
@Injectable()
export class PlatformAiService {
  constructor(
    @Inject(PlatformScope) private readonly scope: PlatformScope,
    @Inject(AI_GATEWAY) private readonly gateway: ModelGateway,
  ) {}

  overview(req: AppRequest): Promise<PlatformAiOverview> {
    return this.scope.run(req, 'platform.ai.manage', async (tx) => {
      // Platform totals are by calendar month in UTC; each business is metered in its own time zone.
      const month = await tx.execute<{ start: string; requests: number; cost: string; failed: number }>(sql`
        select to_char(date_trunc('month', now() at time zone 'UTC'), 'YYYY-MM-DD') as start,
               count(*)::int as requests, coalesce(sum(cost_micros), 0) as cost,
               count(*) filter (where status <> 'succeeded')::int as failed
        from ai_requests
        where created_at >= date_trunc('month', now() at time zone 'UTC') at time zone 'UTC'`);
      const tenants = await tx.execute<{
        id: string;
        name: string;
        requests: number;
        cost: string;
        lim: string | null;
      }>(sql`
        select t.id, t.name, count(r.id)::int as requests, coalesce(sum(r.cost_micros), 0) as cost,
               app_tenant_limit(t.id, 'ai_credits') as lim
        from ai_requests r join tenants t on t.id = r.tenant_id
        where r.created_at >= app_ai_month_start(t.id)
        group by t.id, t.name
        order by sum(r.cost_micros) desc, t.name
        limit 50`);
      const stats = (
        await tx.execute<{
          global_documents: string;
          tenant_documents: string;
          chunks: string;
          embedded: string;
        }>(sql`select * from app_ai_index_stats()`)
      )[0]!;
      const m = month[0]!;
      return {
        providers: this.gateway.status,
        models: (Object.keys(MODEL_PRICES) as (keyof typeof MODEL_PRICES)[]).map((id) => {
          const p = MODEL_PRICES[id];
          return {
            id,
            label: p.label,
            kind: p.kind,
            vision: p.vision,
            inputUsdPerMTok: p.input,
            outputUsdPerMTok: p.output,
          };
        }),
        features: await this.features(tx),
        month: {
          start: m.start,
          requests: m.requests,
          credits: creditsFor(Number(m.cost)),
          costUsd: Math.round(Number(m.cost) / 10_000) / 100,
          failed: m.failed,
        },
        tenants: tenants.map((t) => ({
          tenantId: t.id,
          tenantName: t.name,
          requests: t.requests,
          credits: creditsFor(Number(t.cost)),
          creditLimit: t.lim === null ? null : Number(t.lim),
        })),
        index: {
          globalDocuments: Number(stats.global_documents),
          tenantDocuments: Number(stats.tenant_documents),
          chunks: Number(stats.chunks),
          embedded: Number(stats.embedded),
        },
      };
    });
  }

  updateFeature(
    req: AppRequest,
    feature: AiFeature,
    input: z.infer<typeof updatePlatformAiFeatureRequest>,
  ): Promise<PlatformAiFeature> {
    return this.scope.run(req, 'platform.ai.manage', async (tx, ctx) => {
      const def = AI_FEATURES[feature];
      if (input.model !== undefined && input.model !== null) {
        if (def.kind === 'embedding')
          throw new AppError('validation_failed', 'Embedding features use the configured embedding model.');
        if (!isModelId(input.model) || MODEL_PRICES[input.model].kind !== 'language')
          throw new AppError('validation_failed', 'Choose a priced language model.');
        if (def.kind === 'vision' && !MODEL_PRICES[input.model].vision)
          throw new AppError('validation_failed', 'This feature needs a model that takes images.');
      }
      if (def.kind === 'embedding' && input.effort)
        throw new AppError('validation_failed', 'Embedding features have no effort setting.');
      await tx.execute(sql`
        insert into ai_feature_settings (feature, enabled, model, effort, updated_by)
        values (${feature}, ${input.enabled ?? true}, ${input.model ?? null}, ${input.effort ?? null}, ${ctx.userId}::uuid)
        on conflict (feature) do update set
          enabled = ${input.enabled === undefined ? sql`ai_feature_settings.enabled` : sql`${input.enabled}`},
          model = ${input.model === undefined ? sql`ai_feature_settings.model` : sql`${input.model}`},
          effort = ${input.effort === undefined ? sql`ai_feature_settings.effort` : sql`${input.effort}`},
          updated_by = excluded.updated_by`);
      await appendAudit(tx, {
        tenantId: null,
        actorUserId: ctx.userId,
        action: 'platform.ai_feature_updated',
        entityType: 'ai_feature',
        entityId: null,
        metadata: { feature, ...input },
        ip: ctx.ip,
      });
      return (await this.features(tx)).find((f) => f.feature === feature)!;
    });
  }

  evaluations(req: AppRequest) {
    return this.scope.run(req, 'platform.ai.manage', async (tx) => {
      const rows = await tx.execute<{
        id: string;
        suite: string;
        feature: string;
        model: string | null;
        cases: number;
        passed: number;
        score: string;
        threshold: string;
        ok: boolean;
        git_ref: string | null;
        notes: string | null;
        created_at: string;
      }>(sql`select * from ai_evaluations order by created_at desc, id desc limit 100`);
      return {
        items: rows.map((r) => ({
          id: r.id,
          suite: r.suite,
          feature: r.feature,
          model: r.model,
          cases: r.cases,
          passed: r.passed,
          score: Number(r.score),
          threshold: Number(r.threshold),
          ok: r.ok,
          gitRef: r.git_ref,
          notes: r.notes,
          createdAt: new Date(r.created_at).toISOString(),
        })),
      };
    });
  }

  /** Rebuilds the global document of every published species from its latest version. */
  reindex(req: AppRequest) {
    return this.scope.run(req, 'platform.ai.manage', async (tx, ctx) => {
      const rows = await tx.execute<{ id: string; data: SpeciesSnapshot }>(sql`
        select s.id, v.data from species s
        join knowledge_versions v on v.entity_type = 'species' and v.entity_id = s.id and v.version = s.published_version
        where s.status in ('published', 'archived')
        order by s.id`);
      let chunks = 0;
      for (const r of rows) chunks += await refreshSpeciesDocument(tx, ctx.userId, r.id, r.data);
      await appendAudit(tx, {
        tenantId: null,
        actorUserId: ctx.userId,
        action: 'platform.knowledge_reindexed',
        entityType: 'knowledge_index',
        entityId: null,
        metadata: { species: rows.length, chunks },
        ip: ctx.ip,
      });
      return { species: rows.length, chunks };
    });
  }

  private async features(tx: Tx): Promise<PlatformAiFeature[]> {
    const rows = await tx.execute<{
      feature: string;
      enabled: boolean;
      model: string | null;
      effort: PlatformAiFeature['effort'];
      updated_at: string;
    }>(sql`select feature, enabled, model, effort, updated_at from ai_feature_settings`);
    const byKey = new Map(rows.map((r) => [r.feature, r]));
    return (Object.keys(AI_FEATURES) as AiFeature[]).map((k) => {
      const def = AI_FEATURES[k];
      const r = byKey.get(k);
      return {
        feature: k,
        name: def.name,
        description: def.description,
        kind: def.kind,
        entitlement: def.entitlement,
        enabled: r?.enabled ?? true,
        model: def.kind === 'embedding' ? null : (r?.model ?? DEFAULT_LANGUAGE_MODEL),
        effort: r?.effort ?? null,
        updatedAt: r ? new Date(r.updated_at).toISOString() : null,
      };
    });
  }
}

@Controller('platform/ai')
export class PlatformAiController {
  constructor(@Inject(PlatformAiService) private readonly svc: PlatformAiService) {}

  @Get()
  overview(@Req() req: AppRequest) {
    return this.svc.overview(req);
  }

  @Patch('features/:feature')
  updateFeature(
    @Param('feature', new ZodPipe(aiFeature)) feature: AiFeature,
    @Body(new ZodPipe(updatePlatformAiFeatureRequest)) body: z.infer<typeof updatePlatformAiFeatureRequest>,
    @Req() req: AppRequest,
  ) {
    return this.svc.updateFeature(req, feature, body);
  }

  @Get('evaluations')
  evaluations(@Req() req: AppRequest) {
    return this.svc.evaluations(req);
  }

  @Post('knowledge/reindex')
  @HttpCode(200)
  reindex(@Req() req: AppRequest) {
    return this.svc.reindex(req);
  }
}
