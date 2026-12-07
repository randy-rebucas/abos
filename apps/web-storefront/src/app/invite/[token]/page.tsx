'use client';

import type { BuyerInvitation } from '@abos/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useState } from 'react';
import { Alert, Button, Card, formatDateTime, Loading } from '@/components/ui';
import { api, ApiError, errorMessage } from '@/lib/api';
import { useSession } from '@/lib/session';

/**
 * A shop's invitation to order online for a business (Milestone 11c, ADR-040). Anyone with the link
 * sees whose it is; accepting needs an account under the invited email, with that email confirmed.
 */
export default function InvitePage() {
  const { token } = useParams<{ token: string }>();
  const router = useRouter();
  const qc = useQueryClient();
  const s = useSession();
  const [declined, setDeclined] = useState(false);
  const invitation = useQuery({
    queryKey: ['buyer-invitation', token],
    queryFn: () => api<BuyerInvitation>(`/buyer-invitations/${encodeURIComponent(token)}`),
    retry: false,
  });
  const decide = useMutation({
    mutationFn: (accept: boolean) =>
      api<{ status: string; slug: string | null }>(
        `/buyer-invitations/${encodeURIComponent(token)}/${accept ? 'accept' : 'decline'}`,
        { method: 'POST' },
      ),
    onSuccess: (r) => {
      void qc.invalidateQueries({ queryKey: ['store'] });
      if (r.status === 'active' && r.slug) router.replace(`/${r.slug}`);
      else setDeclined(true);
    },
  });

  if (invitation.isPending || s.buyer === undefined) return <Loading />;
  if (invitation.isError)
    return (
      <Shell>
        {invitation.error instanceof ApiError && invitation.error.status === 410 ? (
          <>
            <h1 className="font-display text-2xl font-medium">This invitation is no longer open</h1>
            <p className="mt-2 text-ink-muted">
              It was used, withdrawn or has expired. Ask the shop for a new one.
            </p>
          </>
        ) : (
          <Alert>{errorMessage(invitation.error)}</Alert>
        )}
      </Shell>
    );
  const inv = invitation.data!;
  const here = `/invite/${encodeURIComponent(token)}`;
  const open = inv.status === 'invited';
  const sameEmail = s.buyer?.email.toLowerCase() === inv.email.toLowerCase();

  return (
    <Shell>
      <h1 className="font-display text-3xl font-medium">Order online for {inv.business}</h1>
      <p className="mt-2 text-ink-muted">
        {inv.shop.name} invited {inv.email} to order on its online store for {inv.business}, at the
        business&apos;s prices.
        {inv.expiresAt && open && ` The invitation is open until ${formatDateTime(inv.expiresAt)}.`}
      </p>
      <div className="mt-6">
        {declined ? (
          <Alert kind="info">
            You declined the invitation. The shop can send a new one if you change your mind.
          </Alert>
        ) : !open ? (
          <Alert kind="info">
            This invitation is no longer open.
            {inv.status === 'active' && inv.shop.slug && (
              <>
                {' '}
                <Link href={`/${inv.shop.slug}`} className="font-medium underline">
                  Go to the store
                </Link>
              </>
            )}
          </Alert>
        ) : s.buyer === null ? (
          <Card>
            <p className="text-sm">Sign in with {inv.email}, or create an account with it, to accept.</p>
            <div className="mt-3 flex flex-wrap gap-2">
              <Link
                href={`/sign-in?next=${encodeURIComponent(here)}`}
                className="inline-flex min-h-11 items-center rounded-full bg-brand-600 px-5 text-sm font-medium text-white hover:bg-brand-700"
              >
                Sign in
              </Link>
              <Link
                href={`/sign-up?next=${encodeURIComponent(here)}`}
                className="inline-flex min-h-11 items-center rounded-full border border-line px-5 text-sm font-medium hover:bg-canvas"
              >
                Create account
              </Link>
            </div>
          </Card>
        ) : !sameEmail ? (
          <Card>
            <p className="text-sm">
              You are signed in as {s.buyer.email}. This invitation is for {inv.email}: sign in with that
              address to accept it.
            </p>
            <Button variant="secondary" className="mt-3" onClick={() => void s.signOut()}>
              Sign out
            </Button>
          </Card>
        ) : !s.buyer.emailVerified ? (
          <Card>
            <p className="text-sm">
              Confirm your email address first: open the link we sent to {s.buyer.email}, then come back to
              this page.
            </p>
            <Button variant="ghost" className="mt-3" onClick={() => void s.reload()}>
              I have confirmed it
            </Button>
          </Card>
        ) : (
          <div className="flex flex-wrap gap-2">
            <Button busy={decide.isPending && decide.variables} onClick={() => decide.mutate(true)}>
              Accept and go to the store
            </Button>
            <Button
              variant="secondary"
              busy={decide.isPending && !decide.variables}
              disabled={decide.isPending}
              onClick={() => decide.mutate(false)}
            >
              Decline
            </Button>
          </div>
        )}
        {decide.isError && (
          <div className="mt-3">
            <Alert>{errorMessage(decide.error)}</Alert>
          </div>
        )}
      </div>
    </Shell>
  );
}

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <main className="flex min-h-screen items-center justify-center px-4 py-16">
      <div className="w-full max-w-xl rounded-2xl border border-line bg-surface p-8 sm:p-10">{children}</div>
    </main>
  );
}
