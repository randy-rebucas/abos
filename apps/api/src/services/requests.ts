import { Body, Controller, Get, HttpCode, Inject, Injectable, Param, Post, Query, Req } from '@nestjs/common';
import {
  closeRequest,
  createServiceRequest,
  effectiveQuotationStatus,
  type QuotationStatus,
  type RequestStatus,
  type ServiceRequest,
  serviceRequestQuery,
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
  ADDRESS_TEXT,
  checkAddress,
  checkAquarium,
  checkBranch,
  checkCustomer,
  cursorId,
  iso,
  nextNumber,
  SERVICES,
  SERVICES_READ,
  serviceAudit,
  serviceToday,
} from './common.js';

type Create = z.infer<typeof createServiceRequest>;

const SELECT = sql`
  select r.id, r.number, r.customer_id, c.code as customer_code, c.name as customer_name,
         r.aquarium_id, a.name as aquarium_name, ${ADDRESS_TEXT} as address_text, r.branch_id, br.name as branch_name,
         r.kind, r.description, r.preferred_from::text as preferred_from, r.preferred_to::text as preferred_to, r.source,
         r.shared_aquarium_id, ca.name as shared_name, r.status, r.closed_reason, r.created_at, u.name as created_by
  from service_requests r
  join customers c on c.id = r.customer_id
  left join service_aquariums a on a.id = r.aquarium_id
  left join customer_addresses addr on addr.id = r.address_id
  left join branches br on br.id = r.branch_id
  left join customer_aquariums ca on ca.id = r.shared_aquarium_id and app_aquarium_shared(ca.id)
  left join users u on u.id = r.created_by`;

type Row = {
  id: string;
  number: string;
  customer_id: string;
  customer_code: string;
  customer_name: string;
  aquarium_id: string | null;
  aquarium_name: string | null;
  address_text: string | null;
  branch_id: string | null;
  branch_name: string | null;
  kind: ServiceRequest['kind'];
  description: string;
  preferred_from: string | null;
  preferred_to: string | null;
  source: ServiceRequest['source'];
  shared_aquarium_id: string | null;
  shared_name: string | null;
  status: RequestStatus;
  closed_reason: string | null;
  created_at: string;
  created_by: string | null;
};

async function view(tx: Tx, ctx: TenantCtx, r: Row, today: string): Promise<ServiceRequest> {
  const quotations = await tx.execute<{
    id: string;
    number: string;
    status: Exclude<QuotationStatus, 'expired'>;
    valid_until: string;
    total: string;
  }>(
    sql`select id, number, status, valid_until::text as valid_until, total from service_quotations
        where tenant_id = ${ctx.tenantId}::uuid and request_id = ${r.id}::uuid order by id`,
  );
  const jobs = await tx.execute<{
    id: string;
    number: string;
    status: ServiceRequest['jobs'][number]['status'];
    scheduled_start: string;
  }>(
    sql`select id, number, status, scheduled_start from service_jobs
        where tenant_id = ${ctx.tenantId}::uuid and request_id = ${r.id}::uuid order by scheduled_start`,
  );
  return {
    id: r.id,
    number: r.number,
    customer: { id: r.customer_id, code: r.customer_code, name: r.customer_name },
    aquarium: r.aquarium_id ? { id: r.aquarium_id, name: r.aquarium_name ?? '' } : null,
    address: r.address_text || null,
    branch: r.branch_id ? { id: r.branch_id, name: r.branch_name ?? '' } : null,
    kind: r.kind,
    description: r.description,
    preferredFrom: r.preferred_from,
    preferredTo: r.preferred_to,
    source: r.source,
    sharedAquarium:
      r.shared_aquarium_id && r.shared_name !== null
        ? { id: r.shared_aquarium_id, name: r.shared_name }
        : null,
    status: r.status,
    closedReason: r.closed_reason,
    createdAt: iso(r.created_at),
    createdBy: r.created_by,
    quotations: quotations.map((q) => ({
      id: q.id,
      number: q.number,
      status: effectiveQuotationStatus(q.status, q.valid_until, today),
      total: Number(q.total),
    })),
    jobs: jobs.map((j) => ({
      id: j.id,
      number: j.number,
      status: j.status,
      scheduledStart: iso(j.scheduled_start),
    })),
  };
}

