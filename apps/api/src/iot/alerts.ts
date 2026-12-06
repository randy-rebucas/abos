import { Body, Controller, Get, Inject, Injectable, Param, Post, Put, Query, Req } from '@nestjs/common';
import {
  alertQuery,
  type DeviceAlert,
  type IotSettings,
  METRICS,
  type Metric,
  resolveAlertRequest,
  setSensorLimitsRequest,
  type TankSensors,
  updateIotSettingsRequest,
  uuid,
} from '@abos/contracts';
import { appendAudit, type Tx } from '@abos/database';
import { sql } from 'drizzle-orm';
import type { z } from 'zod';
import { AppError } from '../common/errors.js';
import type { AppRequest } from '../common/request.js';
import { type TenantCtx, TenantScope } from '../common/tenant-scope.js';
import { ZodPipe } from '../common/zod.pipe.js';
import {
  cursorId,
  IOT,
  IOT_READ,
  iotSettingsOf,
  iso,
  latestReadings,
  num,
  SUMMARY_COLUMNS,
  summary,
  type SummaryRow,
} from './common.js';

/**
 * Device alerts (spec Workflow D; Milestone 12a, ADR-041). The database opens them once a breach is
 * confirmed (app_device_ingest) or a device goes quiet (app_iot_freshness) and emails the people who
 * handle alerts. Here people see them, acknowledge them, and resolve them with what they did.
 * Also the tank's sensor panel, the shop's limits for level, flow and pump power, and the
 * confirmation settings.
 */

type AlertRow = {
  id: string;
  kind: DeviceAlert['kind'];
  status: DeviceAlert['status'];
  tank_id: string | null;
  tank_code: string | null;
  tank_name: string | null;
  device_id: string | null;
  device_name: string | null;
  metric: Metric | null;
  direction: DeviceAlert['direction'];
  range_min: string | null;
  range_max: string | null;
  first_value: string | null;
  last_value: string | null;
  readings: number;
  confirmation: DeviceAlert['confirmation'];
  unverified_sensor: boolean;
  opened_at: string;
  last_reading_at: string | null;
  cleared_at: string | null;
  acknowledged_at: string | null;
  acknowledged_by_name: string | null;
  resolved_at: string | null;
  resolved_by_name: string | null;
  resolution_note: string | null;
};

const ALERT_SELECT = sql`
  select a.*, t.code as tank_code, t.name as tank_name, d.name as device_name,
    ua.name as acknowledged_by_name, ur.name as resolved_by_name
  from device_alerts a
  left join tanks t on t.id = a.tank_id
  left join devices d on d.id = a.device_id
  left join users ua on ua.id = a.acknowledged_by
  left join users ur on ur.id = a.resolved_by`;

function alert(r: AlertRow): DeviceAlert {
  return {
    id: r.id,
    kind: r.kind,
    status: r.status,
    tank: r.tank_id ? { id: r.tank_id, code: r.tank_code!, name: r.tank_name! } : null,
    device: r.device_id ? { id: r.device_id, name: r.device_name! } : null,
    metric: r.metric,
    unit: r.metric ? METRICS[r.metric].unit : null,
    direction: r.direction,
    rangeMin: num(r.range_min),
    rangeMax: num(r.range_max),
    firstValue: num(r.first_value),
    lastValue: num(r.last_value),
    readings: r.readings,
    confirmation: r.confirmation,
    unverifiedSensor: r.unverified_sensor,
    openedAt: iso(r.opened_at),
    lastReadingAt: r.last_reading_at ? iso(r.last_reading_at) : null,
    clearedAt: r.cleared_at ? iso(r.cleared_at) : null,
    acknowledgedAt: r.acknowledged_at ? iso(r.acknowledged_at) : null,
    acknowledgedByName: r.acknowledged_by_name,
    resolvedAt: r.resolved_at ? iso(r.resolved_at) : null,
    resolvedByName: r.resolved_by_name,
    resolutionNote: r.resolution_note,
  };
}

@Injectable()
export class DeviceAlertsService {
  constructor(@Inject(TenantScope) private readonly scope: TenantScope) {}

  list(req: AppRequest, q: z.infer<typeof alertQuery>) {
    const cursor = cursorId(q.cursor);
    return this.scope.run(
      req,
      IOT_READ,
      async (tx, ctx) => {
        const status =
          q.status === 'active'
            ? sql`and a.status in ('open','acknowledged')`
            : q.status
              ? sql`and a.status = ${q.status}`
              : sql``;
        const rows = await tx.execute<AlertRow>(sql`
          ${ALERT_SELECT}
          where a.tenant_id = ${ctx.tenantId}::uuid ${status}
            ${q.tankId ? sql`and a.tank_id = ${q.tankId}::uuid` : sql``}
            ${q.deviceId ? sql`and a.device_id = ${q.deviceId}::uuid` : sql``}
            ${cursor ? sql`and a.id < ${cursor}::uuid` : sql``}
          order by a.id desc
          limit ${q.limit + 1}`);
        const page = rows.slice(0, q.limit).map(alert);
        return { items: page, nextCursor: rows.length > q.limit ? (page.at(-1)?.id ?? null) : null };
      },
      IOT,
    );
  }

