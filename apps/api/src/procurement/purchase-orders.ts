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
  createPurchaseOrderRequest,
  type PurchaseOrder,
  type PurchaseOrderSummary,
  purchaseOrderQuery,
  reasonRequest,
  updatePurchaseOrderRequest,
  uuid,
} from '@abos/contracts';
import { appendAudit, emitEvent, type Tx } from '@abos/database';
import { sql } from 'drizzle-orm';
import type { z } from 'zod';
import { AppError } from '../common/errors.js';
import type { AppRequest } from '../common/request.js';
import { type TenantCtx, TenantScope } from '../common/tenant-scope.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { idCursor, LedgerService, lineValue, qtyText, toMilli } from '../inventory/ledger.js';
import { loadListings } from '../livestock/common.js';
import { assertSupplier, PROCUREMENT } from './suppliers.js';

type LineInput = z.infer<typeof createPurchaseOrderRequest>['lines'][number];

/** Statuses in which goods can still be received against the order. */
export const RECEIVABLE = ['approved', 'ordered', 'partially_received'] as const;

/**
 * Purchase orders (spec §3.7). Drafts are edited freely; approval needs procurement.approve
 * (confirmed scope, 2026-12-05). An approved order is sent to the supplier and received in one or
 * more goods receipts; it can be closed short or cancelled while nothing has been received.
 */
@Injectable()
export class PurchaseOrdersService {
  constructor(
    @Inject(TenantScope) private readonly scope: TenantScope,
    @Inject(LedgerService) private readonly ledger: LedgerService,
  ) {}

  list(req: AppRequest, query: z.infer<typeof purchaseOrderQuery>) {
    const cursor = idCursor(query.cursor);
    return this.scope.run(
      req,
      'procurement.read',
      async (tx, ctx) => {
        const rows = await tx.execute<HeadRow>(sql`
          ${headSelect}
          where po.tenant_id = ${ctx.tenantId}::uuid
            ${query.status ? sql`and po.status = ${query.status}` : sql``}
            ${query.supplierId ? sql`and po.supplier_id = ${query.supplierId}::uuid` : sql``}
            ${query.q ? sql`and (po.number ilike ${`%${query.q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`} or s.name ilike ${`%${query.q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`})` : sql``}
            ${cursor ? sql`and po.id < ${cursor}::uuid` : sql``}
          order by po.id desc limit ${query.limit + 1}`);
        const page = rows.slice(0, query.limit);
        return {
          items: page.map(head),
          nextCursor: rows.length > query.limit ? (page.at(-1)?.id ?? null) : null,
        };
      },
      PROCUREMENT,
    );
  }

  get(req: AppRequest, id: string): Promise<PurchaseOrder> {
    return this.scope.run(req, 'procurement.read', (tx, ctx) => this.load(tx, ctx, id), PROCUREMENT);
  }

  create(req: AppRequest, input: z.infer<typeof createPurchaseOrderRequest>): Promise<PurchaseOrder> {
    return this.scope.run(req, 'procurement.manage', (tx, ctx) => this.createIn(tx, ctx, input), PROCUREMENT);
  }

  /**
   * Creates a draft purchase order in the caller's transaction. Also used to confirm an AI proposal
   * (ADR-010), after the caller's procurement.manage permission and plan were checked.
   */
  async createIn(
    tx: Tx,
    ctx: TenantCtx,
    input: z.infer<typeof createPurchaseOrderRequest>,
  ): Promise<PurchaseOrder> {
    await assertSupplier(tx, ctx, input.supplierId);
    await this.ledger.warehouse(tx, ctx, input.warehouseId);
    const number = await this.ledger.nextNumber(tx, 'purchase_order', 'PO');
    const rows = await tx.execute<{ id: string }>(sql`
          insert into purchase_orders (tenant_id, number, supplier_id, warehouse_id, expected_date, note, currency, created_by)
          values (${ctx.tenantId}::uuid, ${number}, ${input.supplierId}::uuid, ${input.warehouseId}::uuid,
                  ${input.expectedDate}::date, ${input.note}, ${await this.ledger.currency(tx, ctx)}, ${ctx.userId}::uuid)
          returning id`);
    const id = rows[0]!.id;
    await this.writeLines(tx, ctx, id, input.supplierId, input.lines);
    await this.audit(tx, ctx, 'purchase_order.created', id, { number, supplierId: input.supplierId });
    return this.load(tx, ctx, id);
  }

