import { type CanActivate, type ExecutionContext, Inject, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Redis } from 'ioredis';
import type { AppConfig } from '../config.js';
import { RATE_LIMIT_KEY, type RateLimitRule } from './decorators.js';
import { AppError } from './errors.js';
import { type AppRequest, clientIp } from './request.js';
import { CONFIG, REDIS } from './tokens.js';

/** Signed-in requests without their own rule share this one. */
const DEFAULT_RULE: RateLimitRule = { name: 'default', limit: 600, windowSeconds: 60, by: 'user' };

/**
 * Fixed-window counters in Redis, shared by every API instance. Runs after the auth guard, so
 * `user` rules can key on the user id.
 */
@Injectable()
export class RateLimitGuard implements CanActivate {
  constructor(
    @Inject(Reflector) private readonly reflector: Reflector,
    @Inject(REDIS) private readonly redis: Redis,
    @Inject(CONFIG) private readonly config: AppConfig,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<AppRequest>();
    const rules =
      this.reflector.getAllAndOverride<RateLimitRule[] | undefined>(RATE_LIMIT_KEY, [
        context.getHandler(),
        context.getClass(),
      ]) ?? (req.auth ? [DEFAULT_RULE] : []);

    for (const rule of rules) {
      const subject = rule.by === 'user' ? req.auth?.userId : clientIp(req);
      if (!subject) continue;
      const window = Math.floor(Date.now() / 1000 / rule.windowSeconds);
      const key = `rl:${rule.name}:${subject}:${window}`;
      const count = await this.redis.incr(key);
      if (count === 1) await this.redis.expire(key, rule.windowSeconds);
      if (count > Math.ceil(rule.limit * this.config.RATE_LIMIT_MULTIPLIER)) {
        const res = context.switchToHttp().getResponse<{ setHeader(n: string, v: string): void }>();
        res.setHeader(
          'Retry-After',
          String(rule.windowSeconds - (Math.floor(Date.now() / 1000) % rule.windowSeconds)),
        );
        throw new AppError('rate_limited');
      }
    }
    return true;
  }
}
