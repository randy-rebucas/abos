/**
 * Provider prices, in US dollars per million tokens, and the AI credit (ADR-032). Costs are kept as
 * integer micro-dollars (1 USD = 1,000,000), never floating-point money (ADR-007). A model missing
 * here cannot be used: the gateway refuses it rather than guess its cost.
 *
 * Prices as of 2026-12. Check them against the providers' price pages when a model is added.
 */
export interface ModelPrice {
  provider: 'anthropic' | 'voyage';
  kind: 'language' | 'embedding';
  label: string;
  /** USD per million input tokens. */
  input: number;
  /** USD per million output tokens (0 for embeddings). */
  output: number;
  /** USD per million cache-read input tokens. */
  cacheRead: number;
  /** USD per million cache-write input tokens (5-minute cache). */
  cacheWrite: number;
  /** Takes images (vision). */
  vision: boolean;
}

export const MODEL_PRICES = {
  'claude-opus-5-5': {
    provider: 'anthropic',
    kind: 'language',
    label: 'Claude Opus 5.5',
    input: 4,
    output: 20,
    cacheRead: 0.2,
    cacheWrite: 5,
    vision: true,
  },
  'claude-sonnet-5-5': {
    provider: 'anthropic',
    kind: 'language',
    label: 'Claude Sonnet 5.5',
    input: 2,
    output: 10,
    cacheRead: 0.1,
    cacheWrite: 2.5,
    vision: true,
  },
  'claude-haiku-5-5': {
    provider: 'anthropic',
    kind: 'language',
    label: 'Claude Haiku 5.5',
    input: 0.1,
    output: 0.5,
    cacheRead: 0.01,
    cacheWrite: 0.125,
    vision: true,
  },
  'voyage-3.5': {
    provider: 'voyage',
    kind: 'embedding',
    label: 'Voyage 3.5',
    input: 0.06,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    vision: false,
  },
  'voyage-3.5-lite': {
    provider: 'voyage',
    kind: 'embedding',
    label: 'Voyage 3.5 lite',
    input: 0.02,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    vision: false,
  },
} as const satisfies Record<string, ModelPrice>;

export type ModelId = keyof typeof MODEL_PRICES;
export const LANGUAGE_MODELS = (Object.keys(MODEL_PRICES) as ModelId[]).filter(
  (m) => MODEL_PRICES[m].kind === 'language',
);
export const EMBEDDING_MODELS = (Object.keys(MODEL_PRICES) as ModelId[]).filter(
  (m) => MODEL_PRICES[m].kind === 'embedding',
);

export function isModelId(m: string): m is ModelId {
  return Object.hasOwn(MODEL_PRICES, m);
}

/** Embeddings are stored in a vector(1024) column; every embedding model must produce this size. */
export const EMBEDDING_DIMENSIONS = 1024;

export interface TokenCounts {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
}

/** Cost in micro-dollars, rounded up so a request is never free by rounding. */
export function costMicros(model: string, t: TokenCounts): number {
  if (!isModelId(model)) throw new Error(`No price for model ${model}`);
  const p: ModelPrice = MODEL_PRICES[model];
  // price is USD per 1e6 tokens, so micro-dollars per token equals the price itself.
  const micros =
    t.inputTokens * p.input +
    t.outputTokens * p.output +
    t.cacheReadTokens * p.cacheRead +
    t.cacheWriteTokens * p.cacheWrite;
  return Math.ceil(micros - 1e-9);
}
