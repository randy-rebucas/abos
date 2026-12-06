import {
  Body,
  Controller,
  Get,
  Inject,
  Injectable,
  Param,
  Patch,
  Post,
  Put,
  Query,
  Req,
} from '@nestjs/common';
import {
  assignDeviceRequest,
  type CalibrationView,
  createDeviceRequest,
  type Device,
  deviceQuery,
  deviceStatusMessage,
  deviceTopic,
  type IssuedCredential,
  isWaterMetric,
  METRICS,
  recordCalibrationRequest,
  seriesResolution,
  type TelemetrySeries,
  telemetryQuery,
  updateDeviceRequest,
  uuid,
} from '@abos/contracts';
import { appendAudit, type Tx } from '@abos/database';
import { hashToken, randomToken } from '@abos/security';
import { sql } from 'drizzle-orm';
import type { z } from 'zod';
import type { AppConfig } from '../config.js';
import { AppError } from '../common/errors.js';
import type { AppRequest } from '../common/request.js';
import { type TenantCtx, TenantScope } from '../common/tenant-scope.js';
import { CONFIG } from '../common/tokens.js';
import { ZodPipe } from '../common/zod.pipe.js';
import {
  calibration,
  type CalibrationRow,
  currentCalibrations,
  cursorId,
  IOT,
  IOT_READ,
  isStale,
  iso,
  latestReadings,
  num,
  SUMMARY_COLUMNS,
  summary,
  type SummaryRow,
} from './common.js';
import { firmwareOf, outputsOf } from './control.js';

/**
 * Devices (spec §3.13; Milestone 12a, ADR-041): registration, credentials, the tank a device is on,
 * calibrations and its readings. A device signs in with its id and a secret that ABOS shows once
 * and stores only as a hash; rotating issues a new one and revokes the old.
 */

type DeviceRow = SummaryRow & {
  manufacturer: string | null;
  model: string | null;
  serial_number: string | null;
  notes: string | null;
  last_status: Record<string, unknown> | null;
  last_status_at: string | null;
  last_fault_reason: string | null;
  last_fault_metric: string | null;
  last_fault_at: string | null;
  created_at: string;
  updated_at: string;
};

@Injectable()
export class DevicesService {
  constructor(
    @Inject(TenantScope) private readonly scope: TenantScope,
    @Inject(CONFIG) private readonly config: AppConfig,
  ) {}

  list(req: AppRequest, q: z.infer<typeof deviceQuery>) {
    const cursor = cursorId(q.cursor);
    return this.scope.run(
      req,
      IOT_READ,
      async (tx, ctx) => {
        const term = q.q ? `%${q.q.replace(/[\\%_]/g, (c) => `\\${c}`)}%` : null;
        const rows = await tx.execute<SummaryRow>(sql`
          select ${SUMMARY_COLUMNS}
          from devices d left join tanks t on t.id = d.tank_id
          where d.tenant_id = ${ctx.tenantId}::uuid
            ${q.status ? sql`and d.status = ${q.status}` : sql`and d.status <> 'retired'`}
            ${q.tankId ? sql`and d.tank_id = ${q.tankId}::uuid` : sql``}
            ${term ? sql`and (d.name ilike ${term} or d.serial_number ilike ${term} or t.code ilike ${term})` : sql``}
            ${cursor ? sql`and d.id < ${cursor}::uuid` : sql``}
          order by d.id desc
          limit ${q.limit + 1}`);
        const page = rows.slice(0, q.limit).map(summary);
        return { items: page, nextCursor: rows.length > q.limit ? (page.at(-1)?.id ?? null) : null };
      },
      IOT,
    );
  }

  create(req: AppRequest, input: z.infer<typeof createDeviceRequest>): Promise<Device> {
    return this.scope.run(
      req,
      'iot.manage',
      async (tx, ctx) => {
        const rows = await tx.execute<{ id: string }>(sql`
          insert into devices (tenant_id, name, kind, transport, manufacturer, model, serial_number, notes,
                               stale_after_minutes, created_by)
          values (${ctx.tenantId}::uuid, ${input.name}, ${input.kind}, ${input.transport}, ${input.manufacturer},
                  ${input.model}, ${input.serialNumber}, ${input.notes}, ${input.staleAfterMinutes}, ${ctx.userId}::uuid)
          returning id`);
        const id = rows[0]!.id;
        await appendAudit(tx, {
          tenantId: ctx.tenantId,
          actorUserId: ctx.userId,
          action: 'device.registered',
          entityType: 'device',
          entityId: id,
          metadata: { name: input.name, kind: input.kind, transport: input.transport },
          ip: ctx.ip,
        });
        if (input.tankId) await this.placeOn(tx, ctx, id, input.tankId);
        return this.view(tx, ctx, id);
      },
      IOT,
    );
  }

