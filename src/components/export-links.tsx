import { Download } from "lucide-react";

/** Download links for the current view. The server builds the file from the same query as the page. */
export function ExportLinks({ href, formats = ["csv", "xlsx", "pdf"], label = "Export" }: { href: string; formats?: ("csv" | "xlsx" | "pdf")[]; label?: string }) {
  const sep = href.includes("?") ? "&" : "?";
  const names = { csv: "CSV", xlsx: "Excel", pdf: "PDF" } as const;
  return (
    <div className="no-print inline-flex items-center gap-1 text-[12px] text-graphite">
      <Download size={13} aria-hidden />
      <span className="sr-only sm:not-sr-only">{label}:</span>
      {formats.map((f, i) => (
        <span key={f} className="inline-flex items-center gap-1">
          {i > 0 && <span className="text-line">|</span>}
          <a href={`${href}${sep}format=${f}`} className="rounded px-1 py-0.5 hover:bg-fog hover:text-ink" download>
            {names[f]}
          </a>
        </span>
      ))}
    </div>
  );
}
