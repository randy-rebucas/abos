import {
  Body,
  Controller,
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
  createReceiptRequest,
  type GoodsReceipt,
  type GoodsReceiptSummary,
  receiptQuery,
  updateReceiptRequest,
  uuid,
} from '@abos/contracts';
import { appendAudit, emitEvent, type Tx } from '@abos/database';
import { sql } from 'drizzle-orm';
import type { z } from 'zod';
import { AppError } from '../common/errors.js';
import type { AppRequest } from '../common/request.js';
import { type TenantCtx, TenantScope } from '../common/tenant-scope.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { postGoodsReceipt } from '../finance/posting.js';
import { allocate, idCursor, LedgerService, lineValue, num, qtyText, toMilli } from '../inventory/ledger.js';
import { createBatch, LivestockLedger, loadListings } from '../livestock/common.js';
import { RECEIVABLE } from './purchase-orders.js';
import { assertSupplier, PROCUREMENT } from './suppliers.js';

type LineInput = z.infer<typeof createReceiptRequest>['lines'] extends (infer L)[] | undefined ? L : never;
type ChargeInput = NonNullable<z.infer<typeof updateReceiptRequest>['charges']>[number];

/**
 * Goods receipts (spec §3.7): what arrived, inspected line by line. Accepted quantities go into
 * stock when the receipt is posted, valued at the line cost plus its share of the landed costs
 * (freight, duties, brokerage…), which are spread over the accepted lines by value or by quantity.
 * Rejected quantities never enter stock and count against the supplier.
 */
@Injectable()
export class ReceiptsService {
  constructor(
    @Inject(TenantScope) private readonly scope: TenantScope,
    @Inject(LedgerService) private readonly ledger: LedgerService,
    @Inject(LivestockLedger) private readonly livestock: LivestockLedger,
  ) {}

  list(req: AppRequest, query: z.infer<typeof receiptQuery>) {
    const cursor = idCursor(query.cursor);
    return this.scope.run(
      req,
      'procurement.read',
      async (tx, ctx) => {
        const rows = await tx.execute<HeadRow>(sql`
          ${headSelect}
          where gr.tenant_id = ${ctx.tenantId}::uuid
            ${query.status ? sql`and gr.status = ${query.status}` : sql``}
            ${query.supplierId ? sql`and gr.supplier_id = ${query.supplierId}::uuid` : sql``}
            ${query.purchaseOrderId ? sql`and gr.purchase_order_id = ${query.purchaseOrderId}::uuid` : sql``}
            ${query.uninvoiced === 'true' ? sql`and gr.status = 'posted' and gr.invoice_id is null` : sql``}
            ${query.uninvoiced === 'false' ? sql`and gr.invoice_id is not null` : sql``}
            ${cursor ? sql`and gr.id < ${cursor}::uuid` : sql``}
          order by gr.id desc limit ${query.limit + 1}`);
        const page = rows.slice(0, query.limit);
        return {
          items: page.map(head),
          nextCursor: rows.length > query.limit ? (page.at(-1)?.id ?? null) : null,
        };
      },
      PROCUREMENT,
    );
  }

  get(req: AppRequest, id: string): Promise<GoodsReceipt> {
    return this.scope.run(req, 'procurement.read', (tx, ctx) => this.load(tx, ctx, id), PROCUREMENT);
  }

