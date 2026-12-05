import { execFileSync } from 'node:child_process';
import { gatewayFromEnv, isModelId, MODEL_PRICES } from '@abos/ai-sdk';
import { createDatabase } from '@abos/database';
import { EVAL_SUITES, recordRun, type SuiteRun } from '../ai/evals.js';
import { DEFAULT_LANGUAGE_MODEL } from '../ai/runner.js';
import { runIdentificationLive } from '../livestock/identification-eval.js';

/**
 * pnpm ai:evaluate [suite…] [--record] [--live]
 *
 * Runs the AI evaluation suites and exits 1 when any scores below its threshold. With --record,
 * each run is stored (DATABASE_OWNER_URL) for the control plane's AI page. The suites that need no
 * model always run; --live also runs the live identification suite against the real model
 * (ANTHROPIC_API_KEY; EVAL_MODEL chooses the model, default claude-opus-5-5). Live runs cost money.
 */
const LIVE_SUITES = ['identification_live'];
const args = process.argv.slice(2);
const record = args.includes('--record');
const live = args.includes('--live');
const names = args.filter((a) => !a.startsWith('--'));
for (const n of names) {
  if (!(n in EVAL_SUITES) && !LIVE_SUITES.includes(n)) {
    console.error(`Unknown suite ${n}. Suites: ${[...Object.keys(EVAL_SUITES), ...LIVE_SUITES].join(', ')}`);
    process.exit(2);
  }
  if (LIVE_SUITES.includes(n) && !live) {
    console.error(`${n} calls the model and costs money: add --live to run it.`);
    process.exit(2);
  }
}

const selected = names.length > 0 ? names : [...Object.keys(EVAL_SUITES), ...(live ? LIVE_SUITES : [])];
const runs: (SuiteRun & { notes?: string })[] = [];
for (const n of selected) {
  if (n in EVAL_SUITES) {
    runs.push(EVAL_SUITES[n]!());
    continue;
  }
  const gateway = gatewayFromEnv(process.env);
  if (!gateway.language) {
    console.error(`SKIP  ${n}: no language model provider (set ANTHROPIC_API_KEY).`);
    continue;
  }
  const model = process.env.EVAL_MODEL || DEFAULT_LANGUAGE_MODEL;
  if (!isModelId(model) || MODEL_PRICES[model].kind !== 'language' || !MODEL_PRICES[model].vision) {
    console.error(`EVAL_MODEL ${model} is not a priced vision model.`);
    process.exit(2);
  }
  const run = await runIdentificationLive(gateway, model);
  if (!run) {
    console.log(`SKIP  ${n}: no cases yet (add labelled photos; see evals/photos/README.md).`);
    continue;
  }
  runs.push(run);
}

for (const r of runs) {
  console.log(
    `${r.ok ? 'PASS' : 'FAIL'}  ${r.suite}${r.model ? ` (${r.model})` : ''}  ${r.passed}/${r.cases}  score ${r.score.toFixed(3)} (threshold ${r.threshold})`,
  );
  if (r.notes) console.log(`      ${r.notes}`);
  for (const d of r.details.filter((x) => !x.ok)) console.log(`      ✗ ${d.name}: ${d.failures.join('; ')}`);
}

if (record && runs.length > 0) {
  const url = process.env.DATABASE_OWNER_URL;
  if (!url) {
    console.error('--record needs DATABASE_OWNER_URL.');
    process.exit(2);
  }
  let gitRef: string | null = null;
  try {
    gitRef = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { encoding: 'utf8' }).trim();
  } catch {
    gitRef = null;
  }
  const { db, close } = createDatabase(url, { max: 1 });
  for (const r of runs) await recordRun(db, r, gitRef, r.notes ?? null);
  await close();
  console.log(`Recorded ${runs.length} run(s).`);
}

process.exit(runs.every((r) => r.ok) ? 0 : 1);
