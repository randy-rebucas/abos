import {
  ADJUSTMENT_REASONS,
  type AdjustmentReason,
  formatDocNo,
  type JournalSourceType,
  METHOD_ACCOUNTS,
  type SystemAccountKey,
} from '@abos/contracts';
import type { Tx } from '@abos/database';
import { sql } from 'drizzle-orm';
import type { TenantCtx } from '../common/tenant-scope.js';

/** Postings need only the tenant. */
type Ctx = Pick<TenantCtx, 'tenantId'>;

/**
 * Automatic journal entries (ADR-025). Each business document posts its entry in the transaction
 * that records it, through app_post_journal(), which refuses an unbalanced entry and applies the
 * month lock. The builders read the document back from the database, so an entry always matches
 * what was stored; stock values come from the inventory ledger's movements.
 *
 * Perpetual inventory: sales take stock to cost of sales at the movement value; receipts put it in
 * at line cost plus landed costs against "goods received, not invoiced" and accrued landed costs;
 * the supplier invoice clears those into accounts payable, with any difference to purchase price
 * variance.
 */

export interface PostLine {
  key?: SystemAccountKey;
  accountId?: string;
  debit?: number;
  credit?: number;
  branchId?: string | null;
  customerId?: string | null;
  supplierId?: string | null;
  memo?: string | null;
}

type Party = Pick<PostLine, 'branchId' | 'customerId' | 'supplierId' | 'memo'>;

/** A debit of `amount` (a negative amount is a credit). */
export function dr(account: SystemAccountKey | { id: string }, amount: number, party: Party = {}): PostLine {
  const target = typeof account === 'string' ? { key: account } : { accountId: account.id };
  return amount >= 0 ? { ...target, ...party, debit: amount } : { ...target, ...party, credit: -amount };
}
/** A credit of `amount` (a negative amount is a debit). */
export function cr(account: SystemAccountKey | { id: string }, amount: number, party: Party = {}): PostLine {
  return dr(account, -amount, party);
}

/** Nets lines that hit the same account for the same branch and party, and drops zeros. */
function net(lines: PostLine[]): PostLine[] {
  const out = new Map<string, PostLine & { amount: number }>();
  for (const l of lines) {
    const k = [
      l.key ?? '',
      l.accountId ?? '',
      l.branchId ?? '',
      l.customerId ?? '',
      l.supplierId ?? '',
      l.memo ?? '',
    ].join('|');
    const amount = (l.debit ?? 0) - (l.credit ?? 0);
    const cur = out.get(k);
    if (cur) cur.amount += amount;
    else out.set(k, { ...l, amount });
  }
  return [...out.values()]
    .filter((l) => l.amount !== 0)
    .map(({ amount, debit: _d, credit: _c, ...l }) =>
      amount > 0 ? { ...l, debit: amount, credit: 0 } : { ...l, debit: 0, credit: -amount },
    );
}

export interface JournalInput {
  sourceType: JournalSourceType;
  sourceId: string | null;
  event?: string;
  /** The document's business date (YYYY-MM-DD). */
  date: string;
  memo?: string | null;
  /** Refuse a date in a locked month instead of moving to the first open day. */
  strict?: boolean;
  lines: PostLine[];
}

/** Writes one journal entry; null when every line nets to zero. */
export async function postJournal(tx: Tx, j: JournalInput): Promise<string | null> {
  const doc = {
    sourceType: j.sourceType,
    sourceId: j.sourceId,
    event: j.event ?? 'post',
    date: j.date,
    memo: j.memo ?? null,
    strict: j.strict ?? false,
    lines: net(j.lines),
  };
  const rows = await tx.execute<{ id: string | null }>(
    sql`select app_post_journal(${JSON.stringify(doc)}::jsonb) as id`,
  );
  return rows[0]?.id ?? null;
}

/** The entry a document posted for an event, if any (callers need not hold finance.read). */
export async function journalIdOf(
  tx: Tx,
  sourceType: JournalSourceType,
  sourceId: string,
  event = 'post',
): Promise<string | null> {
  const rows = await tx.execute<{ id: string | null }>(
    sql`select app_journal_id(${sourceType}, ${sourceId}::uuid, ${event}) as id`,
  );
  return rows[0]?.id ?? null;
}

/** Reverses an entry exactly, as a new entry of the given source and event. */
export async function reverseJournal(
  tx: Tx,
  entryId: string,
  j: {
    sourceType: JournalSourceType;
    sourceId: string | null;
    event: string;
    date: string;
    memo?: string | null;
  },
): Promise<string | null> {
  const rows = await tx.execute<{ id: string | null }>(sql`
    select app_reverse_journal(${entryId}::uuid, ${j.sourceType}, ${j.sourceId}::uuid, ${j.event}, ${j.date}::date,
      ${j.memo ?? null}) as id`);
  return rows[0]?.id ?? null;
}

/** The business date of a moment in a branch's time zone (the tenant's without a branch). */
export async function businessDate(
  tx: Tx,
  ctx: Ctx,
  at: string | Date | null,
  branchId: string | null,
): Promise<string> {
  const ts = at === null ? sql`now()` : sql`${typeof at === 'string' ? at : at.toISOString()}::timestamptz`;
  const rows = await tx.execute<{ d: string }>(sql`
    select (${ts} at time zone coalesce(
      (select b.timezone from branches b where b.id = ${branchId}::uuid and b.tenant_id = ${ctx.tenantId}::uuid),
      (select t.timezone from tenants t where t.id = ${ctx.tenantId}::uuid)))::date::text as d`);
  return rows[0]!.d;
}

