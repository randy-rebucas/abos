import { Body, Controller, Get, Inject, Injectable, Param, Patch, Post, Req } from '@nestjs/common';
import {
  createWaterProfileRequest,
  publishSpeciesRequest,
  updateWaterProfileRequest,
  uuid,
  type WaterParameter,
  type WaterProfileFields,
  type WaterProfileRecord,
} from '@abos/contracts';
import {
  appendAudit,
  emitEvent,
  knowledgeVersions,
  type Tx,
  waterProfileCitations,
  waterProfiles,
} from '@abos/database';
import { eq, sql } from 'drizzle-orm';
import type { z } from 'zod';
import { AppError } from '../common/errors.js';
import type { AppRequest } from '../common/request.js';
import { ZodPipe } from '../common/zod.pipe.js';
import type { WaterProfileSnapshot } from '../knowledge/water-profiles.js';
import { type PlatformCtx, PlatformScope } from './platform-scope.js';

type Citation = z.infer<typeof createWaterProfileRequest>['citations'][number];

/**
 * Curation of aquarium-type water profiles (Milestone 7a, ADR-028): the same flow as species.
 * Knowledge staff edit a working copy; publishing copies it, with its citations, into an
 * insert-only version. Every range needs a source before it can be published; nothing is seeded.
 */
@Injectable()
export class PlatformWaterProfilesService {
  constructor(@Inject(PlatformScope) private readonly scope: PlatformScope) {}

  list(req: AppRequest) {
    return this.scope.run(req, 'platform.knowledge.manage', async (tx) => {
      const rows = await tx.execute<{ id: string }>(
        sql`select id from water_profiles order by lower(name), id`,
      );
      const items: WaterProfileRecord[] = [];
      for (const r of rows) items.push(await this.record(tx, r.id));
      return { items };
    });
  }

  get(req: AppRequest, id: string): Promise<WaterProfileRecord> {
    return this.scope.run(req, 'platform.knowledge.manage', (tx) => this.record(tx, id));
  }

  create(req: AppRequest, input: z.infer<typeof createWaterProfileRequest>): Promise<WaterProfileRecord> {
    return this.scope.run(req, 'platform.knowledge.manage', async (tx, ctx) => {
      const { citations, ...fields } = input;
      await this.nameFree(tx, fields.name);
      const rows = await tx
        .insert(waterProfiles)
        .values({
          name: fields.name,
          waterType: fields.waterType,
          description: fields.description,
          ranges: fields.ranges,
          createdBy: ctx.userId,
          updatedBy: ctx.userId,
        })
        .returning({ id: waterProfiles.id });
      const id = rows[0]!.id;
      await this.replaceCitations(tx, id, citations);
      await this.audit(tx, ctx, 'platform.water_profile_created', id, { name: fields.name });
      return this.record(tx, id);
    });
  }

  update(
    req: AppRequest,
    id: string,
    input: z.infer<typeof updateWaterProfileRequest>,
  ): Promise<WaterProfileRecord> {
    return this.scope.run(req, 'platform.knowledge.manage', async (tx, ctx) => {
      const cur = await this.record(tx, id);
      const { citations, ...fields } = input;
      if (fields.name !== undefined && fields.name.toLowerCase() !== cur.name.toLowerCase())
        await this.nameFree(tx, fields.name);
      await tx
        .update(waterProfiles)
        .set({
          ...(fields.name !== undefined && { name: fields.name }),
          ...(fields.waterType !== undefined && { waterType: fields.waterType }),
          ...(fields.description !== undefined && { description: fields.description }),
          ...(fields.ranges !== undefined && { ranges: fields.ranges }),
          updatedBy: ctx.userId,
          unpublishedChanges: true,
        })
        .where(eq(waterProfiles.id, id));
      if (citations) await this.replaceCitations(tx, id, citations);
      await this.audit(tx, ctx, 'platform.water_profile_updated', id, { fields: Object.keys(input) });
      return this.record(tx, id);
    });
  }

  publish(
    req: AppRequest,
    id: string,
    input: z.infer<typeof publishSpeciesRequest>,
  ): Promise<WaterProfileRecord> {
    return this.scope.run(req, 'platform.knowledge.publish', async (tx, ctx) => {
      const rec = await this.record(tx, id);
      if (rec.status === 'published' && !rec.unpublishedChanges)
        throw new AppError('invalid_status', 'There is nothing new to publish.');
      if (rec.ranges.length === 0) throw new AppError('validation_failed', 'Add at least one range.');
      if (rec.uncitedParameters.length > 0)
        throw new AppError('facts_uncited', undefined, { parameters: rec.uncitedParameters });
      const version = (rec.publishedVersion ?? 0) + 1;
      const snapshot: WaterProfileSnapshot = {
        fields: {
          name: rec.name,
          waterType: rec.waterType,
          description: rec.description,
          ranges: rec.ranges,
        },
        // Only the citations of ranges the profile has.
        citations: rec.citations.filter((c) => rec.ranges.some((r) => r.parameter === c.parameter)),
      };
      await tx.insert(knowledgeVersions).values({
        entityType: 'water_profile',
        entityId: id,
        version,
        data: snapshot,
        note: input.note,
        publishedBy: ctx.userId,
      });
      await tx
        .update(waterProfiles)
        .set({ status: 'published', publishedVersion: version, unpublishedChanges: false })
        .where(eq(waterProfiles.id, id));
      await this.audit(tx, ctx, 'platform.water_profile_published', id, { version });
      await emitEvent(tx, null, 'water_profile.published', { profileId: id, version });
      return this.record(tx, id);
    });
  }

