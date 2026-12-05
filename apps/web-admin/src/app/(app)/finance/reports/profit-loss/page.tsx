'use client';

import type { ProfitLoss, ReportCompare } from '@abos/contracts';
import { Fragment, useState } from 'react';
import { BranchSelect, useCurrency } from '@/components/finance-fields';
import {
  AmountRow,
  CompareField,
  PeriodFields,
  ReportBody,
  ReportLayout,
  ReportTable,
  SectionRow,
} from '@/components/report-kit';
import { Field } from '@/components/ui';
import { useAuth } from '@/lib/auth';
import { csvMoney, downloadCsv } from '@/lib/finance';
import {
  columnHeading,
  COMPARE_LABELS,
  formatStatement,
  periodText,
  presetRange,
  useReport,
  useReportsAccess,
} from '@/lib/reports';

/** Lines shown after a section: gross profit after cost of sales, operating profit after expenses. */
const AFTER: Record<
  string,
  { label: string; field: 'grossProfit' | 'operatingProfit'; tone: 'key' | 'total' }
> = {
  cogs: { label: 'Gross profit', field: 'grossProfit', tone: 'key' },
  operating_expense: { label: 'Operating profit', field: 'operatingProfit', tone: 'total' },
};

export default function ProfitLossPage() {
  const auth = useAuth();
  const access = useReportsAccess();
  const currency = useCurrency();
  const [range, setRange] = useState(() => presetRange('this_month'));
  const [branchId, setBranchId] = useState('');
  const [compare, setCompare] = useState<ReportCompare>('none');
  const cmp = access.advanced ? compare : 'none';
  const ready = Boolean(range.from && range.to);
  const report = useReport<ProfitLoss>(
    'profit-loss',
    { from: range.from, to: range.to, branchId: branchId || undefined, compare: cmp },
    access.statements && ready,
  );

  if (!access.statements) return null;
  const branchName = auth.tenant?.branches.find((b) => b.id === branchId)?.name;
  const period = `${periodText(range.from, range.to)}, ${branchName ?? 'all branches'}${
    cmp === 'none' ? '' : `, compared with ${COMPARE_LABELS[cmp].toLowerCase()}`
  }`;
  const fmt = (a: number[]) => a.map((v) => formatStatement(v, currency));
  const ledgerHref = (accountId: string) => {
    const q = new URLSearchParams({ from: range.from, to: range.to });
    if (branchId) q.set('branchId', branchId);
    return `/finance/accounts/${accountId}?${q}`;
  };
  const isEmpty = (d: ProfitLoss) => d.sections.every((s) => s.rows.length === 0);

  const exportCsv = () => {
    const d = report.data;
    if (!d) return;
    const heads = d.columns.map((c) => {
      const h = columnHeading(c);
      return `${h.label} (${h.sub})`;
    });
    const rows: (string | number)[][] = [['Section', 'Code', 'Account', ...heads]];
    for (const s of d.sections) {
      for (const r of s.rows) rows.push([s.label, r.code, r.name, ...r.amounts.map(csvMoney)]);
      rows.push([s.label, '', `Total ${s.label.toLowerCase()}`, ...s.total.map(csvMoney)]);
      const after = AFTER[s.key];
      if (after) rows.push(['', '', after.label, ...d[after.field].map(csvMoney)]);
    }
    rows.push(['', '', 'Net profit', ...d.netProfit.map(csvMoney)]);
    downloadCsv(
      `profit-and-loss-${range.from}-to-${range.to}${branchName ? `-${branchName}` : ''}.csv`,
      rows,
    );
  };

  return (
    <ReportLayout
      report="profit-loss"
      period={period}
      onCsv={report.data && !isEmpty(report.data) ? exportCsv : undefined}
      filters={
        <>
          <PeriodFields from={range.from} to={range.to} onChange={setRange} />
          <Field label="Branch" hint="Lines posted without a branch are left out of a branch's figures">
            <BranchSelect
              emptyLabel="All branches"
              value={branchId}
              onChange={(e) => setBranchId(e.target.value)}
            />
          </Field>
          <CompareField value={compare} onChange={setCompare} advanced={access.advanced} />
        </>
      }
    >
      <ReportBody
        query={report}
        ready={ready}
        isEmpty={isEmpty}
        empty="Nothing posted to income or expense accounts in this period"
      >
        {(d) => {
          const span = d.columns.length + 1;
          return (
            <ReportTable
              head={[{ label: 'Account' }, ...d.columns.map((c) => ({ ...columnHeading(c), numeric: true }))]}
            >
              {d.sections.map((s) => {
                const after = AFTER[s.key];
                return (
                  <Fragment key={s.key}>
                    {s.rows.length > 0 && (
                      <>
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
                        <AmountRow
                          tone="total"
                          label={`Total ${s.label.toLowerCase()}`}
                          cells={fmt(s.total)}
                        />
                      </>
                    )}
                    {after && <AmountRow tone={after.tone} label={after.label} cells={fmt(d[after.field])} />}
                  </Fragment>
                );
              })}
              <AmountRow tone="key" label="Net profit" cells={fmt(d.netProfit)} />
            </ReportTable>
          );
        }}
      </ReportBody>
    </ReportLayout>
  );
}
