'use client';

import { RouteErrorMessage } from '@/components/route-status';

/** A store page failed to render: the message shows inside the store's header and footer. */
export default function StoreError(props: { error: Error & { digest?: string }; reset: () => void }) {
  return <RouteErrorMessage {...props} />;
}
