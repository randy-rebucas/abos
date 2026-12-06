'use client';

import type { ServiceJobSummary } from '@abos/contracts';
import { JOB_STATUSES, SERVICE_KINDS } from '@abos/contracts';
import { AlertTriangle, Plus } from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';
import { MoreButton, RequireServicesRead, ServiceStatus } from '@/components/services-common';
import {
  Alert,
  Button,
  Card,
  EmptyState,
  Field,
  Input,
  Loading,
  PageHeader,
  Select,
  Table,
  Td,
} from '@/components/ui';
import { errorMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { formatDateTime } from '@/lib/format';
import { usePagedList, useServicesAccess, useTechnicians } from '@/lib/services';

export default function ServiceJobsPage() {
  return (
    <RequireServicesRead>
      <JobsList />
    </RequireServicesRead>
  );
}

function JobsList() {
  const access = useServicesAccess();
  const auth = useAuth();
  const [status, setStatus] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [technicianId, setTechnicianId] = useState('');
  const [branchId, setBranchId] = useState('');
  const technicians = useTechnicians(access.members);
  const list = usePagedList<ServiceJobSummary>('service-jobs', '/service-jobs', {
    status,
    from,
    to,
    technicianId,
    branchId,
  });

  return (
    <>
      <PageHeader
        title="Service jobs"
        description="Scheduled visits with their technicians. Technicians record the work in the staff app; finished jobs have a report and a bill for the till."
        actions={
          access.manage && (
            <Link href="/services/jobs/new">
              <Button>
                <Plus className="size-4" aria-hidden /> Schedule a job
              </Button>
            </Link>
          )
        }
      />
      <Card>
        <div className="mb-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
          <Field label="Status">
            <Select value={status} onChange={(e) => setStatus(e.target.value)}>
              <option value="">All</option>
              {Object.entries(JOB_STATUSES).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="From">
            <Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
          </Field>
          <Field label="To">
            <Input type="date" value={to} onChange={(e) => setTo(e.target.value)} />
          </Field>
          <Field label="Technician">
            <Select
              value={technicianId}
              onChange={(e) => setTechnicianId(e.target.value)}
              disabled={!access.members}
            >
              <option value="">Anyone</option>
              {(technicians.data ?? []).map((m) => (
                <option key={m.userId} value={m.userId}>
                  {m.name}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Branch">
            <Select value={branchId} onChange={(e) => setBranchId(e.target.value)}>
              <option value="">All branches</option>
              {(auth.tenant?.branches ?? []).map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </Select>
          </Field>
        </div>
        {list.isError ? (
          <Alert>{errorMessage(list.error)}</Alert>
        ) : list.isLoading ? (
          <Loading />
        ) : list.items.length === 0 ? (
          <EmptyState title="No service jobs">
            {access.manage ? 'Schedule a job from an approved quotation or for a customer.' : undefined}
          </EmptyState>
        ) : (
          <>
            <Table head={['Job', 'Scheduled', 'Customer', 'Service', 'Technicians', 'Branch', 'Status']}>
              {list.items.map((j) => (
                <tr key={j.id}>
                  <Td>
                    <Link
                      href={`/services/jobs/${j.id}`}
                      className="font-mono text-xs font-medium text-brand-700 hover:underline"
                    >
                      {j.number}
                    </Link>
                    {j.openIssues > 0 && (
                      <span className="ml-1 inline-flex items-center gap-0.5 text-xs text-warn">
                        <AlertTriangle className="size-3" aria-hidden /> {j.openIssues}
                      </span>
                    )}
                  </Td>
                  <Td className="whitespace-nowrap">
                    {formatDateTime(j.scheduledStart)}
                    <span className="block text-xs text-ink-muted">{j.durationMinutes} min</span>
                  </Td>
                  <Td>
                    {j.customer.name}
                    {j.address && <span className="block text-xs text-ink-muted">{j.address}</span>}
                  </Td>
                  <Td>
                    {j.title}
                    <span className="block text-xs text-ink-muted">{SERVICE_KINDS[j.kind]}</span>
                  </Td>
                  <Td>
                    {j.technicians.length === 0
                      ? '—'
                      : j.technicians.map((t) => (t.lead ? `${t.name} (lead)` : t.name)).join(', ')}
                  </Td>
                  <Td>{j.branch.name}</Td>
                  <Td>
                    <ServiceStatus of="job" status={j.status} />
                  </Td>
                </tr>
              ))}
            </Table>
            <MoreButton
              hasMore={!!list.hasNextPage}
              busy={list.isFetchingNextPage}
              onClick={() => void list.fetchNextPage()}
            />
          </>
        )}
      </Card>
    </>
  );
}
