import { z } from 'zod';
import { minorAmount } from './billing.js';
import { isoDateTime, uuid } from './common.js';
import { isoDate, quantity } from './inventory.js';
import { batchStatus, itemInput, itemSex } from './livestock.js';

/**
 * Breeding and nursery (spec §3.6, workflow E; Milestone 7b, ADR-031).
 *
 * Parents are ordinary livestock in batches with the `broodstock` status: counted and valued in
 * the livestock ledger, never offered at the POS. A breeding pair names tagged animals (sire and
 * dam) or whole broodstock batches (group spawners such as livebearers).
 *
 * A spawn starts a fry batch: work in progress outside the livestock ledger. Its head count and
 * cost pool change only through its own insert-only ledger (fry batch entries), and its value sits
 * in the "Livestock in breeding" asset account. Feed from stock, direct costs and treatment doses
 * add to the pool; losses lower the count and stay in the pool. Releases move heads into new
 * livestock batches (origin `bred`) carrying their share of the pool by head count; what is left
 * when a fry batch closes is booked as a breeding loss.
 */

const text = (max: number) => z.string().trim().min(1).max(max);
const optText = (max: number) => z.string().trim().max(max).nullable().default(null);
const heads = z.number().int().min(1).max(1_000_000);
const positive = minorAmount.refine((v) => v > 0, 'Must be more than zero');

// Broodstock ------------------------------------------------------------------------------------------

/**
 * POST /breeding/broodstock (breeding.manage, Idempotency-Key): set part of a batch aside as a new
 * broodstock batch, with its share of the cost pool. A whole batch can instead be moved to the
 * broodstock status (livestock.status).
 */
export const setAsideBroodstockRequest = z
  .object({
    batchId: uuid,
    /** Untracked listings: how many heads, taken from `fromTankId`. */
    quantity: heads.optional(),
    /** Individually tracked listings: the animals. */
    itemIds: z.array(uuid).min(1).max(100).optional(),
    /** The tank the heads are taken from (untracked); null: not in a tank. */
    fromTankId: uuid.nullable().default(null),
    /** Where the broodstock will live. */
    toTankId: uuid.nullable().default(null),
    reason: optText(300),
  })
  .refine((v) => (v.quantity === undefined) !== (v.itemIds === undefined), {
    message: 'Give a quantity, or the animals of a tracked listing',
  })
  .refine((v) => !v.itemIds || new Set(v.itemIds).size === v.itemIds.length, {
    message: 'An animal is listed twice',
  });

// Pairs -----------------------------------------------------------------------------------------------

export const PAIR_KINDS = {
  pair: 'Pair (sire and dam)',
  group: 'Group spawning',
} as const;
export type PairKind = keyof typeof PAIR_KINDS;
export const pairKind = z.enum(['pair', 'group']);
export const parentRole = z.enum(['sire', 'dam', 'group']);
export const pairStatus = z.enum(['active', 'retired']);

export const pairParentInput = z.object({
  role: parentRole,
  /** A broodstock batch. */
  batchId: uuid,
  /** A tagged animal of that batch (required for sire and dam of a tracked listing). */
  itemId: uuid.nullable().default(null),
});

/** POST /breeding/pairs (breeding.manage). */
export const createPairRequest = z
  .object({
    name: optText(80),
    kind: pairKind,
    /** The listing offspring are released as by default; defaults to the first parent's listing. */
    listingId: uuid.optional(),
    /** The breeding tank; defaults to none. */
    tankId: uuid.nullable().default(null),
    parents: z.array(pairParentInput).min(1).max(20),
    notes: optText(1000),
  })
  .refine(
    (p) =>
      p.kind === 'pair'
        ? p.parents.some((x) => x.role === 'sire') &&
          p.parents.some((x) => x.role === 'dam') &&
          p.parents.every((x) => x.role !== 'group')
        : p.parents.every((x) => x.role === 'group'),
    { path: ['parents'], message: 'A pair names a sire and a dam; a group names broodstock batches only' },
  );

export const updatePairRequest = z
  .object({
    name: z.string().trim().max(80).nullable(),
    listingId: uuid,
    tankId: uuid.nullable(),
    notes: z.string().trim().max(1000).nullable(),
  })
  .partial();

