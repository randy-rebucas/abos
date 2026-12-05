'use client';

import type { BranchProfitability } from '@abos/contracts';
import { Fragment, useState } from 'react';
import { useCurrency } from '@/components/finance-fields';
import {
  AdvancedNotice,
  AmountRow,
  PeriodFields,
  ReportBody,
  ReportLayout,
  ReportTable,
} from '@/components/report-kit';
import { Checkbox } from '@/components/ui';
import { csvMoney, downloadCsv } from '@/lib/finance';
import { formatStatement, periodText, presetRange, useReport, useReportsAccess } from '@/lib/reports';

type MoneyLine = Exclude<
  keyof BranchProfitability,
  'from' | 'to' | 'allocated' | 'columns' | 'grossMarginBp'
>;

const LINES: { field: MoneyLine; label: string; tone?: 'total' | 'key' }[] = [
  { field: 'revenue', label: 'Revenue' },
  { field: 'costOfSales', label: 'Cost of sales' },
  { field: 'grossProfit', label: 'Gross profit', tone: 'key' },
  { field: 'operatingExpenses', label: 'Operating expenses' },
  { field: 'otherIncome', label: 'Other income' },
  { field: 'otherExpenses', label: 'Other expenses' },
  { field: 'allocatedOverheads', label: 'Allocated overheads' },
  { field: 'netProfit', label: 'Net profit', tone: 'key' },
];

const margin = (bp: number | null) => (bp === null ? '–' : `${(bp / 100).toFixed(1)}%`);

export default function BranchProfitabilityPage() {
  const access = useReportsAccess();
  const currency = useCurrency();
  const [range, setRange] = useState(() => presetRange('this_month'));
  const [allocate, setAllocate] = useState(false);
  const ready = Boolean(range.from && range.to);
  const report = useReport<BranchProfitability>(
    'branch-profitability',
    { from: range.from, to: range.to, allocate: String(allocate) },
    access.statements && access.advanced && ready,
  );

  if (!access.statements) return null;
  if (!access.advanced) return <AdvancedNotice report="branch-profitability" />;
  const period = `${periodText(range.from, range.to)}, ${
    allocate ? 'overheads spread by share of revenue' : 'overheads without a branch shown as Unassigned'
  }`;
  const lines = (d: BranchProfitability) =>
    LINES.filter((l) => l.field !== 'allocatedOverheads' || d.allocated);
  const isEmpty = (d: BranchProfitability) => LINES.every((l) => d[l.field].every((v) => v === 0));

  const exportCsv = () => {
    const d = report.data;
    if (!d) return;
    const rows: (string | number)[][] = [['', ...d.columns.map((c) => c.name)]];
    for (const l of lines(d)) {
      rows.push([l.label, ...d[l.field].map(csvMoney)]);
      if (l.field === 'grossProfit')
        rows.push([
          'Gross margin',
          ...d.grossMarginBp.map((bp) => (bp === null ? '' : (bp / 100).toFixed(2))),
        ]);
    }
    downloadCsv(`branch-profitability-${range.from}-to-${range.to}${allocate ? '-allocated' : ''}.csv`, rows);
  };

  return (
    <ReportLayout
      report="branch-profitability"
      period={period}
      onCsv={report.data && !isEmpty(report.data) ? exportCsv : undefined}
      filters={
        <>
          <PeriodFields from={range.from} to={range.to} onChange={setRange} />
          <div className="flex items-end pb-2">
            <Checkbox
              label="Spread overheads over branches"
              description="By each branch's share of revenue, instead of an Unassigned column"
              checked={allocate}
              onChange={(e) => setAllocate(e.target.checked)}
            />
          </div>
        </>
      }
    >
      <ReportBody
        query={report}
        ready={ready}
        isEmpty={isEmpty}
        empty="Nothing posted to income or expense accounts in this period"
      >
        {(d) => (
          <div className="space-y-3">
            <ReportTable head={[{ label: '' }, ...d.columns.map((c) => ({ label: c.name, numeric: true }))]}>
              {lines(d).map((l) => (
                <Fragment key={l.field}>
                  <AmountRow
                    tone={l.tone ?? 'line'}
                    label={l.label}
                    cells={d[l.field].map((v) => formatStatement(v, currency))}
                  />
                  {l.field === 'grossProfit' && (
                    <AmountRow label="Gross margin" cells={d.grossMarginBp.map(margin)} />
                  )}
                </Fragment>
              ))}
            </ReportTable>
            <p className="text-xs text-ink-muted">
              {d.allocated
                ? 'Income and costs posted without a branch are spread over the branches by their share of revenue (Allocated overheads).'
                : 'Income and costs posted without a branch are in the Unassigned column. Tick "Spread overheads over branches" to share them out by revenue.'}
            </p>
          </div>
        )}
      </ReportBody>
    </ReportLayout>
  );
}
