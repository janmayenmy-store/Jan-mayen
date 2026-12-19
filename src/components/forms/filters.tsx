"use client";

import { CalendarDays, Search } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button, Input, Select } from "@/components/ui";

const PRESETS = [
  ["today", "Today"],
  ["yesterday", "Yesterday"],
  ["7d", "Last 7 days"],
  ["30d", "Last 30 days"],
  ["mtd", "Month to date"],
  ["last_month", "Last month"],
  ["qtd", "Quarter to date"],
  ["ytd", "Year to date"],
  ["last_year", "Last year"],
  ["custom", "Custom range"],
] as const;

function navigate(router: ReturnType<typeof useRouter>, basePath: string, params: Record<string, string | undefined>, patch: Record<string, string | null>) {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v) qs.set(k, v);
  for (const [k, v] of Object.entries(patch)) {
    if (v === null || v === "") qs.delete(k);
    else qs.set(k, v);
  }
  qs.delete("page");
  router.push(qs.toString() ? `${basePath}?${qs}` : basePath);
}

/** Date-range filter. Values live in the URL (?period=&from=&to=) so every view is shareable and exportable. */
export function PeriodFilter({ basePath, params, preset, start, end }: { basePath: string; params: Record<string, string | undefined>; preset: string; start: string; end: string }) {
  const router = useRouter();
  const [from, setFrom] = useState(start);
  const [to, setTo] = useState(end);
  return (
    <div className="no-print flex flex-wrap items-center gap-2">
      <div className="relative">
        <CalendarDays size={16} className="pointer-events-none absolute left-4 top-1/2 -translate-y-1/2 text-ink" aria-hidden />
        <Select
          aria-label="Period"
          className="!w-auto pl-10 font-semibold"
          value={preset}
          onChange={(e) => navigate(router, basePath, params, { period: e.target.value, from: e.target.value === "custom" ? from : null, to: e.target.value === "custom" ? to : null })}
        >
          {PRESETS.map(([v, l]) => (
            <option key={v} value={v}>
              {l}
            </option>
          ))}
        </Select>
      </div>
      {preset === "custom" && (
        <>
          <Input type="date" aria-label="From" className="!w-auto" value={from} onChange={(e) => setFrom(e.target.value)} />
          <Input type="date" aria-label="To" className="!w-auto" value={to} onChange={(e) => setTo(e.target.value)} />
          <Button size="md" onClick={() => navigate(router, basePath, params, { period: "custom", from, to })}>
            Apply
          </Button>
        </>
      )}
    </div>
  );
}

/** Free-text search kept in ?q=. */
export function SearchBox({ basePath, params, placeholder = "Search…", name = "q" }: { basePath: string; params: Record<string, string | undefined>; placeholder?: string; name?: string }) {
  const router = useRouter();
  const [value, setValue] = useState(params[name] ?? "");
  return (
    <form
      className="no-print relative"
      onSubmit={(e) => {
        e.preventDefault();
        navigate(router, basePath, params, { [name]: value.trim() || null });
      }}
    >
      <Search size={16} className="pointer-events-none absolute left-4 top-1/2 -translate-y-1/2 text-ink" aria-hidden />
      <Input className="w-64 pl-10" value={value} placeholder={placeholder} onChange={(e) => setValue(e.target.value)} aria-label={placeholder} />
    </form>
  );
}

/** Select-based filter kept in the URL. */
/** `emptyLabel` names the default when nothing is chosen (default "{label}: all"). */
export function SelectFilter({
  basePath,
  params,
  name,
  options,
  label,
  emptyLabel,
}: {
  basePath: string;
  params: Record<string, string | undefined>;
  name: string;
  options: { value: string; label: string }[];
  label: string;
  emptyLabel?: string;
}) {
  const router = useRouter();
  return (
    <Select aria-label={label} className="!w-auto" value={params[name] ?? ""} onChange={(e) => navigate(router, basePath, params, { [name]: e.target.value || null })}>
      <option value="">{emptyLabel ?? `${label}: all`}</option>
      {options.map((o) => (
        <option key={o.value} value={o.value}>
          {o.label}
        </option>
      ))}
    </Select>
  );
}
