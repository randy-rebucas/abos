import {
  Body,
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
  cursorQuery,
  linkShopRequest,
  type MyShop,
  type Species,
  speciesQuery,
  type ShopLink,
  type ShopPreview,
  shopLookupQuery,
  uuid,
} from '@abos/contracts';
import type { Tx } from '@abos/database';
import { sql } from 'drizzle-orm';
import type { z } from 'zod';
import { AppError } from '../common/errors.js';
import type { AppRequest } from '../common/request.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { publishedSpecies, searchPublishedSpecies } from '../knowledge/species.js';
import { shopAiAccess } from './ai-runner.js';
import { type CustomerCtx, customerAudit, CustomerScope, idCursor, iso, isoOrNull } from './common.js';
import { myCrmLink } from './history.js';

/**
 * A customer's links to shops (ADR-036): found by the shop's code, made by the customer with a
 * confirmed email, ended by either side. A link alone shares nothing; the customer then shares
 * chosen aquariums (see aquariums.ts). The customer also sees every time a shop opened one.
 */
async function linksOf(tx: Tx, ctx: CustomerCtx, only?: string): Promise<ShopLink[]> {
  const rows = await tx.execute<{
    id: string;
    tenant_id: string;
    name: string;
    status: ShopLink['status'];
    linked_at: string;
    ended_at: string | null;
    ended_by: ShopLink['endedBy'];
    shared: { id: string; name: string }[];
  }>(sql`
    select l.id, l.tenant_id, s.name, l.status, l.linked_at, l.ended_at, l.ended_by,
           coalesce((select json_agg(json_build_object('id', a.id, 'name', a.name) order by a.name)
                     from aquarium_share_grants g join customer_aquariums a on a.id = g.aquarium_id
                     where g.link_id = l.id and g.status = 'active'), '[]') as shared
    from customer_shop_links l join app_my_linked_shops() s on s.tenant_id = l.tenant_id
    where l.user_id = ${ctx.userId}::uuid ${only ? sql`and l.id = ${only}::uuid` : sql``}
    order by l.status, s.name, l.linked_at desc`);
  return rows.map((r) => ({
    id: r.id,
    shop: { id: r.tenant_id, name: r.name },
    status: r.status,
    linkedAt: iso(r.linked_at),
    endedAt: isoOrNull(r.ended_at),
    endedBy: r.ended_by,
    sharedAquariums: r.shared,
  }));
}

async function shopByCode(tx: Tx, code: string): Promise<{ tenant_id: string; name: string }> {
  const rows = await tx.execute<{ tenant_id: string; name: string }>(
    sql`select tenant_id, name from app_shop_by_link_code(${code})`,
  );
  if (!rows[0]) throw new AppError('shop_code_invalid');
  return rows[0];
}

@Injectable()
export class CustomerShopsService {
  constructor(@Inject(CustomerScope) private readonly scope: CustomerScope) {}

  lookup(req: AppRequest, code: string): Promise<ShopPreview> {
    return this.scope.run(req, async (tx, ctx) => {
      const shop = await shopByCode(tx, code);
      const linked = await tx.execute(sql`
        select 1 from customer_shop_links
        where tenant_id = ${shop.tenant_id}::uuid and user_id = ${ctx.userId}::uuid and status = 'active'`);
      return { id: shop.tenant_id, name: shop.name, alreadyLinked: linked.length > 0 };
    });
  }

  /** The customer's links, each with its customer-record link and whether the shop's AI is open to them. */
  list(req: AppRequest): Promise<{ items: MyShop[] }> {
    return this.scope.run(req, async (tx, ctx) => {
      const items: MyShop[] = [];
      for (const l of await linksOf(tx, ctx)) {
        const active = l.status === 'active';
        items.push({
          ...l,
          crm: active ? await myCrmLink(tx, ctx, l.id) : null,
          ai: active
            ? await shopAiAccess(tx, l.id)
            : { available: false, reason: 'link_not_active', capCredits: null, usedCredits: 0 },
        });
      }
      return { items };
    });
  }