  get(req: AppRequest, id: string): Promise<Device> {
    return this.scope.run(req, IOT_READ, (tx, ctx) => this.view(tx, ctx, id), IOT);
  }

  update(req: AppRequest, id: string, input: z.infer<typeof updateDeviceRequest>): Promise<Device> {
    return this.scope.run(
      req,
      'iot.manage',
      async (tx, ctx) => {
        const cur = await this.row(tx, ctx, id);
        if (cur.status === 'retired') throw new AppError('invalid_status', 'This device is retired.');
        if (input.status === 'retired') {
          // Retiring takes the device off its tank and revokes its credential: it can never sign in again.
          if (cur.tank_id) await this.placeOn(tx, ctx, id, null);
          await this.revokeActive(tx, ctx, id);
        }
        const sets = [
          input.name !== undefined ? sql`name = ${input.name}` : null,
          input.manufacturer !== undefined ? sql`manufacturer = ${input.manufacturer}` : null,
          input.model !== undefined ? sql`model = ${input.model}` : null,
          input.serialNumber !== undefined ? sql`serial_number = ${input.serialNumber}` : null,
          input.notes !== undefined ? sql`notes = ${input.notes}` : null,
          input.staleAfterMinutes !== undefined
            ? sql`stale_after_minutes = ${input.staleAfterMinutes}`
            : null,
          input.status !== undefined ? sql`status = ${input.status}` : null,
          input.status !== undefined && input.status !== 'active' ? sql`online = null` : null,
        ].filter((s) => s !== null);
        if (sets.length > 0)
          await tx.execute(sql`
            update devices set ${sql.join(sets, sql`, `)}, updated_at = now()
            where tenant_id = ${ctx.tenantId}::uuid and id = ${id}::uuid`);
        if (input.status !== undefined && input.status !== 'active') await this.clearNoData(tx, ctx, id);
        await appendAudit(tx, {
          tenantId: ctx.tenantId,
          actorUserId: ctx.userId,
          action: input.status && input.status !== cur.status ? `device.${input.status}` : 'device.updated',
          entityType: 'device',
          entityId: id,
          metadata: { changes: input },
          ip: ctx.ip,
        });
        return this.view(tx, ctx, id);
      },
      IOT,
    );
  }

  /** A new secret (shown once); any earlier one stops working. */
  issueCredential(req: AppRequest, id: string): Promise<IssuedCredential> {
    return this.scope.run(
      req,
      'iot.manage',
      async (tx, ctx) => {
        const cur = await this.row(tx, ctx, id);
        if (cur.status === 'retired') throw new AppError('invalid_status', 'This device is retired.');
        const revoked = await this.revokeActive(tx, ctx, id);
        const secret = randomToken(32);
        const rows = await tx.execute<{ id: string }>(sql`
          insert into device_credentials (tenant_id, device_id, secret_hash, hint, created_by)
          values (${ctx.tenantId}::uuid, ${id}::uuid, ${hashToken(secret)}, ${secret.slice(-4)}, ${ctx.userId}::uuid)
          returning id`);
        await appendAudit(tx, {
          tenantId: ctx.tenantId,
          actorUserId: ctx.userId,
          action: revoked ? 'device.credential_rotated' : 'device.credential_issued',
          entityType: 'device',
          entityId: id,
          metadata: { credentialId: rows[0]!.id },
          ip: ctx.ip,
        });
        const device = await this.view(tx, ctx, id);
        return { credential: device.credential!, username: id, secret };
      },
      IOT,
    );
  }

  revokeCredential(req: AppRequest, id: string): Promise<Device> {
    return this.scope.run(
      req,
      'iot.manage',
      async (tx, ctx) => {
        await this.row(tx, ctx, id);
        if (!(await this.revokeActive(tx, ctx, id)))
          throw new AppError('invalid_status', 'This device has no active credential.');
        await appendAudit(tx, {
          tenantId: ctx.tenantId,
          actorUserId: ctx.userId,
          action: 'device.credential_revoked',
          entityType: 'device',
          entityId: id,
          metadata: {},
          ip: ctx.ip,
        });
        return this.view(tx, ctx, id);
      },
      IOT,
    );
  }

