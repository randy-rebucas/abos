import { randomInt } from 'node:crypto';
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
  type CrmDecisionResult,
  cursorQuery,
  decideCrmLinkRequest,
  formatDocNo,
  formatMemberCode,
  LINK_CODE_ALPHABET,
  type MemberCard,
  MEMBER_CODE_LENGTH,
  type MyCrmLink,
  type MyLoyalty,
  type PurchaseDetail,
  type PurchaseSummary,
  uuid,
} from '@abos/contracts';
import type { Tx } from '@abos/database';
import { sql } from 'drizzle-orm';
import type { z } from 'zod';
import { AppError } from '../common/errors.js';
import type { AppRequest } from '../common/request.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { type CustomerCtx, customerAudit, CustomerScope, idCursor, iso, isoOrNull } from './common.js';

export function newMemberCode(): string {
  let s = 'M';
  for (let i = 0; i < MEMBER_CODE_LENGTH; i++) s += LINK_CODE_ALPHABET[randomInt(LINK_CODE_ALPHABET.length)];
  return s;
}

/** The open (proposed or linked) CRM link on one of the caller's shop links, if any. */
export async function myCrmLink(tx: Tx, ctx: CustomerCtx, linkId: string): Promise<MyCrmLink | null> {
  const rows = await tx.execute<{
    id: string;
    status: MyCrmLink['status'];
    proposed_at: string;
    decided_at: string | null;
    code: string | null;
    name: string | null;
  }>(sql`
    select k.id, k.status, k.proposed_at, k.decided_at, c.code, c.name
    from customer_crm_links k
    left join lateral (select * from app_crm_record_label(k.id)) c on true
    where k.link_id = ${linkId}::uuid and k.user_id = ${ctx.userId}::uuid and k.status in ('proposed','linked')`);
  const r = rows[0];
  if (!r) return null;
  return {
    id: r.id,
    status: r.status,
    customerCode: r.code ?? '',
    customerName: r.name ?? '',
    proposedAt: iso(r.proposed_at),
    decidedAt: isoOrNull(r.decided_at),
  };
}

type PurchaseRow = Omit<PurchaseSummary, 'invoiceNumber'> & { invoiceNo: number };

function summaryOf(r: PurchaseRow): PurchaseSummary {
  return {
    id: r.id,
    invoiceNumber: formatDocNo(Number(r.invoiceNo)),
    soldAt: iso(r.soldAt),
    branchName: r.branchName,
    currency: r.currency,
    total: Number(r.total),
    status: r.status,
    items: Number(r.items),
    pointsEarned: Number(r.pointsEarned),
    pointsRedeemed: Number(r.pointsRedeemed),
    refunded: Number(r.refunded),
  };
}

/**
 * The customer's side of a shop's customer record (Milestone 10b, ADR-037): approve or decline the
 * shop's request, end the link, the member card the cashier scans, and the record's purchases and
 * points. Every read goes through app_my_* functions that check an active shop link and an approved
 * CRM link and return only what a receipt shows.
 */
@Injectable()
export class CustomerHistoryService {
  constructor(@Inject(CustomerScope) private readonly scope: CustomerScope) {}

  decide(req: AppRequest, id: string, accept: boolean): Promise<CrmDecisionResult> {
    return this.scope.run(
      req,
      async (tx, ctx) => {
        const rows = await tx.execute<{ status: string; link_id: string; tenant_id: string }>(sql`
          select app_crm_link_decide(${id}::uuid, ${accept}, ${accept ? newMemberCode() : null}) as status,
                 (select link_id from customer_crm_links where id = ${id}::uuid) as link_id,
                 (select tenant_id from customer_crm_links where id = ${id}::uuid) as tenant_id`);
        const r = rows[0]!;
        await customerAudit(
          tx,
          ctx,
          accept ? 'customer_app.crm_linked' : 'customer_app.crm_declined',
          'customer_crm_link',
          id,
          {
            shopId: r.tenant_id,
          },
        );
        return {
          status: r.status as CrmDecisionResult['status'],
          crm: accept ? await myCrmLink(tx, ctx, r.link_id) : null,
        };
      },
      { verified: true },
    );
  }

