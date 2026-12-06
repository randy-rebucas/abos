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
  createQuotationRequest,
  effectiveQuotationStatus,
  quotationQuery,
  type QuotationStatus,
  recordQuotationDecisionRequest,
  type ServiceQuotation,
  updateQuotationRequest,
  uuid,
} from '@abos/contracts';
import { emitEvent, type Tx } from '@abos/database';
import { sql } from 'drizzle-orm';
import type { z } from 'zod';
import { AppError } from '../common/errors.js';
import type { AppRequest } from '../common/request.js';
import { type TenantCtx, TenantScope } from '../common/tenant-scope.js';
import { ZodPipe } from '../common/zod.pipe.js';
import {
  checkAquarium,
  checkBranch,
  checkCustomer,
  cursorId,
  deleteLines,
  insertLines,
  iso,
  isoOrNull,
  linesOf,
  linesTotal,
  nextNumber,
  resolveLines,
  SERVICES,
  SERVICES_READ,
  serviceAudit,
  serviceToday,
  tenantCurrency,
} from './common.js';
import { advanceRequest, checkRequest } from './requests.js';

type Create = z.infer<typeof createQuotationRequest>;
type Update = z.infer<typeof updateQuotationRequest>;
type StoredStatus = Exclude<QuotationStatus, 'expired'>;

const LINES = { table: 'service_quotation_lines', parent: 'quotation_id' } as const;

const SELECT = sql`
  select q.id, q.number, q.status, q.request_id, r.number as request_number, q.customer_id, c.code as customer_code,
         c.name as customer_name, q.aquarium_id, a.name as aquarium_name, q.branch_id, br.name as branch_name,
         q.valid_until::text as valid_until, q.notes, q.total, q.currency, q.sent_at, q.decided_at, q.approval_method,
         q.decision_note, u.name as decided_by, q.created_at
  from service_quotations q
  join customers c on c.id = q.customer_id
  left join service_requests r on r.id = q.request_id
  left join service_aquariums a on a.id = q.aquarium_id
  left join branches br on br.id = q.branch_id
  left join users u on u.id = q.decided_by`;

type Row = {
  id: string;
  number: string;
  status: StoredStatus;
  request_id: string | null;
  request_number: string | null;
  customer_id: string;
  customer_code: string;
  customer_name: string;
  aquarium_id: string | null;
  aquarium_name: string | null;
  branch_id: string | null;
  branch_name: string | null;
  valid_until: string;
  notes: string | null;
  total: string;
  currency: string;
  sent_at: string | null;
  decided_at: string | null;
  approval_method: ServiceQuotation['approvalMethod'];
  decision_note: string | null;
  decided_by: string | null;
  created_at: string;
};

async function view(tx: Tx, ctx: TenantCtx, r: Row, today: string): Promise<ServiceQuotation> {
  const jobs = await tx.execute<{
    id: string;
    number: string;
    status: ServiceQuotation['jobs'][number]['status'];
  }>(sql`
    select id, number, status from service_jobs
    where tenant_id = ${ctx.tenantId}::uuid and quotation_id = ${r.id}::uuid order by id`);
  return {
    id: r.id,
    number: r.number,
    status: effectiveQuotationStatus(r.status, r.valid_until, today),
    request: r.request_id ? { id: r.request_id, number: r.request_number ?? '' } : null,
    customer: { id: r.customer_id, code: r.customer_code, name: r.customer_name },
    aquarium: r.aquarium_id ? { id: r.aquarium_id, name: r.aquarium_name ?? '' } : null,
    branch: r.branch_id ? { id: r.branch_id, name: r.branch_name ?? '' } : null,
    validUntil: r.valid_until,
    notes: r.notes,
    lines: await linesOf(tx, ctx, LINES, r.id),
    total: Number(r.total),
    currency: r.currency,
    sentAt: isoOrNull(r.sent_at),
    decidedAt: isoOrNull(r.decided_at),
    approvalMethod: r.approval_method,
    decisionNote: r.decision_note,
    decidedBy: r.decided_by,
    createdAt: iso(r.created_at),
    jobs: [...jobs],
  };
}