  create(req: AppRequest, input: z.infer<typeof createReceiptRequest>): Promise<GoodsReceipt> {
    return this.scope.run(
      req,
      'procurement.receive',
      async (tx, ctx) => {
        let supplierId = input.supplierId;
        let warehouseId = input.warehouseId;
        if (input.purchaseOrderId) {
          const po = await tx.execute<{ supplier_id: string; warehouse_id: string; status: string }>(sql`
            select supplier_id, warehouse_id, status from purchase_orders
            where tenant_id = ${ctx.tenantId}::uuid and id = ${input.purchaseOrderId}::uuid`);
          const p = po[0];
          if (!p) throw new AppError('not_found', 'Purchase order not found.');
          if (!(RECEIVABLE as readonly string[]).includes(p.status))
            throw new AppError('invalid_status', 'Only approved or ordered purchase orders can be received.');
          if (supplierId && supplierId !== p.supplier_id)
            throw new AppError('validation_failed', 'The supplier differs from the purchase order.');
          supplierId = p.supplier_id;
          warehouseId ??= p.warehouse_id;
        }
        await assertSupplier(tx, ctx, supplierId!);
        await this.ledger.warehouse(tx, ctx, warehouseId!);
        if (input.shipmentId) await this.assertShipment(tx, ctx, input.shipmentId, supplierId!);
        const number = await this.ledger.nextNumber(tx, 'goods_receipt', 'GRN');
        const rows = await tx.execute<{ id: string }>(sql`
          insert into goods_receipts (tenant_id, number, supplier_id, purchase_order_id, shipment_id, warehouse_id,
                                      supplier_reference, note, currency, created_by)
          values (${ctx.tenantId}::uuid, ${number}, ${supplierId}::uuid, ${input.purchaseOrderId}::uuid,
                  ${input.shipmentId}::uuid, ${warehouseId}::uuid, ${input.supplierReference}, ${input.note},
                  ${await this.ledger.currency(tx, ctx)}, ${ctx.userId}::uuid)
          returning id`);
        const id = rows[0]!.id;
        if (input.lines) {
          await this.writeLines(tx, ctx, id, input.purchaseOrderId, input.lines);
        } else if (input.purchaseOrderId) {
          // Start from what is still to come on each order line.
          await tx.execute(sql`
            insert into goods_receipt_lines (tenant_id, receipt_id, purchase_order_line_id, variant_id, listing_id,
                                             received_quantity, unit_cost, sort_order)
            select ${ctx.tenantId}::uuid, ${id}::uuid, pl.id, pl.variant_id, pl.listing_id,
                   pl.quantity - pl.received_quantity, pl.unit_cost, pl.sort_order
            from purchase_order_lines pl
            where pl.purchase_order_id = ${input.purchaseOrderId}::uuid and pl.quantity > pl.received_quantity`);
        }
        await this.audit(tx, ctx, 'goods_receipt.created', id, {
          number,
          purchaseOrderId: input.purchaseOrderId,
        });
        return this.load(tx, ctx, id);
      },
      PROCUREMENT,
    );
  }

  update(req: AppRequest, id: string, input: z.infer<typeof updateReceiptRequest>): Promise<GoodsReceipt> {
    return this.scope.run(
      req,
      'procurement.receive',
      async (tx, ctx) => {
        const r = await this.lock(tx, ctx, id, ['draft']);
        if (input.shipmentId) await this.assertShipment(tx, ctx, input.shipmentId, r.supplierId);
        await tx.execute(sql`
          update goods_receipts set
            shipment_id = ${input.shipmentId === undefined ? sql`shipment_id` : sql`${input.shipmentId}::uuid`},
            supplier_reference = ${input.supplierReference === undefined ? sql`supplier_reference` : sql`${input.supplierReference}`},
            note = ${input.note === undefined ? sql`note` : sql`${input.note}`}
          where id = ${id}::uuid`);
        if (input.lines) {
          await tx.execute(sql`delete from goods_receipt_lines where receipt_id = ${id}::uuid`);
          await this.writeLines(tx, ctx, id, r.purchaseOrderId, input.lines);
        }
        if (input.charges) {
          await tx.execute(sql`delete from goods_receipt_charges where receipt_id = ${id}::uuid`);
          await this.writeCharges(tx, ctx, id, input.charges);
        }
        await this.audit(tx, ctx, 'goods_receipt.updated', id, { fields: Object.keys(input) });
        return this.load(tx, ctx, id);
      },
      PROCUREMENT,
    );
  }

