import { Body, Controller, Get, Inject, Injectable, Param, Patch, Post, Req } from '@nestjs/common';
import { createTerminalRequest, type Terminal, updateTerminalRequest, uuid } from '@abos/contracts';
import { appendAudit, type Tx } from '@abos/database';
import { sql } from 'drizzle-orm';
import type { z } from 'zod';
import { AppError } from '../common/errors.js';
import type { AppRequest } from '../common/request.js';
import { type TenantCtx, TenantScope } from '../common/tenant-scope.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { iso, POS } from './common.js';
import { cancelUnused } from './blocks.js';

type CreateTerminal = z.infer<typeof createTerminalRequest>;
type UpdateTerminal = z.infer<typeof updateTerminalRequest>;

/**
 * POS terminals (BIR machines). Each sells from one warehouse of its branch and carries the
 * machine identification number, serial number and permit to use printed on its invoices.
 */
@Injectable()
export class TerminalsService {
  constructor(@Inject(TenantScope) private readonly scope: TenantScope) {}

  list(req: AppRequest): Promise<{ items: Terminal[] }> {
    return this.scope.run(
      req,
      null,
      async (tx, ctx) => {
        const rows = await tx.execute<Row>(sql`${select}
          where t.tenant_id = ${ctx.tenantId}::uuid and app_pos_visible(t.branch_id)
          order by t.status, t.code`);
        return { items: rows.map(toTerminal) };
      },
      POS,
    );
  }

  get(req: AppRequest, id: string): Promise<Terminal> {
    return this.scope.run(req, null, (tx, ctx) => this.load(tx, ctx, id), POS);
  }

  create(req: AppRequest, input: CreateTerminal): Promise<Terminal> {
    return this.scope.run(
      req,
      'pos.manage',
      async (tx, ctx) => {
        await this.checkWarehouse(tx, ctx, input.branchId, input.warehouseId);
        const rows = await tx.execute<{ id: string }>(sql`
          insert into pos_terminals (tenant_id, branch_id, warehouse_id, code, name, machine_id, serial_number,
            ptu_number, ptu_date, offline_enabled)
          values (${ctx.tenantId}::uuid, ${input.branchId}::uuid, ${input.warehouseId}::uuid, ${input.code},
            ${input.name}, ${input.machineId}, ${input.serialNumber}, ${input.ptuNumber}, ${input.ptuDate}::date,
            ${input.offlineEnabled})
          returning id`);
        const id = rows[0]!.id;
        await appendAudit(tx, {
          tenantId: ctx.tenantId,
          actorUserId: ctx.userId,
          action: 'pos.terminal_created',
          entityType: 'pos_terminal',
          entityId: id,
          metadata: { code: input.code, branchId: input.branchId, warehouseId: input.warehouseId },
          ip: ctx.ip,
        });
        return this.load(tx, ctx, id);
      },
      POS,
    );
  }

  update(req: AppRequest, id: string, input: UpdateTerminal): Promise<Terminal> {
    return this.scope.run(
      req,
      'pos.manage',
      async (tx, ctx) => {
        const current = await this.load(tx, ctx, id);
        await this.checkWarehouse(tx, ctx, current.branchId, input.warehouseId);
        if (input.status === 'retired' && current.openSessionId)
          throw new AppError('session_open', 'Close the open cash session first.');
        if (current.offlineEnabled && !input.offlineEnabled) {
          if (current.openSessionId)
            throw new AppError(
              'session_open',
              'Close the open cash session before turning offline selling off.',
            );
          await cancelUnused(tx, ctx, id, 'Offline selling turned off');
        }
        await tx.execute(sql`
          update pos_terminals set name = ${input.name}, warehouse_id = ${input.warehouseId}::uuid,
            machine_id = ${input.machineId}, serial_number = ${input.serialNumber}, ptu_number = ${input.ptuNumber},
            ptu_date = ${input.ptuDate}::date, status = ${input.status},
            offline_enabled = ${input.offlineEnabled}
          where tenant_id = ${ctx.tenantId}::uuid and id = ${id}::uuid`);
        await appendAudit(tx, {
          tenantId: ctx.tenantId,
          actorUserId: ctx.userId,
          action: 'pos.terminal_updated',
          entityType: 'pos_terminal',
          entityId: id,
          metadata: { fields: Object.keys(input), status: input.status },
          ip: ctx.ip,
        });
        return this.load(tx, ctx, id);
      },
      POS,
    );
  }