async function movementValue(
  tx: Tx,
  ctx: Ctx,
  sourceType: string,
  sourceId: string,
  types: string[],
): Promise<number> {
  const rows = await tx.execute<{ v: string }>(sql`
    select coalesce(sum(m.value), 0) as v from inventory_movements m
    where m.tenant_id = ${ctx.tenantId}::uuid and m.source_type = ${sourceType} and m.source_id = ${sourceId}::uuid
      and m.type in (${sql.join(
        types.map((t) => sql`${t}`),
        sql`, `,
      )})`);
  return Number(rows[0]!.v);
}

async function pointValue(tx: Tx, ctx: Ctx): Promise<number> {
  const rows = await tx.execute<{ v: string }>(
    sql`select point_value as v from loyalty_settings where tenant_id = ${ctx.tenantId}::uuid`,
  );
  return rows[0] ? Number(rows[0].v) : 0;
}

async function warehouseBranch(tx: Tx, ctx: Ctx, warehouseId: string): Promise<string | null> {
  const rows = await tx.execute<{ branch_id: string | null }>(
    sql`select branch_id from warehouses where tenant_id = ${ctx.tenantId}::uuid and id = ${warehouseId}::uuid`,
  );
  return rows[0]?.branch_id ?? null;
}

const methodAccount = (method: string): SystemAccountKey =>
  METHOD_ACCOUNTS[method as keyof typeof METHOD_ACCOUNTS] ?? 'cash_on_hand';

// POS ---------------------------------------------------------------------------------------------

/**
 * A completed sale: tenders in, sales (VAT-exclusive, after discounts) and output VAT out; stock
 * to cost of sales; points earned to the loyalty liability at the current point value.
 */
export async function postSale(tx: Tx, ctx: Ctx, saleId: string): Promise<void> {
  const rows = await tx.execute<{
    branch_id: string;
    customer_id: string | null;
    invoice_no: string;
    vatable_sales: string;
    vat_amount: string;
    vat_exempt_sales: string;
    zero_rated_sales: string;
    total: string;
    points_earned: string;
    sold_at: string;
  }>(sql`
    select s.branch_id, s.customer_id, s.invoice_no, s.vatable_sales, s.vat_amount, s.vat_exempt_sales,
           s.zero_rated_sales, s.total, s.points_earned, coalesce(s.sold_at, s.created_at) as sold_at
    from sales s where s.tenant_id = ${ctx.tenantId}::uuid and s.id = ${saleId}::uuid`);
  const s = rows[0]!;
  const branch = { branchId: s.branch_id };
  const customer = { ...branch, customerId: s.customer_id };
  const pays = await tx.execute<{ method: string; amount: string }>(sql`
    select method, sum(amount) as amount from sale_payments where sale_id = ${saleId}::uuid group by method`);
  const lines: PostLine[] = pays.map((p) =>
    dr(
      methodAccount(p.method),
      Number(p.amount),
      p.method === 'points' || p.method === 'account' ? customer : branch,
    ),
  );
  // Revenue is what the sale took less its output VAT. The VAT buckets (vatable, exempt, zero-rated)
  // are empty for a seller not registered for VAT, so they cannot be summed into revenue.
  const revenue = Number(s.total) - Number(s.vat_amount);
  lines.push(cr('sales', revenue, branch), cr('output_vat', Number(s.vat_amount), branch));
  const cost = -(await movementValue(tx, ctx, 'sale', saleId, ['sale']));
  lines.push(dr('cost_of_sales', cost, branch), cr('inventory', cost, branch));
  const livestock = -(await livestockValue(tx, ctx, 'sale', saleId, 'sale'));
  lines.push(dr('cost_of_sales', livestock, branch), cr('livestock_inventory', livestock, branch));
  const earned = Number(s.points_earned);
  if (earned > 0) {
    const value = earned * (await pointValue(tx, ctx));
    lines.push(dr('loyalty_cost', value, branch), cr('loyalty_liability', value, customer));
  }
  await postJournal(tx, {
    sourceType: 'sale',
    sourceId: saleId,
    date: await businessDate(tx, ctx, s.sold_at, s.branch_id),
    memo: `Sale ${formatDocNo(Number(s.invoice_no))}`,
    lines,
  });
}

/** A voided sale: its entry, and those of shortfalls settled on it, reversed on the void date. */
export async function postSaleVoid(tx: Tx, ctx: Ctx, saleId: string): Promise<void> {
  const b = await tx.execute<{ branch_id: string }>(
    sql`select branch_id from sales where tenant_id = ${ctx.tenantId}::uuid and id = ${saleId}::uuid`,
  );
  const date = await businessDate(tx, ctx, null, b[0]!.branch_id);
  const entry = await journalIdOf(tx, 'sale', saleId);
  if (entry)
    await reverseJournal(tx, entry, {
      sourceType: 'sale',
      sourceId: saleId,
      event: 'void',
      date,
      memo: 'Sale voided',
    });
  const resolved = await tx.execute<{ id: string }>(sql`
    select id from pos_exceptions where tenant_id = ${ctx.tenantId}::uuid and sale_id = ${saleId}::uuid
      and status = 'resolved' and kind = 'stock_shortfall'`);
  for (const e of resolved) {
    const id = await journalIdOf(tx, 'pos_exception', e.id, 'resolve');
    if (id)
      await reverseJournal(tx, id, {
        sourceType: 'pos_exception',
        sourceId: e.id,
        event: 'void',
        date,
        memo: 'Sale voided',
      });
  }
}

/**
 * A sales return: sales returns and output VAT back; the refund split over points (loyalty
 * liability), the customer's account and the refund method; restocked goods back from cost of
 * sales; points earned on the returned part taken back.
 */
