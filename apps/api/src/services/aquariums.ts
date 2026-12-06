import { Body, Controller, Get, Inject, Injectable, Param, Patch, Post, Query, Req } from '@nestjs/common';
import {
  createServiceAquariumRequest,
  type ServiceAquarium,
  serviceAquariumQuery,
  updateServiceAquariumRequest,
  uuid,
} from '@abos/contracts';
import type { Tx } from '@abos/database';
import { sql } from 'drizzle-orm';
import type { z } from 'zod';
import { AppError } from '../common/errors.js';
import type { AppRequest } from '../common/request.js';
import { type TenantCtx, TenantScope } from '../common/tenant-scope.js';
import { ZodPipe } from '../common/zod.pipe.js';
import {
  ADDRESS_TEXT,
  checkAddress,
  checkCustomer,
  cursorId,
  isoOrNull,
  num,
  SERVICES,
  SERVICES_READ,
  serviceAudit,
} from './common.js';

type Create = z.infer<typeof createServiceAquariumRequest>;
type Update = z.infer<typeof updateServiceAquariumRequest>;

const SELECT = sql`
  select a.id, a.customer_id, c.code as customer_code, c.name as customer_name, a.address_id, addr.label as address_label,
         ${ADDRESS_TEXT} as address_text, a.name, a.water_type, a.volume_liters, a.profile_id, wp.name as profile_name,
         a.shared_aquarium_id, ca.name as shared_name, a.notes, a.status,
         (select max(j.completed_at) from service_jobs j where j.aquarium_id = a.id and j.status = 'completed') as last_visit
  from service_aquariums a
  join customers c on c.id = a.customer_id
  left join customer_addresses addr on addr.id = a.address_id
  left join water_profiles wp on wp.id = a.profile_id
  left join customer_aquariums ca on ca.id = a.shared_aquarium_id and app_aquarium_shared(ca.id)`;

type Row = {
  id: string;
  customer_id: string;
  customer_code: string;
  customer_name: string;
  address_id: string | null;
  address_label: string | null;
  address_text: string | null;
  name: string;
  water_type: ServiceAquarium['waterType'];
  volume_liters: string | null;
  profile_id: string | null;
  profile_name: string | null;
  shared_aquarium_id: string | null;
  shared_name: string | null;
  notes: string | null;
  status: ServiceAquarium['status'];
  last_visit: string | null;
};

function view(r: Row): ServiceAquarium {
  return {
    id: r.id,
    customer: { id: r.customer_id, code: r.customer_code, name: r.customer_name },
    address: r.address_id ? { id: r.address_id, label: r.address_label, text: r.address_text ?? '' } : null,
    name: r.name,
    waterType: r.water_type,
    volumeLiters: num(r.volume_liters),
    profile: r.profile_id ? { id: r.profile_id, name: r.profile_name ?? '' } : null,
    shared:
      r.shared_aquarium_id && r.shared_name !== null
        ? { id: r.shared_aquarium_id, name: r.shared_name }
        : null,
    notes: r.notes,
    status: r.status,
    lastVisitAt: isoOrNull(r.last_visit),
  };
}

export async function aquariumView(tx: Tx, ctx: TenantCtx, id: string): Promise<ServiceAquarium> {
  const rows = await tx.execute<Row>(
    sql`${SELECT} where a.tenant_id = ${ctx.tenantId}::uuid and a.id = ${id}::uuid`,
  );
  if (!rows[0]) throw new AppError('not_found', 'Aquarium not found.');
  return view(rows[0]);
}

/**
 * Clients' aquariums the shop services (ADR-038): shop records at one of the customer's
 * addresses, with an optional published water profile for reference ranges and, when the customer
 * has shared it, a link to their own app aquarium (read through the share grant, never copied).
 */
@Injectable()
export class ServiceAquariumsService {
  constructor(@Inject(TenantScope) private readonly scope: TenantScope) {}

  list(req: AppRequest, q: z.infer<typeof serviceAquariumQuery>) {
    return this.scope.run(
      req,
      SERVICES_READ,
      async (tx, ctx) => {
        const cursor = cursorId(q.cursor);
        const like = q.q ? `%${q.q.replace(/[\\%_]/g, (m) => `\\${m}`)}%` : null;
        const rows = await tx.execute<Row>(sql`${SELECT}
          where a.tenant_id = ${ctx.tenantId}::uuid
            and (${q.customerId ?? null}::uuid is null or a.customer_id = ${q.customerId ?? null}::uuid)
            and (${q.status ?? null}::text is null or a.status = ${q.status ?? null})
            and (${like}::text is null or a.name ilike ${like} or c.name ilike ${like} or c.code ilike ${like})
            and (${cursor}::uuid is null or a.id < ${cursor}::uuid)
          order by a.id desc limit ${q.limit + 1}`);
        const items = rows.slice(0, q.limit).map(view);
        return { items, nextCursor: rows.length > q.limit ? items[items.length - 1]!.id : null };
      },
      SERVICES,
    );
  }

