'use client';

import { BATCH_STATUSES, type BatchStatus, type BatchSummary } from '@abos/contracts';
import { useInfiniteQuery } from '@tanstack/react-query';
import { BookOpen, Plus, Waves } from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';
import { BatchStatusBadge } from '@/components/batch-status';
import {
  Alert,
  Button,
  Card,
  EmptyState,
  Input,
  Loading,
  PageHeader,
  Select,
  Table,
  Td,
} from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { formatMoney } from '@/lib/format';
import { useListings, useLivestockAccess } from '@/lib/livestock';
import { useWarehouses } from '@/lib/queries';

const STATUSES = Object.entries(BATCH_STATUSES) as [BatchStatus, string][];

export default function LivestockBatchesPage() {
  const auth = useAuth();
  const access = useLivestockAccess();
  const tenantId = auth.tenant?.tenant.id;
  const warehouses = useWarehouses();
  const listings = useListings('', '');
  const [status, setStatus] = useState<string>('live');
  const [listingId, setListingId] = useState('');
  const [warehouseId, setWarehouseId] = useState('');
  const [q, setQ] = useState('');
  const [search, setSearch] = useState('');

  const list = useInfiniteQuery({
    queryKey: ['livestock-batches', tenantId, status, listingId, warehouseId, search],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) =>
      api<{ items: BatchSummary[]; nextCursor: string | null }>('/livestock/batches', {
        query: {
          status: status || undefined,
          listingId: listingId || undefined,
          warehouseId: warehouseId || undefined,
          q: search || undefined,
          cursor: pageParam,
          limit: 50,
        },
      }),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    enabled: access.read,
  });
  const items = list.data?.pages.flatMap((p) => p.items) ?? [];

  if (!access.read)
    return (
      <Alert kind="info">
        Your role can change the mortality policy only.{' '}
        <Link href="/livestock/settings" className="font-medium underline">
          Open livestock settings
        </Link>
        .
      </Alert>
    );

  return (
    <>
      <PageHeader
        title="Livestock"
        description="Batches of live animals, counted in whole heads. Head counts and values change only through the livestock ledger."
        actions={
          <div className="flex flex-wrap gap-2">
            {access.tanks && (
              <Link href="/tanks">
                <Button variant="secondary">
                  <Waves className="size-4" aria-hidden /> Tanks
                </Button>
              </Link>
            )}
            <Link href="/species">
              <Button variant="secondary">
                <BookOpen className="size-4" aria-hidden /> Species
              </Button>
            </Link>
            {access.adjust && (
              <Link href="/livestock/batches/new">
                <Button>
                  <Plus className="size-4" aria-hidden /> New opening batch
                </Button>
              </Link>
            )}
          </div>
        }
      />
      <Card>
        <div className="mb-4 flex flex-wrap gap-2">
          <Select
            aria-label="Status"
            value={status}
            onChange={(e) => setStatus(e.target.value)}
            className="w-44"
          >
            <option value="live">Live (not depleted)</option>
            <option value="">All statuses</option>
            {STATUSES.map(([k, label]) => (
              <option key={k} value={k}>
                {label}
              </option>
            ))}
          </Select>
          <Select
            aria-label="Listing"
            value={listingId}
            onChange={(e) => setListingId(e.target.value)}
            className="w-56"
          >
            <option value="">All listings</option>
            {listings.data?.items.map((l) => (
              <option key={l.id} value={l.id}>
                {l.code} · {l.name}
              </option>
            ))}
          </Select>
          <Select
            aria-label="Warehouse"
            value={warehouseId}
            onChange={(e) => setWarehouseId(e.target.value)}
            className="w-52"
          >
            <option value="">All warehouses</option>
            {warehouses.data?.items.map((w) => (
              <option key={w.id} value={w.id}>
                {w.code} · {w.name}
              </option>
            ))}
          </Select>
          <form
            className="flex gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              setSearch(q.trim());
            }}
          >
            <Input
              type="search"
              aria-label="Search batches"
              placeholder="Batch number"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              maxLength={40}
              className="w-44"
            />
            <Button type="submit" variant="secondary">
              Search
            </Button>
          </form>
        </div>
        {list.isError ? (
          <Alert>{errorMessage(list.error)}</Alert>
        ) : list.isLoading ? (
          <Loading />
        ) : items.length === 0 ? (
          <EmptyState title="No batches match">
            {access.adjust
              ? 'Record the animals already in the shop as an opening batch.'
              : 'Batches appear here once livestock is recorded.'}
          </EmptyState>
        ) : (
          <>
            <Table
              head={[
                'Number',
                'Listing',
                'Warehouse',
                'Tanks',
                'Status',
                'On hand / received',
                'Mortality',
                'Value',
                'Unit cost',
              ]}
            >
              {items.map((b) => (
                <tr key={b.id} className="hover:bg-canvas">
                  <Td>
                    <Link
                      href={`/livestock/batches/${b.id}`}
                      className="font-mono text-xs font-medium text-brand-700 hover:underline"
                    >
                      {b.number}
                    </Link>
                  </Td>
                  <Td>
                    <div className="font-medium">{b.listingName}</div>
                    <div className="font-mono text-xs text-ink-muted">{b.listingCode}</div>
                  </Td>
                  <Td className="font-mono text-xs">{b.warehouseCode}</Td>
                  <Td className="text-xs">
                    {b.tanks.length === 0
                      ? '—'
                      : b.tanks.map((t) => `${t.tankCode ?? 'No tank'} (${t.onHand})`).join(', ')}
                  </Td>
                  <Td>
                    <BatchStatusBadge status={b.status} quarantineUntil={b.quarantineUntil} />
                  </Td>
                  <Td className="whitespace-nowrap">
                    {b.onHand} / {b.quantityReceived}
                  </Td>
                  <Td className={b.mortality > 0 ? 'text-danger' : undefined}>{b.mortality}</Td>
                  <Td className="whitespace-nowrap">{formatMoney(b.value, b.currency)}</Td>
                  <Td className="whitespace-nowrap">{formatMoney(b.unitCost, b.currency)}</Td>
                </tr>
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