export async function postSaleReturn(tx: Tx, ctx: Ctx, returnId: string): Promise<void> {
  const rows = await tx.execute<{
    branch_id: string;
    customer_id: string | null;
    return_no: string;
    refund_method: string;
    refund_total: string;
    points_refund: string;
    account_refund: string;
    points_reversed: string;
    vatable_sales: string;
    vat_amount: string;
    vat_exempt_sales: string;
    zero_rated_sales: string;
    created_at: string;
  }>(sql`
    select r.branch_id, s.customer_id, r.return_no, r.refund_method, r.refund_total, r.points_refund, r.account_refund,
           r.points_reversed, r.vatable_sales, r.vat_amount, r.vat_exempt_sales, r.zero_rated_sales, r.created_at
    from sale_returns r join sales s on s.id = r.sale_id
    where r.tenant_id = ${ctx.tenantId}::uuid and r.id = ${returnId}::uuid`);
  const r = rows[0]!;
  const branch = { branchId: r.branch_id };
  const customer = { ...branch, customerId: r.customer_id };
  const points = Number(r.points_refund);
  const account = Number(r.account_refund);
  // As for a sale: the refund less its VAT, since a non-VAT seller's VAT buckets are empty.
  const revenue = Number(r.refund_total) - Number(r.vat_amount);
  const lines: PostLine[] = [
    dr('sales_returns', revenue, branch),
    dr('output_vat', Number(r.vat_amount), branch),
    cr('loyalty_liability', points, customer),
    cr('accounts_receivable', account, customer),
    cr(methodAccount(r.refund_method), Number(r.refund_total) - points - account, branch),
  ];
  const restocked = await movementValue(tx, ctx, 'sale_return', returnId, ['sale_return']);
  lines.push(dr('inventory', restocked, branch), cr('cost_of_sales', restocked, branch));
  // Livestock never goes back to saleable stock; animals put back into quarantine return at cost.
  const requarantined = await livestockValue(tx, ctx, 'sale_return', returnId, 'return_in');
  lines.push(dr('livestock_inventory', requarantined, branch), cr('cost_of_sales', requarantined, branch));
  const reversed = Number(r.points_reversed);
  if (reversed > 0) {
    const value = reversed * (await pointValue(tx, ctx));
    lines.push(dr('loyalty_liability', value, customer), cr('loyalty_cost', value, branch));
  }
  await postJournal(tx, {
    sourceType: 'sale_return',
    sourceId: returnId,
    date: await businessDate(tx, ctx, r.created_at, r.branch_id),
    memo: `Return ${formatDocNo(Number(r.return_no))}`,
    lines,
  });
}

/** A closed cash session: the difference between counted and expected cash. */
export async function postCashSessionClose(tx: Tx, ctx: Ctx, sessionId: string): Promise<void> {
  const rows = await tx.execute<{
    branch_id: string;
    number: string | null;
    expected_cash: string | null;
    counted_cash: string | null;
    closed_at: string;
  }>(sql`
    select branch_id, number::text as number, expected_cash, counted_cash, closed_at from cash_sessions
    where tenant_id = ${ctx.tenantId}::uuid and id = ${sessionId}::uuid`);
  const s = rows[0]!;
  const diff = Number(s.counted_cash ?? 0) - Number(s.expected_cash ?? 0);
  if (diff === 0) return;
  const branch = { branchId: s.branch_id };
  await postJournal(tx, {
    sourceType: 'cash_session',
    sourceId: sessionId,
    event: 'close',
    date: await businessDate(tx, ctx, s.closed_at, s.branch_id),
    memo: diff > 0 ? 'Cash over at closing' : 'Cash short at closing',
    lines: [dr('cash_on_hand', diff, branch), cr('cash_short_over', diff, branch)],
  });
}

/** Stock taken now for an offline sale's shortfall: cost of sales at the value taken. */
export async function postShortfallResolved(
  tx: Tx,
  ctx: Ctx,
  exceptionId: string,
  cost: number,
  branchId: string,
  stock: 'inventory' | 'livestock_inventory' = 'inventory',
): Promise<void> {
  if (cost === 0) return;
  const branch = { branchId };
  await postJournal(tx, {
    sourceType: 'pos_exception',
    sourceId: exceptionId,
    event: 'resolve',
    date: await businessDate(tx, ctx, null, branchId),
    memo: 'Offline sale shortfall settled from stock',
    lines: [dr('cost_of_sales', cost, branch), cr(stock, cost, branch)],
  });
}

// Customers ---------------------------------------------------------------------------------------

/** A collection: money in by method, receivable down. */
export async function postCustomerPayment(tx: Tx, ctx: Ctx, paymentId: string): Promise<void> {
  const rows = await tx.execute<{
    number: string;
    customer_id: string;
    branch_id: string | null;
    method: string;
    amount: string;
    received_on: string;
  }>(sql`
    select number, customer_id, branch_id, method, amount, received_on::text as received_on from customer_payments
    where tenant_id = ${ctx.tenantId}::uuid and id = ${paymentId}::uuid`);
  const p = rows[0]!;
  const amount = Number(p.amount);
  await postJournal(tx, {
    sourceType: 'customer_payment',
    sourceId: paymentId,
    date: p.received_on,
    memo: `Collection ${p.number}`,
    lines: [
      dr(methodAccount(p.method), amount, { branchId: p.branch_id }),
      cr('accounts_receivable', amount, { branchId: p.branch_id, customerId: p.customer_id }),
    ],
  });
}

