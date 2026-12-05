import { AnthropicProvider } from './anthropic.js';
import { isModelId, MODEL_PRICES } from './prices.js';
import {
  AiError,
  type EmbeddingInputType,
  type EmbeddingProvider,
  type EmbeddingResult,
  type LanguageProvider,
  type StructuredRequest,
  type StructuredResult,
} from './types.js';
import { VOYAGE_MAX_BATCH, VoyageProvider } from './voyage.js';

/**
 * The model gateway (ai-and-safety §1): the one way ABOS code reaches a model. Feature code asks
 * for structured output or embeddings; the gateway picks the provider, checks the model is priced,
 * and answers `provider_not_configured` when no provider is set up. It never invents output.
 */
export class ModelGateway {
  readonly language: LanguageProvider | null;
  readonly embeddings: EmbeddingProvider | null;

  constructor(providers: { language?: LanguageProvider | null; embeddings?: EmbeddingProvider | null }) {
    this.language = providers.language ?? null;
    this.embeddings = providers.embeddings ?? null;
  }

  get status(): { language: boolean; embeddings: boolean; embeddingModel: string | null } {
    return {
      language: this.language !== null,
      embeddings: this.embeddings !== null,
      embeddingModel: this.embeddings?.model ?? null,
    };
  }

  generate<T>(req: StructuredRequest<T>): Promise<StructuredResult<T>> {
    if (!this.language) {
      return Promise.reject(
        new AiError('provider_not_configured', 'No language model provider is configured.'),
      );
    }
    if (!isModelId(req.model) || MODEL_PRICES[req.model].kind !== 'language') {
      return Promise.reject(
        new AiError('ai_provider_error', `Model ${req.model} is not a priced language model.`),
      );
    }
    if (req.content.some((c) => c.type === 'image') && !MODEL_PRICES[req.model].vision) {
      return Promise.reject(new AiError('ai_provider_error', `Model ${req.model} does not take images.`));
    }
    return this.language.generate(req);
  }

  /** Embeds any number of texts, in provider-sized batches; usage is summed. */
  async embed(texts: string[], inputType: EmbeddingInputType): Promise<EmbeddingResult> {
    const provider = this.embeddings;
    if (!provider) throw new AiError('provider_not_configured', 'No embedding provider is configured.');
    const vectors: number[][] = [];
    const usage = {
      model: provider.model,
      images: 0,
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      costMicros: 0,
    };
    for (let i = 0; i < texts.length; i += VOYAGE_MAX_BATCH) {
      const r = await provider.embed(texts.slice(i, i + VOYAGE_MAX_BATCH), inputType);
      vectors.push(...r.vectors);
      usage.inputTokens += r.usage.inputTokens;
      usage.costMicros += r.usage.costMicros;
    }
    return { vectors, usage };
  }
}

export interface GatewayEnv {
  ANTHROPIC_API_KEY?: string;
  ANTHROPIC_BASE_URL?: string;
  VOYAGE_API_KEY?: string;
  VOYAGE_MODEL?: string;
}

/**
 * Providers from the environment. A provider is configured only by its own key in the server's
 * environment; an empty key means not configured.
 */
export function gatewayFromEnv(env: GatewayEnv): ModelGateway {
  const anthropicKey = env.ANTHROPIC_API_KEY?.trim();
  const voyageKey = env.VOYAGE_API_KEY?.trim();
  return new ModelGateway({
    language: anthropicKey
      ? new AnthropicProvider({ apiKey: anthropicKey, baseURL: env.ANTHROPIC_BASE_URL || undefined })
      : null,
    embeddings: voyageKey
      ? new VoyageProvider({ apiKey: voyageKey, model: env.VOYAGE_MODEL || undefined })
      : null,
  });
}
