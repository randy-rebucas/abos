'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { api } from '@/lib/api';

/** On a new installation, points to first-run setup (the first super admin). */
export function SetupNotice() {
  const [needed, setNeeded] = useState(false);
  useEffect(() => {
    api<{ needed: boolean }>('/setup', { tenant: false })
      .then((r) => setNeeded(r.needed))
      .catch(() => setNeeded(false));
  }, []);
  if (!needed) return null;
  return (
    <p className="rounded-md border border-line bg-canvas p-3 text-sm">
      This installation has no super admin yet.{' '}
      <Link href="/setup" className="text-brand-700 hover:underline">
        Run first-time setup
      </Link>
    </p>
  );
}
