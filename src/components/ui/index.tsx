import Link from "next/link";
import type { ComponentProps, ReactNode } from "react";
import { cn } from "@/lib/cn";

/* ── Buttons ── */
type ButtonVariant = "primary" | "secondary" | "ghost" | "danger";
const buttonBase =
  "inline-flex items-center justify-center gap-1.5 rounded-full font-semibold transition-colors disabled:opacity-50 disabled:cursor-not-allowed whitespace-nowrap";
const buttonVariants: Record<ButtonVariant, string> = {
  primary: "bg-ink text-white hover:bg-charcoal",
  secondary: "border border-line bg-white text-ink hover:border-ink",
  ghost: "text-graphite hover:text-ink hover:bg-fog",
  danger: "bg-negative text-white hover:opacity-90",
};
const buttonSizes = { sm: "h-8 px-3.5 text-[12px]", md: "h-10 px-5 text-[13px]" };

export function buttonClass(variant: ButtonVariant = "secondary", size: keyof typeof buttonSizes = "md", className?: string) {
  return cn(buttonBase, buttonVariants[variant], buttonSizes[size], className);
}

export function Button({ variant = "secondary", size = "md", className, ...props }: ComponentProps<"button"> & { variant?: ButtonVariant; size?: keyof typeof buttonSizes }) {
  return <button className={buttonClass(variant, size, className)} {...props} />;
}

export function LinkButton({ variant = "secondary", size = "md", className, ...props }: ComponentProps<typeof Link> & { variant?: ButtonVariant; size?: keyof typeof buttonSizes }) {
  return <Link className={buttonClass(variant, size, className)} {...props} />;
}

/* ── Surfaces ── */
export function Card({ className, children, ...props }: ComponentProps<"section">) {
  return (
    <section className={cn("rounded-[var(--radius-xl)] bg-paper", className)} {...props}>
      {children}
    </section>
  );
}

