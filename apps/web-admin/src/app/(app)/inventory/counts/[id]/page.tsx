'use client';

import type { StockCount } from '@abos/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Trash2 } from 'lucide-react';
import { useParams } from 'next/navigation';
import { useEffect, useState } from 'react';
import { StatusBadge } from '@/components/status-badge';
import { Alert, BackLink, Button, Card, Facts, Input, Loading, PageHeader, Table, Td } from '@/components/ui';
import { VariantPicker, variantLabel } from '@/components/variant-picker';
import { api, errorMessage, failureMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { formatDate, formatDateTime, formatMoney, formatQty, parseQty, qtyInput } from '@/lib/format';
import { useIdempotencyKey } from '@/lib/queries';

type LinesPatch = {
  addVariantIds?: string[];
  counts?: { lineId: string; countedQuantity: number | null }[];
  removeLineIds?: string[];
};

export default function CountPage() {
  const { id } = useParams<{ id: string }>();
  const auth = useAuth();
  const qc = useQueryClient();
  const tenantId = auth.tenant?.tenant.id;
  const key = ['count', tenantId, id];
  const doc = useQuery({ queryKey: key, queryFn: () => api<StockCount>(`/inventory/counts/${id}`) });
  const canAdjust = auth.can('inventory.adjust');
  const [counted, setCounted] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [idemKey, renewKey] = useIdempotencyKey();

  // New lines start from their saved count; what is being typed into existing lines is kept.
  useEffect(() => {
    const lines = doc.data?.lines;
    if (lines)
      setCounted((prev) =>
        Object.fromEntries(lines.map((l) => [l.id, prev[l.id] ?? qtyInput(l.countedQuantity)])),
      );
  }, [doc.data]);

  const apply = (c: StockCount, message: string | null) => {
    qc.setQueryData(key, c);
    void qc.invalidateQueries({ queryKey: ['counts', tenantId] });
    setError(null);
    setNotice(message);
  };
  const fail = (e: unknown) => {
    setNotice(null);
    setError(failureMessage(e));
  };

  /** Counted quantities that differ from what is saved. */
  const changedCounts = (c: StockCount) => {
    const out: { lineId: string; countedQuantity: number | null }[] = [];
    for (const l of c.lines) {
      const text = (counted[l.id] ?? '').trim();
      const value = text === '' ? null : parseQty(text);
      if (text !== '' && value === null)
        throw new Error(`${l.sku}: enter a counted quantity such as 12 or 1.5.`);
      if (value !== l.countedQuantity) out.push({ lineId: l.id, countedQuantity: value });
    }
    return out;
  };

  const patch = useMutation({
    mutationFn: (body: LinesPatch) =>
      api<StockCount>(`/inventory/counts/${id}/lines`, { method: 'PATCH', body }),
    onSuccess: (c) => apply(c, 'Saved.'),
    onError: fail,
  });
  const finish = useMutation({
    mutationFn: async (step: 'post' | 'cancel') => {
      if (step === 'post' && doc.data) {
        const counts = changedCounts(doc.data);
        if (counts.length > 0)
          await api<StockCount>(`/inventory/counts/${id}/lines`, { method: 'PATCH', body: { counts } });
      }
      return api<StockCount>(`/inventory/counts/${id}/${step}`, { method: 'POST', idempotencyKey: idemKey });
    },
    onSuccess: (c, step) => {
      renewKey();
      void qc.invalidateQueries({ queryKey: ['stock', tenantId] });
      void qc.invalidateQueries({ queryKey: ['product-stock', tenantId] });
      apply(c, step === 'post' ? 'Posted: the differences are now stock movements.' : 'Cancelled.');
    },
    onError: fail,
  });

  if (doc.isLoading) return <Loading />;
  if (doc.isError || !doc.data) return <Alert>{errorMessage(doc.error)}</Alert>;
  const c = doc.data;
  const open = c.status === 'open' && canAdjust;
  const countedLines = c.lines.filter((l) => l.countedQuantity !== null).length;

  return (
    <>
      <BackLink href="/inventory/counts">Counts</BackLink>
      <PageHeader
        title={`Stock count ${c.number}`}
        description={`${c.scope === 'full' ? 'Full' : 'Partial'} count of ${c.warehouseCode}`}
        actions={
          <div className="flex items-center gap-2">
            <StatusBadge status={c.status} />
            {open && (
              <>
                <Button
                  busy={finish.isPending && finish.variables === 'post'}
                  onClick={() => {
                    if (
                      confirm(
                        'Post the count? Counted lines become stock movements; lines left uncounted are ignored.',
                      )
                    )
                      finish.mutate('post');
                  }}
                >
                  Post count
                </Button>
                <Button
                  variant="danger"
                  busy={finish.isPending && finish.variables === 'cancel'}
                  onClick={() => {
                    if (confirm('Cancel this count? Nothing is posted.')) finish.mutate('cancel');
                  }}
                >
                  Cancel count
                </Button>
              </>
            )}
          </div>
        }
      />
      <div className="space-y-6">
        {error && <Alert>{error}</Alert>}
        {notice && <Alert kind="success">{notice}</Alert>}
        <Card>
          <Facts
            items={[
              ['Started', formatDateTime(c.createdAt)],
              ['Counted', `${countedLines} of ${c.lines.length} lines`],
              ['Posted', formatDateTime(c.postedAt)],
              ['Difference value', formatMoney(c.differenceValue, c.currency)],
            ]}
          />
          {c.note && <p className="mt-4 whitespace-pre-line text-sm text-ink-muted">{c.note}</p>}
        </Card>
        <Card
          title="Lines"
          description={
            c.status === 'open'
              ? 'Expected is what is on hand right now. Leave a line empty to skip it.'
              : 'Expected is what was on hand when the count was posted.'
          }
          actions={
            open && (
              <Button
                variant="secondary"
                busy={patch.isPending}
                onClick={() => {
                  try {
                    const counts = changedCounts(c);
                    if (counts.length === 0) return setNotice('Nothing to save.');
                    patch.mutate({ counts });
                  } catch (e) {
                    fail(e);
                  }
                }}
              >
                Save counts
              </Button>
            )
          }
        >
          <div className="space-y-4">
            <Table
              head={
                open
                  ? ['Product', 'Lot', 'Expected', 'Counted', 'Difference', 'Remove']
                  : ['Product', 'Lot', 'Expected', 'Counted', 'Difference', 'Value']
              }
            >
              {c.lines.map((l) => {
                const text = (counted[l.id] ?? '').trim();
                const live = text === '' ? null : parseQty(text);
                const diff = open ? (live === null ? null : live - l.expectedQuantity) : l.difference;
                return (
                  <tr key={l.id}>
                    <Td>
                      <div className="font-medium">{variantLabel(l)}</div>
                      <div className="font-mono text-xs text-ink-muted">{l.sku}</div>
                    </Td>
                    <Td className="text-xs">
                      {l.lotCode ? `${l.lotCode} · exp. ${formatDate(l.expiryDate)}` : '—'}
                    </Td>
                    <Td>{formatQty(l.expectedQuantity, l.stockUnit)}</Td>
                    <Td>
                      {open ? (
                        <Input
                          aria-label={`Counted quantity of ${l.sku}${l.lotCode ? ` lot ${l.lotCode}` : ''}`}
                          value={counted[l.id] ?? ''}
                          onChange={(e) => setCounted({ ...counted, [l.id]: e.target.value })}
                          inputMode="decimal"
                          className="w-28"
                        />
                      ) : (
                        formatQty(l.countedQuantity)
                      )}
                    </Td>
                    <Td
                      className={
                        diff === null || Math.abs(diff) < 0.0005
                          ? undefined
                          : diff < 0
                            ? 'font-medium text-danger'
                            : 'font-medium text-success'
                      }
                    >
                      {diff === null
                        ? '—'
                        : `${diff > 0 ? '+' : ''}${formatQty(Math.round(diff * 1000) / 1000)}`}
                    </Td>
                    <Td>
                      {open ? (
                        <Button
                          variant="ghost"
                          aria-label={`Remove ${l.sku}`}
                          onClick={() => patch.mutate({ removeLineIds: [l.id] })}
                        >
                          <Trash2 className="size-4" aria-hidden />
                        </Button>
                      ) : (
                        formatMoney(l.value, c.currency)
                      )}
                    </Td>
                  </tr>
                );
              })}
            </Table>
            {open && (
              <VariantPicker
                label="Add a product to the count"
                onPick={(v) => patch.mutate({ addVariantIds: [v.variantId] })}
              />
            )}
          </div>
        </Card>
      </div>
    </>
  );
}
