import { Body, Controller, Get, HttpCode, Inject, Injectable, Param, Post, Query, Req } from '@nestjs/common';
import {
  BUYER_INVITE_DAYS,
  type BuyerInvitation,
  buyerInvitation,
  invitationToken,
  inviteBuyerRequest,
  uuid,
  type WholesaleBuyer,
  wholesaleBuyerQuery,
  type WholesaleBuyerStatus,
} from '@abos/contracts';
import { emitEvent, type Tx } from '@abos/database';
import { deriveToken, hashToken } from '@abos/security';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import type { AppConfig } from '../config.js';
import { Public, RateLimit } from '../common/decorators.js';
import { AppError } from '../common/errors.js';
import type { AppRequest } from '../common/request.js';
import { type TenantCtx, TenantScope } from '../common/tenant-scope.js';
import { CONFIG } from '../common/tokens.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { commerceAudit, iso, isoOrNull, StoreScope } from './common.js';

type BuyerQuery = z.infer<typeof wholesaleBuyerQuery>;

type BuyerRow = {
  id: string;
  customer_id: string;
  customer_code: string;
  customer_name: string;
  email: string;
  user_id: string | null;
  user_name: string | null;
  status: WholesaleBuyerStatus;
  invited_at: string;
  invited_by: string | null;
  expires_at: string | null;
  accepted_at: string | null;
};

const MANAGE = 'wholesale_buyers.manage';
const READ = ['wholesale_buyers.manage', 'customers.read'] as const;

/** The invitation token for a buyer row and its expiry (re-derived by the worker for the email). */
export function buyerInvitationToken(secret: string, buyerId: string, expiresAt: string): string {
  return deriveToken(secret, 'buyer_invitation', `${buyerId}:${new Date(expiresAt).toISOString()}`);
}

function view(r: BuyerRow): WholesaleBuyer {
  const expired = r.status === 'invited' && r.expires_at !== null && new Date(r.expires_at) <= new Date();
  return {
    id: r.id,
    customer: { id: r.customer_id, code: r.customer_code, name: r.customer_name },
    email: r.email,
    user: r.user_id ? { id: r.user_id, name: r.user_name ?? '' } : null,
    status: expired ? 'expired' : r.status,
    invitedAt: iso(r.invited_at),
    invitedBy: r.invited_by,
    expiresAt: isoOrNull(r.expires_at),
    acceptedAt: isoOrNull(r.accepted_at),
  };
}

/**
 * Wholesale buyers (Milestone 11c, ADR-040): people a shop invites to order online for one of its
 * wholesale customers. The shop needs both plan features; the invitation is a link whose token only
 * the email holds (the database keeps its hash).
 */
@Injectable()
export class WholesaleBuyersService {
  constructor(
    @Inject(TenantScope) private readonly scope: TenantScope,
    @Inject(StoreScope) private readonly store: StoreScope,
    @Inject(CONFIG) private readonly config: AppConfig,
  ) {}

  private async requireStore(tx: Tx): Promise<void> {
    const rows = await tx.execute<{ ok: boolean }>(sql`select app_has_feature('ecommerce') as ok`);
    if (!rows[0]?.ok) throw new AppError('feature_not_in_plan', undefined, { feature: 'ecommerce' });
  }

  private select(tx: Tx, ctx: TenantCtx, where: ReturnType<typeof sql>, limit = 1) {
    return tx.execute<BuyerRow>(sql`
      select wb.id, wb.customer_id, c.code as customer_code, c.name as customer_name, wb.email, wb.user_id,
             u.name as user_name, wb.status, wb.invited_at, iu.name as invited_by, wb.expires_at, wb.accepted_at
      from wholesale_buyers wb
      join customers c on c.id = wb.customer_id
      left join users u on u.id = wb.user_id
      left join users iu on iu.id = wb.invited_by
      where wb.tenant_id = ${ctx.tenantId}::uuid ${where}
      order by wb.id desc
      limit ${limit}`);
  }

  private async one(tx: Tx, ctx: TenantCtx, id: string): Promise<WholesaleBuyer> {
    const r = (await this.select(tx, ctx, sql`and wb.id = ${id}::uuid`))[0];
    if (!r) throw new AppError('not_found');
    return view(r);
  }

