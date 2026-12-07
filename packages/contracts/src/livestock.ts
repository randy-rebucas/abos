import { z } from 'zod';
import { minorAmount } from './billing.js';
import { productImage, sku, taxClass } from './catalog.js';
import { code, isoDateTime, uuid } from './common.js';
import { isoDate } from './inventory.js';
import { speciesGroup, waterType } from './knowledge.js';

/**
 * Livestock (spec §3.3, Milestone 6a; ADR-004, ADR-027). Livestock is counted in whole heads and
 * has its own insert-only ledger: a batch's head count and cost pool change only through movements
 * posted by app_post_livestock(). Values are integer minor units of the tenant's base currency.
 */

const text = (max: number) => z.string().trim().min(1).max(max);
const optText = (max: number) => z.string().trim().max(max).nullable().default(null);
const patchText = (max: number) => z.string().trim().max(max).nullable();
const heads = z.number().int().min(1).max(1_000_000);
const recordStatus = z.enum(['active', 'archived']);

// Settings (D-5; quarantine policy) ----------------------------------------------------------------

/**
 * D-5: how the cost of animals that die is treated. `expense`: the dead animals' share of the cost
 * pool is booked as a mortality loss at once and the unit cost of the survivors stays the same.
 * `absorb`: the cost stays with the survivors (their unit cost rises); a batch that dies out
 * entirely still books its remaining cost as a loss.
 */
export const MORTALITY_POLICIES = {
  expense: 'Expense as loss',
  absorb: 'Absorb into survivors',
} as const;
export type MortalityPolicy = keyof typeof MORTALITY_POLICIES;
export const mortalityPolicy = z.enum(['expense', 'absorb']);

export const DEFAULT_QUARANTINE_DAYS = 14;

export const quarantineGroupPolicy = z.object({
  group: speciesGroup,
  /** Days in quarantine for this group; null uses the default. */
  quarantineDays: z.number().int().min(1).max(180).nullable(),
  /** New batches of this group go straight to saleable. */
  waived: z.boolean(),
});

export const livestockSettings = z.object({
  mortalityPolicy,
  /** Offspring released from breeding start in quarantine instead of saleable (Milestone 7b). */
  bredQuarantine: z.boolean(),
  defaultQuarantineDays: z.number().int().min(1).max(180),
  /** One row per species group, with the effective days. */
  groups: z.array(quarantineGroupPolicy.extend({ effectiveDays: z.number().int(), label: z.string() })),
});
export type LivestockSettings = z.infer<typeof livestockSettings>;

export const updateLivestockSettingsRequest = z
  .object({
    /** Needs accounts.manage: it changes how mortality is booked from now on. */
    mortalityPolicy,
    defaultQuarantineDays: z.number().int().min(1).max(180),
    bredQuarantine: z.boolean(),
    /** Groups listed here are replaced; others keep their setting. */
    groups: z.array(quarantineGroupPolicy).max(20),
  })
  .partial();

// Tanks --------------------------------------------------------------------------------------------

export const TANK_PURPOSES = {
  display: 'Display (sales)',
  quarantine: 'Quarantine',
  holding: 'Holding',
  hospital: 'Hospital',
  breeding: 'Breeding',
  grow_out: 'Grow-out',
  other: 'Other',
} as const;
export type TankPurpose = keyof typeof TANK_PURPOSES;
export const tankPurpose = z.enum(Object.keys(TANK_PURPOSES) as [TankPurpose, ...TankPurpose[]]);
export const tankStatus = z.enum(['active', 'retired']);

const cm = z.number().min(1).max(10_000).nullable();
const liters = z
  .number()
  .min(0.1)
  .max(10_000_000)
  .refine((v) => Math.abs(Math.round(v * 10) - v * 10) < 1e-6, 'Use steps of 0.1')
  .nullable();

