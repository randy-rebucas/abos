import { Body, Controller, Get, HttpCode, Inject, Injectable, Param, Post, Query, Req } from '@nestjs/common';
import {
  type OpenPayable,
  payablesAgingQuery,
  type PayablesAgingReport,
  type SupplierCredit,
  type SupplierPayables,
  type SupplierPayment,
  supplierPaymentQuery,
  supplierPaymentRequest,
  uuid,
  voidSupplierPaymentRequest,
} from '@abos/contracts';
import { emitEvent, type Tx } from '@abos/database';
import { sql } from 'drizzle-orm';
import type { z } from 'zod';
import { RequireIdempotency } from '../common/decorators.js';
import { AppError } from '../common/errors.js';
import type { AppRequest } from '../common/request.js';
import { type TenantCtx, TenantScope } from '../common/tenant-scope.js';
import { ZodPipe } from '../common/zod.pipe.js';
import {
  addToBuckets,
  audit,
  cashAccount,
  daysBetween,
  emptyBuckets,
  FINANCE,
  iso,
  today,
} from './common.js';
import { journalIdOf, postJournal, reverseJournal } from './posting.js';

type PaymentInput = z.infer<typeof supplierPaymentRequest>;
const READ = ['finance.read', 'payables.pay', 'procurement.read'] as const;

/**
 * Accounts payable (spec §3.11; ADR-025). Supplier invoices (Milestone 3) are the open items; a
 * supplier payment settles them, oldest due first unless the payer chooses, and may use supplier
 * credits from purchase returns. Money paid posts accounts payable against the cash account; credits
 * were booked when the goods went back, so using one posts nothing. Voiding reopens the invoices.
 */
@Injectable()
export class PayablesService {
  constructor(@Inject(TenantScope) private readonly scope: TenantScope) {}

  payables(req: AppRequest, supplierId: string, asOf?: string): Promise<SupplierPayables> {
    return this.scope.run(
      req,
      READ,
      async (tx, ctx) => {
        await this.supplier(tx, ctx, supplierId);
        const date = asOf ?? (await today(tx, ctx));
        const invoices = await this.openInvoices(tx, ctx, supplierId, date);
        const credits = await this.openCredits(tx, ctx, supplierId);
        const aging = emptyBuckets();
        for (const i of invoices) addToBuckets(aging, i.open, i.daysOverdue);
        const owed = invoices.reduce((a, i) => a + i.open, 0) - credits.reduce((a, c) => a + c.open, 0);
        return { supplierId, asOf: date, aging, openInvoices: invoices, credits, balance: owed };
      },
      FINANCE,
    );
  }

