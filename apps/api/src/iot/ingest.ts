import { Body, Controller, Get, HttpCode, Inject, Param, Post, Req } from '@nestjs/common';
import {
  type CommandMessage,
  commandAck,
  deviceStatusMessage,
  normalizeTelemetry,
  telemetryMessage,
  uuid,
} from '@abos/contracts';
import { type Database, type Tx, withAnonymous } from '@abos/database';
import { hashToken } from '@abos/security';
import { sql } from 'drizzle-orm';
import type { z } from 'zod';
import { Public, RateLimit } from '../common/decorators.js';
import { AppError } from '../common/errors.js';
import type { AppRequest } from '../common/request.js';
import { DB } from '../common/tokens.js';
import { ZodPipe } from '../common/zod.pipe.js';

const ackBody = commandAck.omit({ id: true });

/**
 * Device routes for devices and gateways that speak HTTP instead of MQTT (spec §9). The device signs in
 * with HTTP Basic: its id as the user name and its secret as the password.
 *
 * - `POST /devices/:id/telemetry`: readings, through the same validation (normalizeTelemetry) and
 *   database function (app_device_ingest) as the MQTT path in apps/device-gateway.
 * - `POST /devices/:id/status`: its status, outputs and overrides (Milestone 12b).
 * - `GET /devices/:id/commands/pending` and `POST /devices/:id/commands/:commandId/ack`: commands for an
 *   HTTP device, which polls for them (Milestone 12b, ADR-042); MQTT devices get them on their topic.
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
      await authenticate(tx, id, secret);
      const { accepted, rejected } = normalizeTelemetry(body, receivedAt);
      const result = await tx.execute<{ r: { accepted: number } }>(sql`
        select app_device_ingest(${id}::uuid, ${JSON.stringify(accepted)}::jsonb,
          ${JSON.stringify(rejected.filter((r) => r.reason !== 'duplicate'))}::jsonb) as r`);
      return { accepted: result[0]!.r.accepted, rejected };
    });
  }

  @Public()
  @RateLimit({ name: 'device-status', limit: 240, windowSeconds: 60, by: 'ip' })
  @Post('devices/:id/status')
  @HttpCode(200)
  async status(
    @Param('id', new ZodPipe(uuid)) id: string,
    @Body(new ZodPipe(deviceStatusMessage)) body: z.infer<typeof deviceStatusMessage>,
    @Req() req: AppRequest,
  ) {
    const secret = basicSecret(req.headers.authorization, id);
    return withAnonymous(this.db, async (tx) => {
      await authenticate(tx, id, secret);
      await tx.execute(sql`select app_device_report_status(${id}::uuid, ${JSON.stringify(body)}::jsonb)`);
      return { accepted: true };
    });
  }

  @Public()
  @RateLimit({ name: 'device-commands', limit: 240, windowSeconds: 60, by: 'ip' })
  @Get('devices/:id/commands/pending')
  async pending(
    @Param('id', new ZodPipe(uuid)) id: string,
    @Req() req: AppRequest,
  ): Promise<{ items: CommandMessage[] }> {
    const secret = basicSecret(req.headers.authorization, id);
    return withAnonymous(this.db, async (tx) => {
      await authenticate(tx, id, secret);
      const rows = await tx.execute<{
        id: string;
        output: string | null;
        kind: CommandMessage['kind'];
        params: Record<string, unknown>;
        expires_at: string;
      }>(sql`select * from app_device_commands_take(${id}::uuid)`);
      return {
        items: rows.map((r) => ({
          id: r.id,
          kind: r.kind,
          output: r.output,
          params: r.params,
          expiresAt: new Date(r.expires_at).toISOString(),
        })),
      };
    });
  }

  @Public()
  @RateLimit({ name: 'device-commands', limit: 240, windowSeconds: 60, by: 'ip' })
  @Post('devices/:id/commands/:commandId/ack')
  @HttpCode(200)
  async ack(
    @Param('id', new ZodPipe(uuid)) id: string,
    @Param('commandId', new ZodPipe(uuid)) commandId: string,
    @Body(new ZodPipe(ackBody)) body: z.infer<typeof ackBody>,
    @Req() req: AppRequest,
  ) {
    const secret = basicSecret(req.headers.authorization, id);
    return withAnonymous(this.db, async (tx) => {
      await authenticate(tx, id, secret);
      const rows = await tx.execute<{ status: string }>(sql`
        select app_device_command_ack(${id}::uuid, ${commandId}::uuid,
          ${JSON.stringify({ ...body, id: commandId })}::jsonb) as status`);
      return { status: rows[0]!.status };
    });
  }
}

async function authenticate(tx: Tx, id: string, secret: string): Promise<void> {
  const auth = await tx.execute<{ tenant: string | null }>(
    sql`select app_device_authenticate(${id}::uuid, ${hashToken(secret)}) as tenant`,
  );
  if (!auth[0]?.tenant) throw new AppError('device_unauthorized');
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
