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
  createSupplierRequest,
  setSupplierProductRequest,
  type Supplier,
  type SupplierPerformance,
  type SupplierProduct,
  supplierPerformanceQuery as performanceQuery,
  supplierProductQuery,
  supplierQuery,
  updateSupplierRequest,
  uuid,
} from '@abos/contracts';
import { appendAudit, type Tx } from '@abos/database';
import { sql } from 'drizzle-orm';
import type { z } from 'zod';
import { AppError } from '../common/errors.js';
import type { AppRequest } from '../common/request.js';
import { type TenantCtx, TenantScope } from '../common/tenant-scope.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { LedgerService, num, qtyText, toMilli } from '../inventory/ledger.js';

export const PROCUREMENT = { feature: 'procurement' } as const;
const likeOf = (q: string) => `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

/** The supplier, which must belong to the tenant (and be active unless allowArchived). */
export async function assertSupplier(
  tx: Tx,
  ctx: TenantCtx,
  id: string,
  opts: { allowArchived?: boolean } = {},
): Promise<{ id: string; name: string; paymentTermsDays: number }> {
  const rows = await tx.execute<{ id: string; name: string; status: string; payment_terms_days: number }>(
    sql`select id, name, status, payment_terms_days from suppliers where tenant_id = ${ctx.tenantId}::uuid and id = ${id}::uuid`,
  );
  const s = rows[0];
  if (!s) throw new AppError('not_found', 'Supplier not found.');
  if (s.status !== 'active' && !opts.allowArchived)
    throw new AppError('validation_failed', 'That supplier is archived.');
  return { id: s.id, name: s.name, paymentTermsDays: Number(s.payment_terms_days) };
}

/** Suppliers and their prices (spec §3.7: supplier directory, product prices, performance). */
@Injectable()
export class SuppliersService {
  constructor(
    @Inject(TenantScope) private readonly scope: TenantScope,
    @Inject(LedgerService) private readonly ledger: LedgerService,
  ) {}

  list(req: AppRequest, query: z.infer<typeof supplierQuery>) {
    return this.scope.run(
      req,
      'procurement.read',
      async (tx, ctx) => {
        const rows = await tx.execute<SupplierRow>(sql`
          ${supplierSelect}
          where s.tenant_id = ${ctx.tenantId}::uuid
            ${query.status ? sql`and s.status = ${query.status}` : sql``}
            ${query.q ? sql`and (s.name ilike ${likeOf(query.q)} or s.code ilike ${likeOf(query.q)} or s.contact_name ilike ${likeOf(query.q)})` : sql``}
          order by s.name, s.id limit 1000`);
        return { items: rows.map(toSupplier) };
      },
      PROCUREMENT,
    );
  }

  get(req: AppRequest, id: string): Promise<Supplier> {
    return this.scope.run(req, 'procurement.read', (tx, ctx) => this.load(tx, ctx, id), PROCUREMENT);
  }

  create(req: AppRequest, input: z.infer<typeof createSupplierRequest>): Promise<Supplier> {
    return this.scope.run(req, 'suppliers.manage', (tx, ctx) => this.createIn(tx, ctx, input), PROCUREMENT);
  }

  /** Creates a supplier inside the caller's transaction (also used by the spreadsheet import). */
  async createIn(tx: Tx, ctx: TenantCtx, input: z.infer<typeof createSupplierRequest>): Promise<Supplier> {
    const rows = await tx.execute<{ id: string }>(sql`
      insert into suppliers (tenant_id, code, name, contact_name, email, phone, address, tax_id,
                             payment_terms_days, lead_time_days, notes)
      values (${ctx.tenantId}::uuid, ${input.code}, ${input.name}, ${input.contactName ?? null},
              ${input.email ?? null}, ${input.phone ?? null}, ${input.address ?? null}, ${input.taxId ?? null},
              ${input.paymentTermsDays}, ${input.leadTimeDays ?? null}, ${input.notes ?? null})
      returning id`);
    const id = rows[0]!.id;
    await this.audit(tx, ctx, 'supplier.created', id, { code: input.code, name: input.name });
    return this.load(tx, ctx, id);
  }

  update(req: AppRequest, id: string, input: z.infer<typeof updateSupplierRequest>): Promise<Supplier> {
    return this.scope.run(
      req,
      'suppliers.manage',
      async (tx, ctx) => {
        await assertSupplier(tx, ctx, id, { allowArchived: true });
        const cols: Record<string, string> = {
          name: 'name',
          contactName: 'contact_name',
          email: 'email',
          phone: 'phone',
          address: 'address',
          taxId: 'tax_id',
          paymentTermsDays: 'payment_terms_days',
          leadTimeDays: 'lead_time_days',
          notes: 'notes',
          status: 'status',
        };
        const sets = Object.entries(input)
          .filter(([k, v]) => v !== undefined && cols[k])
          .map(([k, v]) => sql`${sql.identifier(cols[k]!)} = ${v as string | number | null}`);
        if (sets.length > 0)
          await tx.execute(sql`update suppliers set ${sql.join(sets, sql`, `)} where id = ${id}::uuid`);
        await this.audit(tx, ctx, 'supplier.updated', id, { fields: Object.keys(input) });
        return this.load(tx, ctx, id);
      },
      PROCUREMENT,
    );
  }

  products(req: AppRequest, supplierId: string) {
    return this.scope.run(
      req,
      'procurement.read',
      async (tx, ctx) => {
        await assertSupplier(tx, ctx, supplierId, { allowArchived: true });
        const rows = await tx.execute<ProductRow>(
          sql`${productSelect} where sp.tenant_id = ${ctx.tenantId}::uuid and sp.supplier_id = ${supplierId}::uuid order by p.name, v.sku`,
        );
        return { items: rows.map(toSupplierProduct) };
      },
      PROCUREMENT,
    );
  }

  byVariant(req: AppRequest, variantId: string) {
    return this.scope.run(
      req,
      'procurement.read',
      async (tx, ctx) => {
        const rows = await tx.execute<ProductRow>(sql`
          ${productSelect} where sp.tenant_id = ${ctx.tenantId}::uuid and sp.variant_id = ${variantId}::uuid
          order by sp.preferred desc, sp.unit_cost, s.name`);
        return { items: rows.map(toSupplierProduct) };
      },
      PROCUREMENT,
    );
  }

  setProduct(
    req: AppRequest,
    supplierId: string,
    input: z.infer<typeof setSupplierProductRequest>,
  ): Promise<SupplierProduct> {
    return this.scope.run(
      req,
      'suppliers.manage',
      (tx, ctx) => this.upsertProduct(tx, ctx, supplierId, input),
      PROCUREMENT,
    );
  }

  /** Also used by the spreadsheet import. */
  async upsertProduct(
    tx: Tx,
    ctx: TenantCtx,
    supplierId: string,
    input: z.infer<typeof setSupplierProductRequest>,
  ): Promise<SupplierProduct> {
    await assertSupplier(tx, ctx, supplierId);
    await this.ledger.variants(tx, ctx, [input.variantId]);
    // One preferred supplier per variant: the new preference replaces the old.
    if (input.preferred)
      await tx.execute(sql`
        update supplier_products set preferred = false
        where tenant_id = ${ctx.tenantId}::uuid and variant_id = ${input.variantId}::uuid and preferred
          and supplier_id <> ${supplierId}::uuid`);
    const moq = input.minOrderQuantity === null ? null : qtyText(toMilli(input.minOrderQuantity));
    const rows = await tx.execute<{ id: string }>(sql`
      insert into supplier_products (tenant_id, supplier_id, variant_id, supplier_sku, unit_cost, min_order_quantity,
                                     lead_time_days, preferred)
      values (${ctx.tenantId}::uuid, ${supplierId}::uuid, ${input.variantId}::uuid, ${input.supplierSku},
              ${input.unitCost}, ${moq}::numeric, ${input.leadTimeDays}, ${input.preferred})
      on conflict (tenant_id, supplier_id, variant_id) do update set
        supplier_sku = excluded.supplier_sku, unit_cost = excluded.unit_cost,
        min_order_quantity = excluded.min_order_quantity, lead_time_days = excluded.lead_time_days,
        preferred = excluded.preferred
      returning id`);
    const id = rows[0]!.id;
    await this.audit(tx, ctx, 'supplier.product_set', supplierId, {
      variantId: input.variantId,
      unitCost: input.unitCost,
      preferred: input.preferred,
    });
    const out = await tx.execute<ProductRow>(sql`${productSelect} where sp.id = ${id}::uuid`);
    return toSupplierProduct(out[0]!);
  }

  removeProduct(req: AppRequest, supplierId: string, variantId: string) {
    return this.scope.run(
      req,
      'suppliers.manage',
      async (tx, ctx) => {
        const rows = await tx.execute(sql`
          delete from supplier_products
          where tenant_id = ${ctx.tenantId}::uuid and supplier_id = ${supplierId}::uuid and variant_id = ${variantId}::uuid
          returning id`);
        if (rows.length === 0) throw new AppError('not_found');
        await this.audit(tx, ctx, 'supplier.product_removed', supplierId, { variantId });
      },
      PROCUREMENT,
    );
  }

  performance(req: AppRequest, supplierId: string, days: number): Promise<SupplierPerformance> {
    return this.scope.run(
      req,
      'procurement.read',
      async (tx, ctx) => {
        await assertSupplier(tx, ctx, supplierId, { allowArchived: true });
        const since = sql`now() - make_interval(days => ${days})`;
        const rows = await tx.execute<{
          pos: string;
          receipts: string;
          on_time: string | null;
          with_date: string;
          fill_received: string | null;
          fill_ordered: string | null;
          accepted: string | null;
          rejected: string | null;
          returned: string | null;
          lead: string | null;
          purchased: string | null;
          last_receipt: string | null;
          doa: string | null;
          doa_value: string | null;
          doa_base: string | null;
        }>(sql`
          with r as (
            select gr.*, po.expected_date, coalesce(po.ordered_at, po.approved_at) as ordered_at
            from goods_receipts gr left join purchase_orders po on po.id = gr.purchase_order_id
            where gr.tenant_id = ${ctx.tenantId}::uuid and gr.supplier_id = ${supplierId}::uuid
              and gr.status = 'posted' and gr.posted_at >= ${since}),
          l as (select rl.* from goods_receipt_lines rl join r on r.id = rl.receipt_id),
          done as (
            select pl.* from purchase_order_lines pl join purchase_orders po on po.id = pl.purchase_order_id
            where po.tenant_id = ${ctx.tenantId}::uuid and po.supplier_id = ${supplierId}::uuid
              and po.status in ('received', 'closed') and po.updated_at >= ${since})
          select
            (select count(*) from purchase_orders po where po.tenant_id = ${ctx.tenantId}::uuid
               and po.supplier_id = ${supplierId}::uuid and po.status <> 'cancelled' and po.created_at >= ${since}) as pos,
            (select count(*) from r) as receipts,
            (select count(*) filter (where (r.posted_at at time zone t.timezone)::date <= r.expected_date)
               from r join tenants t on t.id = r.tenant_id where r.expected_date is not null) as on_time,
            (select count(*) from r where r.expected_date is not null) as with_date,
            (select sum(received_quantity) from done) as fill_received,
            (select sum(quantity) from done) as fill_ordered,
            (select sum(received_quantity) from l) as accepted,
            (select sum(rejected_quantity) from l) as rejected,
            (select sum(prl.quantity) from purchase_return_lines prl join purchase_returns pr on pr.id = prl.return_id
               where pr.tenant_id = ${ctx.tenantId}::uuid and pr.supplier_id = ${supplierId}::uuid and pr.created_at >= ${since}) as returned,
            (select avg(extract(epoch from (r.posted_at - r.ordered_at)) / 86400) from r where r.ordered_at is not null) as lead,
            (select sum(goods_total) from r) as purchased,
            (select max(posted_at) from r) as last_receipt,
            (select sum(dead_on_arrival) from l where listing_id is not null) as doa,
            (select sum(dead_on_arrival * unit_cost) from l where listing_id is not null) as doa_value,
            (select sum(received_quantity + rejected_quantity + dead_on_arrival) from l
               where listing_id is not null) as doa_base`);
        const r = rows[0]!;
        const ratio = (a: string | null, b: string | null | number) => {
          const d = Number(b ?? 0);
          return d > 0 ? Math.round((Number(a ?? 0) / d) * 10000) / 10000 : null;
        };
        const accepted = Number(r.accepted ?? 0);
        const rejected = Number(r.rejected ?? 0);
        return {
          supplierId,
          days,
          purchaseOrders: Number(r.pos),
          receipts: Number(r.receipts),
          onTimeRate: ratio(r.on_time, r.with_date),
          fillRate: ratio(r.fill_received, r.fill_ordered),
          rejectRate: ratio(String(rejected), accepted + rejected),
          returnRate: ratio(r.returned, accepted),
          averageLeadTimeDays: r.lead === null ? null : Math.round(Number(r.lead) * 10) / 10,
          purchasedValue: Number(r.purchased ?? 0),
          currency: await this.ledger.currency(tx, ctx),
          lastReceiptAt: r.last_receipt === null ? null : new Date(r.last_receipt).toISOString(),
          deadOnArrival: Number(r.doa ?? 0),
          deadOnArrivalRate: ratio(r.doa, r.doa_base),
          deadOnArrivalValue: Number(r.doa_value ?? 0),
        };
      },
      PROCUREMENT,
    );
  }

  private async load(tx: Tx, ctx: TenantCtx, id: string): Promise<Supplier> {
    const rows = await tx.execute<SupplierRow>(
      sql`${supplierSelect} where s.tenant_id = ${ctx.tenantId}::uuid and s.id = ${id}::uuid`,
    );
    if (!rows[0]) throw new AppError('not_found');
    return toSupplier(rows[0]);
  }

  private audit(tx: Tx, ctx: TenantCtx, action: string, id: string, metadata: Record<string, unknown>) {
    return appendAudit(tx, {
      tenantId: ctx.tenantId,
      actorUserId: ctx.userId,
      action,
      entityType: 'supplier',
      entityId: id,
      metadata,
      ip: ctx.ip,
    });
  }
}

interface SupplierRow extends Record<string, unknown> {
  id: string;
  code: string;
  name: string;
  contact_name: string | null;
  email: string | null;
  phone: string | null;
  address: string | null;
  tax_id: string | null;
  payment_terms_days: number;
  lead_time_days: number | null;
  notes: string | null;
  status: Supplier['status'];
  product_count: string;
  created_at: string;
  updated_at: string;
}
const supplierSelect = sql`
  select s.*, (select count(*) from supplier_products sp where sp.supplier_id = s.id) as product_count
  from suppliers s`;
function toSupplier(r: SupplierRow): Supplier {
  return {
    id: r.id,
    code: r.code,
    name: r.name,
    contactName: r.contact_name,
    email: r.email,
    phone: r.phone,
    address: r.address,
    taxId: r.tax_id,
    paymentTermsDays: Number(r.payment_terms_days),
    leadTimeDays: r.lead_time_days === null ? null : Number(r.lead_time_days),
    notes: r.notes,
    status: r.status,
    productCount: Number(r.product_count),
    createdAt: new Date(r.created_at).toISOString(),
    updatedAt: new Date(r.updated_at).toISOString(),
  };
}

interface ProductRow extends Record<string, unknown> {
  id: string;
  supplier_id: string;
  supplier_code: string;
  supplier_name: string;
  variant_id: string;
  sku: string;
  product_name: string;
  variant_name: string | null;
  supplier_sku: string | null;
  unit_cost: string;
  min_order_quantity: string | null;
  lead_time_days: number | null;
  preferred: boolean;
  last_cost: string | null;
  last_at: string | null;
  updated_at: string;
}
const productSelect = sql`
  select sp.id, sp.supplier_id, s.code as supplier_code, s.name as supplier_name, sp.variant_id, v.sku,
         p.name as product_name, v.name as variant_name, sp.supplier_sku, sp.unit_cost, sp.min_order_quantity,
         sp.lead_time_days, sp.preferred, sp.updated_at, last.unit_cost as last_cost, last.posted_at as last_at
  from supplier_products sp
  join suppliers s on s.id = sp.supplier_id
  join product_variants v on v.id = sp.variant_id
  join products p on p.id = v.product_id
  left join lateral (
    select rl.unit_cost, gr.posted_at from goods_receipt_lines rl join goods_receipts gr on gr.id = rl.receipt_id
    where gr.supplier_id = sp.supplier_id and rl.variant_id = sp.variant_id and gr.status = 'posted'
      and rl.received_quantity > 0
    order by gr.posted_at desc, rl.id desc limit 1) last on true`;
function toSupplierProduct(r: ProductRow): SupplierProduct {
  return {
    id: r.id,
    supplierId: r.supplier_id,
    supplierCode: r.supplier_code,
    supplierName: r.supplier_name,
    variantId: r.variant_id,
    sku: r.sku,
    productName: r.product_name,
    variantName: r.variant_name,
    supplierSku: r.supplier_sku,
    unitCost: Number(r.unit_cost),
    minOrderQuantity: num(r.min_order_quantity),
    leadTimeDays: r.lead_time_days === null ? null : Number(r.lead_time_days),
    preferred: r.preferred,
    lastReceivedCost: num(r.last_cost),
    lastReceivedAt: r.last_at === null ? null : new Date(r.last_at).toISOString(),
    updatedAt: new Date(r.updated_at).toISOString(),
  };
}

@Controller()
export class SuppliersController {
  constructor(@Inject(SuppliersService) private readonly svc: SuppliersService) {}

  @Get('suppliers')
  list(@Query(new ZodPipe(supplierQuery)) q: z.infer<typeof supplierQuery>, @Req() req: AppRequest) {
    return this.svc.list(req, q);
  }

  @Post('suppliers')
  create(
    @Body(new ZodPipe(createSupplierRequest)) body: z.infer<typeof createSupplierRequest>,
    @Req() req: AppRequest,
  ) {
    return this.svc.create(req, body);
  }

  @Get('suppliers/:id')
  get(@Param('id', new ZodPipe(uuid)) id: string, @Req() req: AppRequest) {
    return this.svc.get(req, id);
  }

  @Patch('suppliers/:id')
  update(
    @Param('id', new ZodPipe(uuid)) id: string,
    @Body(new ZodPipe(updateSupplierRequest)) body: z.infer<typeof updateSupplierRequest>,
    @Req() req: AppRequest,
  ) {
    return this.svc.update(req, id, body);
  }

  @Get('suppliers/:id/products')
  products(@Param('id', new ZodPipe(uuid)) id: string, @Req() req: AppRequest) {
    return this.svc.products(req, id);
  }

  @Post('suppliers/:id/products')
  setProduct(
    @Param('id', new ZodPipe(uuid)) id: string,
    @Body(new ZodPipe(setSupplierProductRequest)) body: z.infer<typeof setSupplierProductRequest>,
    @Req() req: AppRequest,
  ) {
    return this.svc.setProduct(req, id, body);
  }

  @Delete('suppliers/:id/products/:variantId')
  @HttpCode(204)
  async removeProduct(
    @Param('id', new ZodPipe(uuid)) id: string,
    @Param('variantId', new ZodPipe(uuid)) variantId: string,
    @Req() req: AppRequest,
  ) {
    await this.svc.removeProduct(req, id, variantId);
  }

  @Get('suppliers/:id/performance')
  performance(
    @Param('id', new ZodPipe(uuid)) id: string,
    @Query(new ZodPipe(performanceQuery)) q: z.infer<typeof performanceQuery>,
    @Req() req: AppRequest,
  ) {
    return this.svc.performance(req, id, q.days);
  }

  @Get('supplier-products')
  byVariant(
    @Query(new ZodPipe(supplierProductQuery)) q: z.infer<typeof supplierProductQuery>,
    @Req() req: AppRequest,
  ) {
    return this.svc.byVariant(req, q.variantId);
  }
}
