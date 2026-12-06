'use client';

import './globals.css';

/** The root layout itself failed: no providers can be assumed, so this is plain markup on the theme. */
export default function GlobalError({ reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <html lang="en">
      <body className="flex min-h-svh items-center justify-center font-sans antialiased">
        <div role="alert" className="max-w-sm px-6 text-center">
          <h1 className="text-xl font-semibold tracking-tight">ABOS could not start</h1>
          <p className="mt-2 text-sm text-muted-foreground">Something went wrong while loading the app.</p>
          <button
            type="button"
            onClick={reset}
            className="mt-4 rounded-lg bg-primary px-4 py-2 text-sm font-medium text-primary-foreground"
          >
            Try again
          </button>
        </div>
      </body>
    </html>
  );
}
