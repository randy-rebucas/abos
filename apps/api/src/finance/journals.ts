import { Body, Controller, Get, Inject, Injectable, Param, Post, Query, Req } from '@nestjs/common';
import {
  type JournalEntry,
  journalQuery,
  manualJournalRequest,
  reverseJournalRequest,
  uuid,
} from '@abos/contracts';
import { emitEvent, type Tx } from '@abos/database';
import { sql } from 'drizzle-orm';
import type { z } from 'zod';
import { RequireIdempotency } from '../common/decorators.js';
import { AppError } from '../common/errors.js';
import type { AppRequest } from '../common/request.js';
import { type TenantCtx, TenantScope } from '../common/tenant-scope.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { sourceNumber } from './books.js';
import { audit, FINANCE, iso, today } from './common.js';
import { postJournal, reverseJournal } from './posting.js';

/**
 * Journal entries (ADR-025): every entry, automatic or manual, newest first. Manual entries need
 * journals.post, a date in an open month and equal debits and credits; they are corrected by a
 * reversing entry. Automatic entries are corrected through their documents (voids, returns).
 */
@Injectable()
export class JournalsService {
  constructor(@Inject(TenantScope) private readonly scope: TenantScope) {}

  list(req: AppRequest, q: z.infer<typeof journalQuery>) {
    return this.scope.run(
      req,
      'finance.read',
      async (tx, ctx) => {
        const cursor = q.cursor && /^[0-9a-f-]{36}$/.test(q.cursor) ? q.cursor : null;
        const term = q.q ? `%${q.q.replace(/[\\%_]/g, (c) => `\\${c}`)}%` : null;
        const rows = await tx.execute<{ id: string }>(sql`
          select e.id from journal_entries e
          where e.tenant_id = ${ctx.tenantId}::uuid
            ${q.from ? sql`and e.entry_date >= ${q.from}::date` : sql``}
            ${q.to ? sql`and e.entry_date <= ${q.to}::date` : sql``}
            ${q.sourceType ? sql`and e.source_type = ${q.sourceType}` : sql``}
            ${q.sourceId ? sql`and e.source_id = ${q.sourceId}::uuid` : sql``}
            ${q.accountId ? sql`and exists (select 1 from journal_entry_lines l where l.entry_id = e.id and l.account_id = ${q.accountId}::uuid)` : sql``}
            ${q.branchId ? sql`and exists (select 1 from journal_entry_lines l where l.entry_id = e.id and l.branch_id = ${q.branchId}::uuid)` : sql``}
            ${term ? sql`and (e.number ilike ${term} or e.memo ilike ${term} or ${sourceNumber('e')} ilike ${term})` : sql``}
            ${cursor ? sql`and e.id < ${cursor}::uuid` : sql``}
          order by e.id desc limit ${q.limit + 1}`);
        const page = rows.slice(0, q.limit);
        const items: JournalEntry[] = [];
        for (const r of page) items.push(await this.load(tx, ctx, r.id));
        return { items, nextCursor: rows.length > q.limit ? (page.at(-1)?.id ?? null) : null };
      },
      FINANCE,
    );
  }

  get(req: AppRequest, id: string): Promise<JournalEntry> {
    return this.scope.run(req, 'finance.read', (tx, ctx) => this.load(tx, ctx, id), FINANCE);
  }

  create(req: AppRequest, input: z.infer<typeof manualJournalRequest>): Promise<JournalEntry> {
    return this.scope.run(
      req,
      ['journals.post'],
      async (tx, ctx) => {
        const id = await postJournal(tx, {
          sourceType: 'manual',
          sourceId: null,
          date: input.entryDate,
          memo: input.memo,
          strict: true,
          lines: input.lines.map((l) => ({
            accountId: l.accountId,
            debit: l.debit,
            credit: l.credit,
            branchId: l.branchId,
            memo: l.memo,
          })),
        });
        if (!id) throw new AppError('journal_unbalanced', 'The lines cancel each other out.');
        const entry = await this.load(tx, ctx, id);
        await audit(tx, ctx, 'journal.posted', 'journal_entry', id, {
          number: entry.number,
          entryDate: entry.entryDate,
          total: entry.total,
        });
        await emitEvent(tx, ctx.tenantId, 'journal.posted', {
          entryId: id,
          number: entry.number,
          entryDate: entry.entryDate,
          total: entry.total,
        });
        return entry;
      },
      FINANCE,
    );
  }

