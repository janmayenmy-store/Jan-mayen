import { ArrowDownRight, ArrowUpRight, Minus, type LucideIcon } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";
import { cn } from "@/lib/cn";
import { Sparkline } from "./charts";

type Delta = { delta: number | null; flat: boolean; fromZero: boolean };

/** Relative change vs the previous value; null when there is nothing to compare against. */
function computeDelta(current?: number | null, previous?: number | null): Delta {
  let delta: number | null = null;
  if (current !== undefined && current !== null && previous !== undefined && previous !== null && previous !== 0) {
    delta = (current - previous) / Math.abs(previous);
  }
  return { delta, flat: delta !== null && Math.abs(delta) < 0.005, fromZero: previous === 0 && !!current };
}

const pct = (d: number) => `${d > 0 ? "+" : ""}${(d * 100).toFixed(1)}%`;

/**
 * Signed change as a pill: colour = direction × whether up is good, always with an arrow and the signed
 * number so colour is never the only cue.
 */
export function DeltaChip({ current, previous, upIsGood = true }: { current?: number | null; previous?: number | null; upIsGood?: boolean }) {
  const { delta, flat, fromZero } = computeDelta(current, previous);
  if (delta === null) return fromZero ? <span className="rounded-full bg-fog px-2 py-0.5 text-[11.5px] font-semibold text-graphite">new</span> : null;
  const good = !flat && (delta > 0) === upIsGood;
  const Icon = flat ? Minus : delta > 0 ? ArrowUpRight : ArrowDownRight;
  return (
    <span
      className={cn(
        "inline-flex items-center gap-0.5 rounded-full px-2 py-0.5 text-[11.5px] font-semibold",
        flat ? "bg-fog text-graphite" : good ? "bg-positive-bg text-positive" : "bg-negative-bg text-negative",
      )}
    >
      <Icon size={13} strokeWidth={2.25} aria-hidden />
      {pct(delta)}
    </span>
  );
}

/** Stat tile: label · value · delta chip vs a named period · optional sparkline · source link. */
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
  const { delta, fromZero } = computeDelta(current, previous);
  const compared = delta !== null || fromZero;
  const body = (
    <div className={cn("flex h-full flex-col rounded-[var(--radius-lg)] bg-paper p-5 transition-colors", href && "hover:bg-white", className)}>
      <div className="text-[13px] font-medium text-graphite">{label}</div>
      <div className="num mt-3 text-[24px] font-bold leading-none tracking-[-0.02em] text-ink sm:text-[26px]">{value}</div>
      <div className="mt-3 flex min-h-[22px] flex-wrap items-center gap-x-1.5 gap-y-1 text-[11.5px]">
        <DeltaChip current={current} previous={previous} upIsGood={upIsGood} />
        {compared && <span className="text-mist">{compareLabel}</span>}
        {!compared && hint && <span className="text-mist">{hint}</span>}
      </div>
      {compared && hint && <div className="mt-1 text-[11.5px] text-mist">{hint}</div>}
      {trend && trend.length > 1 && (
        <div className="mt-auto pt-3">
          <Sparkline values={trend} />
        </div>
      )}
    </div>
  );
  return href ? (
    <Link href={href} className="block h-full rounded-[var(--radius-lg)]">
      {body}
    </Link>
  ) : (
    body
  );
}

/**
 * The headline figure on a gradient card, with supporting figures underneath.
 * White text on the gradient is ≥ 4.5:1 everywhere.
 */
