'use client';

import type { TillOrder } from '@abos/contracts';
import { FULFILMENTS } from '@abos/contracts';
import { useQuery } from '@tanstack/react-query';
import { Globe, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { api, failureMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { formatMoney } from '@/lib/format';
import { Button, Input } from './ui';

/**
 * Online orders waiting at this till's warehouse (Milestone 11b, ADR-039). Choosing one hands it to
 * the register, which puts its lines in the cart at the ordered prices and, when it was paid online,
 * its "Paid online" payment, or for a wholesale order on account, its customer and an account payment
 * for the whole total (ADR-040). Online only.
 */
export function TillOnlineOrders({
  terminalId,
  onChoose,
  onClose,
  loadedId,
}: {
  terminalId: string;
  onChoose: (order: TillOrder) => void;
  onClose: () => void;
  loadedId: string | null;
}) {
  const tenantId = useAuth().tenant?.tenant.id;
  const [text, setText] = useState('');
  const [q, setQ] = useState('');
  useEffect(() => {
    const t = setTimeout(() => setQ(text.trim()), 250);
    return () => clearTimeout(t);
  }, [text]);
  const orders = useQuery({
    queryKey: ['orders', tenantId, 'till', terminalId, q],
    queryFn: () => api<TillOrder[]>('/pos/orders', { query: { terminalId, q: q || undefined } }),
    staleTime: 0,
  });
  const items = orders.data ?? [];
  return (
    <div className="rounded-lg border border-line bg-surface">
      <div className="flex items-center gap-2 border-b border-line px-3 py-2">
        <Globe className="size-4 text-ink-muted" aria-hidden />
        <p className="text-sm font-medium">Online orders for this store</p>
        <Button
          variant="ghost"
          className="ml-auto px-2 py-1"
          aria-label="Close online orders"
          onClick={onClose}
        >
          <X className="size-4" aria-hidden />
        </Button>
      </div>
      <div className="p-3">
        <Input
          type="search"
          autoFocus
          aria-label="Search online orders"
          placeholder="Order number, name or phone"
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
      </div>
      {orders.isError ? (
        <p className="px-3 pb-3 text-sm text-danger">{failureMessage(orders.error)}</p>
      ) : orders.isLoading ? (
        <p className="px-3 pb-3 text-sm text-ink-muted">Loading…</p>
      ) : items.length === 0 ? (
        <p className="px-3 pb-3 text-sm text-ink-muted">No online orders are waiting.</p>
      ) : (
        <ul className="max-h-72 divide-y divide-line overflow-y-auto border-t border-line">
          {items.map((o) => {
            const loaded = loadedId === o.id;
            return (
              <li key={o.id}>
                <button
                  type="button"
                  disabled={loaded || loadedId !== null}
                  onClick={() => onChoose(o)}
                  className="flex w-full items-center gap-3 px-3 py-2.5 text-left text-sm hover:bg-canvas disabled:cursor-not-allowed disabled:text-ink-faint"
                >
                  <span className="min-w-0 flex-1">
                    <span className="block font-medium">
                      {o.customer ? `${o.customer.name} · ${o.contactName}` : o.contactName}
                    </span>
                    <span className="font-mono text-xs text-ink-muted">
                      {o.number} · {FULFILMENTS[o.fulfilment]} · {o.status === 'ready' ? 'ready' : o.status}
                    </span>
                  </span>
                  <span className="text-right">
                    <span className="block font-medium tabular-nums">
                      {loaded ? 'On this sale' : formatMoney(o.total)}
                    </span>
                    <span
                      className={`text-xs ${o.paidOnline > 0 || o.onAccount > 0 ? 'text-success' : 'text-warn'}`}
                    >
                      {o.paidOnline > 0 ? 'Paid online' : o.onAccount > 0 ? 'On account' : 'Pay now'}
                    </span>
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
