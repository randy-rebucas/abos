import { z } from 'zod';
import {
  maintenanceTask,
  MAINTENANCE_TASKS,
  readingEvaluation,
  tankParameterView,
  testMethod,
  waterParameter,
  waterValueInput,
} from './care.js';
import { cursorQuery, isoDateTime, uuid } from './common.js';
import { isoDate } from './inventory.js';
import { waterType } from './knowledge.js';

/**
 * The customer app (spec §3.8 "Customer Aquarium Profiles", §11 C; Milestone 10a, ADR-036).
 *
 * A customer is a platform user (the same `users` identity as staff). Their aquariums, equipment,
 * livestock, plants, water tests, maintenance log and reminders belong to them, not to any shop:
 * the rows carry the owner's user id and owner-only row-level security. A customer links to a shop
 * with the shop's code (or its QR) and then shares chosen aquariums with it, read-only; they can
 * revoke a share or end the link at any time, and every time a shop opens a shared aquarium it is
 * logged where the customer can see it (owner decision 2026-12-06, ADR-008).
 */

const text = (max: number) => z.string().trim().min(1).max(max);
const optText = (max: number) => z.string().trim().max(max).nullable().default(null);
const patchText = (max: number) => z.string().trim().max(max).nullable();

export const CUSTOMER_LIMITS = {
  aquariums: 20,
  equipment: 40,
  inhabitants: 100,
  reminders: 50,
  timesPerDay: 6,
  pushDevices: 10,
} as const;

// Aquariums ----------------------------------------------------------------------------------------

const dimension = z.number().positive().max(1000).nullable();

export const aquariumFields = z.object({
  name: text(80),
  waterType,
  /** Water volume in litres. */
  volumeLiters: z.number().positive().max(100_000).nullable().default(null),
  lengthCm: dimension.default(null),
  widthCm: dimension.default(null),
  heightCm: dimension.default(null),
  setUpOn: isoDate.nullable().default(null),
  notes: optText(1000),
});
export const createAquariumRequest = aquariumFields;
export type CreateAquariumRequest = z.infer<typeof createAquariumRequest>;
export const updateAquariumRequest = z
  .object({
    name: text(80),
    waterType,
    volumeLiters: z.number().positive().max(100_000).nullable(),
    lengthCm: dimension,
    widthCm: dimension,
    heightCm: dimension,
    setUpOn: isoDate.nullable(),
    notes: patchText(1000),
  })
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'Nothing to change');

export const EQUIPMENT_KINDS = {
  filter: 'Filter',
  heater: 'Heater',
  light: 'Light',
  pump: 'Pump or powerhead',
  air: 'Air pump',
  co2: 'CO₂ system',
  skimmer: 'Protein skimmer',
  chiller: 'Chiller',
  substrate: 'Substrate',
  decoration: 'Decoration',
  other: 'Other',
} as const;
export type EquipmentKind = keyof typeof EQUIPMENT_KINDS;
export const equipmentKind = z.enum(Object.keys(EQUIPMENT_KINDS) as [EquipmentKind, ...EquipmentKind[]]);

export const equipmentFields = z.object({
  kind: equipmentKind,
  name: text(120),
  installedOn: isoDate.nullable().default(null),
  notes: optText(500),
});
export const updateEquipmentRequest = z
  .object({ kind: equipmentKind, name: text(120), installedOn: isoDate.nullable(), notes: patchText(500) })
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'Nothing to change');
export const equipmentView = equipmentFields.extend({ id: uuid, createdAt: isoDateTime });
export type EquipmentView = z.infer<typeof equipmentView>;

export const INHABITANT_KINDS = {
  fish: 'Fish',
  invertebrate: 'Invertebrate',
  plant: 'Plant',
  coral: 'Coral',
} as const;
export type InhabitantKind = keyof typeof INHABITANT_KINDS;
export const inhabitantKind = z.enum(Object.keys(INHABITANT_KINDS) as [InhabitantKind, ...InhabitantKind[]]);