  get(req: AppRequest, id: string): Promise<DeviceAlert> {
    return this.scope.run(req, IOT_READ, (tx, ctx) => this.one(tx, ctx, id), IOT);
  }

  acknowledge(req: AppRequest, id: string): Promise<DeviceAlert> {
    return this.scope.run(
      req,
      'iot.alerts.manage',
      async (tx, ctx) => {
        const cur = await this.one(tx, ctx, id);
        if (cur.status !== 'open')
          throw new AppError('invalid_status', 'Only an open alert is acknowledged.');
        await tx.execute(sql`
          update device_alerts set status = 'acknowledged', acknowledged_at = now(),
            acknowledged_by = ${ctx.userId}::uuid, updated_at = now()
          where tenant_id = ${ctx.tenantId}::uuid and id = ${id}::uuid`);
        await appendAudit(tx, {
          tenantId: ctx.tenantId,
          actorUserId: ctx.userId,
          action: 'device_alert.acknowledged',
          entityType: 'device_alert',
          entityId: id,
          metadata: { kind: cur.kind, tankId: cur.tank?.id ?? null },
          ip: ctx.ip,
        });
        return this.one(tx, ctx, id);
      },
      IOT,
    );
  }

  resolve(req: AppRequest, id: string, input: z.infer<typeof resolveAlertRequest>): Promise<DeviceAlert> {
    return this.scope.run(
      req,
      'iot.alerts.manage',
      async (tx, ctx) => {
        const cur = await this.one(tx, ctx, id);
        if (cur.status === 'resolved') throw new AppError('invalid_status', 'This alert is resolved.');
        await tx.execute(sql`
          update device_alerts set status = 'resolved', resolved_at = now(), resolved_by = ${ctx.userId}::uuid,
            resolution_note = ${input.note},
            acknowledged_at = coalesce(acknowledged_at, now()), acknowledged_by = coalesce(acknowledged_by, ${ctx.userId}::uuid),
            updated_at = now()
          where tenant_id = ${ctx.tenantId}::uuid and id = ${id}::uuid`);
        await appendAudit(tx, {
          tenantId: ctx.tenantId,
          actorUserId: ctx.userId,
          action: 'device_alert.resolved',
          entityType: 'device_alert',
          entityId: id,
          metadata: {
            kind: cur.kind,
            tankId: cur.tank?.id ?? null,
            note: input.note,
            cleared: cur.clearedAt !== null,
          },
          ip: ctx.ip,
        });
        return this.one(tx, ctx, id);
      },
      IOT,
    );
  }

  /** The tank page's sensor panel: devices on the tank with their latest readings, limits and alerts. */
  tankSensors(req: AppRequest, tankId: string): Promise<TankSensors> {
    return this.scope.run(req, IOT_READ, (tx, ctx) => tankSensorsView(tx, ctx, tankId), IOT);
  }

  setLimits(
    req: AppRequest,
    tankId: string,
    input: z.infer<typeof setSensorLimitsRequest>,
  ): Promise<TankSensors> {
    return this.scope.run(
      req,
      'iot.manage',
      async (tx, ctx) => {
        await tankExists(tx, ctx, tankId);
        await tx.execute(sql`
          delete from tank_sensor_limits where tenant_id = ${ctx.tenantId}::uuid and tank_id = ${tankId}::uuid`);
        for (const l of input.limits)
          await tx.execute(sql`
            insert into tank_sensor_limits (tenant_id, tank_id, metric, min_value, max_value, updated_by)
            values (${ctx.tenantId}::uuid, ${tankId}::uuid, ${l.metric}, ${l.min}, ${l.max}, ${ctx.userId}::uuid)`);
        await appendAudit(tx, {
          tenantId: ctx.tenantId,
          actorUserId: ctx.userId,
          action: 'tank.sensor_limits_set',
          entityType: 'tank',
          entityId: tankId,
          metadata: { limits: input.limits },
          ip: ctx.ip,
        });
        return tankSensorsView(tx, ctx, tankId);
      },
      IOT,
    );
  }

  settings(req: AppRequest): Promise<IotSettings> {
    return this.scope.run(req, IOT_READ, (tx, ctx) => iotSettingsOf(tx, ctx), IOT);
  }

