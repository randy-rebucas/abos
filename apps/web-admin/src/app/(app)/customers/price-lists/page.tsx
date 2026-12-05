'use client';

import type { PriceListDetail } from '@abos/contracts';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { FormShell } from '@/components/customer-form';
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
import { api, errorMessage, failureMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { useCrmAccess, usePriceLists } from '@/lib/crm';
import { formatDate } from '@/lib/format';

export default function PriceListsPage() {
  const access = useCrmAccess();
  const [status, setStatus] = useState<'active' | 'archived' | ''>('active');
  const lists = usePriceLists(status);
  const items = lists.data?.items ?? [];

  if (!access.wholesale) {
    return (
      <EmptyState title="Price lists are part of the wholesale feature">
        It is not in this business&apos;s plan.
      </EmptyState>
    );
  }
  return (
    <>
      <PageHeader
        title="Price lists"
        description="Wholesale and volume prices. Give a customer a price list and the till uses its prices when they are on the sale."
      />
      <div className="space-y-6">
        {access.priceLists && <NewPriceList />}
        <Card
          actions={
            <Select
              aria-label="Status"
              value={status}
              onChange={(e) => setStatus(e.target.value as typeof status)}
              className="w-36"
            >
              <option value="active">Active</option>
              <option value="archived">Archived</option>
              <option value="">All</option>
            </Select>
          }
          title="Lists"
        >
          {lists.isError ? (
            <Alert>{errorMessage(lists.error)}</Alert>
          ) : lists.isLoading ? (
            <Loading />
          ) : items.length === 0 ? (
            <EmptyState title="No price lists" />
          ) : (
            <Table head={['Name', 'Prices', 'Customers', 'Updated', 'Status']}>
              {items.map((p) => (
                <tr key={p.id} className="hover:bg-canvas">
                  <Td>
                    <Link
                      href={`/customers/price-lists/${p.id}`}
                      className="font-medium text-brand-700 hover:underline"
                    >
                      {p.name}
                    </Link>
                    {p.description && <div className="text-xs text-ink-muted">{p.description}</div>}
                  </Td>
                  <Td>{p.itemCount}</Td>
                  <Td>
                    {p.customerCount > 0 ? (
                      <Link href={`/customers?priceList=${p.id}`} className="text-brand-700 hover:underline">
                        {p.customerCount}
                      </Link>
                    ) : (
                      0
                    )}
                  </Td>
                  <Td className="text-xs">{formatDate(p.updatedAt)}</Td>
                  <Td>
                    <StatusBadge status={p.status} />
                  </Td>
                </tr>
              ))}
            </Table>
          )}
        </Card>
      </div>
    </>
  );
}

function NewPriceList() {
  const router = useRouter();
  const qc = useQueryClient();
  const tenantId = useAuth().tenant?.tenant.id;
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [error, setError] = useState<string | null>(null);
  const create = useMutation({
    mutationFn: () => {
      if (!name.trim()) throw new Error('Enter a name for the price list.');
      return api<PriceListDetail>('/price-lists', {
        method: 'POST',
        body: { name: name.trim(), description: description.trim() || null },
      });
    },
    onSuccess: (p) => {
      void qc.invalidateQueries({ queryKey: ['price-lists', tenantId] });
      router.push(`/customers/price-lists/${p.id}`);
    },
    onError: (e) => setError(failureMessage(e)),
  });
  return (
    <Card title="New price list">
      <FormShell
        className="flex flex-wrap items-end gap-3"
        onSubmit={() => {
          setError(null);
          create.mutate();
        }}
      >
        <Field label="Name">
          <Input
            value={name}
            onChange={(e) => setName(e.target.value)}
            maxLength={120}
            placeholder="e.g. Resellers"
            className="w-64"
          />
        </Field>
        <div className="min-w-64 flex-1">
          <Field label="Description (optional)">
            <Input value={description} onChange={(e) => setDescription(e.target.value)} maxLength={500} />
          </Field>
        </div>
        <Button type="submit" busy={create.isPending}>
          Create
        </Button>
      </FormShell>
      {error && (
        <div className="mt-3">
          <Alert>{error}</Alert>
        </div>
      )}
    </Card>
  );
}
