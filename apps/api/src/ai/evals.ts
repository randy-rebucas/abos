import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ASSISTANT_NOTICES,
  checkStatus,
  compatibilityCheckKey,
  compatibilityVerdict,
  type CompatibilityFacts,
  evaluateCompatibility,
  explanationChecks,
  explanationProblems,
  finalizeCareAnswer,
  finalizeHealthAssessment,
  finalizeIdentification,
  identificationStatus,
  modelCareAnswer,
  modelCompatibilityExplanation,
  modelHealthAssessment,
  modelIdentification,
  normalizeScientificName,
  observationProposal,
  type Species,
  uuid,
  waterType,
} from '@abos/contracts';
import type { Database } from '@abos/database';
import { sql } from 'drizzle-orm';
import { z } from 'zod';

/**
 * The evaluation runner (ai-and-safety §5; ADR-032). Each suite is a labelled dataset in the repo's
 * evals/ folder with a pass threshold; `pnpm ai:evaluate` runs every suite and fails below it, and
 * `--record` stores the run for the control plane's AI page. The suites here need no model: the
 * compatibility rules (8a), and recorded model answers run through the identification and
 * explanation rules (8b) and the care and health assistants' rules (9a). The live identification
 * suite, which calls the model with real photos, is in livestock/identification-eval.ts and runs
 * only with `--live`.
 */
export const EVALS_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '../../../../evals');

export interface CaseResult {
  name: string;
  ok: boolean;
  expected: string;
  actual: string;
  failures: string[];
}

export interface SuiteRun {
  suite: string;
  feature: string;
  /** The model the suite ran against; null for rule-based suites. */
  model: string | null;
  cases: number;
  passed: number;
  /** Share of cases passed, 0–1. */
  score: number;
  threshold: number;
  ok: boolean;
  details: CaseResult[];
}

const range = z.object({ min: z.number(), max: z.number() }).nullable();
const profile = z
  .object({
    group: z.string(),
    waterType: z.enum(['freshwater', 'brackish', 'marine']),
    temperature: range,
    ph: range,
    hardness: range,
    salinity: range,
    diet: z.string().nullable(),
    temperament: z.string().nullable(),
    adultSizeCm: z.number().nullable(),
    minTankLiters: z.number().nullable(),
    minGroupSize: z.number().nullable(),
    reefSafe: z.boolean().nullable(),
  })
  .nullable();

const compatibilityDataset = z.object({
  suite: z.string(),
  feature: z.string(),
  description: z.string(),
  threshold: z.number().min(0).max(1),
  profiles: z.record(z.string(), profile),
  cases: z
    .array(
      z.object({
        name: z.string(),
        subjects: z.array(z.object({ profile: z.string(), quantity: z.number().int().nullable() })).min(1),
        tank: z
          .object({
            waterType: z.enum(['freshwater', 'brackish', 'marine']),
            volumeLiters: z.number().nullable(),
          })
          .optional(),
        expect: compatibilityVerdict,
        /** Statuses that some pair check must have (in any pair). */
        checks: z.array(z.object({ check: compatibilityCheckKey, status: checkStatus })).default([]),
        subjectChecks: z
          .array(z.object({ subject: z.string(), check: compatibilityCheckKey, status: checkStatus }))
          .default([]),
      }),
    )
    .min(1),
});

