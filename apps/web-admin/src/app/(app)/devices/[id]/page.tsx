'use client';

import {
  DEVICE_KINDS,
  DEVICE_STATUSES,
  DEVICE_TRANSPORTS,
  FIRMWARE_STATUSES,
  type CalibrationView,
  type Device,
  type IssuedCredential,
  METRICS,
  type Metric,
  REJECT_REASONS,
} from '@abos/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Copy } from 'lucide-react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { type FormEvent, type ReactNode, useState } from 'react';
import { CommandLog, DeviceOutputs, DeviceSchedule } from '@/components/device-control';
import { DeviceState } from '@/components/device-state';
import { StatusBadge } from '@/components/status-badge';
import { TelemetryChart } from '@/components/telemetry-chart';
import {
  Alert,
  BackLink,
  Badge,
  Button,
  Card,
  EmptyState,
  Facts,
  Field,
  Input,
  Loading,
  PageHeader,
  Select,
  Table,
  Td,
  Textarea,
} from '@/components/ui';
import { api, errorMessage, failureMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { EVALUATION_LABELS, EVALUATION_TONES, localToIso, nowLocalInput } from '@/lib/care';
import { formatDate, formatDateTime, formatQty } from '@/lib/format';
import { formatMetric, formatMetricRange, metricName, useIotAccess } from '@/lib/iot';
import { useTanks } from '@/lib/livestock';

export default function DevicePage() {
  const { id } = useParams<{ id: string }>();
  const tenantId = useAuth().tenant?.tenant.id;
  const doc = useQuery({
    queryKey: ['device', tenantId, id],
    queryFn: () => api<Device>(`/devices/${id}`),
    refetchInterval: 30_000,
  });
  if (doc.isLoading) return <Loading />;
  if (doc.isError || !doc.data) return <Alert>{errorMessage(doc.error)}</Alert>;
  return <DeviceView device={doc.data} />;
}

function useDeviceUpdate(id: string) {
  const qc = useQueryClient();
  const tenantId = useAuth().tenant?.tenant.id;
  return (d: Device) => {
    qc.setQueryData(['device', tenantId, id], d);
    void qc.invalidateQueries({ queryKey: ['devices', tenantId] });
    if (d.tank) void qc.invalidateQueries({ queryKey: ['tank-sensors', tenantId] });
  };
}

function DeviceView({ device: d }: { device: Device }) {
  const access = useIotAccess();
  const [editing, setEditing] = useState(false);
  const retired = d.status === 'retired';
  const metrics = Array.from(new Set(d.latest.map((r) => r.metric))) as Metric[];

  return (
    <>
      <BackLink href="/devices">Devices</BackLink>
      <PageHeader
        title={d.name}
        description={DEVICE_KINDS[d.kind]}
        actions={
          <div className="flex items-center gap-2">
            <StatusBadge status={d.status} label={DEVICE_STATUSES[d.status]} />
            {access.manage && !retired && !editing && (
              <Button variant="secondary" onClick={() => setEditing(true)}>
                Edit
              </Button>
            )}
          </div>
        }
      />
      <div className="space-y-6">
        {editing ? (
          <EditDevice device={d} onDone={() => setEditing(false)} />
        ) : (
          <Card>
            <Facts
              items={[
                ['Connection', <DeviceState key="s" device={d} />],
                ['Last reading', d.lastSeenAt ? formatDateTime(d.lastSeenAt) : 'Never'],
                [
                  'Tank',
                  d.tank ? (
                    <Link key="t" href={`/tanks/${d.tank.id}`} className="text-brand-700 hover:underline">
                      {d.tank.code} · {d.tank.name}
                    </Link>
                  ) : (
                    'Not placed'
                  ),
                ],
                ['Sends by', DEVICE_TRANSPORTS[d.transport]],
                ['"No data" after', `${d.staleAfterMinutes} minutes`],
                ['Firmware', <Firmware key="f" device={d} />],
                ['Manufacturer and model', [d.manufacturer, d.model].filter(Boolean).join(' ') || '—'],
                ['Serial number', d.serialNumber ?? '—'],
              ]}
            />
            {d.lastFault && (
              <p className="mt-4 text-sm text-ink-muted">
                Last refused reading: {d.lastFault.metric ? `${metricName(d.lastFault.metric)}, ` : ''}
                {(REJECT_REASONS as Record<string, string>)[d.lastFault.reason] ?? d.lastFault.reason} (
                {formatDateTime(d.lastFault.at)}).
              </p>
            )}
            {d.notes && <p className="mt-4 whitespace-pre-line text-sm text-ink-muted">{d.notes}</p>}
          </Card>
        )}

        <LatestReadings device={d} />

        {!retired && <DeviceOutputs device={d} />}
        {!retired && <DeviceSchedule device={d} />}
        <CommandLog device={d} />

        <Card title="Readings over time">
          <TelemetryChart deviceId={d.id} metrics={metrics} />
        </Card>

        {!retired && <Placement device={d} />}
        {!retired && <Connection device={d} />}
        <Calibrations device={d} />
      </div>
    </>
  );
}

/** The reported version against the approved one for its model (Settings › Firmware). */
function Firmware({ device: d }: { device: Device }) {
  const f = d.firmware;
  const tone = { approved: 'success', differs: 'warn', no_approval: 'neutral', unknown: 'neutral' } as const;
  return (
    <span className="flex flex-wrap items-center gap-2">
      <span>{f.reported ?? '—'}</span>
      {f.status !== 'unknown' && <Badge tone={tone[f.status]}>{FIRMWARE_STATUSES[f.status]}</Badge>}
      {f.status === 'differs' && f.approved && <span className="text-ink-muted">approved: {f.approved}</span>}
    </span>
  );
}

function EditDevice({ device: d, onDone }: { device: Device; onDone: () => void }) {
  const update = useDeviceUpdate(d.id);
  const [name, setName] = useState(d.name);
  const [manufacturer, setManufacturer] = useState(d.manufacturer ?? '');
  const [model, setModel] = useState(d.model ?? '');
  const [serialNumber, setSerialNumber] = useState(d.serialNumber ?? '');
  const [stale, setStale] = useState(String(d.staleAfterMinutes));
  const [notes, setNotes] = useState(d.notes ?? '');
  const [status, setStatus] = useState(d.status);
  const [error, setError] = useState<string | null>(null);
  const save = useMutation({
    mutationFn: () => {
      const minutes = Number(stale);
      if (!Number.isInteger(minutes) || minutes < 2 || minutes > 1440)
        throw new Error('"No data" after: enter whole minutes from 2 to 1440.');
      if (
        status === 'retired' &&
        !window.confirm(
          'Retiring is final: the device leaves its tank and its credential stops working. Retire it?',
        )
      )
        throw new Error('Not retired.');
      return api<Device>(`/devices/${d.id}`, {
        method: 'PATCH',
        body: {
          name: name.trim(),
          manufacturer: manufacturer.trim() || null,
          model: model.trim() || null,
          serialNumber: serialNumber.trim() || null,
          notes: notes.trim() || null,
          staleAfterMinutes: minutes,
          ...(status !== d.status ? { status } : {}),
        },
      });
    },
    onSuccess: (x) => {
      update(x);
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
    <Card title="Edit device">
      <form onSubmit={submit} className="space-y-4">
        <div className="grid gap-4 md:grid-cols-2">
          <Field label="Name">
            <Input value={name} required maxLength={80} onChange={(e) => setName(e.target.value)} />
          </Field>
          <Field label="Status" hint="A disabled device cannot sign in. Retired is final.">
            <Select value={status} onChange={(e) => setStatus(e.target.value as Device['status'])}>
              <option value="active">Active</option>
              <option value="disabled">Disabled</option>
              <option value="retired">Retired</option>
            </Select>
          </Field>
          <Field label="Manufacturer">
            <Input value={manufacturer} maxLength={80} onChange={(e) => setManufacturer(e.target.value)} />
          </Field>
          <Field label="Model">
            <Input value={model} maxLength={80} onChange={(e) => setModel(e.target.value)} />
          </Field>
          <Field label="Serial number">
            <Input value={serialNumber} maxLength={80} onChange={(e) => setSerialNumber(e.target.value)} />
          </Field>
          <Field label='"No data" after (minutes)'>
            <Input value={stale} inputMode="numeric" onChange={(e) => setStale(e.target.value)} />
          </Field>
        </div>
        <Field label="Notes">
          <Textarea value={notes} maxLength={1000} rows={3} onChange={(e) => setNotes(e.target.value)} />
        </Field>
        {error && <Alert>{error}</Alert>}
        <div className="flex gap-2">
          <Button type="submit" busy={save.isPending}>
            Save
          </Button>
          <Button type="button" variant="secondary" onClick={onDone}>
            Cancel
          </Button>
        </div>
      </form>
    </Card>
  );
}

function LatestReadings({ device: d }: { device: Device }) {
  return (
    <Card
      title="Latest readings"
      description="Judged against the tank's range: its species and water profile, or its override. Without published knowledge there is no reference range."
    >
      {d.latest.length === 0 ? (
        <EmptyState title="No readings yet">
          {d.credential
            ? 'Readings appear here once the device sends them.'
            : 'Issue a credential below so it can connect.'}
        </EmptyState>
      ) : (
        <Table head={['Reading', 'Value', 'Range', 'Judged', 'Sensor', 'Measured']}>
          {d.latest.map((r) => (
            <tr key={r.metric}>
              <Td>{metricName(r.metric)}</Td>
              <Td className="tabular-nums font-medium">{formatMetric(r.metric, r.value)}</Td>
              <Td className="text-ink-muted">
                {r.metric === 'leak' ? '—' : formatMetricRange(r.metric, r.rangeMin, r.rangeMax)}
              </Td>
              <Td>
                {r.metric === 'leak' ? (
                  <Badge tone={r.value >= 1 ? 'danger' : 'success'}>{r.value >= 1 ? 'Leak' : 'Dry'}</Badge>
                ) : (
                  <Badge tone={EVALUATION_TONES[r.evaluation]}>{EVALUATION_LABELS[r.evaluation]}</Badge>
                )}
              </Td>
              <Td>
                {r.metric === 'leak' ? (
                  '—'
                ) : r.verified ? (
                  <span className="text-ink-muted">Calibrated</span>
                ) : (
                  <Badge tone="warn">Not verified</Badge>
                )}
              </Td>
              <Td className="text-ink-muted">{formatDateTime(r.measuredAt)}</Td>
            </tr>
          ))}
        </Table>
      )}
    </Card>
  );
}

function Placement({ device: d }: { device: Device }) {
  const access = useIotAccess();
  const update = useDeviceUpdate(d.id);
  const tanks = useTanks(undefined, access.manage);
  const [tankId, setTankId] = useState(d.tank?.id ?? '');
  const [error, setError] = useState<string | null>(null);
  const move = useMutation({
    mutationFn: () =>
      api<Device>(`/devices/${d.id}/tank`, { method: 'PUT', body: { tankId: tankId || null } }),
    onSuccess: (x) => {
      setError(null);
      update(x);
    },
    onError: (e) => setError(failureMessage(e)),
  });
  return (
    <Card
      title="Placement"
      description="Each reading is filed under the tank the device was on when it was measured, so moving a device never moves its history."
    >
      {access.manage && (
        <div className="mb-4 flex flex-wrap items-end gap-3">
          <div className="w-72">
            <Field label="Tank">
              <Select value={tankId} onChange={(e) => setTankId(e.target.value)}>
                <option value="">Not on a tank</option>
                {(tanks.data?.items ?? []).map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.code} · {t.name}
                  </option>
                ))}
              </Select>
            </Field>
          </div>
          <Button
            variant="secondary"
            busy={move.isPending}
            disabled={tankId === (d.tank?.id ?? '')}
            onClick={() => move.mutate()}
          >
            {tankId ? 'Move here' : 'Take off its tank'}
          </Button>
        </div>
      )}
      {error && <Alert>{error}</Alert>}
      {d.assignments.length === 0 ? (
        <p className="text-sm text-ink-muted">Never placed on a tank.</p>
      ) : (
        <Table head={['Tank', 'From', 'Until', 'By']}>
          {d.assignments.map((a) => (
            <tr key={`${a.tank.id}-${a.from}`}>
              <Td>
                <Link href={`/tanks/${a.tank.id}`} className="hover:underline">
                  {a.tank.code} <span className="text-ink-muted">{a.tank.name}</span>
                </Link>
              </Td>
              <Td>{formatDateTime(a.from)}</Td>
              <Td>{a.to ? formatDateTime(a.to) : <Badge tone="brand">Now</Badge>}</Td>
              <Td className="text-ink-muted">{a.byName ?? '—'}</Td>
            </tr>
          ))}
        </Table>
      )}
    </Card>
  );
}

