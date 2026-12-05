'use client';

import Link from 'next/link';
import { type FormEvent, useEffect, useState } from 'react';
import { Alert, Button, Field, Input } from '@/components/ui';
import { api, ApiError, errorMessage } from '@/lib/api';

/**
 * First-run setup: creates the installation's first super admin. Needs the setup code the API
 * printed at start-up (or SETUP_TOKEN in production). The account must confirm its email, then
 * turn on two-step sign-in, before the control plane opens.
 */
export default function SetupPage() {
  const [needed, setNeeded] = useState<boolean | null>(null);
  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [done, setDone] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api<{ needed: boolean }>('/setup', { tenant: false })
      .then((r) => setNeeded(r.needed))
      .catch((e: unknown) => setError(errorMessage(e)));
  }, []);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setFieldErrors({});
    try {
      await api('/setup', { method: 'POST', body: { code, name, email, password }, tenant: false });
      setDone(true);
    } catch (err) {
      if (err instanceof ApiError && err.details) {
        setFieldErrors(Object.fromEntries(err.details.map((d) => [d.path, d.message])));
      } else setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  if (done) {
    return (
      <div className="space-y-4">
        <h1 className="text-lg font-semibold">Confirm your email</h1>
        <p className="text-sm text-ink-muted">
          We sent a link to <strong className="text-ink">{email}</strong>. Open it to confirm your address.
          Then sign in, turn on two-step sign-in under your account, and open the control plane.
        </p>
        <Link href="/sign-in" className="block text-sm text-brand-700 hover:underline">
          Go to sign in
        </Link>
      </div>
    );
  }

  if (needed === null) {
    return error ? <Alert>{error}</Alert> : <p className="text-sm text-ink-muted">Checking setup…</p>;
  }

  if (!needed) {
    return (
      <div className="space-y-4">
        <h1 className="text-lg font-semibold">Already set up</h1>
        <p className="text-sm text-ink-muted">
          This installation has a super admin. More staff are added by an administrator.
        </p>
        <Link href="/sign-in" className="block text-sm text-brand-700 hover:underline">
          Go to sign in
        </Link>
      </div>
    );
  }

  return (
    <form onSubmit={submit} className="space-y-4">
      <h1 className="text-lg font-semibold">Set up ABOS</h1>
      <p className="text-sm text-ink-muted">
        Create the super admin, who runs the control plane: plans, tenants and support access.
      </p>
      {error && <Alert>{error}</Alert>}
      <Field
        label="Setup code"
        hint="Printed in the API's log when it started, or the SETUP_TOKEN set on the server."
        error={fieldErrors.code}
      >
        <Input value={code} onChange={(e) => setCode(e.target.value)} autoComplete="off" required autoFocus />
      </Field>
      <Field label="Full name" error={fieldErrors.name}>
        <Input value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" required />
      </Field>
      <Field
        label="Email"
        hint="You will confirm it before the control plane opens."
        error={fieldErrors.email}
      >
        <Input
          type="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          autoComplete="email"
          required
        />
      </Field>
      <Field label="Password" hint="At least 12 characters." error={fieldErrors.password}>
        <Input
          type="password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          autoComplete="new-password"
          minLength={12}
          required
        />
      </Field>
      <Button type="submit" busy={busy} className="w-full">
        Create super admin
      </Button>
    </form>
  );
}
