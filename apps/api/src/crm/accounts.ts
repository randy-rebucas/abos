import { Body, Controller, Get, HttpCode, Inject, Injectable, Param, Post, Query, Req } from '@nestjs/common';
import {
  type AccountEntry,
  accountAdjustmentRequest,
  agingQuery,
  type AgingReport,
  type CustomerAccount,
  type CustomerPayment,
  customerPaymentQuery,
  customerPaymentRequest,
  formatDocNo,
  type Statement,
  statementQuery,
  uuid,
  voidCustomerPaymentRequest,
} from '@abos/contracts';
import { appendAudit, emitEvent, type Tx } from '@abos/database';
import { sql } from 'drizzle-orm';
import type { z } from 'zod';
import { RequireIdempotency } from '../common/decorators.js';
import { postAccountEntry, postCustomerPayment, postCustomerPaymentVoid } from '../finance/posting.js';
import { AppError } from '../common/errors.js';
import type { AppRequest } from '../common/request.js';
import { type TenantCtx, TenantScope } from '../common/tenant-scope.js';
import { ZodPipe } from '../common/zod.pipe.js';
import {
  addDays,
  addToAging,
  daysBetween,
  emptyAging,
  iso,
  loadCustomerRow,
  openItems,
  postAccount,
  tenantToday,
  WHOLESALE,
} from './common.js';

type PaymentInput = z.infer<typeof customerPaymentRequest>;

/**
 * Customer accounts (accounts receivable, spec §3.11; ADR-024). Credit sales at the POS charge the
 * account; collections settle open charges, oldest first unless the collector allocates them; returns
 * and voids credit the charge they came from. Every posting goes through app_post_account(), which
 * keeps the balance and enforces the credit limit in the same transaction.
 */
@Injectable()
export class AccountsService {
  constructor(@Inject(TenantScope) private readonly scope: TenantScope) {}

  account(req: AppRequest, customerId: string, asOf?: string): Promise<CustomerAccount> {
    return this.scope.run(
      req,
      'customers.read',
      (tx, ctx) => this.load(tx, ctx, customerId, asOf),
      WHOLESALE,
    );
  }

  statement(req: AppRequest, customerId: string, q: z.infer<typeof statementQuery>): Promise<Statement> {
    return this.scope.run(
      req,
      'customers.read',
      async (tx, ctx) => {
        await loadCustomerRow(tx, ctx, customerId);
        const opening = q.from
          ? await tx.execute<{ b: string }>(sql`
              select coalesce(sum(amount), 0) as b from customer_account_entries
              where tenant_id = ${ctx.tenantId}::uuid and customer_id = ${customerId}::uuid
                and created_at < (${q.from}::date)::timestamp at time zone (select timezone from tenants where id = ${ctx.tenantId}::uuid)`)
          : [{ b: '0' }];
        const rows = await tx.execute<EntryRow>(sql`${entrySelect}
          where e.tenant_id = ${ctx.tenantId}::uuid and e.customer_id = ${customerId}::uuid
            ${q.from ? sql`and e.created_at >= (${q.from}::date)::timestamp at time zone tz.timezone` : sql``}
            ${q.to ? sql`and e.created_at < (${q.to}::date + 1)::timestamp at time zone tz.timezone` : sql``}
          order by e.id`);
        let balance = Number(opening[0]!.b);
        const openingBalance = balance;
        const entries = rows.map((r) => {
          balance += Number(r.amount);
          return toEntry(r, balance);
        });
        return {
          customerId,
          from: q.from ?? null,
          to: q.to ?? null,
          openingBalance,
          closingBalance: balance,
          entries,
        };
      },
      WHOLESALE,
    );
  }

  adjust(
    req: AppRequest,
    customerId: string,
    input: z.infer<typeof accountAdjustmentRequest>,
  ): Promise<CustomerAccount> {
    return this.scope.run(
      req,
      'customers.credit',
      async (tx, ctx) => {
        await this.adjustIn(tx, ctx, customerId, input);
        return this.load(tx, ctx, customerId);
      },
      WHOLESALE,
    );
  }