  assign(req: AppRequest, id: string, input: z.infer<typeof assignDeviceRequest>): Promise<Device> {
    return this.scope.run(
      req,
      'iot.manage',
      async (tx, ctx) => {
        const cur = await this.row(tx, ctx, id);
        if (cur.status === 'retired') throw new AppError('invalid_status', 'This device is retired.');
        if (cur.tank_id === input.tankId) return this.view(tx, ctx, id);
        await this.placeOn(tx, ctx, id, input.tankId);
        return this.view(tx, ctx, id);
      },
      IOT,
    );
  }

  status(req: AppRequest, id: string) {
    return this.scope.run(
      req,
      IOT_READ,
      async (tx, ctx) => {
        const r = await this.row(tx, ctx, id);
        return {
          id: r.id,
          status: r.status,
          online: r.online,
          lastSeenAt: r.last_seen_at ? iso(r.last_seen_at) : null,
          stale: isStale(r),
          firmwareVersion: r.firmware_version,
          lastStatus: statusOf(r.last_status),
          lastStatusAt: r.last_status_at ? iso(r.last_status_at) : null,
        };
      },
      IOT,
    );
  }

  calibrate(
    req: AppRequest,
    id: string,
    input: z.infer<typeof recordCalibrationRequest>,
  ): Promise<CalibrationView> {
    return this.scope.run(
      req,
      ['iot.calibrate', 'iot.manage'],
      async (tx, ctx) => {
        const cur = await this.row(tx, ctx, id);
        if (cur.status === 'retired') throw new AppError('invalid_status', 'This device is retired.');
        const at = input.calibratedAt ?? new Date().toISOString();
        if (new Date(at).getTime() > Date.now() + 60_000)
          throw new AppError('validation_failed', 'The time is in the future.');
        const offset = Math.round((input.referenceValue - input.measuredValue) * 10_000) / 10_000;
        const rows = await tx.execute<{ id: string }>(sql`
          insert into device_calibrations (tenant_id, device_id, metric, reference_value, measured_value, offset_value,
                                           calibrated_at, due_on, note, recorded_by)
          values (${ctx.tenantId}::uuid, ${id}::uuid, ${input.metric}, ${input.referenceValue}, ${input.measuredValue},
                  ${input.referenceValue}::numeric(14,4) - ${input.measuredValue}::numeric(14,4), ${at}::timestamptz,
                  ${input.dueOn}::date, ${input.note}, ${ctx.userId}::uuid)
          returning id`);
        const calId = rows[0]!.id;
        await appendAudit(tx, {
          tenantId: ctx.tenantId,
          actorUserId: ctx.userId,
          action: 'device.calibrated',
          entityType: 'device',
          entityId: id,
          metadata: { calibrationId: calId, metric: input.metric, offset, dueOn: input.dueOn },
          ip: ctx.ip,
        });
        const list = await this.calibrationRows(tx, ctx, id, sql`and c.id = ${calId}::uuid`);
        return list[0]!;
      },
      IOT,
    );
  }

  calibrations(req: AppRequest, id: string) {
    return this.scope.run(
      req,
      IOT_READ,
      async (tx, ctx) => {
        await this.row(tx, ctx, id);
        return { items: await this.calibrationRows(tx, ctx, id, sql``) };
      },
      IOT,
    );
  }

