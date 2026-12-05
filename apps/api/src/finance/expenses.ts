import { Body, Controller, Get, HttpCode, Inject, Injectable, Param, Post, Query, Req } from '@nestjs/common';
import {
  createExpenseRequest,
  type Expense,
  EXPENSE_RECEIPT_MAX_BYTES,
  EXPENSE_RECEIPT_TYPES,
  expenseQuery,
  payExpenseRequest,
  uuid,
  voidExpenseRequest,
} from '@abos/contracts';
import { emitEvent, type Tx } from '@abos/database';
import { sql } from 'drizzle-orm';
import type { z } from 'zod';
import { sniffImage } from '../catalog/products.js';
import { RequireIdempotency } from '../common/decorators.js';
import { AppError } from '../common/errors.js';
import type { AppRequest } from '../common/request.js';
import { StorageService } from '../common/storage.js';
import { type TenantCtx, TenantScope } from '../common/tenant-scope.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { audit, cashAccount, FINANCE, iso, today } from './common.js';
import { journalIdOf, postJournal, reverseJournal } from './posting.js';

const READ = ['finance.read', 'expenses.manage'] as const;

/**
 * Expenses (spec §3.11 operating expenses; ADR-025): rent, power, wages, supplies. Paid now from a
 * cash, bank or e-wallet account, or kept as a bill (bills payable) and paid later. The expense
 * account comes from the category; input VAT is booked apart. Voiding reverses its entries.
 */
@Injectable()
export class ExpensesService {
  constructor(
    @Inject(TenantScope) private readonly scope: TenantScope,
    @Inject(StorageService) private readonly storage: StorageService,
  ) {}

  list(req: AppRequest, q: z.infer<typeof expenseQuery>) {
    return this.scope.run(
      req,
      READ,
      async (tx, ctx) => {
        const cursor = q.cursor && /^[0-9a-f-]{36}$/.test(q.cursor) ? q.cursor : null;
        const term = q.q ? `%${q.q.replace(/[\\%_]/g, (c) => `\\${c}`)}%` : null;
        const rows = await tx.execute<{ id: string }>(sql`
          select x.id from expenses x
          where x.tenant_id = ${ctx.tenantId}::uuid
            ${q.from ? sql`and x.expense_date >= ${q.from}::date` : sql``}
            ${q.to ? sql`and x.expense_date <= ${q.to}::date` : sql``}
            ${q.branchId ? sql`and x.branch_id = ${q.branchId}::uuid` : sql``}
            ${q.categoryId ? sql`and x.category_id = ${q.categoryId}::uuid` : sql``}
            ${q.supplierId ? sql`and x.supplier_id = ${q.supplierId}::uuid` : sql``}
            ${q.status ? sql`and x.status = ${q.status}` : sql``}
            ${term ? sql`and (x.number ilike ${term} or x.description ilike ${term} or x.payee ilike ${term} or x.reference ilike ${term})` : sql``}
            ${cursor ? sql`and x.id < ${cursor}::uuid` : sql``}
          order by x.id desc limit ${q.limit + 1}`);
        const page = rows.slice(0, q.limit);
        const items: Expense[] = [];
        for (const r of page) items.push(await this.load(tx, ctx, r.id, false));
        return { items, nextCursor: rows.length > q.limit ? (page.at(-1)?.id ?? null) : null };
      },
      FINANCE,
    );
  }

  get(req: AppRequest, id: string): Promise<Expense> {
    return this.scope.run(req, READ, (tx, ctx) => this.load(tx, ctx, id, true), FINANCE);
  }

