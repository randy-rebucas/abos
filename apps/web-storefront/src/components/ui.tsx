'use client';

import { AlertCircle, CheckCircle2, ChevronRight, Info, Loader2 } from 'lucide-react';
import Link from 'next/link';
import type { ComponentProps, ReactNode } from 'react';

export { excerpt, formatDateTime, formatMoney, formatMoneyShort } from '@/lib/format';

export function cx(...parts: (string | false | null | undefined)[]) {
  return parts.filter(Boolean).join(' ');
}

type Variant = 'primary' | 'secondary' | 'danger' | 'ghost' | 'inverse' | 'outline-inverse';
type Size = 'md' | 'lg';

const buttonBase =
  'inline-flex items-center justify-center gap-2 rounded-full font-medium transition-colors disabled:cursor-not-allowed';
const buttonSize: Record<Size, string> = {
  md: 'min-h-11 px-5 py-2 text-sm',
  lg: 'min-h-12 px-7 py-3 text-[0.95rem]',
};
const buttonVariant: Record<Variant, string> = {
  primary: 'bg-brand-600 text-white hover:bg-brand-700 disabled:bg-brand-600/50',
  secondary: 'bg-surface text-ink border border-line hover:border-ink/30 disabled:text-ink-faint',
  danger: 'bg-surface text-danger border border-line hover:bg-danger-soft',
  ghost: 'text-ink-muted hover:bg-sand hover:text-ink',
  inverse: 'bg-white text-abyss hover:bg-brand-50',
  'outline-inverse': 'border border-white/40 text-white hover:bg-white/10',
};

export function buttonClass(variant: Variant = 'primary', size: Size = 'md', className?: string) {
  return cx(buttonBase, buttonSize[size], buttonVariant[variant], className);
}

export function Button({
  variant = 'primary',
  size = 'md',
  busy,
  className,
  children,
  ...props
}: ComponentProps<'button'> & { variant?: Variant; size?: Size; busy?: boolean }) {
  return (
    <button
      {...props}
      disabled={props.disabled || busy}
      className={buttonClass(variant, size, className)}
    >
      {busy && <Loader2 className="size-4 animate-spin" aria-hidden />}
      {children}
    </button>
  );
}

export function ButtonLink({
  variant = 'primary',
  size = 'md',
  className,
  ...props
}: ComponentProps<typeof Link> & { variant?: Variant; size?: Size }) {
  return <Link {...props} className={buttonClass(variant, size, className)} />;
}

export function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <label className="block">
      <span className="mb-1.5 block text-sm font-medium">{label}</span>
      {children}
      {hint && <span className="mt-1 block text-xs text-ink-muted">{hint}</span>}
    </label>
  );
}

const control =
  'block w-full rounded-lg border border-line bg-surface px-3.5 py-2 text-sm placeholder:text-ink-faint hover:border-ink/25 focus:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-500/20 disabled:bg-canvas';

export function Input(props: ComponentProps<'input'>) {
  return <input {...props} className={cx(control, 'min-h-11', props.className)} />;
}

export function Textarea(props: ComponentProps<'textarea'>) {
  return <textarea {...props} className={cx(control, props.className)} />;
}

export function Select(props: ComponentProps<'select'>) {
  return <select {...props} className={cx(control, 'min-h-11', props.className)} />;
}

export function Card({
  title,
  children,
  className,
}: {
  title?: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section className={cx('rounded-2xl border border-line bg-surface p-5 sm:p-6', className)}>
      {title && <h2 className="mb-4 text-base font-semibold">{title}</h2>}
      {children}
    </section>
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
    error: 'bg-danger-soft text-danger border-danger/20',
    success: 'bg-success-soft text-success border-success/20',
    info: 'bg-brand-50 text-brand-900 border-brand-200',
  }[kind];
  const Icon = kind === 'success' ? CheckCircle2 : kind === 'info' ? Info : AlertCircle;
  return (
    <div
      role={kind === 'error' ? 'alert' : 'status'}
      className={cx('flex gap-2.5 rounded-xl border px-3.5 py-3 text-sm', styles)}
    >
      <Icon className="mt-0.5 size-4 shrink-0" aria-hidden />
      <div>{children}</div>
    </div>
  );
}

