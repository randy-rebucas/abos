import { z } from 'zod';
import { uuid } from './common.js';

/**
 * Equipment control (spec §3.13 "Automated equipment control must use explicit authorization, safety
 * limits, and manual overrides"; §12 safety requirements; Milestone 12b, ADR-042, D-12).
 *
 * A controller device has outputs: lights (on/off, brightness), feeders (dispense portions) and pumps
 * (on/off). Each output has safety limits inside the hard limits below; the database refuses any
 * command outside them, whoever sends it. A command waits for the device's acknowledgment and fails
 * when none arrives. A switch at the device wins: while the device reports an override, ABOS sends no
 * person's command to that output. Schedules are sent to the device as a versioned configuration and
 * run there, so lights and feeding continue when the connection drops. The only automatic action is a
 * confirmed leak switching the tank's pumps off, when a person has turned that rule on for the tank.
 */

const name = z.string().trim().min(1).max(80);

// Outputs ---------------------------------------------------------------------------------------------

export const OUTPUT_KINDS = { light: 'Light', feeder: 'Feeder', pump: 'Pump' } as const;
export type OutputKind = keyof typeof OUTPUT_KINDS;
export const outputKind = z.enum(['light', 'feeder', 'pump']);

/**
 * Hard limits no output can be configured past (the same numbers are CHECK constraints on
 * device_outputs). A shop narrows them per output.
 */
export const HARD_LIMITS = {
  /** Brightness is a percentage. */
  light: { maxBrightness: { min: 1, max: 100, default: 100 } },
  /** Portions in one command, and in one local day including scheduled feedings. */
  feeder: {
    maxPortions: { min: 1, max: 10, default: 2 },
    dailyPortions: { min: 1, max: 20, default: 4 },
  },
  /** The least time between two switches of a pump (protects the motor and the livestock). */
  pump: { minSwitchSeconds: { min: 30, max: 3600, default: 120 } },
} as const;

/** The device's own name for an output, used in commands and its status ("light1", "feeder"). */
export const outputKey = z
  .string()
  .trim()
  .regex(/^[a-z0-9_-]{1,32}$/, 'Use 1–32 lower-case letters, digits, - or _');

const between = (l: { min: number; max: number }) => z.number().int().min(l.min).max(l.max);

export const createOutputRequest = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('light'),
    key: outputKey,
    name,
    maxBrightness: between(HARD_LIMITS.light.maxBrightness).default(HARD_LIMITS.light.maxBrightness.default),
  }),
  z
    .object({
      kind: z.literal('feeder'),
      key: outputKey,
      name,
      maxPortions: between(HARD_LIMITS.feeder.maxPortions).default(HARD_LIMITS.feeder.maxPortions.default),
      dailyPortions: between(HARD_LIMITS.feeder.dailyPortions).default(
        HARD_LIMITS.feeder.dailyPortions.default,
      ),
    })
    .refine((o) => o.maxPortions <= o.dailyPortions, {
      message: 'Portions per feeding must not be more than portions per day',
      path: ['maxPortions'],
    }),
  z.object({
    kind: z.literal('pump'),
    key: outputKey,
    name,
    minSwitchSeconds: between(HARD_LIMITS.pump.minSwitchSeconds).default(
      HARD_LIMITS.pump.minSwitchSeconds.default,
    ),
  }),
]);
export type CreateOutputRequest = z.infer<typeof createOutputRequest>;

/** Limits that do not apply to the output's kind are refused by the database. */
export const updateOutputRequest = z
  .object({
    name,
    maxBrightness: between(HARD_LIMITS.light.maxBrightness),
    maxPortions: between(HARD_LIMITS.feeder.maxPortions),
    dailyPortions: between(HARD_LIMITS.feeder.dailyPortions),
    minSwitchSeconds: between(HARD_LIMITS.pump.minSwitchSeconds),
    /** Removing is final; its commands stay in the log. */
    status: z.literal('removed'),
  })
  .partial();

