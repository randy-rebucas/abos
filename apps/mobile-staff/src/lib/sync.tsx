import type { SyncWorkResult, TechnicianPack, WorkRecord } from '@abos/contracts';
import { TECHNICIAN_PACK_DAYS } from '@abos/contracts';
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { AppState } from 'react-native';
import { api } from './api';
import { useAuth } from './auth';
import { ApiError, errorText } from './client';
import * as box from './outbox';
import {
  clearPacks,
  clearPhotos,
  keepPhoto,
  OUTBOX_FILE,
  packFile,
  photoExists,
  readJson,
  readText,
  removePhoto,
  writeJson,
} from './storage';
import { parsePack, photoType, uuid } from './work';

interface SyncState {
  pack: TechnicianPack | null;
  /** The whole outbox (every user and shop on this device); screens filter with `owner`. */
  outbox: box.Outbox;
  owner: { userId: string; tenantId: string } | null;
  syncing: boolean;
  loadingPack: boolean;
  /** Why the last download or sync attempt did not reach the server, if it did not. */
  lastError: string | null;
  lastSyncAt: string | null;
  refreshPack(): Promise<void>;
  syncNow(): Promise<void>;
  addRecord(record: WorkRecord): void;
  /** Keeps a copy of a picked photo and queues it; returns an error text when it cannot. */
  addPhoto(input: {
    jobId: string;
    kind: 'before' | 'after' | 'other';
    uri: string;
    mimeType?: string | null;
  }): string | null;
  replaceRecord(record: WorkRecord): void;
  retryItem(clientUuid: string): void;
  dropItem(clientUuid: string): void;
  /** Items of this person the server has not taken, read from the saved outbox now. */
  unsentCount(userId: string): number;
  /** Sign out: forget this person's packs, photos and outbox items. */
  clearForSignOut(): void;
}

const SyncContext = createContext<SyncState | null>(null);

const RETRY_MS = 30_000;

/**
 * The offline pack and the outbox (Milestone 11a, ADR-038). Every change to the outbox is written
 * to the device before anything is sent. Sending: photos first (so a completed job's report has
 * them), then records in batches of SYNC_BATCH_MAX, oldest first. It runs when work is added,
 * when the app comes to the front, every 30 seconds while something is waiting, and on request.
 */
