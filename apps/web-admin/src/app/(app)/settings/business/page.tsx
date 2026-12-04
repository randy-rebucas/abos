'use client';

import { type FormEvent, useEffect, useState } from 'react';
import { Alert, Button, Card, Field, Input, PageHeader } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';

export default function BusinessSettingsPage() {
  const auth = useAuth();
  const t = auth.tenant?.tenant;
  const [form, setForm] = useState({ name: '', country: '', baseCurrency: '', timezone: '' });
  const [message, setMessage] = useState<{ kind: 'error' | 'success'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const canEdit = auth.can('tenant.settings.manage');

  useEffect(() => {
    if (t) setForm({ name: t.name, country: t.country, baseCurrency: t.baseCurrency, timezone: t.timezone });
  }, [t]);
  if (!t) return null;

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setMessage(null);
    try {
      await api(`/tenants/${t!.id}/settings`, { method: 'PATCH', body: form, tenant: false });
      await auth.reload();
      setMessage({ kind: 'success', text: 'Settings saved.' });
    } catch (err) {
      setMessage({ kind: 'error', text: errorMessage(err) });
    } finally {
      setBusy(false);
    }
  }

  const set = (k: keyof typeof form) => (e: { target: { value: string } }) =>
    setForm({ ...form, [k]: e.target.value });

  return (
    <>
      <PageHeader title="Business" description={`Web address: ${t.slug}. It cannot be changed.`} />
      <Card>
        <form onSubmit={submit} className="grid max-w-xl gap-4">
          {message && <Alert kind={message.kind}>{message.text}</Alert>}
          <Field label="Business name">
            <Input value={form.name} onChange={set('name')} disabled={!canEdit} required />
          </Field>
          <div className="grid gap-4 sm:grid-cols-3">
            <Field label="Country" hint="ISO code, e.g. PH">
              <Input
                value={form.country}
                onChange={set('country')}
                maxLength={2}
                disabled={!canEdit}
                required
              />
            </Field>
            <Field label="Currency" hint="ISO code, e.g. PHP">
              <Input
                value={form.baseCurrency}
                onChange={set('baseCurrency')}
                maxLength={3}
                disabled={!canEdit}
                required
              />
            </Field>
            <Field label="Time zone">
              <Input value={form.timezone} onChange={set('timezone')} disabled={!canEdit} required />
            </Field>
          </div>
          {canEdit ? (
            <div>
              <Button type="submit" busy={busy}>
                Save
              </Button>
            </div>
          ) : (
            <p className="text-sm text-ink-muted">
              You can view these settings. Changing them needs the business settings permission.
            </p>
          )}
        </form>
      </Card>
    </>
  );
}
