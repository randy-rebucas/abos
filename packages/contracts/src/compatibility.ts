import { z } from 'zod';
import { uuid } from './common.js';
import {
  citationView,
  diet,
  type Species,
  type SpeciesFact,
  type SpeciesFields,
  speciesFact,
  speciesGroup,
  temperament,
  waterType,
} from './knowledge.js';

/**
 * The compatibility engine (spec §4.3; docs/architecture/ai-and-safety.md §3; ADR-032). Pure,
 * deterministic code over published species facts: the API, the web and later the customer app run
 * the same rules. A model never decides a verdict; in Milestone 8b it may only word the explanation.
 *
 * Missing knowledge stays missing: a check that needs a fact nobody has published says so, and the
 * verdict becomes `insufficient_information` unless another check already rules the mix out.
 */

export const COMPATIBILITY_VERDICTS = {
  compatible: 'Compatible',
  conditionally_compatible: 'Compatible with conditions',
  not_recommended: 'Not recommended',
  insufficient_information: 'Not enough information',
} as const;
export type CompatibilityVerdict = keyof typeof COMPATIBILITY_VERDICTS;
export const compatibilityVerdict = z.enum(
  Object.keys(COMPATIBILITY_VERDICTS) as [CompatibilityVerdict, ...CompatibilityVerdict[]],
);

/**
 * The rule thresholds. They are general husbandry rules of thumb, not species facts; knowledge
 * staff should review them before customers rely on the checker.
 */
export const COMPATIBILITY_RULES = {
  /** A shared temperature band narrower than this (°C) is a condition, not a match. */
  narrowTemperatureC: 1,
  /** A shared pH band narrower than this is a condition. */
  narrowPh: 0.3,
  /** A shared hardness band narrower than this (dGH) is a condition. */
  narrowHardness: 1,
  /** An animal this many times longer than another, and not a herbivore, may eat it. */
  predationSizeRatio: 3,
} as const;

/** Each check the engine runs, by key. */
export const COMPATIBILITY_CHECKS = {
  water_type: 'Water type',
  temperature: 'Temperature',
  ph: 'pH',
  hardness: 'Hardness',
  salinity: 'Salinity',
  temperament: 'Temperament',
  predation: 'Size and predation',
  reef_safety: 'Reef safety',
  plants: 'Plants',
  tank_water: 'Tank water type',
  tank_size: 'Tank size',
  group_size: 'Group size',
} as const;
export type CompatibilityCheckKey = keyof typeof COMPATIBILITY_CHECKS;
export const compatibilityCheckKey = z.enum(
  Object.keys(COMPATIBILITY_CHECKS) as [CompatibilityCheckKey, ...CompatibilityCheckKey[]],
);

/**
 * ok: passes. caution: a condition to manage. conflict: rules the mix out. unknown: a needed fact is
 * missing. not_assessed: an optional check without data (it does not change the verdict).
 */
export const checkStatus = z.enum(['ok', 'caution', 'conflict', 'unknown', 'not_assessed']);
export type CheckStatus = z.infer<typeof checkStatus>;

/** The facts the engine reads; null is unknown. */
export type CompatibilityFacts = Pick<
  SpeciesFields,
  | 'group'
  | 'waterType'
  | 'temperature'
  | 'ph'
  | 'hardness'
  | 'salinity'
  | 'diet'
  | 'temperament'
  | 'adultSizeCm'
  | 'minTankLiters'
  | 'minGroupSize'
  | 'reefSafe'
>;

export interface CompatibilitySubject {
  /** Unique within one evaluation; the same species twice is one subject with a larger quantity. */
  key: string;
  name: string;
  /** Null: the listing is not linked to published species knowledge, so every fact is unknown. */
  facts: CompatibilityFacts | null;
  /** Heads planned or present; null when not given. */
  quantity: number | null;
}

export interface CompatibilityTank {
  waterType: 'freshwater' | 'brackish' | 'marine';
  volumeLiters: number | null;
}

export interface CheckResult {
  check: CompatibilityCheckKey;
  status: CheckStatus;
  message: string;
  /** The facts this check read, for citations. */
  facts: { subject: string; fact: SpeciesFact }[];
}

export interface PairResult {
  a: string;
  b: string;
  verdict: CompatibilityVerdict;
  checks: CheckResult[];
}

