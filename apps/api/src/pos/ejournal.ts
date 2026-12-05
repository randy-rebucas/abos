import { createHash } from 'node:crypto';
import { Controller, Get, Inject, Injectable, Logger, Param, Query, Req, Res } from '@nestjs/common';
import { eJournalQuery, type Receipt, uuid, type ZReading } from '@abos/contracts';
import { appendAudit, type Tx } from '@abos/database';
import { sql } from 'drizzle-orm';
import type { Response } from 'express';
import type { z } from 'zod';
import type { AppRequest } from '../common/request.js';
import { StorageService } from '../common/storage.js';
import { type TenantCtx, TenantScope } from '../common/tenant-scope.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { iso, loadSettings, loadTerminal, POS } from './common.js';
import { ReadingsService } from './readings.js';
import { plainMoney, qty, receiptText, zText } from './receipt-text.js';
import { ReturnsService } from './returns.js';
import { receiptHeader, SalesService } from './sales.js';

type Format = 'txt' | 'csv';
const READ = ['pos.read', 'pos.z_reading'] as const;
const CONTENT_TYPE: Record<Format, string> = {
  txt: 'text/plain; charset=utf-8',
  csv: 'text/csv; charset=utf-8',
};

interface Journal {
  terminalCode: string;
  body: string;
}

/**
 * The electronic journal (ADR-023): every invoice, return slip and Z reading of one terminal on
 * one business date (the branch's time zone), as printed, in issue order; and the same documents
 * as CSV, one row per line. After each Z reading the day's journal is archived to file storage;
 * a download serves that copy while nothing on the day has changed since, else builds it afresh.
 */
@Injectable()
export class EJournalService {
  private readonly logger = new Logger('EJournal');

  constructor(
    @Inject(TenantScope) private readonly scope: TenantScope,
    @Inject(SalesService) private readonly sales: SalesService,
    @Inject(ReturnsService) private readonly returns: ReturnsService,
    @Inject(ReadingsService) private readonly readings: ReadingsService,
    @Inject(StorageService) private readonly storage: StorageService,
  ) {
    readings.onZPosted((req, zr) => this.archive(req, zr));
  }

  async download(
    req: AppRequest,
    terminalId: string,
    q: z.infer<typeof eJournalQuery>,
  ): Promise<{ body: Buffer; filename: string; source: 'archive' | 'generated'; sha256: string }> {
    const found = await this.scope.run(
      req,
      READ,
      async (tx, ctx) => {
        const terminal = await loadTerminal(tx, ctx, terminalId);
        const rows = await tx.execute<{ storage_key: string; sha256: string; fresh: boolean }>(sql`
          select f.storage_key, f.sha256,
                 f.created_at >= greatest(
                   (select max(greatest(s.created_at, coalesce(s.voided_at, s.created_at))) from sales s
                     where s.terminal_id = f.terminal_id and ${onDate(sql`s.sold_at`, q.date, terminalId)}),
                   (select max(r.created_at) from sale_returns r
                     where r.terminal_id = f.terminal_id and ${onDate(sql`r.created_at`, q.date, terminalId)}),
                   (select max(z.created_at) from z_readings z
                     where z.terminal_id = f.terminal_id and z.business_date = ${q.date}::date)) as fresh
          from e_journal_files f
          where f.tenant_id = ${ctx.tenantId}::uuid and f.terminal_id = ${terminalId}::uuid
            and f.business_date = ${q.date}::date and f.format = ${q.format}
          order by f.created_at desc limit 1`);
        const stored = rows[0]?.fresh ? rows[0] : null;
        const built = stored ? null : await this.build(tx, ctx, terminalId, q.date, q.format);
        return { code: terminal.code, stored, built };
      },
      POS,
    );
    const filename = `EJ-${found.code}-${q.date}.${q.format}`;
    if (found.stored && this.storage.configured) {
      const body = await this.storage.get(found.stored.storage_key).catch(() => null);
      if (body && sha256(body) === found.stored.sha256)
        return { body, filename, source: 'archive', sha256: found.stored.sha256 };
    }
    const body =
      found.built !== null
        ? Buffer.from(found.built.body, 'utf8')
        : Buffer.from(
            (
              await this.scope.run(
                req,
                READ,
                (tx, ctx) => this.build(tx, ctx, terminalId, q.date, q.format),
                POS,
              )
            ).body,
            'utf8',
          );
    return { body, filename, source: 'generated', sha256: sha256(body) };
  }

