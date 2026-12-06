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
  cancelJobRequest,
  jobQuery,
  scheduleJobRequest,
  SERVICE_PHOTOS_MAX,
  type ServiceJob,
  type ServiceJobSummary,
  type ServiceMaterial,
  type ServicePhoto,
  servicePhotoQuery,
  type ServiceReading,
  updateJobRequest,
  uuid,
} from '@abos/contracts';
import { emitEvent, type Tx } from '@abos/database';
import { sql } from 'drizzle-orm';
import type { z } from 'zod';
import { AppError } from '../common/errors.js';
import { encodePhoto } from '../common/photos.js';
import type { AppRequest } from '../common/request.js';
import { StorageService } from '../common/storage.js';
import { type TenantCtx, TenantScope } from '../common/tenant-scope.js';
import { ZodPipe } from '../common/zod.pipe.js';
import {
  ADDRESS_TEXT,
  checkAddress,
  checkAquarium,
  checkBranch,
  checkCustomer,
  checkTechnicians,
  checkWarehouse,
  cursorId,
  iso,
  isoOrNull,
  nextNumber,
  num,
  SERVICES,
  SERVICES_READ,
  SERVICES_WORK,
  serviceAudit,
} from './common.js';
import { advanceRequest, checkRequest } from './requests.js';

type Schedule = z.infer<typeof scheduleJobRequest>;
type Update = z.infer<typeof updateJobRequest>;

const SELECT = sql`
  select j.id, j.number, j.status, j.kind, j.title, j.instructions, j.customer_id, c.code as customer_code,
         c.name as customer_name, c.phone as customer_phone, ${ADDRESS_TEXT} as address_text,
         j.aquarium_id, a.name as aquarium_name, a.water_type, a.volume_liters, a.profile_id, wp.name as profile_name,
         j.branch_id, br.name as branch_name, j.warehouse_id, w.name as warehouse_name, j.scheduled_start,
         j.duration_minutes, j.billing, j.charge_materials, j.request_id, r.number as request_number,
         j.quotation_id, q.number as quotation_number, j.contract_id, k.number as contract_number,
         j.started_at, j.completed_at, j.summary, j.tasks, j.cancelled_reason,
         (select count(*) from service_sync_issues i where i.job_id = j.id and i.status = 'open')::int as open_issues
  from service_jobs j
  join customers c on c.id = j.customer_id
  join branches br on br.id = j.branch_id
  left join customer_addresses addr on addr.id = j.address_id
  left join service_aquariums a on a.id = j.aquarium_id
  left join water_profiles wp on wp.id = a.profile_id
  left join warehouses w on w.id = j.warehouse_id
  left join service_requests r on r.id = j.request_id
  left join service_quotations q on q.id = j.quotation_id
  left join service_contracts k on k.id = j.contract_id`;

export type JobRow = {
  id: string;
  number: string;
  status: ServiceJob['status'];
  kind: ServiceJob['kind'];
  title: string;
  instructions: string | null;
  customer_id: string;
  customer_code: string;
  customer_name: string;
  customer_phone: string | null;
  address_text: string | null;
  aquarium_id: string | null;
  aquarium_name: string | null;
  water_type: NonNullable<ServiceJob['aquarium']>['waterType'] | null;
  volume_liters: string | null;
  profile_id: string | null;
  profile_name: string | null;
  branch_id: string;
  branch_name: string;
  warehouse_id: string | null;
  warehouse_name: string | null;
  scheduled_start: string;
  duration_minutes: number;
  billing: ServiceJob['billing'];
  charge_materials: boolean;
  request_id: string | null;
  request_number: string | null;
  quotation_id: string | null;
  quotation_number: string | null;
  contract_id: string | null;
  contract_number: string | null;
  started_at: string | null;
  completed_at: string | null;
  summary: string | null;
  tasks: string[];
  cancelled_reason: string | null;
  open_issues: number;
};

export async function jobRows(tx: Tx, ctx: TenantCtx, where: ReturnType<typeof sql>): Promise<JobRow[]> {
  return [
    ...(await tx.execute<JobRow>(sql`${SELECT} where j.tenant_id = ${ctx.tenantId}::uuid and ${where}`)),
  ];
}