  /** A debit with a due date, or a credit against an open item (also used by the customer import). */
  async adjustIn(
    tx: Tx,
    ctx: TenantCtx,
    customerId: string,
    input: z.infer<typeof accountAdjustmentRequest>,
  ): Promise<void> {
    const c = await loadCustomerRow(tx, ctx, customerId);
    const dueDate =
      input.amount > 0 ? (input.dueDate ?? addDays(await tenantToday(tx, ctx), c.payment_terms_days)) : null;
    const posted = await postAccount(tx, {
      customerId,
      kind: input.kind,
      amount: input.amount,
      appliesTo: input.appliesToEntryId,
      dueDate,
      reason: input.reason,
    });
    await postAccountEntry(tx, ctx, posted.id);
    await appendAudit(tx, {
      tenantId: ctx.tenantId,
      actorUserId: ctx.userId,
      action: 'customer_account.adjusted',
      entityType: 'customer',
      entityId: customerId,
      metadata: {
        entryId: posted.id,
        kind: input.kind,
        amount: input.amount,
        reason: input.reason,
        appliesToEntryId: input.appliesToEntryId,
        balance: posted.balance,
      },
      ip: ctx.ip,
    });
    await emitEvent(tx, ctx.tenantId, 'customer_account.adjusted', {
      entryId: posted.id,
      customerId,
      kind: input.kind,
      amount: input.amount,
    });
  }

