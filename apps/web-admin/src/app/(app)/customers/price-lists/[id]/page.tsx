'use client';

import type { PriceListDetail } from '@abos/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Trash2 } from 'lucide-react';
import { useParams } from 'next/navigation';
import { useState } from 'react';
import { FormShell } from '@/components/customer-form';
import { StatusBadge } from '@/components/status-badge';
import {
  Alert,
  BackLink,
  Button,
  Card,
  EmptyState,
  Field,
  Input,
  Loading,
  PageHeader,
  Table,
  Td,
} from '@/components/ui';
import { type PickedVariant, VariantPicker, variantLabel } from '@/components/variant-picker';
import { api, errorMessage, failureMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { useCrmAccess } from '@/lib/crm';
import { formatMoney, formatQty, moneyInput, parseMoney, parseQty } from '@/lib/format';

interface Tier {
  variantId: string;
  label: string;
  sku: string;
  minQuantity: string;
  price: string;
}

export default function PriceListPage() {
  const { id } = useParams<{ id: string }>();
  const auth = useAuth();
  const access = useCrmAccess();
  const qc = useQueryClient();
  const tenantId = auth.tenant?.tenant.id;
  const currency = auth.tenant?.tenant.baseCurrency ?? 'PHP';
  const money = (v: number) => formatMoney(v, currency);
  const key = ['price-list', tenantId, id];
  const list = useQuery({ queryKey: key, queryFn: () => api<PriceListDetail>(`/price-lists/${id}`) });
  const canEdit = access.priceLists;
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [editing, setEditing] = useState<Tier | null>(null);
  const [renaming, setRenaming] = useState<{ name: string; description: string } | null>(null);

  const applied = (message: string) => (p: PriceListDetail) => {
    qc.setQueryData(key, p);
    void qc.invalidateQueries({ queryKey: ['price-lists', tenantId] });
    setError(null);
    setNotice(message);
  };
  const fail = (e: unknown) => {
    setNotice(null);
    setError(failureMessage(e));
  };

  const patch = useMutation({
    mutationFn: (body: { name?: string; description?: string | null; status?: 'active' | 'archived' }) =>
      api<PriceListDetail>(`/price-lists/${id}`, { method: 'PATCH', body }),
    onSuccess: (p) => {
      setRenaming(null);
      applied(p.status === 'archived' ? 'Saved. The list is archived.' : 'Saved.')(p);
    },
    onError: fail,
  });
  const setItem = useMutation({
    mutationFn: (t: Tier) => {
      const minQuantity = parseQty(t.minQuantity);
      if (minQuantity === null || minQuantity <= 0)
        throw new Error('Minimum quantity: enter a number above zero.');
      const price = parseMoney(t.price);
      if (price === null) throw new Error('Price: enter an amount such as 120.50.');
      return api<PriceListDetail>(`/price-lists/${id}/items`, {
        method: 'POST',
        body: { variantId: t.variantId, minQuantity, price },
      });
    },
    onSuccess: (p) => {
      setEditing(null);
      applied('Price saved.')(p);
    },
    onError: fail,
  });
  const removeItem = useMutation({
    mutationFn: (itemId: string) =>
      api<PriceListDetail>(`/price-lists/${id}/items/${itemId}`, { method: 'DELETE' }),
    onSuccess: applied('Price removed.'),
    onError: fail,
  });

  if (list.isLoading) return <Loading />;
  if (list.isError || !list.data) return <Alert>{errorMessage(list.error)}</Alert>;
  const p = list.data;
  const items = [...p.items].sort((a, b) => a.sku.localeCompare(b.sku) || a.minQuantity - b.minQuantity);

  const startNew = (v: PickedVariant) =>
    setEditing({ variantId: v.variantId, label: variantLabel(v), sku: v.sku, minQuantity: '1', price: '' });

  return (
    <>
      <BackLink href="/customers/price-lists">Price lists</BackLink>
      <PageHeader
        title={p.name}
        description={p.description ?? undefined}
        actions={
          <div className="flex items-center gap-2">
            <StatusBadge status={p.status} />
            {canEdit && (
              <>
                <Button
                  variant="secondary"
                  onClick={() => setRenaming({ name: p.name, description: p.description ?? '' })}
                >
                  Rename
                </Button>
                <Button
                  variant="secondary"
                  busy={patch.isPending && patch.variables?.status !== undefined}
                  onClick={() => {
                    const status = p.status === 'active' ? 'archived' : 'active';
                    if (
                      status === 'active' ||
                      confirm(
                        `Archive ${p.name}? ${p.customerCount} customer(s) on it go back to normal prices at the till.`,
                      )
                    )
                      patch.mutate({ status });
                  }}
                >
                  {p.status === 'active' ? 'Archive' : 'Restore'}
                </Button>
              </>
            )}
          </div>
        }
      />
      <div className="space-y-6">
        {error && <Alert>{error}</Alert>}
        {notice && <Alert kind="success">{notice}</Alert>}
        {renaming && (
          <Card title="Rename">
            <FormShell
              className="flex flex-wrap items-end gap-3"
              onSubmit={() => {
                if (!renaming.name.trim()) return setError('Enter a name.');
                patch.mutate({
                  name: renaming.name.trim(),
                  description: renaming.description.trim() || null,
                });
              }}
            >
              <Field label="Name">
                <Input
                  value={renaming.name}
                  onChange={(e) => setRenaming({ ...renaming, name: e.target.value })}
                  maxLength={120}
                  className="w-64"
                />
              </Field>
              <div className="min-w-64 flex-1">
                <Field label="Description">
                  <Input
                    value={renaming.description}
                    onChange={(e) => setRenaming({ ...renaming, description: e.target.value })}
                    maxLength={500}
                  />
                </Field>
              </div>
              <Button type="submit" busy={patch.isPending}>
                Save
              </Button>
              <Button type="button" variant="ghost" onClick={() => setRenaming(null)}>
                Cancel
              </Button>
            </FormShell>
          </Card>
        )}
        <Card
          title="Prices"
          description={`Prices include VAT. A tier applies when a sale line has at least its minimum quantity. ${p.customerCount} customer(s) use this list.`}
        >
          <div className="space-y-4">
            {items.length === 0 ? (
              <EmptyState title="No prices yet">
                Products not on the list sell at their normal price.
              </EmptyState>
            ) : (
              <Table head={['Product', 'From quantity', 'Normal price', 'List price', 'Difference', '']}>
                {items.map((i) => (
                  <tr key={i.id}>
                    <Td>
                      <div className="font-medium">{i.description}</div>
                      <div className="font-mono text-xs text-ink-muted">{i.sku}</div>
                    </Td>
                    <Td>{formatQty(i.minQuantity)}</Td>
                    <Td className="whitespace-nowrap tabular-nums text-ink-muted">{money(i.basePrice)}</Td>
                    <Td className="whitespace-nowrap font-medium tabular-nums">{money(i.price)}</Td>
                    <Td className="whitespace-nowrap text-xs tabular-nums">
                      {i.basePrice > 0
                        ? `${(((i.price - i.basePrice) / i.basePrice) * 100).toFixed(1)}%`
                        : '—'}
                    </Td>
                    <Td className="whitespace-nowrap text-right">
                      {canEdit && (
                        <>
                          <Button
                            variant="ghost"
                            className="px-2 py-1"
                            onClick={() =>
                              setEditing({
                                variantId: i.variantId,
                                label: i.description,
                                sku: i.sku,
                                minQuantity: String(i.minQuantity),
                                price: moneyInput(i.price),
                              })
                            }
                          >
                            Edit
                          </Button>
                          <Button
                            variant="ghost"
                            className="px-2 py-1"
                            aria-label={`Remove the price for ${i.sku} from ${formatQty(i.minQuantity)}`}
                            onClick={() => {
                              if (confirm(`Remove this price for ${i.sku}?`)) removeItem.mutate(i.id);
                            }}
                          >
                            <Trash2 className="size-4" aria-hidden />
                          </Button>
                        </>
                      )}
                    </Td>
                  </tr>
                ))}
              </Table>
            )}
            {canEdit &&
              (editing ? (
                <FormShell
                  className="space-y-3 rounded-md border border-line p-4"
                  onSubmit={() => {
                    setError(null);
                    setItem.mutate(editing);
                  }}
                >
                  <p className="text-sm font-medium">
                    Price for {editing.label}{' '}
                    <span className="font-mono text-xs text-ink-muted">{editing.sku}</span>
                  </p>
                  <div className="flex flex-wrap items-end gap-3">
                    <Field label="From quantity" hint="1 for the basic list price">
                      <Input
                        inputMode="decimal"
                        value={editing.minQuantity}
                        onChange={(e) => setEditing({ ...editing, minQuantity: e.target.value })}
                        className="w-32"
                      />
                    </Field>
                    <Field label="Price each">
                      <Input
                        inputMode="decimal"
                        value={editing.price}
                        onChange={(e) => setEditing({ ...editing, price: e.target.value })}
                        placeholder="0.00"
                        className="w-36"
                        autoFocus
                      />
                    </Field>
                    <Button type="submit" busy={setItem.isPending}>
                      Save price
                    </Button>
                    <Button type="button" variant="ghost" onClick={() => setEditing(null)}>
                      Cancel
                    </Button>
                  </div>
                  <p className="text-xs text-ink-muted">
                    Saving at a quantity the product already has changes that tier&apos;s price; another
                    quantity adds a tier.
                  </p>
                </FormShell>
              ) : (
                <VariantPicker label="Add a price for a product" onPick={startNew} />
              ))}
          </div>
        </Card>
      </div>
    </>
  );
}
