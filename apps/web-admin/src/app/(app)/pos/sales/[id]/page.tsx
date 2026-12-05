'use client';

import type { CashSession, Sale, SaleReturn, Terminal } from '@abos/contracts';
import { REFERENCE_REQUIRED } from '@abos/contracts';
import { useMutation, useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import { Printer, Undo2 } from 'lucide-react';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useState } from 'react';
import { ReasonAction } from '@/components/reason-action';
import { useReceiptPrinter } from '@/components/receipt';
import { StatusBadge } from '@/components/status-badge';
import {
  Alert,
  BackLink,
  Button,
  Card,
  Checkbox,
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
import { formatDateTime, formatMoney, formatQty, humanize, parseQty } from '@/lib/format';
import {
  PAYMENT_LABELS,
  type PaymentMethod,
  posErrorMessage,
  refundSplit,
  usePosAccess,
  usePosSettings,
  useTerminals,
} from '@/lib/pos';
import { useTanks } from '@/lib/livestock';
import { useIdempotencyKey } from '@/lib/queries';

const TAX_LABEL = { vat: 'VAT', vat_exempt: 'VAT exempt', zero_rated: 'Zero rated' } as const;

export default function SalePage() {
  const { id } = useParams<{ id: string }>();
  const auth = useAuth();
  const tenantId = auth.tenant?.tenant.id;
  const access = usePosAccess();
  const qc = useQueryClient();
  const key = ['pos-sale', tenantId, id];
  const sale = useQuery({ queryKey: key, queryFn: () => api<Sale>(`/sales/${id}`) });
  const returns = useQueries({
    queries: (sale.data?.returnIds ?? []).map((rid) => ({
      queryKey: ['sale-return', tenantId, rid],
      queryFn: () => api<SaleReturn>(`/sale-returns/${rid}`),
    })),
  });
  // A sale can be voided only while its cash session is open.
  const session = useQuery({
    queryKey: ['cash-session', tenantId, sale.data?.sessionId],
    queryFn: () => api<CashSession>(`/cash-sessions/${sale.data?.sessionId}`),
    enabled: access.void && access.history && sale.data?.status === 'completed',
  });
  const printer = useReceiptPrinter();
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [refunding, setRefunding] = useState(false);
  const [voidKey, renewVoidKey] = useIdempotencyKey();

  const voidSale = useMutation({
    mutationFn: (reason: string) =>
      api<Sale>(`/sales/${id}/void`, { method: 'POST', idempotencyKey: voidKey, body: { reason } }),
    onSuccess: (s) => {
      renewVoidKey();
      qc.setQueryData(key, s);
      void qc.invalidateQueries({ queryKey: ['pos-sales', tenantId] });
      void qc.invalidateQueries({ queryKey: ['cash-session', tenantId, s.sessionId] });
      setError(null);
      setNotice('Sale voided. The stock is back and the payments are reversed in the session.');
    },
    onError: (e) => {
      setNotice(null);
      setError(posErrorMessage(e));
    },
  });

  if (sale.isLoading) return <Loading />;
  if (sale.isError || !sale.data) return <Alert>{errorMessage(sale.error)}</Alert>;
  const s = sale.data;
  const money = (v: number) => formatMoney(v, s.currency);
  const returnable = s.status === 'completed' && s.lines.some((l) => l.quantity > l.returnedQuantity);

  return (
    <>
      <BackLink href="/pos/sales">Sales</BackLink>
      <PageHeader
        title={`Invoice ${s.invoiceNumber}`}
        description={`Terminal ${s.terminalCode} · ${formatDateTime(s.createdAt)} · ${s.createdByName ?? 'unknown cashier'}`}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <StatusBadge status={s.status} />
            <Button
              variant="secondary"
              busy={printer.printing}
              onClick={() => void printer.print('sale', s.id)}
            >
              <Printer className="size-4" aria-hidden /> Print
            </Button>
            <Link
              href={`/pos/print/sale/${s.id}`}
              target="_blank"
              className="text-sm text-brand-700 hover:underline"
            >
              Receipt page
            </Link>
            {access.refund && returnable && !refunding && (
              <Button variant="secondary" onClick={() => setRefunding(true)}>
                <Undo2 className="size-4" aria-hidden /> Refund
              </Button>
            )}
            {access.void &&
              s.status === 'completed' &&
              (!access.history || session.data?.status === 'open') && (
                <ReasonAction
                  label="Void"
                  confirmLabel="Void sale"
                  placeholder="Why is this sale voided?"
                  busy={voidSale.isPending}
                  onConfirm={(reason) => voidSale.mutate(reason)}
                />
              )}
          </div>
        }
      />
      <div className="space-y-6">
        {error && <Alert>{error}</Alert>}
        {notice && <Alert kind="success">{notice}</Alert>}
        {printer.error && <Alert>{printer.error}</Alert>}
        {s.status === 'voided' && (
          <Alert>
            Voided {formatDateTime(s.voidedAt)} by {s.voidedByName ?? 'unknown'}: {s.voidReason}
          </Alert>
        )}
        {refunding && (
          <RefundForm
            sale={s}
            onCancel={() => setRefunding(false)}
            onDone={(r) => {
              qc.invalidateQueries({ queryKey: key });
              void qc.invalidateQueries({ queryKey: ['pos-sales', tenantId] });
              setRefunding(false);
              setNotice(
                `Return ${r.returnNumber} recorded: ${money(r.refundTotal)} refunded (${refundSplit(r, money)}).`,
              );
            }}
          />
        )}
        <Card>
          <Facts
            items={[
              ['Total', <span className="font-semibold">{money(s.total)}</span>],
              ['Discounts and VAT exemption', money(s.discountTotal + s.vatExemption)],
              ['Change given', money(s.change)],
              ['Refunded', money(s.returnedTotal)],
              [
                'Customer',
                s.customerId && auth.has('crm') && auth.can('customers.read') ? (
                  <Link href={`/customers/${s.customerId}`} className="text-brand-700 hover:underline">
                    {s.customerName ?? 'Customer record'}
                  </Link>
                ) : (
                  (s.customerName ?? '—')
                ),
              ],
              ['Customer TIN', s.customerTin ?? '—'],
              ['Customer address', s.customerAddress ?? '—'],
              ...(s.pointsEarned > 0 || s.pointsRedeemed > 0
                ? ([
                    ['Points earned', String(s.pointsEarned)],
                    ['Points redeemed', String(s.pointsRedeemed)],
                  ] as [string, string][])
                : []),
              [
                'Cash session',
                <Link href={`/pos/sessions/${s.sessionId}`} className="text-brand-700 hover:underline">
                  Open session page
                </Link>,
              ],
            ]}
          />
        </Card>
        {s.scPwd && (
          <Card title={s.scPwd.kind === 'senior' ? 'Senior citizen discount' : 'PWD discount'}>
            <Facts
              items={[
                ['Name', s.scPwd.name],
                ['ID number', s.scPwd.idNumber],
                ['TIN', s.scPwd.tin ?? '—'],
                ['Discount', money(s.scPwdDiscount)],
                ['VAT exemption', money(s.vatExemption)],
              ]}
            />
          </Card>
        )}
        <Card title="Lines">
          <Table head={['#', 'Item', 'Qty', 'Unit price', 'Discount', 'Net', 'Tax', 'Returned']}>
            {s.lines.map((l) => (
              <tr key={l.id}>
                <Td className="text-xs text-ink-muted">{l.lineNo}</Td>
                <Td>
                  <div className="font-medium">{l.description}</div>
                  <div className="font-mono text-xs text-ink-muted">{l.sku}</div>
                  {l.batchId && (
                    <div className="text-xs text-ink-muted">
                      Batch{' '}
                      <Link
                        href={`/livestock/batches/${l.batchId}`}
                        className="font-mono text-brand-700 hover:underline"
                      >
                        {l.batchNumber}
                      </Link>
                    </div>
                  )}
                </Td>
                <Td>{formatQty(l.quantity)}</Td>
                <Td className="whitespace-nowrap">{money(l.unitPrice)}</Td>
                <Td className="text-xs">
                  {l.discount > 0 ? (
                    <>
                      {money(l.discount)}
                      <span className="block text-ink-muted">
                        {l.discountKind === 'promotion'
                          ? (l.promotionName ?? 'promotion')
                          : humanize(l.discountKind)}
                      </span>
                    </>
                  ) : (
                    '—'
                  )}
                  {l.vatExemption > 0 && (
                    <span className="block text-ink-muted">VAT exempt {money(l.vatExemption)}</span>
                  )}
                </Td>
                <Td className="whitespace-nowrap font-medium">{money(l.net)}</Td>
                <Td className="text-xs">{TAX_LABEL[l.taxClass]}</Td>
                <Td>{l.returnedQuantity > 0 ? formatQty(l.returnedQuantity) : '—'}</Td>
              </tr>
            ))}
          </Table>
          <dl className="ml-auto mt-4 max-w-xs space-y-1 text-sm">
            {(
              [
                ['Subtotal', s.subtotal],
                ['Discounts', -(s.discountTotal - s.scPwdDiscount)],
                ['SC/PWD discount', -s.scPwdDiscount],
                ['VAT exemption', -s.vatExemption],
                ['VATable sales', s.vatableSales],
                ['VAT', s.vatAmount],
                ['VAT-exempt sales', s.vatExemptSales],
                ['Zero-rated sales', s.zeroRatedSales],
              ] as [string, number][]
            )
              .filter(([, v]) => v !== 0)
              .map(([k, v]) => (
                <div key={k} className="flex justify-between">
                  <dt className="text-ink-muted">{k}</dt>
                  <dd className="tabular-nums">{money(v)}</dd>
                </div>
              ))}
            <div className="flex justify-between border-t border-line pt-1 font-semibold">
              <dt>Total</dt>
              <dd className="tabular-nums">{money(s.total)}</dd>
            </div>
          </dl>
        </Card>
        <Card title="Payments">
          {s.payments.length === 0 ? (
            <p className="text-sm text-ink-muted">No payment (zero total).</p>
          ) : (
            <Table head={['Method', 'Amount', 'Tendered', 'Reference']}>
              {s.payments.map((p) => (
                <tr key={p.id}>
                  <Td>{PAYMENT_LABELS[p.method]}</Td>
                  <Td className="whitespace-nowrap">{money(p.amount)}</Td>
                  <Td className="whitespace-nowrap">{money(p.tendered)}</Td>
                  <Td className="font-mono text-xs">{p.reference ?? '—'}</Td>
                </tr>
              ))}
            </Table>
          )}
        </Card>
        {s.returnIds.length > 0 && (
          <Card title="Returns">
            <Table head={['Return', 'Date', 'Reason', 'Refund']}>
              {s.returnIds.map((rid, i) => {
                const r = returns[i]?.data;
                return (
                  <tr key={rid}>
                    <Td>
                      <Link
                        href={`/pos/returns/${rid}`}
                        className="font-mono text-xs text-brand-700 hover:underline"
                      >
                        {r?.returnNumber ?? 'Open'}
                      </Link>
                    </Td>
                    <Td className="whitespace-nowrap text-xs">{r ? formatDateTime(r.createdAt) : '…'}</Td>
                    <Td>{r?.reason ?? ''}</Td>
                    <Td className="whitespace-nowrap">
                      {r ? `${money(r.refundTotal)} · ${refundSplit(r, money)}` : ''}
                    </Td>
                  </tr>
                );
              })}
            </Table>
          </Card>
        )}
      </div>
      {printer.area}
    </>
  );
}

