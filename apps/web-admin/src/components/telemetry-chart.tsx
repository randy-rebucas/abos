'use client';

import { type Metric, METRICS, type TelemetrySeries } from '@abos/contracts';
import { useQuery } from '@tanstack/react-query';
import { type KeyboardEvent, type PointerEvent, useEffect, useMemo, useRef, useState } from 'react';
import { api, errorMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { formatDateTime, formatQty } from '@/lib/format';
import { formatMetric, formatMetricRange, metricName } from '@/lib/iot';
import { Alert, Field, Loading, Select } from './ui';

const PERIODS = {
  '24h': { label: 'Last 24 hours', ms: 86_400_000 },
  '7d': { label: 'Last 7 days', ms: 7 * 86_400_000 },
  '30d': { label: 'Last 30 days', ms: 30 * 86_400_000 },
  '365d': { label: 'Last 12 months', ms: 365 * 86_400_000 },
} as const;
type Period = keyof typeof PERIODS;

/** A gap longer than this many of the resolution's steps breaks the line (no data is not drawn as data). */
const GAP_STEPS = { raw: 30 * 60_000, hour: 3 * 3_600_000, day: 3 * 86_400_000 } as const;

const H = 260;
const PAD = { top: 12, right: 16, bottom: 28, left: 48 };

/** Readings of one device and metric over a period: the average line, min–max wash, and the tank's range now. */
export function TelemetryChart({ deviceId, metrics }: { deviceId: string; metrics: Metric[] }) {
  const tenantId = useAuth().tenant?.tenant.id;
  const [metric, setMetric] = useState<Metric | ''>(metrics[0] ?? '');
  const [period, setPeriod] = useState<Period>('24h');
  useEffect(() => {
    if (!metric && metrics[0]) setMetric(metrics[0]);
  }, [metric, metrics]);

  const series = useQuery({
    queryKey: ['device-telemetry', tenantId, deviceId, metric, period],
    queryFn: () => {
      const to = new Date();
      const from = new Date(to.getTime() - PERIODS[period].ms);
      return api<TelemetrySeries>(`/devices/${deviceId}/telemetry`, {
        query: { metric, from: from.toISOString(), to: to.toISOString() },
      });
    },
    enabled: !!metric,
    refetchInterval: period === '24h' ? 60_000 : false,
  });

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap gap-3">
        <div className="w-56">
          <Field label="Reading">
            <Select value={metric} onChange={(e) => setMetric(e.target.value as Metric)}>
              {metrics.length === 0 && <option value="">No readings yet</option>}
              {metrics.map((m) => (
                <option key={m} value={m}>
                  {metricName(m)}
                </option>
              ))}
            </Select>
          </Field>
        </div>
        <div className="w-48">
          <Field label="Period">
            <Select value={period} onChange={(e) => setPeriod(e.target.value as Period)}>
              {Object.entries(PERIODS).map(([k, p]) => (
                <option key={k} value={k}>
                  {p.label}
                </option>
              ))}
            </Select>
          </Field>
        </div>
      </div>
      {!metric ? (
        <p className="text-sm text-ink-muted">This device has not sent a reading yet.</p>
      ) : series.isError ? (
        <Alert>{errorMessage(series.error)}</Alert>
      ) : series.isLoading || !series.data ? (
        <Loading />
      ) : series.data.points.length === 0 ? (
        <p className="text-sm text-ink-muted">
          No {metricName(metric).toLowerCase()} readings in this period.
        </p>
      ) : (
        <Plot series={series.data} />
      )}
    </div>
  );
}

function niceStep(span: number, count: number): number {
  const raw = span / Math.max(count, 1);
  const mag = 10 ** Math.floor(Math.log10(raw));
  const n = raw / mag;
  return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 2.5 ? 2.5 : n <= 5 ? 5 : 10) * mag;
}