export const inhabitantFields = z.object({
  kind: inhabitantKind,
  /** A published species, when the customer picked one; its facts give the water ranges. */
  speciesId: uuid.nullable().default(null),
  /** What the customer calls it; required even with a species. */
  name: text(120),
  count: z.number().int().min(1).max(10_000),
  addedOn: isoDate.nullable().default(null),
  notes: optText(500),
});
export const updateInhabitantRequest = z
  .object({
    name: text(120),
    count: z.number().int().min(1).max(10_000),
    notes: patchText(500),
    /** Set to take it out of the aquarium (kept in the history); null puts it back. */
    removedOn: isoDate.nullable(),
  })
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'Nothing to change');
export const inhabitantView = inhabitantFields.extend({
  id: uuid,
  species: z.object({ id: uuid, scientificName: z.string(), commonName: z.string().nullable() }).nullable(),
  removedOn: isoDate.nullable(),
  createdAt: isoDateTime,
});
export type InhabitantView = z.infer<typeof inhabitantView>;

// Water tests and maintenance ------------------------------------------------------------------------

export const recordCustomerTestRequest = z.object({
  /** Defaults to now; never in the future. */
  measuredAt: isoDateTime.optional(),
  method: testMethod,
  values: z
    .array(waterValueInput)
    .min(1)
    .max(11)
    .refine((l) => new Set(l.map((v) => v.parameter)).size === l.length, 'A parameter is listed twice'),
  notes: optText(1000),
});
export type RecordCustomerTestRequest = z.infer<typeof recordCustomerTestRequest>;

export const customerReading = z.object({
  parameter: waterParameter,
  value: z.number(),
  unit: z.string(),
  /** Against the aquarium's range now (ranges follow the livestock, so they can change). */
  evaluation: readingEvaluation,
});
export const customerTest = z.object({
  id: uuid,
  aquariumId: uuid,
  measuredAt: isoDateTime,
  method: testMethod,
  notes: z.string().nullable(),
  values: z.array(customerReading),
  createdAt: isoDateTime,
});
export type CustomerTest = z.infer<typeof customerTest>;
export const customerTestPage = z.object({ items: z.array(customerTest), nextCursor: z.string().nullable() });

export const recordCustomerMaintenanceRequest = z.object({
  task: maintenanceTask,
  /** Defaults to now; never in the future. */
  doneAt: isoDateTime.optional(),
  notes: optText(1000),
});
export const customerMaintenance = z.object({
  id: uuid,
  aquariumId: uuid,
  task: maintenanceTask,
  doneAt: isoDateTime,
  notes: z.string().nullable(),
  reminderId: uuid.nullable(),
  createdAt: isoDateTime,
});
export type CustomerMaintenance = z.infer<typeof customerMaintenance>;
export const customerMaintenancePage = z.object({
  items: z.array(customerMaintenance),
  nextCursor: z.string().nullable(),
});

// Aquarium views -----------------------------------------------------------------------------------

export const aquariumShareView = z.object({
  id: uuid,
  linkId: uuid,
  shop: z.object({ id: uuid, name: z.string() }),
  grantedAt: isoDateTime,
});
export type AquariumShareView = z.infer<typeof aquariumShareView>;

export const aquariumSummary = aquariumFields.extend({
  id: uuid,
  /** Inhabitants still in the aquarium, by kind. */
  counts: z.object({
    fish: z.number().int(),
    invertebrate: z.number().int(),
    plant: z.number().int(),
    coral: z.number().int(),
  }),
  /** Parameters whose latest value is outside the range. */
  outOfRange: z.number().int(),
  lastTestAt: isoDateTime.nullable(),
  sharedWith: z.number().int(),
  createdAt: isoDateTime,
});
export type AquariumSummary = z.infer<typeof aquariumSummary>;
export const aquariumList = z.object({ items: z.array(aquariumSummary) });

