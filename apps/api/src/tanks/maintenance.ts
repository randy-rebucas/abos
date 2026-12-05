import { Body, Controller, Get, Inject, Injectable, Param, Patch, Post, Query, Req } from '@nestjs/common';
import {
  createMaintenanceScheduleRequest,
  MAINTENANCE_TASKS,
  type MaintenanceLog,
  maintenanceDueQuery,
  maintenanceLogQuery,
  type MaintenanceSchedule,
  recordMaintenanceRequest,
  updateMaintenanceScheduleRequest,
  uuid,
  voidRequest,
} from '@abos/contracts';
import { appendAudit, emitEvent, type Tx } from '@abos/database';
import { sql } from 'drizzle-orm';
import type { z } from 'zod';
import { AppError } from '../common/errors.js';
import type { AppRequest } from '../common/request.js';
import { type TenantCtx, TenantScope } from '../common/tenant-scope.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { addDays, idCursor, iso, localDate, pastMoment, TANK_READ, TANKS, tankRef } from './common.js';
import { insertWaterTest } from './water.js';

/**
 * Tank maintenance (spec §3.4 cleaning schedules and maintenance history; Milestone 7a). A schedule
 * repeats a task every N days; recording the work moves its next due date to the day the work was
 * done plus the interval. Work entered by mistake is voided, and the schedule goes back to the due
 * date it had before, unless later work has moved it since.
 */
@Injectable()
export class MaintenanceService {
  constructor(@Inject(TenantScope) private readonly scope: TenantScope) {}

  schedules(req: AppRequest, tankId: string) {
    return this.scope.run(
      req,
      TANK_READ,
      async (tx, ctx) => {
        await tankRef(tx, ctx, tankId);
        return { items: await loadSchedules(tx, ctx, sql`and s.tank_id = ${tankId}::uuid`) };
      },
      TANKS,
    );
  }

  createSchedule(
    req: AppRequest,
    tankId: string,
    input: z.infer<typeof createMaintenanceScheduleRequest>,
  ): Promise<MaintenanceSchedule> {
    return this.scope.run(
      req,
      'tanks.manage',
      async (tx, ctx) => {
        const tank = await tankRef(tx, ctx, tankId);
        if (tank.status !== 'active') throw new AppError('validation_failed', 'That tank is retired.');
        const today = await localDate(tx, ctx, tank.warehouseId);
        const rows = await tx.execute<{ id: string }>(sql`
          insert into tank_maintenance_schedules (tenant_id, tank_id, task, title, interval_days, next_due_on, notes,
                                                  created_by)
          values (${ctx.tenantId}::uuid, ${tankId}::uuid, ${input.task}, ${input.title ?? MAINTENANCE_TASKS[input.task]},
                  ${input.intervalDays}, ${input.nextDueOn ?? today}::date, ${input.notes}, ${ctx.userId}::uuid)
          returning id`);
        const id = rows[0]!.id;
        await appendAudit(tx, {
          tenantId: ctx.tenantId,
          actorUserId: ctx.userId,
          action: 'maintenance_schedule.created',
          entityType: 'maintenance_schedule',
          entityId: id,
          metadata: { tankId, task: input.task, intervalDays: input.intervalDays },
          ip: ctx.ip,
        });
        return this.schedule(tx, ctx, id);
      },
      TANKS,
    );
  }

  updateSchedule(
    req: AppRequest,
    id: string,
    input: z.infer<typeof updateMaintenanceScheduleRequest>,
  ): Promise<MaintenanceSchedule> {
    return this.scope.run(
      req,
      'tanks.manage',
      async (tx, ctx) => {
        await this.schedule(tx, ctx, id);
        const cols = {
          title: 'title',
          intervalDays: 'interval_days',
          nextDueOn: 'next_due_on',
          active: 'active',
          notes: 'notes',
        } as const;
        const sets = (Object.keys(input) as (keyof typeof input)[])
          .filter((k) => input[k] !== undefined)
          .map((k) => sql`${sql.identifier(cols[k])} = ${input[k]}`);
        if (sets.length > 0)
          await tx.execute(sql`
            update tank_maintenance_schedules set ${sql.join(sets, sql`, `)}
            where tenant_id = ${ctx.tenantId}::uuid and id = ${id}::uuid`);
        await appendAudit(tx, {
          tenantId: ctx.tenantId,
          actorUserId: ctx.userId,
          action: 'maintenance_schedule.updated',
          entityType: 'maintenance_schedule',
          entityId: id,
          metadata: { fields: Object.keys(input) },
          ip: ctx.ip,
        });
        return this.schedule(tx, ctx, id);
      },
      TANKS,
    );
  }