  aging(req: AppRequest, asOf?: string): Promise<PayablesAgingReport> {
    return this.scope.run(
      req,
      READ,
      async (tx, ctx) => {
        const date = asOf ?? (await today(tx, ctx));
        const rows = await tx.execute<{
          supplier_id: string;
          code: string;
          name: string;
          open: string;
          due_date: string;
        }>(sql`
          select * from (
            select i.supplier_id, s.code, s.name, app_supplier_invoice_open(i.id) as open, i.due_date::text as due_date
            from supplier_invoices i join suppliers s on s.id = i.supplier_id
            where i.tenant_id = ${ctx.tenantId}::uuid and i.status = 'recorded') x
          where x.open > 0 order by x.name, x.supplier_id`);
        const credits = await tx.execute<{
          supplier_id: string;
          code: string;
          name: string;
          open: string;
        }>(sql`
          select * from (
            select r.supplier_id, s.code, s.name, app_supplier_credit_open(r.id) as open
            from purchase_returns r join suppliers s on s.id = r.supplier_id
            where r.tenant_id = ${ctx.tenantId}::uuid and r.supplier_invoice_id is not null) x
          where x.open > 0`);
        const totals = emptyBuckets();
        const bySupplier = new Map<string, PayablesAgingReport['suppliers'][number]>();
        const entry = (id: string, code: string, name: string) => {
          let s = bySupplier.get(id);
          if (!s) {
            s = { ...emptyBuckets(), supplierId: id, code, name, credits: 0 };
            bySupplier.set(id, s);
          }
          return s;
        };
        for (const r of rows) {
          const days = Math.max(0, daysBetween(r.due_date, date));
          addToBuckets(entry(r.supplier_id, r.code, r.name), Number(r.open), days);
          addToBuckets(totals, Number(r.open), days);
        }
        for (const c of credits) entry(c.supplier_id, c.code, c.name).credits += Number(c.open);
        const bills = await tx.execute<{
          id: string;
          number: string;
          payee: string | null;
          supplier_name: string | null;
          due_date: string | null;
          expense_date: string;
          amount: string;
        }>(sql`
          select x.id, x.number, x.payee, s.name as supplier_name, x.due_date::text as due_date,
                 x.expense_date::text as expense_date, x.amount
          from expenses x left join suppliers s on s.id = x.supplier_id
          where x.tenant_id = ${ctx.tenantId}::uuid and x.status = 'unpaid'
          order by x.due_date nulls last, x.id`);
        const billAging = emptyBuckets();
        const items = bills.map((b) => {
          const days = Math.max(0, daysBetween(b.due_date ?? b.expense_date, date));
          addToBuckets(billAging, Number(b.amount), days);
          return {
            expenseId: b.id,
            number: b.number,
            payee: b.payee,
            supplierName: b.supplier_name,
            dueDate: b.due_date,
            amount: Number(b.amount),
            daysOverdue: days,
          };
        });
        return {
          asOf: date,
          totals,
          suppliers: [...bySupplier.values()].sort((a, b) => a.name.localeCompare(b.name)),
          bills: { aging: billAging, items },
        };
      },
      FINANCE,
    );
  }

  record(req: AppRequest, input: PaymentInput): Promise<SupplierPayment> {
    return this.scope.run(
      req,
      'payables.pay',
      async (tx, ctx) => {
        await this.supplier(tx, ctx, input.supplierId);
        // One payment per supplier at a time, so oldest-first allocation sees settled amounts.
        await tx.execute(
          sql`select pg_advisory_xact_lock(hashtextextended(${`supplier-pay:${input.supplierId}`}, 0))`,
        );
        const from = input.amount > 0 ? await cashAccount(tx, ctx, input.paidFromAccountId!) : null;
        const paidOn = input.paidOn ?? (await today(tx, ctx));
        const credits = await this.openCredits(tx, ctx, input.supplierId);
        for (const c of input.credits) {
          const open = credits.find((x) => x.returnId === c.returnId)?.open ?? 0;
          if (c.amount > open)
            throw new AppError('allocation_invalid', 'That is more than is left on the supplier credit.', {
              returnId: c.returnId,
              open,
            });
        }
        const creditsUsed = input.credits.reduce((a, c) => a + c.amount, 0);
        const total = input.amount + creditsUsed;
        const invoices = await this.openInvoices(tx, ctx, input.supplierId, paidOn);
        const allocations = allocate(invoices, total, input.allocations);
        const number = await tx.execute<{ n: string }>(
          sql`select app_next_number('supplier_payment', 'PV') as n`,
        );
        const rows = await tx.execute<{ id: string }>(sql`
          insert into supplier_payments (tenant_id, number, supplier_id, paid_on, method, paid_from_account_id, reference,
                                         amount, credits_used, note, created_by)
          values (${ctx.tenantId}::uuid, ${number[0]!.n}, ${input.supplierId}::uuid, ${paidOn}::date, ${input.method},
                  ${from?.id ?? null}::uuid, ${input.reference}, ${input.amount}, ${creditsUsed}, ${input.note},
                  ${ctx.userId}::uuid)
          returning id`);
        const id = rows[0]!.id;
        for (const a of allocations)
          await tx.execute(sql`
            insert into supplier_payment_allocations (tenant_id, payment_id, invoice_id, amount)
            values (${ctx.tenantId}::uuid, ${id}::uuid, ${a.invoiceId}::uuid, ${a.amount})`);
        for (const c of input.credits)
          await tx.execute(sql`
            insert into supplier_payment_credits (tenant_id, payment_id, return_id, amount)
            values (${ctx.tenantId}::uuid, ${id}::uuid, ${c.returnId}::uuid, ${c.amount})`);
        if (from)
          await postJournal(tx, {
            sourceType: 'supplier_payment',
            sourceId: id,
            date: paidOn,
            memo: `Payment ${number[0]!.n}`,
            strict: true,
            lines: [
              { key: 'accounts_payable', debit: input.amount, supplierId: input.supplierId },
              { accountId: from.id, credit: input.amount },
            ],
          });
        await audit(tx, ctx, 'supplier_payment.recorded', 'supplier_payment', id, {
          number: number[0]!.n,
          supplierId: input.supplierId,
          amount: input.amount,
          creditsUsed,
          allocations: allocations.length,
        });
        await emitEvent(tx, ctx.tenantId, 'supplier_payment.recorded', {
          paymentId: id,
          supplierId: input.supplierId,
          amount: input.amount,
          creditsUsed,
        });
        return this.load(tx, ctx, id);
      },
      FINANCE,
    );
  }