export const aquariumDetail = aquariumSummary.extend({
  equipment: z.array(equipmentView),
  inhabitants: z.array(inhabitantView),
  /** Ranges from the published facts of the species in it (none are invented), with the latest values. */
  water: z.array(tankParameterView),
  /** Inhabitants with no published species, so they give no ranges. */
  withoutKnowledge: z.array(z.object({ id: uuid, name: z.string() })),
  /** Only for the owner; a shop does not see who else the aquarium is shared with. */
  shares: z.array(aquariumShareView),
});
export type AquariumDetail = z.infer<typeof aquariumDetail>;

// Shops, links and shares ---------------------------------------------------------------------------

/**
 * A shop's link code: 8 characters from an alphabet without look-alikes, shown as XXXX-XXXX. The QR
 * holds the app link `abos-customer://link-shop?code=XXXXXXXX`.
 */
export const LINK_CODE_ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
export const LINK_CODE_LENGTH = 8;
export const linkCode = z
  .string()
  .trim()
  .transform((s) => s.toUpperCase().replace(/[\s-]/g, ''))
  .pipe(z.string().regex(new RegExp(`^[${LINK_CODE_ALPHABET}]{${LINK_CODE_LENGTH}}$`), 'Not a shop code'));
export function formatLinkCode(code: string): string {
  return `${code.slice(0, 4)}-${code.slice(4)}`;
}
export const LINK_URL_SCHEME = 'abos-customer';
export function linkShopUrl(code: string): string {
  return `${LINK_URL_SCHEME}://link-shop?code=${code}`;
}

export const shopLookupQuery = z.object({ code: linkCode });
export const shopPreview = z.object({ id: uuid, name: z.string(), alreadyLinked: z.boolean() });
export type ShopPreview = z.infer<typeof shopPreview>;
export const linkShopRequest = z.object({ code: linkCode });

export const shopLink = z.object({
  id: uuid,
  shop: z.object({ id: uuid, name: z.string() }),
  status: z.enum(['active', 'ended']),
  linkedAt: isoDateTime,
  endedAt: isoDateTime.nullable(),
  endedBy: z.enum(['customer', 'shop']).nullable(),
  /** Aquariums shared with this shop now. */
  sharedAquariums: z.array(z.object({ id: uuid, name: z.string() })),
});
export type ShopLink = z.infer<typeof shopLink>;
export const shopLinkList = z.object({ items: z.array(shopLink) });

export const shareAquariumRequest = z.object({ linkId: uuid });

export const shareAccess = z.object({
  id: uuid,
  shop: z.object({ id: uuid, name: z.string() }),
  aquariumId: uuid,
  aquariumName: z.string(),
  at: isoDateTime,
});
export const shareAccessPage = z.object({ items: z.array(shareAccess), nextCursor: z.string().nullable() });

// Reminders ----------------------------------------------------------------------------------------

export const REMINDER_KINDS = {
  feeding: 'Feeding',
  maintenance: 'Maintenance',
  water_test: 'Water test',
  custom: 'Other',
} as const;
export type ReminderKind = keyof typeof REMINDER_KINDS;
export const reminderKind = z.enum(Object.keys(REMINDER_KINDS) as [ReminderKind, ...ReminderKind[]]);

export function validTimeZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

export const timeOfDay = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use HH:MM (24-hour)');
export const reminderSchedule = z.object({
  /** Every this many days, counted from `startsOn`. */
  everyDays: z.number().int().min(1).max(365),
  /** Local times on each due day. */
  times: z
    .array(timeOfDay)
    .min(1)
    .max(CUSTOMER_LIMITS.timesPerDay)
    .refine((l) => new Set(l).size === l.length, 'A time is listed twice'),
  startsOn: isoDate,
  /** IANA time zone of the person's device, such as Asia/Manila. */
  timeZone: z.string().max(64).refine(validTimeZone, 'Unknown time zone'),
});
export type ReminderSchedule = z.infer<typeof reminderSchedule>;

