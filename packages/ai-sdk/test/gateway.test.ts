import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  AiError,
  AnthropicProvider,
  costMicros,
  EMBEDDING_DIMENSIONS,
  gatewayFromEnv,
  ModelGateway,
  VoyageProvider,
} from '../src/index.js';

/**
 * Provider adapters are checked against recorded API shapes through a fake fetch: no network and no
 * key. The fake answers the way the real APIs do (Messages API and Voyage embeddings).
 */
interface Captured {
  url: string;
  headers: Record<string, string>;
  body: Record<string, unknown>;
}

function fakeFetch(answer: (body: Record<string, unknown>) => { status?: number; json: unknown }) {
  const calls: Captured[] = [];
  const fn = (async (input: string | URL | Request, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
    const headers: Record<string, string> = {};
    new Headers(init?.headers).forEach((v, k) => (headers[k] = v));
    calls.push({ url: String(input instanceof Request ? input.url : input), headers, body });
    const a = answer(body);
    return new Response(JSON.stringify(a.json), {
      status: a.status ?? 200,
      headers: { 'content-type': 'application/json', 'request-id': 'req_test' },
    });
  }) as typeof fetch;
  return { fn, calls };
}

function message(text: string, extra: Record<string, unknown> = {}) {
  return {
    id: 'msg_test',
    type: 'message',
    role: 'assistant',
    model: 'claude-opus-5-5',
    content: [{ type: 'text', text }],
    stop_reason: 'end_turn',
    stop_sequence: null,
    usage: {
      input_tokens: 1000,
      output_tokens: 200,
      cache_read_input_tokens: 0,
      cache_creation_input_tokens: 0,
    },
    ...extra,
  };
}

const schema = z.object({ answer: z.string(), confidence: z.number().min(0).max(1) });

describe('prices', () => {
  it('computes cost in integer micro-dollars, rounded up', () => {
    // 1000 × $4/M + 200 × $20/M = $0.004 + $0.004 = 8000 micro-dollars.
    expect(
      costMicros('claude-opus-5-5', {
        inputTokens: 1000,
        outputTokens: 200,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
      }),
    ).toBe(8000);
    expect(
      costMicros('voyage-3.5', { inputTokens: 1, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 }),
    ).toBe(1);
    expect(() =>
      costMicros('gpt-unknown', { inputTokens: 1, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 }),
    ).toThrow();
  });
});

describe('Anthropic provider', () => {
  it('asks for structured output and validates the answer', async () => {
    const f = fakeFetch(() => ({ json: message('{"answer":"Neon tetra","confidence":0.4}') }));
    const p = new AnthropicProvider({ apiKey: 'sk-test', fetch: f.fn, maxRetries: 0 });
    const r = await p.generate({
      model: 'claude-opus-5-5',
      system: 'You identify fish.',
      content: [
        { type: 'text', text: 'What is this?' },
        { type: 'image', mediaType: 'image/png', data: Buffer.from('png') },
      ],
      schema,
      effort: 'medium',
    });
    expect(r.output).toEqual({ answer: 'Neon tetra', confidence: 0.4 });
    expect(r.usage).toMatchObject({
      model: 'claude-opus-5-5',
      images: 1,
      inputTokens: 1000,
      costMicros: 8000,
    });

    const sent = f.calls[0]!;
    expect(sent.url).toContain('/v1/messages');
    expect(sent.headers['x-api-key'] ?? sent.headers.authorization).toContain('sk-test');
    expect(sent.headers['anthropic-beta']).toContain('server-side-fallback-2026-07-01');
    expect(sent.body.model).toBe('claude-opus-5-5');
    expect(sent.body.fallbacks).toBe('default');
    const oc = sent.body.output_config as {
      format: { type: string; schema: Record<string, unknown> };
      effort: string;
    };
    expect(oc.effort).toBe('medium');
    expect(oc.format.type).toBe('json_schema');
    expect(oc.format.schema).toMatchObject({ type: 'object', additionalProperties: false });
    const content = (sent.body.messages as { content: { type: string; source?: { data: string } }[] }[])[0]!
      .content;
    expect(content[1]).toMatchObject({ type: 'image', source: { type: 'base64', media_type: 'image/png' } });
    expect(content[1]!.source!.data).toBe(Buffer.from('png').toString('base64'));
    expect(sent.body).not.toHaveProperty('temperature');
  });

  it('rejects output that does not match the schema, and still reports its usage', async () => {
    const f = fakeFetch(() => ({ json: message('{"answer":"x","confidence":7}') }));
    const p = new AnthropicProvider({ apiKey: 'sk-test', fetch: f.fn, maxRetries: 0 });
    const err = await p
      .generate({ model: 'claude-opus-5-5', system: 's', content: [{ type: 'text', text: 'q' }], schema })
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AiError);
    expect((err as AiError).code).toBe('ai_output_invalid');
    expect((err as AiError).usage?.costMicros).toBe(8000);
  });

  it('turns a refusal and a cut-off answer into errors', async () => {
    for (const [stop, code] of [
      ['refusal', 'ai_refused'],
      ['max_tokens', 'ai_output_invalid'],
    ] as const) {
      const f = fakeFetch(() => ({ json: message('{"answer":"', { stop_reason: stop }) }));
      const p = new AnthropicProvider({ apiKey: 'sk-test', fetch: f.fn, maxRetries: 0 });
      const err = await p
        .generate({ model: 'claude-opus-5-5', system: 's', content: [{ type: 'text', text: 'q' }], schema })
        .catch((e: unknown) => e);
      expect((err as AiError).code).toBe(code);
    }
  });

  it('prices each model a fallback used', async () => {
    const f = fakeFetch(() => ({
      json: message('{"answer":"a","confidence":0.1}', {
        model: 'claude-opus-4-8',
        usage: {
          input_tokens: 2000,
          output_tokens: 10,
          cache_read_input_tokens: 0,
          cache_creation_input_tokens: 0,
          iterations: [
            {
              type: 'message',
              model: 'claude-opus-5-5',
              input_tokens: 1000,
              output_tokens: 0,
              cache_read_input_tokens: 0,
              cache_creation_input_tokens: 0,
            },
            {
              type: 'fallback_message',
              model: 'claude-sonnet-5-5',
              input_tokens: 1000,
              output_tokens: 10,
              cache_read_input_tokens: 0,
              cache_creation_input_tokens: 0,
            },
          ],
        },
      }),
    }));
    const p = new AnthropicProvider({ apiKey: 'sk-test', fetch: f.fn, maxRetries: 0 });
    const r = await p.generate({
      model: 'claude-opus-5-5',
      system: 's',
      content: [{ type: 'text', text: 'q' }],
      schema,
    });
    // 1000 × 4 + 1000 × 2 + 10 × 10 micro-dollars.
    expect(r.usage.costMicros).toBe(6100);
  });

  it('reports API errors as provider errors', async () => {
    const f = fakeFetch(() => ({
      status: 400,
      json: { type: 'error', error: { type: 'invalid_request_error', message: 'bad' } },
    }));
    const p = new AnthropicProvider({ apiKey: 'sk-test', fetch: f.fn, maxRetries: 0 });
    const err = await p
      .generate({ model: 'claude-opus-5-5', system: 's', content: [{ type: 'text', text: 'q' }], schema })
      .catch((e: unknown) => e);
    expect((err as AiError).code).toBe('ai_provider_error');
  });
});

