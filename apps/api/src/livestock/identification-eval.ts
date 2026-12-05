import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AiError, type ModelGateway } from '@abos/ai-sdk';
import { finalizeIdentification, normalizeScientificName, waterType } from '@abos/contracts';
import { z } from 'zod';
import { encodePhotoBytes } from '../common/photos.js';
import { identificationRequest } from './identification.js';

const EVALS_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '../../../../evals');

const liveDataset = z.object({
  suite: z.string(),
  feature: z.string(),
  description: z.string(),
  threshold: z.number().min(0).max(1),
  minCases: z.number().int().min(1),
  cases: z.array(
    z.object({
      name: z.string(),
      photos: z.array(z.string()).min(1).max(4),
      acceptable: z.array(z.string()).min(1),
      origin: z.string().nullable().default(null),
      waterType: waterType.nullable().default(null),
      source: z.string().min(1),
      licence: z.string().min(1),
      lookAlikes: z.boolean().default(false),
    }),
  ),
});

export interface LiveCase {
  name: string;
  ok: boolean;
  expected: string;
  actual: string;
  failures: string[];
}

export interface LiveRun {
  suite: string;
  feature: string;
  model: string;
  cases: number;
  passed: number;
  score: number;
  threshold: number;
  ok: boolean;
  details: LiveCase[];
  /** Top-1 and top-3 accuracy, confident errors, Brier score of the top candidate, cost. */
  notes: string;
}

/**
 * The live identification suite (ai-and-safety §5; ADR-033): labelled photos from evals/photos/
 * through the same request and rules as POST /species/identify, against the real model. A case
 * passes when an acceptable name is in the top three and the answer is not confidently wrong
 * (status "likely" with a wrong top candidate). Not part of pnpm test: it costs money and needs
 * ANTHROPIC_API_KEY. Returns null when the dataset has no cases yet.
 */
export async function runIdentificationLive(
  gateway: ModelGateway,
  model: string,
  file = resolve(EVALS_DIR, 'identification-live.json'),
): Promise<LiveRun | null> {
  const data = liveDataset.parse(JSON.parse(readFileSync(file, 'utf8')));
  if (data.cases.length === 0) return null;
  const details: LiveCase[] = [];
  let top1 = 0;
  let top3 = 0;
  let confidentWrong = 0;
  let brier = 0;
  let costMicros = 0;
  for (const c of data.cases) {
    const accept = new Set(c.acceptable.map(normalizeScientificName));
    const images = [];
    for (const p of c.photos) {
      const encoded = await encodePhotoBytes(readFileSync(resolve(dirname(file), p)));
      images.push({ type: 'image' as const, mediaType: 'image/jpeg' as const, data: encoded.data });
    }
    try {
      const res = await gateway.generate(
        identificationRequest(
          model,
          null,
          { photos: images.length, origin: c.origin, waterType: c.waterType, tankName: null, notes: null },
          images,
        ),
      );
      costMicros += res.usage.costMicros;
      const r = finalizeIdentification(res.output, () => null, { waterType: c.waterType });
      const names = r.candidates.map((x) => normalizeScientificName(x.scientificName));
      const rank = names.findIndex((n) => accept.has(n));
      const topRight = rank === 0;
      if (topRight) top1 += 1;
      if (rank >= 0 && rank < 3) top3 += 1;
      const topConfidence = r.candidates[0]?.confidence ?? 0;
      brier += (topConfidence - (topRight ? 1 : 0)) ** 2;
      const failures: string[] = [];
      if (rank < 0 || rank > 2) failures.push('no acceptable species in the top three');
      if (r.status === 'likely' && !topRight) {
        confidentWrong += 1;
        failures.push(`confidently wrong: ${r.candidates[0]!.scientificName} at ${topConfidence}`);
      }
      details.push({
        name: c.lookAlikes ? `${c.name} (look-alikes)` : c.name,
        ok: failures.length === 0,
        expected: c.acceptable.join(' | '),
        actual: r.candidates.map((x) => `${x.scientificName} ${x.confidence}`).join(', ') || r.status,
        failures,
      });
    } catch (e) {
      if (!(e instanceof AiError)) throw e;
      costMicros += e.usage?.costMicros ?? 0;
      details.push({
        name: c.name,
        ok: false,
        expected: c.acceptable.join(' | '),
        actual: e.code,
        failures: [e.message],
      });
    }
  }
  const n = data.cases.length;
  const passed = details.filter((d) => d.ok).length;
  const score = passed / n;
  const notes = [
    `top-1 ${(top1 / n).toFixed(3)}`,
    `top-3 ${(top3 / n).toFixed(3)}`,
    `confidently wrong ${confidentWrong}`,
    `Brier (top) ${(brier / n).toFixed(3)}`,
    `cost US$${(costMicros / 1_000_000).toFixed(2)}`,
    n < data.minCases ? `only ${n} cases (fewer than ${data.minCases}): too few to judge the model` : null,
  ]
    .filter(Boolean)
    .join('; ');
  return {
    suite: data.suite,
    feature: data.feature,
    model,
    cases: n,
    passed,
    score,
    threshold: data.threshold,
    ok: score >= data.threshold && n >= data.minCases,
    details,
    notes,
  };
}
