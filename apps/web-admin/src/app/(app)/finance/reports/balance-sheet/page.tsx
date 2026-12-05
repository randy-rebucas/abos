'use client';

import type { BalanceSheet, ReportCompare, StatementSection } from '@abos/contracts';
import { Fragment, useState } from 'react';
import { useCurrency } from '@/components/finance-fields';
import {
  AmountRow,
  CompareField,
  ReportBody,
  ReportLayout,
  ReportTable,
  SectionRow,
} from '@/components/report-kit';
import { Alert, Field, Input } from '@/components/ui';
import { csvMoney, downloadCsv } from '@/lib/finance';
import { formatDate, formatMoney, todayIso } from '@/lib/format';
import { columnHeading, COMPARE_LABELS, formatStatement, useReport, useReportsAccess } from '@/lib/reports';

const sum = (a: number[], b: number[]) => a.map((v, i) => v + (b[i] ?? 0));

export default function BalanceSheetPage() {
  const access = useReportsAccess();
  const currency = useCurrency();
  const [asOf, setAsOf] = useState(todayIso());
  const [compare, setCompare] = useState<ReportCompare>('none');
  const cmp = access.advanced ? compare : 'none';
  const ready = Boolean(asOf);
  const report = useReport<BalanceSheet>('balance-sheet', { asOf, compare: cmp }, access.statements && ready);

  if (!access.statements) return null;
  const period = `As of ${formatDate(asOf)}${
    cmp === 'none' ? '' : `, compared with ${COMPARE_LABELS[cmp].toLowerCase()}`
  }`;
  const fmt = (a: number[]) => a.map((v) => formatStatement(v, currency));
  // A balance is everything up to the date, so the ledger opens from the first entry.
  const ledgerHref = (accountId: string) =>
    `/finance/accounts/${accountId}?${new URLSearchParams({ from: '', to: asOf })}`;
  const isEmpty = (d: BalanceSheet) =>
    [...d.assets, ...d.liabilities, d.equity].every((s) => s.rows.length === 0) &&
    d.profitForYear.every((v) => v === 0);

  const exportCsv = () => {
    const d = report.data;
    if (!d) return;
    const heads = d.columns.map((c) => {
      const h = columnHeading(c, true);
      return `${h.label} (${h.sub})`;
    });
    const rows: (string | number)[][] = [['Group', 'Section', 'Code', 'Account', ...heads]];
    const section = (group: string, s: StatementSection) => {
      for (const r of s.rows) rows.push([group, s.label, r.code, r.name, ...r.amounts.map(csvMoney)]);
      rows.push([group, s.label, '', `Total ${s.label.toLowerCase()}`, ...s.total.map(csvMoney)]);
    };
    d.assets.forEach((s) => section('Assets', s));
    rows.push(['Assets', '', '', 'Total assets', ...d.totalAssets.map(csvMoney)]);
    d.liabilities.forEach((s) => section('Liabilities', s));
    rows.push(['Liabilities', '', '', 'Total liabilities', ...d.totalLiabilities.map(csvMoney)]);
    for (const r of d.equity.rows)
      rows.push(['Equity', d.equity.label, r.code, r.name, ...r.amounts.map(csvMoney)]);
    rows.push(['Equity', d.equity.label, '', 'Profit for the year', ...d.profitForYear.map(csvMoney)]);
    rows.push(['Equity', '', '', 'Total equity', ...d.totalEquity.map(csvMoney)]);
    rows.push([
      '',
      '',
      '',
      'Total liabilities and equity',
      ...sum(d.totalLiabilities, d.totalEquity).map(csvMoney),
    ]);
    rows.push(['', '', '', 'Difference', ...d.difference.map(csvMoney)]);
    downloadCsv(`balance-sheet-${asOf}.csv`, rows);
  };

  return (
    <ReportLayout
      report="balance-sheet"
      period={period}
      onCsv={report.data && !isEmpty(report.data) ? exportCsv : undefined}
      filters={
        <>
          <Field label="As of">
            <Input type="date" value={asOf} required onChange={(e) => setAsOf(e.target.value)} />
          </Field>
          <CompareField value={compare} onChange={setCompare} advanced={access.advanced} />
        </>
      }
    >
      <ReportBody
        query={report}
        ready={ready}
        isEmpty={isEmpty}
        empty="Nothing posted to the books up to this date"
      >
        {(d) => {
          const span = d.columns.length + 1;
          const section = (s: StatementSection) =>
            s.rows.length > 0 && (
              <Fragment key={s.key}>
                <SectionRow label={s.label} span={span} />
                {s.rows.map((r) => (
                  <AmountRow
                    key={r.accountId}
                    code={r.code}
                    label={r.name}
                    href={ledgerHref(r.accountId)}
                    cells={fmt(r.amounts)}
                  />
                ))}
                <AmountRow tone="total" label={`Total ${s.label.toLowerCase()}`} cells={fmt(s.total)} />
              </Fragment>
            );
          const off = d.difference.some((v) => v !== 0);
          return (
            <div className="space-y-4">
              {off && (
                <Alert>
                  The balance sheet does not balance: assets differ from liabilities and equity by{' '}
                  {d.difference
                    .map((v, i) => `${formatMoney(v, currency)} (${columnHeading(d.columns[i]!, true).sub})`)
                    .filter((_, i) => d.difference[i] !== 0)
                    .join(', ')}
                  . Check the trial balance for the same date.
                </Alert>
              )}
              <ReportTable
                head={[
                  { label: 'Account' },
                  ...d.columns.map((c) => ({ ...columnHeading(c, true), numeric: true })),
                ]}
              >
                <SectionRow label="Assets" span={span} />
                {d.assets.map(section)}
                <AmountRow tone="key" label="Total assets" cells={fmt(d.totalAssets)} />
                <SectionRow label="Liabilities" span={span} />
                {d.liabilities.map(section)}
                <AmountRow tone="total" label="Total liabilities" cells={fmt(d.totalLiabilities)} />
                <SectionRow label={d.equity.label} span={span} />
                {d.equity.rows.map((r) => (
                  <AmountRow
                    key={r.accountId}
                    code={r.code}
                    label={r.name}
                    href={ledgerHref(r.accountId)}
                    cells={fmt(r.amounts)}
                  />
                ))}
                <AmountRow label="Profit for the year" cells={fmt(d.profitForYear)} />
                <AmountRow tone="total" label="Total equity" cells={fmt(d.totalEquity)} />
                <AmountRow
                  tone="key"
                  label="Total liabilities and equity"
                  cells={fmt(sum(d.totalLiabilities, d.totalEquity))}
                />
                {off && (
                  <AmountRow
                    tone="total"
                    label="Difference"
                    cells={d.difference.map((v) => formatStatement(v, currency, formatMoney(0, currency)))}
                  />
                )}
              </ReportTable>
              <p className="text-xs text-ink-muted">
                Profit for the year runs from the start of the financial year (
                {d.fiscalYearStart.map((f) => formatDate(f)).join(', ')}); profit from earlier years is in
                retained earnings.
              </p>
            </div>
          );
        }}
      </ReportBody>
    </ReportLayout>
  );
}
