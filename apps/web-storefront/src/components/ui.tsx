'use client';

import { AlertCircle, CheckCircle2, Loader2 } from 'lucide-react';
import type { ComponentProps, ReactNode } from 'react';

function cx(...parts: (string | false | null | undefined)[]) {
  return parts.filter(Boolean).join(' ');
}

type Variant = 'primary' | 'secondary' | 'danger' | 'ghost';

export function Button({
  variant = 'primary',
  busy,
  className,
  children,
  ...props
}: ComponentProps<'button'> & { variant?: Variant; busy?: boolean }) {
  const styles: Record<Variant, string> = {
    primary: 'bg-brand-600 text-white hover:bg-brand-700 disabled:bg-brand-600/60',
    secondary: 'bg-surface text-ink border border-line hover:bg-canvas',
    danger: 'bg-surface text-danger border border-line hover:bg-danger-soft',
    ghost: 'text-ink-muted hover:bg-canvas hover:text-ink',
  };
  return (
    <button
      {...props}
      disabled={props.disabled || busy}
      className={cx(
        'inline-flex min-h-11 items-center justify-center gap-2 rounded-md px-4 py-2 text-sm font-medium transition-colors disabled:cursor-not-allowed',
        styles[variant],
        className,
      )}
    >
      {busy && <Loader2 className="size-4 animate-spin" aria-hidden />}
      {children}
    </button>
  );
}

export function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <label className="block">
      <span className="mb-1 block text-sm font-medium">{label}</span>
      {children}
      {hint && <span className="mt-1 block text-xs text-ink-muted">{hint}</span>}
    </label>
  );
}

const control =
  'block w-full rounded-md border border-line bg-surface px-3 py-2 text-sm placeholder:text-ink-faint disabled:bg-canvas';

export function Input(props: ComponentProps<'input'>) {
  return <input {...props} className={cx(control, 'min-h-11', props.className)} />;
}

export function Textarea(props: ComponentProps<'textarea'>) {
  return <textarea {...props} className={cx(control, props.className)} />;
}

export function Select(props: ComponentProps<'select'>) {
  return <select {...props} className={cx(control, 'min-h-11', props.className)} />;
}

export function Card({ title, children }: { title?: string; children: ReactNode }) {
  return (
    <section className="rounded-lg border border-line bg-surface p-5">
      {title && <h2 className="mb-3 text-base font-semibold">{title}</h2>}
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
  const Icon = kind === 'success' ? CheckCircle2 : AlertCircle;
  return (
    <div
      role={kind === 'error' ? 'alert' : 'status'}
      className={cx('flex gap-2 rounded-md border px-3 py-2.5 text-sm', styles)}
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
  tone?: 'neutral' | 'brand' | 'warn' | 'success' | 'danger';
}) {
  const styles = {
    neutral: 'bg-canvas text-ink-muted border-line',
    brand: 'bg-brand-50 text-brand-700 border-brand-200',
    warn: 'bg-warn-soft text-warn border-warn/20',
    success: 'bg-success-soft text-success border-success/20',
    danger: 'bg-danger-soft text-danger border-danger/20',
  }[tone];
  return (
    <span
      className={cx('inline-flex items-center rounded-full border px-2 py-0.5 text-xs font-medium', styles)}
    >
      {children}
    </span>
  );
}

/** Integer minor units as money ("₱1,250.00"). */
export function formatMoney(minor: number, currency = 'PHP'): string {
  return new Intl.NumberFormat('en-PH', { style: 'currency', currency }).format(minor / 100);
}

export function formatDateTime(iso: string): string {
  return new Date(iso).toLocaleString('en-PH', { dateStyle: 'medium', timeStyle: 'short' });
}