export const retirePairRequest = z.object({ reason: optText(300) });

export const pairParent = z.object({
  role: parentRole,
  batchId: uuid,
  batchNumber: z.string(),
  batchStatus,
  listingName: z.string(),
  /** Heads in the batch now (a tagged parent: 1 while alive, else 0). */
  headsNow: z.number().int(),
  itemId: uuid.nullable(),
  itemTag: z.string().nullable(),
  itemName: z.string().nullable(),
  itemSex: itemSex.nullable(),
  itemStatus: z.string().nullable(),
});

const performance = {
  spawns: z.number().int(),
  /** Eggs counted at spawning (egg layers only). */
  eggs: z.number().int(),
  /** Fry alive after hatching, or born alive. */
  hatched: z.number().int(),
  released: z.number().int(),
  /** Fry lost after hatching (unhatched eggs are not counted here). */
  losses: z.number().int(),
  /** hatched ÷ eggs over egg-laying spawns; null without eggs. */
  hatchRate: z.number().nullable(),
  /** (released + still in the nursery) ÷ hatched; null before anything hatched. */
  survivalRate: z.number().nullable(),
  /** Feed, direct costs and treatments added to the pools. */
  costIn: z.number().int(),
  releasedValue: z.number().int(),
  /** Value per released head; null when nothing was released. */
  costPerReleased: z.number().int().nullable(),
};

export const breedingPair = z.object({
  id: uuid,
  number: z.string(),
  name: z.string().nullable(),
  kind: pairKind,
  status: pairStatus,
  listingId: uuid,
  listingName: z.string(),
  warehouseId: uuid,
  warehouseCode: z.string(),
  tankId: uuid.nullable(),
  tankCode: z.string().nullable(),
  notes: z.string().nullable(),
  parents: z.array(pairParent),
  activeFryBatches: z.number().int(),
  lastSpawnedOn: isoDate.nullable(),
  ...performance,
  currency: z.string(),
  retiredAt: isoDateTime.nullable(),
  retireReason: z.string().nullable(),
  createdByName: z.string().nullable(),
  createdAt: isoDateTime,
});
export type BreedingPair = z.infer<typeof breedingPair>;
export const breedingPairList = z.object({ items: z.array(breedingPair) });
export const pairQuery = z.object({
  status: pairStatus.optional(),
  warehouseId: uuid.optional(),
  q: z.string().trim().max(40).optional(),
});

// Spawns and fry batches --------------------------------------------------------------------------------

export const FRY_STAGES = {
  eggs: 'Eggs',
  fry: 'Fry',
  juvenile: 'Juveniles',
  grow_out: 'Grow-out',
} as const;
export type FryStage = keyof typeof FRY_STAGES;
export const fryStage = z.enum(['eggs', 'fry', 'juvenile', 'grow_out']);
export const spawnKind = z.enum(['eggs', 'live_birth']);
export const fryBatchStatus = z.enum(['active', 'closed']);

/**
 * The fry batch ledger. `start`: the eggs or live-born fry of a spawn. `hatch`: eggs → fry, with
 * the unhatched eggs taken off. Losses and recounts change heads only; feed, direct costs and
 * treatments change value only; a release takes heads and their share of value; a write-off takes
 * the value left when the batch closes.
 */
export const FRY_ENTRY_TYPES = [
  'start',
  'hatch',
  'stage',
  'loss',
  'recount',
  'transfer',
  'feed_cost',
  'direct_cost',
  'direct_cost_void',
  'treatment_cost',
  'release',
  'write_off',
] as const;
export const fryEntryType = z.enum(FRY_ENTRY_TYPES);

/** POST /breeding/events (breeding.manage, Idempotency-Key): a spawn and its fry batch. */
export const createSpawnRequest = z.object({
  pairId: uuid,
  /** Default: today at the pair's warehouse. */
  spawnedOn: isoDate.optional(),
  /** Egg layers: eggs; livebearers: fry born alive. */
  kind: spawnKind,
  /** Eggs counted (or estimated), or fry born. */
  count: heads,
  /** Where the eggs or fry are kept; default: the pair's tank. */
  tankId: uuid.nullable().optional(),
  /** The listing offspring will be released as; default: the pair's. */
  listingId: uuid.optional(),
  notes: optText(1000),
});

