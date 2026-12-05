import { Body, Controller, Get, Inject, Injectable, Param, Patch, Post, Query, Req } from '@nestjs/common';
import {
  createKnowledgeSourceRequest,
  createSpeciesRequest,
  factsWithValues,
  type KnowledgeSource,
  platformSpeciesQuery,
  publishSpeciesRequest,
  type SpeciesFields,
  type SpeciesRecord,
  updateKnowledgeSourceRequest,
  updateSpeciesRequest,
  uuid,
} from '@abos/contracts';
import {
  appendAudit,
  emitEvent,
  knowledgeSources,
  knowledgeVersions,
  species,
  speciesCitations,
  type Tx,
} from '@abos/database';
import { eq, sql } from 'drizzle-orm';
import type { z } from 'zod';
import { AppError } from '../common/errors.js';
import type { AppRequest } from '../common/request.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { fieldsFromRow, type SpeciesRow, type SpeciesSnapshot } from '../knowledge/species.js';
import { refreshSpeciesDocument } from '../knowledge/documents.js';
import { type PlatformCtx, PlatformScope } from './platform-scope.js';

type Citation = z.infer<typeof createSpeciesRequest>['citations'][number];

/**
 * Curation of global species knowledge (D-8, ADR-028). Knowledge staff edit a working copy and its
 * sources; publishing copies it, with its citations, into an insert-only version that businesses
 * read. A fact with a value cannot be published without a source, and nothing is seeded.
 */
@Injectable()
export class PlatformKnowledgeService {
  constructor(@Inject(PlatformScope) private readonly scope: PlatformScope) {}

  listSpecies(req: AppRequest, q: z.infer<typeof platformSpeciesQuery>) {
    return this.scope.run(req, 'platform.knowledge.manage', async (tx) => {
      if (q.cursor !== undefined && !uuid.safeParse(q.cursor).success)
        throw new AppError('validation_failed', 'Invalid cursor.');
      const term = q.q ? `%${q.q.replace(/[\\%_]/g, (c) => `\\${c}`)}%` : null;
      const rows = await tx.execute<{
        id: string;
        scientific_name: string;
        common_names: string[];
        species_group: SpeciesFields['group'];
        status: SpeciesRecord['status'];
        published_version: number | null;
        unpublished_changes: boolean;
        updated_at: string;
      }>(sql`
        select id, scientific_name, common_names, species_group, status, published_version, unpublished_changes,
               updated_at
        from species s
        where true
          ${q.status ? sql`and s.status = ${q.status}` : sql``}
          ${q.group ? sql`and s.species_group = ${q.group}` : sql``}
          ${
            term
              ? sql`and (s.scientific_name ilike ${term} or exists (
                       select 1 from unnest(s.common_names) c(n) where c.n ilike ${term}))`
              : sql``
          }
          ${
            q.cursor
              ? sql`and (lower(s.scientific_name), s.id) >
                     (select lower(s2.scientific_name), s2.id from species s2 where s2.id = ${q.cursor}::uuid)`
              : sql``
          }
        order by lower(s.scientific_name), s.id
        limit ${q.limit + 1}`);
      const page = rows.slice(0, q.limit);
      return {
        items: page.map((r) => ({
          id: r.id,
          scientificName: r.scientific_name,
          commonNames: r.common_names,
          group: r.species_group,
          status: r.status,
          publishedVersion: r.published_version,
          unpublishedChanges: r.unpublished_changes,
          updatedAt: new Date(r.updated_at).toISOString(),
        })),
        nextCursor: rows.length > q.limit ? (page.at(-1)?.id ?? null) : null,
      };
    });
  }

  getSpecies(req: AppRequest, id: string): Promise<SpeciesRecord> {
    return this.scope.run(req, 'platform.knowledge.manage', (tx) => this.record(tx, id));
  }

  createSpecies(req: AppRequest, input: z.infer<typeof createSpeciesRequest>): Promise<SpeciesRecord> {
    return this.scope.run(req, 'platform.knowledge.manage', async (tx, ctx) => {
      const { citations, ...fields } = input;
      const rows = await tx
        .insert(species)
        .values({ ...values(fields), createdBy: ctx.userId, updatedBy: ctx.userId })
        .returning({ id: species.id });
      const id = rows[0]!.id;
      await this.replaceCitations(tx, id, citations);
      await this.audit(tx, ctx, 'platform.species_created', id, { scientificName: fields.scientificName });
      return this.record(tx, id);
    });
  }

