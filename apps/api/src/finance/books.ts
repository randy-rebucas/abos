import {
  Body,
  Controller,
  Get,
  Inject,
  Injectable,
  Param,
  Patch,
  Post,
  Put,
  Query,
  Req,
} from '@nestjs/common';
import {
  type AccountLedger,
  accountLedgerQuery,
  type AccountType,
  createExpenseCategoryRequest,
  createGlAccountRequest,
  type ExpenseCategory,
  type FinanceSettings,
  type GlAccount,
  glAccountQuery,
  lockPeriodRequest,
  type TrialBalance,
  trialBalanceQuery,
  updateExpenseCategoryRequest,
  updateFinanceSettingsRequest,
  updateGlAccountRequest,
  uuid,
} from '@abos/contracts';
import { emitEvent, type Tx } from '@abos/database';
import { sql } from 'drizzle-orm';
import type { z } from 'zod';
import { AppError } from '../common/errors.js';
import type { AppRequest } from '../common/request.js';
import { type TenantCtx, TenantScope } from '../common/tenant-scope.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { audit, FINANCE, iso, normal, today } from './common.js';

/** Who may see the chart: bookkeepers, and those who pick accounts on expenses and payments. */
const CHART_READ = ['finance.read', 'accounts.manage', 'expenses.manage', 'payables.pay'] as const;
const LEDGER_LIMIT = 1000;

/** The number of the document an entry came from (invoice, EXP-, GRN-, ...). */
export const sourceNumber = (e: string) =>
  sql.raw(`case ${e}.source_type
    when 'sale' then (select lpad(x.invoice_no::text, 10, '0') from sales x where x.id = ${e}.source_id)
    when 'sale_return' then (select lpad(x.return_no::text, 10, '0') from sale_returns x where x.id = ${e}.source_id)
    when 'cash_session' then (select x.number::text from cash_sessions x where x.id = ${e}.source_id)
    when 'customer_payment' then (select x.number from customer_payments x where x.id = ${e}.source_id)
    when 'stock_adjustment' then (select x.number from stock_adjustments x where x.id = ${e}.source_id)
    when 'stock_count' then (select x.number from stock_counts x where x.id = ${e}.source_id)
    when 'stock_transfer' then (select x.number from stock_transfers x where x.id = ${e}.source_id)
    when 'goods_receipt' then (select x.number from goods_receipts x where x.id = ${e}.source_id)
    when 'purchase_return' then (select x.number from purchase_returns x where x.id = ${e}.source_id)
    when 'supplier_invoice' then (select x.number from supplier_invoices x where x.id = ${e}.source_id)
    when 'supplier_payment' then (select x.number from supplier_payments x where x.id = ${e}.source_id)
    when 'expense' then (select x.number from expenses x where x.id = ${e}.source_id)
    else null end`);

interface AccountRow extends Record<string, unknown> {
  id: string;
  code: string;
  name: string;
  type: AccountType;
  subtype: GlAccount['subtype'];
  system_key: string | null;
  description: string | null;
  status: GlAccount['status'];
  balance: string;
  used: boolean;
  created_at: string;
  updated_at: string;
}

/**
 * The chart of accounts, the month lock and the books' reports that are not statements: the trial
 * balance and an account's ledger (spec §3.11; ADR-025).
 */
@Injectable()
export class BooksService {
  constructor(@Inject(TenantScope) private readonly scope: TenantScope) {}

  accounts(req: AppRequest, q: z.infer<typeof glAccountQuery>): Promise<{ items: GlAccount[] }> {
    return this.scope.run(
      req,
      CHART_READ,
      async (tx, ctx) => {
        const rows = await tx.execute<AccountRow>(sql`${this.accountSelect(tx, ctx)}
          where a.tenant_id = ${ctx.tenantId}::uuid
            ${q.status ? sql`and a.status = ${q.status}` : sql``}
            ${q.type ? sql`and a.type = ${q.type}` : sql``}
            ${q.subtype ? sql`and a.subtype = ${q.subtype}` : sql``}
          order by a.code`);
        return { items: rows.map(toAccount) };
      },
      FINANCE,
    );
  }

