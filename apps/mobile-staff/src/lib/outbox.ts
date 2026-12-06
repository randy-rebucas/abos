import { SYNC_BATCH_MAX, type SyncWorkResult, type WorkRecord } from '@abos/contracts';

/**
 * The staff app's outbox (Milestone 11a, ADR-038): every work record and photo is kept on the device
 * with its client UUID until the server has answered for it, so nothing recorded offline is lost.
 * Pure functions over a plain array, saved as JSON by the app and tested without a device.
 *
 * - pending: waiting to be sent (also after a failed attempt: the network, or a server error that
 *   concerns the whole request).
 * - done: the server applied it (or already had it).
 * - conflict: the server kept it for the office (the job changed while the technician was offline).
 * - rejected: the server refused this one item; it stays until the person fixes it or drops it.
 */
export type ItemStatus = 'pending' | 'done' | 'conflict' | 'rejected';

interface Base {
  clientUuid: string;
  jobId: string;
  /** Who recorded it and for which shop: only their own items are sent, with that shop's header. */
  userId: string;
  tenantId: string;
  createdAt: string;
  status: ItemStatus;
  attempts: number;
  /** The last failed attempt's message (pending), or the server's refusal (rejected). */
  error: { code: string; message: string } | null;
  /** Sync issues the server opened (conflicts, materials stock could not cover). */
  issues: { id: string; kind: string }[];
  answeredAt: string | null;
}

export interface RecordItem extends Base {
  type: 'record';
  record: WorkRecord;
}

export interface PhotoItem extends Base {
  type: 'photo';
  kind: 'before' | 'after' | 'other';
  caption: string | null;
  /** A copy of the photo in the app's own documents folder. */
  fileUri: string;
  contentType: string;
}

export type OutboxItem = RecordItem | PhotoItem;
export type Outbox = OutboxItem[];

type Owner = { userId: string; tenantId: string };

function base(owner: Owner, clientUuid: string, jobId: string, now: Date): Base {
  return {
    clientUuid,
    jobId,
    userId: owner.userId,
    tenantId: owner.tenantId,
    createdAt: now.toISOString(),
    status: 'pending',
    attempts: 0,
    error: null,
    issues: [],
    answeredAt: null,
  };
}

export function addRecord(box: Outbox, owner: Owner, record: WorkRecord, now = new Date()): Outbox {
  if (box.some((i) => i.clientUuid === record.clientUuid)) return box;
  return [...box, { ...base(owner, record.clientUuid, record.jobId, now), type: 'record', record }];
}

export function addPhoto(
  box: Outbox,
  owner: Owner,
  photo: Pick<PhotoItem, 'clientUuid' | 'jobId' | 'kind' | 'caption' | 'fileUri' | 'contentType'>,
  now = new Date(),
): Outbox {
  if (box.some((i) => i.clientUuid === photo.clientUuid)) return box;
  return [
    ...box,
    {
      ...base(owner, photo.clientUuid, photo.jobId, now),
      type: 'photo',
      kind: photo.kind,
      caption: photo.caption,
      fileUri: photo.fileUri,
      contentType: photo.contentType,
    },
  ];
}

const mine = (i: OutboxItem, o: Owner) => i.userId === o.userId && i.tenantId === o.tenantId;

/** Photos waiting to upload, oldest first (sent before records, so a completed job's report has them). */
export function pendingPhotos(box: Outbox, owner: Owner): PhotoItem[] {
  return box.filter((i): i is PhotoItem => i.type === 'photo' && i.status === 'pending' && mine(i, owner));
}

/** The next batch of records, oldest first: a job's start goes before its completion. */
export function nextRecordBatch(box: Outbox, owner: Owner, max = SYNC_BATCH_MAX): RecordItem[] {
  return box
    .filter((i): i is RecordItem => i.type === 'record' && i.status === 'pending' && mine(i, owner))
    .slice(0, max);
}

/** Applies the server's answer for each record of a batch. Records it did not answer stay pending. */
export function applySyncResults(box: Outbox, results: SyncWorkResult['results'], now = new Date()): Outbox {
  const byId = new Map(results.map((r) => [r.clientUuid, r]));
  return box.map((i) => {
    const r = i.type === 'record' ? byId.get(i.clientUuid) : undefined;
    if (!r) return i;
    const status: ItemStatus =
      r.status === 'applied' || r.status === 'duplicate'
        ? 'done'
        : r.status === 'conflict'
          ? 'conflict'
          : 'rejected';
    return {
      ...i,
      status,
      attempts: i.attempts + 1,
      issues: r.issues,
      error: r.error,
      answeredAt: now.toISOString(),
    };
  });
}

/** A photo the server stored (or already had). */
export function markDone(box: Outbox, clientUuid: string, now = new Date()): Outbox {
  return box.map((i) =>
    i.clientUuid === clientUuid
      ? {
          ...i,
          status: 'done' as const,
          attempts: i.attempts + 1,
          error: null,
          answeredAt: now.toISOString(),
        }
      : i,
  );
}

