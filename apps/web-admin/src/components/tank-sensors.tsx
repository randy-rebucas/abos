'use client';

import { LIMIT_METRICS, METRICS, type Metric, type TankAutomation, type TankSensors } from '@abos/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { type FormEvent, useState } from 'react';
import { api, errorMessage, failureMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { EVALUATION_TEXT } from '@/lib/care';
import { formatDateTime } from '@/lib/format';
import { formatMetric, formatMetricRange, metricName, useIotAccess } from '@/lib/iot';
import { DeviceState } from './device-state';
import { Alert, Badge, Button, Card, Checkbox, Field, Input, Loading } from './ui';

/** The devices on a tank with their latest readings, its open alerts and its equipment limits (Milestone 12a). */
export function TankSensorsSection({ tankId }: { tankId: string }) {
  const access = useIotAccess();
  const tenantId = useAuth().tenant?.tenant.id;
  const [editing, setEditing] = useState(false);
  const doc = useQuery({
    queryKey: ['tank-sensors', tenantId, tankId],
    queryFn: () => api<TankSensors>(`/tanks/${tankId}/sensors`),
    enabled: access.read,
    refetchInterval: 60_000,
  });
  if (!access.read) return null;

  return (
    <Card
      title="Sensors"
      description="Live readings from devices on this tank."
      actions={
        doc.data && doc.data.openAlerts > 0 ? (
          <Link href="/devices/alerts">
            <Badge tone="danger">
              {doc.data.openAlerts} alert{doc.data.openAlerts === 1 ? '' : 's'} need attention
            </Badge>
          </Link>
        ) : undefined
      }
    >
      {doc.isError ? (
        <Alert>{errorMessage(doc.error)}</Alert>
      ) : doc.isLoading || !doc.data ? (
        <Loading />
      ) : (
        <div className="space-y-5">
          {doc.data.devices.length === 0 ? (
            <p className="text-sm text-ink-muted">
              No device on this tank.{' '}
              {access.manage && (
                <Link href="/devices" className="text-brand-700 hover:underline">
                  Place one from Devices.
                </Link>
              )}
            </p>
          ) : (
            <ul className="divide-y divide-line">
              {doc.data.devices.map((d) => (
                <li key={d.id} className="py-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <Link href={`/devices/${d.id}`} className="font-medium text-brand-700 hover:underline">
                      {d.name}
                    </Link>
                    <div className="flex items-center gap-2 text-xs text-ink-muted">
                      {d.lastSeenAt && <span>{formatDateTime(d.lastSeenAt)}</span>}
                      <DeviceState device={d} />
                    </div>
                  </div>
                  {d.latest.length > 0 && (
                    <dl className="mt-2 flex flex-wrap gap-x-6 gap-y-2 text-sm">
                      {d.latest.map((r) => (
                        <div key={r.metric}>
                          <dt className="text-xs text-ink-muted">
                            {metricName(r.metric)}
                            {!r.verified && r.metric !== 'leak' && ' · not verified'}
                          </dt>
                          <dd
                            className={`font-medium tabular-nums ${
                              r.metric === 'leak'
                                ? r.value >= 1
                                  ? 'text-danger'
                                  : ''
                                : EVALUATION_TEXT[r.evaluation]
                            }`}
                          >
                            {formatMetric(r.metric, r.value)}
                            {r.evaluation === 'low' && ' ↓'}
                            {r.evaluation === 'high' && ' ↑'}
                          </dd>
                        </div>
                      ))}
                    </dl>
                  )}
                </li>
              ))}
            </ul>
          )}
          <div className="border-t border-line pt-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-sm font-semibold">Equipment limits</h3>
                <p className="text-xs text-ink-muted">
                  Water level, flow and pump power have no species range; set the limits for this tank.
                </p>
              </div>
              {access.manage && !editing && (
                <Button variant="secondary" onClick={() => setEditing(true)}>
                  Edit limits
                </Button>
              )}
            </div>
            {editing ? (
              <LimitsForm tankId={tankId} sensors={doc.data} onDone={() => setEditing(false)} />
            ) : doc.data.limits.length === 0 ? (
              <p className="mt-2 text-sm text-ink-muted">None set.</p>
            ) : (
              <dl className="mt-2 flex flex-wrap gap-x-6 gap-y-2 text-sm">
                {doc.data.limits.map((l) => (
                  <div key={l.metric}>
                    <dt className="text-xs text-ink-muted">{metricName(l.metric)}</dt>
                    <dd>{formatMetricRange(l.metric, l.min, l.max)}</dd>
                  </div>
                ))}
              </dl>
            )}
          </div>
          <LeakRule tankId={tankId} />
        </div>
      )}
    </Card>
  );
}

/**
 * The tank's one automatic action (Milestone 12b, ADR-042): a confirmed leak alert switches off every
 * pump on the tank's devices. Off until a person who manages devices turns it on.
 */
function LeakRule({ tankId }: { tankId: string }) {
  const access = useIotAccess();
  const tenantId = useAuth().tenant?.tenant.id;
  const qc = useQueryClient();
  const doc = useQuery({
    queryKey: ['tank-automation', tenantId, tankId],
    queryFn: () => api<TankAutomation>(`/tanks/${tankId}/automation`),
  });
  const [error, setError] = useState<string | null>(null);
  const save = useMutation({
    mutationFn: (leakPumpsOff: boolean) => {
      if (
        leakPumpsOff &&
        !window.confirm(
          'When a leak is confirmed on this tank, ABOS will switch off its pumps without asking. Someone must switch them back on. Turn this on?',
        )
      )
        throw new Error('Left off.');
      return api<TankAutomation>(`/tanks/${tankId}/automation`, { method: 'PUT', body: { leakPumpsOff } });
    },
    onSuccess: (x) => {
      setError(null);
      qc.setQueryData(['tank-automation', tenantId, tankId], x);
    },
    onError: (e) => setError(failureMessage(e)),
  });
  const a = doc.data;
  if (!a) return null;
  return (
    <div className="space-y-2 border-t border-line pt-4">
      <h3 className="text-sm font-semibold">Leak rule</h3>
      <Checkbox
        label="Switch pumps off on a confirmed leak"
        description={`${a.pumps === 0 ? 'No pump is set up on this tank’s devices yet.' : `${a.pumps} pump${a.pumps === 1 ? '' : 's'} on this tank.`} A single reading never triggers it; the leak must be confirmed. Nothing else is switched automatically.`}
        checked={a.leakPumpsOff}
        disabled={!access.manage || save.isPending}
        onChange={(e) => save.mutate(e.target.checked)}
      />
      {a.updatedAt && (
        <p className="text-xs text-ink-muted">
          Changed {formatDateTime(a.updatedAt)}
          {a.updatedByName ? ` by ${a.updatedByName}` : ''}.
        </p>
      )}
      {error && <Alert>{error}</Alert>}
    </div>
  );
}

function LimitsForm({
  tankId,
  sensors,
  onDone,
}: {
  tankId: string;
  sensors: TankSensors;
  onDone: () => void;
}) {
  const tenantId = useAuth().tenant?.tenant.id;
  const qc = useQueryClient();
  const [draft, setDraft] = useState<Record<string, { min: string; max: string }>>(() =>
    Object.fromEntries(
      LIMIT_METRICS.map((m) => {
        const l = sensors.limits.find((x) => x.metric === m);
        return [
          m,
          {
            min: l?.min === null || !l ? '' : String(l.min),
            max: l?.max === null || !l ? '' : String(l.max),
          },
        ];
      }),
    ),
  );
  const [error, setError] = useState<string | null>(null);
  const save = useMutation({
    mutationFn: () => {
      const num = (t: string, label: string) => {
        const clean = t.replace(/[,\s]/g, '');
        if (clean === '') return null;
        if (!/^\d+(\.\d+)?$/.test(clean)) throw new Error(`${label}: enter a number such as 80.`);
        return Number(clean);
      };
      const limits = LIMIT_METRICS.map((m) => ({
        metric: m,
        min: num(draft[m]!.min, `${metricName(m)} minimum`),
        max: num(draft[m]!.max, `${metricName(m)} maximum`),
      })).filter((l) => l.min !== null || l.max !== null);
      return api<TankSensors>(`/tanks/${tankId}/sensor-limits`, { method: 'PUT', body: { limits } });
    },
    onSuccess: (s) => {
      qc.setQueryData(['tank-sensors', tenantId, tankId], s);
      onDone();
    },
    onError: (e) => setError(failureMessage(e)),
  });
  function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    save.mutate();
  }
  return (
    <form onSubmit={submit} className="mt-3 space-y-4">
      <div className="grid gap-4 md:grid-cols-3">
        {LIMIT_METRICS.map((m: Metric) => (
          <fieldset key={m} className="space-y-2">
            <legend className="text-sm font-medium">
              {metricName(m)} ({METRICS[m].unit})
            </legend>
            <div className="grid grid-cols-2 gap-2">
              <Field label="Minimum">
                <Input
                  value={draft[m]!.min}
                  inputMode="decimal"
                  onChange={(e) => setDraft({ ...draft, [m]: { ...draft[m]!, min: e.target.value } })}
                />
              </Field>
              <Field label="Maximum">
                <Input
                  value={draft[m]!.max}
                  inputMode="decimal"
                  onChange={(e) => setDraft({ ...draft, [m]: { ...draft[m]!, max: e.target.value } })}
                />
              </Field>
            </div>
          </fieldset>
        ))}
      </div>
      <p className="text-xs text-ink-muted">Leave both empty for no limit.</p>
      {error && <Alert>{error}</Alert>}
      <div className="flex gap-2">
        <Button type="submit" busy={save.isPending}>
          Save limits
        </Button>
        <Button type="button" variant="secondary" onClick={onDone}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
