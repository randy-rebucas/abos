import {
  type InvoiceBlocks,
  OFFLINE_MAX_HOURS,
  type OfflinePack,
  offlinePack,
  type offlineSale,
  type Receipt,
  type SyncResult,
} from '@abos/contracts';
import type { z } from 'zod';
import { api, ApiError } from './api';

/**
 * The offline till's storage (ADR-023), in IndexedDB so it survives reloads and restarts:
 *   packs  the last offline pack per tenant and terminal (prices, promotions, settings)
 *   tills  per tenant and terminal: invoice blocks, the highest number this device has used, the
 *          cash session open when it last reached the server, and when that was
 *   queue  sales made offline (and online sales whose answer was lost), until the server has them
 * Nothing here is trusted by the server: it recomputes and checks every synced sale.
 */

export type OfflineSaleBody = z.input<typeof offlineSale>;

export interface TillSession {
  id: string;
  number: string;
  openedAt: string;
}

export interface TillState {
  key: string;
  blocks: InvoiceBlocks | null;
  /** The highest invoice number this device has given a sale. Never goes down except to undo a claim. */
  lastUsed: number;
  lastContactAt: string | null;
  session: TillSession | null;
}

export interface QueuedSale {
  clientUuid: string;
  key: string;
  sale: OfflineSaleBody;
  receipt: Receipt | null;
  queuedAt: string;
  status: 'pending' | 'rejected';
  error: { code: string; message: string } | null;
}

interface StoredPack {
  key: string;
  pack: OfflinePack;
  savedAt: string;
}

const DB_NAME = 'abos-pos';
const DB_VERSION = 1;

export const tillKey = (tenantId: string, terminalId: string) => `${tenantId}:${terminalId}`;

export function offlineSupported(): boolean {
  return typeof indexedDB !== 'undefined';
}

let dbPromise: Promise<IDBDatabase> | null = null;

function db(): Promise<IDBDatabase> {
  dbPromise ??= new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const d = req.result;
      if (!d.objectStoreNames.contains('packs')) d.createObjectStore('packs', { keyPath: 'key' });
      if (!d.objectStoreNames.contains('tills')) d.createObjectStore('tills', { keyPath: 'key' });
      if (!d.objectStoreNames.contains('queue')) {
        const q = d.createObjectStore('queue', { keyPath: 'clientUuid' });
        q.createIndex('key', 'key');
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('This browser could not open its offline storage.'));
  }).catch((e: unknown) => {
    dbPromise = null;
    throw e;
  });
  return dbPromise;
}

function done<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('Offline storage failed.'));
  });
}

function committed(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('Offline storage failed.'));
    tx.onabort = () => reject(tx.error ?? new Error('Offline storage was interrupted.'));
  });
}

const emptyTill = (key: string): TillState => ({
  key,
  blocks: null,
  lastUsed: 0,
  lastContactAt: null,
  session: null,
});

// Packs and till state --------------------------------------------------------------------------

/**
 * The stored pack, or null when there is none or it no longer matches the pack schema (one saved
 * by an older build): the till then has no pack until the next sync downloads a fresh one.
 */
export async function loadPack(key: string): Promise<StoredPack | null> {
  const d = await db();
  const stored = (await done(d.transaction('packs').objectStore('packs').get(key))) as StoredPack | undefined;
  if (!stored) return null;
  const parsed = offlinePack.safeParse(stored.pack);
  return parsed.success ? { ...stored, pack: parsed.data } : null;
}

export async function loadTill(key: string): Promise<TillState> {
  const d = await db();
  return (
    ((await done(d.transaction('tills').objectStore('tills').get(key))) as TillState | undefined) ??
    emptyTill(key)
  );
}

/** Changes the till state in one transaction (read, change, write). */
async function updateTill<R>(
  key: string,
  change: (t: TillState) => { next: TillState; result: R },
): Promise<R> {
  const d = await db();
  const tx = d.transaction('tills', 'readwrite');
  const store = tx.objectStore('tills');
  const cur = ((await done(store.get(key))) as TillState | undefined) ?? emptyTill(key);
  const { next, result } = change(cur);
  store.put(next);
  await committed(tx);
  return result;
}

