'use client';

import { useRouter } from 'next/navigation';
import { useEffect } from 'react';
import { Loading } from '@/components/ui';
import { useAuth } from '@/lib/auth';

export default function Home() {
  const { status, tenant } = useAuth();
  const router = useRouter();
  useEffect(() => {
    if (status === 'signed_out') router.replace('/sign-in');
    if (status === 'signed_in') router.replace(tenant ? '/dashboard' : '/onboarding');
  }, [status, tenant, router]);
  return (
    <main className="mx-auto max-w-sm px-6">
      <Loading />
    </main>
  );
}
