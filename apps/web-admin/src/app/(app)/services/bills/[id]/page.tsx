'use client';

import type { ServiceBill } from '@abos/contracts';
import { BILL_LINES_MAX } from '@abos/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useState } from 'react';
import { ReasonAction } from '@/components/reason-action';
import {
  type LineDraft,
  linesFromServer,
  linesToInput,
  ServiceLinesEditor,
  ServiceLinesTable,
} from '@/components/service-lines';
import { ServiceStatus } from '@/components/services-common';
import { Alert, BackLink, Button, Card, Facts, Loading, PageHeader } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { formatDateTime } from '@/lib/format';
import { useServicesAccess } from '@/lib/services';

export default function ServiceBillPage() {
  const { id } = useParams<{ id: string }>();
  const access = useServicesAccess();
  const auth = useAuth();
  const qc = useQueryClient();
  const key = ['service-bills', auth.tenant?.tenant.id, id];
  const bill = useQuery({
    queryKey: key,
    queryFn: () => api<ServiceBill>(`/service-bills/${id}`),
    enabled: access.bills,
  });
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const saved = (b: ServiceBill) => {
    setError(null);
    qc.setQueryData(key, b);
    void qc.invalidateQueries({ queryKey: ['service-bills'] });
  };
  const cancel = useMutation({
    mutationFn: (reason: string) =>
      api<ServiceBill>(`/service-bills/${id}/cancel`, { method: 'POST', body: { reason } }),
    onSuccess: saved,
    onError: (e) => setError(errorMessage(e)),
  });

  if (!access.bills) return <Alert>Your role does not include service bills.</Alert>;
  if (bill.isLoading) return <Loading />;
  if (bill.isError) return <Alert>{errorMessage(bill.error)}</Alert>;
  const b = bill.data!;
  const open = b.status === 'open';

  return (
    <>
      <BackLink href="/services/bills">Service bills</BackLink>
      <PageHeader
        title={`Service bill ${b.number}`}
        description={`For ${b.customer.name}`}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <ServiceStatus of="bill" status={b.status} />
            {access.manage && open && !editing && (
              <Button variant="secondary" onClick={() => setEditing(true)}>
                Change lines
              </Button>
            )}
            {access.manage && open && (
              <ReasonAction
                label="Cancel bill"
                confirmLabel="Cancel the bill"
                busy={cancel.isPending}
                onConfirm={(r) => cancel.mutate(r)}
              />
            )}
          </div>
        }
      />
      {error && (
        <div className="mb-4">
          <Alert>{error}</Alert>
        </div>
      )}
      <div className="space-y-6">
        <Card>
          <Facts
            items={[
              [
                'Customer',
                <>
                  {b.customer.name}{' '}
                  <span className="font-mono text-xs text-ink-muted">{b.customer.code}</span>
                </>,
              ],
              ['Branch', b.branch.name],
              [
                'For',
                b.job && access.read ? (
                  <Link href={`/services/jobs/${b.job.id}`} className="text-brand-700 hover:underline">
                    Job {b.job.number}
                  </Link>
                ) : b.job ? (
                  `Job ${b.job.number}`
                ) : b.contract && access.read ? (
                  <Link
                    href={`/services/contracts/${b.contract.id}`}
                    className="text-brand-700 hover:underline"
                  >
                    Contract {b.contract.number}
                    {b.contract.period ? ` · ${b.contract.period.slice(0, 7)}` : ''}
                  </Link>
                ) : b.contract ? (
                  `Contract ${b.contract.number}`
                ) : (
                  '—'
                ),
              ],
              ['Created', formatDateTime(b.createdAt)],
              [
                'Charged on',
                b.sale ? (
                  auth.can('pos.read') || auth.can('pos.sell') ? (
                    <Link href={`/pos/sales/${b.sale.id}`} className="text-brand-700 hover:underline">
                      Invoice {b.sale.invoiceNumber}
                    </Link>
                  ) : (
                    `Invoice ${b.sale.invoiceNumber}`
                  )
                ) : (
                  '—'
                ),
              ],
              ['Cancelled because', b.cancelledReason ?? '—'],
            ]}
          />
          {open && (
            <p className="mt-4 text-sm text-ink-muted">
              This bill waits at the till of {b.branch.name}: the cashier loads it into a sale and takes the
              payment.
            </p>
          )}
        </Card>
        {editing ? (
          <EditLines
            bill={b}
            onSaved={(n) => {
              saved(n);
              setEditing(false);
            }}
            onCancel={() => setEditing(false)}
          />
        ) : (
          <Card title="Lines">
            <ServiceLinesTable lines={b.lines} total={b.total} currency={b.currency} />
          </Card>
        )}
      </div>
    </>
  );
}

function EditLines({
  bill,
  onSaved,
  onCancel,
}: {
  bill: ServiceBill;
  onSaved: (b: ServiceBill) => void;
  onCancel: () => void;
}) {
  const [lines, setLines] = useState<LineDraft[]>(() => linesFromServer(bill.lines));
  const [error, setError] = useState<string | null>(null);
  const save = useMutation({
    mutationFn: () => {
      if (lines.length === 0) throw new Error('Keep at least one line, or cancel the bill.');
      const built = linesToInput(lines);
      if (built.error) throw new Error(built.error);
      return api<ServiceBill>(`/service-bills/${bill.id}`, { method: 'PATCH', body: { lines: built.lines } });
    },
    onSuccess: onSaved,
    onError: (e) => setError(errorMessage(e)),
  });
  return (
    <Card
      title="Change lines"
      description="Prices include VAT. Leave a price blank for the branch's catalog price. A till that already holds this bill must load it again."
    >
      <div className="space-y-4">
        <ServiceLinesEditor lines={lines} onChange={setLines} currency={bill.currency} max={BILL_LINES_MAX} />
        {error && <Alert>{error}</Alert>}
        <div className="flex gap-2">
          <Button busy={save.isPending} onClick={() => save.mutate()}>
            Save lines
          </Button>
          <Button variant="ghost" onClick={onCancel}>
            Cancel
          </Button>
        </div>
      </div>
    </Card>
  );
}