  reverse(req: AppRequest, id: string, input: z.infer<typeof reverseJournalRequest>): Promise<JournalEntry> {
    return this.scope.run(
      req,
      'journals.post',
      async (tx, ctx) => {
        const entry = await this.load(tx, ctx, id);
        if (entry.sourceType !== 'manual')
          throw new AppError(
            'validation_failed',
            'Entries from documents are corrected through the document (void it or return it).',
          );
        if (entry.reversedByEntryId || entry.reversesEntryId)
          throw new AppError('invalid_status', 'This entry is already reversed, or is itself a reversal.');
        const reversal = await reverseJournal(tx, id, {
          sourceType: 'manual',
          sourceId: null,
          event: 'reverse',
          date: input.entryDate ?? (await today(tx, ctx)),
          memo: input.memo,
        });
        await audit(tx, ctx, 'journal.reversed', 'journal_entry', id, {
          reversalId: reversal,
          memo: input.memo,
        });
        await emitEvent(tx, ctx.tenantId, 'journal.reversed', { entryId: id, reversalId: reversal! });
        return this.load(tx, ctx, reversal!);
      },
      FINANCE,
    );
  }

  async load(tx: Tx, ctx: TenantCtx, id: string): Promise<JournalEntry> {
    const rows = await tx.execute<{
      id: string;
      number: string;
      entry_date: string;
      original_date: string | null;
      source_type: JournalEntry['sourceType'];
      source_id: string | null;
      source_event: string;
      source_number: string | null;
      memo: string | null;
      reverses_entry_id: string | null;
      reversed_by: string | null;
      created_at: string;
      created_by_name: string | null;
    }>(sql`
      select e.id, e.number, e.entry_date::text as entry_date, e.original_date::text as original_date, e.source_type,
             e.source_id, e.source_event, ${sourceNumber('e')} as source_number, e.memo, e.reverses_entry_id,
             (select r.id from journal_entries r where r.reverses_entry_id = e.id) as reversed_by,
             e.created_at, u.name as created_by_name
      from journal_entries e left join users u on u.id = e.created_by
      where e.tenant_id = ${ctx.tenantId}::uuid and e.id = ${id}::uuid`);
    const e = rows[0];
    if (!e) throw new AppError('not_found', 'Journal entry not found.');
    const lines = await tx.execute<{
      id: string;
      account_id: string;
      code: string;
      name: string;
      branch_id: string | null;
      branch_name: string | null;
      debit: string;
      credit: string;
      memo: string | null;
      customer_id: string | null;
      supplier_id: string | null;
    }>(sql`
      select l.id, l.account_id, a.code, a.name, l.branch_id, b.name as branch_name, l.debit, l.credit, l.memo,
             l.customer_id, l.supplier_id
      from journal_entry_lines l join gl_accounts a on a.id = l.account_id left join branches b on b.id = l.branch_id
      where l.entry_id = ${id}::uuid order by l.line_no`);
    return {
      id: e.id,
      number: e.number,
      entryDate: e.entry_date,
      originalDate: e.original_date,
      sourceType: e.source_type,
      sourceId: e.source_id,
      sourceEvent: e.source_event,
      sourceNumber: e.source_number,
      memo: e.memo,
      reversesEntryId: e.reverses_entry_id,
      reversedByEntryId: e.reversed_by,
      total: lines.reduce((a, l) => a + Number(l.debit), 0),
      lines: lines.map((l) => ({
        id: l.id,
        accountId: l.account_id,
        accountCode: l.code,
        accountName: l.name,
        branchId: l.branch_id,
        branchName: l.branch_name,
        debit: Number(l.debit),
        credit: Number(l.credit),
        memo: l.memo,
        customerId: l.customer_id,
        supplierId: l.supplier_id,
      })),
      createdAt: iso(e.created_at)!,
      createdByName: e.created_by_name,
    };
  }
}

@Controller()
export class JournalsController {
  constructor(@Inject(JournalsService) private readonly svc: JournalsService) {}

  @Get('journals')
  list(@Query(new ZodPipe(journalQuery)) q: z.infer<typeof journalQuery>, @Req() req: AppRequest) {
    return this.svc.list(req, q);
  }

  @Post('journals')
  @RequireIdempotency()
  create(
    @Body(new ZodPipe(manualJournalRequest)) body: z.infer<typeof manualJournalRequest>,
    @Req() req: AppRequest,
  ) {
    return this.svc.create(req, body);
  }

  @Get('journals/:id')
  get(@Param('id', new ZodPipe(uuid)) id: string, @Req() req: AppRequest) {
    return this.svc.get(req, id);
  }

  @Post('journals/:id/reverse')
  @RequireIdempotency()
  reverse(
    @Param('id', new ZodPipe(uuid)) id: string,
    @Body(new ZodPipe(reverseJournalRequest)) body: z.infer<typeof reverseJournalRequest>,
    @Req() req: AppRequest,
  ) {
    return this.svc.reverse(req, id, body);
  }
}