  telemetry(req: AppRequest, id: string, q: z.infer<typeof telemetryQuery>): Promise<TelemetrySeries> {
    return this.scope.run(
      req,
      IOT_READ,
      async (tx, ctx) => {
        const device = await this.row(tx, ctx, id);
        const to = q.to ? new Date(q.to) : new Date();
        const from = q.from ? new Date(q.from) : new Date(to.getTime() - 86_400_000);
        if (from >= to) throw new AppError('validation_failed', 'The start must be before the end.');
        if (to.getTime() - from.getTime() > 3 * 366 * 86_400_000)
          throw new AppError('validation_failed', 'Ask for at most three years.');
        const resolution = seriesResolution(q.resolution, from, to);
        let points: TelemetrySeries['points'];
        if (resolution === 'raw') {
          const rows = await tx.execute<{ measured_at: string; value: string }>(sql`
            select measured_at, value from device_telemetry
            where tenant_id = ${ctx.tenantId}::uuid and device_id = ${id}::uuid and metric = ${q.metric}
              and measured_at >= ${from.toISOString()}::timestamptz and measured_at <= ${to.toISOString()}::timestamptz
            order by measured_at desc limit 5000`);
          points = rows.reverse().map((r) => {
            const v = Number(r.value);
            return { t: iso(r.measured_at), avg: v, min: v, max: v, count: 1 };
          });
        } else {
          const table = resolution === 'hour' ? sql`device_telemetry_hourly` : sql`device_telemetry_daily`;
          const lower =
            resolution === 'hour'
              ? sql`${from.toISOString()}::timestamptz`
              : sql`${from.toISOString().slice(0, 10)}::date`;
          const upper =
            resolution === 'hour'
              ? sql`${to.toISOString()}::timestamptz`
              : sql`${to.toISOString().slice(0, 10)}::date`;
          const rows = await tx.execute<{
            bucket: string;
            count: number;
            sum: string;
            min_value: string;
            max_value: string;
          }>(sql`
            select bucket, count, sum, min_value, max_value from ${table}
            where tenant_id = ${ctx.tenantId}::uuid and device_id = ${id}::uuid and metric = ${q.metric}
              and bucket >= ${lower} and bucket <= ${upper}
            order by bucket`);
          points = rows.map((r) => ({
            t: resolution === 'hour' ? iso(r.bucket) : `${String(r.bucket).slice(0, 10)}T00:00:00.000Z`,
            avg: Math.round((Number(r.sum) / r.count) * 10_000) / 10_000,
            min: Number(r.min_value),
            max: Number(r.max_value),
            count: r.count,
          }));
        }
        return {
          deviceId: id,
          metric: q.metric,
          unit: METRICS[q.metric].unit,
          resolution,
          from: from.toISOString(),
          to: to.toISOString(),
          points,
          range: device.tank_id ? await rangeNow(tx, ctx, device.tank_id, q.metric) : null,
        };
      },
      IOT,
    );
  }

  // ---------------------------------------------------------------------------------------------

  private async row(tx: Tx, ctx: TenantCtx, id: string): Promise<DeviceRow> {
    const rows = await tx.execute<DeviceRow>(sql`
      select ${SUMMARY_COLUMNS}, d.manufacturer, d.model, d.serial_number, d.notes, d.last_status,
        d.last_status_at, d.last_fault_reason, d.last_fault_metric, d.last_fault_at, d.created_at, d.updated_at
      from devices d left join tanks t on t.id = d.tank_id
      where d.tenant_id = ${ctx.tenantId}::uuid and d.id = ${id}::uuid`);
    const r = rows[0];
    if (!r) throw new AppError('not_found', 'Device not found.');
    return r;
  }

  private async view(tx: Tx, ctx: TenantCtx, id: string): Promise<Device> {
    const r = await this.row(tx, ctx, id);
    const cred = await tx.execute<{
      id: string;
      hint: string;
      created_at: string;
      created_by_name: string | null;
      last_used_at: string | null;
    }>(sql`
      select c.id, c.hint, c.created_at, c.last_used_at, u.name as created_by_name
      from device_credentials c left join users u on u.id = c.created_by
      where c.tenant_id = ${ctx.tenantId}::uuid and c.device_id = ${id}::uuid and c.revoked_at is null`);
    const assignments = await tx.execute<{
      tank_id: string;
      code: string;
      name: string;
      from_at: string;
      to_at: string | null;
      by_name: string | null;
    }>(sql`
      select a.tank_id, t.code, t.name, a.from_at, a.to_at, u.name as by_name
      from device_assignments a join tanks t on t.id = a.tank_id left join users u on u.id = a.assigned_by
      where a.tenant_id = ${ctx.tenantId}::uuid and a.device_id = ${id}::uuid
      order by a.from_at desc limit 20`);
    const latest = (await latestReadings(tx, ctx, [id])).get(id) ?? [];
    const c = cred[0];
    const api = (this.config.PUBLIC_API_URL ?? `http://127.0.0.1:${this.config.API_PORT}/api/v1`).replace(
      /\/$/,
      '',
    );
    return {
      ...summary(r),
      manufacturer: r.manufacturer,
      model: r.model,
      serialNumber: r.serial_number,
      notes: r.notes,
      staleAfterMinutes: r.stale_after_minutes,
      lastStatus: statusOf(r.last_status),
      lastStatusAt: r.last_status_at ? iso(r.last_status_at) : null,
      lastFault:
        r.last_fault_at && r.last_fault_reason
          ? { reason: r.last_fault_reason, metric: r.last_fault_metric, at: iso(r.last_fault_at) }
          : null,
      credential: c
        ? {
            id: c.id,
            hint: c.hint,
            createdAt: iso(c.created_at),
            createdByName: c.created_by_name,
            lastUsedAt: c.last_used_at ? iso(c.last_used_at) : null,
          }
        : null,
      calibrations: await currentCalibrations(tx, ctx, id),
      latest,
      connection: {
        username: id,
        mqttUrl: this.config.MQTT_PUBLIC_URL ?? null,
        telemetryTopic: deviceTopic(ctx.tenantId, id, 'telemetry'),
        statusTopic: deviceTopic(ctx.tenantId, id, 'status'),
        commandsTopic: deviceTopic(ctx.tenantId, id, 'commands'),
        ackTopic: deviceTopic(ctx.tenantId, id, 'commands/ack'),
        httpUrl: `${api}/devices/${id}/telemetry`,
      },
      assignments: assignments.map((a) => ({
        tank: { id: a.tank_id, code: a.code, name: a.name },
        from: iso(a.from_at),
        to: a.to_at ? iso(a.to_at) : null,
        byName: a.by_name,
      })),
      outputs: await outputsOf(tx, ctx, id),
      firmware: await firmwareOf(tx, ctx, id),
      createdAt: iso(r.created_at),
      updatedAt: iso(r.updated_at),
    };
  }