export async function quotationView(tx: Tx, ctx: TenantCtx, id: string): Promise<ServiceQuotation> {
  const rows = await tx.execute<Row>(
    sql`${SELECT} where q.tenant_id = ${ctx.tenantId}::uuid and q.id = ${id}::uuid`,
  );
  if (!rows[0]) throw new AppError('not_found', 'Quotation not found.');
  return view(tx, ctx, rows[0], await serviceToday(tx, ctx));
}

async function lockStatus(
  tx: Tx,
  ctx: TenantCtx,
  id: string,
): Promise<{ status: StoredStatus; request_id: string | null }> {
  const rows = await tx.execute<{ status: StoredStatus; request_id: string | null }>(sql`
    select status, request_id from service_quotations
    where tenant_id = ${ctx.tenantId}::uuid and id = ${id}::uuid for update`);
  if (!rows[0]) throw new AppError('not_found', 'Quotation not found.');
  return rows[0];
}

/**
 * Quotations (ADR-038): drafted with catalog lines at the branch price (editable), sent to the
 * customer (the app shows it and notifies them), and approved or declined in the app or recorded
 * by staff. A sent quotation past its valid-until date is expired and cannot be approved.
 */
@Injectable()
export class ServiceQuotationsService {
  constructor(@Inject(TenantScope) private readonly scope: TenantScope) {}

  list(req: AppRequest, q: z.infer<typeof quotationQuery>) {
    return this.scope.run(
      req,
      SERVICES_READ,
      async (tx, ctx) => {
        const cursor = cursorId(q.cursor);
        const today = await serviceToday(tx, ctx);
        const status =
          q.status === undefined
            ? sql`true`
            : q.status === 'expired'
              ? sql`q.status = 'sent' and q.valid_until < ${today}::date`
              : q.status === 'sent'
                ? sql`q.status = 'sent' and q.valid_until >= ${today}::date`
                : sql`q.status = ${q.status}`;
        const rows = await tx.execute<Row>(sql`${SELECT}
          where q.tenant_id = ${ctx.tenantId}::uuid and ${status}
            and (${q.customerId ?? null}::uuid is null or q.customer_id = ${q.customerId ?? null}::uuid)
            and (${q.requestId ?? null}::uuid is null or q.request_id = ${q.requestId ?? null}::uuid)
            and (${cursor}::uuid is null or q.id < ${cursor}::uuid)
          order by q.id desc limit ${q.limit + 1}`);
        const page = rows.slice(0, q.limit);
        const items: ServiceQuotation[] = [];
        for (const r of page) items.push(await view(tx, ctx, r, today));
        return { items, nextCursor: rows.length > q.limit ? page[page.length - 1]!.id : null };
      },
      SERVICES,
    );
  }

  get(req: AppRequest, id: string) {
    return this.scope.run(req, SERVICES_READ, (tx, ctx) => quotationView(tx, ctx, id), SERVICES);
  }

  create(req: AppRequest, input: Create) {
    return this.scope.run(
      req,
      'services.manage',
      async (tx, ctx) => {
        await checkCustomer(tx, ctx, input.customerId);
        await checkRequest(tx, ctx, input.requestId, input.customerId, ['open', 'quoted']);
        await checkAquarium(tx, ctx, input.customerId, input.aquariumId);
        await checkBranch(tx, ctx, input.branchId);
        const lines = await resolveLines(tx, ctx, input.branchId, input.lines);
        const number = await nextNumber(tx, 'service_quotation', 'SQ');
        const rows = await tx.execute<{ id: string }>(sql`
          insert into service_quotations (tenant_id, number, request_id, customer_id, aquarium_id, branch_id,
            valid_until, notes, currency, total, created_by)
          values (${ctx.tenantId}::uuid, ${number}, ${input.requestId}::uuid, ${input.customerId}::uuid,
            ${input.aquariumId}::uuid, ${input.branchId}::uuid, ${input.validUntil}::date, ${input.notes},
            ${await tenantCurrency(tx, ctx)}, ${linesTotal(lines)}, ${ctx.userId}::uuid)
          returning id`);
        const id = rows[0]!.id;
        await insertLines(tx, ctx, LINES, id, lines);
        await serviceAudit(tx, ctx, 'service_quotation.created', 'service_quotation', id, {
          requestId: input.requestId,
          total: linesTotal(lines),
        });
        return quotationView(tx, ctx, id);
      },
      SERVICES,
    );
  }

