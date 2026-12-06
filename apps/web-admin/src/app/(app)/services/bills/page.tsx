'use client';

import type { ServiceBill } from '@abos/contracts';
import { BILL_STATUSES } from '@abos/contracts';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { MoreButton, ServiceStatus } from '@/components/services-common';
import {
  Alert,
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
import { useAuth } from '@/lib/auth';
import { formatDateTime, formatMoney } from '@/lib/format';
import { usePagedList, useServicesAccess } from '@/lib/services';

export default function ServiceBillsPage() {
  const access = useServicesAccess();
  const auth = useAuth();
  const [status, setStatus] = useState('open');
  const [branchId, setBranchId] = useState('');
  const [text, setText] = useState('');
  const [q, setQ] = useState('');
  useEffect(() => {
    const t = setTimeout(() => setQ(text.trim()), 250);
    return () => clearTimeout(t);
  }, [text]);
  const list = usePagedList<ServiceBill>('service-bills', '/service-bills', { status, branchId, q });

  if (!access.bills) return <Alert>Your role does not include service bills.</Alert>;
  return (
    <>
      <PageHeader
        title="Service bills"
        description="What finished jobs and monthly contracts charge. An open bill waits at the till: the cashier loads it into a sale and takes the payment."
      />
      <Card>
        <div className="mb-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Field label="Status">
            <Select value={status} onChange={(e) => setStatus(e.target.value)}>
              <option value="">All</option>
              {Object.entries(BILL_STATUSES).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Branch">
            <Select value={branchId} onChange={(e) => setBranchId(e.target.value)}>
              <option value="">All branches</option>
              {(auth.tenant?.branches ?? []).map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Search">
            <Input
              type="search"
              placeholder="Bill number or customer"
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
          <EmptyState title={status === 'open' ? 'No bills waiting at the till' : 'No service bills'} />
        ) : (
          <>
            <Table head={['Bill', 'Created', 'Customer', 'For', 'Branch', 'Total', 'Status']}>
              {list.items.map((b) => (
                <tr key={b.id}>
                  <Td>
                    <Link
                      href={`/services/bills/${b.id}`}
                      className="font-mono text-xs font-medium text-brand-700 hover:underline"
                    >
                      {b.number}
                    </Link>
                  </Td>
                  <Td className="whitespace-nowrap">{formatDateTime(b.createdAt)}</Td>
                  <Td>{b.customer.name}</Td>
                  <Td className="font-mono text-xs">
                    {b.job
                      ? `Job ${b.job.number}`
                      : b.contract
                        ? `Contract ${b.contract.number}${b.contract.period ? ` · ${b.contract.period.slice(0, 7)}` : ''}`
                        : '—'}
                  </Td>
                  <Td>{b.branch.name}</Td>
                  <Td className="tabular-nums">{formatMoney(b.total, b.currency)}</Td>
                  <Td>
                    <ServiceStatus of="bill" status={b.status} />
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