  update(
    req: AppRequest,
    id: string,
    input: z.infer<typeof updatePurchaseOrderRequest>,
  ): Promise<PurchaseOrder> {
    return this.scope.run(
      req,
      'procurement.manage',
      async (tx, ctx) => {
        const po = await this.lock(tx, ctx, id, ['draft']);
        const supplierId = input.supplierId ?? po.supplierId;
        if (input.supplierId) await assertSupplier(tx, ctx, input.supplierId);
        if (input.warehouseId) await this.ledger.warehouse(tx, ctx, input.warehouseId);
        await tx.execute(sql`
          update purchase_orders set
            supplier_id = ${supplierId}::uuid,
            warehouse_id = coalesce(${input.warehouseId ?? null}::uuid, warehouse_id),
            expected_date = ${input.expectedDate === undefined ? sql`expected_date` : sql`${input.expectedDate}::date`},
            note = ${input.note === undefined ? sql`note` : sql`${input.note}`}
          where id = ${id}::uuid`);
        if (input.lines) {
          await tx.execute(sql`delete from purchase_order_lines where purchase_order_id = ${id}::uuid`);
          await this.writeLines(tx, ctx, id, supplierId, input.lines);
        }
        await this.audit(tx, ctx, 'purchase_order.updated', id, { fields: Object.keys(input) });
        return this.load(tx, ctx, id);
      },
      PROCUREMENT,
    );
  }

  approve(req: AppRequest, id: string): Promise<PurchaseOrder> {
    return this.scope.run(
      req,
      'procurement.approve',
      async (tx, ctx) => {
        const po = await this.lock(tx, ctx, id, ['draft']);
        await tx.execute(sql`
          update purchase_orders set status = 'approved', approved_at = now(), approved_by = ${ctx.userId}::uuid
          where id = ${id}::uuid`);
        await this.audit(tx, ctx, 'purchase_order.approved', id, { total: po.total });
        await emitEvent(tx, ctx.tenantId, 'purchase_order.approved', {
          purchaseOrderId: id,
          supplierId: po.supplierId,
          total: po.total,
        });
        return this.load(tx, ctx, id);
      },
      PROCUREMENT,
    );
  }

  /** Marks an approved order as sent to the supplier. */
  order(req: AppRequest, id: string): Promise<PurchaseOrder> {
    return this.scope.run(
      req,
      'procurement.manage',
      async (tx, ctx) => {
        await this.lock(tx, ctx, id, ['approved']);
        await tx.execute(
          sql`update purchase_orders set status = 'ordered', ordered_at = now() where id = ${id}::uuid`,
        );
        await this.audit(tx, ctx, 'purchase_order.ordered', id, {});
        return this.load(tx, ctx, id);
      },
      PROCUREMENT,
    );
  }

  /** Closes an order short: nothing more is expected. */
  close(req: AppRequest, id: string, reason: string): Promise<PurchaseOrder> {
    return this.scope.run(
      req,
      'procurement.manage',
      async (tx, ctx) => {
        await this.lock(tx, ctx, id, [...RECEIVABLE]);
        await this.assertNoDraftReceipts(tx, id);
        await tx.execute(sql`
          update purchase_orders set status = 'closed', closed_at = now(), status_reason = ${reason} where id = ${id}::uuid`);
        await this.audit(tx, ctx, 'purchase_order.closed', id, { reason });
        return this.load(tx, ctx, id);
      },
      PROCUREMENT,
    );
  }

  cancel(req: AppRequest, id: string, reason: string): Promise<PurchaseOrder> {
    return this.scope.run(
      req,
      'procurement.manage',
      async (tx, ctx) => {
        await this.lock(tx, ctx, id, ['draft', 'approved', 'ordered']);
        await this.assertNoDraftReceipts(tx, id);
        const posted = await tx.execute(
          sql`select 1 from goods_receipts where purchase_order_id = ${id}::uuid and status = 'posted' limit 1`,
        );
        if (posted.length > 0)
          throw new AppError('invalid_status', 'Goods were received on this order: close it instead.');
        await tx.execute(sql`
          update purchase_orders set status = 'cancelled', cancelled_at = now(), status_reason = ${reason}
          where id = ${id}::uuid`);
        await this.audit(tx, ctx, 'purchase_order.cancelled', id, { reason });
        return this.load(tx, ctx, id);
      },
      PROCUREMENT,
    );
  }

  private async assertNoDraftReceipts(tx: Tx, id: string) {
    const drafts = await tx.execute(
      sql`select 1 from goods_receipts where purchase_order_id = ${id}::uuid and status = 'draft' limit 1`,
    );
    if (drafts.length > 0)
      throw new AppError('invalid_status', 'Post or cancel the draft goods receipts of this order first.');
  }

