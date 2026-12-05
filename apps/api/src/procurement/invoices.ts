import { Body, Controller, Get, HttpCode, Inject, Injectable, Param, Post, Query, Req } from '@nestjs/common';
import {
  createSupplierInvoiceRequest,
  reasonRequest,
  type SupplierInvoice,
  supplierInvoiceQuery,
  uuid,
} from '@abos/contracts';
import { appendAudit, emitEvent, type Tx } from '@abos/database';
import { sql } from 'drizzle-orm';
import type { z } from 'zod';
import { AppError } from '../common/errors.js';
import type { AppRequest } from '../common/request.js';
import { type TenantCtx, TenantScope } from '../common/tenant-scope.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { postSupplierInvoice, postSupplierInvoiceVoid } from '../finance/posting.js';
import { idCursor, LedgerService } from '../inventory/ledger.js';
import { assertSupplier, PROCUREMENT } from './suppliers.js';

/**
 * Supplier invoices, recorded against the goods receipts they bill (three-way match: order,
 * receipt, invoice). The difference between the invoice and the receipts shows a mismatch. Paying
 * them (accounts payable) comes with finance in Milestone 5; an invoice is voided, never deleted.
 */
@Injectable()
export class SupplierInvoicesService {
  constructor(
    @Inject(TenantScope) private readonly scope: TenantScope,
    @Inject(LedgerService) private readonly ledger: LedgerService,
  ) {}

  list(req: AppRequest, query: z.infer<typeof supplierInvoiceQuery>) {
    const cursor = idCursor(query.cursor);
    return this.scope.run(
      req,
      'procurement.read',
      async (tx, ctx) => {
        const rows = await tx.execute<{ id: string }>(sql`
          select i.id from supplier_invoices i
          where i.tenant_id = ${ctx.tenantId}::uuid
            ${query.supplierId ? sql`and i.supplier_id = ${query.supplierId}::uuid` : sql``}
            ${query.status ? sql`and i.status = ${query.status}` : sql``}
            ${cursor ? sql`and i.id < ${cursor}::uuid` : sql``}
          order by i.id desc limit ${query.limit + 1}`);
        const page = rows.slice(0, query.limit);
        const items: SupplierInvoice[] = [];
        for (const r of page) items.push(await this.load(tx, ctx, r.id));
        return { items, nextCursor: rows.length > query.limit ? (page.at(-1)?.id ?? null) : null };
      },
      PROCUREMENT,
    );
  }

  get(req: AppRequest, id: string): Promise<SupplierInvoice> {
    return this.scope.run(req, 'procurement.read', (tx, ctx) => this.load(tx, ctx, id), PROCUREMENT);
  }

  create(req: AppRequest, input: z.infer<typeof createSupplierInvoiceRequest>): Promise<SupplierInvoice> {
    return this.scope.run(
      req,
      'procurement.manage',
      async (tx, ctx) => {
        const supplier = await assertSupplier(tx, ctx, input.supplierId, { allowArchived: true });
        const due = input.dueDate ?? addDays(input.invoiceDate, supplier.paymentTermsDays);
        if (due < input.invoiceDate)
          throw new AppError('validation_failed', 'The due date is before the invoice date.');
        const rows = await tx.execute<{ id: string }>(sql`
          insert into supplier_invoices (tenant_id, supplier_id, number, invoice_date, due_date, currency, subtotal,
                                         tax_amount, total, note, created_by)
          values (${ctx.tenantId}::uuid, ${input.supplierId}::uuid, ${input.number}, ${input.invoiceDate}::date,
                  ${due}::date, ${await this.ledger.currency(tx, ctx)}, ${input.subtotal}, ${input.taxAmount},
                  ${input.subtotal + input.taxAmount}, ${input.note}, ${ctx.userId}::uuid)
          returning id`);
        const id = rows[0]!.id;
        for (const receiptId of new Set(input.receiptIds)) {
          const linked = await tx.execute(sql`
            update goods_receipts set invoice_id = ${id}::uuid
            where tenant_id = ${ctx.tenantId}::uuid and id = ${receiptId}::uuid and supplier_id = ${input.supplierId}::uuid
              and status = 'posted' and invoice_id is null
            returning id`);
          if (linked.length === 0)
            throw new AppError(
              'validation_failed',
              'Each receipt must be a posted receipt from this supplier that is not on another invoice.',
              { receiptId },
            );
        }
        await postSupplierInvoice(tx, ctx, id);
        await this.audit(tx, ctx, 'supplier_invoice.recorded', id, {
          number: input.number,
          total: input.subtotal + input.taxAmount,
          receipts: input.receiptIds.length,
        });
        await emitEvent(tx, ctx.tenantId, 'supplier_invoice.recorded', {
          invoiceId: id,
          supplierId: input.supplierId,
          total: input.subtotal + input.taxAmount,
          dueDate: due,
        });
        return this.load(tx, ctx, id);
      },
      PROCUREMENT,
    );
  }

