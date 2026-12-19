"use client";

import { useId } from "react";
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Legend,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { ACCENT, ACCENT_FROM, ACCENT_TO, AXIS, COMPARE, GRID, INK, NEUTRAL_BAR, SERIES, SURFACE } from "@/lib/viz";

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
    <div className="rounded-[14px] bg-ink px-3.5 py-2.5 text-[12px] text-white shadow-[0_12px_30px_-10px_rgb(22_22_29/0.5)]">
      <div className="mb-1 font-medium text-[#b9b9c3]">{shortDate(String(label))}</div>
      {payload.map((p) => (
        <div key={p.dataKey} className="flex items-center gap-2">
          <span className="inline-block h-2 w-2 rounded-full ring-1 ring-white/40" style={{ background: p.color }} />
          <span className="text-[#d6d6de]">{labels[p.dataKey] ?? p.dataKey}</span>
          <span className="num ml-auto pl-3 font-semibold">{format(Number(p.value), fmt)}</span>
        </div>
      ))}
    </div>
  );
}

const axisProps = { stroke: AXIS, fontSize: 11, tickLine: false, axisLine: false, tick: { fill: AXIS } } as const;

/**
 * Daily trend for the current period, optionally overlaid with the previous period aligned by day index.
 * One y-axis only. Current = accent line over a soft fill, previous = dashed grey (named in the legend).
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
  const fillId = `trend-${useId().replace(/:/g, "")}`;
  return (
    <div style={{ height }} role="img" aria-label={`${currentLabel} trend`}>
      <ResponsiveContainer width="100%" height="100%">
        <Chart data={data} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
          <defs>
            <linearGradient id={fillId} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={ACCENT} stopOpacity={0.22} />
              <stop offset="100%" stopColor={ACCENT} stopOpacity={0} />
            </linearGradient>
          </defs>
          <CartesianGrid stroke={GRID} vertical={false} />
          <XAxis dataKey="date" tickFormatter={shortDate} {...axisProps} minTickGap={24} />
          <YAxis {...axisProps} width={64} tickFormatter={(v) => format(Number(v), fmt, true)} />
          <Tooltip content={<ChartTooltip fmt={fmt} labels={labels} />} cursor={{ stroke: INK, strokeWidth: 1, strokeDasharray: "3 3" }} />
          {hasPrev && (
            <Legend
              iconType="plainline"
              wrapperStyle={{ fontSize: 11.5, paddingTop: 6 }}
              formatter={(v) => <span style={{ color: AXIS }}>{labels[v as keyof typeof labels]}</span>}
            />
          )}
          {hasPrev && <Line type="linear" dataKey="previous" stroke={COMPARE} strokeWidth={2} strokeDasharray="5 4" dot={false} isAnimationActive={false} />}
          {area ? (
            <Area type="linear" dataKey="value" stroke={ACCENT} strokeWidth={2.25} fill={`url(#${fillId})`} dot={false} activeDot={{ r: 5, stroke: SURFACE, strokeWidth: 2, fill: ACCENT }} isAnimationActive={false} />
          ) : (
            <Line type="linear" dataKey="value" stroke={ACCENT} strokeWidth={2.25} dot={false} activeDot={{ r: 5, stroke: SURFACE, strokeWidth: 2, fill: ACCENT }} isAnimationActive={false} />
          )}
        </Chart>
      </ResponsiveContainer>
    </div>
  );
}

/**
 * Vertical pill columns for one series (e.g. revenue by month, sales by size).
 * The highest column is emphasised with the accent gradient (pass `highlight={false}` to turn that off,
 * or an index to emphasise a specific column such as the current month).
 */
export function ColumnChart({
  data,
  fmt = "number",
  height = 220,
  label = "Value",
  highlight = "max",
}: {
  data: { label: string; value: number }[];
  fmt?: Fmt;
  height?: number;
  label?: string;
  highlight?: "max" | number | false;
}) {
  const gradId = `col-${useId().replace(/:/g, "")}`;
  const hi =
    highlight === false || data.length === 0
      ? -1
      : highlight === "max"
        ? data.reduce((best, d, i) => (d.value > data[best].value ? i : best), 0)
        : highlight;
  return (
    <div style={{ height }} role="img" aria-label={label}>
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={data} margin={{ top: 8, right: 8, bottom: 0, left: 0 }} barCategoryGap="30%">
          <defs>
            <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={ACCENT_FROM} />
              <stop offset="100%" stopColor={ACCENT_TO} />
            </linearGradient>
          </defs>
          <CartesianGrid stroke={GRID} vertical={false} />
          {/* Every category label while they fit; long daily series keep the ends and thin the rest. */}
          <XAxis dataKey="label" {...axisProps} interval={data.length > 14 ? "preserveStartEnd" : 0} minTickGap={10} tickFormatter={shortDate} />
          <YAxis {...axisProps} width={56} allowDecimals={fmt !== "number"} tickFormatter={(v) => format(Number(v), fmt, true)} />
          <Tooltip content={<ChartTooltip fmt={fmt} labels={{ value: label }} />} cursor={{ fill: "#efeeea", radius: 12 }} />
          <Bar dataKey="value" radius={[999, 999, 999, 999]} maxBarSize={22} isAnimationActive={false}>
            {data.map((_, i) => (
              <Cell key={i} fill={i === hi ? `url(#${gradId})` : NEUTRAL_BAR} />
            ))}
          </Bar>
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
          <Tooltip content={<ChartTooltip fmt={fmt} labels={labels} />} cursor={{ fill: "#efeeea" }} />
          <Legend iconType="circle" iconSize={8} wrapperStyle={{ fontSize: 11.5, paddingTop: 6 }} formatter={(v) => <span style={{ color: "#55555f" }}>{labels[v as string]}</span>} />
          {series.map((s, i) => (
            <Bar
              key={s.key}
              dataKey={s.key}
              stackId={stacked ? "a" : undefined}
              fill={colorFor ? colorFor(s.key, i) : SERIES[i % SERIES.length]}
              stroke={SURFACE}
              strokeWidth={stacked ? 2 : 0}
              radius={stacked ? (i === series.length - 1 ? [6, 6, 0, 0] : [0, 0, 0, 0]) : [6, 6, 0, 0]}
              maxBarSize={28}
              isAnimationActive={false}
            />
          ))}
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}

/** Tiny trend line for stat tiles. Decorative: the tile's number carries the meaning. */
export function Sparkline({ values, height = 28, color = INK }: { values: number[]; height?: number; color?: string }) {
  const data = values.map((v, i) => ({ i, v }));
  return (
    <div style={{ height }} aria-hidden>
      <ResponsiveContainer width="100%" height="100%">
        <LineChart data={data} margin={{ top: 2, right: 0, bottom: 2, left: 0 }}>
          <Line type="linear" dataKey="v" stroke={color} strokeWidth={1.75} dot={false} isAnimationActive={false} />
        </LineChart>
      </ResponsiveContainer>
    </div>
  );
}