  post(req: AppRequest, id: string): Promise<GoodsReceipt> {
    return this.scope.run(
      req,
      'procurement.receive',
      async (tx, ctx) => {
        const r = await this.lock(tx, ctx, id, ['draft']);
        await this.ledger.warehouse(tx, ctx, r.warehouseId);
        if (r.purchaseOrderId) {
          const po = await tx.execute<{ status: string }>(
            sql`select status from purchase_orders where id = ${r.purchaseOrderId}::uuid for update`,
          );
          if (!(RECEIVABLE as readonly string[]).includes(po[0]!.status))
            throw new AppError('invalid_status', 'The purchase order is no longer open for receiving.');
        }
        const lines = await tx.execute<{
          id: string;
          purchase_order_line_id: string | null;
          variant_id: string | null;
          listing_id: string | null;
          received_quantity: string;
          rejected_quantity: string;
          dead_on_arrival: number;
          tank_id: string | null;
          unit_cost: string;
          lot_code: string | null;
          expiry: string | null;
        }>(sql`
          select id, purchase_order_line_id, variant_id, listing_id, received_quantity, rejected_quantity,
                 dead_on_arrival, tank_id, unit_cost, lot_code, expiry_date::text as expiry
          from goods_receipt_lines where receipt_id = ${id}::uuid order by sort_order, id`);
        if (
          !lines.some(
            (l) =>
              toMilli(l.received_quantity) > 0 || toMilli(l.rejected_quantity) > 0 || l.dead_on_arrival > 0,
          )
        )
          throw new AppError('validation_failed', 'Nothing was received or rejected on this receipt.');
        const variants = await this.ledger.variants(
          tx,
          ctx,
          lines.flatMap((l) => (l.variant_id ? [l.variant_id] : [])),
        );
        const listings = await loadListings(
          tx,
          ctx,
          lines.flatMap((l) => (l.listing_id ? [l.listing_id] : [])),
        );

        // Nothing may exceed what is still to come on an order line, across all its receipts.
        if (r.purchaseOrderId) {
          const thisReceipt = new Map<string, number>();
          for (const l of lines)
            if (l.purchase_order_line_id)
              thisReceipt.set(
                l.purchase_order_line_id,
                (thisReceipt.get(l.purchase_order_line_id) ?? 0) + toMilli(l.received_quantity),
              );
          for (const [poLine, milli] of thisReceipt) {
            const pl = await tx.execute<{ quantity: string; received_quantity: string }>(sql`
              select quantity, received_quantity from purchase_order_lines where id = ${poLine}::uuid for update`);
            if (toMilli(pl[0]!.received_quantity) + milli > toMilli(pl[0]!.quantity))
              throw new AppError('quantity_exceeded', undefined, { purchaseOrderLineId: poLine });
          }
        }

        const accepted = lines.filter((l) => toMilli(l.received_quantity) > 0);
        const goods = accepted.map((l) => lineValue(toMilli(l.received_quantity), Number(l.unit_cost)));
        const charges = await tx.execute<{ amount: string; allocation: 'value' | 'quantity' }>(
          sql`select amount, allocation from goods_receipt_charges where receipt_id = ${id}::uuid order by sort_order, id`,
        );
        if (charges.length > 0 && accepted.length === 0)
          throw new AppError('validation_failed', 'Landed costs need at least one accepted line to go to.');
        const landed = accepted.map(() => 0);
        for (const c of charges) {
          const weights =
            c.allocation === 'value' && goods.some((g) => g > 0)
              ? goods
              : accepted.map((l) => toMilli(l.received_quantity));
          allocate(Number(c.amount), weights).forEach((share, i) => {
            landed[i]! += share;
          });
        }

        const today = listings.size > 0 ? await this.livestock.today(tx, ctx, r.warehouseId) : null;
        for (const [i, l] of accepted.entries()) {
          if (l.listing_id) {
            // Livestock (ADR-029): each accepted line becomes a batch in quarantine (unless its group
            // waives it), valued at the live heads' cost plus their landed cost.
            const listing = listings.get(l.listing_id)!;
            const heads = Number(l.received_quantity);
            const value = goods[i]! + landed[i]!;
            const batch = await createBatch(tx, ctx, this.livestock, {
              listing,
              warehouseId: r.warehouseId,
              origin: 'purchase',
              supplierId: r.supplierId,
              sourceNote: `Goods receipt line ${l.id}`,
              acquiredOn: today!,
              quantity: heads,
              cost: value,
            });
            await tx.execute(
              sql`update goods_receipt_lines set batch_id = ${batch.id}::uuid, landed_cost = ${landed[i]!} where id = ${l.id}::uuid`,
            );
            if (listing.individualTracking)
              for (let n = 1; n <= heads; n++)
                await tx.execute(sql`
                  insert into livestock_items (tenant_id, batch_id, tag, tank_id)
                  values (${ctx.tenantId}::uuid, ${batch.id}::uuid,
                          ${`${batch.number}-${String(n).padStart(String(heads).length, '0')}`}, ${l.tank_id}::uuid)`);
            await this.livestock.post(tx, {
              batchId: batch.id,
              tankId: l.tank_id,
              type: 'receipt',
              quantity: heads,
              inValue: value,
              sourceType: 'goods_receipt',
              sourceId: id,
              sourceLineId: l.id,
            });
            await emitEvent(tx, ctx.tenantId, 'livestock.batch_created', {
              batchId: batch.id,
              listingId: listing.id,
              warehouseId: r.warehouseId,
              origin: 'purchase',
              quantity: heads,
              value,
              status: batch.status,
            });
            continue;
          }
          const v = variants.get(l.variant_id!)!;
          let lotId: string | null = null;
          if (v.trackExpiry) {
            if (!l.lot_code || !l.expiry)
              throw new AppError('lot_required', undefined, { sku: v.sku, lineId: l.id });
            lotId = await this.ledger.lot(tx, ctx, v.id, l.lot_code, l.expiry);
          }
          await this.ledger.post(tx, {
            variantId: v.id,
            warehouseId: r.warehouseId,
            lotId,
            type: 'receipt',
            milli: toMilli(l.received_quantity),
            inValue: goods[i]! + landed[i]!,
            sourceType: 'goods_receipt',
            sourceId: id,
            sourceLineId: l.id,
          });
          await tx.execute(
            sql`update goods_receipt_lines set lot_id = ${lotId}::uuid, landed_cost = ${landed[i]!} where id = ${l.id}::uuid`,
          );
        }
        await tx.execute(
          sql`update goods_receipt_lines set landed_cost = 0 where receipt_id = ${id}::uuid and landed_cost is null`,
        );

        for (const l of lines) {
          if (!l.purchase_order_line_id) continue;
          await tx.execute(sql`
            update purchase_order_lines set
              received_quantity = received_quantity + ${l.received_quantity}::numeric,
              rejected_quantity = rejected_quantity + ${l.rejected_quantity}::numeric
            where id = ${l.purchase_order_line_id}::uuid`);
        }
        if (r.purchaseOrderId)
          await tx.execute(sql`
            update purchase_orders set status = case
              when not exists (select 1 from purchase_order_lines pl
                               where pl.purchase_order_id = ${r.purchaseOrderId}::uuid and pl.received_quantity < pl.quantity)
              then 'received' else 'partially_received' end
            where id = ${r.purchaseOrderId}::uuid`);
        if (r.shipmentId)
          await tx.execute(sql`
            update shipments set status = 'arrived', arrived_at = coalesce(arrived_at, now())
            where id = ${r.shipmentId}::uuid and status = 'expected'`);

        // Dead on arrival: never stocked; a claim against the supplier at the line cost.
        let deadOnArrival = 0;
        for (const l of lines) {
          if (!l.listing_id || l.dead_on_arrival === 0) continue;
          deadOnArrival += l.dead_on_arrival;
          await emitEvent(tx, ctx.tenantId, 'livestock.dead_on_arrival', {
            receiptId: id,
            supplierId: r.supplierId,
            listingId: l.listing_id,
            quantity: l.dead_on_arrival,
            value: l.dead_on_arrival * Number(l.unit_cost),
          });
        }

        const goodsTotal = goods.reduce((a, b) => a + b, 0);
        const chargesTotal = charges.reduce((a, c) => a + Number(c.amount), 0);
        await tx.execute(sql`
          update goods_receipts set status = 'posted', posted_at = now(), posted_by = ${ctx.userId}::uuid,
                 goods_total = ${goodsTotal}, charges_total = ${chargesTotal}
          where id = ${id}::uuid`);
        await postGoodsReceipt(tx, ctx, id);
        await this.audit(tx, ctx, 'goods_receipt.posted', id, {
          goodsTotal,
          chargesTotal,
          lines: lines.length,
          deadOnArrival,
        });
        await emitEvent(tx, ctx.tenantId, 'goods_receipt.posted', {
          receiptId: id,
          supplierId: r.supplierId,
          warehouseId: r.warehouseId,
          purchaseOrderId: r.purchaseOrderId,
          goodsTotal,
          chargesTotal,
        });
        return this.load(tx, ctx, id);
      },
      PROCUREMENT,
    );
  }

