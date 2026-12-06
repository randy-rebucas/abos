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
  Query,
  Req,
} from '@nestjs/common';
import {
  type AquariumDetail,
  type AquariumShareView,
  createAquariumRequest,
  CUSTOMER_LIMITS,
  cursorQuery,
  type CustomerMaintenance,
  type CustomerTest,
  equipmentFields,
  type EquipmentView,
  inhabitantFields,
  type InhabitantView,
  recordCustomerMaintenanceRequest,
  recordCustomerTestRequest,
  shareAquariumRequest,
  updateAquariumRequest,
  updateEquipmentRequest,
  updateInhabitantRequest,
  uuid,
} from '@abos/contracts';
import {
  customerAquariumEquipment,
  customerAquariumInhabitants,
  customerAquariums,
  type Tx,
} from '@abos/database';
import { and, eq, sql } from 'drizzle-orm';
import type { z } from 'zod';
import { AppError } from '../common/errors.js';
import type { AppRequest } from '../common/request.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { publishedSpecies } from '../knowledge/species.js';
import { type CustomerCtx, customerAudit, CustomerScope, ownAquarium, pastMoment } from './common.js';
import {
  aquariumDetail,
  equipmentOf,
  inhabitantsOf,
  maintenanceOf,
  ownerAquariums,
  sharesOf,
  testsOf,
} from './views.js';

const numStr = (v: number | null | undefined) =>
  v === undefined ? undefined : v === null ? null : String(v);

async function countRows(tx: Tx, table: string, column: string, id: string): Promise<number> {
  const rows = await tx.execute<{ n: number }>(
    sql`select count(*)::int as n from ${sql.identifier(table)} where ${sql.identifier(column)} = ${id}::uuid`,
  );
  return rows[0]!.n;
}

async function checkSpecies(tx: Tx, speciesId: string | null): Promise<void> {
  if (speciesId && !(await publishedSpecies(tx, speciesId)))
    throw new AppError('validation_failed', 'Choose a published species.');
}

/** The customer's own aquariums (spec §3.8): profile, equipment, livestock and plants, water, upkeep. */
@Injectable()
export class CustomerAquariumsService {
  constructor(@Inject(CustomerScope) private readonly scope: CustomerScope) {}

  list(req: AppRequest) {
    return this.scope.run(req, async (tx, ctx) => ({ items: await ownerAquariums(tx, ctx.userId) }));
  }

  get(req: AppRequest, id: string): Promise<AquariumDetail> {
    return this.scope.run(req, (tx, ctx) => this.detail(tx, ctx, id));
  }

  private async detail(tx: Tx, ctx: CustomerCtx, id: string): Promise<AquariumDetail> {
    await ownAquarium(tx, ctx, id);
    return (await aquariumDetail(tx, id, true))!;
  }

  create(req: AppRequest, body: z.infer<typeof createAquariumRequest>): Promise<AquariumDetail> {
    return this.scope.run(req, async (tx, ctx) => {
      if (
        (await countRows(tx, 'customer_aquariums', 'owner_user_id', ctx.userId)) >= CUSTOMER_LIMITS.aquariums
      )
        throw new AppError('customer_limit_reached');
      const [row] = await tx
        .insert(customerAquariums)
        .values({
          ownerUserId: ctx.userId,
          name: body.name,
          waterType: body.waterType,
          volumeLiters: numStr(body.volumeLiters),
          lengthCm: numStr(body.lengthCm),
          widthCm: numStr(body.widthCm),
          heightCm: numStr(body.heightCm),
          setUpOn: body.setUpOn,
          notes: body.notes,
        })
        .returning({ id: customerAquariums.id });
      await customerAudit(tx, ctx, 'customer_aquarium.created', 'customer_aquarium', row!.id);
      return this.detail(tx, ctx, row!.id);
    });
  }

  update(req: AppRequest, id: string, body: z.infer<typeof updateAquariumRequest>): Promise<AquariumDetail> {
    return this.scope.run(req, async (tx, ctx) => {
      await ownAquarium(tx, ctx, id);
      await tx
        .update(customerAquariums)
        .set({
          name: body.name,
          waterType: body.waterType,
          volumeLiters: numStr(body.volumeLiters),
          lengthCm: numStr(body.lengthCm),
          widthCm: numStr(body.widthCm),
          heightCm: numStr(body.heightCm),
          setUpOn: body.setUpOn,
          notes: body.notes,
        })
        .where(and(eq(customerAquariums.id, id), eq(customerAquariums.ownerUserId, ctx.userId)));
      await customerAudit(tx, ctx, 'customer_aquarium.updated', 'customer_aquarium', id, {
        fields: Object.keys(body),
      });
      return this.detail(tx, ctx, id);
    });
  }

