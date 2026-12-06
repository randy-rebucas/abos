'use client';

import { type DeviceAlert, METRICS, type Metric } from '@abos/contracts';
import { useAuth } from './auth';
import { formatQty } from './format';

/** What the member may do with devices (the API checks the same; ADR-041). */
export function useIotAccess() {
  const auth = useAuth();
  const inPlan = auth.has('iot');
  const manage = inPlan && auth.can('iot.manage');
  const calibrate = inPlan && (auth.can('iot.calibrate') || manage);
  const alerts = inPlan && auth.can('iot.alerts.manage');
  return {
    inPlan,
    read: inPlan && (auth.can('iot.read') || manage || calibrate || alerts),
    /** Register, edit, place, retire devices; credentials; sensor limits; settings. */
    manage,
    calibrate,
    /** Acknowledge and resolve alerts. */
    alerts,
  };
}

export function metricName(m: Metric | string): string {
  return (METRICS as Record<string, { name: string }>)[m]?.name ?? m;
}

/** "25.4 °C", "7.2" (pH), "Leak" / "Dry" for the leak state. */
export function formatMetric(m: Metric | string, value: number | null | undefined): string {
  if (value === null || value === undefined) return '—';
  const info = (METRICS as Record<string, { unit: string }>)[m];
  if (!info) return formatQty(value);
  if (m === 'leak') return value >= 1 ? 'Leak' : 'Dry';
  return info.unit === 'pH' ? formatQty(value) : formatQty(value, info.unit);
}

export function formatMetricRange(m: Metric | string, min: number | null, max: number | null): string {
  if (min === null && max === null) return 'No range';
  if (min === null) return `at most ${formatMetric(m, max)}`;
  if (max === null) return `at least ${formatMetric(m, min)}`;
  const info = (METRICS as Record<string, { unit: string }>)[m];
  const text = `${formatQty(min)}–${formatQty(max)}`;
  return !info || info.unit === 'pH' ? text : `${text} ${info.unit}`;
}

/** One line on what the alert is about. */
export function alertHeadline(a: DeviceAlert): string {
  const where = a.tank ? `tank ${a.tank.code}` : 'no tank';
  if (a.kind === 'no_data') return `No data from ${a.device?.name ?? 'a device'} (${where})`;
  if (a.kind === 'leak') return `Leak detected at ${where}`;
  return `${metricName(a.metric ?? '')} ${a.direction === 'low' ? 'low' : 'high'} at ${where}`;
}

/** Status-badge key for an alert: resolved, acknowledged (warn) or open (danger reads as urgent). */
export const ALERT_TONES = { open: 'danger', acknowledged: 'warn', resolved: 'success' } as const;
