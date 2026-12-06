'use client';

/*
 * ABOS's page kit, built on the shadcn/ui primitives in this folder (button.tsx, card.tsx, …).
 * Pages import from '@/components/ui'; a page that needs more than the kit offers may import a
 * primitive directly ('@/components/ui/dropdown-menu'). Add primitives with
 * `pnpm dlx shadcn@latest add <name>` in apps/web-admin.
 */

import { AlertCircle, ArrowLeft, CheckCircle2, Info, Loader2 } from 'lucide-react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import type {
  ComponentProps,
  InputHTMLAttributes,
  ReactNode,
  SelectHTMLAttributes,
  TextareaHTMLAttributes,
} from 'react';
import { cn } from '@/lib/utils';
import { Alert as AlertBox, AlertDescription } from './alert';
import { Badge as BadgeBase } from './badge';
import { Button as ButtonBase } from './button';
import { CardAction, Card as CardBase, CardContent, CardDescription, CardHeader, CardTitle } from './card';
import { Input as InputBase } from './input';
import { NativeSelect } from './native-select';
import { Table as TableBase, TableHead, TableHeader, TableRow } from './table';
import { Textarea as TextareaBase } from './textarea';

type Variant = 'primary' | 'secondary' | 'danger' | 'ghost';

const BUTTON_VARIANT = {
  primary: 'default',
  secondary: 'outline',
  danger: 'destructive',
  ghost: 'ghost',
} as const;

export function Button({
  variant = 'primary',
  busy,
  children,
  ...props
}: ComponentProps<'button'> & { variant?: Variant; busy?: boolean }) {
  return (
    <ButtonBase {...props} variant={BUTTON_VARIANT[variant]} disabled={props.disabled || busy}>
      {busy && <Loader2 className="animate-spin" aria-hidden />}
      {children}
    </ButtonBase>
  );
}

export function Field({
  label,
  hint,
  error,
  children,
}: {
  label: string;
  hint?: string;
  error?: string;
  children: ReactNode;
}) {
  return (
    <label className="group/field block space-y-2">
      <span className="flex items-center text-sm leading-none font-medium select-none">{label}</span>
      {children}
      {error ? (
        <span className="block text-sm text-destructive">{error}</span>
      ) : hint ? (
        <span className="block text-xs text-muted-foreground">{hint}</span>
      ) : null}
    </label>
  );
}

export function Input(props: ComponentProps<'input'>) {
  return <InputBase {...props} />;
}

export function Textarea(props: TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return <TextareaBase rows={3} {...props} />;
}

/** A native select (keeps <option> children and form behaviour) in the shadcn style. */
export function Select({ className, size: _rows, ...props }: SelectHTMLAttributes<HTMLSelectElement>) {
  return <NativeSelect {...props} className={cn('w-full', className)} />;
}

export function Card({
  title,
  description,
  actions,
  children,
}: {
  title?: string;
  description?: string;
  actions?: ReactNode;
  children: ReactNode;
}) {
  return (
    // Visible overflow: pickers and menus inside a card may extend past it.
    <CardBase className="gap-0 overflow-visible py-0">
      {(title || actions) && (
        <CardHeader className="border-b py-4">
          {title && <CardTitle>{title}</CardTitle>}
          {description && <CardDescription>{description}</CardDescription>}
          {actions && <CardAction>{actions}</CardAction>}
        </CardHeader>
      )}
      <CardContent className="py-4">{children}</CardContent>
    </CardBase>
  );
}

export function Alert({
  kind = 'error',
  children,
}: {
  kind?: 'error' | 'success' | 'info';
  children: ReactNode;
}) {
  const styles = {
    error: 'border-destructive/20 bg-danger-soft text-destructive',
    success: 'border-success/20 bg-success-soft text-success',
    info: 'border-primary/20 bg-primary/5 text-foreground *:[svg]:text-primary',
  }[kind];
  const Icon = kind === 'success' ? CheckCircle2 : kind === 'info' ? Info : AlertCircle;
  return (
    <AlertBox role={kind === 'error' ? 'alert' : 'status'} className={styles}>
      <Icon aria-hidden />
      <AlertDescription className="text-current">{children}</AlertDescription>
    </AlertBox>
  );
}

