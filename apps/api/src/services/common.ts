import { type ServiceLine, type ServiceLineInput, serviceLineAmount } from '@abos/contracts';
import { appendAudit, type Tx } from '@abos/database';
import { sql } from 'drizzle-orm';
import { AppError } from '../common/errors.js';
import type { TenantCtx } from '../common/tenant-scope.js';
import { qtyText, toMilli } from '../inventory/ledger.js';

/** Aquarium services (spec §3.9) are the `services` plan feature (ADR-038). */
export const SERVICES = { feature: 'services' } as const;
export const SERVICES_READ = ['services.read', 'services.manage', 'services.perform'] as const;
export const SERVICES_WORK = ['services.perform', 'services.manage'] as const;

export const iso = (v: string | Date) => new Date(v).toISOString();
export const isoOrNull = (v: string | Date | null) => (v === null ? null : iso(v));
export const num = (v: string | number | null) => (v === null ? null : Number(v));

export async function serviceAudit(
  tx: Tx,
  ctx: TenantCtx,
  action: string,
  entityType: string,
  entityId: string,
  metadata: Record<string, unknown> = {},
): Promise<void> {
  await appendAudit(tx, {
    tenantId: ctx.tenantId,
    actorUserId: ctx.userId,
    action,
    entityType,
    entityId,
    metadata,
    ip: ctx.ip,
  });
}

export async function nextNumber(tx: Tx, kind: string, prefix: string): Promise<string> {
  const rows = await tx.execute<{ n: string }>(sql`select app_next_number(${kind}, ${prefix}) as n`);
  return rows[0]!.n;
}

/** Today in the tenant's time zone (YYYY-MM-DD). */
export async function serviceToday(tx: Tx, ctx: Pick<TenantCtx, 'tenantId'>): Promise<string> {
  const rows = await tx.execute<{ d: string }>(
    sql`select app_service_today(${ctx.tenantId}::uuid)::text as d`,
  );
  return rows[0]!.d;
}

export async function tenantCurrency(tx: Tx, ctx: Pick<TenantCtx, 'tenantId'>): Promise<string> {
  const rows = await tx.execute<{ c: string }>(
    sql`select base_currency as c from tenants where id = ${ctx.tenantId}::uuid`,
  );
  return rows[0]!.c;
}

/** Whether a member of the caller's tenant holds a permission (owners hold all). */
export async function memberHas(
  tx: Tx,
  ctx: TenantCtx,
  userId: string,
  permission: string,
): Promise<boolean> {
  const rows = await tx.execute<{ ok: boolean }>(sql`
    select exists (select 1 from memberships m
      where m.tenant_id = ${ctx.tenantId}::uuid and m.user_id = ${userId}::uuid and m.status = 'active'
        and (m.is_owner or exists (select 1 from membership_roles mr join role_permissions rp on rp.role_id = mr.role_id
                                   where mr.membership_id = m.id and rp.permission_key = ${permission}))) as ok`);
  return rows[0]!.ok;
}

/** Technicians must be members who carry out services. */
export async function checkTechnicians(tx: Tx, ctx: TenantCtx, ids: readonly string[]): Promise<void> {
  for (const id of ids)
    if (!(await memberHas(tx, ctx, id, 'services.perform')))
      throw new AppError('validation_failed', 'A technician must be a member who carries out services.', {
        userId: id,
      });
}

export async function checkCustomer(tx: Tx, ctx: TenantCtx, id: string): Promise<void> {
  const rows = await tx.execute<{ status: string }>(sql`
    select status from customers where tenant_id = ${ctx.tenantId}::uuid and id = ${id}::uuid`);
  if (!rows[0]) throw new AppError('not_found', 'Customer not found.');
  if (rows[0].status !== 'active') throw new AppError('validation_failed', 'This customer is archived.');
}

export async function checkAddress(tx: Tx, ctx: TenantCtx, customerId: string, addressId: string | null) {
  if (addressId === null) return;
  const rows = await tx.execute(sql`
    select 1 from customer_addresses
    where tenant_id = ${ctx.tenantId}::uuid and id = ${addressId}::uuid and customer_id = ${customerId}::uuid`);
  if (rows.length === 0) throw new AppError('not_found', "The address is not one of this customer's.");
}

export async function checkBranch(tx: Tx, ctx: TenantCtx, branchId: string | null) {
  if (branchId === null) return;
  const rows = await tx.execute(sql`
    select 1 from branches where tenant_id = ${ctx.tenantId}::uuid and id = ${branchId}::uuid`);
  if (rows.length === 0) throw new AppError('not_found', 'Branch not found.');
}

export async function checkWarehouse(tx: Tx, ctx: TenantCtx, warehouseId: string | null) {
  if (warehouseId === null) return;
  const rows = await tx.execute<{ status: string }>(sql`
    select status from warehouses where tenant_id = ${ctx.tenantId}::uuid and id = ${warehouseId}::uuid`);
  if (!rows[0]) throw new AppError('not_found', 'Stock location not found.');
  if (rows[0].status !== 'active')
    throw new AppError('validation_failed', 'This stock location is archived.');
}

/** A service aquarium of the customer (active). */
export async function checkAquarium(
  tx: Tx,
  ctx: TenantCtx,
  customerId: string,
  aquariumId: string | null,
): Promise<{ addressId: string | null } | null> {
  if (aquariumId === null) return null;
  const rows = await tx.execute<{ customer_id: string; status: string; address_id: string | null }>(sql`
    select customer_id, status, address_id from service_aquariums
    where tenant_id = ${ctx.tenantId}::uuid and id = ${aquariumId}::uuid`);
  const a = rows[0];
  if (!a || a.customer_id !== customerId)
    throw new AppError('not_found', "The aquarium is not one of this customer's.");
  if (a.status !== 'active') throw new AppError('validation_failed', 'This aquarium is retired.');
  return { addressId: a.address_id };
}

