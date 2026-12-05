import { Body, Controller, Get, Inject, Injectable, Param, Post, Query, Req } from '@nestjs/common';
import {
  formatDocNo,
  TENDER_METHODS,
  type XReading,
  type ZReading,
  zReadingQuery,
  zReadingRequest,
  uuid,
} from '@abos/contracts';
import { appendAudit, emitEvent, type Tx } from '@abos/database';
import { type SQL, sql } from 'drizzle-orm';
import type { z } from 'zod';
import { RequireIdempotency } from '../common/decorators.js';
import { AppError } from '../common/errors.js';
import type { AppRequest } from '../common/request.js';
import { type TenantCtx, TenantScope } from '../common/tenant-scope.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { idCursor } from '../inventory/ledger.js';
import { businessDate, iso, loadSettings, loadTerminal, nextPosNumber, POS } from './common.js';

type Method = (typeof TENDER_METHODS)[number];

export interface Totals {
  currency: string;
  salesCount: number;
  firstInvoiceNumber: string | null;
  lastInvoiceNumber: string | null;
  grossSales: number;
  discountTotal: number;
  seniorDiscount: number;
  pwdDiscount: number;
  vatExemption: number;
  voidCount: number;
  voidTotal: number;
  returnCount: number;
  returnTotal: number;
  netSales: number;
  vatableSales: number;
  vatAmount: number;
  vatExemptSales: number;
  zeroRatedSales: number;
  payments: { method: Method; amount: number }[];
}

/**
 * Reading totals over a set of sales and returns (BIR X and Z readings, ADR-022). Voided sales
 * are counted apart and left out of every other figure; returns are subtracted:
 *   netSales = grossSales − discountTotal − vatExemption − returnTotal
 * `saleScope` and `returnScope` are SQL conditions on aliases `s` (sales) and `r` (sale_returns).
 */
export async function readingTotals(
  tx: Tx,
  ctx: TenantCtx,
  saleScope: SQL,
  returnScope: SQL,
): Promise<Totals> {
  const settings = await loadSettings(tx, ctx);
  const s = (
    await tx.execute<Record<string, string | null>>(sql`
      select count(*) filter (where s.status = 'completed') as sales_count,
             min(s.invoice_no) as first_no, max(s.invoice_no) as last_no,
             coalesce(sum(s.subtotal) filter (where s.status = 'completed'), 0) as gross,
             coalesce(sum(s.discount_total) filter (where s.status = 'completed'), 0) as discount,
             coalesce(sum(s.sc_pwd_discount) filter (where s.status = 'completed' and s.sc_pwd_kind = 'senior'), 0) as senior,
             coalesce(sum(s.sc_pwd_discount) filter (where s.status = 'completed' and s.sc_pwd_kind = 'pwd'), 0) as pwd,
             coalesce(sum(s.vat_exemption) filter (where s.status = 'completed'), 0) as vat_exemption,
             count(*) filter (where s.status = 'voided') as void_count,
             coalesce(sum(s.total) filter (where s.status = 'voided'), 0) as void_total,
             coalesce(sum(s.total) filter (where s.status = 'completed'), 0) as total,
             coalesce(sum(s.vatable_sales) filter (where s.status = 'completed'), 0) as vatable,
             coalesce(sum(s.vat_amount) filter (where s.status = 'completed'), 0) as vat,
             coalesce(sum(s.vat_exempt_sales) filter (where s.status = 'completed'), 0) as exempt,
             coalesce(sum(s.zero_rated_sales) filter (where s.status = 'completed'), 0) as zero
      from sales s where s.tenant_id = ${ctx.tenantId}::uuid and ${saleScope}`)
  )[0]!;
  const r = (
    await tx.execute<Record<string, string>>(sql`
      select count(*) as n, coalesce(sum(r.refund_total), 0) as total,
             coalesce(sum(r.vatable_sales), 0) as vatable, coalesce(sum(r.vat_amount), 0) as vat,
             coalesce(sum(r.vat_exempt_sales), 0) as exempt, coalesce(sum(r.zero_rated_sales), 0) as zero
      from sale_returns r where r.tenant_id = ${ctx.tenantId}::uuid and ${returnScope}`)
  )[0]!;
  const pays = await tx.execute<{ method: Method; amount: string }>(sql`
    select method, sum(amount) as amount from (
      select p.method, p.amount from sale_payments p join sales s on s.id = p.sale_id
      where s.tenant_id = ${ctx.tenantId}::uuid and s.status = 'completed' and ${saleScope}
      union all
      select r.refund_method, -(r.refund_total - r.points_refund - r.account_refund) from sale_returns r
      where r.tenant_id = ${ctx.tenantId}::uuid and ${returnScope}
        and (r.refund_total = 0 or r.refund_total > r.points_refund + r.account_refund)
      union all
      select 'points', -r.points_refund from sale_returns r
      where r.tenant_id = ${ctx.tenantId}::uuid and r.points_refund > 0 and ${returnScope}
      union all
      select 'account', -r.account_refund from sale_returns r
      where r.tenant_id = ${ctx.tenantId}::uuid and r.account_refund > 0 and ${returnScope}
    ) x group by method`);
  const n = (v: string | null | undefined) => Number(v ?? 0);
  const byMethod = new Map(pays.map((p) => [p.method, n(p.amount)]));
  return {
    currency: settings.currency,
    salesCount: n(s.sales_count),
    firstInvoiceNumber: s.first_no ? formatDocNo(n(s.first_no)) : null,
    lastInvoiceNumber: s.last_no ? formatDocNo(n(s.last_no)) : null,
    grossSales: n(s.gross),
    discountTotal: n(s.discount),
    seniorDiscount: n(s.senior),
    pwdDiscount: n(s.pwd),
    vatExemption: n(s.vat_exemption),
    voidCount: n(s.void_count),
    voidTotal: n(s.void_total),
    returnCount: n(r.n),
    returnTotal: n(r.total),
    netSales: n(s.total) - n(r.total),
    vatableSales: n(s.vatable) - n(r.vatable),
    vatAmount: n(s.vat) - n(r.vat),
    vatExemptSales: n(s.exempt) - n(r.exempt),
    zeroRatedSales: n(s.zero) - n(r.zero),
    payments: TENDER_METHODS.filter((m) => byMethod.has(m)).map((m) => ({
      method: m,
      amount: byMethod.get(m)!,
    })),
  };
}

