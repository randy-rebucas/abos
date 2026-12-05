import { createHash } from 'node:crypto';
import {
  AiError,
  costMicros,
  EMBEDDING_DIMENSIONS,
  type EmbeddingInputType,
  type EmbeddingProvider,
  type EmbeddingResult,
  ModelGateway,
} from '@abos/ai-sdk';

/**
 * A deterministic stand-in for the embedding provider, for tests only: a hashed bag of words,
 * normalised, so texts that share words point the same way. Usage is priced like voyage-3.5.
 */
export class FakeEmbeddings implements EmbeddingProvider {
  readonly provider = 'voyage';
  readonly model = 'voyage-3.5';
  calls: { texts: string[]; inputType: EmbeddingInputType }[] = [];
  failNext = false;

  async embed(texts: string[], inputType: EmbeddingInputType): Promise<EmbeddingResult> {
    this.calls.push({ texts, inputType });
    const inputTokens = texts.reduce((n, t) => n + Math.ceil(t.length / 4), 0);
    const usage = {
      model: this.model,
      images: 0,
      inputTokens,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      costMicros: costMicros(this.model, {
        inputTokens,
        outputTokens: 0,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
      }),
    };
    if (this.failNext) {
      this.failNext = false;
      throw new AiError('ai_provider_error', 'Fake provider failure.', usage);
    }
    return { vectors: texts.map(vectorFor), usage };
  }
}

export function vectorFor(text: string): number[] {
  const v = new Array<number>(EMBEDDING_DIMENSIONS).fill(0);
  for (const w of text.toLowerCase().match(/[a-z]{3,}/g) ?? []) {
    const h = createHash('sha256').update(w).digest();
    v[h.readUInt16BE(0) % EMBEDDING_DIMENSIONS]! += 1;
  }
  const norm = Math.hypot(...v) || 1;
  return v.map((x) => x / norm);
}

export function fakeGateway(embeddings = new FakeEmbeddings()) {
  return { gateway: new ModelGateway({ embeddings }), embeddings };
}