  recordPayment(req: AppRequest, input: PaymentInput): Promise<CustomerPayment> {
    return this.scope.run(
      req,
      'customers.collect',
      async (tx, ctx) => {
        await loadCustomerRow(tx, ctx, input.customerId);
        // Serialize collections for one customer while the open items are read and allocated.
        await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${input.customerId}, 0))`);
        const today = await tenantToday(tx, ctx);
        const open = await openItems(tx, ctx, input.customerId, today);
        const allocations = allocate(open, input.amount, input.allocations);

        const numbers = await tx.execute<{ n: string }>(
          sql`select app_next_number('customer_payment', 'CR') as n`,
        );
        const rows = await tx.execute<{ id: string }>(sql`
          insert into customer_payments (tenant_id, number, customer_id, branch_id, received_on, method, reference, amount,
            note, created_by)
          values (${ctx.tenantId}::uuid, ${numbers[0]!.n}, ${input.customerId}::uuid, ${input.branchId}::uuid,
            ${input.receivedOn ?? today}::date, ${input.method}, ${input.reference}, ${input.amount}, ${input.note},
            ${ctx.userId}::uuid)
          returning id`);
        const paymentId = rows[0]!.id;
        for (const a of allocations)
          await tx.execute(sql`
            insert into customer_payment_allocations (tenant_id, payment_id, entry_id, amount)
            values (${ctx.tenantId}::uuid, ${paymentId}::uuid, ${a.entryId}::uuid, ${a.amount})`);
        const posted = await postAccount(tx, {
          customerId: input.customerId,
          kind: 'payment',
          amount: -input.amount,
          paymentId,
        });
        await postCustomerPayment(tx, ctx, paymentId);
        await appendAudit(tx, {
          tenantId: ctx.tenantId,
          actorUserId: ctx.userId,
          action: 'customer_payment.recorded',
          entityType: 'customer_payment',
          entityId: paymentId,
          metadata: {
            number: numbers[0]!.n,
            customerId: input.customerId,
            amount: input.amount,
            method: input.method,
            allocations: allocations.length,
            balance: posted.balance,
          },
          ip: ctx.ip,
        });
        await emitEvent(tx, ctx.tenantId, 'customer_payment.recorded', {
          paymentId,
          customerId: input.customerId,
          amount: input.amount,
          method: input.method,
        });
        return this.loadPayment(tx, ctx, paymentId);
      },
      WHOLESALE,
    );
  }

  voidPayment(req: AppRequest, id: string, reason: string): Promise<CustomerPayment> {
    return this.scope.run(
      req,
      'customers.credit',
      async (tx, ctx) => {
        await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${id}, 0))`);
        const p = await this.loadPayment(tx, ctx, id);
        if (p.status !== 'posted') throw new AppError('invalid_status', 'This payment is already voided.');
        await tx.execute(sql`
          update customer_payments set status = 'voided', voided_at = now(), voided_by = ${ctx.userId}::uuid,
            void_reason = ${reason}
          where tenant_id = ${ctx.tenantId}::uuid and id = ${id}::uuid`);
        const posted = await postAccount(tx, {
          customerId: p.customerId,
          kind: 'payment_void',
          amount: p.amount,
          paymentId: id,
          reason,
        });
        await postCustomerPaymentVoid(tx, ctx, id);
        await appendAudit(tx, {
          tenantId: ctx.tenantId,
          actorUserId: ctx.userId,
          action: 'customer_payment.voided',
          entityType: 'customer_payment',
          entityId: id,
          metadata: { number: p.number, amount: p.amount, reason, balance: posted.balance },
          ip: ctx.ip,
        });
        await emitEvent(tx, ctx.tenantId, 'customer_payment.voided', {
          paymentId: id,
          customerId: p.customerId,
          amount: p.amount,
        });
        return this.loadPayment(tx, ctx, id);
      },
      WHOLESALE,
    );
  }

  payment(req: AppRequest, id: string): Promise<CustomerPayment> {
    return this.scope.run(req, 'customers.read', (tx, ctx) => this.loadPayment(tx, ctx, id), WHOLESALE);
  }

  payments(req: AppRequest, q: z.infer<typeof customerPaymentQuery>) {
    return this.scope.run(
      req,
      'customers.read',
      async (tx, ctx) => {
        const rows = await tx.execute<{ id: string }>(sql`
          select p.id from customer_payments p
          where p.tenant_id = ${ctx.tenantId}::uuid
            ${q.customerId ? sql`and p.customer_id = ${q.customerId}::uuid` : sql``}
            ${q.status ? sql`and p.status = ${q.status}` : sql``}
            ${q.from ? sql`and p.received_on >= ${q.from}::date` : sql``}
            ${q.to ? sql`and p.received_on <= ${q.to}::date` : sql``}
            ${q.cursor ? sql`and p.id < ${q.cursor}::uuid` : sql``}
          order by p.id desc limit ${q.limit + 1}`);
        const page = rows.slice(0, q.limit);
        const items: CustomerPayment[] = [];
        for (const r of page) items.push(await this.loadPayment(tx, ctx, r.id));
        return { items, nextCursor: rows.length > q.limit ? (page.at(-1)?.id ?? null) : null };
      },
      WHOLESALE,
    );
  }

  /** Every customer with something open, by days past due on the as-of date. */
  aging(req: AppRequest, q: z.infer<typeof agingQuery>): Promise<AgingReport> {
    return this.scope.run(
      req,
      'customers.read',
      async (tx, ctx) => {
        const asOf = q.asOf ?? (await tenantToday(tx, ctx));
        const rows = await tx.execute<{
          customer_id: string;
          code: string;
          name: string;
          credit_limit: string | null;
          credit_hold: boolean;
          due_date: string | null;
          open: string;
        }>(sql`
          select * from (
            select e.customer_id, c.code, c.name, c.credit_limit, c.credit_hold, e.due_date::text as due_date,
                   app_account_open(e.id) as open
            from customer_account_entries e join customers c on c.id = e.customer_id
            where e.tenant_id = ${ctx.tenantId}::uuid and e.amount > 0 and e.kind in ('charge', 'opening', 'adjustment')
          ) x where x.open > 0`);
        const totals = emptyAging();
        const byCustomer = new Map<string, AgingReport['customers'][number]>();
        for (const r of rows) {
          let c = byCustomer.get(r.customer_id);
          if (!c) {
            c = {
              customerId: r.customer_id,
              code: r.code,
              name: r.name,
              creditLimit: r.credit_limit === null ? null : Number(r.credit_limit),
              creditHold: r.credit_hold,
              ...emptyAging(),
            };
            byCustomer.set(r.customer_id, c);
          }
          const days = r.due_date ? daysBetween(r.due_date, asOf) : 0;
          addToAging(c, Number(r.open), days);
          addToAging(totals, Number(r.open), days);
        }
        return {
          asOf,
          totals,
          customers: [...byCustomer.values()].sort(
            (a, b) => b.total - a.total || a.name.localeCompare(b.name),
          ),
        };
      },
      WHOLESALE,
    );
  }

  private async load(tx: Tx, ctx: TenantCtx, customerId: string, asOf?: string): Promise<CustomerAccount> {
    const c = await loadCustomerRow(tx, ctx, customerId);
    const day = asOf ?? (await tenantToday(tx, ctx));
    const items = await openItems(tx, ctx, customerId, day);
    const aging = emptyAging();
    for (const i of items) addToAging(aging, i.open, i.daysOverdue);
    const balance = Number(c.account);
    const limit = c.credit_limit === null ? null : Number(c.credit_limit);
    return {
      customerId,
      asOf: day,
      credit: {
        creditLimit: limit,
        paymentTermsDays: c.payment_terms_days,
        creditHold: c.credit_hold,
        balance,
        available: limit === null ? null : Math.max(0, limit - balance),
        overdue: items.filter((i) => i.daysOverdue > 0).reduce((a, i) => a + i.open, 0),
      },
      aging,
      openItems: items,
    };
  }

  private async loadPayment(tx: Tx, ctx: TenantCtx, id: string): Promise<CustomerPayment> {
    const rows = await tx.execute<{
      id: string;
      number: string;
      customer_id: string;
      customer_name: string;
      branch_id: string | null;
      received_on: string;
      method: CustomerPayment['method'];
      reference: string | null;
      amount: string;
      note: string | null;
      status: CustomerPayment['status'];
      voided_at: string | null;
      void_reason: string | null;
      created_at: string;
      created_by_name: string | null;
    }>(sql`
      select p.id, p.number, p.customer_id, c.name as customer_name, p.branch_id, p.received_on::text as received_on,
             p.method, p.reference, p.amount, p.note, p.status, p.voided_at, p.void_reason, p.created_at,
             u.name as created_by_name
      from customer_payments p join customers c on c.id = p.customer_id left join users u on u.id = p.created_by
      where p.tenant_id = ${ctx.tenantId}::uuid and p.id = ${id}::uuid`);
    const p = rows[0];
    if (!p) throw new AppError('not_found', 'Payment not found.');
    const allocations = await tx.execute<{
      entry_id: string;
      kind: CustomerPayment['allocations'][number]['kind'];
      invoice_no: string | null;
      amount: string;
    }>(sql`
      select a.entry_id, e.kind, s.invoice_no, a.amount
      from customer_payment_allocations a
      join customer_account_entries e on e.id = a.entry_id
      left join sales s on s.id = e.sale_id
      where a.tenant_id = ${ctx.tenantId}::uuid and a.payment_id = ${id}::uuid order by e.id`);
    return {
      id: p.id,
      number: p.number,
      customerId: p.customer_id,
      customerName: p.customer_name,
      branchId: p.branch_id,
      receivedOn: p.received_on,
      method: p.method,
      reference: p.reference,
      amount: Number(p.amount),
      note: p.note,
      status: p.status,
      allocations: allocations.map((a) => ({
        entryId: a.entry_id,
        kind: a.kind,
        invoiceNumber: a.invoice_no ? formatDocNo(Number(a.invoice_no)) : null,
        amount: Number(a.amount),
      })),
      voidedAt: iso(p.voided_at),
      voidReason: p.void_reason,
      createdAt: iso(p.created_at)!,
      createdByName: p.created_by_name,
    };
  }
}