async function technicians(tx: Tx, ctx: TenantCtx, jobIds: string[]) {
  const out = new Map<string, ServiceJob['technicians']>();
  if (jobIds.length === 0) return out;
  const rows = await tx.execute<{ job_id: string; user_id: string; name: string; lead: boolean }>(sql`
    select t.job_id, t.user_id, u.name, t.lead from service_job_technicians t join users u on u.id = t.user_id
    where t.tenant_id = ${ctx.tenantId}::uuid and t.job_id in (${sql.join(
      jobIds.map((i) => sql`${i}::uuid`),
      sql`, `,
    )})
    order by t.lead desc, u.name`);
  for (const r of rows) {
    const list = out.get(r.job_id) ?? [];
    list.push({ userId: r.user_id, name: r.name, lead: r.lead });
    out.set(r.job_id, list);
  }
  return out;
}

export function summaryOf(r: JobRow, techs: ServiceJob['technicians']): ServiceJobSummary {
  return {
    id: r.id,
    number: r.number,
    status: r.status,
    kind: r.kind,
    title: r.title,
    customer: { id: r.customer_id, code: r.customer_code, name: r.customer_name, phone: r.customer_phone },
    address: r.address_text || null,
    branch: { id: r.branch_id, name: r.branch_name },
    scheduledStart: iso(r.scheduled_start),
    durationMinutes: r.duration_minutes,
    technicians: techs,
    openIssues: r.open_issues,
  };
}

export async function jobPhotos(
  tx: Tx,
  ctx: TenantCtx,
  storage: StorageService,
  jobId: string,
  only?: readonly string[],
): Promise<ServicePhoto[]> {
  const rows = await tx.execute<{
    id: string;
    kind: ServicePhoto['kind'];
    caption: string | null;
    width: number;
    height: number;
    storage_key: string;
    created_at: string;
  }>(sql`
    select id, kind, caption, width, height, storage_key, created_at from service_job_photos
    where tenant_id = ${ctx.tenantId}::uuid and job_id = ${jobId}::uuid order by created_at, id`);
  const out: ServicePhoto[] = [];
  for (const p of rows) {
    if (only && !only.includes(p.id)) continue;
    out.push({
      id: p.id,
      kind: p.kind,
      caption: p.caption,
      width: p.width,
      height: p.height,
      url: await storage.signedUrl(p.storage_key),
      createdAt: iso(p.created_at),
    });
  }
  return out;
}

export async function jobReadings(tx: Tx, ctx: TenantCtx, jobId: string): Promise<ServiceReading[]> {
  const rows = await tx.execute<{
    parameter: ServiceReading['parameter'];
    value: string;
    method: ServiceReading['method'];
    evaluation: ServiceReading['evaluation'];
    range_min: string | null;
    range_max: string | null;
  }>(sql`
    select parameter, value, method, evaluation, range_min, range_max from service_job_readings
    where tenant_id = ${ctx.tenantId}::uuid and job_id = ${jobId}::uuid order by parameter`);
  return rows.map((r) => ({
    parameter: r.parameter,
    value: Number(r.value),
    method: r.method,
    evaluation: r.evaluation,
    range: r.range_min === null ? null : { min: Number(r.range_min), max: Number(r.range_max) },
  }));
}

export const MATERIAL_SELECT = sql`
  select m.id, m.variant_id, v.sku, case when v.name is null then p.name else p.name || ' ' || v.name end as name,
         p.stock_unit, m.warehouse_id, w.name as warehouse_name, m.quantity, m.billable, m.status, m.cost
  from service_job_materials m
  join product_variants v on v.id = m.variant_id
  join products p on p.id = v.product_id
  join warehouses w on w.id = m.warehouse_id`;

export type MaterialRow = {
  id: string;
  variant_id: string;
  sku: string;
  name: string;
  stock_unit: string;
  warehouse_id: string;
  warehouse_name: string;
  quantity: string;
  billable: boolean;
  status: ServiceMaterial['status'];
  cost: string | null;
};

export const materialOf = (m: MaterialRow): ServiceMaterial => ({
  id: m.id,
  variantId: m.variant_id,
  sku: m.sku,
  name: m.name,
  warehouse: { id: m.warehouse_id, name: m.warehouse_name },
  quantity: Number(m.quantity),
  billable: m.billable,
  status: m.status,
  cost: num(m.cost),
});

export async function jobMaterials(tx: Tx, ctx: TenantCtx, jobId: string): Promise<ServiceMaterial[]> {
  const rows = await tx.execute<MaterialRow>(sql`${MATERIAL_SELECT}
    where m.tenant_id = ${ctx.tenantId}::uuid and m.job_id = ${jobId}::uuid order by m.created_at, m.id`);
  return rows.map(materialOf);
}