export async function postCustomerPaymentVoid(tx: Tx, ctx: Ctx, paymentId: string): Promise<void> {
  const entry = await journalIdOf(tx, 'customer_payment', paymentId);
  if (!entry) return;
  await reverseJournal(tx, entry, {
    sourceType: 'customer_payment',
    sourceId: paymentId,
    event: 'void',
    date: await businessDate(tx, ctx, null, null),
    memo: 'Collection voided',
  });
}

/**
 * A manual account entry: an opening balance against opening balance equity; a debit adjustment to
 * other income; a credit (write-off) to bad debts.
 */
export async function postAccountEntry(tx: Tx, ctx: Ctx, entryId: string): Promise<void> {
  const rows = await tx.execute<{
    customer_id: string;
    kind: string;
    amount: string;
    reason: string | null;
    created_at: string;
  }>(
    sql`select customer_id, kind, amount, reason, created_at from customer_account_entries
        where tenant_id = ${ctx.tenantId}::uuid and id = ${entryId}::uuid`,
  );
  const e = rows[0]!;
  const amount = Number(e.amount);
  const other: SystemAccountKey =
    e.kind === 'opening' ? 'opening_balance_equity' : amount > 0 ? 'other_income' : 'bad_debts';
  await postJournal(tx, {
    sourceType: 'customer_account_entry',
    sourceId: entryId,
    date: await businessDate(tx, ctx, e.created_at, null),
    memo: e.reason,
    lines: [dr('accounts_receivable', amount, { customerId: e.customer_id }), cr(other, amount)],
  });
}

/**
 * A loyalty posting outside a sale: adjustments to the programme's cost, opening points against
 * opening balance equity, expired points to income. Valued at the current point value.
 */
export async function postLoyaltyTransaction(tx: Tx, ctx: Ctx, transactionId: string): Promise<void> {
  const rows = await tx.execute<{
    customer_id: string;
    kind: string;
    points: string;
    reason: string | null;
    created_at: string;
  }>(
    sql`select customer_id, kind, points, reason, created_at from loyalty_transactions
        where tenant_id = ${ctx.tenantId}::uuid and id = ${transactionId}::uuid`,
  );
  const t = rows[0]!;
  const value = Number(t.points) * (await pointValue(tx, ctx));
  const other: SystemAccountKey =
    t.kind === 'opening'
      ? 'opening_balance_equity'
      : t.kind === 'expiry'
        ? 'loyalty_expired'
        : 'loyalty_cost';
  await postJournal(tx, {
    sourceType: 'loyalty_transaction',
    sourceId: transactionId,
    date: await businessDate(tx, ctx, t.created_at, null),
    memo: t.kind === 'expiry' ? 'Loyalty points expired' : t.reason,
    lines: [cr('loyalty_liability', value, { customerId: t.customer_id }), dr(other, value)],
  });
}

/** Expiry rows app_post_points() wrote lazily for a customer that have no entry yet. */
export async function postLoyaltyExpiries(tx: Tx, ctx: Ctx, customerId: string): Promise<void> {
  const rows = await tx.execute<{ id: string }>(sql`
    select t.id from loyalty_transactions t
    where t.tenant_id = ${ctx.tenantId}::uuid and t.customer_id = ${customerId}::uuid and t.kind = 'expiry'
      and app_journal_id('loyalty_transaction', t.id, 'post') is null
    order by t.id`);
  for (const r of rows) await postLoyaltyTransaction(tx, ctx, r.id);
}

// Stock -------------------------------------------------------------------------------------------

const ADJUSTMENT_ACCOUNT: Partial<Record<AdjustmentReason, SystemAccountKey>> = {
  opening: 'opening_balance_equity',
  found: 'inventory_gains',
  damaged: 'inventory_losses',
  expired: 'inventory_losses',
  lost: 'inventory_losses',
  theft: 'inventory_losses',
  internal_use: 'samples_internal_use',
  sample: 'samples_internal_use',
};

/** A stock adjustment: inventory against the account its reason names (gains or losses otherwise). */
export async function postStockAdjustment(tx: Tx, ctx: Ctx, adjustmentId: string): Promise<void> {
  const rows = await tx.execute<{
    number: string;
    warehouse_id: string;
    reason: AdjustmentReason;
    created_at: string;
  }>(
    sql`select number, warehouse_id, reason, created_at from stock_adjustments
        where tenant_id = ${ctx.tenantId}::uuid and id = ${adjustmentId}::uuid`,
  );
  const a = rows[0]!;
  const value = await movementValue(tx, ctx, 'stock_adjustment', adjustmentId, ['opening', 'adjustment']);
  const branchId = await warehouseBranch(tx, ctx, a.warehouse_id);
  const other = ADJUSTMENT_ACCOUNT[a.reason] ?? (value >= 0 ? 'inventory_gains' : 'inventory_losses');
  await postJournal(tx, {
    sourceType: 'stock_adjustment',
    sourceId: adjustmentId,
    date: await businessDate(tx, ctx, a.created_at, branchId),
    memo: `${a.number} ${ADJUSTMENT_REASONS[a.reason]?.label ?? a.reason}`,
    lines: [dr('inventory', value, { branchId }), cr(other, value, { branchId })],
  });
}

/** A posted stock count: the difference to inventory gains or losses. */
export async function postStockCount(tx: Tx, ctx: Ctx, countId: string): Promise<void> {
  const rows = await tx.execute<{ number: string; warehouse_id: string; posted_at: string }>(
    sql`select number, warehouse_id, posted_at from stock_counts where tenant_id = ${ctx.tenantId}::uuid and id = ${countId}::uuid`,
  );
  const c = rows[0]!;
  const value = await movementValue(tx, ctx, 'stock_count', countId, ['count']);
  const branchId = await warehouseBranch(tx, ctx, c.warehouse_id);
  await postJournal(tx, {
    sourceType: 'stock_count',
    sourceId: countId,
    date: await businessDate(tx, ctx, c.posted_at, branchId),
    memo: `${c.number} stock count`,
    lines: [
      dr('inventory', value, { branchId }),
      cr(value >= 0 ? 'inventory_gains' : 'inventory_losses', value, { branchId }),
    ],
  });
}

