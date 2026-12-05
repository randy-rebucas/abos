import { z } from 'zod';
import { costMicros, EMBEDDING_DIMENSIONS, isModelId, MODEL_PRICES } from './prices.js';
import { AiError, type EmbeddingInputType, type EmbeddingProvider, type EmbeddingResult } from './types.js';

export interface VoyageOptions {
  apiKey: string;
  model?: string;
  fetch?: typeof fetch;
  baseURL?: string;
  timeoutMs?: number;
}

const response = z.object({
  data: z.array(z.object({ embedding: z.array(z.number()), index: z.number().int() })),
  model: z.string(),
  usage: z.object({ total_tokens: z.number().int() }),
});

/** The most texts Voyage takes in one request. */
export const VOYAGE_MAX_BATCH = 128;

/**
 * Voyage AI embeddings (D-7; Anthropic has no embedding model of its own). Plain HTTPS: Voyage's
 * REST API is small, and its answer is validated with Zod like any other provider output.
 */
export class VoyageProvider implements EmbeddingProvider {
  readonly provider = 'voyage';
  readonly model: string;
  private readonly fetchFn: typeof fetch;
  private readonly baseURL: string;
  private readonly timeoutMs: number;

  constructor(private readonly options: VoyageOptions) {
    const model = options.model ?? 'voyage-3.5';
    if (!isModelId(model) || MODEL_PRICES[model].provider !== 'voyage') {
      throw new Error(`Unknown Voyage model ${model}`);
    }
    this.model = model;
    this.fetchFn = options.fetch ?? fetch;
    this.baseURL = options.baseURL ?? 'https://api.voyageai.com/v1';
    this.timeoutMs = options.timeoutMs ?? 30_000;
  }

  async embed(texts: string[], inputType: EmbeddingInputType): Promise<EmbeddingResult> {
    if (texts.length === 0) {
      return {
        vectors: [],
        usage: {
          model: this.model,
          images: 0,
          inputTokens: 0,
          outputTokens: 0,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          costMicros: 0,
        },
      };
    }
    if (texts.length > VOYAGE_MAX_BATCH) throw new Error(`At most ${VOYAGE_MAX_BATCH} texts per call`);
    let res: Response;
    try {
      res = await this.fetchFn(`${this.baseURL}/embeddings`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${this.options.apiKey}` },
        body: JSON.stringify({
          input: texts,
          model: this.model,
          input_type: inputType,
          output_dimension: EMBEDDING_DIMENSIONS,
          truncation: true,
        }),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (e) {
      throw new AiError(
        'ai_provider_error',
        `Voyage request failed: ${e instanceof Error ? e.message : String(e)}`,
      );
    }
    if (!res.ok) {
      throw new AiError('ai_provider_error', `Voyage API error ${res.status}`);
    }
    const parsed = response.safeParse(await res.json().catch(() => null));
    if (!parsed.success) throw new AiError('ai_output_invalid', 'Voyage returned an unexpected answer.');
    const tokens = parsed.data.usage.total_tokens;
    const usage = {
      model: this.model,
      images: 0,
      inputTokens: tokens,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      costMicros: costMicros(this.model, {
        inputTokens: tokens,
        outputTokens: 0,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
      }),
    };
    const vectors: number[][] = new Array(texts.length);
    for (const d of parsed.data.data) vectors[d.index] = d.embedding;
    if (vectors.some((v) => !v || v.length !== EMBEDDING_DIMENSIONS)) {
      throw new AiError('ai_output_invalid', 'Voyage returned embeddings of the wrong size.', usage);
    }
    return { vectors, usage };
  }
}