function CopyRow({ label, value }: { label: string; value: string | null }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="flex items-center justify-between gap-3 py-2">
      <div className="min-w-0">
        <p className="text-xs uppercase tracking-wide text-ink-muted">{label}</p>
        <p className="break-all font-mono text-sm">{value ?? 'Not configured on this server'}</p>
      </div>
      {value && (
        <Button
          type="button"
          variant="ghost"
          aria-label={`Copy ${label.toLowerCase()}`}
          onClick={() =>
            void navigator.clipboard.writeText(value).then(() => {
              setCopied(true);
              setTimeout(() => setCopied(false), 1500);
            })
          }
        >
          <Copy className="size-4" aria-hidden /> {copied ? 'Copied' : 'Copy'}
        </Button>
      )}
    </div>
  );
}

function Connection({ device: d }: { device: Device }) {
  const access = useIotAccess();
  const update = useDeviceUpdate(d.id);
  const qc = useQueryClient();
  const tenantId = useAuth().tenant?.tenant.id;
  const [issued, setIssued] = useState<IssuedCredential | null>(null);
  const [error, setError] = useState<string | null>(null);
  const issue = useMutation({
    mutationFn: () => {
      if (
        d.credential &&
        !window.confirm(
          'Issue a new secret? The current one stops working at once; the device needs the new one.',
        )
      )
        throw new Error('Kept the current secret.');
      return api<IssuedCredential>(`/devices/${d.id}/credentials`, { method: 'POST' });
    },
    onSuccess: (x) => {
      setError(null);
      setIssued(x);
      void qc.invalidateQueries({ queryKey: ['device', tenantId, d.id] });
    },
    onError: (e) => setError(failureMessage(e)),
  });
  const revoke = useMutation({
    mutationFn: () => {
      if (
        !window.confirm(
          'Revoke the secret? The device can no longer send readings until a new one is issued.',
        )
      )
        throw new Error('Not revoked.');
      return api<Device>(`/devices/${d.id}/credentials/revoke`, { method: 'POST' });
    },
    onSuccess: (x) => {
      setError(null);
      setIssued(null);
      update(x);
    },
    onError: (e) => setError(failureMessage(e)),
  });
  const c = d.connection;
  const rows: [string, string | null][] =
    d.transport === 'mqtt'
      ? [
          ['Broker', c.mqttUrl],
          ['Username and client id', c.username],
          ['Telemetry topic', c.telemetryTopic],
          ['Status topic', c.statusTopic],
        ]
      : [
          ['URL (POST, Basic authentication)', c.httpUrl],
          ['Username', c.username],
        ];
  return (
    <Card
      title="Connection"
      description='Readings are JSON: {"values": {"temperature": 25.4, "ph": 7.1}} in each metric’s unit, or {"readings": [{"metric", "value", "unit", "at"}]}.'
    >
      <div className="divide-y divide-line">
        {rows.map(([label, value]) => (
          <CopyRow key={label} label={label} value={value} />
        ))}
      </div>
      <div className="mt-4 space-y-3 border-t border-line pt-4">
        {issued && (
          <Alert kind="success">
            <p className="font-medium">New secret. Copy it now: it is not shown again.</p>
            <div className="mt-2 rounded-md bg-surface">
              <CopyRow label="Secret (password)" value={issued.secret} />
            </div>
          </Alert>
        )}
        {d.credential ? (
          <p className="text-sm">
            Secret ending in <span className="font-mono">…{d.credential.hint}</span>, issued{' '}
            {formatDateTime(d.credential.createdAt)}
            {d.credential.createdByName && ` by ${d.credential.createdByName}`}.{' '}
            <span className="text-ink-muted">
              {d.credential.lastUsedAt
                ? `Last used ${formatDateTime(d.credential.lastUsedAt)}.`
                : 'Not used yet.'}
            </span>
          </p>
        ) : (
          <p className="text-sm text-ink-muted">No secret: the device cannot connect.</p>
        )}
        {access.manage && (
          <div className="flex flex-wrap gap-2">
            <Button variant="secondary" busy={issue.isPending} onClick={() => issue.mutate()}>
              {d.credential ? 'Issue a new secret' : 'Issue a secret'}
            </Button>
            {d.credential && (
              <Button variant="danger" busy={revoke.isPending} onClick={() => revoke.mutate()}>
                Revoke
              </Button>
            )}
          </div>
        )}
        {error && <Alert>{error}</Alert>}
      </div>
    </Card>
  );
}

