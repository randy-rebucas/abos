import {
  BUSINESS_MAX_ROWS,
  BUSINESS_TOOLS,
  type BusinessTool,
  type BusinessToolResult,
  CASH_DUE_DAYS,
  type ToolCall,
} from '@abos/contracts';
import type { Tx } from '@abos/database';
import { type SQL, sql } from 'drizzle-orm';
import type { TenantCtx } from '../common/tenant-scope.js';

/**
 * The business assistant's analytics layer (spec §4.6; Milestone 9b; ADR-035): a fixed set of
 * read-only, parameterised queries, never SQL from a model. Each runs in the caller's tenant
 * transaction under row-level security, and only after `allowedTools` has checked the permission and
 * plan features of the report it stands for. Amounts are integer minor units.
 */

const n = (v: string | number | null | undefined) => Number(v ?? 0);
const pct = (part: number, whole: number) => (whole === 0 ? null : Math.round((part / whole) * 1000) / 10);

/** The tools the caller may use now: one of the permissions and every plan feature of each. */
export async function allowedTools(tx: Tx): Promise<BusinessTool[]> {
  const out: BusinessTool[] = [];
  for (const [tool, def] of Object.entries(BUSINESS_TOOLS) as [
    BusinessTool,
    (typeof BUSINESS_TOOLS)[BusinessTool],
  ][]) {
    const rows = await tx.execute<{ ok: boolean }>(sql`
      select (${sql.join(
        def.permissions.map((p) => sql`app_has_permission(${p})`),
        sql` or `,
      )}) and ${sql.join(
        def.features.map((f) => sql`app_has_feature(${f})`),
        sql` and `,
      )} as ok`);
    if (rows[0]?.ok) out.push(tool);
  }
  return out;
}

/** Branches the caller may see, for the planner and the branch parameter. */
export async function visibleBranches(tx: Tx, ctx: TenantCtx) {
  return tx.execute<{ id: string; code: string; name: string }>(sql`
    select id, code, name from branches
    where tenant_id = ${ctx.tenantId}::uuid and status = 'active' and app_branch_visible(id)
    order by code`);
}

export async function tenantToday(tx: Tx, ctx: TenantCtx): Promise<string> {
  return (
    await tx.execute<{ d: string }>(
      sql`select (now() at time zone t.timezone)::date::text as d from tenants t where t.id = ${ctx.tenantId}::uuid`,
    )
  )[0]!.d;
}

const DATE_FMT = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  timeZone: 'UTC',
});
const day = (d: string) => DATE_FMT.format(new Date(`${d}T00:00:00Z`));

interface RunContext {
  ctx: TenantCtx;
  currency: string;
  today: string;
  branchName: (id: string | null) => string;
}

type Built = Omit<BusinessToolResult, 'id' | 'tool' | 'title' | 'currency' | 'href'>;

/** Runs one validated call. The caller has checked `allowedTools`. */
export async function runTool(
  tx: Tx,
  rc: RunContext,
  call: ToolCall,
  id: string,
): Promise<BusinessToolResult> {
  const built = await TOOLS[call.tool](tx, rc, call);
  const def = BUSINESS_TOOLS[call.tool];
  return { id, tool: call.tool, title: def.name, currency: rc.currency, href: def.href, ...built };
}

export async function runContext(tx: Tx, ctx: TenantCtx): Promise<RunContext> {
  const currency = (
    await tx.execute<{ c: string }>(
      sql`select base_currency as c from tenants where id = ${ctx.tenantId}::uuid`,
    )
  )[0]!.c;
  const branches = await visibleBranches(tx, ctx);
  const names = new Map(branches.map((b) => [b.id, `branch ${b.code} (${b.name})`]));
  return {
    ctx,
    currency,
    today: await tenantToday(tx, ctx),
    branchName: (id) => (id ? (names.get(id) ?? 'the branch chosen') : 'all branches'),
  };
}

const period = (c: ToolCall) => (c.from === c.to ? day(c.from) : `${day(c.from)} to ${day(c.to)}`);

function limitRows<T>(rows: T[]): { rows: T[]; truncated: boolean } {
  return { rows: rows.slice(0, BUSINESS_MAX_ROWS), truncated: rows.length > BUSINESS_MAX_ROWS };
}

const saleDay = sql.raw(`(s.sold_at at time zone coalesce(
  (select b.timezone from branches b where b.id = s.branch_id),
  (select t.timezone from tenants t where t.id = s.tenant_id)))::date`);