const occurredOn = isoDate.optional();

/** POST /breeding/batches/:id/stage. Hatching (from eggs) needs the count of live fry. */
export const advanceStageRequest = z.object({
  stage: z.enum(['fry', 'juvenile', 'grow_out']),
  /** Hatching: fry alive after hatching (at most the eggs). Later stages: leave out. */
  count: z.number().int().min(0).max(1_000_000).optional(),
  occurredOn,
  note: optText(300),
});

export const recordFryLossRequest = z.object({
  quantity: heads,
  cause: optText(120),
  occurredOn,
  note: optText(300),
});

/** A new count after counting the batch again (fry counts are often estimates). */
export const recountFryRequest = z.object({
  count: heads,
  occurredOn,
  note: text(300),
});

export const moveFryRequest = z.object({ tankId: uuid, occurredOn, note: optText(300) });

const mm = z.number().min(0.1).max(10_000).nullable().default(null);
const grams = z.number().min(0.001).max(100_000).nullable().default(null);
export const growthRecordRequest = z
  .object({
    measuredOn: isoDate.optional(),
    sampleSize: z.number().int().min(1).max(10_000),
    avgLengthMm: mm,
    avgWeightG: grams,
    notes: optText(1000),
  })
  .refine((g) => g.avgLengthMm !== null || g.avgWeightG !== null, {
    message: 'Give a length or a weight',
  });

/** POST /breeding/batches/:id/feedings. Food from stock adds its cost to the pool. */
export const feedingRequest = z.object({
  fedAt: isoDateTime.optional(),
  food: text(120),
  /** As given (such as "a pinch, 3 times"). */
  amount: optText(120),
  stock: z
    .object({
      variantId: uuid,
      quantity,
      lotId: uuid.optional(),
    })
    .optional(),
  notes: optText(1000),
});

/**
 * POST /breeding/batches/:id/costs (breeding.costs, Idempotency-Key). `paid`: paid now from a
 * cash, bank or e-wallet account. `allocated`: part of an expense already booked (such as the
 * electricity bill) moved into the pool by crediting that expense account.
 */
export const fryCostMode = z.enum(['paid', 'allocated']);
export const fryCostRequest = z.object({
  incurredOn: isoDate.optional(),
  description: text(300),
  amount: positive,
  mode: fryCostMode,
  accountId: uuid,
});
export const voidFryCostRequest = z.object({ reason: text(500) });

/** POST /breeding/batches/:id/releases (breeding.release, Idempotency-Key). */
export const releaseFryRequest = z.object({
  quantity: heads,
  releasedOn: isoDate.optional(),
  /** Default: the fry batch's listing (another listing of the same species group, for graded lots). */
  listingId: uuid.optional(),
  /** Where the released animals go; null: not in a tank. */
  tankId: uuid.nullable().default(null),
  /** Tracked listings: one entry per animal (optional fields), or none for blanks. Parents are filled in. */
  items: z.array(itemInput).max(500).optional(),
  notes: optText(1000),
});

/** POST /breeding/batches/:id/close: heads still there are written off as losses, and the pool as a breeding loss. */
export const closeFryBatchRequest = z.object({ reason: text(300) });

export const fryEntry = z.object({
  id: uuid,
  type: fryEntryType,
  quantity: z.number().int(),
  value: z.number().int(),
  countAfter: z.number().int(),
  valueAfter: z.number().int(),
  stageAfter: fryStage,
  tankId: uuid.nullable(),
  tankCode: z.string().nullable(),
  sourceType: z.string().nullable(),
  sourceId: uuid.nullable(),
  note: z.string().nullable(),
  occurredOn: isoDate,
  actorName: z.string().nullable(),
  createdAt: isoDateTime,
});

export const fryGrowthRecord = z.object({
  id: uuid,
  measuredOn: isoDate,
  sampleSize: z.number().int(),
  avgLengthMm: z.number().nullable(),
  avgWeightG: z.number().nullable(),
  notes: z.string().nullable(),
  recordedByName: z.string().nullable(),
  createdAt: isoDateTime,
});

