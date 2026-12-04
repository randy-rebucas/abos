'use client';

import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useRef, useState } from 'react';
import { Alert, Loading } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';

function Verify() {
  const token = useSearchParams().get('token');
  const auth = useAuth();
  const [state, setState] = useState<'working' | 'done' | 'failed'>('working');
  const [error, setError] = useState<string | null>(null);
  const sent = useRef(false);

  useEffect(() => {
    if (sent.current) return;
    sent.current = true;
    if (!token) {
      setState('failed');
      setError('This link is incomplete.');
      return;
    }
    api('/auth/verify-email', { method: 'POST', body: { token }, tenant: false })
      .then(async () => {
        setState('done');
        if (auth.status === 'signed_in') await auth.reload();
      })
      .catch((e) => {
        setState('failed');
        setError(errorMessage(e));
      });
  }, [token, auth]);

  if (state === 'working') return <Loading label="Confirming your email" />;
  return (
    <div className="space-y-4">
      <h1 className="text-lg font-semibold">{state === 'done' ? 'Email confirmed' : 'Could not confirm'}</h1>
      {state === 'done' ? (
        <Alert kind="success">Your email address is confirmed.</Alert>
      ) : (
        <Alert>{error}</Alert>
      )}
      <Link href="/" className="block text-sm text-brand-700 hover:underline">
        Continue
      </Link>
    </div>
  );
}

export default function VerifyEmailPage() {
  return (
    <Suspense>
      <Verify />
    </Suspense>
  );
}