  /** Active schedules of active tanks due within the given days (overdue ones included). */
  due(req: AppRequest, q: z.infer<typeof maintenanceDueQuery>) {
    return this.scope.run(
      req,
      TANK_READ,
      async (tx, ctx) => ({
        items: await loadSchedules(
          tx,
          ctx,
          sql`and s.active and t.status = 'active'
            ${q.warehouseId ? sql`and t.warehouse_id = ${q.warehouseId}::uuid` : sql``}
            and s.next_due_on <= (now() at time zone coalesce(br.timezone, tn.timezone))::date + ${q.withinDays}::int`,
        ),
      }),
      TANKS,
    );
  }

  record(
    req: AppRequest,
    tankId: string,
    input: z.infer<typeof recordMaintenanceRequest>,
  ): Promise<MaintenanceLog> {
    return this.scope.run(
      req,
      'tanks.maintain',
      async (tx, ctx) => {
        const tank = await tankRef(tx, ctx, tankId);
        if (tank.status !== 'active') throw new AppError('validation_failed', 'That tank is retired.');
        const performedAt = pastMoment(input.performedAt);
        const performedOn = await localDate(tx, ctx, tank.warehouseId, performedAt);

        let prevDue: string | null = null;
        let prevDone: string | null = null;
        if (input.scheduleId) {
          const s = (
            await tx.execute<{
              tank_id: string;
              task: string;
              active: boolean;
              interval_days: number;
              next_due_on: string;
              last_done_on: string | null;
            }>(sql`
              select tank_id, task, active, interval_days, next_due_on::text, last_done_on::text
              from tank_maintenance_schedules
              where tenant_id = ${ctx.tenantId}::uuid and id = ${input.scheduleId}::uuid for update`)
          )[0];
          if (!s || s.tank_id !== tankId)
            throw new AppError('not_found', 'Schedule not found for this tank.');
          if (!s.active) throw new AppError('invalid_status', 'That schedule is paused.');
          if (s.task !== input.task)
            throw new AppError('validation_failed', 'The task does not match the schedule.');
          // Work older than the last recorded work does not move the schedule.
          if (s.last_done_on === null || performedOn >= s.last_done_on) {
            prevDue = s.next_due_on;
            prevDone = s.last_done_on;
            await tx.execute(sql`
              update tank_maintenance_schedules
              set next_due_on = ${addDays(performedOn, s.interval_days)}::date, last_done_on = ${performedOn}::date
              where tenant_id = ${ctx.tenantId}::uuid and id = ${input.scheduleId}::uuid`);
          }
        }

        const rows = await tx.execute<{ id: string }>(sql`
          insert into tank_maintenance_logs (tenant_id, tank_id, schedule_id, task, performed_at, water_change_percent,
                                             notes, performed_by, previous_due_on, previous_done_on)
          values (${ctx.tenantId}::uuid, ${tankId}::uuid, ${input.scheduleId ?? null}::uuid, ${input.task},
                  ${performedAt}::timestamptz, ${input.waterChangePercent ?? null}, ${input.notes}, ${ctx.userId}::uuid,
                  ${prevDue}::date, ${prevDone}::date)
          returning id`);
        const id = rows[0]!.id;
        if (input.waterTest)
          await insertWaterTest(
            tx,
            ctx,
            tank,
            {
              measuredAt: performedAt,
              method: input.waterTest.method,
              values: input.waterTest.values,
              notes: null,
            },
            id,
          );
        await appendAudit(tx, {
          tenantId: ctx.tenantId,
          actorUserId: ctx.userId,
          action: 'tank_maintenance.recorded',
          entityType: 'tank_maintenance',
          entityId: id,
          metadata: { tankId, task: input.task, scheduleId: input.scheduleId ?? null, performedOn },
          ip: ctx.ip,
        });
        await emitEvent(tx, ctx.tenantId, 'tank.maintenance_recorded', {
          logId: id,
          tankId,
          task: input.task,
          scheduleId: input.scheduleId ?? null,
        });
        return this.log(tx, ctx, id);
      },
      TANKS,
    );
  }

  logs(req: AppRequest, tankId: string, q: z.infer<typeof maintenanceLogQuery>) {
    const cursor = idCursor(q.cursor);
    return this.scope.run(
      req,
      TANK_READ,
      async (tx, ctx) => {
        await tankRef(tx, ctx, tankId);
        const items = await loadLogs(
          tx,
          ctx,
          sql`and m.tank_id = ${tankId}::uuid
            ${q.includeVoided ? sql`` : sql`and m.voided_at is null`}
            ${q.task ? sql`and m.task = ${q.task}` : sql``}
            ${cursor ? sql`and (m.performed_at, m.id) < (select c.performed_at, c.id from tank_maintenance_logs c where c.id = ${cursor}::uuid)` : sql``}`,
          q.limit + 1,
        );
        const page = items.slice(0, q.limit);
        return { items: page, nextCursor: items.length > q.limit ? (page.at(-1)?.id ?? null) : null };
      },
      TANKS,
    );
  }

