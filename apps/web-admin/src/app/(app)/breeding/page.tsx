'use client';

import { FRY_STAGES, type FryBatchSummary, type FryStage } from '@abos/contracts';
import { useInfiniteQuery } from '@tanstack/react-query';
import { Plus } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { StatusBadge } from '@/components/status-badge';
import {
  Alert,
  Badge,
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
import { pairLabel, rate, STAGE_TONES, useBreedingAccess, usePairs } from '@/lib/breeding';
import { formatDate, formatMoney } from '@/lib/format';

export default function FryBatchesPage() {
  const tenantId = useAuth().tenant?.tenant.id;
  const access = useBreedingAccess();
  const [status, setStatus] = useState<'active' | 'closed' | ''>('active');
  const [stage, setStage] = useState<FryStage | ''>('');
  const [pairId, setPairId] = useState('');
  const [text, setText] = useState('');
  const [q, setQ] = useState('');
  useEffect(() => {
    const t = setTimeout(() => setQ(text.trim()), 250);
    return () => clearTimeout(t);
  }, [text]);
  const pairs = usePairs('');

  const list = useInfiniteQuery({
    queryKey: ['fry-batches', tenantId, status, stage, pairId, q],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) =>
      api<{ items: FryBatchSummary[]; nextCursor: string | null }>('/breeding/batches', {
        query: {
          status: status || undefined,
          stage: stage || undefined,
          pairId: pairId || undefined,
          q: q || undefined,
          cursor: pageParam,
          limit: 50,
        },
      }),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    enabled: access.read,
  });
  const items = list.data?.pages.flatMap((p) => p.items) ?? [];

  if (!access.read) return <Alert>Your role does not include breeding records.</Alert>;

  return (
    <>
      <PageHeader
        title="Fry batches"
        description="Each spawn starts a fry batch: eggs or fry in the nursery, with a cost pool of feed, direct costs and treatments. Released offspring become livestock batches that carry their share of the pool."
        actions={
          access.manage && (
            <Link href="/breeding/spawn">
              <Button>
                <Plus className="size-4" aria-hidden /> Record a spawn
              </Button>
            </Link>
          )
        }
      />
      <Card>
        <div className="mb-4 flex flex-wrap gap-2">
          <Input
            type="search"
            aria-label="Search"
            placeholder="Fry batch, pair or listing"
            value={text}
            onChange={(e) => setText(e.target.value)}
            maxLength={40}
            className="w-56"
          />
          <Select
            aria-label="Status"
            value={status}
            onChange={(e) => setStatus(e.target.value as typeof status)}
            className="w-36"
          >
            <option value="active">Active</option>
            <option value="closed">Closed</option>
            <option value="">All</option>
          </Select>
          <Select
            aria-label="Stage"
            value={stage}
            onChange={(e) => setStage(e.target.value as typeof stage)}
            className="w-40"
          >
            <option value="">Every stage</option>
            {Object.entries(FRY_STAGES).map(([k, label]) => (
              <option key={k} value={k}>
                {label}
              </option>
            ))}
          </Select>
          <Select
            aria-label="Pair"
            value={pairId}
            onChange={(e) => setPairId(e.target.value)}
            className="w-56"
          >
            <option value="">Every pair</option>
            {pairs.data?.items.map((p) => (
              <option key={p.id} value={p.id}>
                {pairLabel(p)}
              </option>
            ))}
          </Select>
        </div>
        {list.isError ? (
          <Alert>{errorMessage(list.error)}</Alert>
        ) : list.isLoading ? (
          <Loading />
        ) : items.length === 0 ? (
          <EmptyState title="No fry batches match">
            {access.manage ? 'Record a spawn of a breeding pair to start one.' : undefined}
          </EmptyState>
        ) : (
          <>
            <Table
              head={[
                'Fry batch',
                'Pair',
                'Listing',
                'Spawned',
                'Stage',
                'Count',
                'Tank',
                'Survival',
                'Released',
                'Pool',
                'Status',
              ]}
            >
              {items.map((f) => (
                <tr key={f.id}>
                  <Td>
                    <Link
                      href={`/breeding/batches/${f.id}`}
                      className="font-mono text-xs font-medium text-brand-700 hover:underline"
                    >
                      {f.number}
                    </Link>
                  </Td>
                  <Td className="text-xs">
                    <Link href={`/breeding/pairs/${f.pairId}`} className="text-brand-700 hover:underline">
                      {pairLabel({ number: f.pairNumber, name: f.pairName })}
                    </Link>
                  </Td>
                  <Td>{f.listingName}</Td>
                  <Td className="whitespace-nowrap text-xs">{formatDate(f.spawnedOn)}</Td>
                  <Td>
                    <Badge tone={STAGE_TONES[f.stage]}>{FRY_STAGES[f.stage]}</Badge>
                  </Td>
                  <Td>{f.count}</Td>
                  <Td className="font-mono text-xs">{f.tankCode ?? '—'}</Td>
                  <Td>{rate(f.survivalRate)}</Td>
                  <Td>{f.released}</Td>
                  <Td className="whitespace-nowrap">{formatMoney(f.value, f.currency)}</Td>
                  <Td>
                    <StatusBadge status={f.status} />
                  </Td>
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
