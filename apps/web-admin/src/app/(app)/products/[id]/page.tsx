'use client';

import {
  type Category,
  type Product,
  PRODUCT_IMAGE_MAX_BYTES,
  PRODUCT_IMAGE_TYPES,
  STOCK_UNITS,
  type SupplierProduct,
  type Variant,
} from '@abos/contracts';
import { useMutation, useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Barcode, ImagePlus, Trash2, X } from 'lucide-react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { type FormEvent, useEffect, useState } from 'react';
import { ProductStockCard } from '@/components/product-stock-card';
import {
  Alert,
  Badge,
  Button,
  Card,
  Checkbox,
  EmptyState,
  Field,
  Input,
  Loading,
  PageHeader,
  Select,
  Table,
  Td,
} from '@/components/ui';
import { api, errorMessage, upload } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { formatDate, formatMoney, formatQty, moneyInput, parseMoney } from '@/lib/format';

function barcodeKind(code: string) {
  if (/^\d{13}$/.test(code)) return 'ean13';
  if (/^\d{12}$/.test(code)) return 'upc_a';
  return 'code128';
}

export default function ProductPage() {
  const { id } = useParams<{ id: string }>();
  const auth = useAuth();
  const qc = useQueryClient();
  const tenantId = auth.tenant?.tenant.id;
  const key = ['product', tenantId, id];
  const product = useQuery({ queryKey: key, queryFn: () => api<Product>(`/products/${id}`) });
  const categories = useQuery({
    queryKey: ['categories', tenantId],
    queryFn: () => api<{ items: Category[] }>('/product-categories'),
  });
  const canManage = auth.can('catalog.manage');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  /** Every change returns the whole product; it replaces the cached copy. */
  const apply = (p: Product, message?: string) => {
    qc.setQueryData(key, p);
    void qc.invalidateQueries({ queryKey: ['products', tenantId] });
    setError(null);
    setNotice(message ?? null);
  };
  /** API errors carry their own message; checks made here pass a plain { message }. */
  const fail = (e: unknown) => {
    setNotice(null);
    const plain = e && typeof e === 'object' && !(e instanceof Error) && 'message' in e;
    setError(plain ? String((e as { message: unknown }).message) : errorMessage(e));
  };

  if (product.isLoading) return <Loading />;
  if (product.isError || !product.data) return <Alert>{errorMessage(product.error)}</Alert>;
  const p = product.data;

  return (
    <>
      <Link
        href="/products"
        className="mb-3 inline-flex items-center gap-1 text-sm text-ink-muted hover:text-ink"
      >
        <ArrowLeft className="size-4" aria-hidden /> Products
      </Link>
      <PageHeader
        title={p.name}
        description={[p.brand, categories.data?.items.find((c) => c.id === p.categoryId)?.name]
          .filter(Boolean)
          .join(' · ')}
        actions={<Badge tone={p.status === 'active' ? 'success' : 'neutral'}>{p.status}</Badge>}
      />
      <div className="space-y-6">
        {error && <Alert>{error}</Alert>}
        {notice && <Alert kind="success">{notice}</Alert>}
        <DetailsCard
          product={p}
          categories={categories.data?.items ?? []}
          canManage={canManage}
          onSaved={apply}
          onError={fail}
        />
        <ImagesCard product={p} canManage={canManage} onSaved={apply} onError={fail} />
        <VariantsCard product={p} canManage={canManage} onSaved={apply} onError={fail} />
        {p.kind === 'product' && auth.has('inventory') && auth.can('inventory.read') && (
          <ProductStockCard productId={p.id} stockUnit={p.stockUnit} />
        )}
        {p.kind === 'product' && auth.has('procurement') && auth.can('procurement.read') && (
          <SupplierPricesCard product={p} />
        )}
      </div>
    </>
  );
}

