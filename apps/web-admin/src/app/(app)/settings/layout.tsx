'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import type { ReactNode } from 'react';
import { SETTINGS_NAV } from '@/lib/nav';

export default function SettingsLayout({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  return (
    <div className="grid gap-8 md:grid-cols-[180px_1fr]">
      <nav aria-label="Settings">
        <ul className="flex gap-1 overflow-x-auto md:flex-col">
          {SETTINGS_NAV.map((s) => (
            <li key={s.href}>
              <Link
                href={s.href}
                aria-current={pathname === s.href ? 'page' : undefined}
                className={`flex items-center gap-2 whitespace-nowrap rounded-md px-2.5 py-1.5 text-sm ${
                  pathname === s.href
                    ? 'bg-brand-50 font-medium text-brand-700'
                    : 'text-ink-muted hover:bg-surface hover:text-ink'
                }`}
              >
                <s.icon className="size-4" aria-hidden /> {s.label}
              </Link>
            </li>
          ))}
        </ul>
      </nav>
      <div className="min-w-0">{children}</div>
    </div>
  );
}