  /** Deletes the aquarium with everything under it; shares end with it. */
  remove(req: AppRequest, id: string): Promise<void> {
    return this.scope.run(req, async (tx, ctx) => {
      await ownAquarium(tx, ctx, id);
      await tx
        .delete(customerAquariums)
        .where(and(eq(customerAquariums.id, id), eq(customerAquariums.ownerUserId, ctx.userId)));
      await customerAudit(tx, ctx, 'customer_aquarium.deleted', 'customer_aquarium', id);
    });
  }

  addEquipment(req: AppRequest, id: string, body: z.infer<typeof equipmentFields>): Promise<EquipmentView> {
    return this.scope.run(req, async (tx, ctx) => {
      await ownAquarium(tx, ctx, id);
      if (
        (await countRows(tx, 'customer_aquarium_equipment', 'aquarium_id', id)) >= CUSTOMER_LIMITS.equipment
      )
        throw new AppError('customer_limit_reached');
      const [row] = await tx
        .insert(customerAquariumEquipment)
        .values({ ownerUserId: ctx.userId, aquariumId: id, ...body })
        .returning({ id: customerAquariumEquipment.id });
      await customerAudit(tx, ctx, 'customer_aquarium.equipment_added', 'customer_aquarium', id, {
        itemId: row!.id,
      });
      return (await equipmentOf(tx, id)).find((e) => e.id === row!.id)!;
    });
  }

  updateEquipment(
    req: AppRequest,
    id: string,
    itemId: string,
    body: z.infer<typeof updateEquipmentRequest>,
  ): Promise<EquipmentView> {
    return this.scope.run(req, async (tx, ctx) => {
      await ownAquarium(tx, ctx, id);
      const done = await tx
        .update(customerAquariumEquipment)
        .set(body)
        .where(and(eq(customerAquariumEquipment.id, itemId), eq(customerAquariumEquipment.aquariumId, id)))
        .returning({ id: customerAquariumEquipment.id });
      if (!done[0]) throw new AppError('not_found');
      await customerAudit(tx, ctx, 'customer_aquarium.equipment_updated', 'customer_aquarium', id, {
        itemId,
      });
      return (await equipmentOf(tx, id)).find((e) => e.id === itemId)!;
    });
  }

  removeEquipment(req: AppRequest, id: string, itemId: string): Promise<void> {
    return this.scope.run(req, async (tx, ctx) => {
      await ownAquarium(tx, ctx, id);
      const done = await tx
        .delete(customerAquariumEquipment)
        .where(and(eq(customerAquariumEquipment.id, itemId), eq(customerAquariumEquipment.aquariumId, id)))
        .returning({ id: customerAquariumEquipment.id });
      if (!done[0]) throw new AppError('not_found');
      await customerAudit(tx, ctx, 'customer_aquarium.equipment_removed', 'customer_aquarium', id, {
        itemId,
      });
    });
  }

  addInhabitant(
    req: AppRequest,
    id: string,
    body: z.infer<typeof inhabitantFields>,
  ): Promise<InhabitantView> {
    return this.scope.run(req, async (tx, ctx) => {
      await ownAquarium(tx, ctx, id);
      if (
        (await countRows(tx, 'customer_aquarium_inhabitants', 'aquarium_id', id)) >=
        CUSTOMER_LIMITS.inhabitants
      )
        throw new AppError('customer_limit_reached');
      await checkSpecies(tx, body.speciesId);
      const [row] = await tx
        .insert(customerAquariumInhabitants)
        .values({ ownerUserId: ctx.userId, aquariumId: id, ...body })
        .returning({ id: customerAquariumInhabitants.id });
      await customerAudit(tx, ctx, 'customer_aquarium.inhabitant_added', 'customer_aquarium', id, {
        itemId: row!.id,
        speciesId: body.speciesId,
      });
      return (await inhabitantsOf(tx, id, row!.id))[0]!;
    });
  }

  updateInhabitant(
    req: AppRequest,
    id: string,
    itemId: string,
    body: z.infer<typeof updateInhabitantRequest>,
  ): Promise<InhabitantView> {
    return this.scope.run(req, async (tx, ctx) => {
      await ownAquarium(tx, ctx, id);
      const done = await tx
        .update(customerAquariumInhabitants)
        .set(body)
        .where(
          and(eq(customerAquariumInhabitants.id, itemId), eq(customerAquariumInhabitants.aquariumId, id)),
        )
        .returning({ id: customerAquariumInhabitants.id });
      if (!done[0]) throw new AppError('not_found');
      await customerAudit(tx, ctx, 'customer_aquarium.inhabitant_updated', 'customer_aquarium', id, {
        itemId,
        fields: Object.keys(body),
      });
      return (await inhabitantsOf(tx, id, itemId))[0]!;
    });
  }