/** Saves a fresh pack and what it says about the blocks; the server was reached just now. */
export async function savePack(key: string, pack: OfflinePack): Promise<void> {
  const d = await db();
  const tx = d.transaction('packs', 'readwrite');
  tx.objectStore('packs').put({ key, pack, savedAt: new Date().toISOString() } satisfies StoredPack);
  await committed(tx);
  await recordContact(key, { blocks: pack.blocks });
}

/** The server answered: remember when, and anything it said about the blocks or the session. */
export function recordContact(
  key: string,
  patch: { blocks?: InvoiceBlocks; session?: TillSession | null } = {},
): Promise<void> {
  return updateTill(key, (t) => ({
    next: {
      ...t,
      blocks: patch.blocks ?? t.blocks,
      session: patch.session === undefined ? t.session : patch.session,
      lastContactAt: new Date().toISOString(),
    },
    result: undefined,
  }));
}

// Invoice numbers -------------------------------------------------------------------------------

/**
 * The lowest number in the blocks above both the server's highest used number and this device's
 * own highest; null when the blocks are used up.
 */
export function nextNumber(blocks: InvoiceBlocks | null, lastUsed: number): number | null {
  if (!blocks) return null;
  const floor = Math.max(blocks.highestUsed, lastUsed);
  const sorted = [...blocks.blocks].sort((a, b) => a.startNo - b.startNo);
  for (const b of sorted) if (b.endNo > floor) return Math.max(b.startNo, floor + 1);
  return null;
}

/** How many numbers are left in the blocks after `nextNumber`'s floor. */
export function numbersLeft(blocks: InvoiceBlocks | null, lastUsed: number): number {
  if (!blocks) return 0;
  const floor = Math.max(blocks.highestUsed, lastUsed);
  return blocks.blocks.reduce((a, b) => a + Math.max(0, b.endNo - Math.max(b.startNo - 1, floor)), 0);
}

/**
 * Takes the next invoice number for a sale and records it as used on this device before the sale
 * is sent, so the number is never given twice, even after a reload. Null when none is left.
 */
export function claimNumber(key: string): Promise<{ invoiceNo: number; previous: number } | null> {
  return updateTill(key, (t) => {
    const n = nextNumber(t.blocks, t.lastUsed);
    if (n === null) return { next: t, result: null };
    return { next: { ...t, lastUsed: n }, result: { invoiceNo: n, previous: t.lastUsed } };
  });
}

/**
 * Gives a number back after the server refused the sale (it was not recorded), if no later number
 * has been taken since.
 */
export function releaseNumber(key: string, claim: { invoiceNo: number; previous: number }): Promise<void> {
  return updateTill(key, (t) => ({
    next: t.lastUsed === claim.invoiceNo ? { ...t, lastUsed: claim.previous } : t,
    result: undefined,
  }));
}

/** Whether the till reached the server recently enough to sell offline. */
export function withinOfflineLimit(t: TillState, now = Date.now()): boolean {
  if (!t.lastContactAt) return false;
  return now - Date.parse(t.lastContactAt) <= OFFLINE_MAX_HOURS * 3_600_000;
}

// Queue -----------------------------------------------------------------------------------------

export async function enqueue(q: QueuedSale): Promise<void> {
  const d = await db();
  const tx = d.transaction('queue', 'readwrite');
  tx.objectStore('queue').put(q);
  await committed(tx);
}

/** The queue of one till, oldest invoice number first. */
export async function listQueue(key: string): Promise<QueuedSale[]> {
  const d = await db();
  const all = (await done(
    d.transaction('queue').objectStore('queue').index('key').getAll(key),
  )) as QueuedSale[];
  return all.sort((a, b) => a.sale.invoiceNo - b.sale.invoiceNo);
}

async function removeQueued(ids: string[]): Promise<void> {
  if (ids.length === 0) return;
  const d = await db();
  const tx = d.transaction('queue', 'readwrite');
  const store = tx.objectStore('queue');
  for (const id of ids) store.delete(id);
  await committed(tx);
}

