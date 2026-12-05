'use client';

import type { ReportCompare } from '@abos/contracts';
import { REPORT_COMPARISONS } from '@abos/contracts';
import type { UseQueryResult } from '@tanstack/react-query';
import { Download, Printer } from 'lucide-react';
import Link from 'next/link';
import type { ReactNode } from 'react';
import { Alert, BackLink, Button, EmptyState, Field, Input, Loading, PageHeader, Select } from './ui';
import { useAuth } from '@/lib/auth';
import { formatDateTime } from '@/lib/format';
import {
  COMPARE_LABELS,
  matchingPreset,
  PERIOD_PRESETS,
  type PeriodPreset,
  presetRange,
  PRESET_LABELS,
  type ReportKey,
  reportErrorMessage,
  reportInfo,
} from '@/lib/reports';

function cx(...parts: (string | false | null | undefined)[]) {
  return parts.filter(Boolean).join(' ');
}

/**
 * A report page: header with CSV and Print buttons, filters, and the report itself. On paper only the
 * business name, the report title, its period line and the report print (see `.report-print` in
 * globals.css); the app's sidebar, header, tabs, filters and buttons are hidden.
 */
export function ReportLayout({
  report,
  period,
  onCsv,
  filters,
  children,
}: {
  report: ReportKey;
  /** The period, date and other filters in words, printed under the title. */
  period: ReactNode;
  /** Set once there is something to download. */
  onCsv?: () => void;
  filters?: ReactNode;
  children: ReactNode;
}) {
  const business = useAuth().tenant?.tenant.name;
  const info = reportInfo(report);
  return (
    <div className="report-print">
      <div className="print:hidden">
        <BackLink href="/finance/reports">All reports</BackLink>
        <PageHeader
          title={info.title}
          description={info.description}
          actions={
            <div className="flex gap-2">
              {onCsv && (
                <Button variant="secondary" onClick={onCsv}>
                  <Download className="size-4" aria-hidden /> Download CSV
                </Button>
              )}
              <Button variant="secondary" onClick={() => window.print()}>
                <Printer className="size-4" aria-hidden /> Print
              </Button>
            </div>
          }
        />
      </div>
      <header className="mb-4 hidden print:block">
        <p className="text-sm">{business}</p>
        <h1 className="text-xl font-semibold">{info.title}</h1>
        <p className="text-sm">{period}</p>
        <p className="text-xs">Printed {formatDateTime(new Date().toISOString())}</p>
      </header>
      {filters && (
        <div className="mb-4 rounded-lg border border-line bg-surface p-5 print:hidden">
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">{filters}</div>
        </div>
      )}
      <section className="rounded-lg border border-line bg-surface p-5 print:border-0 print:p-0">
        <p className="mb-4 text-sm text-ink-muted print:hidden">{period}</p>
        {children}
      </section>
    </div>
  );
}

/** A period preset and the from and to dates (three fields for the filter grid). */
export function PeriodFields({
  from,
  to,
  onChange,
}: {
  from: string;
  to: string;
  onChange: (range: { from: string; to: string }) => void;
}) {
  const preset = matchingPreset(from, to);
  return (
    <>
      <Field label="Period">
        <Select
          value={preset}
          onChange={(e) => {
            if (e.target.value) onChange(presetRange(e.target.value as PeriodPreset));
          }}
        >
          <option value="">Custom dates</option>
          {PERIOD_PRESETS.map((p) => (
            <option key={p} value={p}>
              {PRESET_LABELS[p]}
            </option>
          ))}
        </Select>
      </Field>
      <Field label="From">
        <Input type="date" value={from} required onChange={(e) => onChange({ from: e.target.value, to })} />
      </Field>
      <Field label="To">
        <Input type="date" value={to} required onChange={(e) => onChange({ from, to: e.target.value })} />
      </Field>
    </>
  );
}

/** The comparison column picker; disabled without the reports.advanced plan feature. */
export function CompareField({
  value,
  onChange,
  advanced,
}: {
  value: ReportCompare;
  onChange: (v: ReportCompare) => void;
  advanced: boolean;
}) {
  return (
    <Field
      label="Compare with"
      hint={advanced ? undefined : 'Comparisons are in the Professional plan and up.'}
    >
      <Select
        value={advanced ? value : 'none'}
        disabled={!advanced}
        onChange={(e) => onChange(e.target.value as ReportCompare)}
      >
        {REPORT_COMPARISONS.map((c) => (
          <option key={c} value={c}>
            {COMPARE_LABELS[c]}
          </option>
        ))}
      </Select>
    </Field>
  );
}