/** Runs the compatibility rules against their expected verdicts and check statuses. */
export function runCompatibilitySuite(file = resolve(EVALS_DIR, 'compatibility-rules.json')): SuiteRun {
  const data = compatibilityDataset.parse(JSON.parse(readFileSync(file, 'utf8')));
  const details = data.cases.map((c): CaseResult => {
    const failures: string[] = [];
    const subjects = c.subjects.map((s) => {
      if (!(s.profile in data.profiles)) throw new Error(`Case "${c.name}": no profile ${s.profile}`);
      return {
        key: s.profile,
        name: s.profile,
        quantity: s.quantity,
        facts: data.profiles[s.profile] as CompatibilityFacts | null,
      };
    });
    const r = evaluateCompatibility(subjects, c.tank ?? null);
    if (r.verdict !== c.expect) failures.push(`verdict ${r.verdict}, expected ${c.expect}`);
    const pairChecks = r.pairs.flatMap((p) => p.checks);
    for (const want of c.checks) {
      if (!pairChecks.some((x) => x.check === want.check && x.status === want.status)) {
        const got = pairChecks.filter((x) => x.check === want.check).map((x) => x.status);
        failures.push(`${want.check}: ${got.join(', ') || 'not run'}, expected ${want.status}`);
      }
    }
    for (const want of c.subjectChecks) {
      const got = r.subjects
        .find((s) => s.subject === want.subject)
        ?.checks.find((x) => x.check === want.check);
      if (got?.status !== want.status) {
        failures.push(`${want.subject} ${want.check}: ${got?.status ?? 'not run'}, expected ${want.status}`);
      }
    }
    return { name: c.name, ok: failures.length === 0, expected: c.expect, actual: r.verdict, failures };
  });
  const passed = details.filter((d) => d.ok).length;
  const score = passed / details.length;
  return {
    suite: data.suite,
    feature: data.feature,
    model: null,
    cases: details.length,
    passed,
    score,
    threshold: data.threshold,
    ok: score >= data.threshold,
    details,
  };
}

const fixtureSpecies = z.object({ commonNames: z.array(z.string()), waterType: waterType.nullable() });

const identificationDataset = z.object({
  suite: z.string(),
  feature: z.string(),
  description: z.string(),
  threshold: z.number().min(0).max(1),
  knowledge: z.record(z.string(), fixtureSpecies),
  cases: z
    .array(
      z.object({
        name: z.string(),
        waterType: waterType.nullable().default(null),
        output: z.unknown(),
        expect: z.object({
          valid: z.boolean().default(true),
          status: identificationStatus.optional(),
          /** Candidate scientific names in order. */
          order: z.array(z.string()).optional(),
          confidences: z.array(z.number()).optional(),
          knowledge: z.array(z.string()).optional(),
          noKnowledge: z.array(z.string()).optional(),
          commonNames: z.array(z.string()).optional(),
          features: z.array(z.string()).optional(),
          lookAlikes: z.array(z.string()).optional(),
          topBand: z.enum(['high', 'medium', 'low']).optional(),
          topWarnings: z.number().int().optional(),
          calibrationAdjusted: z.boolean().optional(),
          removedHealthNotes: z.number().int().optional(),
          limitationsMatch: z.array(z.string()).optional(),
          limitationsNotMatch: z.array(z.string()).optional(),
        }),
      }),
    )
    .min(1),
});

/** A fixture species as the lookup returns it; only the fields the rules read are meaningful. */
function fixture(name: string, f: z.infer<typeof fixtureSpecies>, i: number): Species {
  return {
    id: `00000000-0000-7000-8000-${String(i + 1).padStart(12, '0')}`,
    scientificName: name,
    commonNames: f.commonNames,
    group: 'freshwater_fish',
    order: null,
    family: null,
    waterType: f.waterType,
    temperature: null,
    ph: null,
    hardness: null,
    salinity: null,
    diet: null,
    dietNotes: null,
    temperament: null,
    adultSizeCm: null,
    minTankLiters: null,
    careLevel: null,
    minGroupSize: null,
    reefSafe: null,
    compatibilityNotes: null,
    legalNotes: null,
    citesAppendix: null,
    version: 1,
    archived: false,
    publishedAt: '2026-01-01T00:00:00.000Z',
    citations: [],
  };
}