  removeInhabitant(req: AppRequest, id: string, itemId: string): Promise<void> {
    return this.scope.run(req, async (tx, ctx) => {
      await ownAquarium(tx, ctx, id);
      const done = await tx
        .delete(customerAquariumInhabitants)
        .where(
          and(eq(customerAquariumInhabitants.id, itemId), eq(customerAquariumInhabitants.aquariumId, id)),
        )
        .returning({ id: customerAquariumInhabitants.id });
      if (!done[0]) throw new AppError('not_found');
      await customerAudit(tx, ctx, 'customer_aquarium.inhabitant_removed', 'customer_aquarium', id, {
        itemId,
      });
    });
  }

  tests(req: AppRequest, id: string, q: z.infer<typeof cursorQuery>) {
    return this.scope.run(req, async (tx, ctx) => {
      await ownAquarium(tx, ctx, id);
      return testsOf(tx, id, q);
    });
  }

  recordTest(
    req: AppRequest,
    id: string,
    body: z.infer<typeof recordCustomerTestRequest>,
  ): Promise<CustomerTest> {
    return this.scope.run(req, async (tx, ctx) => {
      await ownAquarium(tx, ctx, id);
      const measuredAt = pastMoment(body.measuredAt);
      const [test] = await tx.execute<{ id: string }>(sql`
        insert into customer_water_tests (owner_user_id, aquarium_id, measured_at, method, notes)
        values (${ctx.userId}::uuid, ${id}::uuid, ${measuredAt}::timestamptz, ${body.method}, ${body.notes})
        returning id`);
      for (const v of body.values)
        await tx.execute(sql`
          insert into customer_water_readings (owner_user_id, test_id, aquarium_id, parameter, value, measured_at)
          values (${ctx.userId}::uuid, ${test!.id}::uuid, ${id}::uuid, ${v.parameter}, ${v.value}, ${measuredAt}::timestamptz)`);
      await customerAudit(tx, ctx, 'customer_aquarium.test_recorded', 'customer_aquarium', id, {
        testId: test!.id,
        parameters: body.values.map((v) => v.parameter),
      });
      const page = await testsOf(tx, id, { limit: 100 });
      return page.items.find((t) => t.id === test!.id)!;
    });
  }

  removeTest(req: AppRequest, id: string, testId: string): Promise<void> {
    return this.scope.run(req, async (tx, ctx) => {
      await ownAquarium(tx, ctx, id);
      const done = await tx.execute<{ id: string }>(sql`
        delete from customer_water_tests where id = ${testId}::uuid and aquarium_id = ${id}::uuid returning id`);
      if (!done[0]) throw new AppError('not_found');
      await customerAudit(tx, ctx, 'customer_aquarium.test_deleted', 'customer_aquarium', id, { testId });
    });
  }

  maintenance(req: AppRequest, id: string, q: z.infer<typeof cursorQuery>) {
    return this.scope.run(req, async (tx, ctx) => {
      await ownAquarium(tx, ctx, id);
      return maintenanceOf(tx, id, q);
    });
  }

  recordMaintenance(
    req: AppRequest,
    id: string,
    body: z.infer<typeof recordCustomerMaintenanceRequest>,
  ): Promise<CustomerMaintenance> {
    return this.scope.run(req, async (tx, ctx) => {
      await ownAquarium(tx, ctx, id);
      const log = await recordMaintenanceIn(
        tx,
        ctx,
        id,
        body.task,
        pastMoment(body.doneAt),
        body.notes,
        null,
      );
      return log;
    });
  }

  removeMaintenance(req: AppRequest, id: string, logId: string): Promise<void> {
    return this.scope.run(req, async (tx, ctx) => {
      await ownAquarium(tx, ctx, id);
      const done = await tx.execute<{ id: string }>(sql`
        delete from customer_maintenance_logs where id = ${logId}::uuid and aquarium_id = ${id}::uuid returning id`);
      if (!done[0]) throw new AppError('not_found');
      await customerAudit(tx, ctx, 'customer_aquarium.maintenance_deleted', 'customer_aquarium', id, {
        logId,
      });
    });
  }

