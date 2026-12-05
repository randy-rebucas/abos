import { Inject, Injectable } from '@nestjs/common';
import { AiError, type ModelGateway, MODEL_PRICES, isModelId, type Usage } from '@abos/ai-sdk';
import {
  AI_FEATURES,
  type AiFeature,
  type AiRequestStatus,
  CREDIT_MICROS,
  type Feature,
  type Permission,
} from '@abos/contracts';
import type { Tx } from '@abos/database';
import { sql } from 'drizzle-orm';
import { AppError } from '../common/errors.js';
import type { AppRequest } from '../common/request.js';
import { type TenantCtx, TenantScope } from '../common/tenant-scope.js';

/** Dependency-injection token for the model gateway (packages/ai-sdk). */
export const AI_GATEWAY = Symbol('AI_GATEWAY');

/** The default language model (D-7); the control plane may choose another per feature. */
export const DEFAULT_LANGUAGE_MODEL = 'claude-opus-5-5';

export interface FeatureConfig {
  enabled: boolean;
  model: string | null;
  effort: 'low' | 'medium' | 'high' | 'xhigh' | 'max' | null;
}

/** Platform settings for a feature (no row: on, default model). */
export async function featureConfig(tx: Tx, feature: string): Promise<FeatureConfig> {
  const rows = await tx.execute<{ enabled: boolean; model: string | null; effort: FeatureConfig['effort'] }>(
    sql`select enabled, model, effort from ai_feature_settings where feature = ${feature}`,
  );
  return rows[0] ?? { enabled: true, model: null, effort: null };
}

/** The tenant's own switch (no row: on). */
export async function tenantAiEnabled(tx: Tx, tenantId: string): Promise<boolean> {
  const rows = await tx.execute<{ enabled: boolean }>(
    sql`select enabled from ai_settings where tenant_id = ${tenantId}::uuid`,
  );
  return rows[0]?.enabled ?? true;
}

export interface Allowance {
  /** Micro-dollars spent this month. */
  spentMicros: number;
  /** Null: unlimited. */
  limitCredits: number | null;
}

export async function allowance(tx: Tx, tenantId: string): Promise<Allowance> {
  const rows = await tx.execute<{ spent: string; lim: string | null }>(sql`
    select app_ai_spent(${tenantId}::uuid) as spent, app_tenant_limit(${tenantId}::uuid, 'ai_credits') as lim`);
  const r = rows[0]!;
  return { spentMicros: Number(r.spent), limitCredits: r.lim === null ? null : Number(r.lim) };
}

export function hasCredits(a: Allowance): boolean {
  return a.limitCredits === null || a.spentMicros < a.limitCredits * CREDIT_MICROS;
}

/** What a feature may run with, once every switch, the plan and the credits allow it. */
export interface Clearance {
  feature: AiFeature;
  /** The language model to use; null for embedding features (the gateway's model). */
  model: string | null;
  effort: FeatureConfig['effort'];
}

export interface RecordInput {
  feature: AiFeature;
  provider: string;
  usage: Usage | null;
  model: string;
  status: AiRequestStatus;
  latencyMs: number;
  errorCode?: string | null;
  promptVersion?: string | null;
  subjectType?: string | null;
  subjectId?: string | null;
}

/**
 * Runs tenant AI features under the rules in ai-and-safety §2: the tenant's switch, the platform
 * switch, the plan feature and the month's credits are checked before a model is called, and
 * every call, failed or not, is written to the insert-only request log with what it cost.
 *
 * A model call can take seconds, so it never runs inside a database transaction: `clear` checks in
 * one short transaction, the call runs outside, and `record` logs it in another. Requests that
 * start under the cap may finish over it (a soft cap by at most the requests in flight).
 */
@Injectable()
export class AiRunner {
  constructor(
    @Inject(TenantScope) private readonly scope: TenantScope,
    @Inject(AI_GATEWAY) readonly gateway: ModelGateway,
  ) {}

  /** Checks inside a tenant transaction; throws the reason a feature cannot run. */
  async clearIn(tx: Tx, ctx: TenantCtx, feature: AiFeature): Promise<Clearance> {
    const def = AI_FEATURES[feature];
    if (def.kind === 'embedding' ? !this.gateway.embeddings : !this.gateway.language) {
      throw new AppError('provider_not_configured');
    }
    const cfg = await featureConfig(tx, feature);
    if (!cfg.enabled) throw new AppError('ai_disabled', 'This AI feature is switched off for now.');
    if (!(await tenantAiEnabled(tx, ctx.tenantId)))
      throw new AppError('ai_disabled', 'AI is switched off for this business.');
    if (def.entitlement) {
      const rows = await tx.execute<{ ok: boolean }>(sql`select app_has_feature(${def.entitlement}) as ok`);
      if (!rows[0]?.ok) throw new AppError('feature_not_in_plan', undefined, { feature: def.entitlement });
    }
    if (!hasCredits(await allowance(tx, ctx.tenantId))) throw new AppError('ai_credits_exhausted');
    let model: string | null = null;
    if (def.kind !== 'embedding') {
      model = cfg.model && isModelId(cfg.model) ? cfg.model : DEFAULT_LANGUAGE_MODEL;
      if (MODEL_PRICES[model as keyof typeof MODEL_PRICES]?.kind !== 'language')
        model = DEFAULT_LANGUAGE_MODEL;
    }
    return { feature, model, effort: cfg.effort };
  }

