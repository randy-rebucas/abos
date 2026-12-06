import { Body, Controller, Get, Inject, Injectable, Param, Patch, Post, Query, Req } from '@nestjs/common';
import {
  contractQuery,
  createContractRequest,
  type ServiceContract,
  updateContractRequest,
  uuid,
} from '@abos/contracts';
import type { Tx } from '@abos/database';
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
  checkTechnicians,
  checkWarehouse,
  cursorId,
  deleteLines,
  insertLines,
  iso,
  linesOf,
  nextNumber,
  resolveLines,
  SERVICES,
  SERVICES_READ,
  serviceAudit,
  serviceToday,
  tenantCurrency,
} from './common.js';

type Create = z.infer<typeof createContractRequest>;
type Update = z.infer<typeof updateContractRequest>;

const LINES = { table: 'service_contract_lines', parent: 'contract_id' } as const;

const SELECT = sql`
  select k.id, k.number, k.status, k.customer_id, c.code as customer_code, c.name as customer_name,
         k.aquarium_id, a.name as aquarium_name, k.branch_id, br.name as branch_name, k.warehouse_id, w.name as warehouse_name,
         k.title, k.instructions, k.interval_days, k.visit_time, k.duration_minutes, k.technician_id, u.name as technician_name,
         k.starts_on::text as starts_on, k.ends_on::text as ends_on, k.billing, k.monthly_fee, k.fee_variant_id,
         fv.sku as fee_sku, case when fv.name is null then fp.name else fp.name || ' ' || fv.name end as fee_name,
         k.charge_materials, k.scheduled_through::text as scheduled_through, k.next_bill_on::text as next_bill_on,
         k.currency, k.created_at
  from service_contracts k
  join customers c on c.id = k.customer_id
  join service_aquariums a on a.id = k.aquarium_id
  join branches br on br.id = k.branch_id
  left join warehouses w on w.id = k.warehouse_id
  left join users u on u.id = k.technician_id
  left join product_variants fv on fv.id = k.fee_variant_id
  left join products fp on fp.id = fv.product_id`;

type Row = {
  id: string;
  number: string;
  status: ServiceContract['status'];
  customer_id: string;
  customer_code: string;
  customer_name: string;
  aquarium_id: string;
  aquarium_name: string;
  branch_id: string;
  branch_name: string;
  warehouse_id: string | null;
  warehouse_name: string | null;
  title: string;
  instructions: string | null;
  interval_days: number;
  visit_time: string;
  duration_minutes: number;
  technician_id: string | null;
  technician_name: string | null;
  starts_on: string;
  ends_on: string | null;
  billing: ServiceContract['billing'];
  monthly_fee: string | null;
  fee_variant_id: string | null;
  fee_sku: string | null;
  fee_name: string | null;
  charge_materials: boolean;
  scheduled_through: string | null;
  next_bill_on: string | null;
  currency: string;
  created_at: string;
};

async function view(tx: Tx, ctx: TenantCtx, r: Row): Promise<ServiceContract> {
  const upcoming = await tx.execute<{
    id: string;
    number: string;
    status: ServiceContract['upcoming'][number]['status'];
    scheduled_start: string;
  }>(sql`
    select id, number, status, scheduled_start from service_jobs
    where tenant_id = ${ctx.tenantId}::uuid and contract_id = ${r.id}::uuid and status in ('scheduled','in_progress')
    order by scheduled_start limit 10`);
  return {
    id: r.id,
    number: r.number,
    status: r.status,
    customer: { id: r.customer_id, code: r.customer_code, name: r.customer_name },
    aquarium: { id: r.aquarium_id, name: r.aquarium_name },
    branch: { id: r.branch_id, name: r.branch_name },
    warehouse: r.warehouse_id ? { id: r.warehouse_id, name: r.warehouse_name ?? '' } : null,
    title: r.title,
    instructions: r.instructions,
    intervalDays: r.interval_days,
    visitTime: r.visit_time,
    durationMinutes: r.duration_minutes,
    technician: r.technician_id ? { userId: r.technician_id, name: r.technician_name ?? '' } : null,
    startsOn: r.starts_on,
    endsOn: r.ends_on,
    billing: r.billing,
    monthlyFee: r.monthly_fee === null ? null : Number(r.monthly_fee),
    feeVariant: r.fee_variant_id
      ? { id: r.fee_variant_id, sku: r.fee_sku ?? '', name: r.fee_name ?? '' }
      : null,
    lines: await linesOf(tx, ctx, LINES, r.id),
    chargeMaterials: r.charge_materials,
    scheduledThrough: r.scheduled_through,
    nextBillOn: r.next_bill_on,
    currency: r.currency,
    createdAt: iso(r.created_at),
    upcoming: upcoming.map((j) => ({
      id: j.id,
      number: j.number,
      status: j.status,
      scheduledStart: iso(j.scheduled_start),
    })),
  };
}