export async function requestView(tx: Tx, ctx: TenantCtx, id: string): Promise<ServiceRequest> {
  const rows = await tx.execute<Row>(
    sql`${SELECT} where r.tenant_id = ${ctx.tenantId}::uuid and r.id = ${id}::uuid`,
  );
  if (!rows[0]) throw new AppError('not_found', 'Service request not found.');
  return view(tx, ctx, rows[0], await serviceToday(tx, ctx));
}

/** The request a quotation or job belongs to; it must be the customer's and still open. */
export async function checkRequest(
  tx: Tx,
  ctx: TenantCtx,
  requestId: string | null,
  customerId: string,
  allowed: readonly RequestStatus[],
): Promise<void> {
  if (requestId === null) return;
  const rows = await tx.execute<{ customer_id: string; status: RequestStatus }>(sql`
    select customer_id, status from service_requests
    where tenant_id = ${ctx.tenantId}::uuid and id = ${requestId}::uuid for update`);
  const r = rows[0];
  if (!r || r.customer_id !== customerId)
    throw new AppError('not_found', "The request is not one of this customer's.");
  if (!allowed.includes(r.status)) throw new AppError('invalid_status', 'The request is closed.');
}

/** Moves a request along with its quotation and jobs; only from the statuses given. */
export async function advanceRequest(
  tx: Tx,
  ctx: TenantCtx,
  requestId: string | null,
  from: readonly RequestStatus[],
  to: RequestStatus,
): Promise<void> {
  if (requestId === null) return;
  await tx.execute(sql`
    update service_requests set status = ${to}, updated_at = now()
    where tenant_id = ${ctx.tenantId}::uuid and id = ${requestId}::uuid
      and status in (${sql.join(
        from.map((s) => sql`${s}`),
        sql`, `,
      )})`);
}

/**
 * Service requests (ADR-038): taken by staff or sent from the customer app (through
 * `app_my_service_request`), then quoted, approved, scheduled and completed, or closed with a reason.
 */
@Injectable()
export class ServiceRequestsService {
  constructor(@Inject(TenantScope) private readonly scope: TenantScope) {}

  list(req: AppRequest, q: z.infer<typeof serviceRequestQuery>) {
    return this.scope.run(
      req,
      SERVICES_READ,
      async (tx, ctx) => {
        const cursor = cursorId(q.cursor);
        const like = q.q ? `%${q.q.replace(/[\\%_]/g, (m) => `\\${m}`)}%` : null;
        const rows = await tx.execute<Row>(sql`${SELECT}
          where r.tenant_id = ${ctx.tenantId}::uuid
            and (${q.status ?? null}::text is null or r.status = ${q.status ?? null})
            and (${q.customerId ?? null}::uuid is null or r.customer_id = ${q.customerId ?? null}::uuid)
            and (${like}::text is null or r.number ilike ${like} or c.name ilike ${like} or r.description ilike ${like})
            and (${cursor}::uuid is null or r.id < ${cursor}::uuid)
          order by r.id desc limit ${q.limit + 1}`);
        const today = await serviceToday(tx, ctx);
        const page = rows.slice(0, q.limit);
        const items: ServiceRequest[] = [];
        for (const r of page) items.push(await view(tx, ctx, r, today));
        return { items, nextCursor: rows.length > q.limit ? page[page.length - 1]!.id : null };
      },
      SERVICES,
    );
  }

  get(req: AppRequest, id: string) {
    return this.scope.run(req, SERVICES_READ, (tx, ctx) => requestView(tx, ctx, id), SERVICES);
  }

