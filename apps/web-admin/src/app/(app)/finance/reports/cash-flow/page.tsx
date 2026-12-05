'use client';

import type { CashFlow, ReportCompare } from '@abos/contracts';
import { Fragment, useState } from 'react';
import { useCurrency } from '@/components/finance-fields';
import {
  AdvancedNotice,
  AmountRow,
  CompareField,
  PeriodFields,
  ReportBody,
  ReportLayout,
  ReportTable,
  SectionRow,
} from '@/components/report-kit';
import { csvMoney, downloadCsv } from '@/lib/finance';
import { formatDate } from '@/lib/format';
import {
  columnHeading,
  COMPARE_LABELS,
  formatStatement,
  periodText,
  presetRange,
  useReport,
  useReportsAccess,
} from '@/lib/reports';

const ACTIVITY_LABELS: Record<CashFlow['activities'][number]['key'], string> = {
  operating: 'operating activities',
  investing: 'investing activities',
  financing: 'financing activities',
};

export default function CashFlowPage() {
  const access = useReportsAccess();
  const currency = useCurrency();
  const [range, setRange] = useState(() => presetRange('this_month'));
  const [compare, setCompare] = useState<ReportCompare>('none');
  const ready = Boolean(range.from && range.to);
  const report = useReport<CashFlow>(
    'cash-flow',
    { from: range.from, to: range.to, compare },
    access.statements && access.advanced && ready,
  );

  if (!access.statements) return null;
  if (!access.advanced) return <AdvancedNotice report="cash-flow" />;
  const period = `${periodText(range.from, range.to)}${
    compare === 'none' ? '' : `, compared with ${COMPARE_LABELS[compare].toLowerCase()}`
  }`;
  const fmt = (a: number[]) => a.map((v) => formatStatement(v, currency));
  const isEmpty = (d: CashFlow) =>
    d.activities.every((a) => a.lines.every((l) => l.amounts.every((v) => v === 0))) &&
    d.opening.every((v) => v === 0) &&
    d.closing.every((v) => v === 0);

  const exportCsv = () => {
    const d = report.data;
    if (!d) return;
    const heads = d.columns.map((c) => {
      const h = columnHeading(c);
      return `${h.label} (${h.sub})`;
    });
    const rows: (string | number)[][] = [['Activity', 'Line', ...heads]];
    rows.push(['', 'Opening cash', ...d.opening.map(csvMoney)]);
    for (const a of d.activities) {
      for (const l of a.lines) rows.push([a.label, l.label, ...l.amounts.map(csvMoney)]);
      rows.push([a.label, `Net cash from ${ACTIVITY_LABELS[a.key]}`, ...a.total.map(csvMoney)]);
    }
    rows.push(['', 'Net change in cash', ...d.netChange.map(csvMoney)]);
    rows.push(['', 'Closing cash', ...d.closing.map(csvMoney)]);
    rows.push([]);
    rows.push(['Code', `Closing balance by account (${formatDate(range.to)})`]);
    for (const a of d.accounts) rows.push([a.code, a.name, csvMoney(a.closing)]);
    downloadCsv(`cash-flow-${range.from}-to-${range.to}.csv`, rows);
  };

  return (
    <ReportLayout
      report="cash-flow"
      period={period}
      onCsv={report.data && !isEmpty(report.data) ? exportCsv : undefined}
      filters={
        <>
          <PeriodFields from={range.from} to={range.to} onChange={setRange} />
          <CompareField value={compare} onChange={setCompare} advanced={access.advanced} />
        </>
      }
    >
      <ReportBody
        query={report}
        ready={ready}
        isEmpty={isEmpty}
        empty="No cash, bank or e-wallet balances or movements in this period"
      >
        {(d) => {
          const span = d.columns.length + 1;
          return (
            <div className="space-y-8">
              <ReportTable
                head={[{ label: '' }, ...d.columns.map((c) => ({ ...columnHeading(c), numeric: true }))]}
              >
                <AmountRow tone="total" label="Opening cash" cells={fmt(d.opening)} />
                {d.activities.map((a) => (
                  <Fragment key={a.key}>
                    <SectionRow label={ACTIVITY_LABELS[a.key]} span={span} />
                    {a.lines.map((l) => (
                      <AmountRow key={l.key} label={l.label} cells={fmt(l.amounts)} />
                    ))}
                    <AmountRow
                      tone="total"
                      label={`Net cash from ${ACTIVITY_LABELS[a.key]}`}
                      cells={fmt(a.total)}
                    />
                  </Fragment>
                ))}
                <AmountRow tone="total" label="Net change in cash" cells={fmt(d.netChange)} />
                <AmountRow tone="key" label="Closing cash" cells={fmt(d.closing)} />
              </ReportTable>
              {d.accounts.length > 0 && (
                <div>
                  <h2 className="mb-2 text-base font-semibold">
                    Closing balance by account, {formatDate(range.to)}
                  </h2>
                  <ReportTable head={[{ label: 'Account' }, { label: 'Closing', numeric: true }]}>
                    {d.accounts.map((a) => (
                      <AmountRow
                        key={a.accountId}
                        code={a.code}
                        label={a.name}
                        href={`/finance/accounts/${a.accountId}?${new URLSearchParams({
                          from: range.from,
                          to: range.to,
                        })}`}
                        cells={[formatStatement(a.closing, currency)]}
                      />
                    ))}
                    <AmountRow
                      tone="total"
                      label="Total"
                      cells={[formatStatement(d.closing[0] ?? 0, currency)]}
                    />
                  </ReportTable>
                </div>
              )}
            </div>
          );
        }}
      </ReportBody>
    </ReportLayout>
  );
}