  create(req: AppRequest, input: z.infer<typeof createExpenseRequest>): Promise<Expense> {
    return this.scope.run(
      req,
      'expenses.manage',
      async (tx, ctx) => {
        const cat = await tx.execute<{ account_id: string }>(sql`
          select account_id from expense_categories
          where tenant_id = ${ctx.tenantId}::uuid and id = ${input.categoryId}::uuid and status = 'active'`);
        if (!cat[0]) throw new AppError('validation_failed', 'Choose an active expense category.');
        const from = input.paidFromAccountId ? await cashAccount(tx, ctx, input.paidFromAccountId) : null;
        const number = await tx.execute<{ n: string }>(sql`select app_next_number('expense', 'EXP') as n`);
        const rows = await tx.execute<{ id: string }>(sql`
          insert into expenses (tenant_id, number, expense_date, branch_id, category_id, account_id, supplier_id, payee,
                                description, reference, amount, vat_amount, status, due_date, paid_on,
                                paid_from_account_id, paid_by, created_by)
          values (${ctx.tenantId}::uuid, ${number[0]!.n}, ${input.expenseDate}::date, ${input.branchId}::uuid,
                  ${input.categoryId}::uuid, ${cat[0].account_id}::uuid, ${input.supplierId}::uuid, ${input.payee},
                  ${input.description}, ${input.reference}, ${input.amount}, ${input.vatAmount},
                  ${from ? 'paid' : 'unpaid'}, ${input.dueDate}::date, ${from ? input.expenseDate : null}::date,
                  ${from?.id ?? null}::uuid, ${from ? ctx.userId : null}::uuid, ${ctx.userId}::uuid)
          returning id`);
        const id = rows[0]!.id;
        const branch = { branchId: input.branchId };
        await postJournal(tx, {
          sourceType: 'expense',
          sourceId: id,
          date: input.expenseDate,
          memo: `${number[0]!.n} ${input.description}`,
          strict: true,
          lines: [
            { accountId: cat[0].account_id, debit: input.amount - input.vatAmount, ...branch },
            { key: 'input_vat', debit: input.vatAmount, ...branch },
            from
              ? { accountId: from.id, credit: input.amount, ...branch }
              : { key: 'bills_payable', credit: input.amount, ...branch, supplierId: input.supplierId },
          ],
        });
        await audit(tx, ctx, 'expense.recorded', 'expense', id, {
          number: number[0]!.n,
          amount: input.amount,
          vatAmount: input.vatAmount,
          paid: from !== null,
        });
        await emitEvent(tx, ctx.tenantId, 'expense.recorded', {
          expenseId: id,
          amount: input.amount,
          vatAmount: input.vatAmount,
          categoryId: input.categoryId,
          branchId: input.branchId,
          paid: from !== null,
        });
        return this.load(tx, ctx, id, true);
      },
      FINANCE,
    );
  }

  pay(req: AppRequest, id: string, input: z.infer<typeof payExpenseRequest>): Promise<Expense> {
    return this.scope.run(
      req,
      'expenses.manage',
      async (tx, ctx) => {
        const e = await this.lock(tx, ctx, id);
        if (e.status !== 'unpaid') throw new AppError('invalid_status', 'Only an unpaid bill can be paid.');
        const from = await cashAccount(tx, ctx, input.paidFromAccountId);
        const paidOn = input.paidOn ?? (await today(tx, ctx));
        if (paidOn < e.expenseDate)
          throw new AppError('validation_failed', 'The payment date is before the expense date.');
        await tx.execute(sql`
          update expenses set status = 'paid', paid_on = ${paidOn}::date, paid_from_account_id = ${from.id}::uuid,
                 paid_by = ${ctx.userId}::uuid
          where tenant_id = ${ctx.tenantId}::uuid and id = ${id}::uuid`);
        await postJournal(tx, {
          sourceType: 'expense',
          sourceId: id,
          event: 'pay',
          date: paidOn,
          memo: `${e.number} paid`,
          strict: true,
          lines: [
            { key: 'bills_payable', debit: e.amount, branchId: e.branchId, supplierId: e.supplierId },
            { accountId: from.id, credit: e.amount, branchId: e.branchId },
          ],
        });
        await audit(tx, ctx, 'expense.paid', 'expense', id, { amount: e.amount, paidOn, accountId: from.id });
        await emitEvent(tx, ctx.tenantId, 'expense.paid', { expenseId: id, amount: e.amount, paidOn });
        return this.load(tx, ctx, id, true);
      },
      FINANCE,
    );
  }

