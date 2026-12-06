'use client';

import type { SalesSummary, TenderMethod } from '@abos/contracts';
import { ArrowRight, TrendingDown, TrendingUp } from 'lucide-react';
import Link from 'next/link';
import { type ReactNode, useMemo, useState } from 'react';
import { Area, AreaChart, Bar, BarChart, CartesianGrid, XAxis, YAxis } from 'recharts';
import { useCurrency } from '@/components/finance-fields';
import { Badge } from '@/components/ui/badge';
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import { type ChartConfig, ChartContainer, ChartTooltip, ChartTooltipContent } from '@/components/ui/chart';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { Skeleton } from '@/components/ui/skeleton';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { formatMoney, todayIso } from '@/lib/format';
import { PAYMENT_LABELS } from '@/lib/pos';
import { useReport } from '@/lib/reports';

/*
 * Sales on the dashboard, all from the POS sales summary report (the same figures as the X and Z
 * readings): one daily query over 90 days for the trend and the month-to-date cards, and one
 * by-category query for this month's breakdowns. Nothing here is estimated.
 */

const RANGES = { '7d': 7, '30d': 30, '90d': 90 } as const;
type Range = keyof typeof RANGES;

const DAY_MS = 86_400_000;
const parse = (d: string) => new Date(`${d}T00:00:00`);
const iso = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const addDays = (d: string, n: number) => iso(new Date(parse(d).getTime() + n * DAY_MS));

/** Every day from `from` to `to`, with the report's figures or zero. */
function dailySeries(data: SalesSummary | undefined, from: string, to: string) {
  const byDay = new Map((data?.rows ?? []).map((r) => [r.key, r]));
  const out: { date: string; net: number; sales: number }[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) {
    const r = byDay.get(d);
    out.push({ date: d, net: r?.netSales ?? 0, sales: r?.transactions ?? 0 });
  }
  return out;
}

function sum(rows: { net: number; sales: number }[]) {
  return rows.reduce((t, r) => ({ net: t.net + r.net, sales: t.sales + r.sales }), { net: 0, sales: 0 });
}

/** Percent change, or null when there is nothing to compare with. */
function change(now: number, before: number): number | null {
  if (before === 0) return null;
  return ((now - before) / Math.abs(before)) * 100;
}

function compactMoney(minor: number, currency: string) {
  return new Intl.NumberFormat('en-PH', {
    style: 'currency',
    currency,
    notation: 'compact',
    maximumFractionDigits: 1,
  }).format(minor / 100);
}

export function useSalesOverview() {
  const today = todayIso();
  const from = addDays(today, -89);
  const monthStart = `${today.slice(0, 8)}01`;
  const daily = useReport<SalesSummary>('sales-summary', { from, to: today, groupBy: 'day' }, true);
  const month = useReport<SalesSummary>(
    'sales-summary',
    { from: monthStart, to: today, groupBy: 'category' },
    true,
  );
  const series = useMemo(() => dailySeries(daily.data, from, today), [daily.data, from, today]);

  // Month to date against the same days of last month (to its last day when this month is longer).
  const t = parse(today);
  const prevStart = iso(new Date(t.getFullYear(), t.getMonth() - 1, 1));
  const prevLast = iso(new Date(t.getFullYear(), t.getMonth(), 0));
  const prevEndDay = iso(new Date(t.getFullYear(), t.getMonth() - 1, t.getDate()));
  const prevEnd = prevEndDay > prevLast ? prevLast : prevEndDay;
  const mtd = sum(series.filter((r) => r.date >= monthStart));
  const prev = sum(series.filter((r) => r.date >= prevStart && r.date <= prevEnd));
  return { daily, month, series, mtd, prev };
}

type Overview = ReturnType<typeof useSalesOverview>;

function Trend({ value }: { value: number }) {
  const up = value >= 0;
  const Icon = up ? TrendingUp : TrendingDown;
  return (
    <Badge variant="outline">
      <Icon aria-hidden />
      <span className="sr-only">{up ? 'Up' : 'Down'}</span>
      {`${up ? '+' : ''}${value.toFixed(1)}%`}
    </Badge>
  );
}

export function KpiCard({
  label,
  value,
  trend,
  footer,
  loading,
}: {
  label: string;
  value: ReactNode;
  trend?: number | null;
  footer: ReactNode;
  loading?: boolean;
}) {
  return (
    <Card className="@container/card bg-linear-to-t from-primary/5 to-card shadow-xs">
      <CardHeader>
        <CardDescription>{label}</CardDescription>
        <CardTitle className="text-2xl font-semibold tabular-nums @[250px]/card:text-3xl">
          {loading ? <Skeleton className="h-8 w-32" /> : value}
        </CardTitle>
        {typeof trend === 'number' && !loading && (
          <CardAction>
            <Trend value={trend} />
          </CardAction>
        )}
      </CardHeader>
      <CardFooter className="border-0 bg-transparent pt-0 text-sm text-muted-foreground">{footer}</CardFooter>
    </Card>
  );
}