export async function fullJob(
  tx: Tx,
  ctx: TenantCtx,
  storage: StorageService,
  r: JobRow,
  techs: ServiceJob['technicians'],
): Promise<ServiceJob> {
  const report = await tx.execute<{ id: string; number: string }>(sql`
    select id, number from service_reports where tenant_id = ${ctx.tenantId}::uuid and job_id = ${r.id}::uuid`);
  const bill = await tx.execute<{ id: string; number: string; status: 'open' | 'charged' | 'cancelled' }>(sql`
    select id, number, status from service_bills where tenant_id = ${ctx.tenantId}::uuid and job_id = ${r.id}::uuid
    order by (status = 'cancelled'), id desc limit 1`);
  return {
    ...summaryOf(r, techs),
    instructions: r.instructions,
    aquarium: r.aquarium_id
      ? {
          id: r.aquarium_id,
          name: r.aquarium_name ?? '',
          waterType: r.water_type!,
          volumeLiters: num(r.volume_liters),
          profile: r.profile_id ? { id: r.profile_id, name: r.profile_name ?? '' } : null,
        }
      : null,
    warehouse: r.warehouse_id ? { id: r.warehouse_id, name: r.warehouse_name ?? '' } : null,
    billing: r.billing,
    chargeMaterials: r.charge_materials,
    request: r.request_id ? { id: r.request_id, number: r.request_number ?? '' } : null,
    quotation: r.quotation_id ? { id: r.quotation_id, number: r.quotation_number ?? '' } : null,
    contract: r.contract_id ? { id: r.contract_id, number: r.contract_number ?? '' } : null,
    startedAt: isoOrNull(r.started_at),
    completedAt: isoOrNull(r.completed_at),
    summary: r.summary,
    tasks: r.tasks as ServiceJob['tasks'],
    readings: await jobReadings(tx, ctx, r.id),
    photos: await jobPhotos(tx, ctx, storage, r.id),
    materials: await jobMaterials(tx, ctx, r.id),
    cancelledReason: r.cancelled_reason,
    report: report[0] ?? null,
    bill: bill[0] ?? null,
  };
}

export async function jobView(
  tx: Tx,
  ctx: TenantCtx,
  storage: StorageService,
  id: string,
): Promise<ServiceJob> {
  const rows = await jobRows(tx, ctx, sql`j.id = ${id}::uuid`);
  if (!rows[0]) throw new AppError('not_found', 'Job not found.');
  const techs = await technicians(tx, ctx, [id]);
  return fullJob(tx, ctx, storage, rows[0], techs.get(id) ?? []);
}

export { technicians as jobTechnicians };

/** A technician without services.manage works only on jobs assigned to them. */
export async function checkAssigned(tx: Tx, ctx: TenantCtx, jobId: string): Promise<void> {
  const rows = await tx.execute<{ ok: boolean }>(sql`
    select (app_has_permission('services.manage') or exists (
      select 1 from service_job_technicians t
      where t.tenant_id = ${ctx.tenantId}::uuid and t.job_id = ${jobId}::uuid and t.user_id = ${ctx.userId}::uuid)) as ok`);
  if (!rows[0]?.ok) throw new AppError('forbidden', 'This job is not assigned to you.');
}

async function setTechnicians(tx: Tx, ctx: TenantCtx, jobId: string, ids: readonly string[]) {
  await checkTechnicians(tx, ctx, ids);
  await tx.execute(sql`
    delete from service_job_technicians where tenant_id = ${ctx.tenantId}::uuid and job_id = ${jobId}::uuid`);
  for (const [i, userId] of ids.entries())
    await tx.execute(sql`
      insert into service_job_technicians (tenant_id, job_id, user_id, lead)
      values (${ctx.tenantId}::uuid, ${jobId}::uuid, ${userId}::uuid, ${i === 0})`);
}

/**
 * Jobs (ADR-038): one appointment with technicians, scheduled from an approved quotation, for a
 * customer directly (billed for materials only), or by the worker from a contract.
 */
@Injectable()
export class ServiceJobsService {
  constructor(
    @Inject(TenantScope) private readonly scope: TenantScope,
    @Inject(StorageService) private readonly storage: StorageService,
  ) {}

