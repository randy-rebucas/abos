'use client';

import { MORTALITY_CAUSES, MORTALITY_POLICIES, type Mortality } from '@abos/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useState } from 'react';
import { ReasonAction } from '@/components/reason-action';
import { Alert, BackLink, Badge, Card, Facts, Loading, PageHeader } from '@/components/ui';
import { api, errorMessage, failureMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { formatDate, formatDateTime, formatMoney } from '@/lib/format';
import { useLivestockAccess } from '@/lib/livestock';
import { useIdempotencyKey } from '@/lib/queries';

export default function MortalityPage() {
  const { id } = useParams<{ id: string }>();
  const auth = useAuth();
  const access = useLivestockAccess();
  const tenantId = auth.tenant?.tenant.id;
  const qc = useQueryClient();
  const [error, setError] = useState<string | null>(null);
  const [key, renewKey] = useIdempotencyKey();
  const doc = useQuery({
    queryKey: ['livestock-mortality-record', tenantId, id],
    queryFn: () => api<Mortality>(`/livestock/mortality/${id}`),
  });

  const voidIt = useMutation({
    mutationFn: (reason: string) =>
      api<Mortality>(`/livestock/mortality/${id}/void`, {
        method: 'POST',
        idempotencyKey: key,
        body: { reason },
      }),
    onSuccess: (m) => {
      renewKey();
      setError(null);
      qc.setQueryData(['livestock-mortality-record', tenantId, id], m);
      void qc.invalidateQueries({ queryKey: ['livestock-mortality', tenantId] });
      void qc.invalidateQueries({ queryKey: ['livestock-batch', tenantId, m.batchId] });
      void qc.invalidateQueries({ queryKey: ['livestock-batches', tenantId] });
      void qc.invalidateQueries({ queryKey: ['livestock-listings', tenantId] });
    },
    onError: (e) => setError(failureMessage(e)),
  });

  if (doc.isLoading) return <Loading />;
  if (doc.isError || !doc.data) return <Alert>{errorMessage(doc.error)}</Alert>;
  const m = doc.data;

  return (
    <>
      <BackLink href="/livestock/mortality">Mortality</BackLink>
      <PageHeader
        title={`Mortality ${m.number}`}
        description={`${m.quantity} head${m.quantity === 1 ? '' : 's'} of ${m.listingName}`}
        actions={
          <div className="flex items-center gap-2">
            {m.voidedAt ? <Badge tone="danger">voided</Badge> : <Badge tone="success">recorded</Badge>}
            {access.adjust && !m.voidedAt && (
              <ReasonAction
                label="Void"
                confirmLabel="Void record"
                placeholder="Why was this entered by mistake?"
                busy={voidIt.isPending}
                onConfirm={(reason) => voidIt.mutate(reason)}
              />
            )}
          </div>
        }
      />
      <div className="space-y-6">
        {error && <Alert>{error}</Alert>}
        {m.voidedAt && (
          <Alert kind="info">
            Voided {formatDateTime(m.voidedAt)}
            {m.voidedByName ? ` by ${m.voidedByName}` : ''}: {m.voidReason}. The animals were returned to the
            batch and the cost entry was reversed.
          </Alert>
        )}
        <Card>
          <Facts
            items={[
              ['Date', formatDate(m.occurredOn)],
              ['Heads', m.quantity],
              ['Cause', MORTALITY_CAUSES[m.cause]],
              [
                'Batch',
                <Link
                  key="b"
                  href={`/livestock/batches/${m.batchId}`}
                  className="font-mono text-brand-700 hover:underline"
                >
                  {m.batchNumber}
                </Link>,
              ],
              ['Listing', m.listingName],
              ['Tank', m.tankCode ?? '—'],
              [
                'Animal',
                m.itemId ? (
                  <Link
                    key="a"
                    href={`/livestock/animals/${m.itemId}`}
                    className="font-mono text-brand-700 hover:underline"
                  >
                    {m.itemTag}
                  </Link>
                ) : (
                  '—'
                ),
              ],
              ['Recorded by', m.recordedByName ?? '—'],
              ['Recorded', formatDateTime(m.createdAt)],
            ]}
          />
          {m.observations && (
            <div className="mt-4">
              <p className="text-xs uppercase tracking-wide text-ink-muted">Observations</p>
              <p className="mt-0.5 whitespace-pre-line text-sm">{m.observations}</p>
            </div>
          )}
        </Card>
        <Card title="Cost" description={`Policy when recorded: ${MORTALITY_POLICIES[m.policy]}.`}>
          <Facts
            items={[
              ['Cost per head before', formatMoney(m.unitCostBefore, m.currency)],
              ['Head cost', formatMoney(m.headCost, m.currency)],
              ['Booked as loss', formatMoney(m.bookedLoss, m.currency)],
              [
                'Cost per head after',
                m.unitCostAfter === null ? 'None left' : formatMoney(m.unitCostAfter, m.currency),
              ],
            ]}
          />
        </Card>
      </div>
    </>
  );
}
