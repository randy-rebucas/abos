import { randomInt } from 'node:crypto';
import {
  Controller,
  Delete,
  Get,
  HttpCode,
  Inject,
  Injectable,
  Param,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import {
  type CustomerAppSettings,
  formatLinkCode,
  LINK_CODE_ALPHABET,
  LINK_CODE_LENGTH,
  type LinkedCustomer,
  linkedCustomerQuery,
  linkShopUrl,
  type SharedAquariumView,
  uuid,
} from '@abos/contracts';
import { appendAudit, type Tx } from '@abos/database';
import { sql } from 'drizzle-orm';
import type { z } from 'zod';
import { AppError } from '../common/errors.js';
import type { AppRequest } from '../common/request.js';
import { type TenantCtx, TenantScope } from '../common/tenant-scope.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { idCursor, iso } from './common.js';
import { aquariumDetail, maintenanceOf, testsOf } from './views.js';

/**
 * The shop's side of the customer app (ADR-036): the link code customers enter or scan, the
 * customers linked to the shop, and read-only views of the aquariums they chose to share. Opening a
 * shared aquarium is logged where its owner sees it, and audited. A shop never writes customer data.
 */
const FEATURE = { feature: 'customer_aquariums' as const };
const READ = ['customer_aquariums.read', 'customer_app.manage'] as const;

function newCode(): string {
  let s = '';
  for (let i = 0; i < LINK_CODE_LENGTH; i++) s += LINK_CODE_ALPHABET[randomInt(LINK_CODE_ALPHABET.length)];
  return s;
}

async function settingsIn(tx: Tx, ctx: TenantCtx): Promise<CustomerAppSettings> {
  const rows = await tx.execute<{ link_code: string; rotated_at: string }>(sql`
    select link_code, rotated_at from customer_app_settings where tenant_id = ${ctx.tenantId}::uuid`);
  const counts = await tx.execute<{ links: number; shared: number }>(sql`
    select (select count(*) from customer_shop_links where tenant_id = ${ctx.tenantId}::uuid and status = 'active')::int as links,
           (select count(*) from aquarium_share_grants g join customer_shop_links l on l.tenant_id = g.tenant_id and l.id = g.link_id
            where g.tenant_id = ${ctx.tenantId}::uuid and g.status = 'active' and l.status = 'active')::int as shared`);
  const r = rows[0];
  return {
    code: r ? formatLinkCode(r.link_code) : null,
    link: r ? linkShopUrl(r.link_code) : null,
    activeLinks: counts[0]!.links,
    sharedAquariums: counts[0]!.shared,
    rotatedAt: r ? iso(r.rotated_at) : null,
  };
}

@Injectable()
export class ShopCustomerAppService {
  constructor(@Inject(TenantScope) private readonly scope: TenantScope) {}

  settings(req: AppRequest) {
    return this.scope.run(req, READ, settingsIn, FEATURE);
  }

  /** Creates the code, or replaces it: the old code stops working; existing links stay. */
  rotateCode(req: AppRequest): Promise<CustomerAppSettings> {
    return this.scope.run(
      req,
      'customer_app.manage',
      async (tx, ctx) => {
        const code = newCode();
        await tx.execute(sql`
          insert into customer_app_settings (tenant_id, link_code) values (${ctx.tenantId}::uuid, ${code})
          on conflict (tenant_id) do update set link_code = excluded.link_code, rotated_at = now()`);
        await appendAudit(tx, {
          tenantId: ctx.tenantId,
          actorUserId: ctx.userId,
          action: 'customer_app.code_rotated',
          entityType: 'customer_app_settings',
          ip: ctx.ip,
        });
        return settingsIn(tx, ctx);
      },
      FEATURE,
    );
  }

  customers(req: AppRequest, q: z.infer<typeof linkedCustomerQuery>) {
    return this.scope.run(
      req,
      READ,
      async (tx, ctx) => {
        const cursor = idCursor(q.cursor);
        const term = q.q ? `%${q.q.replace(/[\\%_]/g, (c) => `\\${c}`)}%` : null;
        const rows = await tx.execute<{
          id: string;
          name: string;
          email: string;
          linked_at: string;
          aquariums: {
            id: string;
            name: string;
            waterType: LinkedCustomer['aquariums'][number]['waterType'];
            grantedAt: string;
          }[];
        }>(sql`
          select l.id, u.name, u.email, l.linked_at,
                 coalesce((select json_agg(json_build_object('id', a.id, 'name', a.name, 'waterType', a.water_type,
                                                             'grantedAt', g.granted_at) order by a.name)
                           from aquarium_share_grants g join customer_aquariums a on a.id = g.aquarium_id
                           where g.tenant_id = l.tenant_id and g.link_id = l.id and g.status = 'active'), '[]') as aquariums
          from customer_shop_links l join users u on u.id = l.user_id
          where l.tenant_id = ${ctx.tenantId}::uuid and l.status = 'active'
            ${term ? sql`and (u.name ilike ${term} or u.email ilike ${term})` : sql``}
            ${cursor ? sql`and l.id < ${cursor}::uuid` : sql``}
          order by l.id desc limit ${q.limit + 1}`);
        const page = rows.slice(0, q.limit);
        return {
          items: page.map((r): LinkedCustomer => ({
            linkId: r.id,
            name: r.name,
            email: r.email,
            linkedAt: iso(r.linked_at),
            aquariums: r.aquariums.map((a) => ({ ...a, grantedAt: iso(a.grantedAt) })),
          })),
          nextCursor: rows.length > q.limit ? (page.at(-1)?.id ?? null) : null,
        };
      },
      FEATURE,
    );
  }

  /** The shop ends a customer's link; their shares end and the customer is told. */
  endLink(req: AppRequest, linkId: string): Promise<void> {
    return this.scope.run(
      req,
      'customer_app.manage',
      async (tx, ctx) => {
        const rows = await tx.execute(sql`
          update customer_shop_links set status = 'ended', ended_by = 'shop'
          where id = ${linkId}::uuid and tenant_id = ${ctx.tenantId}::uuid and status = 'active' returning id`);
        if (!rows[0]) throw new AppError('not_found');
        await appendAudit(tx, {
          tenantId: ctx.tenantId,
          actorUserId: ctx.userId,
          action: 'customer_app.link_ended',
          entityType: 'customer_shop_link',
          entityId: linkId,
          ip: ctx.ip,
        });
      },
      FEATURE,
    );
  }

  /** A shared aquarium, read-only; each opening is logged for its owner and audited. */
  aquarium(req: AppRequest, id: string): Promise<SharedAquariumView> {
    return this.scope.run(
      req,
      'customer_aquariums.read',
      async (tx, ctx) => {
        const grants = await tx.execute<{ id: string; link_id: string; user_id: string; name: string }>(sql`
          select g.id, g.link_id, g.user_id, u.name
          from aquarium_share_grants g
          join customer_shop_links l on l.tenant_id = g.tenant_id and l.id = g.link_id
          join users u on u.id = g.user_id
          where g.tenant_id = ${ctx.tenantId}::uuid and g.aquarium_id = ${id}::uuid
            and g.status = 'active' and l.status = 'active'`);
        const grant = grants[0];
        const detail = grant ? await aquariumDetail(tx, id, false) : null;
        if (!grant || !detail) throw new AppError('not_found');
        await tx.execute(sql`
          insert into aquarium_share_reads (tenant_id, owner_user_id, aquarium_id, grant_id, actor_user_id)
          values (${ctx.tenantId}::uuid, ${grant.user_id}::uuid, ${id}::uuid, ${grant.id}::uuid, ${ctx.userId}::uuid)`);
        await appendAudit(tx, {
          tenantId: ctx.tenantId,
          actorUserId: ctx.userId,
          action: 'customer_aquarium.viewed',
          entityType: 'customer_aquarium',
          entityId: id,
          metadata: { grantId: grant.id },
          ip: ctx.ip,
        });
        const { shares: _shares, sharedWith: _shared, ...rest } = detail;
        return {
          ...rest,
          owner: { linkId: grant.link_id, name: grant.name },
          recentTests: (await testsOf(tx, id, { limit: 10 }, detail.water)).items,
          recentMaintenance: (await maintenanceOf(tx, id, { limit: 10 })).items,
        };
      },
      FEATURE,
    );
  }
}

@Controller('customer-app')
export class ShopCustomerAppController {
  constructor(@Inject(ShopCustomerAppService) private readonly svc: ShopCustomerAppService) {}

  @Get('settings')
  settings(@Req() req: AppRequest) {
    return this.svc.settings(req);
  }

  @Post('settings/code')
  rotateCode(@Req() req: AppRequest) {
    return this.svc.rotateCode(req);
  }

  @Get('customers')
  customers(
    @Query(new ZodPipe(linkedCustomerQuery)) q: z.infer<typeof linkedCustomerQuery>,
    @Req() req: AppRequest,
  ) {
    return this.svc.customers(req, q);
  }

  @Delete('customers/:linkId')
  @HttpCode(204)
  async endLink(@Param('linkId', new ZodPipe(uuid)) linkId: string, @Req() req: AppRequest) {
    await this.svc.endLink(req, linkId);
  }

  @Get('aquariums/:id')
  aquarium(@Param('id', new ZodPipe(uuid)) id: string, @Req() req: AppRequest) {
    return this.svc.aquarium(req, id);
  }
}