  list(req: AppRequest, q: z.infer<typeof jobQuery>) {
    return this.scope.run(
      req,
      SERVICES_READ,
      async (tx, ctx) => {
        const cursor = cursorId(q.cursor);
        const rows = await jobRows(
          tx,
          ctx,
          sql`(${q.status ?? null}::text is null or j.status = ${q.status ?? null})
            and (${q.from ?? null}::date is null or j.scheduled_start >= (${q.from ?? null}::date::timestamp at time zone (select timezone from tenants where id = j.tenant_id)))
            and (${q.to ?? null}::date is null or j.scheduled_start < ((${q.to ?? null}::date + 1)::timestamp at time zone (select timezone from tenants where id = j.tenant_id)))
            and (${q.customerId ?? null}::uuid is null or j.customer_id = ${q.customerId ?? null}::uuid)
            and (${q.branchId ?? null}::uuid is null or j.branch_id = ${q.branchId ?? null}::uuid)
            and (${q.technicianId ?? null}::uuid is null or exists (select 1 from service_job_technicians t
                 where t.job_id = j.id and t.user_id = ${q.technicianId ?? null}::uuid))
            and (${cursor}::uuid is null or j.id < ${cursor}::uuid)
          order by j.id desc limit ${q.limit + 1}`,
        );
        const page = rows.slice(0, q.limit);
        const techs = await technicians(
          tx,
          ctx,
          page.map((r) => r.id),
        );
        return {
          items: page.map((r) => summaryOf(r, techs.get(r.id) ?? [])),
          nextCursor: rows.length > q.limit ? page[page.length - 1]!.id : null,
        };
      },
      SERVICES,
    );
  }

  get(req: AppRequest, id: string) {
    return this.scope.run(req, SERVICES_READ, (tx, ctx) => jobView(tx, ctx, this.storage, id), SERVICES);
  }

  schedule(req: AppRequest, input: Schedule) {
    return this.scope.run(
      req,
      'services.manage',
      async (tx, ctx) => {
        let customerId = input.customerId;
        let aquariumId = input.aquariumId;
        let requestId = input.requestId;
        if (input.quotationId) {
          const rows = await tx.execute<{
            status: string;
            customer_id: string;
            aquarium_id: string | null;
            request_id: string | null;
          }>(sql`
            select status, customer_id, aquarium_id, request_id from service_quotations
            where tenant_id = ${ctx.tenantId}::uuid and id = ${input.quotationId}::uuid for update`);
          const q = rows[0];
          if (!q) throw new AppError('not_found', 'Quotation not found.');
          if (q.status !== 'approved') throw new AppError('invalid_status', 'The quotation is not approved.');
          if (customerId && customerId !== q.customer_id)
            throw new AppError('validation_failed', 'The quotation is for another customer.');
          const open = await tx.execute(sql`
            select 1 from service_jobs where tenant_id = ${ctx.tenantId}::uuid
              and quotation_id = ${input.quotationId}::uuid and status <> 'cancelled'`);
          if (open.length > 0) throw new AppError('invalid_status', 'This quotation already has a job.');
          customerId = q.customer_id;
          aquariumId = aquariumId ?? q.aquarium_id;
          requestId = requestId ?? q.request_id;
        }
        const customer = customerId!;
        await checkCustomer(tx, ctx, customer);
        const aquarium = await checkAquarium(tx, ctx, customer, aquariumId);
        await checkRequest(tx, ctx, requestId, customer, ['open', 'quoted', 'approved', 'scheduled']);
        const addressId = input.addressId ?? aquarium?.addressId ?? null;
        await checkAddress(tx, ctx, customer, addressId);
        await checkBranch(tx, ctx, input.branchId);
        await checkWarehouse(tx, ctx, input.warehouseId);
        const number = await nextNumber(tx, 'service_job', 'JOB');
        const rows = await tx.execute<{ id: string }>(sql`
          insert into service_jobs (tenant_id, number, customer_id, aquarium_id, address_id, branch_id, warehouse_id,
            request_id, quotation_id, kind, title, instructions, scheduled_start, duration_minutes, billing,
            charge_materials, created_by)
          values (${ctx.tenantId}::uuid, ${number}, ${customer}::uuid, ${aquariumId}::uuid, ${addressId}::uuid,
            ${input.branchId}::uuid, ${input.warehouseId}::uuid, ${requestId}::uuid, ${input.quotationId}::uuid,
            ${input.kind}, ${input.title}, ${input.instructions}, ${input.scheduledStart}::timestamptz,
            ${input.durationMinutes}, ${input.quotationId ? 'quotation' : 'materials'}, ${input.chargeMaterials},
            ${ctx.userId}::uuid)
          returning id`);
        const id = rows[0]!.id;
        await setTechnicians(tx, ctx, id, input.technicianIds);
        await advanceRequest(tx, ctx, requestId, ['open', 'quoted', 'approved'], 'scheduled');
        await serviceAudit(tx, ctx, 'service_job.scheduled', 'service_job', id, {
          quotationId: input.quotationId,
          technicianIds: input.technicianIds,
        });
        await emitEvent(tx, ctx.tenantId, 'service.job_scheduled', {
          jobId: id,
          number,
          technicianIds: input.technicianIds,
          scheduledStart: new Date(input.scheduledStart).toISOString(),
        });
        return jobView(tx, ctx, this.storage, id);
      },
      SERVICES,
    );
  }

