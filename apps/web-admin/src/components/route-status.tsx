'use client';

import { CircleAlert, Fish } from 'lucide-react';
import Link from 'next/link';
import { useEffect } from 'react';
import { Button, buttonVariants } from '@/components/ui/button';

/** Full-page message for an unknown address. */
export function NotFoundMessage({ home = '/dashboard' }: { home?: string }) {
  return (
    <div className="flex flex-col items-center justify-center gap-3 px-6 py-24 text-center">
      <span className="flex size-12 items-center justify-center rounded-full bg-muted">
        <Fish className="size-6 text-muted-foreground" aria-hidden />
      </span>
      <h1 className="text-xl font-semibold tracking-tight">Page not found</h1>
      <p className="max-w-sm text-sm text-muted-foreground">
        The address may be mistyped, or the page was moved or deleted.
      </p>
      <Link href={home} className={buttonVariants({ className: 'mt-2' })}>
        Go to the dashboard
      </Link>
    </div>
  );
}

/**
 * What a route error boundary shows: the page failed while rendering. Nothing was saved by the
 * failure itself; "Try again" renders the page once more.
 */
export function RouteErrorMessage({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    console.error(error);
  }, [error]);
  return (
    <div role="alert" className="flex flex-col items-center justify-center gap-3 px-6 py-24 text-center">
      <span className="flex size-12 items-center justify-center rounded-full bg-danger-soft">
        <CircleAlert className="size-6 text-danger" aria-hidden />
      </span>
      <h1 className="text-xl font-semibold tracking-tight">This page could not be shown</h1>
      <p className="max-w-sm text-sm text-muted-foreground">
        Something went wrong while opening it. Try again; if it keeps happening, tell your administrator
        {error.digest ? (
          <>
            {' '}
            and quote <span className="font-mono">{error.digest}</span>
          </>
        ) : null}
        .
      </p>
      <div className="mt-2 flex gap-2">
        <Button onClick={reset}>Try again</Button>
        <Link href="/dashboard" className={buttonVariants({ variant: 'outline' })}>
          Go to the dashboard
        </Link>
      </div>
    </div>
  );
}
