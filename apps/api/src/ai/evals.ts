import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  checkStatus,
  compatibilityCheckKey,
  compatibilityVerdict,
  type CompatibilityFacts,
  evaluateCompatibility,
} from '@abos/contracts';
import type { Database } from '@abos/database';
import { sql } from 'drizzle-orm';
import { z } from 'zod';

/**
 * The evaluation runner (ai-and-safety §5; ADR-032). Each suite is a labelled dataset in the repo's
 * evals/ folder with a pass threshold; `pnpm ai:evaluate` runs every suite and fails below it, and
 * `--record` stores the run for the control plane's AI page. Milestone 8a has the rule-based
 * compatibility suite; 8b adds suites for features that call a model.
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

/** Every suite, by name. */
export const EVAL_SUITES: Record<string, () => SuiteRun> = {
  compatibility_rules: () => runCompatibilitySuite(),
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