export interface SubjectResult {
  subject: string;
  verdict: CompatibilityVerdict;
  checks: CheckResult[];
}

export interface CompatibilityEvaluation {
  verdict: CompatibilityVerdict;
  pairs: PairResult[];
  /** Checks of each subject on its own (tank, group size), present when there is something to check. */
  subjects: SubjectResult[];
}

const PLANT = new Set(['aquatic_plant']);
const SESSILE = new Set(['aquatic_plant', 'coral']);
const INVERTEBRATE = new Set(['shrimp', 'snail', 'crab', 'other_invertebrate', 'coral']);
const FISH = new Set(['freshwater_fish', 'brackish_fish', 'marine_fish']);

const fmt = (n: number, step: number) => (step >= 1 ? String(n) : n.toFixed(step >= 0.1 ? 1 : 3));

function verdictOf(checks: CheckResult[]): CompatibilityVerdict {
  if (checks.some((c) => c.status === 'conflict')) return 'not_recommended';
  if (checks.some((c) => c.status === 'unknown')) return 'insufficient_information';
  if (checks.some((c) => c.status === 'caution')) return 'conditionally_compatible';
  return 'compatible';
}

const ORDER: CompatibilityVerdict[] = [
  'compatible',
  'conditionally_compatible',
  'insufficient_information',
  'not_recommended',
];
function worst(verdicts: CompatibilityVerdict[]): CompatibilityVerdict {
  return verdicts.reduce<CompatibilityVerdict>(
    (w, v) => (ORDER.indexOf(v) > ORDER.indexOf(w) ? v : w),
    'compatible',
  );
}

type Range = { min: number; max: number } | null;

function rangeCheck(
  check: 'temperature' | 'ph' | 'hardness' | 'salinity',
  a: CompatibilitySubject,
  b: CompatibilitySubject,
  ra: Range,
  rb: Range,
  opts: { required: boolean; narrow: number | null; unit: string; step: number },
): CheckResult {
  const facts = [
    { subject: a.key, fact: check },
    { subject: b.key, fact: check },
  ];
  const label = COMPATIBILITY_CHECKS[check];
  if (!ra || !rb) {
    const missing = [!ra ? a.name : null, !rb ? b.name : null].filter(Boolean).join(' and ');
    return {
      check,
      status: opts.required ? 'unknown' : 'not_assessed',
      message: `No published ${label.toLowerCase()} range for ${missing}.`,
      facts,
    };
  }
  const lo = Math.max(ra.min, rb.min);
  const hi = Math.min(ra.max, rb.max);
  const show = (x: number) => `${fmt(x, opts.step)}${opts.unit}`;
  if (lo > hi) {
    return {
      check,
      status: 'conflict',
      message: `The ${label.toLowerCase()} ranges do not overlap: ${a.name} ${show(ra.min)}–${show(ra.max)}, ${b.name} ${show(rb.min)}–${show(rb.max)}.`,
      facts,
    };
  }
  if (opts.narrow !== null && hi - lo < opts.narrow) {
    return {
      check,
      status: 'caution',
      message: `Only a narrow shared ${label.toLowerCase()} range, ${show(lo)}–${show(hi)}: keep it stable inside it.`,
      facts,
    };
  }
  return {
    check,
    status: 'ok',
    message: `Shared ${label.toLowerCase()} range ${show(lo)}–${show(hi)}.`,
    facts,
  };
}

function waterTypeCheck(a: CompatibilitySubject, b: CompatibilitySubject): CheckResult {
  const facts = [
    { subject: a.key, fact: 'water_type' as const },
    { subject: b.key, fact: 'water_type' as const },
  ];
  const wa = a.facts?.waterType ?? null;
  const wb = b.facts?.waterType ?? null;
  if (!wa || !wb) {
    const missing = [!wa ? a.name : null, !wb ? b.name : null].filter(Boolean).join(' and ');
    return {
      check: 'water_type',
      status: 'unknown',
      message: `No published water type for ${missing}.`,
      facts,
    };
  }
  if (wa !== wb) {
    return {
      check: 'water_type',
      status: 'conflict',
      message: `${a.name} lives in ${wa} water and ${b.name} in ${wb} water.`,
      facts,
    };
  }
  return { check: 'water_type', status: 'ok', message: `Both live in ${wa} water.`, facts };
}

