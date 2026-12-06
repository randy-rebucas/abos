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
  Put,
  Query,
  Req,
} from '@nestjs/common';
import {
  commandQuery,
  createOutputRequest,
  type DeviceCommand,
  type DeviceConfig,
  type DeviceFirmware,
  type DeviceOutput,
  type FirmwareApproval,
  firmwareStatus,
  scheduleRequest,
  sendCommandRequest,
  setFirmwareApprovalRequest,
  setTankAutomationRequest,
  type TankAutomation,
  updateOutputRequest,
  uuid,
} from '@abos/contracts';
import { appendAudit, type Tx } from '@abos/database';
import { sql } from 'drizzle-orm';
import type { z } from 'zod';
import { RequireIdempotency } from '../common/decorators.js';
import { AppError } from '../common/errors.js';
import type { AppRequest } from '../common/request.js';
import { type TenantCtx, TenantScope } from '../common/tenant-scope.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { cursorId, IOT, IOT_READ, iso } from './common.js';

/**
 * Equipment control (spec §3.13, §12; Milestone 12b, ADR-042, D-12): a device's lights, feeders and
 * pumps, the commands people send them, the schedules the device runs itself, the per-tank leak rule
 * and firmware approvals. Every command is created by app_device_command_insert (migration 0048), which
 * checks the output's safety limits and manual override whoever asks; this module only shapes requests
 * and answers.
 */

type OutputRow = {
  id: string;
  key: string;
  kind: DeviceOutput['kind'];
  name: string;
  status: DeviceOutput['status'];
  max_brightness: number | null;
  max_portions: number | null;
  daily_portions: number | null;
  min_switch_seconds: number | null;
  state_on: boolean | null;
  state_brightness: number | null;
  override: boolean;
  state_at: string | null;
  today: number | null;
  scheduled: number | null;
};

/** The active outputs of a device, with today's and scheduled feeder portions. */
export async function outputsOf(
  tx: Tx,
  ctx: Pick<TenantCtx, 'tenantId'>,
  deviceId: string,
): Promise<DeviceOutput[]> {
  const rows = await tx.execute<OutputRow>(sql`
    select o.id, o.key, o.kind, o.name, o.status, o.max_brightness, o.max_portions, o.daily_portions,
      o.min_switch_seconds, o.state_on, o.state_brightness, o.override, o.state_at,
      case when o.kind = 'feeder' then app_feeder_portions_today(o.id) end as today,
      case when o.kind = 'feeder' then app_feeder_portions_scheduled(o.id) end as scheduled
    from device_outputs o
    where o.tenant_id = ${ctx.tenantId}::uuid and o.device_id = ${deviceId}::uuid and o.status = 'active'
    order by o.created_at, o.id`);
  return rows.map(output);
}

function output(r: OutputRow): DeviceOutput {
  return {
    id: r.id,
    key: r.key,
    kind: r.kind,
    name: r.name,
    status: r.status,
    maxBrightness: r.max_brightness,
    maxPortions: r.max_portions,
    dailyPortions: r.daily_portions,
    minSwitchSeconds: r.min_switch_seconds,
    state: r.state_at
      ? { on: r.state_on, brightness: r.state_brightness, override: r.override, at: iso(r.state_at) }
      : null,
    portionsToday: r.today,
    scheduledPortions: r.scheduled,
  };
}

/** A device's reported firmware against its model's approved version, with the versions it reported. */
export async function firmwareOf(
  tx: Tx,
  ctx: Pick<TenantCtx, 'tenantId'>,
  deviceId: string,
): Promise<DeviceFirmware> {
  const rows = await tx.execute<{ reported: string | null; approved: string | null }>(sql`
    select d.firmware_version as reported, (
      select f.version from firmware_approvals f
      where f.tenant_id = d.tenant_id and lower(f.manufacturer) = lower(d.manufacturer)
        and lower(f.model) = lower(d.model)) as approved
    from devices d where d.tenant_id = ${ctx.tenantId}::uuid and d.id = ${deviceId}::uuid`);
  const history = await tx.execute<{ version: string; reported_at: string }>(sql`
    select version, reported_at from device_firmware
    where tenant_id = ${ctx.tenantId}::uuid and device_id = ${deviceId}::uuid
    order by reported_at desc, id desc limit 20`);
  const r = rows[0] ?? { reported: null, approved: null };
  return {
    reported: r.reported,
    approved: r.approved,
    status: firmwareStatus(r.reported, r.approved),
    history: history.map((h) => ({ version: h.version, reportedAt: iso(h.reported_at) })),
  };
}