const CALIBRATABLE = (Object.keys(METRICS) as Metric[]).filter((m) => m !== 'leak');

function Calibrations({ device: d }: { device: Device }) {
  const access = useIotAccess();
  const tenantId = useAuth().tenant?.tenant.id;
  const qc = useQueryClient();
  const history = useQuery({
    queryKey: ['device-calibrations', tenantId, d.id],
    queryFn: () => api<{ items: CalibrationView[] }>(`/devices/${d.id}/calibrations`),
  });
  const seen = new Set(d.latest.map((r) => r.metric));
  const choices = [...CALIBRATABLE.filter((m) => seen.has(m)), ...CALIBRATABLE.filter((m) => !seen.has(m))];
  const [metric, setMetric] = useState<Metric>(choices[0] ?? 'temperature');
  const [reference, setReference] = useState('');
  const [measured, setMeasured] = useState('');
  const [at, setAt] = useState(nowLocalInput());
  const [dueOn, setDueOn] = useState('');
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const record = useMutation({
    mutationFn: () => {
      const num = (t: string, label: string) => {
        const clean = t.replace(/[,\s]/g, '');
        if (!/^-?\d+(\.\d+)?$/.test(clean)) throw new Error(`${label}: enter a number such as 7.0.`);
        return Number(clean);
      };
      return api<CalibrationView>(`/devices/${d.id}/calibrations`, {
        method: 'POST',
        body: {
          metric,
          referenceValue: num(reference, 'Reference value'),
          measuredValue: num(measured, 'Device reading'),
          calibratedAt: localToIso(at),
          dueOn: dueOn || null,
          note: note.trim() || undefined,
        },
      });
    },
    onSuccess: (c) => {
      setError(null);
      setReference('');
      setMeasured('');
      setNote('');
      setNotice(
        `Calibrated: later ${metricName(c.metric).toLowerCase()} readings are corrected by ${formatQty(c.offset)}.`,
      );
      void qc.invalidateQueries({ queryKey: ['device-calibrations', tenantId, d.id] });
      void qc.invalidateQueries({ queryKey: ['device', tenantId, d.id] });
    },
    onError: (e) => setError(failureMessage(e)),
  });
  function submit(e: FormEvent) {
    e.preventDefault();
    setNotice(null);
    setError(null);
    record.mutate();
  }
  const unit = METRICS[metric].unit;
  return (
    <Card
      title="Calibration"
      description="Compare the sensor with a reference solution or a trusted meter. The difference corrects every later reading; past its due date the sensor shows as not verified."
    >
      {access.calibrate && d.status !== 'retired' && (
        <form onSubmit={submit} className="mb-6 space-y-4 rounded-md border border-line bg-canvas p-4">
          <div className="grid gap-4 md:grid-cols-3">
            <Field label="Reading">
              <Select value={metric} onChange={(e) => setMetric(e.target.value as Metric)}>
                {choices.map((m) => (
                  <option key={m} value={m}>
                    {metricName(m)}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label={`Reference value (${unit})`} hint="The true value.">
              <Input
                value={reference}
                required
                inputMode="decimal"
                onChange={(e) => setReference(e.target.value)}
              />
            </Field>
            <Field
              label={`Device reading (${unit})`}
              hint="What the device read at the same time, uncorrected."
            >
              <Input
                value={measured}
                required
                inputMode="decimal"
                onChange={(e) => setMeasured(e.target.value)}
              />
            </Field>
            <Field label="Calibrated at">
              <Input type="datetime-local" value={at} onChange={(e) => setAt(e.target.value)} />
            </Field>
            <Field label="Calibrate again by" hint="Optional.">
              <Input type="date" value={dueOn} onChange={(e) => setDueOn(e.target.value)} />
            </Field>
            <Field label="Note">
              <Input value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} />
            </Field>
          </div>
          {error && <Alert>{error}</Alert>}
          {notice && <Alert kind="success">{notice}</Alert>}
          <Button type="submit" busy={record.isPending}>
            Record calibration
          </Button>
        </form>
      )}
      {history.isError ? (
        <Alert>{errorMessage(history.error)}</Alert>
      ) : history.isLoading ? (
        <Loading />
      ) : (history.data?.items ?? []).length === 0 ? (
        <p className="text-sm text-ink-muted">Never calibrated: its readings show as not verified.</p>
      ) : (
        <Table head={['Reading', 'Reference', 'Device read', 'Correction', 'When', 'Due', 'By']}>
          {history.data!.items.map((c) => (
            <tr key={c.id}>
              <Td>{metricName(c.metric)}</Td>
              <Td className="tabular-nums">{formatMetric(c.metric, c.referenceValue)}</Td>
              <Td className="tabular-nums">{formatMetric(c.metric, c.measuredValue)}</Td>
              <Td className="tabular-nums">
                {c.offset > 0 ? '+' : ''}
                {formatQty(c.offset)}
              </Td>
              <Td>{formatDateTime(c.calibratedAt)}</Td>
              <Td>
                {c.dueOn ? (
                  c.overdue ? (
                    <Badge tone="warn">Overdue {formatDate(c.dueOn)}</Badge>
                  ) : (
                    formatDate(c.dueOn)
                  )
                ) : (
                  '—'
                )}
              </Td>
              <Td className="text-ink-muted">
                {c.recordedByName ?? '—'}
                {c.note && <Note>{c.note}</Note>}
              </Td>
            </tr>
          ))}
        </Table>
      )}
    </Card>
  );
}

function Note({ children }: { children: ReactNode }) {
  return <span className="block text-xs">{children}</span>;
}
