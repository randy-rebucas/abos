import { describe, expect, it } from 'vitest';
import { ApiError, createApiClient, type TokenStore } from '../src/lib/client';
import {
  buildSchedule,
  codeFromScan,
  optionalNumber,
  parseDate,
  parseTestValues,
  parseTimes,
} from '../src/lib/forms';

/** Milestone 10a: the customer app's pure parts, tested without a device. */

function memoryStore(initial: string | null = null): TokenStore & { value: string | null } {
  return {
    value: initial,
    async get() {
      return this.value;
    },
    async set(t) {
      this.value = t;
    },
  };
}

type Call = { url: string; init: RequestInit };
function fakeFetch(handler: (url: string, init: RequestInit) => { status: number; body?: unknown }) {
  const calls: Call[] = [];
  const fn = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    const r = handler(url, init);
    return new Response(r.body === undefined ? null : JSON.stringify(r.body), { status: r.status });
  }) as unknown as typeof fetch;
  return { fn, calls };
}

describe('api client', () => {
  it('restores a session from the stored refresh token and rotates it', async () => {
    const store = memoryStore('rt-1');
    const { fn, calls } = fakeFetch((url, init) => {
      if (url.endsWith('/auth/refresh')) {
        expect(JSON.parse(init.body as string)).toEqual({ refreshToken: 'rt-1', tokenDelivery: 'body' });
        return { status: 200, body: { accessToken: 'at-1', refreshToken: 'rt-2' } };
      }
      expect((init.headers as Record<string, string>).Authorization).toBe('Bearer at-1');
      return { status: 200, body: { items: [] } };
    });
    const client = createApiClient({ baseUrl: 'http://api/v1/', store, fetchFn: fn });
    expect(await client.request('/me/aquariums', { query: { cursor: undefined, limit: 10 } })).toEqual({
      items: [],
    });
    expect(store.value).toBe('rt-2');
    expect(calls[1]!.url).toBe('http://api/v1/me/aquariums?limit=10');
  });

  it('refreshes once when the access token expired, then retries', async () => {
    const store = memoryStore('rt');
    let first = true;
    const { fn, calls } = fakeFetch((url) => {
      if (url.endsWith('/auth/refresh'))
        return { status: 200, body: { accessToken: 'new', refreshToken: 'rt2' } };
      if (first) {
        first = false;
        return { status: 401, body: { error: { code: 'unauthenticated', message: 'Expired' } } };
      }
      return { status: 200, body: { ok: true } };
    });
    const client = createApiClient({ baseUrl: 'http://api', store, fetchFn: fn });
    await client.signedIn({ accessToken: 'old', refreshToken: 'rt' });
    expect(await client.request('/me/shops')).toEqual({ ok: true });
    expect(calls.map((c) => c.url)).toEqual([
      'http://api/me/shops',
      'http://api/auth/refresh',
      'http://api/me/shops',
    ]);
  });

  it('signs out when the refresh is refused, and passes API errors through', async () => {
    const store = memoryStore('bad');
    let ended = 0;
    const { fn } = fakeFetch((url) =>
      url.endsWith('/auth/refresh')
        ? { status: 401, body: { error: { code: 'session_expired', message: 'Sign in again' } } }
        : { status: 404, body: { error: { code: 'not_found', message: 'Not found' } } },
    );
    const client = createApiClient({
      baseUrl: 'http://api',
      store,
      fetchFn: fn,
      onSessionEnded: () => ended++,
    });
    await expect(client.request('/me/aquariums')).rejects.toMatchObject({ code: 'unauthenticated' });
    expect(store.value).toBeNull();
    expect(ended).toBe(1);

    await client.signedIn({ accessToken: 'ok' });
    const err = await client.request('/me/aquariums/x').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({ code: 'not_found', status: 404 });
  });

  it('reports a network failure without dropping the session', async () => {
    const store = memoryStore('rt');
    const fn = (async () => {
      throw new TypeError('Network request failed');
    }) as unknown as typeof fetch;
    const client = createApiClient({ baseUrl: 'http://api', store, fetchFn: fn });
    await expect(client.restore()).rejects.toMatchObject({ code: 'network_error' });
    expect(store.value).toBe('rt');
  });
});

describe('form helpers', () => {
  it('parses numbers, times and dates the way people type them', () => {
    expect(optionalNumber('', 'Volume', 100)).toEqual({ ok: true, value: null });
    expect(optionalNumber('1,5', 'Volume', 100)).toEqual({ ok: true, value: 1.5 });
    expect(optionalNumber('-1', 'Volume', 100).ok).toBe(false);
    expect(parseTimes('18:30, 8:00 8:00')).toEqual({ ok: true, value: ['08:00', '18:30'] });
    expect(parseTimes('25:00').ok).toBe(false);
    expect(parseDate('2026-02-30', 'Date').ok).toBe(false);
    expect(buildSchedule('7', '09:00', '2026-12-06', 'Asia/Manila')).toEqual({
      ok: true,
      value: { everyDays: 7, times: ['09:00'], startsOn: '2026-12-06', timeZone: 'Asia/Manila' },
    });
  });

  it('checks water values against each parameter scale and skips blanks', () => {
    expect(parseTestValues({ ph: '6,8', temperature: '', nitrate: '20' })).toEqual({
      ok: true,
      value: [
        { parameter: 'ph', value: 6.8 },
        { parameter: 'nitrate', value: 20 },
      ],
    });
    expect(parseTestValues({ ph: '15' }).ok).toBe(false);
    expect(parseTestValues({}).ok).toBe(false);
  });

  it('reads a shop code from a scanned QR or typed text', () => {
    expect(codeFromScan('abos-customer://link-shop?code=ABCDEFGH')).toBe('ABCDEFGH');
    expect(codeFromScan('abcd-efgh')).toBe('ABCDEFGH');
    expect(codeFromScan('https://example.test')).toBeNull();
  });
});
