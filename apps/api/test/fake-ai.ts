import { createHash } from 'node:crypto';
import {
  AiError,
  costMicros,
  EMBEDDING_DIMENSIONS,
  type EmbeddingInputType,
  type EmbeddingProvider,
  type EmbeddingResult,
  type LanguageProvider,
  ModelGateway,
  type StructuredRequest,
  type StructuredResult,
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

/**
 * A stand-in for Claude, for tests only: it answers with the next scripted output, which the
 * caller's schema validates exactly as the real adapter does; a scripted function answers from the
 * request. An AiError in the script is thrown
 * (with usage, as a billed failure). Usage is priced like the model asked for.
 */
export class FakeLanguage implements LanguageProvider {
  readonly provider = 'anthropic';
  calls: StructuredRequest<unknown>[] = [];
  script: (unknown | AiError)[] = [];

  next(...outputs: (unknown | AiError)[]) {
    this.script.push(...outputs);
  }

  async generate<T>(req: StructuredRequest<T>): Promise<StructuredResult<T>> {
    this.calls.push(req as StructuredRequest<unknown>);
    const images = req.content.filter((c) => c.type === 'image').length;
    const tokens = {
      inputTokens: 1200 + images * 1600,
      outputTokens: 400,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
    };
    const usage = { model: req.model, images, ...tokens, costMicros: costMicros(req.model, tokens) };
    if (this.script.length === 0) throw new Error('FakeLanguage: no scripted answer left');
    const next = this.script.shift();
    // A function answers from the request (for example, choosing source ids from the prompt).
    const out = typeof next === 'function' ? (next as (r: StructuredRequest<T>) => unknown)(req) : next;
    if (out instanceof AiError) throw new AiError(out.code, out.message, usage);
    const parsed = req.schema.safeParse(out);
    if (!parsed.success)
      throw new AiError('ai_output_invalid', 'The answer did not match the expected schema.', usage);
    return { output: parsed.data, usage };
  }
}

export function fakeGateway(embeddings = new FakeEmbeddings(), language: FakeLanguage | null = null) {
  return { gateway: new ModelGateway({ embeddings, language }), embeddings, language };
}