export const fryFeeding = z.object({
  id: uuid,
  fedAt: isoDateTime,
  food: z.string(),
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

export const fryCost = z.object({
  id: uuid,
  incurredOn: isoDate,
  description: z.string(),
  amount: z.number().int(),
  mode: fryCostMode,
  accountId: uuid,
  accountName: z.string(),
  voidedAt: isoDateTime.nullable(),
  voidReason: z.string().nullable(),
  createdByName: z.string().nullable(),
  createdAt: isoDateTime,
});

export const fryRelease = z.object({
  id: uuid,
  number: z.string(),
  releasedOn: isoDate,
  quantity: z.number().int(),
  value: z.number().int(),
  unitCost: z.number().int(),
  listingId: uuid,
  listingName: z.string(),
  batchId: uuid,
  batchNumber: z.string(),
  /** The new batch's status when released (saleable, or quarantine by the tenant setting). */
  status: z.enum(['saleable', 'quarantine']),
  tankCode: z.string().nullable(),
  createdByName: z.string().nullable(),
  createdAt: isoDateTime,
});

export const fryBatchSummary = z.object({
  id: uuid,
  number: z.string(),
  status: fryBatchStatus,
  stage: fryStage,
  count: z.number().int(),
  /** The cost pool now, and per head (rounded). */
  value: z.number().int(),
  unitCost: z.number().int(),
  currency: z.string(),
  pairId: uuid,
  pairNumber: z.string(),
  pairName: z.string().nullable(),
  eventId: uuid,
  spawnNumber: z.string(),
  spawnedOn: isoDate,
  kind: spawnKind,
  listingId: uuid,
  listingName: z.string(),
  warehouseId: uuid,
  warehouseCode: z.string(),
  tankId: uuid.nullable(),
  tankCode: z.string().nullable(),
  ...performance,
  closedAt: isoDateTime.nullable(),
  closeReason: z.string().nullable(),
  createdAt: isoDateTime,
});
export type FryBatchSummary = z.infer<typeof fryBatchSummary>;
export const fryBatchPage = z.object({ items: z.array(fryBatchSummary), nextCursor: z.string().nullable() });
export const fryBatchQuery = z.object({
  status: fryBatchStatus.optional(),
  stage: fryStage.optional(),
  pairId: uuid.optional(),
  warehouseId: uuid.optional(),
  tankId: uuid.optional(),
  q: z.string().trim().max(40).optional(),
  cursor: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

export const fryBatch = fryBatchSummary.extend({
  notes: z.string().nullable(),
  entries: z.array(fryEntry),
  growth: z.array(fryGrowthRecord),
  feedings: z.array(fryFeeding),
  costs: z.array(fryCost),
  releases: z.array(fryRelease),
});
export type FryBatch = z.infer<typeof fryBatch>;

// Breeding performance and cost analysis ---------------------------------------------------------------

/** GET /breeding/report: spawns in the period, with what came of them and what their offspring sold for. */
export const breedingReportQuery = z.object({
  from: isoDate,
  to: isoDate,
  warehouseId: uuid.optional(),
});

const sales = {
  /** Heads of released offspring sold (voided sales excluded), their net sales before VAT and their cost. */
  soldHeads: z.number().int(),
  revenue: z.number().int(),
  costOfSales: z.number().int(),
  grossProfit: z.number().int(),
};

export const breedingReport = z.object({
  from: isoDate,
  to: isoDate,
  currency: z.string(),
  totals: z.object({ ...performance, ...sales, activeFryBatches: z.number().int() }),
  pairs: z.array(
    z.object({
      pairId: uuid,
      number: z.string(),
      name: z.string().nullable(),
      listingName: z.string(),
      ...performance,
      ...sales,
    }),
  ),
  batches: z.array(
    z.object({
      fryBatchId: uuid,
      number: z.string(),
      pairNumber: z.string(),
      spawnedOn: isoDate,
      status: fryBatchStatus,
      stage: fryStage,
      count: z.number().int(),
      value: z.number().int(),
      ...performance,
      ...sales,
    }),
  ),
});
export type BreedingReport = z.infer<typeof breedingReport>;
