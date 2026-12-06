import {
  type CalibrationView,
  type DeviceSummary,
  IOT_DEFAULTS,
  type IotSettings,
  METRICS,
  type Metric,
  type SensorReading,
  uuid,
} from '@abos/contracts';
import type { Tx } from '@abos/database';
import { sql } from 'drizzle-orm';
import { AppError } from '../common/errors.js';
import type { TenantCtx } from '../common/tenant-scope.js';

/** Aquarium devices (Milestone 12a, ADR-041): routes need the `iot` plan feature. */
export const IOT = { feature: 'iot' } as const;
/** Anyone who works with devices can read them, their readings and alerts. */
export const IOT_READ = ['iot.read', 'iot.manage', 'iot.calibrate', 'iot.alerts.manage'] as const;

export const iso = (v: string | Date) => new Date(v).toISOString();
export const num = (v: string | number | null) => (v === null ? null : Number(v));

export function cursorId(cursor: string | undefined): string | null {
  if (cursor === undefined) return null;
  if (!uuid.safeParse(cursor).success) throw new AppError('validation_failed', 'Invalid cursor.');
  return cursor;
}

export async function iotSettingsOf(tx: Tx, ctx: Pick<TenantCtx, 'tenantId'>): Promise<IotSettings> {
  const rows = await tx.execute<{
    confirm_readings: number;
    second_sensor_minutes: number;
    manual_test_minutes: number;
  }>(sql`
    select confirm_readings, second_sensor_minutes, manual_test_minutes from iot_settings
    where tenant_id = ${ctx.tenantId}::uuid`);
  const r = rows[0];
  if (!r) return IOT_DEFAULTS;
  return {
    confirmReadings: r.confirm_readings,
    secondSensorMinutes: r.second_sensor_minutes,
    manualTestMinutes: r.manual_test_minutes,
  };
}

/** Summary columns of devices `d` with its tank `t` (left join) and open alerts. */
export const SUMMARY_COLUMNS = sql`
  d.id, d.name, d.kind, d.transport, d.status, d.online, d.last_seen_at, d.last_reading_at, d.assigned_at,
  d.stale_after_minutes, d.firmware_version, t.id as tank_id, t.code as tank_code, t.name as tank_name,
  (select count(*)::int from device_alerts a where a.device_id = d.id and a.status in ('open','acknowledged')) as open_alerts`;

export type SummaryRow = {
  id: string;
  name: string;
  kind: DeviceSummary['kind'];
  transport: DeviceSummary['transport'];
  status: DeviceSummary['status'];
  online: boolean | null;
  last_seen_at: string | null;
  last_reading_at: string | null;
  assigned_at: string | null;
  stale_after_minutes: number;
  firmware_version: string | null;
  tank_id: string | null;
  tank_code: string | null;
  tank_name: string | null;
  open_alerts: number;
};

/** Stale: active, on a tank, and no reading received within its interval (as the freshness check sees it). */
export function isStale(r: SummaryRow, now = Date.now()): boolean {
  if (r.status !== 'active' || !r.assigned_at) return false;
  const last = Math.max(
    new Date(r.assigned_at).getTime(),
    r.last_reading_at ? new Date(r.last_reading_at).getTime() : 0,
  );
  return last < now - r.stale_after_minutes * 60_000;
}

export function summary(r: SummaryRow): DeviceSummary {
  return {
    id: r.id,
    name: r.name,
    kind: r.kind,
    transport: r.transport,
    status: r.status,
    tank: r.tank_id ? { id: r.tank_id, code: r.tank_code!, name: r.tank_name! } : null,
    online: r.online,
    lastSeenAt: r.last_seen_at ? iso(r.last_seen_at) : null,
    stale: isStale(r),
    firmwareVersion: r.firmware_version,
    openAlerts: r.open_alerts,
  };
}

/** The latest reading of each metric of these devices. */
export async function latestReadings(tx: Tx, ctx: Pick<TenantCtx, 'tenantId'>, deviceIds: string[]) {
  const out = new Map<string, SensorReading[]>();
  if (deviceIds.length === 0) return out;
  const rows = await tx.execute<{
    device_id: string;
    metric: Metric;
    value: string;
    measured_at: string;
    evaluation: SensorReading['evaluation'];
    range_min: string | null;
    range_max: string | null;
    verified: boolean;
  }>(sql`
    select t.device_id, t.metric, t.value, t.measured_at, t.evaluation, t.range_min, t.range_max, t.verified
    from (
      select distinct on (h.device_id, h.metric) h.device_id, h.metric, h.bucket
      from device_telemetry_hourly h
      where h.tenant_id = ${ctx.tenantId}::uuid and h.device_id in (${sql.join(
        deviceIds.map((d) => sql`${d}::uuid`),
        sql`, `,
      )})
      order by h.device_id, h.metric, h.bucket desc) h
    join lateral (
      select * from device_telemetry x
      where x.device_id = h.device_id and x.metric = h.metric and x.measured_at >= h.bucket
        and x.measured_at < h.bucket + interval '1 hour'
      order by x.measured_at desc limit 1) t on true`);
  const order = new Map(Object.keys(METRICS).map((m, i) => [m, i]));
  for (const r of rows) {
    const list = out.get(r.device_id) ?? [];
    list.push({
      metric: r.metric,
      value: Number(r.value),
      unit: METRICS[r.metric].unit,
      measuredAt: iso(r.measured_at),
      evaluation: r.evaluation,
      rangeMin: num(r.range_min),
      rangeMax: num(r.range_max),
      verified: r.verified,
    });
    out.set(r.device_id, list);
  }
  for (const list of out.values()) list.sort((a, b) => order.get(a.metric)! - order.get(b.metric)!);
  return out;
}

/** The latest calibration of each metric of a device. */
export async function currentCalibrations(
  tx: Tx,
  ctx: Pick<TenantCtx, 'tenantId'>,
  deviceId: string,
): Promise<CalibrationView[]> {
  const rows = await tx.execute<CalibrationRow>(sql`
    select distinct on (c.metric) c.*, u.name as recorded_by_name,
      (c.due_on is not null and c.due_on < (now() at time zone 'UTC')::date) as overdue
    from device_calibrations c left join users u on u.id = c.recorded_by
    where c.tenant_id = ${ctx.tenantId}::uuid and c.device_id = ${deviceId}::uuid
    order by c.metric, c.calibrated_at desc, c.id desc`);
  return rows.map(calibration);
}

export type CalibrationRow = {
  id: string;
  metric: Metric;
  reference_value: string;
  measured_value: string;
  offset_value: string;
  calibrated_at: string;
  due_on: string | null;
  overdue: boolean;
  note: string | null;
  recorded_by_name: string | null;
};

export function calibration(r: CalibrationRow): CalibrationView {
  return {
    id: r.id,
    metric: r.metric,
    referenceValue: Number(r.reference_value),
    measuredValue: Number(r.measured_value),
    offset: Number(r.offset_value),
    calibratedAt: iso(r.calibrated_at),
    dueOn: r.due_on ? String(r.due_on).slice(0, 10) : null,
    overdue: r.overdue,
    note: r.note,
    recordedByName: r.recorded_by_name,
  };
}