  private async writeLines(tx: Tx, ctx: TenantCtx, id: string, supplierId: string, lines: LineInput[]) {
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
    const prices = await tx.execute<{ variant_id: string; unit_cost: string }>(sql`
      select variant_id, unit_cost from supplier_products
      where tenant_id = ${ctx.tenantId}::uuid and supplier_id = ${supplierId}::uuid`);
    const priceOf = new Map(prices.map((p) => [p.variant_id, Number(p.unit_cost)]));
    let total = 0;
    let sort = 0;
    for (const l of lines) {
      if (l.listingId) {
        // Livestock (ADR-029): whole heads at the cost per head entered on the order.
        const listing = listings.get(l.listingId)!;
        if (!listing.active) throw new AppError('validation_failed', `${listing.code} is archived.`);
        const lt = l.quantity * l.unitCost!;
        total += lt;
        await tx.execute(sql`
          insert into purchase_order_lines (tenant_id, purchase_order_id, listing_id, quantity, unit_cost, line_total, sort_order)
          values (${ctx.tenantId}::uuid, ${id}::uuid, ${listing.id}::uuid, ${l.quantity}::numeric, ${l.unitCost!}, ${lt}, ${sort++})`);
        continue;
      }
      const v = variants.get(l.variantId!)!;
      const cost = l.unitCost ?? priceOf.get(v.id);
      if (cost === undefined)
        throw new AppError(
          'validation_failed',
          `No cost for ${v.sku}: enter one or set the supplier's price.`,
          {
            variantId: v.id,
          },
        );
      const milli = toMilli(l.quantity);
      const lt = lineValue(milli, cost);
      total += lt;
      await tx.execute(sql`
        insert into purchase_order_lines (tenant_id, purchase_order_id, variant_id, quantity, unit_cost, line_total, sort_order)
        values (${ctx.tenantId}::uuid, ${id}::uuid, ${v.id}::uuid, ${qtyText(milli)}::numeric, ${cost}, ${lt}, ${sort++})`);
    }
    await tx.execute(sql`update purchase_orders set total = ${total} where id = ${id}::uuid`);
  }

  private async lock(tx: Tx, ctx: TenantCtx, id: string, statuses: readonly string[]) {
    const rows = await tx.execute<{ status: string; supplier_id: string; total: string }>(sql`
      select status, supplier_id, total from purchase_orders
      where tenant_id = ${ctx.tenantId}::uuid and id = ${id}::uuid for update`);
    const r = rows[0];
    if (!r) throw new AppError('not_found');
    if (!statuses.includes(r.status)) throw new AppError('invalid_status', undefined, { status: r.status });
    return { supplierId: r.supplier_id, total: Number(r.total) };
  }

  private audit(tx: Tx, ctx: TenantCtx, action: string, id: string, metadata: Record<string, unknown>) {
    return appendAudit(tx, {
      tenantId: ctx.tenantId,
      actorUserId: ctx.userId,
      action,
      entityType: 'purchase_order',
      entityId: id,
      metadata,
      ip: ctx.ip,
    });
  }

  private async load(tx: Tx, ctx: TenantCtx, id: string): Promise<PurchaseOrder> {
    const rows = await tx.execute<HeadRow>(
      sql`${headSelect} where po.tenant_id = ${ctx.tenantId}::uuid and po.id = ${id}::uuid`,
    );
    const r = rows[0];
    if (!r) throw new AppError('not_found');
    const lines = await tx.execute<{
      id: string;
      variant_id: string | null;
      listing_id: string | null;
      sku: string;
      product_name: string;
      variant_name: string | null;
      stock_unit: PurchaseOrder['lines'][number]['stockUnit'];
      track_expiry: boolean;
      supplier_sku: string | null;
      quantity: string;
      unit_cost: string;
      line_total: string;
      received_quantity: string;
      rejected_quantity: string;
    }>(sql`
      select pl.id, pl.variant_id, pl.listing_id, coalesce(v.sku, sl.code) as sku,
             coalesce(p.name, sl.name) as product_name, v.name as variant_name,
             coalesce(p.stock_unit, 'piece') as stock_unit, coalesce(p.track_expiry, false) as track_expiry,
             sp.supplier_sku, pl.quantity, pl.unit_cost, pl.line_total, pl.received_quantity, pl.rejected_quantity
      from purchase_order_lines pl
      join purchase_orders po on po.id = pl.purchase_order_id
      left join product_variants v on v.id = pl.variant_id
      left join products p on p.id = v.product_id
      left join species_listings sl on sl.id = pl.listing_id
      left join supplier_products sp on sp.supplier_id = po.supplier_id and sp.variant_id = pl.variant_id
      where pl.purchase_order_id = ${id}::uuid order by pl.sort_order, pl.id`);
    const { lineCount: _a, receivedShare: _b, ...rest } = head(r);
    return {
      ...rest,
      lines: lines.map((l) => ({
        id: l.id,
        variantId: l.variant_id,
        listingId: l.listing_id,
        sku: l.sku,
        productName: l.product_name,
        variantName: l.variant_name,
        stockUnit: l.stock_unit,
        trackExpiry: l.track_expiry,
        supplierSku: l.supplier_sku,
        quantity: Number(l.quantity),
        unitCost: Number(l.unit_cost),
        lineTotal: Number(l.line_total),
        receivedQuantity: Number(l.received_quantity),
        rejectedQuantity: Number(l.rejected_quantity),
      })),
    };
  }
}