export function HeroKpi({
  label,
  value,
  current,
  previous,
  compareLabel,
  trend,
  href,
  stats,
  className,
}: {
  label: ReactNode;
  value: ReactNode;
  current?: number | null;
  previous?: number | null;
  compareLabel?: string;
  trend?: number[];
  href?: string;
  stats: { label: ReactNode; value: ReactNode; current?: number | null; previous?: number | null }[];
  className?: string;
}) {
  const { delta, flat } = computeDelta(current, previous);
  const Icon = delta === null || flat ? Minus : delta > 0 ? ArrowUpRight : ArrowDownRight;
  return (
    <section className={cn("jm-gradient relative flex h-full flex-col overflow-hidden rounded-[var(--radius-xl)] p-6 text-white", className)}>
      <div aria-hidden className="pointer-events-none absolute -right-16 -top-20 h-56 w-56 rounded-full bg-white/[0.07]" />
      <div className="relative flex items-start justify-between gap-3">
        <div className="text-[15px] font-semibold">{label}</div>
        {href && (
          <Link href={href} className="rounded-full bg-black/15 px-3 py-1 text-[11.5px] font-semibold hover:bg-black/25">
            Details
          </Link>
        )}
      </div>
      <div className="num relative mt-3 text-[34px] font-bold leading-none tracking-[-0.025em] sm:text-[42px]">{value}</div>
      {delta !== null && (
        <div className="relative mt-3 flex flex-wrap items-center gap-2 text-[12px]">
          <span className="inline-flex items-center gap-0.5 rounded-full bg-black/15 px-2 py-0.5 font-semibold">
            <Icon size={13} strokeWidth={2.25} aria-hidden />
            {pct(delta)}
          </span>
          {compareLabel && <span>{compareLabel}</span>}
        </div>
      )}
      {trend && trend.length > 1 && (
        <div className="relative mt-4">
          <Sparkline values={trend} height={44} color="#ffffff" />
        </div>
      )}
      {stats.length > 0 && (
        <dl className="relative mt-auto grid pt-5" style={{ gridTemplateColumns: `repeat(${stats.length}, minmax(0, 1fr))` }}>
          {stats.map((st, i) => {
            const d = computeDelta(st.current, st.previous);
            return (
              <div key={i} className={cn("min-w-0 pr-2", i > 0 && "border-l border-dashed border-white/45 pl-4")}>
                <dt className="truncate text-[12.5px] font-medium">{st.label}</dt>
                <dd className="num mt-1 truncate text-[15px] font-bold tracking-tight sm:text-[20px]">{st.value}</dd>
                {d.delta !== null && (
                  <dd className="mt-0.5 text-[11.5px] font-semibold">
                    {d.flat ? "no change" : `${d.delta > 0 ? "▲" : "▼"} ${Math.abs(d.delta * 100).toFixed(1)}%`}
                  </dd>
                )}
              </div>
            );
          })}
        </dl>
      )}
    </section>
  );
}

/** Compact count tile: the number sits in a blush square, with a label, context line and optional ratio bar. */
export function TileStat({
  value,
  label,
  sub,
  icon: Icon,
  href,
  ratio,
  ratioLabel,
}: {
  value: ReactNode;
  label: ReactNode;
  sub?: ReactNode;
  icon?: LucideIcon;
  href?: string;
  /** 0–1; drawn as a bar under the label when given. */
  ratio?: number | null;
  ratioLabel?: string;
}) {
  const body = (
    <div className={cn("flex h-full items-center gap-4 rounded-[var(--radius-xl)] bg-paper p-4 pr-5 transition-colors", href && "hover:bg-white")}>
      <div className="grid h-[76px] min-w-[76px] shrink-0 place-items-center rounded-[20px] bg-blush px-3 text-center">
        <div>
          <div className="num text-[22px] font-bold leading-none tracking-tight text-ink">{value}</div>
          {Icon && <Icon size={16} strokeWidth={2} className="mx-auto mt-1.5 text-ink" aria-hidden />}
        </div>
      </div>
      <div className="min-w-0 flex-1">
        <div className="text-[15px] font-semibold text-ink">{label}</div>
        {sub && <div className="mt-0.5 text-[12px] text-mist">{sub}</div>}
        {ratio !== undefined && ratio !== null && (
          <div
            className="mt-2.5 h-2 w-full rounded-full bg-fog"
            role="meter"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(ratio * 100)}
            aria-label={ratioLabel}
          >
            <div className="jm-gradient-bright h-2 rounded-full" style={{ width: `${Math.min(100, Math.max(2, ratio * 100))}%` }} />
          </div>
        )}
      </div>
    </div>
  );
  return href ? (
    <Link href={href} className="block h-full rounded-[var(--radius-xl)]">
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
    <ul className="space-y-3.5">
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
            <div className="flex items-baseline justify-between gap-3 text-[13px]">
              <span className="min-w-0 truncate font-medium text-ink">{label}</span>
              <span className="num shrink-0 font-semibold text-ink">{format(it.value)}</span>
            </div>
            {it.sub && <div className="text-[11.5px] text-mist">{it.sub}</div>}
            <div className="mt-1.5 h-2 w-full rounded-full bg-fog">
              <div className="h-2 rounded-full bg-ink" style={{ width: `${Math.max(2, (Math.abs(it.value) / max) * 100)}%` }} />
            </div>
          </li>
        );
      })}
    </ul>
  );
}