  /** The archived copies for a terminal (each Z reading stores its day). */
  files(req: AppRequest, terminalId: string) {
    return this.scope.run(
      req,
      READ,
      async (tx, ctx) => {
        await loadTerminal(tx, ctx, terminalId);
        const rows = await tx.execute<{
          business_date: string;
          format: Format;
          bytes: number;
          sha256: string;
          created_at: string;
          z_no: string;
        }>(sql`
          select f.business_date::text as business_date, f.format, f.bytes, f.sha256, f.created_at, z.z_no
          from e_journal_files f join z_readings z on z.id = f.z_reading_id
          where f.tenant_id = ${ctx.tenantId}::uuid and f.terminal_id = ${terminalId}::uuid
          order by f.created_at desc limit 200`);
        return {
          items: rows.map((r) => ({
            businessDate: r.business_date,
            format: r.format,
            bytes: Number(r.bytes),
            sha256: r.sha256,
            zNumber: Number(r.z_no),
            createdAt: iso(r.created_at)!,
          })),
        };
      },
      POS,
    );
  }

  /** After a Z reading: store the day's journal in both formats. Best effort; never throws. */
  private async archive(req: AppRequest, zr: ZReading): Promise<void> {
    if (!this.storage.configured) return;
    try {
      const made = await this.scope.run(
        req,
        'pos.z_reading',
        async (tx, ctx) => ({
          ctx,
          txt: await this.build(tx, ctx, zr.terminalId, zr.businessDate, 'txt'),
          csv: await this.build(tx, ctx, zr.terminalId, zr.businessDate, 'csv'),
        }),
        POS,
      );
      const stored: { format: Format; key: string; bytes: number; sha256: string }[] = [];
      for (const format of ['txt', 'csv'] as const) {
        const body = Buffer.from(made[format].body, 'utf8');
        const key = StorageService.tenantKey(
          made.ctx.tenantId,
          'e-journal',
          zr.terminalId,
          `${zr.businessDate}-z${zr.zNumber}.${format}`,
        );
        await this.storage.put(key, body, CONTENT_TYPE[format]);
        stored.push({ format, key, bytes: body.length, sha256: sha256(body) });
      }
      await this.scope.run(
        req,
        'pos.z_reading',
        async (tx, ctx) => {
          const branch = await tx.execute<{ branch_id: string }>(
            sql`select branch_id from pos_terminals where id = ${zr.terminalId}::uuid`,
          );
          for (const f of stored)
            await tx.execute(sql`
              insert into e_journal_files (tenant_id, terminal_id, branch_id, z_reading_id, business_date, format,
                storage_key, bytes, sha256)
              values (${ctx.tenantId}::uuid, ${zr.terminalId}::uuid, ${branch[0]!.branch_id}::uuid, ${zr.id}::uuid,
                ${zr.businessDate}::date, ${f.format}, ${f.key}, ${f.bytes}, ${f.sha256})
              on conflict do nothing`);
          await appendAudit(tx, {
            tenantId: ctx.tenantId,
            actorUserId: ctx.userId,
            action: 'pos.e_journal_archived',
            entityType: 'z_reading',
            entityId: zr.id,
            metadata: {
              terminalId: zr.terminalId,
              businessDate: zr.businessDate,
              files: stored.map((f) => f.sha256),
            },
            ip: ctx.ip,
          });
        },
        POS,
      );
    } catch (e) {
      this.logger.warn(`E-journal archive for Z ${zr.id} failed: ${String(e)}`);
    }
  }

