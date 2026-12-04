'use client';

import type { Category } from '@abos/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft } from 'lucide-react';
import Link from 'next/link';
import { type FormEvent, useState } from 'react';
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

/** Categories in tree order: each parent followed by its children, indented. */
function ordered(items: Category[]): { c: Category; depth: number }[] {
  const children = new Map<string | null, Category[]>();
  for (const c of items) children.set(c.parentId, [...(children.get(c.parentId) ?? []), c]);
  const out: { c: Category; depth: number }[] = [];
  const walk = (parent: string | null, depth: number) => {
    for (const c of children.get(parent) ?? []) {
      out.push({ c, depth });
      walk(c.id, depth + 1);
    }
  };
  walk(null, 0);
  return out;
}

export default function CategoriesPage() {
  const auth = useAuth();
  const qc = useQueryClient();
  const key = ['categories', auth.tenant?.tenant.id];
  const categories = useQuery({
    queryKey: key,
    queryFn: () => api<{ items: Category[] }>('/product-categories'),
  });
  const canManage = auth.can('catalog.manage');
  const [form, setForm] = useState({ name: '', parentId: '' });
  const [error, setError] = useState<string | null>(null);

  const create = useMutation({
    mutationFn: () =>
      api<Category>('/product-categories', {
        method: 'POST',
        body: { name: form.name, parentId: form.parentId || null },
      }),
    onSuccess: async () => {
      setForm({ name: '', parentId: '' });
      setError(null);
      await qc.invalidateQueries({ queryKey: key });
    },
    onError: (e) => setError(errorMessage(e)),
  });
  const toggle = useMutation({
    mutationFn: (c: Category) =>
      api<Category>(`/product-categories/${c.id}`, {
        method: 'PATCH',
        body: { status: c.status === 'active' ? 'archived' : 'active' },
      }),
    onSuccess: () => qc.invalidateQueries({ queryKey: key }),
    onError: (e) => setError(errorMessage(e)),
  });

  return (
    <>
      <Link
        href="/products"
        className="mb-3 inline-flex items-center gap-1 text-sm text-ink-muted hover:text-ink"
      >
        <ArrowLeft className="size-4" aria-hidden /> Products
      </Link>
      <PageHeader
        title="Product categories"
        description="Group products for searching, reports and the online store."
      />
      <div className="space-y-6">
        {error && <Alert>{error}</Alert>}
        <Card>
          {categories.isLoading ? (
            <Loading />
          ) : categories.data?.items.length ? (
            <Table head={['Category', 'Products', 'Status', '']}>
              {ordered(categories.data.items).map(({ c, depth }) => (
                <tr key={c.id}>
                  <Td>
                    <span style={{ paddingLeft: `${depth * 1.25}rem` }}>{c.name}</span>
                  </Td>
                  <Td>{c.productCount}</Td>
                  <Td>
                    <Badge tone={c.status === 'active' ? 'success' : 'neutral'}>{c.status}</Badge>
                  </Td>
                  <Td className="text-right">
                    {canManage && (
                      <Button variant="secondary" onClick={() => toggle.mutate(c)}>
                        {c.status === 'active' ? 'Archive' : 'Restore'}
                      </Button>
                    )}
                  </Td>
                </tr>
              ))}
            </Table>
          ) : (
            <EmptyState title="No categories yet" />
          )}
        </Card>
        {canManage && (
          <Card title="Add a category">
            <form
              className="grid items-end gap-4 sm:grid-cols-[1fr_1fr_auto]"
              onSubmit={(e: FormEvent) => {
                e.preventDefault();
                create.mutate();
              }}
            >
              <Field label="Name">
                <Input
                  value={form.name}
                  onChange={(e) => setForm({ ...form, name: e.target.value })}
                  required
                  maxLength={160}
                />
              </Field>
              <Field label="Inside">
                <Select
                  value={form.parentId}
                  onChange={(e) => setForm({ ...form, parentId: e.target.value })}
                >
                  <option value="">Top level</option>
                  {categories.data?.items
                    .filter((c) => c.status === 'active')
                    .map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                </Select>
              </Field>
              <Button type="submit" busy={create.isPending}>
                Add
              </Button>
            </form>
          </Card>
        )}
      </div>
    </>
  );
}