type CommandRow = {
  id: string;
  device_id: string;
  kind: DeviceCommand['kind'];
  output_id: string | null;
  output_key: string | null;
  output_name: string | null;
  params: Record<string, unknown>;
  source: DeviceCommand['source'];
  alert_id: string | null;
  status: DeviceCommand['status'];
  reason: string | null;
  requested_by_name: string | null;
  created_at: string;
  sent_at: string | null;
  finished_at: string | null;
  expires_at: string;
};

const COMMAND_COLUMNS = sql`
  c.id, c.device_id, c.kind, c.output_id, o.key as output_key, o.name as output_name, c.params, c.source,
  c.alert_id, c.status, c.reason, u.name as requested_by_name, c.created_at, c.sent_at, c.finished_at, c.expires_at`;

function command(r: CommandRow): DeviceCommand {
  return {
    id: r.id,
    deviceId: r.device_id,
    kind: r.kind,
    output: r.output_id ? { id: r.output_id, key: r.output_key!, name: r.output_name! } : null,
    params: r.params,
    source: r.source,
    alertId: r.alert_id,
    status: r.status,
    reason: r.reason,
    requestedByName: r.requested_by_name,
    createdAt: iso(r.created_at),
    sentAt: r.sent_at ? iso(r.sent_at) : null,
    finishedAt: r.finished_at ? iso(r.finished_at) : null,
    expiresAt: iso(r.expires_at),
  };
}

async function deviceExists(tx: Tx, ctx: TenantCtx, id: string): Promise<void> {
  const rows = await tx.execute(sql`
    select 1 from devices where tenant_id = ${ctx.tenantId}::uuid and id = ${id}::uuid`);
  if (rows.length === 0) throw new AppError('not_found', 'Device not found.');
}

@Injectable()
export class DeviceControlService {
  constructor(@Inject(TenantScope) private readonly scope: TenantScope) {}

  // Outputs ---------------------------------------------------------------------------------------

  addOutput(
    req: AppRequest,
    deviceId: string,
    input: z.infer<typeof createOutputRequest>,
  ): Promise<DeviceOutput> {
    return this.scope.run(
      req,
      'iot.manage',
      async (tx, ctx) => {
        const device = await tx.execute<{ status: string }>(sql`
          select status from devices where tenant_id = ${ctx.tenantId}::uuid and id = ${deviceId}::uuid`);
        if (!device[0]) throw new AppError('not_found', 'Device not found.');
        if (device[0].status === 'retired') throw new AppError('invalid_status', 'The device is retired.');
        const taken = await tx.execute(sql`
          select 1 from device_outputs where device_id = ${deviceId}::uuid and key = ${input.key} and status = 'active'`);
        if (taken.length > 0)
          throw new AppError('validation_failed', `This device already has an output "${input.key}".`);
        const rows = await tx.execute<{ id: string }>(sql`
          insert into device_outputs (tenant_id, device_id, key, kind, name, max_brightness, max_portions,
            daily_portions, min_switch_seconds, created_by)
          values (${ctx.tenantId}::uuid, ${deviceId}::uuid, ${input.key}, ${input.kind}, ${input.name},
            ${input.kind === 'light' ? input.maxBrightness : null},
            ${input.kind === 'feeder' ? input.maxPortions : null},
            ${input.kind === 'feeder' ? input.dailyPortions : null},
            ${input.kind === 'pump' ? input.minSwitchSeconds : null}, ${ctx.userId}::uuid)
          returning id`);
        const id = rows[0]!.id;
        await appendAudit(tx, {
          tenantId: ctx.tenantId,
          actorUserId: ctx.userId,
          action: 'device_output.added',
          entityType: 'device',
          entityId: deviceId,
          metadata: { outputId: id, ...input },
          ip: ctx.ip,
        });
        return (await outputsOf(tx, ctx, deviceId)).find((o) => o.id === id)!;
      },
      IOT,
    );
  }