  void(req: AppRequest, id: string, input: z.infer<typeof voidRequest>): Promise<MaintenanceLog> {
    return this.scope.run(
      req,
      'tanks.maintain',
      async (tx, ctx) => {
        const cur = (
          await tx.execute<{
            schedule_id: string | null;
            voided_at: string | null;
            previous_due_on: string | null;
            previous_done_on: string | null;
            tank_id: string;
          }>(sql`
            select schedule_id, voided_at, previous_due_on::text, previous_done_on::text, tank_id
            from tank_maintenance_logs where tenant_id = ${ctx.tenantId}::uuid and id = ${id}::uuid`)
        )[0];
        if (!cur) throw new AppError('not_found');
        if (cur.voided_at) throw new AppError('invalid_status', 'This entry is already voided.');
        await tx.execute(sql`
          update tank_maintenance_logs set voided_at = now(), voided_by = ${ctx.userId}::uuid, void_reason = ${input.reason}
          where tenant_id = ${ctx.tenantId}::uuid and id = ${id}::uuid`);
        await tx.execute(sql`
          update water_tests set voided_at = now(), voided_by = ${ctx.userId}::uuid, void_reason = ${input.reason}
          where tenant_id = ${ctx.tenantId}::uuid and maintenance_id = ${id}::uuid and voided_at is null`);
        // Put the schedule back, unless later work moved it after this entry.
        if (cur.schedule_id && cur.previous_due_on !== null) {
          const later = await tx.execute(sql`
            select 1 from tank_maintenance_logs
            where tenant_id = ${ctx.tenantId}::uuid and schedule_id = ${cur.schedule_id}::uuid and id > ${id}::uuid
              and voided_at is null and previous_due_on is not null`);
          if (later.length === 0)
            await tx.execute(sql`
              update tank_maintenance_schedules
              set next_due_on = ${cur.previous_due_on}::date, last_done_on = ${cur.previous_done_on}::date
              where tenant_id = ${ctx.tenantId}::uuid and id = ${cur.schedule_id}::uuid`);
        }
        await appendAudit(tx, {
          tenantId: ctx.tenantId,
          actorUserId: ctx.userId,
          action: 'tank_maintenance.voided',
          entityType: 'tank_maintenance',
          entityId: id,
          metadata: { tankId: cur.tank_id, reason: input.reason },
          ip: ctx.ip,
        });
        return this.log(tx, ctx, id);
      },
      TANKS,
    );
  }

  private async schedule(tx: Tx, ctx: TenantCtx, id: string): Promise<MaintenanceSchedule> {
    const s = (await loadSchedules(tx, ctx, sql`and s.id = ${id}::uuid`))[0];
    if (!s) throw new AppError('not_found');
    return s;
  }

  private async log(tx: Tx, ctx: TenantCtx, id: string): Promise<MaintenanceLog> {
    const l = (await loadLogs(tx, ctx, sql`and m.id = ${id}::uuid`))[0];
    if (!l) throw new AppError('not_found');
    return l;
  }
}

async function loadSchedules(
  tx: Tx,
  ctx: Pick<TenantCtx, 'tenantId'>,
  where: ReturnType<typeof sql>,
): Promise<MaintenanceSchedule[]> {
  const rows = await tx.execute<{
    id: string;
    tank_id: string;
    tank_code: string;
    tank_name: string;
    warehouse_id: string;
    task: MaintenanceSchedule['task'];
    title: string;
    interval_days: number;
    next_due_on: string;
    last_done_on: string | null;
    active: boolean;
    notes: string | null;
    created_at: string;
    today: string;
  }>(sql`
    select s.id, s.tank_id, t.code as tank_code, t.name as tank_name, t.warehouse_id, s.task, s.title, s.interval_days,
           s.next_due_on::text, s.last_done_on::text, s.active, s.notes, s.created_at,
           (now() at time zone coalesce(br.timezone, tn.timezone))::date::text as today
    from tank_maintenance_schedules s
    join tanks t on t.id = s.tank_id
    join warehouses w on w.id = t.warehouse_id
    left join branches br on br.id = w.branch_id
    join tenants tn on tn.id = s.tenant_id
    where s.tenant_id = ${ctx.tenantId}::uuid ${where}
    order by s.next_due_on, t.code, s.id`);
  return rows.map((r) => ({
    id: r.id,
    tankId: r.tank_id,
    tankCode: r.tank_code,
    tankName: r.tank_name,
    warehouseId: r.warehouse_id,
    task: r.task,
    title: r.title,
    intervalDays: r.interval_days,
    nextDueOn: r.next_due_on,
    lastDoneOn: r.last_done_on,
    active: r.active,
    notes: r.notes,
    dueState: r.next_due_on < r.today ? 'overdue' : r.next_due_on === r.today ? 'due' : 'upcoming',
    createdAt: iso(r.created_at),
  }));
}