function temperamentCheck(a: CompatibilitySubject, b: CompatibilitySubject): CheckResult {
  const facts = [
    { subject: a.key, fact: 'temperament' as const },
    { subject: b.key, fact: 'temperament' as const },
  ];
  const ta = a.facts?.temperament ?? null;
  const tb = b.facts?.temperament ?? null;
  if (!ta || !tb) {
    const missing = [!ta ? a.name : null, !tb ? b.name : null].filter(Boolean).join(' and ');
    return {
      check: 'temperament',
      status: 'unknown',
      message: `No published temperament for ${missing}.`,
      facts,
    };
  }
  const label = (t: string) => t.replace('_', '-');
  const pair = [ta, tb].sort().join('+');
  switch (pair) {
    case 'aggressive+peaceful': {
      const [agg, calm] = ta === 'aggressive' ? [a, b] : [b, a];
      return {
        check: 'temperament',
        status: 'conflict',
        message: `${agg.name} is aggressive and ${calm.name} is peaceful.`,
        facts,
      };
    }
    case 'aggressive+aggressive':
    case 'aggressive+semi_aggressive':
    case 'peaceful+semi_aggressive':
      return {
        check: 'temperament',
        status: 'caution',
        message: `${a.name} is ${label(ta)} and ${b.name} is ${label(tb)}: give space and hiding places, and watch for fighting.`,
        facts,
      };
    default:
      return {
        check: 'temperament',
        status: 'ok',
        message: `${a.name} is ${label(ta)} and ${b.name} is ${label(tb)}.`,
        facts,
      };
  }
}

function predationCheck(a: CompatibilitySubject, b: CompatibilitySubject): CheckResult {
  const sa = a.facts?.adultSizeCm ?? null;
  const sb = b.facts?.adultSizeCm ?? null;
  const sizeFacts = [
    { subject: a.key, fact: 'adult_size' as const },
    { subject: b.key, fact: 'adult_size' as const },
  ];
  if (sa === null || sb === null) {
    const missing = [sa === null ? a.name : null, sb === null ? b.name : null].filter(Boolean).join(' and ');
    return {
      check: 'predation',
      status: 'unknown',
      message: `No published adult size for ${missing}.`,
      facts: sizeFacts,
    };
  }
  const [big, small, bigSize, smallSize] = sa >= sb ? [a, b, sa, sb] : [b, a, sb, sa];
  const ratio = bigSize / smallSize;
  if (ratio < COMPATIBILITY_RULES.predationSizeRatio) {
    return {
      check: 'predation',
      status: 'ok',
      message: `Similar adult sizes (${bigSize} cm and ${smallSize} cm).`,
      facts: sizeFacts,
    };
  }
  const facts = [...sizeFacts, { subject: big.key, fact: 'diet' as const }];
  const d = big.facts?.diet ?? null;
  const sizes = `${big.name} grows to ${bigSize} cm, ${small.name} to ${smallSize} cm`;
  if (d === null) {
    return {
      check: 'predation',
      status: 'unknown',
      message: `${sizes}; with no published diet for ${big.name}, the risk that it eats ${small.name} cannot be judged.`,
      facts,
    };
  }
  if (d === 'carnivore' || d === 'planktivore') {
    return {
      check: 'predation',
      status: d === 'carnivore' ? 'conflict' : 'caution',
      message: `${sizes}: ${big.name} (${d}) may eat ${small.name}.`,
      facts,
    };
  }
  if (d === 'omnivore') {
    return {
      check: 'predation',
      status: 'caution',
      message: `${sizes}: ${big.name} (omnivore) may eat ${small.name}, especially young ones.`,
      facts,
    };
  }
  return { check: 'predation', status: 'ok', message: `${sizes}; ${big.name} is a ${d}.`, facts };
}