  createAccount(req: AppRequest, input: z.infer<typeof createGlAccountRequest>): Promise<GlAccount> {
    return this.scope.run(
      req,
      'accounts.manage',
      async (tx, ctx) => {
        const rows = await tx.execute<{ id: string }>(sql`
          insert into gl_accounts (tenant_id, code, name, type, subtype, description)
          values (${ctx.tenantId}::uuid, ${input.code}, ${input.name}, app_account_type(${input.subtype}), ${input.subtype},
                  ${input.description})
          returning id`);
        await audit(tx, ctx, 'gl_account.created', 'gl_account', rows[0]!.id, {
          code: input.code,
          name: input.name,
        });
        return this.account(tx, ctx, rows[0]!.id);
      },
      FINANCE,
    );
  }

  updateAccount(
    req: AppRequest,
    id: string,
    input: z.infer<typeof updateGlAccountRequest>,
  ): Promise<GlAccount> {
    return this.scope.run(
      req,
      'accounts.manage',
      async (tx, ctx) => {
        await this.account(tx, ctx, id);
        const cols = {
          code: 'code',
          name: 'name',
          subtype: 'subtype',
          description: 'description',
          status: 'status',
        };
        const sets = Object.entries(input)
          .filter(([k, v]) => v !== undefined && k in cols)
          .map(([k, v]) => sql`${sql.identifier(cols[k as keyof typeof cols])} = ${v as string | null}`);
        if (sets.length > 0)
          await tx.execute(
            sql`update gl_accounts set ${sql.join(sets, sql`, `)} where tenant_id = ${ctx.tenantId}::uuid and id = ${id}::uuid`,
          );
        await audit(tx, ctx, 'gl_account.updated', 'gl_account', id, { fields: Object.keys(input) });
        return this.account(tx, ctx, id);
      },
      FINANCE,
    );
  }

  ledger(req: AppRequest, id: string, q: z.infer<typeof accountLedgerQuery>): Promise<AccountLedger> {
    return this.scope.run(
      req,
      'finance.read',
      async (tx, ctx) => {
        const account = await this.account(tx, ctx, id);
        const to = q.to ?? (await today(tx, ctx));
        const from = q.from ?? null;
        if (from && from > to)
          throw new AppError('validation_failed', 'The start date is after the end date.');
        const branch = q.branchId ? sql`and l.branch_id = ${q.branchId}::uuid` : sql``;
        const open = from
          ? await tx.execute<{ v: string }>(sql`
              select coalesce(sum(l.debit - l.credit), 0) as v from journal_entry_lines l
              where l.tenant_id = ${ctx.tenantId}::uuid and l.account_id = ${id}::uuid and l.entry_date < ${from}::date ${branch}`)
          : [{ v: '0' }];
        const rows = await tx.execute<{
          entry_id: string;
          number: string;
          entry_date: string;
          source_type: AccountLedger['lines'][number]['sourceType'];
          source_id: string | null;
          source_number: string | null;
          memo: string | null;
          branch_name: string | null;
          debit: string;
          credit: string;
        }>(sql`
          select e.id as entry_id, e.number, l.entry_date::text as entry_date, e.source_type, e.source_id,
                 ${sourceNumber('e')} as source_number, coalesce(l.memo, e.memo) as memo, b.name as branch_name,
                 l.debit, l.credit
          from journal_entry_lines l join journal_entries e on e.id = l.entry_id
          left join branches b on b.id = l.branch_id
          where l.tenant_id = ${ctx.tenantId}::uuid and l.account_id = ${id}::uuid and l.entry_date <= ${to}::date
            ${from ? sql`and l.entry_date >= ${from}::date` : sql``} ${branch}
          order by l.entry_date, e.number, l.line_no
          limit ${LEDGER_LIMIT + 1}`);
        const truncated = rows.length > LEDGER_LIMIT;
        let running = normal(account.type, Number(open[0]!.v));
        const opening = running;
        const lines = rows.slice(0, LEDGER_LIMIT).map((r) => {
          running += normal(account.type, Number(r.debit) - Number(r.credit));
          return {
            entryId: r.entry_id,
            number: r.number,
            entryDate: r.entry_date,
            sourceType: r.source_type,
            sourceId: r.source_id,
            sourceNumber: r.source_number,
            memo: r.memo,
            branchName: r.branch_name,
            debit: Number(r.debit),
            credit: Number(r.credit),
            balance: running,
          };
        });
        const close = await tx.execute<{ v: string }>(sql`
          select coalesce(sum(l.debit - l.credit), 0) as v from journal_entry_lines l
          where l.tenant_id = ${ctx.tenantId}::uuid and l.account_id = ${id}::uuid and l.entry_date <= ${to}::date ${branch}`);
        return {
          account,
          from,
          to,
          opening,
          closing: normal(account.type, Number(close[0]!.v)),
          lines,
          truncated,
        };
      },
      FINANCE,
    );
  }