  updateSpecies(
    req: AppRequest,
    id: string,
    input: z.infer<typeof updateSpeciesRequest>,
  ): Promise<SpeciesRecord> {
    return this.scope.run(req, 'platform.knowledge.manage', async (tx, ctx) => {
      const current = await this.record(tx, id);
      const { citations, ...fields } = input;
      // The whole record is checked again, so a partial edit cannot leave a broken range or name.
      const merged = createSpeciesRequest.safeParse({ ...current, ...fields, citations: [] });
      if (!merged.success)
        throw new AppError('validation_failed', merged.error.issues[0]?.message ?? 'Invalid species.');
      await tx
        .update(species)
        .set({ ...values(fields), updatedBy: ctx.userId, unpublishedChanges: true, updatedAt: new Date() })
        .where(eq(species.id, id));
      if (citations) await this.replaceCitations(tx, id, citations);
      await this.audit(tx, ctx, 'platform.species_updated', id, {
        fields: Object.keys(input),
      });
      return this.record(tx, id);
    });
  }

  /** Copies the working copy and its citations into the next published version. */
  publish(req: AppRequest, id: string, input: z.infer<typeof publishSpeciesRequest>): Promise<SpeciesRecord> {
    return this.scope.run(req, 'platform.knowledge.publish', async (tx, ctx) => {
      const rec = await this.record(tx, id);
      if (rec.status === 'published' && !rec.unpublishedChanges)
        throw new AppError('invalid_status', 'There is nothing new to publish.');
      if (rec.uncitedFacts.length > 0)
        throw new AppError('facts_uncited', undefined, { facts: rec.uncitedFacts });
      const version = (rec.publishedVersion ?? 0) + 1;
      const snapshot: SpeciesSnapshot = { fields: pickFields(rec), citations: rec.citations };
      await tx.insert(knowledgeVersions).values({
        entityType: 'species',
        entityId: id,
        version,
        data: snapshot,
        note: input.note,
        publishedBy: ctx.userId,
      });
      await tx
        .update(species)
        .set({ status: 'published', publishedVersion: version, unpublishedChanges: false })
        .where(eq(species.id, id));
      // The global knowledge document follows the published version (retrieval, Milestone 8a).
      await refreshSpeciesDocument(tx, ctx.userId, id, snapshot);
      await this.audit(tx, ctx, 'platform.species_published', id, { version });
      await emitEvent(tx, null, 'species.published', { speciesId: id, version });
      return this.record(tx, id);
    });
  }

  /** Withdraws a published species from new listings; listings that link to it keep working. */
  archive(req: AppRequest, id: string): Promise<SpeciesRecord> {
    return this.scope.run(req, 'platform.knowledge.publish', async (tx, ctx) => {
      const rec = await this.record(tx, id);
      if (rec.status !== 'published')
        throw new AppError('invalid_status', 'Only a published species can be archived.');
      await tx.update(species).set({ status: 'archived' }).where(eq(species.id, id));
      await this.audit(tx, ctx, 'platform.species_archived', id, {});
      return this.record(tx, id);
    });
  }

  versions(req: AppRequest, id: string) {
    return this.scope.run(req, 'platform.knowledge.manage', async (tx) => {
      await this.record(tx, id);
      const rows = await tx.execute<{
        version: number;
        note: string | null;
        published_at: string;
        name: string | null;
      }>(sql`
        select v.version, v.note, v.published_at, u.name
        from knowledge_versions v left join users u on u.id = v.published_by
        where v.entity_type = 'species' and v.entity_id = ${id}::uuid
        order by v.version desc`);
      return {
        items: rows.map((r) => ({
          version: r.version,
          note: r.note,
          publishedAt: new Date(r.published_at).toISOString(),
          publishedByName: r.name,
        })),
      };
    });
  }

  // Sources ----------------------------------------------------------------------------------------

  listSources(req: AppRequest) {
    return this.scope.run(req, 'platform.knowledge.manage', async (tx) => ({
      items: await this.sources(tx),
    }));
  }

  createSource(
    req: AppRequest,
    input: z.infer<typeof createKnowledgeSourceRequest>,
  ): Promise<KnowledgeSource> {
    return this.scope.run(req, 'platform.knowledge.manage', async (tx, ctx) => {
      const rows = await tx
        .insert(knowledgeSources)
        .values({ ...input, createdBy: ctx.userId })
        .returning({ id: knowledgeSources.id });
      const id = rows[0]!.id;
      await this.audit(
        tx,
        ctx,
        'platform.knowledge_source_created',
        id,
        { title: input.title },
        'knowledge_source',
      );
      return (await this.sources(tx, id))[0]!;
    });
  }

  updateSource(
    req: AppRequest,
    id: string,
    input: z.infer<typeof updateKnowledgeSourceRequest>,
  ): Promise<KnowledgeSource> {
    return this.scope.run(req, 'platform.knowledge.manage', async (tx, ctx) => {
      if ((await this.sources(tx, id)).length === 0) throw new AppError('not_found');
      if (Object.keys(input).length > 0)
        await tx.update(knowledgeSources).set(input).where(eq(knowledgeSources.id, id));
      await this.audit(
        tx,
        ctx,
        'platform.knowledge_source_updated',
        id,
        { fields: Object.keys(input) },
        'knowledge_source',
      );
      return (await this.sources(tx, id))[0]!;
    });
  }