export const deviceOutput = z.object({
  id: uuid,
  key: z.string(),
  kind: outputKind,
  name: z.string(),
  status: z.enum(['active', 'removed']),
  maxBrightness: z.number().int().nullable(),
  maxPortions: z.number().int().nullable(),
  dailyPortions: z.number().int().nullable(),
  minSwitchSeconds: z.number().int().nullable(),
  /** As the device last reported it; null until it does. */
  state: z
    .object({
      on: z.boolean().nullable(),
      brightness: z.number().int().nullable(),
      override: z.boolean(),
      at: z.string(),
    })
    .nullable(),
  /** Feeders: portions sent today (local date) and portions the current schedule gives per day. */
  portionsToday: z.number().int().nullable(),
  scheduledPortions: z.number().int().nullable(),
});
export type DeviceOutput = z.infer<typeof deviceOutput>;

// Commands --------------------------------------------------------------------------------------------

export const COMMAND_KINDS = {
  'light.set': 'Light',
  'feeder.dispense': 'Feed',
  'pump.set': 'Pump',
  'config.apply': 'Schedule',
} as const;
export type CommandKind = keyof typeof COMMAND_KINDS;
export const commandKind = z.enum(['light.set', 'feeder.dispense', 'pump.set', 'config.apply']);

/** What a person may send; schedules go through the device's configuration instead. */
export const sendCommandRequest = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('light.set'),
    outputId: uuid,
    on: z.boolean(),
    /** Only with `on`; at most the output's maximum. */
    brightness: between(HARD_LIMITS.light.maxBrightness).optional(),
  }),
  z.object({
    kind: z.literal('feeder.dispense'),
    outputId: uuid,
    portions: between(HARD_LIMITS.feeder.maxPortions),
  }),
  z.object({ kind: z.literal('pump.set'), outputId: uuid, on: z.boolean() }),
]);
export type SendCommandRequest = z.infer<typeof sendCommandRequest>;

export const COMMAND_STATUSES = {
  pending: 'Waiting to be sent',
  sent: 'Sent, waiting for the device',
  acknowledged: 'Done',
  rejected: 'Refused by the device',
  failed: 'No answer from the device',
  expired: 'Not sent in time',
} as const;
export type CommandStatus = keyof typeof COMMAND_STATUSES;
export const commandStatus = z.enum(['pending', 'sent', 'acknowledged', 'rejected', 'failed', 'expired']);
/** Still in flight: the screen keeps checking these. */
export const OPEN_COMMAND_STATUSES: readonly CommandStatus[] = ['pending', 'sent'];

/** Seconds a sent command waits for the device's acknowledgment before it fails. */
export const COMMAND_ACK_SECONDS = 30;

export const deviceCommand = z.object({
  id: uuid,
  deviceId: uuid,
  kind: commandKind,
  output: z.object({ id: uuid, key: z.string(), name: z.string() }).nullable(),
  params: z.record(z.string(), z.unknown()),
  /** person, or automation (a rule acting on a confirmed alert). */
  source: z.enum(['person', 'automation']),
  alertId: uuid.nullable(),
  status: commandStatus,
  /** The device's reason for refusing, `no_ack`, `superseded` or `not_sent`. */
  reason: z.string().nullable(),
  requestedByName: z.string().nullable(),
  createdAt: z.string(),
  sentAt: z.string().nullable(),
  finishedAt: z.string().nullable(),
  expiresAt: z.string(),
});
export type DeviceCommand = z.infer<typeof deviceCommand>;

