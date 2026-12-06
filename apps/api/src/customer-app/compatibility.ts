import { Body, Controller, HttpCode, Inject, Injectable, Param, Post, Req } from '@nestjs/common';
import {
  type AquariumCompatibility,
  type AquariumCompatibilityExplanation,
  aquariumCompatibilityExplainRequest,
  aquariumCompatibilityRequest,
  COMPATIBILITY_RULES,
  type CompatibilitySubject,
  compatibilityFacts,
  evaluateCompatibility,
  type ExplanationCheckRef,
  explanationChecks,
  type Species,
  usedCitations,
  uuid,
} from '@abos/contracts';
import type { Tx } from '@abos/database';
import { sql } from 'drizzle-orm';
import type { z } from 'zod';
import { AppError } from '../common/errors.js';
import type { AppRequest } from '../common/request.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { publishedSpecies } from '../knowledge/species.js';
import {
  EXPLAIN_PROMPT_VERSION,
  explanationView,
  wordExplanation,
  type WordedExplanation,
} from '../livestock/compatibility.js';
import { CustomerAiRunner } from './ai-runner.js';
import { type CustomerCtx, customerAudit, CustomerScope } from './common.js';

type View = AquariumCompatibility['subjects'][number];

/**
 * Compatibility for a keeper's aquarium (spec §11 C; Milestone 10b): the shared rule engine on
 * published species facts, the aquarium's water type and volume, what lives in it and what the
 * keeper is thinking of adding. The rules are free and need no shop; a worded explanation uses a
 * linked shop's AI credits. Inhabitants without a published species are listed as not checked.
 */
export async function aquariumCompatibilityIn(
  tx: Tx,
  ctx: CustomerCtx,
  aquariumId: string,
  add: { speciesId: string; quantity: number | null }[],
): Promise<AquariumCompatibility> {
  const a = (
    await tx.execute<{
      id: string;
      name: string;
      water_type: 'freshwater' | 'brackish' | 'marine';
      volume_liters: string | null;
    }>(sql`
      select id, name, water_type, volume_liters from customer_aquariums
      where id = ${aquariumId}::uuid and owner_user_id = ${ctx.userId}::uuid`)
  )[0];
  if (!a) throw new AppError('not_found', 'Aquarium not found.');
  const living = await tx.execute<{ id: string; name: string; species_id: string | null; count: number }>(sql`
    select id, name, species_id, count from customer_aquarium_inhabitants
    where aquarium_id = ${aquariumId}::uuid and removed_on is null order by name, id`);

  const built = new Map<string, { subject: CompatibilitySubject; view: View; species: Species | null }>();
  const notChecked: { id: string; name: string }[] = [];
  const addSubject = async (speciesId: string, quantity: number | null, inTank: boolean) => {
    const key = `species:${speciesId}`;
    const existing = built.get(key);
    if (existing) {
      const q =
        existing.subject.quantity === null && quantity === null
          ? null
          : (existing.subject.quantity ?? 0) + (quantity ?? 0);
      existing.subject.quantity = q;
      existing.view.quantity = q;
      existing.view.inTank ||= inTank;
      return true;
    }
    const sp = await publishedSpecies(tx, speciesId);
    if (!sp) return false;
    const name = sp.commonNames[0] ?? sp.scientificName;
    built.set(key, {
      species: sp,
      subject: { key, name, quantity, facts: compatibilityFacts(sp) },
      view: {
        key,
        name,
        speciesId: sp.id,
        listingId: null,
        scientificName: sp.scientificName,
        version: sp.version,
        group: sp.group,
        waterType: sp.waterType,
        temperament: sp.temperament,
        diet: sp.diet,
        quantity,
        inTank,
      },
    });
    return true;
  };
  for (const i of living) {
    if (!i.species_id || !(await addSubject(i.species_id, i.count, true)))
      notChecked.push({ id: i.id, name: i.name });
  }
  for (const item of add) {
    if (!(await addSubject(item.speciesId, item.quantity, false)))
      throw new AppError('not_found', 'Species not found in published knowledge.');
  }
  const subjects = [...built.values()];
  if (subjects.length === 0)
    throw new AppError(
      'validation_failed',
      'Nothing in this aquarium is linked to a published species. Choose species to check.',
    );
  const volume = a.volume_liters === null ? null : Number(a.volume_liters);
  const result = evaluateCompatibility(
    subjects.map((b) => b.subject),
    { waterType: a.water_type, volumeLiters: volume },
  );
  return {
    verdict: result.verdict,
    subjects: subjects.map((b) => b.view),
    aquarium: { id: a.id, name: a.name, waterType: a.water_type, volumeLiters: volume },
    notChecked,
    pairs: result.pairs,
    subjectChecks: result.subjects,
    citations: usedCitations(
      result,
      subjects.map((b) => ({ key: b.subject.key, species: b.species })),
    ),
    rules: { ...COMPATIBILITY_RULES },
  };
}

