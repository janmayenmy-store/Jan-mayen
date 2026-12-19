import { Download } from "lucide-react";

/** Download links for the current view. The server builds the file from the same query as the page. */
export function ExportLinks({ href, formats = ["csv", "xlsx", "pdf"], label = "Export" }: { href: string; formats?: ("csv" | "xlsx" | "pdf")[]; label?: string }) {
  const sep = href.includes("?") ? "&" : "?";
  const names = { csv: "CSV", xlsx: "Excel", pdf: "PDF" } as const;
  return (
    <div className="no-print inline-flex h-10 items-center gap-0.5 rounded-full bg-ink pl-4 pr-1 text-[12.5px] font-semibold text-white" role="group" aria-label={`${label} downloads`}>
      <Download size={15} aria-hidden className="mr-1" />
      <span className="mr-1 hidden sm:inline">{label}</span>
      {formats.map((f) => (
        <a key={f} href={`${href}${sep}format=${f}`} className="rounded-full px-3 py-1.5 text-white/90 transition-colors hover:bg-white/15 hover:text-white" download>
          {names[f]}
        </a>
      ))}
    </div>
  );
}
