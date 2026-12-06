import { z } from 'zod';
import { WATER_PARAMETERS, type WaterParameter, readingEvaluation } from './care.js';
import { isoDateTime, uuid } from './common.js';
import { isoDate } from './inventory.js';
import { deviceFirmware, deviceOutput } from './iot-control.js';

/**
 * Aquarium devices (spec §3.13, §12 "Aquarium IoT"; Milestone 12a, ADR-041). A shop registers a
 * device, gives it a credential, and places it on a tank. The device sends readings over MQTT
 * (through EMQX and the ABOS device gateway) or over HTTP; both paths validate them here first:
 * known metric, known unit converted to the metric's one canonical unit, a physically possible
 * value, and a device clock that is not ahead of ours.
 *
 * A reading is judged against the tank's effective range (the same rule as water tests, ADR-030),
 * but one reading never raises an alert: a breach must be confirmed by consecutive readings, by a
 * second sensor on the tank, or by a person's water test (spec §12). Missing data is never normal:
 * a device that stops reporting raises a "no data" alert.
 */

const text = (max: number) => z.string().trim().min(1).max(max);
const optText = (max: number) => z.string().trim().max(max).nullable().default(null);

// Metrics ------------------------------------------------------------------------------------------

/** A unit a device may send, converted to the canonical unit as `value × factor + offset`. */
export interface UnitConversion {
  factor: number;
  offset: number;
}

export interface MetricInfo {
  name: string;
  /** The canonical unit every stored value is in. */
  unit: string;
  /** Physically possible values; anything outside is a sensor fault, not an alert. */
  min: number;
  max: number;
  /** Units a device may send (lower case, spaces removed), with their conversion. */
  units: Record<string, UnitConversion>;
  /** water: judged against the tank's effective range; limit: against the shop's sensor limits; leak: 1 is a leak. */
  judge: 'water' | 'limit' | 'leak';
}

const SAME: UnitConversion = { factor: 1, offset: 0 };
const MG_L = { 'mg/l': SAME, ppm: SAME };

function water(p: WaterParameter, units: Record<string, UnitConversion>): MetricInfo {
  const info = WATER_PARAMETERS[p];
  return { name: info.name, unit: info.unit, min: info.min, max: info.max, units, judge: 'water' };
}

export const METRICS = {
  temperature: water('temperature', {
    '°c': SAME,
    c: SAME,
    degc: SAME,
    celsius: SAME,
    '°f': { factor: 5 / 9, offset: -160 / 9 },
    f: { factor: 5 / 9, offset: -160 / 9 },
    degf: { factor: 5 / 9, offset: -160 / 9 },
    fahrenheit: { factor: 5 / 9, offset: -160 / 9 },
    k: { factor: 1, offset: -273.15 },
    kelvin: { factor: 1, offset: -273.15 },
  }),
  ph: water('ph', { ph: SAME }),
  salinity: water('salinity', { sg: SAME }),
  conductivity: water('conductivity', {
    'µs/cm': SAME,
    'us/cm': SAME,
    'ms/cm': { factor: 1000, offset: 0 },
  }),
  dissolved_oxygen: water('dissolved_oxygen', MG_L),
  ammonia: water('ammonia', MG_L),
  nitrite: water('nitrite', MG_L),
  nitrate: water('nitrate', MG_L),
  phosphate: water('phosphate', MG_L),
  gh: water('gh', { dgh: SAME }),
  kh: water('kh', { dkh: SAME }),
  water_level: {
    name: 'Water level',
    unit: '%',
    min: 0,
    max: 100,
    units: { '%': SAME, percent: SAME },
    judge: 'limit',
  },
  flow: {
    name: 'Water flow',
    unit: 'L/min',
    min: 0,
    max: 10_000,
    units: {
      'l/min': SAME,
      lpm: SAME,
      'l/h': { factor: 1 / 60, offset: 0 },
      lph: { factor: 1 / 60, offset: 0 },
      gpm: { factor: 3.785411784, offset: 0 },
      gph: { factor: 3.785411784 / 60, offset: 0 },
    },
    judge: 'limit',
  },
  pump_power: {
    name: 'Pump power',
    unit: 'W',
    min: 0,
    max: 5_000,
    units: { w: SAME, watt: SAME, watts: SAME },
    judge: 'limit',
  },
  leak: {
    name: 'Leak',
    unit: 'state',
    min: 0,
    max: 1,
    units: { state: SAME, bool: SAME },
    judge: 'leak',
  },
} as const satisfies Record<string, MetricInfo>;