  // Helpers ----------------------------------------------------------------------------------------

  private async sources(tx: Tx, id?: string): Promise<KnowledgeSource[]> {
    const rows = await tx.execute<{
      id: string;
      title: string;
      publisher: string | null;
      url: string | null;
      licence: string | null;
      notes: string | null;
      citations: string;
      created_at: string;
      updated_at: string;
    }>(sql`
      select k.*, (select count(*) from species_citations c where c.source_id = k.id)
        + (select count(*) from water_profile_citations c where c.source_id = k.id) as citations
      from knowledge_sources k
      ${id ? sql`where k.id = ${id}::uuid` : sql``}
      order by lower(k.title), k.id`);
    return rows.map((r) => ({
      id: r.id,
      title: r.title,
      publisher: r.publisher,
      url: r.url,
      licence: r.licence,
      notes: r.notes,
      citationCount: Number(r.citations),
      createdAt: new Date(r.created_at).toISOString(),
      updatedAt: new Date(r.updated_at).toISOString(),
    }));
  }

  private async replaceCitations(tx: Tx, id: string, list: Citation[]) {
    const seen = new Set<string>();
    for (const c of list) {
      const k = `${c.fact}|${c.sourceId}`;
      if (seen.has(k)) throw new AppError('validation_failed', `A source is cited twice for ${c.fact}.`);
      seen.add(k);
    }
    const ids = [...new Set(list.map((c) => c.sourceId))];
    if (ids.length > 0) {
      const found = await tx.execute<{ id: string }>(
        sql`select id from knowledge_sources where id in (${sql.join(
          ids.map((i) => sql`${i}::uuid`),
          sql`, `,
        )})`,
      );
      if (found.length !== ids.length) throw new AppError('not_found', 'A cited source does not exist.');
    }
    await tx.delete(speciesCitations).where(eq(speciesCitations.speciesId, id));
    if (list.length > 0)
      await tx
        .insert(speciesCitations)
        .values(list.map((c) => ({ speciesId: id, fact: c.fact, sourceId: c.sourceId, note: c.note })));
  }

  private async record(tx: Tx, id: string): Promise<SpeciesRecord> {
    const rows = await tx.execute<
      SpeciesRow & {
        id: string;
        status: SpeciesRecord['status'];
        published_version: number | null;
        unpublished_changes: boolean;
        created_at: string;
        updated_at: string;
        updated_by_name: string | null;
      }
    >(sql`
      select s.*, u.name as updated_by_name from species s left join users u on u.id = s.updated_by
      where s.id = ${id}::uuid`);
    const r = rows[0];
    if (!r) throw new AppError('not_found');
    const cites = await tx.execute<{
      fact: SpeciesRecord['citations'][number]['fact'];
      source_id: string;
      title: string;
      url: string | null;
      note: string | null;
    }>(sql`
      select c.fact, c.source_id, k.title, k.url, c.note
      from species_citations c join knowledge_sources k on k.id = c.source_id
      where c.species_id = ${id}::uuid order by c.fact, lower(k.title)`);
    const fields = fieldsFromRow(r);
    const cited = new Set(cites.map((c) => c.fact));
    return {
      id: r.id,
      ...fields,
      status: r.status,
      publishedVersion: r.published_version,
      unpublishedChanges: r.unpublished_changes,
      citations: cites.map((c) => ({
        fact: c.fact,
        sourceId: c.source_id,
        sourceTitle: c.title,
        sourceUrl: c.url,
        note: c.note,
      })),
      uncitedFacts: factsWithValues(fields).filter((f) => !cited.has(f)),
      createdAt: new Date(r.created_at).toISOString(),
      updatedAt: new Date(r.updated_at).toISOString(),
      updatedByName: r.updated_by_name,
    };
  }

  private audit(
    tx: Tx,
    ctx: PlatformCtx,
    action: string,
    id: string,
    metadata: Record<string, unknown>,
    entityType = 'species',
  ) {
    return appendAudit(tx, {
      tenantId: null,
      actorUserId: ctx.userId,
      action,
      entityType,
      entityId: id,
      metadata,
      ip: ctx.ip,
    });
  }
}

const dec = (v: number | null | undefined) => (v === undefined ? undefined : v === null ? null : String(v));

