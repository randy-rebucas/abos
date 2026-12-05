'use client';

import { WATER_PARAMETERS, type CareOverview, type MaintenanceSchedule } from '@abos/contracts';
import { useMutation, useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { useState } from 'react';
import { DueBadge, useRefreshMaintenance } from '@/components/tank-maintenance';
import { Alert, Button, Card, EmptyState, Loading, PageHeader, Select, Table, Td } from '@/components/ui';
import { api, errorMessage, failureMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { EVALUATION_LABELS, formatParam, type TreatmentSummary, useCareAccess } from '@/lib/care';
import { formatDate, formatDateTime, formatMoney } from '@/lib/format';
import { useWarehouses } from '@/lib/queries';

export default function CareOverviewPage() {
  const auth = useAuth();
  const tenantId = auth.tenant?.tenant.id;
  const currency = auth.tenant?.tenant.baseCurrency ?? 'PHP';
  const access = useCareAccess();
  const warehouses = useWarehouses();
  const [warehouseId, setWarehouseId] = useState('');
  const refreshMaintenance = useRefreshMaintenance();
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const overview = useQuery({
    queryKey: ['care-overview', tenantId, warehouseId],
    queryFn: () => api<CareOverview>('/care/overview', { query: { warehouseId: warehouseId || undefined } }),
    enabled: access.tanksInPlan && (access.tanks || access.health),
  });
  const due = useQuery({
    queryKey: ['maintenance-due', tenantId, warehouseId, 7],
    queryFn: () =>
      api<{ items: MaintenanceSchedule[] }>('/maintenance-schedules/due', {
        query: { withinDays: 7, warehouseId: warehouseId || undefined },
      }),
    enabled: access.tanks,
  });
  const treatments = useQuery({
    queryKey: ['treatments', tenantId, 'active', warehouseId],
    queryFn: () =>
      api<{ items: TreatmentSummary[]; nextCursor: string | null }>('/health/treatments', {
        query: { status: 'active', warehouseId: warehouseId || undefined, limit: 50 },
      }),
    enabled: access.health,
  });

  const markDone = useMutation({
    mutationFn: (s: MaintenanceSchedule) =>
      api(`/tanks/${s.tankId}/maintenance`, { method: 'POST', body: { task: s.task, scheduleId: s.id } }),
    onSuccess: (_, s) => {
      setError(null);
      setNotice(`${s.title} on ${s.tankCode} marked done.`);
      refreshMaintenance();
    },
    onError: (e) => {
      setNotice(null);
      setError(failureMessage(e));
    },
  });

  const c = overview.data?.counts;
  const outOfRange = overview.data?.tanks.filter((t) => t.outOfRange.length > 0) ?? [];

  return (
    <>
      <PageHeader
        title="Aquatic care"
        description="Water out of range, maintenance due and fish under treatment, across your tanks."
        actions={
          <Select
            aria-label="Warehouse"
            value={warehouseId}
            onChange={(e) => setWarehouseId(e.target.value)}
            className="w-56"
          >
            <option value="">All warehouses</option>
            {warehouses.data?.items.map((w) => (
              <option key={w.id} value={w.id}>
                {w.code} · {w.name}
              </option>
            ))}
          </Select>
        }
      />
      <div className="space-y-6">
        {error && <Alert>{error}</Alert>}
        {notice && <Alert kind="success">{notice}</Alert>}
        {!access.tanksInPlan ? (
          <Alert kind="info">Tank management is not part of this business&apos;s plan.</Alert>
        ) : overview.isError ? (
          <Alert>{errorMessage(overview.error)}</Alert>
        ) : overview.isLoading || !c ? (
          <Loading />
        ) : (
          <div className="grid gap-4 sm:grid-cols-3 lg:grid-cols-5">
            <Tile label="Tanks out of range" value={c.tanksOutOfRange} tone={c.tanksOutOfRange > 0} />
            <Tile label="Overdue tasks" value={c.overdueTasks} tone={c.overdueTasks > 0} />
            <Tile label="Active treatments" value={c.activeTreatments} />
            <Tile label="Sick batches" value={c.sickBatches} tone={c.sickBatches > 0} />
            <Tile
              label="Severe observations (7 days)"
              value={c.severeObservations7d}
              tone={c.severeObservations7d > 0}
            />
          </div>
        )}

        {overview.data && (
          <Card
            title="Tanks with values out of range"
            description="The latest value of each parameter that was outside the tank's range when recorded."
          >
            {outOfRange.length === 0 ? (
              <EmptyState title="No tank has a value out of range" />
            ) : (
              <Table head={['Tank', 'Out of range', 'Last test', 'Tasks', 'Treatments']}>
                {outOfRange.map((t) => (
                  <tr key={t.tankId}>
                    <Td>
                      <Link
                        href={`/tanks/${t.tankId}`}
                        className="font-mono text-xs font-medium text-brand-700 hover:underline"
                      >
                        {t.code}
                      </Link>
                      <div className="text-xs text-ink-muted">{t.name}</div>
                    </Td>
                    <Td>
                      <ul className="space-y-0.5 text-xs">
                        {t.outOfRange.map((o) => (
                          <li key={o.parameter}>
                            {WATER_PARAMETERS[o.parameter].name}:{' '}
                            <span className="font-medium text-danger">
                              {formatParam(o.parameter, o.value)}
                            </span>{' '}
                            ({EVALUATION_LABELS[o.evaluation].toLowerCase()}, {formatDateTime(o.measuredAt)})
                          </li>
                        ))}
                      </ul>
                    </Td>
                    <Td className="whitespace-nowrap text-xs">{formatDateTime(t.lastTestAt)}</Td>
                    <Td className="text-xs">
                      {t.overdueTasks > 0 && <div className="text-danger">{t.overdueTasks} overdue</div>}
                      {t.dueTasks > 0 && <div className="text-warn">{t.dueTasks} due</div>}
                      {t.overdueTasks === 0 && t.dueTasks === 0 && '—'}
                    </Td>
                    <Td className="text-xs">{t.activeTreatments || '—'}</Td>
                  </tr>
                ))}
              </Table>
            )}
          </Card>
        )}

        {access.tanks && (
          <Card title="Maintenance due" description="Overdue first, then what is due in the next 7 days.">
            {due.isError ? (
              <Alert>{errorMessage(due.error)}</Alert>
            ) : due.isLoading ? (
              <Loading />
            ) : !due.data?.items.length ? (
              <EmptyState title="Nothing due in the next 7 days" />
            ) : (
              <Table head={['Tank', 'Task', 'Due', 'State', ...(access.maintain ? [''] : [])]}>
                {due.data.items.map((s) => (
                  <tr key={s.id}>
                    <Td>
                      <Link
                        href={`/tanks/${s.tankId}`}
                        className="font-mono text-xs font-medium text-brand-700 hover:underline"
                      >
                        {s.tankCode}
                      </Link>
                      <div className="text-xs text-ink-muted">{s.tankName}</div>
                    </Td>
                    <Td>{s.title}</Td>
                    <Td className="whitespace-nowrap">{formatDate(s.nextDueOn)}</Td>
                    <Td>
                      <DueBadge schedule={s} />
                    </Td>
                    {access.maintain && (
                      <Td>
                        <Button
                          variant="secondary"
                          busy={markDone.isPending && markDone.variables?.id === s.id}
                          onClick={() => markDone.mutate(s)}
                        >
                          Mark done
                        </Button>
                      </Td>
                    )}
                  </tr>
                ))}
              </Table>
            )}
            {access.maintain && (
              <p className="mt-3 text-xs text-ink-muted">
                To add a water change percentage, notes or readings, mark it done from the tank&apos;s page.
              </p>
            )}
          </Card>
        )}

        {access.health && (
          <Card
            title="Active treatments"
            actions={
              access.treat && (
                <Link href="/care/treatments/new">
                  <Button variant="secondary">Start treatment</Button>
                </Link>
              )
            }
          >
            {treatments.isError ? (
              <Alert>{errorMessage(treatments.error)}</Alert>
            ) : treatments.isLoading ? (
              <Loading />
            ) : !treatments.data?.items.length ? (
              <EmptyState title="No active treatments" />
            ) : (
              <Table head={['Treatment', 'Reason', 'Batches', 'Tank', 'Started', 'Doses', 'Cost']}>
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
                    <Td className="font-mono text-xs">{t.batchNumbers.join(', ')}</Td>
                    <Td className="font-mono text-xs">{t.tankCode ?? '—'}</Td>
                    <Td className="whitespace-nowrap text-xs">{formatDate(t.startedAt)}</Td>
                    <Td>{t.doseCount}</Td>
                    <Td className="whitespace-nowrap">{formatMoney(t.totalCost, currency)}</Td>
                  </tr>
                ))}
              </Table>
            )}
          </Card>
        )}
      </div>
    </>
  );
}

function Tile({ label, value, tone }: { label: string; value: number; tone?: boolean }) {
  return (
    <div className="rounded-lg border border-line bg-surface p-4">
      <p className="text-xs uppercase tracking-wide text-ink-muted">{label}</p>
      <p className={`mt-1 text-2xl font-semibold tabular-nums ${tone ? 'text-danger' : 'text-ink'}`}>
        {value}
      </p>
    </div>
  );
}