  update(req: AppRequest, id: string, input: Update) {
    return this.scope.run(
      req,
      'services.manage',
      async (tx, ctx) => {
        const cur = await jobView(tx, ctx, this.storage, id);
        if (cur.status !== 'scheduled' && cur.status !== 'in_progress')
          throw new AppError('invalid_status', 'Only an open job can be changed.');
        if (input.warehouseId !== undefined) await checkWarehouse(tx, ctx, input.warehouseId);
        if (input.technicianIds) await setTechnicians(tx, ctx, id, input.technicianIds);
        const set = (col: string, v: unknown, cast = '') =>
          v === undefined ? sql`` : sql`, ${sql.raw(col)} = ${v}${sql.raw(cast)}`;
        await tx.execute(sql`
          update service_jobs set updated_at = now()
            ${set('scheduled_start', input.scheduledStart, '::timestamptz')} ${set('duration_minutes', input.durationMinutes)}
            ${set('warehouse_id', input.warehouseId, '::uuid')} ${set('title', input.title)}
            ${set('instructions', input.instructions)} ${set('charge_materials', input.chargeMaterials)}
          where tenant_id = ${ctx.tenantId}::uuid and id = ${id}::uuid`);
        await serviceAudit(tx, ctx, 'service_job.updated', 'service_job', id, { fields: Object.keys(input) });
        const job = await jobView(tx, ctx, this.storage, id);
        await emitEvent(tx, ctx.tenantId, 'service.job_changed', {
          jobId: id,
          technicianIds: job.technicians.map((t) => t.userId),
          scheduledStart: job.scheduledStart,
          status: job.status,
        });
        return job;
      },
      SERVICES,
    );
  }

  cancel(req: AppRequest, id: string, input: z.infer<typeof cancelJobRequest>) {
    return this.scope.run(
      req,
      'services.manage',
      async (tx, ctx) => {
        const cur = await jobView(tx, ctx, this.storage, id);
        if (cur.status !== 'scheduled' && cur.status !== 'in_progress')
          throw new AppError('invalid_status', 'Only an open job can be cancelled.');
        if (cur.materials.some((m) => m.status === 'posted'))
          throw new AppError('invalid_status', 'Materials were already taken from stock for this job.');
        await tx.execute(sql`
          update service_jobs set status = 'cancelled', cancelled_reason = ${input.reason}
          where tenant_id = ${ctx.tenantId}::uuid and id = ${id}::uuid`);
        if (cur.request) {
          const others = await tx.execute(sql`
            select 1 from service_jobs where tenant_id = ${ctx.tenantId}::uuid and request_id = ${cur.request.id}::uuid
              and status in ('scheduled','in_progress')`);
          if (others.length === 0)
            await advanceRequest(tx, ctx, cur.request.id, ['scheduled'], cur.quotation ? 'approved' : 'open');
        }
        await serviceAudit(tx, ctx, 'service_job.cancelled', 'service_job', id, {});
        await emitEvent(tx, ctx.tenantId, 'service.job_changed', {
          jobId: id,
          technicianIds: cur.technicians.map((t) => t.userId),
          scheduledStart: cur.scheduledStart,
          status: 'cancelled',
        });
        return jobView(tx, ctx, this.storage, id);
      },
      SERVICES,
    );
  }