const reminderBase = z.object({
  kind: reminderKind,
  title: text(80),
  aquariumId: uuid.nullable().default(null),
  /** For maintenance reminders: marking one done records this task on the aquarium. */
  task: maintenanceTask.nullable().default(null),
  schedule: reminderSchedule,
  notes: optText(500),
});
export const createReminderRequest = reminderBase.superRefine((r, ctx) => {
  if (r.kind === 'maintenance' && !r.task)
    ctx.addIssue({ code: 'custom', path: ['task'], message: 'Choose the maintenance task' });
  if (r.kind !== 'maintenance' && r.task)
    ctx.addIssue({ code: 'custom', path: ['task'], message: 'Only maintenance reminders have a task' });
  if (r.kind === 'maintenance' && !r.aquariumId)
    ctx.addIssue({ code: 'custom', path: ['aquariumId'], message: 'Choose the aquarium' });
});
export type CreateReminderRequest = z.infer<typeof createReminderRequest>;
export const updateReminderRequest = z
  .object({
    title: text(80),
    schedule: reminderSchedule,
    notes: patchText(500),
    active: z.boolean(),
  })
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'Nothing to change');
export const reminderDoneRequest = z.object({ notes: optText(1000) });

export const reminderView = z.object({
  id: uuid,
  kind: reminderKind,
  title: z.string(),
  aquarium: z.object({ id: uuid, name: z.string() }).nullable(),
  task: maintenanceTask.nullable(),
  schedule: reminderSchedule,
  notes: z.string().nullable(),
  active: z.boolean(),
  nextDueAt: isoDateTime.nullable(),
  lastFiredAt: isoDateTime.nullable(),
  lastDoneAt: isoDateTime.nullable(),
  createdAt: isoDateTime,
});
export type ReminderView = z.infer<typeof reminderView>;
export const reminderList = z.object({ items: z.array(reminderView) });

export function reminderTitle(kind: ReminderKind, task: keyof typeof MAINTENANCE_TASKS | null): string {
  return kind === 'maintenance' && task ? MAINTENANCE_TASKS[task] : REMINDER_KINDS[kind];
}

/** The offset of a time zone from UTC at an instant, in milliseconds. */
function zoneOffset(utcMs: number, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(new Date(utcMs));
  const get = (t: string) => Number(parts.find((p) => p.type === t)!.value);
  const asUtc = Date.UTC(
    get('year'),
    get('month') - 1,
    get('day'),
    get('hour'),
    get('minute'),
    get('second'),
  );
  return asUtc - Math.floor(utcMs / 1000) * 1000;
}

/** The instant of a local date and time in a time zone (a time skipped by daylight saving moves on). */
export function zonedInstant(date: string, time: string, timeZone: string): Date {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  const [hh, mm] = time.split(':').map(Number) as [number, number];
  const local = Date.UTC(y, m - 1, d, hh, mm);
  let utc = local - zoneOffset(local, timeZone);
  utc = local - zoneOffset(utc, timeZone);
  return new Date(utc);
}

/** The local calendar date of an instant in a time zone, as YYYY-MM-DD. */
export function zonedDate(at: Date, timeZone: string): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(at);
}

const DAY = 86_400_000;
const dayNumber = (date: string) =>
  Date.UTC(+date.slice(0, 4), +date.slice(5, 7) - 1, +date.slice(8, 10)) / DAY;
const fromDayNumber = (n: number) => new Date(n * DAY).toISOString().slice(0, 10);

/**
 * Pure: the first time a schedule is due strictly after `after` (shared by the API, the worker and
 * the app). Missed times are not caught up: a reminder that was off or unsent moves to its next
 * time from now.
 */