  updateOutput(
    req: AppRequest,
    deviceId: string,
    outputId: string,
    input: z.infer<typeof updateOutputRequest>,
  ): Promise<DeviceOutput | null> {
    return this.scope.run(
      req,
      'iot.manage',
      async (tx, ctx) => {
        const rows = await tx.execute<{ kind: DeviceOutput['kind']; status: string }>(sql`
          select kind, status from device_outputs
          where tenant_id = ${ctx.tenantId}::uuid and device_id = ${deviceId}::uuid and id = ${outputId}::uuid
          for update`);
        const o = rows[0];
        if (!o) throw new AppError('not_found', 'Output not found.');
        if (o.status === 'removed') throw new AppError('invalid_status', 'The output is removed.');
        const fits = {
          maxBrightness: o.kind === 'light',
          maxPortions: o.kind === 'feeder',
          dailyPortions: o.kind === 'feeder',
          minSwitchSeconds: o.kind === 'pump',
        } as const;
        for (const k of Object.keys(fits) as (keyof typeof fits)[])
          if (input[k] !== undefined && !fits[k])
            throw new AppError('validation_failed', `A ${o.kind} has no ${k} limit.`);
        const sets = [
          input.name !== undefined ? sql`name = ${input.name}` : null,
          input.maxBrightness !== undefined ? sql`max_brightness = ${input.maxBrightness}` : null,
          input.maxPortions !== undefined ? sql`max_portions = ${input.maxPortions}` : null,
          input.dailyPortions !== undefined ? sql`daily_portions = ${input.dailyPortions}` : null,
          input.minSwitchSeconds !== undefined ? sql`min_switch_seconds = ${input.minSwitchSeconds}` : null,
          input.status ? sql`status = 'removed'` : null,
        ].filter((s) => s !== null);
        if (sets.length > 0)
          await tx.execute(sql`
            update device_outputs set ${sql.join(sets, sql`, `)}, updated_at = now()
            where id = ${outputId}::uuid`);
        await appendAudit(tx, {
          tenantId: ctx.tenantId,
          actorUserId: ctx.userId,
          action: input.status ? 'device_output.removed' : 'device_output.updated',
          entityType: 'device',
          entityId: deviceId,
          metadata: { outputId, ...input },
          ip: ctx.ip,
        });
        return (await outputsOf(tx, ctx, deviceId)).find((x) => x.id === outputId) ?? null;
      },
      IOT,
    );
  }

  // Commands --------------------------------------------------------------------------------------

  send(req: AppRequest, deviceId: string, input: z.infer<typeof sendCommandRequest>): Promise<DeviceCommand> {
    return this.scope.run(
      req,
      'iot.command.send',
      async (tx, ctx) => {
        await deviceExists(tx, ctx, deviceId);
        const params =
          input.kind === 'light.set'
            ? {
                on: input.on,
                ...(input.on && input.brightness !== undefined ? { brightness: input.brightness } : {}),
              }
            : input.kind === 'feeder.dispense'
              ? { portions: input.portions }
              : { on: input.on };
        if (input.kind === 'light.set' && !input.on && input.brightness !== undefined)
          throw new AppError('validation_failed', 'Brightness is set only when switching a light on.');
        const rows = await tx.execute<{ id: string }>(sql`
          select app_device_command(${deviceId}::uuid, ${input.outputId}::uuid, ${input.kind},
            ${JSON.stringify(params)}::jsonb) as id`);
        return this.commandIn(tx, ctx, rows[0]!.id);
      },
      IOT,
    );
  }

  commands(req: AppRequest, deviceId: string, q: z.infer<typeof commandQuery>) {
    const cursor = cursorId(q.cursor);
    return this.scope.run(
      req,
      IOT_READ,
      async (tx, ctx) => {
        await deviceExists(tx, ctx, deviceId);
        const rows = await tx.execute<CommandRow>(sql`
          select ${COMMAND_COLUMNS}
          from device_commands c left join device_outputs o on o.id = c.output_id
            left join users u on u.id = c.requested_by
          where c.tenant_id = ${ctx.tenantId}::uuid and c.device_id = ${deviceId}::uuid
            ${q.status === 'open' ? sql`and c.status in ('pending','sent')` : q.status ? sql`and c.status = ${q.status}` : sql``}
            ${cursor ? sql`and c.id < ${cursor}::uuid` : sql``}
          order by c.id desc
          limit ${q.limit + 1}`);
        const page = rows.slice(0, q.limit).map(command);
        return { items: page, nextCursor: rows.length > q.limit ? (page.at(-1)?.id ?? null) : null };
      },
      IOT,
    );
  }

  command(req: AppRequest, id: string): Promise<DeviceCommand> {
    return this.scope.run(req, IOT_READ, (tx, ctx) => this.commandIn(tx, ctx, id), IOT);
  }

