'use client';

import type { ServiceRequest } from '@abos/contracts';
import { SERVICE_KINDS } from '@abos/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useState } from 'react';
import { ReasonAction } from '@/components/reason-action';
import { RequireServicesRead, ServiceStatus } from '@/components/services-common';
import {
  Alert,
  BackLink,
  Button,
  Card,
  EmptyState,
  Facts,
  Loading,
  PageHeader,
  Table,
  Td,
} from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { formatDate, formatDateTime, formatMoney } from '@/lib/format';
import { useServicesAccess } from '@/lib/services';

export default function RequestPage() {
  return (
    <RequireServicesRead>
      <RequestDetail />
    </RequireServicesRead>
  );
}

const OPEN = ['open', 'quoted', 'approved'];

function RequestDetail() {
  const { id } = useParams<{ id: string }>();
  const access = useServicesAccess();
  const auth = useAuth();
  const tenantId = auth.tenant?.tenant.id;
  const currency = auth.tenant?.tenant.baseCurrency;
  const qc = useQueryClient();
  const key = ['service-requests', tenantId, id];
  const request = useQuery({ queryKey: key, queryFn: () => api<ServiceRequest>(`/service-requests/${id}`) });
  const [error, setError] = useState<string | null>(null);
  const close = useMutation({
    mutationFn: (reason: string) =>
      api<ServiceRequest>(`/service-requests/${id}/close`, { method: 'POST', body: { reason } }),
    onSuccess: (r) => {
      setError(null);
      qc.setQueryData(key, r);
      void qc.invalidateQueries({ queryKey: ['service-requests'] });
    },
    onError: (e) => setError(errorMessage(e)),
  });

  if (request.isLoading) return <Loading />;
  if (request.isError) return <Alert>{errorMessage(request.error)}</Alert>;
  const r = request.data!;
  const open = OPEN.includes(r.status);

  return (
    <>
      <BackLink href="/services/requests">Service requests</BackLink>
      <PageHeader
        title={`Request ${r.number}`}
        description={`${SERVICE_KINDS[r.kind]} for ${r.customer.name}`}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <ServiceStatus of="request" status={r.status} />
            {access.manage && open && (
              <>
                <Link href={`/services/quotations/new?requestId=${r.id}`}>
                  <Button variant="secondary">Prepare a quotation</Button>
                </Link>
                <Link href={`/services/jobs/new?requestId=${r.id}`}>
                  <Button variant="secondary">Schedule a job</Button>
                </Link>
                <ReasonAction
                  label="Close request"
                  confirmLabel="Close"
                  busy={close.isPending}
                  onConfirm={(reason) => close.mutate(reason)}
                />
              </>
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
                  {r.customer.name}{' '}
                  <span className="font-mono text-xs text-ink-muted">{r.customer.code}</span>
                </>,
              ],
              ['Aquarium', r.aquarium?.name ?? r.sharedAquarium?.name ?? '—'],
              ['Address', r.address ?? '—'],
              ['Branch', r.branch?.name ?? '—'],
              [
                'Preferred dates',
                r.preferredFrom || r.preferredTo
                  ? `${formatDate(r.preferredFrom)} – ${formatDate(r.preferredTo)}`
                  : '—',
              ],
              ['Received', `${formatDateTime(r.createdAt)}${r.createdBy ? ` · ${r.createdBy}` : ''}`],
              ['Source', r.source === 'customer_app' ? 'Customer app' : 'Staff'],
              ['Closed because', r.closedReason ?? '—'],
            ]}
          />
          <p className="mt-4 whitespace-pre-line text-sm">{r.description}</p>
          {r.sharedAquarium && (
            <p className="mt-2 text-sm text-ink-muted">
              The customer shared their app aquarium “{r.sharedAquarium.name}” with the request.
            </p>
          )}
        </Card>
        <Card title="Quotations">
          {r.quotations.length === 0 ? (
            <EmptyState title="No quotations" />
          ) : (
            <Table head={['Quotation', 'Total', 'Status']}>
              {r.quotations.map((q) => (
                <tr key={q.id}>
                  <Td>
                    <Link
                      href={`/services/quotations/${q.id}`}
                      className="font-mono text-xs font-medium text-brand-700 hover:underline"
                    >
                      {q.number}
                    </Link>
                  </Td>
                  <Td className="tabular-nums">{formatMoney(q.total, currency)}</Td>
                  <Td>
                    <ServiceStatus of="quotation" status={q.status} />
                  </Td>
                </tr>
              ))}
            </Table>
          )}
        </Card>
        <Card title="Jobs">
          {r.jobs.length === 0 ? (
            <EmptyState title="No jobs" />
          ) : (
            <Table head={['Job', 'Scheduled', 'Status']}>
              {r.jobs.map((j) => (
                <tr key={j.id}>
                  <Td>
                    <Link
                      href={`/services/jobs/${j.id}`}
                      className="font-mono text-xs font-medium text-brand-700 hover:underline"
                    >
                      {j.number}
                    </Link>
                  </Td>
                  <Td>{formatDateTime(j.scheduledStart)}</Td>
                  <Td>
                    <ServiceStatus of="job" status={j.status} />
                  </Td>
                </tr>
              ))}
            </Table>
          )}
        </Card>
      </div>
    </>
  );
}
