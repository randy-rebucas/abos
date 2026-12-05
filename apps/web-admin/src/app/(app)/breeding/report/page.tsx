'use client';

import { FRY_STAGES, type BreedingReport } from '@abos/contracts';
import { useQuery } from '@tanstack/react-query';
import { Download, Printer } from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';
import { numCell, PeriodFields, ReportTable } from '@/components/report-kit';
import { Alert, Button, Card, EmptyState, Facts, Field, Loading, PageHeader, Select } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { pairLabel, rate, useBreedingAccess } from '@/lib/breeding';
import { csvMoney, downloadCsv, monthStartIso } from '@/lib/finance';
import { formatDate, formatMoney, todayIso } from '@/lib/format';
import { useWarehouses } from '@/lib/queries';

/** The figures every level of the report shares. */
type Row = Omit<BreedingReport['totals'], 'activeFryBatches'>;

const HEAD = [
  { label: 'Spawns', numeric: true },
  { label: 'Eggs', numeric: true },
  { label: 'Hatched', sub: 'or born', numeric: true },
  { label: 'Hatch rate', numeric: true },
  { label: 'Lost', numeric: true },
  { label: 'Released', numeric: true },
  { label: 'Survival', numeric: true },
  { label: 'Added to pool', numeric: true },
  { label: 'Released value', numeric: true },
  { label: 'Cost per head', numeric: true },
  { label: 'Sold', numeric: true },
  { label: 'Revenue', sub: 'before VAT', numeric: true },
  { label: 'Cost of sales', numeric: true },
  { label: 'Gross profit', numeric: true },
];

function figures(r: Row, currency: string): string[] {
  const m = (v: number) => formatMoney(v, currency);
  return [
    String(r.spawns),
    String(r.eggs),
    String(r.hatched),
    rate(r.hatchRate),
    String(r.losses),
    String(r.released),
    rate(r.survivalRate),
    m(r.costIn),
    m(r.releasedValue),
    r.costPerReleased === null ? '—' : m(r.costPerReleased),
    String(r.soldHeads),
    m(r.revenue),
    m(r.costOfSales),
    m(r.grossProfit),
  ];
}