/** Dispatch: stock leaves the sender into inventory in transit. */
export async function postTransferDispatch(tx: Tx, ctx: Ctx, transferId: string): Promise<void> {
  const t = await transferOf(tx, ctx, transferId);
  const value = -(await movementValue(tx, ctx, 'stock_transfer', transferId, ['transfer_out']));
  await postJournal(tx, {
    sourceType: 'stock_transfer',
    sourceId: transferId,
    event: 'dispatch',
    date: await businessDate(tx, ctx, t.dispatched_at, t.from_branch),
    memo: `${t.number} dispatched`,
    lines: [
      dr('inventory_in_transit', value, { branchId: t.from_branch }),
      cr('inventory', value, { branchId: t.from_branch }),
    ],
  });
}

/** Receipt: the sent value arrives at the destination; shortages go to inventory losses. */
export async function postTransferReceive(tx: Tx, ctx: Ctx, transferId: string): Promise<void> {
  const t = await transferOf(tx, ctx, transferId);
  const arrived = await movementValue(tx, ctx, 'stock_transfer', transferId, ['transfer_in']);
  const short = -(await movementValue(tx, ctx, 'stock_transfer', transferId, ['transfer_shortage']));
  const to = { branchId: t.to_branch };
  await postJournal(tx, {
    sourceType: 'stock_transfer',
    sourceId: transferId,
    event: 'receive',
    date: await businessDate(tx, ctx, t.received_at, t.to_branch),
    memo: `${t.number} received`,
    lines: [
      dr('inventory', arrived, to),
      cr('inventory_in_transit', arrived, { branchId: t.from_branch }),
      dr('inventory_losses', short, to),
      cr('inventory', short, to),
    ],
  });
}

async function transferOf(tx: Tx, ctx: Ctx, id: string) {
  const rows = await tx.execute<{
    number: string;
    from_branch: string | null;
    to_branch: string | null;
    dispatched_at: string | null;
    received_at: string | null;
  }>(sql`
    select t.number, f.branch_id as from_branch, w.branch_id as to_branch, t.dispatched_at, t.received_at
    from stock_transfers t join warehouses f on f.id = t.from_warehouse_id join warehouses w on w.id = t.to_warehouse_id
    where t.tenant_id = ${ctx.tenantId}::uuid and t.id = ${id}::uuid`);
  return rows[0]!;
}

// Procurement -------------------------------------------------------------------------------------

/**
 * A posted goods receipt: stock in at its landed value, against goods received not invoiced (the
 * goods) and accrued landed costs (the charges).
 */
export async function postGoodsReceipt(tx: Tx, ctx: Ctx, receiptId: string): Promise<void> {
  const rows = await tx.execute<{
    number: string;
    supplier_id: string;
    warehouse_id: string;
    goods_total: string;
    charges_total: string;
    posted_at: string;
  }>(sql`
    select number, supplier_id, warehouse_id, goods_total, charges_total, posted_at from goods_receipts
    where tenant_id = ${ctx.tenantId}::uuid and id = ${receiptId}::uuid`);
  const r = rows[0]!;
  const branchId = await warehouseBranch(tx, ctx, r.warehouse_id);
  const value = await movementValue(tx, ctx, 'goods_receipt', receiptId, ['receipt']);
  const livestock = await livestockValue(tx, ctx, 'goods_receipt', receiptId, 'receipt');
  const goods = Number(r.goods_total);
  const charges = Number(r.charges_total);
  const party = { branchId, supplierId: r.supplier_id };
  await postJournal(tx, {
    sourceType: 'goods_receipt',
    sourceId: receiptId,
    date: await businessDate(tx, ctx, r.posted_at, branchId),
    memo: `${r.number} received`,
    lines: [
      dr('inventory', value, { branchId }),
      dr('livestock_inventory', livestock, { branchId }),
      cr('goods_received_not_invoiced', goods, party),
      cr('accrued_landed_costs', charges, party),
      dr('purchase_price_variance', goods + charges - value - livestock, { branchId }),
    ],
  });
}

/**
 * A purchase return: stock out at its average cost; what the supplier owes back reduces goods
 * received not invoiced when the goods were not yet invoiced, else it is a supplier credit
 * (accounts payable); the difference is purchase price variance.
 */
export async function postPurchaseReturn(tx: Tx, ctx: Ctx, returnId: string): Promise<void> {
  const rows = await tx.execute<{
    number: string;
    supplier_id: string;
    warehouse_id: string;
    credit_total: string;
    supplier_invoice_id: string | null;
    created_at: string;
  }>(sql`
    select number, supplier_id, warehouse_id, credit_total, supplier_invoice_id, created_at from purchase_returns
    where tenant_id = ${ctx.tenantId}::uuid and id = ${returnId}::uuid`);
  const r = rows[0]!;
  const branchId = await warehouseBranch(tx, ctx, r.warehouse_id);
  const stock = -(await movementValue(tx, ctx, 'purchase_return', returnId, ['purchase_return']));
  const credit = Number(r.credit_total);
  await postJournal(tx, {
    sourceType: 'purchase_return',
    sourceId: returnId,
    date: await businessDate(tx, ctx, r.created_at, branchId),
    memo: `${r.number} returned to supplier`,
    lines: [
      dr(r.supplier_invoice_id ? 'accounts_payable' : 'goods_received_not_invoiced', credit, {
        branchId,
        supplierId: r.supplier_id,
      }),
      cr('inventory', stock, { branchId }),
      cr('purchase_price_variance', credit - stock, { branchId }),
    ],
  });
}