/**
 * Splits a payment over open items: as given (each within what is open, adding up to the payment),
 * or oldest due first. A payment may not be more than the customer owes.
 */
export function allocate(
  open: { entryId: string; open: number }[],
  amount: number,
  given: { entryId: string; amount: number }[] | null,
): { entryId: string; amount: number }[] {
  if (given) {
    const byId = new Map(open.map((o) => [o.entryId, o.open]));
    if (new Set(given.map((g) => g.entryId)).size !== given.length)
      throw new AppError('allocation_invalid', 'List each open item once.');
    for (const g of given) {
      const left = byId.get(g.entryId);
      if (left === undefined)
        throw new AppError('allocation_invalid', 'That item is not open on this account.');
      if (g.amount > left) throw new AppError('allocation_invalid', 'That is more than is open on the item.');
    }
    if (given.reduce((a, g) => a + g.amount, 0) !== amount)
      throw new AppError('allocation_invalid', 'The allocations must add up to the payment.');
    return given;
  }
  const out: { entryId: string; amount: number }[] = [];
  let left = amount;
  for (const o of open) {
    if (left === 0) break;
    const take = Math.min(left, o.open);
    out.push({ entryId: o.entryId, amount: take });
    left -= take;
  }
  if (left > 0) throw new AppError('allocation_invalid', 'The payment is more than the customer owes.');
  return out;
}

