import { type ErrorCode, TENANT_HEADER } from '@abos/contracts';

/**
 * The staff app's API client (Milestone 11a; the customer app's client with the shop header). Pure
 * TypeScript, so it is tested without a device.
 * Native apps receive the refresh token in the response body (not a cookie) and keep it in the
 * device's secure storage; the access token stays in memory. A request that fails with an expired
 * session refreshes once and retries; a refresh that fails signs the person out.
 */

export class ApiError extends Error {
  constructor(
    readonly code: ErrorCode | 'network_error',
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

/** Where the refresh token lives between launches (SecureStore on the device, memory in tests). */
export interface TokenStore {
  get(): Promise<string | null>;
  set(token: string | null): Promise<void>;
}

export interface Tokens {
  accessToken: string;
  refreshToken?: string;
}

export interface RequestOptions {
  method?: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
  body?: unknown;
  /** A file sent as the body itself (a photo), instead of JSON. */
  file?: { data: Blob; contentType: string };
  query?: Record<string, string | number | undefined>;
  /** No token: sign-in, registration, password reset. */
  anonymous?: boolean;
}

export interface ApiClient {
  request<T>(path: string, options?: RequestOptions): Promise<T>;
  /** Stores the tokens from a sign-in. */
  signedIn(tokens: Tokens): Promise<void>;
  /** Restores a session from the stored refresh token; false when there is none or it expired. */
  restore(): Promise<boolean>;
  signOut(): Promise<void>;
  hasSession(): boolean;
}

const RETRY = new Set(['unauthenticated', 'session_expired']);

export function createApiClient(opts: {
  baseUrl: string;
  store: TokenStore;
  fetchFn?: typeof fetch;
  /** Called when the session ends without the person signing out (refresh refused). */
  onSessionEnded?: () => void;
  /** The chosen shop, sent as X-Tenant-Id on every signed-in request. */
  tenant?: () => string | null;
}): ApiClient {
  const fetchFn = opts.fetchFn ?? fetch;
  const base = opts.baseUrl.replace(/\/$/, '');
  let access: string | null = null;
  let refreshing: Promise<boolean> | null = null;

  async function raw<T>(path: string, o: RequestOptions, token: string | null): Promise<T> {
    const tenant = opts.tenant?.() ?? null;
    const qs = o.query
      ? Object.entries(o.query)
          .filter(([, v]) => v !== undefined && v !== '')
          .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`)
          .join('&')
      : '';
    let res: Response;
    try {
      res = await fetchFn(`${base}${path}${qs ? `?${qs}` : ''}`, {
        method: o.method ?? 'GET',
        headers: {
          Accept: 'application/json',
          ...(o.file
            ? { 'Content-Type': o.file.contentType }
            : o.body !== undefined
              ? { 'Content-Type': 'application/json' }
              : {}),
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
          ...(token && tenant ? { [TENANT_HEADER]: tenant } : {}),
        },
        body: o.file ? o.file.data : o.body !== undefined ? JSON.stringify(o.body) : undefined,
      });
    } catch {
      throw new ApiError('network_error', 'Cannot reach ABOS. Check your connection and try again.', 0);
    }
    if (res.status === 204) return undefined as T;
    const text = await res.text();
    const json = text ? (JSON.parse(text) as unknown) : undefined;
    if (!res.ok) {
      const err = (json as { error?: { code?: ErrorCode; message?: string } } | undefined)?.error;
      throw new ApiError(
        err?.code ?? 'internal_error',
        err?.message ?? `Request failed (${res.status})`,
        res.status,
      );
    }
    return json as T;
  }

  async function refresh(): Promise<boolean> {
    const stored = await opts.store.get();
    if (!stored) return false;
    try {
      const t = await raw<Tokens>(
        '/auth/refresh',
        { method: 'POST', body: { refreshToken: stored, tokenDelivery: 'body' } },
        null,
      );
      access = t.accessToken;
      if (t.refreshToken) await opts.store.set(t.refreshToken);
      return true;
    } catch (e) {
      if (e instanceof ApiError && e.code === 'network_error') throw e;
      access = null;
      await opts.store.set(null);
      return false;
    }
  }

  /** One refresh at a time: requests that fail together share it. */
  function refreshOnce(): Promise<boolean> {
    refreshing ??= refresh().finally(() => {
      refreshing = null;
    });
    return refreshing;
  }

  return {
    async request<T>(path: string, o: RequestOptions = {}): Promise<T> {
      if (o.anonymous) return raw<T>(path, o, null);
      if (!access && !(await refreshOnce())) {
        opts.onSessionEnded?.();
        throw new ApiError('unauthenticated', 'Please sign in again.', 401);
      }
      try {
        return await raw<T>(path, o, access);
      } catch (e) {
        if (!(e instanceof ApiError) || !RETRY.has(e.code)) throw e;
        if (!(await refreshOnce())) {
          opts.onSessionEnded?.();
          throw e;
        }
        return raw<T>(path, o, access);
      }
    },
    async signedIn(tokens: Tokens) {
      access = tokens.accessToken;
      if (tokens.refreshToken) await opts.store.set(tokens.refreshToken);
    },
    async restore() {
      return refreshOnce();
    },
    async signOut() {
      if (access) await raw('/auth/logout', { method: 'POST' }, access).catch(() => undefined);
      access = null;
      await opts.store.set(null);
    },
    hasSession() {
      return access !== null;
    },
  };
}

/** A message a person can act on. */
export function errorText(e: unknown): string {
  if (e instanceof ApiError) return e.message;
  if (e instanceof Error) return e.message;
  return 'Something went wrong. Try again.';
}
