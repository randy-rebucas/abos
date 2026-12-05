import { createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';

/**
 * Pairing and request signing. A till pairs once by entering a six-digit code the bridge shows on
 * this computer (valid five minutes, five tries); it gets a secret it keeps in the browser. Every
 * job is then signed: HMAC-SHA256(secret, timestamp + "." + nonce + "." + sha256(body)), within
 * 60 seconds of the bridge's clock, and each nonce is accepted once. A web page on another
 * origin, or anything on the network, cannot print or open the drawer.
 */

export const PAIRING_TTL_MS = 5 * 60_000;
export const PAIRING_TRIES = 5;
export const SIGNATURE_WINDOW_MS = 60_000;

export type Clock = () => number;

export class Pairing {
  private code: { value: string; expires: number; tries: number } | null = null;

  constructor(private readonly now: Clock = Date.now) {}

  /** A new code, replacing any earlier one. */
  issue(): string {
    const value = String(randomInt(0, 1_000_000)).padStart(6, '0');
    this.code = { value, expires: this.now() + PAIRING_TTL_MS, tries: 0 };
    return value;
  }

  /** Whether the code matches; a code is used once and dies after too many wrong tries. */
  redeem(attempt: string): boolean {
    const c = this.code;
    if (!c || this.now() > c.expires) {
      this.code = null;
      return false;
    }
    if (safeEqual(attempt, c.value)) {
      this.code = null;
      return true;
    }
    c.tries += 1;
    if (c.tries >= PAIRING_TRIES) this.code = null;
    return false;
  }
}

export function newSecret(): string {
  return randomBytes(32).toString('hex');
}

export function bodyHash(body: Buffer | string): string {
  return createHash('sha256').update(body).digest('hex');
}

export function sign(secret: string, timestamp: string, nonce: string, body: Buffer | string): string {
  return createHmac('sha256', Buffer.from(secret, 'hex'))
    .update(`${timestamp}.${nonce}.${bodyHash(body)}`)
    .digest('hex');
}

function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/** Checks signatures and remembers nonces for the signature window. */
export class Verifier {
  private readonly seen = new Map<string, number>();

  constructor(private readonly now: Clock = Date.now) {}

  verify(
    secret: string,
    h: { timestamp?: string; nonce?: string; signature?: string },
    body: Buffer,
  ): 'ok' | 'stale' | 'replayed' | 'bad_signature' {
    const { timestamp, nonce, signature } = h;
    if (!timestamp || !nonce || !signature || !/^\d{10,16}$/.test(timestamp) || !/^[\w-]{16,64}$/.test(nonce))
      return 'bad_signature';
    const t = Number(timestamp);
    const now = this.now();
    if (Math.abs(now - t) > SIGNATURE_WINDOW_MS) return 'stale';
    if (!safeEqual(signature, sign(secret, timestamp, nonce, body))) return 'bad_signature';
    for (const [n, at] of this.seen) if (now - at > 2 * SIGNATURE_WINDOW_MS) this.seen.delete(n);
    if (this.seen.has(nonce)) return 'replayed';
    this.seen.set(nonce, now);
    return 'ok';
  }
}
