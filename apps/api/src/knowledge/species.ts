import { Controller, Get, Inject, Injectable, Param, Query, Req } from '@nestjs/common';
import { type Species, type SpeciesFields, type SpeciesSummary, speciesQuery, uuid } from '@abos/contracts';
import type { Tx } from '@abos/database';
import { sql } from 'drizzle-orm';
import type { z } from 'zod';
import { AppError } from '../common/errors.js';
import type { AppRequest } from '../common/request.js';
import { TenantScope } from '../common/tenant-scope.js';
import { ZodPipe } from '../common/zod.pipe.js';

/**
 * Global species knowledge as businesses see it (ADR-028): the latest published version of each
 * species, never a draft. The control plane curates it (platform/knowledge.ts).
 */

/** The stored shape of a published version (knowledge_versions.data). */
export interface SpeciesSnapshot {
  fields: SpeciesFields;
  citations: Species['citations'];
}

/** A species row in its database form. */
export interface SpeciesRow extends Record<string, unknown> {
  scientific_name: string;
  common_names: string[];
  species_group: SpeciesFields['group'];
  order_name: string | null;
  family: string | null;
  water_type: SpeciesFields['waterType'];
  temperature_min: string | null;
  temperature_max: string | null;
  ph_min: string | null;
  ph_max: string | null;
  hardness_min: string | null;
  hardness_max: string | null;
  salinity_min: string | null;
  salinity_max: string | null;
  diet: SpeciesFields['diet'];
  diet_notes: string | null;
  temperament: SpeciesFields['temperament'];
  adult_size_cm: string | null;
  min_tank_liters: number | null;
  care_level: SpeciesFields['careLevel'];
  min_group_size: number | null;
  reef_safe: boolean | null;
  compatibility_notes: string | null;
  legal_notes: string | null;
  cites_appendix: SpeciesFields['citesAppendix'];
}

const range = (min: string | null, max: string | null) =>
  min === null || max === null ? null : { min: Number(min), max: Number(max) };
const n = (v: string | null) => (v === null ? null : Number(v));

export function fieldsFromRow(r: SpeciesRow): SpeciesFields {
  return {
    scientificName: r.scientific_name,
    commonNames: r.common_names ?? [],
    group: r.species_group,
    order: r.order_name,
    family: r.family,
    waterType: r.water_type,
    temperature: range(r.temperature_min, r.temperature_max),
    ph: range(r.ph_min, r.ph_max),
    hardness: range(r.hardness_min, r.hardness_max),
    salinity: range(r.salinity_min, r.salinity_max),
    diet: r.diet,
    dietNotes: r.diet_notes,
    temperament: r.temperament,
    adultSizeCm: n(r.adult_size_cm),
    minTankLiters: r.min_tank_liters,
    careLevel: r.care_level,
    minGroupSize: r.min_group_size,
    reefSafe: r.reef_safe,
    compatibilityNotes: r.compatibility_notes,
    legalNotes: r.legal_notes,
    citesAppendix: r.cites_appendix,
  };
}

/** The published snapshot of a species visible to the caller, or null. */
export async function publishedSpecies(tx: Tx, id: string): Promise<Species | null> {
  const rows = await tx.execute<{
    id: string;
    status: string;
    version: number;
    data: SpeciesSnapshot;
    published_at: string;
  }>(sql`
    select s.id, s.status, v.version, v.data, v.published_at
    from species s
    join knowledge_versions v on v.entity_type = 'species' and v.entity_id = s.id and v.version = s.published_version
    where s.id = ${id}::uuid`);
  const r = rows[0];
  if (!r) return null;
  return {
    id: r.id,
    ...r.data.fields,
    version: r.version,
    archived: r.status === 'archived',
    publishedAt: new Date(r.published_at).toISOString(),
    citations: r.data.citations,
  };
}

/** Published species by name, A to Z; anyone signed in may read published knowledge (ADR-028). */
export async function searchPublishedSpecies(
  tx: Tx,
  q: z.infer<typeof speciesQuery>,
): Promise<{ items: SpeciesSummary[]; nextCursor: string | null }> {
  if (q.cursor !== undefined && !uuid.safeParse(q.cursor).success)
    throw new AppError('validation_failed', 'Invalid cursor.');
  const term = q.q ? `%${q.q.replace(/[\\%_]/g, (c) => `\\${c}`)}%` : null;
  const name = sql`lower(v.data->'fields'->>'scientificName')`;
  const rows = await tx.execute<{ id: string; version: number; data: SpeciesSnapshot; k: string }>(sql`
      select s.id, v.version, v.data, ${name} as k
      from species s
      join knowledge_versions v on v.entity_type = 'species' and v.entity_id = s.id and v.version = s.published_version
      where s.status = 'published'
        ${q.group ? sql`and v.data->'fields'->>'group' = ${q.group}` : sql``}
        ${
          term
            ? sql`and (v.data->'fields'->>'scientificName' ilike ${term}
                   or exists (select 1 from jsonb_array_elements_text(v.data->'fields'->'commonNames') c(n)
                              where c.n ilike ${term}))`
            : sql``
        }
        ${
          q.cursor
            ? sql`and (${name}, s.id) > (select lower(v2.data->'fields'->>'scientificName'), s2.id
                   from species s2 join knowledge_versions v2 on v2.entity_type = 'species'
                     and v2.entity_id = s2.id and v2.version = s2.published_version
                   where s2.id = ${q.cursor}::uuid)`
            : sql``
        }
      order by ${name}, s.id
      limit ${q.limit + 1}`);
  const page = rows.slice(0, q.limit);
  return {
    items: page.map((r): SpeciesSummary => ({
      id: r.id,
      scientificName: r.data.fields.scientificName,
      commonNames: r.data.fields.commonNames,
      group: r.data.fields.group,
      waterType: r.data.fields.waterType,
      version: r.version,
    })),
    nextCursor: rows.length > q.limit ? (page.at(-1)?.id ?? null) : null,
  };
}

@Injectable()
export class SpeciesService {
  constructor(@Inject(TenantScope) private readonly scope: TenantScope) {}

  list(req: AppRequest, q: z.infer<typeof speciesQuery>) {
    return this.scope.run(req, READ, (tx) => searchPublishedSpecies(tx, q));
  }

  get(req: AppRequest, id: string): Promise<Species> {
    return this.scope.run(req, READ, async (tx) => {
      const s = await publishedSpecies(tx, id);
      if (!s) throw new AppError('not_found');
      return s;
    });
  }
}

/** Anyone who works with livestock reads the knowledge. */
const READ = ['livestock.read', 'livestock.manage'] as const;

@Controller('species')
export class SpeciesController {
  constructor(@Inject(SpeciesService) private readonly svc: SpeciesService) {}

  @Get()
  list(@Query(new ZodPipe(speciesQuery)) q: z.infer<typeof speciesQuery>, @Req() req: AppRequest) {
    return this.svc.list(req, q);
  }

  @Get(':id')
  get(@Param('id', new ZodPipe(uuid)) id: string, @Req() req: AppRequest) {
    return this.svc.get(req, id);
  }
}
