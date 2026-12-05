import {
  type CallHandler,
  type ExecutionContext,
  Inject,
  Injectable,
  type NestInterceptor,
} from '@nestjs/common';
import { HTTP_CODE_METADATA } from '@nestjs/common/constants.js';
import { Reflector } from '@nestjs/core';
import { IDEMPOTENCY_HEADER, TENANT_HEADER } from '@abos/contracts';
import { type Database, idempotencyKeys } from '@abos/database';
import { createHash } from 'node:crypto';
import type { Response } from 'express';
import { and, eq } from 'drizzle-orm';
import { catchError, from, mergeMap, type Observable, of } from 'rxjs';
import { IDEMPOTENT_KEY } from './decorators.js';
import { AppError } from './errors.js';
import type { AppRequest } from './request.js';
import { DB } from './tokens.js';

/**
 * Makes a signed-in write safe to retry when the client sends an Idempotency-Key header.
 * The first request runs and its response is stored; a retry with the same key and body gets the
 * stored response; the same key with a different body is refused. Later milestones require the
 * header on POS, payment, inventory and device-command routes (spec §9).
 */
@Injectable()
export class IdempotencyInterceptor implements NestInterceptor {
  constructor(
    @Inject(DB) private readonly db: Database,
    @Inject(Reflector) private readonly reflector: Reflector,
  ) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const req = context.switchToHttp().getRequest<AppRequest>();
    const key = req.headers[IDEMPOTENCY_HEADER];
    if (
      typeof key !== 'string' &&
      this.reflector.get<boolean | undefined>(IDEMPOTENT_KEY, context.getHandler())
    )
      throw new AppError('idempotency_required');
    if (typeof key !== 'string' || !req.auth || req.method === 'GET') return next.handle();
    if (key.length < 8 || key.length > 200)
      throw new AppError('validation_failed', 'Idempotency-Key must be 8–200 characters.');

    const userId = req.auth.userId;
    const path = req.originalUrl.split('?')[0] ?? req.originalUrl;
    const requestHash = createHash('sha256')
      .update(JSON.stringify([req.method, path, req.headers[TENANT_HEADER] ?? null, bodyDigest(req.body)]))
      .digest('hex');
    const status =
      this.reflector.get<number | undefined>(HTTP_CODE_METADATA, context.getHandler()) ??
      (req.method === 'POST' ? 201 : 200);
    const res = context.switchToHttp().getResponse<Response>();

    return from(this.begin(userId, key, req.method, path, requestHash)).pipe(
      mergeMap((stored) => {
        if (stored) {
          res.status(stored.status);
          res.setHeader('Idempotent-Replayed', 'true');
          return of(stored.body);
        }
        return next.handle().pipe(
          mergeMap(async (body: unknown) => {
            await this.db
              .update(idempotencyKeys)
              .set({ status: 'completed', responseStatus: status, responseBody: body ?? null })
              .where(and(eq(idempotencyKeys.userId, userId), eq(idempotencyKeys.key, key)));
            return body;
          }),
          catchError(async (err: unknown) => {
            // A failed attempt leaves nothing behind, so the client can retry with the same key.
            await this.db
              .delete(idempotencyKeys)
              .where(and(eq(idempotencyKeys.userId, userId), eq(idempotencyKeys.key, key)));
            throw err;
          }),
        );
      }),
    );
  }

  private async begin(
    userId: string,
    key: string,
    method: string,
    path: string,
    requestHash: string,
  ): Promise<{ status: number; body: unknown } | null> {
    const inserted = await this.db
      .insert(idempotencyKeys)
      .values({ userId, key, method, path, requestHash })
      .onConflictDoNothing()
      .returning({ key: idempotencyKeys.key });
    if (inserted.length > 0) return null;
    const rows = await this.db
      .select()
      .from(idempotencyKeys)
      .where(and(eq(idempotencyKeys.userId, userId), eq(idempotencyKeys.key, key)));
    const row = rows[0];
    if (!row) return this.begin(userId, key, method, path, requestHash);
    if (row.requestHash !== requestHash) throw new AppError('idempotency_key_reused');
    if (row.status !== 'completed') throw new AppError('idempotency_in_progress');
    return { status: row.responseStatus ?? 200, body: row.responseBody };
  }
}

/** Raw uploads (images) are digested as bytes, not serialized as JSON arrays of numbers. */
function bodyDigest(body: unknown): unknown {
  return Buffer.isBuffer(body) ? { sha256: createHash('sha256').update(body).digest('hex') } : (body ?? null);
}
