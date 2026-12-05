'use client';

import type { CashSession, PosSettings, Terminal, XReading } from '@abos/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowDownToLine, ArrowUpFromLine, CloudOff, Lock } from 'lucide-react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { type FormEvent, Suspense, useEffect, useState } from 'react';
import { TillStatus, useOfflineTill } from '@/components/offline-till';
import { PosRegister } from '@/components/pos-register';
import { XReadingFigures } from '@/components/reading-figures';
import { Alert, BackLink, Button, Card, EmptyState, Field, Input, Loading, Textarea } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { formatDateTime, formatMoney, parseMoney } from '@/lib/format';
import { isOfflineError } from '@/lib/offline-till';
import { posErrorMessage, usePosAccess, useTerminals } from '@/lib/pos';
import { useIdempotencyKey } from '@/lib/queries';
import { registerSellWorker } from '@/lib/service-worker';

export default function SellPage() {
  return (
    <Suspense fallback={<Loading />}>
      <Sell />
    </Suspense>
  );
}

function Sell() {
  const terminalId = useSearchParams().get('terminal');
  // Lets this page open without a connection on tills that sell offline (ADR-023).
  useEffect(() => registerSellWorker(), []);
  const access = usePosAccess();
  if (!access.sell) return <Alert>Your role does not include selling at the POS (pos.sell).</Alert>;
  if (!terminalId) return <ChooseTerminal />;
  return <Till key={terminalId} terminalId={terminalId} />;
}

function ChooseTerminal() {
  const terminals = useTerminals();
  const active = terminals.data?.items.filter((t) => t.status === 'active') ?? [];
  return (
    <>
      <BackLink href="/pos">Point of sale</BackLink>
      <h1 className="mb-4 text-2xl font-semibold tracking-tight">Choose a terminal</h1>
      {terminals.isLoading ? (
        <Loading />
      ) : terminals.isError ? (
        <Alert>{errorMessage(terminals.error)}</Alert>
      ) : active.length === 0 ? (
        <EmptyState title="No active terminals">
          A manager adds terminals under POS → Terminal setup.
        </EmptyState>
      ) : (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {active.map((t) => (
            <Link
              key={t.id}
              href={`/pos/sell?terminal=${t.id}`}
              className="rounded-lg border border-line bg-surface p-4 hover:border-brand-500"
            >
              <p className="font-medium">{t.name}</p>
              <p className="text-sm text-ink-muted">
                {t.code} · {t.branchName} · {t.openSessionId ? 'session open' : 'no open session'}
              </p>
            </Link>
          ))}
        </div>
      )}
    </>
  );
}

