'use client';

import type { BatchSummary, PosException } from '@abos/contracts';
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useState } from 'react';
import { StatusBadge } from '@/components/status-badge';
import {
  Alert,
  Button,
  Card,
  EmptyState,
  Field,
  Input,
  Loading,
  PageHeader,
  Select,
  Table,
  Td,
} from '@/components/ui';
import { api, ApiError, errorMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { formatDateTime, formatMoney, formatQty } from '@/lib/format';
import { useLivestockAccess } from '@/lib/livestock';
import { posErrorMessage, usePosAccess, usePosSettings, useTerminals } from '@/lib/pos';

type Kind = PosException['kind'];
type Resolution = NonNullable<PosException['resolution']>;

const KIND_LABELS: Record<Kind, string> = {
  stock_shortfall: 'Stock shortfall',
  late_sale: 'Late sale',
  price_difference: 'Price difference',
};

const KIND_HELP: Record<Kind, string> = {
  stock_shortfall: 'Sold offline, but the warehouse did not have the stock when the sale arrived.',
  late_sale: 'Synced after its cash session was closed: the cash is not in that session’s count.',
  price_difference: 'The till charged a different price from the server’s price today.',
};

const RESOLUTION_LABELS: Record<Resolution, string> = {
  posted_from_stock: 'Taken from stock',
  stock_found: 'Recorded as found',
  acknowledged: 'Acknowledged',
};

export default function ExceptionsPage() {
  const auth = useAuth();
  const tenantId = auth.tenant?.tenant.id;
  const access = usePosAccess();
  const terminals = useTerminals();
  const [status, setStatus] = useState<'open' | 'resolved' | ''>('open');
  const [kind, setKind] = useState<Kind | ''>('');
  const [terminalId, setTerminalId] = useState('');
  const canView = access.read || access.reconcile;
  const list = useInfiniteQuery({
    queryKey: ['pos-exceptions', tenantId, status, kind, terminalId],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) =>
      api<{ items: PosException[]; nextCursor: string | null }>('/pos/exceptions', {
        query: {
          status: status || undefined,
          kind: kind || undefined,
          terminalId: terminalId || undefined,
          cursor: pageParam,
          limit: 50,
        },
      }),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    enabled: canView,
  });
  const items = list.data?.pages.flatMap((p) => p.items) ?? [];

  if (!canView) return <Alert>Your role does not include the reconciliation queue (pos.read).</Alert>;
  return (
    <>
      <PageHeader
        title="Reconciliation"
        description="Sales made offline are always accepted. What did not match when they arrived waits here for a manager: stock that was not there, sales after their session closed, and prices that differ."
      />
      <Card>
        <div className="mb-4 flex flex-wrap gap-3">
          <Select
            aria-label="Status"
            value={status}
            onChange={(e) => setStatus(e.target.value as 'open' | 'resolved' | '')}
            className="w-40"
          >
            <option value="open">Open</option>
            <option value="resolved">Resolved</option>
            <option value="">All</option>
          </Select>
          <Select
            aria-label="Kind"
            value={kind}
            onChange={(e) => setKind(e.target.value as Kind | '')}
            className="w-48"
          >
            <option value="">All kinds</option>
            {(Object.keys(KIND_LABELS) as Kind[]).map((k) => (
              <option key={k} value={k}>
                {KIND_LABELS[k]}
              </option>
            ))}
          </Select>
          <Select
            aria-label="Terminal"
            value={terminalId}
            onChange={(e) => setTerminalId(e.target.value)}
            className="w-60"
          >
            <option value="">All terminals</option>
            {terminals.data?.items
              .filter((t) => t.offlineEnabled)
              .map((t) => (
                <option key={t.id} value={t.id}>
                  {t.code} · {t.name}
                </option>
              ))}
          </Select>
        </div>
        {!access.reconcile && (
          <div className="mb-4">
            <Alert kind="info">You can view the queue. Settling items needs pos.reconcile.</Alert>
          </div>
        )}
        {list.isError ? (
          <Alert>{errorMessage(list.error)}</Alert>
        ) : list.isLoading ? (
          <Loading />
        ) : items.length === 0 ? (
          <EmptyState title={status === 'open' ? 'Nothing to reconcile' : 'No items'} />
        ) : (
          <>
            <Table head={['Kind', 'Invoice', 'Item', 'Details', 'Status', '']}>
              {items.map((e) => (
                <ExceptionRow key={e.id} exception={e} canResolve={access.reconcile} />
              ))}
            </Table>
            {list.hasNextPage && (
              <div className="mt-4">
                <Button
                  variant="secondary"
                  onClick={() => list.fetchNextPage()}
                  busy={list.isFetchingNextPage}
                >
                  Load more
                </Button>
              </div>
            )}
          </>
        )}
      </Card>
    </>
  );
}