  trialBalance(req: AppRequest, q: z.infer<typeof trialBalanceQuery>): Promise<TrialBalance> {
    return this.scope.run(
      req,
      'finance.read',
      async (tx, ctx) => {
        const to = q.to ?? (await today(tx, ctx));
        const from = q.from ?? null;
        if (from && from > to)
          throw new AppError('validation_failed', 'The start date is after the end date.');
        const inPeriod = from ? sql`l.entry_date >= ${from}::date` : sql`true`;
        const rows = await tx.execute<{
          id: string;
          code: string;
          name: string;
          type: AccountType;
          subtype: GlAccount['subtype'];
          opening: string;
          debit: string;
          credit: string;
        }>(sql`
          select a.id, a.code, a.name, a.type, a.subtype,
                 coalesce(sum(l.debit - l.credit) filter (where not (${inPeriod})), 0) as opening,
                 coalesce(sum(l.debit) filter (where ${inPeriod}), 0) as debit,
                 coalesce(sum(l.credit) filter (where ${inPeriod}), 0) as credit
          from gl_accounts a
          left join journal_entry_lines l on l.account_id = a.id and l.entry_date <= ${to}::date
            ${q.branchId ? sql`and l.branch_id = ${q.branchId}::uuid` : sql``}
          where a.tenant_id = ${ctx.tenantId}::uuid
          group by a.id
          having count(l.id) > 0
          order by a.code`);
        const out = rows.map((r) => {
          const opening = Number(r.opening);
          const debit = Number(r.debit);
          const credit = Number(r.credit);
          return {
            accountId: r.id,
            code: r.code,
            name: r.name,
            type: r.type,
            subtype: r.subtype,
            opening,
            debit,
            credit,
            closing: opening + debit - credit,
          };
        });
        const totals = out.reduce(
          (t, r) => ({
            opening: t.opening + r.opening,
            debit: t.debit + r.debit,
            credit: t.credit + r.credit,
            closing: t.closing + r.closing,
          }),
          { opening: 0, debit: 0, credit: 0, closing: 0 },
        );
        return { from, to, branchId: q.branchId ?? null, rows: out, totals };
      },
      FINANCE,
    );
  }

  settings(req: AppRequest): Promise<FinanceSettings> {
    return this.scope.run(req, null, (tx, ctx) => this.loadSettings(tx, ctx), FINANCE);
  }

  updateSettings(
    req: AppRequest,
    input: z.infer<typeof updateFinanceSettingsRequest>,
  ): Promise<FinanceSettings> {
    return this.scope.run(
      req,
      'accounts.manage',
      async (tx, ctx) => {
        await tx.execute(sql`
          update finance_settings set fiscal_year_start_month = ${input.fiscalYearStartMonth}, updated_by = ${ctx.userId}::uuid
          where tenant_id = ${ctx.tenantId}::uuid`);
        await audit(tx, ctx, 'finance.settings_updated', 'tenant', ctx.tenantId, { ...input });
        return this.loadSettings(tx, ctx);
      },
      FINANCE,
    );
  }

  /** Locks every month through a month end that has passed, or moves the lock back (reopens). */
  lock(req: AppRequest, input: z.infer<typeof lockPeriodRequest>): Promise<FinanceSettings> {
    return this.scope.run(
      req,
      'periods.lock',
      async (tx, ctx) => {
        const before = await this.loadSettings(tx, ctx);
        const d = input.lockedThrough;
        if (d !== null) {
          const end = new Date(`${d}T00:00:00Z`);
          end.setUTCDate(end.getUTCDate() + 1);
          if (end.getUTCDate() !== 1)
            throw new AppError('validation_failed', 'Lock through the last day of a month.', {
              lockedThrough: d,
            });
          if (d >= (await today(tx, ctx)))
            throw new AppError('validation_failed', 'Only a month that has ended can be locked.', {
              lockedThrough: d,
            });
        }
        await tx.execute(sql`
          update finance_settings set locked_through = ${d}::date, updated_by = ${ctx.userId}::uuid
          where tenant_id = ${ctx.tenantId}::uuid`);
        const reopened = before.lockedThrough !== null && (d === null || d < before.lockedThrough);
        await audit(
          tx,
          ctx,
          reopened ? 'finance.period_reopened' : 'finance.period_locked',
          'tenant',
          ctx.tenantId,
          {
            lockedThrough: d,
            previous: before.lockedThrough,
            reason: input.reason,
          },
        );
        await emitEvent(tx, ctx.tenantId, 'finance.period_locked', {
          lockedThrough: d,
          previous: before.lockedThrough,
        });
        return this.loadSettings(tx, ctx);
      },
      FINANCE,
    );
  }

