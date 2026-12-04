import type { ErrorCode } from '@abos/contracts';

/**
 * The browser's API client. The access token lives in memory only; the refresh token is an
 * httpOnly cookie the browser sends to /api/v1/auth. On a 401 the client refreshes once and retries.
 */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: ErrorCode | 'network_error',
    message: string,
    readonly details?: { path: string; message: string }[],
  ) {
    super(message);
  }
}

let accessToken: string | null = null;
let tenantId: string | null = null;
let branchId: string | null = null;
let refreshing: Promise<boolean> | null = null;
let onSignedOut: (() => void) | null = null;

export const session = {
  setAccessToken(token: string | null) {
    accessToken = token;
  },
  hasAccessToken: () => accessToken !== null,
  setTenant(id: string | null) {
    tenantId = id;
    if (id) localStorage.setItem('abos.tenant', id);
    else localStorage.removeItem('abos.tenant');
  },
  setBranch(id: string | null) {
    branchId = id;
    if (id) localStorage.setItem('abos.branch', id);
    else localStorage.removeItem('abos.branch');
  },
  storedTenant: () => (typeof window === 'undefined' ? null : localStorage.getItem('abos.tenant')),
  storedBranch: () => (typeof window === 'undefined' ? null : localStorage.getItem('abos.branch')),
  onSignedOut(fn: () => void) {
    onSignedOut = fn;
  },
};

/** Exchanges the refresh cookie for a new access token. Concurrent callers share one request. */
export function refreshSession(): Promise<boolean> {
  refreshing ??= fetch('/api/v1/auth/refresh', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: '{}',
  })
    .then(async (res) => {
      if (!res.ok) {
        accessToken = null;
        return false;
      }
      const body = (await res.json()) as { accessToken: string };
      accessToken = body.accessToken;
      return true;
    })
    .catch(() => false)
    .finally(() => {
      refreshing = null;
    });
  return refreshing;
}

interface Options {
  method?: 'GET' | 'POST' | 'PATCH' | 'DELETE';
  body?: unknown;
  query?: Record<string, string | number | undefined>;
  /** Send X-Tenant-Id (default true when a tenant is selected). */
  tenant?: boolean;
}

export async function api<T>(path: string, options: Options = {}, retried = false): Promise<T> {
  const headers: Record<string, string> = {};
  if (options.body !== undefined) headers['Content-Type'] = 'application/json';
  if (accessToken) headers.Authorization = `Bearer ${accessToken}`;
  if (options.tenant !== false && tenantId) headers['X-Tenant-Id'] = tenantId;
  if (options.tenant !== false && tenantId && branchId) headers['X-Branch-Id'] = branchId;
  const qs = options.query
    ? `?${new URLSearchParams(
        Object.entries(options.query)
          .filter((e): e is [string, string] => e[1] !== undefined)
          .map(([k, v]) => [k, String(v)]),
      )}`
    : '';

  let res: Response;
  try {
    res = await fetch(`/api/v1${path}${qs}`, {
      method: options.method ?? 'GET',
      headers,
      credentials: 'same-origin',
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
    });
  } catch {
    throw new ApiError(0, 'network_error', 'Cannot reach the server. Check your connection.');
  }

  if (
    res.status === 401 &&
    !retried &&
    !path.startsWith('/auth/login') &&
    !path.startsWith('/auth/refresh')
  ) {
    if (await refreshSession()) return api<T>(path, options, true);
    onSignedOut?.();
  }
  if (res.status === 204) return undefined as T;
  const body = (await res.json().catch(() => null)) as {
    error?: { code: ErrorCode; message: string; details?: { path: string; message: string }[] };
  } | null;
  if (!res.ok) {
    const e = body?.error;
    throw new ApiError(
      res.status,
      e?.code ?? 'internal_error',
      e?.message ?? 'Something went wrong.',
      e?.details,
    );
  }
  return body as T;
}

export function errorMessage(e: unknown): string {
  return e instanceof ApiError ? e.message : 'Something went wrong.';
}

/** Sends a file as the request body (image uploads). Same auth, tenant and error handling as api(). */
export async function upload<T>(path: string, file: File, retried = false): Promise<T> {
  const headers: Record<string, string> = { 'Content-Type': file.type };
  if (accessToken) headers.Authorization = `Bearer ${accessToken}`;
  if (tenantId) headers['X-Tenant-Id'] = tenantId;
  let res: Response;
  try {
    res = await fetch(`/api/v1${path}`, { method: 'POST', headers, credentials: 'same-origin', body: file });
  } catch {
    throw new ApiError(0, 'network_error', 'Cannot reach the server. Check your connection.');
  }
  if (res.status === 401 && !retried) {
    if (await refreshSession()) return upload<T>(path, file, true);
    onSignedOut?.();
  }
  const body = (await res.json().catch(() => null)) as {
    error?: { code: ErrorCode; message: string };
  } | null;
  if (!res.ok) {
    throw new ApiError(
      res.status,
      body?.error?.code ?? 'internal_error',
      body?.error?.message ?? 'Upload failed.',
    );
  }
  return body as T;
}