  update(req: AppRequest, id: string, input: Update) {
    return this.scope.run(
      req,
      'services.manage',
      async (tx, ctx) => {
        const locked = await lockStatus(tx, ctx, id);
        if (locked.status !== 'draft') throw new AppError('invalid_status', 'Only a draft can be edited.');
        const cur = await quotationView(tx, ctx, id);
        if (input.aquariumId !== undefined) await checkAquarium(tx, ctx, cur.customer.id, input.aquariumId);
        if (input.branchId !== undefined) await checkBranch(tx, ctx, input.branchId);
        const branchId = input.branchId !== undefined ? input.branchId : (cur.branch?.id ?? null);
        let total = cur.total;
        if (input.lines) {
          const lines = await resolveLines(tx, ctx, branchId, input.lines);
          await deleteLines(tx, ctx, LINES, id);
          await insertLines(tx, ctx, LINES, id, lines);
          total = linesTotal(lines);
        }
        const set = (col: string, v: unknown, cast = '') =>
          v === undefined ? sql`` : sql`, ${sql.raw(col)} = ${v}${sql.raw(cast)}`;
        await tx.execute(sql`
          update service_quotations set total = ${total}
            ${set('aquarium_id', input.aquariumId, '::uuid')} ${set('branch_id', input.branchId, '::uuid')}
            ${set('valid_until', input.validUntil, '::date')} ${set('notes', input.notes)}
          where tenant_id = ${ctx.tenantId}::uuid and id = ${id}::uuid`);
        await serviceAudit(tx, ctx, 'service_quotation.updated', 'service_quotation', id, {
          fields: Object.keys(input),
        });
        return quotationView(tx, ctx, id);
      },
      SERVICES,
    );
  }

  /** Sends a draft to the customer; a database trigger notifies a linked app customer. */
  send(req: AppRequest, id: string) {
    return this.scope.run(
      req,
      'services.manage',
      async (tx, ctx) => {
        const locked = await lockStatus(tx, ctx, id);
        if (locked.status !== 'draft') throw new AppError('invalid_status', 'Only a draft can be sent.');
        const cur = await quotationView(tx, ctx, id);
        if (cur.validUntil < (await serviceToday(tx, ctx)))
          throw new AppError('validation_failed', 'The valid-until date has passed.');
        if (locked.request_id) {
          const other = await tx.execute(sql`
            select 1 from service_quotations
            where tenant_id = ${ctx.tenantId}::uuid and request_id = ${locked.request_id}::uuid and status = 'sent'`);
          if (other.length > 0)
            throw new AppError(
              'invalid_status',
              'Another quotation for this request is waiting for the customer.',
            );
        }
        await tx.execute(sql`
          update service_quotations set status = 'sent', sent_at = now()
          where tenant_id = ${ctx.tenantId}::uuid and id = ${id}::uuid`);
        await advanceRequest(tx, ctx, locked.request_id, ['open'], 'quoted');
        await serviceAudit(tx, ctx, 'service_quotation.sent', 'service_quotation', id, { total: cur.total });
        await emitEvent(tx, ctx.tenantId, 'service.quotation_sent', {
          quotationId: id,
          number: cur.number,
          customerId: cur.customer.id,
          total: cur.total,
        });
        return quotationView(tx, ctx, id);
      },
      SERVICES,
    );
  }