  list(req: AppRequest, q: BuyerQuery) {
    return this.scope.run(
      req,
      [...READ],
      async (tx, ctx) => {
        const before = q.cursor ? uuid.parse(q.cursor) : null;
        const rows = await this.select(
          tx,
          ctx,
          sql`${q.customerId ? sql`and wb.customer_id = ${q.customerId}::uuid` : sql``}
              ${
                q.status === 'expired'
                  ? sql`and wb.status = 'invited' and wb.expires_at <= now()`
                  : q.status === 'invited'
                    ? sql`and wb.status = 'invited' and wb.expires_at > now()`
                    : q.status
                      ? sql`and wb.status = ${q.status}`
                      : sql``
              }
              ${before ? sql`and wb.id < ${before}::uuid` : sql``}`,
          q.limit + 1,
        );
        const page = rows.slice(0, q.limit);
        return {
          items: page.map(view),
          nextCursor: rows.length > q.limit ? page[page.length - 1]!.id : null,
        };
      },
      { feature: 'wholesale' },
    );
  }

  private async sendInvite(
    tx: Tx,
    ctx: TenantCtx,
    buyerId: string,
    expiresAt: string,
    action: string,
  ): Promise<void> {
    const info = await tx.execute<{ email: string; business: string; shop: string; inviter: string }>(sql`
      select wb.email, c.name as business, coalesce(s.display_name, t.name) as shop, u.name as inviter
      from wholesale_buyers wb join customers c on c.id = wb.customer_id join tenants t on t.id = wb.tenant_id
      left join storefront_settings s on s.tenant_id = wb.tenant_id
      join users u on u.id = ${ctx.userId}::uuid
      where wb.id = ${buyerId}::uuid`);
    const i = info[0]!;
    await emitEvent(tx, ctx.tenantId, 'wholesale_buyer.invited', {
      buyerId,
      email: i.email,
      shopName: i.shop,
      business: i.business,
      inviterName: i.inviter,
      expiresAt,
    });
    await commerceAudit(tx, ctx, action, 'wholesale_buyer', buyerId, { expiresAt });
  }

  invite(req: AppRequest, input: z.infer<typeof inviteBuyerRequest>): Promise<WholesaleBuyer> {
    return this.scope.run(
      req,
      MANAGE,
      async (tx, ctx) => {
        await this.requireStore(tx);
        const c = await tx.execute<{ id: string; status: string }>(sql`
          select id, status from customers where tenant_id = ${ctx.tenantId}::uuid and id = ${input.customerId}::uuid`);
        if (!c[0]) throw new AppError('not_found', 'Customer not found.');
        if (c[0].status !== 'active') throw new AppError('validation_failed', 'The customer is archived.');
        const open = await tx.execute<{ id: string }>(sql`
          select id from wholesale_buyers where tenant_id = ${ctx.tenantId}::uuid and customer_id = ${input.customerId}::uuid
            and lower(email) = lower(${input.email}) and status in ('invited', 'active')`);
        if (open[0])
          throw new AppError(
            'buyer_exists',
            'This address is already invited or ordering for this customer.',
            {
              buyerId: open[0].id,
            },
          );
        const expiresAt = new Date(Date.now() + BUYER_INVITE_DAYS * 86_400_000).toISOString();
        const ids = await tx.execute<{ id: string }>(sql`select app_uuid_v7() as id`);
        const id = ids[0]!.id;
        await tx.execute(sql`
          insert into wholesale_buyers (id, tenant_id, customer_id, email, status, token_hash, invited_by, expires_at)
          values (${id}::uuid, ${ctx.tenantId}::uuid, ${input.customerId}::uuid, ${input.email}, 'invited',
            ${hashToken(buyerInvitationToken(this.config.TOKEN_SECRET, id, expiresAt))}, ${ctx.userId}::uuid,
            ${expiresAt}::timestamptz)`);
        await this.sendInvite(tx, ctx, id, expiresAt, 'wholesale_buyer.invited');
        return this.one(tx, ctx, id);
      },
      { feature: 'wholesale' },
    );
  }

  /** A new link and date for an open invitation (the old link stops working). */
  resend(req: AppRequest, id: string): Promise<WholesaleBuyer> {
    return this.scope.run(
      req,
      MANAGE,
      async (tx, ctx) => {
        await this.requireStore(tx);
        const cur = await tx.execute<{ status: string }>(sql`
          select status from wholesale_buyers where tenant_id = ${ctx.tenantId}::uuid and id = ${id}::uuid for update`);
        if (!cur[0]) throw new AppError('not_found');
        if (cur[0].status !== 'invited')
          throw new AppError('invalid_status', 'Only open invitations are re-sent.');
        const expiresAt = new Date(Date.now() + BUYER_INVITE_DAYS * 86_400_000).toISOString();
        await tx.execute(sql`
          update wholesale_buyers set token_hash = ${hashToken(buyerInvitationToken(this.config.TOKEN_SECRET, id, expiresAt))},
            expires_at = ${expiresAt}::timestamptz where id = ${id}::uuid`);
        await this.sendInvite(tx, ctx, id, expiresAt, 'wholesale_buyer.reinvited');
        return this.one(tx, ctx, id);
      },
      { feature: 'wholesale' },
    );
  }

