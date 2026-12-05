import { Body, Controller, Get, HttpCode, Inject, Injectable, Param, Post, Query, Req } from '@nestjs/common';
import {
  type CashSession,
  cashMovementRequest,
  closeSessionRequest,
  openSessionRequest,
  sessionQuery,
  uuid,
} from '@abos/contracts';
import { appendAudit, emitEvent, type Tx } from '@abos/database';
import { sql } from 'drizzle-orm';
import type { z } from 'zod';
import { RequireIdempotency } from '../common/decorators.js';
import { AppError } from '../common/errors.js';
import type { AppRequest } from '../common/request.js';
import { type TenantCtx, TenantScope } from '../common/tenant-scope.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { postCashSessionClose } from '../finance/posting.js';
import { idCursor, LedgerService } from '../inventory/ledger.js';
import { iso, loadSettings, loadTerminal, lockKey, POS } from './common.js';
import { cashOf } from './readings.js';

const READ = ['pos.read', 'pos.sell'] as const;

/**
 * Cash sessions (spec §9 /cash-sessions): one open session per terminal, with an opening float,
 * pay-ins and pay-outs, and a close that records the counted cash against the expected cash.
 */
@Injectable()
export class SessionsService {
  constructor(
    @Inject(TenantScope) private readonly scope: TenantScope,
    @Inject(LedgerService) private readonly ledger: LedgerService,
  ) {}

  open(req: AppRequest, input: z.infer<typeof openSessionRequest>): Promise<CashSession> {
    return this.scope.run(
      req,
      'pos.sell',
      async (tx, ctx) => {
        const terminal = await loadTerminal(tx, ctx, input.terminalId, { lock: true, active: true });
        const number = await this.ledger.nextNumber(tx, 'cash_session', 'CS');
        const rows = await tx.execute<{ id: string }>(sql`
          insert into cash_sessions (tenant_id, number, terminal_id, branch_id, opening_float, opened_by)
          values (${ctx.tenantId}::uuid, ${number}, ${terminal.id}::uuid, ${terminal.branch_id}::uuid,
            ${input.openingFloat}, ${ctx.userId}::uuid)
          returning id`);
        const id = rows[0]!.id;
        await appendAudit(tx, {
          tenantId: ctx.tenantId,
          actorUserId: ctx.userId,
          action: 'cash_session.opened',
          entityType: 'cash_session',
          entityId: id,
          metadata: { number, terminalId: terminal.id, openingFloat: input.openingFloat },
          ip: ctx.ip,
        });
        return this.load(tx, ctx, id);
      },
      POS,
    );
  }

  movement(req: AppRequest, id: string, input: z.infer<typeof cashMovementRequest>): Promise<CashSession> {
    return this.scope.run(
      req,
      'pos.sell',
      async (tx, ctx) => {
        await tx.execute(sql`select pg_advisory_xact_lock_shared(hashtextextended(${id}, 0))`);
        const s = await this.lockOpen(tx, ctx, id);
        if (input.kind === 'pay_out') {
          const cash = await cashOf(tx, ctx, id);
          if (input.amount > cash.expectedCash)
            throw new AppError('validation_failed', 'That is more cash than the drawer should hold.');
        }
        await tx.execute(sql`
          insert into cash_movements (tenant_id, session_id, kind, amount, reason, created_by)
          values (${ctx.tenantId}::uuid, ${id}::uuid, ${input.kind}, ${input.amount}, ${input.reason},
            ${ctx.userId}::uuid)`);
        await appendAudit(tx, {
          tenantId: ctx.tenantId,
          actorUserId: ctx.userId,
          action: `cash_session.${input.kind}`,
          entityType: 'cash_session',
          entityId: id,
          metadata: { terminalId: s.terminal_id, amount: input.amount, reason: input.reason },
          ip: ctx.ip,
        });
        return this.load(tx, ctx, id);
      },
      POS,
    );
  }

  close(req: AppRequest, id: string, input: z.infer<typeof closeSessionRequest>): Promise<CashSession> {
    return this.scope.run(
      req,
      'pos.sell',
      async (tx, ctx) => {
        await lockKey(tx, id);
        const s = await this.lockOpen(tx, ctx, id);
        const cash = await cashOf(tx, ctx, id);
        await tx.execute(sql`
          update cash_sessions set status = 'closed', closed_at = now(), closed_by = ${ctx.userId}::uuid,
            expected_cash = ${cash.expectedCash}, counted_cash = ${input.countedCash}, note = ${input.note}
          where tenant_id = ${ctx.tenantId}::uuid and id = ${id}::uuid`);
        await postCashSessionClose(tx, ctx, id);
        await appendAudit(tx, {
          tenantId: ctx.tenantId,
          actorUserId: ctx.userId,
          action: 'cash_session.closed',
          entityType: 'cash_session',
          entityId: id,
          metadata: {
            terminalId: s.terminal_id,
            expectedCash: cash.expectedCash,
            countedCash: input.countedCash,
            difference: input.countedCash - cash.expectedCash,
          },
          ip: ctx.ip,
        });
        await emitEvent(tx, ctx.tenantId, 'cash_session.closed', {
          sessionId: id,
          terminalId: s.terminal_id,
          expectedCash: cash.expectedCash,
          countedCash: input.countedCash,
        });
        return this.load(tx, ctx, id);
      },
      POS,
    );
  }

  get(req: AppRequest, id: string): Promise<CashSession> {
    return this.scope.run(req, READ, (tx, ctx) => this.load(tx, ctx, id), POS);
  }