  void(req: AppRequest, id: string, reason: string): Promise<SupplierPayment> {
    return this.scope.run(
      req,
      'payables.pay',
      async (tx, ctx) => {
        const p = await this.load(tx, ctx, id);
        if (p.status !== 'posted') throw new AppError('invalid_status', 'This payment is already voided.');
        await tx.execute(sql`
          update supplier_payments set status = 'voided', voided_at = now(), voided_by = ${ctx.userId}::uuid,
                 void_reason = ${reason}
          where tenant_id = ${ctx.tenantId}::uuid and id = ${id}::uuid`);
        const entry = await journalIdOf(tx, 'supplier_payment', id);
        if (entry)
          await reverseJournal(tx, entry, {
            sourceType: 'supplier_payment',
            sourceId: id,
            event: 'void',
            date: await today(tx, ctx),
            memo: `Payment ${p.number} voided`,
          });
        await audit(tx, ctx, 'supplier_payment.voided', 'supplier_payment', id, { reason, amount: p.amount });
        await emitEvent(tx, ctx.tenantId, 'supplier_payment.voided', {
          paymentId: id,
          supplierId: p.supplierId,
          amount: p.amount,
        });
        return this.load(tx, ctx, id);
      },
      FINANCE,
    );
  }

  get(req: AppRequest, id: string): Promise<SupplierPayment> {
    return this.scope.run(req, READ, (tx, ctx) => this.load(tx, ctx, id), FINANCE);
  }

  list(req: AppRequest, q: z.infer<typeof supplierPaymentQuery>) {
    return this.scope.run(
      req,
      READ,
      async (tx, ctx) => {
        const cursor = q.cursor && /^[0-9a-f-]{36}$/.test(q.cursor) ? q.cursor : null;
        const rows = await tx.execute<{ id: string }>(sql`
          select p.id from supplier_payments p
          where p.tenant_id = ${ctx.tenantId}::uuid
            ${q.supplierId ? sql`and p.supplier_id = ${q.supplierId}::uuid` : sql``}
            ${q.status ? sql`and p.status = ${q.status}` : sql``}
            ${q.from ? sql`and p.paid_on >= ${q.from}::date` : sql``}
            ${q.to ? sql`and p.paid_on <= ${q.to}::date` : sql``}
            ${cursor ? sql`and p.id < ${cursor}::uuid` : sql``}
          order by p.id desc limit ${q.limit + 1}`);
        const page = rows.slice(0, q.limit);
        const items: SupplierPayment[] = [];
        for (const r of page) items.push(await this.load(tx, ctx, r.id));
        return { items, nextCursor: rows.length > q.limit ? (page.at(-1)?.id ?? null) : null };
      },
      FINANCE,
    );
  }

  private async supplier(tx: Tx, ctx: TenantCtx, id: string) {
    const rows = await tx.execute<{ id: string }>(
      sql`select id from suppliers where tenant_id = ${ctx.tenantId}::uuid and id = ${id}::uuid`,
    );
    if (!rows[0]) throw new AppError('not_found', 'Supplier not found.');
  }