  void(req: AppRequest, id: string, reason: string): Promise<Expense> {
    return this.scope.run(
      req,
      'expenses.manage',
      async (tx, ctx) => {
        const e = await this.lock(tx, ctx, id);
        if (e.status === 'voided') throw new AppError('invalid_status', 'This expense is already voided.');
        await tx.execute(sql`
          update expenses set status = 'voided', void_reason = ${reason}, voided_at = now(), voided_by = ${ctx.userId}::uuid
          where tenant_id = ${ctx.tenantId}::uuid and id = ${id}::uuid`);
        const date = await today(tx, ctx);
        for (const [event, as] of [
          ['pay', 'void_pay'],
          ['post', 'void'],
        ] as const) {
          const entry = await journalIdOf(tx, 'expense', id, event);
          if (entry)
            await reverseJournal(tx, entry, {
              sourceType: 'expense',
              sourceId: id,
              event: as,
              date,
              memo: `${e.number} voided`,
            });
        }
        await audit(tx, ctx, 'expense.voided', 'expense', id, { reason, amount: e.amount });
        await emitEvent(tx, ctx.tenantId, 'expense.voided', { expenseId: id, amount: e.amount });
        return this.load(tx, ctx, id, true);
      },
      FINANCE,
    );
  }

  /** Attaches (or replaces) the photo of the receipt; the body is the image. */
  uploadReceipt(req: AppRequest, id: string, body: unknown): Promise<Expense> {
    if (!this.storage.configured)
      throw new AppError('provider_not_configured', 'File storage is not set up on the server.');
    const declared = String(req.headers['content-type'] ?? '')
      .split(';')[0]!
      .trim();
    if (!Buffer.isBuffer(body) || body.length === 0 || body.length > EXPENSE_RECEIPT_MAX_BYTES)
      throw new AppError('image_invalid');
    const type = sniffImage(body);
    if (!type || type !== declared || !(EXPENSE_RECEIPT_TYPES as readonly string[]).includes(type))
      throw new AppError('image_invalid');
    return this.scope.run(
      req,
      'expenses.manage',
      async (tx, ctx) => {
        const e = await this.lock(tx, ctx, id);
        if (e.status === 'voided') throw new AppError('invalid_status', 'This expense is voided.');
        const key = StorageService.tenantKey(
          ctx.tenantId,
          'expenses',
          id,
          `${crypto.randomUUID()}.${type.split('/')[1]}`,
        );
        await this.storage.put(key, body, type);
        try {
          await tx.execute(sql`
            update expenses set receipt_key = ${key}, receipt_content_type = ${type}
            where tenant_id = ${ctx.tenantId}::uuid and id = ${id}::uuid`);
          await audit(tx, ctx, 'expense.receipt_attached', 'expense', id, { sizeBytes: body.length });
        } catch (err) {
          await this.storage.remove(key);
          throw err;
        }
        if (e.receiptKey) await this.storage.remove(e.receiptKey).catch(() => undefined);
        return this.load(tx, ctx, id, true);
      },
      FINANCE,
    );
  }

  private async lock(tx: Tx, ctx: TenantCtx, id: string) {
    const rows = await tx.execute<{
      number: string;
      status: Expense['status'];
      amount: string;
      branch_id: string | null;
      supplier_id: string | null;
      expense_date: string;
      receipt_key: string | null;
    }>(sql`
      select number, status, amount, branch_id, supplier_id, expense_date::text as expense_date, receipt_key from expenses
      where tenant_id = ${ctx.tenantId}::uuid and id = ${id}::uuid for update`);
    const r = rows[0];
    if (!r) throw new AppError('not_found', 'Expense not found.');
    return {
      number: r.number,
      status: r.status,
      amount: Number(r.amount),
      branchId: r.branch_id,
      supplierId: r.supplier_id,
      expenseDate: r.expense_date,
      receiptKey: r.receipt_key,
    };
  }

