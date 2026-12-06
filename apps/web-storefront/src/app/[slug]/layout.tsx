'use client';

import { Fish } from 'lucide-react';
import { type ReactNode, Suspense } from 'react';
import { StoreFooter, StoreHeader, TradeBar } from '@/components/store/chrome';
import { Alert, Loading } from '@/components/ui';
import { ApiError, errorMessage } from '@/lib/api';
import { StoreProvider, useStoreInfo, useStoreSlug } from '@/lib/store';

export default function StoreLayout({ children }: { children: ReactNode }) {
  const slug = useStoreSlug();
  const info = useStoreInfo(slug);
  if (info.isLoading)
    return (
      <div className="flex min-h-screen items-center justify-center">
        <Loading label="Opening the store" />
      </div>
    );
  if (info.isError)
    return (
      <main className="mx-auto flex min-h-screen max-w-md flex-col items-center justify-center px-4 text-center">
        {info.error instanceof ApiError && info.error.status === 404 ? (
          <>
            <span className="flex size-14 items-center justify-center rounded-full bg-sand">
              <Fish className="size-7 text-ink-faint" strokeWidth={1.5} aria-hidden />
            </span>
            <h1 className="mt-5 font-display text-3xl font-medium">This store is not open</h1>
            <p className="mt-2 text-ink-muted">Check the link with the shop.</p>
          </>
        ) : (
          <Alert>{errorMessage(info.error)}</Alert>
        )}
      </main>
    );
  return (
    <StoreProvider slug={slug} info={info.data!}>
      <div className="flex min-h-screen flex-col">
        {/* The header reads the catalog filters from the URL. */}
        <Suspense fallback={<div className="h-[8.5rem] border-b border-line bg-surface" />}>
          <StoreHeader />
        </Suspense>
        <TradeBar />
        <main className="flex-1">{children}</main>
        <StoreFooter />
      </div>
    </StoreProvider>
  );
}