  /** Removes a buyer (or withdraws an invitation). Their open orders stay; new ones are retail. */
  revoke(req: AppRequest, id: string): Promise<WholesaleBuyer> {
    return this.scope.run(
      req,
      MANAGE,
      async (tx, ctx) => {
        const rows = await tx.execute<{ id: string }>(sql`
          update wholesale_buyers set status = 'revoked'
          where tenant_id = ${ctx.tenantId}::uuid and id = ${id}::uuid and status in ('invited', 'active')
          returning id`);
        if (!rows[0]) {
          await this.one(tx, ctx, id);
          throw new AppError('invalid_status', 'This buyer is not active or invited.');
        }
        await commerceAudit(tx, ctx, 'wholesale_buyer.revoked', 'wholesale_buyer', id);
        return this.one(tx, ctx, id);
      },
      { feature: 'wholesale' },
    );
  }

  // The invited person -----------------------------------------------------------------------------------

  invitation(token: string): Promise<BuyerInvitation> {
    return this.store.anonymous(async (tx) => {
      const rows = await tx.execute<{ v: unknown }>(
        sql`select app_buyer_invitation(${hashToken(token)}) as v`,
      );
      if (!rows[0]?.v) throw new AppError('invitation_invalid');
      return buyerInvitation.parse(rows[0].v);
    });
  }

  decide(req: AppRequest, token: string, accept: boolean): Promise<{ status: string; slug: string | null }> {
    return this.store.buyer(
      req,
      async (tx) => {
        const rows = await tx.execute<{ v: { status: string; slug: string | null } }>(
          sql`select app_buyer_invitation_decide(${hashToken(token)}, ${accept}) as v`,
        );
        return rows[0]!.v;
      },
      { verified: true },
    );
  }
}

@Controller('wholesale-buyers')
export class WholesaleBuyersController {
  constructor(@Inject(WholesaleBuyersService) private readonly svc: WholesaleBuyersService) {}

  @Get()
  list(@Query(new ZodPipe(wholesaleBuyerQuery)) q: BuyerQuery, @Req() req: AppRequest) {
    return this.svc.list(req, q);
  }

  @Post()
  invite(
    @Body(new ZodPipe(inviteBuyerRequest)) body: z.infer<typeof inviteBuyerRequest>,
    @Req() req: AppRequest,
  ) {
    return this.svc.invite(req, body);
  }

  @Post(':id/resend')
  @HttpCode(200)
  resend(@Param('id', new ZodPipe(uuid)) id: string, @Req() req: AppRequest) {
    return this.svc.resend(req, id);
  }

  @Post(':id/revoke')
  @HttpCode(200)
  revoke(@Param('id', new ZodPipe(uuid)) id: string, @Req() req: AppRequest) {
    return this.svc.revoke(req, id);
  }
}

@Controller('buyer-invitations')
export class BuyerInvitationsController {
  constructor(@Inject(WholesaleBuyersService) private readonly svc: WholesaleBuyersService) {}

  @Public()
  @RateLimit({ name: 'buyer-invitation', limit: 30, windowSeconds: 600, by: 'ip' })
  @Get(':token')
  show(@Param('token', new ZodPipe(invitationToken)) token: string) {
    return this.svc.invitation(token);
  }

  @RateLimit({ name: 'buyer-invitation-decide', limit: 20, windowSeconds: 600, by: 'user' })
  @Post(':token/accept')
  @HttpCode(200)
  accept(@Param('token', new ZodPipe(invitationToken)) token: string, @Req() req: AppRequest) {
    return this.svc.decide(req, token, true);
  }

  @RateLimit({ name: 'buyer-invitation-decide', limit: 20, windowSeconds: 600, by: 'user' })
  @Post(':token/decline')
  @HttpCode(200)
  decline(@Param('token', new ZodPipe(invitationToken)) token: string, @Req() req: AppRequest) {
    return this.svc.decide(req, token, false);
  }
}
