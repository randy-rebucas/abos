'use client';

import { BATCH_STATUSES, type BatchSummary } from '@abos/contracts';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { api, errorMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { Input, Select } from './ui';

/** Live batches (every status but depleted), the first 100 that match a search. */
export function useLiveBatches(q: string, enabled = true) {
  const tenantId = useAuth().tenant?.tenant.id;
  return useQuery({
    queryKey: ['livestock-batches', tenantId, 'live-picker', q],
    queryFn: () =>
      api<{ items: BatchSummary[]; nextCursor: string | null }>('/livestock/batches', {
        query: { status: 'live', q: q || undefined, limit: 100 },
      }),
    enabled,
  });
}

/** Search live batches by number or listing and choose one. */
export function BatchPicker({
  value,
  onPick,
  excludeIds = [],
  label = 'Batch',
}: {
  value: string;
  onPick: (b: BatchSummary | null) => void;
  excludeIds?: string[];
  label?: string;
}) {
  const [text, setText] = useState('');
  const [q, setQ] = useState('');
  useEffect(() => {
    const t = setTimeout(() => setQ(text.trim()), 250);
    return () => clearTimeout(t);
  }, [text]);
  const batches = useLiveBatches(q);
  const items = (batches.data?.items ?? []).filter((b) => b.id === value || !excludeIds.includes(b.id));
  return (
    <div className="flex flex-wrap gap-2">
      <Input
        type="search"
        aria-label={`${label}: search`}
        placeholder="Search batch or listing"
        value={text}
        onChange={(e) => setText(e.target.value)}
        maxLength={40}
        className="w-56"
      />
      <Select
        aria-label={label}
        value={value}
        onChange={(e) => onPick(items.find((b) => b.id === e.target.value) ?? null)}
        className="min-w-64 flex-1"
      >
        <option value="">
          {batches.isLoading ? 'Loading…' : batches.isError ? errorMessage(batches.error) : 'Choose a batch…'}
        </option>
        {items.map((b) => (
          <option key={b.id} value={b.id}>
            {b.number} · {b.listingName} · {b.onHand} on hand · {BATCH_STATUSES[b.status]} ({b.warehouseCode})
          </option>
        ))}
      </Select>
    </div>
  );
}
