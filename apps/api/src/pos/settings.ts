import { Body, Controller, Get, Inject, Injectable, Put, Req } from '@nestjs/common';
import { type PosSettings, updatePosSettingsRequest } from '@abos/contracts';
import { appendAudit } from '@abos/database';
import { sql } from 'drizzle-orm';
import type { z } from 'zod';
import type { AppRequest } from '../common/request.js';
import { TenantScope } from '../common/tenant-scope.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { loadSettings, POS } from './common.js';

type UpdateSettings = z.infer<typeof updatePosSettingsRequest>;

/** Tax and receipt settings: registered name, TIN, VAT, senior and PWD discount, payment methods. */
@Injectable()
export class PosSettingsService {
  constructor(@Inject(TenantScope) private readonly scope: TenantScope) {}

  get(req: AppRequest): Promise<PosSettings> {
    return this.scope.run(req, null, (tx, ctx) => loadSettings(tx, ctx), POS);
  }

  update(req: AppRequest, input: UpdateSettings): Promise<PosSettings> {
    return this.scope.run(
      req,
      'pos.manage',
      async (tx, ctx) => {
        const methods = sql`array[${sql.join(
          input.paymentMethods.map((m) => sql`${m}`),
          sql`, `,
        )}]::text[]`;
        await tx.execute(sql`
          insert into pos_settings (tenant_id, registered_name, tin, business_address, vat_registered, vat_rate_bp,
            sc_pwd_enabled, sc_pwd_rate_bp, payment_methods, receipt_footer)
          values (${ctx.tenantId}::uuid, ${input.registeredName}, ${input.tin}, ${input.businessAddress},
            ${input.vatRegistered}, ${input.vatRateBp}, ${input.scPwdEnabled}, ${input.scPwdRateBp}, ${methods},
            ${input.receiptFooter})
          on conflict (tenant_id) do update set registered_name = excluded.registered_name, tin = excluded.tin,
            business_address = excluded.business_address, vat_registered = excluded.vat_registered,
            vat_rate_bp = excluded.vat_rate_bp, sc_pwd_enabled = excluded.sc_pwd_enabled,
            sc_pwd_rate_bp = excluded.sc_pwd_rate_bp, payment_methods = excluded.payment_methods,
            receipt_footer = excluded.receipt_footer`);
        await appendAudit(tx, {
          tenantId: ctx.tenantId,
          actorUserId: ctx.userId,
          action: 'pos.settings_updated',
          entityType: 'pos_settings',
          entityId: ctx.tenantId,
          metadata: {
            vatRegistered: input.vatRegistered,
            vatRateBp: input.vatRateBp,
            scPwdEnabled: input.scPwdEnabled,
            paymentMethods: input.paymentMethods,
          },
          ip: ctx.ip,
        });
        return loadSettings(tx, ctx);
      },
      POS,
    );
  }
}

@Controller('pos/settings')
export class PosSettingsController {
  constructor(@Inject(PosSettingsService) private readonly svc: PosSettingsService) {}

  @Get()
  get(@Req() req: AppRequest) {
    return this.svc.get(req);
  }

  @Put()
  update(@Body(new ZodPipe(updatePosSettingsRequest)) body: UpdateSettings, @Req() req: AppRequest) {
    return this.svc.update(req, body);
  }
}