export function Loading({ label = 'Loading' }: { label?: string }) {
  return (
    <p className="flex items-center gap-2 py-10 text-sm text-ink-muted" role="status">
      <Loader2 className="size-4 animate-spin" aria-hidden /> {label}…
    </p>
  );
}

export function Badge({
  children,
  tone = 'neutral',
}: {
  children: ReactNode;
  tone?: 'neutral' | 'brand' | 'warn' | 'success' | 'danger' | 'coral';
}) {
  const styles = {
    neutral: 'bg-sand text-ink-muted border-line',
    brand: 'bg-brand-50 text-brand-700 border-brand-200',
    warn: 'bg-warn-soft text-warn border-warn/20',
    success: 'bg-success-soft text-success border-success/20',
    danger: 'bg-danger-soft text-danger border-danger/20',
    coral: 'bg-coral-soft text-coral border-coral/20',
  }[tone];
  return (
    <span
      className={cx('inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-medium', styles)}
    >
      {children}
    </span>
  );
}

/** Small uppercase label above a heading. */
export function Eyebrow({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <p className={cx('text-xs font-semibold uppercase tracking-[0.14em] text-brand-600', className)}>
      {children}
    </p>
  );
}

/** A section heading with an optional link on the right ("View all"). */
export function SectionHeading({
  eyebrow,
  title,
  action,
}: {
  eyebrow?: string;
  title: string;
  action?: { href: string; label: string };
}) {
  return (
    <div className="mb-6 flex items-end justify-between gap-4">
      <div>
        {eyebrow && <Eyebrow className="mb-1.5">{eyebrow}</Eyebrow>}
        <h2 className="font-display text-2xl font-medium sm:text-3xl">{title}</h2>
      </div>
      {action && (
        <Link
          href={action.href}
          className="group inline-flex shrink-0 items-center gap-1 text-sm font-medium text-brand-700 hover:text-brand-900"
        >
          {action.label}
          <ChevronRight className="size-4 transition-transform group-hover:translate-x-0.5" aria-hidden />
        </Link>
      )}
    </div>
  );
}

export function Breadcrumbs({ items }: { items: { label: string; href?: string }[] }) {
  return (
    <nav aria-label="Breadcrumb" className="text-sm text-ink-muted">
      <ol className="flex flex-wrap items-center gap-1.5">
        {items.map((i, n) => (
          <li key={`${n}:${i.label}`} className="flex items-center gap-1.5">
            {n > 0 && <ChevronRight className="size-3.5 text-ink-faint" aria-hidden />}
            {i.href ? (
              <Link href={i.href} className="hover:text-ink">
                {i.label}
              </Link>
            ) : (
              <span aria-current="page" className="text-ink">
                {i.label}
              </span>
            )}
          </li>
        ))}
      </ol>
    </nav>
  );
}

/** Placeholder grid while the catalog loads. */
export function CardSkeletons({ count = 4 }: { count?: number }) {
  return (
    <ul className="grid grid-cols-2 gap-x-4 gap-y-8 sm:gap-x-6 lg:grid-cols-4" aria-hidden>
      {Array.from({ length: count }, (_, i) => (
        <li key={i} className="animate-pulse">
          <div className="aspect-square rounded-xl bg-sand" />
          <div className="mt-3 h-3 w-1/3 rounded bg-sand" />
          <div className="mt-2 h-4 w-3/4 rounded bg-sand" />
          <div className="mt-2 h-4 w-1/4 rounded bg-sand" />
        </li>
      ))}
    </ul>
  );
}