  /** Shares the aquarium, read-only, with a shop the customer is linked to (idempotent). */
  share(req: AppRequest, id: string, body: z.infer<typeof shareAquariumRequest>): Promise<AquariumShareView> {
    return this.scope.run(
      req,
      async (tx, ctx) => {
        await ownAquarium(tx, ctx, id);
        const links = await tx.execute<{ tenant_id: string; status: string }>(sql`
          select tenant_id, status from customer_shop_links where id = ${body.linkId}::uuid and user_id = ${ctx.userId}::uuid`);
        const link = links[0];
        if (!link) throw new AppError('not_found');
        if (link.status !== 'active') throw new AppError('link_not_active');
        const existing = (await sharesOf(tx, id)).find((s) => s.linkId === body.linkId);
        if (existing) return existing;
        const [grant] = await tx.execute<{ id: string }>(sql`
          insert into aquarium_share_grants (tenant_id, user_id, aquarium_id, link_id)
          values (${link.tenant_id}::uuid, ${ctx.userId}::uuid, ${id}::uuid, ${body.linkId}::uuid)
          returning id`);
        await customerAudit(tx, ctx, 'customer_aquarium.shared', 'customer_aquarium', id, {
          grantId: grant!.id,
          shopId: link.tenant_id,
        });
        return (await sharesOf(tx, id)).find((s) => s.id === grant!.id)!;
      },
      { verified: true },
    );
  }

  unshare(req: AppRequest, id: string, shareId: string): Promise<void> {
    return this.scope.run(req, async (tx, ctx) => {
      await ownAquarium(tx, ctx, id);
      const done = await tx.execute<{ tenant_id: string }>(sql`
        update aquarium_share_grants set status = 'revoked'
        where id = ${shareId}::uuid and aquarium_id = ${id}::uuid and user_id = ${ctx.userId}::uuid and status = 'active'
        returning tenant_id`);
      if (!done[0]) throw new AppError('not_found');
      await customerAudit(tx, ctx, 'customer_aquarium.share_revoked', 'customer_aquarium', id, {
        grantId: shareId,
        shopId: done[0].tenant_id,
      });
    });
  }
}

/** Records maintenance on the customer's aquarium (also used when a maintenance reminder is done). */
export async function recordMaintenanceIn(
  tx: Tx,
  ctx: CustomerCtx,
  aquariumId: string,
  task: CustomerMaintenance['task'],
  doneAt: string,
  notes: string | null,
  reminderId: string | null,
): Promise<CustomerMaintenance> {
  const [row] = await tx.execute<{ id: string }>(sql`
    insert into customer_maintenance_logs (owner_user_id, aquarium_id, task, done_at, notes, reminder_id)
    values (${ctx.userId}::uuid, ${aquariumId}::uuid, ${task}, ${doneAt}::timestamptz, ${notes}, ${reminderId}::uuid)
    returning id`);
  await customerAudit(tx, ctx, 'customer_aquarium.maintenance_recorded', 'customer_aquarium', aquariumId, {
    logId: row!.id,
    task,
    reminderId,
  });
  return (await maintenanceOf(tx, aquariumId, { limit: 100 })).items.find((m) => m.id === row!.id)!;
}

@Controller('me/aquariums')
export class CustomerAquariumsController {
  constructor(@Inject(CustomerAquariumsService) private readonly svc: CustomerAquariumsService) {}

  @Get()
  list(@Req() req: AppRequest) {
    return this.svc.list(req);
  }

  @Post()
  create(
    @Body(new ZodPipe(createAquariumRequest)) body: z.infer<typeof createAquariumRequest>,
    @Req() req: AppRequest,
  ) {
    return this.svc.create(req, body);
  }

  @Get(':id')
  get(@Param('id', new ZodPipe(uuid)) id: string, @Req() req: AppRequest) {
    return this.svc.get(req, id);
  }

  @Patch(':id')
  update(
    @Param('id', new ZodPipe(uuid)) id: string,
    @Body(new ZodPipe(updateAquariumRequest)) body: z.infer<typeof updateAquariumRequest>,
    @Req() req: AppRequest,
  ) {
    return this.svc.update(req, id, body);
  }

  @Delete(':id')
  @HttpCode(204)
  async remove(@Param('id', new ZodPipe(uuid)) id: string, @Req() req: AppRequest) {
    await this.svc.remove(req, id);
  }

  @Post(':id/equipment')
  addEquipment(
    @Param('id', new ZodPipe(uuid)) id: string,
    @Body(new ZodPipe(equipmentFields)) body: z.infer<typeof equipmentFields>,
    @Req() req: AppRequest,
  ) {
    return this.svc.addEquipment(req, id, body);
  }

