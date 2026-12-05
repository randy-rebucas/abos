'use client';

import { MOVEMENT_TYPES, type Movement } from '@abos/contracts';
import { useInfiniteQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { useState } from 'react';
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
import { api, errorMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { formatDate, formatDateTime, formatMoney, formatQty, humanize } from '@/lib/format';
import { sourceHref } from '@/lib/links';
import { useWarehouses } from '@/lib/queries';

export default function MovementsPage() {
  const auth = useAuth();
  const tenantId = auth.tenant?.tenant.id;
  const currency = auth.tenant?.tenant.baseCurrency ?? 'PHP';
  const warehouses = useWarehouses();
  const [warehouseId, setWarehouseId] = useState('');
  const [type, setType] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');

  const movements = useInfiniteQuery({
    queryKey: ['movements', tenantId, warehouseId, type, from, to],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) =>
      api<{ items: Movement[]; nextCursor: string | null }>('/inventory/movements', {
        query: {
          warehouseId: warehouseId || undefined,
          type: type || undefined,
          from: from || undefined,
          to: to || undefined,
          cursor: pageParam,
          limit: 50,
        },
      }),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });
  const items = movements.data?.pages.flatMap((p) => p.items) ?? [];

  return (
    <>
      <PageHeader
        title="Stock movements"
        description="The stock ledger, newest first. Every change to stock is a movement; corrections are new movements."
      />
      <Card>
        <div className="mb-4 grid gap-3 md:grid-cols-4">
          <Field label="Warehouse">
            <Select value={warehouseId} onChange={(e) => setWarehouseId(e.target.value)}>
              <option value="">All warehouses</option>
              {warehouses.data?.items.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.code} · {w.name}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Type">
            <Select value={type} onChange={(e) => setType(e.target.value)}>
              <option value="">All types</option>
              {MOVEMENT_TYPES.map((t) => (
                <option key={t} value={t}>
                  {humanize(t)}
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

        {movements.isError ? (
          <Alert>{errorMessage(movements.error)}</Alert>
        ) : movements.isLoading ? (
          <Loading />
        ) : items.length === 0 ? (
          <EmptyState title="No movements match" />
        ) : (
          <>
            <Table
              head={[
                'When',
                'Product',
                'Warehouse',
                'Type',
                'Change',
                'On hand after',
                'Value',
                'Document',
                'By',
              ]}
            >
              {items.map((m) => (
                <tr key={m.id}>
                  <Td className="whitespace-nowrap text-xs">{formatDateTime(m.createdAt)}</Td>
                  <Td>
                    <div className="font-medium">{m.productName}</div>
                    <div className="text-xs text-ink-muted">
                      <span className="font-mono">{m.sku}</span>
                      {m.variantName && ` · ${m.variantName}`}
                      {m.lotCode && ` · lot ${m.lotCode} (exp. ${formatDate(m.expiryDate)})`}
                    </div>
                  </Td>
                  <Td className="font-mono text-xs">{m.warehouseCode}</Td>
                  <Td className="whitespace-nowrap">{humanize(m.type)}</Td>
                  <Td
                    className={`whitespace-nowrap font-medium ${m.quantity < 0 ? 'text-danger' : 'text-success'}`}
                  >
                    {m.quantity > 0 ? '+' : ''}
                    {formatQty(m.quantity)}
                  </Td>
                  <Td className="whitespace-nowrap">{formatQty(m.onHandAfter)}</Td>
                  <Td className="whitespace-nowrap">
                    {formatMoney(m.value, currency)}
                    <div className="text-xs text-ink-muted">@ {formatMoney(m.unitCost, currency)}</div>
                  </Td>
                  <Td className="whitespace-nowrap">
                    <Link
                      href={sourceHref(m.sourceType, m.sourceId)}
                      className="font-mono text-xs text-brand-700 hover:underline"
                    >
                      {m.sourceNumber ?? humanize(m.sourceType)}
                    </Link>
                  </Td>
                  <Td className="text-xs">{m.actorName ?? '—'}</Td>
                </tr>
              ))}
            </Table>
            {movements.hasNextPage && (
              <div className="mt-4">
                <Button
                  variant="secondary"
                  onClick={() => movements.fetchNextPage()}
                  busy={movements.isFetchingNextPage}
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