  cancel(req: AppRequest, id: string): Promise<GoodsReceipt> {
    return this.scope.run(
      req,
      'procurement.receive',
      async (tx, ctx) => {
        await this.lock(tx, ctx, id, ['draft']);
        await tx.execute(
          sql`update goods_receipts set status = 'cancelled', cancelled_at = now() where id = ${id}::uuid`,
        );
        await this.audit(tx, ctx, 'goods_receipt.cancelled', id, {});
        return this.load(tx, ctx, id);
      },
      PROCUREMENT,
    );
  }

  private async writeLines(tx: Tx, ctx: TenantCtx, id: string, poId: string | null, lines: LineInput[]) {
    const variants = await this.ledger.variants(
      tx,
      ctx,
      lines.flatMap((l) => (l.variantId ? [l.variantId] : [])),
    );
    const listings = await loadListings(
      tx,
      ctx,
      lines.flatMap((l) => (l.listingId ? [l.listingId] : [])),
    );
    const poLines = poId
      ? await tx.execute<{ id: string; variant_id: string | null; listing_id: string | null }>(
          sql`select id, variant_id, listing_id from purchase_order_lines where purchase_order_id = ${poId}::uuid`,
        )
      : [];
    const warehouse = (
      await tx.execute<{ warehouse_id: string }>(
        sql`select warehouse_id from goods_receipts where id = ${id}::uuid`,
      )
    )[0]!.warehouse_id;
    let sort = 0;
    for (const l of lines) {
      if (l.purchaseOrderLineId) {
        const pl = poLines.find((p) => p.id === l.purchaseOrderLineId);
        if (!pl) throw new AppError('validation_failed', 'That line is not on this purchase order.');
        if (pl.variant_id !== l.variantId || pl.listing_id !== l.listingId)
          throw new AppError('validation_failed', 'The item differs from the purchase order line.');
      }
      if (l.listingId) {
        // Livestock (ADR-029): live heads accepted, heads refused alive, heads dead on arrival.
        const listing = listings.get(l.listingId)!;
        if (l.tankId) {
          const t = await tx.execute<{ ok: boolean }>(sql`
            select (warehouse_id = ${warehouse}::uuid and status = 'active') as ok from tanks
            where tenant_id = ${ctx.tenantId}::uuid and id = ${l.tankId}::uuid`);
          if (!t[0]?.ok) throw new AppError('not_found', 'Tank not found in this warehouse.');
        }
        await tx.execute(sql`
          insert into goods_receipt_lines (tenant_id, receipt_id, purchase_order_line_id, listing_id, received_quantity,
            rejected_quantity, dead_on_arrival, tank_id, condition, inspection_notes, unit_cost, sort_order)
          values (${ctx.tenantId}::uuid, ${id}::uuid, ${l.purchaseOrderLineId}::uuid, ${listing.id}::uuid,
            ${l.receivedQuantity}::numeric, ${l.rejectedQuantity}::numeric, ${l.deadOnArrival}, ${l.tankId}::uuid,
            ${l.condition}, ${l.inspectionNotes}, ${l.unitCost}, ${sort++})`);
        continue;
      }
      const v = variants.get(l.variantId!)!;
      if (l.lot && !v.trackExpiry) throw new AppError('validation_failed', `${v.sku} does not track lots.`);
      await tx.execute(sql`
        insert into goods_receipt_lines (tenant_id, receipt_id, purchase_order_line_id, variant_id, received_quantity,
          rejected_quantity, condition, inspection_notes, unit_cost, lot_code, expiry_date, sort_order)
        values (${ctx.tenantId}::uuid, ${id}::uuid, ${l.purchaseOrderLineId}::uuid, ${v.id}::uuid,
          ${qtyText(toMilli(l.receivedQuantity))}::numeric, ${qtyText(toMilli(l.rejectedQuantity))}::numeric,
          ${l.condition}, ${l.inspectionNotes}, ${l.unitCost}, ${l.lot?.code ?? null}, ${l.lot?.expiryDate ?? null}::date,
          ${sort++})`);
    }
  }

