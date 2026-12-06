'use client';

import { RouteErrorMessage } from '@/components/route-status';

/** Errors outside the business app (sign-in, onboarding, control plane, print pages). */
export default function RootError(props: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <main className="flex min-h-svh items-center justify-center">
      <RouteErrorMessage {...props} />
    </main>
  );
}