function ExceptionRow({ exception: e, canResolve }: { exception: PosException; canResolve: boolean }) {
  const auth = useAuth();
  const tenantId = auth.tenant?.tenant.id;
  const qc = useQueryClient();
  const currency = usePosSettings().data?.currency ?? 'PHP';
  const money = (v: number | null) => formatMoney(v, currency);
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState('');
  const [lot, setLot] = useState<{ code: string; expiryDate: string } | null>(null);
  // Livestock shortfall: the batch to take the heads from (empty: the batch the till sold from).
  const [batchId, setBatchId] = useState('');
  const [error, setError] = useState<string | null>(null);
  const livestockAccess = useLivestockAccess();
  const livestock = e.listingId !== null;
  const batches = useQuery({
    queryKey: ['livestock-batches', tenantId, 'exception', e.listingId, e.warehouseId],
    queryFn: () =>
      api<{ items: BatchSummary[] }>('/livestock/batches', {
        query: {
          listingId: e.listingId ?? undefined,
          warehouseId: e.warehouseId ?? undefined,
          status: 'live',
          limit: 100,
        },
      }),
    enabled: open && livestock && e.kind === 'stock_shortfall' && livestockAccess.read,
  });
  // One key per distinct request, so a retry of the same one is safe and a changed one is new.
  const [keys] = useState(() => new Map<string, string>());

  const resolve = useMutation({
    mutationFn: (resolution: Resolution) => {
      if (livestock && resolution === 'acknowledged' && e.kind === 'stock_shortfall' && !note.trim())
        throw new Error('Say why the animals cannot be traced.');
      const body = {
        resolution,
        note: note.trim() || null,
        batchId: livestock && resolution === 'posted_from_stock' ? batchId || null : null,
        lot:
          resolution === 'stock_found' && lot ? { code: lot.code.trim(), expiryDate: lot.expiryDate } : null,
      };
      if (body.lot && (!body.lot.code || !body.lot.expiryDate))
        throw new Error('Enter the lot code and its expiry date.');
      const json = JSON.stringify(body);
      let key = keys.get(json);
      if (!key) {
        key = crypto.randomUUID();
        keys.set(json, key);
      }
      return api<PosException>(`/pos/exceptions/${e.id}/resolve`, {
        method: 'POST',
        idempotencyKey: key,
        body,
      });
    },
    onSuccess: () => {
      setOpen(false);
      setError(null);
      void qc.invalidateQueries({ queryKey: ['pos-exceptions', tenantId] });
      void qc.invalidateQueries({ queryKey: ['inventory'] });
      if (livestock) {
        void qc.invalidateQueries({ queryKey: ['livestock-batches', tenantId] });
        void qc.invalidateQueries({ queryKey: ['livestock-batch', tenantId] });
      }
    },
    onError: (err) => {
      if (err instanceof ApiError && err.code === 'lot_required') {
        setLot((cur) => cur ?? { code: '', expiryDate: '' });
        setError(
          'This product tracks expiry. Enter the lot code and expiry date of the stock found, then try again.',
        );
        return;
      }
      setError(posErrorMessage(err));
    },
  });

  const shortfall = e.kind === 'stock_shortfall';
  return (
    <>
      <tr>
        <Td>
          <span className="font-medium">{KIND_LABELS[e.kind]}</span>
          <span className="block text-xs text-ink-muted">{formatDateTime(e.createdAt)}</span>
        </Td>
        <Td>
          <Link
            href={`/pos/sales/${e.saleId}`}
            className="font-mono text-xs font-medium text-brand-700 hover:underline"
          >
            {e.invoiceNumber}
          </Link>
          <span className="block font-mono text-xs text-ink-muted">{e.terminalCode}</span>
        </Td>
        <Td>
          {e.description ?? '—'}
          {e.sku && <span className="block font-mono text-xs text-ink-muted">{e.sku}</span>}
          {e.batchId && (
            <span className="block text-xs text-ink-muted">
              Batch{' '}
              {livestockAccess.read ? (
                <Link
                  href={`/livestock/batches/${e.batchId}`}
                  className="font-mono text-brand-700 hover:underline"
                >
                  {e.batchNumber}
                </Link>
              ) : (
                <span className="font-mono">{e.batchNumber}</span>
              )}
            </span>
          )}
        </Td>
        <Td className="text-xs">
          {shortfall && (
            <>
              Short by <span className="font-medium">{formatQty(e.quantity)}</span>
              <span className="block text-ink-muted">On hand now: {formatQty(e.onHandNow)}</span>
            </>
          )}
          {e.kind === 'price_difference' && (
            <>
              Till {money(e.amount)} each · server {money(e.expectedAmount)} each
            </>
          )}
          {e.kind === 'late_sale' && <>Cash {money(e.amount)}</>}
        </Td>
        <Td>
          <StatusBadge status={e.status} />
          {e.resolution && (
            <span className="mt-1 block text-xs text-ink-muted">
              {RESOLUTION_LABELS[e.resolution]}
              {e.resolvedByName && ` by ${e.resolvedByName}`}
              {e.resolvedAt && `, ${formatDateTime(e.resolvedAt)}`}
            </span>
          )}
          {e.note && <span className="mt-1 block text-xs text-ink-muted">“{e.note}”</span>}
        </Td>
        <Td>
          {canResolve && e.status === 'open' && (
            <Button variant="secondary" onClick={() => setOpen(!open)} aria-expanded={open}>
              {open ? 'Close' : 'Settle'}
            </Button>
          )}
        </Td>
      </tr>
      {open && (
        <tr>
          <td colSpan={6} className="bg-canvas px-4 py-4">
            <div className="space-y-3">
              <p className="text-sm text-ink-muted">{KIND_HELP[e.kind]}</p>
              <div className="max-w-xl">
                <Field
                  label={
                    livestock && shortfall ? 'Note (required to say it cannot be traced)' : 'Note (optional)'
                  }
                >
                  <Input value={note} onChange={(ev) => setNote(ev.target.value)} maxLength={500} />
                </Field>
              </div>
              {shortfall && livestock && (
                <div className="max-w-xl">
                  <Field
                    label="Take from batch"
                    hint="The heads already left; any batch of this listing here can cover them."
                  >
                    <Select value={batchId} onChange={(ev) => setBatchId(ev.target.value)}>
                      <option value="">
                        {e.batchNumber
                          ? `${e.batchNumber} (the batch the till sold from)`
                          : 'The batch the till sold from'}
                      </option>
                      {batches.data?.items
                        .filter((b) => b.id !== e.batchId)
                        .map((b) => (
                          <option key={b.id} value={b.id}>
                            {b.number} · {b.onHand} on hand · {b.status.replace('_', ' ')}
                          </option>
                        ))}
                    </Select>
                  </Field>
                </div>
              )}
              {shortfall && !livestock && lot && (
                <div className="flex flex-wrap gap-3">
                  <Field label="Lot code">
                    <Input
                      value={lot.code}
                      onChange={(ev) => setLot({ ...lot, code: ev.target.value })}
                      maxLength={40}
                      className="w-48"
                    />
                  </Field>
                  <Field label="Expiry date">
                    <Input
                      type="date"
                      value={lot.expiryDate}
                      onChange={(ev) => setLot({ ...lot, expiryDate: ev.target.value })}
                    />
                  </Field>
                </div>
              )}
              <div className="flex flex-wrap gap-2">
                {shortfall && livestock ? (
                  <>
                    <Button
                      busy={resolve.isPending && resolve.variables === 'posted_from_stock'}
                      disabled={resolve.isPending}
                      onClick={() => resolve.mutate('posted_from_stock')}
                    >
                      Take from batch
                    </Button>
                    <Button
                      variant="secondary"
                      busy={resolve.isPending && resolve.variables === 'acknowledged'}
                      disabled={resolve.isPending}
                      onClick={() => resolve.mutate('acknowledged')}
                    >
                      Cannot trace
                    </Button>
                  </>
                ) : shortfall ? (
                  <>
                    <Button
                      busy={resolve.isPending && resolve.variables === 'posted_from_stock'}
                      disabled={resolve.isPending}
                      onClick={() => resolve.mutate('posted_from_stock')}
                    >
                      Take from stock
                    </Button>
                    <Button
                      variant="secondary"
                      busy={resolve.isPending && resolve.variables === 'stock_found'}
                      disabled={resolve.isPending}
                      onClick={() => resolve.mutate('stock_found')}
                    >
                      Record as found
                    </Button>
                  </>
                ) : (
                  <Button busy={resolve.isPending} onClick={() => resolve.mutate('acknowledged')}>
                    Acknowledge
                  </Button>
                )}
              </div>
              {shortfall && livestock && (
                <p className="text-xs text-ink-muted">
                  Take from batch lowers that batch by the heads sold and books their cost. Cannot trace
                  closes the item without stock; give the reason in the note.
                </p>
              )}
              {shortfall && !livestock && (
                <p className="text-xs text-ink-muted">
                  Take from stock once the goods have arrived (by transfer or receipt). Record as found when
                  the stock was there but not recorded: it is added with reason “found” (needs
                  inventory.adjust) and then taken.
                </p>
              )}
              {error && <Alert>{error}</Alert>}
            </div>
          </td>
        </tr>
      )}
    </>
  );
}
