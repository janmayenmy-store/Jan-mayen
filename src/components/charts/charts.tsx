"use client";

import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { AXIS, COMPARE, GRID, INK, SERIES } from "@/lib/viz";

type Fmt = "myr" | "number" | "pct";

function format(v: number, fmt: Fmt, compact = false) {
  if (!Number.isFinite(v)) return "—";
  if (fmt === "pct") return `${(v * 100).toFixed(1)}%`;
  if (fmt === "myr")
    return new Intl.NumberFormat("en-MY", { style: "currency", currency: "MYR", notation: compact ? "compact" : "standard", maximumFractionDigits: compact ? 1 : 2 }).format(v);
  return new Intl.NumberFormat("en-MY", { notation: compact ? "compact" : "standard", maximumFractionDigits: 1 }).format(v);
}

const shortDate = (d: string) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return d;
  const [, m, day] = d.split("-");
  return `${Number(day)} ${["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][Number(m) - 1]}`;
};

function ChartTooltip({ active, payload, label, fmt, labels }: { active?: boolean; payload?: { dataKey: string; value: number; color: string }[]; label?: string; fmt: Fmt; labels: Record<string, string> }) {
  if (!active || !payload?.length) return null;
  return (
    <div className="rounded-md border border-line bg-paper px-3 py-2 text-[12px] shadow-sm">
      <div className="mb-1 text-mist">{shortDate(String(label))}</div>
      {payload.map((p) => (
        <div key={p.dataKey} className="flex items-center gap-2">
          <span className="inline-block h-2 w-2 rounded-full" style={{ background: p.color }} />
          <span className="text-graphite">{labels[p.dataKey] ?? p.dataKey}</span>
          <span className="num ml-auto pl-3 text-ink">{format(Number(p.value), fmt)}</span>
        </div>
      ))}
    </div>
  );
}

const axisProps = { stroke: AXIS, fontSize: 11, tickLine: false, axisLine: false } as const;

/**
 * Daily trend for the current period, optionally overlaid with the previous period aligned by day index.
 * One y-axis only. Current = ink, previous = grey.
 */
export function TrendChart({
  data,
  fmt = "myr",
  height = 240,
  currentLabel = "This period",
  previousLabel = "Previous period",
  area = true,
}: {
  data: { date: string; value: number; previous?: number | null }[];
  fmt?: Fmt;
  height?: number;
  currentLabel?: string;
  previousLabel?: string;
  area?: boolean;
}) {
  const hasPrev = data.some((d) => d.previous !== undefined && d.previous !== null);
  const labels = { value: currentLabel, previous: previousLabel };
  const Chart = area ? AreaChart : LineChart;
  return (
    <div style={{ height }} role="img" aria-label={`${currentLabel} trend`}>
      <ResponsiveContainer width="100%" height="100%">
        <Chart data={data} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
          <CartesianGrid stroke={GRID} vertical={false} />
          <XAxis dataKey="date" tickFormatter={shortDate} {...axisProps} minTickGap={24} />
          <YAxis {...axisProps} width={64} tickFormatter={(v) => format(Number(v), fmt, true)} />
          <Tooltip content={<ChartTooltip fmt={fmt} labels={labels} />} cursor={{ stroke: AXIS, strokeWidth: 1 }} />
          {hasPrev && <Legend iconType="plainline" wrapperStyle={{ fontSize: 11, color: AXIS }} formatter={(v) => labels[v as keyof typeof labels]} />}
          {hasPrev && <Line type="monotone" dataKey="previous" stroke={COMPARE} strokeWidth={2} dot={false} isAnimationActive={false} />}
          {area ? (
            <Area type="monotone" dataKey="value" stroke={INK} strokeWidth={2} fill={INK} fillOpacity={0.06} dot={false} activeDot={{ r: 4 }} isAnimationActive={false} />
          ) : (
            <Line type="monotone" dataKey="value" stroke={INK} strokeWidth={2} dot={false} activeDot={{ r: 4 }} isAnimationActive={false} />
          )}
        </Chart>
      </ResponsiveContainer>
    </div>
  );
}

/** Vertical columns for one series (e.g. revenue by month, sales by size). */
export function ColumnChart({ data, fmt = "number", height = 220, label = "Value" }: { data: { label: string; value: number }[]; fmt?: Fmt; height?: number; label?: string }) {
  return (
    <div style={{ height }} role="img" aria-label={label}>
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={data} margin={{ top: 8, right: 8, bottom: 0, left: 0 }} barCategoryGap="28%">
          <CartesianGrid stroke={GRID} vertical={false} />
          <XAxis dataKey="label" {...axisProps} interval={0} tickFormatter={shortDate} />
          <YAxis {...axisProps} width={56} tickFormatter={(v) => format(Number(v), fmt, true)} />
          <Tooltip content={<ChartTooltip fmt={fmt} labels={{ value: label }} />} cursor={{ fill: "#f4f3f1" }} />
          <Bar dataKey="value" fill={INK} radius={[4, 4, 0, 0]} maxBarSize={36} isAnimationActive={false} />
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}

/**
 * Multi-series columns (grouped or stacked). `series` keeps a fixed colour per entity:
 * pass `colorFor` so a filter never repaints survivors.
 */
export function MultiColumnChart({
  data,
  series,
  fmt = "number",
  height = 240,
  stacked = false,
  colorFor,
}: {
  data: Record<string, string | number>[];
  series: { key: string; label: string }[];
  fmt?: Fmt;
  height?: number;
  stacked?: boolean;
  colorFor?: (key: string, index: number) => string;
}) {
  const labels = Object.fromEntries(series.map((s) => [s.key, s.label]));
  return (
    <div style={{ height }} role="img" aria-label={series.map((s) => s.label).join(", ")}>
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={data} margin={{ top: 8, right: 8, bottom: 0, left: 0 }} barGap={2} barCategoryGap="24%">
          <CartesianGrid stroke={GRID} vertical={false} />
          <XAxis dataKey="label" {...axisProps} tickFormatter={shortDate} />
          <YAxis {...axisProps} width={56} tickFormatter={(v) => format(Number(v), fmt, true)} />
          <Tooltip content={<ChartTooltip fmt={fmt} labels={labels} />} cursor={{ fill: "#f4f3f1" }} />
          <Legend iconType="circle" iconSize={8} wrapperStyle={{ fontSize: 11 }} formatter={(v) => <span style={{ color: "#52525b" }}>{labels[v as string]}</span>} />
          {series.map((s, i) => (
            <Bar
              key={s.key}
              dataKey={s.key}
              stackId={stacked ? "a" : undefined}
              fill={colorFor ? colorFor(s.key, i) : SERIES[i % SERIES.length]}
              stroke="#ffffff"
              strokeWidth={stacked ? 2 : 0}
              radius={stacked ? (i === series.length - 1 ? [4, 4, 0, 0] : [0, 0, 0, 0]) : [4, 4, 0, 0]}
              maxBarSize={32}
              isAnimationActive={false}
            />
          ))}
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}

/** Tiny trend line for stat tiles. Decorative: the tile's number carries the meaning. */
export function Sparkline({ values, height = 28 }: { values: number[]; height?: number }) {
  const data = values.map((v, i) => ({ i, v }));
  return (
    <div style={{ height }} aria-hidden>
      <ResponsiveContainer width="100%" height="100%">
        <LineChart data={data} margin={{ top: 2, right: 0, bottom: 2, left: 0 }}>
          <Line type="monotone" dataKey="v" stroke={INK} strokeWidth={1.5} dot={false} isAnimationActive={false} />
        </LineChart>
      </ResponsiveContainer>
    </div>
  );
}