@Injectable()
export class CustomerCompatibilityService {
  constructor(
    @Inject(CustomerScope) private readonly scope: CustomerScope,
    @Inject(CustomerAiRunner) private readonly ai: CustomerAiRunner,
  ) {}

  check(
    req: AppRequest,
    aquariumId: string,
    body: z.infer<typeof aquariumCompatibilityRequest>,
  ): Promise<AquariumCompatibility> {
    return this.scope.run(req, (tx, ctx) => aquariumCompatibilityIn(tx, ctx, aquariumId, body.add));
  }

  explain(
    req: AppRequest,
    aquariumId: string,
    body: z.infer<typeof aquariumCompatibilityExplainRequest>,
  ): Promise<AquariumCompatibilityExplanation> {
    type Prepared = { result: AquariumCompatibility; refs: ExplanationCheckRef[] };
    return this.ai.run<Prepared, WordedExplanation, AquariumCompatibilityExplanation>(
      req,
      body.linkId,
      'compatibility_explanation',
      {
        provider: 'anthropic',
        promptVersion: EXPLAIN_PROMPT_VERSION,
        subjectType: 'customer_aquarium',
        prepare: async (tx, ctx) => {
          const result = await aquariumCompatibilityIn(tx, ctx, aquariumId, body.add);
          return { result, refs: explanationChecks(result) };
        },
        call: ({ result, refs }, clearance) =>
          wordExplanation(this.ai.gateway, clearance, { ...result, tank: result.aquarium }, refs),
        finish: async (tx, ctx, worded, meta, { result, refs }) => {
          await customerAudit(
            tx,
            ctx,
            'customer_ai.compatibility_explained',
            'customer_aquarium',
            aquariumId,
            {
              shopId: meta.clearance.shop.id,
              verdict: result.verdict,
            },
          );
          return { result, explanation: explanationView(worded, refs) };
        },
      },
    );
  }
}

@Controller('me/aquariums/:id/compatibility')
export class CustomerCompatibilityController {
  constructor(@Inject(CustomerCompatibilityService) private readonly svc: CustomerCompatibilityService) {}

  @Post()
  @HttpCode(200)
  check(
    @Param('id', new ZodPipe(uuid)) id: string,
    @Body(new ZodPipe(aquariumCompatibilityRequest)) body: z.infer<typeof aquariumCompatibilityRequest>,
    @Req() req: AppRequest,
  ) {
    return this.svc.check(req, id, body);
  }

  /** The same check, worded by a model on a linked shop's AI credits. */
  @Post('explain')
  @HttpCode(200)
  explain(
    @Param('id', new ZodPipe(uuid)) id: string,
    @Body(new ZodPipe(aquariumCompatibilityExplainRequest))
    body: z.infer<typeof aquariumCompatibilityExplainRequest>,
    @Req() req: AppRequest,
  ) {
    return this.svc.explain(req, id, body);
  }
}