export async function contractView(tx: Tx, ctx: TenantCtx, id: string): Promise<ServiceContract> {
  const rows = await tx.execute<Row>(
    sql`${SELECT} where k.tenant_id = ${ctx.tenantId}::uuid and k.id = ${id}::uuid`,
  );
  if (!rows[0]) throw new AppError('not_found', 'Contract not found.');
  return view(tx, ctx, rows[0]);
}

/** The first monthly bill: the month the contract starts, or this month if it started earlier. */
const firstOfMonth = (d: string) => `${d.slice(0, 7)}-01`;

/**
 * Recurring maintenance contracts (ADR-038). The worker (`app_service_contracts_run`) creates
 * visits 14 days ahead and, for monthly billing, the fee bill at the start of each month. Pausing
 * or ending cancels the visits not yet started; a change to the schedule applies to visits not
 * yet created.
 */
@Injectable()
export class ServiceContractsService {
  constructor(@Inject(TenantScope) private readonly scope: TenantScope) {}

  list(req: AppRequest, q: z.infer<typeof contractQuery>) {
    return this.scope.run(
      req,
      SERVICES_READ,
      async (tx, ctx) => {
        const cursor = cursorId(q.cursor);
        const rows = await tx.execute<Row>(sql`${SELECT}
          where k.tenant_id = ${ctx.tenantId}::uuid
            and (${q.status ?? null}::text is null or k.status = ${q.status ?? null})
            and (${q.customerId ?? null}::uuid is null or k.customer_id = ${q.customerId ?? null}::uuid)
            and (${cursor}::uuid is null or k.id < ${cursor}::uuid)
          order by k.id desc limit ${q.limit + 1}`);
        const page = rows.slice(0, q.limit);
        const items: ServiceContract[] = [];
        for (const r of page) items.push(await view(tx, ctx, r));
        return { items, nextCursor: rows.length > q.limit ? page[page.length - 1]!.id : null };
      },
      SERVICES,
    );
  }

  get(req: AppRequest, id: string) {
    return this.scope.run(req, SERVICES_READ, (tx, ctx) => contractView(tx, ctx, id), SERVICES);
  }

