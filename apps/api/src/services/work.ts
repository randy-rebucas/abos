import { Body, Controller, Get, HttpCode, Inject, Injectable, Param, Post, Query, Req } from '@nestjs/common';
import {
  evaluateReading,
  MAINTENANCE_TASKS,
  resolveSyncIssueRequest,
  SERVICE_KINDS,
  type ServiceReportSnapshot,
  type SyncIssue,
  syncIssueQuery,
  type SyncWorkResult,
  syncWorkRequest,
  type TechnicianJob,
  type TechnicianPack,
  technicianPackQuery,
  uuid,
  WATER_PARAMETERS,
  type WorkRecord,
} from '@abos/contracts';
import { emitEvent, type Tx } from '@abos/database';
import { sql } from 'drizzle-orm';
import type { z } from 'zod';
import { AppError, fromDatabaseError } from '../common/errors.js';
import type { AppRequest } from '../common/request.js';
import { StorageService } from '../common/storage.js';
import { type TenantCtx, TenantScope } from '../common/tenant-scope.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { postServiceMaterial } from '../finance/posting.js';
import { LedgerService, toMilli } from '../inventory/ledger.js';
import { publishedProfiles } from '../knowledge/water-profiles.js';
import { createBill } from './bills.js';
import {
  checkWarehouse,
  cursorId,
  iso,
  isoOrNull,
  linesOf,
  nextNumber,
  type ResolvedLine,
  resolveLines,
  SERVICES,
  SERVICES_READ,
  SERVICES_WORK,
  serviceAudit,
} from './common.js';
import {
  checkAssigned,
  fullJob,
  jobPhotos,
  jobRows,
  jobTechnicians,
  MATERIAL_SELECT,
  materialOf,
  type MaterialRow,
} from './jobs.js';
import { advanceRequest } from './requests.js';

type SyncResult = SyncWorkResult['results'][number];
type Issue = SyncResult['issues'][number];

/** Published reference ranges for an aquarium's water profile; none without a profile (ADR-030). */
async function profileRanges(tx: Tx, profileId: string | null) {
  if (!profileId) return [];
  return (await publishedProfiles(tx, profileId))[0]?.ranges ?? [];
}

const errorOf = (e: unknown): AppError | null => (e instanceof AppError ? e : fromDatabaseError(e));

/**
 * Technician work (ADR-038): the staff app's offline pack, the sync of work records (idempotent by
 * client UUID; a record for a job that changed is kept as a sync issue), completing a job (readings
 * judged against the profile, materials out of stock, the report and the bill waiting at the till),
 * and the office's resolution of sync issues.
 */
@Injectable()
export class ServiceWorkService {
  constructor(
    @Inject(TenantScope) private readonly scope: TenantScope,
    @Inject(StorageService) private readonly storage: StorageService,
    @Inject(LedgerService) private readonly ledger: LedgerService,
  ) {}

