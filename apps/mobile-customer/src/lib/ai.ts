import {
  type AquariumCompatibility,
  type AssistantSource,
  type CheckStatus,
  COMPATIBILITY_CHECKS,
  type CompatibilityVerdict,
} from '@abos/contracts';

/**
 * Pure helpers for the AI screens (Milestone 10b): confidence text and the compatibility result's names and lines. Tested without a device.
 */

export const CONFIDENCE_LABELS = { high: 'High', medium: 'Medium', low: 'Low' } as const;

export function confidenceText(c: {
  confidence: number;
  confidenceBand: keyof typeof CONFIDENCE_LABELS;
}): string {
  return `${Math.round(c.confidence * 100)}% · ${CONFIDENCE_LABELS[c.confidenceBand]} confidence`;
}

export const VERDICT_TONES: Record<CompatibilityVerdict, 'success' | 'warn' | 'danger' | 'neutral'> = {
  compatible: 'success',
  conditionally_compatible: 'warn',
  not_recommended: 'danger',
  insufficient_information: 'neutral',
};

export const CHECK_STATUS_LABELS: Record<CheckStatus, string> = {
  ok: 'OK',
  caution: 'Caution',
  conflict: 'Conflict',
  unknown: 'Unknown',
  not_assessed: 'Not assessed',
};

/** A subject key ("species:…") as the name the person knows. */
export function subjectName(result: Pick<AquariumCompatibility, 'subjects'>, key: string): string {
  return result.subjects.find((s) => s.key === key)?.name ?? key;
}

/** "Temperature (Caution): the shared range is narrow". */
export function checkLine(c: {
  check: keyof typeof COMPATIBILITY_CHECKS;
  status: CheckStatus;
  message: string;
}): string {
  return `${COMPATIBILITY_CHECKS[c.check]} (${CHECK_STATUS_LABELS[c.status]}): ${c.message}`;
}

/** Checks worth reading first: problems before passes, and not-assessed ones last. */
export function sortChecks<T extends { status: CheckStatus }>(checks: readonly T[]): T[] {
  const order: Record<CheckStatus, number> = { conflict: 0, caution: 1, unknown: 2, ok: 3, not_assessed: 4 };
  return [...checks].sort((a, b) => order[a.status] - order[b.status]);
}

/** The sources a statement cites, in the order cited; ids not among the message's sources are dropped. */
export function citedSources(ids: readonly string[], sources: readonly AssistantSource[]): AssistantSource[] {
  const byId = new Map(sources.map((s) => [s.id.toUpperCase(), s]));
  const out: AssistantSource[] = [];
  for (const id of ids) {
    const s = byId.get(id.toUpperCase());
    if (s && !out.includes(s)) out.push(s);
  }
  return out;
}

/** A species chosen to add, with how many as typed. */
export type PlannedAddition = { speciesId: string; name: string; quantity: string };

/** The `add` list for the compatibility routes, or the first quantity the person must fix. */
export function additionsBody(
  items: readonly PlannedAddition[],
): { ok: true; value: { speciesId: string; quantity: number | null }[] } | { ok: false; error: string } {
  const value: { speciesId: string; quantity: number | null }[] = [];
  for (const i of items) {
    const raw = i.quantity.trim();
    if (!raw) {
      value.push({ speciesId: i.speciesId, quantity: null });
      continue;
    }
    const n = Number(raw);
    if (!Number.isInteger(n) || n < 1 || n > 10_000)
      return { ok: false, error: `${i.name}: enter a whole number from 1 to 10000, or leave it blank.` };
    value.push({ speciesId: i.speciesId, quantity: n });
  }
  return { ok: true, value };
}
