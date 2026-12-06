import { z } from 'zod';
import { isoDateTime, uuid } from './common.js';
import { isoDate, quantity } from './inventory.js';
import { type SpeciesFact, waterType } from './knowledge.js';

/**
 * Aquatic care (spec §3.4, §3.5; Milestone 7a). Water tests on tanks are judged against an
 * effective safe range per parameter: the intersection of the ranges of the species stocked in the
 * tank (published species knowledge), narrowed by the tank's aquarium-type profile (published by
 * platform knowledge staff, with a source per range), unless the shop overrides the range for that
 * tank. Nothing is seeded: without knowledge a value has no reference range, never an invented one.
 *
 * Health records and treatments: a person records what they see and what they give. ABOS gives no
 * diagnosis and no dosing advice. A dose taken from stock moves the product out of inventory and
 * adds its cost to the treated batches' cost pool (ADR-027).
 */

const text = (max: number) => z.string().trim().min(1).max(max);
const optText = (max: number) => z.string().trim().max(max).nullable().default(null);
const patchText = (max: number) => z.string().trim().max(max).nullable();

// Water parameters ----------------------------------------------------------------------------------

export interface WaterParameterInfo {
  name: string;
  unit: string;
  min: number;
  max: number;
  step: number;
  /** The species fact that holds a range for this parameter, if any. */
  speciesFact?: SpeciesFact;
}

/** Spec §3.4 "Water Parameters". Units are fixed so readings and ranges always compare. */
export const WATER_PARAMETERS = {
  temperature: { name: 'Temperature', unit: '°C', min: 0, max: 45, step: 0.1, speciesFact: 'temperature' },
  ph: { name: 'pH', unit: 'pH', min: 0, max: 14, step: 0.01, speciesFact: 'ph' },
  ammonia: { name: 'Ammonia (total)', unit: 'mg/L', min: 0, max: 20, step: 0.01 },
  nitrite: { name: 'Nitrite', unit: 'mg/L', min: 0, max: 20, step: 0.01 },
  nitrate: { name: 'Nitrate', unit: 'mg/L', min: 0, max: 500, step: 0.1 },
  gh: { name: 'General hardness', unit: 'dGH', min: 0, max: 50, step: 0.1, speciesFact: 'hardness' },
  kh: { name: 'Carbonate hardness', unit: 'dKH', min: 0, max: 50, step: 0.1 },
  salinity: {
    name: 'Salinity (specific gravity)',
    unit: 'SG',
    min: 1,
    max: 1.04,
    step: 0.001,
    speciesFact: 'salinity',
  },
  dissolved_oxygen: { name: 'Dissolved oxygen', unit: 'mg/L', min: 0, max: 30, step: 0.1 },
  phosphate: { name: 'Phosphate', unit: 'mg/L', min: 0, max: 20, step: 0.01 },
  conductivity: { name: 'Conductivity', unit: 'µS/cm', min: 0, max: 100_000, step: 1 },
} as const satisfies Record<string, WaterParameterInfo>;
export type WaterParameter = keyof typeof WATER_PARAMETERS;
export const WATER_PARAMETER_KEYS = Object.keys(WATER_PARAMETERS) as WaterParameter[];
export const waterParameter = z.enum(WATER_PARAMETER_KEYS as [WaterParameter, ...WaterParameter[]]);

/** Whether a value fits a parameter's scale and step (pure; shared by the API and the web). */
export function validParameterValue(p: WaterParameter, v: number): string | null {
  const info: WaterParameterInfo = WATER_PARAMETERS[p];
  if (!Number.isFinite(v) || v < info.min || v > info.max)
    return `${info.name} must be between ${info.min} and ${info.max} ${info.unit}`;
  if (Math.abs(Math.round(v / info.step) * info.step - v) > info.step / 1000)
    return `${info.name}: use steps of ${info.step}`;
  return null;
}