function reefCheck(a: CompatibilitySubject, b: CompatibilitySubject): CheckResult | null {
  // Reef safety is a marine concept: a fish (or crab) that may harm corals or invertebrates.
  if (a.facts?.waterType !== 'marine' || b.facts?.waterType !== 'marine') return null;
  const pairs: [CompatibilitySubject, CompatibilitySubject][] = [
    [a, b],
    [b, a],
  ];
  const results: CheckResult[] = [];
  for (const [animal, other] of pairs) {
    if (!animal.facts || !other.facts) continue;
    if (!INVERTEBRATE.has(other.facts.group) || SESSILE.has(animal.facts.group)) continue;
    if (animal.facts.group === 'snail' || animal.facts.group === 'shrimp') continue;
    const facts = [{ subject: animal.key, fact: 'reef_safe' as const }];
    if (animal.facts.reefSafe === null) {
      results.push({
        check: 'reef_safety',
        status: 'unknown',
        message: `It is not published whether ${animal.name} is reef safe, and ${other.name} is a ${other.facts.group.replace('_', ' ')}.`,
        facts,
      });
    } else if (!animal.facts.reefSafe) {
      results.push({
        check: 'reef_safety',
        status: 'conflict',
        message: `${animal.name} is not reef safe and may harm ${other.name}.`,
        facts,
      });
    } else {
      results.push({ check: 'reef_safety', status: 'ok', message: `${animal.name} is reef safe.`, facts });
    }
  }
  if (results.length === 0) return null;
  return results.sort((x, y) => rank(y.status) - rank(x.status))[0]!;
}

const STATUS_RANK: Record<CheckStatus, number> = {
  ok: 0,
  not_assessed: 0,
  caution: 1,
  unknown: 2,
  conflict: 3,
};
const rank = (s: CheckStatus) => STATUS_RANK[s];

function plantCheck(plant: CompatibilitySubject, animal: CompatibilitySubject): CheckResult {
  const facts = [{ subject: animal.key, fact: 'diet' as const }];
  const d = animal.facts?.diet ?? null;
  if (d === null) {
    return {
      check: 'plants',
      status: 'unknown',
      message: `No published diet for ${animal.name}, so whether it eats ${plant.name} is unknown.`,
      facts,
    };
  }
  if (d === 'herbivore' || d === 'omnivore') {
    return {
      check: 'plants',
      status: 'caution',
      message: `${animal.name} (${d}) may eat or uproot ${plant.name}.`,
      facts,
    };
  }
  return { check: 'plants', status: 'ok', message: `${animal.name} is a ${d}.`, facts };
}

function pairChecks(a: CompatibilitySubject, b: CompatibilitySubject): CheckResult[] {
  const checks: CheckResult[] = [waterTypeCheck(a, b)];
  const fa = a.facts;
  const fb = b.facts;
  checks.push(
    rangeCheck('temperature', a, b, fa?.temperature ?? null, fb?.temperature ?? null, {
      required: true,
      narrow: COMPATIBILITY_RULES.narrowTemperatureC,
      unit: ' °C',
      step: 0.1,
    }),
    rangeCheck('ph', a, b, fa?.ph ?? null, fb?.ph ?? null, {
      required: true,
      narrow: COMPATIBILITY_RULES.narrowPh,
      unit: '',
      step: 0.1,
    }),
    rangeCheck('hardness', a, b, fa?.hardness ?? null, fb?.hardness ?? null, {
      required: false,
      narrow: COMPATIBILITY_RULES.narrowHardness,
      unit: ' dGH',
      step: 0.1,
    }),
  );
  const salty = (s: CompatibilitySubject) =>
    s.facts?.waterType === 'marine' || s.facts?.waterType === 'brackish';
  if (salty(a) && salty(b)) {
    checks.push(
      rangeCheck('salinity', a, b, fa?.salinity ?? null, fb?.salinity ?? null, {
        required: false,
        narrow: null,
        unit: ' SG',
        step: 0.001,
      }),
    );
  }
  // A listing with no species knowledge is unknown in every respect, plants included.
  const groupA = fa?.group ?? null;
  const groupB = fb?.group ?? null;
  const plantA = groupA !== null && PLANT.has(groupA);
  const plantB = groupB !== null && PLANT.has(groupB);
  if (plantA && plantB) return checks;
  if (plantA || plantB) {
    const [plant, animal] = plantA ? [a, b] : [b, a];
    if (animal.facts?.group !== 'coral') checks.push(plantCheck(plant, animal));
    return checks;
  }
  const sessileA = groupA !== null && SESSILE.has(groupA);
  const sessileB = groupB !== null && SESSILE.has(groupB);
  // A coral neither fights nor is prey in the size sense; reef safety covers it.
  if (!sessileA && !sessileB) checks.push(temperamentCheck(a, b), predationCheck(a, b));
  const reef = reefCheck(a, b);
  if (reef) checks.push(reef);
  return checks;
}

