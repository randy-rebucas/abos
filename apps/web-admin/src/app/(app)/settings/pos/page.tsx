'use client';

import type { PosSettings } from '@abos/contracts';
import { PAYMENT_METHODS } from '@abos/contracts';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useEffect, useState } from 'react';
import {
  Alert,
  Button,
  Card,
  Checkbox,
  Field,
  Input,
  Loading,
  PageHeader,
  Select,
  Textarea,
} from '@/components/ui';
import { errorMessage, api } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { encodeTestPage } from '@/lib/escpos';
import {
  loadPrinterPrefs,
  PAYMENT_LABELS,
  type PaymentMethod,
  parsePercent,
  percentInput,
  posErrorMessage,
  type PrinterPrefs,
  savePrinterPrefs,
  usePosSettings,
} from '@/lib/pos';
import {
  forgetPrinter,
  pairedPrinter,
  pairPrinter,
  type PrinterInfo,
  usbSupported,
  writeToPrinter,
} from '@/lib/usb-printer';

const TIN_RE = /^\d{3}-\d{3}-\d{3}(-\d{3,5})?$/;

interface Form {
  registeredName: string;
  tin: string;
  businessAddress: string;
  vatRegistered: boolean;
  vatRate: string;
  scPwdEnabled: boolean;
  scPwdRate: string;
  paymentMethods: PaymentMethod[];
  receiptFooter: string;
}

function toForm(s: PosSettings): Form {
  return {
    registeredName: s.registeredName ?? '',
    tin: s.tin ?? '',
    businessAddress: s.businessAddress ?? '',
    vatRegistered: s.vatRegistered,
    vatRate: percentInput(s.vatRateBp),
    scPwdEnabled: s.scPwdEnabled,
    scPwdRate: percentInput(s.scPwdRateBp),
    paymentMethods: s.paymentMethods,
    receiptFooter: s.receiptFooter ?? '',
  };
}

export default function PosSettingsPage() {
  const auth = useAuth();
  if (!auth.has('pos')) {
    return (
      <>
        <PageHeader title="POS" />
        <Alert kind="info">The point of sale is not part of this business&apos;s plan.</Alert>
      </>
    );
  }
  return (
    <>
      <PageHeader
        title="POS: tax and receipts"
        description="What every sales invoice shows, and how this device prints receipts."
      />
      <div className="space-y-6">
        <TaxSettings />
        <ReceiptPrinter />
      </div>
    </>
  );
}

