import {
  evaluateReading,
  MAINTENANCE_TASKS,
  type ReadingEvaluation,
  SERVICE_KINDS,
  type TechnicianJob,
  type TechnicianPack,
  type TestMethod,
  validParameterValue,
  WATER_PARAMETERS,
  type WaterParameter,
  type WorkRecord,
  workRecord,
} from '@abos/contracts';

/**
 * Pure helpers for recording work offline (Milestone 11a, ADR-038): client UUIDs, the reading
 * check, the completion record (validated with the same schema the server uses), stock search and
 * grouping jobs by day in the shop's time zone. Tested without a device.
 */

/** A random (version 4) UUID. Each record, material line and photo gets its own. */
export function uuid(): string {
  const b = new Uint8Array(16);
  const c = (globalThis as { crypto?: { getRandomValues?: (a: Uint8Array) => Uint8Array } }).crypto;
  if (c?.getRandomValues) c.getRandomValues(b);
  else for (let i = 0; i < 16; i++) b[i] = Math.floor(Math.random() * 256);
  b[6] = (b[6]! & 0x0f) | 0x40;
  b[8] = (b[8]! & 0x3f) | 0x80;
  const h = Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

/** Reads a typed number ("7,2" as well as "7.2"); null when it is not one. */
export function parseNumber(text: string): number | null {
  const t = text.trim().replace(',', '.');
  if (!/^-?\d+(\.\d+)?$|^-?\.\d+$/.test(t)) return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : null;
}

export interface ReadingCheck {
  value: number | null;
  /** Why the value cannot be sent (out of the parameter's possible values, not a number). */
  error: string | null;
  /** How it compares with the aquarium's reference range, when there is one. */
  evaluation: ReadingEvaluation | null;
  range: { min: number; max: number } | null;
}

/** The live check shown beside a reading as it is typed. */
export function checkReading(
  parameter: WaterParameter,
  text: string,
  ranges: TechnicianJob['ranges'],
): ReadingCheck {
  const found = ranges.find((r) => r.parameter === parameter);
  const range = found ? { min: found.min, max: found.max } : null;
  if (!text.trim()) return { value: null, error: null, evaluation: null, range };
  const value = parseNumber(text);
  if (value === null) return { value: null, error: 'Enter a number', evaluation: null, range };
  const error = validParameterValue(parameter, value);
  if (error) return { value, error, evaluation: null, range };
  return { value, error: null, evaluation: evaluateReading(value, range), range };
}

export const EVALUATION_TEXT: Record<ReadingEvaluation, string> = {
  in_range: 'In range',
  low: 'Below range',
  high: 'Above range',
  no_reference: 'No reference range',
};

export function rangeText(parameter: WaterParameter, range: { min: number; max: number } | null): string {
  const unit = WATER_PARAMETERS[parameter].unit;
  return range ? `${range.min}–${range.max} ${unit}` : 'No reference range';
}

/** Tasks a technician can tick: maintenance tasks, then service kinds not already listed. */
export const TASK_OPTIONS: { key: WorkRecord['tasks'][number]; label: string }[] = (() => {
  const out: { key: WorkRecord['tasks'][number]; label: string }[] = [];
  const seen = new Set<string>();
  for (const [key, label] of Object.entries(MAINTENANCE_TASKS)) {
    seen.add(key);
    out.push({ key: key as WorkRecord['tasks'][number], label });
  }
  for (const [key, label] of Object.entries(SERVICE_KINDS)) {
    if (seen.has(key)) continue;
    out.push({ key: key as WorkRecord['tasks'][number], label });
  }
  return out;
})();

export interface ReadingDraft {
  parameter: WaterParameter;
  text: string;
  method: TestMethod;
}

export interface MaterialDraft {
  clientUuid: string;
  variantId: string;
  warehouseId: string;
  name: string;
  sku: string;
  unit: string;
  text: string;
  billable: boolean;
}

export interface CompletionDraft {
  clientUuid: string;
  jobId: string;
  startedAt: string;
  completedAt: string;
  summary: string;
  tasks: WorkRecord['tasks'];
  readings: ReadingDraft[];
  materials: MaterialDraft[];
  /** The job's own stock location: materials from it are sent without one (the server's default). */
  jobWarehouseId: string | null;
}

/** The completing record, checked with the server's own schema, or the problems to fix. */
export function buildCompletionRecord(
  d: CompletionDraft,
): { ok: true; record: WorkRecord } | { ok: false; errors: string[] } {
  const errors: string[] = [];
  const readings: { parameter: WaterParameter; value: number; method: TestMethod }[] = [];
  for (const r of d.readings) {
    if (!r.text.trim()) continue;
    const c = checkReading(r.parameter, r.text, []);
    if (c.error || c.value === null)
      errors.push(`${WATER_PARAMETERS[r.parameter].name}: ${c.error ?? 'Enter a number'}`);
    else readings.push({ parameter: r.parameter, value: c.value, method: r.method });
  }
  const materials = d.materials.map((m) => {
    const q = parseNumber(m.text);
    if (q === null || q <= 0) errors.push(`${m.name}: enter a quantity above zero`);
    return {
      clientUuid: m.clientUuid,
      variantId: m.variantId,
      warehouseId: m.warehouseId === d.jobWarehouseId ? null : m.warehouseId,
      quantity: q ?? 0,
      billable: m.billable,
    };
  });
  if (errors.length > 0) return { ok: false, errors };
  const parsed = workRecord.safeParse({
    clientUuid: d.clientUuid,
    jobId: d.jobId,
    startedAt: d.startedAt,
    completedAt: d.completedAt,
    complete: true,
    summary: d.summary.trim() || null,
    tasks: d.tasks,
    readings,
    materials,
  });
  if (!parsed.success) return { ok: false, errors: parsed.error.issues.map((i) => i.message) };
  return { ok: true, record: parsed.data };
}

/** The record that marks a job started (no work yet). */
export function startRecord(jobId: string, startedAt: string, clientUuid = uuid()): WorkRecord {
  return workRecord.parse({ clientUuid, jobId, startedAt, complete: false });
}

/** Turns a record back into a form, for fixing one the server refused. */
export function draftFromRecord(
  record: WorkRecord,
  stock: TechnicianPack['stock'],
  jobWarehouseId: string | null,
): CompletionDraft {
  return {
    clientUuid: record.clientUuid,
    jobId: record.jobId,
    startedAt: record.startedAt,
    completedAt: record.completedAt ?? new Date().toISOString(),
    summary: record.summary ?? '',
    tasks: record.tasks,
    readings: record.readings.map((r) => ({
      parameter: r.parameter,
      text: String(r.value),
      method: r.method,
    })),
    materials: record.materials.map((m) => {
      const warehouseId = m.warehouseId ?? jobWarehouseId ?? '';
      const s = stock.find((x) => x.variantId === m.variantId && x.warehouseId === warehouseId);
      return {
        clientUuid: m.clientUuid,
        variantId: m.variantId,
        warehouseId,
        name: s?.name ?? 'Product',
        sku: s?.sku ?? '',
        unit: s?.unit ?? '',
        text: String(m.quantity),
        billable: m.billable,
      };
    }),
    jobWarehouseId,
  };
}

/** Stock search by name, SKU or barcode; the job's own location first. */
export function searchStock(
  stock: TechnicianPack['stock'],
  query: string,
  jobWarehouseId: string | null,
  limit = 20,
): TechnicianPack['stock'] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const hits = stock.filter(
    (s) =>
      s.name.toLowerCase().includes(q) ||
      s.sku.toLowerCase().includes(q) ||
      s.barcodes.some((b) => b.toLowerCase() === q),
  );
  const rank = (s: TechnicianPack['stock'][number]) =>
    (s.warehouseId === jobWarehouseId ? 0 : 2) +
    (s.barcodes.includes(query.trim()) || s.sku.toLowerCase() === q ? 0 : 1);
  return hits.sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name)).slice(0, limit);
}

