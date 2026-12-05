'use client';

import {
  SHIPMENT_DOCUMENT_KINDS,
  SHIPMENT_DOCUMENT_MAX_BYTES,
  SHIPMENT_DOCUMENT_TYPES,
  type Shipment,
} from '@abos/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { FileText, Trash2, Upload } from 'lucide-react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { type FormEvent, useState } from 'react';
import { StatusBadge } from '@/components/status-badge';
import {
  Alert,
  BackLink,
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
import { api, errorMessage, failureMessage, upload } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { formatDate, formatDateTime, humanize } from '@/lib/format';

type DocumentKind = (typeof SHIPMENT_DOCUMENT_KINDS)[number];

function fileSize(bytes: number) {
  return bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.ceil(bytes / 1024)} KB`;
}

export default function ShipmentPage() {
  const { id } = useParams<{ id: string }>();
  const auth = useAuth();
  const qc = useQueryClient();
  const tenantId = auth.tenant?.tenant.id;
  const key = ['shipment', tenantId, id];
  const doc = useQuery({ queryKey: key, queryFn: () => api<Shipment>(`/shipments/${id}`) });
  const canEdit = auth.can('procurement.manage') || auth.can('procurement.receive');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [kind, setKind] = useState<DocumentKind>('supplier_invoice');

  const apply = (s: Shipment, message: string) => {
    qc.setQueryData(key, s);
    void qc.invalidateQueries({ queryKey: ['shipments', tenantId] });
    setError(null);
    setNotice(message);
  };
  const fail = (e: unknown) => {
    setNotice(null);
    setError(failureMessage(e));
  };
  const update = useMutation({
    mutationFn: (body: Record<string, unknown>) =>
      api<Shipment>(`/shipments/${id}`, { method: 'PATCH', body }),
    onSuccess: (s, body) =>
      apply(
        s,
        body.status === 'arrived'
          ? 'Marked as arrived.'
          : body.status === 'cancelled'
            ? 'Cancelled.'
            : 'Saved.',
      ),
    onError: fail,
  });
  const addDocument = useMutation({
    mutationFn: (file: File) => {
      if (!(SHIPMENT_DOCUMENT_TYPES as readonly string[]).includes(file.type))
        throw new Error('Choose a PDF, JPEG or PNG file.');
      if (file.size > SHIPMENT_DOCUMENT_MAX_BYTES) throw new Error('Documents can be at most 10 MB.');
      return upload<Shipment>(`/shipments/${id}/documents`, file, {
        query: { kind, fileName: file.name.slice(0, 160) },
      });
    },
    onSuccess: (s) => apply(s, 'Document attached.'),
    onError: fail,
  });
  const removeDocument = useMutation({
    mutationFn: (documentId: string) =>
      api<Shipment>(`/shipments/${id}/documents/${documentId}`, { method: 'DELETE' }),
    onSuccess: (s) => apply(s, 'Document removed.'),
    onError: fail,
  });

  if (doc.isLoading) return <Loading />;
  if (doc.isError || !doc.data) return <Alert>{errorMessage(doc.error)}</Alert>;
  const s = doc.data;
  const editable = canEdit && s.status === 'expected';

  return (
    <>
      <BackLink href="/procurement/shipments">Shipments</BackLink>
      <PageHeader
        title={`Shipment ${s.number}`}
        description={s.supplierName}
        actions={
          <div className="flex items-center gap-2">
            <StatusBadge status={s.status} />
            {editable && (
              <>
                <Button busy={update.isPending} onClick={() => update.mutate({ status: 'arrived' })}>
                  Mark arrived
                </Button>
                <Button
                  variant="danger"
                  onClick={() => {
                    if (confirm('Cancel this shipment?')) update.mutate({ status: 'cancelled' });
                  }}
                >
                  Cancel shipment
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
              [
                'Supplier',
                <Link key="s" href={`/suppliers/${s.supplierId}`} className="text-brand-700 hover:underline">
                  {s.supplierName}
                </Link>,
              ],
              [
                'Purchase order',
                s.purchaseOrderId ? (
                  <Link
                    key="po"
                    href={`/procurement/orders/${s.purchaseOrderId}`}
                    className="font-mono text-brand-700 hover:underline"
                  >
                    {s.purchaseOrderNumber}
                  </Link>
                ) : (
                  'None'
                ),
              ],
              ['Expected', formatDate(s.expectedArrival)],
              ['Arrived', formatDateTime(s.arrivedAt)],
            ]}
          />
        </Card>
        {canEdit && s.status !== 'cancelled' ? (
          <DetailsForm
            key={s.id}
            shipment={s}
            busy={update.isPending}
            onSave={(body) => update.mutate(body)}
          />
        ) : (
          <Card title="Details">
            <Facts
              items={[
                ['Reference', s.reference ?? '—'],
                ['Carrier', s.carrier ?? '—'],
                ['Note', s.note ?? '—'],
              ]}
            />
          </Card>
        )}
        <Card
          title="Documents"
          description="Supplier invoices, packing lists, bills of lading, permits and certificates. PDF, JPEG or PNG, up to 10 MB."
        >
          <div className="space-y-4">
            {s.documents.length === 0 ? (
              <EmptyState title="No documents attached" />
            ) : (
              <Table head={['Document', 'Kind', 'Size', 'Added', 'Actions']}>
                {s.documents.map((d) => (
                  <tr key={d.id}>
                    <Td>
                      {/* Signed, short-lived links to private object storage. */}
                      <a
                        href={d.url}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1.5 text-brand-700 hover:underline"
                      >
                        <FileText className="size-4" aria-hidden /> {d.fileName}
                      </a>
                    </Td>
                    <Td>{humanize(d.kind)}</Td>
                    <Td className="text-xs">{fileSize(d.sizeBytes)}</Td>
                    <Td className="text-xs">{formatDateTime(d.createdAt)}</Td>
                    <Td>
                      {canEdit && (
                        <Button
                          variant="ghost"
                          aria-label={`Remove ${d.fileName}`}
                          onClick={() => {
                            if (confirm(`Remove ${d.fileName}?`)) removeDocument.mutate(d.id);
                          }}
                        >
                          <Trash2 className="size-4" aria-hidden />
                        </Button>
                      )}
                    </Td>
                  </tr>
                ))}
              </Table>
            )}
            {canEdit && (
              <div className="flex flex-wrap items-end gap-3">
                <Field label="Kind">
                  <Select
                    value={kind}
                    onChange={(e) => setKind(e.target.value as DocumentKind)}
                    className="w-52"
                  >
                    {SHIPMENT_DOCUMENT_KINDS.map((k) => (
                      <option key={k} value={k}>
                        {humanize(k)}
                      </option>
                    ))}
                  </Select>
                </Field>
                <label className="inline-flex cursor-pointer items-center gap-2 rounded-md border border-line bg-surface px-3.5 py-2 text-sm font-medium hover:bg-canvas">
                  <Upload className="size-4" aria-hidden />
                  {addDocument.isPending ? 'Uploading…' : 'Attach a file'}
                  <input
                    type="file"
                    accept={SHIPMENT_DOCUMENT_TYPES.join(',')}
                    className="sr-only"
                    disabled={addDocument.isPending}
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      e.target.value = '';
                      if (f) addDocument.mutate(f);
                    }}
                  />
                </label>
              </div>
            )}
          </div>
        </Card>
      </div>
    </>
  );
}

function DetailsForm({
  shipment: s,
  busy,
  onSave,
}: {
  shipment: Shipment;
  busy: boolean;
  onSave: (body: Record<string, unknown>) => void;
}) {
  const [form, setForm] = useState({
    reference: s.reference ?? '',
    carrier: s.carrier ?? '',
    expectedArrival: s.expectedArrival ?? '',
    note: s.note ?? '',
  });
  return (
    <Card title="Details">
      <form
        className="grid gap-4 sm:grid-cols-3"
        onSubmit={(e: FormEvent) => {
          e.preventDefault();
          onSave({
            reference: form.reference.trim() || null,
            carrier: form.carrier.trim() || null,
            expectedArrival: form.expectedArrival || null,
            note: form.note.trim() || null,
          });
        }}
      >
        <Field label="Reference">
          <Input
            value={form.reference}
            onChange={(e) => setForm({ ...form, reference: e.target.value })}
            maxLength={80}
          />
        </Field>
        <Field label="Carrier">
          <Input
            value={form.carrier}
            onChange={(e) => setForm({ ...form, carrier: e.target.value })}
            maxLength={80}
          />
        </Field>
        <Field label="Expected arrival">
          <Input
            type="date"
            value={form.expectedArrival}
            onChange={(e) => setForm({ ...form, expectedArrival: e.target.value })}
          />
        </Field>
        <div className="sm:col-span-3">
          <Field label="Note">
            <Textarea
              value={form.note}
              onChange={(e) => setForm({ ...form, note: e.target.value })}
              maxLength={1000}
              rows={2}
            />
          </Field>
        </div>
        <div>
          <Button type="submit" variant="secondary" busy={busy}>
            Save details
          </Button>
        </div>
      </form>
    </Card>
  );
}
