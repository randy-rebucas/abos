'use client';

import { RouteErrorMessage } from '@/components/route-status';

export default function RootError(props: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <main className="flex min-h-screen items-center justify-center">
      <RouteErrorMessage {...props} />
    </main>
  );
}
