import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { EVAL_SUITES, EVALS_DIR, recordRun, runCompatibilitySuite } from '../src/ai/evals.js';
import { type Harness, platformStaff, type SignedIn, startHarness } from './helpers.js';

let h: Harness;
let admin: SignedIn;

beforeAll(async () => {
  h = await startHarness();
  admin = await platformStaff(h, 'platform_admin');
});
afterAll(async () => {
  await h.close();
});

describe('AI evaluation suites', () => {
  it.each(Object.keys(EVAL_SUITES))('%s meets its threshold', (name) => {
    const run = EVAL_SUITES[name]!();
    const failed = run.details.filter((d) => !d.ok).map((d) => `${d.name}: ${d.failures.join('; ')}`);
    expect(failed).toEqual([]);
    expect(run.ok).toBe(true);
  });

  it('fails a case whose expectation the rules do not meet', () => {
    const data = JSON.parse(readFileSync(resolve(EVALS_DIR, 'compatibility-rules.json'), 'utf8'));
    data.cases = [{ ...data.cases[1], expect: 'compatible' }];
    const file = join(mkdtempSync(join(tmpdir(), 'abos-eval-')), 'suite.json');
    writeFileSync(file, JSON.stringify(data));
    const run = runCompatibilitySuite(file);
    expect(run).toMatchObject({ cases: 1, passed: 0, score: 0, ok: false });
    expect(run.details[0]!.failures[0]).toMatch(/verdict not_recommended, expected compatible/);
  });

  it('records a run for the control plane', async () => {
    const run = runCompatibilitySuite();
    await recordRun(h.owner.db, run, 'abc1234', 'test run');
    const res = await h.http().get('/api/v1/platform/ai/evaluations').set(admin.auth).expect(200);
    expect(res.body.items[0]).toMatchObject({
      suite: 'compatibility_rules',
      feature: 'compatibility',
      model: null,
      cases: run.cases,
      passed: run.cases,
      score: 1,
      threshold: 1,
      ok: true,
      gitRef: 'abc1234',
      notes: 'test run',
    });
  });
});
