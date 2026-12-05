import { SetMetadata } from '@nestjs/common';

export const PUBLIC_KEY = 'abos:public';
/** The route needs no access token. */
export const Public = () => SetMetadata(PUBLIC_KEY, true);

export interface RateLimitRule {
  /** Bucket name, so routes do not share counters by accident. */
  name: string;
  limit: number;
  windowSeconds: number;
  /** What the counter is keyed by. `ip` for anonymous routes, `user` for signed-in ones. */
  by: 'ip' | 'user';
}

export const RATE_LIMIT_KEY = 'abos:rate-limit';
export const RateLimit = (...rules: RateLimitRule[]) => SetMetadata(RATE_LIMIT_KEY, rules);

export const IDEMPOTENT_KEY = 'abos:idempotent';
/** The route refuses a request without an Idempotency-Key header (POS, payments, stock; spec §9). */
export const RequireIdempotency = () => SetMetadata(IDEMPOTENT_KEY, true);