function Till({ terminalId }: { terminalId: string }) {
  const auth = useAuth();
  const tenantId = auth.tenant?.tenant.id;
  const qc = useQueryClient();
  // networkMode 'always': when the browser is offline the requests fail at once (and the till
  // switches to its offline pack) instead of waiting for the connection.
  const terminal = useQuery({
    queryKey: ['pos-terminal', tenantId, terminalId],
    queryFn: () => api<Terminal>(`/pos/terminals/${terminalId}`),
    networkMode: 'always',
  });
  const settings = useQuery({
    queryKey: ['pos-settings', tenantId],
    queryFn: () => api<PosSettings>('/pos/settings'),
    networkMode: 'always',
  });
  const sessionId = terminal.data?.openSessionId ?? null;
  const session = useQuery({
    queryKey: ['cash-session', tenantId, sessionId],
    queryFn: () => api<CashSession>(`/cash-sessions/${sessionId}`),
    enabled: sessionId !== null,
    networkMode: 'always',
  });
  const [closed, setClosed] = useState<{ sessionId: string; reading: XReading | null } | null>(null);

  const netDown = terminal.isError && isOfflineError(terminal.error);
  const till = useOfflineTill(tenantId, terminalId, terminal.data?.offlineEnabled === true || netDown);
  const offlineView = netDown && till.pack !== null;

  // Remember the session open on this terminal: the one offline sales are recorded in.
  const s = session.data;
  const { setSession } = till;
  const offlineEnabled = terminal.data?.offlineEnabled === true;
  const noSession = terminal.isSuccess && terminal.data.openSessionId === null;
  useEffect(() => {
    if (!offlineEnabled) return;
    if (noSession) setSession(null);
    else if (s && s.status === 'open') setSession({ id: s.id, number: s.number, openedAt: s.openedAt });
  }, [offlineEnabled, noSession, s, setSession]);

  const refreshTerminal = () => {
    void qc.invalidateQueries({ queryKey: ['pos-terminal', tenantId, terminalId] });
    void qc.invalidateQueries({ queryKey: ['pos-terminals', tenantId] });
    void qc.invalidateQueries({ queryKey: ['cash-sessions', tenantId] });
  };

  if (netDown && !till.loaded) return <Loading />;
  if (offlineView && till.pack) {
    return <OfflineTillView till={till} pack={till.pack} onRetry={terminal.refetch} />;
  }
  if (terminal.isLoading || settings.isLoading) return <Loading />;
  if (terminal.isError || !terminal.data) return <Alert>{errorMessage(terminal.error)}</Alert>;
  if (settings.isError || !settings.data) return <Alert>{errorMessage(settings.error)}</Alert>;
  const t = terminal.data;

  return (
    <div className="-mt-4 space-y-4">
      <TillHeader terminal={t} />
      {t.offlineEnabled && <TillStatus till={till} currency={settings.data.currency} />}
      {t.status !== 'active' ? (
        <Alert>This terminal is retired and cannot sell.</Alert>
      ) : closed ? (
        <Card
          title={closed.reading ? `Session ${closed.reading.sessionNumber} closed` : 'Session closed'}
          description="X reading for the session. It stays available under Cash sessions."
          actions={
            <div className="flex gap-2">
              <Link href={`/pos/sessions/${closed.sessionId}`}>
                <Button variant="secondary">Open session page</Button>
              </Link>
              <Button onClick={() => setClosed(null)}>Done</Button>
            </div>
          }
        >
          {closed.reading ? (
            <XReadingFigures reading={closed.reading} />
          ) : (
            <Alert>
              The session is closed, but its X reading could not be loaded. Open the session page to see it.
            </Alert>
          )}
        </Card>
      ) : !sessionId ? (
        <OpenSessionForm terminal={t} onOpened={refreshTerminal} />
      ) : session.isLoading ? (
        <Loading />
      ) : session.isError || !session.data ? (
        <Alert>{errorMessage(session.error)}</Alert>
      ) : (
        <>
          <SessionBar
            session={session.data}
            onClosed={(x) => {
              setClosed({ sessionId, reading: x });
              refreshTerminal();
            }}
          />
          <PosRegister
            terminal={t}
            settings={settings.data}
            sessionId={session.data.id}
            till={t.offlineEnabled ? till : null}
          />
        </>
      )}
    </div>
  );
}

function TillHeader({ terminal: t }: { terminal: Terminal }) {
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
      <BackLink href="/pos">Point of sale</BackLink>
      <h1 className="text-lg font-semibold">
        {t.name} <span className="font-mono text-sm text-ink-muted">{t.code}</span>
      </h1>
      <span className="text-sm text-ink-muted">
        {t.branchName} · stock from {t.warehouseCode}
      </span>
    </div>
  );
}

/** The till while the server cannot be reached: prices from the pack, sales kept on this device. */
function OfflineTillView({
  till,
  pack,
  onRetry,
}: {
  till: ReturnType<typeof useOfflineTill>;
  pack: NonNullable<ReturnType<typeof useOfflineTill>['pack']>;
  onRetry: () => unknown;
}) {
  const t = pack.terminal;
  const session = till.state?.session ?? null;
  // Once the server answers again, load the terminal from it.
  useEffect(() => {
    if (till.online) onRetry();
  }, [till.online, onRetry]);
  return (
    <div className="-mt-4 space-y-4">
      <TillHeader terminal={t} />
      <TillStatus till={till} currency={pack.settings.currency} />
      {t.status !== 'active' ? (
        <Alert>This terminal is retired and cannot sell.</Alert>
      ) : !session ? (
        <Alert>
          No cash session was open on this terminal when it last reached the server. A session can only be
          opened online.
        </Alert>
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-x-5 gap-y-1 rounded-lg border border-line bg-surface px-4 py-2.5 text-sm">
            <span className="flex items-center gap-1.5">
              <CloudOff className="size-4 text-warn" aria-hidden />
              Session <span className="font-mono font-medium">{session.number}</span>
            </span>
            <span className="text-ink-muted">since {formatDateTime(session.openedAt)}</span>
            <span className="text-ink-muted">
              Pay-ins, pay-outs and closing the session need a connection.
            </span>
          </div>
          <PosRegister terminal={t} settings={pack.settings} sessionId={session.id} till={till} />
        </>
      )}
    </div>
  );
}