export function Badge({
  children,
  tone = 'neutral',
}: {
  children: ReactNode;
  tone?: 'neutral' | 'brand' | 'warn' | 'success' | 'danger';
}) {
  const styles = {
    neutral: 'border-border bg-secondary text-secondary-foreground',
    brand: 'border-primary/20 bg-primary/10 text-primary',
    warn: 'border-warn/20 bg-warn-soft text-warn',
    success: 'border-success/20 bg-success-soft text-success',
    danger: 'border-destructive/20 bg-danger-soft text-destructive',
  }[tone];
  return (
    <BadgeBase variant="outline" className={styles}>
      {children}
    </BadgeBase>
  );
}

export function PageHeader({
  title,
  description,
  actions,
}: {
  title: string;
  description?: string;
  actions?: ReactNode;
}) {
  return (
    <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
      <div className="space-y-1">
        <h1 className="font-heading text-2xl font-semibold tracking-tight">{title}</h1>
        {description && <p className="max-w-2xl text-sm text-muted-foreground">{description}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

export function Loading({ label = 'Loading' }: { label?: string }) {
  return (
    <div className="flex items-center gap-2 py-8 text-sm text-muted-foreground" role="status">
      <Loader2 className="size-4 animate-spin" aria-hidden /> {label}…
    </div>
  );
}

export function EmptyState({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center gap-1 rounded-xl border border-dashed px-6 py-10 text-center">
      <p className="text-sm font-medium">{title}</p>
      {children && <div className="text-sm text-muted-foreground">{children}</div>}
    </div>
  );
}

/** A table whose rows the page writes as plain <tr> with <Td> cells. */
export function Table({ head, children }: { head: ReactNode[]; children: ReactNode }) {
  return (
    <TableBase>
      <TableHeader>
        <TableRow className="hover:bg-transparent">
          {head.map((h, i) => (
            <TableHead key={typeof h === 'string' ? `${h}-${i}` : i} className="text-muted-foreground">
              {h}
            </TableHead>
          ))}
        </TableRow>
      </TableHeader>
      <tbody data-slot="table-body" className="divide-y [&>tr]:transition-colors [&>tr:hover]:bg-muted/50">
        {children}
      </tbody>
    </TableBase>
  );
}

export function Td({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <td data-slot="table-cell" className={cn('px-2 py-2.5 align-top', className)}>
      {children}
    </td>
  );
}

export function Checkbox({
  label,
  description,
  ...props
}: InputHTMLAttributes<HTMLInputElement> & { label: string; description?: string }) {
  return (
    <label className="flex items-start gap-2.5 text-sm">
      <input
        type="checkbox"
        {...props}
        className="mt-0.5 size-4 shrink-0 rounded-[4px] border-input accent-primary"
      />
      <span>
        <span className="font-medium">{label}</span>
        {description && <span className="block text-muted-foreground">{description}</span>}
      </span>
    </label>
  );
}

export function BackLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <Link
      href={href}
      className="mb-3 inline-flex items-center gap-1 text-sm text-muted-foreground transition-colors hover:text-foreground"
    >
      <ArrowLeft className="size-4" aria-hidden /> {children}
    </Link>
  );
}

/** A row of section links; the current one is highlighted (the longest matching prefix wins). */
export function Tabs({ items, label }: { items: { label: string; href: string }[]; label: string }) {
  const pathname = usePathname();
  const current = items
    .filter((t) => pathname === t.href || pathname.startsWith(`${t.href}/`))
    .sort((a, b) => b.href.length - a.href.length)[0]?.href;
  return (
    <nav aria-label={label} className="mb-6 max-w-full overflow-x-auto print:hidden">
      <ul className="inline-flex h-9 items-center gap-0.5 rounded-lg bg-muted p-[3px] text-muted-foreground">
        {items.map((t) => (
          <li key={t.href} className="h-full">
            <Link
              href={t.href}
              aria-current={current === t.href ? 'page' : undefined}
              className={cn(
                'inline-flex h-full items-center rounded-md px-3 text-sm font-medium whitespace-nowrap transition-colors',
                current === t.href ? 'bg-background text-foreground shadow-sm' : 'hover:text-foreground',
              )}
            >
              {t.label}
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}

/** Label and value pairs for a document's header. */
export function Facts({ items }: { items: [string, ReactNode][] }) {
  return (
    <dl className="grid gap-x-6 gap-y-3 text-sm sm:grid-cols-2 lg:grid-cols-4">
      {items.map(([k, v]) => (
        <div key={k}>
          <dt className="text-xs text-muted-foreground">{k}</dt>
          <dd className="mt-0.5 font-medium">{v}</dd>
        </div>
      ))}
    </dl>
  );
}
