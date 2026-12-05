'use client';

import type { MortalityAnalysis } from '@abos/contracts';
import { useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { useState } from 'react';
import {
  Alert,
  Card,
  EmptyState,
  Facts,
  Field,
  Input,
  Loading,
  PageHeader,
  Select,
  Table,
  Td,
} from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { useCareAccess } from '@/lib/care';
import { formatMoney, formatPercent, todayIso } from '@/lib/format';
import { monthStartIso } from '@/lib/finance';
import { useWarehouses } from '@/lib/queries';

export default function MortalityAnalysisPage() {
  const tenantId = useAuth().tenant?.tenant.id;
  const access = useCareAccess();
  const warehouses = useWarehouses();
  const [from, setFrom] = useState(monthStartIso());
  const [to, setTo] = useState(todayIso());
  const [warehouseId, setWarehouseId] = useState('');
  const valid = !!from && !!to && from <= to;

  const report = useQuery({
    queryKey: ['mortality-analysis', tenantId, from, to, warehouseId],
    queryFn: () =>
      api<MortalityAnalysis>('/health/mortality-analysis', {
        query: { from, to, warehouseId: warehouseId || undefined },
      }),
    enabled: access.mortality && valid,
  });

  if (!access.mortality) return <Alert>Your role does not include mortality analysis.</Alert>;
  const r = report.data;
  const m = (v: number) => formatMoney(v, r?.currency);

  return (
    <>
      <PageHeader
        title="Mortality analysis"
        description="Deaths in a period and what they cost, by cause, listing and tank. Voided records are left out."
      />
      <div className="space-y-6">
        <Card>
          <div className="grid gap-3 sm:grid-cols-3">
            <Field label="From">
              <Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
            </Field>
            <Field label="To">
              <Input type="date" value={to} onChange={(e) => setTo(e.target.value)} />
            </Field>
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
          {!valid && <p className="mt-3 text-sm text-danger">Choose a start on or before the end.</p>}
        </Card>
        {report.isError ? (
          <Alert>{errorMessage(report.error)}</Alert>
        ) : report.isLoading ? (
          <Loading />
        ) : !r ? null : r.totals.heads === 0 ? (
          <EmptyState title="No deaths recorded in this period" />
        ) : (
          <>
            <Card title="Totals">
              <Facts
                items={[
                  ['Heads', r.totals.heads],
                  ['Head cost', m(r.totals.headCost)],
                  ['Booked as loss', m(r.totals.bookedLoss)],
                ]}
              />
              <p className="mt-3 text-xs text-ink-muted">
                Head cost is the dead animals&apos; share of their batch&apos;s cost. The booked loss can be
                lower when the mortality policy spreads the cost over the survivors.
              </p>
            </Card>
            <Card title="By cause">
              <Table head={['Cause', 'Heads', 'Head cost', 'Booked as loss']}>
                {r.byCause.map((c) => (
                  <tr key={c.cause}>
                    <Td>{c.label}</Td>
                    <Td>{c.heads}</Td>
                    <Td className="whitespace-nowrap">{m(c.headCost)}</Td>
                    <Td className="whitespace-nowrap">{m(c.bookedLoss)}</Td>
                  </tr>
                ))}
              </Table>
            </Card>
            <Card
              title="By listing"
              description="Heads in: animals that came into stock in the period (receipts, openings, returns)."
            >
              <Table
                head={['Listing', 'Heads in', 'Deaths', 'Deaths / heads in', 'Head cost', 'Booked as loss']}
              >
                {r.byListing.map((l) => (
                  <tr key={l.listingId}>
                    <Td>
                      <Link
                        href={`/livestock/listings/${l.listingId}`}
                        className="text-brand-700 hover:underline"
                      >
                        {l.name}
                      </Link>
                    </Td>
                    <Td>{l.headsIn}</Td>
                    <Td>{l.heads}</Td>
                    <Td>{l.headsIn > 0 ? formatPercent(l.heads / l.headsIn) : '—'}</Td>
                    <Td className="whitespace-nowrap">{m(l.headCost)}</Td>
                    <Td className="whitespace-nowrap">{m(l.bookedLoss)}</Td>
                  </tr>
                ))}
              </Table>
            </Card>
            <Card title="By tank">
              <Table head={['Tank', 'Heads', 'Head cost', 'Booked as loss']}>
                {r.byTank.map((t) => (
                  <tr key={t.tankId ?? 'none'}>
                    <Td className="font-mono text-xs">
                      {t.tankId ? (
                        <Link href={`/tanks/${t.tankId}`} className="text-brand-700 hover:underline">
                          {t.code}
                        </Link>
                      ) : (
                        'No tank'
                      )}
                    </Td>
                    <Td>{t.heads}</Td>
                    <Td className="whitespace-nowrap">{m(t.headCost)}</Td>
                    <Td className="whitespace-nowrap">{m(t.bookedLoss)}</Td>
                  </tr>
                ))}
              </Table>
            </Card>
          </>
        )}
      </div>
    </>
  );
}
