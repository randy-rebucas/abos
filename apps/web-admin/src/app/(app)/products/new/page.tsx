'use client';

import { type Category, type Product, STOCK_UNITS } from '@abos/contracts';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Plus, Trash2 } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { type FormEvent, useState } from 'react';
import { Alert, Button, Card, Checkbox, Field, Input, PageHeader, Select } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { parseMoney } from '@/lib/format';

interface VariantRow {
  sku: string;
  name: string;
  price: string;
  barcode: string;
}

const emptyVariant = (): VariantRow => ({ sku: '', name: '', price: '', barcode: '' });

/** A barcode typed or scanned here is EAN-13 (13 digits), UPC-A (12 digits) or Code 128 (anything else). */
function barcodeKind(code: string) {
  if (/^\d{13}$/.test(code)) return 'ean13';
  if (/^\d{12}$/.test(code)) return 'upc_a';
  return 'code128';
}

export default function NewProductPage() {
  const auth = useAuth();
  const router = useRouter();
  const categories = useQuery({
    queryKey: ['categories', auth.tenant?.tenant.id],
    queryFn: () => api<{ items: Category[] }>('/product-categories'),
  });
  const [form, setForm] = useState({
    name: '',
    brand: '',
    description: '',
    categoryId: '',
    kind: 'product' as 'product' | 'service',
    stockUnit: 'piece' as (typeof STOCK_UNITS)[number],
    taxClass: 'vat' as 'vat' | 'vat_exempt' | 'zero_rated',
    trackExpiry: false,
  });
  const [variants, setVariants] = useState<VariantRow[]>([emptyVariant()]);
  const [error, setError] = useState<string | null>(null);

  const create = useMutation({
    mutationFn: () => {
      const rows = variants.map((v, i) => {
        const price = parseMoney(v.price);
        if (price === null) throw new Error(`Variant ${i + 1}: enter a price such as 185.00.`);
        return {
          sku: v.sku,
          name: v.name || null,
          price,
          barcodes: v.barcode ? [{ code: v.barcode, kind: barcodeKind(v.barcode) }] : [],
        };
      });
      return api<Product>('/products', {
        method: 'POST',
        body: {
          name: form.name,
          brand: form.brand || null,
          description: form.description || null,
          categoryId: form.categoryId || null,
          kind: form.kind,
          stockUnit: form.stockUnit,
          taxClass: form.taxClass,
          trackExpiry: form.trackExpiry,
          variants: rows,
        },
      });
    },
    onSuccess: (p) => router.push(`/products/${p.id}`),
    onError: (e) => setError(e instanceof Error && !('code' in e) ? e.message : errorMessage(e)),
  });

  if (!auth.can('catalog.manage')) {
    return <Alert>You need the catalog permission to add products.</Alert>;
  }

  const setVariant = (i: number, k: keyof VariantRow, value: string) =>
    setVariants(variants.map((v, j) => (j === i ? { ...v, [k]: value } : v)));

  return (
    <>
      <PageHeader
        title="New product"
        description="Each variant is one thing you sell, with its own SKU and price."
      />
      <form
        className="space-y-6"
        onSubmit={(e: FormEvent) => {
          e.preventDefault();
          setError(null);
          create.mutate();
        }}
      >
        {error && <Alert>{error}</Alert>}
        <Card title="Product">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Name">
              <Input
                value={form.name}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
                required
                maxLength={160}
              />
            </Field>
            <Field label="Brand">
              <Input
                value={form.brand}
                onChange={(e) => setForm({ ...form, brand: e.target.value })}
                maxLength={120}
              />
            </Field>
            <Field label="Category">
              <Select
                value={form.categoryId}
                onChange={(e) => setForm({ ...form, categoryId: e.target.value })}
              >
                <option value="">None</option>
                {categories.data?.items
                  .filter((c) => c.status === 'active')
                  .map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
              </Select>
            </Field>
            <Field label="Type">
              <Select
                value={form.kind}
                onChange={(e) => setForm({ ...form, kind: e.target.value as 'product' })}
              >
                <option value="product">Product (kept in stock)</option>
                <option value="service">Service (no stock)</option>
              </Select>
            </Field>
            <Field label="Sold by">
              <Select
                value={form.stockUnit}
                onChange={(e) => setForm({ ...form, stockUnit: e.target.value as typeof form.stockUnit })}
              >
                {STOCK_UNITS.map((u) => (
                  <option key={u} value={u}>
                    {u}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="VAT" hint="How the POS will tax it">
              <Select
                value={form.taxClass}
                onChange={(e) => setForm({ ...form, taxClass: e.target.value as 'vat' })}
              >
                <option value="vat">VATable</option>
                <option value="vat_exempt">VAT-exempt</option>
                <option value="zero_rated">Zero-rated</option>
              </Select>
            </Field>
            <div className="sm:col-span-2">
              <Field label="Description">
                <textarea
                  className="block w-full rounded-md border border-line bg-surface px-3 py-2 text-sm focus:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-100"
                  rows={3}
                  value={form.description}
                  onChange={(e) => setForm({ ...form, description: e.target.value })}
                  maxLength={5000}
                />
              </Field>
            </div>
            <Checkbox
              label="Track expiry dates"
              description="For food, medications and water conditioners. Stock is kept in dated lots."
              checked={form.trackExpiry}
              onChange={(e) => setForm({ ...form, trackExpiry: e.target.checked })}
            />
          </div>
        </Card>

        <Card
          title="Variants"
          description="Sizes, weights or packs. A product with one size has one variant."
          actions={
            <Button
              type="button"
              variant="secondary"
              onClick={() => setVariants([...variants, emptyVariant()])}
            >
              <Plus className="size-4" aria-hidden /> Add variant
            </Button>
          }
        >
          <div className="space-y-3">
            {variants.map((v, i) => (
              <fieldset key={i} className="grid items-end gap-3 sm:grid-cols-[1fr_1fr_140px_1fr_auto]">
                <legend className="sr-only">Variant {i + 1}</legend>
                <Field label="SKU">
                  <Input
                    value={v.sku}
                    onChange={(e) => setVariant(i, 'sku', e.target.value.toUpperCase())}
                    required
                    maxLength={40}
                    pattern="[A-Za-z0-9][A-Za-z0-9._\-\/]*"
                  />
                </Field>
                <Field label="Variant name" hint="e.g. 50 g">
                  <Input
                    value={v.name}
                    onChange={(e) => setVariant(i, 'name', e.target.value)}
                    maxLength={120}
                  />
                </Field>
                <Field label={`Price (${auth.tenant?.tenant.baseCurrency})`}>
                  <Input
                    value={v.price}
                    onChange={(e) => setVariant(i, 'price', e.target.value)}
                    inputMode="decimal"
                    placeholder="0.00"
                    required
                  />
                </Field>
                <Field label="Barcode" hint="Scan or type; or generate one later">
                  <Input
                    value={v.barcode}
                    onChange={(e) => setVariant(i, 'barcode', e.target.value.trim())}
                    maxLength={48}
                  />
                </Field>
                <Button
                  type="button"
                  variant="ghost"
                  aria-label={`Remove variant ${i + 1}`}
                  disabled={variants.length === 1}
                  onClick={() => setVariants(variants.filter((_, j) => j !== i))}
                >
                  <Trash2 className="size-4" aria-hidden />
                </Button>
              </fieldset>
            ))}
          </div>
        </Card>
        <div className="flex gap-2">
          <Button type="submit" busy={create.isPending}>
            Create product
          </Button>
          <Button type="button" variant="secondary" onClick={() => router.push('/products')}>
            Cancel
          </Button>
        </div>
      </form>
    </>
  );
}