export type Metric = keyof typeof METRICS;
export const METRIC_KEYS = Object.keys(METRICS) as Metric[];
export const metric = z.enum(METRIC_KEYS as [Metric, ...Metric[]]);
/** Metrics the shop sets its own limits for (not water quality, which comes from knowledge). */
export const LIMIT_METRICS = METRIC_KEYS.filter((m) => METRICS[m].judge === 'limit');
export const limitMetric = z.enum(LIMIT_METRICS as [Metric, ...Metric[]]);

export function isWaterMetric(m: Metric): m is Metric & WaterParameter {
  return METRICS[m].judge === 'water';
}

// Telemetry messages -------------------------------------------------------------------------------

/** A device clock may be this far ahead of ours before its readings are refused. */
export const CLOCK_SKEW_SECONDS = 120;
/** Readings buffered by a device while offline are taken up to this old. */
export const TELEMETRY_MAX_AGE_HOURS = 72;
/** Readings in one message. */
export const TELEMETRY_MAX_READINGS = 50;

const reading = z.object({
  metric: z.string().trim().min(1).max(40),
  value: z.number(),
  unit: z.string().trim().max(16).optional(),
  /** When the device measured it; the time we received it when missing. */
  at: isoDateTime.optional(),
});

/**
 * What a device sends, on `abos/{tenant}/devices/{device}/telemetry` or `POST /devices/:id/telemetry`.
 * Either a list of readings, or the short form `{ "values": { "temperature": 25.4 }, "at": "…" }`
 * (canonical units). Both may be given.
 */
export const telemetryMessage = z
  .object({
    readings: z.array(reading).max(TELEMETRY_MAX_READINGS).optional(),
    values: z.record(z.string().max(40), z.number()).optional(),
    at: isoDateTime.optional(),
  })
  .refine((m) => (m.readings?.length ?? 0) + Object.keys(m.values ?? {}).length > 0, 'No readings')
  .refine(
    (m) => (m.readings?.length ?? 0) + Object.keys(m.values ?? {}).length <= TELEMETRY_MAX_READINGS,
    `At most ${TELEMETRY_MAX_READINGS} readings in one message`,
  );
export type TelemetryMessage = z.infer<typeof telemetryMessage>;

export const REJECT_REASONS = {
  unknown_metric: 'Unknown metric',
  unknown_unit: 'Unit not accepted for this metric',
  out_of_physical_range: 'Not physically possible (sensor fault)',
  clock_skew: "The device's clock is ahead",
  too_old: 'Older than the device may buffer',
  duplicate: 'Repeated in the message',
} as const;
export type RejectReason = keyof typeof REJECT_REASONS;

export interface NormalizedReading {
  metric: Metric;
  /** In the canonical unit, before calibration. */
  value: number;
  rawValue: number;
  rawUnit: string;
  measuredAt: string;
}

export interface NormalizedTelemetry {
  accepted: NormalizedReading[];
  rejected: { metric: string; reason: RejectReason }[];
}

const unitKey = (u: string) => u.toLowerCase().replace(/\s+/g, '');
const round4 = (v: number) => Math.round(v * 10_000) / 10_000;

/**
 * Pure: the readings of a message in canonical units, and the ones refused with why. The device
 * gateway (MQTT) and the API (HTTP) both use it, so the two paths accept exactly the same.
 */