async function loadLogs(
  tx: Tx,
  ctx: Pick<TenantCtx, 'tenantId'>,
  where: ReturnType<typeof sql>,
  limit = 100,
): Promise<MaintenanceLog[]> {
  const rows = await tx.execute<{
    id: string;
    tank_id: string;
    tank_code: string;
    schedule_id: string | null;
    task: MaintenanceLog['task'];
    performed_at: string;
    water_change_percent: number | null;
    notes: string | null;
    performed_by_name: string | null;
    water_test_id: string | null;
    voided_at: string | null;
    void_reason: string | null;
    created_at: string;
  }>(sql`
    select m.id, m.tank_id, t.code as tank_code, m.schedule_id, m.task, m.performed_at, m.water_change_percent,
           m.notes, u.name as performed_by_name, m.voided_at, m.void_reason, m.created_at,
           (select w.id from water_tests w where w.maintenance_id = m.id limit 1) as water_test_id
    from tank_maintenance_logs m
    join tanks t on t.id = m.tank_id
    left join users u on u.id = m.performed_by
    where m.tenant_id = ${ctx.tenantId}::uuid ${where}
    order by m.performed_at desc, m.id desc
    limit ${limit}`);
  return rows.map((r) => ({
    id: r.id,
    tankId: r.tank_id,
    tankCode: r.tank_code,
    scheduleId: r.schedule_id,
    task: r.task,
    performedAt: iso(r.performed_at),
    waterChangePercent: r.water_change_percent,
    notes: r.notes,
    performedByName: r.performed_by_name,
    waterTestId: r.water_test_id,
    voidedAt: r.voided_at ? iso(r.voided_at) : null,
    voidReason: r.void_reason,
    createdAt: iso(r.created_at),
  }));
}

@Controller()
export class MaintenanceController {
  constructor(@Inject(MaintenanceService) private readonly svc: MaintenanceService) {}

  @Get('tanks/:id/maintenance-schedules')
  schedules(@Param('id', new ZodPipe(uuid)) id: string, @Req() req: AppRequest) {
    return this.svc.schedules(req, id);
  }

  @Post('tanks/:id/maintenance-schedules')
  createSchedule(
    @Param('id', new ZodPipe(uuid)) id: string,
    @Body(new ZodPipe(createMaintenanceScheduleRequest))
    body: z.infer<typeof createMaintenanceScheduleRequest>,
    @Req() req: AppRequest,
  ) {
    return this.svc.createSchedule(req, id, body);
  }

  @Get('maintenance-schedules/due')
  due(
    @Query(new ZodPipe(maintenanceDueQuery)) q: z.infer<typeof maintenanceDueQuery>,
    @Req() req: AppRequest,
  ) {
    return this.svc.due(req, q);
  }

  @Patch('maintenance-schedules/:id')
  updateSchedule(
    @Param('id', new ZodPipe(uuid)) id: string,
    @Body(new ZodPipe(updateMaintenanceScheduleRequest))
    body: z.infer<typeof updateMaintenanceScheduleRequest>,
    @Req() req: AppRequest,
  ) {
    return this.svc.updateSchedule(req, id, body);
  }

  @Post('tanks/:id/maintenance')
  record(
    @Param('id', new ZodPipe(uuid)) id: string,
    @Body(new ZodPipe(recordMaintenanceRequest)) body: z.infer<typeof recordMaintenanceRequest>,
    @Req() req: AppRequest,
  ) {
    return this.svc.record(req, id, body);
  }

  @Get('tanks/:id/maintenance')
  logs(
    @Param('id', new ZodPipe(uuid)) id: string,
    @Query(new ZodPipe(maintenanceLogQuery)) q: z.infer<typeof maintenanceLogQuery>,
    @Req() req: AppRequest,
  ) {
    return this.svc.logs(req, id, q);
  }

  @Post('tank-maintenance/:id/void')
  void(
    @Param('id', new ZodPipe(uuid)) id: string,
    @Body(new ZodPipe(voidRequest)) body: z.infer<typeof voidRequest>,
    @Req() req: AppRequest,
  ) {
    return this.svc.void(req, id, body);
  }
}