const TOOLS: Record<BusinessTool, (tx: Tx, rc: RunContext, c: ToolCall) => Promise<Built>> = {
  /** Livestock sales less the cost of the animals sold, by listing; returns netted against their sale. */
  async species_profitability(tx, rc, c) {
    const t = rc.ctx.tenantId;
    const rows = await tx.execute<{
      code: string;
      name: string;
      scientific_name: string | null;
      heads: string;
      revenue: string;
      cost: string;
    }>(sql`
      with lines as (
        select l.id, l.listing_id, l.quantity, l.net - l.vat as revenue
        from sale_lines l join sales s on s.tenant_id = l.tenant_id and s.id = l.sale_id
        where s.tenant_id = ${t}::uuid and s.status = 'completed' and app_pos_visible(s.branch_id)
          and l.batch_id is not null
          and ${saleDay} between ${c.from}::date and ${c.to}::date
          ${c.branchId ? sql`and s.branch_id = ${c.branchId}::uuid` : sql``}
      ),
      cost as (
        select m.source_line_id as line_id, -sum(m.value) as cost from livestock_movements m
        where m.tenant_id = ${t}::uuid and m.type = 'sale' and m.source_line_id in (select id from lines)
        group by 1
      ),
      returned as (
        select r.sale_line_id as line_id, sum(r.quantity) as quantity, sum(r.amount - r.vat) as amount
        from sale_return_lines r where r.tenant_id = ${t}::uuid and r.sale_line_id in (select id from lines)
        group by 1
      )
      select sl.code, sl.name, sl.scientific_name,
             sum(x.quantity - coalesce(r.quantity, 0)) as heads,
             sum(x.revenue - coalesce(r.amount, 0)) as revenue,
             sum(coalesce(k.cost, 0)) as cost
      from lines x
      join species_listings sl on sl.tenant_id = ${t}::uuid and sl.id = x.listing_id
      left join cost k on k.line_id = x.id
      left join returned r on r.line_id = x.id
      group by sl.id, sl.code, sl.name, sl.scientific_name`);
    const list = rows
      .map((r) => {
        const revenue = n(r.revenue);
        const cost = n(r.cost);
        return {
          listing: `${r.code} ${r.name}`,
          species: r.scientific_name,
          heads: n(r.heads),
          revenue,
          cost,
          profit: revenue - cost,
          margin: pct(revenue - cost, revenue),
        };
      })
      .sort((a, b) => b.profit - a.profit || a.listing.localeCompare(b.listing));
    const totals = list.reduce((s, r) => ({ revenue: s.revenue + r.revenue, cost: s.cost + r.cost }), {
      revenue: 0,
      cost: 0,
    });
    return {
      scope: `${period(c)}, ${rc.branchName(c.branchId)}`,
      facts: [
        { label: 'Livestock sales without VAT', value: totals.revenue, format: 'money' },
        { label: 'Cost of animals sold', value: totals.cost, format: 'money' },
        { label: 'Gross profit', value: totals.revenue - totals.cost, format: 'money' },
        { label: 'Species listings sold', value: list.length, format: 'number' },
      ],
      columns: [
        { key: 'listing', label: 'Listing', format: 'text' },
        { key: 'species', label: 'Species', format: 'text' },
        { key: 'heads', label: 'Heads sold', format: 'number' },
        { key: 'revenue', label: 'Sales without VAT', format: 'money' },
        { key: 'cost', label: 'Cost', format: 'money' },
        { key: 'profit', label: 'Gross profit', format: 'money' },
        { key: 'margin', label: 'Margin', format: 'percent' },
      ],
      ...limitRows(list),
      note: 'Returns are taken off the sale they came from. Returned animals are not restocked, so their cost stays.',
    };
  },

  /** Deaths recorded in the period per batch, against the heads the batch received. */
  async batch_mortality(tx, rc, c) {
    const t = rc.ctx.tenantId;
    const rows = await tx.execute<{
      number: string;
      listing: string;
      supplier: string | null;
      received: number;
      status: string;
      deaths: string;
      lost: string;
    }>(sql`
      select b.number, l.name as listing, s.name as supplier, b.quantity_received as received, b.status,
             sum(m.quantity) as deaths,
             coalesce(sum((select -sum(v.value) from livestock_movements v
                           where v.tenant_id = m.tenant_id and v.source_type = 'livestock_mortality'
                             and v.source_id = m.id and v.type = 'mortality')), 0) as lost
      from livestock_mortalities m
      join livestock_batches b on b.tenant_id = m.tenant_id and b.id = m.batch_id
      join species_listings l on l.tenant_id = b.tenant_id and l.id = b.listing_id
      join warehouses w on w.tenant_id = b.tenant_id and w.id = b.warehouse_id
      left join suppliers s on s.tenant_id = b.tenant_id and s.id = b.supplier_id
      where m.tenant_id = ${t}::uuid and m.voided_at is null
        and m.occurred_on between ${c.from}::date and ${c.to}::date
        ${c.branchId ? sql`and w.branch_id = ${c.branchId}::uuid` : sql``}
      group by b.id, b.number, l.name, s.name, b.quantity_received, b.status`);
    const list = rows
      .map((r) => ({
        batch: r.number,
        listing: r.listing,
        supplier: r.supplier,
        received: n(r.received),
        deaths: n(r.deaths),
        rate: pct(n(r.deaths), n(r.received)),
        lost: n(r.lost),
        status: r.status,
      }))
      .sort((a, b) => (b.rate ?? 0) - (a.rate ?? 0) || b.deaths - a.deaths || a.batch.localeCompare(b.batch));
    return {
      scope: `${period(c)}, ${rc.branchName(c.branchId)}`,
      facts: [
        { label: 'Deaths recorded', value: list.reduce((s, r) => s + r.deaths, 0), format: 'number' },
        { label: 'Value lost', value: list.reduce((s, r) => s + r.lost, 0), format: 'money' },
        { label: 'Batches with deaths', value: list.length, format: 'number' },
      ],
      columns: [
        { key: 'batch', label: 'Batch', format: 'text' },
        { key: 'listing', label: 'Listing', format: 'text' },
        { key: 'supplier', label: 'Supplier', format: 'text' },
        { key: 'received', label: 'Heads received', format: 'number' },
        { key: 'deaths', label: 'Deaths in period', format: 'number' },
        { key: 'rate', label: 'Deaths per heads received', format: 'percent' },
        { key: 'lost', label: 'Value lost', format: 'money' },
        { key: 'status', label: 'Status', format: 'text' },
      ],
      ...limitRows(list),
      note: 'Voided mortality records are not counted. The rate is deaths in the period divided by all heads the batch received.',
    };
  },

  /** Stock at or below its reorder level now. */
  async restock_candidates(tx, rc, c) {
    const t = rc.ctx.tenantId;
    const like = c.product ? `%${c.product.replace(/[\\%_]/g, (m) => `\\${m}`)}%` : null;
    const rows = await tx.execute<{
      sku: string;
      product: string;
      variant: string | null;
      warehouse: string;
      on_hand: string;
      reorder_level: string;
      reorder_quantity: string | null;
      supplier: string | null;
      supplier_cost: string | null;
    }>(sql`
      select pv.sku, p.name as product, pv.name as variant, w.code || ' ' || w.name as warehouse,
             b.on_hand, b.reorder_level, b.reorder_quantity, sp.supplier, sp.unit_cost as supplier_cost
      from inventory_balances b
      join product_variants pv on pv.tenant_id = b.tenant_id and pv.id = b.variant_id
      join products p on p.tenant_id = pv.tenant_id and p.id = pv.product_id
      join warehouses w on w.tenant_id = b.tenant_id and w.id = b.warehouse_id
      left join lateral (
        select s.name as supplier, x.unit_cost from supplier_products x
        join suppliers s on s.tenant_id = x.tenant_id and s.id = x.supplier_id
        where x.tenant_id = pv.tenant_id and x.variant_id = pv.id
        order by x.preferred desc, x.unit_cost, s.name limit 1) sp on true
      where b.tenant_id = ${t}::uuid and b.reorder_level is not null and b.on_hand <= b.reorder_level
        and pv.status = 'active' and p.status = 'active'
        ${c.branchId ? sql`and w.branch_id = ${c.branchId}::uuid` : sql``}
        ${like ? sql`and (p.name ilike ${like} or pv.sku ilike ${like} or pv.name ilike ${like})` : sql``}
      order by (b.on_hand / nullif(b.reorder_level, 0)) nulls first, p.name, pv.sku, w.code`);
    const list = rows.map((r) => {
      const onHand = n(r.on_hand);
      const level = n(r.reorder_level);
      return {
        sku: r.sku,
        product: r.variant ? `${r.product} (${r.variant})` : r.product,
        location: r.warehouse,
        onHand,
        reorderLevel: level,
        suggested: r.reorder_quantity !== null ? n(r.reorder_quantity) : Math.max(level - onHand, 1),
        supplier: r.supplier,
        supplierCost: r.supplier_cost === null ? null : n(r.supplier_cost),
      };
    });
    return {
      scope: `now (${day(rc.today)}), ${rc.branchName(c.branchId)}${c.product ? `, products matching "${c.product}"` : ''}`,
      facts: [
        { label: 'Items at or below reorder level', value: list.length, format: 'number' },
        { label: 'Out of stock', value: list.filter((r) => r.onHand <= 0).length, format: 'number' },
      ],
      columns: [
        { key: 'sku', label: 'SKU', format: 'text' },
        { key: 'product', label: 'Product', format: 'text' },
        { key: 'location', label: 'Stock location', format: 'text' },
        { key: 'onHand', label: 'On hand', format: 'number' },
        { key: 'reorderLevel', label: 'Reorder level', format: 'number' },
        { key: 'suggested', label: 'Suggested order', format: 'number' },
        { key: 'supplier', label: 'Preferred supplier', format: 'text' },
        { key: 'supplierCost', label: 'Supplier cost', format: 'money' },
      ],
      ...limitRows(list),
      note: 'Only stock with a reorder level set is checked. The suggested order is the reorder quantity, or what brings stock back to the level.',
    };
  },

  /** Unit costs per supplier on posted goods receipts, cheapest first per item. */
  async supplier_prices(tx, rc, c) {
    const t = rc.ctx.tenantId;
    const like = c.product ? `%${c.product.replace(/[\\%_]/g, (m) => `\\${m}`)}%` : null;
    const rows = await tx.execute<{
      item_key: string;
      item: string;
      supplier: string;
      avg_cost: string;
      last_cost: string;
      quantity: string;
      listed: string | null;
      suppliers: string;
    }>(sql`
      with r as (
        select coalesce(grl.variant_id, grl.listing_id) as item_key, grl.variant_id, grl.listing_id, gr.supplier_id,
               grl.unit_cost, grl.received_quantity as qty, gr.posted_at
        from goods_receipt_lines grl
        join goods_receipts gr on gr.tenant_id = grl.tenant_id and gr.id = grl.receipt_id
        where gr.tenant_id = ${t}::uuid and gr.status = 'posted' and grl.received_quantity > 0
          and (gr.posted_at at time zone (select timezone from tenants where id = ${t}::uuid))::date
              between ${c.from}::date and ${c.to}::date
      ),
      g as (
        select item_key, min(variant_id::text)::uuid as variant_id, min(listing_id::text)::uuid as listing_id, supplier_id,
               round(sum(unit_cost * qty) / sum(qty)) as avg_cost,
               (array_agg(unit_cost order by posted_at desc))[1] as last_cost, sum(qty) as quantity
        from r group by item_key, supplier_id
      )
      select g.item_key::text, coalesce(p.name || coalesce(' (' || pv.name || ')', ''), l.code || ' ' || l.name) as item,
             s.name as supplier, g.avg_cost, g.last_cost, g.quantity,
             (select x.unit_cost from supplier_products x
              where x.tenant_id = ${t}::uuid and x.variant_id = g.variant_id and x.supplier_id = g.supplier_id limit 1) as listed,
             count(*) over (partition by g.item_key) as suppliers
      from g
      join suppliers s on s.tenant_id = ${t}::uuid and s.id = g.supplier_id
      left join product_variants pv on pv.tenant_id = ${t}::uuid and pv.id = g.variant_id
      left join products p on p.tenant_id = ${t}::uuid and p.id = pv.product_id
      left join species_listings l on l.tenant_id = ${t}::uuid and l.id = g.listing_id
      where true ${like ? sql`and (p.name ilike ${like} or pv.sku ilike ${like} or l.name ilike ${like} or l.code ilike ${like})` : sql``}
      order by count(*) over (partition by g.item_key) desc, 2, g.avg_cost, s.name`);
    const cheapest = new Map<string, number>();
    for (const r of rows) {
      const best = cheapest.get(r.item_key);
      if (best === undefined || n(r.avg_cost) < best) cheapest.set(r.item_key, n(r.avg_cost));
    }
    const wins = new Map<string, number>();
    const list = rows.map((r) => {
      const isCheapest = n(r.suppliers) > 1 && n(r.avg_cost) === cheapest.get(r.item_key);
      if (isCheapest) wins.set(r.supplier, (wins.get(r.supplier) ?? 0) + 1);
      return {
        item: r.item,
        supplier: r.supplier,
        avgCost: n(r.avg_cost),
        lastCost: n(r.last_cost),
        quantity: n(r.quantity),
        listed: r.listed === null ? null : n(r.listed),
        cheapest: n(r.suppliers) > 1 ? (isCheapest ? 'cheapest' : '') : 'only supplier',
      };
    });
    const compared = new Set(rows.filter((r) => n(r.suppliers) > 1).map((r) => r.item_key)).size;
    return {
      scope: `goods received ${period(c)}${c.product ? `, items matching "${c.product}"` : ''}`,
      facts: [
        { label: 'Items bought from more than one supplier', value: compared, format: 'number' },
        ...[...wins.entries()]
          .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
          .slice(0, 5)
          .map(([supplier, count]) => ({
            label: `Items where ${supplier} was cheapest`,
            value: count,
            format: 'number' as const,
          })),
      ],
      columns: [
        { key: 'item', label: 'Item', format: 'text' },
        { key: 'supplier', label: 'Supplier', format: 'text' },
        { key: 'avgCost', label: 'Average unit cost', format: 'money' },
        { key: 'lastCost', label: 'Latest unit cost', format: 'money' },
        { key: 'quantity', label: 'Quantity received', format: 'number' },
        { key: 'listed', label: 'Listed cost', format: 'money' },
        { key: 'cheapest', label: 'Compared', format: 'text' },
      ],
      ...limitRows(list),
      note: 'Unit costs are from posted goods receipts, before landed costs. Items bought from one supplier only cannot be compared.',
    };
  },

  /** What customers owe on account now, by days past due. */
  async receivables_aging(tx, rc) {
    const t = rc.ctx.tenantId;
    const rows = await tx.execute<{ code: string; name: string; due_date: string | null; open: string }>(sql`
      select * from (
        select c.code, c.name, e.due_date::text as due_date, app_account_open(e.id) as open
        from customer_account_entries e join customers c on c.tenant_id = e.tenant_id and c.id = e.customer_id
        where e.tenant_id = ${t}::uuid and e.amount > 0 and e.kind in ('charge', 'opening', 'adjustment')
      ) x where x.open > 0`);
    const buckets = { current: 0, d1_30: 0, d31_60: 0, d61_90: 0, over_90: 0 };
    type Row = { customer: string } & typeof buckets & { total: number };
    const byCustomer = new Map<string, Row>();
    const bucketOf = (days: number): keyof typeof buckets =>
      days <= 0
        ? 'current'
        : days <= 30
          ? 'd1_30'
          : days <= 60
            ? 'd31_60'
            : days <= 90
              ? 'd61_90'
              : 'over_90';
    for (const r of rows) {
      const days = r.due_date
        ? Math.round(
            (Date.parse(`${rc.today}T00:00:00Z`) - Date.parse(`${r.due_date}T00:00:00Z`)) / 86_400_000,
          )
        : 0;
      const b = bucketOf(days);
      const key = `${r.code} ${r.name}`;
      const row = byCustomer.get(key) ?? {
        customer: key,
        current: 0,
        d1_30: 0,
        d31_60: 0,
        d61_90: 0,
        over_90: 0,
        total: 0,
      };
      row[b] += n(r.open);
      row.total += n(r.open);
      byCustomer.set(key, row);
      buckets[b] += n(r.open);
    }
    const list = [...byCustomer.values()].sort(
      (a, b) => b.total - a.total || a.customer.localeCompare(b.customer),
    );
    const total = list.reduce((s, r) => s + r.total, 0);
    return {
      scope: `as of ${day(rc.today)}`,
      facts: [
        { label: 'Total owed by customers', value: total, format: 'money' },
        { label: 'Not yet due', value: buckets.current, format: 'money' },
        { label: '1–30 days past due', value: buckets.d1_30, format: 'money' },
        { label: '31–60 days past due', value: buckets.d31_60, format: 'money' },
        { label: '61–90 days past due', value: buckets.d61_90, format: 'money' },
        { label: 'Over 90 days past due', value: buckets.over_90, format: 'money' },
        { label: 'Customers owing', value: list.length, format: 'number' },
      ],
      columns: [
        { key: 'customer', label: 'Customer', format: 'text' },
        { key: 'total', label: 'Owed', format: 'money' },
        { key: 'current', label: 'Not yet due', format: 'money' },
        { key: 'd1_30', label: '1–30 days', format: 'money' },
        { key: 'd31_60', label: '31–60 days', format: 'money' },
        { key: 'd61_90', label: '61–90 days', format: 'money' },
        { key: 'over_90', label: 'Over 90 days', format: 'money' },
      ],
      ...limitRows(list),
      note: null,
    };
  },

  /** Operating profit for the period, and the cash position now less bills due soon. */
  async cash_after_expenses(tx, rc, c) {
    const t = rc.ctx.tenantId;
    const pl = await tx.execute<{ subtype: string; net: string }>(sql`
      select a.subtype, sum(l.debit - l.credit) as net
      from journal_entry_lines l join gl_accounts a on a.id = l.account_id
      where l.tenant_id = ${t}::uuid and l.entry_date between ${c.from}::date and ${c.to}::date
        and a.subtype in ('revenue', 'cogs', 'operating_expense')
        ${c.branchId ? sql`and l.branch_id = ${c.branchId}::uuid` : sql``}
      group by a.subtype`);
    const sub = (k: string) => n(pl.find((r) => r.subtype === k)?.net);
    const revenue = -sub('revenue');
    const cogs = sub('cogs');
    const opex = sub('operating_expense');
    const cash = await tx.execute<{ code: string; name: string; balance: string }>(sql`
      select a.code, a.name, coalesce(sum(l.debit - l.credit), 0) as balance
      from gl_accounts a
      left join journal_entry_lines l on l.tenant_id = a.tenant_id and l.account_id = a.id and l.entry_date <= ${rc.today}::date
      where a.tenant_id = ${t}::uuid and a.subtype = 'cash'
      group by a.id, a.code, a.name
      order by a.code`);
    const dueBy = new Date(`${rc.today}T00:00:00Z`);
    dueBy.setUTCDate(dueBy.getUTCDate() + CASH_DUE_DAYS);
    const due: SQL = sql`${dueBy.toISOString().slice(0, 10)}::date`;
    const owed = (
      await tx.execute<{ invoices: string; bills: string }>(sql`
        select
          (select coalesce(sum(x.open), 0) from (
             select app_supplier_invoice_open(i.id) as open from supplier_invoices i
             where i.tenant_id = ${t}::uuid and i.status = 'recorded' and i.due_date <= ${due}) x) as invoices,
          (select coalesce(sum(e.amount), 0) from expenses e
           where e.tenant_id = ${t}::uuid and e.status = 'unpaid' and coalesce(e.due_date, e.expense_date) <= ${due}) as bills`)
    )[0]!;
    const cashTotal = cash.reduce((s, r) => s + n(r.balance), 0);
    const invoices = n(owed.invoices);
    const bills = n(owed.bills);
    return {
      scope: `profit ${period(c)}, ${rc.branchName(c.branchId)}; cash position as of ${day(rc.today)}, all branches`,
      facts: [
        { label: 'Sales (revenue)', value: revenue, format: 'money' },
        { label: 'Cost of sales', value: cogs, format: 'money' },
        { label: 'Gross profit', value: revenue - cogs, format: 'money' },
        { label: 'Operating expenses', value: opex, format: 'money' },
        { label: 'Operating profit', value: revenue - cogs - opex, format: 'money' },
        { label: 'Cash, bank and e-wallet now', value: cashTotal, format: 'money' },
        {
          label: `Supplier invoices due within ${CASH_DUE_DAYS} days (or overdue)`,
          value: invoices,
          format: 'money',
        },
        {
          label: `Expense bills due within ${CASH_DUE_DAYS} days (or overdue)`,
          value: bills,
          format: 'money',
        },
        { label: 'Cash left after those bills', value: cashTotal - invoices - bills, format: 'money' },
      ],
      columns: [
        { key: 'account', label: 'Cash account', format: 'text' },
        { key: 'balance', label: 'Balance now', format: 'money' },
      ],
      ...limitRows(cash.map((r) => ({ account: `${r.code} ${r.name}`, balance: n(r.balance) }))),
      note: 'Operating profit is from the books (accrual) and leaves out other income and expenses. The cash position is what the cash, bank and e-wallet accounts hold now.',
    };
  },
};
