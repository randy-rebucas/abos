'use client';

import type { ZReading } from '@abos/contracts';
import { useQuery } from '@tanstack/react-query';
import { Printer } from 'lucide-react';
import { useParams } from 'next/navigation';
import { type ReactNode, useState } from 'react';
import { ReadingFigures } from '@/components/reading-figures';
import { PrintPortal } from '@/components/receipt';
import { Alert, BackLink, Button, Card, Facts, Loading, PageHeader } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { formatDate, formatDateTime, formatMoney } from '@/lib/format';
import { loadPrinterPrefs, PAYMENT_LABELS } from '@/lib/pos';

export default function ZReadingPage() {
  const { id } = useParams<{ id: string }>();
  const tenantId = useAuth().tenant?.tenant.id;
  const doc = useQuery({
    queryKey: ['z-reading', tenantId, id],
    queryFn: () => api<ZReading>(`/pos/z-readings/${id}`),
  });
  const [paper] = useState<58 | 80>(() => loadPrinterPrefs().paper);

  if (doc.isLoading) return <Loading />;
  if (doc.isError || !doc.data) return <Alert>{errorMessage(doc.error)}</Alert>;
  const z = doc.data;
  const money = (v: number) => formatMoney(v, z.currency);
  const range = (a: string | null, b: string | null) => (a ? `${a} – ${b}` : '—');

  return (
    <>
      <BackLink href="/pos/z-readings">Z readings</BackLink>
      <PageHeader
        title={`Z reading ${z.zNumber}`}
        description={`Terminal ${z.terminalCode} · business date ${formatDate(z.businessDate)}`}
        actions={
          <Button variant="secondary" onClick={() => window.print()}>
            <Printer className="size-4" aria-hidden /> Print
          </Button>
        }
      />
      <div className="space-y-6">
        <Card>
          <Facts
            items={[
              ['Posted', `${formatDateTime(z.createdAt)} · ${z.createdByName ?? '—'}`],
              ['Opening grand total', money(z.openingGrandTotal)],
              ['Closing grand total', <span className="font-semibold">{money(z.closingGrandTotal)}</span>],
              ['Invoices', range(z.firstInvoiceNumber, z.lastInvoiceNumber)],
              ['Returns', range(z.firstReturnNumber, z.lastReturnNumber)],
            ]}
          />
        </Card>
        <Card title="Figures">
          <ReadingFigures reading={z} />
        </Card>
      </div>
      <PrintPortal paper={paper}>
        <ZSlip z={z} />
      </PrintPortal>
    </>
  );
}

function Line({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div className="flex justify-between gap-2">
      <span>{label}</span>
      <span className="text-right tabular-nums">{value}</span>
    </div>
  );
}

/** The Z reading on receipt paper. */
function ZSlip({ z }: { z: ZReading }) {
  const m = (v: number) => formatMoney(v, z.currency);
  const rule = <div className="my-1.5 border-t border-dashed border-ink" />;
  return (
    <div>
      <p className="text-center font-bold">Z READING</p>
      <Line label="Z No" value={z.zNumber} />
      <Line label="Terminal" value={z.terminalCode} />
      <Line label="Business date" value={z.businessDate} />
      <Line label="Printed" value={formatDateTime(new Date().toISOString())} />
      {rule}
      <Line label="Invoices" value={z.salesCount} />
      <Line label="First invoice" value={z.firstInvoiceNumber ?? '—'} />
      <Line label="Last invoice" value={z.lastInvoiceNumber ?? '—'} />
      <Line label="First return" value={z.firstReturnNumber ?? '—'} />
      <Line label="Last return" value={z.lastReturnNumber ?? '—'} />
      {rule}
      <Line label="Gross sales" value={m(z.grossSales)} />
      <Line label="Discounts (all)" value={m(z.discountTotal)} />
      <Line label="of which senior" value={m(z.seniorDiscount)} />
      <Line label="of which PWD" value={m(z.pwdDiscount)} />
      <Line label="VAT exemption" value={m(z.vatExemption)} />
      <Line label={`Voids (${z.voidCount})`} value={m(z.voidTotal)} />
      <Line label={`Returns (${z.returnCount})`} value={m(z.returnTotal)} />
      <Line label="Net sales" value={m(z.netSales)} />
      {rule}
      <Line label="VATable sales" value={m(z.vatableSales)} />
      <Line label="VAT amount" value={m(z.vatAmount)} />
      <Line label="VAT-exempt sales" value={m(z.vatExemptSales)} />
      <Line label="Zero-rated sales" value={m(z.zeroRatedSales)} />
      {rule}
      {z.payments.map((p) => (
        <Line key={p.method} label={PAYMENT_LABELS[p.method]} value={m(p.amount)} />
      ))}
      {rule}
      <Line label="Opening grand total" value={m(z.openingGrandTotal)} />
      <Line label="Closing grand total" value={m(z.closingGrandTotal)} />
      {rule}
      <Line label="Posted by" value={z.createdByName ?? '—'} />
    </div>
  );
}
