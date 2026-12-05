'use client';

import type { XReading, ZReading } from '@abos/contracts';
import type { ReactNode } from 'react';
import { formatMoney } from '@/lib/format';
import { PAYMENT_LABELS } from '@/lib/pos';

type Totals = XReading | ZReading;

function Group({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="break-inside-avoid">
      <h3 className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-ink-muted">{title}</h3>
      <dl className="space-y-1 text-sm">{children}</dl>
    </div>
  );
}

export function Figure({ label, value, strong }: { label: string; value: ReactNode; strong?: boolean }) {
  return (
    <div className={`flex justify-between gap-4 ${strong ? 'font-semibold' : ''}`}>
      <dt className={strong ? undefined : 'text-ink-muted'}>{label}</dt>
      <dd className="text-right tabular-nums">{value}</dd>
    </div>
  );
}

/** The totals shared by X readings (one cash session) and Z readings (end of day). */
export function ReadingFigures({ reading: r, extra }: { reading: Totals; extra?: ReactNode }) {
  const m = (v: number) => formatMoney(v, r.currency);
  return (
    <div className="grid gap-6 sm:grid-cols-2 lg:grid-cols-3">
      <Group title="Sales">
        <Figure label="Invoices" value={r.salesCount} />
        <Figure
          label="Invoice range"
          value={r.firstInvoiceNumber ? `${r.firstInvoiceNumber} – ${r.lastInvoiceNumber}` : '—'}
        />
        <Figure label="Gross sales" value={m(r.grossSales)} />
        <Figure label="Discounts (all)" value={m(r.discountTotal)} />
        <Figure label="of which senior citizen" value={m(r.seniorDiscount)} />
        <Figure label="of which PWD" value={m(r.pwdDiscount)} />
        <Figure label="VAT exemption" value={m(r.vatExemption)} />
        <Figure label={`Voids (${r.voidCount})`} value={m(r.voidTotal)} />
        <Figure label={`Returns (${r.returnCount})`} value={m(r.returnTotal)} />
        <Figure label="Net sales" value={m(r.netSales)} strong />
      </Group>
      <Group title="Tax">
        <Figure label="VATable sales" value={m(r.vatableSales)} />
        <Figure label="VAT amount" value={m(r.vatAmount)} />
        <Figure label="VAT-exempt sales" value={m(r.vatExemptSales)} />
        <Figure label="Zero-rated sales" value={m(r.zeroRatedSales)} />
      </Group>
      <Group title="Received by method">
        {r.payments.length === 0 ? (
          <p className="text-sm text-ink-muted">No payments.</p>
        ) : (
          r.payments.map((p) => (
            <Figure key={p.method} label={PAYMENT_LABELS[p.method]} value={m(p.amount)} />
          ))
        )}
      </Group>
      {extra}
    </div>
  );
}

/** X reading: the reading totals plus the cash drawer figures. */
export function XReadingFigures({ reading: x }: { reading: XReading }) {
  const m = (v: number) => formatMoney(v, x.currency);
  const diff = x.countedCash === null ? null : x.countedCash - x.expectedCash;
  return (
    <ReadingFigures
      reading={x}
      extra={
        <Group title="Cash drawer">
          <Figure label="Opening float" value={m(x.openingFloat)} />
          <Figure label="Cash sales" value={m(x.cashSales)} />
          <Figure label="Cash refunds" value={m(x.cashRefunds)} />
          <Figure label="Pay-ins" value={m(x.payIns)} />
          <Figure label="Pay-outs" value={m(x.payOuts)} />
          <Figure label="Expected cash" value={m(x.expectedCash)} strong />
          {x.countedCash !== null && <Figure label="Counted cash" value={m(x.countedCash)} />}
          {diff !== null && (
            <Figure
              label={diff === 0 ? 'Balanced' : diff > 0 ? 'Over' : 'Short'}
              value={<span className={diff < 0 ? 'text-danger' : undefined}>{m(Math.abs(diff))}</span>}
              strong
            />
          )}
        </Group>
      }
    />
  );
}
