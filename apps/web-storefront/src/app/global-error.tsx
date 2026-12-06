'use client';

import './globals.css';

/** The root layout itself failed: no providers can be assumed, so this is plain markup on the theme. */
export default function GlobalError({ reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <html lang="en">
      <body className="flex min-h-screen items-center justify-center font-sans antialiased">
        <div role="alert" className="max-w-sm px-6 text-center">
          <h1 className="text-xl font-semibold">The store could not load</h1>
          <p className="mt-2 text-sm text-ink-muted">
            Something went wrong. Your cart is safe in this browser.
          </p>
          <button
            type="button"
            onClick={reset}
            className="mt-4 rounded-full bg-brand-600 px-5 py-2 text-sm font-medium text-white"
          >
            Try again
          </button>
        </div>
      </body>
    </html>
  );
}