  create(req: AppRequest, input: Create) {
    return this.scope.run(
      req,
      'services.manage',
      async (tx, ctx) => {
        await checkCustomer(tx, ctx, input.customerId);
        const aquarium = await checkAquarium(tx, ctx, input.customerId, input.aquariumId);
        const addressId = input.addressId ?? aquarium?.addressId ?? null;
        await checkAddress(tx, ctx, input.customerId, addressId);
        await checkBranch(tx, ctx, input.branchId);
        const number = await nextNumber(tx, 'service_request', 'SRQ');
        const rows = await tx.execute<{ id: string }>(sql`
          insert into service_requests (tenant_id, number, customer_id, aquarium_id, address_id, branch_id, kind,
            description, preferred_from, preferred_to, source, created_by)
          values (${ctx.tenantId}::uuid, ${number}, ${input.customerId}::uuid, ${input.aquariumId}::uuid,
            ${addressId}::uuid, ${input.branchId}::uuid, ${input.kind}, ${input.description},
            ${input.preferredFrom}::date, ${input.preferredTo}::date, 'staff', ${ctx.userId}::uuid)
          returning id`);
        const id = rows[0]!.id;
        await serviceAudit(tx, ctx, 'service_request.created', 'service_request', id, { kind: input.kind });
        await emitEvent(tx, ctx.tenantId, 'service.requested', { requestId: id, number, source: 'staff' });
        return requestView(tx, ctx, id);
      },
      SERVICES,
    );
  }

  /** Closes a request that will not go ahead (no open quotation, no open job). */
  close(req: AppRequest, id: string, input: z.infer<typeof closeRequest>) {
    return this.scope.run(
      req,
      'services.manage',
      async (tx, ctx) => {
        const cur = await requestView(tx, ctx, id);
        if (!['open', 'quoted', 'approved'].includes(cur.status))
          throw new AppError('invalid_status', 'This request cannot be closed now.');
        if (cur.quotations.some((q) => q.status === 'sent' || q.status === 'draft'))
          throw new AppError('invalid_status', 'Withdraw its open quotations first.');
        if (cur.jobs.some((j) => j.status === 'scheduled' || j.status === 'in_progress'))
          throw new AppError('invalid_status', 'Cancel its open jobs first.');
        const status = cur.quotations.some((q) => q.status === 'declined') ? 'declined' : 'cancelled';
        await tx.execute(sql`
          update service_requests set status = ${status}, closed_reason = ${input.reason}, updated_at = now()
          where tenant_id = ${ctx.tenantId}::uuid and id = ${id}::uuid`);
        await serviceAudit(tx, ctx, 'service_request.closed', 'service_request', id, { status });
        return requestView(tx, ctx, id);
      },
      SERVICES,
    );
  }
}

@Controller('service-requests')
export class ServiceRequestsController {
  constructor(@Inject(ServiceRequestsService) private readonly svc: ServiceRequestsService) {}

  @Get()
  list(
    @Query(new ZodPipe(serviceRequestQuery)) q: z.infer<typeof serviceRequestQuery>,
    @Req() req: AppRequest,
  ) {
    return this.svc.list(req, q);
  }

  @Get(':id')
  get(@Param('id', new ZodPipe(uuid)) id: string, @Req() req: AppRequest) {
    return this.svc.get(req, id);
  }

  @Post()
  create(@Body(new ZodPipe(createServiceRequest)) body: Create, @Req() req: AppRequest) {
    return this.svc.create(req, body);
  }

  @Post(':id/close')
  @HttpCode(200)
  close(
    @Param('id', new ZodPipe(uuid)) id: string,
    @Body(new ZodPipe(closeRequest)) body: z.infer<typeof closeRequest>,
    @Req() req: AppRequest,
  ) {
    return this.svc.close(req, id, body);
  }
}