  private async writeCharges(tx: Tx, ctx: TenantCtx, id: string, charges: ChargeInput[]) {
    let sort = 0;
    for (const c of charges)
      await tx.execute(sql`
        insert into goods_receipt_charges (tenant_id, receipt_id, kind, description, amount, allocation, sort_order)
        values (${ctx.tenantId}::uuid, ${id}::uuid, ${c.kind}, ${c.description}, ${c.amount}, ${c.allocation}, ${sort++})`);
  }

  private async assertShipment(tx: Tx, ctx: TenantCtx, shipmentId: string, supplierId: string) {
    const rows = await tx.execute<{ supplier_id: string }>(sql`
      select supplier_id from shipments where tenant_id = ${ctx.tenantId}::uuid and id = ${shipmentId}::uuid`);
    if (!rows[0]) throw new AppError('not_found', 'Shipment not found.');
    if (rows[0].supplier_id !== supplierId)
      throw new AppError('validation_failed', 'The shipment is from another supplier.');
  }

  private async lock(tx: Tx, ctx: TenantCtx, id: string, statuses: string[]) {
    const rows = await tx.execute<{
      status: string;
      supplier_id: string;
      warehouse_id: string;
      purchase_order_id: string | null;
      shipment_id: string | null;
    }>(sql`
      select status, supplier_id, warehouse_id, purchase_order_id, shipment_id from goods_receipts
      where tenant_id = ${ctx.tenantId}::uuid and id = ${id}::uuid for update`);
    const r = rows[0];
    if (!r) throw new AppError('not_found');
    if (!statuses.includes(r.status)) throw new AppError('invalid_status', undefined, { status: r.status });
    return {
      supplierId: r.supplier_id,
      warehouseId: r.warehouse_id,
      purchaseOrderId: r.purchase_order_id,
      shipmentId: r.shipment_id,
    };
  }