  updateSettings(req: AppRequest, input: z.infer<typeof updateIotSettingsRequest>): Promise<IotSettings> {
    return this.scope.run(
      req,
      'iot.manage',
      async (tx, ctx) => {
        const next = { ...(await iotSettingsOf(tx, ctx)), ...input };
        await tx.execute(sql`
          insert into iot_settings (tenant_id, confirm_readings, second_sensor_minutes, manual_test_minutes, updated_by)
          values (${ctx.tenantId}::uuid, ${next.confirmReadings}, ${next.secondSensorMinutes}, ${next.manualTestMinutes},
                  ${ctx.userId}::uuid)
          on conflict (tenant_id) do update set confirm_readings = excluded.confirm_readings,
            second_sensor_minutes = excluded.second_sensor_minutes, manual_test_minutes = excluded.manual_test_minutes,
            updated_by = excluded.updated_by, updated_at = now()`);
        await appendAudit(tx, {
          tenantId: ctx.tenantId,
          actorUserId: ctx.userId,
          action: 'iot.settings_updated',
          entityType: 'iot_settings',
          entityId: null,
          metadata: { settings: next },
          ip: ctx.ip,
        });
        return next;
      },
      IOT,
    );
  }

  private async one(tx: Tx, ctx: TenantCtx, id: string): Promise<DeviceAlert> {
    const rows = await tx.execute<AlertRow>(sql`
      ${ALERT_SELECT} where a.tenant_id = ${ctx.tenantId}::uuid and a.id = ${id}::uuid`);
    if (!rows[0]) throw new AppError('not_found', 'Alert not found.');
    return alert(rows[0]);
  }
}

async function tankExists(tx: Tx, ctx: TenantCtx, tankId: string): Promise<void> {
  const rows = await tx.execute(sql`
    select 1 from tanks where tenant_id = ${ctx.tenantId}::uuid and id = ${tankId}::uuid`);
  if (rows.length === 0) throw new AppError('not_found', 'Tank not found.');
}

async function tankSensorsView(tx: Tx, ctx: TenantCtx, tankId: string): Promise<TankSensors> {
  await tankExists(tx, ctx, tankId);
  const rows = await tx.execute<SummaryRow>(sql`
    select ${SUMMARY_COLUMNS}
    from devices d left join tanks t on t.id = d.tank_id
    where d.tenant_id = ${ctx.tenantId}::uuid and d.tank_id = ${tankId}::uuid
    order by d.name, d.id`);
  const latest = await latestReadings(
    tx,
    ctx,
    rows.map((r) => r.id),
  );
  const limits = await tx.execute<{ metric: Metric; min_value: string | null; max_value: string | null }>(sql`
    select metric, min_value, max_value from tank_sensor_limits
    where tenant_id = ${ctx.tenantId}::uuid and tank_id = ${tankId}::uuid order by metric`);
  const open = await tx.execute<{ n: number }>(sql`
    select count(*)::int as n from device_alerts
    where tenant_id = ${ctx.tenantId}::uuid and tank_id = ${tankId}::uuid and status in ('open','acknowledged')`);
  return {
    tankId,
    devices: rows.map((r) => ({ ...summary(r), latest: latest.get(r.id) ?? [] })),
    limits: limits.map((l) => ({
      metric: l.metric as TankSensors['limits'][number]['metric'],
      min: num(l.min_value),
      max: num(l.max_value),
    })),
    openAlerts: open[0]!.n,
  };
}

@Controller()
export class DeviceAlertsController {
  constructor(@Inject(DeviceAlertsService) private readonly svc: DeviceAlertsService) {}

  @Get('device-alerts')
  list(@Query(new ZodPipe(alertQuery)) q: z.infer<typeof alertQuery>, @Req() req: AppRequest) {
    return this.svc.list(req, q);
  }

  @Get('device-alerts/:id')
  get(@Param('id', new ZodPipe(uuid)) id: string, @Req() req: AppRequest) {
    return this.svc.get(req, id);
  }

  @Post('device-alerts/:id/acknowledge')
  acknowledge(@Param('id', new ZodPipe(uuid)) id: string, @Req() req: AppRequest) {
    return this.svc.acknowledge(req, id);
  }

  @Post('device-alerts/:id/resolve')
  resolve(
    @Param('id', new ZodPipe(uuid)) id: string,
    @Body(new ZodPipe(resolveAlertRequest)) body: z.infer<typeof resolveAlertRequest>,
    @Req() req: AppRequest,
  ) {
    return this.svc.resolve(req, id, body);
  }

  @Get('tanks/:id/sensors')
  tankSensors(@Param('id', new ZodPipe(uuid)) id: string, @Req() req: AppRequest) {
    return this.svc.tankSensors(req, id);
  }

  @Put('tanks/:id/sensor-limits')
  setLimits(
    @Param('id', new ZodPipe(uuid)) id: string,
    @Body(new ZodPipe(setSensorLimitsRequest)) body: z.infer<typeof setSensorLimitsRequest>,
    @Req() req: AppRequest,
  ) {
    return this.svc.setLimits(req, id, body);
  }

  @Get('iot/settings')
  settings(@Req() req: AppRequest) {
    return this.svc.settings(req);
  }

  @Put('iot/settings')
  updateSettings(
    @Body(new ZodPipe(updateIotSettingsRequest)) body: z.infer<typeof updateIotSettingsRequest>,
    @Req() req: AppRequest,
  ) {
    return this.svc.updateSettings(req, body);
  }
}