function OpenSessionForm({ terminal, onOpened }: { terminal: Terminal; onOpened: () => void }) {
  const [float, setFloat] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [key, renewKey] = useIdempotencyKey();
  const open = useMutation({
    mutationFn: () => {
      const amount = parseMoney(float || '0');
      if (amount === null) throw new Error('Enter the opening float, for example 2000 or 2,000.00.');
      return api<CashSession>('/cash-sessions', {
        method: 'POST',
        idempotencyKey: key,
        body: { terminalId: terminal.id, openingFloat: amount },
      });
    },
    onSuccess: () => {
      renewKey();
      onOpened();
    },
    onError: (e) => setError(posErrorMessage(e)),
  });
  return (
    <Card
      title="Open a cash session"
      description="Count the cash in the drawer before the first sale. Sales on this terminal are recorded against your session."
    >
      <form
        className="flex flex-wrap items-end gap-3"
        onSubmit={(e: FormEvent) => {
          e.preventDefault();
          setError(null);
          open.mutate();
        }}
      >
        <Field label="Opening float (cash in the drawer)">
          <Input
            autoFocus
            inputMode="decimal"
            value={float}
            onChange={(e) => setFloat(e.target.value)}
            placeholder="0.00"
            className="min-h-11 w-48 text-right text-base"
          />
        </Field>
        <Button type="submit" className="min-h-11 px-6" busy={open.isPending}>
          Open session
        </Button>
      </form>
      {error && (
        <div className="mt-4">
          <Alert>{error}</Alert>
        </div>
      )}
    </Card>
  );
}

type Mode = null | 'pay_in' | 'pay_out' | 'close';

