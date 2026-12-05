import { z } from 'zod';
import { isoDateTime, uuid } from './common.js';

/**
 * Global species knowledge (spec §3.3 "Species Catalog", §7 "Aquatic Knowledge Tables"; ADR-028).
 * Platform knowledge staff curate it in the control plane; every fact carries at least one source
 * before it can be published (D-8). Nothing is seeded: missing knowledge stays missing. Tenants read
 * only the latest published version, never a draft.
 */

/** Spec §3.3 "Supported inventory". */
export const SPECIES_GROUPS = {
  freshwater_fish: 'Freshwater fish',
  brackish_fish: 'Brackish fish',
  marine_fish: 'Marine fish',
  shrimp: 'Shrimp',
  snail: 'Snails',
  crab: 'Crabs',
  other_invertebrate: 'Other invertebrates',
  aquatic_plant: 'Aquatic plants',
  coral: 'Corals',
  other: 'Other aquatic livestock',
} as const;
export type SpeciesGroup = keyof typeof SPECIES_GROUPS;
export const speciesGroup = z.enum(Object.keys(SPECIES_GROUPS) as [SpeciesGroup, ...SpeciesGroup[]]);

export const waterType = z.enum(['freshwater', 'brackish', 'marine']);
export const temperament = z.enum(['peaceful', 'semi_aggressive', 'aggressive']);
export const careLevel = z.enum(['easy', 'moderate', 'difficult', 'expert']);
export const diet = z.enum([
  'herbivore',
  'omnivore',
  'carnivore',
  'planktivore',
  'detritivore',
  'photosynthetic',
]);
export const citesAppendix = z.enum(['I', 'II', 'III']);

/**
 * The facts a species record can hold. A citation names one of these keys; publishing needs a
 * citation for every fact that has a value. Ranges (temperature, pH, hardness, salinity) are one fact.
 */
export const SPECIES_FACTS = {
  taxonomy: 'Taxonomy (order, family)',
  water_type: 'Water type',
  temperature: 'Temperature range',
  ph: 'pH range',
  hardness: 'Hardness range',
  salinity: 'Salinity range',
  diet: 'Diet',
  temperament: 'Temperament',
  adult_size: 'Adult size',
  min_tank: 'Minimum tank size',
  care_level: 'Care level',
  group_size: 'Minimum group size',
  reef_safe: 'Reef safe',
  compatibility: 'Compatibility',
  legal: 'Legal and trade notes (BFAR, CITES)',
} as const;
export type SpeciesFact = keyof typeof SPECIES_FACTS;
export const speciesFact = z.enum(Object.keys(SPECIES_FACTS) as [SpeciesFact, ...SpeciesFact[]]);

const optText = (max: number) => z.string().trim().max(max).nullable().default(null);
const patchText = (max: number) => z.string().trim().max(max).nullable();
const dec = (min: number, max: number, step: number) =>
  z
    .number()
    .min(min)
    .max(max)
    .refine((v) => Math.abs(Math.round(v / step) * step - v) < step / 1000, `Use steps of ${step}`);

const range = (min: number, max: number, step: number) =>
  z
    .object({ min: dec(min, max, step), max: dec(min, max, step) })
    .refine((r) => r.min <= r.max, 'The minimum must not be above the maximum')
    .nullable();

/** The editable fields of a species record; null means unknown. */
export const speciesFields = z.object({
  scientificName: z
    .string()
    .trim()
    .min(3)
    .max(160)
    .regex(
      /^[A-Z][a-z]+( [a-z.-]+){0,3}( '[^']{1,40}')?$/,
      'Use the binomial name, such as Paracheirodon innesi',
    ),
  commonNames: z.array(z.string().trim().min(1).max(80)).max(12),
  group: speciesGroup,
  order: optText(80),
  family: optText(80),
  waterType: waterType.nullable().default(null),
  /** °C, steps of 0.1. */
  temperature: range(0, 40, 0.1).default(null),
  ph: range(0, 14, 0.1).default(null),
  /** dGH, steps of 0.1. */
  hardness: range(0, 50, 0.1).default(null),
  /** Specific gravity, steps of 0.001. */
  salinity: range(1, 1.04, 0.001).default(null),
  diet: diet.nullable().default(null),
  dietNotes: optText(500),
  temperament: temperament.nullable().default(null),
  /** cm, steps of 0.1. */
  adultSizeCm: dec(0.1, 2000, 0.1).nullable().default(null),
  minTankLiters: z.number().int().min(1).max(100_000).nullable().default(null),
  careLevel: careLevel.nullable().default(null),
  minGroupSize: z.number().int().min(1).max(500).nullable().default(null),
  reefSafe: z.boolean().nullable().default(null),
  compatibilityNotes: optText(2000),
  legalNotes: optText(2000),
  citesAppendix: citesAppendix.nullable().default(null),
});
export type SpeciesFields = z.infer<typeof speciesFields>;

export const citation = z.object({
  fact: speciesFact,
  sourceId: uuid,
  /** Page, section or table in the source. */
  note: optText(200),
});

export const citationView = z.object({
  fact: speciesFact,
  sourceId: uuid,
  sourceTitle: z.string(),
  sourceUrl: z.string().nullable(),
  note: z.string().nullable(),
});