function TaxSettings() {
  const auth = useAuth();
  const tenantId = auth.tenant?.tenant.id;
  const qc = useQueryClient();
  const settings = usePosSettings();
  const canEdit = auth.can('pos.manage');
  const [form, setForm] = useState<Form | null>(null);
  const [message, setMessage] = useState<{ kind: 'error' | 'success'; text: string } | null>(null);
  useEffect(() => {
    if (settings.data) setForm(toForm(settings.data));
  }, [settings.data]);

  const save = useMutation({
    mutationFn: () => {
      if (!form) throw new Error('Settings are still loading.');
      const tin = form.tin.trim();
      if (tin && !TIN_RE.test(tin)) throw new Error('TIN: use the format 123-456-789-00000.');
      const vatRateBp = parsePercent(form.vatRate);
      if (vatRateBp === null) throw new Error('VAT rate: enter a percentage, e.g. 12.');
      const scPwdRateBp = parsePercent(form.scPwdRate);
      if (scPwdRateBp === null) throw new Error('Senior/PWD rate: enter a percentage, e.g. 20.');
      return api<PosSettings>('/pos/settings', {
        method: 'PUT',
        body: {
          registeredName: form.registeredName.trim() || null,
          tin: tin || null,
          businessAddress: form.businessAddress.trim() || null,
          vatRegistered: form.vatRegistered,
          vatRateBp,
          scPwdEnabled: form.scPwdEnabled,
          scPwdRateBp,
          paymentMethods: PAYMENT_METHODS.filter((m) => m === 'cash' || form.paymentMethods.includes(m)),
          receiptFooter: form.receiptFooter.trim() || null,
        },
      });
    },
    onSuccess: (s) => {
      qc.setQueryData(['pos-settings', tenantId], s);
      setMessage({ kind: 'success', text: 'Saved. New sales use these settings.' });
    },
    onError: (e) => setMessage({ kind: 'error', text: posErrorMessage(e) }),
  });

  if (settings.isLoading || (!form && !settings.isError)) return <Loading />;
  if (settings.isError || !form) return <Alert>{errorMessage(settings.error)}</Alert>;
  const set = (patch: Partial<Form>) => setForm({ ...form, ...patch });

  return (
    <Card title="Tax and invoice details">
      <form
        className="grid max-w-2xl gap-4"
        onSubmit={(e: FormEvent) => {
          e.preventDefault();
          setMessage(null);
          save.mutate();
        }}
      >
        <Alert kind="info">
          Confirm your BIR registration details (registered name, TIN, VAT status, invoice wording and the
          terminals&apos; permits) with your tax adviser. ABOS prints what you enter here.
        </Alert>
        {!canEdit && <Alert kind="info">You can view these settings. Changing them needs pos.manage.</Alert>}
        <Field label="Registered business name" hint="As on the BIR certificate of registration.">
          <Input
            value={form.registeredName}
            onChange={(e) => set({ registeredName: e.target.value })}
            maxLength={200}
            disabled={!canEdit}
          />
        </Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field
            label="TIN"
            hint="123-456-789-00000 (the last part is the branch code)"
            error={
              form.tin.trim() && !TIN_RE.test(form.tin.trim())
                ? 'Use the format 123-456-789-00000'
                : undefined
            }
          >
            <Input
              value={form.tin}
              onChange={(e) => set({ tin: e.target.value })}
              placeholder="123-456-789-00000"
              disabled={!canEdit}
            />
          </Field>
        </div>
        <Field label="Registered business address">
          <Textarea
            value={form.businessAddress}
            onChange={(e) => set({ businessAddress: e.target.value })}
            rows={2}
            maxLength={500}
            disabled={!canEdit}
          />
        </Field>
        <div className="grid items-end gap-4 sm:grid-cols-2">
          <Checkbox
            label="VAT registered"
            description="Invoices show the VAT breakdown. Otherwise they print as non-VAT."
            checked={form.vatRegistered}
            onChange={(e) => set({ vatRegistered: e.target.checked })}
            disabled={!canEdit}
          />
          <Field label="VAT rate (%)">
            <Input
              inputMode="decimal"
              value={form.vatRate}
              onChange={(e) => set({ vatRate: e.target.value })}
              disabled={!canEdit || !form.vatRegistered}
              className="w-28"
            />
          </Field>
          <Checkbox
            label="Senior citizen and PWD discount"
            description="The cashier ticks eligible lines and records the ID."
            checked={form.scPwdEnabled}
            onChange={(e) => set({ scPwdEnabled: e.target.checked })}
            disabled={!canEdit}
          />
          <Field label="Senior/PWD discount (%)">
            <Input
              inputMode="decimal"
              value={form.scPwdRate}
              onChange={(e) => set({ scPwdRate: e.target.value })}
              disabled={!canEdit || !form.scPwdEnabled}
              className="w-28"
            />
          </Field>
        </div>
        <fieldset>
          <legend className="mb-2 text-sm font-medium">Payment methods accepted</legend>
          <div className="grid gap-2 sm:grid-cols-3">
            {PAYMENT_METHODS.map((m) => (
              <Checkbox
                key={m}
                label={PAYMENT_LABELS[m]}
                description={m === 'cash' ? 'Always on' : undefined}
                checked={m === 'cash' || form.paymentMethods.includes(m)}
                disabled={!canEdit || m === 'cash'}
                onChange={(e) =>
                  set({
                    paymentMethods: e.target.checked
                      ? [...form.paymentMethods, m]
                      : form.paymentMethods.filter((x) => x !== m),
                  })
                }
              />
            ))}
          </div>
          <p className="mt-2 text-xs text-ink-muted">
            Card and e-wallet payments are taken on the shop&apos;s own terminal or app; the cashier records
            the reference number.
          </p>
        </fieldset>
        <Field label="Receipt footer" hint="For example a thank-you line or the return policy.">
          <Textarea
            value={form.receiptFooter}
            onChange={(e) => set({ receiptFooter: e.target.value })}
            rows={2}
            maxLength={500}
            disabled={!canEdit}
          />
        </Field>
        {message && <Alert kind={message.kind}>{message.text}</Alert>}
        {canEdit && (
          <div>
            <Button type="submit" busy={save.isPending}>
              Save
            </Button>
          </div>
        )}
      </form>
    </Card>
  );
}