  link(req: AppRequest, code: string): Promise<ShopLink> {
    return this.scope.run(
      req,
      async (tx, ctx) => {
        const shop = await shopByCode(tx, code);
        const [row] = await tx.execute<{ id: string }>(sql`
          insert into customer_shop_links (tenant_id, user_id) values (${shop.tenant_id}::uuid, ${ctx.userId}::uuid)
          returning id`);
        await customerAudit(tx, ctx, 'customer_app.shop_linked', 'customer_shop_link', row!.id, {
          shopId: shop.tenant_id,
        });
        return (await linksOf(tx, ctx, row!.id))[0]!;
      },
      { verified: true },
    );
  }

  /** Ends the link; its shares end with it. */
  unlink(req: AppRequest, id: string): Promise<void> {
    return this.scope.run(req, async (tx, ctx) => {
      const rows = await tx.execute<{ tenant_id: string }>(sql`
        update customer_shop_links set status = 'ended', ended_by = 'customer'
        where id = ${id}::uuid and user_id = ${ctx.userId}::uuid and status = 'active'
        returning tenant_id`);
      if (!rows[0]) throw new AppError('not_found');
      await customerAudit(tx, ctx, 'customer_app.shop_unlinked', 'customer_shop_link', id, {
        shopId: rows[0].tenant_id,
      });
    });
  }

  /** Every time a shop opened one of the customer's shared aquariums, newest first. */
  accessLog(req: AppRequest, q: z.infer<typeof cursorQuery>) {
    return this.scope.run(req, async (tx, ctx) => {
      const cursor = idCursor(q.cursor);
      const rows = await tx.execute<{
        id: string;
        tenant_id: string;
        name: string;
        aquarium_id: string;
        aquarium_name: string;
        read_at: string;
      }>(sql`
        select r.id, r.tenant_id, s.name, r.aquarium_id, a.name as aquarium_name, r.read_at
        from aquarium_share_reads r
        join app_my_linked_shops() s on s.tenant_id = r.tenant_id
        join customer_aquariums a on a.id = r.aquarium_id
        where r.owner_user_id = ${ctx.userId}::uuid ${cursor ? sql`and r.id < ${cursor}::uuid` : sql``}
        order by r.id desc limit ${q.limit + 1}`);
      const page = rows.slice(0, q.limit);
      return {
        items: page.map((r) => ({
          id: r.id,
          shop: { id: r.tenant_id, name: r.name },
          aquariumId: r.aquarium_id,
          aquariumName: r.aquarium_name,
          at: iso(r.read_at),
        })),
        nextCursor: rows.length > q.limit ? (page.at(-1)?.id ?? null) : null,
      };
    });
  }

  species(req: AppRequest, q: z.infer<typeof speciesQuery>) {
    return this.scope.run(req, (tx) => searchPublishedSpecies(tx, q));
  }

  speciesOne(req: AppRequest, id: string): Promise<Species> {
    return this.scope.run(req, async (tx) => {
      const s = await publishedSpecies(tx, id);
      if (!s) throw new AppError('not_found');
      return s;
    });
  }
}

@Controller('me')
export class CustomerShopsController {
  constructor(@Inject(CustomerShopsService) private readonly svc: CustomerShopsService) {}

  @Get('shops/lookup')
  lookup(@Query(new ZodPipe(shopLookupQuery)) q: z.infer<typeof shopLookupQuery>, @Req() req: AppRequest) {
    return this.svc.lookup(req, q.code);
  }

  @Get('shops')
  list(@Req() req: AppRequest) {
    return this.svc.list(req);
  }

  @Post('shops')
  link(@Body(new ZodPipe(linkShopRequest)) body: z.infer<typeof linkShopRequest>, @Req() req: AppRequest) {
    return this.svc.link(req, body.code);
  }

  @Delete('shops/:id')
  @HttpCode(204)
  async unlink(@Param('id', new ZodPipe(uuid)) id: string, @Req() req: AppRequest) {
    await this.svc.unlink(req, id);
  }

  @Get('share-access')
  accessLog(@Query(new ZodPipe(cursorQuery)) q: z.infer<typeof cursorQuery>, @Req() req: AppRequest) {
    return this.svc.accessLog(req, q);
  }

  @Get('species')
  species(@Query(new ZodPipe(speciesQuery)) q: z.infer<typeof speciesQuery>, @Req() req: AppRequest) {
    return this.svc.species(req, q);
  }

  @Get('species/:id')
  speciesOne(@Param('id', new ZodPipe(uuid)) id: string, @Req() req: AppRequest) {
    return this.svc.speciesOne(req, id);
  }
}
