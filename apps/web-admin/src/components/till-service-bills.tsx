'use client';

import type { ServiceBill } from '@abos/contracts';
import { useQuery } from '@tanstack/react-query';
import { Wrench, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { api, failureMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { formatDateTime, formatMoney } from '@/lib/format';
import { Button, Input } from './ui';

/**
 * Service bills waiting at this till's branch (Milestone 11a, ADR-038). Choosing one hands it to
 * the register, which puts its customer on the sale and its lines in the cart. Online only.
 */
export function TillServiceBills({
  branchId,
  onChoose,
  onClose,
  busyId,
  loadedIds,
}: {
  branchId: string;
  onChoose: (bill: ServiceBill) => void;
  onClose: () => void;
  busyId: string | null;
  loadedIds: string[];
}) {
  const tenantId = useAuth().tenant?.tenant.id;
  const [text, setText] = useState('');
  const [q, setQ] = useState('');
  useEffect(() => {
    const t = setTimeout(() => setQ(text.trim()), 250);
    return () => clearTimeout(t);
  }, [text]);
  const bills = useQuery({
    queryKey: ['service-bills', tenantId, 'till', branchId, q],
    queryFn: () =>
      api<{ items: ServiceBill[] }>('/service-bills', {
        query: { status: 'open', branchId, q: q || undefined, limit: 20 },
      }),
    staleTime: 0,
  });
  const items = bills.data?.items ?? [];
  return (
    <div className="rounded-lg border border-line bg-surface">
      <div className="flex items-center gap-2 border-b border-line px-3 py-2">
        <Wrench className="size-4 text-ink-muted" aria-hidden />
        <p className="text-sm font-medium">Service bills waiting at this branch</p>
        <Button
          variant="ghost"
          className="ml-auto px-2 py-1"
          aria-label="Close service bills"
          onClick={onClose}
        >
          <X className="size-4" aria-hidden />
        </Button>
      </div>
      <div className="p-3">
        <Input
          type="search"
          autoFocus
          aria-label="Search service bills"
          placeholder="Bill number or customer"
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
      </div>
      {bills.isError ? (
        <p className="px-3 pb-3 text-sm text-danger">{failureMessage(bills.error)}</p>
      ) : bills.isLoading ? (
        <p className="px-3 pb-3 text-sm text-ink-muted">Loading…</p>
      ) : items.length === 0 ? (
        <p className="px-3 pb-3 text-sm text-ink-muted">No service bills are waiting.</p>
      ) : (
        <ul className="max-h-72 divide-y divide-line overflow-y-auto border-t border-line">
          {items.map((b) => {
            const loaded = loadedIds.includes(b.id);
            return (
              <li key={b.id}>
                <button
                  type="button"
                  disabled={loaded || busyId !== null}
                  onClick={() => onChoose(b)}
                  className="flex w-full items-center gap-3 px-3 py-2.5 text-left text-sm hover:bg-canvas disabled:cursor-not-allowed disabled:text-ink-faint"
                >
                  <span className="min-w-0 flex-1">
                    <span className="block font-medium">{b.customer.name}</span>
                    <span className="font-mono text-xs text-ink-muted">
                      {b.number}
                      {b.job
                        ? ` · job ${b.job.number}`
                        : b.contract
                          ? ` · contract ${b.contract.number}`
                          : ''}
                      {' · '}
                      {formatDateTime(b.createdAt)}
                    </span>
                  </span>
                  <span className="text-right font-medium tabular-nums">
                    {busyId === b.id
                      ? 'Loading…'
                      : loaded
                        ? 'On this sale'
                        : formatMoney(b.total, b.currency)}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