  private audit(tx: Tx, ctx: TenantCtx, action: string, id: string, metadata: Record<string, unknown>) {
    return appendAudit(tx, {
      tenantId: ctx.tenantId,
      actorUserId: ctx.userId,
      action,
      entityType: 'goods_receipt',
      entityId: id,
      metadata,
      ip: ctx.ip,
    });
  }

  private async load(tx: Tx, ctx: TenantCtx, id: string): Promise<GoodsReceipt> {
    const rows = await tx.execute<HeadRow>(
      sql`${headSelect} where gr.tenant_id = ${ctx.tenantId}::uuid and gr.id = ${id}::uuid`,
    );
    const r = rows[0];
    if (!r) throw new AppError('not_found');
    const lines = await tx.execute<{
      id: string;
      purchase_order_line_id: string | null;
      variant_id: string | null;
      listing_id: string | null;
      dead_on_arrival: number;
      tank_id: string | null;
      tank_code: string | null;
      batch_id: string | null;
      batch_number: string | null;
      sku: string;
      product_name: string;
      variant_name: string | null;
      stock_unit: GoodsReceipt['lines'][number]['stockUnit'];
      track_expiry: boolean;
      outstanding: string | null;
      received_quantity: string;
      rejected_quantity: string;
      condition: GoodsReceipt['lines'][number]['condition'];
      inspection_notes: string | null;
      unit_cost: string;
      lot_code: string | null;
      expiry: string | null;
      lot_id: string | null;
      landed_cost: string | null;
      returned_quantity: string;
    }>(sql`
      select rl.id, rl.purchase_order_line_id, rl.variant_id, rl.listing_id, rl.dead_on_arrival, rl.tank_id,
             tk.code as tank_code, rl.batch_id, lb.number as batch_number, coalesce(v.sku, sl.code) as sku,
             coalesce(p.name, sl.name) as product_name, v.name as variant_name,
             coalesce(p.stock_unit, 'piece') as stock_unit, coalesce(p.track_expiry, false) as track_expiry,
             case when pl.id is null then null
                  when gr.status = 'posted' then greatest(pl.quantity - pl.received_quantity + rl.received_quantity, 0)
                  else greatest(pl.quantity - pl.received_quantity, 0) end as outstanding,
             rl.received_quantity, rl.rejected_quantity, rl.condition, rl.inspection_notes, rl.unit_cost, rl.lot_code,
             rl.expiry_date::text as expiry, rl.lot_id, rl.landed_cost, rl.returned_quantity
      from goods_receipt_lines rl
      join goods_receipts gr on gr.id = rl.receipt_id
      left join product_variants v on v.id = rl.variant_id
      left join products p on p.id = v.product_id
      left join species_listings sl on sl.id = rl.listing_id
      left join tanks tk on tk.id = rl.tank_id
      left join livestock_batches lb on lb.id = rl.batch_id
      left join purchase_order_lines pl on pl.id = rl.purchase_order_line_id
      where rl.receipt_id = ${id}::uuid order by rl.sort_order, rl.id`);
    const charges = await tx.execute<{
      id: string;
      kind: GoodsReceipt['charges'][number]['kind'];
      description: string | null;
      amount: string;
      allocation: 'value' | 'quantity';
    }>(
      sql`select id, kind, description, amount, allocation from goods_receipt_charges where receipt_id = ${id}::uuid order by sort_order, id`,
    );
    const posted = r.status === 'posted';
    const mappedLines = lines.map((l) => {
      const goods = lineValue(toMilli(l.received_quantity), Number(l.unit_cost));
      const landed = num(l.landed_cost);
      return {
        id: l.id,
        purchaseOrderLineId: l.purchase_order_line_id,
        variantId: l.variant_id,
        listingId: l.listing_id,
        sku: l.sku,
        productName: l.product_name,
        variantName: l.variant_name,
        stockUnit: l.stock_unit,
        trackExpiry: l.track_expiry,
        outstandingQuantity: num(l.outstanding),
        receivedQuantity: Number(l.received_quantity),
        rejectedQuantity: Number(l.rejected_quantity),
        condition: l.condition,
        inspectionNotes: l.inspection_notes,
        unitCost: Number(l.unit_cost),
        lotCode: l.lot_code,
        expiryDate: l.expiry,
        lotId: l.lot_id,
        landedCost: posted ? landed : null,
        totalCost: goods + (posted ? (landed ?? 0) : 0),
        returnedQuantity: Number(l.returned_quantity),
        deadOnArrival: l.dead_on_arrival,
        tankId: l.tank_id,
        tankCode: l.tank_code,
        batchId: l.batch_id,
        batchNumber: l.batch_number,
      };
    });
    const mappedCharges = charges.map((c) => ({
      id: c.id,
      kind: c.kind,
      description: c.description,
      amount: Number(c.amount),
      allocation: c.allocation,
    }));
    const { lineCount: _a, ...rest } = head(r);
    // Drafts show running totals; posted receipts show what was posted.
    const goodsTotal = posted ? rest.goodsTotal : mappedLines.reduce((a, l) => a + l.totalCost, 0);
    const chargesTotal = posted ? rest.chargesTotal : mappedCharges.reduce((a, c) => a + c.amount, 0);
    return {
      ...rest,
      goodsTotal,
      chargesTotal,
      total: goodsTotal + chargesTotal,
      lines: mappedLines,
      charges: mappedCharges,
    };
  }
}

