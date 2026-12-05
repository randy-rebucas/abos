'use client';

import { MORTALITY_CAUSES, type Mortality, type MortalityCause } from '@abos/contracts';
import { useInfiniteQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { useState } from 'react';
import {
  Alert,
  Badge,
  Button,
  Card,
  Checkbox,
  EmptyState,
  Facts,
  Field,
  Input,
  Loading,
  PageHeader,
  Select,
  Table,
  Td,
} from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { formatDate, formatMoney } from '@/lib/format';
import { useListings, useLivestockAccess } from '@/lib/livestock';

interface MortalityPage {
  items: Mortality[];
  nextCursor: string | null;
  totals: { quantity: number; headCost: number; bookedLoss: number };
}

export default function MortalityListPage() {
  const auth = useAuth();
  const access = useLivestockAccess();
  const tenantId = auth.tenant?.tenant.id;
  const currency = auth.tenant?.tenant.baseCurrency ?? 'PHP';
  const listings = useListings('', '');
  const [cause, setCause] = useState<MortalityCause | ''>('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [listingId, setListingId] = useState('');
  const [includeVoided, setIncludeVoided] = useState(false);

  const list = useInfiniteQuery({
    queryKey: ['livestock-mortality', tenantId, cause, from, to, listingId, includeVoided],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) =>
      api<MortalityPage>('/livestock/mortality', {
        query: {
          cause: cause || undefined,
          from: from || undefined,
          to: to || undefined,
          listingId: listingId || undefined,
          includeVoided: includeVoided ? 'true' : undefined,
          cursor: pageParam,
          limit: 50,
        },
      }),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    enabled: access.read,
  });
  const items = list.data?.pages.flatMap((p) => p.items) ?? [];
  const totals = list.data?.pages[0]?.totals;

  if (!access.read) return <Alert>Your role does not include livestock mortality.</Alert>;

  return (
    <>
      <PageHeader
        title="Mortality"
        description="Animals that died, with what they cost. Record a death from the batch's page."
      />
      <div className="space-y-6">
        <Card>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <Field label="Cause">
              <Select value={cause} onChange={(e) => setCause(e.target.value as MortalityCause | '')}>
                <option value="">All causes</option>
                {Object.entries(MORTALITY_CAUSES).map(([k, label]) => (
                  <option key={k} value={k}>
                    {label}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Listing">
              <Select value={listingId} onChange={(e) => setListingId(e.target.value)}>
                <option value="">All listings</option>
                {listings.data?.items.map((l) => (
                  <option key={l.id} value={l.id}>
                    {l.code} · {l.name}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="From">
              <Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
            </Field>
            <Field label="To">
              <Input type="date" value={to} onChange={(e) => setTo(e.target.value)} />
            </Field>
          </div>
          <div className="mt-3">
            <Checkbox
              label="Include voided records"
              checked={includeVoided}
              onChange={(e) => setIncludeVoided(e.target.checked)}
            />
          </div>
        </Card>
        {totals && (
          <Card title="Totals" description="Records matching the filters, not counting voided ones.">
            <Facts
              items={[
                ['Heads', totals.quantity],
                ['Head cost', formatMoney(totals.headCost, currency)],
                ['Booked as loss', formatMoney(totals.bookedLoss, currency)],
              ]}
            />
          </Card>
        )}
        <Card>
          {list.isError ? (
            <Alert>{errorMessage(list.error)}</Alert>
          ) : list.isLoading ? (
            <Loading />
          ) : items.length === 0 ? (
            <EmptyState title="No mortality records match" />
          ) : (
            <>
              <Table
                head={[
                  'Number',
                  'Date',
                  'Listing',
                  'Batch',
                  'Tank',
                  'Heads',
                  'Cause',
                  'Head cost',
                  'Booked loss',
                ]}
              >
                {items.map((m) => (
                  <tr key={m.id} className="hover:bg-canvas">
                    <Td>
                      <Link
                        href={`/livestock/mortality/${m.id}`}
                        className="font-mono text-xs font-medium text-brand-700 hover:underline"
                      >
                        {m.number}
                      </Link>
                      {m.voidedAt && (
                        <div>
                          <Badge tone="danger">voided</Badge>
                        </div>
                      )}
                    </Td>
                    <Td className="whitespace-nowrap">{formatDate(m.occurredOn)}</Td>
                    <Td>
                      {m.listingName}
                      {m.itemTag && <div className="font-mono text-xs text-ink-muted">{m.itemTag}</div>}
                    </Td>
                    <Td>
                      <Link
                        href={`/livestock/batches/${m.batchId}`}
                        className="font-mono text-xs text-brand-700 hover:underline"
                      >
                        {m.batchNumber}
                      </Link>
                    </Td>
                    <Td className="font-mono text-xs">{m.tankCode ?? '—'}</Td>
                    <Td>{m.quantity}</Td>
                    <Td>{MORTALITY_CAUSES[m.cause]}</Td>
                    <Td className="whitespace-nowrap">{formatMoney(m.headCost, m.currency)}</Td>
                    <Td className="whitespace-nowrap">{formatMoney(m.bookedLoss, m.currency)}</Td>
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
      </div>
    </>
  );
}