  @Patch(':id/equipment/:itemId')
  updateEquipment(
    @Param('id', new ZodPipe(uuid)) id: string,
    @Param('itemId', new ZodPipe(uuid)) itemId: string,
    @Body(new ZodPipe(updateEquipmentRequest)) body: z.infer<typeof updateEquipmentRequest>,
    @Req() req: AppRequest,
  ) {
    return this.svc.updateEquipment(req, id, itemId, body);
  }

  @Delete(':id/equipment/:itemId')
  @HttpCode(204)
  async removeEquipment(
    @Param('id', new ZodPipe(uuid)) id: string,
    @Param('itemId', new ZodPipe(uuid)) itemId: string,
    @Req() req: AppRequest,
  ) {
    await this.svc.removeEquipment(req, id, itemId);
  }

  @Post(':id/inhabitants')
  addInhabitant(
    @Param('id', new ZodPipe(uuid)) id: string,
    @Body(new ZodPipe(inhabitantFields)) body: z.infer<typeof inhabitantFields>,
    @Req() req: AppRequest,
  ) {
    return this.svc.addInhabitant(req, id, body);
  }

  @Patch(':id/inhabitants/:itemId')
  updateInhabitant(
    @Param('id', new ZodPipe(uuid)) id: string,
    @Param('itemId', new ZodPipe(uuid)) itemId: string,
    @Body(new ZodPipe(updateInhabitantRequest)) body: z.infer<typeof updateInhabitantRequest>,
    @Req() req: AppRequest,
  ) {
    return this.svc.updateInhabitant(req, id, itemId, body);
  }

  @Delete(':id/inhabitants/:itemId')
  @HttpCode(204)
  async removeInhabitant(
    @Param('id', new ZodPipe(uuid)) id: string,
    @Param('itemId', new ZodPipe(uuid)) itemId: string,
    @Req() req: AppRequest,
  ) {
    await this.svc.removeInhabitant(req, id, itemId);
  }

  @Get(':id/tests')
  tests(
    @Param('id', new ZodPipe(uuid)) id: string,
    @Query(new ZodPipe(cursorQuery)) q: z.infer<typeof cursorQuery>,
    @Req() req: AppRequest,
  ) {
    return this.svc.tests(req, id, q);
  }

  @Post(':id/tests')
  recordTest(
    @Param('id', new ZodPipe(uuid)) id: string,
    @Body(new ZodPipe(recordCustomerTestRequest)) body: z.infer<typeof recordCustomerTestRequest>,
    @Req() req: AppRequest,
  ) {
    return this.svc.recordTest(req, id, body);
  }

  @Delete(':id/tests/:testId')
  @HttpCode(204)
  async removeTest(
    @Param('id', new ZodPipe(uuid)) id: string,
    @Param('testId', new ZodPipe(uuid)) testId: string,
    @Req() req: AppRequest,
  ) {
    await this.svc.removeTest(req, id, testId);
  }

  @Get(':id/maintenance')
  maintenance(
    @Param('id', new ZodPipe(uuid)) id: string,
    @Query(new ZodPipe(cursorQuery)) q: z.infer<typeof cursorQuery>,
    @Req() req: AppRequest,
  ) {
    return this.svc.maintenance(req, id, q);
  }

  @Post(':id/maintenance')
  recordMaintenance(
    @Param('id', new ZodPipe(uuid)) id: string,
    @Body(new ZodPipe(recordCustomerMaintenanceRequest))
    body: z.infer<typeof recordCustomerMaintenanceRequest>,
    @Req() req: AppRequest,
  ) {
    return this.svc.recordMaintenance(req, id, body);
  }

  @Delete(':id/maintenance/:logId')
  @HttpCode(204)
  async removeMaintenance(
    @Param('id', new ZodPipe(uuid)) id: string,
    @Param('logId', new ZodPipe(uuid)) logId: string,
    @Req() req: AppRequest,
  ) {
    await this.svc.removeMaintenance(req, id, logId);
  }

  @Post(':id/shares')
  share(
    @Param('id', new ZodPipe(uuid)) id: string,
    @Body(new ZodPipe(shareAquariumRequest)) body: z.infer<typeof shareAquariumRequest>,
    @Req() req: AppRequest,
  ) {
    return this.svc.share(req, id, body);
  }

  @Delete(':id/shares/:shareId')
  @HttpCode(204)
  async unshare(
    @Param('id', new ZodPipe(uuid)) id: string,
    @Param('shareId', new ZodPipe(uuid)) shareId: string,
    @Req() req: AppRequest,
  ) {
    await this.svc.unshare(req, id, shareId);
  }
}
