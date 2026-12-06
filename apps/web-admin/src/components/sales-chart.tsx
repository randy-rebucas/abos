'use client';

import type { SalesSummary } from '@abos/contracts';
import { Bar, BarChart, CartesianGrid, XAxis, YAxis } from 'recharts';
import { type ChartConfig, ChartContainer, ChartTooltip, ChartTooltipContent } from '@/components/ui/chart';
import { formatMoney } from '@/lib/format';

const config = { net: { label: 'Net sales', color: 'var(--chart-1)' } } satisfies ChartConfig;

const DAY_MS = 86_400_000;
const parse = (d: string) => new Date(`${d}T00:00:00`);
const iso = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

/** Every day (or month) of the period, so gaps show as zero instead of closing up the time axis. */
function overTime(d: SalesSummary) {
  const by = new Map(d.rows.map((r) => [r.key, r]));
  const out: { key: string; name: string; net: number; sales: number }[] = [];
  if (d.groupBy === 'day') {
    for (let t = parse(d.from).getTime(); t <= parse(d.to).getTime(); t += DAY_MS) {
      const k = iso(new Date(t));
      const r = by.get(k);
      out.push({
        key: k,
        name: new Date(t).toLocaleDateString('en-PH', { month: 'short', day: 'numeric' }),
        net: r?.netSales ?? 0,
        sales: r?.transactions ?? 0,
      });
    }
  } else {
    const start = parse(d.from);
    const end = parse(d.to);
    for (
      let y = start.getFullYear(), m = start.getMonth();
      y < end.getFullYear() || (y === end.getFullYear() && m <= end.getMonth());
      m === 11 ? (y++, (m = 0)) : m++
    ) {
      const k = `${y}-${String(m + 1).padStart(2, '0')}`;
      const r = by.get(k);
      out.push({
        key: k,
        name: new Date(y, m, 1).toLocaleDateString('en-PH', { month: 'short', year: '2-digit' }),
        net: r?.netSales ?? 0,
        sales: r?.transactions ?? 0,
      });
    }
  }
  return out;
}

/** The ten largest, the rest folded into "Other" (the table below lists every row). */
function ranked(d: SalesSummary) {
  const rows = d.rows
    .map((r) => ({ key: r.key ?? r.label, name: r.label || 'None', net: r.netSales, sales: r.transactions }))
    .sort((a, b) => b.net - a.net);
  if (rows.length <= 11) return rows;
  const rest = rows.slice(10);
  return [
    ...rows.slice(0, 10),
    {
      key: 'other',
      name: `Other (${rest.length})`,
      net: rest.reduce((t, r) => t + r.net, 0),
      sales: rest.reduce((t, r) => t + r.sales, 0),
    },
  ];
}

const compact = (minor: number, currency: string) =>
  new Intl.NumberFormat('en-PH', {
    style: 'currency',
    currency,
    notation: 'compact',
    maximumFractionDigits: 1,
  }).format(minor / 100);

/**
 * Net sales of a sales summary as one series in one hue: columns over time for day and month,
 * ranked bars for branch, category and product. Hover shows the amount; the table is the full view.
 */
export function SalesChart({ data, currency }: { data: SalesSummary; currency: string }) {
  const tooltip = (
    <ChartTooltip
      cursor={{ fill: 'var(--muted)' }}
      content={
        <ChartTooltipContent
          hideIndicator
          labelFormatter={(_, payload) => {
            const p = payload?.[0]?.payload as { name: string; sales: number } | undefined;
            return p ? p.name : '';
          }}
          formatter={(value) => (
            <span className="flex w-full justify-between gap-4">
              <span className="text-muted-foreground">Net sales</span>
              <span className="font-mono font-medium tabular-nums">
                {formatMoney(Number(value), currency)}
              </span>
            </span>
          )}
        />
      }
    />
  );

  if (data.groupBy === 'day' || data.groupBy === 'month') {
    const points = overTime(data);
    return (
      <figure className="print:hidden" aria-label="Net sales over the period">
        <ChartContainer config={config} className="aspect-auto h-56 w-full">
          <BarChart data={points} margin={{ left: 4, right: 8 }}>
            <CartesianGrid vertical={false} />
            <XAxis dataKey="name" tickLine={false} axisLine={false} tickMargin={8} minTickGap={24} />
            <YAxis
              width={64}
              tickLine={false}
              axisLine={false}
              tickCount={4}
              tickFormatter={(v: number) => compact(v, currency)}
            />
            {tooltip}
            <Bar dataKey="net" fill="var(--color-net)" radius={[4, 4, 0, 0]} maxBarSize={40} />
          </BarChart>
        </ChartContainer>
      </figure>
    );
  }

  const rows = ranked(data);
  return (
    <figure className="print:hidden" aria-label="Net sales, largest first">
      <ChartContainer
        config={config}
        className="aspect-auto w-full"
        style={{ height: rows.length * 34 + 16 }}
      >
        <BarChart data={rows} layout="vertical" margin={{ left: 0, right: 12 }} barCategoryGap={6}>
          <XAxis type="number" dataKey="net" hide />
          <YAxis
            type="category"
            dataKey="name"
            width={160}
            tickLine={false}
            axisLine={false}
            tickFormatter={(n: string) => (n.length > 24 ? `${n.slice(0, 23)}…` : n)}
          />
          {tooltip}
          <Bar dataKey="net" fill="var(--color-net)" radius={[0, 4, 4, 0]} maxBarSize={24} />
        </BarChart>
      </ChartContainer>
    </figure>
  );
}