interface HeadRow extends Record<string, unknown> {
  id: string;
  number: string;
  supplier_id: string;
  supplier_name: string;
  purchase_order_id: string | null;
  purchase_order_number: string | null;
  shipment_id: string | null;
  warehouse_id: string;
  warehouse_code: string;
  status: GoodsReceipt['status'];
  supplier_reference: string | null;
  note: string | null;
  currency: string;
  goods_total: string;
  charges_total: string;
  created_at: string;
  created_by: string | null;
  posted_at: string | null;
  posted_by: string | null;
  invoice_id: string | null;
  line_count: string;
}

const headSelect = sql`
  select gr.id, gr.number, gr.supplier_id, s.name as supplier_name, gr.purchase_order_id,
         po.number as purchase_order_number, gr.shipment_id, gr.warehouse_id, w.code as warehouse_code, gr.status,
         gr.supplier_reference, gr.note, gr.currency, gr.goods_total, gr.charges_total, gr.created_at, gr.created_by,
         gr.posted_at, gr.posted_by, gr.invoice_id,
         (select count(*) from goods_receipt_lines rl where rl.receipt_id = gr.id) as line_count
  from goods_receipts gr
  join suppliers s on s.id = gr.supplier_id
  join warehouses w on w.id = gr.warehouse_id
  left join purchase_orders po on po.id = gr.purchase_order_id`;

