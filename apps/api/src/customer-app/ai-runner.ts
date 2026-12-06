import { Inject, Injectable } from '@nestjs/common';
import { AiError, isModelId, type ModelGateway, MODEL_PRICES, type Usage } from '@abos/ai-sdk';
import {
  AI_FEATURES,
  type AiRequestStatus,
  CREDIT_MICROS,
  type CustomerAiFeature,
  type ErrorCode,
  type ShopAiAccess,
} from '@abos/contracts';
import type { Tx } from '@abos/database';
import { sql } from 'drizzle-orm';
import { AI_GATEWAY, DEFAULT_LANGUAGE_MODEL, featureConfig } from '../ai/runner.js';
import { AppError } from '../common/errors.js';
import type { AppRequest } from '../common/request.js';
import { type CustomerCtx, CustomerScope } from './common.js';

/** What a customer's AI call may run with, and which shop pays. */
export interface CustomerClearance {
  feature: CustomerAiFeature;
  linkId: string;
  shop: { id: string; name: string };
  model: string;
  effort: 'low' | 'medium' | 'high' | 'xhigh' | 'max' | null;
}

type AccessRow = {
  tenant_id: string | null;
  shop_name: string | null;
  reason: string | null;
  cap_credits: number | null;
  used_micros: string;
};

/** The shop's switch, plan, credits and the customer's cap (app_customer_ai_access) for one link. */
export async function aiAccessIn(
  tx: Tx,
  linkId: string,
  entitlement: string | null,
): Promise<AccessRow & { used: number }> {
  const rows = await tx.execute<AccessRow>(sql`
    select tenant_id, shop_name, reason, cap_credits, used_micros
    from app_customer_ai_access(${linkId}::uuid, ${entitlement})`);
  const r = rows[0]!;
  return { ...r, used: Number(r.used_micros) };
}

/** For the app's shop list: whether AI is open to the customer at this shop, before any feature. */
export async function shopAiAccess(tx: Tx, linkId: string): Promise<ShopAiAccess> {
  const a = await aiAccessIn(tx, linkId, null);
  return {
    available: a.reason === null,
    reason: a.reason,
    capCredits: a.cap_credits,
    usedCredits: Math.round(a.used / (CREDIT_MICROS / 100)) / 100,
  };
}

/**
 * Runs a customer's AI feature on a linked shop's credits (Milestone 10b, ADR-037), with the same
 * shape as AiRunner: check in one short transaction, call the model outside any transaction, then
 * log the call in the shop's request log (channel customer_app) and finish in another. The shop
 * sees the cost and the feature, never the question, the photos or the answer.
 */
@Injectable()
export class CustomerAiRunner {
  constructor(
    @Inject(CustomerScope) private readonly scope: CustomerScope,
    @Inject(AI_GATEWAY) readonly gateway: ModelGateway,
  ) {}

  async clearIn(tx: Tx, linkId: string, feature: CustomerAiFeature): Promise<CustomerClearance> {
    const def = AI_FEATURES[feature];
    if (!this.gateway.language) throw new AppError('provider_not_configured');
    const cfg = await featureConfig(tx, feature);
    if (!cfg.enabled) throw new AppError('ai_disabled', 'This AI feature is switched off for now.');
    const a = await aiAccessIn(tx, linkId, def.entitlement);
    if (a.reason !== null) {
      if (a.reason === 'link_not_active') throw new AppError('link_not_active');
      if (a.reason === 'feature_not_in_plan')
        throw new AppError('feature_not_in_plan', 'This shop’s plan does not include this AI feature.');
      throw new AppError(a.reason as ErrorCode);
    }
    let model = cfg.model && isModelId(cfg.model) ? cfg.model : DEFAULT_LANGUAGE_MODEL;
    if (MODEL_PRICES[model as keyof typeof MODEL_PRICES]?.kind !== 'language') model = DEFAULT_LANGUAGE_MODEL;
    return {
      feature,
      linkId,
      shop: { id: a.tenant_id!, name: a.shop_name! },
      model,
      effort: cfg.effort,
    };
  }

  private async recordIn(
    tx: Tx,
    linkId: string,
    r: {
      feature: CustomerAiFeature;
      provider: string;
      model: string;
      status: AiRequestStatus;
      usage: Usage | null;
      latencyMs: number;
      errorCode: string | null;
      promptVersion: string | null;
      subjectType: string | null;
    },
  ): Promise<string> {
    const u = r.usage;
    const rows = await tx.execute<{ id: string }>(sql`
      select app_customer_ai_record(${linkId}::uuid, ${JSON.stringify({
        feature: r.feature,
        provider: r.provider,
        model: u?.model ?? r.model,
        status: r.status,
        inputTokens: u?.inputTokens ?? 0,
        outputTokens: u?.outputTokens ?? 0,
        cacheReadTokens: u?.cacheReadTokens ?? 0,
        cacheWriteTokens: u?.cacheWriteTokens ?? 0,
        images: u?.images ?? 0,
        costMicros: u?.costMicros ?? 0,
        latencyMs: Math.max(0, Math.round(r.latencyMs)),
        errorCode: r.errorCode,
        promptVersion: r.promptVersion,
        subjectType: r.subjectType,
      })}::jsonb) as id`);
    return rows[0]!.id;
  }

  async run<P, C, R>(
    req: AppRequest,
    linkId: string,
    feature: CustomerAiFeature,
    steps: {
      prepare: (tx: Tx, ctx: CustomerCtx, clearance: CustomerClearance) => Promise<P>;
      call: (input: P, clearance: CustomerClearance) => Promise<{ value: C; usage: Usage }>;
      finish: (
        tx: Tx,
        ctx: CustomerCtx,
        value: C,
        meta: { requestId: string; model: string; clearance: CustomerClearance },
        input: P,
      ) => Promise<R>;
      provider: string;
      promptVersion: string;
      subjectType: string;
    },
  ): Promise<R> {
    const { input, clearance } = await this.scope.run(
      req,
      async (tx, ctx) => {
        const clearance = await this.clearIn(tx, linkId, feature);
        return { input: await steps.prepare(tx, ctx, clearance), clearance };
      },
      { verified: true },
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
    const base = {
      feature,
      provider: steps.provider,
      model: clearance.model,
      latencyMs: performance.now() - started,
      promptVersion: steps.promptVersion,
      subjectType: steps.subjectType,
    };
    if (failure) {
      const status: AiRequestStatus =
        failure.code === 'ai_refused'
          ? 'refused'
          : failure.code === 'ai_output_invalid'
            ? 'invalid_output'
            : 'failed';
      await this.scope.run(req, (tx) =>
        this.recordIn(tx, linkId, { ...base, usage: failure.usage, status, errorCode: failure.code }),
      );
      throw new AppError(failure.code);
    }
    const done = result!;
    return this.scope.run(req, async (tx, ctx) => {
      const requestId = await this.recordIn(tx, linkId, {
        ...base,
        usage: done.usage,
        status: 'succeeded',
        errorCode: null,
      });
      return steps.finish(tx, ctx, done.value, { requestId, model: done.usage.model, clearance }, input);
    });
  }
}
