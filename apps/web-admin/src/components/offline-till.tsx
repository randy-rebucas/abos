'use client';

import { formatDocNo, OFFLINE_MAX_HOURS, type OfflinePack } from '@abos/contracts';
import { CloudOff, RefreshCw, Wifi } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, Badge, Button } from '@/components/ui';
import { failureMessage } from '@/lib/api';
import { formatDateTime, formatMoney } from '@/lib/format';
import {
  discardQueued,
  isOfflineError,
  listQueue,
  loadPack,
  loadTill,
  numbersLeft,
  offlineSupported,
  type QueuedSale,
  recordContact,
  retryQueued,
  type SyncOutcome,
  syncTill,
  type TillSession,
  type TillState,
  tillKey,
  withinOfflineLimit,
} from '@/lib/offline-till';
import { posErrorMessage } from '@/lib/pos';

/** Numbers left below which the till warns (the server tops up below 100 when it is reached). */
const LOW_NUMBERS = 50;

export interface OfflineTill {
  /** IndexedDB has been read. */
  loaded: boolean;
  key: string | null;
  online: boolean;
  pack: OfflinePack | null;
  state: TillState | null;
  queue: QueuedSale[];
  syncing: boolean;
  numbersLeft: number;
  /** Why this till cannot sell offline right now, or null when it can. */
  offlineBlocker: string | null;
  notice: string | null;
  error: string | null;
  sync(): Promise<void>;
  reload(): Promise<void>;
  /** A request failed without reaching the server. */
  reportNetworkError(): void;
  /** A request reached the server. */
  markContact(): void;
  setSession(s: TillSession | null): void;
  discard(clientUuid: string): Promise<void>;
  retry(clientUuid: string): Promise<void>;
}

function outcomeText(o: SyncOutcome): string | null {
  if (o.sent === 0) return null;
  const parts = [`${o.created + o.duplicates} of ${o.sent} offline sales sent`];
  if (o.rejected > 0) parts.push(`${o.rejected} refused`);
  if (o.exceptions > 0)
    parts.push(`${o.exceptions} item${o.exceptions === 1 ? '' : 's'} for the manager to reconcile`);
  return `${parts.join(', ')}.`;
}

/**
 * The offline side of a till on a terminal that sells offline (ADR-023): reads the stored pack,
 * blocks and queue; keeps track of whether the server is reachable; sends the queue when it is
 * (on load, when the browser comes back online, every 30 seconds while offline and every
 * 5 minutes while online), which also tops up the invoice blocks and refreshes the pack.
 */
export function useOfflineTill(
  tenantId: string | undefined,
  terminalId: string,
  enabled: boolean,
): OfflineTill {
  const key = tenantId ? tillKey(tenantId, terminalId) : null;
  const [loaded, setLoaded] = useState(false);
  const [pack, setPack] = useState<OfflinePack | null>(null);
  const [state, setState] = useState<TillState | null>(null);
  const [queue, setQueue] = useState<QueuedSale[]>([]);
  const [online, setOnline] = useState(() => (typeof navigator === 'undefined' ? true : navigator.onLine));
  const [syncing, setSyncing] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const reload = useCallback(async () => {
    if (!key || !offlineSupported()) {
      setLoaded(true);
      return;
    }
    try {
      const [p, t, q] = await Promise.all([loadPack(key), loadTill(key), listQueue(key)]);
      setPack(p?.pack ?? null);
      setState(t);
      setQueue(q);
    } catch (e) {
      setError(`Offline storage: ${failureMessage(e)}`);
    } finally {
      setLoaded(true);
    }
  }, [key]);

  useEffect(() => {
    void reload();
  }, [reload]);

  const sync = useCallback(async () => {
    if (!tenantId || !key || !enabled || !offlineSupported()) return;
    setSyncing(true);
    try {
      const out = await syncTill(tenantId, terminalId);
      setOnline(true);
      setError(null);
      const text = outcomeText(out);
      if (text) setNotice(text);
    } catch (e) {
      if (isOfflineError(e)) setOnline(false);
      else setError(posErrorMessage(e));
    } finally {
      setSyncing(false);
      await reload();
    }
  }, [tenantId, key, enabled, terminalId, reload]);

  // First contact: send anything waiting, top up the numbers and fetch a fresh pack.
  const started = useRef(false);
  useEffect(() => {
    if (!enabled || !loaded || started.current) return;
    started.current = true;
    void sync();
  }, [enabled, loaded, sync]);

  useEffect(() => {
    if (!enabled) return;
    const goOffline = () => setOnline(false);
    const goOnline = () => void sync();
    window.addEventListener('offline', goOffline);
    window.addEventListener('online', goOnline);
    const t = setInterval(() => void sync(), online ? 5 * 60_000 : 30_000);
    return () => {
      window.removeEventListener('offline', goOffline);
      window.removeEventListener('online', goOnline);
      clearInterval(t);
    };
  }, [enabled, online, sync]);

  const setSession = useCallback(
    (s: TillSession | null) => {
      if (!key || !offlineSupported()) return;
      void recordContact(key, { session: s })
        .then(() => loadTill(key))
        .then(setState)
        .catch(() => undefined);
    },
    [key],
  );

  const reportNetworkError = useCallback(() => setOnline(false), []);

  const markContact = useCallback(() => {
    setOnline(true);
    if (key && offlineSupported()) void recordContact(key).catch(() => undefined);
  }, [key]);

  const left = state ? numbersLeft(state.blocks, state.lastUsed) : 0;
  let offlineBlocker: string | null = null;
  if (!offlineSupported()) offlineBlocker = 'This browser cannot keep sales offline. Use Chrome or Edge.';
  else if (!pack || !state)
    offlineBlocker = 'This till has not downloaded its price list yet. Connect it once to sell offline.';
  else if (!state.session)
    offlineBlocker =
      'No cash session was open when this till last reached the server, and sessions cannot be opened offline.';
  else if (!withinOfflineLimit(state))
    offlineBlocker = `This till has not reached the server for more than ${OFFLINE_MAX_HOURS} hours. Connect it to keep selling.`;
  else if (left === 0) offlineBlocker = 'This till has used all its invoice numbers. Connect it to get more.';

  return {
    loaded,
    key,
    online,
    pack,
    state,
    queue,
    syncing,
    numbersLeft: left,
    offlineBlocker,
    notice,
    error,
    sync,
    reload,
    reportNetworkError,
    markContact,
    setSession,
    discard: async (id) => {
      await discardQueued(id);
      await reload();
    },
    retry: async (id) => {
      await retryQueued(id);
      await reload();
      await sync();
    },
  };
}