/**
 * A supplier invoice: it clears goods received not invoiced for its receipts (less goods returned
 * before invoicing), or accrued landed costs when it names no receipt; input VAT; the total to
 * accounts payable; any difference to purchase price variance.
 */
export async function postSupplierInvoice(tx: Tx, ctx: Ctx, invoiceId: string): Promise<void> {
  const rows = await tx.execute<{
    number: string;
    supplier_id: string;
    subtotal: string;
    tax_amount: string;
    total: string;
    invoice_date: string;
  }>(sql`
    select number, supplier_id, subtotal, tax_amount, total, invoice_date::text as invoice_date from supplier_invoices
    where tenant_id = ${ctx.tenantId}::uuid and id = ${invoiceId}::uuid`);
  const i = rows[0]!;
  const receipts = await tx.execute<{ n: string; goods: string; returned: string }>(sql`
    select count(*) as n, coalesce(sum(r.goods_total), 0) as goods,
           coalesce(sum((select coalesce(sum(pr.credit_total), 0) from purchase_returns pr
                         where pr.goods_receipt_id = r.id and pr.supplier_invoice_id is null)), 0) as returned
    from goods_receipts r where r.tenant_id = ${ctx.tenantId}::uuid and r.invoice_id = ${invoiceId}::uuid`);
  const subtotal = Number(i.subtotal);
  const party = { supplierId: i.supplier_id };
  const lines: PostLine[] = [
    dr('input_vat', Number(i.tax_amount)),
    cr('accounts_payable', Number(i.total), party),
  ];
  if (Number(receipts[0]!.n) > 0) {
    const cleared = Number(receipts[0]!.goods) - Number(receipts[0]!.returned);
    lines.push(
      dr('goods_received_not_invoiced', cleared, party),
      dr('purchase_price_variance', subtotal - cleared),
    );
  } else {
    lines.push(dr('accrued_landed_costs', subtotal, party));
  }
  await postJournal(tx, {
    sourceType: 'supplier_invoice',
    sourceId: invoiceId,
    date: i.invoice_date,
    memo: `Supplier invoice ${i.number}`,
    lines,
  });
}

export async function postSupplierInvoiceVoid(tx: Tx, ctx: Ctx, invoiceId: string): Promise<void> {
  const entry = await journalIdOf(tx, 'supplier_invoice', invoiceId);
  if (!entry) return;
  await reverseJournal(tx, entry, {
    sourceType: 'supplier_invoice',
    sourceId: invoiceId,
    event: 'void',
    date: await businessDate(tx, ctx, null, null),
    memo: 'Supplier invoice voided',
  });
}

// Livestock (Milestone 6a, ADR-027) -----------------------------------------------------------------

async function livestockValue(tx: Tx, ctx: Ctx, sourceType: string, sourceId: string, type: string) {
  const rows = await tx.execute<{ v: string }>(sql`
    select coalesce(sum(m.value), 0) as v from livestock_movements m
    where m.tenant_id = ${ctx.tenantId}::uuid and m.source_type = ${sourceType} and m.source_id = ${sourceId}::uuid
      and m.type = ${type}`);
  return Number(rows[0]!.v);
}

/** Opening livestock: its value into livestock inventory against opening balance equity. */
export async function postLivestockOpening(tx: Tx, ctx: Ctx, batchId: string): Promise<void> {
  const rows = await tx.execute<{ number: string; warehouse_id: string; created_at: string }>(
    sql`select number, warehouse_id, created_at from livestock_batches
        where tenant_id = ${ctx.tenantId}::uuid and id = ${batchId}::uuid`,
  );
  const b = rows[0]!;
  const value = await livestockValue(tx, ctx, 'livestock_batch', batchId, 'opening');
  const branchId = await warehouseBranch(tx, ctx, b.warehouse_id);
  await postJournal(tx, {
    sourceType: 'livestock_batch',
    sourceId: batchId,
    date: await businessDate(tx, ctx, b.created_at, branchId),
    memo: `${b.number} opening livestock`,
    lines: [
      dr('livestock_inventory', value, { branchId }),
      cr('opening_balance_equity', value, { branchId }),
    ],
  });
}

/**
 * Mortality (D-5): the value the ledger took out of the batch, to livestock mortality losses. Under
 * the absorb policy that is nothing, unless the batch died out, so often no entry is written.
 */
export async function postLivestockMortality(tx: Tx, ctx: Ctx, mortalityId: string): Promise<void> {
  const rows = await tx.execute<{ number: string; warehouse_id: string; occurred_on: string }>(sql`
    select m.number, b.warehouse_id, m.occurred_on::text as occurred_on
    from livestock_mortalities m join livestock_batches b on b.id = m.batch_id
    where m.tenant_id = ${ctx.tenantId}::uuid and m.id = ${mortalityId}::uuid`);
  const m = rows[0]!;
  const loss = -(await livestockValue(tx, ctx, 'livestock_mortality', mortalityId, 'mortality'));
  const branchId = await warehouseBranch(tx, ctx, m.warehouse_id);
  await postJournal(tx, {
    sourceType: 'livestock_mortality',
    sourceId: mortalityId,
    date: m.occurred_on,
    memo: `${m.number} livestock mortality`,
    lines: [
      dr('livestock_mortality_loss', loss, { branchId }),
      cr('livestock_inventory', loss, { branchId }),
    ],
  });
}