  private async openInvoices(
    tx: Tx,
    ctx: TenantCtx,
    supplierId: string,
    asOf: string,
  ): Promise<OpenPayable[]> {
    const rows = await tx.execute<{
      id: string;
      number: string;
      invoice_date: string;
      due_date: string;
      total: string;
      open: string;
    }>(sql`
      select * from (
        select i.id, i.number, i.invoice_date::text as invoice_date, i.due_date::text as due_date, i.total,
               app_supplier_invoice_open(i.id) as open
        from supplier_invoices i
        where i.tenant_id = ${ctx.tenantId}::uuid and i.supplier_id = ${supplierId}::uuid and i.status = 'recorded') x
      where x.open > 0
      order by x.due_date, x.invoice_date, x.id`);
    return rows.map((r) => ({
      invoiceId: r.id,
      number: r.number,
      invoiceDate: r.invoice_date,
      dueDate: r.due_date,
      total: Number(r.total),
      open: Number(r.open),
      daysOverdue: Math.max(0, daysBetween(r.due_date, asOf)),
    }));
  }

  private async openCredits(tx: Tx, ctx: TenantCtx, supplierId: string): Promise<SupplierCredit[]> {
    const rows = await tx.execute<{
      id: string;
      number: string;
      created_at: string;
      credit_total: string;
      open: string;
    }>(
      sql`
      select * from (
        select r.id, r.number, r.created_at, r.credit_total, app_supplier_credit_open(r.id) as open
        from purchase_returns r
        where r.tenant_id = ${ctx.tenantId}::uuid and r.supplier_id = ${supplierId}::uuid
          and r.supplier_invoice_id is not null) x
      where x.open > 0 order by x.id`,
    );
    return rows.map((r) => ({
      returnId: r.id,
      number: r.number,
      createdAt: iso(r.created_at)!,
      amount: Number(r.credit_total),
      open: Number(r.open),
    }));
  }

  private async load(tx: Tx, ctx: TenantCtx, id: string): Promise<SupplierPayment> {
    const rows = await tx.execute<{
      id: string;
      number: string;
      supplier_id: string;
      supplier_name: string;
      paid_on: string;
      method: SupplierPayment['method'];
      paid_from_account_id: string | null;
      paid_from_name: string | null;
      reference: string | null;
      amount: string;
      credits_used: string;
      note: string | null;
      status: SupplierPayment['status'];
      voided_at: string | null;
      void_reason: string | null;
      created_at: string;
      created_by_name: string | null;
    }>(sql`
      select p.id, p.number, p.supplier_id, s.name as supplier_name, p.paid_on::text as paid_on, p.method,
             p.paid_from_account_id, a.name as paid_from_name, p.reference, p.amount, p.credits_used, p.note, p.status,
             p.voided_at, p.void_reason, p.created_at, u.name as created_by_name
      from supplier_payments p join suppliers s on s.id = p.supplier_id
      left join gl_accounts a on a.id = p.paid_from_account_id left join users u on u.id = p.created_by
      where p.tenant_id = ${ctx.tenantId}::uuid and p.id = ${id}::uuid`);
    const p = rows[0];
    if (!p) throw new AppError('not_found', 'Payment not found.');
    const allocations = await tx.execute<{ invoice_id: string; number: string; amount: string }>(sql`
      select a.invoice_id, i.number, a.amount from supplier_payment_allocations a
      join supplier_invoices i on i.id = a.invoice_id where a.payment_id = ${id}::uuid order by i.due_date, a.id`);
    const credits = await tx.execute<{ return_id: string; number: string; amount: string }>(sql`
      select c.return_id, r.number, c.amount from supplier_payment_credits c
      join purchase_returns r on r.id = c.return_id where c.payment_id = ${id}::uuid order by c.id`);
    return {
      id: p.id,
      number: p.number,
      supplierId: p.supplier_id,
      supplierName: p.supplier_name,
      paidOn: p.paid_on,
      method: p.method,
      paidFromAccountId: p.paid_from_account_id,
      paidFromAccountName: p.paid_from_name,
      reference: p.reference,
      amount: Number(p.amount),
      creditsUsed: Number(p.credits_used),
      note: p.note,
      status: p.status,
      allocations: allocations.map((a) => ({
        invoiceId: a.invoice_id,
        invoiceNumber: a.number,
        amount: Number(a.amount),
      })),
      credits: credits.map((c) => ({
        returnId: c.return_id,
        returnNumber: c.number,
        amount: Number(c.amount),
      })),
      voidedAt: iso(p.voided_at),
      voidReason: p.void_reason,
      createdAt: iso(p.created_at)!,
      createdByName: p.created_by_name,
    };
  }
}