  /** The caller's open jobs up to `days` ahead (and any overdue), with what they need offline. */
  pack(req: AppRequest, q: z.infer<typeof technicianPackQuery>) {
    return this.scope.run(
      req,
      SERVICES_WORK,
      async (tx, ctx): Promise<TechnicianPack> => {
        const tenant = await tx.execute<{ name: string; base_currency: string; timezone: string }>(sql`
          select name, base_currency, timezone from tenants where id = ${ctx.tenantId}::uuid`);
        const rows = await jobRows(
          tx,
          ctx,
          sql`j.status in ('scheduled','in_progress')
            and j.scheduled_start < now() + make_interval(days => ${q.days})
            and exists (select 1 from service_job_technicians t where t.job_id = j.id and t.user_id = ${ctx.userId}::uuid)
          order by j.scheduled_start`,
        );
        const techs = await jobTechnicians(
          tx,
          ctx,
          rows.map((r) => r.id),
        );
        const jobs: TechnicianJob[] = [];
        for (const r of rows) {
          const job = await fullJob(tx, ctx, this.storage, r, techs.get(r.id) ?? []);
          const last = r.aquarium_id
            ? await tx.execute<{
                parameter: TechnicianJob['lastReadings'][number]['parameter'];
                value: string;
                measured_at: string;
              }>(sql`
                select distinct on (rd.parameter) rd.parameter, rd.value, rd.measured_at
                from service_job_readings rd join service_jobs j on j.id = rd.job_id
                where rd.tenant_id = ${ctx.tenantId}::uuid and j.aquarium_id = ${r.aquarium_id}::uuid and j.id <> ${r.id}::uuid
                order by rd.parameter, rd.measured_at desc`)
            : [];
          jobs.push({
            ...job,
            ranges: (await profileRanges(tx, r.profile_id)).map((x) => ({
              parameter: x.parameter,
              min: x.min,
              max: x.max,
            })),
            lastReadings: last.map((l) => ({
              parameter: l.parameter,
              value: Number(l.value),
              measuredAt: iso(l.measured_at),
            })),
          });
        }
        const warehouses = [...new Set(rows.flatMap((r) => (r.warehouse_id ? [r.warehouse_id] : [])))];
        const stock =
          warehouses.length === 0
            ? []
            : await tx.execute<{
                warehouse_id: string;
                variant_id: string;
                sku: string;
                name: string;
                unit: string;
                on_hand: string;
                barcodes: string[];
              }>(sql`
                select b.warehouse_id, b.variant_id, v.sku,
                       case when v.name is null then p.name else p.name || ' ' || v.name end as name,
                       p.stock_unit as unit, b.on_hand,
                       coalesce((select array_agg(c.code order by c.code) from product_barcodes c where c.variant_id = v.id), '{}') as barcodes
                from inventory_balances b
                join product_variants v on v.id = b.variant_id
                join products p on p.id = v.product_id
                where b.tenant_id = ${ctx.tenantId}::uuid and b.on_hand > 0 and p.kind = 'product'
                  and v.status = 'active' and b.warehouse_id in (${sql.join(
                    warehouses.map((w) => sql`${w}::uuid`),
                    sql`, `,
                  )})
                order by b.warehouse_id, v.sku`);
        return {
          generatedAt: new Date().toISOString(),
          tenant: {
            id: ctx.tenantId,
            name: tenant[0]!.name,
            currency: tenant[0]!.base_currency,
            timeZone: tenant[0]!.timezone,
          },
          jobs,
          stock: stock.map((s) => ({
            warehouseId: s.warehouse_id,
            variantId: s.variant_id,
            sku: s.sku,
            name: s.name,
            unit: s.unit,
            onHand: Number(s.on_hand),
            barcodes: s.barcodes,
          })),
        };
      },
      SERVICES,
    );
  }

  /** Each record in its own transaction, so one refused record does not undo the others. */
  async sync(req: AppRequest, body: z.infer<typeof syncWorkRequest>): Promise<SyncWorkResult> {
    // Access, plan and read-only support concern the whole request.
    await this.scope.run(
      req,
      SERVICES_WORK,
      async (_tx, ctx) => {
        if (ctx.access === 'support') throw new AppError('support_read_only');
      },
      SERVICES,
    );
    const results: SyncResult[] = [];
    for (const record of body.records) {
      try {
        results.push(
          await this.scope.run(req, SERVICES_WORK, (tx, ctx) => this.syncOne(tx, ctx, record), SERVICES),
        );
      } catch (e) {
        const err = errorOf(e);
        if (!err) throw e;
        results.push({
          clientUuid: record.clientUuid,
          jobId: record.jobId,
          status: 'rejected',
          issues: [],
          error: { code: err.code, message: err.message },
        });
      }
    }
    return { results };
  }