export const commandQuery = z.object({
  status: z.enum(['open', 'pending', 'sent', 'acknowledged', 'rejected', 'failed', 'expired']).optional(),
  cursor: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

/** Published to `abos/{tenant}/devices/{id}/commands`, and returned by `GET /devices/:id/commands/pending`. */
export const commandMessage = z.object({
  id: uuid,
  kind: commandKind,
  /** The output's key; null for config.apply. */
  output: z.string().nullable(),
  params: z.record(z.string(), z.unknown()),
  /** The device should not act on a command after this time. */
  expiresAt: z.string(),
});
export type CommandMessage = z.infer<typeof commandMessage>;

/** The device's answer, on `…/commands/ack` or `POST /devices/:id/commands/:commandId/ack`. */
export const commandAck = z.object({
  id: uuid,
  result: z.enum(['done', 'rejected']),
  reason: z.string().trim().max(200).optional(),
  /** The output's state after acting, when the device knows it. */
  state: z
    .object({
      on: z.boolean().optional(),
      brightness: z.number().int().min(0).max(100).optional(),
    })
    .optional(),
});
export type CommandAck = z.infer<typeof commandAck>;

export const ackResult = z.object({
  /** acknowledged or rejected; `late` when the command had already failed or expired; `unknown` otherwise. */
  status: z.enum(['acknowledged', 'rejected', 'late', 'unknown']),
});

// Schedules (remote configuration) -------------------------------------------------------------------

const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use a 24-hour time such as 08:30');

export const scheduleRequest = z.object({
  lights: z
    .array(
      z
        .object({
          outputId: uuid,
          on: hhmm,
          off: hhmm,
          brightness: between(HARD_LIMITS.light.maxBrightness),
        })
        .refine((l) => l.on !== l.off, { message: 'On and off must differ', path: ['off'] }),
    )
    .max(32),
  feedings: z
    .array(z.object({ outputId: uuid, at: hhmm, portions: between(HARD_LIMITS.feeder.maxPortions) }))
    .max(48),
});
export type ScheduleRequest = z.infer<typeof scheduleRequest>;

export const deviceConfig = z.object({
  /** The latest version; null when the device never had a schedule. */
  version: z.number().int().nullable(),
  /** The version the device reports it runs. */
  appliedVersion: z.number().int().nullable(),
  appliedAt: z.string().nullable(),
  timezone: z.string().nullable(),
  lights: z.array(
    z.object({
      outputId: uuid,
      outputKey: z.string(),
      on: z.string(),
      off: z.string(),
      brightness: z.number(),
    }),
  ),
  feedings: z.array(
    z.object({ outputId: uuid, outputKey: z.string(), at: z.string(), portions: z.number() }),
  ),
  createdAt: z.string().nullable(),
  createdByName: z.string().nullable(),
  /** The status of the command that carries the latest version. */
  delivery: commandStatus.nullable(),
});
export type DeviceConfig = z.infer<typeof deviceConfig>;

// Automation ------------------------------------------------------------------------------------------

export const tankAutomation = z.object({
  tankId: uuid,
  /** A confirmed leak alert sends a switch-off command to every active pump on the tank's devices. */
  leakPumpsOff: z.boolean(),
  pumps: z.number().int(),
  updatedAt: z.string().nullable(),
  updatedByName: z.string().nullable(),
});
export type TankAutomation = z.infer<typeof tankAutomation>;

export const setTankAutomationRequest = z.object({ leakPumpsOff: z.boolean() });

// Firmware --------------------------------------------------------------------------------------------

export const FIRMWARE_STATUSES = {
  approved: 'Approved version',
  differs: 'Not the approved version',
  no_approval: 'No approved version for this model',
  unknown: 'Version not reported',
} as const;
export type FirmwareStatus = keyof typeof FIRMWARE_STATUSES;

/** Pure: how a device's reported version compares with its model's approved one (exact match). */
export function firmwareStatus(reported: string | null, approved: string | null): FirmwareStatus {
  if (!reported) return 'unknown';
  if (!approved) return 'no_approval';
  return reported.trim() === approved.trim() ? 'approved' : 'differs';
}

export const setFirmwareApprovalRequest = z.object({
  manufacturer: name,
  model: name,
  version: z.string().trim().min(1).max(40),
  note: z.string().trim().max(500).nullable().default(null),
});

export const firmwareApproval = z.object({
  id: uuid,
  manufacturer: z.string(),
  model: z.string(),
  version: z.string(),
  note: z.string().nullable(),
  approvedByName: z.string().nullable(),
  approvedAt: z.string(),
  /** Devices of this manufacturer and model that are not retired, and how many run the approved version. */
  devices: z.number().int(),
  onApproved: z.number().int(),
});
export type FirmwareApproval = z.infer<typeof firmwareApproval>;

export const deviceFirmware = z.object({
  reported: z.string().nullable(),
  approved: z.string().nullable(),
  status: z.enum(['approved', 'differs', 'no_approval', 'unknown']),
  history: z.array(z.object({ version: z.string(), reportedAt: z.string() })),
});
export type DeviceFirmware = z.infer<typeof deviceFirmware>;
