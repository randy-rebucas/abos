import { randomBytes, timingSafeEqual } from 'node:crypto';
import {
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  Post,
  Req,
} from '@nestjs/common';
import { setupRequest } from '@abos/contracts';
import type { Database } from '@abos/database';
import { hash as argonHash } from '@node-rs/argon2';
import { sql } from 'drizzle-orm';
import type { z } from 'zod';
import type { AppConfig } from '../config.js';
import { Public, RateLimit } from '../common/decorators.js';
import { AppError } from '../common/errors.js';
import { type AppRequest, clientIp, userAgent } from '../common/request.js';
import { CONFIG, DB } from '../common/tokens.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { AuthService } from './auth.service.js';

type SetupInput = z.infer<typeof setupRequest>;

/**
 * First-run setup: creates the installation's first super admin (platform_admin, ADR-006).
 *
 * Open only while no platform admin with a confirmed email exists, and only with the setup code:
 * SETUP_TOKEN in production, or a code the API makes and prints to its own log at start-up in
 * development, so whoever reaches the site first cannot take it over. The account starts
 * unverified and gets the usual confirmation email; the control plane opens for it once the email
 * is confirmed and two-step sign-in is on. Later staff are added with `pnpm platform:grant`.
 */
@Injectable()
export class SetupService implements OnApplicationBootstrap {
  private readonly logger = new Logger('Setup');
  private code: string | null;
  private announced = false;

  constructor(
    @Inject(DB) private readonly db: Database,
    @Inject(CONFIG) private readonly config: AppConfig,
    @Inject(AuthService) private readonly auth: AuthService,
  ) {
    this.code =
      config.SETUP_TOKEN ?? (config.NODE_ENV === 'production' ? null : randomBytes(9).toString('base64url'));
  }

  async onApplicationBootstrap(): Promise<void> {
    try {
      if (await this.needed()) this.announce();
    } catch (e) {
      this.logger.warn(`Could not check first-run setup: ${String(e)}`);
    }
  }

  /** Prints where to set up, once, to the server's own log (never to the browser). */
  private announce(): void {
    if (this.announced) return;
    this.announced = true;
    if (this.code === null)
      this.logger.warn('First-run setup is needed, but SETUP_TOKEN is not set. Set it and restart the API.');
    else if (!this.config.SETUP_TOKEN)
      this.logger.log(
        `First-run setup is needed. Open ${this.config.WEB_ADMIN_URL}/setup and enter the setup code: ${this.code}`,
      );
    else
      this.logger.log(`First-run setup is needed. Open ${this.config.WEB_ADMIN_URL}/setup with SETUP_TOKEN.`);
  }

  /** Whether setup is open. The first time it is found open (say after a database reset), the
   * setup code is printed to the API's log. */
  async needed(): Promise<boolean> {
    const rows = await this.db.execute<{ needed: boolean }>(sql`select app_setup_needed() as needed`);
    const needed = rows[0]!.needed;
    if (needed) this.announce();
    return needed;
  }

  async run(input: SetupInput, req: AppRequest): Promise<void> {
    if (!(await this.needed())) throw new AppError('setup_complete');
    if (this.code === null)
      throw new AppError('setup_code_invalid', 'Set SETUP_TOKEN on the server and restart the API first.');
    const a = Buffer.from(input.code);
    const b = Buffer.from(this.code);
    if (a.length !== b.length || !timingSafeEqual(a, b)) throw new AppError('setup_code_invalid');

    const passwordHash = await argonHash(input.password);
    const meta = { ip: clientIp(req), userAgent: userAgent(req) };
    await this.db.transaction(async (tx) => {
      const userId = await this.auth.createAccount(tx, input.email, input.name, passwordHash, meta);
      if (!userId)
        throw new AppError(
          'email_taken',
          'That email already has an account. Use another, or grant it with pnpm platform:grant.',
        );
      await tx.execute(sql`select app_setup_platform_admin(${userId}::uuid, ${meta.ip})`);
    });
  }
}

@Controller('setup')
export class SetupController {
  constructor(@Inject(SetupService) private readonly setup: SetupService) {}

  @Public()
  @Get()
  async status() {
    return { needed: await this.setup.needed() };
  }

  @Public()
  @RateLimit({ name: 'setup', limit: 10, windowSeconds: 3600, by: 'ip' })
  @Post()
  @HttpCode(202)
  async run(@Body(new ZodPipe(setupRequest)) body: SetupInput, @Req() req: AppRequest) {
    await this.setup.run(body, req);
    return { status: 'verification_sent' as const };
  }
}
