'use client';

import type { ProposalView } from '@abos/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useState } from 'react';
import { useSupplierPrices } from '@/components/po-lines-editor';
import {
  Alert,
  BackLink,
  Badge,
  Button,
  Card,
  Facts,
  Field,
  Loading,
  PageHeader,
  Table,
  Td,
  Textarea,
} from '@/components/ui';
import { PROPOSAL_STATUS, resultHref } from '@/lib/ai';
import { api, errorMessage, failureMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { formatDate, formatDateTime, formatMoney, formatQty } from '@/lib/format';
import { useSuppliers, useWarehouses } from '@/lib/queries';

export default function ProposalPage() {
  const { id } = useParams<{ id: string }>();
  const tenantId = useAuth().tenant?.tenant.id;
  const qc = useQueryClient();
  const p = useQuery({
    queryKey: ['ai-proposal', tenantId, id],
    queryFn: () => api<ProposalView>(`/ai/proposals/${id}`),
  });
  const [note, setNote] = useState('');
  const [reason, setReason] = useState('');
  const [rejecting, setRejecting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const done = (v: ProposalView) => {
    setError(null);
    qc.setQueryData(['ai-proposal', tenantId, id], v);
    void qc.invalidateQueries({ queryKey: ['ai-proposals'] });
  };
  const confirm = useMutation({
    mutationFn: () =>
      api<ProposalView>(`/ai/proposals/${id}/confirm`, {
        method: 'POST',
        body: { note: note.trim() || null },
      }),
    onSuccess: done,
    onError: (e) => setError(failureMessage(e)),
  });
  const reject = useMutation({
    mutationFn: () =>
      api<ProposalView>(`/ai/proposals/${id}/reject`, { method: 'POST', body: { reason: reason.trim() } }),
    onSuccess: done,
    onError: (e) => setError(failureMessage(e)),
  });

  if (p.isLoading) return <Loading />;
  if (p.isError || !p.data) return <Alert>{errorMessage(p.error)}</Alert>;
  const v = p.data;
  const href = resultHref(v);

  return (
    <>
      <BackLink href="/ai/proposals">AI proposals</BackLink>
      <PageHeader
        title={`${v.number} · ${v.summary}`}
        description={v.kindName}
        actions={<Badge tone={PROPOSAL_STATUS[v.status].tone}>{PROPOSAL_STATUS[v.status].label}</Badge>}
      />
      <div className="space-y-6">
        {error && <Alert>{error}</Alert>}
        {v.status === 'confirmed' && href && (
          <Alert kind="success">
            Confirmed.{' '}
            <Link href={href} className="font-medium underline">
              Open what it created
            </Link>
            ; a draft can still be edited there before it goes out.
          </Alert>
        )}
        <Card title="Why AI proposed this">
          <p className="text-sm">{v.rationale ?? 'No reason was given.'}</p>
          <div className="mt-4">
            <Facts
              items={[
                [
                  'Created',
                  `${formatDateTime(v.createdAt)}${v.createdByName ? ` for ${v.createdByName}` : ''}`,
                ],
                ['Expires', v.status === 'pending' ? formatDateTime(v.expiresAt) : '—'],
                [
                  'Decided',
                  v.decidedAt
                    ? `${formatDateTime(v.decidedAt)}${v.decidedByName ? ` by ${v.decidedByName}` : ''}`
                    : '—',
                ],
                ['Note', v.decisionNote ?? '—'],
              ]}
            />
          </div>
        </Card>

        {v.kind === 'purchase_order.draft' && <PurchaseOrderDraft payload={v.payload} />}

        {v.status === 'pending' && (
          <Card title="Decide">
            {v.canConfirm ? (
              <div className="space-y-4">
                <Field label="Note (optional)">
                  <Textarea value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} />
                </Field>
                <p className="text-sm text-ink-muted">
                  Confirming creates a draft purchase order with your permission. You can change it before
                  sending it to the supplier.
                </p>
              </div>
            ) : (
              <p className="text-sm text-ink-muted">
                Your role cannot confirm this kind of proposal. You can reject it, or ask someone who manages
                purchasing.
              </p>
            )}
            {rejecting && (
              <div className="mt-4">
                <Field label="Why reject it?">
                  <Textarea value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} />
                </Field>
              </div>
            )}
            <div className="mt-4 flex flex-wrap gap-2">
              {v.canConfirm && !rejecting && (
                <Button busy={confirm.isPending} onClick={() => confirm.mutate()}>
                  Confirm
                </Button>
              )}
              {rejecting ? (
                <>
                  <Button
                    variant="danger"
                    busy={reject.isPending}
                    disabled={reason.trim() === ''}
                    onClick={() => reject.mutate()}
                  >
                    Reject
                  </Button>
                  <Button variant="ghost" onClick={() => setRejecting(false)}>
                    Cancel
                  </Button>
                </>
              ) : (
                <Button variant="secondary" onClick={() => setRejecting(true)}>
                  Reject…
                </Button>
              )}
            </div>
          </Card>
        )}
      </div>
    </>
  );
}

interface DraftPayload {
  supplierId?: string;
  warehouseId?: string;
  expectedDate?: string | null;
  note?: string | null;
  lines?: { variantId?: string | null; listingId?: string | null; quantity?: number; unitCost?: number }[];
}

/** A readable view of a proposed purchase order. */
function PurchaseOrderDraft({ payload }: { payload: Record<string, unknown> }) {
  const auth = useAuth();
  const currency = auth.tenant?.tenant.baseCurrency ?? 'PHP';
  const d = payload as DraftPayload;
  const suppliers = useSuppliers();
  const warehouses = useWarehouses();
  const prices = useSupplierPrices(auth.can('procurement.read') ? (d.supplierId ?? '') : '');
  const supplier = suppliers.data?.items.find((s) => s.id === d.supplierId);
  const warehouse = warehouses.data?.items.find((w) => w.id === d.warehouseId);
  const variant = (id: string) => prices.data?.items.find((x) => x.variantId === id);

  return (
    <Card title="Proposed purchase order">
      <Facts
        items={[
          ['Supplier', supplier?.name ?? 'A supplier you cannot see'],
          ['Deliver to', warehouse ? `${warehouse.code} · ${warehouse.name}` : 'A warehouse you cannot see'],
          ['Expected', d.expectedDate ? formatDate(d.expectedDate) : '—'],
          ['Note', d.note ?? '—'],
        ]}
      />
      <div className="mt-4">
        <Table head={['Item', 'Quantity', 'Unit cost']}>
          {(d.lines ?? []).map((l, i) => {
            const vp = l.variantId ? variant(l.variantId) : undefined;
            return (
              <tr key={i}>
                <Td>
                  {vp
                    ? `${vp.productName}${vp.variantName ? ` · ${vp.variantName}` : ''} (${vp.sku})`
                    : l.listingId
                      ? 'Livestock listing'
                      : 'Product not in this supplier’s catalog'}
                </Td>
                <Td>{formatQty(l.quantity ?? null)}</Td>
                <Td>{l.unitCost !== undefined ? formatMoney(l.unitCost, currency) : 'Supplier price'}</Td>
              </tr>
            );
          })}
        </Table>
      </div>
    </Card>
  );
}