  private async build(
    tx: Tx,
    ctx: TenantCtx,
    terminalId: string,
    date: string,
    format: Format,
  ): Promise<Journal> {
    const terminal = await loadTerminal(tx, ctx, terminalId);
    const docs = await tx.execute<{ kind: 'sale' | 'return' | 'z'; id: string; at: string; no: string }>(sql`
      select 'sale' as kind, s.id, s.sold_at as at, s.invoice_no as no from sales s
        where s.tenant_id = ${ctx.tenantId}::uuid and s.terminal_id = ${terminalId}::uuid and ${onDate(sql`s.sold_at`, date, terminalId)}
      union all
      select 'return', r.id, r.created_at, r.return_no from sale_returns r
        where r.tenant_id = ${ctx.tenantId}::uuid and r.terminal_id = ${terminalId}::uuid and ${onDate(sql`r.created_at`, date, terminalId)}
      union all
      select 'z', z.id, z.created_at, z.z_no from z_readings z
        where z.tenant_id = ${ctx.tenantId}::uuid and z.terminal_id = ${terminalId}::uuid and z.business_date = ${date}::date
      order by at, no`);
    const receipts: { kind: 'sale' | 'return'; receipt: Receipt }[] = [];
    const zs: ZReading[] = [];
    const order: ({ kind: 'sale' | 'return'; i: number } | { kind: 'z'; i: number })[] = [];
    for (const d of docs) {
      if (d.kind === 'z') {
        order.push({ kind: 'z', i: zs.length });
        zs.push(await this.readings.load(tx, ctx, d.id));
      } else {
        order.push({ kind: d.kind, i: receipts.length });
        const receipt =
          d.kind === 'sale'
            ? await this.sales.receiptOf(tx, ctx, d.id)
            : await this.returns.receiptOf(tx, ctx, d.id);
        receipts.push({ kind: d.kind, receipt });
      }
    }

    if (format === 'csv') {
      const rows: string[][] = [
        [
          'document',
          'number',
          'invoice_returned',
          'issued_at',
          'status',
          'line_no',
          'description',
          'quantity',
          'unit_price',
          'amount',
          'discount',
          'tax_class',
          'document_total',
          'currency',
        ],
      ];
      for (const o of order) {
        if (o.kind === 'z') {
          const z = zs[o.i]!;
          rows.push([
            'z_reading',
            String(z.zNumber),
            '',
            z.createdAt,
            'posted',
            '',
            'Net sales',
            '',
            '',
            '',
            '',
            '',
            plainMoney(z.netSales),
            z.currency,
          ]);
          continue;
        }
        const r = receipts[o.i]!.receipt;
        r.lines.forEach((l, n) =>
          rows.push([
            r.kind === 'sale' ? 'invoice' : 'return',
            r.number,
            r.originalInvoiceNumber ?? '',
            r.issuedAt,
            r.voided ? 'voided' : 'completed',
            String(n + 1),
            l.description,
            qty(l.quantity),
            plainMoney(l.unitPrice),
            plainMoney(l.amount),
            plainMoney(l.discount),
            l.taxClass,
            plainMoney(r.totals.total),
            r.totals.currency,
          ]),
        );
      }
      return {
        terminalCode: terminal.code,
        body: rows.map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n',
      };
    }

    const settings = await loadSettings(tx, ctx);
    const head = await receiptHeader(tx, ctx, terminalId, settings);
    const out: string[] = [`ELECTRONIC JOURNAL  Terminal ${terminal.code}  Business date ${date}`, ''];
    for (const o of order) {
      out.push(...(o.kind === 'z' ? zText(zs[o.i]!, head) : receiptText(receipts[o.i]!.receipt)), '', '');
    }
    if (order.length === 0) out.push('No documents on this date.');
    return { terminalCode: terminal.code, body: out.join('\r\n') + '\r\n' };
  }
}

/** A timestamp column that falls on a business date in its terminal's branch time zone. */
function onDate(column: ReturnType<typeof sql>, date: string, terminalId: string) {
  return sql`(${column} at time zone (select b.timezone from branches b join pos_terminals t on t.branch_id = b.id
    where t.id = ${terminalId}::uuid))::date = ${date}::date`;
}

function csvCell(v: string): string {
  // A leading =, +, - or @ would run as a formula in a spreadsheet.
  const safe = /^[=+\-@]/.test(v) && !/^-?\d/.test(v) ? `'${v}` : v;
  return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

function sha256(b: Buffer): string {
  return createHash('sha256').update(b).digest('hex');
}

@Controller('pos/terminals/:id')
export class EJournalController {
  constructor(@Inject(EJournalService) private readonly svc: EJournalService) {}

  @Get('e-journal')
  async download(
    @Param('id', new ZodPipe(uuid)) id: string,
    @Query(new ZodPipe(eJournalQuery)) q: z.infer<typeof eJournalQuery>,
    @Req() req: AppRequest,
    @Res() res: Response,
  ): Promise<void> {
    const f = await this.svc.download(req, id, q);
    res.setHeader('Content-Type', CONTENT_TYPE[q.format]);
    res.setHeader('Content-Disposition', `attachment; filename="${f.filename}"`);
    res.setHeader('X-EJournal-Source', f.source);
    res.setHeader('X-Content-SHA256', f.sha256);
    res.status(200).end(f.body);
  }

  @Get('e-journal-files')
  files(@Param('id', new ZodPipe(uuid)) id: string, @Req() req: AppRequest) {
    return this.svc.files(req, id);
  }
}