  void(req: AppRequest, id: string, reason: string): Promise<SupplierInvoice> {
    return this.scope.run(
      req,
      'procurement.manage',
      async (tx, ctx) => {
        const rows = await tx.execute<{ status: string; supplier_id: string }>(sql`
          select status, supplier_id from supplier_invoices where tenant_id = ${ctx.tenantId}::uuid and id = ${id}::uuid for update`);
        const r = rows[0];
        if (!r) throw new AppError('not_found');
        if (r.status !== 'recorded') throw new AppError('invalid_status');
        await postSupplierInvoiceVoid(tx, ctx, id);
        await tx.execute(sql`update goods_receipts set invoice_id = null where invoice_id = ${id}::uuid`);
        await tx.execute(sql`
          update supplier_invoices set status = 'void', void_reason = ${reason}, voided_at = now(),
                 voided_by = ${ctx.userId}::uuid where id = ${id}::uuid`);
        await this.audit(tx, ctx, 'supplier_invoice.voided', id, { reason });
        await emitEvent(tx, ctx.tenantId, 'supplier_invoice.voided', {
          invoiceId: id,
          supplierId: r.supplier_id,
        });
        return this.load(tx, ctx, id);
      },
      PROCUREMENT,
    );
  }

  private audit(tx: Tx, ctx: TenantCtx, action: string, id: string, metadata: Record<string, unknown>) {
    return appendAudit(tx, {
      tenantId: ctx.tenantId,
      actorUserId: ctx.userId,
      action,
      entityType: 'supplier_invoice',
      entityId: id,
      metadata,
      ip: ctx.ip,
    });
  }

  private async load(tx: Tx, ctx: TenantCtx, id: string): Promise<SupplierInvoice> {
    const rows = await tx.execute<{
      id: string;
      supplier_id: string;
      supplier_name: string;
      number: string;
      invoice_date: string;
      due_date: string;
      currency: string;
      subtotal: string;
      tax_amount: string;
      total: string;
      status: SupplierInvoice['status'];
      note: string | null;
      void_reason: string | null;
      created_at: string;
    }>(sql`
      select i.id, i.supplier_id, s.name as supplier_name, i.number, i.invoice_date::text as invoice_date,
             i.due_date::text as due_date, i.currency, i.subtotal, i.tax_amount, i.total, i.status, i.note,
             i.void_reason, i.created_at
      from supplier_invoices i join suppliers s on s.id = i.supplier_id
      where i.tenant_id = ${ctx.tenantId}::uuid and i.id = ${id}::uuid`);
    const r = rows[0];
    if (!r) throw new AppError('not_found');
    const receipts = await tx.execute<{ id: string; number: string; total: string }>(sql`
      select id, number, goods_total + charges_total as total from goods_receipts
      where invoice_id = ${id}::uuid order by number`);
    const receiptsTotal = receipts.reduce((a, x) => a + Number(x.total), 0);
    return {
      id: r.id,
      supplierId: r.supplier_id,
      supplierName: r.supplier_name,
      number: r.number,
      invoiceDate: r.invoice_date,
      dueDate: r.due_date,
      currency: r.currency,
      subtotal: Number(r.subtotal),
      taxAmount: Number(r.tax_amount),
      total: Number(r.total),
      status: r.status,
      note: r.note,
      voidReason: r.void_reason,
      receipts: receipts.map((x) => ({ id: x.id, number: x.number, total: Number(x.total) })),
      receiptsTotal,
      difference: Number(r.subtotal) - receiptsTotal,
      createdAt: new Date(r.created_at).toISOString(),
    };
  }
}

function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

@Controller('supplier-invoices')
export class SupplierInvoicesController {
  constructor(@Inject(SupplierInvoicesService) private readonly svc: SupplierInvoicesService) {}

  @Get()
  list(
    @Query(new ZodPipe(supplierInvoiceQuery)) q: z.infer<typeof supplierInvoiceQuery>,
    @Req() req: AppRequest,
  ) {
    return this.svc.list(req, q);
  }

  @Post()
  create(
    @Body(new ZodPipe(createSupplierInvoiceRequest)) body: z.infer<typeof createSupplierInvoiceRequest>,
    @Req() req: AppRequest,
  ) {
    return this.svc.create(req, body);
  }

  @Get(':id')
  get(@Param('id', new ZodPipe(uuid)) id: string, @Req() req: AppRequest) {
    return this.svc.get(req, id);
  }

  @Post(':id/void')
  @HttpCode(200)
  void(
    @Param('id', new ZodPipe(uuid)) id: string,
    @Body(new ZodPipe(reasonRequest)) body: z.infer<typeof reasonRequest>,
    @Req() req: AppRequest,
  ) {
    return this.svc.void(req, id, body.reason);
  }
}
