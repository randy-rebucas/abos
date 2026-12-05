'use client';

import { SYMPTOMS, type Observation } from '@abos/contracts';
import { useInfiniteQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { Suspense, useState } from 'react';
import { ObservationForm } from '@/components/observation-form';
import {
  Alert,
  Badge,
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
import { api, errorMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { SEVERITY_LABELS, SEVERITY_TONES, type Severity, useCareAccess } from '@/lib/care';
import { formatDateTime } from '@/lib/format';

export default function ObservationsPage() {
  return (
    <Suspense fallback={<Loading />}>
      <Observations />
    </Suspense>
  );
}

function Observations() {
  const params = useSearchParams();
  const presetBatchId = params.get('batchId') ?? undefined;
  const tenantId = useAuth().tenant?.tenant.id;
  const access = useCareAccess();
  const [severity, setSeverity] = useState<Severity | ''>('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [recording, setRecording] = useState(params.get('record') === '1');

  const list = useInfiniteQuery({
    queryKey: ['observations', tenantId, presetBatchId ?? '', severity, from, to],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) =>
      api<{ items: Observation[]; nextCursor: string | null }>('/health/observations', {
        query: {
          batchId: presetBatchId,
          severity: severity || undefined,
          from: from || undefined,
          to: to || undefined,
          cursor: pageParam,
          limit: 50,
        },
      }),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    enabled: access.health,
  });
  const items = list.data?.pages.flatMap((p) => p.items) ?? [];

  if (!access.health) return <Alert>Your role does not include health records.</Alert>;

  return (
    <>
      <PageHeader
        title="Health observations"
        description="Signs people have seen on batches, as they recorded them. Observations are not diagnoses."
        actions={
          access.record &&
          !recording && <Button onClick={() => setRecording(true)}>Record observation</Button>
        }
      />
      <div className="space-y-6">
        {recording && access.record && (
          <>
            {!access.batches && (
              <Alert kind="info">Choosing a batch needs permission to read livestock.</Alert>
            )}
            <ObservationForm presetBatchId={presetBatchId} />
            <Button variant="ghost" onClick={() => setRecording(false)}>
              Close the form
            </Button>
          </>
        )}
        <Card>
          {presetBatchId && (
            <p className="mb-3 text-sm">
              Showing one batch.{' '}
              <Link href="/care/observations" className="font-medium text-brand-700 underline">
                Show all
              </Link>
            </p>
          )}
          <div className="grid gap-3 sm:grid-cols-3">
            <Field label="Severity">
              <Select value={severity} onChange={(e) => setSeverity(e.target.value as Severity | '')}>
                <option value="">All</option>
                {Object.entries(SEVERITY_LABELS).map(([k, label]) => (
                  <option key={k} value={k}>
                    {label}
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
        </Card>
        <Card>
          {list.isError ? (
            <Alert>{errorMessage(list.error)}</Alert>
          ) : list.isLoading ? (
            <Loading />
          ) : items.length === 0 ? (
            <EmptyState title="No observations match" />
          ) : (
            <>
              <ObservationTable items={items} />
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

function ObservationTable({ items }: { items: Observation[] }) {
  return (
    <Table head={['Seen', 'Number', 'Batch', 'Tank', 'Signs', 'Severity', 'Affected', 'By']}>
      {items.map((o) => (
        <tr key={o.id}>
          <Td className="whitespace-nowrap text-xs">{formatDateTime(o.observedAt)}</Td>
          <Td className="font-mono text-xs">{o.number}</Td>
          <Td>
            <Link
              href={`/livestock/batches/${o.batchId}`}
              className="font-mono text-xs font-medium text-brand-700 hover:underline"
            >
              {o.batchNumber}
            </Link>
            <div className="text-xs text-ink-muted">{o.listingName}</div>
          </Td>
          <Td className="font-mono text-xs">
            {o.tankId ? (
              <Link href={`/tanks/${o.tankId}`} className="text-brand-700 hover:underline">
                {o.tankCode}
              </Link>
            ) : (
              '—'
            )}
          </Td>
          <Td className="text-xs">
            {o.symptoms.map((s) => SYMPTOMS[s]).join(', ') || '—'}
            {o.notes && <div className="mt-0.5 whitespace-pre-line text-ink-muted">{o.notes}</div>}
          </Td>
          <Td>
            <Badge tone={SEVERITY_TONES[o.severity]}>{SEVERITY_LABELS[o.severity]}</Badge>
          </Td>
          <Td>{o.affectedCount ?? '—'}</Td>
          <Td className="text-xs">{o.recordedByName ?? '—'}</Td>
        </tr>
      ))}
    </Table>
  );
}