/** A voided mortality: its entry reversed on the day of the void. */
export async function postLivestockMortalityVoid(tx: Tx, ctx: Ctx, mortalityId: string): Promise<void> {
  const entry = await journalIdOf(tx, 'livestock_mortality', mortalityId);
  if (!entry) return;
  const rows = await tx.execute<{ warehouse_id: string }>(sql`
    select b.warehouse_id from livestock_mortalities m join livestock_batches b on b.id = m.batch_id
    where m.tenant_id = ${ctx.tenantId}::uuid and m.id = ${mortalityId}::uuid`);
  const branchId = await warehouseBranch(tx, ctx, rows[0]!.warehouse_id);
  await reverseJournal(tx, entry, {
    sourceType: 'livestock_mortality',
    sourceId: mortalityId,
    event: 'void',
    date: await businessDate(tx, ctx, null, branchId),
    memo: 'Mortality voided',
  });
}

/** A write-down (ADR-029): the value taken off the batch, to livestock write-downs. */
export async function postLivestockWriteDown(tx: Tx, ctx: Ctx, writeDownId: string): Promise<void> {
  const rows = await tx.execute<{ number: string; warehouse_id: string; created_at: string }>(sql`
    select w.number, b.warehouse_id, w.created_at from livestock_write_downs w
    join livestock_batches b on b.id = w.batch_id
    where w.tenant_id = ${ctx.tenantId}::uuid and w.id = ${writeDownId}::uuid`);
  const w = rows[0]!;
  const amount = -(await livestockValue(tx, ctx, 'livestock_write_down', writeDownId, 'write_down'));
  const branchId = await warehouseBranch(tx, ctx, w.warehouse_id);
  await postJournal(tx, {
    sourceType: 'livestock_write_down',
    sourceId: writeDownId,
    date: await businessDate(tx, ctx, w.created_at, branchId),
    memo: `${w.number} livestock write-down`,
    lines: [
      dr('livestock_write_down', amount, { branchId }),
      cr('livestock_inventory', amount, { branchId }),
    ],
  });
}

/**
 * A treatment dose taken from stock (Milestone 7a): the medication's value leaves product inventory
 * and joins the treated batches' cost pool in livestock inventory.
 */
export async function postTreatmentDose(tx: Tx, ctx: Ctx, doseId: string): Promise<void> {
  const rows = await tx.execute<{
    number: string;
    warehouse_id: string;
    given_at: string;
    treatment_id: string;
  }>(sql`
    select t.number, t.warehouse_id, d.given_at, d.treatment_id from treatment_doses d
    join livestock_treatments t on t.id = d.treatment_id
    where d.tenant_id = ${ctx.tenantId}::uuid and d.id = ${doseId}::uuid`);
  const d = rows[0]!;
  const used = await tx.execute<{ v: string }>(sql`
    select coalesce(sum(m.value), 0) as v from inventory_movements m
    where m.tenant_id = ${ctx.tenantId}::uuid and m.source_type = 'livestock_treatment'
      and m.source_id = ${d.treatment_id}::uuid and m.source_line_id = ${doseId}::uuid and m.type = 'treatment_use'`);
  const value = -Number(used[0]!.v);
  // Fry batches treated with the course (Milestone 7b) carry their share in breeding work in progress.
  const fry = await tx.execute<{ v: string }>(sql`
    select coalesce(sum(e.value), 0) as v from fry_batch_entries e
    where e.tenant_id = ${ctx.tenantId}::uuid and e.source_type = 'treatment_dose' and e.source_id = ${doseId}::uuid
      and e.type = 'treatment_cost'`);
  const toFry = Number(fry[0]!.v);
  const branchId = await warehouseBranch(tx, ctx, d.warehouse_id);
  await postJournal(tx, {
    sourceType: 'treatment_dose',
    sourceId: doseId,
    date: await businessDate(tx, ctx, d.given_at, branchId),
    memo: `${d.number} medication`,
    lines: [
      dr('livestock_inventory', value - toFry, { branchId }),
      dr('breeding_wip', toFry, { branchId }),
      cr('inventory', value, { branchId }),
    ],
  });
}

// Aquarium services (Milestone 11a, ADR-038) -------------------------------------------------------

/**
 * Materials used on a service job: their stock value goes to cost of sales when used, in the stock
 * location's branch. The bill charged at the till later books only the revenue.
 */
export async function postServiceMaterial(tx: Tx, ctx: Ctx, materialId: string): Promise<void> {
  const rows = await tx.execute<{ job_id: string; warehouse_id: string; number: string; at: string }>(sql`
    select m.job_id, m.warehouse_id, j.number, coalesce(j.completed_at, j.started_at, now())::text as at
    from service_job_materials m join service_jobs j on j.id = m.job_id
    where m.tenant_id = ${ctx.tenantId}::uuid and m.id = ${materialId}::uuid`);
  const m = rows[0]!;
  const used = await tx.execute<{ v: string }>(sql`
    select coalesce(sum(v.value), 0) as v from inventory_movements v
    where v.tenant_id = ${ctx.tenantId}::uuid and v.source_type = 'service_job' and v.source_id = ${m.job_id}::uuid
      and v.source_line_id = ${materialId}::uuid and v.type = 'service_use'`);
  const value = -Number(used[0]!.v);
  const branchId = await warehouseBranch(tx, ctx, m.warehouse_id);
  await postJournal(tx, {
    sourceType: 'service_material',
    sourceId: materialId,
    date: await businessDate(tx, ctx, m.at, branchId),
    memo: `${m.number} materials`,
    lines: [dr('cost_of_sales', value, { branchId }), cr('inventory', value, { branchId })],
  });
}

// Breeding (Milestone 7b, ADR-031) ------------------------------------------------------------------