  get(req: AppRequest, id: string) {
    return this.scope.run(req, SERVICES_READ, (tx, ctx) => aquariumView(tx, ctx, id), SERVICES);
  }

  create(req: AppRequest, input: Create) {
    return this.scope.run(
      req,
      'services.manage',
      async (tx, ctx) => {
        await checkCustomer(tx, ctx, input.customerId);
        await checkAddress(tx, ctx, input.customerId, input.addressId);
        await this.checkProfile(tx, input.profileId);
        await this.checkShared(tx, input.sharedAquariumId);
        const rows = await tx.execute<{ id: string }>(sql`
          insert into service_aquariums (tenant_id, customer_id, address_id, name, water_type, volume_liters, profile_id,
            shared_aquarium_id, notes)
          values (${ctx.tenantId}::uuid, ${input.customerId}::uuid, ${input.addressId}::uuid, ${input.name},
            ${input.waterType}, ${input.volumeLiters}, ${input.profileId}::uuid, ${input.sharedAquariumId}::uuid,
            ${input.notes})
          returning id`);
        const id = rows[0]!.id;
        await serviceAudit(tx, ctx, 'service_aquarium.created', 'service_aquarium', id, {
          customerId: input.customerId,
        });
        return aquariumView(tx, ctx, id);
      },
      SERVICES,
    );
  }

  update(req: AppRequest, id: string, input: Update) {
    return this.scope.run(
      req,
      'services.manage',
      async (tx, ctx) => {
        const cur = await aquariumView(tx, ctx, id);
        if (input.addressId !== undefined) await checkAddress(tx, ctx, cur.customer.id, input.addressId);
        if (input.profileId !== undefined) await this.checkProfile(tx, input.profileId);
        if (input.sharedAquariumId !== undefined) await this.checkShared(tx, input.sharedAquariumId);
        const set = (col: string, v: unknown, cast = '') =>
          v === undefined ? sql`` : sql`, ${sql.raw(col)} = ${v}${sql.raw(cast)}`;
        await tx.execute(sql`
          update service_aquariums set updated_at = now()
            ${set('address_id', input.addressId, '::uuid')} ${set('name', input.name)}
            ${set('water_type', input.waterType)} ${set('volume_liters', input.volumeLiters)}
            ${set('profile_id', input.profileId, '::uuid')} ${set('shared_aquarium_id', input.sharedAquariumId, '::uuid')}
            ${set('notes', input.notes)} ${set('status', input.status)}
          where tenant_id = ${ctx.tenantId}::uuid and id = ${id}::uuid`);
        await serviceAudit(tx, ctx, 'service_aquarium.updated', 'service_aquarium', id, {
          fields: Object.keys(input),
        });
        return aquariumView(tx, ctx, id);
      },
      SERVICES,
    );
  }

  private async checkProfile(tx: Tx, profileId: string | null | undefined) {
    if (!profileId) return;
    const rows = await tx.execute(sql`
      select 1 from water_profiles where id = ${profileId}::uuid and status = 'published'`);
    if (rows.length === 0) throw new AppError('not_found', 'Water profile not found.');
  }

  /** Only an aquarium the customer currently shares with this shop (ADR-036). */
  private async checkShared(tx: Tx, aquariumId: string | null | undefined) {
    if (!aquariumId) return;
    const rows = await tx.execute<{ ok: boolean }>(
      sql`select app_aquarium_shared(${aquariumId}::uuid) as ok`,
    );
    if (!rows[0]?.ok) throw new AppError('not_found', 'This aquarium is not shared with the shop.');
  }
}

@Controller('service-aquariums')
export class ServiceAquariumsController {
  constructor(@Inject(ServiceAquariumsService) private readonly svc: ServiceAquariumsService) {}

  @Get()
  list(
    @Query(new ZodPipe(serviceAquariumQuery)) q: z.infer<typeof serviceAquariumQuery>,
    @Req() req: AppRequest,
  ) {
    return this.svc.list(req, q);
  }

  @Get(':id')
  get(@Param('id', new ZodPipe(uuid)) id: string, @Req() req: AppRequest) {
    return this.svc.get(req, id);
  }

  @Post()
  create(@Body(new ZodPipe(createServiceAquariumRequest)) body: Create, @Req() req: AppRequest) {
    return this.svc.create(req, body);
  }

  @Patch(':id')
  update(
    @Param('id', new ZodPipe(uuid)) id: string,
    @Body(new ZodPipe(updateServiceAquariumRequest)) body: Update,
    @Req() req: AppRequest,
  ) {
    return this.svc.update(req, id, body);
  }
}
