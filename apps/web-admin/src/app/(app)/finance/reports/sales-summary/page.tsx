'use client';

import type { SalesSummary, TenderMethod } from '@abos/contracts';
import { SALES_GROUPINGS } from '@abos/contracts';
import { useState } from 'react';
import { BranchSelect, useCurrency } from '@/components/finance-fields';
import { SalesChart } from '@/components/sales-chart';
import { numCell, PeriodFields, ReportBody, ReportLayout, ReportTable } from '@/components/report-kit';
import { Facts, Field, Select } from '@/components/ui';
import { useAuth } from '@/lib/auth';
import { csvMoney, downloadCsv } from '@/lib/finance';
import { formatMoney, formatQty } from '@/lib/format';
import { PAYMENT_LABELS } from '@/lib/pos';
import { periodText, presetRange, useReport, useReportsAccess } from '@/lib/reports';

type Grouping = (typeof SALES_GROUPINGS)[number];

const GROUP_LABELS: Record<Grouping, string> = {
  day: 'Day',
  month: 'Month',
  branch: 'Branch',
  category: 'Category',
  product: 'Product',
};

type Figures = SalesSummary['totals'];

const methodLabel = (m: string) => PAYMENT_LABELS[m as TenderMethod] ?? m;

export default function SalesSummaryPage() {
  const auth = useAuth();
  const access = useReportsAccess();
  const currency = useCurrency();
  const [range, setRange] = useState(() => presetRange('this_month'));
  const [branchId, setBranchId] = useState('');
  const [groupBy, setGroupBy] = useState<Grouping>('day');
  const ready = Boolean(range.from && range.to);
  const report = useReport<SalesSummary>(
    'sales-summary',
    { from: range.from, to: range.to, branchId: branchId || undefined, groupBy },
    access.sales && ready,
  );

  if (!access.sales) return null;
  const branchName = auth.tenant?.branches.find((b) => b.id === branchId)?.name;
  const period = `${periodText(range.from, range.to)}, ${branchName ?? 'all branches'}, by ${GROUP_LABELS[
    groupBy
  ].toLowerCase()}`;
  const money = (v: number) => formatMoney(v, currency);
  const byLine = groupBy === 'category' || groupBy === 'product';
  const isEmpty = (d: SalesSummary) => d.rows.length === 0 && d.voids.count === 0 && d.payments.length === 0;

  const figureHeads = [
    byLine ? 'Sale lines' : 'Sales',
    ...(byLine ? ['Quantity'] : []),
    'Gross sales',
    'Discounts',
    'VAT exemption',
    'Returns',
    'Net sales',
    'VAT',
  ];
  const figures = (f: Figures): string[] => [
    String(f.transactions),
    ...(byLine ? [formatQty(f.quantity)] : []),
    money(f.grossSales),
    money(f.discounts),
    money(f.vatExemption),
    money(f.returns),
    money(f.netSales),
    money(f.vat),
  ];
  const csvFigures = (f: Figures): (string | number)[] => [
    f.transactions,
    ...(byLine ? [f.quantity] : []),
    csvMoney(f.grossSales),
    csvMoney(f.discounts),
    csvMoney(f.vatExemption),
    csvMoney(f.returns),
    csvMoney(f.netSales),
    csvMoney(f.vat),
  ];

  const exportCsv = () => {
    const d = report.data;
    if (!d) return;
    const rows: (string | number)[][] = [
      [GROUP_LABELS[d.groupBy], ...figureHeads],
      ...d.rows.map((r) => [r.label, ...csvFigures(r)]),
      ['Totals', ...csvFigures(d.totals)],
      [],
      ['Voided sales', d.voids.count, csvMoney(d.voids.total)],
      [],
      ['Payment method', 'Collected', 'Refunded', 'Net'],
      ...d.payments.map((p) => [
        methodLabel(p.method),
        csvMoney(p.collected),
        csvMoney(p.refunded),
        csvMoney(p.net),
      ]),
    ];
    downloadCsv(
      `sales-summary-${range.from}-to-${range.to}-by-${d.groupBy}${branchName ? `-${branchName}` : ''}.csv`,
      rows,
    );
  };

  return (
    <ReportLayout
      report="sales-summary"
      period={period}
      onCsv={report.data && !isEmpty(report.data) ? exportCsv : undefined}
      filters={
        <>
          <PeriodFields from={range.from} to={range.to} onChange={setRange} />
          <Field label="Branch">
            <BranchSelect
              emptyLabel="All branches"
              value={branchId}
              onChange={(e) => setBranchId(e.target.value)}
            />
          </Field>
          <Field label="Group by">
            <Select value={groupBy} onChange={(e) => setGroupBy(e.target.value as Grouping)}>
              {SALES_GROUPINGS.map((g) => (
                <option key={g} value={g}>
                  {GROUP_LABELS[g]}
                </option>
              ))}
            </Select>
          </Field>
        </>
      }
    >
      <ReportBody query={report} ready={ready} isEmpty={isEmpty} empty="No sales in this period">
        {(d) => (
          <div className="space-y-8">
            {d.rows.length > 0 && <SalesChart data={d} currency={currency} />}
            <ReportTable
              head={[
                { label: GROUP_LABELS[d.groupBy] },
                ...figureHeads.map((label) => ({ label, numeric: true })),
              ]}
            >
              {d.rows.map((r, i) => (
                <tr key={r.key ?? `none-${i}`} className="border-b border-line hover:bg-canvas">
                  <td className="px-3 py-2 align-top">{r.label}</td>
                  {figures(r).map((v, j) => (
                    <td key={j} className={numCell}>
                      {v}
                    </td>
                  ))}
                </tr>
              ))}
              <tr className="border-t border-line font-semibold">
                <td className="px-3 py-2">Totals</td>
                {figures(d.totals).map((v, j) => (
                  <td key={j} className={j === (byLine ? 6 : 5) ? `${numCell} font-bold` : numCell}>
                    {v}
                  </td>
                ))}
              </tr>
            </ReportTable>
            <p className="text-xs text-ink-muted">
              Completed sales on their business date and returns on theirs; voided sales are left out. Net
              sales is gross sales less discounts, VAT exemption and returns, VAT included. The figures match
              the X and Z readings for the same days.
            </p>

            <div>
              <h2 className="mb-2 text-base font-semibold">Voided sales</h2>
              <Facts
                items={[
                  ['Count', String(d.voids.count)],
                  ['Total', money(d.voids.total)],
                ]}
              />
            </div>

            <div>
              <h2 className="mb-2 text-base font-semibold">Payments</h2>
              {d.payments.length === 0 ? (
                <p className="text-sm text-ink-muted">No payments in this period.</p>
              ) : (
                <ReportTable
                  head={[
                    { label: 'Method' },
                    { label: 'Collected', numeric: true },
                    { label: 'Refunded', numeric: true },
                    { label: 'Net', numeric: true },
                  ]}
                >
                  {d.payments.map((p) => (
                    <tr key={p.method} className="border-b border-line">
                      <td className="px-3 py-2">{methodLabel(p.method)}</td>
                      <td className={numCell}>{money(p.collected)}</td>
                      <td className={numCell}>{money(p.refunded)}</td>
                      <td className={numCell}>{money(p.net)}</td>
                    </tr>
                  ))}
                  <tr className="font-semibold">
                    <td className="px-3 py-2">Totals</td>
                    <td className={numCell}>{money(d.payments.reduce((s, p) => s + p.collected, 0))}</td>
                    <td className={numCell}>{money(d.payments.reduce((s, p) => s + p.refunded, 0))}</td>
                    <td className={numCell}>{money(d.payments.reduce((s, p) => s + p.net, 0))}</td>
                  </tr>
                </ReportTable>
              )}
            </div>
          </div>
        )}
      </ReportBody>
    </ReportLayout>
  );
}
