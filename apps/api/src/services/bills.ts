import {
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  Injectable,
  Param,
  Patch,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import {
  billQuery,
  cancelBillRequest,
  formatDocNo,
  type pricing,
  type ServiceBill,
  updateBillRequest,
  uuid,
} from '@abos/contracts';
import { emitEvent, type Tx } from '@abos/database';
import { sql } from 'drizzle-orm';
import type { z } from 'zod';
import { AppError } from '../common/errors.js';
import type { AppRequest } from '../common/request.js';
import { type TenantCtx, TenantScope } from '../common/tenant-scope.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { toMilli } from '../inventory/ledger.js';
import {
  cursorId,
  deleteLines,
  insertLines,
  iso,
  linesOf,
  linesTotal,
  nextNumber,
  type ResolvedLine,
  resolveLines,
  SERVICES,
  serviceAudit,
  tenantCurrency,
} from './common.js';

type BillQuery = z.infer<typeof billQuery>;

/** A bill line as the till prices it (ADR-038). */
export interface TillBillLine {
  billId: string;
  customerId: string;
  milli: number;
  unitPrice: number;
  /** Same shape as the till's SellableVariant (kept here so POS depends on services, not back). */
  variant: {
    id: string;
    sku: string;
    description: string;
    price: number;
    taxClass: pricing.TaxClass;
    kind: 'product' | 'service';
    trackExpiry: boolean;
  };
}

/**
 * Bill lines a till cart refers to. Every line must belong to an open bill of this tenant; the
 * variant is the catalog's for tax class and receipt text, the price is the bill's.
 */
export async function serviceBillLinesForTill(
  tx: Tx,
  ctx: TenantCtx,
  ids: readonly string[],
): Promise<Map<string, TillBillLine>> {
  const out = new Map<string, TillBillLine>();
  const unique = [...new Set(ids)];
  if (unique.length === 0) return out;
  const rows = await tx.execute<{
    id: string;
    bill_id: string;
    status: string;
    customer_id: string;
    quantity: string;
    unit_price: string;
    description: string;
    variant_id: string;
    sku: string;
    tax_class: pricing.TaxClass;
    kind: 'product' | 'service';
    track_expiry: boolean;
  }>(sql`
    select bl.id, bl.bill_id, b.status, b.customer_id, bl.quantity, bl.unit_price, bl.description,
           v.id as variant_id, v.sku, p.tax_class, p.kind, p.track_expiry
    from service_bill_lines bl
    join service_bills b on b.id = bl.bill_id
    join product_variants v on v.id = bl.variant_id
    join products p on p.id = v.product_id
    where bl.tenant_id = ${ctx.tenantId}::uuid and bl.id in (${sql.join(
      unique.map((i) => sql`${i}::uuid`),
      sql`, `,
    )})`);
  for (const r of rows) {
    if (r.status !== 'open')
      throw new AppError('invalid_status', 'This service bill is not waiting at the till.', {
        billId: r.bill_id,
      });
    out.set(r.id, {
      billId: r.bill_id,
      customerId: r.customer_id,
      milli: toMilli(Number(r.quantity)),
      unitPrice: Number(r.unit_price),
      variant: {
        id: r.variant_id,
        sku: r.sku,
        description: r.description,
        price: Number(r.unit_price),
        taxClass: r.tax_class,
        kind: r.kind,
        trackExpiry: r.track_expiry,
      },
    });
  }
  for (const i of unique)
    if (!out.has(i)) throw new AppError('not_found', 'A service bill line was not found.', { lineId: i });
  return out;
}

/** Marks every bill the sale carries as charged; the database checks the sale carries it whole. */
export async function chargeServiceBills(
  tx: Tx,
  ctx: TenantCtx,
  saleId: string,
  lineIds: readonly string[],
): Promise<void> {
  if (lineIds.length === 0) return;
  const bills = await tx.execute<{ bill_id: string; total: string }>(sql`
    select distinct b.id as bill_id, b.total from service_bill_lines bl join service_bills b on b.id = bl.bill_id
    where bl.tenant_id = ${ctx.tenantId}::uuid and bl.id in (${sql.join(
      [...new Set(lineIds)].map((i) => sql`${i}::uuid`),
      sql`, `,
    )})`);
  for (const b of bills) {
    await tx.execute(sql`select app_service_bill_charge(${b.bill_id}::uuid, ${saleId}::uuid)`);
    await serviceAudit(tx, ctx, 'service_bill.charged', 'service_bill', b.bill_id, { saleId });
    await emitEvent(tx, ctx.tenantId, 'service.bill_charged', {
      billId: b.bill_id,
      saleId,
      total: Number(b.total),
    });
  }
}

/** Opens a bill waiting at the till (a finished job's quotation or materials). */
export async function createBill(
  tx: Tx,
  ctx: TenantCtx,
  input: { customerId: string; branchId: string; jobId: string; lines: readonly ResolvedLine[] },
): Promise<string | null> {
  if (input.lines.length === 0) return null;
  const number = await nextNumber(tx, 'service_bill', 'SB');
  const rows = await tx.execute<{ id: string }>(sql`
    insert into service_bills (tenant_id, number, customer_id, branch_id, job_id, currency, total, created_by)
    values (${ctx.tenantId}::uuid, ${number}, ${input.customerId}::uuid, ${input.branchId}::uuid, ${input.jobId}::uuid,
            ${await tenantCurrency(tx, ctx)}, ${linesTotal(input.lines)}, ${ctx.userId}::uuid)
    returning id`);
  const id = rows[0]!.id;
  await insertLines(tx, ctx, { table: 'service_bill_lines', parent: 'bill_id' }, id, input.lines);
  await serviceAudit(tx, ctx, 'service_bill.created', 'service_bill', id, { jobId: input.jobId });
  return id;
}

const LINES = { table: 'service_bill_lines', parent: 'bill_id' } as const;

const SELECT = sql`
  select b.id, b.number, b.status, b.customer_id, c.code as customer_code, c.name as customer_name,
         b.branch_id, br.name as branch_name, b.job_id, j.number as job_number, b.contract_id,
         k.number as contract_number, b.period::text as period, b.total, b.currency, b.created_at,
         b.sale_id, s.invoice_no, b.cancelled_reason
  from service_bills b
  join customers c on c.id = b.customer_id
  join branches br on br.id = b.branch_id
  left join service_jobs j on j.id = b.job_id
  left join service_contracts k on k.id = b.contract_id
  left join sales s on s.id = b.sale_id`;

type Row = {
  id: string;
  number: string;
  status: ServiceBill['status'];
  customer_id: string;
  customer_code: string;
  customer_name: string;
  branch_id: string;
  branch_name: string;
  job_id: string | null;
  job_number: string | null;
  contract_id: string | null;
  contract_number: string | null;
  period: string | null;
  total: string;
  currency: string;
  created_at: string;
  sale_id: string | null;
  invoice_no: string | null;
  cancelled_reason: string | null;
};

async function view(tx: Tx, ctx: TenantCtx, r: Row): Promise<ServiceBill> {
  return {
    id: r.id,
    number: r.number,
    status: r.status,
    customer: { id: r.customer_id, code: r.customer_code, name: r.customer_name },
    branch: { id: r.branch_id, name: r.branch_name },
    job: r.job_id ? { id: r.job_id, number: r.job_number ?? '' } : null,
    contract: r.contract_id ? { id: r.contract_id, number: r.contract_number ?? '', period: r.period } : null,
    lines: await linesOf(tx, ctx, LINES, r.id),
    total: Number(r.total),
    currency: r.currency,
    createdAt: iso(r.created_at),
    sale: r.sale_id ? { id: r.sale_id, invoiceNumber: formatDocNo(Number(r.invoice_no)) } : null,
    cancelledReason: r.cancelled_reason,
  };
}

export async function billView(tx: Tx, ctx: TenantCtx, id: string): Promise<ServiceBill> {
  const rows = await tx.execute<Row>(
    sql`${SELECT} where b.tenant_id = ${ctx.tenantId}::uuid and b.id = ${id}::uuid`,
  );
  if (!rows[0]) throw new AppError('not_found', 'Service bill not found.');
  return view(tx, ctx, rows[0]);
}

/** The cashier finds bills waiting at the till; services staff see and correct them. */
const BILLS_READ = ['services.read', 'services.manage', 'services.perform', 'pos.sell'] as const;

@Injectable()
export class ServiceBillsService {
  constructor(@Inject(TenantScope) private readonly scope: TenantScope) {}

  list(req: AppRequest, q: BillQuery) {
    return this.scope.run(
      req,
      BILLS_READ,
      async (tx, ctx) => {
        const cursor = cursorId(q.cursor);
        const like = q.q ? `%${q.q.replace(/[\\%_]/g, (m) => `\\${m}`)}%` : null;
        const rows = await tx.execute<Row>(sql`${SELECT}
          where b.tenant_id = ${ctx.tenantId}::uuid
            and (${q.status ?? null}::text is null or b.status = ${q.status ?? null})
            and (${q.branchId ?? null}::uuid is null or b.branch_id = ${q.branchId ?? null}::uuid)
            and (${q.customerId ?? null}::uuid is null or b.customer_id = ${q.customerId ?? null}::uuid)
            and (${like}::text is null or b.number ilike ${like} or c.name ilike ${like} or c.code ilike ${like})
            and (${cursor}::uuid is null or b.id < ${cursor}::uuid)
          order by b.id desc limit ${q.limit + 1}`);
        const page = rows.slice(0, q.limit);
        const items: ServiceBill[] = [];
        for (const r of page) items.push(await view(tx, ctx, r));
        return { items, nextCursor: rows.length > q.limit ? page[page.length - 1]!.id : null };
      },
      SERVICES,
    );
  }

  get(req: AppRequest, id: string) {
    return this.scope.run(req, BILLS_READ, (tx, ctx) => billView(tx, ctx, id), SERVICES);
  }

  /** Corrects an open bill's lines before it is charged; the lines are replaced as given. */
  updateLines(req: AppRequest, id: string, input: z.infer<typeof updateBillRequest>) {
    return this.scope.run(
      req,
      'services.manage',
      async (tx, ctx) => {
        const cur = await billView(tx, ctx, id);
        if (cur.status !== 'open') throw new AppError('invalid_status', 'Only an open bill can be changed.');
        const lines = await resolveLines(tx, ctx, cur.branch.id, input.lines);
        await deleteLines(tx, ctx, LINES, id);
        await insertLines(tx, ctx, LINES, id, lines);
        await tx.execute(sql`
          update service_bills set total = ${linesTotal(lines)}
          where tenant_id = ${ctx.tenantId}::uuid and id = ${id}::uuid`);
        await serviceAudit(tx, ctx, 'service_bill.updated', 'service_bill', id, {
          lines: lines.length,
          from: cur.total,
          to: linesTotal(lines),
        });
        return billView(tx, ctx, id);
      },
      SERVICES,
    );
  }

  cancel(req: AppRequest, id: string, input: z.infer<typeof cancelBillRequest>) {
    return this.scope.run(
      req,
      'services.manage',
      async (tx, ctx) => {
        const cur = await billView(tx, ctx, id);
        if (cur.status !== 'open')
          throw new AppError('invalid_status', 'Only an open bill can be cancelled.');
        await tx.execute(sql`
          update service_bills set status = 'cancelled', cancelled_reason = ${input.reason}
          where tenant_id = ${ctx.tenantId}::uuid and id = ${id}::uuid`);
        await serviceAudit(tx, ctx, 'service_bill.cancelled', 'service_bill', id, {});
        return billView(tx, ctx, id);
      },
      SERVICES,
    );
  }
}

@Controller('service-bills')
export class ServiceBillsController {
  constructor(@Inject(ServiceBillsService) private readonly svc: ServiceBillsService) {}

  @Get()
  list(@Query(new ZodPipe(billQuery)) q: BillQuery, @Req() req: AppRequest) {
    return this.svc.list(req, q);
  }

  @Get(':id')
  get(@Param('id', new ZodPipe(uuid)) id: string, @Req() req: AppRequest) {
    return this.svc.get(req, id);
  }

  @Patch(':id')
  update(
    @Param('id', new ZodPipe(uuid)) id: string,
    @Body(new ZodPipe(updateBillRequest)) body: z.infer<typeof updateBillRequest>,
    @Req() req: AppRequest,
  ) {
    return this.svc.updateLines(req, id, body);
  }

  @Post(':id/cancel')
  @HttpCode(200)
  cancel(
    @Param('id', new ZodPipe(uuid)) id: string,
    @Body(new ZodPipe(cancelBillRequest)) body: z.infer<typeof cancelBillRequest>,
    @Req() req: AppRequest,
  ) {
    return this.svc.cancel(req, id, body);
  }
}