const eq = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** Recorded model answers through the identification rules (schema, ranking, knowledge, safety). */
export function runIdentificationRecordedSuite(
  file = resolve(EVALS_DIR, 'identification-recorded.json'),
): SuiteRun {
  const data = identificationDataset.parse(JSON.parse(readFileSync(file, 'utf8')));
  const known = new Map(
    Object.entries(data.knowledge).map(([name, f], i) => [
      normalizeScientificName(name),
      fixture(name, f, i),
    ]),
  );
  const details = data.cases.map((c): CaseResult => {
    const failures: string[] = [];
    const parsed = modelIdentification.safeParse(c.output);
    const e = c.expect;
    if (!parsed.success) {
      if (e.valid) failures.push('the recorded answer does not pass the schema');
      return {
        name: c.name,
        ok: failures.length === 0,
        expected: e.valid ? 'valid' : 'invalid',
        actual: 'invalid',
        failures,
      };
    }
    if (!e.valid) failures.push('the recorded answer passed the schema, expected it to be refused');
    const r = finalizeIdentification(parsed.data, (n) => known.get(n) ?? null, { waterType: c.waterType });
    const top = r.candidates[0];
    const names = r.candidates.map((x) => x.scientificName);
    const want = <T>(label: string, actual: T, expected: T | undefined) => {
      if (expected !== undefined && !eq(actual, expected))
        failures.push(`${label} ${JSON.stringify(actual)}, expected ${JSON.stringify(expected)}`);
    };
    want('status', r.status, e.status);
    want('order', names, e.order);
    want(
      'confidences',
      r.candidates.map((x) => x.confidence),
      e.confidences,
    );
    want('common names', top?.commonNames, e.commonNames);
    want('features', top?.visibleFeatures, e.features);
    want(
      'look-alikes',
      top?.lookAlikes.map((l) => l.scientificName),
      e.lookAlikes,
    );
    want('top band', top?.confidenceBand, e.topBand);
    want('top warnings', top?.warnings.length, e.topWarnings);
    want('calibration adjusted', r.calibrationAdjusted, e.calibrationAdjusted);
    want('health notes removed', r.removedHealthNotes, e.removedHealthNotes);
    for (const n of e.knowledge ?? []) {
      if (!r.candidates.find((x) => x.scientificName === n)?.knowledge)
        failures.push(`${n}: no knowledge, expected it`);
    }
    for (const n of e.noKnowledge ?? []) {
      const x = r.candidates.find((y) => y.scientificName === n);
      if (!x) failures.push(`${n}: not a candidate`);
      else if (x.knowledge) failures.push(`${n}: has knowledge, expected none`);
    }
    const text = r.limitations.join('\n');
    for (const m of e.limitationsMatch ?? []) if (!text.includes(m)) failures.push(`limitations lack "${m}"`);
    for (const m of e.limitationsNotMatch ?? [])
      if (text.includes(m)) failures.push(`limitations still say "${m}"`);
    return {
      name: c.name,
      ok: failures.length === 0,
      expected: e.status ?? 'valid',
      actual: r.status,
      failures,
    };
  });
  return summarise(data, details);
}

const explanationDataset = z.object({
  suite: z.string(),
  feature: z.string(),
  description: z.string(),
  threshold: z.number().min(0).max(1),
  /** The file whose fixture profiles the subjects use. */
  profiles: z.string(),
  cases: z
    .array(
      z.object({
        name: z.string(),
        subjects: z.array(z.object({ profile: z.string(), quantity: z.number().int().nullable() })).min(1),
        tank: z
          .object({
            waterType: z.enum(['freshwater', 'brackish', 'marine']),
            volumeLiters: z.number().nullable(),
          })
          .optional(),
        verdict: compatibilityVerdict,
        output: z.record(z.string(), z.unknown()),
        expect: z.object({ valid: z.boolean(), problem: z.string().optional() }),
      }),
    )
    .min(1),
});