export const tank = z.object({
  id: uuid,
  code: z.string(),
  name: z.string(),
  warehouseId: uuid,
  warehouseCode: z.string(),
  branchId: uuid.nullable(),
  purpose: tankPurpose,
  waterType,
  volumeLiters: z.number().nullable(),
  lengthCm: z.number().nullable(),
  widthCm: z.number().nullable(),
  heightCm: z.number().nullable(),
  /** Tanks sharing one filtration system (a sump) share a group name. */
  systemGroup: z.string().nullable(),
  /** The aquarium-type profile (platform knowledge) that narrows the tank's safe water ranges. */
  profileId: uuid.nullable(),
  profileName: z.string().nullable(),
  status: tankStatus,
  notes: z.string().nullable(),
  /** Live animals in the tank now, and the batches they belong to. */
  headCount: z.number().int(),
  batchCount: z.number().int(),
  createdAt: isoDateTime,
  updatedAt: isoDateTime,
});
export type Tank = z.infer<typeof tank>;
export const tankList = z.object({ items: z.array(tank) });

export const tankQuery = z.object({
  warehouseId: uuid.optional(),
  status: tankStatus.optional(),
  purpose: tankPurpose.optional(),
});

export const createTankRequest = z.object({
  code,
  name: text(120),
  warehouseId: uuid,
  purpose: tankPurpose.default('display'),
  waterType,
  volumeLiters: liters.default(null),
  lengthCm: cm.default(null),
  widthCm: cm.default(null),
  heightCm: cm.default(null),
  systemGroup: optText(60),
  profileId: uuid.nullable().default(null),
  notes: optText(1000),
});
export const updateTankRequest = z
  .object({
    code,
    name: text(120),
    purpose: tankPurpose,
    waterType,
    volumeLiters: liters,
    lengthCm: cm,
    widthCm: cm,
    heightCm: cm,
    systemGroup: patchText(60),
    profileId: uuid.nullable(),
    notes: patchText(1000),
    /** A tank is retired only when empty. */
    status: tankStatus,
  })
  .partial();

// Species listings ---------------------------------------------------------------------------------

/**
 * What a shop sells, such as "Neon tetra, 2–3 cm". It links to a published global species when
 * there is one; a shop can list a species before it is curated by naming it itself (D-8).
 */
export const speciesListing = z.object({
  id: uuid,
  code: z.string(),
  name: z.string(),
  speciesId: uuid.nullable(),
  /** From the linked species, else the shop's own entry. */
  scientificName: z.string().nullable(),
  commonName: z.string().nullable(),
  group: speciesGroup,
  sizeGrade: z.string().nullable(),
  /** Shelf price per head, VAT included. */
  price: z.number().int(),
  currency: z.string(),
  taxClass,
  /** Each animal has its own record (high-value animals, spec §3.3). */
  individualTracking: z.boolean(),
  description: z.string().nullable(),
  status: recordStatus,
  /** Live heads in every batch, and those in saleable batches. */
  onHand: z.number().int(),
  saleable: z.number().int(),
  /** Catalog pictures in display order (the first is the thumbnail); signed links that expire. */
  images: z.array(productImage),
  createdAt: isoDateTime,
  updatedAt: isoDateTime,
});
export type SpeciesListing = z.infer<typeof speciesListing>;
/** Catalog pictures per listing (same formats and size as product images). */
export const LISTING_IMAGES_MAX = 10;
export const speciesListingPage = z.object({
  items: z.array(speciesListing),
  nextCursor: z.string().nullable(),
});

