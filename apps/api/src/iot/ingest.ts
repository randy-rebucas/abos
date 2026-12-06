import { Body, Controller, HttpCode, Inject, Param, Post, Req } from '@nestjs/common';
import { normalizeTelemetry, telemetryMessage, uuid } from '@abos/contracts';
import { type Database, withAnonymous } from '@abos/database';
import { hashToken } from '@abos/security';
import { sql } from 'drizzle-orm';
import type { z } from 'zod';
import { Public, RateLimit } from '../common/decorators.js';
import { AppError } from '../common/errors.js';
import type { AppRequest } from '../common/request.js';
import { DB } from '../common/tokens.js';
import { ZodPipe } from '../common/zod.pipe.js';

/**
 * `POST /devices/:id/telemetry` (spec §9) for devices and gateways that speak HTTP instead of MQTT.
 * The device signs in with HTTP Basic: its id as the user name and its secret as the password. The
 * readings go through the same validation (normalizeTelemetry) and the same database function
 * (app_device_ingest) as the MQTT path in apps/device-gateway.
 */
@Controller()
export class DeviceIngestController {
  constructor(@Inject(DB) private readonly db: Database) {}

  @Public()
  @RateLimit({ name: 'device-telemetry', limit: 1200, windowSeconds: 60, by: 'ip' })
  @Post('devices/:id/telemetry')
  @HttpCode(200)
  async ingest(
    @Param('id', new ZodPipe(uuid)) id: string,
    @Body(new ZodPipe(telemetryMessage)) body: z.infer<typeof telemetryMessage>,
    @Req() req: AppRequest,
  ) {
    const secret = basicSecret(req.headers.authorization, id);
    const receivedAt = new Date();
    return withAnonymous(this.db, async (tx) => {
      const auth = await tx.execute<{ tenant: string | null }>(
        sql`select app_device_authenticate(${id}::uuid, ${hashToken(secret)}) as tenant`,
      );
      if (!auth[0]?.tenant) throw new AppError('device_unauthorized');
      const { accepted, rejected } = normalizeTelemetry(body, receivedAt);
      const result = await tx.execute<{ r: { accepted: number } }>(sql`
        select app_device_ingest(${id}::uuid, ${JSON.stringify(accepted)}::jsonb,
          ${JSON.stringify(rejected.filter((r) => r.reason !== 'duplicate'))}::jsonb) as r`);
      return { accepted: result[0]!.r.accepted, rejected };
    });
  }
}

/** The secret from `Authorization: Basic base64(deviceId:secret)`; the user name must be this device. */
function basicSecret(header: string | undefined, deviceId: string): string {
  if (!header?.startsWith('Basic ')) throw new AppError('device_unauthorized');
  const decoded = Buffer.from(header.slice(6).trim(), 'base64').toString('utf8');
  const i = decoded.indexOf(':');
  if (i <= 0 || decoded.slice(0, i).toLowerCase() !== deviceId.toLowerCase())
    throw new AppError('device_unauthorized');
  const secret = decoded.slice(i + 1);
  if (secret.length < 16 || secret.length > 200) throw new AppError('device_unauthorized');
  return secret;
}
