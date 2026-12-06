'use client';

import { Monitor, Moon, Search, Sun, UserRound } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useTheme } from 'next-themes';
import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import {
  Command,
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
  CommandShortcut,
} from '@/components/ui/command';
import { useAuth } from '@/lib/auth';
import { NAV_GROUPS, type NavItem, SETTINGS_NAV } from '@/lib/nav';

/**
 * ⌘K / Ctrl+K: jump to any module or settings page the member can open (the same lists the
 * sidebar and settings show), or switch the theme.
 */
export function CommandMenu({ nav }: { nav: NavItem[] }) {
  const [open, setOpen] = useState(false);
  const router = useRouter();
  const auth = useAuth();
  const { setTheme } = useTheme();

  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      // Browser autofill fires keydown events without a key.
      if (e.key?.toLowerCase() === 'k' && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        setOpen((o) => !o);
      }
    };
    document.addEventListener('keydown', down);
    return () => document.removeEventListener('keydown', down);
  }, []);

  const settings = SETTINGS_NAV.filter(
    (s) =>
      (!s.permission || auth.can(s.permission)) &&
      (!s.anyPermission || s.anyPermission.some((p) => auth.can(p))) &&
      (!s.feature || auth.has(s.feature)),
  );
  const go = (href: string) => {
    setOpen(false);
    router.push(href);
  };
  const theme = (t: string) => {
    setOpen(false);
    setTheme(t);
  };

  return (
    <>
      <Button
        variant="outline"
        size="sm"
        onClick={() => setOpen(true)}
        className="w-9 justify-start px-0 text-muted-foreground sm:w-56 sm:px-2.5"
        aria-label="Search"
      >
        <Search className="mx-auto sm:mx-0" aria-hidden />
        <span className="hidden sm:inline">Go to…</span>
        <kbd className="pointer-events-none ml-auto hidden h-5 items-center gap-0.5 rounded border bg-muted px-1.5 font-mono text-[10px] font-medium select-none sm:flex">
          Ctrl K
        </kbd>
      </Button>
      <CommandDialog open={open} onOpenChange={setOpen} title="Go to" description="Open a module or setting">
        <Command>
          <CommandInput placeholder="Type a module or setting…" />
          <CommandList>
            <CommandEmpty>Nothing matches.</CommandEmpty>
            {NAV_GROUPS.map((group) => {
              const items = nav.filter((i) => i.group === group && i.group !== 'Business');
              if (items.length === 0) return null;
              return (
                <CommandGroup key={group} heading={group}>
                  {items.map((item) => (
                    <CommandItem
                      key={item.href}
                      value={`${item.label} ${group}`}
                      onSelect={() => go(item.href)}
                    >
                      <item.icon aria-hidden />
                      {item.label}
                    </CommandItem>
                  ))}
                </CommandGroup>
              );
            })}
            <CommandGroup heading="Settings">
              {settings.map((s) => (
                <CommandItem key={s.href} value={`Settings ${s.label}`} onSelect={() => go(s.href)}>
                  <s.icon aria-hidden />
                  {s.label}
                </CommandItem>
              ))}
              <CommandItem value="Account profile password two-step" onSelect={() => go('/account')}>
                <UserRound aria-hidden />
                Account
              </CommandItem>
            </CommandGroup>
            <CommandSeparator />
            <CommandGroup heading="Theme">
              <CommandItem value="Theme light" onSelect={() => theme('light')}>
                <Sun aria-hidden /> Light
              </CommandItem>
              <CommandItem value="Theme dark" onSelect={() => theme('dark')}>
                <Moon aria-hidden /> Dark
              </CommandItem>
              <CommandItem value="Theme system" onSelect={() => theme('system')}>
                <Monitor aria-hidden /> System
                <CommandShortcut>Default</CommandShortcut>
              </CommandItem>
            </CommandGroup>
          </CommandList>
        </Command>
      </CommandDialog>
    </>
  );
}
