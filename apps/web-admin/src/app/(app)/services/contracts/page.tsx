'use client';

import type { ServiceContract } from '@abos/contracts';
import { CONTRACT_BILLING, CONTRACT_STATUSES } from '@abos/contracts';
import { Plus } from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';
import { MoreButton, RequireServicesRead, ServiceStatus } from '@/components/services-common';
import {
  Alert,
  Button,
  Card,
  EmptyState,
  Field,
  Loading,
  PageHeader,
  Select,
  Table,
  Td,
} from '@/components/ui';
import { errorMessage } from '@/lib/api';
import { formatDate, formatMoney } from '@/lib/format';
import { usePagedList, useServicesAccess } from '@/lib/services';

export default function ContractsPage() {
  return (
    <RequireServicesRead>
      <ContractsList />
    </RequireServicesRead>
  );
}

function ContractsList() {
  const access = useServicesAccess();
  const [status, setStatus] = useState('active');
  const list = usePagedList<ServiceContract>('service-contracts', '/service-contracts', { status });
  return (
    <>
      <PageHeader
        title="Service contracts"
        description="Recurring maintenance: visits are scheduled two weeks ahead, billed after each visit or as a monthly fee."
        actions={
          access.manage && (
            <Link href="/services/contracts/new">
              <Button>
                <Plus className="size-4" aria-hidden /> New contract
              </Button>
            </Link>
          )
        }
      />
      <Card>
        <div className="mb-4 w-48">
          <Field label="Status">
            <Select value={status} onChange={(e) => setStatus(e.target.value)}>
              <option value="">All</option>
              {Object.entries(CONTRACT_STATUSES).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </Select>
          </Field>
        </div>
        {list.isError ? (
          <Alert>{errorMessage(list.error)}</Alert>
        ) : list.isLoading ? (
          <Loading />
        ) : list.items.length === 0 ? (
          <EmptyState title="No service contracts" />
        ) : (
          <>
            <Table head={['Contract', 'Customer', 'Aquarium', 'Visits', 'Billing', 'Period', 'Status']}>
              {list.items.map((c) => (
                <tr key={c.id}>
                  <Td>
                    <Link
                      href={`/services/contracts/${c.id}`}
                      className="font-mono text-xs font-medium text-brand-700 hover:underline"
                    >
                      {c.number}
                    </Link>
                    <span className="block">{c.title}</span>
                  </Td>
                  <Td>{c.customer.name}</Td>
                  <Td>{c.aquarium.name}</Td>
                  <Td>
                    Every {c.intervalDays} {c.intervalDays === 1 ? 'day' : 'days'} at{' '}
                    {c.visitTime.slice(0, 5)}
                    {c.technician && (
                      <span className="block text-xs text-ink-muted">{c.technician.name}</span>
                    )}
                  </Td>
                  <Td>
                    {c.billing === 'monthly'
                      ? `${formatMoney(c.monthlyFee, c.currency)} a month`
                      : CONTRACT_BILLING[c.billing]}
                  </Td>
                  <Td className="whitespace-nowrap">
                    {formatDate(c.startsOn)} – {c.endsOn ? formatDate(c.endsOn) : 'open'}
                  </Td>
                  <Td>
                    <ServiceStatus of="contract" status={c.status} />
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
