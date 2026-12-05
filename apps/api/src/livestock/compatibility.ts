import { Body, Controller, HttpCode, Inject, Injectable, Post, Req } from '@nestjs/common';
import {
  COMPATIBILITY_RULES,
  type CompatibilityResult,
  type CompatibilitySubject,
  compatibilityRequest,
  evaluateCompatibility,
  type Species,
} from '@abos/contracts';
import type { Tx } from '@abos/database';
import { sql } from 'drizzle-orm';
import type { z } from 'zod';
import { AppError } from '../common/errors.js';
import type { AppRequest } from '../common/request.js';
import { type TenantCtx, TenantScope } from '../common/tenant-scope.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { publishedSpecies } from '../knowledge/species.js';

type SubjectView = CompatibilityResult['subjects'][number];

interface Built {
  subject: CompatibilitySubject;
  view: SubjectView;
  species: Species | null;
}

/**
 * The compatibility checker (spec §4.3; ADR-032): the shared rule engine run on published species
 * knowledge, the business's listings and, optionally, a tank with the livestock in it now. Rules
 * only: no model is called and no credits are used. Facts nobody has published stay unknown.
 */
@Injectable()
export class CompatibilityService {
  constructor(@Inject(TenantScope) private readonly scope: TenantScope) {}

  check(req: AppRequest, input: z.infer<typeof compatibilityRequest>): Promise<CompatibilityResult> {
    return this.scope.run(
      req,
      ['livestock.read', 'livestock.manage', 'tanks.read'],
      async (tx, ctx) => {
        const subjects = new Map<string, Built>();
        const add = async (
          ref: { speciesId: string | null; listingId: string | null; name?: string },
          quantity: number | null,
          inTank: boolean,
        ) => {
          let speciesId = ref.speciesId;
          let name = ref.name ?? null;
          let listingId: string | null = null;
          if (!speciesId && ref.listingId) {
            const l = (
              await tx.execute<{ id: string; name: string; species_id: string | null }>(sql`
                select id, name, species_id from species_listings
                where tenant_id = ${ctx.tenantId}::uuid and id = ${ref.listingId}::uuid`)
            )[0];
            if (!l) throw new AppError('not_found', 'Species listing not found.');
            speciesId = l.species_id;
            name = name ?? l.name;
            listingId = l.id;
          }
          const key = speciesId ? `species:${speciesId}` : `listing:${listingId}`;
          const existing = subjects.get(key);
          if (existing) {
            const q =
              existing.subject.quantity === null && quantity === null
                ? null
                : (existing.subject.quantity ?? 0) + (quantity ?? 0);
            existing.subject.quantity = q;
            existing.view.quantity = q;
            existing.view.inTank ||= inTank;
            return;
          }
          const sp = speciesId ? await publishedSpecies(tx, speciesId) : null;
          if (speciesId && !sp) throw new AppError('not_found', 'Species not found.');
          const label = sp ? (sp.commonNames[0] ?? sp.scientificName) : (name ?? 'Unknown');
          subjects.set(key, {
            species: sp,
            subject: {
              key,
              name: label,
              quantity,
              facts: sp
                ? {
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
                  }
                : null,
            },
            view: {
              key,
              name: label,
              speciesId: sp?.id ?? null,
              listingId,
              scientificName: sp?.scientificName ?? null,
              version: sp?.version ?? null,
              group: sp?.group ?? null,
              waterType: sp?.waterType ?? null,
              temperament: sp?.temperament ?? null,
              diet: sp?.diet ?? null,
              quantity,
              inTank,
            },
          });
        };

        let tank: CompatibilityResult['tank'] = null;
        if (input.tankId) {
          tank = await loadTank(tx, ctx, input.tankId);
          for (const r of await tankLivestock(tx, ctx, input.tankId)) {
            await add({ speciesId: r.species_id, listingId: r.listing_id, name: r.name }, r.heads, true);
          }
        }
        for (const item of input.items) {
          await add(
            { speciesId: item.speciesId ?? null, listingId: item.listingId ?? null },
            item.quantity,
            false,
          );
        }
        const built = [...subjects.values()];
        if (built.length === 0)
          throw new AppError('validation_failed', 'The tank is empty: choose species to check.');

        const result = evaluateCompatibility(
          built.map((b) => b.subject),
          tank ? { waterType: tank.waterType, volumeLiters: tank.volumeLiters } : null,
        );

        // Citations for exactly the facts the checks read.
        const used = new Set<string>();
        for (const c of [...result.pairs, ...result.subjects].flatMap((r) => r.checks)) {
          for (const f of c.facts) used.add(`${f.subject}|${f.fact}`);
        }
        const citations = built.flatMap((b) =>
          (b.species?.citations ?? [])
            .filter((c) => used.has(`${b.subject.key}|${c.fact}`))
            .map((c) => ({ ...c, subject: b.subject.key })),
        );
        return {
          verdict: result.verdict,
          subjects: built.map((b) => b.view),
          tank,
          pairs: result.pairs,
          subjectChecks: result.subjects,
          citations,
          rules: { ...COMPATIBILITY_RULES },
        };
      },
      { feature: 'livestock.basic' },
    );
  }
}

async function loadTank(
  tx: Tx,
  ctx: TenantCtx,
  id: string,
): Promise<NonNullable<CompatibilityResult['tank']>> {
  const rows = await tx.execute<{
    id: string;
    code: string;
    name: string;
    water_type: 'freshwater' | 'brackish' | 'marine';
    volume_liters: string | null;
  }>(sql`
    select id, code, name, water_type, volume_liters from tanks
    where tenant_id = ${ctx.tenantId}::uuid and id = ${id}::uuid`);
  const t = rows[0];
  if (!t) throw new AppError('not_found', 'Tank not found.');
  return {
    id: t.id,
    code: t.code,
    name: t.name,
    waterType: t.water_type,
    volumeLiters: t.volume_liters === null ? null : Number(t.volume_liters),
  };
}

/** The livestock in a tank now, per species (or per listing when it has no species). */
async function tankLivestock(tx: Tx, ctx: TenantCtx, tankId: string) {
  return tx.execute<{ species_id: string | null; listing_id: string; name: string; heads: number }>(sql`
    select coalesce(b.species_id, l.species_id) as species_id, l.id as listing_id, min(l.name) as name,
           sum(p.on_hand)::int as heads
    from livestock_positions p
    join livestock_batches b on b.tenant_id = p.tenant_id and b.id = p.batch_id
    join species_listings l on l.tenant_id = b.tenant_id and l.id = b.listing_id
    where p.tenant_id = ${ctx.tenantId}::uuid and p.tank_id = ${tankId}::uuid and p.on_hand > 0
    group by coalesce(b.species_id, l.species_id), l.id
    order by min(l.name)`);
}

@Controller('livestock/compatibility')
export class CompatibilityController {
  constructor(@Inject(CompatibilityService) private readonly svc: CompatibilityService) {}

  @Post()
  @HttpCode(200)
  check(
    @Body(new ZodPipe(compatibilityRequest)) body: z.infer<typeof compatibilityRequest>,
    @Req() req: AppRequest,
  ) {
    return this.svc.check(req, body);
  }
}
