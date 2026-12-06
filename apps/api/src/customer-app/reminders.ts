import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Inject,
  Injectable,
  Param,
  Patch,
  Post,
  Req,
} from '@nestjs/common';
import {
  createReminderRequest,
  CUSTOMER_LIMITS,
  nextReminderDue,
  reminderDoneRequest,
  type ReminderSchedule,
  type ReminderView,
  updateReminderRequest,
  uuid,
} from '@abos/contracts';
import type { Tx } from '@abos/database';
import { sql } from 'drizzle-orm';
import type { z } from 'zod';
import { AppError } from '../common/errors.js';
import type { AppRequest } from '../common/request.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { recordMaintenanceIn } from './aquariums.js';
import { type CustomerCtx, customerAudit, CustomerScope, iso, isoOrNull, ownAquarium } from './common.js';

/**
 * Feeding, maintenance and water-test reminders (spec §11 C). Times are local to the person's time
 * zone; the worker sends each one when it is due (an in-app notification, and a push when the server
 * has a push provider) and moves it to its next time. Marking a maintenance reminder done records
 * the task on the aquarium.
 */

type ReminderRow = {
  id: string;
  kind: ReminderView['kind'];
  title: string;
  aquarium_id: string | null;
  aquarium_name: string | null;
  task: ReminderView['task'];
  every_days: number;
  times: string[];
  starts_on: string;
  time_zone: string;
  notes: string | null;
  active: boolean;
  next_due_at: string | null;
  last_fired_at: string | null;
  last_done_at: string | null;
  created_at: string;
};

async function remindersOf(tx: Tx, ctx: CustomerCtx, only?: string): Promise<ReminderView[]> {
  const rows = await tx.execute<ReminderRow>(sql`
    select r.id, r.kind, r.title, r.aquarium_id, a.name as aquarium_name, r.task, r.every_days, r.times,
           r.starts_on::text as starts_on, r.time_zone, r.notes, r.active, r.next_due_at, r.last_fired_at,
           r.last_done_at, r.created_at
    from customer_reminders r left join customer_aquariums a on a.id = r.aquarium_id
    where r.owner_user_id = ${ctx.userId}::uuid ${only ? sql`and r.id = ${only}::uuid` : sql``}
    order by r.active desc, r.next_due_at nulls last, r.title, r.id`);
  return rows.map((r) => ({
    id: r.id,
    kind: r.kind,
    title: r.title,
    aquarium: r.aquarium_id ? { id: r.aquarium_id, name: r.aquarium_name! } : null,
    task: r.task,
    schedule: { everyDays: r.every_days, times: r.times, startsOn: r.starts_on, timeZone: r.time_zone },
    notes: r.notes,
    active: r.active,
    nextDueAt: isoOrNull(r.next_due_at),
    lastFiredAt: isoOrNull(r.last_fired_at),
    lastDoneAt: isoOrNull(r.last_done_at),
    createdAt: iso(r.created_at),
  }));
}

const textArray = (list: string[]) =>
  sql`array[${sql.join(
    list.map((t) => sql`${t}`),
    sql`, `,
  )}]::text[]`;

@Injectable()
export class CustomerRemindersService {
  constructor(@Inject(CustomerScope) private readonly scope: CustomerScope) {}

  list(req: AppRequest) {
    return this.scope.run(req, async (tx, ctx) => ({ items: await remindersOf(tx, ctx) }));
  }

  create(req: AppRequest, body: z.infer<typeof createReminderRequest>): Promise<ReminderView> {
    return this.scope.run(req, async (tx, ctx) => {
      if (body.aquariumId) await ownAquarium(tx, ctx, body.aquariumId);
      const count = await tx.execute<{ n: number }>(
        sql`select count(*)::int as n from customer_reminders where owner_user_id = ${ctx.userId}::uuid`,
      );
      if (count[0]!.n >= CUSTOMER_LIMITS.reminders) throw new AppError('customer_limit_reached');
      const s = body.schedule;
      const next = nextReminderDue(s, new Date()).toISOString();
      const [row] = await tx.execute<{ id: string }>(sql`
        insert into customer_reminders (owner_user_id, aquarium_id, kind, title, task, every_days, times, starts_on,
                                        time_zone, notes, next_due_at)
        values (${ctx.userId}::uuid, ${body.aquariumId}::uuid, ${body.kind}, ${body.title}, ${body.task},
                ${s.everyDays}, ${textArray(s.times)}, ${s.startsOn}::date, ${s.timeZone}, ${body.notes},
                ${next}::timestamptz)
        returning id`);
      await customerAudit(tx, ctx, 'customer_reminder.created', 'customer_reminder', row!.id, {
        kind: body.kind,
      });
      return (await remindersOf(tx, ctx, row!.id))[0]!;
    });
  }