/** Cash in the drawer of one session: float + cash sales − cash refunds + pay-ins − pay-outs. */
export async function cashOf(tx: Tx, ctx: TenantCtx, sessionId: string) {
  const rows = await tx.execute<Record<string, string>>(sql`
    select cs.opening_float as float,
           (select coalesce(sum(p.amount), 0) from sale_payments p join sales s on s.id = p.sale_id
             where s.session_id = cs.id and s.status = 'completed' and p.method = 'cash') as cash_sales,
           (select coalesce(sum(r.refund_total - r.points_refund - r.account_refund), 0) from sale_returns r
             where r.session_id = cs.id and r.refund_method = 'cash') as cash_refunds,
           (select coalesce(sum(m.amount), 0) from cash_movements m where m.session_id = cs.id and m.kind = 'pay_in') as pay_ins,
           (select coalesce(sum(m.amount), 0) from cash_movements m where m.session_id = cs.id and m.kind = 'pay_out') as pay_outs
    from cash_sessions cs where cs.tenant_id = ${ctx.tenantId}::uuid and cs.id = ${sessionId}::uuid`);
  const r = rows[0];
  if (!r) throw new AppError('not_found');
  const c = {
    openingFloat: Number(r.float),
    cashSales: Number(r.cash_sales),
    cashRefunds: Number(r.cash_refunds),
    payIns: Number(r.pay_ins),
    payOuts: Number(r.pay_outs),
  };
  return { ...c, expectedCash: c.openingFloat + c.cashSales - c.cashRefunds + c.payIns - c.payOuts };
}

/**
 * X readings (one cash session, any time, nothing stored) and Z readings (end of day for a
 * terminal, stored, numbered, carrying the accumulated grand total forward; ADR-012, ADR-022).
 */
@Injectable()
export class ReadingsService {
  constructor(@Inject(TenantScope) private readonly scope: TenantScope) {}

  x(req: AppRequest, sessionId: string): Promise<XReading> {
    return this.scope.run(
      req,
      ['pos.read', 'pos.sell'],
      async (tx, ctx) => {
        const rows = await tx.execute<{
          number: string;
          terminal_id: string;
          terminal_code: string;
          opened_at: string;
          closed_at: string | null;
          cashier: string | null;
          counted_cash: string | null;
        }>(sql`
          select cs.number, cs.terminal_id, t.code as terminal_code, cs.opened_at, cs.closed_at, u.name as cashier,
                 cs.counted_cash
          from cash_sessions cs join pos_terminals t on t.id = cs.terminal_id left join users u on u.id = cs.opened_by
          where cs.tenant_id = ${ctx.tenantId}::uuid and cs.id = ${sessionId}::uuid and app_pos_visible(cs.branch_id)`);
        const h = rows[0];
        if (!h) throw new AppError('not_found');
        const totals = await readingTotals(
          tx,
          ctx,
          sql`s.session_id = ${sessionId}::uuid`,
          sql`r.session_id = ${sessionId}::uuid`,
        );
        return {
          ...totals,
          ...(await cashOf(tx, ctx, sessionId)),
          sessionId,
          sessionNumber: h.number,
          terminalId: h.terminal_id,
          terminalCode: h.terminal_code,
          openedAt: iso(h.opened_at)!,
          closedAt: iso(h.closed_at),
          cashierName: h.cashier,
          countedCash: h.counted_cash === null ? null : Number(h.counted_cash),
          generatedAt: new Date().toISOString(),
        };
      },
      POS,
    );
  }

