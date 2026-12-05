'use client';

import type { StockLevel } from '@abos/contracts';
import { useInfiniteQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useState } from 'react';
import {
  Alert,
  Badge,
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
import { api, errorMessage, failureMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { formatDate, formatMoney, formatQty, parseQty, qtyInput } from '@/lib/format';
import { useCategories, useWarehouses } from '@/lib/queries';

type State = '' | 'low' | 'out' | 'in_stock';

export default function StockPage() {
  const auth = useAuth();
  const tenantId = auth.tenant?.tenant.id;
  const currency = auth.tenant?.tenant.baseCurrency ?? 'PHP';
  const warehouses = useWarehouses();
  const categories = useCategories();
  const [text, setText] = useState('');
  const [q, setQ] = useState('');
  const [warehouseId, setWarehouseId] = useState('');
  const [categoryId, setCategoryId] = useState('');
  const [state, setState] = useState<State>('');
  const [editing, setEditing] = useState<string | null>(null);
  const canAdjust = auth.can('inventory.adjust');

  const stock = useInfiniteQuery({
    queryKey: ['stock', tenantId, q, warehouseId, categoryId, state],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) =>
      api<{ items: StockLevel[]; nextCursor: string | null }>('/inventory/stock', {
        query: {
          q: q || undefined,
          warehouseId: warehouseId || undefined,
          categoryId: categoryId || undefined,
          state: state || undefined,
          cursor: pageParam,
          limit: 50,
        },
      }),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });
  const items = stock.data?.pages.flatMap((p) => p.items) ?? [];
  const filtered = q || warehouseId || categoryId || state;

  return (
    <>
      <PageHeader
        title="Stock levels"
        description="On hand per product and warehouse, valued at weighted average cost."
        actions={
          <div className="flex gap-2">
            {canAdjust && (
              <Link href="/inventory/adjustments/new">
                <Button variant="secondary">Adjust stock</Button>
              </Link>
            )}
            {auth.can('inventory.transfer') && (
              <Link href="/inventory/transfers/new">
                <Button variant="secondary">Transfer</Button>
              </Link>
            )}
          </div>
        }
      />
      <Card>
        <form
          className="mb-4 grid gap-3 md:grid-cols-[1fr_180px_180px_150px_auto]"
          onSubmit={(e) => {
            e.preventDefault();
            setQ(text.trim());
          }}
        >
          <Input
            type="search"
            placeholder="Product name or SKU"
            aria-label="Search stock"
            value={text}
            onChange={(e) => setText(e.target.value)}
          />
          <Select aria-label="Warehouse" value={warehouseId} onChange={(e) => setWarehouseId(e.target.value)}>
            <option value="">All warehouses</option>
            {warehouses.data?.items.map((w) => (
              <option key={w.id} value={w.id}>
                {w.code} · {w.name}
              </option>
            ))}
          </Select>
          <Select aria-label="Category" value={categoryId} onChange={(e) => setCategoryId(e.target.value)}>
            <option value="">All categories</option>
            {categories.data?.items.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </Select>
          <Select aria-label="Stock state" value={state} onChange={(e) => setState(e.target.value as State)}>
            <option value="">Any stock</option>
            <option value="in_stock">In stock</option>
            <option value="low">Low</option>
            <option value="out">Out of stock</option>
          </Select>
          <Button type="submit" variant="secondary">
            Search
          </Button>
        </form>

        {stock.isError ? (
          <Alert>{errorMessage(stock.error)}</Alert>
        ) : stock.isLoading ? (
          <Loading />
        ) : items.length === 0 ? (
          <EmptyState title={filtered ? 'Nothing matches' : 'No stock recorded yet'}>
            {!filtered &&
              canAdjust &&
              'Record opening stock with an adjustment, or import it from a spreadsheet.'}
          </EmptyState>
        ) : (
          <>
            <Table
              head={['Product', 'Warehouse', 'On hand', 'Avg cost', 'Value', 'Reorder at', 'Nearest expiry']}
            >
              {items.map((s) => {
                const key = `${s.variantId}:${s.warehouseId}`;
                return (
                  <tr key={key} className="hover:bg-canvas">
                    <Td>
                      <Link
                        href={`/products/${s.productId}`}
                        className="font-medium text-brand-700 hover:underline"
                      >
                        {s.productName}
                      </Link>
                      <div className="text-xs text-ink-muted">
                        <span className="font-mono">{s.sku}</span>
                        {s.variantName && ` · ${s.variantName}`}
                      </div>
                    </Td>
                    <Td className="font-mono text-xs">{s.warehouseCode}</Td>
                    <Td className="whitespace-nowrap">
                      {formatQty(s.onHand, s.stockUnit)}{' '}
                      {s.onHand <= 0 ? (
                        <Badge tone="danger">out</Badge>
                      ) : (
                        s.belowReorder && <Badge tone="warn">low</Badge>
                      )}
                    </Td>
                    <Td className="whitespace-nowrap">{formatMoney(s.averageCost, currency)}</Td>
                    <Td className="whitespace-nowrap">{formatMoney(s.value, currency)}</Td>
                    <Td className="whitespace-nowrap">
                      {editing === key ? (
                        <ReorderForm level={s} onDone={() => setEditing(null)} />
                      ) : (
                        <div className="flex items-center gap-2">
                          <span>
                            {s.reorderLevel === null ? (
                              <span className="text-ink-faint">Not set</span>
                            ) : (
                              <>
                                {formatQty(s.reorderLevel)}
                                {s.reorderQuantity !== null && (
                                  <span className="block text-xs text-ink-muted">
                                    order {formatQty(s.reorderQuantity)}
                                  </span>
                                )}
                              </>
                            )}
                          </span>
                          {canAdjust && (
                            <Button variant="ghost" className="px-2 py-1" onClick={() => setEditing(key)}>
                              {s.reorderLevel === null ? 'Set' : 'Edit'}
                            </Button>
                          )}
                        </div>
                      )}
                    </Td>
                    <Td className="whitespace-nowrap">
                      {s.trackExpiry ? (
                        formatDate(s.nearestExpiry)
                      ) : (
                        <span className="text-ink-faint">—</span>
                      )}
                    </Td>
                  </tr>
                );
              })}
            </Table>
            {stock.hasNextPage && (
              <div className="mt-4">
                <Button
                  variant="secondary"
                  onClick={() => stock.fetchNextPage()}
                  busy={stock.isFetchingNextPage}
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

function ReorderForm({ level, onDone }: { level: StockLevel; onDone: () => void }) {
  const qc = useQueryClient();
  const tenantId = useAuth().tenant?.tenant.id;
  const [reorderLevel, setReorderLevel] = useState(qtyInput(level.reorderLevel));
  const [reorderQuantity, setReorderQuantity] = useState(qtyInput(level.reorderQuantity));
  const [error, setError] = useState<string | null>(null);

  const save = useMutation({
    mutationFn: (clear: boolean) => {
      let lvl: number | null = null;
      let qty: number | null = null;
      if (!clear) {
        lvl = parseQty(reorderLevel);
        if (lvl === null) throw new Error('Enter a reorder level such as 5.');
        if (reorderQuantity.trim()) {
          qty = parseQty(reorderQuantity);
          if (qty === null || qty <= 0)
            throw new Error('Enter an order quantity above zero, or leave it empty.');
        }
      }
      return api<void>('/inventory/reorder-levels', {
        method: 'POST',
        body: {
          variantId: level.variantId,
          warehouseId: level.warehouseId,
          reorderLevel: lvl,
          reorderQuantity: qty,
        },
      });
    },
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ['stock', tenantId] });
      onDone();
    },
    onError: (e) => setError(failureMessage(e)),
  });

  return (
    <form
      className="space-y-2"
      onSubmit={(e) => {
        e.preventDefault();
        setError(null);
        save.mutate(false);
      }}
    >
      <div className="flex gap-2">
        <Input
          aria-label="Reorder level"
          placeholder="Level"
          value={reorderLevel}
          onChange={(e) => setReorderLevel(e.target.value)}
          inputMode="decimal"
          className="w-20"
          required
        />
        <Input
          aria-label="Quantity to order"
          placeholder="Order qty"
          title="Empty: fill back to twice the level"
          value={reorderQuantity}
          onChange={(e) => setReorderQuantity(e.target.value)}
          inputMode="decimal"
          className="w-24"
        />
      </div>
      {error && <p className="text-xs text-danger">{error}</p>}
      <div className="flex gap-1">
        <Button type="submit" className="px-2 py-1" busy={save.isPending}>
          Save
        </Button>
        {level.reorderLevel !== null && (
          <Button type="button" variant="ghost" className="px-2 py-1" onClick={() => save.mutate(true)}>
            Clear
          </Button>
        )}
        <Button type="button" variant="ghost" className="px-2 py-1" onClick={onDone}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