export function normalizeTelemetry(message: TelemetryMessage, receivedAt: Date): NormalizedTelemetry {
  const out: NormalizedTelemetry = { accepted: [], rejected: [] };
  const seen = new Set<string>();
  const all = [
    ...(message.readings ?? []),
    ...Object.entries(message.values ?? {}).map(([m, value]) => ({
      metric: m,
      value,
      unit: undefined,
      at: undefined,
    })),
  ];
  for (const r of all) {
    const key = r.metric.trim().toLowerCase();
    if (!Object.hasOwn(METRICS, key)) {
      out.rejected.push({ metric: r.metric, reason: 'unknown_metric' });
      continue;
    }
    const m = key as Metric;
    const info: MetricInfo = METRICS[m];
    const rawUnit = r.unit === undefined || r.unit === '' ? info.unit : r.unit;
    const conv = unitKey(rawUnit) === unitKey(info.unit) ? SAME : info.units[unitKey(rawUnit)];
    if (!conv) {
      out.rejected.push({ metric: m, reason: 'unknown_unit' });
      continue;
    }
    const value = round4(r.value * conv.factor + conv.offset);
    if (!Number.isFinite(value) || value < info.min || value > info.max) {
      out.rejected.push({ metric: m, reason: 'out_of_physical_range' });
      continue;
    }
    if (m === 'leak' && value !== 0 && value !== 1) {
      out.rejected.push({ metric: m, reason: 'out_of_physical_range' });
      continue;
    }
    const at = r.at ?? message.at;
    const t = at === undefined ? receivedAt.getTime() : new Date(at).getTime();
    if (t > receivedAt.getTime() + CLOCK_SKEW_SECONDS * 1000) {
      out.rejected.push({ metric: m, reason: 'clock_skew' });
      continue;
    }
    if (t < receivedAt.getTime() - TELEMETRY_MAX_AGE_HOURS * 3600 * 1000) {
      out.rejected.push({ metric: m, reason: 'too_old' });
      continue;
    }
    const measuredAt = new Date(t).toISOString();
    if (seen.has(`${m}@${measuredAt}`)) {
      out.rejected.push({ metric: m, reason: 'duplicate' });
      continue;
    }
    seen.add(`${m}@${measuredAt}`);
    out.accepted.push({ metric: m, value, rawValue: r.value, rawUnit, measuredAt });
  }
  return out;
}

/** What a device may report on `…/status` (its last will says `{ "online": false }`). */
export const deviceStatusMessage = z.object({
  online: z.boolean().optional(),
  firmware: z.string().trim().max(40).optional(),
  rssi: z.number().int().min(-150).max(0).optional(),
  uptimeSeconds: z.number().int().min(0).optional(),
  battery: z.number().min(0).max(100).optional(),
  ip: z.string().trim().max(45).optional(),
  /**
   * Each output's state as the device sees it (Milestone 12b). `override: true` means a switch at the
   * device is in control; ABOS then sends no person's command to that output.
   */
  outputs: z
    .record(
      z.string().regex(/^[a-z0-9_-]{1,32}$/),
      z.object({
        on: z.boolean().optional(),
        brightness: z.number().int().min(0).max(100).optional(),
        override: z.boolean().optional(),
      }),
    )
    .refine((o) => Object.keys(o).length <= 16, 'At most 16 outputs')
    .optional(),
  /** The schedule configuration version the device is running (Milestone 12b). */
  configVersion: z.number().int().min(0).optional(),
});
export type DeviceStatusMessage = z.infer<typeof deviceStatusMessage>;

/**
 * MQTT topics a device publishes to, under its own id only (spec §17). It subscribes only to its own
 * `…/commands` (Milestone 12b) and answers on `…/commands/ack`.
 */
export const DEVICE_TOPIC =
  /^abos\/([0-9a-f-]{36})\/devices\/([0-9a-f-]{36})\/(telemetry|status|commands\/ack)$/;
export function deviceTopic(
  tenantId: string,
  deviceId: string,
  kind: 'telemetry' | 'status' | 'commands' | 'commands/ack',
): string {
  return `abos/${tenantId}/devices/${deviceId}/${kind}`;
}

export const telemetryResult = z.object({
  accepted: z.number().int(),
  rejected: z.array(
    z.object({ metric: z.string(), reason: z.enum(Object.keys(REJECT_REASONS) as [RejectReason]) }),
  ),
});

// Devices ------------------------------------------------------------------------------------------

export const DEVICE_KINDS = {
  sensor_node: 'Sensor node (ESP32 or similar)',
  wifi_sensor: 'Wi-Fi sensor',
  gateway: 'Commercial sensor gateway',
  controller: 'Controller (lights, feeder, pump)',
} as const;
export type DeviceKind = keyof typeof DEVICE_KINDS;
export const deviceKind = z.enum(Object.keys(DEVICE_KINDS) as [DeviceKind, ...DeviceKind[]]);

