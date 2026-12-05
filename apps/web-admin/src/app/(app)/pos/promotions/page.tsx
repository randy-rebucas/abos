'use client';

import type { Branch, Promotion, ProductSummary } from '@abos/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Pencil, Plus } from 'lucide-react';
import { type FormEvent, useEffect, useState } from 'react';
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
import { VariantPicker, variantLabel } from '@/components/variant-picker';
import { api, errorMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { formatDate, formatMoney, formatQty, moneyInput, parseMoney, parseQty, qtyInput } from '@/lib/format';
import { formatBp, parsePercent, percentInput, posErrorMessage, usePosAccess } from '@/lib/pos';
import { useCategories } from '@/lib/queries';

type Scope = Promotion['scope'];

const SCOPES: { value: Scope; label: string }[] = [
  { value: 'all', label: 'Everything' },
  { value: 'category', label: 'A category' },
  { value: 'product', label: 'A product (all its variants)' },
  { value: 'variant', label: 'One variant' },
];

interface Form {
  name: string;
  kind: Promotion['kind'];
  value: string;
  scope: Scope;
  targetId: string | null;
  targetName: string | null;
  minQuantity: string;
  startsOn: string;
  endsOn: string;
  branchId: string;
}

function toForm(p: Promotion | null): Form {
  if (!p)
    return {
      name: '',
      kind: 'percent',
      value: '',
      scope: 'all',
      targetId: null,
      targetName: null,
      minQuantity: '1',
      startsOn: '',
      endsOn: '',
      branchId: '',
    };
  return {
    name: p.name,
    kind: p.kind,
    value: p.kind === 'percent' ? percentInput(p.value) : moneyInput(p.value),
    scope: p.scope,
    targetId: p.targetId,
    targetName: p.targetName,
    minQuantity: qtyInput(p.minQuantity),
    startsOn: p.startsOn ?? '',
    endsOn: p.endsOn ?? '',
    branchId: p.branchId ?? '',
  };
}

export default function PromotionsPage() {
  const auth = useAuth();
  const tenantId = auth.tenant?.tenant.id;
  const access = usePosAccess();
  const promotions = useQuery({
    queryKey: ['pos-promotions', tenantId],
    queryFn: () => api<{ items: Promotion[] }>('/pos/promotions'),
  });
  const branches = useBranches();
  const [editing, setEditing] = useState<Promotion | 'new' | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [showArchived, setShowArchived] = useState(false);
  const items = (promotions.data?.items ?? []).filter((p) => showArchived || p.status === 'active');
  const branchName = (id: string | null) =>
    id ? (branches.data?.items.find((b) => b.id === id)?.name ?? 'One branch') : 'All branches';

  return (
    <>
      <PageHeader
        title="Promotions"
        description="Automatic discounts the POS applies when it prices a sale. A manual discount on a line replaces any promotion."
        actions={
          access.manage &&
          editing === null && (
            <Button
              onClick={() => {
                setNotice(null);
                setEditing('new');
              }}
            >
              <Plus className="size-4" aria-hidden /> New promotion
            </Button>
          )
        }
      />
      <div className="space-y-6">
        {notice && <Alert kind="success">{notice}</Alert>}
        {editing && (
          <PromotionForm
            key={editing === 'new' ? 'new' : editing.id}
            promotion={editing === 'new' ? null : editing}
            branches={branches.data?.items ?? []}
            onCancel={() => setEditing(null)}
            onSaved={(p, message) => {
              setEditing(null);
              setNotice(message ?? `Promotion “${p.name}” saved.`);
            }}
          />
        )}
        <Card
          actions={
            <label className="flex items-center gap-2 text-sm text-ink-muted">
              <input
                type="checkbox"
                checked={showArchived}
                onChange={(e) => setShowArchived(e.target.checked)}
                className="size-4 accent-brand-600"
              />
              Show archived
            </label>
          }
          title="Promotions"
        >
          {promotions.isError ? (
            <Alert>{errorMessage(promotions.error)}</Alert>
          ) : promotions.isLoading ? (
            <Loading />
          ) : items.length === 0 ? (
            <EmptyState title="No promotions" />
          ) : (
            <Table head={['Name', 'Discount', 'Applies to', 'Min. qty', 'Dates', 'Branch', 'Status', '']}>
              {items.map((p) => (
                <tr key={p.id}>
                  <Td className="font-medium">{p.name}</Td>
                  <Td className="whitespace-nowrap">
                    {p.kind === 'percent' ? `${formatBp(p.value)} off` : `${formatMoney(p.value)} off each`}
                  </Td>
                  <Td>
                    {p.scope === 'all' ? 'Everything' : (p.targetName ?? p.scope)}
                    {p.scope !== 'all' && <span className="block text-xs text-ink-muted">{p.scope}</span>}
                  </Td>
                  <Td>{formatQty(p.minQuantity)}</Td>
                  <Td className="whitespace-nowrap text-xs">
                    {p.startsOn || p.endsOn
                      ? `${formatDate(p.startsOn)} – ${formatDate(p.endsOn)}`
                      : 'Always'}
                  </Td>
                  <Td className="text-xs">{branchName(p.branchId)}</Td>
                  <Td>
                    <StatusBadge status={p.status} />
                  </Td>
                  <Td>
                    {access.manage && (
                      <Button
                        variant="ghost"
                        aria-label={`Edit ${p.name}`}
                        onClick={() => {
                          setNotice(null);
                          setEditing(p);
                        }}
                      >
                        <Pencil className="size-4" aria-hidden />
                      </Button>
                    )}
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

function useBranches() {
  const tenantId = useAuth().tenant?.tenant.id;
  return useQuery({
    queryKey: ['branches', tenantId],
    queryFn: () => api<{ items: Branch[] }>('/branches'),
  });
}

function PromotionForm({
  promotion,
  branches,
  onCancel,
  onSaved,
}: {
  promotion: Promotion | null;
  branches: Branch[];
  onCancel: () => void;
  onSaved: (p: Promotion, message?: string) => void;
}) {
  const tenantId = useAuth().tenant?.tenant.id;
  const qc = useQueryClient();
  const categories = useCategories();
  const [form, setForm] = useState<Form>(() => toForm(promotion));
  const [error, setError] = useState<string | null>(null);
  const set = (patch: Partial<Form>) => setForm({ ...form, ...patch });

  const save = useMutation({
    mutationFn: (status: 'active' | 'archived') => {
      const value = form.kind === 'percent' ? parsePercent(form.value) : parseMoney(form.value);
      if (value === null || value <= 0)
        throw new Error(
          form.kind === 'percent'
            ? 'Enter a percentage from 0.01 to 100.'
            : 'Enter the amount off each unit.',
        );
      const minQuantity = parseQty(form.minQuantity || '1');
      if (minQuantity === null || minQuantity <= 0) throw new Error('Enter a minimum quantity above zero.');
      if (form.scope !== 'all' && !form.targetId) throw new Error('Choose what the promotion applies to.');
      const body = {
        name: form.name.trim(),
        kind: form.kind,
        value,
        scope: form.scope,
        targetId: form.scope === 'all' ? null : form.targetId,
        minQuantity,
        startsOn: form.startsOn || null,
        endsOn: form.endsOn || null,
        branchId: form.branchId || null,
        status,
      };
      return promotion
        ? api<Promotion>(`/pos/promotions/${promotion.id}`, { method: 'PATCH', body })
        : api<Promotion>('/pos/promotions', { method: 'POST', body });
    },
    onSuccess: (p, status) => {
      void qc.invalidateQueries({ queryKey: ['pos-promotions', tenantId] });
      onSaved(
        p,
        status === 'archived'
          ? `Promotion “${p.name}” archived.`
          : promotion?.status === 'archived'
            ? `Promotion “${p.name}” is active again.`
            : undefined,
      );
    },
    onError: (e) => setError(posErrorMessage(e)),
  });

  return (
    <Card title={promotion ? `Edit “${promotion.name}”` : 'New promotion'}>
      <form
        className="space-y-4"
        onSubmit={(e: FormEvent) => {
          e.preventDefault();
          setError(null);
          save.mutate(promotion?.status === 'archived' ? 'archived' : 'active');
        }}
      >
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <Field label="Name" hint="Shown on the cart line, e.g. “Fish food week”.">
            <Input
              value={form.name}
              onChange={(e) => set({ name: e.target.value })}
              required
              maxLength={120}
            />
          </Field>
          <Field label="Discount type">
            <Select
              value={form.kind}
              onChange={(e) => set({ kind: e.target.value as Promotion['kind'], value: '' })}
            >
              <option value="percent">Percent off</option>
              <option value="amount">Amount off each unit (₱)</option>
            </Select>
          </Field>
          <Field label={form.kind === 'percent' ? 'Percent off' : 'Amount off each unit'}>
            <Input
              inputMode="decimal"
              value={form.value}
              onChange={(e) => set({ value: e.target.value })}
              placeholder={form.kind === 'percent' ? 'e.g. 10' : 'e.g. 25.00'}
              required
            />
          </Field>
          <Field label="Minimum quantity on the line" hint="For volume discounts; 1 applies to any quantity.">
            <Input
              inputMode="decimal"
              value={form.minQuantity}
              onChange={(e) => set({ minQuantity: e.target.value })}
            />
          </Field>
          <Field label="Applies to">
            <Select
              value={form.scope}
              onChange={(e) => set({ scope: e.target.value as Scope, targetId: null, targetName: null })}
            >
              {SCOPES.map((s) => (
                <option key={s.value} value={s.value}>
                  {s.label}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Starts on (optional)">
            <Input type="date" value={form.startsOn} onChange={(e) => set({ startsOn: e.target.value })} />
          </Field>
          <Field label="Ends on (optional)">
            <Input type="date" value={form.endsOn} onChange={(e) => set({ endsOn: e.target.value })} />
          </Field>
          <Field label="Branch">
            <Select value={form.branchId} onChange={(e) => set({ branchId: e.target.value })}>
              <option value="">All branches</option>
              {branches
                .filter((b) => b.status === 'active' || b.id === form.branchId)
                .map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name}
                  </option>
                ))}
            </Select>
          </Field>
        </div>

        {form.scope === 'category' && (
          <Field label="Category">
            <Select
              value={form.targetId ?? ''}
              onChange={(e) =>
                set({
                  targetId: e.target.value || null,
                  targetName: categories.data?.items.find((c) => c.id === e.target.value)?.name ?? null,
                })
              }
              className="max-w-md"
            >
              <option value="">Choose a category</option>
              {categories.data?.items
                .filter((c) => c.status === 'active' || c.id === form.targetId)
                .map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
            </Select>
          </Field>
        )}
        {(form.scope === 'product' || form.scope === 'variant') && (
          <div className="max-w-xl space-y-2">
            <p className="text-sm font-medium">{form.scope === 'product' ? 'Product' : 'Variant'}</p>
            {form.targetId ? (
              <div className="flex items-center gap-3 rounded-md border border-line px-3 py-2 text-sm">
                <span className="flex-1">{form.targetName ?? 'Chosen'}</span>
                <Button
                  type="button"
                  variant="ghost"
                  onClick={() => set({ targetId: null, targetName: null })}
                >
                  Change
                </Button>
              </div>
            ) : form.scope === 'variant' ? (
              <VariantPicker
                label="Choose the variant"
                onPick={(v) => set({ targetId: v.variantId, targetName: `${variantLabel(v)} (${v.sku})` })}
              />
            ) : (
              <ProductSearch onPick={(p) => set({ targetId: p.id, targetName: p.name })} />
            )}
          </div>
        )}

        {error && <Alert>{error}</Alert>}
        <div className="flex flex-wrap gap-2">
          <Button type="submit" busy={save.isPending && save.variables !== 'archived'}>
            {promotion ? 'Save' : 'Create promotion'}
          </Button>
          <Button type="button" variant="ghost" onClick={onCancel}>
            Cancel
          </Button>
          {promotion && (
            <Button
              type="button"
              variant={promotion.status === 'active' ? 'danger' : 'secondary'}
              className="ml-auto"
              busy={save.isPending && (promotion.status === 'active') === (save.variables === 'archived')}
              onClick={() => {
                setError(null);
                save.mutate(promotion.status === 'active' ? 'archived' : 'active');
              }}
            >
              {promotion.status === 'active' ? 'Archive' : 'Make active again'}
            </Button>
          )}
        </div>
      </form>
    </Card>
  );
}

/** Finds a product by name, SKU or barcode (services included: they can be promoted too). */
function ProductSearch({ onPick }: { onPick: (p: ProductSummary) => void }) {
  const tenantId = useAuth().tenant?.tenant.id;
  const [text, setText] = useState('');
  const [q, setQ] = useState('');
  useEffect(() => {
    const t = setTimeout(() => setQ(text.trim()), 250);
    return () => clearTimeout(t);
  }, [text]);
  const results = useQuery({
    queryKey: ['product-search', tenantId, q],
    enabled: q.length > 0,
    queryFn: () =>
      api<{ items: ProductSummary[] }>('/products', { query: { q, status: 'active', limit: 10 } }),
  });
  return (
    <div className="space-y-2">
      <Input
        type="search"
        aria-label="Search for a product"
        placeholder="Search by name or SKU"
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') e.preventDefault();
        }}
      />
      {q && (
        <div className="rounded-md border border-line">
          {results.isLoading ? (
            <p className="px-3 py-2 text-sm text-ink-muted">Searching…</p>
          ) : results.isError ? (
            <p className="px-3 py-2 text-sm text-danger">{errorMessage(results.error)}</p>
          ) : !results.data?.items.length ? (
            <p className="px-3 py-2 text-sm text-ink-muted">No products match.</p>
          ) : (
            <ul className="divide-y divide-line">
              {results.data.items.map((p) => (
                <li key={p.id}>
                  <button
                    type="button"
                    onClick={() => onPick(p)}
                    className="flex w-full items-center gap-3 px-3 py-2 text-left text-sm hover:bg-canvas"
                  >
                    <span className="font-medium">{p.name}</span>
                    <span className="font-mono text-xs text-ink-muted">{p.skus.slice(0, 3).join(', ')}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
