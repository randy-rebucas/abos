'use client';

import type { ServiceQuotation } from '@abos/contracts';
import { QUOTATION_STATUSES } from '@abos/contracts';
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

export default function QuotationsPage() {
  return (
    <RequireServicesRead>
      <QuotationsList />
    </RequireServicesRead>
  );
}

function QuotationsList() {
  const access = useServicesAccess();
  const [status, setStatus] = useState('');
  const list = usePagedList<ServiceQuotation>('service-quotations', '/service-quotations', { status });

  return (
    <>
      <PageHeader
        title="Quotations"
        description="Prices for a service before the work. A sent quotation waits for the customer's answer, in the app or recorded here; past its date it expires."
        actions={
          access.manage && (
            <Link href="/services/quotations/new">
              <Button>
                <Plus className="size-4" aria-hidden /> New quotation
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
              {Object.entries(QUOTATION_STATUSES).map(([k, v]) => (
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
          <EmptyState title="No quotations" />
        ) : (
          <>
            <Table head={['Quotation', 'Customer', 'Request', 'Valid until', 'Total', 'Status']}>
              {list.items.map((q) => (
                <tr key={q.id}>
                  <Td>
                    <Link
                      href={`/services/quotations/${q.id}`}
                      className="font-mono text-xs font-medium text-brand-700 hover:underline"
                    >
                      {q.number}
                    </Link>
                  </Td>
                  <Td>{q.customer.name}</Td>
                  <Td className="font-mono text-xs">{q.request?.number ?? '—'}</Td>
                  <Td>{formatDate(q.validUntil)}</Td>
                  <Td className="tabular-nums">{formatMoney(q.total, q.currency)}</Td>
                  <Td>
                    <ServiceStatus of="quotation" status={q.status} />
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