export const DEVICE_TRANSPORTS = { mqtt: 'MQTT', http: 'HTTP' } as const;
export const deviceTransport = z.enum(['mqtt', 'http']);

export const DEVICE_STATUSES = { active: 'Active', disabled: 'Disabled', retired: 'Retired' } as const;
export const deviceStatus = z.enum(['active', 'disabled', 'retired']);
export type DeviceStatus = z.infer<typeof deviceStatus>;

export const createDeviceRequest = z.object({
  name: text(80),
  kind: deviceKind,
  transport: deviceTransport.default('mqtt'),
  manufacturer: optText(80),
  model: optText(80),
  serialNumber: optText(80),
  notes: optText(1000),
  /** Raise "no data" when nothing arrives for this long. */
  staleAfterMinutes: z.number().int().min(2).max(1440).default(15),
  tankId: uuid.nullable().default(null),
});

export const updateDeviceRequest = z
  .object({
    name: text(80),
    manufacturer: z.string().trim().max(80).nullable(),
    model: z.string().trim().max(80).nullable(),
    serialNumber: z.string().trim().max(80).nullable(),
    notes: z.string().trim().max(1000).nullable(),
    staleAfterMinutes: z.number().int().min(2).max(1440),
    /** Disabled devices cannot sign in; retired is final. */
    status: deviceStatus,
  })
  .partial();

export const assignDeviceRequest = z.object({
  /** null takes the device off its tank. */
  tankId: uuid.nullable(),
});