function subjectChecks(s: CompatibilitySubject, tank: CompatibilityTank | null): CheckResult[] {
  const checks: CheckResult[] = [];
  const f = s.facts;
  if (tank) {
    const facts = [{ subject: s.key, fact: 'water_type' as const }];
    if (!f?.waterType) {
      checks.push({
        check: 'tank_water',
        status: 'unknown',
        message: `No published water type for ${s.name}.`,
        facts,
      });
    } else if (f.waterType !== tank.waterType) {
      checks.push({
        check: 'tank_water',
        status: 'conflict',
        message: `${s.name} lives in ${f.waterType} water; the tank is ${tank.waterType}.`,
        facts,
      });
    } else {
      checks.push({ check: 'tank_water', status: 'ok', message: `The tank is ${tank.waterType}.`, facts });
    }
    if (!f || !PLANT.has(f.group)) {
      const sizeFacts = [{ subject: s.key, fact: 'min_tank' as const }];
      if (f?.minTankLiters == null) {
        checks.push({
          check: 'tank_size',
          status: 'unknown',
          message: `No published minimum tank size for ${s.name}.`,
          facts: sizeFacts,
        });
      } else if (tank.volumeLiters === null) {
        checks.push({
          check: 'tank_size',
          status: 'unknown',
          message: `The tank's volume is not recorded; ${s.name} needs at least ${f.minTankLiters} L.`,
          facts: sizeFacts,
        });
      } else if (tank.volumeLiters < f.minTankLiters) {
        checks.push({
          check: 'tank_size',
          status: 'conflict',
          message: `${s.name} needs at least ${f.minTankLiters} L; the tank holds ${tank.volumeLiters} L.`,
          facts: sizeFacts,
        });
      } else {
        checks.push({
          check: 'tank_size',
          status: 'ok',
          message: `${s.name} needs at least ${f.minTankLiters} L; the tank holds ${tank.volumeLiters} L.`,
          facts: sizeFacts,
        });
      }
    }
  }
  if (s.quantity !== null && f && !SESSILE.has(f.group)) {
    const facts = [{ subject: s.key, fact: 'group_size' as const }];
    if (f.minGroupSize === null) {
      checks.push({
        check: 'group_size',
        status: 'not_assessed',
        message: `No published minimum group size for ${s.name}.`,
        facts,
      });
    } else if (s.quantity < f.minGroupSize) {
      checks.push({
        check: 'group_size',
        status: 'caution',
        message: `${s.name} should be kept in groups of at least ${f.minGroupSize}; ${s.quantity} planned.`,
        facts,
      });
    } else {
      checks.push({
        check: 'group_size',
        status: 'ok',
        message: `${s.quantity} ${s.name}, at least ${f.minGroupSize} recommended.`,
        facts,
      });
    }
  }
  return checks;
}

/** Evaluates every pair of subjects and each subject against the tank. */
export function evaluateCompatibility(
  subjects: readonly CompatibilitySubject[],
  tank: CompatibilityTank | null = null,
): CompatibilityEvaluation {
  const keys = new Set<string>();
  for (const s of subjects) {
    if (keys.has(s.key)) throw new Error(`Duplicate subject ${s.key}`);
    keys.add(s.key);
  }
  const pairs: PairResult[] = [];
  for (let i = 0; i < subjects.length; i++) {
    for (let j = i + 1; j < subjects.length; j++) {
      const checks = pairChecks(subjects[i]!, subjects[j]!);
      pairs.push({ a: subjects[i]!.key, b: subjects[j]!.key, verdict: verdictOf(checks), checks });
    }
  }
  const results: SubjectResult[] = [];
  for (const s of subjects) {
    const checks = subjectChecks(s, tank);
    if (checks.length > 0) results.push({ subject: s.key, verdict: verdictOf(checks), checks });
  }
  // A subject with no species knowledge at all makes the whole mix unknowable, even alone.
  const unlinked = subjects.filter((s) => s.facts === null);
  for (const s of unlinked) {
    if (!results.some((r) => r.subject === s.key)) {
      results.push({
        subject: s.key,
        verdict: 'insufficient_information',
        checks: [
          {
            check: 'water_type',
            status: 'unknown',
            message: `${s.name} is not linked to published species knowledge.`,
            facts: [],
          },
        ],
      });
    }
  }
  return {
    verdict: worst([...pairs.map((p) => p.verdict), ...results.map((r) => r.verdict)]),
    pairs,
    subjects: results,
  };
}

