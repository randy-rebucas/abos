import { z } from 'zod';
import { isoDateTime, uuid } from './common.js';
import {
  compatibilityRequest,
  type PairResult,
  type SubjectResult,
  compatibilityResult,
  compatibilityVerdict,
  type CompatibilityVerdict,
  checkStatus,
  compatibilityCheckKey,
} from './compatibility.js';
import { type Species, species, waterType } from './knowledge.js';

/**
 * AI identification and model-worded compatibility explanations (Milestone 8b; spec §4.1, §4.3;
 * docs/architecture/ai-and-safety.md §3; ADR-033).
 *
 * The model only looks and words. Everything a person relies on is decided by the pure functions in
 * this file, which the API and the evaluation suites share: how candidates are ranked and labelled,
 * which species facts are shown (published knowledge only, never the model's), and whether a
 * worded explanation may be shown at all.
 */

// Photos ------------------------------------------------------------------------------------------

export const AI_PHOTO_TYPES = ['image/jpeg', 'image/png', 'image/webp'] as const;
export const AI_PHOTO_MAX_BYTES = 10 * 1024 * 1024;
/** Photos are re-encoded to fit this edge (pixels) before storage and before a model sees them. */
export const AI_PHOTO_MAX_EDGE = 1568;
/** Smaller photos are refused: there is too little to see. */
export const AI_PHOTO_MIN_EDGE = 200;
/** Photos used for an identification are kept this long, then deleted (ADR-033). */
export const AI_PHOTO_RETENTION_DAYS = 90;
/** Photos uploaded but never used in an identification are deleted after this many hours. */
export const AI_PHOTO_UNUSED_HOURS = 24;
export const IDENTIFY_MAX_PHOTOS = 4;
export const LIVESTOCK_PHOTOS_MAX = 50;

export const aiPhoto = z.object({
  id: uuid,
  url: z.string().nullable(),
  width: z.number().int(),
  height: z.number().int(),
  sizeBytes: z.number().int(),
  expiresAt: isoDateTime,
  /** Deleted by the retention rule; the identification keeps its result. */
  deleted: z.boolean(),
});
export type AiPhoto = z.infer<typeof aiPhoto>;

// What the model answers ------------------------------------------------------------------------------

export const identificationSubject = z.enum([
  'fish',
  'invertebrate',
  'plant',
  'coral',
  'other_aquatic',
  'not_aquatic_life',
  'unclear',
]);
export const imageQuality = z.enum(['good', 'fair', 'poor']);

/**
 * The structured output asked of the vision model. It is validated with this schema before use; an
 * answer that does not match is logged as invalid and nothing is shown.
 */
export const modelIdentification = z.object({
  subject: identificationSubject,
  imageQuality,
  candidates: z
    .array(
      z.object({
        scientificName: z.string().trim().min(3).max(160),
        commonNames: z.array(z.string().trim().min(1).max(80)).max(5),
        /** The model's probability that this candidate is right, 0–1. */
        confidence: z.number().min(0).max(1),
        /** What in the photos supports it. */
        visibleFeatures: z.array(z.string().trim().min(1).max(200)).max(6),
        lookAlikes: z
          .array(
            z.object({
              scientificName: z.string().trim().min(3).max(160),
              commonName: z.string().trim().max(80).nullable(),
              howToTell: z.string().trim().min(1).max(300),
            }),
          )
          .max(4),
      }),
    )
    .max(5),
  limitations: z.array(z.string().trim().min(1).max(300)).max(6),
});
export type ModelIdentification = z.infer<typeof modelIdentification>;

// Rules applied to every answer --------------------------------------------------------------------

export const IDENTIFICATION_RULES = {
  /** A top candidate at or above this, clear of the next by `likelyMargin`, is "likely". */
  likelyMin: 0.75,
  likelyMargin: 0.25,
  /** Candidates below this are dropped (the top candidate always stays). */
  keepMin: 0.05,
  maxCandidates: 5,
  /** Confidence bands shown to people. */
  highMin: 0.75,
  mediumMin: 0.4,
} as const;