export const parameterRange = z
  .object({ parameter: waterParameter, min: z.number(), max: z.number() })
  .superRefine((r, ctx) => {
    for (const v of [r.min, r.max]) {
      const err = validParameterValue(r.parameter, v);
      if (err) ctx.addIssue({ code: 'custom', message: err });
    }
    if (r.min > r.max) ctx.addIssue({ code: 'custom', message: 'The minimum must not be above the maximum' });
  });
export type ParameterRange = z.infer<typeof parameterRange>;

const uniqueParameters = <T extends { parameter: WaterParameter }>(list: T[]) =>
  new Set(list.map((r) => r.parameter)).size === list.length;

export const TEST_METHODS = {
  test_strip: 'Test strip',
  liquid_kit: 'Liquid test kit',
  meter: 'Meter or probe',
  sensor: 'Sensor',
  lab: 'Laboratory',
} as const;
export type TestMethod = keyof typeof TEST_METHODS;
export const testMethod = z.enum(Object.keys(TEST_METHODS) as [TestMethod, ...TestMethod[]]);

/** How a value compares with the tank's effective range when it was recorded. */
export const readingEvaluation = z.enum(['in_range', 'low', 'high', 'no_reference']);
export type ReadingEvaluation = z.infer<typeof readingEvaluation>;

/** Pure: judge a value against a range. */
export function evaluateReading(
  value: number,
  range: { min: number; max: number } | null,
): ReadingEvaluation {
  if (!range) return 'no_reference';
  if (value < range.min) return 'low';
  if (value > range.max) return 'high';
  return 'in_range';
}

// Aquarium-type profiles (platform knowledge) ------------------------------------------------------

export const profileCitation = z.object({
  parameter: waterParameter,
  sourceId: uuid,
  note: optText(200),
});
export const profileCitationView = z.object({
  parameter: waterParameter,
  sourceId: uuid,
  sourceTitle: z.string(),
  sourceUrl: z.string().nullable(),
  note: z.string().nullable(),
});

export const waterProfileFields = z.object({
  /** Such as "Planted freshwater community" or "Reef (SPS)". */
  name: text(80),
  waterType,
  description: optText(1000),
  ranges: z.array(parameterRange).max(11).refine(uniqueParameters, 'A parameter is listed twice'),
});
export type WaterProfileFields = z.infer<typeof waterProfileFields>;

export const knowledgeStatus = z.enum(['draft', 'published', 'archived']);

/** The control plane's view: the working copy. */
export const waterProfileRecord = waterProfileFields.extend({
  id: uuid,
  status: knowledgeStatus,
  publishedVersion: z.number().int().nullable(),
  unpublishedChanges: z.boolean(),
  citations: z.array(profileCitationView),
  /** Ranges without a source; publishing is refused while any remain. */
  uncitedParameters: z.array(waterParameter),
  createdAt: isoDateTime,
  updatedAt: isoDateTime,
  updatedByName: z.string().nullable(),
});
export type WaterProfileRecord = z.infer<typeof waterProfileRecord>;
export const waterProfileRecordList = z.object({ items: z.array(waterProfileRecord) });

export const createWaterProfileRequest = waterProfileFields.extend({
  citations: z.array(profileCitation).max(60).default([]),
});
export const updateWaterProfileRequest = z
  .object({
    name: text(80),
    waterType,
    description: patchText(1000),
    ranges: waterProfileFields.shape.ranges,
    citations: z.array(profileCitation).max(60),
  })
  .partial();

/** A published profile as businesses see it. */
export const waterProfile = waterProfileFields.extend({
  id: uuid,
  version: z.number().int(),
  archived: z.boolean(),
  publishedAt: isoDateTime,
  citations: z.array(profileCitationView),
});
export type WaterProfile = z.infer<typeof waterProfile>;
export const waterProfileList = z.object({ items: z.array(waterProfile) });

// A tank's effective ranges -----------------------------------------------------------------------