export const listingQuery = z.object({
  q: z.string().trim().max(80).optional(),
  group: speciesGroup.optional(),
  status: recordStatus.optional(),
  cursor: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

export const createListingRequest = z
  .object({
    code: sku,
    name: text(160),
    speciesId: uuid.nullable().default(null),
    /** Only without speciesId: the shop's own scientific name for an uncurated species. */
    scientificName: optText(160),
    /** Required without speciesId; with it, defaults to the species' group. */
    group: speciesGroup.optional(),
    sizeGrade: optText(40),
    price: minorAmount,
    taxClass: taxClass.default('vat'),
    individualTracking: z.boolean().default(false),
    description: optText(1000),
  })
  .refine((l) => l.speciesId !== null || l.group !== undefined, {
    message: 'Choose a species group',
    path: ['group'],
  })
  .refine((l) => l.speciesId === null || l.scientificName === null, {
    message: 'A linked species has its own scientific name',
    path: ['scientificName'],
  });

export const updateListingRequest = z
  .object({
    code: sku,
    name: text(160),
    speciesId: uuid.nullable(),
    scientificName: patchText(160),
    group: speciesGroup,
    sizeGrade: patchText(40),
    price: minorAmount,
    taxClass,
    /** Fixed once the listing has batches. */
    individualTracking: z.boolean(),
    description: patchText(1000),
    status: recordStatus,
  })
  .partial();

// Batches ------------------------------------------------------------------------------------------

/**
 * Batch status (domain model §3). Only `saleable` batches can be sold; quarantine, on hold and sick
 * never can. `depleted` is set by the ledger when the last animal leaves, never by hand.
 */
export const BATCH_STATUSES = {
  quarantine: 'In quarantine',
  saleable: 'Saleable',
  on_hold: 'On hold',
  sick: 'Sick',
  broodstock: 'Broodstock',
  depleted: 'Depleted',
} as const;
export type BatchStatus = keyof typeof BATCH_STATUSES;
export const batchStatus = z.enum(['quarantine', 'saleable', 'on_hold', 'sick', 'broodstock', 'depleted']);
/** Statuses a person can move a batch to. */
export const settableBatchStatus = z.enum(['quarantine', 'saleable', 'on_hold', 'sick', 'broodstock']);

/** Where a batch came from: opening stock, a goods receipt, a customer return put back into quarantine, breeding (7). */
export const batchOrigin = z.enum(['opening', 'purchase', 'return', 'bred', 'other']);

export const LIVESTOCK_MOVEMENT_TYPES = [
  'opening',
  'mortality',
  'mortality_void',
  'receipt',
  'sale',
  'sale_void',
  'transfer_out',
  'transfer_in',
  'write_down',
  'return_in',
  'treatment_cost',
  'broodstock_out',
  'broodstock_in',
  'bred_in',
] as const;
export const livestockMovementType = z.enum(LIVESTOCK_MOVEMENT_TYPES);
export const LIVESTOCK_SOURCE_TYPES = [
  'livestock_batch',
  'livestock_mortality',
  'goods_receipt',
  'sale',
  'sale_return',
  'pos_exception',
  'livestock_transfer',
  'livestock_write_down',
  'livestock_treatment',
  'broodstock_assignment',
  'fry_release',
] as const;

export const itemSex = z.enum(['male', 'female', 'unknown']);
export const itemStatus = z.enum(['alive', 'dead', 'sold']);

/** A ring, microchip or photo id. */
const itemTag = z
  .string()
  .trim()
  .min(1)
  .max(40)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._\-/]*$/, 'Use letters, digits or . _ - /');

export const itemInput = z.object({
  /** Generated from the batch number when left out. */
  tag: itemTag.nullable().default(null),
  name: optText(80),
  sex: itemSex.default('unknown'),
  hatchedOn: isoDate.nullable().default(null),
  notes: optText(1000),
});

/** Opening livestock: animals already in the shop when ABOS starts (stock bought on POs comes in 6b). */
export const createBatchRequest = z.object({
  listingId: uuid,
  warehouseId: uuid,
  tankId: uuid.nullable().default(null),
  quantity: heads,
  /** What the animals cost in total (their opening value). */
  totalCost: minorAmount,
  acquiredOn: isoDate.optional(),
  supplierId: uuid.nullable().default(null),
  /** The breeder or seller when not a supplier on file. */
  sourceNote: optText(200),
  /** Default: the quarantine policy for the species group. Opening stock may start saleable. */
  status: z.enum(['quarantine', 'saleable']).optional(),
  /** Days in quarantine instead of the policy's. */
  quarantineDays: z.number().int().min(1).max(180).optional(),
  notes: optText(1000),
  /** Individually tracked listings: one entry per animal (all optional fields), or none for blanks. */
  items: z.array(itemInput).max(500).optional(),
});

