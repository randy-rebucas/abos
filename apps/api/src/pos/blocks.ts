import { type InvoiceBlocks, OFFLINE_BLOCK_SIZE, OFFLINE_BLOCK_THRESHOLD } from '@abos/contracts';
import { appendAudit, type Tx } from '@abos/database';
import { sql } from 'drizzle-orm';
import type { TenantCtx } from '../common/tenant-scope.js';
import { iso } from './common.js';

/**
 * Invoice number blocks for terminals that sell offline (ADR-023). A block is a range of the
 * terminal's invoice numbers issued in advance; the till numbers its sales from it, online or not.
 * The high-water mark is the highest number the server knows is spent: on a synced sale or
 * cancelled. Numbers above it in the blocks are still free.
 */

interface BlockRow extends Record<string, unknown> {
  id: string;
  start_no: string;
  end_no: string;
  issued_at: string;
  used: string;
  cancelled: string;
}

async function highWater(tx: Tx, terminalId: string): Promise<{ used: number; mark: number }> {
  const rows = await tx.execute<{ used: string; cancelled: string }>(sql`
    select (select coalesce(max(invoice_no), 0) from sales where terminal_id = ${terminalId}::uuid) as used,
           (select coalesce(max(to_no), 0) from pos_number_cancellations where terminal_id = ${terminalId}::uuid) as cancelled`);
  const used = Number(rows[0]!.used);
  return { used, mark: Math.max(used, Number(rows[0]!.cancelled)) };
}

async function blockRows(tx: Tx, terminalId: string) {
  const rows = await tx.execute<BlockRow>(sql`
    select b.id, b.start_no, b.end_no, b.issued_at,
           (select count(*) from sales s where s.terminal_id = b.terminal_id
              and s.invoice_no between b.start_no and b.end_no) as used,
           (select coalesce(sum(least(c.to_no, b.end_no) - greatest(c.from_no, b.start_no) + 1), 0)
              from pos_number_cancellations c where c.terminal_id = b.terminal_id
              and c.to_no >= b.start_no and c.from_no <= b.end_no) as cancelled
    from pos_invoice_blocks b where b.terminal_id = ${terminalId}::uuid
    order by b.start_no`);
  return rows.map((r) => ({ id: r.id, start: Number(r.start_no), end: Number(r.end_no), row: r }));
}

/** The blocks of a terminal with what the server knows is used, cancelled and still free. */
export async function blockState(tx: Tx, terminalId: string): Promise<InvoiceBlocks> {
  const { mark } = await highWater(tx, terminalId);
  const blocks = await blockRows(tx, terminalId);
  const available = blocks.reduce((a, b) => a + Math.max(0, b.end - Math.max(b.start - 1, mark)), 0);
  return {
    blocks: blocks.map((b) => ({
      id: b.id,
      terminalId,
      startNo: b.start,
      endNo: b.end,
      usedCount: Number(b.row.used),
      cancelledCount: Number(b.row.cancelled),
      issuedAt: iso(b.row.issued_at)!,
    })),
    highestUsed: mark,
    available,
  };
}

/**
 * Tops a terminal up to at least OFFLINE_BLOCK_THRESHOLD free numbers with a new block of
 * OFFLINE_BLOCK_SIZE. The caller holds the terminal's lock. Returns whether a block was issued.
 */
export async function ensureBlocks(tx: Tx, ctx: TenantCtx, terminalId: string): Promise<boolean> {
  const state = await blockState(tx, terminalId);
  if (state.available >= OFFLINE_BLOCK_THRESHOLD) return false;
  const rows = await tx.execute<{ id: string }>(
    sql`select app_pos_allocate_block(${terminalId}::uuid, ${OFFLINE_BLOCK_SIZE}) as id`,
  );
  await appendAudit(tx, {
    tenantId: ctx.tenantId,
    actorUserId: ctx.userId,
    action: 'pos.invoice_block_issued',
    entityType: 'pos_terminal',
    entityId: terminalId,
    metadata: { blockId: rows[0]!.id, size: OFFLINE_BLOCK_SIZE },
    ip: ctx.ip,
  });
  return true;
}

/**
 * Cancels every number above the high-water mark in the terminal's blocks, one range per block,
 * so no block's leftover numbers can be used later. Used when offline selling is turned off.
 */
export async function cancelUnused(
  tx: Tx,
  ctx: TenantCtx,
  terminalId: string,
  reason: string,
): Promise<number> {
  const { mark } = await highWater(tx, terminalId);
  let count = 0;
  for (const b of await blockRows(tx, terminalId)) {
    const from = Math.max(b.start, mark + 1);
    if (from > b.end) continue;
    await tx.execute(sql`
      insert into pos_number_cancellations (tenant_id, terminal_id, from_no, to_no, reason, created_by)
      values (${ctx.tenantId}::uuid, ${terminalId}::uuid, ${from}, ${b.end}, ${reason}, ${ctx.userId}::uuid)`);
    count += b.end - from + 1;
  }
  if (count > 0)
    await appendAudit(tx, {
      tenantId: ctx.tenantId,
      actorUserId: ctx.userId,
      action: 'pos.invoice_numbers_cancelled',
      entityType: 'pos_terminal',
      entityId: terminalId,
      metadata: { count, reason },
      ip: ctx.ip,
    });
  return count;
}
