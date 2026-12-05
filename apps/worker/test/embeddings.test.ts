import { randomUUID } from 'node:crypto';
import {
  AiError,
  EMBEDDING_DIMENSIONS,
  type EmbeddingInputType,
  type EmbeddingProvider,
  ModelGateway,
} from '@abos/ai-sdk';
import { createDatabase, type DatabaseHandle } from '@abos/database';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { embedOnce } from '../src/embeddings.js';

/** Test stand-in for Voyage: one fixed unit vector per text; usage priced like voyage-3.5. */
class FakeEmbeddings implements EmbeddingProvider {
  readonly provider = 'voyage';
  constructor(readonly model = 'voyage-3.5') {}
  calls: { n: number; inputType: EmbeddingInputType }[] = [];
  fail = false;
  async embed(texts: string[], inputType: EmbeddingInputType) {
    this.calls.push({ n: texts.length, inputType });
    const usage = {
      model: this.model,
      images: 0,
      inputTokens: texts.length * 100,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      costMicros: texts.length * 6,
    };
    if (this.fail) throw new AiError('ai_provider_error', 'Fake provider failure.', usage);
    const v = new Array<number>(EMBEDDING_DIMENSIONS).fill(0);
    v[0] = 1;
    return { vectors: texts.map(() => v), usage };
  }
}

let app: DatabaseHandle;
let owner: DatabaseHandle;

beforeAll(() => {
  app = createDatabase(process.env.TEST_DATABASE_URL!, { max: 2 });
  owner = createDatabase(process.env.TEST_DATABASE_OWNER_URL!, { max: 2 });
});
afterAll(async () => {
  await app.close();
  await owner.close();
});

/** A global (species) document with `n` chunks, as publishing a species writes it. */
async function globalDocument(n: number): Promise<string> {
  const doc = await owner.db.execute<{ id: string }>(sql`
    insert into knowledge_documents (tenant_id, source_type, source_id, title, body)
    values (null, 'species', ${randomUUID()}, 'Test species', 'Body') returning id`);
  const id = doc[0]!.id;
  for (let i = 0; i < n; i++) {
    await owner.db.execute(sql`
      insert into knowledge_chunks (tenant_id, document_id, document_version, seq, content)
      values (null, ${id}, 1, ${i}, ${`Chunk ${i} about water quality`})`);
  }
  return id;
}

async function embedded(doc: string) {
  const rows = await owner.db.execute<{ model: string | null }>(
    sql`select embedding_model as model from knowledge_chunks where document_id = ${doc} order by seq`,
  );
  return rows.map((r) => r.model);
}

describe('knowledge embedder', () => {
  beforeEach(async () => {
    // Earlier tests' chunks are done; start each test from an empty queue.
    while ((await embedOnce(app.db, new ModelGateway({ embeddings: new FakeEmbeddings() }))) > 0);
    await owner.db.execute(sql`delete from ai_feature_settings where feature = 'knowledge_indexing'`);
  });

  it('does nothing without a provider', async () => {
    const doc = await globalDocument(1);
    expect(await embedOnce(app.db, new ModelGateway({}))).toBe(0);
    expect(await embedded(doc)).toEqual([null]);
  });

  it('embeds pending chunks as documents and logs the cost as platform usage', async () => {
    const doc = await globalDocument(3);
    const fake = new FakeEmbeddings();
    expect(await embedOnce(app.db, new ModelGateway({ embeddings: fake }))).toBe(3);
    expect(fake.calls).toEqual([{ n: 3, inputType: 'document' }]);
    expect(await embedded(doc)).toEqual(['voyage-3.5', 'voyage-3.5', 'voyage-3.5']);
    const log = await owner.db.execute<{
      tenant_id: string | null;
      status: string;
      cost_micros: string;
      subject_id: string;
    }>(sql`select tenant_id, status, cost_micros, subject_id from ai_requests where subject_id = ${doc}`);
    expect(log).toEqual([{ tenant_id: null, status: 'succeeded', cost_micros: '18', subject_id: doc }]);
    expect(await embedOnce(app.db, new ModelGateway({ embeddings: fake }))).toBe(0);
  });

  it('re-embeds when the embedding model changes', async () => {
    const doc = await globalDocument(1);
    await embedOnce(app.db, new ModelGateway({ embeddings: new FakeEmbeddings() }));
    expect(
      await embedOnce(app.db, new ModelGateway({ embeddings: new FakeEmbeddings('voyage-3.5-lite') })),
    ).toBeGreaterThanOrEqual(1);
    expect(await embedded(doc)).toEqual(['voyage-3.5-lite']);
  });

  it('logs a failed call with its cost and leaves the chunks pending', async () => {
    const doc = await globalDocument(2);
    const fake = new FakeEmbeddings();
    fake.fail = true;
    await expect(embedOnce(app.db, new ModelGateway({ embeddings: fake }))).rejects.toMatchObject({
      code: 'ai_provider_error',
    });
    expect(await embedded(doc)).toEqual([null, null]);
    const log = await owner.db.execute<{ status: string; error_code: string }>(
      sql`select status, error_code from ai_requests where subject_id = ${doc}`,
    );
    expect(log).toEqual([{ status: 'failed', error_code: 'ai_provider_error' }]);
  });

  it('stops while the platform has indexing switched off', async () => {
    const doc = await globalDocument(1);
    await owner.db.execute(
      sql`insert into ai_feature_settings (feature, enabled) values ('knowledge_indexing', false)`,
    );
    expect(await embedOnce(app.db, new ModelGateway({ embeddings: new FakeEmbeddings() }))).toBe(0);
    expect(await embedded(doc)).toEqual([null]);
  });
});