/** Which facts have a value, by fact key (pure, shared by the API and the control plane UI). */
export function factsWithValues(f: SpeciesFields): SpeciesFact[] {
  const has: Record<SpeciesFact, boolean> = {
    taxonomy: f.order !== null || f.family !== null,
    water_type: f.waterType !== null,
    temperature: f.temperature !== null,
    ph: f.ph !== null,
    hardness: f.hardness !== null,
    salinity: f.salinity !== null,
    diet: f.diet !== null || f.dietNotes !== null,
    temperament: f.temperament !== null,
    adult_size: f.adultSizeCm !== null,
    min_tank: f.minTankLiters !== null,
    care_level: f.careLevel !== null,
    group_size: f.minGroupSize !== null,
    reef_safe: f.reefSafe !== null,
    compatibility: f.compatibilityNotes !== null,
    legal: f.legalNotes !== null || f.citesAppendix !== null,
  };
  return (Object.keys(has) as SpeciesFact[]).filter((k) => has[k]);
}

export const speciesStatus = z.enum(['draft', 'published', 'archived']);

/** The control plane's view: the working copy, which may be ahead of the published version. */
export const speciesRecord = speciesFields.extend({
  id: uuid,
  status: speciesStatus,
  publishedVersion: z.number().int().nullable(),
  /** The working copy differs from the published version. */
  unpublishedChanges: z.boolean(),
  citations: z.array(citationView),
  /** Facts with a value but no citation; publishing is refused while any remain. */
  uncitedFacts: z.array(speciesFact),
  createdAt: isoDateTime,
  updatedAt: isoDateTime,
  updatedByName: z.string().nullable(),
});
export type SpeciesRecord = z.infer<typeof speciesRecord>;

export const speciesRecordSummary = z.object({
  id: uuid,
  scientificName: z.string(),
  commonNames: z.array(z.string()),
  group: speciesGroup,
  status: speciesStatus,
  publishedVersion: z.number().int().nullable(),
  unpublishedChanges: z.boolean(),
  updatedAt: isoDateTime,
});
export const speciesRecordPage = z.object({
  items: z.array(speciesRecordSummary),
  nextCursor: z.string().nullable(),
});

export const platformSpeciesQuery = z.object({
  q: z.string().trim().max(80).optional(),
  status: speciesStatus.optional(),
  group: speciesGroup.optional(),
  cursor: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

export const createSpeciesRequest = speciesFields.extend({
  citations: z.array(citation).max(100).default([]),
});
/** Every field optional; `citations` replaces the whole list when sent. */
export const updateSpeciesRequest = z
  .object({
    scientificName: speciesFields.shape.scientificName,
    commonNames: speciesFields.shape.commonNames,
    group: speciesGroup,
    order: patchText(80),
    family: patchText(80),
    waterType: waterType.nullable(),
    temperature: range(0, 40, 0.1),
    ph: range(0, 14, 0.1),
    hardness: range(0, 50, 0.1),
    salinity: range(1, 1.04, 0.001),
    diet: diet.nullable(),
    dietNotes: patchText(500),
    temperament: temperament.nullable(),
    adultSizeCm: dec(0.1, 2000, 0.1).nullable(),
    minTankLiters: z.number().int().min(1).max(100_000).nullable(),
    careLevel: careLevel.nullable(),
    minGroupSize: z.number().int().min(1).max(500).nullable(),
    reefSafe: z.boolean().nullable(),
    compatibilityNotes: patchText(2000),
    legalNotes: patchText(2000),
    citesAppendix: citesAppendix.nullable(),
    citations: z.array(citation).max(100),
  })
  .partial();

export const publishSpeciesRequest = z.object({
  /** What changed, for the version history. */
  note: z.string().trim().max(300).nullable().default(null),
});

export const knowledgeVersion = z.object({
  version: z.number().int(),
  note: z.string().nullable(),
  publishedAt: isoDateTime,
  publishedByName: z.string().nullable(),
});
export const knowledgeVersionList = z.object({ items: z.array(knowledgeVersion) });

// Sources ------------------------------------------------------------------------------------------

export const knowledgeSource = z.object({
  id: uuid,
  title: z.string(),
  publisher: z.string().nullable(),
  url: z.string().nullable(),
  /** The licence or permission under which ABOS uses it. */
  licence: z.string().nullable(),
  notes: z.string().nullable(),
  citationCount: z.number().int(),
  createdAt: isoDateTime,
  updatedAt: isoDateTime,
});
export type KnowledgeSource = z.infer<typeof knowledgeSource>;
export const knowledgeSourceList = z.object({ items: z.array(knowledgeSource) });

const httpUrl = z
  .string()
  .trim()
  .max(500)
  .refine((u) => /^https?:\/\/\S+$/i.test(u), 'Use an http or https address');

export const createKnowledgeSourceRequest = z.object({
  title: z.string().trim().min(1).max(200),
  publisher: optText(120),
  url: httpUrl.nullable().default(null),
  licence: optText(200),
  notes: optText(1000),
});
export const updateKnowledgeSourceRequest = z
  .object({
    title: z.string().trim().min(1).max(200),
    publisher: patchText(120),
    url: httpUrl.nullable(),
    licence: patchText(200),
    notes: patchText(1000),
  })
  .partial();

// What tenants read --------------------------------------------------------------------------------

/** A published species as tenants see it: the latest published version and its citations. */
export const species = speciesFields.extend({
  id: uuid,
  version: z.number().int(),
  archived: z.boolean(),
  publishedAt: isoDateTime,
  citations: z.array(citationView),
});
export type Species = z.infer<typeof species>;

export const speciesSummary = z.object({
  id: uuid,
  scientificName: z.string(),
  commonNames: z.array(z.string()),
  group: speciesGroup,
  waterType: waterType.nullable(),
  version: z.number().int(),
});
export type SpeciesSummary = z.infer<typeof speciesSummary>;
export const speciesPage = z.object({ items: z.array(speciesSummary), nextCursor: z.string().nullable() });

export const speciesQuery = z.object({
  q: z.string().trim().max(80).optional(),
  group: speciesGroup.optional(),
  cursor: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});
