'use client';

import { DEVICE_KINDS, type Device, type DeviceKind } from '@abos/contracts';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useRouter } from 'next/navigation';
import { type FormEvent, useState } from 'react';
import { Alert, BackLink, Button, Card, Field, Input, PageHeader, Select, Textarea } from '@/components/ui';
import { api, failureMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { useIotAccess } from '@/lib/iot';
import { useTanks } from '@/lib/livestock';

export default function NewDevicePage() {
  const access = useIotAccess();
  const router = useRouter();
  const qc = useQueryClient();
  const tenantId = useAuth().tenant?.tenant.id;
  const tanks = useTanks();
  const [name, setName] = useState('');
  const [kind, setKind] = useState<DeviceKind>('sensor_node');
  const [transport, setTransport] = useState<'mqtt' | 'http'>('mqtt');
  const [manufacturer, setManufacturer] = useState('');
  const [model, setModel] = useState('');
  const [serialNumber, setSerialNumber] = useState('');
  const [stale, setStale] = useState('15');
  const [tankId, setTankId] = useState('');
  const [notes, setNotes] = useState('');
  const [error, setError] = useState<string | null>(null);

  const create = useMutation({
    mutationFn: () => {
      const minutes = Number(stale);
      if (!Number.isInteger(minutes) || minutes < 2 || minutes > 1440)
        throw new Error('"No data" after: enter whole minutes from 2 to 1440.');
      return api<Device>('/devices', {
        method: 'POST',
        body: {
          name: name.trim(),
          kind,
          transport,
          manufacturer: manufacturer.trim() || undefined,
          model: model.trim() || undefined,
          serialNumber: serialNumber.trim() || undefined,
          notes: notes.trim() || undefined,
          staleAfterMinutes: minutes,
          tankId: tankId || null,
        },
      });
    },
    onSuccess: (d) => {
      void qc.invalidateQueries({ queryKey: ['devices', tenantId] });
      router.push(`/devices/${d.id}`);
    },
    onError: (e) => setError(failureMessage(e)),
  });

  if (!access.manage) return <Alert>Your role does not include registering devices.</Alert>;

  function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    create.mutate();
  }

  return (
    <>
      <BackLink href="/devices">Devices</BackLink>
      <PageHeader
        title="Register a device"
        description="After registering, issue its credential on the device page. The secret is shown once."
      />
      <Card>
        <form onSubmit={submit} className="space-y-4">
          <div className="grid gap-4 md:grid-cols-2">
            <Field label="Name">
              <Input value={name} required maxLength={80} onChange={(e) => setName(e.target.value)} />
            </Field>
            <Field label="Kind">
              <Select value={kind} onChange={(e) => setKind(e.target.value as DeviceKind)}>
                {Object.entries(DEVICE_KINDS).map(([k, label]) => (
                  <option key={k} value={k}>
                    {label}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Sends readings by" hint="MQTT through the broker, or HTTPS posts to the API.">
              <Select value={transport} onChange={(e) => setTransport(e.target.value as 'mqtt' | 'http')}>
                <option value="mqtt">MQTT</option>
                <option value="http">HTTP</option>
              </Select>
            </Field>
            <Field
              label="Tank"
              hint="Readings are filed under the tank the device is on when they are measured."
            >
              <Select value={tankId} onChange={(e) => setTankId(e.target.value)}>
                <option value="">Not placed yet</option>
                {(tanks.data?.items ?? []).map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.code} · {t.name}
                  </option>
                ))}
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
            <Field
              label='"No data" after (minutes)'
              hint="Raise a no-data alert when nothing arrives for this long."
            >
              <Input value={stale} inputMode="numeric" onChange={(e) => setStale(e.target.value)} />
            </Field>
          </div>
          <Field label="Notes">
            <Textarea value={notes} maxLength={1000} rows={3} onChange={(e) => setNotes(e.target.value)} />
          </Field>
          {error && <Alert>{error}</Alert>}
          <Button type="submit" busy={create.isPending}>
            Register
          </Button>
        </form>
      </Card>
    </>
  );
}