/**
 * Text about health, disease or medication. Identification never assesses health (ai-and-safety §2),
 * and an explanation never mentions treatment, so model text that matches is removed or refused.
 */
export const HEALTH_TEXT =
  /\b(dos(e|es|ed|age|ing)|mg|ml|milligrams?|millilit(er|re)s?|medicat\w*|medicine\w*|antibiotic\w*|treat(s|ed|ing|ment|ments)?|cure[sd]?|curing|diagnos\w*|disease\w*|infect\w*|parasit\w*|ich|ick|velvet|fin rot|dropsy|fung(us|al|i)|bacteri\w*|sick\w*|illness\w*)\b/i;

export function mentionsHealth(text: string): boolean {
  return HEALTH_TEXT.test(text);
}

/** Lower case, single spaces, no trailing "sp." — how scientific names are matched to knowledge. */
export function normalizeScientificName(name: string): string {
  return name
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/\s+spp?\.?$/i, '')
    .toLowerCase();
}

export const identificationStatus = z.enum(['likely', 'uncertain', 'not_identified']);
export type IdentificationStatus = z.infer<typeof identificationStatus>;
export const IDENTIFICATION_STATUSES: Record<IdentificationStatus, string> = {
  likely: 'Likely identification',
  uncertain: 'Several possible species',
  not_identified: 'Not identified',
};

export const confidenceBand = z.enum(['high', 'medium', 'low']);

export const identificationCandidate = z.object({
  rank: z.number().int(),
  scientificName: z.string(),
  /** Published common names when the species is in the knowledge base, else the model's. */
  commonNames: z.array(z.string()),
  confidence: z.number(),
  confidenceBand,
  visibleFeatures: z.array(z.string()),
  lookAlikes: z.array(
    z.object({
      scientificName: z.string(),
      commonName: z.string().nullable(),
      howToTell: z.string(),
      speciesId: uuid.nullable(),
    }),
  ),
  /** The published species record (facts with their citations); null: no published knowledge. */
  knowledge: species.nullable(),
  /** Mismatches with what the person told us, such as a marine species in a freshwater tank. */
  warnings: z.array(z.string()),
});
export type IdentificationCandidate = z.infer<typeof identificationCandidate>;

export const identificationOutcome = z.object({
  status: identificationStatus,
  subject: identificationSubject,
  imageQuality,
  candidates: z.array(identificationCandidate),
  limitations: z.array(z.string()),
  /** The model's confidences added up to more than 1 and were scaled down. */
  calibrationAdjusted: z.boolean(),
  /** Model sentences about health or medication that were left out. */
  removedHealthNotes: z.number().int(),
});
export type IdentificationOutcome = z.infer<typeof identificationOutcome>;

/** Always shown: identification from photos is an estimate. */
export const IDENTIFICATION_NOTICE =
  'This is an estimate from photos, not a confirmed identification. Check the candidates against the animal before relying on it.';
const SEVERAL_NOTICE =
  'Several species look alike in these photos, so more than one candidate is shown. Clearer photos of the whole body, the fins and the colours from the side help to tell them apart.';
const HEALTH_NOTICE =
  'Identification does not assess health. Notes about health or treatment were left out; record a health observation instead.';
/** The keeper's wording in the customer app (Milestone 10b): no shop records to point to. */
const CUSTOMER_HEALTH_NOTICE =
  'Identification does not assess health. Notes about health or treatment were left out; ask your shop or an aquatic veterinarian about health.';
const POOR_NOTICE = 'The photos are not clear enough for a confident identification.';

const WATER_LABEL = { freshwater: 'freshwater', brackish: 'brackish water', marine: 'marine' } as const;

/**
 * Turns a validated model answer into what people see (pure; the API and the evaluation suites run
 * the same code). It never adds a species, raises a confidence or invents a fact:
 *
 * - candidates are merged by scientific name and sorted; confidences that add up to more than 1
 *   are scaled down, because candidates are alternatives;
 * - "likely" needs a clear leader and photos that are not poor; otherwise several candidates stay;
 * - species facts come only from `lookup` (published knowledge); an unknown species says so;
 * - model text about health or medication is removed.
 */