  /** The warehouse must be active and belong to the terminal's branch. */
  private async checkWarehouse(tx: Tx, ctx: TenantCtx, branchId: string, warehouseId: string) {
    const rows = await tx.execute<{ branch_id: string | null; status: string }>(sql`
      select branch_id, status from warehouses where tenant_id = ${ctx.tenantId}::uuid and id = ${warehouseId}::uuid`);
    const w = rows[0];
    if (!w) throw new AppError('not_found', 'Warehouse not found.');
    if (w.branch_id !== branchId || w.status !== 'active')
      throw new AppError('validation_failed', "Choose an active warehouse of the terminal's branch.");
  }

  async load(tx: Tx, ctx: TenantCtx, id: string): Promise<Terminal> {
    const rows = await tx.execute<Row>(sql`${select}
      where t.tenant_id = ${ctx.tenantId}::uuid and t.id = ${id}::uuid and app_pos_visible(t.branch_id)`);
    if (!rows[0]) throw new AppError('not_found');
    return toTerminal(rows[0]);
  }
}

interface Row extends Record<string, unknown> {
  id: string;
  code: string;
  name: string;
  branch_id: string;
  branch_name: string;
  warehouse_id: string;
  warehouse_code: string;
  machine_id: string | null;
  serial_number: string | null;
  ptu_number: string | null;
  ptu_date: string | null;
  status: Terminal['status'];
  offline_enabled: boolean;
  last_invoice: string | null;
  last_return: string | null;
  last_z: string | null;
  open_session_id: string | null;
  created_at: string;
}

const select = sql`
  select t.id, t.code, t.name, t.branch_id, b.name as branch_name, t.warehouse_id, w.code as warehouse_code,
         t.machine_id, t.serial_number, t.ptu_number, t.ptu_date::text as ptu_date, t.status, t.offline_enabled, t.created_at,
         (select last_value from pos_terminal_sequences q where q.terminal_id = t.id and q.kind = 'invoice') as last_invoice,
         (select last_value from pos_terminal_sequences q where q.terminal_id = t.id and q.kind = 'return') as last_return,
         (select last_value from pos_terminal_sequences q where q.terminal_id = t.id and q.kind = 'z') as last_z,
         (select s.id from cash_sessions s where s.terminal_id = t.id and s.status = 'open') as open_session_id
  from pos_terminals t
  join branches b on b.id = t.branch_id
  join warehouses w on w.id = t.warehouse_id`;

function toTerminal(r: Row): Terminal {
  return {
    id: r.id,
    code: r.code,
    name: r.name,
    branchId: r.branch_id,
    branchName: r.branch_name,
    warehouseId: r.warehouse_id,
    warehouseCode: r.warehouse_code,
    machineId: r.machine_id,
    serialNumber: r.serial_number,
    ptuNumber: r.ptu_number,
    ptuDate: r.ptu_date,
    status: r.status,
    lastInvoiceNo: Number(r.last_invoice ?? 0),
    lastReturnNo: Number(r.last_return ?? 0),
    lastZNo: Number(r.last_z ?? 0),
    openSessionId: r.open_session_id,
    offlineEnabled: r.offline_enabled,
    createdAt: iso(r.created_at)!,
  };
}

@Controller('pos/terminals')
export class TerminalsController {
  constructor(@Inject(TerminalsService) private readonly svc: TerminalsService) {}

  @Get()
  list(@Req() req: AppRequest) {
    return this.svc.list(req);
  }

  @Post()
  create(@Body(new ZodPipe(createTerminalRequest)) body: CreateTerminal, @Req() req: AppRequest) {
    return this.svc.create(req, body);
  }

  @Get(':id')
  get(@Param('id', new ZodPipe(uuid)) id: string, @Req() req: AppRequest) {
    return this.svc.get(req, id);
  }

  @Patch(':id')
  update(
    @Param('id', new ZodPipe(uuid)) id: string,
    @Body(new ZodPipe(updateTerminalRequest)) body: UpdateTerminal,
    @Req() req: AppRequest,
  ) {
    return this.svc.update(req, id, body);
  }
}