  private async syncOne(tx: Tx, ctx: TenantCtx, record: WorkRecord): Promise<SyncResult> {
    if (ctx.access === 'support') throw new AppError('support_read_only');
    const base = { clientUuid: record.clientUuid, jobId: record.jobId, error: null };
    const seen = await tx.execute<{ id: string; job_id: string }>(sql`
      select id, job_id from service_work_records
      where tenant_id = ${ctx.tenantId}::uuid and client_uuid = ${record.clientUuid}::uuid`);
    if (seen[0]) {
      if (seen[0].job_id !== record.jobId)
        throw new AppError('validation_failed', 'This record id was used for another job.');
      const issues = await tx.execute<Issue>(sql`
        select id, kind from service_sync_issues where tenant_id = ${ctx.tenantId}::uuid and work_record_id = ${seen[0].id}::uuid`);
      return { ...base, status: 'duplicate', issues: [...issues] };
    }
    const jobs = await tx.execute<{ status: string; assigned: boolean; manage: boolean }>(sql`
      select j.status,
             exists (select 1 from service_job_technicians t where t.job_id = j.id and t.user_id = ${ctx.userId}::uuid) as assigned,
             app_has_permission('services.manage') as manage
      from service_jobs j where j.tenant_id = ${ctx.tenantId}::uuid and j.id = ${record.jobId}::uuid for update`);
    const job = jobs[0];
    if (!job) throw new AppError('not_found', 'Job not found.');
    const reason =
      job.status === 'cancelled'
        ? 'The job was cancelled.'
        : job.status === 'completed'
          ? 'The job was already completed.'
          : !job.assigned && !job.manage
            ? 'The job was assigned to someone else.'
            : null;
    const rows = await tx.execute<{ id: string }>(sql`
      insert into service_work_records (tenant_id, client_uuid, job_id, user_id, payload, outcome)
      values (${ctx.tenantId}::uuid, ${record.clientUuid}::uuid, ${record.jobId}::uuid, ${ctx.userId}::uuid,
              ${JSON.stringify(record)}::jsonb, ${reason ? 'conflict' : 'applied'})
      returning id`);
    const recordId = rows[0]!.id;
    if (reason) {
      const issue = await this.openIssue(tx, ctx, 'job_changed', record.jobId, recordId, null, reason);
      await serviceAudit(tx, ctx, 'service_job.sync_conflict', 'service_job', record.jobId, { recordId });
      return { ...base, status: 'conflict', issues: [issue] };
    }
    const issues = await this.applyWork(tx, ctx, record.jobId, record, recordId);
    return { ...base, status: 'applied', issues };
  }

  private async openIssue(
    tx: Tx,
    ctx: TenantCtx,
    kind: Issue['kind'],
    jobId: string,
    recordId: string,
    materialId: string | null,
    reason: string | null,
  ): Promise<Issue> {
    const rows = await tx.execute<{ id: string }>(sql`
      insert into service_sync_issues (tenant_id, kind, job_id, work_record_id, material_id, reason)
      values (${ctx.tenantId}::uuid, ${kind}, ${jobId}::uuid, ${recordId}::uuid, ${materialId}::uuid, ${reason})
      returning id`);
    const id = rows[0]!.id;
    await emitEvent(tx, ctx.tenantId, 'service.sync_issue_opened', { issueId: id, jobId, kind });
    return { id, kind };
  }