/** The calendar day of a moment in the shop's time zone (YYYY-MM-DD). */
export function dayIn(iso: string | Date, timeZone: string): string {
  const d = typeof iso === 'string' ? new Date(iso) : iso;
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(d);
    const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '';
    return `${get('year')}-${get('month')}-${get('day')}`;
  } catch {
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }
}

export function timeIn(iso: string, timeZone: string): string {
  try {
    return new Intl.DateTimeFormat(undefined, { timeZone, hour: '2-digit', minute: '2-digit' }).format(
      new Date(iso),
    );
  } catch {
    return new Date(iso).toLocaleTimeString();
  }
}

export function dateTimeIn(iso: string, timeZone: string): string {
  try {
    return new Intl.DateTimeFormat(undefined, {
      timeZone,
      weekday: 'short',
      day: 'numeric',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
    }).format(new Date(iso));
  } catch {
    return new Date(iso).toLocaleString();
  }
}

/** Jobs before today that are still open, today's, and later ones, each by start time. */
export function groupJobs<J extends Pick<TechnicianJob, 'scheduledStart'>>(
  jobs: readonly J[],
  timeZone: string,
  now = new Date(),
): { overdue: J[]; today: J[]; upcoming: J[] } {
  const today = dayIn(now, timeZone);
  const sorted = [...jobs].sort((a, b) => Date.parse(a.scheduledStart) - Date.parse(b.scheduledStart));
  const out = { overdue: [] as J[], today: [] as J[], upcoming: [] as J[] };
  for (const j of sorted) {
    const d = dayIn(j.scheduledStart, timeZone);
    if (d < today) out.overdue.push(j);
    else if (d === today) out.today.push(j);
    else out.upcoming.push(j);
  }
  return out;
}

/** Reads a saved pack, or null when the file is missing or damaged. */
export function parsePack(value: unknown): TechnicianPack | null {
  if (!value || typeof value !== 'object') return null;
  const p = value as Partial<TechnicianPack>;
  if (typeof p.generatedAt !== 'string' || !Array.isArray(p.jobs) || !Array.isArray(p.stock) || !p.tenant)
    return null;
  return p as TechnicianPack;
}

/** Photo content types the server accepts, from what the picker says. */
export function photoType(
  mimeType: string | null | undefined,
  uri: string,
): { contentType: string; ext: string } | null {
  const m = (mimeType ?? '').toLowerCase();
  const u = uri.toLowerCase();
  if (m === 'image/jpeg' || m === 'image/jpg' || /\.jpe?g$/.test(u))
    return { contentType: 'image/jpeg', ext: 'jpg' };
  if (m === 'image/png' || u.endsWith('.png')) return { contentType: 'image/png', ext: 'png' };
  if (m === 'image/webp' || u.endsWith('.webp')) return { contentType: 'image/webp', ext: 'webp' };
  return null;
}
