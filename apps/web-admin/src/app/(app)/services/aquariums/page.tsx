'use client';

import type { ServiceAquarium } from '@abos/contracts';
import { Plus } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { MoreButton, RequireServicesRead } from '@/components/services-common';
import { StatusBadge } from '@/components/status-badge';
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
import { formatDate, formatQty, humanize } from '@/lib/format';
import { usePagedList, useServicesAccess } from '@/lib/services';

export default function ServiceAquariumsPage() {
  return (
    <RequireServicesRead>
      <AquariumsList />
    </RequireServicesRead>
  );
}

function AquariumsList() {
  const access = useServicesAccess();
  const [status, setStatus] = useState('active');
  const [text, setText] = useState('');
  const [q, setQ] = useState('');
  useEffect(() => {
    const t = setTimeout(() => setQ(text.trim()), 250);
    return () => clearTimeout(t);
  }, [text]);
  const list = usePagedList<ServiceAquarium>('service-aquariums', '/service-aquariums', { status, q });
  return (
    <>
      <PageHeader
        title="Serviced aquariums"
        description="Customers' aquariums the shop looks after, with their address and water profile."
        actions={
          access.manage && (
            <Link href="/services/aquariums/new">
              <Button>
                <Plus className="size-4" aria-hidden /> Add aquarium
              </Button>
            </Link>
          )
        }
      />
      <Card>
        <div className="mb-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Field label="Status">
            <Select value={status} onChange={(e) => setStatus(e.target.value)}>
              <option value="active">Active</option>
              <option value="retired">Retired</option>
              <option value="">All</option>
            </Select>
          </Field>
          <Field label="Search">
            <Input
              type="search"
              placeholder="Aquarium or customer"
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
          <EmptyState title="No aquariums" />
        ) : (
          <>
            <Table head={['Aquarium', 'Customer', 'Water', 'Profile', 'Address', 'Last visit', 'Status']}>
              {list.items.map((a) => (
                <tr key={a.id}>
                  <Td>
                    <Link
                      href={`/services/aquariums/${a.id}`}
                      className="font-medium text-brand-700 hover:underline"
                    >
                      {a.name}
                    </Link>
                  </Td>
                  <Td>{a.customer.name}</Td>
                  <Td>
                    {humanize(a.waterType)}
                    {a.volumeLiters != null && (
                      <span className="block text-xs text-ink-muted">{formatQty(a.volumeLiters)} L</span>
                    )}
                  </Td>
                  <Td>{a.profile?.name ?? '—'}</Td>
                  <Td>{a.address?.text ?? '—'}</Td>
                  <Td>{formatDate(a.lastVisitAt)}</Td>
                  <Td>
                    <StatusBadge status={a.status} />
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