export const changeBatchStatusRequest = z.object({
  status: settableBatchStatus,
  /** Required to put a batch on hold or sick, to clear it, and to release it from quarantine early. */
  reason: optText(500),
  /** Entering quarantine: days instead of the policy's. */
  quarantineDays: z.number().int().min(1).max(180).optional(),
});

export const batchQuery = z.object({
  listingId: uuid.optional(),
  warehouseId: uuid.optional(),
  tankId: uuid.optional(),
  /** `live`: every status but depleted. */
  status: z.union([batchStatus, z.literal('live')]).optional(),
  q: z.string().trim().max(40).optional(),
  cursor: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

export const batchSummary = z.object({
  id: uuid,
  number: z.string(),
  listingId: uuid,
  listingCode: z.string(),
  listingName: z.string(),
  speciesId: uuid.nullable(),
  group: speciesGroup,
  individualTracking: z.boolean(),
  warehouseId: uuid,
  warehouseCode: z.string(),
  branchId: uuid.nullable(),
  origin: batchOrigin,
  status: batchStatus,
  quarantineUntil: isoDate.nullable(),
  acquiredOn: isoDate,
  quantityReceived: z.number().int(),
  onHand: z.number().int(),
  /** Heads lost to mortality (net of voided records). */
  mortality: z.number().int(),
  acquisitionCost: z.number().int(),
  /** Current carrying value of the live animals, and per head (rounded). */
  value: z.number().int(),
  unitCost: z.number().int(),
  currency: z.string(),
  supplierId: uuid.nullable(),
  supplierName: z.string().nullable(),
  tanks: z.array(
    z.object({ tankId: uuid.nullable(), tankCode: z.string().nullable(), onHand: z.number().int() }),
  ),
  createdAt: isoDateTime,
});
export type BatchSummary = z.infer<typeof batchSummary>;
export const batchPage = z.object({ items: z.array(batchSummary), nextCursor: z.string().nullable() });

export const livestockMovement = z.object({
  id: uuid,
  type: livestockMovementType,
  quantity: z.number().int(),
  value: z.number().int(),
  unitCost: z.number().int(),
  onHandAfter: z.number().int(),
  valueAfter: z.number().int(),
  tankId: uuid.nullable(),
  tankCode: z.string().nullable(),
  itemId: uuid.nullable(),
  sourceType: z.enum(LIVESTOCK_SOURCE_TYPES),
  sourceId: uuid,
  /** The document line (receipt or sale line), when the source has lines. */
  sourceLineId: uuid.nullable(),
  actorName: z.string().nullable(),
  createdAt: isoDateTime,
});

export const batchStatusEvent = z.object({
  id: uuid,
  fromStatus: batchStatus.nullable(),
  toStatus: batchStatus,
  reason: z.string().nullable(),
  earlyRelease: z.boolean(),
  quarantineUntil: isoDate.nullable(),
  actorName: z.string().nullable(),
  createdAt: isoDateTime,
});

export const livestockItem = z.object({
  id: uuid,
  batchId: uuid,
  batchNumber: z.string(),
  listingName: z.string(),
  tag: z.string(),
  name: z.string().nullable(),
  sex: itemSex,
  hatchedOn: isoDate.nullable(),
  sireId: uuid.nullable(),
  sireTag: z.string().nullable(),
  damId: uuid.nullable(),
  damTag: z.string().nullable(),
  tankId: uuid.nullable(),
  tankCode: z.string().nullable(),
  status: itemStatus,
  notes: z.string().nullable(),
  createdAt: isoDateTime,
  updatedAt: isoDateTime,
});
export type LivestockItem = z.infer<typeof livestockItem>;
export const livestockItemList = z.object({ items: z.array(livestockItem) });

export const itemQuery = z.object({
  batchId: uuid.optional(),
  listingId: uuid.optional(),
  status: itemStatus.optional(),
  q: z.string().trim().max(40).optional(),
});

export const updateItemRequest = z
  .object({
    tag: itemTag,
    name: patchText(80),
    sex: itemSex,
    hatchedOn: isoDate.nullable(),
    /** Parentage (spec §3.3): another animal of this business, or null. */
    sireId: uuid.nullable(),
    damId: uuid.nullable(),
    notes: patchText(1000),
  })
  .partial();

export const batch = batchSummary.extend({
  sourceNote: z.string().nullable(),
  /** Broodstock set aside from another batch (breeding). */
  setAsideFrom: z.object({ batchId: uuid, number: z.string() }).nullable(),
  /** Offspring released from a fry batch (origin `bred`). */
  bredFrom: z.object({ fryBatchId: uuid, number: z.string() }).nullable(),
  notes: z.string().nullable(),
  movements: z.array(livestockMovement),
  statusEvents: z.array(batchStatusEvent),
  items: z.array(livestockItem),
  /** Whether the quarantine can be ended today without the early-release permission. */
  quarantineComplete: z.boolean(),
});
export type Batch = z.infer<typeof batch>;

// Mortality ----------------------------------------------------------------------------------------

export const MORTALITY_CAUSES = {
  unknown: 'Unknown',
  disease: 'Disease',
  parasites: 'Parasites',
  water_quality: 'Water quality',
  transport_stress: 'Transport stress',
  aggression: 'Aggression',
  jumped_out: 'Jumped out',
  old_age: 'Old age',
  handling: 'Handling',
  other: 'Other',
} as const;
export type MortalityCause = keyof typeof MORTALITY_CAUSES;
export const mortalityCause = z.enum(Object.keys(MORTALITY_CAUSES) as [MortalityCause, ...MortalityCause[]]);

/** Spec §3.3 "Mortality Management": quantity, date, tank, batch, cause, observations, staff, cost. */
export const recordMortalityRequest = z.object({
  batchId: uuid,
  /** Needed when the batch is in more than one place; otherwise its only place. */
  tankId: uuid.nullable().optional(),
  /** Individually tracked batches: the animal that died (quantity 1). */
  itemId: uuid.nullable().default(null),
  quantity: heads,
  /** Default today; never in the future. */
  occurredOn: isoDate.optional(),
  cause: mortalityCause,
  observations: optText(2000),
});

export const voidMortalityRequest = z.object({ reason: text(300) });

export const mortalityQuery = z.object({
  batchId: uuid.optional(),
  listingId: uuid.optional(),
  warehouseId: uuid.optional(),
  cause: mortalityCause.optional(),
  from: isoDate.optional(),
  to: isoDate.optional(),
  includeVoided: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),
  cursor: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

export const mortality = z.object({
  id: uuid,
  number: z.string(),
  batchId: uuid,
  batchNumber: z.string(),
  listingId: uuid,
  listingName: z.string(),
  warehouseId: uuid,
  tankId: uuid.nullable(),
  tankCode: z.string().nullable(),
  itemId: uuid.nullable(),
  itemTag: z.string().nullable(),
  quantity: z.number().int(),
  occurredOn: isoDate,
  cause: mortalityCause,
  observations: z.string().nullable(),
  policy: mortalityPolicy,
  currency: z.string(),
  /** Cost per head just before the deaths. */
  unitCostBefore: z.number().int(),
  /** What the dead animals had cost: quantity × unitCostBefore (the economic impact). */
  headCost: z.number().int(),
  /** What was booked as a mortality loss (all of headCost when expensed; absorbed otherwise). */
  bookedLoss: z.number().int(),
  /** Cost per head of the survivors afterwards (null when none are left). */
  unitCostAfter: z.number().int().nullable(),
  recordedBy: uuid.nullable(),
  recordedByName: z.string().nullable(),
  createdAt: isoDateTime,
  voidedAt: isoDateTime.nullable(),
  voidedByName: z.string().nullable(),
  voidReason: z.string().nullable(),
});
export type Mortality = z.infer<typeof mortality>;
export const mortalityPage = z.object({
  items: z.array(mortality),
  nextCursor: z.string().nullable(),
  /** Totals of the filtered records that are not voided. */
  totals: z.object({ quantity: z.number().int(), headCost: z.number().int(), bookedLoss: z.number().int() }),
});

// Tank transfers and write-downs (Milestone 6b) ---------------------------------------------------

/** Moves heads of one batch between tanks of its warehouse. */
export const createTankTransferRequest = z.object({
  batchId: uuid,
  /** Null: animals not in a tank. */
  fromTankId: uuid.nullable(),
  toTankId: uuid.nullable(),
  quantity: heads,
  /** Required for individually tracked batches (quantity 1). */
  itemId: uuid.nullable().default(null),
  note: optText(500),
});

export const livestockTransfer = z.object({
  id: uuid,
  number: z.string(),
  batchId: uuid,
  batchNumber: z.string(),
  listingName: z.string(),
  fromTankId: uuid.nullable(),
  fromTankCode: z.string().nullable(),
  toTankId: uuid.nullable(),
  toTankCode: z.string().nullable(),
  quantity: z.number().int(),
  itemId: uuid.nullable(),
  itemTag: z.string().nullable(),
  /** Carrying value of the heads moved (the batch's value is unchanged). */
  value: z.number().int(),
  note: z.string().nullable(),
  createdByName: z.string().nullable(),
  createdAt: isoDateTime,
});
export type LivestockTransfer = z.infer<typeof livestockTransfer>;
export const livestockTransferPage = z.object({
  items: z.array(livestockTransfer),
  nextCursor: z.string().nullable(),
});
export const tankTransferQuery = z.object({
  batchId: uuid.optional(),
  tankId: uuid.optional(),
  cursor: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

/** Lowers a batch's carrying value without removing animals (stunted, damaged, culled for sale at a loss). */
export const createWriteDownRequest = z.object({
  batchId: uuid,
  /** Minor units taken off the batch's value; at most its current value. */
  amount: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
  reason: text(500),
});

export const livestockWriteDown = z.object({
  id: uuid,
  number: z.string(),
  batchId: uuid,
  batchNumber: z.string(),
  listingName: z.string(),
  amount: z.number().int(),
  valueBefore: z.number().int(),
  valueAfter: z.number().int(),
  reason: z.string(),
  currency: z.string(),
  createdByName: z.string().nullable(),
  createdAt: isoDateTime,
});
export type LivestockWriteDown = z.infer<typeof livestockWriteDown>;
export const livestockWriteDownPage = z.object({
  items: z.array(livestockWriteDown),
  nextCursor: z.string().nullable(),
});
export const writeDownQuery = z.object({
  batchId: uuid.optional(),
  cursor: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

/** Saleable batches of a listing at a terminal's warehouse, oldest first (the POS batch picker). */
export const saleableBatchQuery = z.object({ terminalId: uuid, listingId: uuid });
export const saleableBatch = z.object({
  batchId: uuid,
  number: z.string(),
  acquiredOn: isoDate,
  onHand: z.number().int(),
  tanks: z.array(
    z.object({ tankId: uuid.nullable(), tankCode: z.string().nullable(), onHand: z.number().int() }),
  ),
  /** Live animals, for individually tracked listings. */
  items: z.array(z.object({ itemId: uuid, tag: z.string(), name: z.string().nullable(), sex: itemSex })),
});
export type SaleableBatch = z.infer<typeof saleableBatch>;
export const saleableBatchList = z.object({ items: z.array(saleableBatch) });
