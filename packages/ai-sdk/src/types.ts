import type { z } from 'zod';
import type { TokenCounts } from './prices.js';

export type Effort = 'low' | 'medium' | 'high' | 'xhigh' | 'max';

export const IMAGE_MEDIA_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'] as const;
export type ImageMediaType = (typeof IMAGE_MEDIA_TYPES)[number];

/** Images are passed as bytes; callers re-encode photos without metadata first (ai-and-safety §3). */
export type ContentPart =
  { type: 'text'; text: string } | { type: 'image'; mediaType: ImageMediaType; data: Buffer };

export interface StructuredRequest<T> {
  model: string;
  /** Stable instructions; the gateway marks them for prompt caching. */
  system: string;
  content: ContentPart[];
  /** The output is parsed and validated with this schema; anything else is a failed request. */
  schema: z.ZodType<T>;
  maxTokens?: number;
  effort?: Effort;
  /** Milliseconds; default 60 seconds. */
  timeoutMs?: number;
}

/** What a call used, for the AI request log and credits. */
export interface Usage extends TokenCounts {
  /** The model that served the request (a refusal fallback can differ from the one asked for). */
  model: string;
  images: number;
  costMicros: number;
}

export interface StructuredResult<T> {
  output: T;
  usage: Usage;
}

export interface LanguageProvider {
  readonly provider: string;
  generate<T>(req: StructuredRequest<T>): Promise<StructuredResult<T>>;
}

export type EmbeddingInputType = 'document' | 'query';

export interface EmbeddingResult {
  vectors: number[][];
  usage: Usage;
}

export interface EmbeddingProvider {
  readonly provider: string;
  readonly model: string;
  embed(texts: string[], inputType: EmbeddingInputType): Promise<EmbeddingResult>;
}

export type AiErrorCode =
  'provider_not_configured' | 'ai_refused' | 'ai_output_invalid' | 'ai_provider_error';

/**
 * A failed model call. `usage` is set when the provider billed tokens anyway (an invalid or refused
 * answer still costs), so the caller can record and meter it.
 */
export class AiError extends Error {
  constructor(
    readonly code: AiErrorCode,
    message: string,
    readonly usage: Usage | null = null,
  ) {
    super(message);
    this.name = 'AiError';
  }
}