  private async commandIn(tx: Tx, ctx: TenantCtx, id: string): Promise<DeviceCommand> {
    const rows = await tx.execute<CommandRow>(sql`
      select ${COMMAND_COLUMNS}
      from device_commands c left join device_outputs o on o.id = c.output_id
        left join users u on u.id = c.requested_by
      where c.tenant_id = ${ctx.tenantId}::uuid and c.id = ${id}::uuid`);
    if (!rows[0]) throw new AppError('not_found', 'Command not found.');
    return command(rows[0]);
  }

  // Schedules -------------------------------------------------------------------------------------

  config(req: AppRequest, deviceId: string): Promise<DeviceConfig> {
    return this.scope.run(req, IOT_READ, (tx, ctx) => this.configIn(tx, ctx, deviceId), IOT);
  }

  saveConfig(
    req: AppRequest,
    deviceId: string,
    input: z.infer<typeof scheduleRequest>,
  ): Promise<DeviceConfig> {
    return this.scope.run(
      req,
      'iot.command.send',
      async (tx, ctx) => {
        await deviceExists(tx, ctx, deviceId);
        await tx.execute(sql`
          select app_device_config_save(${deviceId}::uuid, ${JSON.stringify(input.lights)}::jsonb,
            ${JSON.stringify(input.feedings)}::jsonb)`);
        return this.configIn(tx, ctx, deviceId);
      },
      IOT,
    );
  }

  private async configIn(tx: Tx, ctx: TenantCtx, deviceId: string): Promise<DeviceConfig> {
    const device = await tx.execute<{ applied: number | null; applied_at: string | null }>(sql`
      select config_applied_version as applied, config_applied_at as applied_at from devices
      where tenant_id = ${ctx.tenantId}::uuid and id = ${deviceId}::uuid`);
    if (!device[0]) throw new AppError('not_found', 'Device not found.');
    const rows = await tx.execute<{
      version: number;
      timezone: string;
      schedules: {
        lights: { outputId: string; output: string; on: string; off: string; brightness: number }[];
        feedings: { outputId: string; output: string; at: string; portions: number }[];
      };
      created_at: string;
      created_by_name: string | null;
      delivery: DeviceCommand['status'] | null;
    }>(sql`
      select dc.version, dc.timezone, dc.schedules, dc.created_at, u.name as created_by_name, c.status as delivery
      from device_configs dc left join users u on u.id = dc.created_by
        left join device_commands c on c.id = dc.command_id
      where dc.tenant_id = ${ctx.tenantId}::uuid and dc.device_id = ${deviceId}::uuid
      order by dc.version desc limit 1`);
    const r = rows[0];
    return {
      version: r?.version ?? null,
      appliedVersion: device[0].applied,
      appliedAt: device[0].applied_at ? iso(device[0].applied_at) : null,
      timezone: r?.timezone ?? null,
      lights: (r?.schedules.lights ?? []).map((l) => ({
        outputId: l.outputId,
        outputKey: l.output,
        on: l.on,
        off: l.off,
        brightness: l.brightness,
      })),
      feedings: (r?.schedules.feedings ?? []).map((f) => ({
        outputId: f.outputId,
        outputKey: f.output,
        at: f.at,
        portions: f.portions,
      })),
      createdAt: r ? iso(r.created_at) : null,
      createdByName: r?.created_by_name ?? null,
      delivery: r?.delivery ?? null,
    };
  }

  // Automation ------------------------------------------------------------------------------------

  automation(req: AppRequest, tankId: string): Promise<TankAutomation> {
    return this.scope.run(req, IOT_READ, (tx, ctx) => this.automationIn(tx, ctx, tankId), IOT);
  }

  setAutomation(
    req: AppRequest,
    tankId: string,
    input: z.infer<typeof setTankAutomationRequest>,
  ): Promise<TankAutomation> {
    return this.scope.run(
      req,
      'iot.manage',
      async (tx, ctx) => {
        await this.automationIn(tx, ctx, tankId);
        await tx.execute(sql`
          insert into automation_rules (tenant_id, tank_id, kind, enabled, updated_by)
          values (${ctx.tenantId}::uuid, ${tankId}::uuid, 'leak_pumps_off', ${input.leakPumpsOff}, ${ctx.userId}::uuid)
          on conflict (tank_id, kind) do update
          set enabled = excluded.enabled, updated_by = excluded.updated_by, updated_at = now()`);
        await appendAudit(tx, {
          tenantId: ctx.tenantId,
          actorUserId: ctx.userId,
          action: input.leakPumpsOff ? 'automation.enabled' : 'automation.disabled',
          entityType: 'tank',
          entityId: tankId,
          metadata: { rule: 'leak_pumps_off' },
          ip: ctx.ip,
        });
        return this.automationIn(tx, ctx, tankId);
      },
      IOT,
    );
  }