  categories(req: AppRequest): Promise<{ items: ExpenseCategory[] }> {
    return this.scope.run(
      req,
      CHART_READ,
      async (tx, ctx) => ({ items: await this.loadCategories(tx, ctx) }),
      FINANCE,
    );
  }

  createCategory(
    req: AppRequest,
    input: z.infer<typeof createExpenseCategoryRequest>,
  ): Promise<ExpenseCategory> {
    return this.scope.run(
      req,
      'accounts.manage',
      async (tx, ctx) => {
        const rows = await tx.execute<{ id: string }>(sql`
          insert into expense_categories (tenant_id, name, account_id)
          values (${ctx.tenantId}::uuid, ${input.name}, ${input.accountId}::uuid) returning id`);
        await audit(tx, ctx, 'expense_category.created', 'expense_category', rows[0]!.id, { ...input });
        return (await this.loadCategories(tx, ctx, rows[0]!.id))[0]!;
      },
      FINANCE,
    );
  }

  updateCategory(
    req: AppRequest,
    id: string,
    input: z.infer<typeof updateExpenseCategoryRequest>,
  ): Promise<ExpenseCategory> {
    return this.scope.run(
      req,
      'accounts.manage',
      async (tx, ctx) => {
        if (!(await this.loadCategories(tx, ctx, id))[0]) throw new AppError('not_found');
        const sets = [
          input.name !== undefined ? sql`name = ${input.name}` : null,
          input.accountId !== undefined ? sql`account_id = ${input.accountId}::uuid` : null,
          input.status !== undefined ? sql`status = ${input.status}` : null,
        ].filter((s) => s !== null);
        if (sets.length > 0)
          await tx.execute(
            sql`update expense_categories set ${sql.join(sets, sql`, `)} where tenant_id = ${ctx.tenantId}::uuid and id = ${id}::uuid`,
          );
        await audit(tx, ctx, 'expense_category.updated', 'expense_category', id, {
          fields: Object.keys(input),
        });
        return (await this.loadCategories(tx, ctx, id))[0]!;
      },
      FINANCE,
    );
  }

  private async loadCategories(tx: Tx, ctx: TenantCtx, id?: string): Promise<ExpenseCategory[]> {
    const rows = await tx.execute<{
      id: string;
      name: string;
      account_id: string;
      code: string;
      account_name: string;
      status: ExpenseCategory['status'];
    }>(sql`
      select c.id, c.name, c.account_id, a.code, a.name as account_name, c.status
      from expense_categories c join gl_accounts a on a.id = c.account_id
      where c.tenant_id = ${ctx.tenantId}::uuid ${id ? sql`and c.id = ${id}::uuid` : sql``}
      order by c.name`);
    return rows.map((r) => ({
      id: r.id,
      name: r.name,
      accountId: r.account_id,
      accountCode: r.code,
      accountName: r.account_name,
      status: r.status,
    }));
  }

  private async loadSettings(tx: Tx, ctx: TenantCtx): Promise<FinanceSettings> {
    const rows = await tx.execute<{
      locked_through: string | null;
      fiscal_year_start_month: number;
      updated_at: string;
    }>(
      sql`select locked_through::text as locked_through, fiscal_year_start_month, updated_at from finance_settings
          where tenant_id = ${ctx.tenantId}::uuid`,
    );
    const r = rows[0];
    return {
      lockedThrough: r?.locked_through ?? null,
      fiscalYearStartMonth: r?.fiscal_year_start_month ?? 1,
      updatedAt: r ? iso(r.updated_at) : null,
    };
  }