  /** Writes one row to the AI request log, in the caller's tenant transaction. */
  async recordIn(tx: Tx, ctx: TenantCtx, r: RecordInput): Promise<string> {
    const u = r.usage;
    const rows = await tx.execute<{ id: string }>(sql`
      insert into ai_requests (tenant_id, user_id, feature, provider, model, status, input_tokens, output_tokens,
        cache_read_tokens, cache_write_tokens, images, cost_micros, latency_ms, error_code, prompt_version,
        subject_type, subject_id)
      values (${ctx.tenantId}::uuid, ${ctx.userId}::uuid, ${r.feature}, ${r.provider}, ${u?.model ?? r.model},
        ${r.status}, ${u?.inputTokens ?? 0}, ${u?.outputTokens ?? 0}, ${u?.cacheReadTokens ?? 0},
        ${u?.cacheWriteTokens ?? 0}, ${u?.images ?? 0}, ${u?.costMicros ?? 0}, ${Math.max(0, Math.round(r.latencyMs))},
        ${r.errorCode ?? null}, ${r.promptVersion ?? null}, ${r.subjectType ?? null}, ${r.subjectId ?? null}::uuid)
      returning id`);
    return rows[0]!.id;
  }

  /**
   * The whole flow for a route: check (with the route's permission), call the model outside any
   * transaction, then log and finish in a new transaction. A failed call is logged, with any tokens
   * it was billed for, before its error reaches the client.
   */
  async run<P, C, R>(
    req: AppRequest,
    permission: Permission | readonly Permission[] | null,
    feature: AiFeature,
    steps: {
      /** Reads what the call needs, inside the checking transaction. */
      prepare: (tx: Tx, ctx: TenantCtx, clearance: Clearance) => Promise<P>;
      call: (input: P, clearance: Clearance) => Promise<{ value: C; usage: Usage }>;
      /** Runs after the request is logged, in the same transaction, with the log id. */
      finish: (tx: Tx, ctx: TenantCtx, value: C, requestId: string, input: P) => Promise<R>;
      provider: string;
      promptVersion?: string;
      subject?: (input: P) => { type: string; id: string | null };
      /** The plan feature the route belongs to (TenantScope option). */
      planFeature?: Feature;
    },
  ): Promise<R> {
    const options = steps.planFeature ? { feature: steps.planFeature } : {};
    const { input, clearance } = await this.scope.run(
      req,
      permission,
      async (tx, ctx) => {
        if (ctx.access === 'support') throw new AppError('support_read_only');
        const clearance = await this.clearIn(tx, ctx, feature);
        return { input: await steps.prepare(tx, ctx, clearance), clearance };
      },
      options,
    );
    const started = performance.now();
    let result: { value: C; usage: Usage } | null = null;
    let failure: AiError | null = null;
    try {
      result = await steps.call(input, clearance);
    } catch (e) {
      if (!(e instanceof AiError)) throw e;
      failure = e;
    }
    const latencyMs = performance.now() - started;
    const subject = steps.subject?.(input) ?? null;
    const base = {
      feature,
      provider: steps.provider,
      model: clearance.model ?? this.gateway.embeddings?.model ?? 'unknown',
      latencyMs,
      promptVersion: steps.promptVersion ?? null,
      subjectType: subject?.type ?? null,
      subjectId: subject?.id ?? null,
    };
    if (failure) {
      const status: AiRequestStatus =
        failure.code === 'ai_refused'
          ? 'refused'
          : failure.code === 'ai_output_invalid'
            ? 'invalid_output'
            : 'failed';
      await this.scope.run(req, permission, (tx, ctx) =>
        this.recordIn(tx, ctx, { ...base, usage: failure.usage, status, errorCode: failure.code }),
      );
      throw new AppError(failure.code);
    }
    const done = result!;
    return this.scope.run(
      req,
      permission,
      async (tx, ctx) => {
        const id = await this.recordIn(tx, ctx, { ...base, usage: done.usage, status: 'succeeded' });
        return steps.finish(tx, ctx, done.value, id, input);
      },
      options,
    );
  }
}
