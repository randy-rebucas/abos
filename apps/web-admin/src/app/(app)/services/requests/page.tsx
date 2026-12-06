'use client';

import type { ServiceRequest } from '@abos/contracts';
import { REQUEST_STATUSES, SERVICE_KINDS } from '@abos/contracts';
import { Plus, Smartphone } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { MoreButton, RequireServicesRead, ServiceStatus } from '@/components/services-common';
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
import { errorMessage } from '@/lib/api';
import { formatDate, formatDateTime } from '@/lib/format';
import { usePagedList, useServicesAccess } from '@/lib/services';

export default function RequestsPage() {
  return (
    <RequireServicesRead>
      <RequestsList />
    </RequireServicesRead>
  );
}

function RequestsList() {
  const access = useServicesAccess();
  const [status, setStatus] = useState('open');
  const [text, setText] = useState('');
  const [q, setQ] = useState('');
  useEffect(() => {
    const t = setTimeout(() => setQ(text.trim()), 250);
    return () => clearTimeout(t);
  }, [text]);
  const list = usePagedList<ServiceRequest>('service-requests', '/service-requests', { status, q });

  return (
    <>
      <PageHeader
        title="Service requests"
        description="What customers ask for, at the counter, by phone or from the customer app. Quote a request, or schedule it directly."
        actions={
          access.manage && (
            <Link href="/services/requests/new">
              <Button>
                <Plus className="size-4" aria-hidden /> New request
              </Button>
            </Link>
          )
        }
      />
      <Card>
        <div className="mb-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Field label="Status">
            <Select value={status} onChange={(e) => setStatus(e.target.value)}>
              <option value="">All</option>
              {Object.entries(REQUEST_STATUSES).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Search">
            <Input
              type="search"
              placeholder="Number, customer or description"
              value={text}
              onChange={(e) => setText(e.target.value)}
            />
          </Field>
        </div>
        {list.isError ? (
          <Alert>{errorMessage(list.error)}</Alert>
        ) : list.isLoading ? (
          <Loading />
        ) : list.items.length === 0 ? (
          <EmptyState title="No service requests" />
        ) : (
          <>
            <Table head={['Request', 'Received', 'Customer', 'Service', 'Preferred', 'Status']}>
              {list.items.map((r) => (
                <tr key={r.id}>
                  <Td>
                    <Link
                      href={`/services/requests/${r.id}`}
                      className="font-mono text-xs font-medium text-brand-700 hover:underline"
                    >
                      {r.number}
                    </Link>
                    {r.source === 'customer_app' && (
                      <Smartphone
                        className="ml-1 inline size-3.5 text-ink-muted"
                        aria-label="From the customer app"
                      />
                    )}
                  </Td>
                  <Td className="whitespace-nowrap">{formatDateTime(r.createdAt)}</Td>
                  <Td>{r.customer.name}</Td>
                  <Td>
                    {SERVICE_KINDS[r.kind]}
                    <span className="block max-w-md truncate text-xs text-ink-muted">{r.description}</span>
                  </Td>
                  <Td className="whitespace-nowrap">
                    {r.preferredFrom || r.preferredTo
                      ? `${formatDate(r.preferredFrom)} – ${formatDate(r.preferredTo)}`
                      : '—'}
                  </Td>
                  <Td>
                    <ServiceStatus of="request" status={r.status} />
                  </Td>
                </tr>
              ))}
            </Table>
            <MoreButton
              hasMore={!!list.hasNextPage}
              busy={list.isFetchingNextPage}
              onClick={() => void list.fetchNextPage()}
            />
          </>
        )}
      </Card>
    </>
  );
}
