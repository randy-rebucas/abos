import { Fish } from 'lucide-react';
import type { ReactNode } from 'react';

export default function AuthLayout({ children }: { children: ReactNode }) {
  return (
    <main className="flex min-h-screen flex-col items-center justify-center px-4 py-12">
      <div className="mb-8 flex items-center gap-2 text-brand-700">
        <Fish className="size-7" aria-hidden />
        <span className="text-xl font-semibold tracking-tight">ABOS</span>
      </div>
      <div className="w-full max-w-sm rounded-lg border border-line bg-surface p-6 shadow-sm">{children}</div>
      <p className="mt-6 text-xs text-ink-faint">Aquatic Business Operating System</p>
    </main>
  );
}