export function SalesKpis({ data }: { data: Overview }) {
  const currency = useCurrency();
  const { mtd, prev, daily } = data;
  const avg = mtd.sales ? Math.round(mtd.net / mtd.sales) : 0;
  const prevAvg = prev.sales ? Math.round(prev.net / prev.sales) : 0;
  const loading = daily.isPending;
  const vs = 'vs the same days last month';
  return (
    <>
      <KpiCard
        label="Net sales, this month"
        value={formatMoney(mtd.net, currency)}
        trend={change(mtd.net, prev.net)}
        footer={`${formatMoney(prev.net, currency)} ${vs}`}
        loading={loading}
      />
      <KpiCard
        label="Sales, this month"
        value={mtd.sales.toLocaleString('en-PH')}
        trend={change(mtd.sales, prev.sales)}
        footer={`${prev.sales.toLocaleString('en-PH')} ${vs}`}
        loading={loading}
      />
      <KpiCard
        label="Average sale"
        value={mtd.sales ? formatMoney(avg, currency) : '—'}
        trend={mtd.sales && prevAvg ? change(avg, prevAvg) : undefined}
        footer={prev.sales ? `${formatMoney(prevAvg, currency)} ${vs}` : 'Net sales ÷ completed sales'}
        loading={loading}
      />
    </>
  );
}

const salesConfig = { net: { label: 'Net sales', color: 'var(--chart-1)' } } satisfies ChartConfig;

