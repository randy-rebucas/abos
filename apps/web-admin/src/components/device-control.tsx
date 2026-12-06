'use client';

import {
  COMMAND_ACK_SECONDS,
  COMMAND_KINDS,
  COMMAND_STATUSES,
  type CommandStatus,
  type Device,
  type DeviceCommand,
  type DeviceConfig,
  type DeviceOutput,
  HARD_LIMITS,
  OPEN_COMMAND_STATUSES,
  OUTPUT_KINDS,
  type OutputKind,
  type SendCommandRequest,
} from '@abos/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useState } from 'react';
import { Alert, Badge, Button, Card, EmptyState, Field, Input, Select, Table, Td } from '@/components/ui';
import { api, errorMessage, failureMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { formatDateTime } from '@/lib/format';
import { useIotAccess } from '@/lib/iot';
import { useIdempotencyKey } from '@/lib/queries';

/**
 * Equipment on a controller device (Milestone 12b, ADR-042): its outputs with their safety limits,
 * commands that wait for the device's answer, the schedule the device runs itself, and the command log.
 * The API and the database check every limit again; nothing here is the safety check.
 */

const COMMAND_TONES: Record<CommandStatus, 'neutral' | 'brand' | 'success' | 'warn' | 'danger'> = {
  pending: 'neutral',
  sent: 'brand',
  acknowledged: 'success',
  rejected: 'danger',
  failed: 'danger',
  expired: 'warn',
};

const REASONS: Record<string, string> = {
  no_ack: `no answer within ${COMMAND_ACK_SECONDS} seconds`,
  superseded: 'replaced by a newer command',
  not_sent: 'the device did not collect it in time',
};

export function commandReason(c: Pick<DeviceCommand, 'reason'>): string | null {
  return c.reason ? (REASONS[c.reason] ?? c.reason) : null;
}

function CommandStatusBadge({ status }: { status: CommandStatus }) {
  return <Badge tone={COMMAND_TONES[status]}>{COMMAND_STATUSES[status]}</Badge>;
}

function useDeviceRefresh(deviceId: string) {
  const qc = useQueryClient();
  const tenantId = useAuth().tenant?.tenant.id;
  return () => {
    void qc.invalidateQueries({ queryKey: ['device', tenantId, deviceId] });
    void qc.invalidateQueries({ queryKey: ['device-commands', tenantId, deviceId] });
    void qc.invalidateQueries({ queryKey: ['device-config', tenantId, deviceId] });
  };
}

/** Follows one command until the device answers (or it fails), then refreshes the device. */
function useCommandWatch(deviceId: string, commandId: string | null) {
  const tenantId = useAuth().tenant?.tenant.id;
  const refresh = useDeviceRefresh(deviceId);
  return useQuery({
    queryKey: ['device-command', tenantId, commandId],
    enabled: !!commandId,
    queryFn: async () => {
      const c = await api<DeviceCommand>(`/device-commands/${commandId}`);
      if (!OPEN_COMMAND_STATUSES.includes(c.status)) refresh();
      return c;
    },
    refetchInterval: (q) =>
      q.state.data && !OPEN_COMMAND_STATUSES.includes(q.state.data.status) ? false : 2000,
  });
}

function limitsText(o: DeviceOutput): string {
  if (o.kind === 'light') return `Brightness up to ${o.maxBrightness}%`;
  if (o.kind === 'feeder') return `Up to ${o.maxPortions} per feeding, ${o.dailyPortions} a day`;
  return `At least ${o.minSwitchSeconds} s between switches`;
}

function stateText(o: DeviceOutput): string {
  if (!o.state || o.state.on === null) return o.kind === 'feeder' ? 'Ready' : 'Not reported';
  if (o.kind === 'light' && o.state.on && o.state.brightness !== null) return `On, ${o.state.brightness}%`;
  return o.state.on ? 'On' : 'Off';
}

export function DeviceOutputs({ device: d }: { device: Device }) {
  const access = useIotAccess();
  const auth = useAuth();
  const canCommand = access.inPlan && auth.can('iot.command.send') && d.status === 'active';
  const [adding, setAdding] = useState(false);
  const outputs = d.outputs.filter((o) => o.status === 'active');
  if (outputs.length === 0 && !access.manage) return null;
  return (
    <Card
      title="Equipment"
      description="Lights, feeders and pumps this device switches. Each command waits for the device to confirm it; a switch at the device always wins, and ABOS then sends nothing to that output."
      actions={
        access.manage && d.status !== 'retired' && !adding ? (
          <Button variant="secondary" onClick={() => setAdding(true)}>
            Add equipment
          </Button>
        ) : undefined
      }
    >
      <div className="space-y-4">
        {adding && <AddOutput deviceId={d.id} onDone={() => setAdding(false)} />}
        {outputs.length === 0 ? (
          <EmptyState title="No equipment">
            Add the outputs this device controls, with the keys it uses for them.
          </EmptyState>
        ) : (
          <ul className="divide-y divide-line">
            {outputs.map((o) => (
              <OutputRow key={o.id} device={d} output={o} canCommand={canCommand} />
            ))}
          </ul>
        )}
      </div>
    </Card>
  );
}

function OutputRow({
  device: d,
  output: o,
  canCommand,
}: {
  device: Device;
  output: DeviceOutput;
  canCommand: boolean;
}) {
  const access = useIotAccess();
  const [editing, setEditing] = useState(false);
  const overridden = o.state?.override === true;
  return (
    <li className="py-3">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="font-medium">
            {o.name}{' '}
            <span className="font-normal text-ink-muted">
              {OUTPUT_KINDS[o.kind]} · <span className="font-mono text-xs">{o.key}</span>
            </span>
          </p>
          <p className="text-sm text-ink-muted">
            {limitsText(o)}
            {o.kind === 'feeder' &&
              ` · ${o.portionsToday ?? 0} fed today, ${o.scheduledPortions ?? 0} scheduled a day`}
          </p>
        </div>
        <div className="flex items-center gap-2">
          {overridden && <Badge tone="warn">Manual switch at the device</Badge>}
          <span className="text-sm tabular-nums">{stateText(o)}</span>
          {access.manage && !editing && (
            <Button variant="ghost" onClick={() => setEditing(true)}>
              Edit
            </Button>
          )}
        </div>
      </div>
      {editing && <EditOutput deviceId={d.id} output={o} onDone={() => setEditing(false)} />}
      {canCommand && !editing && (
        <div className="mt-3">
          {overridden ? (
            <p className="text-sm text-ink-muted">
              Someone switched this output by hand at the device. Commands resume when the device reports the
              switch released.
            </p>
          ) : (
            <OutputControl device={d} output={o} />
          )}
        </div>
      )}
    </li>
  );
}

function OutputControl({ device: d, output: o }: { device: Device; output: DeviceOutput }) {
  const [key, renewKey] = useIdempotencyKey();
  const [commandId, setCommandId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const max = o.maxBrightness ?? HARD_LIMITS.light.maxBrightness.max;
  const [brightness, setBrightness] = useState(String(o.state?.brightness ?? max));
  const [portions, setPortions] = useState('1');
  const watch = useCommandWatch(d.id, commandId);
  const refresh = useDeviceRefresh(d.id);
  const send = useMutation({
    mutationFn: (body: SendCommandRequest) =>
      api<DeviceCommand>(`/devices/${d.id}/commands`, { method: 'POST', idempotencyKey: key, body }),
    onSuccess: (c) => {
      renewKey();
      setError(null);
      setCommandId(c.id);
      refresh();
    },
    onError: (e) => setError(failureMessage(e)),
  });
  const busy = send.isPending || (!!watch.data && OPEN_COMMAND_STATUSES.includes(watch.data.status));

  function light(on: boolean) {
    if (!on) return send.mutate({ kind: 'light.set', outputId: o.id, on: false });
    const b = Number(brightness);
    if (!Number.isInteger(b) || b < 1 || b > max)
      return setError(`Brightness: a whole number from 1 to ${max}.`);
    send.mutate({ kind: 'light.set', outputId: o.id, on: true, brightness: b });
  }
  function feed(e: FormEvent) {
    e.preventDefault();
    const n = Number(portions);
    const cap = o.maxPortions ?? 1;
    if (!Number.isInteger(n) || n < 1 || n > cap)
      return setError(`Portions: a whole number from 1 to ${cap}.`);
    send.mutate({ kind: 'feeder.dispense', outputId: o.id, portions: n });
  }
  function pump(on: boolean) {
    const text = on
      ? `Switch ${o.name} on?`
      : `Switch ${o.name} off? Water stops moving through it until someone switches it back on.`;
    if (!window.confirm(text)) return;
    send.mutate({ kind: 'pump.set', outputId: o.id, on });
  }

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-end gap-2">
        {o.kind === 'light' && (
          <>
            <div className="w-32">
              <Field label="Brightness (%)">
                <Input
                  value={brightness}
                  inputMode="numeric"
                  onChange={(e) => setBrightness(e.target.value)}
                />
              </Field>
            </div>
            <Button variant="secondary" busy={busy} onClick={() => light(true)}>
              Turn on
            </Button>
            <Button variant="secondary" disabled={busy} onClick={() => light(false)}>
              Turn off
            </Button>
          </>
        )}
        {o.kind === 'feeder' && (
          <form onSubmit={feed} className="flex items-end gap-2">
            <div className="w-32">
              <Field label="Portions">
                <Input value={portions} inputMode="numeric" onChange={(e) => setPortions(e.target.value)} />
              </Field>
            </div>
            <Button type="submit" variant="secondary" busy={busy}>
              Feed now
            </Button>
          </form>
        )}
        {o.kind === 'pump' && (
          <>
            <Button variant="secondary" busy={busy} onClick={() => pump(true)}>
              Switch on
            </Button>
            <Button variant="danger" disabled={busy} onClick={() => pump(false)}>
              Switch off
            </Button>
          </>
        )}
      </div>
      {watch.data && (
        <p className="flex flex-wrap items-center gap-2 text-sm text-ink-muted" aria-live="polite">
          Last command: <CommandStatusBadge status={watch.data.status} />
          {commandReason(watch.data)}
        </p>
      )}
      {error && <Alert>{error}</Alert>}
    </div>
  );
}

function AddOutput({ deviceId, onDone }: { deviceId: string; onDone: () => void }) {
  const refresh = useDeviceRefresh(deviceId);
  const [kind, setKind] = useState<OutputKind>('light');
  const [key, setKey] = useState('');
  const [name, setName] = useState('');
  const [limitA, setLimitA] = useState('');
  const [limitB, setLimitB] = useState('');
  const [error, setError] = useState<string | null>(null);
  const save = useMutation({
    mutationFn: () => {
      const num = (v: string, fallback: number) => (v.trim() === '' ? fallback : Number(v));
      const body =
        kind === 'light'
          ? {
              kind,
              key: key.trim(),
              name: name.trim(),
              maxBrightness: num(limitA, HARD_LIMITS.light.maxBrightness.default),
            }
          : kind === 'feeder'
            ? {
                kind,
                key: key.trim(),
                name: name.trim(),
                maxPortions: num(limitA, HARD_LIMITS.feeder.maxPortions.default),
                dailyPortions: num(limitB, HARD_LIMITS.feeder.dailyPortions.default),
              }
            : {
                kind,
                key: key.trim(),
                name: name.trim(),
                minSwitchSeconds: num(limitA, HARD_LIMITS.pump.minSwitchSeconds.default),
              };
      return api<DeviceOutput>(`/devices/${deviceId}/outputs`, { method: 'POST', body });
    },
    onSuccess: () => {
      refresh();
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
    <form onSubmit={submit} className="space-y-3 rounded-md border border-line p-4">
      <div className="grid gap-3 md:grid-cols-3">
        <Field label="Kind">
          <Select
            value={kind}
            onChange={(e) => {
              setKind(e.target.value as OutputKind);
              setLimitA('');
              setLimitB('');
            }}
          >
            {Object.entries(OUTPUT_KINDS).map(([k, label]) => (
              <option key={k} value={k}>
                {label}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Key" hint="The device's own name for it, such as light1.">
          <Input value={key} required maxLength={32} onChange={(e) => setKey(e.target.value)} />
        </Field>
        <Field label="Name">
          <Input value={name} required maxLength={80} onChange={(e) => setName(e.target.value)} />
        </Field>
        <LimitFields kind={kind} a={limitA} b={limitB} setA={setLimitA} setB={setLimitB} />
      </div>
      {error && <Alert>{error}</Alert>}
      <div className="flex gap-2">
        <Button type="submit" busy={save.isPending}>
          Add
        </Button>
        <Button type="button" variant="secondary" onClick={onDone}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

function LimitFields({
  kind,
  a,
  b,
  setA,
  setB,
}: {
  kind: OutputKind;
  a: string;
  b: string;
  setA: (v: string) => void;
  setB: (v: string) => void;
}) {
  if (kind === 'light') {
    const l = HARD_LIMITS.light.maxBrightness;
    return (
      <Field label="Highest brightness (%)" hint={`${l.min}–${l.max}`}>
        <Input
          value={a}
          placeholder={String(l.default)}
          inputMode="numeric"
          onChange={(e) => setA(e.target.value)}
        />
      </Field>
    );
  }
  if (kind === 'feeder') {
    const p = HARD_LIMITS.feeder.maxPortions;
    const dl = HARD_LIMITS.feeder.dailyPortions;
    return (
      <>
        <Field label="Portions per feeding, at most" hint={`${p.min}–${p.max}`}>
          <Input
            value={a}
            placeholder={String(p.default)}
            inputMode="numeric"
            onChange={(e) => setA(e.target.value)}
          />
        </Field>
        <Field label="Portions per day, at most" hint={`${dl.min}–${dl.max}, scheduled feedings included`}>
          <Input
            value={b}
            placeholder={String(dl.default)}
            inputMode="numeric"
            onChange={(e) => setB(e.target.value)}
          />
        </Field>
      </>
    );
  }
  const s = HARD_LIMITS.pump.minSwitchSeconds;
  return (
    <Field label="Seconds between switches, at least" hint={`${s.min}–${s.max}`}>
      <Input
        value={a}
        placeholder={String(s.default)}
        inputMode="numeric"
        onChange={(e) => setA(e.target.value)}
      />
    </Field>
  );
}

function EditOutput({
  deviceId,
  output: o,
  onDone,
}: {
  deviceId: string;
  output: DeviceOutput;
  onDone: () => void;
}) {
  const refresh = useDeviceRefresh(deviceId);
  const [name, setName] = useState(o.name);
  const first =
    o.kind === 'light' ? o.maxBrightness : o.kind === 'feeder' ? o.maxPortions : o.minSwitchSeconds;
  const [a, setA] = useState(String(first ?? ''));
  const [b, setB] = useState(String(o.dailyPortions ?? ''));
  const [error, setError] = useState<string | null>(null);
  const save = useMutation({
    mutationFn: (remove: boolean) => {
      if (remove) {
        if (!window.confirm(`Remove ${o.name}? Its commands stay in the log; this cannot be undone.`))
          throw new Error('Kept.');
        return api(`/devices/${deviceId}/outputs/${o.id}`, { method: 'PATCH', body: { status: 'removed' } });
      }
      const body: Record<string, unknown> = { name: name.trim() };
      if (o.kind === 'light') body.maxBrightness = Number(a);
      if (o.kind === 'feeder') Object.assign(body, { maxPortions: Number(a), dailyPortions: Number(b) });
      if (o.kind === 'pump') body.minSwitchSeconds = Number(a);
      return api(`/devices/${deviceId}/outputs/${o.id}`, { method: 'PATCH', body });
    },
    onSuccess: () => {
      refresh();
      onDone();
    },
    onError: (e) => setError(failureMessage(e)),
  });
  function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    save.mutate(false);
  }
  return (
    <form onSubmit={submit} className="mt-3 space-y-3 rounded-md border border-line p-4">
      <div className="grid gap-3 md:grid-cols-3">
        <Field label="Name">
          <Input value={name} required maxLength={80} onChange={(e) => setName(e.target.value)} />
        </Field>
        <LimitFields kind={o.kind} a={a} b={b} setA={setA} setB={setB} />
      </div>
      {error && <Alert>{error}</Alert>}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" busy={save.isPending}>
          Save
        </Button>
        <Button type="button" variant="secondary" onClick={onDone}>
          Cancel
        </Button>
        <Button type="button" variant="danger" onClick={() => save.mutate(true)}>
          Remove
        </Button>
      </div>
    </form>
  );
}

// Schedule --------------------------------------------------------------------------------------------

type LightRow = { outputId: string; on: string; off: string; brightness: string };
type FeedRow = { outputId: string; at: string; portions: string };

export function DeviceSchedule({ device: d }: { device: Device }) {
  const auth = useAuth();
  const tenantId = auth.tenant?.tenant.id;
  const lights = d.outputs.filter((o) => o.status === 'active' && o.kind === 'light');
  const feeders = d.outputs.filter((o) => o.status === 'active' && o.kind === 'feeder');
  const doc = useQuery({
    queryKey: ['device-config', tenantId, d.id],
    queryFn: () => api<DeviceConfig>(`/devices/${d.id}/config`),
    enabled: lights.length + feeders.length > 0,
    refetchInterval: (q) =>
      q.state.data?.delivery && OPEN_COMMAND_STATUSES.includes(q.state.data.delivery) ? 3000 : false,
  });
  const [editing, setEditing] = useState(false);
  if (lights.length + feeders.length === 0) return null;
  const c = doc.data;
  const names = new Map(d.outputs.map((o) => [o.id, o.name]));
  const canEdit = auth.has('iot') && auth.can('iot.command.send') && d.status === 'active';
  const inSync = c?.version !== null && c?.version === c?.appliedVersion;

  return (
    <Card
      title="Schedule"
      description="Light times and feedings run on the device itself, so they continue if its connection drops. Feedings count towards the feeder's daily limit."
      actions={
        canEdit && c && !editing ? (
          <Button variant="secondary" onClick={() => setEditing(true)}>
            Edit schedule
          </Button>
        ) : undefined
      }
    >
      {doc.isLoading ? (
        <p className="text-sm text-ink-muted">Loading…</p>
      ) : doc.isError || !c ? (
        <Alert>{errorMessage(doc.error)}</Alert>
      ) : editing ? (
        <ScheduleEditor
          device={d}
          config={c}
          lights={lights}
          feeders={feeders}
          onDone={() => setEditing(false)}
        />
      ) : (
        <div className="space-y-4">
          <p className="flex flex-wrap items-center gap-2 text-sm">
            {c.version === null ? (
              'No schedule sent yet.'
            ) : (
              <>
                Version {c.version}
                {c.createdByName ? `, by ${c.createdByName}` : ''}
                {c.createdAt ? ` on ${formatDateTime(c.createdAt)}` : ''}.
                {inSync ? (
                  <Badge tone="success">Running on the device</Badge>
                ) : (
                  <>
                    {c.delivery && <CommandStatusBadge status={c.delivery} />}
                    <span className="text-ink-muted">
                      The device runs{' '}
                      {c.appliedVersion === null ? 'no version yet' : `version ${c.appliedVersion}`}.
                    </span>
                  </>
                )}
              </>
            )}
            {c.timezone && <span className="text-ink-muted">Times are {c.timezone}.</span>}
          </p>
          {c.lights.length > 0 && (
            <Table head={['Light', 'On', 'Off', 'Brightness']}>
              {c.lights.map((l, i) => (
                <tr key={`l${i}`}>
                  <Td>{names.get(l.outputId) ?? l.outputKey}</Td>
                  <Td className="tabular-nums">{l.on}</Td>
                  <Td className="tabular-nums">{l.off}</Td>
                  <Td className="tabular-nums">{l.brightness}%</Td>
                </tr>
              ))}
            </Table>
          )}
          {c.feedings.length > 0 && (
            <Table head={['Feeder', 'At', 'Portions']}>
              {c.feedings.map((f, i) => (
                <tr key={`f${i}`}>
                  <Td>{names.get(f.outputId) ?? f.outputKey}</Td>
                  <Td className="tabular-nums">{f.at}</Td>
                  <Td className="tabular-nums">{f.portions}</Td>
                </tr>
              ))}
            </Table>
          )}
        </div>
      )}
    </Card>
  );
}

function ScheduleEditor({
  device: d,
  config: c,
  lights,
  feeders,
  onDone,
}: {
  device: Device;
  config: DeviceConfig;
  lights: DeviceOutput[];
  feeders: DeviceOutput[];
  onDone: () => void;
}) {
  const qc = useQueryClient();
  const tenantId = useAuth().tenant?.tenant.id;
  const refresh = useDeviceRefresh(d.id);
  const [key, renewKey] = useIdempotencyKey();
  const [lightRows, setLightRows] = useState<LightRow[]>(
    c.lights.map((l) => ({ outputId: l.outputId, on: l.on, off: l.off, brightness: String(l.brightness) })),
  );
  const [feedRows, setFeedRows] = useState<FeedRow[]>(
    c.feedings.map((f) => ({ outputId: f.outputId, at: f.at, portions: String(f.portions) })),
  );
  const [error, setError] = useState<string | null>(null);
  const save = useMutation({
    mutationFn: () =>
      api<DeviceConfig>(`/devices/${d.id}/config`, {
        method: 'PUT',
        idempotencyKey: key,
        body: {
          lights: lightRows.map((l) => ({ ...l, brightness: Number(l.brightness) })),
          feedings: feedRows.map((f) => ({ ...f, portions: Number(f.portions) })),
        },
      }),
    onSuccess: (x) => {
      renewKey();
      qc.setQueryData(['device-config', tenantId, d.id], x);
      refresh();
      onDone();
    },
    onError: (e) => setError(failureMessage(e)),
  });
  const set = <T,>(rows: T[], i: number, patch: Partial<T>) =>
    rows.map((r, j) => (j === i ? { ...r, ...patch } : r));
  function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    save.mutate();
  }
  return (
    <form onSubmit={submit} className="space-y-5">
      {lights.length > 0 && (
        <fieldset className="space-y-2">
          <legend className="text-sm font-medium">Lights</legend>
          {lightRows.map((l, i) => (
            <div key={i} className="flex flex-wrap items-end gap-2">
              <Field label="Light">
                <Select
                  value={l.outputId}
                  onChange={(e) => setLightRows(set(lightRows, i, { outputId: e.target.value }))}
                >
                  {lights.map((o) => (
                    <option key={o.id} value={o.id}>
                      {o.name}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label="On at">
                <Input
                  type="time"
                  value={l.on}
                  required
                  onChange={(e) => setLightRows(set(lightRows, i, { on: e.target.value }))}
                />
              </Field>
              <Field label="Off at">
                <Input
                  type="time"
                  value={l.off}
                  required
                  onChange={(e) => setLightRows(set(lightRows, i, { off: e.target.value }))}
                />
              </Field>
              <div className="w-28">
                <Field label="Brightness (%)">
                  <Input
                    value={l.brightness}
                    inputMode="numeric"
                    onChange={(e) => setLightRows(set(lightRows, i, { brightness: e.target.value }))}
                  />
                </Field>
              </div>
              <Button
                type="button"
                variant="ghost"
                onClick={() => setLightRows(lightRows.filter((_, j) => j !== i))}
              >
                Remove
              </Button>
            </div>
          ))}
          <Button
            type="button"
            variant="secondary"
            onClick={() =>
              setLightRows([
                ...lightRows,
                {
                  outputId: lights[0]!.id,
                  on: '08:00',
                  off: '20:00',
                  brightness: String(lights[0]!.maxBrightness ?? 100),
                },
              ])
            }
          >
            Add light period
          </Button>
        </fieldset>
      )}
      {feeders.length > 0 && (
        <fieldset className="space-y-2">
          <legend className="text-sm font-medium">Feedings</legend>
          {feedRows.map((f, i) => (
            <div key={i} className="flex flex-wrap items-end gap-2">
              <Field label="Feeder">
                <Select
                  value={f.outputId}
                  onChange={(e) => setFeedRows(set(feedRows, i, { outputId: e.target.value }))}
                >
                  {feeders.map((o) => (
                    <option key={o.id} value={o.id}>
                      {o.name}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label="At">
                <Input
                  type="time"
                  value={f.at}
                  required
                  onChange={(e) => setFeedRows(set(feedRows, i, { at: e.target.value }))}
                />
              </Field>
              <div className="w-28">
                <Field label="Portions">
                  <Input
                    value={f.portions}
                    inputMode="numeric"
                    onChange={(e) => setFeedRows(set(feedRows, i, { portions: e.target.value }))}
                  />
                </Field>
              </div>
              <Button
                type="button"
                variant="ghost"
                onClick={() => setFeedRows(feedRows.filter((_, j) => j !== i))}
              >
                Remove
              </Button>
            </div>
          ))}
          <Button
            type="button"
            variant="secondary"
            onClick={() =>
              setFeedRows([...feedRows, { outputId: feeders[0]!.id, at: '09:00', portions: '1' }])
            }
          >
            Add feeding
          </Button>
        </fieldset>
      )}
      {error && <Alert>{error}</Alert>}
      <div className="flex gap-2">
        <Button type="submit" busy={save.isPending}>
          Send to the device
        </Button>
        <Button type="button" variant="secondary" onClick={onDone}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

// Command log -----------------------------------------------------------------------------------------

function describeCommand(c: DeviceCommand): string {
  const p = c.params;
  if (c.kind === 'light.set')
    return p.on ? `On${typeof p.brightness === 'number' ? `, ${p.brightness}%` : ''}` : 'Off';
  if (c.kind === 'pump.set') return p.on ? 'On' : 'Off';
  if (c.kind === 'feeder.dispense') return `${String(p.portions)} portion${p.portions === 1 ? '' : 's'}`;
  return `Version ${String(p.version)}`;
}

export function CommandLog({ device: d }: { device: Device }) {
  const tenantId = useAuth().tenant?.tenant.id;
  const doc = useQuery({
    queryKey: ['device-commands', tenantId, d.id],
    queryFn: () => api<{ items: DeviceCommand[] }>(`/devices/${d.id}/commands?limit=20`),
    enabled: d.outputs.length > 0,
    refetchInterval: (q) =>
      q.state.data?.items.some((c) => OPEN_COMMAND_STATUSES.includes(c.status)) ? 3000 : 30_000,
  });
  if (d.outputs.length === 0) return null;
  return (
    <Card title="Commands" description="The latest 20, newest first. Every command is kept.">
      {doc.isLoading ? (
        <p className="text-sm text-ink-muted">Loading…</p>
      ) : doc.isError || !doc.data ? (
        <Alert>{errorMessage(doc.error)}</Alert>
      ) : doc.data.items.length === 0 ? (
        <EmptyState title="No commands yet" />
      ) : (
        <Table head={['When', 'Equipment', 'Command', 'From', 'Result']}>
          {doc.data.items.map((c) => (
            <tr key={c.id}>
              <Td className="text-ink-muted">{formatDateTime(c.createdAt)}</Td>
              <Td>{c.output?.name ?? 'Whole device'}</Td>
              <Td>
                {COMMAND_KINDS[c.kind]}: {describeCommand(c)}
              </Td>
              <Td className="text-ink-muted">
                {c.source === 'automation' ? 'Leak rule' : (c.requestedByName ?? '—')}
              </Td>
              <Td>
                <span className="flex flex-wrap items-center gap-2">
                  <CommandStatusBadge status={c.status} />
                  {commandReason(c) && <span className="text-xs text-ink-muted">{commandReason(c)}</span>}
                </span>
              </Td>
            </tr>
          ))}
        </Table>
      )}
    </Card>
  );
}