/** The facts the rules read, from a published species (null when there is none). */
export function compatibilityFacts(sp: Species | null): CompatibilityFacts | null {
  if (!sp) return null;
  return {
    group: sp.group,
    waterType: sp.waterType,
    temperature: sp.temperature,
    ph: sp.ph,
    hardness: sp.hardness,
    salinity: sp.salinity,
    diet: sp.diet,
    temperament: sp.temperament,
    adultSizeCm: sp.adultSizeCm,
    minTankLiters: sp.minTankLiters,
    minGroupSize: sp.minGroupSize,
    reefSafe: sp.reefSafe,
  };
}

/** Citations for exactly the facts the checks of an evaluation read, per subject key. */
export function usedCitations(
  evaluation: Pick<CompatibilityEvaluation, 'pairs' | 'subjects'>,
  subjects: readonly { key: string; species: Pick<Species, 'citations'> | null }[],
): (z.infer<typeof citationView> & { subject: string })[] {
  const used = new Set<string>();
  for (const c of [...evaluation.pairs, ...evaluation.subjects].flatMap((r) => r.checks)) {
    for (const f of c.facts) used.add(`${f.subject}|${f.fact}`);
  }
  return subjects.flatMap((b) =>
    (b.species?.citations ?? [])
      .filter((c) => used.has(`${b.key}|${c.fact}`))
      .map((c) => ({ ...c, subject: b.key })),
  );
}

// API schemas ---------------------------------------------------------------------------------------

/** A subject is a published species or one of the business's species listings. */
export const compatibilityItem = z
  .object({
    speciesId: uuid.optional(),
    listingId: uuid.optional(),
    quantity: z.number().int().min(1).max(100_000).nullable().default(null),
  })
  .refine(
    (v) => (v.speciesId === undefined) !== (v.listingId === undefined),
    'Give a speciesId or a listingId',
  );

export const compatibilityRequest = z
  .object({
    items: z.array(compatibilityItem).max(30).default([]),
    /** Adds the tank's water type and volume, and the livestock in it now. */
    tankId: uuid.nullable().default(null),
  })
  .refine((v) => v.items.length + (v.tankId ? 1 : 0) >= 1, 'Choose at least one species or a tank')
  .refine((v) => v.tankId !== null || v.items.length >= 2, 'Choose at least two species, or a tank');

const checkView = z.object({
  check: compatibilityCheckKey,
  status: checkStatus,
  message: z.string(),
  facts: z.array(z.object({ subject: z.string(), fact: speciesFact })),
});

export const compatibilitySubjectView = z.object({
  key: z.string(),
  name: z.string(),
  speciesId: uuid.nullable(),
  listingId: uuid.nullable(),
  scientificName: z.string().nullable(),
  /** The published version of the species knowledge used. */
  version: z.number().int().nullable(),
  group: speciesGroup.nullable(),
  waterType: waterType.nullable(),
  temperament: temperament.nullable(),
  diet: diet.nullable(),
  quantity: z.number().int().nullable(),
  /** Already in the tank (from its livestock) rather than planned. */
  inTank: z.boolean(),
});

export const compatibilityResult = z.object({
  verdict: compatibilityVerdict,
  subjects: z.array(compatibilitySubjectView),
  tank: z
    .object({
      id: uuid,
      code: z.string(),
      name: z.string(),
      waterType: waterType,
      volumeLiters: z.number().nullable(),
    })
    .nullable(),
  pairs: z.array(
    z.object({ a: z.string(), b: z.string(), verdict: compatibilityVerdict, checks: z.array(checkView) }),
  ),
  subjectChecks: z.array(
    z.object({ subject: z.string(), verdict: compatibilityVerdict, checks: z.array(checkView) }),
  ),
  /** Sources of the facts the checks read, per subject. */
  citations: z.array(citationView.extend({ subject: z.string() })),
  rules: z.object({
    narrowTemperatureC: z.number(),
    narrowPh: z.number(),
    narrowHardness: z.number(),
    predationSizeRatio: z.number(),
  }),
});
export type CompatibilityResult = z.infer<typeof compatibilityResult>;
