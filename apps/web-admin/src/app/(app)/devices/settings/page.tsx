'use client';

import type { IotSettings } from '@abos/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useEffect, useState } from 'react';
import { Alert, Button, Card, Field, Input, Loading, PageHeader } from '@/components/ui';
import { api, errorMessage, failureMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';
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
    </>
  );
}