export const tankRangeOverride = z.object({
  parameter: waterParameter,
  min: z.number(),
  max: z.number(),
  note: optText(300),
});
export const setTankRangesRequest = z.object({
  /** Replaces every override of the tank; an empty list removes them. */
  overrides: z
    .array(tankRangeOverride)
    .max(11)
    .refine(uniqueParameters, 'A parameter is listed twice')
    .superRefine((list, ctx) => {
      for (const r of list) {
        const p = parameterRange.safeParse(r);
        if (!p.success)
          ctx.addIssue({ code: 'custom', message: p.error.issues[0]?.message ?? 'Invalid range' });
      }
    }),
});

export const rangeSource = z.object({
  kind: z.enum(['species', 'profile', 'override']),
  /** The species' scientific name, the profile's name, or "Tank override". */
  label: z.string(),
  min: z.number(),
  max: z.number(),
  note: z.string().nullable(),
});

export const latestReading = z.object({
  value: z.number(),
  measuredAt: isoDateTime,
  testId: uuid,
  /** Against the current effective range. */
  evaluation: readingEvaluation,
});

export const tankParameterView = z.object({
  parameter: waterParameter,
  name: z.string(),
  unit: z.string(),
  /** The effective safe range; null when nothing is known or the known ranges do not overlap. */
  range: z.object({ min: z.number(), max: z.number() }).nullable(),
  basis: z.enum(['override', 'knowledge', 'none']),
  /** The stocked species and the profile have no common range: an incompatible mix. */
  conflict: z.boolean(),
  sources: z.array(rangeSource),
  latest: latestReading.nullable(),
});
export type TankParameterView = z.infer<typeof tankParameterView>;

/** Species facts that hold a range for a water parameter. */
export const SPECIES_RANGE_FACTS = {
  temperature: 'temperature',
  ph: 'ph',
  gh: 'hardness',
  salinity: 'salinity',
} as const satisfies Partial<Record<WaterParameter, 'temperature' | 'ph' | 'hardness' | 'salinity'>>;

type RangeSource = z.infer<typeof rangeSource>;

/**
 * Pure: the effective range of one parameter from its sources (ADR-030). Knowledge ranges
 * (species and profile) intersect; when they do not overlap there is no range and a conflict. An
 * override replaces the knowledge range. Used for shop tanks and customers' own aquariums.
 */
export function combineRanges(sources: readonly RangeSource[]): {
  range: { min: number; max: number } | null;
  basis: TankParameterView['basis'];
  conflict: boolean;
} {
  const knowledge = sources.filter((s) => s.kind !== 'override');
  let conflict = false;
  let range: { min: number; max: number } | null = null;
  if (knowledge.length > 0) {
    const min = Math.max(...knowledge.map((s) => s.min));
    const max = Math.min(...knowledge.map((s) => s.max));
    if (min <= max) range = { min, max };
    else conflict = true;
  }
  const override = sources.find((s) => s.kind === 'override');
  if (override) return { range: { min: override.min, max: override.max }, basis: 'override', conflict };
  return { range, basis: range ? 'knowledge' : 'none', conflict };
}

export const tankWater = z.object({
  tankId: uuid,
  profile: z
    .object({ id: uuid, name: z.string(), version: z.number().int(), archived: z.boolean() })
    .nullable(),
  /** Published species stocked in the tank now. */
  species: z.array(z.object({ id: uuid, scientificName: z.string(), version: z.number().int() })),
  /** Listings in the tank with no published species record, so no ranges. */
  listingsWithoutKnowledge: z.array(z.object({ id: uuid, name: z.string() })),
  parameters: z.array(tankParameterView),
});
export type TankWater = z.infer<typeof tankWater>;

// Water tests -------------------------------------------------------------------------------------

export const waterValueInput = z
  .object({ parameter: waterParameter, value: z.number() })
  .superRefine((v, ctx) => {
    const err = validParameterValue(v.parameter, v.value);
    if (err) ctx.addIssue({ code: 'custom', message: err });
  });

const testBody = {
  method: testMethod,
  values: z.array(waterValueInput).min(1).max(11).refine(uniqueParameters, 'A parameter is listed twice'),
};

