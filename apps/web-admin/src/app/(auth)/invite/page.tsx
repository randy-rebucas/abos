'use client';

import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useState } from 'react';
import { Alert, Button, Loading } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';

interface Preview {
  tenantName: string;
  email: string;
  expiresAt: string;
}

function Invite() {
  const token = useSearchParams().get('token') ?? '';
  const auth = useAuth();
  const router = useRouter();
  const [preview, setPreview] = useState<Preview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const here = `/invite?token=${encodeURIComponent(token)}`;

  useEffect(() => {
    api<Preview>('/invitations/preview', { query: { token }, tenant: false })
      .then(setPreview)
      .catch((e) => setError(errorMessage(e)));
  }, [token]);

  async function accept() {
    setBusy(true);
    setError(null);
    try {
      const res = await api<{ tenantId: string }>('/invitations/accept', {
        method: 'POST',
        body: { token },
        tenant: false,
      });
      await auth.reload();
      await auth.selectTenant(res.tenantId);
      router.replace('/dashboard');
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  if (!preview && !error) return <Loading />;
  if (!preview) {
    return (
      <div className="space-y-4">
        <h1 className="text-lg font-semibold">Invitation</h1>
        <Alert>{error}</Alert>
      </div>
    );
  }
  return (
    <div className="space-y-4">
      <h1 className="text-lg font-semibold">Join {preview.tenantName}</h1>
      <p className="text-sm text-ink-muted">
        This invitation is for <strong className="text-ink">{preview.email}</strong>.
      </p>
      {error && <Alert>{error}</Alert>}
      {auth.status === 'signed_in' ? (
        auth.me?.user.email === preview.email ? (
          <Button onClick={accept} busy={busy} className="w-full">
            Accept invitation
          </Button>
        ) : (
          <Alert>
            You are signed in as {auth.me?.user.email}. Sign out and sign in as {preview.email} to accept.
          </Alert>
        )
      ) : auth.status === 'signed_out' ? (
        <div className="space-y-2">
          <Link
            href={`/sign-in?next=${encodeURIComponent(here)}`}
            className="block rounded-md bg-brand-600 px-3.5 py-2 text-center text-sm font-medium text-white hover:bg-brand-700"
          >
            Sign in to accept
          </Link>
          <Link
            href={`/sign-up?next=${encodeURIComponent(here)}`}
            className="block text-center text-sm text-brand-700 hover:underline"
          >
            Create an account with {preview.email}
          </Link>
        </div>
      ) : (
        <Loading />
      )}
    </div>
  );
}

export default function InvitePage() {
  return (
    <Suspense>
      <Invite />
    </Suspense>
  );
}