/** An advanced report on a plan without reports.advanced: a plain notice, no figures. */
export function AdvancedNotice({ report }: { report: ReportKey }) {
  const auth = useAuth();
  const info = reportInfo(report);
  return (
    <>
      <BackLink href="/finance/reports">All reports</BackLink>
      <PageHeader title={info.title} description={info.description} />
      <EmptyState title={`${info.title} is in the Professional plan and up`}>
        {auth.can('billing.read') ? (
          <>
            See <Link href="/settings/plan">Settings → Plan and usage</Link> to change the plan.
          </>
        ) : (
          'Ask the owner to change the plan.'
        )}
      </EmptyState>
    </>
  );
}

/** Loading, error and empty states around a report's figures. */
export function ReportBody<T>({
  query,
  ready,
  isEmpty,
  empty,
  children,
}: {
  query: UseQueryResult<T>;
  /** False while a filter is incomplete (no request is sent). */
  ready: boolean;
  isEmpty: (data: T) => boolean;
  empty: string;
  children: (data: T) => ReactNode;
}) {
  if (!ready) return <Alert kind="info">Choose the dates to see the report.</Alert>;
  if (query.isError) return <Alert>{reportErrorMessage(query.error)}</Alert>;
  if (query.isLoading || query.data === undefined) return <Loading />;
  if (isEmpty(query.data)) return <EmptyState title={empty} />;
  return <>{children(query.data)}</>;
}

export interface ReportHead {
  label: string;
  sub?: string;
  /** Amount columns are right-aligned. */
  numeric?: boolean;
}

export function ReportTable({ head, children }: { head: ReportHead[]; children: ReactNode }) {
  return (
    <div className="overflow-x-auto print:overflow-visible">
      <table className="w-full text-left text-sm">
        <thead>
          <tr className="border-b border-line text-xs uppercase tracking-wide text-ink-muted">
            {head.map((h, i) => (
              <th
                key={`${h.label}-${i}`}
                className={cx('px-3 py-2 align-bottom font-medium', h.numeric && 'text-right')}
              >
                {h.label}
                {h.sub && <span className="block font-normal normal-case tracking-normal">{h.sub}</span>}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>{children}</tbody>
      </table>
    </div>
  );
}

export const numCell = 'whitespace-nowrap px-3 py-2 text-right align-top tabular-nums';

/** A heading row across the table (a statement section). */
export function SectionRow({ label, span }: { label: string; span: number }) {
  return (
    <tr>
      <td
        colSpan={span}
        className="px-3 pb-1 pt-5 text-xs font-semibold uppercase tracking-wide text-ink-muted"
      >
        {label}
      </td>
    </tr>
  );
}

/**
 * A row of a statement: a label (optionally a link and a code) and its amounts. `total` is a section
 * total (bold, rule above); `key` is a key line such as gross or net profit (bold, emphasised).
 */
export function AmountRow({
  label,
  code,
  href,
  cells,
  tone = 'line',
}: {
  label: string;
  code?: string;
  href?: string;
  /** Formatted amounts, one per column. */
  cells: ReactNode[];
  tone?: 'line' | 'total' | 'key';
}) {
  const row = cx(
    tone === 'line' && 'hover:bg-canvas',
    tone === 'total' && 'border-t border-line font-semibold',
    tone === 'key' && 'border-y-2 border-ink-faint bg-brand-50 font-bold print:bg-transparent',
  );
  return (
    <tr className={row}>
      <td className={cx('px-3 py-2 align-top', tone === 'line' && 'pl-6')}>
        {code && <span className="mr-2 font-mono text-xs text-ink-muted">{code}</span>}
        {href ? (
          <Link href={href} className="text-brand-700 hover:underline">
            {label}
          </Link>
        ) : (
          label
        )}
      </td>
      {cells.map((c, i) => (
        <td key={i} className={numCell}>
          {c}
        </td>
      ))}
    </tr>
  );
}
