'use client';

import { ALERT_KINDS, ALERT_STATUSES, CONFIRMATIONS, type DeviceAlert } from '@abos/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { type FormEvent, useState } from 'react';
import {
  Alert,
  BackLink,
  Badge,
  Button,
  Card,
  Facts,
  Field,
  Loading,
  PageHeader,
  Textarea,
} from '@/components/ui';
import { api, errorMessage, failureMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { formatDateTime } from '@/lib/format';
import { ALERT_TONES, alertHeadline, formatMetric, formatMetricRange, useIotAccess } from '@/lib/iot';

export default function DeviceAlertPage() {
  const { id } = useParams<{ id: string }>();
  const tenantId = useAuth().tenant?.tenant.id;
  const access = useIotAccess();
  const qc = useQueryClient();
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | null>(null);
  const doc = useQuery({
    queryKey: ['device-alert', tenantId, id],
    queryFn: () => api<DeviceAlert>(`/device-alerts/${id}`),
  });
  const done = (a: DeviceAlert) => {
    setError(null);
    qc.setQueryData(['device-alert', tenantId, id], a);
    void qc.invalidateQueries({ queryKey: ['device-alerts', tenantId] });
    void qc.invalidateQueries({ queryKey: ['devices', tenantId] });
    void qc.invalidateQueries({ queryKey: ['tank-sensors', tenantId] });
  };
  const acknowledge = useMutation({
    mutationFn: () => api<DeviceAlert>(`/device-alerts/${id}/acknowledge`, { method: 'POST' }),
    onSuccess: done,
    onError: (e) => setError(failureMessage(e)),
  });
  const resolve = useMutation({
    mutationFn: () =>
      api<DeviceAlert>(`/device-alerts/${id}/resolve`, { method: 'POST', body: { note: note.trim() } }),
    onSuccess: (a) => {
      setNote('');
      done(a);
    },
    onError: (e) => setError(failureMessage(e)),
  });

  if (doc.isLoading) return <Loading />;
  if (doc.isError || !doc.data) return <Alert>{errorMessage(doc.error)}</Alert>;
  const a = doc.data;
  const m = a.metric ?? '';

  function submit(e: FormEvent) {
    e.preventDefault();
    if (!note.trim()) return setError('Say what was done.');
    setError(null);
    resolve.mutate();
  }

  return (
    <>
      <BackLink href="/devices/alerts">Alerts</BackLink>
      <PageHeader
        title={alertHeadline(a)}
        description={`${ALERT_KINDS[a.kind]} · opened ${formatDateTime(a.openedAt)}`}
        actions={<Badge tone={ALERT_TONES[a.status]}>{ALERT_STATUSES[a.status]}</Badge>}
      />
      <div className="space-y-6">
        {a.unverifiedSensor && (
          <Alert kind="info">
            The readings came from a sensor that is not calibrated or is past its calibration date. Check the
            water with a test kit before acting on them.
          </Alert>
        )}
        {a.clearedAt && a.status !== 'resolved' && (
          <Alert kind="success">
            {a.kind === 'no_data' ? 'Readings resumed' : 'Readings came back in range'} at{' '}
            {formatDateTime(a.clearedAt)}. Resolve the alert with what was done.
          </Alert>
        )}
        <Card>
          <Facts
            items={[
              [
                'Tank',
                a.tank ? (
                  <Link key="t" href={`/tanks/${a.tank.id}`} className="text-brand-700 hover:underline">
                    {a.tank.code} · {a.tank.name}
                  </Link>
                ) : (
                  '—'
                ),
              ],
              [
                'Device',
                a.device ? (
                  <Link key="d" href={`/devices/${a.device.id}`} className="text-brand-700 hover:underline">
                    {a.device.name}
                  </Link>
                ) : (
                  '—'
                ),
              ],
              ['Confirmed by', CONFIRMATIONS[a.confirmation]],
              ['Last reading', a.lastReadingAt ? formatDateTime(a.lastReadingAt) : '—'],
              ...(a.kind === 'threshold'
                ? ([
                    ['Range', formatMetricRange(m, a.rangeMin, a.rangeMax)],
                    ['First value', formatMetric(m, a.firstValue)],
                    ['Latest value', formatMetric(m, a.lastValue)],
                    ['Readings outside', String(a.readings)],
                  ] as [string, string][])
                : []),
              [
                'Acknowledged',
                a.acknowledgedAt
                  ? `${formatDateTime(a.acknowledgedAt)}${a.acknowledgedByName ? ` · ${a.acknowledgedByName}` : ''}`
                  : '—',
              ],
              [
                'Resolved',
                a.resolvedAt
                  ? `${formatDateTime(a.resolvedAt)}${a.resolvedByName ? ` · ${a.resolvedByName}` : ''}`
                  : '—',
              ],
            ]}
          />
          {a.resolutionNote && (
            <p className="mt-4 whitespace-pre-line text-sm">
              <span className="text-ink-muted">What was done: </span>
              {a.resolutionNote}
            </p>
          )}
        </Card>
        {a.status !== 'resolved' &&
          (access.alerts ? (
            <Card title="Respond">
              <div className="space-y-4">
                {a.status === 'open' && (
                  <div>
                    <Button
                      variant="secondary"
                      busy={acknowledge.isPending}
                      onClick={() => acknowledge.mutate()}
                    >
                      Acknowledge
                    </Button>
                    <p className="mt-1 text-xs text-ink-muted">Tells others someone is looking at it.</p>
                  </div>
                )}
                <form onSubmit={submit} className="space-y-3">
                  <Field
                    label="What was done"
                    hint="For example: water change, heater replaced, sensor cleaned."
                  >
                    <Textarea
                      value={note}
                      rows={3}
                      maxLength={1000}
                      onChange={(e) => setNote(e.target.value)}
                    />
                  </Field>
                  <Button type="submit" busy={resolve.isPending}>
                    Resolve
                  </Button>
                </form>
                {error && <Alert>{error}</Alert>}
              </div>
            </Card>
          ) : (
            <p className="text-sm text-ink-muted">Your role does not include responding to alerts.</p>
          ))}
      </div>
    </>
  );
}