  /** Starts or completes the job from a record. Returns the stock shortfalls it opened. */
  private async applyWork(
    tx: Tx,
    ctx: TenantCtx,
    jobId: string,
    record: WorkRecord,
    recordId: string,
  ): Promise<Issue[]> {
    if (!record.complete) {
      await tx.execute(sql`
        update service_jobs set status = 'in_progress', started_at = ${record.startedAt}::timestamptz
        where tenant_id = ${ctx.tenantId}::uuid and id = ${jobId}::uuid and status = 'scheduled'`);
      await serviceAudit(tx, ctx, 'service_job.started', 'service_job', jobId, { recordId });
      return [];
    }
    const [r] = await jobRows(tx, ctx, sql`j.id = ${jobId}::uuid`);
    const job = r!;
    await tx.execute(sql`
      update service_jobs set status = 'completed', started_at = coalesce(started_at, ${record.startedAt}::timestamptz),
        completed_at = greatest(${record.completedAt}::timestamptz, coalesce(started_at, ${record.startedAt}::timestamptz)),
        summary = ${record.summary},
        tasks = array(select jsonb_array_elements_text(${JSON.stringify(record.tasks)}::jsonb))
      where tenant_id = ${ctx.tenantId}::uuid and id = ${jobId}::uuid`);

    // Readings, judged against the aquarium profile's published ranges; none without a profile.
    const ranges = new Map((await profileRanges(tx, job.profile_id)).map((x) => [x.parameter, x]));
    for (const rd of record.readings) {
      const range = ranges.get(rd.parameter) ?? null;
      await tx.execute(sql`
        insert into service_job_readings (tenant_id, job_id, parameter, value, method, range_min, range_max, evaluation, measured_at)
        values (${ctx.tenantId}::uuid, ${jobId}::uuid, ${rd.parameter}, ${rd.value}, ${rd.method}, ${range?.min ?? null},
                ${range?.max ?? null}, ${evaluateReading(rd.value, range)}, ${record.completedAt}::timestamptz)`);
    }

    // Materials leave stock now; what the stock location cannot cover waits for the office.
    const issues: Issue[] = [];
    for (const m of record.materials) {
      const warehouseId = m.warehouseId ?? job.warehouse_id;
      if (!warehouseId)
        throw new AppError('validation_failed', 'Choose the stock location the materials came from.');
      await checkWarehouse(tx, ctx, warehouseId);
      const v = await tx.execute<{ kind: string }>(sql`
        select p.kind from product_variants v join products p on p.id = v.product_id
        where v.tenant_id = ${ctx.tenantId}::uuid and v.id = ${m.variantId}::uuid`);
      if (!v[0]) throw new AppError('not_found', 'A material was not found.', { variantId: m.variantId });
      if (v[0].kind !== 'product') throw new AppError('not_stockable', 'A service is not a material.');
      const ins = await tx.execute<{ id: string }>(sql`
        insert into service_job_materials (tenant_id, job_id, client_uuid, variant_id, warehouse_id, quantity, billable,
          status, created_by)
        values (${ctx.tenantId}::uuid, ${jobId}::uuid, ${m.clientUuid}::uuid, ${m.variantId}::uuid, ${warehouseId}::uuid,
          ${m.quantity}, ${m.billable}, 'shortfall', ${ctx.userId}::uuid)
        returning id`);
      const materialId = ins[0]!.id;
      if (!(await this.postMaterial(tx, ctx, materialId)))
        issues.push(await this.openIssue(tx, ctx, 'stock_shortfall', jobId, recordId, materialId, null));
    }

    const reportId = await this.writeReport(tx, ctx, jobId);
    const billId = await createBill(tx, ctx, {
      customerId: job.customer_id,
      branchId: job.branch_id,
      jobId,
      lines: await this.billLines(tx, ctx, jobId),
    });
    if (job.request_id) {
      const open = await tx.execute(sql`
        select 1 from service_jobs where tenant_id = ${ctx.tenantId}::uuid and request_id = ${job.request_id}::uuid
          and status in ('scheduled','in_progress')`);
      if (open.length === 0)
        await advanceRequest(tx, ctx, job.request_id, ['scheduled', 'approved'], 'completed');
    }
    await serviceAudit(tx, ctx, 'service_job.completed', 'service_job', jobId, {
      recordId,
      readings: record.readings.length,
      materials: record.materials.length,
      shortfalls: issues.length,
    });
    await emitEvent(tx, ctx.tenantId, 'service.job_completed', { jobId, reportId, billId });
    return issues;
  }

  /**
   * Takes a waiting material out of stock (cost of sales journal included). Returns false, with
   * nothing changed, when the stock location cannot cover it.
   */
  private async postMaterial(tx: Tx, ctx: TenantCtx, materialId: string): Promise<boolean> {
    const rows = await tx.execute<{
      job_id: string;
      variant_id: string;
      warehouse_id: string;
      quantity: string;
      track_expiry: boolean;
    }>(sql`
      select m.job_id, m.variant_id, m.warehouse_id, m.quantity, p.track_expiry
      from service_job_materials m join product_variants v on v.id = m.variant_id join products p on p.id = v.product_id
      where m.tenant_id = ${ctx.tenantId}::uuid and m.id = ${materialId}::uuid`);
    const m = rows[0]!;
    // A nested transaction (a savepoint the driver owns): a refused movement undoes only this
    // material. A failed statement outside one would fail the whole transaction at commit.
    try {
      await tx.transaction(async (sp) => {
        const moved = await this.ledger.remove(sp, ctx, {
          variantId: m.variant_id,
          warehouseId: m.warehouse_id,
          lotId: null,
          trackExpiry: m.track_expiry,
          type: 'service_use',
          milli: toMilli(m.quantity),
          sourceType: 'service_job',
          sourceId: m.job_id,
          sourceLineId: materialId,
        });
        const cost = -moved.reduce((s, x) => s + x.value, 0);
        await sp.execute(sql`
          update service_job_materials set status = 'posted', cost = ${cost}
          where tenant_id = ${ctx.tenantId}::uuid and id = ${materialId}::uuid`);
        await postServiceMaterial(sp, ctx, materialId);
      });
      return true;
    } catch (e) {
      if (errorOf(e)?.code === 'insufficient_stock') return false;
      throw e;
    }
  }