function head(r: HeadRow): GoodsReceiptSummary {
  const goods = Number(r.goods_total);
  const charges = Number(r.charges_total);
  return {
    id: r.id,
    number: r.number,
    supplierId: r.supplier_id,
    supplierName: r.supplier_name,
    purchaseOrderId: r.purchase_order_id,
    purchaseOrderNumber: r.purchase_order_number,
    shipmentId: r.shipment_id,
    warehouseId: r.warehouse_id,
    warehouseCode: r.warehouse_code,
    status: r.status,
    supplierReference: r.supplier_reference,
    note: r.note,
    currency: r.currency,
    goodsTotal: goods,
    chargesTotal: charges,
    total: goods + charges,
    createdAt: new Date(r.created_at).toISOString(),
    createdBy: r.created_by,
    postedAt: r.posted_at === null ? null : new Date(r.posted_at).toISOString(),
    postedBy: r.posted_by,
    lineCount: Number(r.line_count),
    invoiceId: r.invoice_id,
  };
}

@Controller('goods-receipts')
export class ReceiptsController {
  constructor(@Inject(ReceiptsService) private readonly svc: ReceiptsService) {}

  @Get()
  list(@Query(new ZodPipe(receiptQuery)) q: z.infer<typeof receiptQuery>, @Req() req: AppRequest) {
    return this.svc.list(req, q);
  }

  @Post()
  create(
    @Body(new ZodPipe(createReceiptRequest)) body: z.infer<typeof createReceiptRequest>,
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
    @Body(new ZodPipe(updateReceiptRequest)) body: z.infer<typeof updateReceiptRequest>,
    @Req() req: AppRequest,
  ) {
    return this.svc.update(req, id, body);
  }

  @Post(':id/post')
  @HttpCode(200)
  post(@Param('id', new ZodPipe(uuid)) id: string, @Req() req: AppRequest) {
    return this.svc.post(req, id);
  }

  @Post(':id/cancel')
  @HttpCode(200)
  cancel(@Param('id', new ZodPipe(uuid)) id: string, @Req() req: AppRequest) {
    return this.svc.cancel(req, id);
  }
}