function RefundForm({
  sale: s,
  onCancel,
  onDone,
}: {
  sale: Sale;
  onCancel: () => void;
  onDone: (r: SaleReturn) => void;
}) {
  const router = useRouter();
  const terminals = useTerminals();
  const settings = usePosSettings();
  const withSession = (terminals.data?.items ?? []).filter(
    (t: Terminal) => t.status === 'active' && t.openSessionId,
  );
  const [terminalId, setTerminalId] = useState('');
  const chosen =
    terminalId || (withSession.find((t) => t.id === s.terminalId)?.id ?? withSession[0]?.id ?? '');
  const [reason, setReason] = useState('');
  const [method, setMethod] = useState<PaymentMethod>('cash');
  const [reference, setReference] = useState('');
  const [qty, setQty] = useState<Record<string, string>>({});
  const [restock, setRestock] = useState<Record<string, boolean>>({});
  // Livestock: returned animals never go back on sale; alive, they go into quarantine (with a tank).
  const [requarantine, setRequarantine] = useState<Record<string, boolean>>({});
  const [tank, setTank] = useState<Record<string, string>>({});
  const hasLivestock = s.lines.some((l) => l.listingId);
  const tanks = useTanks(s.warehouseId, hasLivestock);
  const [error, setError] = useState<string | null>(null);
  const [key, renewKey] = useIdempotencyKey();

  const refund = useMutation({
    mutationFn: () => {
      if (!chosen)
        throw new Error('Open a cash session on a terminal first: the refund is paid from its drawer.');
      if (!reason.trim()) throw new Error('Enter the reason for the return.');
      if (REFERENCE_REQUIRED.includes(method) && !reference.trim())
        throw new Error(`Enter the ${PAYMENT_LABELS[method]} reference number for the refund.`);
      const lines: {
        saleLineId: string;
        quantity: number;
        restock: boolean;
        requarantine: boolean;
        tankId: string | null;
      }[] = [];
      for (const l of s.lines) {
        const text = qty[l.id]?.trim();
        if (!text) continue;
        const n = parseQty(text);
        const left = l.quantity - l.returnedQuantity;
        if (n === null) throw new Error(`${l.sku}: enter a quantity.`);
        if (n === 0) continue;
        if (n > left) throw new Error(`${l.sku}: at most ${formatQty(left)} can be returned.`);
        if (l.listingId) {
          if (!Number.isInteger(n)) throw new Error(`${l.sku}: livestock is returned in whole heads.`);
          const back = requarantine[l.id] ?? false;
          lines.push({
            saleLineId: l.id,
            quantity: n,
            restock: false,
            requarantine: back,
            tankId: back ? tank[l.id] || null : null,
          });
        } else
          lines.push({
            saleLineId: l.id,
            quantity: n,
            restock: restock[l.id] ?? true,
            requarantine: false,
            tankId: null,
          });
      }
      if (lines.length === 0) throw new Error('Enter the quantity returned for at least one line.');
      return api<SaleReturn>(`/sales/${s.id}/refund`, {
        method: 'POST',
        idempotencyKey: key,
        body: {
          terminalId: chosen,
          reason: reason.trim(),
          refundMethod: method,
          refundReference: reference.trim() || null,
          lines,
        },
      });
    },
    onSuccess: (r) => {
      renewKey();
      onDone(r);
      router.push(`/pos/returns/${r.id}`);
    },
    onError: (e) => setError(posErrorMessage(e)),
  });

  return (
    <Card
      title="Refund"
      description="Enter what the customer brings back. The API works out the refund from what was paid for each line."
    >
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          setError(null);
          refund.mutate();
        }}
      >
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <Field label="Terminal taking the goods back" hint="Needs an open cash session.">
            <Select value={chosen} onChange={(e) => setTerminalId(e.target.value)}>
              {withSession.length === 0 && <option value="">No terminal has an open session</option>}
              {withSession.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.code} · {t.name}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Refund method">
            <Select value={method} onChange={(e) => setMethod(e.target.value as PaymentMethod)}>
              {(settings.data?.paymentMethods ?? ['cash']).map((m) => (
                <option key={m} value={m}>
                  {PAYMENT_LABELS[m]}
                </option>
              ))}
            </Select>
          </Field>
          <Field
            label={REFERENCE_REQUIRED.includes(method) ? 'Reference (required)' : 'Reference (optional)'}
          >
            <Input value={reference} onChange={(e) => setReference(e.target.value)} maxLength={80} />
          </Field>
          <Field label="Reason">
            <Input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} required />
          </Field>
        </div>
        {s.payments.some((p) => p.method === 'points' || p.method === 'account') && (
          <Alert kind="info">
            Part of this sale was paid with loyalty points or charged to the customer&apos;s account. That
            part of the refund goes back as points first, then as a credit to the account; only the rest is
            paid by the refund method.
          </Alert>
        )}
        <Table head={['Item', 'Sold', 'Already returned', 'Return now', 'Back to stock']}>
          {s.lines.map((l) => {
            const left = l.quantity - l.returnedQuantity;
            return (
              <tr key={l.id}>
                <Td>
                  <div className="font-medium">{l.description}</div>
                  <div className="font-mono text-xs text-ink-muted">{l.sku}</div>
                </Td>
                <Td>{formatQty(l.quantity)}</Td>
                <Td>{formatQty(l.returnedQuantity)}</Td>
                <Td>
                  <Input
                    aria-label={`Quantity of ${l.sku} returned`}
                    inputMode="decimal"
                    disabled={left <= 0}
                    placeholder={left > 0 ? `up to ${formatQty(left)}` : 'none left'}
                    value={qty[l.id] ?? ''}
                    onChange={(e) => setQty({ ...qty, [l.id]: e.target.value })}
                    className="w-32"
                  />
                </Td>
                <Td>
                  {l.listingId ? (
                    <div className="space-y-2">
                      <Checkbox
                        label="Put back into quarantine"
                        description="Alive and healthy enough to keep. Otherwise it is a loss."
                        checked={requarantine[l.id] ?? false}
                        disabled={left <= 0}
                        onChange={(e) => setRequarantine({ ...requarantine, [l.id]: e.target.checked })}
                      />
                      {(requarantine[l.id] ?? false) && tanks.data && (
                        <Select
                          aria-label={`Tank for the returned ${l.sku}`}
                          value={tank[l.id] ?? ''}
                          onChange={(e) => setTank({ ...tank, [l.id]: e.target.value })}
                          className="w-48"
                        >
                          <option value="">No tank yet</option>
                          {tanks.data.items.map((t) => (
                            <option key={t.id} value={t.id}>
                              {t.code} · {t.name}
                            </option>
                          ))}
                        </Select>
                      )}
                    </div>
                  ) : (
                    <Checkbox
                      label="Restock"
                      description="Untick for damaged goods"
                      checked={restock[l.id] ?? true}
                      disabled={left <= 0}
                      onChange={(e) => setRestock({ ...restock, [l.id]: e.target.checked })}
                    />
                  )}
                </Td>
              </tr>
            );
          })}
        </Table>
        {error && <Alert>{error}</Alert>}
        <div className="flex gap-2">
          <Button type="submit" busy={refund.isPending}>
            Record return and refund
          </Button>
          <Button type="button" variant="ghost" onClick={onCancel}>
            Cancel
          </Button>
        </div>
      </form>
    </Card>
  );
}