interface EntryRow extends Record<string, unknown> {
  id: string;
  kind: AccountEntry['kind'];
  amount: string;
  sale_id: string | null;
  invoice_no: string | null;
  return_id: string | null;
  payment_id: string | null;
  payment_number: string | null;
  applies_to_entry_id: string | null;
  due_date: string | null;
  reason: string | null;
  created_at: string;
  created_by_name: string | null;
}

const entrySelect = sql`
  select e.id, e.kind, e.amount, e.sale_id, s.invoice_no, e.return_id, e.payment_id, p.number as payment_number,
         e.applies_to_entry_id, e.due_date::text as due_date, e.reason, e.created_at, u.name as created_by_name
  from customer_account_entries e
  join tenants tz on tz.id = e.tenant_id
  left join sales s on s.id = e.sale_id
  left join customer_payments p on p.id = e.payment_id
  left join users u on u.id = e.created_by`;

function toEntry(r: EntryRow, balanceAfter: number): AccountEntry {
  return {
    id: r.id,
    kind: r.kind,
    amount: Number(r.amount),
    balanceAfter,
    saleId: r.sale_id,
    invoiceNumber: r.invoice_no ? formatDocNo(Number(r.invoice_no)) : null,
    returnId: r.return_id,
    paymentId: r.payment_id,
    paymentNumber: r.payment_number,
    appliesToEntryId: r.applies_to_entry_id,
    dueDate: r.due_date,
    reason: r.reason,
    createdAt: iso(r.created_at)!,
    createdByName: r.created_by_name,
  };
}

@Controller()
export class AccountsController {
  constructor(@Inject(AccountsService) private readonly svc: AccountsService) {}

  @Get('customers/:id/account')
  account(
    @Param('id', new ZodPipe(uuid)) id: string,
    @Query(new ZodPipe(agingQuery)) q: z.infer<typeof agingQuery>,
    @Req() req: AppRequest,
  ) {
    return this.svc.account(req, id, q.asOf);
  }

  @Get('customers/:id/account/statement')
  statement(
    @Param('id', new ZodPipe(uuid)) id: string,
    @Query(new ZodPipe(statementQuery)) q: z.infer<typeof statementQuery>,
    @Req() req: AppRequest,
  ) {
    return this.svc.statement(req, id, q);
  }

  @Post('customers/:id/account/adjustments')
  @HttpCode(200)
  @RequireIdempotency()
  adjust(
    @Param('id', new ZodPipe(uuid)) id: string,
    @Body(new ZodPipe(accountAdjustmentRequest)) body: z.infer<typeof accountAdjustmentRequest>,
    @Req() req: AppRequest,
  ) {
    return this.svc.adjust(req, id, body);
  }

  @Get('customer-payments')
  payments(
    @Query(new ZodPipe(customerPaymentQuery)) q: z.infer<typeof customerPaymentQuery>,
    @Req() req: AppRequest,
  ) {
    return this.svc.payments(req, q);
  }

  @Post('customer-payments')
  @RequireIdempotency()
  record(@Body(new ZodPipe(customerPaymentRequest)) body: PaymentInput, @Req() req: AppRequest) {
    return this.svc.recordPayment(req, body);
  }

  @Get('customer-payments/:id')
  payment(@Param('id', new ZodPipe(uuid)) id: string, @Req() req: AppRequest) {
    return this.svc.payment(req, id);
  }

  @Post('customer-payments/:id/void')
  @HttpCode(200)
  @RequireIdempotency()
  void(
    @Param('id', new ZodPipe(uuid)) id: string,
    @Body(new ZodPipe(voidCustomerPaymentRequest)) body: z.infer<typeof voidCustomerPaymentRequest>,
    @Req() req: AppRequest,
  ) {
    return this.svc.voidPayment(req, id, body.reason);
  }

  @Get('receivables/aging')
  aging(@Query(new ZodPipe(agingQuery)) q: z.infer<typeof agingQuery>, @Req() req: AppRequest) {
    return this.svc.aging(req, q);
  }
}