  end(req: AppRequest, id: string): Promise<void> {
    return this.scope.run(req, async (tx, ctx) => {
      const rows = await tx.execute<{ tenant_id: string }>(sql`
        select tenant_id from customer_crm_links where id = ${id}::uuid and user_id = ${ctx.userId}::uuid`);
      if (!rows[0]) throw new AppError('not_found');
      await tx.execute(sql`select app_crm_link_end(${id}::uuid, 'customer')`);
      await customerAudit(tx, ctx, 'customer_app.crm_unlinked', 'customer_crm_link', id, {
        shopId: rows[0].tenant_id,
      });
    });
  }

  card(req: AppRequest, linkId: string): Promise<MemberCard> {
    return this.scope.run(req, (tx, ctx) => this.cardIn(tx, ctx, linkId));
  }

  /** A new member code; the old one stops working at the till. */
  newCard(req: AppRequest, linkId: string): Promise<MemberCard> {
    return this.scope.run(req, async (tx, ctx) => {
      const crm = await myCrmLink(tx, ctx, linkId);
      if (!crm || crm.status !== 'linked') throw new AppError('not_found');
      await tx.execute(sql`select app_crm_link_new_member_code(${crm.id}::uuid, ${newMemberCode()})`);
      await customerAudit(tx, ctx, 'customer_app.member_code_replaced', 'customer_crm_link', crm.id);
      return this.cardIn(tx, ctx, linkId);
    });
  }

  private async cardIn(tx: Tx, ctx: CustomerCtx, linkId: string): Promise<MemberCard> {
    const rows = await tx.execute<{
      code: string;
      tenant_id: string;
      shop: string;
      customer_code: string;
      customer_name: string;
    }>(sql`
      select k.member_code as code, k.tenant_id, s.name as shop, c.code as customer_code, c.name as customer_name
      from customer_crm_links k
      join customer_shop_links l on l.tenant_id = k.tenant_id and l.id = k.link_id and l.status = 'active'
      join app_my_linked_shops() s on s.tenant_id = k.tenant_id
      cross join lateral app_crm_record_label(k.id) c
      where k.link_id = ${linkId}::uuid and k.user_id = ${ctx.userId}::uuid and k.status = 'linked'`);
    const r = rows[0];
    if (!r) throw new AppError('not_found', 'No linked customer record at this shop.');
    return {
      shop: { id: r.tenant_id, name: r.shop },
      customerCode: r.customer_code,
      customerName: r.customer_name,
      code: formatMemberCode(r.code),
      qr: r.code,
    };
  }

  purchases(req: AppRequest, linkId: string, q: z.infer<typeof cursorQuery>) {
    return this.scope.run(req, async (tx) => {
      const cursor = idCursor(q.cursor);
      const rows = await tx.execute<{ p: PurchaseRow }>(
        sql`select p from app_my_purchases(${linkId}::uuid, ${cursor}::uuid, ${q.limit + 1}) p`,
      );
      const page = rows.slice(0, q.limit).map((r) => summaryOf(r.p));
      return { items: page, nextCursor: rows.length > q.limit ? (page.at(-1)?.id ?? null) : null };
    });
  }

  purchase(req: AppRequest, linkId: string, saleId: string): Promise<PurchaseDetail> {
    return this.scope.run(req, async (tx) => {
      const rows = await tx.execute<{
        p: PurchaseRow & {
          subtotal: number;
          discountTotal: number;
          vatAmount: number;
          lines: PurchaseDetail['lines'];
          payments: PurchaseDetail['payments'];
          returns: (Omit<PurchaseDetail['returns'][number], 'returnNumber'> & { returnNo: number })[];
        };
      }>(sql`select app_my_purchase(${linkId}::uuid, ${saleId}::uuid) as p`);
      const p = rows[0]!.p;
      return {
        ...summaryOf(p),
        subtotal: Number(p.subtotal),
        discountTotal: Number(p.discountTotal),
        vatAmount: Number(p.vatAmount),
        lines: p.lines.map((l) => ({
          ...l,
          quantity: Number(l.quantity),
          unitPrice: Number(l.unitPrice),
          discount: Number(l.discount),
          net: Number(l.net),
        })),
        payments: p.payments.map((x) => ({ method: x.method, amount: Number(x.amount) })),
        returns: p.returns.map((r) => ({
          id: r.id,
          returnNumber: formatDocNo(Number(r.returnNo)),
          at: iso(r.at),
          reason: r.reason,
          refundTotal: Number(r.refundTotal),
          lines: r.lines.map((l) => ({ ...l, quantity: Number(l.quantity), amount: Number(l.amount) })),
        })),
      };
    });
  }