  update(req: AppRequest, id: string, body: z.infer<typeof updateReminderRequest>): Promise<ReminderView> {
    return this.scope.run(req, async (tx, ctx) => {
      const current = (await remindersOf(tx, ctx, id))[0];
      if (!current) throw new AppError('not_found');
      const schedule: ReminderSchedule = body.schedule ?? current.schedule;
      const active = body.active ?? current.active;
      const next = active ? nextReminderDue(schedule, new Date()).toISOString() : null;
      await tx.execute(sql`
        update customer_reminders set
          title = ${body.title ?? current.title},
          notes = ${body.notes === undefined ? current.notes : body.notes},
          every_days = ${schedule.everyDays}, times = ${textArray(schedule.times)},
          starts_on = ${schedule.startsOn}::date, time_zone = ${schedule.timeZone},
          active = ${active}, next_due_at = ${next}::timestamptz
        where id = ${id}::uuid and owner_user_id = ${ctx.userId}::uuid`);
      await customerAudit(tx, ctx, 'customer_reminder.updated', 'customer_reminder', id, {
        fields: Object.keys(body),
      });
      return (await remindersOf(tx, ctx, id))[0]!;
    });
  }

  remove(req: AppRequest, id: string): Promise<void> {
    return this.scope.run(req, async (tx, ctx) => {
      const done = await tx.execute(sql`
        delete from customer_reminders where id = ${id}::uuid and owner_user_id = ${ctx.userId}::uuid returning id`);
      if (!done[0]) throw new AppError('not_found');
      await customerAudit(tx, ctx, 'customer_reminder.deleted', 'customer_reminder', id);
    });
  }

  /** Done: a maintenance reminder records its task on the aquarium now. */
  done(req: AppRequest, id: string, body: z.infer<typeof reminderDoneRequest>): Promise<ReminderView> {
    return this.scope.run(req, async (tx, ctx) => {
      const r = (await remindersOf(tx, ctx, id))[0];
      if (!r) throw new AppError('not_found');
      const at = new Date().toISOString();
      if (r.kind === 'maintenance' && r.aquarium && r.task)
        await recordMaintenanceIn(tx, ctx, r.aquarium.id, r.task, at, body.notes, r.id);
      await tx.execute(sql`
        update customer_reminders set last_done_at = ${at}::timestamptz
        where id = ${id}::uuid and owner_user_id = ${ctx.userId}::uuid`);
      await customerAudit(tx, ctx, 'customer_reminder.done', 'customer_reminder', id);
      return (await remindersOf(tx, ctx, id))[0]!;
    });
  }
}

@Controller('me/reminders')
export class CustomerRemindersController {
  constructor(@Inject(CustomerRemindersService) private readonly svc: CustomerRemindersService) {}

  @Get()
  list(@Req() req: AppRequest) {
    return this.svc.list(req);
  }

  @Post()
  create(
    @Body(new ZodPipe(createReminderRequest)) body: z.infer<typeof createReminderRequest>,
    @Req() req: AppRequest,
  ) {
    return this.svc.create(req, body);
  }

  @Patch(':id')
  update(
    @Param('id', new ZodPipe(uuid)) id: string,
    @Body(new ZodPipe(updateReminderRequest)) body: z.infer<typeof updateReminderRequest>,
    @Req() req: AppRequest,
  ) {
    return this.svc.update(req, id, body);
  }

  @Delete(':id')
  @HttpCode(204)
  async remove(@Param('id', new ZodPipe(uuid)) id: string, @Req() req: AppRequest) {
    await this.svc.remove(req, id);
  }

  @Post(':id/done')
  @HttpCode(200)
  done(
    @Param('id', new ZodPipe(uuid)) id: string,
    @Body(new ZodPipe(reminderDoneRequest)) body: z.infer<typeof reminderDoneRequest>,
    @Req() req: AppRequest,
  ) {
    return this.svc.done(req, id, body);
  }
}
