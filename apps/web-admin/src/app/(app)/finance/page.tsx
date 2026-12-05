'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect } from 'react';
import { EmptyState, Loading } from '@/components/ui';
import { useFinanceTabs } from '@/lib/finance';

/** /finance opens the first finance section the member may see. */
export default function FinancePage() {
  const tabs = useFinanceTabs();
  const router = useRouter();
  const first = tabs[0]?.href;
  useEffect(() => {
    if (first) router.replace(first);
  }, [first, router]);
  if (first) return <Loading />;
  return (
    <EmptyState title="Nothing to show here">
      Your role can lock months only. See <Link href="/settings/finance">Settings → Finance</Link>.
    </EmptyState>
  );
}