/** Drops a refused sale from this device. Its invoice number stays issued: a manager must cancel it. */
export function discardQueued(clientUuid: string): Promise<void> {
  return removeQueued([clientUuid]);
}

/** Puts a refused sale back in line to be sent again. */
export async function retryQueued(clientUuid: string): Promise<void> {
  const d = await db();
  const tx = d.transaction('queue', 'readwrite');
  const store = tx.objectStore('queue');
  const q = (await done(store.get(clientUuid))) as QueuedSale | undefined;
  if (q) store.put({ ...q, status: 'pending', error: null } satisfies QueuedSale);
  await committed(tx);
}

async function markRejected(byId: Map<string, { code: string; message: string }>): Promise<void> {
  if (byId.size === 0) return;
  const d = await db();
  const tx = d.transaction('queue', 'readwrite');
  const store = tx.objectStore('queue');
  for (const [id, error] of byId) {
    const q = (await done(store.get(id))) as QueuedSale | undefined;
    if (q) store.put({ ...q, status: 'rejected', error } satisfies QueuedSale);
  }
  await committed(tx);
}

// Sync ------------------------------------------------------------------------------------------

export interface SyncOutcome {
  sent: number;
  created: number;
  duplicates: number;
  rejected: number;
  /** Exceptions opened for the branch manager. */
  exceptions: number;
}

const BATCH = 50;
const running = new Map<string, Promise<SyncOutcome>>();

/**
 * Sends the till's pending sales (50 at a time, each request with a new Idempotency-Key), removes
 * the ones the server has, and marks the refused ones. Then tops up the invoice blocks and refreshes
 * the pack. One sync per till at a time; a network failure leaves the queue as it was.
 */
export function syncTill(tenantId: string, terminalId: string): Promise<SyncOutcome> {
  const key = tillKey(tenantId, terminalId);
  const cur = running.get(key);
  if (cur) return cur;
  const p = (async () => {
    const out: SyncOutcome = { sent: 0, created: 0, duplicates: 0, rejected: 0, exceptions: 0 };
    for (let round = 0; round < 20; round++) {
      const pending = (await listQueue(key)).filter((q) => q.status === 'pending').slice(0, BATCH);
      if (pending.length === 0) break;
      const res = await api<{ results: SyncResult[] }>('/pos/offline-sales', {
        method: 'POST',
        idempotencyKey: crypto.randomUUID(),
        body: { sales: pending.map((q) => q.sale) },
      });
      out.sent += pending.length;
      const remove: string[] = [];
      const rejected = new Map<string, { code: string; message: string }>();
      for (const r of res.results) {
        out.exceptions += r.exceptions;
        if (r.status === 'created' || r.status === 'duplicate') {
          remove.push(r.clientUuid);
          if (r.status === 'created') out.created++;
          else out.duplicates++;
        } else {
          rejected.set(
            r.clientUuid,
            r.error ?? { code: 'internal_error', message: 'The server refused this sale.' },
          );
          out.rejected++;
        }
      }
      await removeQueued(remove);
      await markRejected(rejected);
      if (res.results.length === 0) break;
    }
    await refreshTill(tenantId, terminalId);
    return out;
  })().finally(() => running.delete(key));
  running.set(key, p);
  return p;
}

/** Tops up the invoice blocks and downloads a fresh pack. */
export async function refreshTill(tenantId: string, terminalId: string): Promise<OfflinePack> {
  const key = tillKey(tenantId, terminalId);
  const blocks = await api<InvoiceBlocks>(`/pos/terminals/${terminalId}/invoice-blocks`, { method: 'POST' });
  await recordContact(key, { blocks });
  const pack = await api<OfflinePack>(`/pos/terminals/${terminalId}/offline-pack`);
  await savePack(key, pack);
  return pack;
}

/** Whether an error means the server was not reached (as opposed to an answer refusing the request). */
export function isOfflineError(e: unknown): boolean {
  return e instanceof ApiError && (e.code === 'network_error' || (e.status >= 502 && e.status <= 504));
}