  /** Withdraws a profile from new tanks; tanks that use it keep its last published version. */
  archive(req: AppRequest, id: string): Promise<WaterProfileRecord> {
    return this.scope.run(req, 'platform.knowledge.publish', async (tx, ctx) => {
      const rec = await this.record(tx, id);
      if (rec.status !== 'published')
        throw new AppError('invalid_status', 'Only a published profile can be archived.');
      await tx.update(waterProfiles).set({ status: 'archived' }).where(eq(waterProfiles.id, id));
      await this.audit(tx, ctx, 'platform.water_profile_archived', id, {});
      return this.record(tx, id);
    });
  }

  private async nameFree(tx: Tx, name: string) {
    const rows = await tx.execute(sql`select 1 from water_profiles where lower(name) = lower(${name})`);
    if (rows.length > 0) throw new AppError('name_taken');
  }

  private async replaceCitations(tx: Tx, id: string, list: Citation[]) {
    const seen = new Set<string>();
    for (const c of list) {
      const k = `${c.parameter}|${c.sourceId}`;
      if (seen.has(k)) throw new AppError('validation_failed', `A source is cited twice for ${c.parameter}.`);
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
    await tx.delete(waterProfileCitations).where(eq(waterProfileCitations.profileId, id));
    if (list.length > 0)
      await tx
        .insert(waterProfileCitations)
        .values(
          list.map((c) => ({ profileId: id, parameter: c.parameter, sourceId: c.sourceId, note: c.note })),
        );
  }

  private async record(tx: Tx, id: string): Promise<WaterProfileRecord> {
    const rows = await tx.execute<{
      id: string;
      name: string;
      water_type: WaterProfileFields['waterType'];
      description: string | null;
      ranges: WaterProfileFields['ranges'];
      status: WaterProfileRecord['status'];
      published_version: number | null;
      unpublished_changes: boolean;
      created_at: string;
      updated_at: string;
      updated_by_name: string | null;
    }>(sql`
      select p.*, u.name as updated_by_name from water_profiles p left join users u on u.id = p.updated_by
      where p.id = ${id}::uuid`);
    const r = rows[0];
    if (!r) throw new AppError('not_found');
    const cites = await tx.execute<{
      parameter: WaterParameter;
      source_id: string;
      title: string;
      url: string | null;
      note: string | null;
    }>(sql`
      select c.parameter, c.source_id, k.title, k.url, c.note
      from water_profile_citations c join knowledge_sources k on k.id = c.source_id
      where c.profile_id = ${id}::uuid order by c.parameter, lower(k.title)`);
    const cited = new Set(cites.map((c) => c.parameter));
    return {
      id: r.id,
      name: r.name,
      waterType: r.water_type,
      description: r.description,
      ranges: r.ranges,
      status: r.status,
      publishedVersion: r.published_version,
      unpublishedChanges: r.unpublished_changes,
      citations: cites.map((c) => ({
        parameter: c.parameter,
        sourceId: c.source_id,
        sourceTitle: c.title,
        sourceUrl: c.url,
        note: c.note,
      })),
      uncitedParameters: r.ranges.map((x) => x.parameter).filter((p) => !cited.has(p)),
      createdAt: new Date(r.created_at).toISOString(),
      updatedAt: new Date(r.updated_at).toISOString(),
      updatedByName: r.updated_by_name,
    };
  }

  private audit(tx: Tx, ctx: PlatformCtx, action: string, id: string, metadata: Record<string, unknown>) {
    return appendAudit(tx, {
      tenantId: null,
      actorUserId: ctx.userId,
      action,
      entityType: 'water_profile',
      entityId: id,
      metadata,
      ip: ctx.ip,
    });
  }
}

@Controller('platform/water-profiles')
export class PlatformWaterProfilesController {
  constructor(@Inject(PlatformWaterProfilesService) private readonly svc: PlatformWaterProfilesService) {}

  @Get()
  list(@Req() req: AppRequest) {
    return this.svc.list(req);
  }

  @Post()
  create(
    @Body(new ZodPipe(createWaterProfileRequest)) body: z.infer<typeof createWaterProfileRequest>,
    @Req() req: AppRequest,
  ) {
    return this.svc.create(req, body);
  }

  @Get(':id')
  get(@Param('id', new ZodPipe(uuid)) id: string, @Req() req: AppRequest) {
    return this.svc.get(req, id);
  }

  @Patch(':id')
  update(
    @Param('id', new ZodPipe(uuid)) id: string,
    @Body(new ZodPipe(updateWaterProfileRequest)) body: z.infer<typeof updateWaterProfileRequest>,
    @Req() req: AppRequest,
  ) {
    return this.svc.update(req, id, body);
  }

  @Post(':id/publish')
  publish(
    @Param('id', new ZodPipe(uuid)) id: string,
    @Body(new ZodPipe(publishSpeciesRequest)) body: z.infer<typeof publishSpeciesRequest>,
    @Req() req: AppRequest,
  ) {
    return this.svc.publish(req, id, body);
  }

  @Post(':id/archive')
  archive(@Param('id', new ZodPipe(uuid)) id: string, @Req() req: AppRequest) {
    return this.svc.archive(req, id);
  }
}