  create(req: AppRequest, input: Create) {
    return this.scope.run(
      req,
      'services.manage',
      async (tx, ctx) => {
        await checkCustomer(tx, ctx, input.customerId);
        await checkAquarium(tx, ctx, input.customerId, input.aquariumId);
        await checkBranch(tx, ctx, input.branchId);
        await checkWarehouse(tx, ctx, input.warehouseId);
        if (input.technicianId) await checkTechnicians(tx, ctx, [input.technicianId]);
        await this.checkFee(tx, ctx, input.billing, input.feeVariantId);
        const lines = await resolveLines(
          tx,
          ctx,
          input.branchId,
          input.billing === 'per_visit' ? input.lines : [],
        );
        const today = await serviceToday(tx, ctx);
        const nextBillOn =
          input.billing === 'monthly' ? firstOfMonth(input.startsOn > today ? input.startsOn : today) : null;
        const number = await nextNumber(tx, 'service_contract', 'SC');
        const rows = await tx.execute<{ id: string }>(sql`
          insert into service_contracts (tenant_id, number, customer_id, aquarium_id, branch_id, warehouse_id, title,
            instructions, interval_days, visit_time, duration_minutes, technician_id, starts_on, ends_on, billing,
            monthly_fee, fee_variant_id, charge_materials, currency, next_bill_on, created_by)
          values (${ctx.tenantId}::uuid, ${number}, ${input.customerId}::uuid, ${input.aquariumId}::uuid,
            ${input.branchId}::uuid, ${input.warehouseId}::uuid, ${input.title}, ${input.instructions},
            ${input.intervalDays}, ${input.visitTime}, ${input.durationMinutes}, ${input.technicianId}::uuid,
            ${input.startsOn}::date, ${input.endsOn}::date, ${input.billing},
            ${input.billing === 'monthly' ? input.monthlyFee : null},
            ${input.billing === 'monthly' ? input.feeVariantId : null}::uuid, ${input.chargeMaterials},
            ${await tenantCurrency(tx, ctx)}, ${nextBillOn}::date, ${ctx.userId}::uuid)
          returning id`);
        const id = rows[0]!.id;
        await insertLines(tx, ctx, LINES, id, lines);
        await serviceAudit(tx, ctx, 'service_contract.created', 'service_contract', id, {
          billing: input.billing,
          intervalDays: input.intervalDays,
        });
        return contractView(tx, ctx, id);
      },
      SERVICES,
    );
  }

  update(req: AppRequest, id: string, input: Update) {
    return this.scope.run(
      req,
      'services.manage',
      async (tx, ctx) => {
        await tx.execute(
          sql`select 1 from service_contracts where tenant_id = ${ctx.tenantId}::uuid and id = ${id}::uuid for update`,
        );
        const cur = await contractView(tx, ctx, id);
        if (cur.status === 'ended') throw new AppError('invalid_status', 'This contract has ended.');
        const billing = input.billing ?? cur.billing;
        const monthlyFee = input.monthlyFee !== undefined ? input.monthlyFee : cur.monthlyFee;
        const feeVariantId =
          input.feeVariantId !== undefined ? input.feeVariantId : (cur.feeVariant?.id ?? null);
        if (billing === 'monthly' && (monthlyFee === null || feeVariantId === null))
          throw new AppError(
            'validation_failed',
            'A monthly contract needs its fee and the service item it is billed as.',
          );
        const endsOn = input.endsOn !== undefined ? input.endsOn : cur.endsOn;
        if (endsOn && endsOn < cur.startsOn)
          throw new AppError('validation_failed', 'The contract ends before it starts.');
        if (input.aquariumId !== undefined) await checkAquarium(tx, ctx, cur.customer.id, input.aquariumId);
        if (input.branchId !== undefined) await checkBranch(tx, ctx, input.branchId);
        if (input.warehouseId !== undefined) await checkWarehouse(tx, ctx, input.warehouseId);
        if (input.technicianId) await checkTechnicians(tx, ctx, [input.technicianId]);
        await this.checkFee(tx, ctx, billing, feeVariantId);
        if (input.lines !== undefined || billing !== cur.billing) {
          const lines = await resolveLines(
            tx,
            ctx,
            input.branchId ?? cur.branch.id,
            billing === 'per_visit' ? (input.lines ?? cur.lines.map((l) => ({ ...l }))) : [],
          );
          await deleteLines(tx, ctx, LINES, id);
          await insertLines(tx, ctx, LINES, id, lines);
        }
        const today = await serviceToday(tx, ctx);
        const nextBillOn =
          billing !== 'monthly'
            ? null
            : (cur.nextBillOn ?? firstOfMonth(cur.startsOn > today ? cur.startsOn : today));
        const status = input.status ?? cur.status;
        const set = (col: string, v: unknown, cast = '') =>
          v === undefined ? sql`` : sql`, ${sql.raw(col)} = ${v}${sql.raw(cast)}`;
        await tx.execute(sql`
          update service_contracts set updated_at = now(), billing = ${billing},
            monthly_fee = ${billing === 'monthly' ? monthlyFee : null},
            fee_variant_id = ${billing === 'monthly' ? feeVariantId : null}::uuid, next_bill_on = ${nextBillOn}::date,
            status = ${status}
            ${set('aquarium_id', input.aquariumId, '::uuid')} ${set('branch_id', input.branchId, '::uuid')}
            ${set('warehouse_id', input.warehouseId, '::uuid')} ${set('title', input.title)}
            ${set('instructions', input.instructions)} ${set('interval_days', input.intervalDays)}
            ${set('visit_time', input.visitTime)} ${set('duration_minutes', input.durationMinutes)}
            ${set('technician_id', input.technicianId, '::uuid')} ${set('ends_on', input.endsOn, '::date')}
            ${set('charge_materials', input.chargeMaterials)}
            ${status === 'active' && cur.status === 'paused' ? sql`, scheduled_through = null` : sql``}
          where tenant_id = ${ctx.tenantId}::uuid and id = ${id}::uuid`);
        // Pausing or ending cancels the visits not yet started.
        if (status !== 'active' && cur.status === 'active') {
          const cancelled = await tx.execute<{ id: string }>(sql`
            update service_jobs set status = 'cancelled',
              cancelled_reason = ${status === 'ended' ? 'The contract ended.' : 'The contract was paused.'}
            where tenant_id = ${ctx.tenantId}::uuid and contract_id = ${id}::uuid and status = 'scheduled'
            returning id`);
          for (const j of cancelled)
            await serviceAudit(tx, ctx, 'service_job.cancelled', 'service_job', j.id, { contractId: id });
        }
        await serviceAudit(tx, ctx, 'service_contract.updated', 'service_contract', id, {
          fields: Object.keys(input),
          status,
        });
        return contractView(tx, ctx, id);
      },
      SERVICES,
    );
  }