/** What each supplier charges for this product's variants (GET /supplier-products, per variant). */
function SupplierPricesCard({ product: p }: { product: Product }) {
  const auth = useAuth();
  const tenantId = auth.tenant?.tenant.id;
  const prices = useQueries({
    queries: p.variants.map((v) => ({
      queryKey: ['supplier-prices', tenantId, v.id],
      queryFn: () => api<{ items: SupplierProduct[] }>('/supplier-products', { query: { variantId: v.id } }),
    })),
  });
  const loading = prices.some((q) => q.isLoading);
  const failed = prices.find((q) => q.isError);
  const rows = prices.flatMap((q) => q.data?.items ?? []);
  const several = p.variants.length > 1;
  const currency = auth.tenant?.tenant.baseCurrency ?? 'PHP';

  return (
    <Card
      title="Supplier prices"
      description="What each supplier charges, and the cost on its last posted receipt. Set them on the supplier's page."
    >
      {loading ? (
        <Loading />
      ) : failed ? (
        <Alert>{errorMessage(failed.error)}</Alert>
      ) : rows.length ? (
        <Table
          head={[
            ...(several ? ['Variant'] : []),
            'Supplier',
            'Their SKU',
            'Unit cost',
            'Last received',
            'Min. order',
            'Lead time',
          ]}
        >
          {rows.map((r) => (
            <tr key={r.id}>
              {several && (
                <Td>
                  <div className="font-medium">{r.variantName ?? r.productName}</div>
                  <div className="font-mono text-xs text-ink-muted">{r.sku}</div>
                </Td>
              )}
              <Td>
                <Link href={`/suppliers/${r.supplierId}`} className="font-medium hover:underline">
                  {r.supplierName}
                </Link>{' '}
                {r.preferred && <Badge tone="success">preferred</Badge>}
              </Td>
              <Td className="font-mono text-xs">{r.supplierSku ?? '—'}</Td>
              <Td>{formatMoney(r.unitCost, currency)}</Td>
              <Td>
                {r.lastReceivedCost === null ? (
                  <span className="text-ink-muted">Not yet</span>
                ) : (
                  <>
                    {formatMoney(r.lastReceivedCost, currency)}
                    <div className="text-xs text-ink-muted">{formatDate(r.lastReceivedAt)}</div>
                  </>
                )}
              </Td>
              <Td>{r.minOrderQuantity === null ? '—' : formatQty(r.minOrderQuantity, p.stockUnit)}</Td>
              <Td>{r.leadTimeDays === null ? '—' : `${r.leadTimeDays} days`}</Td>
            </tr>
          ))}
        </Table>
      ) : (
        <EmptyState title="No supplier prices yet" />
      )}
    </Card>
  );
}

interface CardProps {
  product: Product;
  canManage: boolean;
  onSaved: (p: Product, message?: string) => void;
  onError: (e: unknown) => void;
}

