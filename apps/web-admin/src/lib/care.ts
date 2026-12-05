'use client';

import {
  WATER_PARAMETERS,
  type ReadingEvaluation,
  type WaterParameter,
  type WaterProfile,
} from '@abos/contracts';
import type { treatmentSummary } from '@abos/contracts';
import { useQuery } from '@tanstack/react-query';
import type { z } from 'zod';
import { api } from './api';
import { useAuth } from './auth';
import { formatQty } from './format';

export type TreatmentSummary = z.infer<typeof treatmentSummary>;

/** What the member may do in the aquatic care screens (the API checks the same). */
export function useCareAccess() {
  const auth = useAuth();
  const tanksInPlan = auth.has('tanks');
  const healthInPlan = auth.has('health');
  const healthAny = auth.can('health.read') || auth.can('health.record') || auth.can('health.treat');
  return {
    tanksInPlan,
    healthInPlan,
    /** Read tanks, their water and maintenance. */
    tanks: tanksInPlan && (auth.can('tanks.read') || auth.can('tanks.manage') || auth.can('tanks.maintain')),
    /** Set the profile and overrides, plan schedules. */
    manageTanks: tanksInPlan && auth.can('tanks.manage'),
    /** Record water tests and maintenance. */
    maintain: tanksInPlan && auth.can('tanks.maintain'),
    health: healthInPlan && healthAny,
    record: healthInPlan && auth.can('health.record'),
    treat: healthInPlan && auth.can('health.treat'),
    mortality: healthInPlan && (healthAny || auth.can('livestock.read')),
    /** The batch picker reads livestock batches. */
    batches: auth.has('livestock.basic') && (auth.can('livestock.read') || auth.can('livestock.manage')),
  };
}

export const EVALUATION_LABELS: Record<ReadingEvaluation, string> = {
  in_range: 'In range',
  low: 'Low',
  high: 'High',
  no_reference: 'No reference',
};

export const EVALUATION_TONES: Record<ReadingEvaluation, 'success' | 'warn' | 'danger' | 'neutral'> = {
  in_range: 'success',
  low: 'danger',
  high: 'danger',
  no_reference: 'neutral',
};

/** Text colour for a value by its evaluation (theme tokens only). */
export const EVALUATION_TEXT: Record<ReadingEvaluation, string> = {
  in_range: 'text-success',
  low: 'text-danger',
  high: 'text-danger',
  no_reference: 'text-ink',
};

export const DUE_LABELS = { overdue: 'Overdue', due: 'Due today', upcoming: 'Upcoming' } as const;
export const DUE_TONES = { overdue: 'danger', due: 'warn', upcoming: 'neutral' } as const;

export const SEVERITY_LABELS = { mild: 'Mild', moderate: 'Moderate', severe: 'Severe' } as const;
export const SEVERITY_TONES = { mild: 'neutral', moderate: 'warn', severe: 'danger' } as const;
export type Severity = keyof typeof SEVERITY_LABELS;

export const BASIS_LABELS = {
  knowledge: 'Species and profile knowledge',
  override: 'Tank override',
  none: 'None',
} as const;

/** "7.2 pH", "26 °C". */
export function formatParam(p: WaterParameter, value: number): string {
  const info = WATER_PARAMETERS[p];
  return info.unit === 'pH' ? formatQty(value) : formatQty(value, info.unit);
}

/** "6.5–7.5 pH". */
export function formatRange(p: WaterParameter, r: { min: number; max: number }): string {
  const info = WATER_PARAMETERS[p];
  const text = `${formatQty(r.min)}–${formatQty(r.max)}`;
  return info.unit === 'pH' ? text : `${text} ${info.unit}`;
}

/** A parameter's allowed scale, for hints: "0–14, steps of 0.01". */
export function scaleHint(p: WaterParameter): string {
  const info = WATER_PARAMETERS[p];
  return `${info.min}–${info.max}, steps of ${info.step}`;
}

/** A value typed for a parameter → number, or null when empty; throws a readable message when invalid. */
export function parseParam(p: WaterParameter, text: string, label?: string): number | null {
  const clean = text.replace(/[,\s]/g, '');
  if (clean === '') return null;
  const name = label ?? WATER_PARAMETERS[p].name;
  if (!/^\d+(\.\d+)?$/.test(clean)) throw new Error(`${name}: enter a number such as 7.2.`);
  return Number(clean);
}

/** Published water profiles (aquarium types) for pickers. */
export function useWaterProfiles(enabled = true) {
  const tenantId = useAuth().tenant?.tenant.id;
  return useQuery({
    queryKey: ['water-profiles', tenantId],
    queryFn: () => api<{ items: WaterProfile[] }>('/water-profiles'),
    enabled,
  });
}

/** "now" as a datetime-local input value in the browser's time zone. */
export function nowLocalInput(): string {
  const d = new Date();
  d.setSeconds(0, 0);
  return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}

/** A datetime-local value → ISO string; undefined when empty (the API uses now). */
export function localToIso(value: string): string | undefined {
  if (!value) return undefined;
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) throw new Error('Enter a valid date and time.');
  if (d.getTime() > Date.now() + 60_000) throw new Error('The time cannot be in the future.');
  return d.toISOString();
}