export const recordWaterTestRequest = z.object({
  /** Defaults to now; never in the future. */
  measuredAt: isoDateTime.optional(),
  ...testBody,
  notes: optText(1000),
  /** Also record the same values on the other active tanks of the tank's system group (one sump). */
  applyToSystem: z.boolean().default(false),
});

export const waterReading = z.object({
  parameter: waterParameter,
  value: z.number(),
  unit: z.string(),
  /** The effective range when the value was recorded. */
  rangeMin: z.number().nullable(),
  rangeMax: z.number().nullable(),
  evaluation: readingEvaluation,
});

export const waterTest = z.object({
  id: uuid,
  tankId: uuid,
  tankCode: z.string(),
  measuredAt: isoDateTime,
  method: testMethod,
  source: z.enum(['manual', 'maintenance']),
  maintenanceId: uuid.nullable(),
  notes: z.string().nullable(),
  recordedByName: z.string().nullable(),
  values: z.array(waterReading),
  outOfRange: z.number().int(),
  voidedAt: isoDateTime.nullable(),
  voidReason: z.string().nullable(),
  createdAt: isoDateTime,
});
export type WaterTest = z.infer<typeof waterTest>;
export const waterTestList = z.object({ items: z.array(waterTest) });
export const waterTestPage = z.object({ items: z.array(waterTest), nextCursor: z.string().nullable() });

