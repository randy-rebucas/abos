'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import type { ReactNode } from 'react';
import { buttonVariants } from '@/components/ui/button';
import { useAuth } from '@/lib/auth';
import { SETTINGS_NAV } from '@/lib/nav';
import { cn } from '@/lib/utils';

export default function SettingsLayout({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const auth = useAuth();
  const items = SETTINGS_NAV.filter(
    (s) =>
      (!s.permission || auth.can(s.permission)) &&
      (!s.anyPermission || s.anyPermission.some((p) => auth.can(p))) &&
      (!s.feature || auth.has(s.feature)),
  );
  return (
    <div className="flex flex-col gap-6 lg:flex-row lg:gap-10">
      <nav aria-label="Settings" className="lg:w-52 lg:shrink-0">
        <ul className="flex gap-1 overflow-x-auto lg:flex-col">
          {items.map((s) => {
            const active = pathname === s.href || pathname.startsWith(`${s.href}/`);
            return (
              <li key={s.href}>
                <Link
                  href={s.href}
                  aria-current={active ? 'page' : undefined}
                  className={cn(
                    buttonVariants({ variant: 'ghost' }),
                    'w-full justify-start whitespace-nowrap',
                    active ? 'bg-muted hover:bg-muted' : 'text-muted-foreground',
                  )}
                >
                  <s.icon aria-hidden /> {s.label}
                </Link>
              </li>
            );
          })}
        </ul>
      </nav>
      <div className="min-w-0 flex-1">{children}</div>
    </div>
  );
}
