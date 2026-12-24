import Link from "next/link";
import { ActionButton } from "@/components/forms/action-button";
import { Card, CardBody, CardHeader } from "@/components/ui";
import { formatDate, formatDateTime } from "@/lib/dates";
import { formatMYR } from "@/lib/money";
import type { DraftRow } from "@/lib/services/drafts";

/**
 * Saved drafts of one kind, with Continue (opens the form filled in) and Delete. Shown only when there are drafts.
 * Drafts are not posted, so they are not in any list, total or report.
 */
export function DraftsCard({
  drafts,
  title = "Drafts",
  description = "Saved but not posted: they are not in the ledger, totals or reports until you post them.",
  continueHref,
  deleteUrl,
  employees,
}: {
  drafts: DraftRow[];
  title?: string;
  description?: string;
  continueHref: (id: string) => string;
  deleteUrl: (id: string) => string;
  /** Employee labels, for claim drafts recorded by HR. */
  employees?: Map<string, string>;
}) {
  if (!drafts.length) return null;
  return (
    <Card>
      <CardHeader title={`${title} (${drafts.length})`} description={description} />
      <CardBody className="p-0">
        <ul className="divide-y divide-line">
          {drafts.map((d) => (
            <li key={d.id} className="flex flex-wrap items-center justify-between gap-3 px-5 py-3">
              <div className="min-w-[220px] flex-1">
                <div className="text-[13px] font-semibold text-ink">{d.description || "No description yet"}</div>
                <div className="text-[11.5px] text-mist">
                  {[
                    d.employeeId && employees ? (employees.get(d.employeeId) ?? null) : null,
                    d.date ? formatDate(d.date) : "No date",
                    `saved ${formatDateTime(d.updatedAt)}${d.savedBy ? ` by ${d.savedBy}` : ""}`,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </div>
              </div>
              <div className="num text-[13px] text-ink">{d.amount !== null ? formatMYR(d.amount) : "—"}</div>
              <div className="flex items-center gap-2">
                <Link href={continueHref(d.id)} className="rounded-full border border-line px-3 py-1 text-[12px] font-semibold text-ink hover:bg-paper">
                  Continue
                </Link>
                <ActionButton url={deleteUrl(d.id)} method="DELETE" size="sm" variant="ghost" confirm="Delete this draft? This cannot be undone.">
                  Delete
                </ActionButton>
              </div>
            </li>
          ))}
        </ul>
      </CardBody>
    </Card>
  );
}
