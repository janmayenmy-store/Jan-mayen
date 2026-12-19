import { ArrowDownRight, ArrowUpRight, Minus } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";
import { cn } from "@/lib/cn";
import { Sparkline } from "./charts";

/**
 * Stat tile: label · value · signed delta vs a named period (colour = direction × whether up is good,
 * always with an arrow icon and text so colour is never the only cue) · optional sparkline · source link.
 */
export function KpiCard({
  label,
  value,
  current,
  previous,
  upIsGood = true,
  hint,
  trend,
  href,
  compareLabel = "vs previous period",
  className,
}: {
  label: ReactNode;
  value: ReactNode;
  current?: number | null;
  previous?: number | null;
  upIsGood?: boolean;
  hint?: ReactNode;
  trend?: number[];
  href?: string;
  compareLabel?: string;
  className?: string;
}) {
  let delta: number | null = null;
  if (current !== undefined && current !== null && previous !== undefined && previous !== null && previous !== 0) {
    delta = (current - previous) / Math.abs(previous);
  }
  const flat = delta !== null && Math.abs(delta) < 0.005;
  const good = delta !== null && !flat && (delta > 0) === upIsGood;
  const Icon = delta === null || flat ? Minus : delta > 0 ? ArrowUpRight : ArrowDownRight;
  const body = (
    <div className={cn("flex h-full flex-col rounded-[var(--radius-lg)] border border-line bg-paper p-4 transition-colors", href && "hover:border-ink", className)}>
      <div className="text-[12px] text-graphite">{label}</div>
      <div className="num mt-2 text-[22px] font-light leading-none tracking-tight text-ink">{value}</div>
      <div className="mt-2 flex min-h-[18px] items-center gap-1 text-[11.5px]">
        {delta !== null ? (
          <span className={cn("inline-flex items-center gap-0.5 font-medium", flat ? "text-mist" : good ? "text-positive" : "text-negative")}>
            <Icon size={13} strokeWidth={2} aria-hidden />
            {delta > 0 ? "+" : ""}
            {(delta * 100).toFixed(1)}%
          </span>
        ) : previous === 0 && current ? (
          <span className="text-mist">new vs zero</span>
        ) : null}
        {(delta !== null || (previous === 0 && current)) && <span className="text-mist">{compareLabel}</span>}
        {delta === null && !(previous === 0 && current) && hint && <span className="text-mist">{hint}</span>}
      </div>
      {delta !== null && hint && <div className="mt-0.5 text-[11px] text-mist">{hint}</div>}
      {trend && trend.length > 1 && (
        <div className="mt-auto pt-3">
          <Sparkline values={trend} />
        </div>
      )}
    </div>
  );
  return href ? (
    <Link href={href} className="block h-full">
      {body}
    </Link>
  ) : (
    body
  );
}

/** Horizontal ranked bars in plain HTML — readable, accessible, and a table at the same time. */
export function BarList({
  items,
  format,
  emptyText = "No data for this period.",
}: {
  items: { label: ReactNode; value: number; href?: string; sub?: ReactNode }[];
  format: (v: number) => string;
  emptyText?: string;
}) {
  if (items.length === 0) return <p className="py-6 text-center text-[12.5px] text-mist">{emptyText}</p>;
  const max = Math.max(...items.map((i) => Math.abs(i.value)), 1);
  return (
    <ul className="space-y-2.5">
      {items.map((it, idx) => {
        const label = it.href ? (
          <Link href={it.href} className="hover:underline">
            {it.label}
          </Link>
        ) : (
          it.label
        );
        return (
          <li key={idx}>
            <div className="flex items-baseline justify-between gap-3 text-[12.5px]">
              <span className="min-w-0 truncate text-ink">{label}</span>
              <span className="num shrink-0 text-graphite">{format(it.value)}</span>
            </div>
            {it.sub && <div className="text-[11px] text-mist">{it.sub}</div>}
            <div className="mt-1 h-1.5 w-full rounded-full bg-fog">
              <div className="h-1.5 rounded-full bg-ink" style={{ width: `${Math.max(2, (Math.abs(it.value) / max) * 100)}%` }} />
            </div>
          </li>
        );
      })}
    </ul>
  );
}