interface HeadRow extends Record<string, unknown> {
  id: string;
  number: string;
  supplier_id: string;
  supplier_name: string;
  warehouse_id: string;
  warehouse_code: string;
  status: PurchaseOrder['status'];
  expected_date: string | null;
  note: string | null;
  currency: string;
  total: string;
  created_at: string;
  created_by: string | null;
  approved_at: string | null;
  approved_by: string | null;
  ordered_at: string | null;
  closed_at: string | null;
  status_reason: string | null;
  line_count: string;
  ordered_qty: string | null;
  received_qty: string | null;
}

const headSelect = sql`
  select po.id, po.number, po.supplier_id, s.name as supplier_name, po.warehouse_id, w.code as warehouse_code,
         po.status, po.expected_date::text as expected_date, po.note, po.currency, po.total, po.created_at,
         po.created_by, po.approved_at, po.approved_by, po.ordered_at, po.closed_at, po.status_reason,
         (select count(*) from purchase_order_lines pl where pl.purchase_order_id = po.id) as line_count,
         (select sum(pl.quantity) from purchase_order_lines pl where pl.purchase_order_id = po.id) as ordered_qty,
         (select sum(least(pl.received_quantity, pl.quantity)) from purchase_order_lines pl where pl.purchase_order_id = po.id) as received_qty
  from purchase_orders po
  join suppliers s on s.id = po.supplier_id
  join warehouses w on w.id = po.warehouse_id`;

const iso = (v: string | null) => (v === null ? null : new Date(v).toISOString());

function head(r: HeadRow): PurchaseOrderSummary {
  const ordered = Number(r.ordered_qty ?? 0);
  return {
    id: r.id,
    number: r.number,
    supplierId: r.supplier_id,
    supplierName: r.supplier_name,
    warehouseId: r.warehouse_id,
    warehouseCode: r.warehouse_code,
    status: r.status,
    expectedDate: r.expected_date,
    note: r.note,
    currency: r.currency,
    total: Number(r.total),
    createdAt: new Date(r.created_at).toISOString(),
    createdBy: r.created_by,
    approvedAt: iso(r.approved_at),
    approvedBy: r.approved_by,
    orderedAt: iso(r.ordered_at),
    closedAt: iso(r.closed_at),
    statusReason: r.status_reason,
    lineCount: Number(r.line_count),
    receivedShare: ordered > 0 ? Math.round((Number(r.received_qty ?? 0) / ordered) * 10000) / 10000 : 0,
  };
}

@Controller('purchase-orders')
export class PurchaseOrdersController {
  constructor(@Inject(PurchaseOrdersService) private readonly svc: PurchaseOrdersService) {}

  @Get()
  list(
    @Query(new ZodPipe(purchaseOrderQuery)) q: z.infer<typeof purchaseOrderQuery>,
    @Req() req: AppRequest,
  ) {
    return this.svc.list(req, q);
  }

  @Post()
  create(
    @Body(new ZodPipe(createPurchaseOrderRequest)) body: z.infer<typeof createPurchaseOrderRequest>,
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
    @Body(new ZodPipe(updatePurchaseOrderRequest)) body: z.infer<typeof updatePurchaseOrderRequest>,
    @Req() req: AppRequest,
  ) {
    return this.svc.update(req, id, body);
  }

  @Post(':id/approve')
  @HttpCode(200)
  approve(@Param('id', new ZodPipe(uuid)) id: string, @Req() req: AppRequest) {
    return this.svc.approve(req, id);
  }

  @Post(':id/order')
  @HttpCode(200)
  order(@Param('id', new ZodPipe(uuid)) id: string, @Req() req: AppRequest) {
    return this.svc.order(req, id);
  }

  @Post(':id/close')
  @HttpCode(200)
  close(
    @Param('id', new ZodPipe(uuid)) id: string,
    @Body(new ZodPipe(reasonRequest)) body: z.infer<typeof reasonRequest>,
    @Req() req: AppRequest,
  ) {
    return this.svc.close(req, id, body.reason);
  }

  @Post(':id/cancel')
  @HttpCode(200)
  cancel(
    @Param('id', new ZodPipe(uuid)) id: string,
    @Body(new ZodPipe(reasonRequest)) body: z.infer<typeof reasonRequest>,
    @Req() req: AppRequest,
  ) {
    return this.svc.cancel(req, id, body.reason);
  }
}
