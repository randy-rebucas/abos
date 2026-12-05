import Anthropic from '@anthropic-ai/sdk';
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod';
import type { z } from 'zod';
import { costMicros, isModelId, MODEL_PRICES } from './prices.js';
import {
  AiError,
  type LanguageProvider,
  type StructuredRequest,
  type StructuredResult,
  type Usage,
} from './types.js';

/** Server-side refusal fallback (opt-in beta): the API re-runs a declined request on a fallback model. */
const FALLBACK_BETA = 'server-side-fallback-2026-07-01';

export interface AnthropicOptions {
  apiKey: string;
  /** Tests pass a fetch that answers like the Messages API. */
  fetch?: typeof fetch;
  baseURL?: string;
  maxRetries?: number;
}

type BetaMessage = Anthropic.Beta.Messages.BetaMessage;

/**
 * Claude through the official Anthropic SDK (D-7). Every call asks for structured output with a
 * JSON schema made from the caller's Zod schema, and the answer is validated with that schema
 * before anyone sees it (ai-and-safety §2 rule 1).
 */
export class AnthropicProvider implements LanguageProvider {
  readonly provider = 'anthropic';
  private readonly client: Anthropic;

  constructor(options: AnthropicOptions) {
    this.client = new Anthropic({
      apiKey: options.apiKey,
      baseURL: options.baseURL,
      maxRetries: options.maxRetries ?? 2,
      ...(options.fetch ? { fetch: options.fetch } : {}),
    });
  }

  async generate<T>(req: StructuredRequest<T>): Promise<StructuredResult<T>> {
    if (!isModelId(req.model) || MODEL_PRICES[req.model].provider !== 'anthropic') {
      throw new AiError('ai_provider_error', `Unknown Claude model ${req.model}`);
    }
    const images = req.content.filter((c) => c.type === 'image').length;
    const format = zodOutputFormat(req.schema as z.ZodType);
    let message: BetaMessage;
    try {
      message = await this.client.beta.messages.create(
        {
          model: req.model,
          max_tokens: req.maxTokens ?? 16_000,
          system: [{ type: 'text', text: req.system, cache_control: { type: 'ephemeral' } }],
          messages: [
            {
              role: 'user',
              content: req.content.map((c) =>
                c.type === 'text'
                  ? { type: 'text' as const, text: c.text }
                  : {
                      type: 'image' as const,
                      source: {
                        type: 'base64' as const,
                        media_type: c.mediaType,
                        data: c.data.toString('base64'),
                      },
                    },
              ),
            },
          ],
          output_config: {
            format: { type: 'json_schema', schema: format.schema },
            ...(req.effort ? { effort: req.effort } : {}),
          },
          betas: [FALLBACK_BETA],
          fallbacks: 'default',
        },
        { timeout: req.timeoutMs ?? 60_000 },
      );
    } catch (e) {
      if (e instanceof Anthropic.APIError) {
        throw new AiError('ai_provider_error', `Anthropic API error ${e.status ?? ''}: ${e.message}`.trim());
      }
      throw new AiError('ai_provider_error', e instanceof Error ? e.message : String(e));
    }

    const usage = usageOf(message, req.model, images);
    if (message.stop_reason === 'refusal') {
      throw new AiError('ai_refused', 'The model declined this request.', usage);
    }
    if (message.stop_reason === 'max_tokens') {
      throw new AiError('ai_output_invalid', 'The answer was cut off before it was complete.', usage);
    }
    const text = message.content
      .filter((b): b is Anthropic.Beta.Messages.BetaTextBlock => b.type === 'text')
      .map((b) => b.text)
      .join('');
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      throw new AiError('ai_output_invalid', 'The answer was not valid JSON.', usage);
    }
    const parsed = req.schema.safeParse(json);
    if (!parsed.success) {
      throw new AiError('ai_output_invalid', 'The answer did not match the expected schema.', usage);
    }
    return { output: parsed.data, usage };
  }
}

/** Tokens and cost, per model when a fallback served part of the request. */
function usageOf(message: BetaMessage, requested: string, images: number): Usage {
  const u = message.usage;
  const served = typeof message.model === 'string' ? message.model : requested;
  const iterations = u.iterations ?? [];
  let cost = 0;
  let priced = false;
  for (const it of iterations) {
    if (it.type !== 'message' && it.type !== 'fallback_message') continue;
    const model = (it.model as string | null) ?? requested;
    if (!isModelId(model)) continue;
    cost += costMicros(model, {
      inputTokens: it.input_tokens,
      outputTokens: it.output_tokens,
      cacheReadTokens: it.cache_read_input_tokens ?? 0,
      cacheWriteTokens: it.cache_creation_input_tokens ?? 0,
    });
    priced = true;
  }
  const tokens = {
    inputTokens: u.input_tokens,
    outputTokens: u.output_tokens,
    cacheReadTokens: u.cache_read_input_tokens ?? 0,
    cacheWriteTokens: u.cache_creation_input_tokens ?? 0,
  };
  if (!priced) cost = costMicros(isModelId(served) ? served : requested, tokens);
  return { model: served, images, ...tokens, costMicros: cost };
}
