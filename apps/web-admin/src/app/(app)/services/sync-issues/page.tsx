'use client';

import type { SyncIssue } from '@abos/contracts';
import { MATERIAL_STATUSES, SYNC_ISSUE_KINDS } from '@abos/contracts';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useState } from 'react';
import { MoreButton, RequireServicesRead } from '@/components/services-common';
import { StatusBadge } from '@/components/status-badge';
import { Alert, Button, Card, EmptyState, Field, Input, Loading, PageHeader, Select } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { formatDateTime, formatQty } from '@/lib/format';
import { useWarehouses } from '@/lib/queries';
import { usePagedList, useServicesAccess } from '@/lib/services';

const RESOLUTIONS: Record<NonNullable<SyncIssue['resolution']>, string> = {
  applied: 'Record applied',
  discarded: 'Record discarded',
  posted_from_stock: 'Taken from stock',
  written_off: 'Not taken from stock',
};

export default function SyncIssuesPage() {
  return (
    <RequireServicesRead>
      <SyncIssues />
    </RequireServicesRead>
  );
}

function SyncIssues() {
  const [status, setStatus] = useState<'open' | 'resolved' | ''>('open');
  const list = usePagedList<SyncIssue>('service-sync-issues', '/service-sync-issues', { status });
  return (
    <>
      <PageHeader
        title="Sync issues"
        description="Work recorded offline that could not be applied as it was: the job changed meanwhile, or the stock location did not have the materials. Each waits for a decision."
      />
      <Card>
        <div className="mb-4 w-48">
          <Field label="Status">
            <Select value={status} onChange={(e) => setStatus(e.target.value as typeof status)}>
              <option value="open">Open</option>
              <option value="resolved">Resolved</option>
              <option value="">All</option>
            </Select>
          </Field>
        </div>
        {list.isError ? (
          <Alert>{errorMessage(list.error)}</Alert>
        ) : list.isLoading ? (
          <Loading />
        ) : list.items.length === 0 ? (
          <EmptyState title={status === 'open' ? 'No open sync issues' : 'No sync issues'} />
        ) : (
          <>
            <ul className="divide-y divide-line">
              {list.items.map((i) => (
                <IssueRow key={i.id} issue={i} />
              ))}
            </ul>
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

function IssueRow({ issue }: { issue: SyncIssue }) {
  const access = useServicesAccess();
  const qc = useQueryClient();
  const warehouses = useWarehouses();
  const [warehouseId, setWarehouseId] = useState('');
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | null>(null);
  const resolve = useMutation({
    mutationFn: (action: 'apply' | 'discard' | 'post_from_stock' | 'write_off') => {
      if (action === 'write_off' && !note.trim())
        throw new Error('Say why the material is not taken from stock.');
      return api<SyncIssue>(`/service-sync-issues/${issue.id}/resolve`, {
        method: 'POST',
        body: {
          action,
          warehouseId: action === 'post_from_stock' ? warehouseId || null : null,
          note: note.trim() || null,
        },
      });
    },
    onSuccess: () => {
      setError(null);
      void qc.invalidateQueries({ queryKey: ['service-sync-issues'] });
      void qc.invalidateQueries({ queryKey: ['service-jobs'] });
    },
    onError: (e) => setError(errorMessage(e)),
  });
  const m = issue.material;
  const open = issue.status === 'open';

  return (
    <li className="space-y-3 py-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="text-sm">
          <p className="font-medium">{SYNC_ISSUE_KINDS[issue.kind]}</p>
          <p className="text-ink-muted">
            <Link
              href={`/services/jobs/${issue.job.id}`}
              className="font-mono text-xs font-medium text-brand-700 hover:underline"
            >
              {issue.job.number}
            </Link>{' '}
            · {issue.technician} · {formatDateTime(issue.createdAt)}
          </p>
          {issue.reason && <p className="mt-1">{issue.reason}</p>}
          {m && (
            <p className="mt-1">
              {m.name} <span className="font-mono text-xs text-ink-muted">{m.sku}</span>:{' '}
              {formatQty(m.quantity)} from {m.warehouse.name}{' '}
              <StatusBadge status={m.status} label={MATERIAL_STATUSES[m.status]} />
            </p>
          )}
        </div>
        {open ? (
          <StatusBadge status="open" label="Open" />
        ) : (
          <div className="text-right text-sm">
            <StatusBadge
              status="resolved"
              label={issue.resolution ? RESOLUTIONS[issue.resolution] : 'Resolved'}
            />
            <p className="mt-1 text-xs text-ink-muted">
              {formatDateTime(issue.resolvedAt)}
              {issue.resolvedBy && ` · ${issue.resolvedBy}`}
            </p>
            {issue.note && <p className="text-xs text-ink-muted">{issue.note}</p>}
          </div>
        )}
      </div>
      {open && access.manage && (
        <div className="space-y-3 rounded-md border border-line bg-canvas p-3">
          {issue.kind === 'job_changed' ? (
            <>
              <p className="text-sm text-ink-muted">
                Apply the technician&apos;s record to the job as it is now, or discard it.
              </p>
              <Field label="Note (optional)">
                <Input value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} />
              </Field>
              <div className="flex flex-wrap gap-2">
                <Button
                  busy={resolve.isPending && resolve.variables === 'apply'}
                  onClick={() => resolve.mutate('apply')}
                >
                  Apply the record
                </Button>
                <Button
                  variant="danger"
                  busy={resolve.isPending && resolve.variables === 'discard'}
                  onClick={() => resolve.mutate('discard')}
                >
                  Discard it
                </Button>
              </div>
            </>
          ) : (
            <>
              <p className="text-sm text-ink-muted">
                Take the material from stock (after a transfer or count, or from another location), or record
                that it is not taken from stock and say why.
              </p>
              <div className="grid gap-3 md:grid-cols-2">
                <Field label="Take from" hint="Empty: the location the technician used.">
                  <Select value={warehouseId} onChange={(e) => setWarehouseId(e.target.value)}>
                    <option value="">{m ? m.warehouse.name : 'The same location'}</option>
                    {(warehouses.data?.items ?? [])
                      .filter((w) => w.status === 'active' && w.id !== m?.warehouse.id)
                      .map((w) => (
                        <option key={w.id} value={w.id}>
                          {w.name} ({w.code})
                        </option>
                      ))}
                  </Select>
                </Field>
                <Field label="Note" hint="Required when the material is not taken from stock.">
                  <Input value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} />
                </Field>
              </div>
              <div className="flex flex-wrap gap-2">
                <Button
                  busy={resolve.isPending && resolve.variables === 'post_from_stock'}
                  onClick={() => resolve.mutate('post_from_stock')}
                >
                  Take from stock
                </Button>
                <Button
                  variant="danger"
                  busy={resolve.isPending && resolve.variables === 'write_off'}
                  onClick={() => resolve.mutate('write_off')}
                >
                  Do not take from stock
                </Button>
              </div>
            </>
          )}
          {error && <Alert>{error}</Alert>}
        </div>
      )}
    </li>
  );
}
