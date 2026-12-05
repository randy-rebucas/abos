import { Controller, Get, Inject, Injectable, Param, Req } from '@nestjs/common';
import { uuid, type WaterProfile, type WaterProfileFields } from '@abos/contracts';
import type { Tx } from '@abos/database';
import { sql } from 'drizzle-orm';
import { AppError } from '../common/errors.js';
import type { AppRequest } from '../common/request.js';
import { TenantScope } from '../common/tenant-scope.js';
import { ZodPipe } from '../common/zod.pipe.js';

/**
 * Aquarium-type water profiles as businesses see them (Milestone 7a, ADR-028): the latest published
 * version of each, never a draft. Platform knowledge staff curate them (platform/water-profiles.ts).
 */

/** The stored shape of a published version (knowledge_versions.data). */
export interface WaterProfileSnapshot {
  fields: WaterProfileFields;
  citations: WaterProfile['citations'];
}

const TANKS = { feature: 'tanks' } as const;
const READ = ['tanks.read', 'tanks.manage', 'tanks.maintain'] as const;

/** Published profiles (archived ones only when asked by id, for tanks that still point at them). */
export async function publishedProfiles(tx: Tx, id?: string): Promise<WaterProfile[]> {
  const rows = await tx.execute<{
    id: string;
    status: string;
    version: number;
    data: WaterProfileSnapshot;
    published_at: string;
  }>(sql`
    select p.id, p.status, v.version, v.data, v.published_at
    from water_profiles p
    join knowledge_versions v on v.entity_type = 'water_profile' and v.entity_id = p.id
      and v.version = p.published_version
    where ${id ? sql`p.id = ${id}::uuid` : sql`p.status = 'published'`}
    order by lower(p.name), p.id`);
  return rows.map((r) => ({
    id: r.id,
    ...r.data.fields,
    version: r.version,
    archived: r.status === 'archived',
    publishedAt: new Date(r.published_at).toISOString(),
    citations: r.data.citations,
  }));
}

@Injectable()
export class WaterProfilesService {
  constructor(@Inject(TenantScope) private readonly scope: TenantScope) {}

  list(req: AppRequest) {
    return this.scope.run(req, READ, async (tx) => ({ items: await publishedProfiles(tx) }), TANKS);
  }

  get(req: AppRequest, id: string): Promise<WaterProfile> {
    return this.scope.run(
      req,
      READ,
      async (tx) => {
        const p = (await publishedProfiles(tx, id))[0];
        if (!p) throw new AppError('not_found');
        return p;
      },
      TANKS,
    );
  }
}

@Controller('water-profiles')
export class WaterProfilesController {
  constructor(@Inject(WaterProfilesService) private readonly svc: WaterProfilesService) {}

  @Get()
  list(@Req() req: AppRequest) {
    return this.svc.list(req);
  }

  @Get(':id')
  get(@Param('id', new ZodPipe(uuid)) id: string, @Req() req: AppRequest) {
    return this.svc.get(req, id);
  }
}