  private async automationIn(tx: Tx, ctx: TenantCtx, tankId: string): Promise<TankAutomation> {
    const tank = await tx.execute(sql`
      select 1 from tanks where tenant_id = ${ctx.tenantId}::uuid and id = ${tankId}::uuid`);
    if (tank.length === 0) throw new AppError('not_found', 'Tank not found.');
    const rows = await tx.execute<{
      enabled: boolean | null;
      updated_at: string | null;
      updated_by_name: string | null;
      pumps: number;
    }>(sql`
      select r.enabled, r.updated_at, u.name as updated_by_name,
        (select count(*)::int from device_outputs o join devices d on d.id = o.device_id
         where d.tenant_id = ${ctx.tenantId}::uuid and d.tank_id = ${tankId}::uuid and d.status = 'active'
           and o.kind = 'pump' and o.status = 'active') as pumps
      from (select 1) one
        left join automation_rules r on r.tenant_id = ${ctx.tenantId}::uuid and r.tank_id = ${tankId}::uuid
          and r.kind = 'leak_pumps_off'
        left join users u on u.id = r.updated_by`);
    const r = rows[0]!;
    return {
      tankId,
      leakPumpsOff: r.enabled ?? false,
      pumps: r.pumps,
      updatedAt: r.updated_at ? iso(r.updated_at) : null,
      updatedByName: r.updated_by_name,
    };
  }

  // Firmware --------------------------------------------------------------------------------------

  firmware(req: AppRequest): Promise<{ items: FirmwareApproval[] }> {
    return this.scope.run(req, IOT_READ, async (tx, ctx) => ({ items: await this.approvals(tx, ctx) }), IOT);
  }

  setFirmware(
    req: AppRequest,
    input: z.infer<typeof setFirmwareApprovalRequest>,
  ): Promise<{ items: FirmwareApproval[] }> {
    return this.scope.run(
      req,
      'iot.manage',
      async (tx, ctx) => {
        const rows = await tx.execute<{ id: string }>(sql`
          insert into firmware_approvals (tenant_id, manufacturer, model, version, note, approved_by)
          values (${ctx.tenantId}::uuid, ${input.manufacturer}, ${input.model}, ${input.version}, ${input.note},
            ${ctx.userId}::uuid)
          on conflict (tenant_id, lower(manufacturer), lower(model)) do update
          set version = excluded.version, note = excluded.note, approved_by = excluded.approved_by, approved_at = now()
          returning id`);
        await appendAudit(tx, {
          tenantId: ctx.tenantId,
          actorUserId: ctx.userId,
          action: 'firmware.approved',
          entityType: 'firmware_approval',
          entityId: rows[0]!.id,
          metadata: input,
          ip: ctx.ip,
        });
        return { items: await this.approvals(tx, ctx) };
      },
      IOT,
    );
  }

  removeFirmware(req: AppRequest, id: string): Promise<{ items: FirmwareApproval[] }> {
    return this.scope.run(
      req,
      'iot.manage',
      async (tx, ctx) => {
        const rows = await tx.execute<{ manufacturer: string; model: string; version: string }>(sql`
          delete from firmware_approvals where tenant_id = ${ctx.tenantId}::uuid and id = ${id}::uuid
          returning manufacturer, model, version`);
        if (!rows[0]) throw new AppError('not_found', 'Approval not found.');
        await appendAudit(tx, {
          tenantId: ctx.tenantId,
          actorUserId: ctx.userId,
          action: 'firmware.approval_removed',
          entityType: 'firmware_approval',
          entityId: id,
          metadata: rows[0],
          ip: ctx.ip,
        });
        return { items: await this.approvals(tx, ctx) };
      },
      IOT,
    );
  }

