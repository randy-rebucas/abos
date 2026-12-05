'use client';

import { PAIR_KINDS } from '@abos/contracts';
import { Plus } from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';
import { StatusBadge } from '@/components/status-badge';
import { Alert, Button, Card, EmptyState, Loading, PageHeader, Select, Table, Td } from '@/components/ui';
import { errorMessage } from '@/lib/api';
import { parentsText, rate, useBreedingAccess, usePairs } from '@/lib/breeding';
import { formatDate } from '@/lib/format';

export default function PairsPage() {
  const access = useBreedingAccess();
  const [status, setStatus] = useState<'active' | 'retired' | ''>('active');
  const pairs = usePairs(status);

  if (!access.read) return <Alert>Your role does not include breeding records.</Alert>;

  return (
    <>
      <PageHeader
        title="Breeding pairs"
        description="A pair names a tagged sire and dam; a spawning group names whole broodstock batches. Parents are broodstock: counted and valued as livestock, never sold."
        actions={
          access.manage && (
            <div className="flex flex-wrap gap-2">
              <Link href="/breeding/pairs/broodstock">
                <Button variant="secondary">Set aside broodstock</Button>
              </Link>
              <Link href="/breeding/pairs/new">
                <Button>
                  <Plus className="size-4" aria-hidden /> Register a pair
                </Button>
              </Link>
            </div>
          )
        }
      />
      <Card>
        <div className="mb-4">
          <Select
            aria-label="Status"
            value={status}
            onChange={(e) => setStatus(e.target.value as typeof status)}
            className="w-40"
          >
            <option value="active">Active</option>
            <option value="retired">Retired</option>
            <option value="">All</option>
          </Select>
        </div>
        {pairs.isError ? (
          <Alert>{errorMessage(pairs.error)}</Alert>
        ) : pairs.isLoading ? (
          <Loading />
        ) : (pairs.data?.items.length ?? 0) === 0 ? (
          <EmptyState title="No breeding pairs">
            {access.manage
              ? 'Set animals aside as broodstock, then register them as a pair or group.'
              : undefined}
          </EmptyState>
        ) : (
          <Table
            head={[
              'Pair',
              'Kind',
              'Listing',
              'Parents',
              'Tank',
              'Spawns',
              'Last spawn',
              'Hatch rate',
              'Survival',
              'In nursery',
              'Status',
            ]}
          >
            {pairs.data!.items.map((p) => (
              <tr key={p.id}>
                <Td>
                  <Link
                    href={`/breeding/pairs/${p.id}`}
                    className="font-mono text-xs font-medium text-brand-700 hover:underline"
                  >
                    {p.number}
                  </Link>
                  {p.name && <div className="text-xs">{p.name}</div>}
                </Td>
                <Td className="text-xs">{PAIR_KINDS[p.kind]}</Td>
                <Td>{p.listingName}</Td>
                <Td className="font-mono text-xs">{parentsText(p)}</Td>
                <Td className="font-mono text-xs">{p.tankCode ?? '—'}</Td>
                <Td>{p.spawns}</Td>
                <Td className="whitespace-nowrap text-xs">{formatDate(p.lastSpawnedOn)}</Td>
                <Td>{rate(p.hatchRate)}</Td>
                <Td>{rate(p.survivalRate)}</Td>
                <Td>{p.activeFryBatches}</Td>
                <Td>
                  <StatusBadge status={p.status} />
                </Td>
              </tr>
            ))}
          </Table>
        )}
      </Card>
    </>
  );
}