  /** The monthly fee is sold as a service catalog item. */
  private async checkFee(tx: Tx, ctx: TenantCtx, billing: string, variantId: string | null | undefined) {
    if (billing !== 'monthly' || !variantId) return;
    const rows = await tx.execute<{ kind: string; active: boolean }>(sql`
      select p.kind, (v.status = 'active' and p.status = 'active') as active
      from product_variants v join products p on p.id = v.product_id
      where v.tenant_id = ${ctx.tenantId}::uuid and v.id = ${variantId}::uuid`);
    if (!rows[0]) throw new AppError('not_found', 'The fee item was not found.');
    if (rows[0].kind !== 'service' || !rows[0].active)
      throw new AppError('validation_failed', 'The monthly fee must be an active service item.');
  }
}

@Controller('service-contracts')
export class ServiceContractsController {
  constructor(@Inject(ServiceContractsService) private readonly svc: ServiceContractsService) {}

  @Get()
  list(@Query(new ZodPipe(contractQuery)) q: z.infer<typeof contractQuery>, @Req() req: AppRequest) {
    return this.svc.list(req, q);
  }

  @Get(':id')
  get(@Param('id', new ZodPipe(uuid)) id: string, @Req() req: AppRequest) {
    return this.svc.get(req, id);
  }

  @Post()
  create(@Body(new ZodPipe(createContractRequest)) body: Create, @Req() req: AppRequest) {
    return this.svc.create(req, body);
  }

  @Patch(':id')
  update(
    @Param('id', new ZodPipe(uuid)) id: string,
    @Body(new ZodPipe(updateContractRequest)) body: Update,
    @Req() req: AppRequest,
  ) {
    return this.svc.update(req, id, body);
  }
}
