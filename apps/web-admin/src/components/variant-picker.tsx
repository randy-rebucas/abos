'use client';

import type { Product, ProductSummary } from '@abos/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus, Search } from 'lucide-react';
import { useEffect, useState } from 'react';
import { api, errorMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { Alert, Button, Input } from './ui';

/** A stock-keeping variant chosen from the catalog, with what document lines need to know about it. */
export interface PickedVariant {
  variantId: string;
  productId: string;
  productName: string;
  variantName: string | null;
  sku: string;
  stockUnit: Product['stockUnit'];
  trackExpiry: boolean;
}

export function variantLabel(v: { productName: string; variantName: string | null }) {
  return v.variantName ? `${v.productName} · ${v.variantName}` : v.productName;
}

/**
 * Search the catalog by name, brand, SKU or barcode and choose a variant. Services are left out
 * (they hold no stock) unless `kinds` includes them. A product with one active variant is chosen
 * in one click.
 */
export function VariantPicker({
  onPick,
  label = 'Add a product',
  excludeIds = [],
  kinds = ['product'],
}: {
  onPick: (v: PickedVariant) => void;
  label?: string;
  excludeIds?: string[];
  kinds?: readonly ('product' | 'service')[];
}) {
  const auth = useAuth();
  const qc = useQueryClient();
  const tenantId = auth.tenant?.tenant.id;
  const [text, setText] = useState('');
  const [q, setQ] = useState('');
  const [open, setOpen] = useState<Product | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const t = setTimeout(() => setQ(text.trim()), 250);
    return () => clearTimeout(t);
  }, [text]);

  const results = useQuery({
    queryKey: ['variant-search', tenantId, q],
    enabled: q.length > 0,
    queryFn: async () => {
      // An exact barcode or SKU (a scanner) first; otherwise a text search.
      const exact = await api<{ items: ProductSummary[] }>('/products', {
        query: { code: q, status: 'active', limit: 10 },
      });
      if (exact.items.length > 0) return exact.items;
      const found = await api<{ items: ProductSummary[] }>('/products', {
        query: { q, status: 'active', limit: 10 },
      });
      return found.items;
    },
  });

  const toPicked = (p: Product, v: Product['variants'][number]): PickedVariant => ({
    variantId: v.id,
    productId: p.id,
    productName: p.name,
    variantName: v.name,
    sku: v.sku,
    stockUnit: p.stockUnit,
    trackExpiry: p.trackExpiry,
  });

  const choose = async (summary: ProductSummary) => {
    setError(null);
    try {
      const p = await qc.fetchQuery({
        queryKey: ['product', tenantId, summary.id],
        queryFn: () => api<Product>(`/products/${summary.id}`),
      });
      const active = p.variants.filter((v) => v.status === 'active');
      // A scanned or typed SKU names the variant directly.
      const bySku = active.find((v) => v.sku.toLowerCase() === q.toLowerCase());
      const only = active.length === 1 ? active[0] : undefined;
      const direct = bySku ?? only;
      if (direct) {
        onPick(toPicked(p, direct));
        setText('');
        setOpen(null);
      } else {
        setOpen(p);
      }
    } catch (e) {
      setError(errorMessage(e));
    }
  };

  const items = (results.data ?? []).filter((p) => (kinds as readonly string[]).includes(p.kind));

  return (
    <div className="space-y-2">
      <div className="relative">
        <Search className="pointer-events-none absolute left-2.5 top-2.5 size-4 text-ink-faint" aria-hidden />
        <Input
          className="pl-8"
          type="search"
          placeholder="Search by name, SKU or scan a barcode"
          aria-label={label}
          value={text}
          onChange={(e) => {
            setText(e.target.value);
            setOpen(null);
          }}
          onKeyDown={(e) => {
            // Keep Enter (a scanner's last key) from submitting the surrounding form.
            if (e.key === 'Enter') {
              e.preventDefault();
              setQ(text.trim());
            }
          }}
        />
      </div>
      {error && <Alert>{error}</Alert>}
      {open ? (
        <div className="rounded-md border border-line">
          <p className="border-b border-line px-3 py-2 text-sm font-medium">{open.name}: choose a variant</p>
          <ul className="divide-y divide-line">
            {open.variants
              .filter((v) => v.status === 'active')
              .map((v) => (
                <li key={v.id}>
                  <button
                    type="button"
                    disabled={excludeIds.includes(v.id)}
                    onClick={() => {
                      onPick(toPicked(open, v));
                      setText('');
                      setOpen(null);
                    }}
                    className="flex w-full items-center gap-3 px-3 py-2 text-left text-sm hover:bg-canvas disabled:cursor-not-allowed disabled:text-ink-faint"
                  >
                    <Plus className="size-4 text-ink-faint" aria-hidden />
                    <span className="font-mono text-xs">{v.sku}</span>
                    <span>{v.name ?? 'Default'}</span>
                    {excludeIds.includes(v.id) && <span className="ml-auto text-xs">already listed</span>}
                  </button>
                </li>
              ))}
          </ul>
          <div className="border-t border-line px-3 py-2">
            <Button type="button" variant="ghost" onClick={() => setOpen(null)}>
              Back to results
            </Button>
          </div>
        </div>
      ) : (
        q.length > 0 && (
          <div className="rounded-md border border-line">
            {results.isLoading ? (
              <p className="px-3 py-2 text-sm text-ink-muted">Searching…</p>
            ) : results.isError ? (
              <p className="px-3 py-2 text-sm text-danger">{errorMessage(results.error)}</p>
            ) : items.length === 0 ? (
              <p className="px-3 py-2 text-sm text-ink-muted">
                {kinds.includes('service') ? 'No products or services match.' : 'No stocked products match.'}
              </p>
            ) : (
              <ul className="divide-y divide-line">
                {items.map((p) => (
                  <li key={p.id}>
                    <button
                      type="button"
                      onClick={() => void choose(p)}
                      className="flex w-full items-center gap-3 px-3 py-2 text-left text-sm hover:bg-canvas"
                    >
                      <Plus className="size-4 text-ink-faint" aria-hidden />
                      <span className="font-medium">{p.name}</span>
                      <span className="font-mono text-xs text-ink-muted">
                        {p.skus.slice(0, 3).join(', ')}
                        {p.skus.length > 3 && ` +${p.skus.length - 3}`}
                      </span>
                      {p.variantCount > 1 && (
                        <span className="ml-auto text-xs text-ink-muted">{p.variantCount} variants</span>
                      )}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )
      )}
    </div>
  );
}