export function nextReminderDue(s: ReminderSchedule, after: Date): Date {
  const times = [...s.times].sort();
  const start = dayNumber(s.startsOn);
  // A day early, so a time zone ahead of UTC never skips today's remaining times.
  const today = dayNumber(zonedDate(after, s.timeZone)) - 1;
  let day = today <= start ? start : start + Math.floor((today - start) / s.everyDays) * s.everyDays;
  for (let i = 0; i < 4; i++, day += s.everyDays) {
    const date = fromDayNumber(day);
    for (const t of times) {
      const at = zonedInstant(date, t, s.timeZone);
      if (at.getTime() > after.getTime()) return at;
    }
  }
  // Unreachable for valid schedules (every cycle has at least one time).
  throw new Error('No next reminder time');
}

// Notifications and push --------------------------------------------------------------------------

export const NOTIFICATION_KINDS = {
  reminder: 'Reminder',
  shop_link: 'Shop link',
  crm_link: 'Customer record',
  service_quotation: 'Service quotation',
  service_report: 'Service report',
  system: 'ABOS',
} as const;
export type NotificationKind = keyof typeof NOTIFICATION_KINDS;
export const notificationKind = z.enum(
  Object.keys(NOTIFICATION_KINDS) as [NotificationKind, ...NotificationKind[]],
);

export const notificationView = z.object({
  id: uuid,
  kind: notificationKind,
  title: z.string(),
  body: z.string(),
  /** Where the app opens it, such as { reminderId, aquariumId }. */
  data: z.record(z.string(), z.string()),
  createdAt: isoDateTime,
  readAt: isoDateTime.nullable(),
});
export type NotificationView = z.infer<typeof notificationView>;
export const notificationPage = z.object({
  items: z.array(notificationView),
  unread: z.number().int(),
  nextCursor: z.string().nullable(),
});
export const markNotificationsRequest = z.union([
  z.object({ ids: z.array(uuid).min(1).max(100) }),
  z.object({ all: z.literal(true) }),
]);

/** An Expo push token, as `getExpoPushTokenAsync` returns it. */
export const expoPushToken = z
  .string()
  .regex(/^Expo(nent)?PushToken\[[A-Za-z0-9_-]{10,100}\]$/, 'Not an Expo push token');
export const registerPushDeviceRequest = z.object({
  token: expoPushToken,
  platform: z.enum(['ios', 'android']),
  deviceName: optText(80),
});
export const pushDeviceResult = z.object({
  id: uuid,
  /** False when the server has no push provider configured: notifications still reach the in-app list. */
  pushConfigured: z.boolean(),
});

// The shop's side ----------------------------------------------------------------------------------

export const customerAppSettings = z.object({
  /** Null until the shop creates one. */
  code: z.string().nullable(),
  link: z.string().nullable(),
  activeLinks: z.number().int(),
  sharedAquariums: z.number().int(),
  rotatedAt: isoDateTime.nullable(),
});
export type CustomerAppSettings = z.infer<typeof customerAppSettings>;

export const linkedCustomer = z.object({
  linkId: uuid,
  name: z.string(),
  email: z.string(),
  linkedAt: isoDateTime,
  aquariums: z.array(z.object({ id: uuid, name: z.string(), waterType, grantedAt: isoDateTime })),
});
export type LinkedCustomer = z.infer<typeof linkedCustomer>;
export const linkedCustomerPage = z.object({
  items: z.array(linkedCustomer),
  nextCursor: z.string().nullable(),
});
export const linkedCustomerQuery = cursorQuery.extend({ q: z.string().trim().max(80).optional() });

/** What a shop sees of a shared aquarium: everything but the owner's other shares. */
export const sharedAquariumView = aquariumDetail.omit({ shares: true, sharedWith: true }).extend({
  owner: z.object({ linkId: uuid, name: z.string() }),
  recentTests: z.array(customerTest),
  recentMaintenance: z.array(customerMaintenance),
});
export type SharedAquariumView = z.infer<typeof sharedAquariumView>;