describe('Voyage provider', () => {
  it('embeds texts in order and prices the tokens', async () => {
    const f = fakeFetch((body) => ({
      json: {
        object: 'list',
        model: body.model,
        usage: { total_tokens: 12 },
        data: (body.input as string[])
          .map((_, i) => ({
            object: 'embedding',
            index: i,
            embedding: new Array(EMBEDDING_DIMENSIONS).fill(i),
          }))
          .reverse(),
      },
    }));
    const v = new VoyageProvider({ apiKey: 'pa-test', fetch: f.fn });
    const r = await v.embed(['a', 'b'], 'document');
    expect(r.vectors.map((x) => x[0])).toEqual([0, 1]);
    expect(r.usage).toMatchObject({ model: 'voyage-3.5', inputTokens: 12, costMicros: 1 });
    expect(f.calls[0]!.url).toBe('https://api.voyageai.com/v1/embeddings');
    expect(f.calls[0]!.headers.authorization).toBe('Bearer pa-test');
    expect(f.calls[0]!.body).toMatchObject({ input_type: 'document', output_dimension: 1024 });
  });

  it('refuses embeddings of the wrong size', async () => {
    const f = fakeFetch(() => ({
      json: { model: 'voyage-3.5', usage: { total_tokens: 1 }, data: [{ index: 0, embedding: [1, 2, 3] }] },
    }));
    const err = await new VoyageProvider({ apiKey: 'k', fetch: f.fn })
      .embed(['a'], 'query')
      .catch((e: unknown) => e);
    expect((err as AiError).code).toBe('ai_output_invalid');
  });
});

describe('gateway', () => {
  it('answers provider_not_configured without keys', async () => {
    const g = gatewayFromEnv({ ANTHROPIC_API_KEY: '', VOYAGE_API_KEY: undefined });
    expect(g.status).toEqual({ language: false, embeddings: false, embeddingModel: null });
    const e1 = await g
      .generate({ model: 'claude-opus-5-5', system: 's', content: [], schema })
      .catch((e: unknown) => e);
    expect((e1 as AiError).code).toBe('provider_not_configured');
    const e2 = await g.embed(['x'], 'query').catch((e: unknown) => e);
    expect((e2 as AiError).code).toBe('provider_not_configured');
  });

  it('refuses models without a price', async () => {
    const g = new ModelGateway({
      language: { provider: 'test', generate: () => Promise.reject(new Error('not called')) },
    });
    const e = await g
      .generate({ model: 'claude-3-unknown', system: 's', content: [], schema })
      .catch((x: unknown) => x);
    expect((e as AiError).code).toBe('ai_provider_error');
  });

  it('is configured from keys', () => {
    const g = gatewayFromEnv({
      ANTHROPIC_API_KEY: 'sk-x',
      VOYAGE_API_KEY: 'pa-x',
      VOYAGE_MODEL: 'voyage-3.5-lite',
    });
    expect(g.status).toEqual({ language: true, embeddings: true, embeddingModel: 'voyage-3.5-lite' });
  });
});
