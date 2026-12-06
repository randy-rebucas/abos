'use client';

import { CircleAlert, Fish } from 'lucide-react';
import { useEffect } from 'react';
import { Button, ButtonLink } from '@/components/ui';

/** An address that matches no page. */
export function NotFoundMessage() {
  return (
    <div className="mx-auto flex max-w-md flex-col items-center px-4 py-24 text-center">
      <span className="flex size-14 items-center justify-center rounded-full bg-sand">
        <Fish className="size-7 text-ink-faint" strokeWidth={1.5} aria-hidden />
      </span>
      <h1 className="mt-5 font-display text-3xl font-medium">Page not found</h1>
      <p className="mt-2 text-ink-muted">
        The address may be mistyped. Open the store link your shop gave you to start again.
      </p>
      <ButtonLink href="/" variant="secondary" className="mt-6">
        Go to the start page
      </ButtonLink>
    </div>
  );
}

/** A page failed while rendering; "Try again" renders it once more. Carts stay in the browser. */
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
    <div role="alert" className="mx-auto flex max-w-md flex-col items-center px-4 py-24 text-center">
      <span className="flex size-14 items-center justify-center rounded-full bg-sand">
        <CircleAlert className="size-7 text-ink-faint" strokeWidth={1.5} aria-hidden />
      </span>
      <h1 className="mt-5 font-display text-3xl font-medium">Something went wrong</h1>
      <p className="mt-2 text-ink-muted">This page could not be shown. Your cart is safe in this browser.</p>
      <Button className="mt-6" onClick={reset}>
        Try again
      </Button>
    </div>
  );
}