function SessionBar({
  session: s,
  onClosed,
}: {
  session: CashSession;
  onClosed: (x: XReading | null) => void;
}) {
  const auth = useAuth();
  const tenantId = auth.tenant?.tenant.id;
  const qc = useQueryClient();
  const [mode, setMode] = useState<Mode>(null);
  const [amount, setAmount] = useState('');
  const [reason, setReason] = useState('');
  const [counted, setCounted] = useState('');
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [key, renewKey] = useIdempotencyKey();
  const money = (v: number) => formatMoney(v, s.currency);

  const choose = (m: Mode) => {
    setMode(mode === m ? null : m);
    setError(null);
    setNotice(null);
  };

  const move = useMutation({
    mutationFn: () => {
      const v = parseMoney(amount);
      if (v === null || v <= 0) throw new Error('Enter an amount above zero.');
      if (!reason.trim()) throw new Error('Enter a reason.');
      return api<CashSession>(`/cash-sessions/${s.id}/cash-movements`, {
        method: 'POST',
        idempotencyKey: key,
        body: { kind: mode, amount: v, reason: reason.trim() },
      });
    },
    onSuccess: (updated) => {
      renewKey();
      qc.setQueryData(['cash-session', tenantId, s.id], updated);
      setNotice(mode === 'pay_in' ? 'Pay-in recorded.' : 'Pay-out recorded.');
      setMode(null);
      setAmount('');
      setReason('');
    },
    onError: (e) => setError(posErrorMessage(e)),
  });

  const close = useMutation({
    mutationFn: async () => {
      const v = parseMoney(counted);
      if (v === null) throw new Error('Enter the cash counted in the drawer.');
      await api<CashSession>(`/cash-sessions/${s.id}/close`, {
        method: 'POST',
        idempotencyKey: key,
        body: { countedCash: v, note: note.trim() || null },
      });
      renewKey();
      // The session is closed now; a failure to load the reading must not look like a failed close.
      return api<XReading>(`/cash-sessions/${s.id}/x-reading`).catch(() => null);
    },
    onSuccess: (x) => {
      qc.removeQueries({ queryKey: ['cash-session', tenantId, s.id] });
      onClosed(x);
    },
    onError: (e) => setError(posErrorMessage(e)),
  });

  return (
    <div className="rounded-lg border border-line bg-surface px-4 py-2.5">
      <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-sm">
        <span>
          Session{' '}
          <Link
            href={`/pos/sessions/${s.id}`}
            className="font-mono font-medium text-brand-700 hover:underline"
          >
            {s.number}
          </Link>
        </span>
        <span className="text-ink-muted">
          {s.openedByName ?? 'Unknown cashier'} · since {formatDateTime(s.openedAt)}
        </span>
        <span className="text-ink-muted">
          Expected cash <span className="font-medium text-ink tabular-nums">{money(s.expectedCashNow)}</span>
        </span>
        <span className="ml-auto flex flex-wrap gap-2">
          <Button variant="secondary" onClick={() => choose('pay_in')} aria-pressed={mode === 'pay_in'}>
            <ArrowDownToLine className="size-4" aria-hidden /> Pay in
          </Button>
          <Button variant="secondary" onClick={() => choose('pay_out')} aria-pressed={mode === 'pay_out'}>
            <ArrowUpFromLine className="size-4" aria-hidden /> Pay out
          </Button>
          <Button variant="danger" onClick={() => choose('close')} aria-pressed={mode === 'close'}>
            <Lock className="size-4" aria-hidden /> Close session
          </Button>
        </span>
      </div>
      {(mode === 'pay_in' || mode === 'pay_out') && (
        <form
          className="mt-3 flex flex-wrap items-end gap-3 border-t border-line pt-3"
          onSubmit={(e) => {
            e.preventDefault();
            setError(null);
            move.mutate();
          }}
        >
          <Field label={mode === 'pay_in' ? 'Cash put in' : 'Cash taken out'}>
            <Input
              autoFocus
              inputMode="decimal"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              className="w-36 text-right"
            />
          </Field>
          <div className="min-w-60 flex-1">
            <Field label="Reason">
              <Input
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                maxLength={200}
                placeholder={
                  mode === 'pay_in' ? 'e.g. more change from the safe' : 'e.g. bought ice, petty cash'
                }
              />
            </Field>
          </div>
          <Button type="submit" busy={move.isPending}>
            Record {mode === 'pay_in' ? 'pay-in' : 'pay-out'}
          </Button>
          <Button type="button" variant="ghost" onClick={() => setMode(null)}>
            Cancel
          </Button>
        </form>
      )}
      {mode === 'close' && (
        <form
          className="mt-3 grid gap-3 border-t border-line pt-3 sm:grid-cols-[auto_1fr_auto]"
          onSubmit={(e) => {
            e.preventDefault();
            setError(null);
            close.mutate();
          }}
        >
          <Field label="Cash counted in the drawer" hint={`Expected now: ${money(s.expectedCashNow)}`}>
            <Input
              autoFocus
              inputMode="decimal"
              value={counted}
              onChange={(e) => setCounted(e.target.value)}
              className="w-44 text-right"
            />
          </Field>
          <Field label="Note (optional)">
            <Textarea value={note} onChange={(e) => setNote(e.target.value)} rows={1} maxLength={500} />
          </Field>
          <div className="flex items-end gap-2">
            <Button type="submit" variant="danger" busy={close.isPending}>
              Close session
            </Button>
            <Button type="button" variant="ghost" onClick={() => setMode(null)}>
              Cancel
            </Button>
          </div>
        </form>
      )}
      {error && (
        <div className="mt-3">
          <Alert>{error}</Alert>
        </div>
      )}
      {notice && (
        <div className="mt-3">
          <Alert kind="success">{notice}</Alert>
        </div>
      )}
    </div>
  );
}
