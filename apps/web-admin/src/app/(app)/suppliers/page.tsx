'use client';

import type { Supplier } from '@abos/contracts';
import { useQuery } from '@tanstack/react-query';
import { Plus } from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';
import { StatusBadge } from '@/components/status-badge';
import {
  Alert,
  Button,
  Card,
  EmptyState,
  Input,
  Loading,
  PageHeader,
  Select,
  Table,
  Td,
} from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';

export default function SuppliersPage() {
  const auth = useAuth();
  const tenantId = auth.tenant?.tenant.id;
  const [text, setText] = useState('');
  const [q, setQ] = useState('');
  const [status, setStatus] = useState<'active' | 'archived' | ''>('active');
  const suppliers = useQuery({
    queryKey: ['suppliers', tenantId, q, status],
    queryFn: () =>
      api<{ items: Supplier[] }>('/suppliers', { query: { q: q || undefined, status: status || undefined } }),
  });
  const items = suppliers.data?.items ?? [];

  return (
    <>
      <PageHeader
        title="Suppliers"
        description="Who you buy from, their prices for your products and how reliably they deliver."
        actions={
          auth.can('suppliers.manage') && (
            <Link href="/suppliers/new">
              <Button>
                <Plus className="size-4" aria-hidden /> New supplier
              </Button>
            </Link>
          )
        }
      />
      <Card>
        <form
          className="mb-4 grid gap-3 sm:grid-cols-[1fr_160px_auto]"
          onSubmit={(e) => {
            e.preventDefault();
            setQ(text.trim());
          }}
        >
          <Input
            type="search"
            placeholder="Name, code or contact"
            aria-label="Search suppliers"
            value={text}
            onChange={(e) => setText(e.target.value)}
          />
          <Select
            aria-label="Status"
            value={status}
            onChange={(e) => setStatus(e.target.value as typeof status)}
          >
            <option value="active">Active</option>
            <option value="archived">Archived</option>
            <option value="">All</option>
          </Select>
          <Button type="submit" variant="secondary">
            Search
          </Button>
        </form>
        {suppliers.isError ? (
          <Alert>{errorMessage(suppliers.error)}</Alert>
        ) : suppliers.isLoading ? (
          <Loading />
        ) : items.length === 0 ? (
          <EmptyState title={q ? 'No suppliers match' : 'No suppliers yet'}>
            {!q && auth.can('suppliers.manage') && 'Add suppliers here or import them from a spreadsheet.'}
          </EmptyState>
        ) : (
          <Table head={['Code', 'Name', 'Contact', 'Terms', 'Products', 'Status']}>
            {items.map((s) => (
              <tr key={s.id} className="hover:bg-canvas">
                <Td className="font-mono text-xs">{s.code}</Td>
                <Td>
                  <Link href={`/suppliers/${s.id}`} className="font-medium text-brand-700 hover:underline">
                    {s.name}
                  </Link>
                </Td>
                <Td className="text-sm">
                  {s.contactName ?? '—'}
                  {(s.email || s.phone) && (
                    <div className="text-xs text-ink-muted">
                      {[s.email, s.phone].filter(Boolean).join(' · ')}
                    </div>
                  )}
                </Td>
                <Td>{s.paymentTermsDays === 0 ? 'COD' : `${s.paymentTermsDays} days`}</Td>
                <Td>{s.productCount}</Td>
                <Td>
                  <StatusBadge status={s.status} />
                </Td>
              </tr>
            ))}
          </Table>
        )}
      </Card>
    </>
  );
}