  private readonly afterZ: ((req: AppRequest, z: ZReading) => Promise<void>)[] = [];

  /** Runs after a Z reading commits (the electronic journal archive); must not throw. */
  onZPosted(fn: (req: AppRequest, z: ZReading) => Promise<void>): void {
    this.afterZ.push(fn);
  }

  async z(req: AppRequest, terminalId: string): Promise<ZReading> {
    const posted = await this.scope.run(
      req,
      'pos.z_reading',
      async (tx, ctx) => {
        const terminal = await loadTerminal(tx, ctx, terminalId, { lock: true });
        const open = await tx.execute(
          sql`select 1 from cash_sessions where terminal_id = ${terminalId}::uuid and status = 'open'`,
        );
        if (open.length > 0)
          throw new AppError('session_open', 'Close the cash session before the Z reading.');
        const prev = await tx.execute<{
          last_invoice_no: string;
          last_return_no: string;
          closing: string;
        }>(sql`
          select last_invoice_no, last_return_no, closing_grand_total as closing from z_readings
          where tenant_id = ${ctx.tenantId}::uuid and terminal_id = ${terminalId}::uuid
          order by z_no desc limit 1`);
        const seq = await tx.execute<{ kind: string; last_value: string }>(sql`
          select kind, last_value from pos_terminal_sequences where terminal_id = ${terminalId}::uuid`);
        const last = (k: string) => Number(seq.find((q) => q.kind === k)?.last_value ?? 0);
        const fromInvoice = Number(prev[0]?.last_invoice_no ?? 0);
        const fromReturn = Number(prev[0]?.last_return_no ?? 0);
        // A terminal that sells offline holds numbers issued in blocks but not yet used, so its Z
        // reading ends at the highest number on a synced sale. Every number up to there must be on a
        // sale or cancelled; a gap is a sale still in a till (ADR-023).
        const offline = await tx.execute<{ offline_enabled: boolean; top: string | null }>(sql`
          select t.offline_enabled,
                 (select max(s.invoice_no) from sales s where s.terminal_id = t.id and s.invoice_no > ${fromInvoice}) as top
          from pos_terminals t where t.id = ${terminalId}::uuid`);
        const toInvoice = offline[0]!.offline_enabled
          ? Number(offline[0]!.top ?? fromInvoice)
          : last('invoice');
        if (toInvoice > fromInvoice) {
          const covered = await tx.execute<{ n: string }>(sql`
            select (select count(*) from sales s where s.terminal_id = ${terminalId}::uuid
                      and s.invoice_no > ${fromInvoice} and s.invoice_no <= ${toInvoice})
                 + (select coalesce(sum(least(c.to_no, ${toInvoice}) - greatest(c.from_no, ${fromInvoice + 1}) + 1), 0)
                      from pos_number_cancellations c where c.terminal_id = ${terminalId}::uuid
                      and c.to_no > ${fromInvoice} and c.from_no <= ${toInvoice}) as n`);
          if (Number(covered[0]!.n) !== toInvoice - fromInvoice) throw new AppError('sync_pending');
        }
        const toReturn = last('return');
        const opening = Number(prev[0]?.closing ?? 0);

        const totals = await readingTotals(
          tx,
          ctx,
          sql`s.terminal_id = ${terminalId}::uuid and s.invoice_no > ${fromInvoice} and s.invoice_no <= ${toInvoice}`,
          sql`r.terminal_id = ${terminalId}::uuid and r.return_no > ${fromReturn} and r.return_no <= ${toReturn}`,
        );
        const zNo = await nextPosNumber(tx, terminalId, 'z');
        const date = await businessDate(tx, terminal.branch_id);
        const stored = {
          ...totals,
          firstReturnNumber: toReturn > fromReturn ? formatDocNo(fromReturn + 1) : null,
          lastReturnNumber: toReturn > fromReturn ? formatDocNo(toReturn) : null,
        };
        const rows = await tx.execute<{ id: string }>(sql`
          insert into z_readings (tenant_id, terminal_id, branch_id, z_no, business_date, last_invoice_no,
            last_return_no, totals, net_sales, opening_grand_total, closing_grand_total, created_by)
          values (${ctx.tenantId}::uuid, ${terminalId}::uuid, ${terminal.branch_id}::uuid, ${zNo}, ${date}::date,
            ${toInvoice}, ${toReturn}, ${JSON.stringify(stored)}::jsonb, ${totals.netSales}, ${opening},
            ${opening + totals.netSales}, ${ctx.userId}::uuid)
          returning id`);
        const id = rows[0]!.id;
        await appendAudit(tx, {
          tenantId: ctx.tenantId,
          actorUserId: ctx.userId,
          action: 'pos.z_reading_posted',
          entityType: 'z_reading',
          entityId: id,
          metadata: { terminalId, zNo, businessDate: date, netSales: totals.netSales },
          ip: ctx.ip,
        });
        await emitEvent(tx, ctx.tenantId, 'z_reading.posted', {
          zReadingId: id,
          terminalId,
          businessDate: date,
          netSales: totals.netSales,
        });
        return this.load(tx, ctx, id);
      },
      POS,
    );
    for (const fn of this.afterZ) await fn(req, posted);
    return posted;
  }