export const deviceQuery = z.object({
  status: deviceStatus.optional(),
  tankId: uuid.optional(),
  q: z.string().trim().max(80).optional(),
  cursor: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

const tankBrief = z.object({ id: uuid, code: z.string(), name: z.string() });

export const deviceCredential = z.object({
  id: uuid,
  /** The last four characters of the secret. */
  hint: z.string(),
  createdAt: z.string(),
  createdByName: z.string().nullable(),
  lastUsedAt: z.string().nullable(),
});

export const calibrationView = z.object({
  id: uuid,
  metric,
  referenceValue: z.number(),
  measuredValue: z.number(),
  /** Added to every later reading of this metric. */
  offset: z.number(),
  calibratedAt: z.string(),
  dueOn: z.string().nullable(),
  overdue: z.boolean(),
  note: z.string().nullable(),
  recordedByName: z.string().nullable(),
});
export type CalibrationView = z.infer<typeof calibrationView>;

export const sensorReading = z.object({
  metric,
  value: z.number(),
  unit: z.string(),
  measuredAt: z.string(),
  evaluation: readingEvaluation,
  rangeMin: z.number().nullable(),
  rangeMax: z.number().nullable(),
  /** Calibrated and not past its due date. */
  verified: z.boolean(),
});
export type SensorReading = z.infer<typeof sensorReading>;

export const deviceSummary = z.object({
  id: uuid,
  name: z.string(),
  kind: deviceKind,
  transport: deviceTransport,
  status: deviceStatus,
  tank: tankBrief.nullable(),
  online: z.boolean().nullable(),
  lastSeenAt: z.string().nullable(),
  /** No reading for longer than staleAfterMinutes. */
  stale: z.boolean(),
  firmwareVersion: z.string().nullable(),
  openAlerts: z.number().int(),
});
export type DeviceSummary = z.infer<typeof deviceSummary>;

export const device = deviceSummary.extend({
  manufacturer: z.string().nullable(),
  model: z.string().nullable(),
  serialNumber: z.string().nullable(),
  notes: z.string().nullable(),
  staleAfterMinutes: z.number().int(),
  lastStatus: deviceStatusMessage.nullable(),
  lastStatusAt: z.string().nullable(),
  lastFault: z.object({ reason: z.string(), metric: z.string().nullable(), at: z.string() }).nullable(),
  credential: deviceCredential.nullable(),
  calibrations: z.array(calibrationView),
  latest: z.array(sensorReading),
  /** Where the device may send readings. */
  connection: z.object({
    username: z.string(),
    mqttUrl: z.string().nullable(),
    telemetryTopic: z.string(),
    statusTopic: z.string(),
    /** Subscribe here for commands; answer on ackTopic (Milestone 12b). */
    commandsTopic: z.string(),
    ackTopic: z.string(),
    httpUrl: z.string(),
  }),
  assignments: z.array(
    z.object({ tank: tankBrief, from: z.string(), to: z.string().nullable(), byName: z.string().nullable() }),
  ),
  /** Lights, feeders and pumps the device controls (Milestone 12b). */
  outputs: z.array(deviceOutput),
  firmware: deviceFirmware,
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type Device = z.infer<typeof device>;

/** Returned once when a credential is issued; the secret is never shown again. */
export const issuedCredential = z.object({
  credential: deviceCredential,
  username: z.string(),
  secret: z.string(),
});
export type IssuedCredential = z.infer<typeof issuedCredential>;

/** `GET /devices/:id/status` (spec §9). */
export const deviceStatusView = z.object({
  id: uuid,
  status: deviceStatus,
  online: z.boolean().nullable(),
  lastSeenAt: z.string().nullable(),
  stale: z.boolean(),
  firmwareVersion: z.string().nullable(),
  lastStatus: deviceStatusMessage.nullable(),
  lastStatusAt: z.string().nullable(),
});

// Calibration ----------------------------------------------------------------------------------------

export const recordCalibrationRequest = z
  .object({
    metric,
    /** The true value: a reference solution or a trusted meter. */
    referenceValue: z.number(),
    /** What the device read at the same time, in the metric's unit, before any calibration. */
    measuredValue: z.number(),
    calibratedAt: isoDateTime.optional(),
    /** When it should be calibrated again; past it the sensor shows as unverified. */
    dueOn: isoDate.nullable().default(null),
    note: optText(500),
  })
  .superRefine((c, ctx) => {
    const info: MetricInfo = METRICS[c.metric];
    for (const v of [c.referenceValue, c.measuredValue])
      if (!Number.isFinite(v) || v < info.min || v > info.max)
        ctx.addIssue({ code: 'custom', message: `${info.name} must be between ${info.min} and ${info.max}` });
    if (Math.abs(c.referenceValue - c.measuredValue) > (info.max - info.min) * 0.2)
      ctx.addIssue({
        code: 'custom',
        message: 'The difference is too large to correct; check the sensor or the values',
      });
    if (c.metric === 'leak') ctx.addIssue({ code: 'custom', message: 'A leak sensor is not calibrated' });
  });

// Sensor limits and settings -------------------------------------------------------------------------

export const sensorLimit = z
  .object({ metric: limitMetric, min: z.number().nullable(), max: z.number().nullable() })
  .superRefine((l, ctx) => {
    const info: MetricInfo = METRICS[l.metric];
    if (l.min === null && l.max === null)
      ctx.addIssue({ code: 'custom', message: 'Set a minimum or a maximum' });
    for (const v of [l.min, l.max])
      if (v !== null && (v < info.min || v > info.max))
        ctx.addIssue({ code: 'custom', message: `${info.name} must be between ${info.min} and ${info.max}` });
    if (l.min !== null && l.max !== null && l.min > l.max)
      ctx.addIssue({ code: 'custom', message: 'The minimum must not be above the maximum' });
  });
export type SensorLimit = z.infer<typeof sensorLimit>;

export const setSensorLimitsRequest = z.object({
  limits: z
    .array(sensorLimit)
    .max(LIMIT_METRICS.length)
    .refine((l) => new Set(l.map((x) => x.metric)).size === l.length, 'A metric is listed twice'),
});

export const iotSettings = z.object({
  /** Consecutive out-of-range readings from one sensor that confirm a breach. */
  confirmReadings: z.number().int().min(2).max(10),
  /** A second sensor on the same tank confirms a breach when its reading is this recent. */
  secondSensorMinutes: z.number().int().min(1).max(120),
  /** A person's water test confirms a breach when it is this recent. */
  manualTestMinutes: z.number().int().min(10).max(1440),
});
export type IotSettings = z.infer<typeof iotSettings>;
export const IOT_DEFAULTS: IotSettings = {
  confirmReadings: 3,
  secondSensorMinutes: 15,
  manualTestMinutes: 120,
};
export const updateIotSettingsRequest = iotSettings.partial();

// Readings and charts --------------------------------------------------------------------------------

export const telemetryQuery = z.object({
  metric,
  from: isoDateTime.optional(),
  to: isoDateTime.optional(),
  /** auto: raw up to two days, hourly up to 92 days, daily beyond. */
  resolution: z.enum(['auto', 'raw', 'hour', 'day']).default('auto'),
});

export const telemetrySeries = z.object({
  deviceId: uuid,
  metric,
  unit: z.string(),
  resolution: z.enum(['raw', 'hour', 'day']),
  from: z.string(),
  to: z.string(),
  points: z.array(
    z.object({
      t: z.string(),
      avg: z.number(),
      min: z.number(),
      max: z.number(),
      count: z.number().int(),
    }),
  ),
  /** The range now, for drawing the band (not the range each point was judged against). */
  range: z.object({ min: z.number().nullable(), max: z.number().nullable() }).nullable(),
});
export type TelemetrySeries = z.infer<typeof telemetrySeries>;

/** Pure: which stored resolution answers a period. */
export function seriesResolution(
  requested: 'auto' | 'raw' | 'hour' | 'day',
  from: Date,
  to: Date,
): 'raw' | 'hour' | 'day' {
  if (requested !== 'auto') return requested;
  const days = (to.getTime() - from.getTime()) / 86_400_000;
  if (days <= 2) return 'raw';
  if (days <= 92) return 'hour';
  return 'day';
}

/** The tank page's sensor panel. */
export const tankSensors = z.object({
  tankId: uuid,
  devices: z.array(deviceSummary.extend({ latest: z.array(sensorReading) })),
  limits: z.array(z.object({ metric: limitMetric, min: z.number().nullable(), max: z.number().nullable() })),
  openAlerts: z.number().int(),
});
export type TankSensors = z.infer<typeof tankSensors>;

// Alerts ---------------------------------------------------------------------------------------------

export const ALERT_KINDS = {
  threshold: 'Out of range',
  leak: 'Leak detected',
  no_data: 'No data',
} as const;
export type AlertKind = keyof typeof ALERT_KINDS;
export const alertKind = z.enum(Object.keys(ALERT_KINDS) as [AlertKind, ...AlertKind[]]);

export const ALERT_STATUSES = { open: 'Open', acknowledged: 'Acknowledged', resolved: 'Resolved' } as const;
export const alertStatus = z.enum(['open', 'acknowledged', 'resolved']);
export type AlertStatus = z.infer<typeof alertStatus>;

export const CONFIRMATIONS = {
  consecutive: 'Consecutive readings',
  second_sensor: 'A second sensor',
  manual_test: "A person's water test",
  freshness: 'No data within the interval',
} as const;
export const confirmation = z.enum(Object.keys(CONFIRMATIONS) as [keyof typeof CONFIRMATIONS]);

export const deviceAlert = z.object({
  id: uuid,
  kind: alertKind,
  status: alertStatus,
  tank: tankBrief.nullable(),
  device: z.object({ id: uuid, name: z.string() }).nullable(),
  metric: metric.nullable(),
  unit: z.string().nullable(),
  direction: z.enum(['low', 'high']).nullable(),
  rangeMin: z.number().nullable(),
  rangeMax: z.number().nullable(),
  firstValue: z.number().nullable(),
  lastValue: z.number().nullable(),
  readings: z.number().int(),
  confirmation,
  /** Readings came from a sensor that is not calibrated or is past its calibration date. */
  unverifiedSensor: z.boolean(),
  openedAt: z.string(),
  lastReadingAt: z.string().nullable(),
  /** The condition went away (back in range, data resumed); a person still resolves the alert. */
  clearedAt: z.string().nullable(),
  acknowledgedAt: z.string().nullable(),
  acknowledgedByName: z.string().nullable(),
  resolvedAt: z.string().nullable(),
  resolvedByName: z.string().nullable(),
  resolutionNote: z.string().nullable(),
});
export type DeviceAlert = z.infer<typeof deviceAlert>;

export const alertQuery = z.object({
  /** active: open or acknowledged. */
  status: z.enum(['active', 'open', 'acknowledged', 'resolved']).optional(),
  tankId: uuid.optional(),
  deviceId: uuid.optional(),
  cursor: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

export const resolveAlertRequest = z.object({
  /** What was done (spec Workflow D: authorized staff records corrective action). */
  note: text(1000),
});
