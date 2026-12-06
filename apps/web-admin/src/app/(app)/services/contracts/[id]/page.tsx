'use client';

import type { ServiceContract } from '@abos/contracts';
import { CONTRACT_BILLING } from '@abos/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useState } from 'react';
import { ContractForm } from '@/components/contract-form';
import { ServiceLinesTable } from '@/components/service-lines';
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

export default function ContractPage() {
  return (
    <RequireServicesRead>
      <ContractDetail />
    </RequireServicesRead>
  );
}

function ContractDetail() {
  const { id } = useParams<{ id: string }>();
  const access = useServicesAccess();
  const auth = useAuth();
  const qc = useQueryClient();
  const key = ['service-contracts', auth.tenant?.tenant.id, id];
  const contract = useQuery({
    queryKey: key,
    queryFn: () => api<ServiceContract>(`/service-contracts/${id}`),
  });
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const saved = (c: ServiceContract) => {
    setError(null);
    qc.setQueryData(key, c);
    void qc.invalidateQueries({ queryKey: ['service-contracts'] });
    void qc.invalidateQueries({ queryKey: ['service-jobs'] });
  };
  const setStatus = useMutation({
    mutationFn: (status: 'active' | 'paused' | 'ended') =>
      api<ServiceContract>(`/service-contracts/${id}`, { method: 'PATCH', body: { status } }),
    onSuccess: saved,
    onError: (e) => setError(errorMessage(e)),
  });

  if (contract.isLoading) return <Loading />;
  if (contract.isError) return <Alert>{errorMessage(contract.error)}</Alert>;
  const c = contract.data!;
  const canChange = access.manage && c.status !== 'ended';

  return (
    <>
      <BackLink href="/services/contracts">Service contracts</BackLink>
      <PageHeader
        title={`${c.number} · ${c.title}`}
        description={`For ${c.customer.name}, ${c.aquarium.name}`}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <ServiceStatus of="contract" status={c.status} />
            {canChange && !editing && (
              <Button variant="secondary" onClick={() => setEditing(true)}>
                Edit
              </Button>
            )}
            {canChange && c.status === 'active' && (
              <Button
                variant="secondary"
                busy={setStatus.isPending && setStatus.variables === 'paused'}
                onClick={() => {
                  if (confirm('Pause this contract? Scheduled visits that have not started are cancelled.'))
                    setStatus.mutate('paused');
                }}
              >
                Pause
              </Button>
            )}
            {canChange && c.status === 'paused' && (
              <Button
                busy={setStatus.isPending && setStatus.variables === 'active'}
                onClick={() => setStatus.mutate('active')}
              >
                Resume
              </Button>
            )}
            {canChange && (
              <Button
                variant="danger"
                busy={setStatus.isPending && setStatus.variables === 'ended'}
                onClick={() => {
                  if (confirm('End this contract? It cannot be resumed.')) setStatus.mutate('ended');
                }}
              >
                End
              </Button>
            )}
          </div>
        }
      />
      {error && (
        <div className="mb-4">
          <Alert>{error}</Alert>
        </div>
      )}
      {editing ? (
        <ContractForm
          contract={c}
          onSaved={(n) => {
            saved(n);
            setEditing(false);
          }}
          onCancel={() => setEditing(false)}
        />
      ) : (
        <div className="space-y-6">
          <Card>
            <Facts
              items={[
                [
                  'Customer',
                  <>
                    {c.customer.name}{' '}
                    <span className="font-mono text-xs text-ink-muted">{c.customer.code}</span>
                  </>,
                ],
                ['Aquarium', c.aquarium.name],
                ['Branch', c.branch.name],
                ['Materials from', c.warehouse?.name ?? 'Branch default'],
                [
                  'Visits',
                  `Every ${c.intervalDays} days at ${c.visitTime.slice(0, 5)}, ${c.durationMinutes} min`,
                ],
                ['Technician', c.technician?.name ?? '—'],
                ['Period', `${formatDate(c.startsOn)} – ${c.endsOn ? formatDate(c.endsOn) : 'open'}`],
                ['Scheduled through', formatDate(c.scheduledThrough)],
                [
                  'Billing',
                  c.billing === 'monthly'
                    ? `${formatMoney(c.monthlyFee, c.currency)} a month${c.feeVariant ? ` as ${c.feeVariant.name}` : ''}`
                    : CONTRACT_BILLING[c.billing],
                ],
                ['Next bill', c.billing === 'monthly' ? formatDate(c.nextBillOn) : '—'],
                ['Billable materials', c.chargeMaterials ? 'Charged' : 'Not charged'],
              ]}
            />
            {c.instructions && <p className="mt-4 whitespace-pre-line text-sm">{c.instructions}</p>}
          </Card>
          {c.billing === 'per_visit' && (
            <Card title="Billed after each visit">
              {c.lines.length === 0 ? (
                <EmptyState title="No lines">Each visit bills only its billable materials.</EmptyState>
              ) : (
                <ServiceLinesTable
                  lines={c.lines}
                  total={c.lines.reduce((a, l) => a + l.amount, 0)}
                  currency={c.currency}
                />
              )}
            </Card>
          )}
          <Card title="Upcoming visits">
            {c.upcoming.length === 0 ? (
              <EmptyState title="No visits scheduled" />
            ) : (
              <Table head={['Job', 'Scheduled', 'Status']}>
                {c.upcoming.map((j) => (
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
      )}
    </>
  );
}
