'use client';

import type { OrderSummary } from '@abos/contracts';
import { FULFILMENTS, ORDER_STATUSES } from '@abos/contracts';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { MoreButton } from '@/components/services-common';
import { StatusBadge } from '@/components/status-badge';
import {
  Alert,
  Badge,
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
import { useOrdersAccess } from '@/lib/orders';
import { usePagedList } from '@/lib/services';

export default function OrdersPage() {
  const access = useOrdersAccess();
  const auth = useAuth();
  const [status, setStatus] = useState('open');
  const [branchId, setBranchId] = useState('');
  const [fulfilment, setFulfilment] = useState('');
  const [wholesale, setWholesale] = useState('');
  const [text, setText] = useState('');
  const [q, setQ] = useState('');
  useEffect(() => {
    const t = setTimeout(() => setQ(text.trim()), 250);
    return () => clearTimeout(t);
  }, [text]);
  const list = usePagedList<OrderSummary>('orders', '/orders', {
    status,
    branchId,
    fulfilment,
    wholesale,
    q,
  });

  return (
    <>
      <PageHeader
        title="Online orders"
        description="Orders from the online store and the customer app. Confirm wholesale orders, prepare them, mark them ready, and hand them over at the till: the sale there prints the invoice and takes the stock."
      />
      <Card>
        <div className="mb-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
          <Field label="Status">
            <Select value={status} onChange={(e) => setStatus(e.target.value)}>
              <option value="open">Open (not yet handed over)</option>
              <option value="">All</option>
              {Object.entries(ORDER_STATUSES).map(([k, v]) => (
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
          <Field label="Pickup or delivery">
            <Select value={fulfilment} onChange={(e) => setFulfilment(e.target.value)}>
              <option value="">All</option>
              {Object.entries(FULFILMENTS).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Buyer">
            <Select value={wholesale} onChange={(e) => setWholesale(e.target.value)}>
              <option value="">All</option>
              <option value="false">Retail</option>
              <option value="true">Wholesale</option>
            </Select>
          </Field>
          <Field label="Search">
            <Input
              type="search"
              placeholder="Order number, name or phone"
              value={text}
              onChange={(e) => setText(e.target.value)}
            />
          </Field>
        </div>
        {!access.read ? (
          <Alert>Your role does not include online orders.</Alert>
        ) : list.isError ? (
          <Alert>{errorMessage(list.error)}</Alert>
        ) : list.isLoading ? (
          <Loading />
        ) : list.items.length === 0 ? (
          <EmptyState title={status === 'open' ? 'No open orders' : 'No orders'}>
            {status === 'open'
              ? 'Orders placed in the online store appear here. Set the store up in Settings → Online store.'
              : undefined}
          </EmptyState>
        ) : (
          <>
            <Table head={['Order', 'Placed', 'Buyer', 'Branch', 'How', 'Total', 'Payment', 'Status']}>
              {list.items.map((o) => (
                <tr key={o.id}>
                  <Td>
                    <Link
                      href={`/orders/${o.id}`}
                      className="font-mono text-xs font-medium text-brand-700 hover:underline"
                    >
                      {o.number}
                    </Link>
                  </Td>
                  <Td className="whitespace-nowrap">{formatDateTime(o.createdAt)}</Td>
                  <Td>
                    {o.customer ? (
                      <>
                        <span className="block">{o.customer.name}</span>
                        <span className="text-xs text-ink-muted">{o.contactName}</span>
                      </>
                    ) : (
                      o.contactName
                    )}
                    {o.wholesale && <Badge tone="brand">Wholesale</Badge>}
                  </Td>
                  <Td>{o.branch.name}</Td>
                  <Td>{FULFILMENTS[o.fulfilment]}</Td>
                  <Td className="tabular-nums">{formatMoney(o.total, o.currency)}</Td>
                  <Td>
                    <span className="flex flex-wrap gap-1">
                      <StatusBadge
                        status={o.paymentStatus}
                        label={
                          o.paymentStatus === 'paid'
                            ? 'Paid online'
                            : o.paymentStatus === 'refunded'
                              ? 'Refunded'
                              : o.paymentMode === 'at_pickup'
                                ? 'Pay at pickup'
                                : o.paymentMode === 'account'
                                  ? 'On account'
                                  : 'Not paid'
                        }
                      />
                      {o.refundDue && <Badge tone="danger">Refund due</Badge>}
                    </span>
                  </Td>
                  <Td>
                    <StatusBadge status={o.status} label={ORDER_STATUSES[o.status]} />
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