  async load(tx: Tx, ctx: TenantCtx, id: string, withReceipt: boolean): Promise<Expense> {
    const rows = await tx.execute<{
      id: string;
      number: string;
      expense_date: string;
      branch_id: string | null;
      branch_name: string | null;
      category_id: string;
      category_name: string;
      account_id: string;
      account_name: string;
      supplier_id: string | null;
      supplier_name: string | null;
      payee: string | null;
      description: string;
      reference: string | null;
      amount: string;
      vat_amount: string;
      status: Expense['status'];
      due_date: string | null;
      paid_on: string | null;
      paid_from_account_id: string | null;
      paid_from_name: string | null;
      receipt_key: string | null;
      void_reason: string | null;
      voided_at: string | null;
      created_at: string;
      created_by_name: string | null;
    }>(sql`
      select x.id, x.number, x.expense_date::text as expense_date, x.branch_id, b.name as branch_name, x.category_id,
             c.name as category_name, x.account_id, a.name as account_name, x.supplier_id, s.name as supplier_name,
             x.payee, x.description, x.reference, x.amount, x.vat_amount, x.status, x.due_date::text as due_date,
             x.paid_on::text as paid_on, x.paid_from_account_id, p.name as paid_from_name, x.receipt_key, x.void_reason,
             x.voided_at, x.created_at, u.name as created_by_name
      from expenses x
      join expense_categories c on c.id = x.category_id
      join gl_accounts a on a.id = x.account_id
      left join gl_accounts p on p.id = x.paid_from_account_id
      left join branches b on b.id = x.branch_id
      left join suppliers s on s.id = x.supplier_id
      left join users u on u.id = x.created_by
      where x.tenant_id = ${ctx.tenantId}::uuid and x.id = ${id}::uuid`);
    const r = rows[0];
    if (!r) throw new AppError('not_found', 'Expense not found.');
    return {
      id: r.id,
      number: r.number,
      expenseDate: r.expense_date,
      branchId: r.branch_id,
      branchName: r.branch_name,
      categoryId: r.category_id,
      categoryName: r.category_name,
      accountId: r.account_id,
      accountName: r.account_name,
      supplierId: r.supplier_id,
      supplierName: r.supplier_name,
      payee: r.payee,
      description: r.description,
      reference: r.reference,
      amount: Number(r.amount),
      vatAmount: Number(r.vat_amount),
      status: r.status,
      dueDate: r.due_date,
      paidOn: r.paid_on,
      paidFromAccountId: r.paid_from_account_id,
      paidFromAccountName: r.paid_from_name,
      receiptUrl: withReceipt && r.receipt_key ? await this.storage.signedUrl(r.receipt_key) : null,
      voidReason: r.void_reason,
      voidedAt: iso(r.voided_at),
      createdAt: iso(r.created_at)!,
      createdByName: r.created_by_name,
    };
  }
}

@Controller()
export class ExpensesController {
  constructor(@Inject(ExpensesService) private readonly svc: ExpensesService) {}

  @Get('expenses')
  list(@Query(new ZodPipe(expenseQuery)) q: z.infer<typeof expenseQuery>, @Req() req: AppRequest) {
    return this.svc.list(req, q);
  }

  @Post('expenses')
  @RequireIdempotency()
  create(
    @Body(new ZodPipe(createExpenseRequest)) body: z.infer<typeof createExpenseRequest>,
    @Req() req: AppRequest,
  ) {
    return this.svc.create(req, body);
  }

  @Get('expenses/:id')
  get(@Param('id', new ZodPipe(uuid)) id: string, @Req() req: AppRequest) {
    return this.svc.get(req, id);
  }

  @Post('expenses/:id/pay')
  @HttpCode(200)
  @RequireIdempotency()
  pay(
    @Param('id', new ZodPipe(uuid)) id: string,
    @Body(new ZodPipe(payExpenseRequest)) body: z.infer<typeof payExpenseRequest>,
    @Req() req: AppRequest,
  ) {
    return this.svc.pay(req, id, body);
  }

  @Post('expenses/:id/void')
  @HttpCode(200)
  @RequireIdempotency()
  void(
    @Param('id', new ZodPipe(uuid)) id: string,
    @Body(new ZodPipe(voidExpenseRequest)) body: z.infer<typeof voidExpenseRequest>,
    @Req() req: AppRequest,
  ) {
    return this.svc.void(req, id, body.reason);
  }

  @Post('expenses/:id/receipt')
  uploadReceipt(@Param('id', new ZodPipe(uuid)) id: string, @Req() req: AppRequest) {
    return this.svc.uploadReceipt(req, id, req.body);
  }
}
