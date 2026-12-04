import { type ArgumentsHost, Catch, type ExceptionFilter, HttpException, Logger } from '@nestjs/common';
import type { ErrorBody } from '@abos/contracts';
import type { Response } from 'express';
import { AppError, fromDatabaseError } from './errors.js';

/** Every error leaves the API as `{ error: { code, message, details? } }`. */
@Catch()
export class ErrorFilter implements ExceptionFilter {
  private readonly logger = new Logger('ErrorFilter');

  catch(exception: unknown, host: ArgumentsHost): void {
    const res = host.switchToHttp().getResponse<Response>();
    const err = this.toAppError(exception);
    if (err.status >= 500)
      this.logger.error(exception instanceof Error ? exception.stack : String(exception));
    const body: ErrorBody = { error: { code: err.code, message: err.message } };
    if (err.details !== undefined) body.error.details = err.details;
    if (!res.headersSent) res.status(err.status).json(body);
  }

  private toAppError(e: unknown): AppError {
    if (e instanceof AppError) return e;
    const db = fromDatabaseError(e);
    if (db) return db;
    const bodyParser = (e as { type?: string }).type;
    if (bodyParser === 'entity.parse.failed')
      return new AppError('validation_failed', 'The body is not valid JSON.');
    if (bodyParser === 'entity.too.large') return new AppError('validation_failed', 'The body is too large.');
    if (e instanceof HttpException) {
      const status = e.getStatus();
      if (status === 404) return new AppError('not_found');
      if (status === 401) return new AppError('unauthenticated');
      if (status === 403) return new AppError('forbidden');
      if (status === 413 || status === 400) return new AppError('validation_failed', e.message);
    }
    return new AppError('internal_error');
  }
}
