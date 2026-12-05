'use client';

import type { Receipt } from '@abos/contracts';
import { type ReactNode, useCallback, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { api, failureMessage } from '@/lib/api';
import { DRAWER_KICK, encodeReceipt } from '@/lib/escpos';
import { formatDateTime, formatMoney, formatQty } from '@/lib/format';
import { loadPrinterPrefs, PAYMENT_LABELS, type PrinterPrefs } from '@/lib/pos';
import { bridgeDrawer, bridgePrint } from '@/lib/bridge';
import { writeToPrinter } from '@/lib/usb-printer';

const TAX_MARK = { vat: 'V', vat_exempt: 'E', zero_rated: 'Z' } as const;

function Row({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  return (
    <div className={`flex justify-between gap-2 ${strong ? 'font-bold' : ''}`}>
      <span>{label}</span>
      <span className="text-right tabular-nums">{value}</span>
    </div>
  );
}

const Rule = () => <div className="my-1.5 border-t border-dashed border-ink" />;

/** A sales invoice or return slip laid out for 58 mm or 80 mm thermal paper. */
export function ReceiptView({ receipt: r, paper }: { receipt: Receipt; paper: 58 | 80 }) {
  const t = r.totals;
  const money = (v: number) => formatMoney(v, t.currency);
  return (
    <div
      className={`abos-receipt bg-surface font-mono leading-snug text-ink ${
        paper === 58 ? 'w-[58mm] text-[10px]' : 'w-[80mm] text-[12px]'
      } px-2 py-3`}
    >
      <div className="text-center">
        <p className="font-bold">{r.registeredName}</p>
        {r.businessAddress && <p>{r.businessAddress}</p>}
        {r.tin && (
          <p>
            {r.vatRegistered ? 'VAT Reg' : 'Non-VAT Reg'} TIN: {r.tin}
          </p>
        )}
        <p>{r.branchName}</p>
        {r.branchAddress && <p>{r.branchAddress}</p>}
        {r.machineId && <p>MIN: {r.machineId}</p>}
        {r.serialNumber && <p>S/N: {r.serialNumber}</p>}
        {r.ptuNumber && (
          <p>
            PTU No: {r.ptuNumber}
            {r.ptuDate && ` (${r.ptuDate})`}
          </p>
        )}
        {r.voided && <p className="my-2 text-2xl font-bold tracking-widest">*** VOID ***</p>}
        <p className="mt-2 font-bold">
          {r.kind === 'sale' ? (r.vatRegistered ? 'SALES INVOICE' : 'INVOICE') : 'RETURN SLIP'}
        </p>
      </div>
      <Row label={r.kind === 'sale' ? 'Invoice No' : 'Return No'} value={r.number} />
      {r.originalInvoiceNumber && <Row label="Ref. invoice" value={r.originalInvoiceNumber} />}
      <Row label="Date" value={formatDateTime(r.issuedAt)} />
      <Row label="Terminal" value={r.terminalCode} />
      {r.cashierName && <Row label="Cashier" value={r.cashierName} />}
      <Rule />
      {r.lines.map((l, i) => (
        <div key={i} className="mb-1">
          <p>{l.description}</p>
          <Row
            label={`  ${formatQty(l.quantity)}${l.unitPrice > 0 ? ` × ${money(l.unitPrice)}` : ''}`}
            value={`${money(l.amount)} ${TAX_MARK[l.taxClass]}`}
          />
          {l.discount > 0 && <Row label="  Less discount" value={`−${money(l.discount)}`} />}
        </div>
      ))}
      <Rule />
      {r.kind === 'sale' && (
        <>
          <Row label="Subtotal" value={money(t.subtotal)} />
          {t.discountTotal > t.scPwdDiscount && (
            <Row label="Discount" value={`−${money(t.discountTotal - t.scPwdDiscount)}`} />
          )}
          {t.scPwdDiscount > 0 && <Row label="SC/PWD discount" value={`−${money(t.scPwdDiscount)}`} />}
          {t.vatExemption > 0 && <Row label="Less VAT (exempt)" value={`−${money(t.vatExemption)}`} />}
        </>
      )}
      <Row label={r.kind === 'sale' ? 'TOTAL' : 'REFUND TOTAL'} value={money(t.total)} strong />
      {r.payments.map((p, i) => (
        <div key={i}>
          <Row label={PAYMENT_LABELS[p.method]} value={money(p.amount)} />
          {p.reference && <p className="pl-2">Ref: {p.reference}</p>}
        </div>
      ))}
      {r.kind === 'sale' && r.tendered !== t.total && <Row label="Tendered" value={money(r.tendered)} />}
      {r.kind === 'sale' && r.change > 0 && <Row label="Change" value={money(r.change)} strong />}
      {r.loyalty && (
        <>
          {r.loyalty.pointsRedeemed > 0 && (
            <Row label="Points redeemed" value={String(r.loyalty.pointsRedeemed)} />
          )}
          <Row label="Points earned" value={String(r.loyalty.pointsEarned)} />
        </>
      )}
      {r.vatRegistered && (
        <>
          <Rule />
          <Row label="VATable sales" value={money(t.vatableSales)} />
          <Row label="VAT amount" value={money(t.vatAmount)} />
          <Row label="VAT-exempt sales" value={money(t.vatExemptSales)} />
          <Row label="Zero-rated sales" value={money(t.zeroRatedSales)} />
        </>
      )}
      <Rule />
      {r.scPwd && (
        <>
          <p className="font-bold">
            {r.scPwd.kind === 'senior' ? 'Senior citizen discount' : 'PWD discount'}
          </p>
          <Row label="Name" value={r.scPwd.name} />
          <Row label={r.scPwd.kind === 'senior' ? 'OSCA/SC ID' : 'PWD ID'} value={r.scPwd.idNumber} />
          {r.scPwd.tin && <Row label="TIN" value={r.scPwd.tin} />}
          <p className="mt-4">Signature: ____________________</p>
          <Rule />
        </>
      )}
      <Row label="Sold to" value={r.customerName ?? '______________'} />
      <Row label="TIN" value={r.customerTin ?? '______________'} />
      <Row label="Address" value={r.customerAddress ?? '______________'} />
      {r.footer && <p className="mt-3 whitespace-pre-line text-center">{r.footer}</p>}
      {r.voided && <p className="mt-2 text-center font-bold">*** VOID ***</p>}
    </div>
  );
}

/** Rules that print only the receipt (the rest of the page is hidden on paper). */
export function ReceiptPrintStyles({ paper }: { paper: 58 | 80 }) {
  return (
    <style>{`
@media screen { .abos-print-root { display: none; } }
@media print {
  @page { size: ${paper}mm auto; margin: 0; }
  html, body { background: none !important; }
  body > *:not(.abos-print-root) { display: none !important; }
  .abos-print-root { display: block !important; }
}`}</style>
  );
}

export type ReceiptKind = 'sale' | 'return';

export function receiptPath(kind: ReceiptKind, id: string) {
  return kind === 'sale' ? `/sales/${id}/receipt` : `/sale-returns/${id}/receipt`;
}

/** Sends ESC/POS bytes to the printer this device is set to use (USB or the hardware bridge). */
export async function sendToDevicePrinter(
  prefs: PrinterPrefs,
  bytes: Uint8Array,
  drawer: boolean,
): Promise<void> {
  if (prefs.target === 'usb') {
    await writeToPrinter(bytes);
    if (drawer) await writeToPrinter(DRAWER_KICK);
    return;
  }
  if (prefs.target === 'bridge') {
    if (!prefs.bridgePrinter) throw new Error('Choose the bridge printer in Settings → POS.');
    await bridgePrint(prefs.bridgeUrl, prefs.bridgePrinter, bytes);
    if (drawer) await bridgeDrawer(prefs.bridgeUrl, prefs.bridgePrinter);
    return;
  }
  throw new Error('No receipt printer is set up on this device.');
}

/**
 * Prints a receipt: through the paired USB printer or the hardware bridge when this device is set
 * to use one, otherwise with the browser's print dialog. Render `area` somewhere on the page.
 * Printing never throws: a failure is reported in `error` so the caller can offer Print again.
 */
export function useReceiptPrinter() {
  const [receipt, setReceipt] = useState<Receipt | null>(null);
  const [paper, setPaper] = useState<58 | 80>(80);
  const [pending, setPending] = useState(false);
  const [printing, setPrinting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!pending || !receipt) return;
    // Let the portal render before the dialog opens.
    const t = setTimeout(() => {
      window.print();
      setPending(false);
    }, 50);
    return () => clearTimeout(t);
  }, [pending, receipt]);

  const print = useCallback(
    async (kind: ReceiptKind, id: string, opts: { cash?: boolean; receipt?: Receipt } = {}) => {
      const prefs = loadPrinterPrefs();
      setPaper(prefs.paper);
      setError(null);
      setPrinting(true);
      try {
        const r = opts.receipt ?? (await api<Receipt>(receiptPath(kind, id)));
        if (prefs.target !== 'browser') {
          try {
            await sendToDevicePrinter(prefs, encodeReceipt(r, prefs.paper), !!opts.cash && prefs.openDrawer);
            return;
          } catch (e) {
            const which = prefs.target === 'usb' ? 'USB printer' : 'Hardware bridge';
            setError(`${which}: ${failureMessage(e)} Printing from the browser instead.`);
          }
        }
        setReceipt(r);
        setPending(true);
      } catch (e) {
        setError(`The receipt could not be printed: ${failureMessage(e)}`);
      } finally {
        setPrinting(false);
      }
    },
    [],
  );

  const area =
    receipt && typeof document !== 'undefined'
      ? createPortal(
          <div className="abos-print-root">
            <ReceiptPrintStyles paper={paper} />
            <ReceiptView receipt={receipt} paper={paper} />
          </div>,
          document.body,
        )
      : null;

  return { print, printing, error, area };
}

/** Anything to print on the receipt printer's paper through the browser (e.g. a Z reading). */
export function PrintPortal({ paper, children }: { paper: 58 | 80; children: ReactNode }) {
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  if (!mounted) return null;
  return createPortal(
    <div className="abos-print-root">
      <ReceiptPrintStyles paper={paper} />
      <div
        className={`bg-surface font-mono leading-snug text-ink ${
          paper === 58 ? 'w-[58mm] text-[10px]' : 'w-[80mm] text-[12px]'
        } px-2 py-3`}
      >
        {children}
      </div>
    </div>,
    document.body,
  );
}