/**
 * Splits a payment over open invoices: as given (each within what is open, adding up to the payment),
 * or oldest due first. It never pays more than is owed.
 */
export function allocate(
  open: OpenPayable[],
  total: number,
  given: { invoiceId: string; amount: number }[] | null,
): { invoiceId: string; amount: number }[] {
  const owed = open.reduce((a, i) => a + i.open, 0);
  if (total > owed)
    throw new AppError('allocation_invalid', 'That is more than is owed to this supplier.', { owed, total });
  if (given) {
    const seen = new Set<string>();
    let sum = 0;
    for (const g of given) {
      const item = open.find((i) => i.invoiceId === g.invoiceId);
      if (!item || seen.has(g.invoiceId) || g.amount > item.open)
        throw new AppError(
          'allocation_invalid',
          'Each amount must be on an open invoice and within what is owed on it.',
          {
            invoiceId: g.invoiceId,
          },
        );
      seen.add(g.invoiceId);
      sum += g.amount;
    }
    if (sum !== total)
      throw new AppError('allocation_invalid', 'The amounts must add up to the payment and credits used.', {
        sum,
        total,
      });
    return given;
  }
  const out: { invoiceId: string; amount: number }[] = [];
  let left = total;
  for (const i of open) {
    if (left <= 0) break;
    const take = Math.min(left, i.open);
    out.push({ invoiceId: i.invoiceId, amount: take });
    left -= take;
  }
  return out;
}

@Controller()
export class PayablesController {
  constructor(@Inject(PayablesService) private readonly svc: PayablesService) {}

  @Get('supplier-payments')
  list(
    @Query(new ZodPipe(supplierPaymentQuery)) q: z.infer<typeof supplierPaymentQuery>,
    @Req() req: AppRequest,
  ) {
    return this.svc.list(req, q);
  }

  @Post('supplier-payments')
  @RequireIdempotency()
  record(@Body(new ZodPipe(supplierPaymentRequest)) body: PaymentInput, @Req() req: AppRequest) {
    return this.svc.record(req, body);
  }

  @Get('supplier-payments/:id')
  get(@Param('id', new ZodPipe(uuid)) id: string, @Req() req: AppRequest) {
    return this.svc.get(req, id);
  }

  @Post('supplier-payments/:id/void')
  @HttpCode(200)
  @RequireIdempotency()
  void(
    @Param('id', new ZodPipe(uuid)) id: string,
    @Body(new ZodPipe(voidSupplierPaymentRequest)) body: z.infer<typeof voidSupplierPaymentRequest>,
    @Req() req: AppRequest,
  ) {
    return this.svc.void(req, id, body.reason);
  }

  @Get('suppliers/:id/payables')
  payables(
    @Param('id', new ZodPipe(uuid)) id: string,
    @Query(new ZodPipe(payablesAgingQuery)) q: z.infer<typeof payablesAgingQuery>,
    @Req() req: AppRequest,
  ) {
    return this.svc.payables(req, id, q.asOf);
  }

  @Get('payables/aging')
  aging(
    @Query(new ZodPipe(payablesAgingQuery)) q: z.infer<typeof payablesAgingQuery>,
    @Req() req: AppRequest,
  ) {
    return this.svc.aging(req, q.asOf);
  }
}
