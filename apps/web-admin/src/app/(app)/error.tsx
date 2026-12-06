'use client';

import { RouteErrorMessage } from '@/components/route-status';

/** A page of the business app failed to render: the message shows inside the app shell. */
export default function AppError(props: { error: Error & { digest?: string }; reset: () => void }) {
  return <RouteErrorMessage {...props} />;
}
