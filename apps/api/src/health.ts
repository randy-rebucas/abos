import { Controller, Get, Inject } from '@nestjs/common';
import type { Database } from '@abos/database';
import { sql } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import { Public } from './common/decorators.js';
import { AppError } from './common/errors.js';
import { DB, REDIS } from './common/tokens.js';

@Controller('health')
export class HealthController {
  constructor(
    @Inject(DB) private readonly db: Database,
    @Inject(REDIS) private readonly redis: Redis,
  ) {}

  /** Readiness: the database and Redis answer. */
  @Public()
  @Get()
  async health() {
    try {
      await this.db.execute(sql`select 1`);
      await this.redis.ping();
    } catch {
      throw new AppError('internal_error', 'A dependency is not reachable.');
    }
    return { status: 'ok' as const };
  }
}
