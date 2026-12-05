import { Body, Controller, Get, Inject, Injectable, Patch, Req } from '@nestjs/common';
import {
  type LivestockSettings,
  SPECIES_GROUPS,
  type SpeciesGroup,
  updateLivestockSettingsRequest,
} from '@abos/contracts';
import { appendAudit, type Tx } from '@abos/database';
import { sql } from 'drizzle-orm';
import type { z } from 'zod';
import { AppError } from '../common/errors.js';
import type { AppRequest } from '../common/request.js';
import { type TenantCtx, TenantScope } from '../common/tenant-scope.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { LIVESTOCK, LivestockLedger } from './common.js';

/**
 * The mortality policy (D-5, an accounting choice: accounts.manage) and the quarantine policy per
 * species group (livestock.manage). New businesses expense mortality and quarantine every group for
 * 14 days until they change it.
 */
@Injectable()
export class LivestockSettingsService {
  constructor(
    @Inject(TenantScope) private readonly scope: TenantScope,
    @Inject(LivestockLedger) private readonly ledger: LivestockLedger,
  ) {}

  get(req: AppRequest): Promise<LivestockSettings> {
    return this.scope.run(
      req,
      ['livestock.read', 'livestock.manage', 'accounts.manage'],
      (tx, ctx) => this.load(tx, ctx),
      LIVESTOCK,
    );
  }

  update(req: AppRequest, input: z.infer<typeof updateLivestockSettingsRequest>): Promise<LivestockSettings> {
    return this.scope.run(
      req,
      ['livestock.manage', 'accounts.manage'],
      async (tx, ctx) => {
        const perms = await this.scope.permissions(tx);
        if (input.mortalityPolicy !== undefined && !perms.has('accounts.manage'))
          throw new AppError('forbidden', 'Changing the mortality policy needs accounts.manage.');
        if (
          (input.defaultQuarantineDays !== undefined ||
            input.groups !== undefined ||
            input.bredQuarantine !== undefined) &&
          !perms.has('livestock.manage')
        )
          throw new AppError('forbidden', 'Changing the quarantine policy needs livestock.manage.');
        const before = await this.load(tx, ctx);
        if (
          input.mortalityPolicy !== undefined ||
          input.defaultQuarantineDays !== undefined ||
          input.bredQuarantine !== undefined
        ) {
          const policy = input.mortalityPolicy ?? before.mortalityPolicy;
          const days = input.defaultQuarantineDays ?? before.defaultQuarantineDays;
          const bred = input.bredQuarantine ?? before.bredQuarantine;
          await tx.execute(sql`
            insert into livestock_settings (tenant_id, mortality_policy, default_quarantine_days, bred_quarantine)
            values (${ctx.tenantId}::uuid, ${policy}, ${days}, ${bred})
            on conflict (tenant_id) do update
              set mortality_policy = excluded.mortality_policy,
                  default_quarantine_days = excluded.default_quarantine_days,
                  bred_quarantine = excluded.bred_quarantine`);
        }
        const seen = new Set<SpeciesGroup>();
        for (const g of input.groups ?? []) {
          if (seen.has(g.group)) throw new AppError('validation_failed', `Listed twice: ${g.group}.`);
          seen.add(g.group);
          await tx.execute(sql`
            insert into quarantine_policies (tenant_id, species_group, quarantine_days, waived)
            values (${ctx.tenantId}::uuid, ${g.group}, ${g.quarantineDays}, ${g.waived})
            on conflict (tenant_id, species_group) do update
              set quarantine_days = excluded.quarantine_days, waived = excluded.waived`);
        }
        await appendAudit(tx, {
          tenantId: ctx.tenantId,
          actorUserId: ctx.userId,
          action: 'livestock_settings.updated',
          entityType: 'livestock_settings',
          entityId: ctx.tenantId,
          metadata: {
            fields: Object.keys(input),
            ...(input.mortalityPolicy !== undefined && {
              mortalityPolicy: { from: before.mortalityPolicy, to: input.mortalityPolicy },
            }),
            groups: [...seen],
          },
          ip: ctx.ip,
        });
        return this.load(tx, ctx);
      },
      LIVESTOCK,
    );
  }

  private async load(tx: Tx, ctx: TenantCtx): Promise<LivestockSettings> {
    const s = await this.ledger.settings(tx, ctx);
    const bred = await tx.execute<{ q: boolean }>(
      sql`select bred_quarantine as q from livestock_settings where tenant_id = ${ctx.tenantId}::uuid`,
    );
    const rows = await tx.execute<{
      species_group: SpeciesGroup;
      quarantine_days: number | null;
      waived: boolean;
    }>(
      sql`select species_group, quarantine_days, waived from quarantine_policies where tenant_id = ${ctx.tenantId}::uuid`,
    );
    const byGroup = new Map(rows.map((r) => [r.species_group, r]));
    return {
      mortalityPolicy: s.mortalityPolicy,
      defaultQuarantineDays: s.defaultQuarantineDays,
      bredQuarantine: bred[0]?.q ?? false,
      groups: (Object.keys(SPECIES_GROUPS) as SpeciesGroup[]).map((group) => {
        const r = byGroup.get(group);
        const quarantineDays = r?.quarantine_days ?? null;
        return {
          group,
          label: SPECIES_GROUPS[group],
          quarantineDays,
          waived: r?.waived ?? false,
          effectiveDays: quarantineDays ?? s.defaultQuarantineDays,
        };
      }),
    };
  }
}

@Controller('livestock/settings')
export class LivestockSettingsController {
  constructor(@Inject(LivestockSettingsService) private readonly svc: LivestockSettingsService) {}

  @Get()
  get(@Req() req: AppRequest) {
    return this.svc.get(req);
  }

  @Patch()
  update(
    @Body(new ZodPipe(updateLivestockSettingsRequest)) body: z.infer<typeof updateLivestockSettingsRequest>,
    @Req() req: AppRequest,
  ) {
    return this.svc.update(req, body);
  }
}