/** Connection, waiting sales, invoice numbers left, and sales the server refused. */
export function TillStatus({ till, currency }: { till: OfflineTill; currency: string }) {
  const pending = till.queue.filter((q) => q.status === 'pending');
  const rejected = till.queue.filter((q) => q.status === 'rejected');
  const money = (v: number) => formatMoney(v, currency);
  const limitAt =
    till.state?.lastContactAt &&
    new Date(Date.parse(till.state.lastContactAt) + OFFLINE_MAX_HOURS * 3_600_000).toISOString();

  return (
    <div className="space-y-2">
      <div
        className={`flex flex-wrap items-center gap-x-4 gap-y-2 rounded-lg border px-4 py-2 text-sm ${
          till.online ? 'border-line bg-surface' : 'border-warn/30 bg-warn-soft'
        }`}
        role="status"
      >
        {till.online ? (
          <span className="flex items-center gap-1.5 font-medium text-success">
            <Wifi className="size-4" aria-hidden /> Online
          </span>
        ) : (
          <span className="flex items-center gap-1.5 font-medium text-warn">
            <CloudOff className="size-4" aria-hidden /> Offline: sales are kept on this till
          </span>
        )}
        <span className="text-ink-muted">
          {pending.length === 0
            ? 'Nothing waiting to send'
            : `${pending.length} sale${pending.length === 1 ? '' : 's'} waiting to send`}
        </span>
        <span className={till.numbersLeft < LOW_NUMBERS ? 'font-medium text-warn' : 'text-ink-muted'}>
          {till.numbersLeft} invoice number{till.numbersLeft === 1 ? '' : 's'} left on this till
        </span>
        {!till.online && limitAt && !till.offlineBlocker && (
          <span className="text-ink-muted">Can sell offline until {formatDateTime(limitAt)}</span>
        )}
        {till.state?.lastContactAt && (
          <span className="text-xs text-ink-faint">
            Last reached the server {formatDateTime(till.state.lastContactAt)}
          </span>
        )}
        <Button
          variant="secondary"
          className="ml-auto px-2.5 py-1"
          busy={till.syncing}
          onClick={() => void till.sync()}
        >
          <RefreshCw className="size-4" aria-hidden /> {pending.length > 0 ? 'Send now' : 'Check connection'}
        </Button>
      </div>
      {!till.online && till.offlineBlocker && <Alert>{till.offlineBlocker}</Alert>}
      {till.error && <Alert>{till.error}</Alert>}
      {till.notice && <Alert kind="success">{till.notice}</Alert>}
      {rejected.length > 0 && (
        <div className="rounded-lg border border-danger/20 bg-danger-soft p-3 text-sm">
          <p className="mb-2 font-medium text-danger">
            The server refused {rejected.length === 1 ? 'a sale' : `${rejected.length} sales`} made on this
            till
          </p>
          <ul className="divide-y divide-danger/10">
            {rejected.map((q) => (
              <li key={q.clientUuid} className="flex flex-wrap items-center gap-3 py-2">
                <span className="font-mono">{formatDocNo(q.sale.invoiceNo)}</span>
                <span className="tabular-nums">{money(q.sale.total)}</span>
                <span className="text-xs text-ink-muted">{formatDateTime(q.sale.soldAt)}</span>
                <span className="min-w-60 flex-1 text-danger">{q.error?.message ?? 'Refused.'}</span>
                <Button
                  variant="secondary"
                  className="px-2.5 py-1"
                  onClick={() => void till.retry(q.clientUuid)}
                >
                  Try again
                </Button>
                <Button
                  variant="danger"
                  className="px-2.5 py-1"
                  onClick={() => {
                    if (
                      confirm(
                        `Discard sale ${formatDocNo(q.sale.invoiceNo)}? It will not be recorded. A manager must cancel invoice number ${q.sale.invoiceNo} under POS → Terminal setup, or the next Z reading waits for it.`,
                      )
                    )
                      void till.discard(q.clientUuid);
                  }}
                >
                  Discard
                </Button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

/** A plain marker for screens that show an offline sale. */
export function OfflineBadge() {
  return <Badge tone="warn">Recorded offline</Badge>;
}