function DetailsCard({
  product: p,
  categories,
  canManage,
  onSaved,
  onError,
}: CardProps & { categories: Category[] }) {
  const initial = () => ({
    name: p.name,
    brand: p.brand ?? '',
    description: p.description ?? '',
    categoryId: p.categoryId ?? '',
    kind: p.kind,
    stockUnit: p.stockUnit,
    taxClass: p.taxClass,
    trackExpiry: p.trackExpiry,
  });
  const [form, setForm] = useState(initial);
  // Reset the form when a save returns a newer product.
  useEffect(() => setForm(initial()), [p.updatedAt]);

  const save = useMutation({
    mutationFn: () =>
      api<Product>(`/products/${p.id}`, {
        method: 'PATCH',
        body: {
          name: form.name,
          brand: form.brand || null,
          description: form.description || null,
          categoryId: form.categoryId || null,
          kind: form.kind,
          stockUnit: form.stockUnit,
          taxClass: form.taxClass,
          trackExpiry: form.trackExpiry,
        },
      }),
    onSuccess: (x) => onSaved(x, 'Saved.'),
    onError,
  });
  const archive = useMutation({
    mutationFn: () =>
      api<Product>(`/products/${p.id}`, {
        method: 'PATCH',
        body: { status: p.status === 'active' ? 'archived' : 'active' },
      }),
    onSuccess: (x) =>
      onSaved(x, x.status === 'archived' ? 'Archived. It stays in history but cannot be sold.' : 'Restored.'),
    onError,
  });

  return (
    <Card
      title="Details"
      actions={
        canManage && (
          <Button variant="secondary" onClick={() => archive.mutate()} busy={archive.isPending}>
            {p.status === 'active' ? 'Archive' : 'Restore'}
          </Button>
        )
      }
    >
      <form
        className="grid gap-4 sm:grid-cols-2"
        onSubmit={(e: FormEvent) => {
          e.preventDefault();
          save.mutate();
        }}
      >
        <fieldset disabled={!canManage} className="contents">
          <Field label="Name">
            <Input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} required />
          </Field>
          <Field label="Brand">
            <Input value={form.brand} onChange={(e) => setForm({ ...form, brand: e.target.value })} />
          </Field>
          <Field label="Category">
            <Select
              value={form.categoryId}
              onChange={(e) => setForm({ ...form, categoryId: e.target.value })}
            >
              <option value="">None</option>
              {categories.map((c) => (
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
          <Field label="VAT">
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
              />
            </Field>
          </div>
          <Checkbox
            label="Track expiry dates"
            checked={form.trackExpiry}
            onChange={(e) => setForm({ ...form, trackExpiry: e.target.checked })}
          />
          {canManage && (
            <div className="sm:col-span-2">
              <Button type="submit" busy={save.isPending}>
                Save details
              </Button>
            </div>
          )}
        </fieldset>
      </form>
    </Card>
  );
}

function ImagesCard({ product: p, canManage, onSaved, onError }: CardProps) {
  const add = useMutation({
    mutationFn: (file: File) => {
      if (!(PRODUCT_IMAGE_TYPES as readonly string[]).includes(file.type))
        throw new Error('Choose a JPEG, PNG or WebP image.');
      if (file.size > PRODUCT_IMAGE_MAX_BYTES) throw new Error('Images can be at most 5 MB.');
      return upload<Product>(`/products/${p.id}/images`, file);
    },
    onSuccess: (x) => onSaved(x, 'Image added.'),
    onError: (e) => onError(e instanceof Error && !('code' in e) ? { message: e.message } : e),
  });
  const remove = useMutation({
    mutationFn: (imageId: string) => api<Product>(`/product-images/${imageId}`, { method: 'DELETE' }),
    onSuccess: (x) => onSaved(x, 'Image removed.'),
    onError,
  });
  return (
    <Card title="Images" description="Shown in the catalog, at the POS and later in the online store.">
      <div className="flex flex-wrap gap-3">
        {p.images.map((img) => (
          <figure key={img.id} className="relative">
            {/* Signed, short-lived links to private object storage. */}
            <img src={img.url} alt={p.name} className="size-28 rounded-md border border-line object-cover" />
            {canManage && (
              <button
                type="button"
                aria-label="Remove image"
                onClick={() => remove.mutate(img.id)}
                className="absolute right-1 top-1 rounded-full bg-surface/90 p-1 text-ink-muted shadow hover:text-danger"
              >
                <X className="size-3.5" aria-hidden />
              </button>
            )}
          </figure>
        ))}
        {canManage && p.images.length < 10 && (
          <label className="flex size-28 cursor-pointer flex-col items-center justify-center gap-1 rounded-md border border-dashed border-line text-xs text-ink-muted hover:bg-canvas">
            <ImagePlus className="size-5" aria-hidden />
            {add.isPending ? 'Uploading…' : 'Add image'}
            <input
              type="file"
              accept={PRODUCT_IMAGE_TYPES.join(',')}
              className="sr-only"
              disabled={add.isPending}
              onChange={(e) => {
                const f = e.target.files?.[0];
                e.target.value = '';
                if (f) add.mutate(f);
              }}
            />
          </label>
        )}
        {!canManage && p.images.length === 0 && <p className="text-sm text-ink-muted">No images.</p>}
      </div>
    </Card>
  );
}

function VariantsCard({ product: p, canManage, onSaved, onError }: CardProps) {
  const auth = useAuth();
  const [row, setRow] = useState({ sku: '', name: '', price: '' });
  const add = useMutation({
    mutationFn: () => {
      const price = parseMoney(row.price);
      if (price === null) throw new Error('Enter a price such as 185.00.');
      return api<Product>(`/products/${p.id}/variants`, {
        method: 'POST',
        body: { sku: row.sku, name: row.name || null, price },
      });
    },
    onSuccess: (x) => {
      setRow({ sku: '', name: '', price: '' });
      onSaved(x, 'Variant added.');
    },
    onError: (e) => onError(e instanceof Error && !('code' in e) ? { message: e.message } : e),
  });

  return (
    <Card title="Variants, barcodes and prices">
      <div className="space-y-4">
        {p.variants.map((v) => (
          <VariantRow
            key={v.id}
            variant={v}
            canManage={canManage}
            onSaved={onSaved}
            onError={onError}
            branches={auth.tenant?.branches ?? []}
          />
        ))}
        {canManage && (
          <form
            className="grid items-end gap-3 border-t border-line pt-4 sm:grid-cols-[1fr_1fr_140px_auto]"
            onSubmit={(e: FormEvent) => {
              e.preventDefault();
              add.mutate();
            }}
          >
            <Field label="New variant SKU">
              <Input
                value={row.sku}
                onChange={(e) => setRow({ ...row, sku: e.target.value.toUpperCase() })}
                required
                maxLength={40}
              />
            </Field>
            <Field label="Variant name">
              <Input
                value={row.name}
                onChange={(e) => setRow({ ...row, name: e.target.value })}
                maxLength={120}
              />
            </Field>
            <Field label="Price">
              <Input
                value={row.price}
                onChange={(e) => setRow({ ...row, price: e.target.value })}
                inputMode="decimal"
                required
              />
            </Field>
            <Button type="submit" variant="secondary" busy={add.isPending}>
              Add variant
            </Button>
          </form>
        )}
      </div>
    </Card>
  );
}

function VariantRow({
  variant: v,
  canManage,
  onSaved,
  onError,
  branches,
}: {
  variant: Variant;
  canManage: boolean;
  onSaved: CardProps['onSaved'];
  onError: CardProps['onError'];
  branches: { id: string; code: string; name: string }[];
}) {
  const [price, setPrice] = useState(moneyInput(v.price));
  const [code, setCode] = useState('');
  useEffect(() => setPrice(moneyInput(v.price)), [v.price]);

  const update = useMutation({
    mutationFn: (body: Record<string, unknown>) =>
      api<Product>(`/product-variants/${v.id}`, { method: 'PATCH', body }),
    onSuccess: (x) => onSaved(x, 'Variant saved.'),
    onError,
  });
  const addBarcode = useMutation({
    mutationFn: (body: Record<string, unknown>) =>
      api<Product>(`/product-variants/${v.id}/barcodes`, { method: 'POST', body }),
    onSuccess: (x) => {
      setCode('');
      onSaved(x, 'Barcode added.');
    },
    onError,
  });
  const removeBarcode = useMutation({
    mutationFn: (barcodeId: string) => api<Product>(`/product-barcodes/${barcodeId}`, { method: 'DELETE' }),
    onSuccess: (x) => onSaved(x, 'Barcode removed.'),
    onError,
  });
  const branchPrice = useMutation({
    mutationFn: (body: { branchId: string; price: number | null }) =>
      api<Product>(`/product-variants/${v.id}/branch-prices`, { method: 'POST', body }),
    onSuccess: (x) => onSaved(x, 'Branch price saved.'),
    onError,
  });

  return (
    <div className="rounded-md border border-line p-4">
      <div className="flex flex-wrap items-center gap-3">
        <span className="font-mono text-sm font-medium">{v.sku}</span>
        {v.name && <span className="text-sm text-ink-muted">{v.name}</span>}
        <Badge tone={v.status === 'active' ? 'success' : 'neutral'}>{v.status}</Badge>
        <span className="ml-auto text-sm font-medium">{formatMoney(v.price, v.currency)}</span>
      </div>

      {canManage && (
        <form
          className="mt-3 flex flex-wrap items-end gap-2"
          onSubmit={(e: FormEvent) => {
            e.preventDefault();
            const minor = parseMoney(price);
            if (minor === null) return onError({ message: 'Enter a price such as 185.00.' });
            update.mutate({ price: minor });
          }}
        >
          <Field label={`Price (${v.currency})`}>
            <Input
              value={price}
              onChange={(e) => setPrice(e.target.value)}
              inputMode="decimal"
              className="w-32"
            />
          </Field>
          <Button type="submit" variant="secondary" busy={update.isPending}>
            Save price
          </Button>
          <Button
            type="button"
            variant="ghost"
            onClick={() => update.mutate({ status: v.status === 'active' ? 'archived' : 'active' })}
          >
            {v.status === 'active' ? 'Archive variant' : 'Restore variant'}
          </Button>
        </form>
      )}

      <div className="mt-4">
        <h3 className="text-xs font-medium uppercase tracking-wide text-ink-muted">Barcodes</h3>
        <ul className="mt-1 flex flex-wrap gap-2">
          {v.barcodes.length === 0 && <li className="text-sm text-ink-faint">None</li>}
          {v.barcodes.map((b) => (
            <li
              key={b.id}
              className="flex items-center gap-1.5 rounded border border-line px-2 py-1 font-mono text-xs"
            >
              <Barcode className="size-3.5 text-ink-faint" aria-hidden />
              {b.code}
              <span className="text-ink-faint">{b.generated ? 'in-store' : b.kind}</span>
              {canManage && (
                <button
                  type="button"
                  aria-label={`Remove barcode ${b.code}`}
                  onClick={() => removeBarcode.mutate(b.id)}
                  className="text-ink-faint hover:text-danger"
                >
                  <Trash2 className="size-3.5" aria-hidden />
                </button>
              )}
            </li>
          ))}
        </ul>
        {canManage && (
          <form
            className="mt-2 flex flex-wrap gap-2"
            onSubmit={(e: FormEvent) => {
              e.preventDefault();
              if (code) addBarcode.mutate({ code, kind: barcodeKind(code) });
            }}
          >
            <Input
              placeholder="Scan or type a barcode"
              aria-label={`New barcode for ${v.sku}`}
              value={code}
              onChange={(e) => setCode(e.target.value.trim())}
              className="w-56"
            />
            <Button type="submit" variant="secondary" disabled={!code} busy={addBarcode.isPending && !!code}>
              Add
            </Button>
            <Button type="button" variant="ghost" onClick={() => addBarcode.mutate({ generate: true })}>
              Generate in-store barcode
            </Button>
          </form>
        )}
      </div>

      {branches.length > 0 && (
        <div className="mt-4">
          <h3 className="text-xs font-medium uppercase tracking-wide text-ink-muted">Branch prices</h3>
          <Table head={['Branch', 'Price', '']}>
            {branches.map((b) => {
              const own = v.branchPrices.find((x) => x.branchId === b.id);
              return (
                <BranchPriceRow
                  key={b.id}
                  branchName={b.name}
                  current={own?.price ?? null}
                  fallback={v.price}
                  currency={v.currency}
                  canManage={canManage}
                  onSave={(price) => branchPrice.mutate({ branchId: b.id, price })}
                  onError={onError}
                />
              );
            })}
          </Table>
        </div>
      )}
    </div>
  );
}

function BranchPriceRow({
  branchName,
  current,
  fallback,
  currency,
  canManage,
  onSave,
  onError,
}: {
  branchName: string;
  current: number | null;
  fallback: number;
  currency: string;
  canManage: boolean;
  onSave: (price: number | null) => void;
  onError: (e: unknown) => void;
}) {
  const [text, setText] = useState(moneyInput(current));
  useEffect(() => setText(moneyInput(current)), [current]);
  return (
    <tr>
      <Td>{branchName}</Td>
      <Td>
        {canManage ? (
          <Input
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder={`${moneyInput(fallback)} (variant price)`}
            inputMode="decimal"
            className="w-48"
            aria-label={`Price at ${branchName}`}
          />
        ) : current !== null ? (
          formatMoney(current, currency)
        ) : (
          <span className="text-ink-muted">{formatMoney(fallback, currency)} (variant price)</span>
        )}
      </Td>
      <Td className="text-right">
        {canManage && (
          <Button
            variant="secondary"
            onClick={() => {
              if (text.trim() === '') return onSave(null);
              const minor = parseMoney(text);
              if (minor === null)
                return onError({ message: 'Enter a price such as 185.00, or leave it empty.' });
              onSave(minor);
            }}
          >
            {text.trim() === '' && current !== null ? 'Use variant price' : 'Save'}
          </Button>
        )}
      </Td>
    </tr>
  );
}