/** Drizzle values for (part of) the species fields; undefined leaves a column alone. */
function values(f: Partial<SpeciesFields>) {
  const r = (v: { min: number; max: number } | null | undefined) =>
    v === undefined ? [undefined, undefined] : v === null ? [null, null] : [String(v.min), String(v.max)];
  const [tMin, tMax] = r(f.temperature);
  const [pMin, pMax] = r(f.ph);
  const [hMin, hMax] = r(f.hardness);
  const [sMin, sMax] = r(f.salinity);
  const out = {
    scientificName: f.scientificName,
    commonNames: f.commonNames,
    speciesGroup: f.group,
    orderName: f.order,
    family: f.family,
    waterType: f.waterType,
    temperatureMin: tMin,
    temperatureMax: tMax,
    phMin: pMin,
    phMax: pMax,
    hardnessMin: hMin,
    hardnessMax: hMax,
    salinityMin: sMin,
    salinityMax: sMax,
    diet: f.diet,
    dietNotes: f.dietNotes,
    temperament: f.temperament,
    adultSizeCm: dec(f.adultSizeCm),
    minTankLiters: f.minTankLiters,
    careLevel: f.careLevel,
    minGroupSize: f.minGroupSize,
    reefSafe: f.reefSafe,
    compatibilityNotes: f.compatibilityNotes,
    legalNotes: f.legalNotes,
    citesAppendix: f.citesAppendix,
  };
  return Object.fromEntries(Object.entries(out).filter(([, v]) => v !== undefined)) as unknown as {
    scientificName: string;
    speciesGroup: string;
  } & Partial<typeof species.$inferInsert>;
}

function pickFields(r: SpeciesRecord): SpeciesFields {
  return {
    scientificName: r.scientificName,
    commonNames: r.commonNames,
    group: r.group,
    order: r.order,
    family: r.family,
    waterType: r.waterType,
    temperature: r.temperature,
    ph: r.ph,
    hardness: r.hardness,
    salinity: r.salinity,
    diet: r.diet,
    dietNotes: r.dietNotes,
    temperament: r.temperament,
    adultSizeCm: r.adultSizeCm,
    minTankLiters: r.minTankLiters,
    careLevel: r.careLevel,
    minGroupSize: r.minGroupSize,
    reefSafe: r.reefSafe,
    compatibilityNotes: r.compatibilityNotes,
    legalNotes: r.legalNotes,
    citesAppendix: r.citesAppendix,
  };
}

@Controller('platform')
export class PlatformKnowledgeController {
  constructor(@Inject(PlatformKnowledgeService) private readonly svc: PlatformKnowledgeService) {}

  @Get('species')
  list(
    @Query(new ZodPipe(platformSpeciesQuery)) q: z.infer<typeof platformSpeciesQuery>,
    @Req() req: AppRequest,
  ) {
    return this.svc.listSpecies(req, q);
  }

  @Post('species')
  create(
    @Body(new ZodPipe(createSpeciesRequest)) body: z.infer<typeof createSpeciesRequest>,
    @Req() req: AppRequest,
  ) {
    return this.svc.createSpecies(req, body);
  }

  @Get('species/:id')
  get(@Param('id', new ZodPipe(uuid)) id: string, @Req() req: AppRequest) {
    return this.svc.getSpecies(req, id);
  }

  @Patch('species/:id')
  update(
    @Param('id', new ZodPipe(uuid)) id: string,
    @Body(new ZodPipe(updateSpeciesRequest)) body: z.infer<typeof updateSpeciesRequest>,
    @Req() req: AppRequest,
  ) {
    return this.svc.updateSpecies(req, id, body);
  }

  @Post('species/:id/publish')
  publish(
    @Param('id', new ZodPipe(uuid)) id: string,
    @Body(new ZodPipe(publishSpeciesRequest)) body: z.infer<typeof publishSpeciesRequest>,
    @Req() req: AppRequest,
  ) {
    return this.svc.publish(req, id, body);
  }

  @Post('species/:id/archive')
  archive(@Param('id', new ZodPipe(uuid)) id: string, @Req() req: AppRequest) {
    return this.svc.archive(req, id);
  }

  @Get('species/:id/versions')
  versions(@Param('id', new ZodPipe(uuid)) id: string, @Req() req: AppRequest) {
    return this.svc.versions(req, id);
  }

  @Get('knowledge-sources')
  sources(@Req() req: AppRequest) {
    return this.svc.listSources(req);
  }

  @Post('knowledge-sources')
  createSource(
    @Body(new ZodPipe(createKnowledgeSourceRequest)) body: z.infer<typeof createKnowledgeSourceRequest>,
    @Req() req: AppRequest,
  ) {
    return this.svc.createSource(req, body);
  }

  @Patch('knowledge-sources/:id')
  updateSource(
    @Param('id', new ZodPipe(uuid)) id: string,
    @Body(new ZodPipe(updateKnowledgeSourceRequest)) body: z.infer<typeof updateKnowledgeSourceRequest>,
    @Req() req: AppRequest,
  ) {
    return this.svc.updateSource(req, id, body);
  }
}