  /** The approved quotation's or the contract's visit lines, plus billable materials at the shelf price. */
  private async billLines(tx: Tx, ctx: TenantCtx, jobId: string): Promise<ResolvedLine[]> {
    const [job] = await jobRows(tx, ctx, sql`j.id = ${jobId}::uuid`);
    const j = job!;
    const out: ResolvedLine[] = [];
    const fixed =
      j.billing === 'quotation'
        ? await linesOf(
            tx,
            ctx,
            { table: 'service_quotation_lines', parent: 'quotation_id' },
            j.quotation_id!,
          )
        : j.billing === 'contract'
          ? (
              await tx.execute<{ billing: string }>(sql`
              select billing from service_contracts where id = ${j.contract_id}::uuid`)
            )[0]?.billing === 'per_visit'
            ? await linesOf(
                tx,
                ctx,
                { table: 'service_contract_lines', parent: 'contract_id' },
                j.contract_id!,
              )
            : []
          : [];
    for (const l of fixed)
      out.push({
        variantId: l.variantId,
        description: l.description,
        milli: toMilli(l.quantity),
        unitPrice: l.unitPrice,
      });
    if (j.charge_materials) {
      const mats = await tx.execute<{ id: string; variant_id: string; quantity: string }>(sql`
        select id, variant_id, quantity from service_job_materials
        where tenant_id = ${ctx.tenantId}::uuid and job_id = ${jobId}::uuid and billable order by created_at, id`);
      const priced = await resolveLines(
        tx,
        ctx,
        j.branch_id,
        mats.map((m) => ({
          variantId: m.variant_id,
          description: null,
          quantity: Number(m.quantity),
          unitPrice: null,
        })),
      );
      priced.forEach((p, i) => out.push({ ...p, materialId: mats[i]!.id }));
    }
    return out;
  }

  /** A frozen snapshot of the finished work; a trigger tells a linked app customer. */
  private async writeReport(tx: Tx, ctx: TenantCtx, jobId: string): Promise<string> {
    const [r] = await jobRows(tx, ctx, sql`j.id = ${jobId}::uuid`);
    const j = r!;
    const shop = await tx.execute<{ name: string }>(
      sql`select name from tenants where id = ${ctx.tenantId}::uuid`,
    );
    const techs = (await jobTechnicians(tx, ctx, [jobId])).get(jobId) ?? [];
    const readings = await tx.execute<{
      parameter: keyof typeof WATER_PARAMETERS;
      value: string;
      method: ServiceReportSnapshot['readings'][number]['method'];
      evaluation: ServiceReportSnapshot['readings'][number]['evaluation'];
      range_min: string | null;
      range_max: string | null;
    }>(sql`
      select parameter, value, method, evaluation, range_min, range_max from service_job_readings
      where tenant_id = ${ctx.tenantId}::uuid and job_id = ${jobId}::uuid order by parameter`);
    const materials = await tx.execute<MaterialRow>(sql`${MATERIAL_SELECT}
      where m.tenant_id = ${ctx.tenantId}::uuid and m.job_id = ${jobId}::uuid order by m.created_at, m.id`);
    const photos = await tx.execute<{ id: string }>(sql`
      select id from service_job_photos where tenant_id = ${ctx.tenantId}::uuid and job_id = ${jobId}::uuid
      order by created_at, id`);
    const taskLabel = (t: string) =>
      (MAINTENANCE_TASKS as Record<string, string>)[t] ?? (SERVICE_KINDS as Record<string, string>)[t] ?? t;
    const snapshot: ServiceReportSnapshot = {
      shop: shop[0]!.name,
      customer: j.customer_name,
      address: j.address_text || null,
      aquarium: j.aquarium_name,
      job: { number: j.number, kind: j.kind, title: j.title },
      technicians: techs.map((t) => t.name),
      startedAt: iso(j.started_at!),
      completedAt: iso(j.completed_at!),
      summary: j.summary,
      tasks: j.tasks.map(taskLabel),
      readings: readings.map((x) => ({
        parameter: x.parameter,
        name: WATER_PARAMETERS[x.parameter].name,
        unit: WATER_PARAMETERS[x.parameter].unit,
        value: Number(x.value),
        method: x.method,
        evaluation: x.evaluation,
        range: x.range_min === null ? null : { min: Number(x.range_min), max: Number(x.range_max) },
      })),
      materials: materials.map(materialOf).map((m, i) => ({
        name: m.name,
        quantity: m.quantity,
        unit: materials[i]!.stock_unit,
      })),
      photoIds: photos.map((p) => p.id),
    };
    const number = await nextNumber(tx, 'service_report', 'SR');
    const rows = await tx.execute<{ id: string }>(sql`
      insert into service_reports (tenant_id, number, job_id, report)
      values (${ctx.tenantId}::uuid, ${number}, ${jobId}::uuid, ${JSON.stringify(snapshot)}::jsonb)
      returning id`);
    return rows[0]!.id;
  }

