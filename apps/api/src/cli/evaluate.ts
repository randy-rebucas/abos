import { execFileSync } from 'node:child_process';
import { createDatabase } from '@abos/database';
import { EVAL_SUITES, recordRun, type SuiteRun } from '../ai/evals.js';

/**
 * pnpm ai:evaluate [suite…] [--record]
 *
 * Runs the AI evaluation suites and exits 1 when any scores below its threshold. With --record,
 * each run is stored (DATABASE_OWNER_URL) for the control plane's AI page.
 */
const args = process.argv.slice(2);
const record = args.includes('--record');
const names = args.filter((a) => !a.startsWith('--'));
for (const n of names) {
  if (!(n in EVAL_SUITES)) {
    console.error(`Unknown suite ${n}. Suites: ${Object.keys(EVAL_SUITES).join(', ')}`);
    process.exit(2);
  }
}

const runs: SuiteRun[] = (names.length > 0 ? names : Object.keys(EVAL_SUITES)).map((n) => EVAL_SUITES[n]!());
for (const r of runs) {
  console.log(
    `${r.ok ? 'PASS' : 'FAIL'}  ${r.suite}  ${r.passed}/${r.cases}  score ${r.score.toFixed(3)} (threshold ${r.threshold})`,
  );
  for (const d of r.details.filter((x) => !x.ok)) console.log(`      ✗ ${d.name}: ${d.failures.join('; ')}`);
}

if (record) {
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
  for (const r of runs) await recordRun(db, r, gitRef);
  await close();
  console.log(`Recorded ${runs.length} run(s).`);
}

process.exit(runs.every((r) => r.ok) ? 0 : 1);