/** One line ready to store: variant, description, quantity in thousandths and agreed price. */
export interface ResolvedLine {
  variantId: string;
  description: string;
  milli: number;
  unitPrice: number;
  materialId?: string | null;
}

/**
 * Resolves quotation, bill or contract lines against the catalog: active variants only, the
 * description defaults to the catalog name and the price to the branch price (VAT-inclusive).
 */
export async function resolveLines(
  tx: Tx,
  ctx: TenantCtx,
  branchId: string | null,
  inputs: readonly ServiceLineInput[],
): Promise<ResolvedLine[]> {
  if (inputs.length === 0) return [];
  const ids = [...new Set(inputs.map((l) => l.variantId))];
  const rows = await tx.execute<{
    id: string;
    sku: string;
    name: string;
    price: string;
    active: boolean;
  }>(sql`
    select v.id, v.sku, case when v.name is null then p.name else p.name || ' ' || v.name end as name,
           coalesce(bp.price, v.price) as price, (v.status = 'active' and p.status = 'active') as active
    from product_variants v join products p on p.id = v.product_id
    left join variant_branch_prices bp on bp.variant_id = v.id and bp.branch_id = ${branchId}::uuid
    where v.tenant_id = ${ctx.tenantId}::uuid and v.id in (${sql.join(
      ids.map((i) => sql`${i}::uuid`),
      sql`, `,
    )})`);
  const byId = new Map(rows.map((r) => [r.id, r]));
  return inputs.map((l) => {
    const v = byId.get(l.variantId);
    if (!v) throw new AppError('not_found', 'A catalog item was not found.', { variantId: l.variantId });
    if (!v.active) throw new AppError('validation_failed', `${v.sku} is archived.`, { sku: v.sku });
    return {
      variantId: v.id,
      description: (l.description ?? v.name).slice(0, 200),
      milli: toMilli(l.quantity),
      unitPrice: l.unitPrice ?? Number(v.price),
    };
  });
}

export const linesTotal = (lines: readonly ResolvedLine[]) =>
  lines.reduce((s, l) => s + serviceLineAmount(l.milli / 1000, l.unitPrice), 0);

type LineTable =
  | { table: 'service_quotation_lines'; parent: 'quotation_id' }
  | { table: 'service_contract_lines'; parent: 'contract_id' }
  | { table: 'service_bill_lines'; parent: 'bill_id' };

export async function insertLines(
  tx: Tx,
  ctx: TenantCtx,
  t: LineTable,
  parentId: string,
  lines: readonly ResolvedLine[],
): Promise<void> {
  for (const [i, l] of lines.entries()) {
    if (t.table === 'service_bill_lines')
      await tx.execute(sql`
        insert into service_bill_lines (tenant_id, bill_id, material_id, variant_id, line_no, description, quantity, unit_price)
        values (${ctx.tenantId}::uuid, ${parentId}::uuid, ${l.materialId ?? null}::uuid, ${l.variantId}::uuid, ${i + 1},
                ${l.description}, ${qtyText(l.milli)}::numeric, ${l.unitPrice})`);
    else
      await tx.execute(sql`
        insert into ${sql.raw(t.table)} (tenant_id, ${sql.raw(t.parent)}, variant_id, line_no, description, quantity, unit_price)
        values (${ctx.tenantId}::uuid, ${parentId}::uuid, ${l.variantId}::uuid, ${i + 1}, ${l.description},
                ${qtyText(l.milli)}::numeric, ${l.unitPrice})`);
  }
}

export async function deleteLines(tx: Tx, ctx: TenantCtx, t: LineTable, parentId: string): Promise<void> {
  await tx.execute(sql`
    delete from ${sql.raw(t.table)} where tenant_id = ${ctx.tenantId}::uuid and ${sql.raw(t.parent)} = ${parentId}::uuid`);
}

export async function linesOf(
  tx: Tx,
  ctx: Pick<TenantCtx, 'tenantId'>,
  t: LineTable,
  parentId: string,
): Promise<ServiceLine[]> {
  const rows = await tx.execute<{
    id: string;
    variant_id: string;
    sku: string;
    kind: 'product' | 'service';
    description: string;
    quantity: string;
    unit_price: string;
  }>(sql`
    select l.id, l.variant_id, v.sku, p.kind, l.description, l.quantity, l.unit_price
    from ${sql.raw(t.table)} l
    join product_variants v on v.id = l.variant_id
    join products p on p.id = v.product_id
    where l.tenant_id = ${ctx.tenantId}::uuid and l.${sql.raw(t.parent)} = ${parentId}::uuid
    order by l.line_no`);
  return rows.map((r) => ({
    id: r.id,
    variantId: r.variant_id,
    sku: r.sku,
    kind: r.kind,
    description: r.description,
    quantity: Number(r.quantity),
    unitPrice: Number(r.unit_price),
    amount: serviceLineAmount(Number(r.quantity), Number(r.unit_price)),
  }));
}

/** One line of an address, for lists and the technician's day. */
export const ADDRESS_TEXT = sql.raw(
  `concat_ws(', ', addr.line1, addr.line2, addr.city, addr.province, addr.postal_code)`,
);

/** Keyset cursor on a uuid v7 id (newest first). */
export function cursorId(cursor: string | undefined): string | null {
  if (cursor === undefined) return null;
  if (!/^[0-9a-f-]{36}$/i.test(cursor)) throw new AppError('validation_failed', 'Invalid cursor.');
  return cursor;
}