  // Sync issues ------------------------------------------------------------------------------------

  listIssues(req: AppRequest, q: z.infer<typeof syncIssueQuery>) {
    return this.scope.run(
      req,
      SERVICES_READ,
      async (tx, ctx) => {
        const cursor = cursorId(q.cursor);
        const rows = await this.issueRows(
          tx,
          ctx,
          sql`(${q.status ?? null}::text is null or i.status = ${q.status ?? null})
            and (${cursor}::uuid is null or i.id < ${cursor}::uuid)
          order by i.id desc limit ${q.limit + 1}`,
        );
        const items = rows.slice(0, q.limit);
        return { items, nextCursor: rows.length > q.limit ? items[items.length - 1]!.id : null };
      },
      SERVICES,
    );
  }

  private async issueRows(tx: Tx, ctx: TenantCtx, where: ReturnType<typeof sql>): Promise<SyncIssue[]> {
    const rows = await tx.execute<{
      id: string;
      kind: SyncIssue['kind'];
      status: SyncIssue['status'];
      job_id: string;
      job_number: string;
      technician: string;
      reason: string | null;
      material_id: string | null;
      created_at: string;
      resolution: SyncIssue['resolution'];
      resolved_at: string | null;
      resolved_by: string | null;
      note: string | null;
    }>(sql`
      select i.id, i.kind, i.status, i.job_id, j.number as job_number, u.name as technician, i.reason, i.material_id,
             i.created_at, i.resolution, i.resolved_at, rb.name as resolved_by, i.note
      from service_sync_issues i
      join service_jobs j on j.id = i.job_id
      join service_work_records w on w.id = i.work_record_id
      join users u on u.id = w.user_id
      left join users rb on rb.id = i.resolved_by
      where i.tenant_id = ${ctx.tenantId}::uuid and ${where}`);
    const out: SyncIssue[] = [];
    for (const r of rows) {
      const mat = r.material_id
        ? (await tx.execute<MaterialRow>(sql`${MATERIAL_SELECT} where m.id = ${r.material_id}::uuid`)).map(
            materialOf,
          )[0]!
        : null;
      out.push({
        id: r.id,
        kind: r.kind,
        status: r.status,
        job: { id: r.job_id, number: r.job_number },
        technician: r.technician,
        reason: r.reason,
        material: mat,
        createdAt: iso(r.created_at),
        resolution: r.resolution,
        resolvedAt: isoOrNull(r.resolved_at),
        resolvedBy: r.resolved_by,
        note: r.note,
      });
    }
    return out;
  }