export function SyncProvider({ children }: { children: ReactNode }) {
  const { profile, status, online, retry: retryAuth } = useAuth();
  const owner = useMemo(
    () =>
      status === 'signed_in' && profile?.userId && profile.tenantId
        ? { userId: profile.userId, tenantId: profile.tenantId }
        : null,
    [status, profile?.userId, profile?.tenantId],
  );

  const [outbox, setOutbox] = useState<box.Outbox>(() => box.prune(box.parseOutbox(readText(OUTBOX_FILE))));
  const current = useRef(outbox);
  const [pack, setPack] = useState<TechnicianPack | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [loadingPack, setLoadingPack] = useState(false);
  const [lastError, setLastError] = useState<string | null>(null);
  const [lastSyncAt, setLastSyncAt] = useState<string | null>(null);
  const running = useRef(false);

  /** Saves first, then shows: a crash after this line loses nothing. */
  const commit = useCallback((next: box.Outbox) => {
    current.current = next;
    writeJson(OUTBOX_FILE, next);
    setOutbox(next);
  }, []);

  // The saved pack of the chosen shop.
  useEffect(() => {
    setPack(owner ? parsePack(readJson(packFile(owner.userId, owner.tenantId))) : null);
  }, [owner]);

  const refreshPack = useCallback(async () => {
    if (!owner) return;
    setLoadingPack(true);
    try {
      const p = await api<TechnicianPack>('/technician/jobs', { query: { days: TECHNICIAN_PACK_DAYS } });
      writeJson(packFile(owner.userId, owner.tenantId), p);
      setPack(p);
      setLastError(null);
      if (!online) void retryAuth();
    } catch (e) {
      setLastError(errorText(e));
    } finally {
      setLoadingPack(false);
    }
  }, [owner, online, retryAuth]);

  const syncNow = useCallback(async () => {
    if (!owner || running.current) return;
    running.current = true;
    setSyncing(true);
    let sentRecords = false;
    let reached = false;
    try {
      // Photos.
      for (const p of box.pendingPhotos(current.current, owner)) {
        if (!photoExists(p.fileUri)) {
          commit(
            box.markRejected(current.current, p.clientUuid, {
              code: 'photo_missing',
              message: 'The photo file is no longer on this device. Drop it and take it again.',
            }),
          );
          continue;
        }
        try {
          const data = await (await fetch(p.fileUri)).blob();
          await api(`/service-jobs/${p.jobId}/photos`, {
            method: 'POST',
            query: { clientUuid: p.clientUuid, kind: p.kind, caption: p.caption ?? undefined },
            file: { data, contentType: p.contentType },
          });
          reached = true;
          commit(box.markDone(current.current, p.clientUuid));
          removePhoto(p.fileUri);
        } catch (e) {
          const err = asError(e);
          if (box.isTransient(err.code)) {
            commit(box.markFailed(current.current, [p.clientUuid], err));
            throw e;
          }
          reached = true;
          commit(box.markRejected(current.current, p.clientUuid, err));
        }
      }

      // Records, in batches.
      for (;;) {
        const batch = box.nextRecordBatch(current.current, owner);
        if (batch.length === 0) break;
        const answered = await sendBatch(batch, (results) => {
          commit(box.applySyncResults(current.current, results));
        });
        reached = true;
        sentRecords = true;
        if (!answered) {
          // The whole request was refused: send one at a time so one bad record holds up nothing else.
          for (const item of batch) {
            await sendBatch(
              [item],
              (results) => commit(box.applySyncResults(current.current, results)),
              (err) => commit(box.markRejected(current.current, item.clientUuid, err)),
            );
          }
        }
      }
      setLastError(null);
      setLastSyncAt(new Date().toISOString());
      commit(box.prune(current.current));
    } catch (e) {
      setLastError(errorText(e));
    } finally {
      running.current = false;
      setSyncing(false);
    }
    if (reached && !online) void retryAuth();
    // The server changed jobs (started, completed): download them again.
    if (sentRecords) await refreshPack();

    /**
     * Sends records; true when the server answered for them. A transient failure marks them and
     * throws (stop for now); any other refusal of the whole request returns false, or goes to
     * `onRefused` when given.
     */
    async function sendBatch(
      items: box.RecordItem[],
      onResults: (r: SyncWorkResult['results']) => void,
      onRefused?: (err: { code: string; message: string }) => void,
    ): Promise<boolean> {
      try {
        const res = await api<SyncWorkResult>('/technician/sync', {
          method: 'POST',
          body: { records: items.map((i) => i.record) },
        });
        onResults(res.results);
        // Anything the server did not answer for stays pending; count the attempt.
        const answeredIds = new Set(res.results.map((r) => r.clientUuid));
        const missing = items.filter((i) => !answeredIds.has(i.clientUuid)).map((i) => i.clientUuid);
        if (missing.length > 0) {
          commit(
            box.markFailed(current.current, missing, {
              code: 'not_answered',
              message: 'The server did not answer for this record; it will be sent again.',
            }),
          );
          throw new Error('The server did not answer for every record.');
        }
        return true;
      } catch (e) {
        if (!(e instanceof ApiError)) throw e;
        const err = asError(e);
        if (box.isTransient(err.code)) {
          commit(
            box.markFailed(
              current.current,
              items.map((i) => i.clientUuid),
              err,
            ),
          );
          throw e;
        }
        if (onRefused) {
          onRefused(err);
          return true;
        }
        return false;
      }
    }
  }, [owner, commit, refreshPack, online, retryAuth]);

  // Send when the app comes to the front, and every 30 seconds while something waits.
  const pending = owner ? box.counts(outbox, owner).pending : 0;
  useEffect(() => {
    const sub = AppState.addEventListener('change', (s) => {
      if (s === 'active') {
        void syncNow();
        void refreshPack();
      }
    });
    return () => sub.remove();
  }, [syncNow, refreshPack]);
  useEffect(() => {
    if (pending === 0) return;
    const t = setInterval(() => void syncNow(), RETRY_MS);
    return () => clearInterval(t);
  }, [pending, syncNow]);
  // On sign-in or shop change: send what waits, then download the pack.
  useEffect(() => {
    if (!owner) return;
    void (async () => {
      await syncNow();
      await refreshPack();
    })();
  }, [owner]);

  const value = useMemo<SyncState>(
    () => ({
      pack,
      outbox,
      owner,
      syncing,
      loadingPack,
      lastError,
      lastSyncAt,
      refreshPack,
      syncNow,
      addRecord(record) {
        if (!owner) return;
        commit(box.addRecord(current.current, owner, record));
        void syncNow();
      },
      addPhoto({ jobId, kind, uri, mimeType }) {
        if (!owner) return 'Choose a shop first.';
        const type = photoType(mimeType, uri);
        if (!type) return 'Use a JPEG, PNG or WebP photo.';
        const clientUuid = uuid();
        let fileUri: string;
        try {
          fileUri = keepPhoto(uri, clientUuid, type.ext);
        } catch (e) {
          return `The photo could not be saved on this device: ${errorText(e)}`;
        }
        commit(
          box.addPhoto(current.current, owner, {
            clientUuid,
            jobId,
            kind,
            caption: null,
            fileUri,
            contentType: type.contentType,
          }),
        );
        void syncNow();
        return null;
      },
      replaceRecord(record) {
        commit(box.replaceRecord(current.current, record));
        void syncNow();
      },
      retryItem(clientUuid) {
        commit(box.retry(current.current, clientUuid));
        void syncNow();
      },
      dropItem(clientUuid) {
        const item = current.current.find((i) => i.clientUuid === clientUuid);
        commit(box.drop(current.current, clientUuid));
        if (item?.type === 'photo') removePhoto(item.fileUri);
      },
      unsentCount(userId) {
        return box.unsent(current.current).filter((i) => i.userId === userId).length;
      },
      clearForSignOut() {
        const userId = profile?.userId;
        if (userId) {
          for (const i of current.current)
            if (i.userId === userId && i.type === 'photo') removePhoto(i.fileUri);
          commit(current.current.filter((i) => i.userId !== userId));
        }
        if (!current.current.some((i) => i.type === 'photo' && i.status === 'pending')) clearPhotos();
        clearPacks();
        setPack(null);
      },
    }),
    [
      pack,
      outbox,
      owner,
      syncing,
      loadingPack,
      lastError,
      lastSyncAt,
      refreshPack,
      syncNow,
      commit,
      profile?.userId,
    ],
  );

  return <SyncContext.Provider value={value}>{children}</SyncContext.Provider>;
}

function asError(e: unknown): { code: string; message: string } {
  if (e instanceof ApiError) return { code: e.code, message: e.message };
  return { code: 'network_error', message: errorText(e) };
}

export function useSync(): SyncState {
  const v = useContext(SyncContext);
  if (!v) throw new Error('useSync outside SyncProvider');
  return v;
}
