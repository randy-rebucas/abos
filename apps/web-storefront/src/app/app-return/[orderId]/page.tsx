'use client';

import { useParams, useSearchParams } from 'next/navigation';
import { Suspense, useEffect } from 'react';
import { Loading } from '@/components/ui';

/** The customer app's link scheme (apps/mobile-customer app.json). */
const APP_SCHEME = 'abos-customer';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Where PayMongo returns a payment started in the customer app (Milestone 11c, ADR-040): it hands
 * the order back to the app, which then asks the API to read the checkout. The app never trusts this
 * page's word that the payment went through.
 */
export default function AppReturnPage() {
  return (
    <Suspense fallback={<Loading />}>
      <AppReturn />
    </Suspense>
  );
}

function AppReturn() {
  const { orderId } = useParams<{ orderId: string }>();
  const paid = useSearchParams().get('paid') === '1';
  const valid = UUID.test(orderId);
  const target = `${APP_SCHEME}://shop-order/${orderId}${paid ? '?paid=1' : ''}`;
  useEffect(() => {
    if (valid) window.location.replace(target);
  }, [valid, target]);

  return (
    <main className="mx-auto max-w-md px-4 py-24 text-center">
      {valid ? (
        <>
          <h1 className="font-display text-3xl font-medium">Back to the app</h1>
          <p className="mt-2 text-ink-muted">
            {paid
              ? 'Your payment is being checked. The app shows your order.'
              : 'The payment was not completed. You can try again from your order in the app.'}
          </p>
          <a
            href={target}
            className="mt-6 inline-flex min-h-11 items-center rounded-full bg-brand-600 px-6 text-sm font-medium text-white hover:bg-brand-700"
          >
            Open the app
          </a>
        </>
      ) : (
        <h1 className="font-display text-3xl font-medium">This link is not valid</h1>
      )}
    </main>
  );
}