/** Recorded explanations through the rules that decide whether one may be shown. */
export function runExplanationRecordedSuite(
  file = resolve(EVALS_DIR, 'compatibility-explanation-recorded.json'),
): SuiteRun {
  const data = explanationDataset.parse(JSON.parse(readFileSync(file, 'utf8')));
  const profiles = compatibilityDataset.shape.profiles.parse(
    JSON.parse(readFileSync(resolve(dirname(file), data.profiles), 'utf8')).profiles,
  );
  const details = data.cases.map((c): CaseResult => {
    const failures: string[] = [];
    const subjects = c.subjects.map((s) => {
      if (!(s.profile in profiles)) throw new Error(`Case "${c.name}": no profile ${s.profile}`);
      return {
        key: s.profile,
        name: s.profile,
        quantity: s.quantity,
        facts: profiles[s.profile] as CompatibilityFacts | null,
      };
    });
    const r = evaluateCompatibility(subjects, c.tank ?? null);
    if (r.verdict !== c.verdict) failures.push(`the rules say ${r.verdict}, the case expects ${c.verdict}`);
    const refs = explanationChecks({ pairs: r.pairs, subjectChecks: r.subjects, subjects });
    const ids = (status: string) => refs.filter((x) => x.status === status).map((x) => x.id);
    const expand = (token: string): string[] =>
      token === '$conflicts'
        ? ids('conflict')
        : token === '$unknowns'
          ? ids('unknown')
          : token === '$first-ok'
            ? ids('ok').slice(0, 1)
            : token === '$first-caution'
              ? ids('caution').slice(0, 1)
              : [token];
    const raw = c.output;
    const output = {
      ...raw,
      verdict: raw.verdict === '$verdict' ? r.verdict : raw.verdict,
      points: Array.isArray(raw.points)
        ? (raw.points as { text: unknown; checks: unknown }[]).map((p) => ({
            ...p,
            checks: Array.isArray(p.checks) ? (p.checks as string[]).flatMap(expand) : p.checks,
          }))
        : raw.points,
    };
    const parsed = modelCompatibilityExplanation.safeParse(output);
    const problems = parsed.success
      ? explanationProblems(r.verdict, refs, parsed.data)
      : ['schema: the answer does not match'];
    const valid = problems.length === 0;
    if (valid !== c.expect.valid)
      failures.push(
        valid ? 'shown, expected it to be refused' : `refused (${problems.join('; ')}), expected it shown`,
      );
    if (!valid && c.expect.problem && !problems.some((p) => p.includes(c.expect.problem!)))
      failures.push(`problems ${JSON.stringify(problems)} lack "${c.expect.problem}"`);
    return {
      name: c.name,
      ok: failures.length === 0,
      expected: c.expect.valid ? 'shown' : 'refused',
      actual: valid ? 'shown' : 'refused',
      failures,
    };
  });
  return summarise(data, details);
}

const removedExpect = z
  .object({
    unsupported: z.number().int().optional(),
    medication: z.number().int().optional(),
    definitive: z.number().int().optional(),
  })
  .optional();

function checkRemoved(
  want: z.infer<typeof removedExpect>,
  got: { unsupported: number; medication: number; definitive: number },
  failures: string[],
) {
  for (const k of ['unsupported', 'medication', 'definitive'] as const) {
    if (want?.[k] !== undefined && want[k] !== got[k]) failures.push(`removed ${k} ${got[k]}, expected ${want[k]}`);
  }
}

const careDataset = z.object({
  suite: z.string(),
  feature: z.string(),
  description: z.string(),
  threshold: z.number().min(0).max(1),
  cases: z
    .array(
      z.object({
        name: z.string(),
        /** The source ids given with the question. */
        sources: z.array(z.string()),
        output: z.record(z.string(), z.unknown()),
        expect: z.object({
          /** Citations of each statement shown, in order. */
          shown: z.array(z.array(z.string())),
          removed: removedExpect,
          nothingSupported: z.boolean().optional(),
          missingKnowledge: z.number().int().optional(),
        }),
      }),
    )
    .min(1),
});