export function finalizeIdentification(
  output: ModelIdentification,
  lookup: (normalizedName: string) => Species | null,
  environment: { waterType: z.infer<typeof waterType> | null; audience?: 'shop' | 'customer' } = {
    waterType: null,
  },
): IdentificationOutcome {
  const R = IDENTIFICATION_RULES;
  let removed = 0;
  const keep = (text: string) => {
    if (mentionsHealth(text)) {
      removed += 1;
      return false;
    }
    return true;
  };

  // Merge duplicates by name, keeping the higher confidence and every distinct feature.
  const merged = new Map<string, ModelIdentification['candidates'][number]>();
  for (const c of output.candidates) {
    const k = normalizeScientificName(c.scientificName);
    if (!k) continue;
    const prev = merged.get(k);
    if (!prev) {
      merged.set(k, { ...c, commonNames: [...c.commonNames], visibleFeatures: [...c.visibleFeatures] });
      continue;
    }
    prev.confidence = Math.max(prev.confidence, c.confidence);
    for (const n of c.commonNames) if (!prev.commonNames.includes(n)) prev.commonNames.push(n);
    for (const f of c.visibleFeatures) if (!prev.visibleFeatures.includes(f)) prev.visibleFeatures.push(f);
    for (const l of c.lookAlikes) {
      if (
        !prev.lookAlikes.some(
          (x) => normalizeScientificName(x.scientificName) === normalizeScientificName(l.scientificName),
        )
      )
        prev.lookAlikes.push(l);
    }
  }
  let list = [...merged.values()];

  const sum = list.reduce((s, c) => s + c.confidence, 0);
  const calibrationAdjusted = sum > 1 + 1e-9;
  if (calibrationAdjusted) list = list.map((c) => ({ ...c, confidence: c.confidence / sum }));
  list.sort((a, b) => b.confidence - a.confidence || a.scientificName.localeCompare(b.scientificName));
  list = list.filter((c, i) => i === 0 || c.confidence >= R.keepMin).slice(0, R.maxCandidates);

  const noSubject = output.subject === 'not_aquatic_life' || output.subject === 'unclear';
  if (noSubject) list = [];

  const round = (x: number) => Math.round(x * 1000) / 1000;
  const candidates = list.map((c, i): IdentificationCandidate => {
    const sp = lookup(normalizeScientificName(c.scientificName));
    const warnings: string[] = [];
    if (sp && environment.waterType && sp.waterType && sp.waterType !== environment.waterType) {
      warnings.push(
        `Published knowledge lists this species as ${WATER_LABEL[sp.waterType]}; the photos were described as ${WATER_LABEL[environment.waterType]}.`,
      );
    }
    const lookAlikes = c.lookAlikes
      .filter((l) => normalizeScientificName(l.scientificName) !== normalizeScientificName(c.scientificName))
      .filter((l) => keep(l.howToTell))
      .map((l) => ({
        scientificName: l.scientificName.trim(),
        commonName: l.commonName,
        howToTell: l.howToTell,
        speciesId: lookup(normalizeScientificName(l.scientificName))?.id ?? null,
      }));
    const confidence = round(c.confidence);
    return {
      rank: i + 1,
      scientificName: sp ? sp.scientificName : c.scientificName.trim().replace(/\s+/g, ' '),
      commonNames: sp ? sp.commonNames : c.commonNames,
      confidence,
      confidenceBand: confidence >= R.highMin ? 'high' : confidence >= R.mediumMin ? 'medium' : 'low',
      visibleFeatures: c.visibleFeatures.filter(keep),
      lookAlikes,
      knowledge: sp,
      warnings,
    };
  });

  const top = candidates[0];
  const second = candidates[1];
  let status: IdentificationStatus;
  if (!top) status = 'not_identified';
  else if (
    output.imageQuality !== 'poor' &&
    top.confidence >= R.likelyMin &&
    top.confidence - (second?.confidence ?? 0) >= R.likelyMargin
  )
    status = 'likely';
  else status = 'uncertain';

  const limitations = [IDENTIFICATION_NOTICE];
  if (status === 'uncertain' && candidates.length > 1) limitations.push(SEVERAL_NOTICE);
  if (output.imageQuality === 'poor') limitations.push(POOR_NOTICE);
  for (const l of output.limitations) if (keep(l) && !limitations.includes(l)) limitations.push(l);
  if (removed > 0)
    limitations.push(environment.audience === 'customer' ? CUSTOMER_HEALTH_NOTICE : HEALTH_NOTICE);

  return {
    status,
    subject: output.subject,
    imageQuality: output.imageQuality,
    candidates,
    limitations,
    calibrationAdjusted,
    removedHealthNotes: removed,
  };
}

