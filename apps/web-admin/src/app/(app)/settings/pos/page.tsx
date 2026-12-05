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
import { errorMessage, api, failureMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import {
  bridgeDrawer,
  bridgePrint,
  type BridgeStatus,
  bridgeStatus,
  forgetBridge,
  isPaired,
  normalizeBridgeUrl,
  pairBridge,
} from '@/lib/bridge';
import { encodeTestPage } from '@/lib/escpos';
import {
  loadPrinterPrefs,
  PAYMENT_LABELS,
  type PaymentMethod,
  parsePercent,
  percentInput,
  posErrorMessage,
  type PrinterPrefs,
  type PrintTarget,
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

type Message = { kind: 'error' | 'success' | 'info'; text: string };

const TARGET_LABELS: Record<PrintTarget, string> = {
  browser: 'Browser print dialog',
  usb: 'USB printer (WebUSB)',
  bridge: 'Hardware bridge',
};

function ReceiptPrinter() {
  const [prefs, setPrefs] = useState<PrinterPrefs | null>(null);
  const [printer, setPrinter] = useState<PrinterInfo | null>(null);
  const [supported, setSupported] = useState(false);
  const [message, setMessage] = useState<Message | null>(null);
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
        <fieldset>
          <legend className="mb-2 text-sm font-medium">Print receipts with</legend>
          <div className="grid gap-2 sm:grid-cols-3">
            {(Object.keys(TARGET_LABELS) as PrintTarget[]).map((t) => (
              <label
                key={t}
                className={`flex cursor-pointer items-center gap-2 rounded-md border px-3 py-2 text-sm ${
                  prefs.target === t ? 'border-brand-600 bg-brand-50' : 'border-line'
                }`}
              >
                <input
                  type="radio"
                  name="print-target"
                  value={t}
                  checked={prefs.target === t}
                  onChange={() => {
                    setMessage(null);
                    update({ target: t });
                  }}
                />
                {TARGET_LABELS[t]}
              </label>
            ))}
          </div>
          <p className="mt-2 text-xs text-ink-muted">
            If the USB printer or the bridge fails, the browser print dialog opens instead. For the browser
            dialog, choose the receipt printer there and set its margins to none.
          </p>
        </fieldset>

        {prefs.target === 'usb' &&
          (!supported ? (
            <Alert kind="info">
              This browser cannot talk to USB printers. Chrome or Edge on a computer can; until then receipts
              print through the browser.
            </Alert>
          ) : (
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
                        update({ target: 'browser' });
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
          ))}

        {prefs.target === 'bridge' && (
          <BridgeSettings prefs={prefs} update={update} run={run} busy={busy} setMessage={setMessage} />
        )}

        {prefs.target !== 'browser' && (
          <Checkbox
            label="Open the cash drawer after cash sales"
            description="For a drawer plugged into the receipt printer."
            checked={prefs.openDrawer}
            onChange={(e) => update({ openDrawer: e.target.checked })}
          />
        )}
        {message && <Alert kind={message.kind}>{message.text}</Alert>}
      </div>
    </Card>
  );
}

function BridgeSettings({
  prefs,
  update,
  run,
  busy,
  setMessage,
}: {
  prefs: PrinterPrefs;
  update: (patch: Partial<PrinterPrefs>) => void;
  run: (name: string, fn: () => Promise<void>) => Promise<void>;
  busy: string | null;
  setMessage: (m: Message | null) => void;
}) {
  const [urlText, setUrlText] = useState(prefs.bridgeUrl);
  const [status, setStatus] = useState<BridgeStatus | null>(null);
  const [statusError, setStatusError] = useState<string | null>(null);
  const [paired, setPaired] = useState(false);
  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const url = prefs.bridgeUrl;

  const check = async (target = url) => {
    setStatusError(null);
    setPaired(isPaired(target));
    try {
      setStatus(await bridgeStatus(target));
    } catch (e) {
      setStatus(null);
      setStatusError(failureMessage(e));
    }
  };
  useEffect(() => {
    void check(url);
  }, [url]);

  const drawerPrinter = status?.printers.find((p) => p.name === prefs.bridgePrinter);

  return (
    <div className="space-y-4 rounded-md border border-line p-4">
      <p className="text-sm text-ink-muted">
        The ABOS hardware bridge runs on this computer and prints to network or Windows shared printers. Start
        it, then pair this browser with the six-digit code it shows.
      </p>
      <form
        className="flex flex-wrap items-end gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          const u = normalizeBridgeUrl(urlText);
          if (!u)
            return setMessage({
              kind: 'error',
              text: 'Enter the bridge address on this computer, e.g. http://127.0.0.1:57700.',
            });
          setUrlText(u);
          if (u !== url) update({ bridgeUrl: u, bridgePrinter: null });
          else void check(u);
        }}
      >
        <Field label="Bridge address">
          <Input value={urlText} onChange={(e) => setUrlText(e.target.value)} className="w-72" />
        </Field>
        <Button type="submit" variant="secondary">
          Check
        </Button>
      </form>
      {statusError ? (
        <Alert>{statusError}</Alert>
      ) : status ? (
        <p className="text-sm">
          Bridge {status.version} is running · this browser is{' '}
          <span className="font-medium">{paired ? 'paired' : 'not paired'}</span>
        </p>
      ) : (
        <p className="text-sm text-ink-muted">Checking the bridge…</p>
      )}

      {status && !paired && (
        <form
          className="flex flex-wrap items-end gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            void run('bridge-pair', async () => {
              if (!/^\d{6}$/.test(code.trim())) throw new Error('Enter the six-digit code the bridge shows.');
              if (!name.trim()) throw new Error('Name this till, e.g. Front counter.');
              await pairBridge(url, code, name);
              setCode('');
              setPaired(true);
              setMessage({ kind: 'success', text: 'Paired with the hardware bridge.' });
            });
          }}
        >
          <Field label="Pairing code" hint="Shown by the bridge on this computer (valid 5 minutes).">
            <Input
              value={code}
              onChange={(e) => setCode(e.target.value)}
              inputMode="numeric"
              maxLength={6}
              className="w-32"
            />
          </Field>
          <Field label="Name of this till">
            <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={80} className="w-56" />
          </Field>
          <Button type="submit" busy={busy === 'bridge-pair'}>
            Pair
          </Button>
        </form>
      )}

      {status && paired && (
        <div className="flex flex-wrap items-end gap-3">
          <Field
            label="Printer"
            hint={status.printers.length === 0 ? 'No printers are set up in the bridge yet.' : undefined}
          >
            <Select
              value={prefs.bridgePrinter ?? ''}
              onChange={(e) => update({ bridgePrinter: e.target.value || null })}
              className="w-64"
            >
              <option value="">Choose a printer</option>
              {status.printers.map((p) => (
                <option key={p.name} value={p.name}>
                  {p.name}
                  {p.drawer ? ' (cash drawer)' : ''}
                </option>
              ))}
            </Select>
          </Field>
          <Button
            variant="secondary"
            disabled={!prefs.bridgePrinter}
            busy={busy === 'bridge-test'}
            onClick={() =>
              void run('bridge-test', async () => {
                if (!prefs.bridgePrinter) return;
                await bridgePrint(url, prefs.bridgePrinter, encodeTestPage(prefs.paper));
                setMessage({ kind: 'success', text: 'Test page sent through the bridge.' });
              })
            }
          >
            Test print
          </Button>
          {drawerPrinter?.drawer && (
            <Button
              variant="secondary"
              busy={busy === 'bridge-drawer'}
              onClick={() =>
                void run('bridge-drawer', async () => {
                  await bridgeDrawer(url, drawerPrinter.name);
                  setMessage({ kind: 'success', text: 'Cash drawer opened.' });
                })
              }
            >
              Open drawer
            </Button>
          )}
          <Button
            variant="ghost"
            onClick={() => {
              forgetBridge(url);
              setPaired(false);
              setMessage({ kind: 'info', text: 'This browser no longer uses the bridge pairing.' });
            }}
          >
            Forget pairing
          </Button>
        </div>
      )}
    </div>
  );
}
