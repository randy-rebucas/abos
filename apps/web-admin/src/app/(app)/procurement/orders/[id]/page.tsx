'use client';

import type { GoodsReceipt, GoodsReceiptSummary, PurchaseOrder, ShipmentSummary } from '@abos/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useState } from 'react';
import { type PoLine, PoLinesEditor, poLinesBody } from '@/components/po-lines-editor';
import { ReasonAction } from '@/components/reason-action';
import { StatusBadge } from '@/components/status-badge';
import {
  Alert,
  BackLink,
  Badge,
  Button,
  Card,
  EmptyState,
  Facts,
  Field,
  Input,
  Loading,
  PageHeader,
  Select,
  Table,
  Td,
  Textarea,
} from '@/components/ui';
import { variantLabel } from '@/components/variant-picker';
import { api, errorMessage, failureMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { formatDate, formatDateTime, formatMoney, formatQty, moneyInput, qtyInput } from '@/lib/format';
import { useIdempotencyKey, useSuppliers, useWarehouses } from '@/lib/queries';

const RECEIVABLE = ['approved', 'ordered', 'partially_received'];

type Step = { path: 'approve' | 'order' } | { path: 'close' | 'cancel'; reason: string };

export default function PurchaseOrderPage() {
  const { id } = useParams<{ id: string }>();
  const auth = useAuth();
  const router = useRouter();
  const qc = useQueryClient();
  const tenantId = auth.tenant?.tenant.id;
  const key = ['purchase-order', tenantId, id];
  const doc = useQuery({ queryKey: key, queryFn: () => api<PurchaseOrder>(`/purchase-orders/${id}`) });
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [idemKey, renewKey] = useIdempotencyKey();

  const apply = (po: PurchaseOrder, message: string) => {
    qc.setQueryData(key, po);
    void qc.invalidateQueries({ queryKey: ['purchase-orders', tenantId] });
    setError(null);
    setNotice(message);
  };
  const fail = (e: unknown) => {
    setNotice(null);
    setError(failureMessage(e));
  };
  const step = useMutation({
    mutationFn: (s: Step) =>
      api<PurchaseOrder>(`/purchase-orders/${id}/${s.path}`, {
        method: 'POST',
        body: 'reason' in s ? { reason: s.reason } : undefined,
      }),
    onSuccess: (po, s) =>
      apply(
        po,
        {
          approve: 'Approved.',
          order: 'Marked as sent to the supplier.',
          close: 'Closed: nothing more is expected on this order.',
          cancel: 'Cancelled.',
        }[s.path],
      ),
    onError: fail,
  });
  const receive = useMutation({
    mutationFn: () =>
      api<GoodsReceipt>('/goods-receipts', {
        method: 'POST',
        body: { purchaseOrderId: id },
        idempotencyKey: idemKey,
      }),
    onSuccess: (r) => {
      renewKey();
      router.push(`/procurement/receipts/${r.id}`);
    },
    onError: fail,
  });

  if (doc.isLoading) return <Loading />;
  if (doc.isError || !doc.data) return <Alert>{errorMessage(doc.error)}</Alert>;
  const po = doc.data;
  const canManage = auth.can('procurement.manage');
  const busy = (p: Step['path']) => step.isPending && step.variables?.path === p;

  return (
    <>
      <BackLink href="/procurement">Purchase orders</BackLink>
      <PageHeader
        title={`Purchase order ${po.number}`}
        description={`${po.supplierName} → ${po.warehouseCode}`}
        actions={
          <div className="flex flex-wrap items-center justify-end gap-2">
            <StatusBadge status={po.status} />
            {po.status === 'draft' && auth.can('procurement.approve') && (
              <Button busy={busy('approve')} onClick={() => step.mutate({ path: 'approve' })}>
                Approve
              </Button>
            )}
            {po.status === 'approved' && canManage && (
              <Button busy={busy('order')} onClick={() => step.mutate({ path: 'order' })}>
                Mark as ordered
              </Button>
            )}
            {RECEIVABLE.includes(po.status) && auth.can('procurement.receive') && (
              <Button busy={receive.isPending} onClick={() => receive.mutate()}>
                Receive goods
              </Button>
            )}
            {['ordered', 'partially_received'].includes(po.status) && canManage && (
              <ReasonAction
                label="Close short"
                confirmLabel="Close order"
                placeholder="Why nothing more is expected"
                busy={busy('close')}
                onConfirm={(reason) => step.mutate({ path: 'close', reason })}
              />
            )}
            {['draft', 'approved', 'ordered'].includes(po.status) && canManage && (
              <ReasonAction
                label="Cancel order"
                confirmLabel="Cancel order"
                busy={busy('cancel')}
                onConfirm={(reason) => step.mutate({ path: 'cancel', reason })}
              />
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
              [
                'Supplier',
                <Link key="s" href={`/suppliers/${po.supplierId}`} className="text-brand-700 hover:underline">
                  {po.supplierName}
                </Link>,
              ],
              ['Expected', formatDate(po.expectedDate)],
              ['Total', formatMoney(po.total, po.currency)],
              ['Created', formatDateTime(po.createdAt)],
              ['Approved', formatDateTime(po.approvedAt)],
              ['Ordered', formatDateTime(po.orderedAt)],
              ['Closed', formatDateTime(po.closedAt)],
            ]}
          />
          {po.note && <p className="mt-4 whitespace-pre-line text-sm text-ink-muted">{po.note}</p>}
        </Card>
        {po.status === 'draft' && canManage ? (
          <DraftEditor po={po} onSaved={(x) => apply(x, 'Saved.')} onError={fail} />
        ) : (
          <Card title="Lines">
            <Table head={['Product', 'Ordered', 'Received', 'Rejected', 'Outstanding', 'Unit cost', 'Total']}>
              {po.lines.map((l) => {
                const outstanding = Math.max(0, l.quantity - l.receivedQuantity);
                return (
                  <tr key={l.id}>
                    <Td>
                      <div className="font-medium">
                        {variantLabel(l)} {l.listingId && <Badge tone="brand">livestock</Badge>}
                      </div>
                      <div className="font-mono text-xs text-ink-muted">
                        {l.sku}
                        {l.supplierSku && ` · supplier ${l.supplierSku}`}
                      </div>
                    </Td>
                    <Td>{formatQty(l.quantity, l.stockUnit)}</Td>
                    <Td>{formatQty(l.receivedQuantity)}</Td>
                    <Td className={l.rejectedQuantity > 0 ? 'text-danger' : undefined}>
                      {formatQty(l.rejectedQuantity)}
                    </Td>
                    <Td>{formatQty(Math.round(outstanding * 1000) / 1000)}</Td>
                    <Td className="whitespace-nowrap">{formatMoney(l.unitCost, po.currency)}</Td>
                    <Td className="whitespace-nowrap">{formatMoney(l.lineTotal, po.currency)}</Td>
                  </tr>
                );
              })}
            </Table>
          </Card>
        )}
        {po.status !== 'draft' && <RelatedDocuments poId={po.id} />}
      </div>
    </>
  );
}

function DraftEditor({
  po,
  onSaved,
  onError,
}: {
  po: PurchaseOrder;
  onSaved: (po: PurchaseOrder) => void;
  onError: (e: unknown) => void;
}) {
  const suppliers = useSuppliers();
  const warehouses = useWarehouses();
  const [supplierId, setSupplierId] = useState(po.supplierId);
  const [warehouseId, setWarehouseId] = useState(po.warehouseId);
  const [expectedDate, setExpectedDate] = useState(po.expectedDate ?? '');
  const [note, setNote] = useState(po.note ?? '');
  const [lines, setLines] = useState<PoLine[]>(() =>
    po.lines.map((l) => ({
      key: l.id,
      variantId: l.variantId,
      listingId: l.listingId,
      label: variantLabel(l),
      sku: l.sku,
      stockUnit: l.stockUnit,
      quantity: qtyInput(l.quantity),
      unitCost: moneyInput(l.unitCost),
    })),
  );
  const save = useMutation({
    mutationFn: () =>
      api<PurchaseOrder>(`/purchase-orders/${po.id}`, {
        method: 'PATCH',
        body: {
          supplierId,
          warehouseId,
          expectedDate: expectedDate || null,
          note: note.trim() || null,
          lines: poLinesBody(lines),
        },
      }),
    onSuccess: onSaved,
    onError,
  });
  const supplierList = suppliers.data?.items ?? [];

  return (
    <Card title="Draft" description="Change anything until the order is approved.">
      <form
        className="space-y-6"
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate();
        }}
      >
        <div className="grid gap-4 sm:grid-cols-3">
          <Field label="Supplier">
            <Select value={supplierId} onChange={(e) => setSupplierId(e.target.value)}>
              {!supplierList.some((s) => s.id === po.supplierId) && (
                <option value={po.supplierId}>{po.supplierName}</option>
              )}
              {supplierList.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Deliver to">
            <Select value={warehouseId} onChange={(e) => setWarehouseId(e.target.value)}>
              {warehouses.data?.items.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.code} · {w.name}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Expected delivery">
            <Input type="date" value={expectedDate} onChange={(e) => setExpectedDate(e.target.value)} />
          </Field>
          <div className="sm:col-span-3">
            <Field label="Note">
              <Textarea value={note} onChange={(e) => setNote(e.target.value)} maxLength={1000} rows={2} />
            </Field>
          </div>
        </div>
        <PoLinesEditor lines={lines} onChange={setLines} supplierId={supplierId} />
        <Button type="submit" variant="secondary" busy={save.isPending}>
          Save changes
        </Button>
      </form>
    </Card>
  );
}

function RelatedDocuments({ poId }: { poId: string }) {
  const tenantId = useAuth().tenant?.tenant.id;
  const receipts = useQuery({
    queryKey: ['goods-receipts', tenantId, 'po', poId],
    queryFn: () =>
      api<{ items: GoodsReceiptSummary[] }>('/goods-receipts', {
        query: { purchaseOrderId: poId, limit: 100 },
      }),
  });
  const shipments = useQuery({
    queryKey: ['shipments', tenantId, 'po', poId],
    queryFn: () =>
      api<{ items: ShipmentSummary[] }>('/shipments', { query: { purchaseOrderId: poId, limit: 100 } }),
  });
  return (
    <div className="grid gap-6 lg:grid-cols-2">
      <Card title="Goods receipts">
        {receipts.isError ? (
          <Alert>{errorMessage(receipts.error)}</Alert>
        ) : !receipts.data ? (
          <Loading />
        ) : receipts.data.items.length === 0 ? (
          <EmptyState title="Nothing received yet" />
        ) : (
          <Table head={['Number', 'Date', 'Total', 'Status']}>
            {receipts.data.items.map((r) => (
              <tr key={r.id}>
                <Td>
                  <Link
                    href={`/procurement/receipts/${r.id}`}
                    className="font-mono text-xs text-brand-700 hover:underline"
                  >
                    {r.number}
                  </Link>
                </Td>
                <Td className="text-xs">{formatDate(r.postedAt ?? r.createdAt)}</Td>
                <Td className="whitespace-nowrap">{formatMoney(r.total, r.currency)}</Td>
                <Td>
                  <StatusBadge status={r.status} />
                </Td>
              </tr>
            ))}
          </Table>
        )}
      </Card>
      <Card title="Shipments">
        {shipments.isError ? (
          <Alert>{errorMessage(shipments.error)}</Alert>
        ) : !shipments.data ? (
          <Loading />
        ) : shipments.data.items.length === 0 ? (
          <EmptyState title="No shipments recorded" />
        ) : (
          <Table head={['Number', 'Reference', 'Expected', 'Status']}>
            {shipments.data.items.map((s) => (
              <tr key={s.id}>
                <Td>
                  <Link
                    href={`/procurement/shipments/${s.id}`}
                    className="font-mono text-xs text-brand-700 hover:underline"
                  >
                    {s.number}
                  </Link>
                </Td>
                <Td className="text-xs">{s.reference ?? '—'}</Td>
                <Td className="text-xs">{formatDate(s.expectedArrival)}</Td>
                <Td>
                  <StatusBadge status={s.status} />
                </Td>
              </tr>
            ))}
          </Table>
        )}
      </Card>
    </div>
  );
}
