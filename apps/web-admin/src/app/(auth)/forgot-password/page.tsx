'use client';

import Link from 'next/link';
import { type FormEvent, useState } from 'react';
import { Alert, Button, Field, Input } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';

export default function ForgotPasswordPage() {
  const [email, setEmail] = useState('');
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api('/auth/password-reset/request', { method: 'POST', body: { email }, tenant: false });
      setSent(true);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="space-y-4">
      <h1 className="text-lg font-semibold">Reset your password</h1>
      {sent ? (
        <Alert kind="success">
          If an account uses {email}, we sent it a reset link. It works for one hour.
        </Alert>
      ) : (
        <>
          <p className="text-sm text-ink-muted">
            Enter your email and we will send you a link to choose a new password.
          </p>
          {error && <Alert>{error}</Alert>}
          <Field label="Email">
            <Input
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              autoComplete="email"
              required
              autoFocus
            />
          </Field>
          <Button type="submit" busy={busy} className="w-full">
            Send reset link
          </Button>
        </>
      )}
      <Link href="/sign-in" className="block text-center text-sm text-brand-700 hover:underline">
        Back to sign in
      </Link>
    </form>
  );
}
