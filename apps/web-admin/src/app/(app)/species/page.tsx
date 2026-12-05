'use client';

import { SPECIES_GROUPS, type SpeciesGroup, type SpeciesSummary } from '@abos/contracts';
import { useInfiniteQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { useState } from 'react';
import {
  Alert,
  BackLink,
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
import { WATER_TYPES } from '@/lib/livestock';

export default function SpeciesPage() {
  const tenantId = useAuth().tenant?.tenant.id;
  const [q, setQ] = useState('');
  const [search, setSearch] = useState('');
  const [group, setGroup] = useState<SpeciesGroup | ''>('');
  const list = useInfiniteQuery({
    queryKey: ['species', tenantId, search, group, 'page'],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) =>
      api<{ items: SpeciesSummary[]; nextCursor: string | null }>('/species', {
        query: { q: search || undefined, group: group || undefined, cursor: pageParam, limit: 50 },
      }),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });
  const items = list.data?.pages.flatMap((p) => p.items) ?? [];

  return (
    <>
      <BackLink href="/livestock">Livestock</BackLink>
      <PageHeader
        title="Species knowledge"
        description="Care facts curated by ABOS, each with its source. The knowledge base grows over time; a shop can still list a species that is not here by naming it itself."
      />
      <Card>
        <div className="mb-4 flex flex-wrap gap-2">
          <form
            className="flex gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              setSearch(q.trim());
            }}
          >
            <Input
              type="search"
              aria-label="Search species"
              placeholder="Scientific or common name"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              maxLength={80}
              className="w-64"
            />
            <Button type="submit" variant="secondary">
              Search
            </Button>
          </form>
          <Select
            aria-label="Species group"
            value={group}
            onChange={(e) => setGroup(e.target.value as SpeciesGroup | '')}
            className="w-52"
          >
            <option value="">All groups</option>
            {Object.entries(SPECIES_GROUPS).map(([k, label]) => (
              <option key={k} value={k}>
                {label}
              </option>
            ))}
          </Select>
        </div>
        {list.isError ? (
          <Alert>{errorMessage(list.error)}</Alert>
        ) : list.isLoading ? (
          <Loading />
        ) : items.length === 0 ? (
          <EmptyState title={search || group ? 'No published species match' : 'No species published yet'}>
            The species knowledge base is curated by ABOS and grows over time. You can still list any species
            by naming it yourself under Livestock → Listings.
          </EmptyState>
        ) : (
          <>
            <Table head={['Scientific name', 'Common names', 'Group', 'Water']}>
              {items.map((s) => (
                <tr key={s.id} className="hover:bg-canvas">
                  <Td>
                    <Link href={`/species/${s.id}`} className="italic text-brand-700 hover:underline">
                      {s.scientificName}
                    </Link>
                  </Td>
                  <Td>{s.commonNames.join(', ') || '—'}</Td>
                  <Td className="text-xs">{SPECIES_GROUPS[s.group]}</Td>
                  <Td className="text-xs">{s.waterType ? WATER_TYPES[s.waterType] : '—'}</Td>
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