  private async approvals(tx: Tx, ctx: TenantCtx): Promise<FirmwareApproval[]> {
    const rows = await tx.execute<{
      id: string;
      manufacturer: string;
      model: string;
      version: string;
      note: string | null;
      approved_by_name: string | null;
      approved_at: string;
      devices: number;
      on_approved: number;
    }>(sql`
      select f.id, f.manufacturer, f.model, f.version, f.note, u.name as approved_by_name, f.approved_at,
        count(d.id)::int as devices, count(d.id) filter (where trim(d.firmware_version) = trim(f.version))::int as on_approved
      from firmware_approvals f left join users u on u.id = f.approved_by
        left join devices d on d.tenant_id = f.tenant_id and lower(d.manufacturer) = lower(f.manufacturer)
          and lower(d.model) = lower(f.model) and d.status <> 'retired'
      where f.tenant_id = ${ctx.tenantId}::uuid
      group by f.id, u.name
      order by lower(f.manufacturer), lower(f.model)`);
    return rows.map((r) => ({
      id: r.id,
      manufacturer: r.manufacturer,
      model: r.model,
      version: r.version,
      note: r.note,
      approvedByName: r.approved_by_name,
      approvedAt: iso(r.approved_at),
      devices: r.devices,
      onApproved: r.on_approved,
    }));
  }
}

@Controller()
export class DeviceControlController {
  constructor(@Inject(DeviceControlService) private readonly svc: DeviceControlService) {}

  @Post('devices/:id/outputs')
  addOutput(
    @Param('id', new ZodPipe(uuid)) id: string,
    @Body(new ZodPipe(createOutputRequest)) body: z.infer<typeof createOutputRequest>,
    @Req() req: AppRequest,
  ) {
    return this.svc.addOutput(req, id, body);
  }

  @Patch('devices/:id/outputs/:outputId')
  updateOutput(
    @Param('id', new ZodPipe(uuid)) id: string,
    @Param('outputId', new ZodPipe(uuid)) outputId: string,
    @Body(new ZodPipe(updateOutputRequest)) body: z.infer<typeof updateOutputRequest>,
    @Req() req: AppRequest,
  ) {
    return this.svc.updateOutput(req, id, outputId, body);
  }

  @Post('devices/:id/commands')
  @RequireIdempotency()
  send(
    @Param('id', new ZodPipe(uuid)) id: string,
    @Body(new ZodPipe(sendCommandRequest)) body: z.infer<typeof sendCommandRequest>,
    @Req() req: AppRequest,
  ) {
    return this.svc.send(req, id, body);
  }

  @Get('devices/:id/commands')
  commands(
    @Param('id', new ZodPipe(uuid)) id: string,
    @Query(new ZodPipe(commandQuery)) q: z.infer<typeof commandQuery>,
    @Req() req: AppRequest,
  ) {
    return this.svc.commands(req, id, q);
  }

  @Get('device-commands/:id')
  command(@Param('id', new ZodPipe(uuid)) id: string, @Req() req: AppRequest) {
    return this.svc.command(req, id);
  }

  @Get('devices/:id/config')
  config(@Param('id', new ZodPipe(uuid)) id: string, @Req() req: AppRequest) {
    return this.svc.config(req, id);
  }

  @Put('devices/:id/config')
  @RequireIdempotency()
  saveConfig(
    @Param('id', new ZodPipe(uuid)) id: string,
    @Body(new ZodPipe(scheduleRequest)) body: z.infer<typeof scheduleRequest>,
    @Req() req: AppRequest,
  ) {
    return this.svc.saveConfig(req, id, body);
  }

  @Get('tanks/:id/automation')
  automation(@Param('id', new ZodPipe(uuid)) id: string, @Req() req: AppRequest) {
    return this.svc.automation(req, id);
  }

  @Put('tanks/:id/automation')
  setAutomation(
    @Param('id', new ZodPipe(uuid)) id: string,
    @Body(new ZodPipe(setTankAutomationRequest)) body: z.infer<typeof setTankAutomationRequest>,
    @Req() req: AppRequest,
  ) {
    return this.svc.setAutomation(req, id, body);
  }

  @Get('iot/firmware')
  firmware(@Req() req: AppRequest) {
    return this.svc.firmware(req);
  }

  @Put('iot/firmware')
  setFirmware(
    @Body(new ZodPipe(setFirmwareApprovalRequest)) body: z.infer<typeof setFirmwareApprovalRequest>,
    @Req() req: AppRequest,
  ) {
    return this.svc.setFirmware(req, body);
  }

  @Delete('iot/firmware/:id')
  @HttpCode(200)
  removeFirmware(@Param('id', new ZodPipe(uuid)) id: string, @Req() req: AppRequest) {
    return this.svc.removeFirmware(req, id);
  }
}
