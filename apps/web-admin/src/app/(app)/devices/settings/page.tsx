'use client';

import type { FirmwareApproval, IotSettings } from '@abos/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useEffect, useState } from 'react';
import {
  Alert,
  Button,
  Card,
  EmptyState,
  Field,
  Input,
  Loading,
  PageHeader,
  Table,
  Td,
} from '@/components/ui';
import { api, errorMessage, failureMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { formatDateTime } from '@/lib/format';
import { useIotAccess } from '@/lib/iot';

const FIELDS = [
  {
    key: 'confirmReadings',
    label: 'Consecutive readings',
    hint: 'Readings in a row from one sensor, outside the range, that confirm it (2 to 10).',
    min: 2,
    max: 10,
  },
  {
    key: 'secondSensorMinutes',
    label: 'Second sensor within (minutes)',
    hint: 'Another sensor on the same tank, also outside, confirms it when its reading is this recent (1 to 120).',
    min: 1,
    max: 120,
  },
  {
    key: 'manualTestMinutes',
    label: 'Water test within (minutes)',
    hint: "A person's water test, also outside, confirms it when it is this recent (10 to 1440).",
    min: 10,
    max: 1440,
  },
] as const;

export default function IotSettingsPage() {
  const access = useIotAccess();
  const tenantId = useAuth().tenant?.tenant.id;
  const qc = useQueryClient();
  const doc = useQuery({
    queryKey: ['iot-settings', tenantId],
    queryFn: () => api<IotSettings>('/iot/settings'),
  });
  const [draft, setDraft] = useState<Record<keyof IotSettings, string> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  useEffect(() => {
    if (doc.data && !draft)
      setDraft({
        confirmReadings: String(doc.data.confirmReadings),
        secondSensorMinutes: String(doc.data.secondSensorMinutes),
        manualTestMinutes: String(doc.data.manualTestMinutes),
      });
  }, [doc.data, draft]);
  const save = useMutation({
    mutationFn: () => {
      const body = {} as IotSettings;
      for (const f of FIELDS) {
        const n = Number(draft![f.key]);
        if (!Number.isInteger(n) || n < f.min || n > f.max)
          throw new Error(`${f.label}: enter a whole number from ${f.min} to ${f.max}.`);
        body[f.key] = n;
      }
      return api<IotSettings>('/iot/settings', { method: 'PUT', body });
    },
    onSuccess: (s) => {
      qc.setQueryData(['iot-settings', tenantId], s);
      setError(null);
      setNotice('Saved. New readings are judged with these settings.');
    },
    onError: (e) => setError(failureMessage(e)),
  });

  if (doc.isLoading || (doc.data && !draft)) return <Loading />;
  if (doc.isError || !draft) return <Alert>{errorMessage(doc.error)}</Alert>;

  function submit(e: FormEvent) {
    e.preventDefault();
    setNotice(null);
    save.mutate();
  }

  return (
    <>
      <PageHeader
        title="Alert confirmation"
        description="ABOS never opens an alert from one reading. A reading outside the range opens an alert only when one of these confirms it. A leak needs the same confirmation; a device going quiet opens a no-data alert after its own interval."
      />
      <Card>
        <form onSubmit={submit} className="space-y-4">
          <div className="grid gap-4 md:grid-cols-3">
            {FIELDS.map((f) => (
              <Field key={f.key} label={f.label} hint={f.hint}>
                <Input
                  value={draft[f.key]}
                  inputMode="numeric"
                  disabled={!access.manage}
                  onChange={(e) => setDraft({ ...draft, [f.key]: e.target.value })}
                />
              </Field>
            ))}
          </div>
          {error && <Alert>{error}</Alert>}
          {notice && <Alert kind="success">{notice}</Alert>}
          {access.manage ? (
            <Button type="submit" busy={save.isPending}>
              Save
            </Button>
          ) : (
            <p className="text-sm text-ink-muted">Only members who manage devices can change these.</p>
          )}
        </form>
      </Card>
      <div className="mt-6">
        <FirmwareApprovals />
      </div>
    </>
  );
}

/**
 * The firmware version approved for each manufacturer and model (Milestone 12b, ADR-042). ABOS does not
 * update firmware; it records what each device reports and shows where it differs from the approved one.
 */
function FirmwareApprovals() {
  const access = useIotAccess();
  const tenantId = useAuth().tenant?.tenant.id;
  const qc = useQueryClient();
  const doc = useQuery({
    queryKey: ['iot-firmware', tenantId],
    queryFn: () => api<{ items: FirmwareApproval[] }>('/iot/firmware'),
  });
  const [manufacturer, setManufacturer] = useState('');
  const [model, setModel] = useState('');
  const [version, setVersion] = useState('');
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | null>(null);
  const done = (x: { items: FirmwareApproval[] }) => {
    qc.setQueryData(['iot-firmware', tenantId], x);
    void qc.invalidateQueries({ queryKey: ['device', tenantId] });
    setError(null);
  };
  const save = useMutation({
    mutationFn: () =>
      api<{ items: FirmwareApproval[] }>('/iot/firmware', {
        method: 'PUT',
        body: {
          manufacturer: manufacturer.trim(),
          model: model.trim(),
          version: version.trim(),
          note: note.trim() || null,
        },
      }),
    onSuccess: (x) => {
      done(x);
      setManufacturer('');
      setModel('');
      setVersion('');
      setNote('');
    },
    onError: (e) => setError(failureMessage(e)),
  });
  const remove = useMutation({
    mutationFn: (a: FirmwareApproval) => {
      if (!window.confirm(`Stop approving ${a.version} for ${a.manufacturer} ${a.model}?`))
        throw new Error('Kept.');
      return api<{ items: FirmwareApproval[] }>(`/iot/firmware/${a.id}`, { method: 'DELETE' });
    },
    onSuccess: done,
    onError: (e) => setError(failureMessage(e)),
  });
  function submit(e: FormEvent) {
    e.preventDefault();
    save.mutate();
  }
  return (
    <Card
      title="Approved firmware"
      description="The version you have checked for each device model. Device pages show when a device reports a different one. ABOS does not install firmware."
    >
      <div className="space-y-4">
        {doc.isLoading ? (
          <Loading />
        ) : doc.isError || !doc.data ? (
          <Alert>{errorMessage(doc.error)}</Alert>
        ) : doc.data.items.length === 0 ? (
          <EmptyState title="No approved versions">
            Devices show their reported version without a comparison until one is approved for their model.
          </EmptyState>
        ) : (
          <Table head={['Manufacturer and model', 'Approved version', 'Devices on it', 'Approved', '']}>
            {doc.data.items.map((a) => (
              <tr key={a.id}>
                <Td>
                  {a.manufacturer} {a.model}
                  {a.note && <span className="block text-xs text-ink-muted">{a.note}</span>}
                </Td>
                <Td className="font-mono text-sm">{a.version}</Td>
                <Td className="tabular-nums">
                  {a.onApproved} of {a.devices}
                </Td>
                <Td className="text-ink-muted">
                  {formatDateTime(a.approvedAt)}
                  {a.approvedByName ? `, ${a.approvedByName}` : ''}
                </Td>
                <Td>
                  {access.manage && (
                    <Button variant="ghost" onClick={() => remove.mutate(a)}>
                      Remove
                    </Button>
                  )}
                </Td>
              </tr>
            ))}
          </Table>
        )}
        {access.manage && (
          <form onSubmit={submit} className="space-y-3">
            <div className="grid gap-3 md:grid-cols-4">
              <Field label="Manufacturer">
                <Input
                  value={manufacturer}
                  required
                  maxLength={80}
                  onChange={(e) => setManufacturer(e.target.value)}
                />
              </Field>
              <Field label="Model">
                <Input value={model} required maxLength={80} onChange={(e) => setModel(e.target.value)} />
              </Field>
              <Field label="Version" hint="Compared exactly with what the device reports.">
                <Input value={version} required maxLength={40} onChange={(e) => setVersion(e.target.value)} />
              </Field>
              <Field label="Note">
                <Input value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} />
              </Field>
            </div>
            <Button type="submit" variant="secondary" busy={save.isPending}>
              Approve version
            </Button>
          </form>
        )}
        {error && <Alert>{error}</Alert>}
      </div>
    </Card>
  );
}