  async account(tx: Tx, ctx: TenantCtx, id: string): Promise<GlAccount> {
    const rows = await tx.execute<AccountRow>(
      sql`${this.accountSelect(tx, ctx)} where a.tenant_id = ${ctx.tenantId}::uuid and a.id = ${id}::uuid`,
    );
    if (!rows[0]) throw new AppError('not_found', 'Account not found.');
    return toAccount(rows[0]);
  }

  /** Balances come from journal lines, which only finance.read can see (RLS); others see zero. */
  private accountSelect(_tx: Tx, _ctx: TenantCtx) {
    return sql`
      select a.id, a.code, a.name, a.type, a.subtype, a.system_key, a.description, a.status, a.created_at, a.updated_at,
             coalesce((select sum(l.debit - l.credit) from journal_entry_lines l
                       where l.account_id = a.id and l.entry_date <= (now() at time zone t.timezone)::date), 0) as balance,
             exists (select 1 from journal_entry_lines l where l.account_id = a.id) as used
      from gl_accounts a join tenants t on t.id = a.tenant_id`;
  }
}

function toAccount(r: AccountRow): GlAccount {
  return {
    id: r.id,
    code: r.code,
    name: r.name,
    type: r.type,
    subtype: r.subtype,
    systemKey: r.system_key,
    description: r.description,
    status: r.status,
    balance: normal(r.type, Number(r.balance)),
    used: r.used,
    createdAt: iso(r.created_at)!,
    updatedAt: iso(r.updated_at)!,
  };
}

@Controller()
export class BooksController {
  constructor(@Inject(BooksService) private readonly svc: BooksService) {}

  @Get('gl-accounts')
  accounts(@Query(new ZodPipe(glAccountQuery)) q: z.infer<typeof glAccountQuery>, @Req() req: AppRequest) {
    return this.svc.accounts(req, q);
  }

  @Post('gl-accounts')
  create(
    @Body(new ZodPipe(createGlAccountRequest)) body: z.infer<typeof createGlAccountRequest>,
    @Req() req: AppRequest,
  ) {
    return this.svc.createAccount(req, body);
  }

  @Patch('gl-accounts/:id')
  update(
    @Param('id', new ZodPipe(uuid)) id: string,
    @Body(new ZodPipe(updateGlAccountRequest)) body: z.infer<typeof updateGlAccountRequest>,
    @Req() req: AppRequest,
  ) {
    return this.svc.updateAccount(req, id, body);
  }

  @Get('gl-accounts/:id/ledger')
  ledger(
    @Param('id', new ZodPipe(uuid)) id: string,
    @Query(new ZodPipe(accountLedgerQuery)) q: z.infer<typeof accountLedgerQuery>,
    @Req() req: AppRequest,
  ) {
    return this.svc.ledger(req, id, q);
  }

  @Get('finance/trial-balance')
  trialBalance(
    @Query(new ZodPipe(trialBalanceQuery)) q: z.infer<typeof trialBalanceQuery>,
    @Req() req: AppRequest,
  ) {
    return this.svc.trialBalance(req, q);
  }

  @Get('finance/settings')
  settings(@Req() req: AppRequest) {
    return this.svc.settings(req);
  }

  @Put('finance/settings')
  updateSettings(
    @Body(new ZodPipe(updateFinanceSettingsRequest)) body: z.infer<typeof updateFinanceSettingsRequest>,
    @Req() req: AppRequest,
  ) {
    return this.svc.updateSettings(req, body);
  }

  @Put('finance/lock')
  lock(
    @Body(new ZodPipe(lockPeriodRequest)) body: z.infer<typeof lockPeriodRequest>,
    @Req() req: AppRequest,
  ) {
    return this.svc.lock(req, body);
  }

  @Get('expense-categories')
  categories(@Req() req: AppRequest) {
    return this.svc.categories(req);
  }

  @Post('expense-categories')
  createCategory(
    @Body(new ZodPipe(createExpenseCategoryRequest)) body: z.infer<typeof createExpenseCategoryRequest>,
    @Req() req: AppRequest,
  ) {
    return this.svc.createCategory(req, body);
  }

  @Patch('expense-categories/:id')
  updateCategory(
    @Param('id', new ZodPipe(uuid)) id: string,
    @Body(new ZodPipe(updateExpenseCategoryRequest)) body: z.infer<typeof updateExpenseCategoryRequest>,
    @Req() req: AppRequest,
  ) {
    return this.svc.updateCategory(req, id, body);
  }
}