async function fryBatchOf(tx: Tx, ctx: Ctx, fryBatchId: string) {
  const rows = await tx.execute<{ number: string; warehouse_id: string }>(sql`
    select number, warehouse_id from fry_batches where tenant_id = ${ctx.tenantId}::uuid and id = ${fryBatchId}::uuid`);
  const b = rows[0]!;
  return { number: b.number, branchId: await warehouseBranch(tx, ctx, b.warehouse_id) };
}

/** Food from stock fed to a fry batch: out of inventory into livestock in breeding. */
export async function postFryFeeding(tx: Tx, ctx: Ctx, feedingId: string): Promise<void> {
  const rows = await tx.execute<{ fry_batch_id: string; fed_at: string; food: string }>(sql`
    select fry_batch_id, fed_at, food from fry_feedings
    where tenant_id = ${ctx.tenantId}::uuid and id = ${feedingId}::uuid`);
  const f = rows[0]!;
  const used = await tx.execute<{ v: string }>(sql`
    select coalesce(sum(m.value), 0) as v from inventory_movements m
    where m.tenant_id = ${ctx.tenantId}::uuid and m.source_type = 'fry_feeding'
      and m.source_id = ${f.fry_batch_id}::uuid and m.source_line_id = ${feedingId}::uuid`);
  const value = -Number(used[0]!.v);
  const b = await fryBatchOf(tx, ctx, f.fry_batch_id);
  await postJournal(tx, {
    sourceType: 'fry_feeding',
    sourceId: feedingId,
    date: await businessDate(tx, ctx, f.fed_at, b.branchId),
    memo: `${b.number} feed: ${f.food}`.slice(0, 300),
    lines: [
      dr('breeding_wip', value, { branchId: b.branchId }),
      cr('inventory', value, { branchId: b.branchId }),
    ],
  });
}

/**
 * A direct cost: paid now from a cash, bank or e-wallet account, or allocated from an expense
 * already booked (the expense account is credited, so the cost moves into the pool).
 */
export async function postFryCost(tx: Tx, ctx: Ctx, costId: string): Promise<void> {
  const rows = await tx.execute<{
    fry_batch_id: string;
    incurred_on: string;
    description: string;
    amount: string;
    account_id: string;
  }>(sql`
    select fry_batch_id, incurred_on::text as incurred_on, description, amount, account_id from fry_costs
    where tenant_id = ${ctx.tenantId}::uuid and id = ${costId}::uuid`);
  const c = rows[0]!;
  const b = await fryBatchOf(tx, ctx, c.fry_batch_id);
  const amount = Number(c.amount);
  await postJournal(tx, {
    sourceType: 'fry_cost',
    sourceId: costId,
    date: c.incurred_on,
    memo: `${b.number}: ${c.description}`.slice(0, 300),
    lines: [
      dr('breeding_wip', amount, { branchId: b.branchId }),
      cr({ id: c.account_id }, amount, { branchId: b.branchId }),
    ],
  });
}

/** A voided direct cost: its entry reversed on the day of the void. */
export async function postFryCostVoid(tx: Tx, ctx: Ctx, costId: string): Promise<void> {
  const entry = await journalIdOf(tx, 'fry_cost', costId);
  if (!entry) return;
  const rows = await tx.execute<{ fry_batch_id: string }>(sql`
    select fry_batch_id from fry_costs where tenant_id = ${ctx.tenantId}::uuid and id = ${costId}::uuid`);
  const b = await fryBatchOf(tx, ctx, rows[0]!.fry_batch_id);
  await reverseJournal(tx, entry, {
    sourceType: 'fry_cost',
    sourceId: costId,
    event: 'void',
    date: await businessDate(tx, ctx, null, b.branchId),
    memo: 'Breeding cost voided',
  });
}

/** Offspring released into stock: their share of the pool from breeding into livestock inventory. */
export async function postFryRelease(tx: Tx, ctx: Ctx, releaseId: string): Promise<void> {
  const rows = await tx.execute<{
    number: string;
    fry_batch_id: string;
    released_on: string;
    value: string;
  }>(sql`
    select number, fry_batch_id, released_on::text as released_on, value from fry_releases
    where tenant_id = ${ctx.tenantId}::uuid and id = ${releaseId}::uuid`);
  const r = rows[0]!;
  const b = await fryBatchOf(tx, ctx, r.fry_batch_id);
  const value = Number(r.value);
  await postJournal(tx, {
    sourceType: 'fry_release',
    sourceId: releaseId,
    date: r.released_on,
    memo: `${r.number} released from ${b.number}`,
    lines: [
      dr('livestock_inventory', value, { branchId: b.branchId }),
      cr('breeding_wip', value, { branchId: b.branchId }),
    ],
  });
}

/** A closed fry batch: whatever was left in its pool is a breeding loss. */
export async function postFryWriteOff(tx: Tx, ctx: Ctx, fryBatchId: string, date: string): Promise<void> {
  const rows = await tx.execute<{ v: string }>(sql`
    select coalesce(sum(e.value), 0) as v from fry_batch_entries e
    where e.tenant_id = ${ctx.tenantId}::uuid and e.fry_batch_id = ${fryBatchId}::uuid and e.type = 'write_off'`);
  const loss = -Number(rows[0]!.v);
  const b = await fryBatchOf(tx, ctx, fryBatchId);
  await postJournal(tx, {
    sourceType: 'fry_batch',
    sourceId: fryBatchId,
    date,
    memo: `${b.number} closed`,
    lines: [
      dr('breeding_loss', loss, { branchId: b.branchId }),
      cr('breeding_wip', loss, { branchId: b.branchId }),
    ],
  });
}