  loyalty(req: AppRequest, linkId: string, q: z.infer<typeof cursorQuery>): Promise<MyLoyalty> {
    return this.scope.run(req, async (tx) => {
      const cursor = idCursor(q.cursor);
      const rows = await tx.execute<{
        l: Omit<MyLoyalty, 'items' | 'nextCursor' | 'value'> & {
          items: (Omit<MyLoyalty['items'][number], 'invoiceNumber'> & { invoiceNo: number | null })[];
        };
      }>(sql`select app_my_loyalty(${linkId}::uuid, ${cursor}::uuid, ${q.limit + 1}) as l`);
      const l = rows[0]!.l;
      const page = l.items.slice(0, q.limit);
      const points = Number(l.points);
      return {
        enabled: l.enabled,
        points,
        value: points * Number(l.pointValue),
        currency: l.currency,
        expiringSoon: Number(l.expiringSoon),
        earnAmount: Number(l.earnAmount),
        pointValue: Number(l.pointValue),
        items: page.map((t) => ({
          id: t.id,
          kind: t.kind,
          points: Number(t.points),
          saleId: t.saleId,
          invoiceNumber: t.invoiceNo === null ? null : formatDocNo(Number(t.invoiceNo)),
          expiresAt: isoOrNull(t.expiresAt),
          at: iso(t.at),
        })),
        nextCursor: l.items.length > q.limit ? (page.at(-1)?.id ?? null) : null,
      };
    });
  }
}

@Controller('me')
export class CustomerHistoryController {
  constructor(@Inject(CustomerHistoryService) private readonly svc: CustomerHistoryService) {}

  @Post('crm-links/:id/decision')
  @HttpCode(200)
  decide(
    @Param('id', new ZodPipe(uuid)) id: string,
    @Body(new ZodPipe(decideCrmLinkRequest)) body: z.infer<typeof decideCrmLinkRequest>,
    @Req() req: AppRequest,
  ) {
    return this.svc.decide(req, id, body.accept);
  }

  @Delete('crm-links/:id')
  @HttpCode(204)
  async end(@Param('id', new ZodPipe(uuid)) id: string, @Req() req: AppRequest) {
    await this.svc.end(req, id);
  }

  @Get('shops/:linkId/member-card')
  card(@Param('linkId', new ZodPipe(uuid)) linkId: string, @Req() req: AppRequest) {
    return this.svc.card(req, linkId);
  }

  @Post('shops/:linkId/member-card')
  @HttpCode(200)
  newCard(@Param('linkId', new ZodPipe(uuid)) linkId: string, @Req() req: AppRequest) {
    return this.svc.newCard(req, linkId);
  }

  @Get('shops/:linkId/purchases')
  purchases(
    @Param('linkId', new ZodPipe(uuid)) linkId: string,
    @Query(new ZodPipe(cursorQuery)) q: z.infer<typeof cursorQuery>,
    @Req() req: AppRequest,
  ) {
    return this.svc.purchases(req, linkId, q);
  }

  @Get('shops/:linkId/purchases/:saleId')
  purchase(
    @Param('linkId', new ZodPipe(uuid)) linkId: string,
    @Param('saleId', new ZodPipe(uuid)) saleId: string,
    @Req() req: AppRequest,
  ) {
    return this.svc.purchase(req, linkId, saleId);
  }

  @Get('shops/:linkId/loyalty')
  loyalty(
    @Param('linkId', new ZodPipe(uuid)) linkId: string,
    @Query(new ZodPipe(cursorQuery)) q: z.infer<typeof cursorQuery>,
    @Req() req: AppRequest,
  ) {
    return this.svc.loyalty(req, linkId, q);
  }
}
