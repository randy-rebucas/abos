import type { Metadata } from 'next';
import { NotFoundMessage } from '@/components/route-status';

export const metadata: Metadata = { title: 'Page not found' };

export default function NotFound() {
  return (
    <main className="flex min-h-svh items-center justify-center bg-muted/40">
      <NotFoundMessage />
    </main>
  );
}
