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

export type RefreshResult = 'ok' | 'denied' | 'offline';
let refreshing: Promise<RefreshResult> | null = null;

/**
 * Exchanges the refresh cookie for a new access token. Concurrent callers share one request.
 * 'offline' means the server could not answer for the session (unreachable, failing or rate limited);
 * the session may still be valid.
 */
export function refreshSessionResult(): Promise<RefreshResult> {
  refreshing ??= fetch('/api/v1/auth/refresh', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: '{}',
  })
    .then(async (res): Promise<RefreshResult> => {
      // Only a refused token ends the session. A proxy that cannot reach the API (502-504), a server
      // error or the rate limit (429, e.g. many tills behind one address) says nothing about it.
      if (res.status === 429 || res.status >= 500) return 'offline';
      if (!res.ok) {
        accessToken = null;
        return 'denied';
      }
      const body = (await res.json()) as { accessToken: string };
      accessToken = body.accessToken;
      return 'ok';
    })
    .catch((): RefreshResult => 'offline')
    .finally(() => {
      refreshing = null;
    });
  return refreshing;
}

export async function refreshSession(): Promise<boolean> {
  return (await refreshSessionResult()) === 'ok';
}

/** After a 401: refresh and retry, or report the network error, or sign out. */
async function afterUnauthorized(): Promise<'retry' | 'signed_out'> {
  const r = await refreshSessionResult();
  if (r === 'ok') return 'retry';
  if (r === 'offline')
    throw new ApiError(0, 'network_error', 'Cannot reach the server. Check your connection.');
  onSignedOut?.();
  return 'signed_out';
}

interface Options {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  body?: unknown;
  query?: Record<string, string | number | undefined>;
  /** Send X-Tenant-Id (default true when a tenant is selected). */
  tenant?: boolean;
  /** Makes a write safe to retry: reuse the same key for the same intended write. */
  idempotencyKey?: string;
}

function queryString(query?: Record<string, string | number | undefined>): string {
  if (!query) return '';
  const params = new URLSearchParams(
    Object.entries(query)
      .filter((e): e is [string, string | number] => e[1] !== undefined)
      .map(([k, v]) => [k, String(v)]),
  );
  return `?${params}`;
}

export async function api<T>(path: string, options: Options = {}, retried = false): Promise<T> {
  const headers: Record<string, string> = {};
  if (options.body !== undefined) headers['Content-Type'] = 'application/json';
  if (accessToken) headers.Authorization = `Bearer ${accessToken}`;
  if (options.tenant !== false && tenantId) headers['X-Tenant-Id'] = tenantId;
  if (options.tenant !== false && tenantId && branchId) headers['X-Branch-Id'] = branchId;
  if (options.idempotencyKey) headers['Idempotency-Key'] = options.idempotencyKey;
  const qs = queryString(options.query);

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
    if ((await afterUnauthorized()) === 'retry') return api<T>(path, options, true);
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

interface UploadOptions {
  query?: Record<string, string | number | undefined>;
  /** Defaults to the file's own type (browsers leave it empty for some files, e.g. CSV on Windows). */
  contentType?: string;
}

/** Sends a file as the request body (images, documents, imports). Same auth, tenant and error handling as api(). */
export async function upload<T>(
  path: string,
  file: File,
  options: UploadOptions = {},
  retried = false,
): Promise<T> {
  const headers: Record<string, string> = { 'Content-Type': options.contentType ?? file.type };
  if (accessToken) headers.Authorization = `Bearer ${accessToken}`;
  if (tenantId) headers['X-Tenant-Id'] = tenantId;
  if (tenantId && branchId) headers['X-Branch-Id'] = branchId;
  let res: Response;
  try {
    res = await fetch(`/api/v1${path}${queryString(options.query)}`, {
      method: 'POST',
      headers,
      credentials: 'same-origin',
      body: file,
    });
  } catch {
    throw new ApiError(0, 'network_error', 'Cannot reach the server. Check your connection.');
  }
  if (res.status === 401 && !retried) {
    if ((await afterUnauthorized()) === 'retry') return upload<T>(path, file, options, true);
  }
  const body = (await res.json().catch(() => null)) as {
    error?: { code: ErrorCode; message: string; details?: { path: string; message: string }[] };
  } | null;
  if (!res.ok) {
    throw new ApiError(
      res.status,
      body?.error?.code ?? 'internal_error',
      body?.error?.message ?? 'Upload failed.',
      body?.error?.details,
    );
  }
  return body as T;
}

/** The file name in a Content-Disposition header, if any. */
function dispositionName(header: string | null): string | null {
  if (!header) return null;
  const star = /filename\*=UTF-8''([^;]+)/i.exec(header);
  if (star?.[1]) {
    try {
      return decodeURIComponent(star[1]);
    } catch {
      // fall through to the plain name
    }
  }
  const plain = /filename="?([^";]+)"?/i.exec(header);
  return plain?.[1]?.trim() || null;
}

/**
 * Fetches a file the API serves behind sign-in (a CSV template, an electronic journal) and saves
 * it in the browser. The name comes from the server's Content-Disposition, else fileName.
 */
export async function download(
  path: string,
  fileName: string,
  query?: Record<string, string | number | undefined>,
  retried = false,
): Promise<void> {
  const headers: Record<string, string> = {};
  if (accessToken) headers.Authorization = `Bearer ${accessToken}`;
  if (tenantId) headers['X-Tenant-Id'] = tenantId;
  if (tenantId && branchId) headers['X-Branch-Id'] = branchId;
  let res: Response;
  try {
    res = await fetch(`/api/v1${path}${queryString(query)}`, { headers, credentials: 'same-origin' });
  } catch {
    throw new ApiError(0, 'network_error', 'Cannot reach the server. Check your connection.');
  }
  if (res.status === 401 && !retried) {
    if ((await afterUnauthorized()) === 'retry') return download(path, fileName, query, true);
  }
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as {
      error?: { code: ErrorCode; message: string };
    } | null;
    throw new ApiError(
      res.status,
      body?.error?.code ?? 'internal_error',
      body?.error?.message ?? 'Download failed.',
    );
  }
  const name = dispositionName(res.headers.get('Content-Disposition')) ?? fileName;
  const url = URL.createObjectURL(await res.blob());
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Errors from the API and checks made in the page (plain Errors) both show their own message. */
export function failureMessage(e: unknown): string {
  if (e instanceof Error) return e.message;
  return 'Something went wrong.';
}