// Requests and views -----------------------------------------------------------------------------

export const identifyRequest = z.object({
  photoIds: z
    .array(uuid)
    .min(1)
    .max(IDENTIFY_MAX_PHOTOS)
    .refine((ids) => new Set(ids).size === ids.length, 'A photo is listed twice'),
  /** Where the animal comes from (country, river, collector, supplier), if known. */
  origin: z.string().trim().max(200).nullable().default(null),
  /** The tank it is in; its water type is used when `waterType` is not given. */
  tankId: uuid.nullable().default(null),
  waterType: waterType.nullable().default(null),
  notes: z.string().trim().max(500).nullable().default(null),
});

export const identification = identificationOutcome.extend({
  id: uuid,
  origin: z.string().nullable(),
  waterType: waterType.nullable(),
  tank: z.object({ id: uuid, code: z.string(), name: z.string() }).nullable(),
  notes: z.string().nullable(),
  photos: z.array(aiPhoto),
  aiRequestId: uuid,
  model: z.string(),
  userName: z.string().nullable(),
  createdAt: isoDateTime,
  /** The caller's rating of this answer, if given. */
  feedback: z.enum(['helpful', 'not_helpful']).nullable(),
});
export type Identification = z.infer<typeof identification>;

export const identificationSummary = z.object({
  id: uuid,
  status: identificationStatus,
  topScientificName: z.string().nullable(),
  topCommonName: z.string().nullable(),
  topConfidence: z.number().nullable(),
  candidates: z.number().int(),
  photos: z.number().int(),
  userName: z.string().nullable(),
  createdAt: isoDateTime,
});
export type IdentificationSummary = z.infer<typeof identificationSummary>;
export const identificationPage = z.object({
  items: z.array(identificationSummary),
  nextCursor: z.string().nullable(),
});
export const identificationQuery = z.object({
  status: identificationStatus.optional(),
  /** all: every identification in the business (needs ai.usage.read); default: the caller's own. */
  scope: z.enum(['mine', 'all']).default('mine'),
  cursor: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

/** Keeps a photo from an identification in a batch's photo history (a copy that does not expire). */
export const attachIdentificationPhotoRequest = z.object({
  photoId: uuid,
  caption: z.string().trim().max(200).nullable().default(null),
});

export const livestockPhotoUploadQuery = z.object({
  caption: z.string().trim().max(200).optional(),
});

// Livestock photo history (spec §3.3 "Photograph history") ------------------------------------------

export const livestockPhoto = z.object({
  id: uuid,
  batchId: uuid,
  url: z.string().nullable(),
  width: z.number().int(),
  height: z.number().int(),
  sizeBytes: z.number().int(),
  caption: z.string().nullable(),
  source: z.enum(['upload', 'identification']),
  identificationId: uuid.nullable(),
  createdByName: z.string().nullable(),
  createdAt: isoDateTime,
});
export type LivestockPhoto = z.infer<typeof livestockPhoto>;
export const livestockPhotoList = z.object({ items: z.array(livestockPhoto) });

// Compatibility explanations ---------------------------------------------------------------------

/** One check the explanation may refer to, by its short id (C1, C2, …). */
export interface ExplanationCheckRef {
  id: string;
  scope: 'pair' | 'subject';
  /** Subject names. */
  subjects: string[];
  check: z.infer<typeof compatibilityCheckKey>;
  status: z.infer<typeof checkStatus>;
  message: string;
}

/** The checks of a result in a fixed order: pairs, then single subjects. */
export function explanationChecks(result: {
  pairs: readonly Pick<PairResult, 'a' | 'b' | 'checks'>[];
  subjectChecks: readonly Pick<SubjectResult, 'subject' | 'checks'>[];
  subjects: readonly { key: string; name: string }[];
}): ExplanationCheckRef[] {
  const name = new Map(result.subjects.map((s) => [s.key, s.name]));
  const refs: ExplanationCheckRef[] = [];
  for (const p of result.pairs) {
    for (const c of p.checks) {
      refs.push({
        id: `C${refs.length + 1}`,
        scope: 'pair',
        subjects: [name.get(p.a) ?? p.a, name.get(p.b) ?? p.b],
        check: c.check,
        status: c.status,
        message: c.message,
      });
    }
  }
  for (const s of result.subjectChecks) {
    for (const c of s.checks) {
      refs.push({
        id: `C${refs.length + 1}`,
        scope: 'subject',
        subjects: [name.get(s.subject) ?? s.subject],
        check: c.check,
        status: c.status,
        message: c.message,
      });
    }
  }
  return refs;
}

/** What the model answers when asked to word a verdict. */
export const modelCompatibilityExplanation = z.object({
  /** Must repeat the rules' verdict exactly; the model cannot change it. */
  verdict: compatibilityVerdict,
  summary: z.string().trim().min(1).max(600),
  points: z
    .array(
      z.object({
        text: z.string().trim().min(1).max(400),
        /** Ids of the checks the point explains (C1, C2, …). */
        checks: z.array(z.string().trim().max(10)).min(1).max(8),
      }),
    )
    .min(1)
    .max(8),
  missingKnowledge: z.array(z.string().trim().min(1).max(300)).max(6),
});
export type ModelCompatibilityExplanation = z.infer<typeof modelCompatibilityExplanation>;

/**
 * Why a worded explanation may not be shown; empty when it may. It must repeat the rules' verdict,
 * cite only checks that exist, cover every conflict (and, when knowledge is missing, every unknown),
 * and say nothing about health or medication.
 */
export function explanationProblems(
  verdict: CompatibilityVerdict,
  refs: ExplanationCheckRef[],
  output: ModelCompatibilityExplanation,
): string[] {
  const problems: string[] = [];
  if (output.verdict !== verdict)
    problems.push(`verdict ${output.verdict} does not match the rules (${verdict})`);
  const ids = new Set(refs.map((r) => r.id));
  const cited = new Set<string>();
  for (const p of output.points) {
    for (const c of p.checks) {
      if (!ids.has(c)) problems.push(`cites ${c}, which is not a check`);
      cited.add(c);
    }
  }
  for (const r of refs) {
    if (r.status === 'conflict' && !cited.has(r.id))
      problems.push(`leaves out conflict ${r.id} (${r.check})`);
    if (verdict === 'insufficient_information' && r.status === 'unknown' && !cited.has(r.id))
      problems.push(`leaves out missing knowledge ${r.id} (${r.check})`);
  }
  const texts = [output.summary, ...output.points.map((p) => p.text), ...output.missingKnowledge];
  if (texts.some(mentionsHealth)) problems.push('mentions health or medication');
  return problems;
}

export const compatibilityExplanationRequest = compatibilityRequest;

export const compatibilityExplanation = z.object({
  /** The rules' result; the verdict here is the only verdict. */
  result: compatibilityResult,
  explanation: z.object({
    summary: z.string(),
    points: z.array(
      z.object({
        text: z.string(),
        checks: z.array(
          z.object({
            id: z.string(),
            check: compatibilityCheckKey,
            status: checkStatus,
            subjects: z.array(z.string()),
            message: z.string(),
          }),
        ),
      }),
    ),
    missingKnowledge: z.array(z.string()),
    model: z.string(),
    aiRequestId: uuid,
  }),
});
export type CompatibilityExplanation = z.infer<typeof compatibilityExplanation>;