  list(req: AppRequest, q: z.infer<typeof zReadingQuery>) {
    const cursor = idCursor(q.cursor);
    return this.scope.run(
      req,
      'pos.read',
      async (tx, ctx) => {
        const rows = await tx.execute<ZRow>(sql`${zSelect}
          where z.tenant_id = ${ctx.tenantId}::uuid and app_pos_visible(z.branch_id)
            ${q.terminalId ? sql`and z.terminal_id = ${q.terminalId}::uuid` : sql``}
            ${cursor ? sql`and z.id < ${cursor}::uuid` : sql``}
          order by z.id desc limit ${q.limit + 1}`);
        const page = rows.slice(0, q.limit);
        return {
          items: page.map(toZ),
          nextCursor: rows.length > q.limit ? (page.at(-1)?.id ?? null) : null,
        };
      },
      POS,
    );
  }

  get(req: AppRequest, id: string): Promise<ZReading> {
    return this.scope.run(req, 'pos.read', (tx, ctx) => this.load(tx, ctx, id), POS);
  }

  async load(tx: Tx, ctx: TenantCtx, id: string): Promise<ZReading> {
    const rows = await tx.execute<ZRow>(sql`${zSelect}
      where z.tenant_id = ${ctx.tenantId}::uuid and z.id = ${id}::uuid and app_pos_visible(z.branch_id)`);
    if (!rows[0]) throw new AppError('not_found');
    return toZ(rows[0]);
  }
}

interface ZRow extends Record<string, unknown> {
  id: string;
  z_no: string;
  terminal_id: string;
  terminal_code: string;
  business_date: string;
  totals: Totals & { firstReturnNumber: string | null; lastReturnNumber: string | null };
  opening_grand_total: string;
  closing_grand_total: string;
  created_at: string;
  created_by_name: string | null;
}

const zSelect = sql`
  select z.id, z.z_no, z.terminal_id, t.code as terminal_code, z.business_date::text as business_date, z.totals,
         z.opening_grand_total, z.closing_grand_total, z.created_at, u.name as created_by_name
  from z_readings z join pos_terminals t on t.id = z.terminal_id left join users u on u.id = z.created_by`;

function toZ(r: ZRow): ZReading {
  return {
    ...r.totals,
    id: r.id,
    zNumber: Number(r.z_no),
    terminalId: r.terminal_id,
    terminalCode: r.terminal_code,
    businessDate: r.business_date,
    openingGrandTotal: Number(r.opening_grand_total),
    closingGrandTotal: Number(r.closing_grand_total),
    createdAt: iso(r.created_at)!,
    createdByName: r.created_by_name,
  };
}

@Controller()
export class ReadingsController {
  constructor(@Inject(ReadingsService) private readonly svc: ReadingsService) {}

  @Get('cash-sessions/:id/x-reading')
  x(@Param('id', new ZodPipe(uuid)) id: string, @Req() req: AppRequest) {
    return this.svc.x(req, id);
  }

  @Post('pos/z-readings')
  @RequireIdempotency()
  z(@Body(new ZodPipe(zReadingRequest)) body: z.infer<typeof zReadingRequest>, @Req() req: AppRequest) {
    return this.svc.z(req, body.terminalId);
  }

  @Get('pos/z-readings')
  list(@Query(new ZodPipe(zReadingQuery)) q: z.infer<typeof zReadingQuery>, @Req() req: AppRequest) {
    return this.svc.list(req, q);
  }

  @Get('pos/z-readings/:id')
  get(@Param('id', new ZodPipe(uuid)) id: string, @Req() req: AppRequest) {
    return this.svc.get(req, id);
  }
}
