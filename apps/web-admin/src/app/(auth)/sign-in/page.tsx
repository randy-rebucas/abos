'use client';

import type { LoginResponse } from '@abos/contracts';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { type FormEvent, Suspense, useEffect, useState } from 'react';
import { SetupNotice } from '@/components/setup-notice';
import { Alert, Button, Field, Input } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';

/** Only same-site paths are followed after sign-in. */
function safeNext(next: string | null): string {
  return next && next.startsWith('/') && !next.startsWith('//') ? next : '/';
}

function SignInForm() {
  const auth = useAuth();
  const router = useRouter();
  const params = useSearchParams();
  const next = safeNext(params.get('next'));
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [mfaToken, setMfaToken] = useState<string | null>(null);
  const [code, setCode] = useState('');
  const [useRecovery, setUseRecovery] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (auth.status === 'signed_in') router.replace(next);
  }, [auth.status, next, router]);

  async function finish(res: LoginResponse) {
    if (res.mfaRequired) {
      setMfaToken(res.mfaToken);
      return;
    }
    await auth.signedIn(res.accessToken);
    router.replace(next);
  }

  async function submitPassword(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await finish(
        await api<LoginResponse>('/auth/login', { method: 'POST', body: { email, password }, tenant: false }),
      );
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  async function submitCode(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const body = useRecovery
        ? { mfaToken, recoveryCode: code }
        : { mfaToken, code: code.replace(/\s/g, '') };
      await finish(await api<LoginResponse>('/auth/mfa/verify', { method: 'POST', body, tenant: false }));
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  if (mfaToken) {
    return (
      <form onSubmit={submitCode} className="space-y-4">
        <div>
          <h1 className="text-lg font-semibold">Two-step verification</h1>
          <p className="mt-1 text-sm text-ink-muted">
            {useRecovery
              ? 'Enter one of your recovery codes.'
              : 'Enter the 6-digit code from your authenticator app.'}
          </p>
        </div>
        {error && <Alert>{error}</Alert>}
        <Field label={useRecovery ? 'Recovery code' : 'Code'}>
          <Input
            value={code}
            onChange={(e) => setCode(e.target.value)}
            autoComplete="one-time-code"
            inputMode={useRecovery ? 'text' : 'numeric'}
            autoFocus
            required
          />
        </Field>
        <Button type="submit" busy={busy} className="w-full">
          Verify
        </Button>
        <button
          type="button"
          className="w-full text-sm text-brand-700 hover:underline"
          onClick={() => {
            setUseRecovery(!useRecovery);
            setCode('');
          }}
        >
          {useRecovery ? 'Use an authenticator code' : 'Use a recovery code'}
        </button>
      </form>
    );
  }

  return (
    <form onSubmit={submitPassword} className="space-y-4">
      <h1 className="text-lg font-semibold">Sign in</h1>
      <SetupNotice />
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
      <Field label="Password">
        <Input
          type="password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          autoComplete="current-password"
          required
        />
      </Field>
      <Button type="submit" busy={busy} className="w-full">
        Sign in
      </Button>
      <div className="flex justify-between text-sm">
        <Link href="/forgot-password" className="text-brand-700 hover:underline">
          Forgot password?
        </Link>
        <Link
          href={`/sign-up${next !== '/' ? `?next=${encodeURIComponent(next)}` : ''}`}
          className="text-brand-700 hover:underline"
        >
          Create an account
        </Link>
      </div>
    </form>
  );
}

export default function SignInPage() {
  return (
    <Suspense>
      <SignInForm />
    </Suspense>
  );
}
