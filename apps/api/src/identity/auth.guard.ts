import { type CanActivate, type ExecutionContext, Inject, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { type Database, sessions, users } from '@abos/database';
import { and, eq, gt, isNull, lt, sql } from 'drizzle-orm';
import { PUBLIC_KEY } from '../common/decorators.js';
import { AppError } from '../common/errors.js';
import type { AppRequest } from '../common/request.js';
import { DB } from '../common/tokens.js';
import { JwtService } from './jwt.service.js';

/**
 * Global guard. Every route needs a valid access token unless marked @Public. The session row is
 * checked on every request, so signing out or revoking a session takes effect at once.
 */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    @Inject(Reflector) private readonly reflector: Reflector,
    @Inject(JwtService) private readonly jwt: JwtService,
    @Inject(DB) private readonly db: Database,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<AppRequest>();
    const isPublic = this.reflector.getAllAndOverride<boolean>(PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    const header = req.headers.authorization;
    const token = header?.startsWith('Bearer ') ? header.slice(7) : undefined;

    if (!token) {
      if (isPublic) return true;
      throw new AppError('unauthenticated');
    }
    try {
      const claims = await this.jwt.verifyAccess(token);
      const rows = await this.db
        .select({ id: sessions.id })
        .from(sessions)
        .innerJoin(users, eq(users.id, sessions.userId))
        .where(
          and(
            eq(sessions.id, claims.sessionId),
            eq(sessions.userId, claims.userId),
            isNull(sessions.revokedAt),
            gt(sessions.expiresAt, sql`now()`),
            eq(users.status, 'active'),
          ),
        );
      if (rows.length === 0) throw new AppError('session_expired');
      req.auth = claims;
      // Record activity at most once a minute per session.
      await this.db
        .update(sessions)
        .set({ lastUsedAt: sql`now()` })
        .where(
          and(eq(sessions.id, claims.sessionId), lt(sessions.lastUsedAt, sql`now() - interval '1 minute'`)),
        );
      return true;
    } catch (e) {
      // A public route still works with a stale token, as if signed out.
      if (isPublic) return true;
      throw e;
    }
  }
}