export default function BreedingReportPage() {
  const auth = useAuth();
  const tenantId = auth.tenant?.tenant.id;
  const access = useBreedingAccess();
  const warehouses = useWarehouses();
  const [range, setRange] = useState({ from: monthStartIso(), to: todayIso() });
  const [warehouseId, setWarehouseId] = useState('');
  const ready = !!range.from && !!range.to;
  const report = useQuery({
    queryKey: ['breeding-report', tenantId, range.from, range.to, warehouseId],
    queryFn: () =>
      api<BreedingReport>('/breeding/report', {
        query: { from: range.from, to: range.to, warehouseId: warehouseId || undefined },
      }),
    enabled: access.read && ready,
  });

  if (!access.read) return <Alert>Your role does not include breeding records.</Alert>;
  const r = report.data;
  const period = `Spawns from ${formatDate(range.from)} to ${formatDate(range.to)}`;

  const csv = () => {
    if (!r) return;
    const head = ['Level', 'Pair or fry batch', 'Listing or spawned on', ...HEAD.map((h) => h.label)];
    const plain = (x: Row) => [
      x.spawns,
      x.eggs,
      x.hatched,
      x.hatchRate ?? '',
      x.losses,
      x.released,
      x.survivalRate ?? '',
      csvMoney(x.costIn),
      csvMoney(x.releasedValue),
      x.costPerReleased === null ? '' : csvMoney(x.costPerReleased),
      x.soldHeads,
      csvMoney(x.revenue),
      csvMoney(x.costOfSales),
      csvMoney(x.grossProfit),
    ];
    downloadCsv(`breeding-${range.from}-${range.to}.csv`, [
      head,
      ['Total', '', '', ...plain(r.totals)],
      ...r.pairs.map((p) => ['Pair', pairLabel(p), p.listingName, ...plain(p)]),
      ...r.batches.map((b) => ['Fry batch', b.number, b.spawnedOn, ...plain(b)]),
    ]);
  };

  return (
    <div className="report-print">
      <div className="print:hidden">
        <PageHeader
          title="Breeding performance"
          description="Spawns in the period: what hatched, survived and was released, what went into the cost pools, and what the released offspring sold for against their cost."
          actions={
            <div className="flex gap-2">
              {r && (
                <Button variant="secondary" onClick={csv}>
                  <Download className="size-4" aria-hidden /> Download CSV
                </Button>
              )}
              <Button variant="secondary" onClick={() => window.print()}>
                <Printer className="size-4" aria-hidden /> Print
              </Button>
            </div>
          }
        />
        <div className="mb-4 rounded-lg border border-line bg-surface p-5">
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <PeriodFields from={range.from} to={range.to} onChange={setRange} />
            <Field label="Warehouse">
              <Select value={warehouseId} onChange={(e) => setWarehouseId(e.target.value)}>
                <option value="">All warehouses</option>
                {warehouses.data?.items.map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.code} · {w.name}
                  </option>
                ))}
              </Select>
            </Field>
          </div>
        </div>
      </div>
      <header className="mb-4 hidden print:block">
        <p className="text-sm">{auth.tenant?.tenant.name}</p>
        <h1 className="text-xl font-semibold">Breeding performance</h1>
        <p className="text-sm">{period}</p>
      </header>
      {!ready ? (
        <Alert kind="info">Choose the dates to see the report.</Alert>
      ) : report.isError ? (
        <Alert>{errorMessage(report.error)}</Alert>
      ) : report.isLoading || !r ? (
        <Loading />
      ) : r.batches.length === 0 ? (
        <EmptyState title="No spawns in this period" />
      ) : (
        <div className="space-y-6">
          <Card>
            <Facts
              items={[
                ['Spawns', r.totals.spawns],
                ['Hatch rate', rate(r.totals.hatchRate)],
                ['Survival', rate(r.totals.survivalRate)],
                ['Still in the nursery', `${r.totals.activeFryBatches} fry batches`],
                ['Released', r.totals.released],
                [
                  'Cost per released',
                  r.totals.costPerReleased === null ? '—' : formatMoney(r.totals.costPerReleased, r.currency),
                ],
                ['Revenue from offspring', formatMoney(r.totals.revenue, r.currency)],
                ['Gross profit', formatMoney(r.totals.grossProfit, r.currency)],
              ]}
            />
            <p className="mt-4 text-xs text-ink-muted">
              Hatch rate: fry hatched of eggs laid (egg layers only). Survival: released and still in the
              nursery, of those hatched or born. Sales are those of released offspring so far, voided sales
              excluded; returns are not deducted.
            </p>
          </Card>
          <Card title="By pair">
            <ReportTable head={[{ label: 'Pair' }, { label: 'Listing' }, ...HEAD]}>
              {r.pairs.map((p) => (
                <tr key={p.pairId} className="border-b border-line">
                  <td className="px-3 py-2 align-top">
                    <Link href={`/breeding/pairs/${p.pairId}`} className="text-brand-700 hover:underline">
                      {pairLabel(p)}
                    </Link>
                  </td>
                  <td className="px-3 py-2 align-top">{p.listingName}</td>
                  {figures(p, r.currency).map((v, i) => (
                    <td key={i} className={numCell}>
                      {v}
                    </td>
                  ))}
                </tr>
              ))}
              <tr className="border-t-2 border-line font-semibold">
                <td className="px-3 py-2" colSpan={2}>
                  Total
                </td>
                {figures(r.totals, r.currency).map((v, i) => (
                  <td key={i} className={numCell}>
                    {v}
                  </td>
                ))}
              </tr>
            </ReportTable>
          </Card>
          <Card title="By fry batch">
            <ReportTable
              head={[
                { label: 'Fry batch' },
                { label: 'Pair' },
                { label: 'Spawned' },
                { label: 'Stage' },
                ...HEAD,
              ]}
            >
              {r.batches.map((b) => (
                <tr key={b.fryBatchId} className="border-b border-line">
                  <td className="px-3 py-2 align-top">
                    <Link
                      href={`/breeding/batches/${b.fryBatchId}`}
                      className="font-mono text-xs text-brand-700 hover:underline"
                    >
                      {b.number}
                    </Link>
                    {b.status === 'closed' && <span className="block text-xs text-ink-muted">closed</span>}
                  </td>
                  <td className="px-3 py-2 align-top font-mono text-xs">{b.pairNumber}</td>
                  <td className="whitespace-nowrap px-3 py-2 align-top text-xs">{formatDate(b.spawnedOn)}</td>
                  <td className="px-3 py-2 align-top text-xs">{FRY_STAGES[b.stage]}</td>
                  {figures(b, r.currency).map((v, i) => (
                    <td key={i} className={numCell}>
                      {v}
                    </td>
                  ))}
                </tr>
              ))}
            </ReportTable>
          </Card>
        </div>
      )}
    </div>
  );
}
