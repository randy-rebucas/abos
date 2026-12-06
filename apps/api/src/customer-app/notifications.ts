import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Inject,
  Injectable,
  Param,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import {
  cursorQuery,
  markNotificationsRequest,
  type NotificationView,
  registerPushDeviceRequest,
  uuid,
} from '@abos/contracts';
import { sql } from 'drizzle-orm';
import type { z } from 'zod';
import type { AppConfig } from '../config.js';
import { AppError } from '../common/errors.js';
import type { AppRequest } from '../common/request.js';
import { CONFIG } from '../common/tokens.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { customerAudit, CustomerScope, idCursor, iso, isoOrNull } from './common.js';

/**
 * The person's notifications (reminders, shop link notices), kept 90 days, and the devices that get
 * them as push notifications. Without a push provider (PUSH_PROVIDER unset) devices are still
 * registered and notifications still reach the in-app list; the app is told push is off.
 */
@Injectable()
export class CustomerNotificationsService {
  constructor(
    @Inject(CustomerScope) private readonly scope: CustomerScope,
    @Inject(CONFIG) private readonly config: AppConfig,
  ) {}

  list(req: AppRequest, q: z.infer<typeof cursorQuery>) {
    return this.scope.run(req, async (tx, ctx) => {
      const cursor = idCursor(q.cursor);
      const rows = await tx.execute<{
        id: string;
        kind: NotificationView['kind'];
        title: string;
        body: string;
        data: Record<string, string>;
        created_at: string;
        read_at: string | null;
      }>(sql`
        select id, kind, title, body, data, created_at, read_at from user_notifications
        where user_id = ${ctx.userId}::uuid ${cursor ? sql`and id < ${cursor}::uuid` : sql``}
        order by id desc limit ${q.limit + 1}`);
      const unread = await tx.execute<{ n: number }>(sql`
        select count(*)::int as n from user_notifications where user_id = ${ctx.userId}::uuid and read_at is null`);
      const page = rows.slice(0, q.limit);
      return {
        items: page.map((r) => ({
          id: r.id,
          kind: r.kind,
          title: r.title,
          body: r.body,
          data: r.data,
          createdAt: iso(r.created_at),
          readAt: isoOrNull(r.read_at),
        })),
        unread: unread[0]!.n,
        nextCursor: rows.length > q.limit ? (page.at(-1)?.id ?? null) : null,
      };
    });
  }

  markRead(req: AppRequest, body: z.infer<typeof markNotificationsRequest>): Promise<void> {
    return this.scope.run(req, async (tx, ctx) => {
      await tx.execute(sql`
        update user_notifications set read_at = now()
        where user_id = ${ctx.userId}::uuid and read_at is null
          ${
            'ids' in body
              ? sql`and id in (${sql.join(
                  body.ids.map((i) => sql`${i}::uuid`),
                  sql`, `,
                )})`
              : sql``
          }`);
    });
  }

  register(req: AppRequest, body: z.infer<typeof registerPushDeviceRequest>) {
    return this.scope.run(req, async (tx, ctx) => {
      const rows = await tx.execute<{ id: string }>(
        sql`select app_push_device_register(${body.token}, ${body.platform}, ${body.deviceName}) as id`,
      );
      await customerAudit(tx, ctx, 'customer_app.push_device_registered', 'push_device', rows[0]!.id, {
        platform: body.platform,
      });
      return { id: rows[0]!.id, pushConfigured: this.config.PUSH_PROVIDER !== undefined };
    });
  }

  unregister(req: AppRequest, id: string): Promise<void> {
    return this.scope.run(req, async (tx, ctx) => {
      const done = await tx.execute(sql`
        delete from push_devices where id = ${id}::uuid and user_id = ${ctx.userId}::uuid returning id`);
      if (!done[0]) throw new AppError('not_found');
      await customerAudit(tx, ctx, 'customer_app.push_device_removed', 'push_device', id);
    });
  }
}

@Controller('me')
export class CustomerNotificationsController {
  constructor(@Inject(CustomerNotificationsService) private readonly svc: CustomerNotificationsService) {}

  @Get('notifications')
  list(@Query(new ZodPipe(cursorQuery)) q: z.infer<typeof cursorQuery>, @Req() req: AppRequest) {
    return this.svc.list(req, q);
  }

  @Post('notifications/read')
  @HttpCode(204)
  async markRead(
    @Body(new ZodPipe(markNotificationsRequest)) body: z.infer<typeof markNotificationsRequest>,
    @Req() req: AppRequest,
  ) {
    await this.svc.markRead(req, body);
  }

  @Post('push-devices')
  register(
    @Body(new ZodPipe(registerPushDeviceRequest)) body: z.infer<typeof registerPushDeviceRequest>,
    @Req() req: AppRequest,
  ) {
    return this.svc.register(req, body);
  }

  @Delete('push-devices/:id')
  @HttpCode(204)
  async unregister(@Param('id', new ZodPipe(uuid)) id: string, @Req() req: AppRequest) {
    await this.svc.unregister(req, id);
  }
}