/** The server refused this one item: it waits for the person. */
export function markRejected(
  box: Outbox,
  clientUuid: string,
  error: { code: string; message: string },
  now = new Date(),
): Outbox {
  return box.map((i) =>
    i.clientUuid === clientUuid
      ? { ...i, status: 'rejected' as const, attempts: i.attempts + 1, error, answeredAt: now.toISOString() }
      : i,
  );
}

/** The attempt failed before the server answered for the item: keep it pending and say why. */
export function markFailed(
  box: Outbox,
  clientUuids: readonly string[],
  error: { code: string; message: string },
): Outbox {
  const ids = new Set(clientUuids);
  return box.map((i) => (ids.has(i.clientUuid) ? { ...i, attempts: i.attempts + 1, error } : i));
}

/** Errors that concern the request, not the item: the item is sent again later. */
const TRANSIENT = new Set([
  'network_error',
  'internal_error',
  'rate_limited',
  'unauthenticated',
  'session_expired',
  'tenant_required',
  'tenant_not_member',
  'tenant_suspended',
  'subscription_inactive',
  'feature_not_in_plan',
  'provider_not_configured',
  'idempotency_in_progress',
]);
export const isTransient = (code: string) => TRANSIENT.has(code);

/** A rejected record, corrected by the person, goes back in the queue under the same client UUID. */
export function replaceRecord(box: Outbox, record: WorkRecord): Outbox {
  return box.map((i) =>
    i.type === 'record' && i.clientUuid === record.clientUuid
      ? { ...i, record, status: 'pending' as const, error: null, issues: [], answeredAt: null }
      : i,
  );
}

/** Sends a rejected item again as it is (for example after the office fixed the job). */
export function retry(box: Outbox, clientUuid: string): Outbox {
  return box.map((i) =>
    i.clientUuid === clientUuid && i.status === 'rejected'
      ? { ...i, status: 'pending' as const, error: null, answeredAt: null }
      : i,
  );
}

/** Drops an item the person chose to give up (only one the server has not taken). */
export function drop(box: Outbox, clientUuid: string): Outbox {
  return box.filter(
    (i) => !(i.clientUuid === clientUuid && (i.status === 'rejected' || i.status === 'pending')),
  );
}

/** Items the server has not taken yet: losing them loses work. */
export function unsent(box: Outbox, owner?: Owner): OutboxItem[] {
  return box.filter((i) => (i.status === 'pending' || i.status === 'rejected') && (!owner || mine(i, owner)));
}

/** Answered items are kept a week for the person to see, then forgotten. */
export function prune(box: Outbox, now = new Date(), keepDays = 7): Outbox {
  const cutoff = now.getTime() - keepDays * 86_400_000;
  return box.filter(
    (i) =>
      i.status === 'pending' ||
      i.status === 'rejected' ||
      !i.answeredAt ||
      Date.parse(i.answeredAt) >= cutoff,
  );
}

/** What the device knows about a job beyond the downloaded pack. */
export interface LocalJobState {
  started: boolean;
  completed: boolean;
  /** Completed on the device, not yet taken by the server. */
  waiting: boolean;
  conflict: boolean;
  rejected: boolean;
  photos: number;
  startedAt: string | null;
}

export function localJobState(box: Outbox, owner: Owner, jobId: string): LocalJobState {
  const items = box.filter((i) => i.jobId === jobId && mine(i, owner));
  const records = items.filter((i): i is RecordItem => i.type === 'record' && i.status !== 'rejected');
  const completion = records.find((r) => r.record.complete);
  const start = records.find((r) => !r.record.complete);
  return {
    started: records.length > 0,
    completed: Boolean(completion),
    waiting: Boolean(completion && completion.status === 'pending'),
    conflict: items.some((i) => i.status === 'conflict'),
    rejected: items.some((i) => i.status === 'rejected'),
    photos: items.filter((i) => i.type === 'photo').length,
    startedAt: start?.record.startedAt ?? completion?.record.startedAt ?? null,
  };
}

/** Counts for the sync tab's badge. */
export function counts(box: Outbox, owner: Owner) {
  const m = box.filter((i) => mine(i, owner));
  return {
    pending: m.filter((i) => i.status === 'pending').length,
    rejected: m.filter((i) => i.status === 'rejected').length,
    conflict: m.filter((i) => i.status === 'conflict').length,
  };
}

/** Reads a saved outbox, ignoring anything that is not one (a damaged file must not crash the app). */
export function parseOutbox(text: string | null): Outbox {
  if (!text) return [];
  try {
    const v = JSON.parse(text) as unknown;
    return Array.isArray(v)
      ? (v.filter(
          (i) =>
            i &&
            typeof i === 'object' &&
            typeof (i as OutboxItem).clientUuid === 'string' &&
            ((i as OutboxItem).type === 'record' || (i as OutboxItem).type === 'photo'),
        ) as Outbox)
      : [];
  } catch {
    return [];
  }
}