export function CardHeader({ title, description, actions, className }: { title: ReactNode; description?: ReactNode; actions?: ReactNode; className?: string }) {
  return (
    <div className={cn("jm-card-head flex flex-wrap items-start justify-between gap-3 px-6 pb-2 pt-5", className)}>
      <div className="min-w-0">
        <h2 className="text-[16px] font-semibold tracking-tight text-ink">{title}</h2>
        {description && <p className="mt-0.5 text-[12px] text-mist">{description}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

export function CardBody({ className, ...props }: ComponentProps<"div">) {
  return <div className={cn("jm-card-body p-6", className)} {...props} />;
}

export function PageHeader({ title, description, actions, eyebrow }: { title: ReactNode; description?: ReactNode; actions?: ReactNode; eyebrow?: ReactNode }) {
  return (
    <div className="mb-7 flex flex-wrap items-end justify-between gap-4">
      <div className="min-w-0">
        {eyebrow && <div className="eyebrow mb-2">{eyebrow}</div>}
        <h1 className="text-[30px] font-bold leading-[1.1] tracking-[-0.025em] text-ink sm:text-[38px]">{title}</h1>
        {description && <p className="mt-2 max-w-3xl text-[13px] text-graphite">{description}</p>}
      </div>
      {actions && <div className="no-print flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

/* ── Badges ── */
export type Tone = "neutral" | "positive" | "negative" | "caution" | "info" | "dark";
const toneClass: Record<Tone, string> = {
  neutral: "bg-fog text-graphite",
  positive: "bg-positive-bg text-positive",
  negative: "bg-negative-bg text-negative",
  caution: "bg-caution-bg text-caution",
  info: "bg-info-bg text-info",
  dark: "bg-ink text-white",
};
export function Badge({ tone = "neutral", children, className }: { tone?: Tone; children: ReactNode; className?: string }) {
  return <span className={cn("inline-flex items-center rounded-full px-2.5 py-[3px] text-[11.5px] font-semibold whitespace-nowrap", toneClass[tone], className)}>{children}</span>;
}

/* ── Form primitives ── */
export function Field({ label, hint, error, children, className }: { label: ReactNode; hint?: ReactNode; error?: string; children: ReactNode; className?: string }) {
  return (
    <label className={cn("block", className)}>
      <span className="mb-1.5 block text-[12px] font-semibold text-graphite">{label}</span>
      {children}
      {hint && !error && <span className="mt-1 block text-[11px] text-mist">{hint}</span>}
      {error && <span className="mt-1 block text-[11px] text-negative">{error}</span>}
    </label>
  );
}
export const Input = ({ className, ...p }: ComponentProps<"input">) => <input className={cn("jm-input", className)} {...p} />;
export const Textarea = ({ className, ...p }: ComponentProps<"textarea">) => <textarea className={cn("jm-input min-h-[72px]", className)} {...p} />;
export const Select = ({ className, ...p }: ComponentProps<"select">) => <select className={cn("jm-input pr-8", className)} {...p} />;

/* ── Tables ── */
export function Table({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div className={cn("jm-table-wrap", className)}>
      <table className="jm-table">{children}</table>
    </div>
  );
}

export function EmptyState({ title, description, action }: { title: ReactNode; description?: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center px-6 py-14 text-center">
      <div className="jm-gradient mb-4 h-1.5 w-10 rounded-full" />
      <p className="text-[15px] font-semibold text-ink">{title}</p>
      {description && <p className="mt-1 max-w-md text-[12.5px] text-mist">{description}</p>}
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}

export function Notice({ tone = "info", title, children }: { tone?: Tone; title?: ReactNode; children: ReactNode }) {
  return (
    <div className={cn("rounded-[18px] px-5 py-3.5 text-[12.5px]", toneClass[tone])}>
      {title && <div className="mb-0.5 font-semibold">{title}</div>}
      <div className="leading-relaxed">{children}</div>
    </div>
  );
}

export function Stat({ label, value, sub }: { label: ReactNode; value: ReactNode; sub?: ReactNode }) {
  return (
    <div>
      <div className="text-[12.5px] font-medium text-mist">{label}</div>
      <div className="num mt-1 text-[20px] font-bold tracking-tight text-ink">{value}</div>
      {sub && <div className="mt-0.5 text-[11.5px] text-mist">{sub}</div>}
    </div>
  );
}

export function DefinitionList({ items }: { items: { label: ReactNode; value: ReactNode }[] }) {
  return (
    <dl className="grid grid-cols-1 gap-x-6 gap-y-3 sm:grid-cols-2">
      {items.map((it, i) => (
        <div key={i} className="min-w-0">
          <dt className="text-[11.5px] font-medium text-mist">{it.label}</dt>
          <dd className="mt-0.5 break-words text-[13px] font-medium text-ink">{it.value ?? "—"}</dd>
        </div>
      ))}
    </dl>
  );
}

export const tabClass = "relative whitespace-nowrap pb-3 text-[14px] transition-colors";
export const tabActive = "font-semibold text-ink after:absolute after:inset-x-0 after:bottom-0 after:h-[3px] after:rounded-full after:bg-ink";
export const tabIdle = "font-medium text-mist hover:text-ink";

/** Link-based tabs that keep state in the URL. */
export function Tabs({ tabs, active }: { tabs: { id: string; label: ReactNode; href: string }[]; active: string }) {
  return (
    <nav className="no-print mb-6 flex gap-7 overflow-x-auto shadow-[inset_0_-1px_0_var(--color-line)]">
      {tabs.map((t) => (
        <Link
          key={t.id}
          href={t.href}
          aria-current={t.id === active ? "page" : undefined}
          className={cn(tabClass, t.id === active ? tabActive : tabIdle)}
        >
          {t.label}
        </Link>
      ))}
    </nav>
  );
}

/** Builds a page href preserving existing query params. */
export function hrefWith(base: string, current: Record<string, string | string[] | undefined>, patch: Record<string, string | number | null | undefined>) {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(current)) if (v !== undefined) qs.set(k, Array.isArray(v) ? v[0] : v);
  for (const [k, v] of Object.entries(patch)) {
    if (v === null || v === undefined || v === "") qs.delete(k);
    else qs.set(k, String(v));
  }
  const s = qs.toString();
  return s ? `${base}?${s}` : base;
}

export function Pagination({ base, params, page, pageSize, total }: { base: string; params: Record<string, string | string[] | undefined>; page: number; pageSize: number; total: number }) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  if (pages <= 1) return <div className="px-4 py-3 text-[12px] text-mist">{total} record{total === 1 ? "" : "s"}</div>;
  return (
    <div className="no-print flex items-center justify-between px-4 py-3 text-[12px] text-mist">
      <span>
        {(page - 1) * pageSize + 1}–{Math.min(page * pageSize, total)} of {total}
      </span>
      <div className="flex gap-2">
        {page > 1 && (
          <Link className={buttonClass("secondary", "sm")} href={hrefWith(base, params, { page: page - 1 })}>
            Previous
          </Link>
        )}
        {page < pages && (
          <Link className={buttonClass("secondary", "sm")} href={hrefWith(base, params, { page: page + 1 })}>
            Next
          </Link>
        )}
      </div>
    </div>
  );
}
