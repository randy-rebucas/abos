import { AiError, type ModelGateway } from '@abos/ai-sdk';
import type { Database } from '@abos/database';
import { sql } from 'drizzle-orm';

/** Chunks embedded per round. */
const BATCH = 64;

/**
 * Embeds knowledge chunks that have no embedding for the current model (Milestone 8a). The
 * database picks the chunks (app_ai_pending_chunks skips archived documents, the indexing switch,
 * and businesses with AI off or no credits left), stores each vector, and logs every provider call
 * with its cost against the business it was for (global knowledge is platform cost).
 *
 * Returns the number of chunks embedded; 0 means nothing to do (or no provider).
 */
export async function embedOnce(db: Database, gateway: ModelGateway): Promise<number> {
  const provider = gateway.embeddings;
  if (!provider) return 0;
  const rows = await db.execute<{
    id: string;
    tenant_id: string | null;
    document_id: string;
    content: string;
  }>(sql`select * from app_ai_pending_chunks(${provider.model}, ${BATCH})`);
  if (rows.length === 0) return 0;

  // One call per business, so each call's cost is charged to one business.
  type Pending = (typeof rows)[number];
  const groups = new Map<string, Pending[]>();
  for (const r of rows) {
    const k = r.tenant_id ?? '';
    groups.set(k, [...(groups.get(k) ?? []), r]);
  }
  let done = 0;
  for (const [tenant, chunks] of groups) {
    const started = performance.now();
    try {
      const res = await gateway.embed(
        chunks.map((c) => c.content),
        'document',
      );
      for (const [i, c] of chunks.entries()) {
        await db.execute(
          sql`select app_ai_store_embedding(${c.id}::uuid, ${provider.model}, ${`[${res.vectors[i]!.join(',')}]`}::vector)`,
        );
      }
      await record(
        db,
        tenant,
        provider.model,
        'succeeded',
        res.usage,
        performance.now() - started,
        null,
        chunks,
      );
      done += chunks.length;
    } catch (e) {
      if (!(e instanceof AiError)) throw e;
      await record(
        db,
        tenant,
        provider.model,
        'failed',
        e.usage,
        performance.now() - started,
        e.code,
        chunks,
      );
      throw e;
    }
  }
  return done;
}

async function record(
  db: Database,
  tenant: string,
  model: string,
  status: 'succeeded' | 'failed',
  usage: { inputTokens: number; costMicros: number } | null,
  latencyMs: number,
  errorCode: string | null,
  chunks: { document_id: string }[],
) {
  const docs = [...new Set(chunks.map((c) => c.document_id))];
  await db.execute(
    sql`select app_ai_record_usage(${JSON.stringify({
      tenantId: tenant || null,
      feature: 'knowledge_indexing',
      provider: 'voyage',
      model,
      status,
      inputTokens: usage?.inputTokens ?? 0,
      costMicros: usage?.costMicros ?? 0,
      latencyMs: Math.round(latencyMs),
      errorCode,
      subjectType: 'knowledge_document',
      subjectId: docs.length === 1 ? docs[0] : null,
    })}::jsonb)`,
  );
}
