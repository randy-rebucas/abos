'use client';

import { SYMPTOMS, TREATMENT_OUTCOMES, type Batch, type Observation } from '@abos/contracts';
import { useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { api, errorMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { SEVERITY_LABELS, SEVERITY_TONES, type TreatmentSummary, useCareAccess } from '@/lib/care';
import { formatDate, formatDateTime, formatMoney } from '@/lib/format';
import { StatusBadge } from './status-badge';
import { Alert, Badge, Button, Card, EmptyState, Loading, Table, Td } from './ui';

/** A batch's health observations and treatments, with links to record more. */
export function BatchHealth({ batch }: { batch: Batch }) {
  const tenantId = useAuth().tenant?.tenant.id;
  const access = useCareAccess();
  const observations = useQuery({
    queryKey: ['observations', tenantId, batch.id, 'batch'],
    queryFn: () =>
      api<{ items: Observation[]; nextCursor: string | null }>('/health/observations', {
        query: { batchId: batch.id, limit: 20 },
      }),
    enabled: access.health,
  });
  const treatments = useQuery({
    queryKey: ['treatments', tenantId, 'batch', batch.id],
    queryFn: () =>
      api<{ items: TreatmentSummary[]; nextCursor: string | null }>('/health/treatments', {
        query: { batchId: batch.id, limit: 20 },
      }),
    enabled: access.health,
  });
  if (!access.health) return null;
  const live = batch.status !== 'depleted';

  return (
    <Card
      title="Health"
      description="Signs people recorded on this batch, and its treatments. Observations are not diagnoses."
      actions={
        live && (
          <div className="flex flex-wrap gap-2">
            {access.record && (
              <Link href={`/care/observations?batchId=${batch.id}&record=1`}>
                <Button variant="secondary">Record observation</Button>
              </Link>
            )}
            {access.treat && (
              <Link href={`/care/treatments/new?batchId=${batch.id}`}>
                <Button variant="secondary">Start treatment</Button>
              </Link>
            )}
          </div>
        )
      }
    >
      <div className="space-y-6">
        <section>
          <h3 className="mb-2 text-sm font-semibold">Treatments</h3>
          {treatments.isError ? (
            <Alert>{errorMessage(treatments.error)}</Alert>
          ) : treatments.isLoading ? (
            <Loading />
          ) : !treatments.data?.items.length ? (
            <EmptyState title="No treatments" />
          ) : (
            <Table head={['Treatment', 'Reason', 'Started', 'Outcome', 'Doses', 'Cost', 'Status']}>
              {treatments.data.items.map((t) => (
                <tr key={t.id}>
                  <Td>
                    <Link
                      href={`/care/treatments/${t.id}`}
                      className="font-mono text-xs font-medium text-brand-700 hover:underline"
                    >
                      {t.number}
                    </Link>
                  </Td>
                  <Td>{t.reason}</Td>
                  <Td className="whitespace-nowrap text-xs">{formatDate(t.startedAt)}</Td>
                  <Td className="text-xs">{t.outcome ? TREATMENT_OUTCOMES[t.outcome] : '—'}</Td>
                  <Td>{t.doseCount}</Td>
                  <Td className="whitespace-nowrap">{formatMoney(t.totalCost, batch.currency)}</Td>
                  <Td>
                    <StatusBadge status={t.status} />
                  </Td>
                </tr>
              ))}
            </Table>
          )}
        </section>
        <section>
          <h3 className="mb-2 text-sm font-semibold">
            Observations{' '}
            <Link
              href={`/care/observations?batchId=${batch.id}`}
              className="ml-2 text-xs font-normal text-brand-700 hover:underline"
            >
              All observations of this batch
            </Link>
          </h3>
          {observations.isError ? (
            <Alert>{errorMessage(observations.error)}</Alert>
          ) : observations.isLoading ? (
            <Loading />
          ) : !observations.data?.items.length ? (
            <EmptyState title="No observations" />
          ) : (
            <Table head={['Seen', 'Number', 'Tank', 'Signs', 'Severity', 'Affected', 'By']}>
              {observations.data.items.map((o) => (
                <tr key={o.id}>
                  <Td className="whitespace-nowrap text-xs">{formatDateTime(o.observedAt)}</Td>
                  <Td className="font-mono text-xs">{o.number}</Td>
                  <Td className="font-mono text-xs">{o.tankCode ?? '—'}</Td>
                  <Td className="text-xs">
                    {o.symptoms.map((s) => SYMPTOMS[s]).join(', ') || '—'}
                    {o.notes && <div className="mt-0.5 text-ink-muted">{o.notes}</div>}
                  </Td>
                  <Td>
                    <Badge tone={SEVERITY_TONES[o.severity]}>{SEVERITY_LABELS[o.severity]}</Badge>
                  </Td>
                  <Td>{o.affectedCount ?? '—'}</Td>
                  <Td className="text-xs">{o.recordedByName ?? '—'}</Td>
                </tr>
              ))}
            </Table>
          )}
        </section>
      </div>
    </Card>
  );
}
