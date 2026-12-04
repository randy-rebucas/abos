'use client';

import type { Tenant } from '@abos/contracts';
import { Fish } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { type FormEvent, useEffect, useState } from 'react';
import { Alert, Button, Field, Input, Loading } from '@/components/ui';
import { api, ApiError, errorMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';

const slugify = (s: string) =>
  s
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);

export default function OnboardingPage() {
  const auth = useAuth();
  const router = useRouter();
  const [name, setName] = useState('');
  const [slug, setSlug] = useState('');
  const [slugTouched, setSlugTouched] = useState(false);
  const [branchName, setBranchName] = useState('Main branch');
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [resent, setResent] = useState(false);

  useEffect(() => {
    if (auth.status === 'signed_out') router.replace('/sign-in?next=/onboarding');
  }, [auth.status, router]);

  if (auth.status !== 'signed_in' || !auth.me) return <Loading />;
  const verified = auth.me.user.emailVerified;

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setFieldErrors({});
    try {
      const tenant = await api<Tenant>('/tenants', {
        method: 'POST',
        tenant: false,
        body: { name, slug, branch: { code: 'MAIN', name: branchName } },
      });
      await auth.reload();
      await auth.selectTenant(tenant.id);
      router.replace('/dashboard');
    } catch (err) {
      if (err instanceof ApiError && err.code === 'slug_taken') setFieldErrors({ slug: err.message });
      else if (err instanceof ApiError && err.details)
        setFieldErrors(Object.fromEntries(err.details.map((d) => [d.path, d.message])));
      else setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  async function resend() {
    await api('/auth/resend-verification', { method: 'POST', tenant: false }).catch(() => undefined);
    setResent(true);
  }

  return (
    <main className="mx-auto max-w-lg px-4 py-16">
      <div className="mb-8 flex items-center gap-2 text-brand-700">
        <Fish className="size-7" aria-hidden />
        <span className="text-xl font-semibold tracking-tight">ABOS</span>
      </div>
      <h1 className="text-2xl font-semibold tracking-tight">Set up your business</h1>
      <p className="mt-1 text-sm text-ink-muted">
        You will be its owner. You can add branches, warehouses and people afterwards.
      </p>

      {!verified && (
        <div className="mt-6">
          <Alert kind="info">
            Confirm your email address first: open the link we sent to {auth.me.user.email}.{' '}
            {resent ? (
              'A new link is on its way.'
            ) : (
              <button type="button" className="font-medium underline" onClick={resend}>
                Send it again
              </button>
            )}
          </Alert>
        </div>
      )}

      <form onSubmit={submit} className="mt-6 space-y-4 rounded-lg border border-line bg-surface p-6">
        {error && <Alert>{error}</Alert>}
        <Field label="Business name" error={fieldErrors.name}>
          <Input
            value={name}
            onChange={(e) => {
              setName(e.target.value);
              if (!slugTouched) setSlug(slugify(e.target.value));
            }}
            required
            autoFocus
          />
        </Field>
        <Field
          label="Web address"
          hint="Used for your storefront later. Letters, digits and hyphens."
          error={fieldErrors.slug}
        >
          <Input
            value={slug}
            onChange={(e) => {
              setSlugTouched(true);
              setSlug(e.target.value.toLowerCase());
            }}
            pattern="[a-z0-9](?:[a-z0-9-]{1,46}[a-z0-9])?"
            required
          />
        </Field>
        <Field label="First branch" error={fieldErrors['branch.name']}>
          <Input value={branchName} onChange={(e) => setBranchName(e.target.value)} required />
        </Field>
        <p className="text-xs text-ink-muted">
          Country Philippines, currency PHP and time zone Asia/Manila. You can change them in Settings.
        </p>
        <div className="flex items-center justify-between">
          <Button type="button" variant="ghost" onClick={() => auth.signOut()}>
            Sign out
          </Button>
          <Button type="submit" busy={busy} disabled={!verified}>
            Create business
          </Button>
        </div>
      </form>
    </main>
  );
}