function tickTime(t: number, resolution: TelemetrySeries['resolution'], spanMs: number): string {
  const d = new Date(t);
  if (spanMs <= 2 * 86_400_000 && resolution !== 'day')
    return d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

function Plot({ series }: { series: TelemetrySeries }) {
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(720);
  const [hover, setHover] = useState<number | null>(null);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setWidth(Math.max(320, Math.round(e!.contentRect.width))));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const m = series.metric;
  const leak = m === 'leak';
  const info = METRICS[m];
  const pts = useMemo(
    () => series.points.map((p) => ({ ...p, x: new Date(p.t).getTime() })),
    [series.points],
  );
  const range = series.range;

  const geo = useMemo(() => {
    const x0 = new Date(series.from).getTime();
    const x1 = new Date(series.to).getTime();
    let lo = Math.min(...pts.map((p) => p.min));
    let hi = Math.max(...pts.map((p) => p.max));
    if (range?.min !== null && range?.min !== undefined) lo = Math.min(lo, range.min);
    if (range?.max !== null && range?.max !== undefined) hi = Math.max(hi, range.max);
    if (leak) [lo, hi] = [0, 1];
    if (hi - lo < 1e-9) [lo, hi] = [lo - 1, hi + 1];
    const step = niceStep(hi - lo, 4);
    lo = Math.max(info.min, Math.floor(lo / step) * step);
    hi = Math.min(info.max, Math.ceil(hi / step) * step);
    if (hi <= lo) hi = lo + step;
    const innerW = width - PAD.left - PAD.right;
    const innerH = H - PAD.top - PAD.bottom;
    const sx = (x: number) => PAD.left + ((x - x0) / Math.max(x1 - x0, 1)) * innerW;
    const sy = (v: number) => PAD.top + (1 - (v - lo) / (hi - lo)) * innerH;
    const yTicks: number[] = [];
    for (let v = lo; v <= hi + step / 2; v += step) yTicks.push(Number(v.toFixed(6)));
    const xTicks = Array.from({ length: 5 }, (_, i) => x0 + ((x1 - x0) * i) / 4);
    return { x0, x1, lo, hi, sx, sy, yTicks: leak ? [0, 1] : yTicks, xTicks, innerW, innerH };
  }, [pts, range, width, leak, info, series.from, series.to]);

  // Runs of points without a long gap: each becomes its own line and wash.
  const runs = useMemo(() => {
    const gap = GAP_STEPS[series.resolution];
    const out: (typeof pts)[] = [];
    for (const p of pts) {
      const last = out.at(-1)?.at(-1);
      if (!last || p.x - last.x > gap) out.push([p]);
      else out.at(-1)!.push(p);
    }
    return out;
  }, [pts, series.resolution]);

  const { sx, sy } = geo;
  const line = (run: typeof pts) =>
    run.map((p, i) => `${i === 0 ? 'M' : 'L'}${sx(p.x).toFixed(1)},${sy(p.avg).toFixed(1)}`).join('');
  const wash = (run: typeof pts) =>
    `${run.map((p, i) => `${i === 0 ? 'M' : 'L'}${sx(p.x).toFixed(1)},${sy(p.max).toFixed(1)}`).join('')}${[
      ...run,
    ]
      .reverse()
      .map((p) => `L${sx(p.x).toFixed(1)},${sy(p.min).toFixed(1)}`)
      .join('')}Z`;

  function nearest(clientX: number, rect: DOMRect) {
    const x = ((clientX - rect.left) / rect.width) * width;
    let best = 0;
    for (let i = 1; i < pts.length; i++)
      if (Math.abs(sx(pts[i]!.x) - x) < Math.abs(sx(pts[best]!.x) - x)) best = i;
    return best;
  }
  function onMove(e: PointerEvent<SVGSVGElement>) {
    setHover(nearest(e.clientX, e.currentTarget.getBoundingClientRect()));
  }
  function onKey(e: KeyboardEvent<SVGSVGElement>) {
    if (e.key === 'ArrowLeft') setHover((h) => Math.max(0, (h ?? pts.length) - 1));
    else if (e.key === 'ArrowRight') setHover((h) => Math.min(pts.length - 1, (h ?? -1) + 1));
    else if (e.key === 'Escape') setHover(null);
    else return;
    e.preventDefault();
  }

  const h = hover === null ? null : pts[hover];
  const outside = (v: number) =>
    range && ((range.min !== null && v < range.min) || (range.max !== null && v > range.max));
  const spanMs = geo.x1 - geo.x0;
  const aggregated = series.resolution !== 'raw';
  const bandTop = range?.max !== null && range?.max !== undefined ? sy(Math.min(range.max, geo.hi)) : PAD.top;
  const bandBottom =
    range?.min !== null && range?.min !== undefined ? sy(Math.max(range.min, geo.lo)) : PAD.top + geo.innerH;
  const last = pts.at(-1)!;

  return (
    <div className="space-y-2">
      <p className="text-sm text-ink-muted">
        {metricName(m)}
        {!leak && ` (${info.unit})`} ·{' '}
        {aggregated
          ? `${series.resolution === 'hour' ? 'hourly' : 'daily'} average, with the lowest and highest`
          : 'every reading'}
        {range && !leak && <> · tank range now {formatMetricRange(m, range.min, range.max)}</>}
      </p>
      <div ref={box} className="relative">
        <svg
          width={width}
          height={H}
          role="img"
          tabIndex={0}
          aria-label={`${metricName(m)} chart: ${pts.length} points; latest ${formatMetric(m, last.avg)} at ${formatDateTime(last.t)}. Use the arrow keys to read points.`}
          className="block max-w-full touch-none select-none focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
          onPointerMove={onMove}
          onPointerLeave={() => setHover(null)}
          onKeyDown={onKey}
          onBlur={() => setHover(null)}
        >
          {range && !leak && (
            <g>
              <rect
                x={PAD.left}
                width={geo.innerW}
                y={bandTop}
                height={Math.max(0, bandBottom - bandTop)}
                className="fill-success-soft"
              />
              {range.max !== null && range.max <= geo.hi && (
                <line
                  x1={PAD.left}
                  x2={PAD.left + geo.innerW}
                  y1={bandTop}
                  y2={bandTop}
                  className="stroke-success/40"
                />
              )}
              {range.min !== null && range.min >= geo.lo && (
                <line
                  x1={PAD.left}
                  x2={PAD.left + geo.innerW}
                  y1={bandBottom}
                  y2={bandBottom}
                  className="stroke-success/40"
                />
              )}
            </g>
          )}
          {geo.yTicks.map((v) => (
            <g key={v}>
              <line x1={PAD.left} x2={PAD.left + geo.innerW} y1={sy(v)} y2={sy(v)} className="stroke-line" />
              <text
                x={PAD.left - 6}
                y={sy(v)}
                dy="0.32em"
                textAnchor="end"
                className="fill-ink-muted text-[11px] tabular-nums"
              >
                {leak ? (v === 1 ? 'Leak' : 'Dry') : formatQty(v)}
              </text>
            </g>
          ))}
          {geo.xTicks.map((t, i) => (
            <text
              key={t}
              x={sx(t)}
              y={H - 8}
              textAnchor={i === 0 ? 'start' : i === geo.xTicks.length - 1 ? 'end' : 'middle'}
              className="fill-ink-muted text-[11px] tabular-nums"
            >
              {tickTime(t, series.resolution, spanMs)}
            </text>
          ))}
          {aggregated &&
            !leak &&
            runs.map((run) => <path key={`w${run[0]!.t}`} d={wash(run)} className="fill-brand-600/10" />)}
          {runs.map((run) =>
            run.length === 1 ? (
              <circle
                key={`d${run[0]!.t}`}
                cx={sx(run[0]!.x)}
                cy={sy(run[0]!.avg)}
                r={3}
                className="fill-brand-600"
              />
            ) : (
              <path
                key={`l${run[0]!.t}`}
                d={line(run)}
                fill="none"
                strokeWidth={2}
                strokeLinejoin="round"
                strokeLinecap="round"
                className="stroke-brand-600"
              />
            ),
          )}
          {h && (
            <g pointerEvents="none">
              <line
                x1={sx(h.x)}
                x2={sx(h.x)}
                y1={PAD.top}
                y2={PAD.top + geo.innerH}
                className="stroke-ink-faint"
              />
              <circle
                cx={sx(h.x)}
                cy={sy(h.avg)}
                r={4}
                strokeWidth={2}
                className={`stroke-surface ${outside(h.avg) ? 'fill-danger' : 'fill-brand-600'}`}
              />
            </g>
          )}
        </svg>
        {h && (
          <div
            className="pointer-events-none absolute top-2 z-10 rounded-md border border-line bg-surface px-3 py-2 text-xs shadow-sm"
            style={sx(h.x) > width / 2 ? { right: width - sx(h.x) + 12 } : { left: sx(h.x) + 12 }}
          >
            <p className="text-ink-muted">{formatDateTime(h.t)}</p>
            <p className="font-medium tabular-nums">
              {aggregated && !leak ? 'Average ' : ''}
              {formatMetric(m, h.avg)}
              {outside(h.avg) && <span className="text-danger"> · outside range</span>}
            </p>
            {aggregated && !leak && (
              <p className="tabular-nums text-ink-muted">
                {formatMetric(m, h.min)} to {formatMetric(m, h.max)} · {h.count} reading
                {h.count === 1 ? '' : 's'}
              </p>
            )}
          </div>
        )}
      </div>
      <details className="text-sm">
        <summary className="cursor-pointer text-ink-muted hover:text-ink">Show as a table</summary>
        <div className="mt-2 max-h-72 overflow-auto rounded-md border border-line">
          <table className="w-full text-left">
            <thead className="sticky top-0 bg-canvas text-xs text-ink-muted">
              <tr>
                <th className="px-3 py-1.5 font-medium">Time</th>
                <th className="px-3 py-1.5 text-right font-medium">{aggregated ? 'Average' : 'Value'}</th>
                {aggregated && <th className="px-3 py-1.5 text-right font-medium">Lowest</th>}
                {aggregated && <th className="px-3 py-1.5 text-right font-medium">Highest</th>}
                {aggregated && <th className="px-3 py-1.5 text-right font-medium">Readings</th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-line tabular-nums">
              {[...pts].reverse().map((p) => (
                <tr key={p.t}>
                  <td className="px-3 py-1">{formatDateTime(p.t)}</td>
                  <td className={`px-3 py-1 text-right ${outside(p.avg) ? 'text-danger' : ''}`}>
                    {formatMetric(m, p.avg)}
                  </td>
                  {aggregated && <td className="px-3 py-1 text-right">{formatMetric(m, p.min)}</td>}
                  {aggregated && <td className="px-3 py-1 text-right">{formatMetric(m, p.max)}</td>}
                  {aggregated && <td className="px-3 py-1 text-right">{p.count}</td>}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </div>
  );
}