  /** Ends the current placement (clearing a "no data" alert) and, with a tank, starts a new one. */
  private async placeOn(tx: Tx, ctx: TenantCtx, id: string, tankId: string | null): Promise<void> {
    await tx.execute(sql`
      update device_assignments set to_at = now(), ended_by = ${ctx.userId}::uuid
      where tenant_id = ${ctx.tenantId}::uuid and device_id = ${id}::uuid and to_at is null`);
    await this.clearNoData(tx, ctx, id);
    if (tankId) {
      const tank = await tx.execute<{ status: string }>(sql`
        select status from tanks where tenant_id = ${ctx.tenantId}::uuid and id = ${tankId}::uuid`);
      if (!tank[0]) throw new AppError('not_found', 'Tank not found.');
      if (tank[0].status !== 'active') throw new AppError('validation_failed', 'That tank is retired.');
      await tx.execute(sql`
        insert into device_assignments (tenant_id, device_id, tank_id, assigned_by)
        values (${ctx.tenantId}::uuid, ${id}::uuid, ${tankId}::uuid, ${ctx.userId}::uuid)`);
    }
    await tx.execute(sql`
      update devices set tank_id = ${tankId}::uuid, assigned_at = ${tankId ? sql`now()` : sql`null`}, updated_at = now()
      where tenant_id = ${ctx.tenantId}::uuid and id = ${id}::uuid`);
    await appendAudit(tx, {
      tenantId: ctx.tenantId,
      actorUserId: ctx.userId,
      action: tankId ? 'device.placed' : 'device.removed_from_tank',
      entityType: 'device',
      entityId: id,
      metadata: { tankId },
      ip: ctx.ip,
    });
  }

  private async clearNoData(tx: Tx, ctx: TenantCtx, id: string): Promise<void> {
    await tx.execute(sql`
      update device_alerts set cleared_at = now(), updated_at = now()
      where tenant_id = ${ctx.tenantId}::uuid and device_id = ${id}::uuid and kind = 'no_data'
        and status in ('open','acknowledged') and cleared_at is null`);
  }

  private async revokeActive(tx: Tx, ctx: TenantCtx, id: string): Promise<boolean> {
    const rows = await tx.execute<{ id: string }>(sql`
      update device_credentials set revoked_at = now(), revoked_by = ${ctx.userId}::uuid
      where tenant_id = ${ctx.tenantId}::uuid and device_id = ${id}::uuid and revoked_at is null
      returning id`);
    return rows.length > 0;
  }

  private async calibrationRows(tx: Tx, ctx: TenantCtx, id: string, where: ReturnType<typeof sql>) {
    const rows = await tx.execute<CalibrationRow>(sql`
      select c.*, u.name as recorded_by_name,
        (c.due_on is not null and c.due_on < (now() at time zone 'UTC')::date) as overdue
      from device_calibrations c left join users u on u.id = c.recorded_by
      where c.tenant_id = ${ctx.tenantId}::uuid and c.device_id = ${id}::uuid ${where}
      order by c.calibrated_at desc, c.id desc limit 200`);
    return rows.map(calibration);
  }
}