  withdraw(req: AppRequest, id: string) {
    return this.scope.run(
      req,
      'services.manage',
      async (tx, ctx) => {
        const locked = await lockStatus(tx, ctx, id);
        if (locked.status !== 'draft' && locked.status !== 'sent')
          throw new AppError('invalid_status', 'Only a draft or sent quotation can be withdrawn.');
        await tx.execute(sql`
          update service_quotations set status = 'withdrawn'
          where tenant_id = ${ctx.tenantId}::uuid and id = ${id}::uuid`);
        if (locked.status === 'sent') await advanceRequest(tx, ctx, locked.request_id, ['quoted'], 'open');
        await serviceAudit(tx, ctx, 'service_quotation.withdrawn', 'service_quotation', id, {});
        return quotationView(tx, ctx, id);
      },
      SERVICES,
    );
  }

  /** Staff record an answer given in person, by phone or in writing. */
  decide(req: AppRequest, id: string, input: z.infer<typeof recordQuotationDecisionRequest>) {
    return this.scope.run(
      req,
      'services.manage',
      async (tx, ctx) => {
        const locked = await lockStatus(tx, ctx, id);
        if (locked.status !== 'sent')
          throw new AppError('invalid_status', 'This quotation is not waiting for an answer.');
        const cur = await quotationView(tx, ctx, id);
        if (input.approve && cur.status === 'expired') throw new AppError('quotation_expired');
        await tx.execute(sql`
          update service_quotations set status = ${input.approve ? 'approved' : 'declined'}, decided_at = now(),
            approval_method = ${input.method}, decision_note = ${input.note}, decided_by = ${ctx.userId}::uuid
          where tenant_id = ${ctx.tenantId}::uuid and id = ${id}::uuid`);
        await advanceRequest(
          tx,
          ctx,
          locked.request_id,
          ['open', 'quoted'],
          input.approve ? 'approved' : 'open',
        );
        await serviceAudit(
          tx,
          ctx,
          input.approve ? 'service_quotation.approved' : 'service_quotation.declined',
          'service_quotation',
          id,
          { method: input.method },
        );
        await emitEvent(tx, ctx.tenantId, 'service.quotation_decided', {
          quotationId: id,
          approved: input.approve,
          method: input.method,
        });
        return quotationView(tx, ctx, id);
      },
      SERVICES,
    );
  }
}

@Controller('service-quotations')
export class ServiceQuotationsController {
  constructor(@Inject(ServiceQuotationsService) private readonly svc: ServiceQuotationsService) {}

  @Get()
  list(@Query(new ZodPipe(quotationQuery)) q: z.infer<typeof quotationQuery>, @Req() req: AppRequest) {
    return this.svc.list(req, q);
  }

  @Get(':id')
  get(@Param('id', new ZodPipe(uuid)) id: string, @Req() req: AppRequest) {
    return this.svc.get(req, id);
  }

  @Post()
  create(@Body(new ZodPipe(createQuotationRequest)) body: Create, @Req() req: AppRequest) {
    return this.svc.create(req, body);
  }

  @Patch(':id')
  update(
    @Param('id', new ZodPipe(uuid)) id: string,
    @Body(new ZodPipe(updateQuotationRequest)) body: Update,
    @Req() req: AppRequest,
  ) {
    return this.svc.update(req, id, body);
  }

  @Post(':id/send')
  @HttpCode(200)
  send(@Param('id', new ZodPipe(uuid)) id: string, @Req() req: AppRequest) {
    return this.svc.send(req, id);
  }

  @Post(':id/withdraw')
  @HttpCode(200)
  withdraw(@Param('id', new ZodPipe(uuid)) id: string, @Req() req: AppRequest) {
    return this.svc.withdraw(req, id);
  }

  @Post(':id/decision')
  @HttpCode(200)
  decide(
    @Param('id', new ZodPipe(uuid)) id: string,
    @Body(new ZodPipe(recordQuotationDecisionRequest)) body: z.infer<typeof recordQuotationDecisionRequest>,
    @Req() req: AppRequest,
  ) {
    return this.svc.decide(req, id, body);
  }
}