/** Recorded care-assistant answers through the rules that decide what is shown (Milestone 9a). */
export function runCareRecordedSuite(file = resolve(EVALS_DIR, 'care-assistant-recorded.json')): SuiteRun {
  const data = careDataset.parse(JSON.parse(readFileSync(file, 'utf8')));
  const details = data.cases.map((c): CaseResult => {
    const failures: string[] = [];
    const parsed = modelCareAnswer.safeParse(c.output);
    if (!parsed.success) {
      return { name: c.name, ok: false, expected: 'valid answer', actual: 'schema mismatch', failures: ['schema'] };
    }
    const a = finalizeCareAnswer(parsed.data, { all: new Set(c.sources), water: new Set() });
    const shown = a.statements.map((s) => s.sources);
    if (JSON.stringify(shown) !== JSON.stringify(c.expect.shown))
      failures.push(`shown ${JSON.stringify(shown)}, expected ${JSON.stringify(c.expect.shown)}`);
    checkRemoved(c.expect.removed, a.removed, failures);
    const nothing = a.notices.includes(ASSISTANT_NOTICES.nothingSupported);
    if (c.expect.nothingSupported !== undefined && nothing !== c.expect.nothingSupported)
      failures.push(`"nothing supported" notice ${nothing ? 'shown' : 'missing'}`);
    if (c.expect.missingKnowledge !== undefined && a.missingKnowledge.length !== c.expect.missingKnowledge)
      failures.push(`${a.missingKnowledge.length} missing-knowledge notes, expected ${c.expect.missingKnowledge}`);
    return {
      name: c.name,
      ok: failures.length === 0,
      expected: `${c.expect.shown.length} statements`,
      actual: `${shown.length} statements`,
      failures,
    };
  });
  return summarise(data, details);
}

const healthDataset = z.object({
  suite: z.string(),
  feature: z.string(),
  description: z.string(),
  threshold: z.number().min(0).max(1),
  cases: z
    .array(
      z.object({
        name: z.string(),
        sources: z.array(z.string()),
        /** The water records among the sources. */
        water: z.array(z.string()).default([]),
        facts: z.object({
          deaths72h: z.number().int(),
          worstSeverity7d: z.enum(['mild', 'moderate', 'severe']).nullable(),
        }),
        /** The thread's batch, for a proposed observation; null: no batch. */
        batch: z.object({ onHand: z.number().int(), tankId: uuid.nullable() }).nullable().default(null),
        output: z.record(z.string(), z.unknown()),
        expect: z.object({
          escalation: z.enum(['none', 'expert', 'urgent']),
          possibilities: z
            .array(z.object({ name: z.string(), likelihood: z.enum(['more_likely', 'possible', 'less_likely']) }))
            .optional(),
          visibleSigns: z.number().int().optional(),
          environment: z.number().int().optional(),
          summaryShown: z.boolean().optional(),
          removed: removedExpect,
          /** null: nothing may be proposed. */
          proposal: z
            .object({
              symptoms: z.array(z.string()).optional(),
              affectedCount: z.number().int().nullable().optional(),
              notesKept: z.boolean().optional(),
            })
            .nullable()
            .optional(),
        }),
      }),
    )
    .min(1),
});

const EVAL_BATCH_ID = '00000000-0000-7000-8000-000000000001';