  list(req: AppRequest, q: z.infer<typeof sessionQuery>) {
    const cursor = idCursor(q.cursor);
    return this.scope.run(
      req,
      READ,
      async (tx, ctx) => {
        const currency = (await loadSettings(tx, ctx)).currency;
        const rows = await tx.execute<Row>(sql`${select}
          where cs.tenant_id = ${ctx.tenantId}::uuid and app_pos_visible(cs.branch_id)
            ${q.terminalId ? sql`and cs.terminal_id = ${q.terminalId}::uuid` : sql``}
            ${q.status ? sql`and cs.status = ${q.status}` : sql``}
            ${cursor ? sql`and cs.id < ${cursor}::uuid` : sql``}
          order by cs.id desc limit ${q.limit + 1}`);
        const page = rows.slice(0, q.limit);
        return {
          items: page.map((r) => summary(r, currency)),
          nextCursor: rows.length > q.limit ? (page.at(-1)?.id ?? null) : null,
        };
      },
      POS,
    );
  }

  private async lockOpen(tx: Tx, ctx: TenantCtx, id: string) {
    const rows = await tx.execute<{ status: string; terminal_id: string }>(sql`
      select status, terminal_id from cash_sessions
      where tenant_id = ${ctx.tenantId}::uuid and id = ${id}::uuid and app_pos_visible(branch_id) for update`);
    const s = rows[0];
    if (!s) throw new AppError('not_found');
    if (s.status !== 'open') throw new AppError('validation_failed', 'This cash session is closed.');
    return s;
  }

  private async load(tx: Tx, ctx: TenantCtx, id: string): Promise<CashSession> {
    const rows = await tx.execute<Row>(sql`${select}
      where cs.tenant_id = ${ctx.tenantId}::uuid and cs.id = ${id}::uuid and app_pos_visible(cs.branch_id)`);
    const r = rows[0];
    if (!r) throw new AppError('not_found');
    const moves = await tx.execute<{
      id: string;
      kind: 'pay_in' | 'pay_out';
      amount: string;
      reason: string;
      created_at: string;
      created_by_name: string | null;
    }>(sql`
      select m.id, m.kind, m.amount, m.reason, m.created_at, u.name as created_by_name
      from cash_movements m left join users u on u.id = m.created_by
      where m.tenant_id = ${ctx.tenantId}::uuid and m.session_id = ${id}::uuid order by m.id`);
    const currency = (await loadSettings(tx, ctx)).currency;
    const cash = await cashOf(tx, ctx, id);
    return {
      ...summary(r, currency),
      movements: moves.map((m) => ({
        id: m.id,
        kind: m.kind,
        amount: Number(m.amount),
        reason: m.reason,
        createdAt: iso(m.created_at)!,
        createdByName: m.created_by_name,
      })),
      expectedCashNow: cash.expectedCash,
    };
  }
}

interface Row extends Record<string, unknown> {
  id: string;
  number: string;
  terminal_id: string;
  terminal_code: string;
  branch_id: string;
  status: 'open' | 'closed';
  opening_float: string;
  opened_at: string;
  opened_by: string | null;
  opened_by_name: string | null;
  closed_at: string | null;
  closed_by_name: string | null;
  expected_cash: string | null;
  counted_cash: string | null;
  note: string | null;
}

const select = sql`
  select cs.id, cs.number, cs.terminal_id, t.code as terminal_code, cs.branch_id, cs.status, cs.opening_float,
         cs.opened_at, cs.opened_by, ou.name as opened_by_name, cs.closed_at, cu.name as closed_by_name,
         cs.expected_cash, cs.counted_cash, cs.note
  from cash_sessions cs
  join pos_terminals t on t.id = cs.terminal_id
  left join users ou on ou.id = cs.opened_by
  left join users cu on cu.id = cs.closed_by`;

function summary(r: Row, currency: string) {
  const n = (v: string | null) => (v === null ? null : Number(v));
  return {
    id: r.id,
    number: r.number,
    terminalId: r.terminal_id,
    terminalCode: r.terminal_code,
    branchId: r.branch_id,
    status: r.status,
    currency,
    openingFloat: Number(r.opening_float),
    openedAt: iso(r.opened_at)!,
    openedBy: r.opened_by,
    openedByName: r.opened_by_name,
    closedAt: iso(r.closed_at),
    closedByName: r.closed_by_name,
    expectedCash: n(r.expected_cash),
    countedCash: n(r.counted_cash),
    note: r.note,
  };
}

@Controller('cash-sessions')
export class SessionsController {
  constructor(@Inject(SessionsService) private readonly svc: SessionsService) {}

  @Get()
  list(@Query(new ZodPipe(sessionQuery)) q: z.infer<typeof sessionQuery>, @Req() req: AppRequest) {
    return this.svc.list(req, q);
  }

  @Post()
  @RequireIdempotency()
  open(
    @Body(new ZodPipe(openSessionRequest)) body: z.infer<typeof openSessionRequest>,
    @Req() req: AppRequest,
  ) {
    return this.svc.open(req, body);
  }

  @Get(':id')
  get(@Param('id', new ZodPipe(uuid)) id: string, @Req() req: AppRequest) {
    return this.svc.get(req, id);
  }

  @Post(':id/cash-movements')
  @RequireIdempotency()
  movement(
    @Param('id', new ZodPipe(uuid)) id: string,
    @Body(new ZodPipe(cashMovementRequest)) body: z.infer<typeof cashMovementRequest>,
    @Req() req: AppRequest,
  ) {
    return this.svc.movement(req, id, body);
  }

  @Post(':id/close')
  @HttpCode(200)
  @RequireIdempotency()
  close(
    @Param('id', new ZodPipe(uuid)) id: string,
    @Body(new ZodPipe(closeSessionRequest)) body: z.infer<typeof closeSessionRequest>,
    @Req() req: AppRequest,
  ) {
    return this.svc.close(req, id, body);
  }
}