  /**
   * A photo of the job, from the staff app or the office. The client UUID makes a retried upload
   * return the stored photo; photos are re-encoded without metadata (ADR-033) and kept with the job.
   */
  async uploadPhoto(req: AppRequest, jobId: string, q: z.infer<typeof servicePhotoQuery>, body: unknown) {
    if (!this.storage.configured)
      throw new AppError('provider_not_configured', 'File storage is not set up on the server.');
    const photo = await encodePhoto(req, body);
    return this.scope.run(
      req,
      SERVICES_WORK,
      async (tx, ctx): Promise<ServicePhoto> => {
        if (ctx.access === 'support') throw new AppError('support_read_only');
        const existing = await tx.execute<{ id: string; job_id: string }>(sql`
          select id, job_id from service_job_photos
          where tenant_id = ${ctx.tenantId}::uuid and client_uuid = ${q.clientUuid}::uuid`);
        if (existing[0]) {
          if (existing[0].job_id !== jobId)
            throw new AppError('validation_failed', 'This photo belongs to another job.');
          return (await jobPhotos(tx, ctx, this.storage, jobId, [existing[0].id]))[0]!;
        }
        const job = await tx.execute<{ status: string }>(sql`
          select status from service_jobs where tenant_id = ${ctx.tenantId}::uuid and id = ${jobId}::uuid`);
        if (!job[0]) throw new AppError('not_found', 'Job not found.');
        if (job[0].status === 'cancelled') throw new AppError('invalid_status', 'The job is cancelled.');
        await checkAssigned(tx, ctx, jobId);
        const count = await tx.execute<{ n: number }>(sql`
          select count(*)::int as n from service_job_photos where tenant_id = ${ctx.tenantId}::uuid and job_id = ${jobId}::uuid`);
        if (count[0]!.n >= SERVICE_PHOTOS_MAX)
          throw new AppError('validation_failed', `A job keeps at most ${SERVICE_PHOTOS_MAX} photos.`);
        const key = StorageService.tenantKey(ctx.tenantId, 'services', jobId, `${q.clientUuid}.jpg`);
        const rows = await tx.execute<{ id: string }>(sql`
          insert into service_job_photos (tenant_id, job_id, client_uuid, kind, caption, storage_key, size_bytes, width,
            height, created_by)
          values (${ctx.tenantId}::uuid, ${jobId}::uuid, ${q.clientUuid}::uuid, ${q.kind}, ${q.caption ?? null}, ${key},
            ${photo.data.length}, ${photo.width}, ${photo.height}, ${ctx.userId}::uuid)
          returning id`);
        await this.storage.put(key, photo.data, 'image/jpeg');
        try {
          await serviceAudit(tx, ctx, 'service_job.photo_added', 'service_job', jobId, {
            photoId: rows[0]!.id,
            kind: q.kind,
            sizeBytes: photo.data.length,
          });
          return (await jobPhotos(tx, ctx, this.storage, jobId, [rows[0]!.id]))[0]!;
        } catch (e) {
          await this.storage.remove(key);
          throw e;
        }
      },
      SERVICES,
    );
  }
}

@Controller('service-jobs')
export class ServiceJobsController {
  constructor(@Inject(ServiceJobsService) private readonly svc: ServiceJobsService) {}

  @Get()
  list(@Query(new ZodPipe(jobQuery)) q: z.infer<typeof jobQuery>, @Req() req: AppRequest) {
    return this.svc.list(req, q);
  }

  @Get(':id')
  get(@Param('id', new ZodPipe(uuid)) id: string, @Req() req: AppRequest) {
    return this.svc.get(req, id);
  }

  @Post()
  schedule(@Body(new ZodPipe(scheduleJobRequest)) body: Schedule, @Req() req: AppRequest) {
    return this.svc.schedule(req, body);
  }

  @Patch(':id')
  update(
    @Param('id', new ZodPipe(uuid)) id: string,
    @Body(new ZodPipe(updateJobRequest)) body: Update,
    @Req() req: AppRequest,
  ) {
    return this.svc.update(req, id, body);
  }

  @Post(':id/cancel')
  @HttpCode(200)
  cancel(
    @Param('id', new ZodPipe(uuid)) id: string,
    @Body(new ZodPipe(cancelJobRequest)) body: z.infer<typeof cancelJobRequest>,
    @Req() req: AppRequest,
  ) {
    return this.svc.cancel(req, id, body);
  }

  /** The photo itself is the body (JPEG, PNG or WebP); kind, caption and client UUID are query values. */
  @Post(':id/photos')
  @HttpCode(201)
  uploadPhoto(
    @Param('id', new ZodPipe(uuid)) id: string,
    @Query(new ZodPipe(servicePhotoQuery)) q: z.infer<typeof servicePhotoQuery>,
    @Req() req: AppRequest,
  ) {
    return this.svc.uploadPhoto(req, id, q, req.body);
  }
}