  resolveIssue(req: AppRequest, id: string, input: z.infer<typeof resolveSyncIssueRequest>) {
    return this.scope.run(
      req,
      'services.manage',
      async (tx, ctx) => {
        const rows = await tx.execute<{
          kind: SyncIssue['kind'];
          status: string;
          job_id: string;
          work_record_id: string;
          material_id: string | null;
          payload: WorkRecord;
        }>(sql`
          select i.kind, i.status, i.job_id, i.work_record_id, i.material_id, w.payload
          from service_sync_issues i join service_work_records w on w.id = i.work_record_id
          where i.tenant_id = ${ctx.tenantId}::uuid and i.id = ${id}::uuid for update of i`);
        const issue = rows[0];
        if (!issue) throw new AppError('not_found', 'Sync issue not found.');
        if (issue.status !== 'open') throw new AppError('invalid_status', 'This issue is already resolved.');
        const allowed =
          issue.kind === 'job_changed' ? ['apply', 'discard'] : ['post_from_stock', 'write_off'];
        if (!allowed.includes(input.action))
          throw new AppError('validation_failed', `This issue is resolved with ${allowed.join(' or ')}.`);
        let resolution: NonNullable<SyncIssue['resolution']>;
        if (input.action === 'apply') {
          const job = await tx.execute<{ status: string }>(sql`
            select status from service_jobs where tenant_id = ${ctx.tenantId}::uuid and id = ${issue.job_id}::uuid for update`);
          if (job[0]!.status !== 'scheduled' && job[0]!.status !== 'in_progress')
            throw new AppError('invalid_status', 'The job is closed; the record can only be discarded.');
          await this.applyWork(tx, ctx, issue.job_id, issue.payload, issue.work_record_id);
          resolution = 'applied';
        } else if (input.action === 'discard') {
          resolution = 'discarded';
        } else if (input.action === 'post_from_stock') {
          if (input.warehouseId) {
            await checkWarehouse(tx, ctx, input.warehouseId);
            await tx.execute(sql`
              update service_job_materials set warehouse_id = ${input.warehouseId}::uuid
              where tenant_id = ${ctx.tenantId}::uuid and id = ${issue.material_id}::uuid`);
          }
          if (!(await this.postMaterial(tx, ctx, issue.material_id!)))
            throw new AppError('insufficient_stock');
          resolution = 'posted_from_stock';
        } else {
          await tx.execute(sql`
            update service_job_materials set status = 'written_off'
            where tenant_id = ${ctx.tenantId}::uuid and id = ${issue.material_id}::uuid`);
          resolution = 'written_off';
        }
        await tx.execute(sql`
          update service_sync_issues set status = 'resolved', resolution = ${resolution}, note = ${input.note},
            resolved_by = ${ctx.userId}::uuid, resolved_at = now()
          where tenant_id = ${ctx.tenantId}::uuid and id = ${id}::uuid`);
        await serviceAudit(tx, ctx, 'service_sync_issue.resolved', 'service_sync_issue', id, { resolution });
        return (await this.issueRows(tx, ctx, sql`i.id = ${id}::uuid`))[0]!;
      },
      SERVICES,
    );
  }

  /** The finished job's report with short-lived photo links. */
  report(req: AppRequest, id: string) {
    return this.scope.run(
      req,
      SERVICES_READ,
      async (tx, ctx) => {
        const rows = await tx.execute<{
          id: string;
          number: string;
          job_id: string;
          created_at: string;
          report: ServiceReportSnapshot;
        }>(sql`
          select id, number, job_id, created_at, report from service_reports
          where tenant_id = ${ctx.tenantId}::uuid and (id = ${id}::uuid or job_id = ${id}::uuid)`);
        const r = rows[0];
        if (!r) throw new AppError('not_found', 'Service report not found.');
        return {
          id: r.id,
          number: r.number,
          jobId: r.job_id,
          createdAt: iso(r.created_at),
          report: r.report,
          photos: await jobPhotos(tx, ctx, this.storage, r.job_id, r.report.photoIds),
        };
      },
      SERVICES,
    );
  }
}

@Controller()
export class ServiceWorkController {
  constructor(@Inject(ServiceWorkService) private readonly svc: ServiceWorkService) {}

  @Get('technician/jobs')
  pack(
    @Query(new ZodPipe(technicianPackQuery)) q: z.infer<typeof technicianPackQuery>,
    @Req() req: AppRequest,
  ) {
    return this.svc.pack(req, q);
  }

  @Post('technician/sync')
  @HttpCode(200)
  sync(@Body(new ZodPipe(syncWorkRequest)) body: z.infer<typeof syncWorkRequest>, @Req() req: AppRequest) {
    return this.svc.sync(req, body);
  }

  @Get('service-sync-issues')
  listIssues(@Query(new ZodPipe(syncIssueQuery)) q: z.infer<typeof syncIssueQuery>, @Req() req: AppRequest) {
    return this.svc.listIssues(req, q);
  }

  @Post('service-sync-issues/:id/resolve')
  @HttpCode(200)
  resolve(
    @Param('id', new ZodPipe(uuid)) id: string,
    @Body(new ZodPipe(resolveSyncIssueRequest)) body: z.infer<typeof resolveSyncIssueRequest>,
    @Req() req: AppRequest,
  ) {
    return this.svc.resolveIssue(req, id, body);
  }

  /** By report id or job id. */
  @Get('service-reports/:id')
  report(@Param('id', new ZodPipe(uuid)) id: string, @Req() req: AppRequest) {
    return this.svc.report(req, id);
  }
}
