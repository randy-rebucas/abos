/**
 * The ABOS hardware bridge (apps/hardware-bridge, ADR-011, ADR-023): a small service on this
 * computer that prints to network and Windows shared printers and opens the cash drawer behind
 * them. A till pairs once with a six-digit code shown by the bridge and keeps the secret it gets
 * in this browser (per bridge address). Every job is signed with HMAC-SHA256 over the timestamp,
 * a one-time nonce and the SHA-256 of the exact body, so no other site or program can use it.
 */

export const DEFAULT_BRIDGE_URL = 'http://127.0.0.1:57700';
const CLIENTS_KEY = 'abos.bridgeClients';

export interface BridgeStatus {
  name: string;
  version: string;
  /** Whether a till on this site is paired (not necessarily this browser). */
  paired: boolean;
  printers: { name: string; drawer: boolean }[];
}

interface BridgeClient {
  clientId: string;
  secret: string;
}

export class BridgeError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

/** "http://127.0.0.1:57700/" → "http://127.0.0.1:57700"; only loopback addresses are accepted. */
export function normalizeBridgeUrl(text: string): string | null {
  try {
    const u = new URL(text.trim());
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    if (u.hostname !== '127.0.0.1' && u.hostname !== 'localhost') return null;
    return u.origin;
  } catch {
    return null;
  }
}

function clients(): Record<string, BridgeClient> {
  try {
    return JSON.parse(localStorage.getItem(CLIENTS_KEY) ?? '{}') as Record<string, BridgeClient>;
  } catch {
    return {};
  }
}

function client(url: string): BridgeClient | null {
  return clients()[url] ?? null;
}

/** Whether this browser holds a pairing for the bridge at `url`. */
export function isPaired(url: string): boolean {
  return client(url) !== null;
}

export function forgetBridge(url: string): void {
  const all = clients();
  delete all[url];
  localStorage.setItem(CLIENTS_KEY, JSON.stringify(all));
}

async function call<T>(url: string, path: string, init: RequestInit = {}): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${url}${path}`, { ...init, mode: 'cors', credentials: 'omit', cache: 'no-store' });
  } catch {
    throw new BridgeError(
      'bridge_unreachable',
      'The hardware bridge is not answering. Check that it is running on this computer.',
    );
  }
  const body = (await res.json().catch(() => null)) as
    (T & { error?: { code: string; message: string } }) | null;
  if (!res.ok) {
    const e = body?.error;
    throw new BridgeError(e?.code ?? 'bridge_error', e?.message ?? `The bridge answered ${res.status}.`);
  }
  return body as T;
}

export function bridgeStatus(url: string): Promise<BridgeStatus> {
  return call<BridgeStatus>(url, '/status');
}

/** Pairs this browser with the code the bridge shows; the secret is kept in this browser. */
export async function pairBridge(url: string, code: string, name: string): Promise<void> {
  const res = await call<{ clientId: string; secret: string }>(url, '/pair', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code: code.trim(), name: name.trim() }),
  });
  const all = clients();
  all[url] = { clientId: res.clientId, secret: res.secret };
  localStorage.setItem(CLIENTS_KEY, JSON.stringify(all));
}

const hex = (buf: ArrayBuffer) =>
  Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, '0')).join('');

function fromHex(text: string): Uint8Array<ArrayBuffer> {
  if (!/^(?:[0-9a-f]{2})+$/i.test(text))
    throw new BridgeError('not_paired', 'The saved pairing is damaged. Pair again.');
  const out = new Uint8Array(text.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(text.slice(i * 2, i * 2 + 2), 16);
  return out;
}

/** 32 random characters from [A-Za-z0-9_-]. */
function nonce(): string {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return Array.from(bytes, (b) => alphabet[b & 63]).join('');
}

/** hex(HMAC-SHA256(secret, `${timestamp}.${nonce}.${sha256hex(body)}`)). */
export async function signBridgeRequest(
  secretHex: string,
  timestamp: string,
  n: string,
  body: string,
): Promise<string> {
  const enc = new TextEncoder();
  const bodyHash = hex(await crypto.subtle.digest('SHA-256', enc.encode(body)));
  const key = await crypto.subtle.importKey(
    'raw',
    fromHex(secretHex),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  return hex(await crypto.subtle.sign('HMAC', key, enc.encode(`${timestamp}.${n}.${bodyHash}`)));
}

async function signedPost<T>(url: string, path: string, payload: Record<string, unknown>): Promise<T> {
  const c = client(url);
  if (!c)
    throw new BridgeError(
      'not_paired',
      'This browser is not paired with the hardware bridge. Pair it in Settings → POS.',
    );
  if (!crypto.subtle)
    throw new BridgeError('insecure_context', 'Open ABOS over https (or localhost) to use the bridge.');
  const body = JSON.stringify(payload);
  const timestamp = String(Date.now());
  const n = nonce();
  const signature = await signBridgeRequest(c.secret, timestamp, n, body);
  try {
    return await call<T>(url, path, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Bridge-Client': c.clientId,
        'X-Bridge-Timestamp': timestamp,
        'X-Bridge-Nonce': n,
        'X-Bridge-Signature': signature,
      },
      body,
    });
  } catch (e) {
    if (e instanceof BridgeError && e.code === 'not_paired') forgetBridge(url);
    if (e instanceof BridgeError && e.code === 'stale')
      throw new BridgeError('stale', 'This computer’s clock and the bridge’s differ by more than a minute.');
    throw e;
  }
}

function base64(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

/** Sends ESC/POS bytes to a printer configured on the bridge. */
export async function bridgePrint(url: string, printer: string, data: Uint8Array): Promise<void> {
  await signedPost(url, '/print', { printer, data: base64(data) });
}

/** Opens the cash drawer behind a printer on the bridge. */
export async function bridgeDrawer(url: string, printer: string): Promise<void> {
  await signedPost(url, '/drawer', { printer });
}