export const waterTestQuery = z.object({
  parameter: waterParameter.optional(),
  from: isoDate.optional(),
  to: isoDate.optional(),
  includeVoided: z
    .enum(['true', 'false'])
    .transform((v) => v === 'true')
    .optional(),
  cursor: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

export const voidRequest = z.object({ reason: text(500) });

// Maintenance -------------------------------------------------------------------------------------

export const MAINTENANCE_TASKS = {
  water_change: 'Water change',
  filter_clean: 'Filter cleaning',
  glass_clean: 'Glass cleaning',
  gravel_vacuum: 'Gravel vacuum',
  equipment_check: 'Equipment check',
  water_test: 'Water test',
  dosing: 'Dosing (fertiliser, additives)',
  plant_trim: 'Plant trimming',
  feeding: 'Feeding',
  other: 'Other',
} as const;
export type MaintenanceTask = keyof typeof MAINTENANCE_TASKS;
export const maintenanceTask = z.enum(
  Object.keys(MAINTENANCE_TASKS) as [MaintenanceTask, ...MaintenanceTask[]],
);

export const maintenanceSchedule = z.object({
  id: uuid,
  tankId: uuid,
  tankCode: z.string(),
  tankName: z.string(),
  warehouseId: uuid,
  task: maintenanceTask,
  title: z.string(),
  intervalDays: z.number().int(),
  nextDueOn: isoDate,
  lastDoneOn: isoDate.nullable(),
  active: z.boolean(),
  notes: z.string().nullable(),
  /** overdue: before today; due: today; upcoming: later. */
  dueState: z.enum(['overdue', 'due', 'upcoming']),
  createdAt: isoDateTime,
});
export type MaintenanceSchedule = z.infer<typeof maintenanceSchedule>;
export const maintenanceScheduleList = z.object({ items: z.array(maintenanceSchedule) });

export const createMaintenanceScheduleRequest = z.object({
  task: maintenanceTask,
  /** Defaults to the task's name. */
  title: z.string().trim().min(1).max(120).optional(),
  intervalDays: z.number().int().min(1).max(365),
  /** Defaults to today. */
  nextDueOn: isoDate.optional(),
  notes: optText(1000),
});
export const updateMaintenanceScheduleRequest = z
  .object({
    title: text(120),
    intervalDays: z.number().int().min(1).max(365),
    nextDueOn: isoDate,
    active: z.boolean(),
    notes: patchText(1000),
  })
  .partial();

export const maintenanceDueQuery = z.object({
  warehouseId: uuid.optional(),
  /** Include tasks due within this many days from today. */
  withinDays: z.coerce.number().int().min(0).max(60).default(7),
});

export const recordMaintenanceRequest = z
  .object({
    task: maintenanceTask,
    /** The schedule this completes; its next due date moves to the performed date plus its interval. */
    scheduleId: uuid.optional(),
    performedAt: isoDateTime.optional(),
    /** Water changes: the share of the tank's water replaced. */
    waterChangePercent: z.number().int().min(1).max(100).optional(),
    notes: optText(1000),
    /** Readings taken during the work. */
    waterTest: z.object(testBody).optional(),
  })
  .refine((r) => r.waterChangePercent === undefined || r.task === 'water_change', {
    message: 'Only a water change has a percentage',
  });

export const maintenanceLog = z.object({
  id: uuid,
  tankId: uuid,
  tankCode: z.string(),
  scheduleId: uuid.nullable(),
  task: maintenanceTask,
  performedAt: isoDateTime,
  waterChangePercent: z.number().int().nullable(),
  notes: z.string().nullable(),
  performedByName: z.string().nullable(),
  waterTestId: uuid.nullable(),
  voidedAt: isoDateTime.nullable(),
  voidReason: z.string().nullable(),
  createdAt: isoDateTime,
});
export type MaintenanceLog = z.infer<typeof maintenanceLog>;
export const maintenanceLogPage = z.object({
  items: z.array(maintenanceLog),
  nextCursor: z.string().nullable(),
});
export const maintenanceLogQuery = z.object({
  task: maintenanceTask.optional(),
  includeVoided: z
    .enum(['true', 'false'])
    .transform((v) => v === 'true')
    .optional(),
  cursor: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

// Health observations -----------------------------------------------------------------------------

/** What a person can see. These are observations, never a diagnosis. */
export const SYMPTOMS = {
  white_spots: 'White spots',
  fin_damage: 'Torn or frayed fins',
  clamped_fins: 'Clamped fins',
  lethargy: 'Lethargic',
  not_eating: 'Not eating',
  gasping: 'Gasping at the surface',
  rapid_breathing: 'Rapid breathing',
  erratic_swimming: 'Erratic swimming',
  flashing: 'Rubbing against objects (flashing)',
  bloating: 'Bloated body',
  cloudy_eyes: 'Cloudy eyes',
  swollen_eyes: 'Swollen eyes',
  ulcers: 'Ulcers or sores',
  discolouration: 'Colour change',
  cotton_growth: 'Cotton-like growth',
  wasting: 'Thin or wasting',
  buoyancy: 'Trouble staying upright',
  excess_mucus: 'Excess slime coat',
  other: 'Other (see notes)',
} as const;
export type Symptom = keyof typeof SYMPTOMS;
export const symptom = z.enum(Object.keys(SYMPTOMS) as [Symptom, ...Symptom[]]);
export const observationSeverity = z.enum(['mild', 'moderate', 'severe']);

export const recordObservationRequest = z
  .object({
    batchId: uuid,
    tankId: uuid.optional(),
    itemId: uuid.optional(),
    observedAt: isoDateTime.optional(),
    symptoms: z
      .array(symptom)
      .max(19)
      .refine((s) => new Set(s).size === s.length, 'A symptom is listed twice'),
    severity: observationSeverity,
    /** Animals showing the signs. */
    affectedCount: z.number().int().min(1).max(1_000_000).nullable().default(null),
    notes: optText(2000),
  })
  .refine((o) => o.symptoms.length > 0 || o.notes !== null, { message: 'Choose a sign or write a note' });

export const observation = z.object({
  id: uuid,
  number: z.string(),
  batchId: uuid,
  batchNumber: z.string(),
  listingName: z.string(),
  warehouseId: uuid,
  tankId: uuid.nullable(),
  tankCode: z.string().nullable(),
  itemId: uuid.nullable(),
  observedAt: isoDateTime,
  symptoms: z.array(symptom),
  severity: observationSeverity,
  affectedCount: z.number().int().nullable(),
  notes: z.string().nullable(),
  recordedByName: z.string().nullable(),
  createdAt: isoDateTime,
});
export type Observation = z.infer<typeof observation>;
export const observationPage = z.object({ items: z.array(observation), nextCursor: z.string().nullable() });
export const observationQuery = z.object({
  batchId: uuid.optional(),
  tankId: uuid.optional(),
  warehouseId: uuid.optional(),
  severity: observationSeverity.optional(),
  from: isoDate.optional(),
  to: isoDate.optional(),
  cursor: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

// Treatments --------------------------------------------------------------------------------------

export const TREATMENT_OUTCOMES = {
  recovered: 'Recovered',
  improved: 'Improved',
  no_change: 'No change',
  worsened: 'Worsened',
  died: 'Animals died',
  stopped: 'Stopped early',
} as const;
export type TreatmentOutcome = keyof typeof TREATMENT_OUTCOMES;
export const treatmentOutcome = z.enum(
  Object.keys(TREATMENT_OUTCOMES) as [TreatmentOutcome, ...TreatmentOutcome[]],
);

export const startTreatmentRequest = z
  .object({
    /** The batches treated; or name a tank to treat every batch in it. */
    batchIds: z.array(uuid).max(30).optional(),
    /** Fry batches (breeding, Milestone 7b) treated with the batches; a tank includes the active ones in it. */
    fryBatchIds: z.array(uuid).max(30).optional(),
    tankId: uuid.optional(),
    /** What is being treated, in the words of the person treating. */
    reason: text(500),
    observationId: uuid.optional(),
    startedAt: isoDateTime.optional(),
    notes: optText(2000),
  })
  .refine(
    (t) =>
      t.tankId === undefined
        ? (t.batchIds?.length ?? 0) + (t.fryBatchIds?.length ?? 0) > 0
        : t.batchIds === undefined && t.fryBatchIds === undefined,
    { message: 'Name the batches or a tank' },
  )
  .refine((t) => !t.batchIds || new Set(t.batchIds).size === t.batchIds.length, {
    message: 'A batch is listed twice',
  })
  .refine((t) => !t.fryBatchIds || new Set(t.fryBatchIds).size === t.fryBatchIds.length, {
    message: 'A fry batch is listed twice',
  });

export const addDoseRequest = z.object({
  givenAt: isoDateTime.optional(),
  /** The medication or product, as named by the person treating. */
  medication: text(120),
  /** The amount given, as recorded (such as "5 ml in 40 L"). ABOS does not suggest doses. */
  amount: optText(120),
  /** Take the product from the treatment's warehouse; its cost goes into the treated batches. */
  stock: z
    .object({
      variantId: uuid,
      quantity,
      /** A lot-tracked product without a lot takes the lots that expire first. */
      lotId: uuid.optional(),
    })
    .optional(),
  notes: optText(1000),
});

export const closeTreatmentRequest = z.object({
  outcome: treatmentOutcome,
  notes: optText(2000),
  /** previous: batches still sick go back to the status they had before (quarantine keeps its end date). */
  batches: z.enum(['previous', 'keep_sick']).default('previous'),
});

export const treatmentBatch = z.object({
  batchId: uuid,
  number: z.string(),
  listingName: z.string(),
  headsAtStart: z.number().int(),
  headsNow: z.number().int(),
  /** Deaths recorded on the batch since the treatment started (voided records excluded). */
  deathsSince: z.number().int(),
  previousStatus: z.string(),
  statusNow: z.string(),
  costAdded: z.number().int(),
});

/** A fry batch treated with the course (Milestone 7b): its share of stock doses joins its cost pool. */
export const treatmentFryBatch = z.object({
  fryBatchId: uuid,
  number: z.string(),
  listingName: z.string(),
  countAtStart: z.number().int(),
  countNow: z.number().int(),
  costAdded: z.number().int(),
});

export const treatmentDose = z.object({
  id: uuid,
  givenAt: isoDateTime,
  medication: z.string(),
  amount: z.string().nullable(),
  variantId: uuid.nullable(),
  sku: z.string().nullable(),
  productName: z.string().nullable(),
  quantity: z.number().nullable(),
  cost: z.number().int(),
  notes: z.string().nullable(),
  recordedByName: z.string().nullable(),
  createdAt: isoDateTime,
});

export const treatmentStatus = z.enum(['active', 'closed']);

export const treatment = z.object({
  id: uuid,
  number: z.string(),
  status: treatmentStatus,
  warehouseId: uuid,
  tankId: uuid.nullable(),
  tankCode: z.string().nullable(),
  reason: z.string(),
  observationId: uuid.nullable(),
  startedAt: isoDateTime,
  startedByName: z.string().nullable(),
  closedAt: isoDateTime.nullable(),
  closedByName: z.string().nullable(),
  outcome: treatmentOutcome.nullable(),
  closingNotes: z.string().nullable(),
  notes: z.string().nullable(),
  currency: z.string(),
  totalCost: z.number().int(),
  batches: z.array(treatmentBatch),
  fryBatches: z.array(treatmentFryBatch),
  doses: z.array(treatmentDose),
});
export type Treatment = z.infer<typeof treatment>;

export const treatmentSummary = z.object({
  id: uuid,
  number: z.string(),
  status: treatmentStatus,
  warehouseId: uuid,
  tankCode: z.string().nullable(),
  reason: z.string(),
  batchNumbers: z.array(z.string()),
  fryBatchNumbers: z.array(z.string()),
  startedAt: isoDateTime,
  closedAt: isoDateTime.nullable(),
  outcome: treatmentOutcome.nullable(),
  doseCount: z.number().int(),
  totalCost: z.number().int(),
});
export const treatmentPage = z.object({
  items: z.array(treatmentSummary),
  nextCursor: z.string().nullable(),
});
export const treatmentQuery = z.object({
  status: treatmentStatus.optional(),
  batchId: uuid.optional(),
  tankId: uuid.optional(),
  warehouseId: uuid.optional(),
  cursor: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

// Mortality analysis and the care overview --------------------------------------------------------

export const mortalityAnalysisQuery = z.object({
  from: isoDate,
  to: isoDate,
  warehouseId: uuid.optional(),
});

const lossRow = {
  heads: z.number().int(),
  /** The dead animals' cost (their share of the cost pool when they died). */
  headCost: z.number().int(),
  /** What was booked as a loss (less than head cost under the absorb policy). */
  bookedLoss: z.number().int(),
};
export const mortalityAnalysis = z.object({
  from: isoDate,
  to: isoDate,
  currency: z.string(),
  totals: z.object(lossRow),
  byCause: z.array(z.object({ cause: z.string(), label: z.string(), ...lossRow })),
  byListing: z.array(
    z.object({
      listingId: uuid,
      name: z.string(),
      ...lossRow,
      /** Heads that came into stock in the period (receipts, openings, returns). */
      headsIn: z.number().int(),
    }),
  ),
  byTank: z.array(z.object({ tankId: uuid.nullable(), code: z.string().nullable(), ...lossRow })),
});
export type MortalityAnalysis = z.infer<typeof mortalityAnalysis>;

export const careOverviewQuery = z.object({ warehouseId: uuid.optional() });

export const careOverview = z.object({
  tanks: z.array(
    z.object({
      tankId: uuid,
      code: z.string(),
      name: z.string(),
      warehouseId: uuid,
      lastTestAt: isoDateTime.nullable(),
      /** The latest value of each parameter that was outside its range when recorded. */
      outOfRange: z.array(
        z.object({
          parameter: waterParameter,
          value: z.number(),
          evaluation: readingEvaluation,
          measuredAt: isoDateTime,
        }),
      ),
      overdueTasks: z.number().int(),
      dueTasks: z.number().int(),
      activeTreatments: z.number().int(),
    }),
  ),
  counts: z.object({
    tanksOutOfRange: z.number().int(),
    overdueTasks: z.number().int(),
    activeTreatments: z.number().int(),
    sickBatches: z.number().int(),
    severeObservations7d: z.number().int(),
  }),
});
export type CareOverview = z.infer<typeof careOverview>;