/** The stored status message, as the contract shapes it (anything else is dropped). */
function statusOf(raw: Record<string, unknown> | null) {
  if (!raw) return null;
  const parsed = deviceStatusMessage.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

/** A tank's range for a metric now: the effective water range, or the shop's sensor limit. */
export async function rangeNow(
  tx: Tx,
  ctx: Pick<TenantCtx, 'tenantId'>,
  tankId: string,
  metric: keyof typeof METRICS,
): Promise<{ min: number | null; max: number | null } | null> {
  if (metric === 'leak') return null;
  if (isWaterMetric(metric)) {
    const rows = await tx.execute<{ range_min: string | null; range_max: string | null }>(sql`
      select range_min, range_max from app_tank_water_range(${ctx.tenantId}::uuid, ${tankId}::uuid, ${metric})`);
    const r = rows[0];
    return r && r.range_min !== null ? { min: num(r.range_min), max: num(r.range_max) } : null;
  }
  const rows = await tx.execute<{ min_value: string | null; max_value: string | null }>(sql`
    select min_value, max_value from tank_sensor_limits
    where tenant_id = ${ctx.tenantId}::uuid and tank_id = ${tankId}::uuid and metric = ${metric}`);
  const r = rows[0];
  return r ? { min: num(r.min_value), max: num(r.max_value) } : null;
}

@Controller()
export class DevicesController {
  constructor(@Inject(DevicesService) private readonly svc: DevicesService) {}

  @Get('devices')
  list(@Query(new ZodPipe(deviceQuery)) q: z.infer<typeof deviceQuery>, @Req() req: AppRequest) {
    return this.svc.list(req, q);
  }

  @Post('devices')
  create(
    @Body(new ZodPipe(createDeviceRequest)) body: z.infer<typeof createDeviceRequest>,
    @Req() req: AppRequest,
  ) {
    return this.svc.create(req, body);
  }

  @Get('devices/:id')
  get(@Param('id', new ZodPipe(uuid)) id: string, @Req() req: AppRequest) {
    return this.svc.get(req, id);
  }

  @Patch('devices/:id')
  update(
    @Param('id', new ZodPipe(uuid)) id: string,
    @Body(new ZodPipe(updateDeviceRequest)) body: z.infer<typeof updateDeviceRequest>,
    @Req() req: AppRequest,
  ) {
    return this.svc.update(req, id, body);
  }

  @Get('devices/:id/status')
  status(@Param('id', new ZodPipe(uuid)) id: string, @Req() req: AppRequest) {
    return this.svc.status(req, id);
  }

  @Post('devices/:id/credentials')
  issue(@Param('id', new ZodPipe(uuid)) id: string, @Req() req: AppRequest) {
    return this.svc.issueCredential(req, id);
  }

  @Post('devices/:id/credentials/revoke')
  revoke(@Param('id', new ZodPipe(uuid)) id: string, @Req() req: AppRequest) {
    return this.svc.revokeCredential(req, id);
  }

  @Put('devices/:id/tank')
  assign(
    @Param('id', new ZodPipe(uuid)) id: string,
    @Body(new ZodPipe(assignDeviceRequest)) body: z.infer<typeof assignDeviceRequest>,
    @Req() req: AppRequest,
  ) {
    return this.svc.assign(req, id, body);
  }

  @Get('devices/:id/calibrations')
  calibrations(@Param('id', new ZodPipe(uuid)) id: string, @Req() req: AppRequest) {
    return this.svc.calibrations(req, id);
  }

  @Post('devices/:id/calibrations')
  calibrate(
    @Param('id', new ZodPipe(uuid)) id: string,
    @Body(new ZodPipe(recordCalibrationRequest)) body: z.infer<typeof recordCalibrationRequest>,
    @Req() req: AppRequest,
  ) {
    return this.svc.calibrate(req, id, body);
  }

  @Get('devices/:id/telemetry')
  telemetry(
    @Param('id', new ZodPipe(uuid)) id: string,
    @Query(new ZodPipe(telemetryQuery)) q: z.infer<typeof telemetryQuery>,
    @Req() req: AppRequest,
  ) {
    return this.svc.telemetry(req, id, q);
  }
}