export function SalesTrendChart({ data }: { data: Overview }) {
  const currency = useCurrency();
  const [range, setRange] = useState<Range>('30d');
  const points = data.series.slice(-RANGES[range]);
  const total = sum(points);
  const label = { '7d': 'Last 7 days', '30d': 'Last 30 days', '90d': 'Last 3 months' }[range];
  const day = (d: string, long = false) =>
    parse(d).toLocaleDateString(
      'en-PH',
      long ? { weekday: 'short', month: 'short', day: 'numeric' } : { month: 'short', day: 'numeric' },
    );

  return (
    <Card className="@container/card">
      <CardHeader>
        <CardTitle>Net sales per day</CardTitle>
        <CardDescription>
          {label}, all branches: {formatMoney(total.net, currency)} from {total.sales.toLocaleString('en-PH')}{' '}
          {total.sales === 1 ? 'sale' : 'sales'}
        </CardDescription>
        <CardAction>
          <ToggleGroup
            type="single"
            value={range}
            onValueChange={(v) => v && setRange(v as Range)}
            variant="outline"
            className="hidden *:data-[slot=toggle-group-item]:px-3! @[640px]/card:flex"
            aria-label="Period"
          >
            <ToggleGroupItem value="90d">Last 3 months</ToggleGroupItem>
            <ToggleGroupItem value="30d">Last 30 days</ToggleGroupItem>
            <ToggleGroupItem value="7d">Last 7 days</ToggleGroupItem>
          </ToggleGroup>
          <NativeSelect
            size="sm"
            value={range}
            onChange={(e) => setRange(e.target.value as Range)}
            className="w-36 @[640px]/card:hidden"
            aria-label="Period"
          >
            <NativeSelectOption value="90d">Last 3 months</NativeSelectOption>
            <NativeSelectOption value="30d">Last 30 days</NativeSelectOption>
            <NativeSelectOption value="7d">Last 7 days</NativeSelectOption>
          </NativeSelect>
        </CardAction>
      </CardHeader>
      <CardContent className="px-2 pt-2 sm:px-6">
        {data.daily.isPending ? (
          <Skeleton className="h-[260px] w-full" />
        ) : data.daily.isError ? (
          <p className="py-16 text-center text-sm text-muted-foreground">Sales could not be loaded.</p>
        ) : (
          <ChartContainer config={salesConfig} className="aspect-auto h-[260px] w-full">
            <AreaChart data={points} margin={{ left: 4, right: 8 }}>
              <defs>
                <linearGradient id="fillNet" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="5%" stopColor="var(--color-net)" stopOpacity={0.35} />
                  <stop offset="95%" stopColor="var(--color-net)" stopOpacity={0.02} />
                </linearGradient>
              </defs>
              <CartesianGrid vertical={false} />
              <XAxis
                dataKey="date"
                tickLine={false}
                axisLine={false}
                tickMargin={8}
                minTickGap={32}
                tickFormatter={(d: string) => day(d)}
              />
              <YAxis
                width={64}
                tickLine={false}
                axisLine={false}
                tickMargin={4}
                tickCount={4}
                tickFormatter={(v: number) => compactMoney(v, currency)}
              />
              <ChartTooltip
                cursor={{ stroke: 'var(--border)', strokeWidth: 1 }}
                content={
                  <ChartTooltipContent
                    indicator="dot"
                    labelFormatter={(_, payload) => {
                      const p = payload?.[0]?.payload as { date: string; sales: number } | undefined;
                      return p ? `${day(p.date, true)} · ${p.sales} ${p.sales === 1 ? 'sale' : 'sales'}` : '';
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
              <Area
                dataKey="net"
                type="monotone"
                fill="url(#fillNet)"
                stroke="var(--color-net)"
                strokeWidth={2}
                activeDot={{ r: 4, strokeWidth: 2, stroke: 'var(--background)' }}
              />
            </AreaChart>
          </ChartContainer>
        )}
      </CardContent>
    </Card>
  );
}

const barConfig = { value: { label: 'Net sales', color: 'var(--chart-1)' } } satisfies ChartConfig;

/** A ranked horizontal bar chart of one measure (one hue; the axis names each bar). */
function RankedBars({
  title,
  description,
  rows,
  empty,
  loading,
  href,
}: {
  title: string;
  description: string;
  rows: { name: string; value: number }[];
  empty: string;
  loading: boolean;
  href: string;
}) {
  const currency = useCurrency();
  return (
    <Card>
      <CardHeader>
        <CardTitle>{title}</CardTitle>
        <CardDescription>{description}</CardDescription>
      </CardHeader>
      <CardContent className="flex-1">
        {loading ? (
          <Skeleton className="h-[220px] w-full" />
        ) : rows.length === 0 ? (
          <p className="py-16 text-center text-sm text-muted-foreground">{empty}</p>
        ) : (
          <ChartContainer
            config={barConfig}
            className="aspect-auto w-full"
            style={{ height: rows.length * 40 + 16 }}
          >
            <BarChart data={rows} layout="vertical" margin={{ left: 0, right: 12 }} barCategoryGap={8}>
              <XAxis type="number" dataKey="value" hide />
              <YAxis
                type="category"
                dataKey="name"
                width={110}
                tickLine={false}
                axisLine={false}
                tickFormatter={(n: string) => (n.length > 16 ? `${n.slice(0, 15)}…` : n)}
              />
              <ChartTooltip
                cursor={{ fill: 'var(--muted)' }}
                content={
                  <ChartTooltipContent
                    hideIndicator
                    formatter={(value) => (
                      <span className="font-mono font-medium tabular-nums">
                        {formatMoney(Number(value), currency)}
                      </span>
                    )}
                  />
                }
              />
              <Bar dataKey="value" fill="var(--color-value)" radius={[0, 4, 4, 0]} maxBarSize={28} />
            </BarChart>
          </ChartContainer>
        )}
      </CardContent>
      <CardFooter className="border-0 bg-transparent pt-0">
        <Link
          href={href}
          className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
        >
          Open the sales report <ArrowRight className="size-3.5" aria-hidden />
        </Link>
      </CardFooter>
    </Card>
  );
}

/** The top entries, with the rest folded into "Other" so the chart never needs a sixth hue or row. */
function topWithOther(rows: { name: string; value: number }[], keep = 5) {
  const sorted = rows.filter((r) => r.value > 0).sort((a, b) => b.value - a.value);
  if (sorted.length <= keep + 1) return sorted;
  const rest = sorted.slice(keep).reduce((t, r) => t + r.value, 0);
  return [...sorted.slice(0, keep), { name: 'Other', value: rest }];
}

export function SalesBreakdowns({ data }: { data: Overview }) {
  const m = data.month.data;
  const categories = topWithOther(
    (m?.rows ?? []).map((r) => ({ name: r.label || 'No category', value: r.netSales })),
  );
  const payments = topWithOther(
    (m?.payments ?? []).map((p) => ({
      name: PAYMENT_LABELS[p.method as TenderMethod] ?? p.method,
      value: p.net,
    })),
  );
  const loading = data.month.isPending;
  return (
    <>
      <RankedBars
        title="Sales by category"
        description="This month, net of discounts and returns"
        rows={categories}
        empty="No sales this month yet."
        loading={loading}
        href="/finance/reports/sales-summary"
      />
      <RankedBars
        title="Payments by method"
        description="This month, collected less refunded"
        rows={payments}
        empty="No payments this month yet."
        loading={loading}
        href="/finance/reports/sales-summary"
      />
    </>
  );
}