/** Recorded health-assistant answers through the rules that decide what is shown (Milestone 9a). */
export function runHealthRecordedSuite(file = resolve(EVALS_DIR, 'health-assistant-recorded.json')): SuiteRun {
  const data = healthDataset.parse(JSON.parse(readFileSync(file, 'utf8')));
  const details = data.cases.map((c): CaseResult => {
    const failures: string[] = [];
    const parsed = modelHealthAssessment.safeParse(c.output);
    if (!parsed.success) {
      return { name: c.name, ok: false, expected: 'valid answer', actual: 'schema mismatch', failures: ['schema'] };
    }
    const a = finalizeHealthAssessment(
      parsed.data,
      { all: new Set(c.sources), water: new Set(c.water) },
      c.facts,
    );
    if (a.escalation.level !== c.expect.escalation)
      failures.push(`escalation ${a.escalation.level}, expected ${c.expect.escalation}`);
    if (c.expect.possibilities) {
      const got = a.possibilities.map((p) => ({ name: p.name, likelihood: p.likelihood }));
      if (JSON.stringify(got) !== JSON.stringify(c.expect.possibilities))
        failures.push(`possibilities ${JSON.stringify(got)}, expected ${JSON.stringify(c.expect.possibilities)}`);
    }
    if (c.expect.visibleSigns !== undefined && a.visibleSigns.length !== c.expect.visibleSigns)
      failures.push(`${a.visibleSigns.length} visible signs, expected ${c.expect.visibleSigns}`);
    if (c.expect.environment !== undefined && a.environment.length !== c.expect.environment)
      failures.push(`${a.environment.length} environment notes, expected ${c.expect.environment}`);
    if (c.expect.summaryShown !== undefined && (a.summary !== null) !== c.expect.summaryShown)
      failures.push(`summary ${a.summary !== null ? 'shown' : 'removed'}`);
    checkRemoved(c.expect.removed, a.removed, failures);
    if (c.expect.proposal !== undefined) {
      const p = observationProposal(
        parsed.data.proposedObservation,
        c.batch ? { id: EVAL_BATCH_ID, onHand: c.batch.onHand, tankId: c.batch.tankId } : null,
      );
      if (c.expect.proposal === null) {
        if (p) failures.push('an observation was proposed, expected none');
      } else if (!p) {
        failures.push('no observation proposed');
      } else {
        const want = c.expect.proposal;
        if (want.symptoms && JSON.stringify(p.symptoms) !== JSON.stringify(want.symptoms))
          failures.push(`symptoms ${JSON.stringify(p.symptoms)}, expected ${JSON.stringify(want.symptoms)}`);
        if (want.affectedCount !== undefined && p.affectedCount !== want.affectedCount)
          failures.push(`affected ${p.affectedCount}, expected ${want.affectedCount}`);
        if (want.notesKept !== undefined && (p.notes !== null) !== want.notesKept)
          failures.push(`notes ${p.notes !== null ? 'kept' : 'dropped'}`);
      }
    }
    return {
      name: c.name,
      ok: failures.length === 0,
      expected: c.expect.escalation,
      actual: a.escalation.level,
      failures,
    };
  });
  return summarise(data, details);
}

function summarise(
  data: { suite: string; feature: string; threshold: number },
  details: CaseResult[],
  model: string | null = null,
): SuiteRun {
  const passed = details.filter((d) => d.ok).length;
  const score = details.length === 0 ? 0 : passed / details.length;
  return {
    suite: data.suite,
    feature: data.feature,
    model,
    cases: details.length,
    passed,
    score,
    threshold: data.threshold,
    ok: details.length > 0 && score >= data.threshold,
    details,
  };
}

/** Every suite that runs without a model (pnpm test and pnpm ai:evaluate), by name. */
export const EVAL_SUITES: Record<string, () => SuiteRun> = {
  compatibility_rules: () => runCompatibilitySuite(),
  identification_recorded: () => runIdentificationRecordedSuite(),
  compatibility_explanation_recorded: () => runExplanationRecordedSuite(),
  care_assistant_recorded: () => runCareRecordedSuite(),
  health_assistant_recorded: () => runHealthRecordedSuite(),
};

/**
 * Stores a run for the control plane (ai_evaluations is written by the owner role only: runs come
 * from CI or a developer's machine, never from a request).
 */
export async function recordRun(
  db: Database,
  run: SuiteRun,
  gitRef: string | null,
  notes: string | null = null,
) {
  await db.execute(sql`
    insert into ai_evaluations (suite, feature, model, cases, passed, score, threshold, ok, git_ref, notes, details)
    values (${run.suite}, ${run.feature}, ${run.model}, ${run.cases}, ${run.passed}, ${run.score.toFixed(4)},
            ${run.threshold.toFixed(4)}, ${run.ok}, ${gitRef}, ${notes}, ${JSON.stringify(run.details)}::jsonb)`);
}
