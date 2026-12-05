import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ModelGateway } from '@abos/ai-sdk';
import sharp from 'sharp';
import {
  EVAL_SUITES,
  EVALS_DIR,
  recordRun,
  runCompatibilitySuite,
  runExplanationRecordedSuite,
  runIdentificationRecordedSuite,
} from '../src/ai/evals.js';
import { runIdentificationLive } from '../src/livestock/identification-eval.js';
import { FakeLanguage } from './fake-ai.js';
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

  function mutated(file: string, change: (data: { cases: Record<string, unknown>[] }) => void) {
    const data = JSON.parse(readFileSync(resolve(EVALS_DIR, file), 'utf8'));
    change(data);
    const dir = mkdtempSync(join(tmpdir(), 'abos-eval-'));
    writeFileSync(
      join(dir, 'compatibility-rules.json'),
      readFileSync(resolve(EVALS_DIR, 'compatibility-rules.json')),
    );
    const out = join(dir, file);
    writeFileSync(out, JSON.stringify(data));
    return out;
  }

  it('fails identification and explanation cases whose expectations the rules do not meet', () => {
    const id = runIdentificationRecordedSuite(
      mutated('identification-recorded.json', (d) => {
        d.cases = [{ ...d.cases[0], expect: { status: 'uncertain' } }];
      }),
    );
    expect(id).toMatchObject({ cases: 1, passed: 0, ok: false });
    expect(id.details[0]!.failures[0]).toMatch(/status "likely", expected "uncertain"/);
    const ex = runExplanationRecordedSuite(
      mutated('compatibility-explanation-recorded.json', (d) => {
        d.cases = [{ ...d.cases[1], expect: { valid: true } }];
      }),
    );
    expect(ex).toMatchObject({ cases: 1, passed: 0, ok: false });
    expect(ex.details[0]!.failures[0]).toMatch(/refused \(verdict conditionally_compatible does not match/);
  });

  it('runs the live identification suite through the same request and rules, scoring top three and confident errors', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'abos-live-'));
    const photo = await sharp({ create: { width: 640, height: 480, channels: 3, background: '#2050a0' } })
      .jpeg()
      .toBuffer();
    writeFileSync(join(dir, 'a.jpg'), photo);
    const kase = (name: string, acceptable: string) => ({
      name,
      photos: ['a.jpg'],
      acceptable: [acceptable],
      source: 'generated in the test',
      licence: 'test fixture',
    });
    const file = join(dir, 'live.json');
    writeFileSync(
      file,
      JSON.stringify({
        suite: 'identification_live',
        feature: 'identification',
        description: 'test',
        threshold: 0.5,
        minCases: 3,
        cases: [
          kase('right first', 'Fixturus primus'),
          kase('right second', 'Fixturus secundus'),
          kase('confidently wrong', 'Fixturus tertius'),
        ],
      }),
    );
    const fake = new FakeLanguage();
    const c = (scientificName: string, confidence: number) => ({
      scientificName,
      commonNames: [],
      confidence,
      visibleFeatures: [],
      lookAlikes: [],
    });
    const a = (cands: unknown[]) => ({
      subject: 'fish',
      imageQuality: 'good',
      candidates: cands,
      limitations: [],
    });
    fake.next(
      a([c('Fixturus primus', 0.6), c('Fixturus secundus', 0.3)]),
      a([c('Fixturus primus', 0.5), c('Fixturus secundus', 0.4)]),
      a([c('Fixturus primus', 0.95)]),
    );
    const run = await runIdentificationLive(new ModelGateway({ language: fake }), 'claude-opus-5-5', file);
    expect(run).toMatchObject({ cases: 3, passed: 2, ok: true, model: 'claude-opus-5-5' });
    expect(run!.notes).toMatch(/top-1 0\.333; top-3 0\.667; confidently wrong 1/);
    expect(run!.details[2]!.failures.join('; ')).toMatch(
      /top three; confidently wrong: Fixturus primus at 0\.95/,
    );
    expect(fake.calls).toHaveLength(3);
    expect(fake.calls[0]!.content.filter((x) => x.type === 'image')).toHaveLength(1);

    // With no cases it does not run at all.
    writeFileSync(
      file,
      JSON.stringify({ suite: 's', feature: 'f', description: 'd', threshold: 1, minCases: 1, cases: [] }),
    );
    expect(
      await runIdentificationLive(new ModelGateway({ language: fake }), 'claude-opus-5-5', file),
    ).toBeNull();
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
