'use client';

import type { VatSummary } from '@abos/contracts';
import { useState } from 'react';
import { useCurrency } from '@/components/finance-fields';
import { numCell, PeriodFields, ReportBody, ReportLayout, ReportTable } from '@/components/report-kit';
import { csvMoney, downloadCsv, monthName } from '@/lib/finance';
import { formatMoney } from '@/lib/format';
import { formatStatement, periodText, presetRange, useReport, useReportsAccess } from '@/lib/reports';

type Figures = VatSummary['totals'];

const HEADS = [
  'Vatable sales',
  'VAT-exempt sales',
  'Zero-rated sales',
  'Output VAT',
  'Purchases VAT',
  'Expenses VAT',
  'Input VAT',
  'Net VAT',
];

const values = (f: Figures) => [
  f.vatableSales,
  f.vatExemptSales,
  f.zeroRatedSales,
  f.outputVat,
  f.purchasesVat,
  f.expensesVat,
  f.inputVat,
  f.netVat,
];

export default function VatSummaryPage() {
  const access = useReportsAccess();
  const currency = useCurrency();
  const [range, setRange] = useState(() => presetRange('this_quarter'));
  const ready = Boolean(range.from && range.to);
  const report = useReport<VatSummary>(
    'vat-summary',
    { from: range.from, to: range.to },
    access.statements && ready,
  );

  if (!access.statements) return null;
  const zero = formatMoney(0, currency);
  const cells = (f: Figures) => values(f).map((v) => formatStatement(v, currency, zero));
  const isEmpty = (d: VatSummary) =>
    values(d.totals).every((v) => v === 0) && d.ledger.outputVat === 0 && d.ledger.inputVat === 0;

  const exportCsv = () => {
    const d = report.data;
    if (!d) return;
    downloadCsv(`vat-summary-${range.from}-to-${range.to}.csv`, [
      ['Month', ...HEADS],
      ...d.months.map((m) => [m.month, ...values(m).map(csvMoney)]),
      ['Totals', ...values(d.totals).map(csvMoney)],
      [],
      ['Reconciliation', 'From documents', 'In the books', 'Difference'],
      [
        'Output VAT',
        csvMoney(d.totals.outputVat),
        csvMoney(d.ledger.outputVat),
        csvMoney(d.totals.outputVat - d.ledger.outputVat),
      ],
      [
        'Input VAT',
        csvMoney(d.totals.inputVat),
        csvMoney(d.ledger.inputVat),
        csvMoney(d.totals.inputVat - d.ledger.inputVat),
      ],
    ]);
  };

  return (
    <ReportLayout
      report="vat-summary"
      period={`${periodText(range.from, range.to)}, whole business`}
      onCsv={report.data && !isEmpty(report.data) ? exportCsv : undefined}
      filters={<PeriodFields from={range.from} to={range.to} onChange={setRange} />}
    >
      <ReportBody query={report} ready={ready} isEmpty={isEmpty} empty="No VAT in this period">
        {(d) => {
          const recon = [
            { label: 'Output VAT', docs: d.totals.outputVat, books: d.ledger.outputVat },
            { label: 'Input VAT', docs: d.totals.inputVat, books: d.ledger.inputVat },
          ];
          const off = recon.some((r) => r.docs !== r.books);
          return (
            <div className="space-y-8">
              <ReportTable head={[{ label: 'Month' }, ...HEADS.map((label) => ({ label, numeric: true }))]}>
                {d.months.map((m) => (
                  <tr key={m.month} className="border-b border-line hover:bg-canvas">
                    <td className="whitespace-nowrap px-3 py-2">{monthName(`${m.month}-01`)}</td>
                    {cells(m).map((v, i) => (
                      <td key={i} className={numCell}>
                        {v}
                      </td>
                    ))}
                  </tr>
                ))}
                <tr className="border-t border-line font-semibold">
                  <td className="px-3 py-2">Totals</td>
                  {cells(d.totals).map((v, i) => (
                    <td key={i} className={i === 7 ? `${numCell} font-bold` : numCell}>
                      {v}
                    </td>
                  ))}
                </tr>
              </ReportTable>
              <p className="text-xs text-ink-muted">
                Sales less returns, without VAT. Input VAT is from supplier invoices (by invoice date) and
                expenses (by expense date) that are not void. Net VAT in parentheses is excess input VAT.
              </p>

              <div className="max-w-2xl rounded-lg border border-line p-4">
                <h2 className="mb-2 text-base font-semibold">Reconciliation with the books</h2>
                <ReportTable
                  head={[
                    { label: '' },
                    { label: 'From documents', numeric: true },
                    { label: 'In the books', numeric: true },
                    { label: 'Difference', numeric: true },
                  ]}
                >
                  {recon.map((r) => (
                    <tr key={r.label} className="border-b border-line">
                      <td className="px-3 py-2">{r.label}</td>
                      <td className={numCell}>{formatMoney(r.docs, currency)}</td>
                      <td className={numCell}>{formatMoney(r.books, currency)}</td>
                      <td
                        className={`${numCell} font-semibold ${r.docs === r.books ? 'text-success' : 'text-warn'}`}
                      >
                        {formatStatement(r.docs - r.books, currency, zero)}
                      </td>
                    </tr>
                  ))}
                </ReportTable>
                <p className="mt-3 text-sm text-ink-muted">
                  {off
                    ? 'The documents and the VAT accounts differ. Differences come from documents dated before the books started, or from manual journals posted to the VAT accounts.'
                    : 'The documents agree with the movement on the VAT accounts in the books.'}
                </p>
              </div>
            </div>
          );
        }}
      </ReportBody>
    </ReportLayout>
  );
}
