'use client';

import type { Transfer } from '@abos/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Trash2 } from 'lucide-react';
import { useParams } from 'next/navigation';
import { useEffect, useState } from 'react';
import { StatusBadge } from '@/components/status-badge';
import {
  Alert,
  BackLink,
  Button,
  Card,
  Facts,
  Field,
  Input,
  Loading,
  PageHeader,
  Table,
  Td,
  Textarea,
} from '@/components/ui';
import { VariantPicker, variantLabel } from '@/components/variant-picker';
import { api, errorMessage, failureMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { formatDate, formatDateTime, formatMoney, formatQty, parseQty, qtyInput } from '@/lib/format';
import { useIdempotencyKey } from '@/lib/queries';

interface DraftLine {
  variantId: string;
  label: string;
  sku: string;
  stockUnit: string;
  lotId: string | null;
  lotCode: string | null;
  quantity: string;
}

export default function TransferPage() {
  const { id } = useParams<{ id: string }>();
  const auth = useAuth();
  const qc = useQueryClient();
  const tenantId = auth.tenant?.tenant.id;
  const key = ['transfer', tenantId, id];
  const doc = useQuery({ queryKey: key, queryFn: () => api<Transfer>(`/inventory/transfers/${id}`) });
  const canTransfer = auth.can('inventory.transfer');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [idemKey, renewKey] = useIdempotencyKey();

  const apply = (t: Transfer, message: string) => {
    qc.setQueryData(key, t);
    void qc.invalidateQueries({ queryKey: ['transfers', tenantId] });
    void qc.invalidateQueries({ queryKey: ['stock', tenantId] });
    void qc.invalidateQueries({ queryKey: ['product-stock', tenantId] });
    renewKey();
    setError(null);
    setNotice(message);
  };
  const action = useMutation({
    mutationFn: (step: { path: 'dispatch' | 'cancel' | 'receive'; body?: unknown }) =>
      api<Transfer>(`/inventory/transfers/${id}/${step.path}`, {
        method: 'POST',
        body: step.body,
        idempotencyKey: idemKey,
      }),
    onSuccess: (t, step) =>
      apply(
        t,
        step.path === 'dispatch'
          ? 'Dispatched: the stock is in transit.'
          : step.path === 'receive'
            ? 'Received into stock.'
            : 'Cancelled.',
      ),
    onError: (e) => {
      setNotice(null);
      setError(failureMessage(e));
    },
  });

  if (doc.isLoading) return <Loading />;
  if (doc.isError || !doc.data) return <Alert>{errorMessage(doc.error)}</Alert>;
  const t = doc.data;

  return (
    <>
      <BackLink href="/inventory/transfers">Transfers</BackLink>
      <PageHeader
        title={`Transfer ${t.number}`}
        description={`${t.fromWarehouseCode} → ${t.toWarehouseCode}`}
        actions={
          <div className="flex items-center gap-2">
            <StatusBadge status={t.status} />
            {canTransfer && t.status === 'draft' && (
              <>
                <Button
                  busy={action.isPending && action.variables?.path === 'dispatch'}
                  onClick={() => action.mutate({ path: 'dispatch' })}
                >
                  Dispatch
                </Button>
                <Button
                  variant="danger"
                  busy={action.isPending && action.variables?.path === 'cancel'}
                  onClick={() => {
                    if (confirm('Cancel this draft transfer?')) action.mutate({ path: 'cancel' });
                  }}
                >
                  Cancel transfer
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
              ['Created', formatDateTime(t.createdAt)],
              ['Dispatched', formatDateTime(t.dispatchedAt)],
              ['Received', formatDateTime(t.receivedAt)],
              ['Value sent', formatMoney(t.value, t.currency)],
            ]}
          />
          {t.note && <p className="mt-4 whitespace-pre-line text-sm text-ink-muted">{t.note}</p>}
        </Card>
        {t.status === 'draft' && canTransfer ? (
          <DraftEditor
            transfer={t}
            onSaved={(x) => apply(x, 'Saved.')}
            onError={(e) => setError(failureMessage(e))}
          />
        ) : t.status === 'in_transit' && canTransfer ? (
          <ReceiveForm
            transfer={t}
            busy={action.isPending && action.variables?.path === 'receive'}
            onReceive={(body) => action.mutate({ path: 'receive', body })}
            onError={(m) => setError(m)}
          />
        ) : (
          <Card title="Lines">
            <Table head={['Product', 'Lot', 'Sent', 'Received', 'Value']}>
              {t.lines.map((l) => {
                const short = l.receivedQuantity !== null && l.receivedQuantity < l.quantity;
                return (
                  <tr key={l.id}>
                    <Td>
                      <div className="font-medium">{variantLabel(l)}</div>
                      <div className="font-mono text-xs text-ink-muted">{l.sku}</div>
                    </Td>
                    <Td className="text-xs">
                      {l.lotCode ? `${l.lotCode} · exp. ${formatDate(l.expiryDate)}` : '—'}
                    </Td>
                    <Td>{formatQty(l.quantity, l.stockUnit)}</Td>
                    <Td className={short ? 'text-danger' : undefined}>
                      {formatQty(l.receivedQuantity)}
                      {short && (
                        <span className="block text-xs">
                          short {formatQty(l.quantity - (l.receivedQuantity ?? 0))}
                        </span>
                      )}
                    </Td>
                    <Td className="whitespace-nowrap">{formatMoney(l.value, t.currency)}</Td>
                  </tr>
                );
              })}
            </Table>
          </Card>
        )}
      </div>
    </>
  );
}

function DraftEditor({
  transfer: t,
  onSaved,
  onError,
}: {
  transfer: Transfer;
  onSaved: (t: Transfer) => void;
  onError: (e: unknown) => void;
}) {
  const initial = (): DraftLine[] =>
    t.lines.map((l) => ({
      variantId: l.variantId,
      label: variantLabel(l),
      sku: l.sku,
      stockUnit: l.stockUnit,
      lotId: l.lotId,
      lotCode: l.lotCode,
      quantity: qtyInput(l.quantity),
    }));
  const [lines, setLines] = useState(initial);
  const [note, setNote] = useState(t.note ?? '');
  useEffect(() => {
    setLines(initial());
    setNote(t.note ?? '');
  }, [t]);

  const save = useMutation({
    mutationFn: () => {
      if (lines.length === 0) throw new Error('A transfer needs at least one line.');
      const body = lines.map((l, i) => {
        const qty = parseQty(l.quantity);
        if (qty === null || qty <= 0)
          throw new Error(`Line ${i + 1} (${l.label}): enter a quantity above zero.`);
        return { variantId: l.variantId, quantity: qty, lotId: l.lotId };
      });
      return api<Transfer>(`/inventory/transfers/${t.id}`, {
        method: 'PATCH',
        body: { note: note.trim() || null, lines: body },
      });
    },
    onSuccess: onSaved,
    onError,
  });

  return (
    <Card title="Lines" description="A draft can still be changed. Stock moves when you dispatch it.">
      <div className="space-y-4">
        <Table head={['Product', 'Lot', 'Quantity', 'Remove']}>
          {lines.map((l, i) => (
            <tr key={`${l.variantId}:${l.lotId ?? ''}:${i}`}>
              <Td>
                <div className="font-medium">{l.label}</div>
                <div className="font-mono text-xs text-ink-muted">{l.sku}</div>
              </Td>
              <Td className="text-xs">{l.lotCode ?? (l.lotId ? 'chosen lot' : 'earliest expiry first')}</Td>
              <Td>
                <Input
                  aria-label={`Quantity of ${l.sku}`}
                  value={l.quantity}
                  onChange={(e) =>
                    setLines(lines.map((x, j) => (j === i ? { ...x, quantity: e.target.value } : x)))
                  }
                  inputMode="decimal"
                  placeholder={l.stockUnit}
                  className="w-28"
                />
              </Td>
              <Td>
                <Button
                  type="button"
                  variant="ghost"
                  aria-label={`Remove ${l.sku}`}
                  onClick={() => setLines(lines.filter((_, j) => j !== i))}
                >
                  <Trash2 className="size-4" aria-hidden />
                </Button>
              </Td>
            </tr>
          ))}
        </Table>
        <VariantPicker
          label="Add a product to the transfer"
          excludeIds={lines.map((l) => l.variantId)}
          onPick={(v) =>
            setLines([
              ...lines,
              {
                variantId: v.variantId,
                label: variantLabel(v),
                sku: v.sku,
                stockUnit: v.stockUnit,
                lotId: null,
                lotCode: null,
                quantity: '',
              },
            ])
          }
        />
        <Field label="Note">
          <Textarea value={note} onChange={(e) => setNote(e.target.value)} maxLength={1000} rows={2} />
        </Field>
        <Button variant="secondary" busy={save.isPending} onClick={() => save.mutate()}>
          Save changes
        </Button>
      </div>
    </Card>
  );
}

function ReceiveForm({
  transfer: t,
  busy,
  onReceive,
  onError,
}: {
  transfer: Transfer;
  busy: boolean;
  onReceive: (body: { lines: { lineId: string; receivedQuantity: number }[]; note?: string | null }) => void;
  onError: (message: string) => void;
}) {
  const [received, setReceived] = useState<Record<string, string>>(() =>
    Object.fromEntries(t.lines.map((l) => [l.id, qtyInput(l.quantity)])),
  );
  const [note, setNote] = useState('');

  return (
    <Card
      title="Receive"
      description={`Enter what arrived at ${t.toWarehouseCode}. Anything less than sent is recorded as a shortage.`}
    >
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          const lines: { lineId: string; receivedQuantity: number }[] = [];
          for (const l of t.lines) {
            const qty = parseQty(received[l.id] ?? '');
            if (qty === null) return onError(`${l.sku}: enter the quantity received (0 or more).`);
            if (qty > l.quantity) return onError(`${l.sku}: cannot receive more than was sent.`);
            lines.push({ lineId: l.id, receivedQuantity: qty });
          }
          onReceive({ lines, note: note.trim() || undefined });
        }}
      >
        <Table head={['Product', 'Lot', 'Sent', 'Received']}>
          {t.lines.map((l) => (
            <tr key={l.id}>
              <Td>
                <div className="font-medium">{variantLabel(l)}</div>
                <div className="font-mono text-xs text-ink-muted">{l.sku}</div>
              </Td>
              <Td className="text-xs">
                {l.lotCode ? `${l.lotCode} · exp. ${formatDate(l.expiryDate)}` : '—'}
              </Td>
              <Td>{formatQty(l.quantity, l.stockUnit)}</Td>
              <Td>
                <Input
                  aria-label={`Received quantity of ${l.sku}`}
                  value={received[l.id] ?? ''}
                  onChange={(e) => setReceived({ ...received, [l.id]: e.target.value })}
                  inputMode="decimal"
                  className="w-28"
                />
              </Td>
            </tr>
          ))}
        </Table>
        <Field label="Note">
          <Textarea value={note} onChange={(e) => setNote(e.target.value)} maxLength={1000} rows={2} />
        </Field>
        <Button type="submit" busy={busy}>
          Receive transfer
        </Button>
      </form>
    </Card>
  );
}