function ReceiptPrinter() {
  const [prefs, setPrefs] = useState<PrinterPrefs | null>(null);
  const [printer, setPrinter] = useState<PrinterInfo | null>(null);
  const [supported, setSupported] = useState(false);
  const [message, setMessage] = useState<{ kind: 'error' | 'success' | 'info'; text: string } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  useEffect(() => {
    setPrefs(loadPrinterPrefs());
    setSupported(usbSupported());
    void pairedPrinter().then(setPrinter);
  }, []);
  if (!prefs) return null;

  const update = (patch: Partial<PrinterPrefs>) => {
    const next = { ...prefs, ...patch };
    setPrefs(next);
    savePrinterPrefs(next);
  };
  const run = async (name: string, fn: () => Promise<void>) => {
    setBusy(name);
    setMessage(null);
    try {
      await fn();
    } catch (e) {
      // Closing the chooser without picking a device is not an error worth showing.
      if (e instanceof Error && e.name === 'NotFoundError') return;
      setMessage({ kind: 'error', text: e instanceof Error ? e.message : 'The printer did not respond.' });
    } finally {
      setBusy(null);
    }
  };

  return (
    <Card
      title="Receipt printer (this device)"
      description="Saved in this browser only, so each till can have its own printer."
    >
      <div className="grid max-w-2xl gap-4">
        <Field label="Paper width">
          <Select
            value={prefs.paper}
            onChange={(e) => update({ paper: e.target.value === '58' ? 58 : 80 })}
            className="w-48"
          >
            <option value={80}>80 mm (48 columns)</option>
            <option value={58}>58 mm (32 columns)</option>
          </Select>
        </Field>
        <p className="text-sm text-ink-muted">
          Without a USB printer, receipts open the browser&apos;s print dialog. Choose the receipt printer
          there and set its margins to none.
        </p>
        {!supported ? (
          <Alert kind="info">
            This browser cannot talk to USB printers. Chrome or Edge on a computer can; until then receipts
            print through the browser.
          </Alert>
        ) : (
          <>
            <div className="flex flex-wrap items-center gap-3 text-sm">
              <span>
                USB printer: <span className="font-medium">{printer ? printer.name : 'none paired'}</span>
              </span>
              <Button
                variant="secondary"
                busy={busy === 'pair'}
                onClick={() =>
                  void run('pair', async () => {
                    const p = await pairPrinter();
                    setPrinter(p);
                    update({ useUsb: true });
                    setMessage({ kind: 'success', text: `Paired with ${p.name}.` });
                  })
                }
              >
                {printer ? 'Pair another printer' : 'Pair printer'}
              </Button>
              {printer && (
                <>
                  <Button
                    variant="secondary"
                    busy={busy === 'test'}
                    onClick={() =>
                      void run('test', async () => {
                        await writeToPrinter(encodeTestPage(prefs.paper));
                        setMessage({ kind: 'success', text: 'Test page sent.' });
                      })
                    }
                  >
                    Test print
                  </Button>
                  <Button
                    variant="ghost"
                    busy={busy === 'forget'}
                    onClick={() =>
                      void run('forget', async () => {
                        await forgetPrinter();
                        setPrinter(null);
                        update({ useUsb: false });
                        setMessage({
                          kind: 'info',
                          text: 'Printer forgotten. Receipts print through the browser.',
                        });
                      })
                    }
                  >
                    Forget
                  </Button>
                </>
              )}
            </div>
            <Checkbox
              label="Print receipts on the USB printer"
              description="ESC/POS thermal printers. If it fails, the browser print dialog opens instead."
              checked={prefs.useUsb}
              disabled={!printer}
              onChange={(e) => update({ useUsb: e.target.checked })}
            />
            <Checkbox
              label="Open the cash drawer after cash sales"
              description="For a drawer plugged into the printer."
              checked={prefs.openDrawer}
              disabled={!printer || !prefs.useUsb}
              onChange={(e) => update({ openDrawer: e.target.checked })}
            />
          </>
        )}
        {message && <Alert kind={message.kind}>{message.text}</Alert>}
      </div>
    </Card>
  );
}
